import { mustScrub } from "../providers/keyvars.ts";
import { OWN_GROUP, OwnedGroup } from "../proctree.ts";
import { killListedGroups } from "../cmdgroups.ts";
// Proc — one repl child and its protocol channel. A dumb transport: spawn, send a request, push every
// event to a handler, kill.
//
// The frames travel on a `ReplLink` (./channel.ts) — a WebSocket on the run's bridge — and NOT on the
// child's stdio (tracking:repl-protocol-shares-stdio). The child's stdin carries exactly one line, its
// credentials, and is then closed; its stdout is plain OUTPUT, never parsed, so whatever a grandchild
// prints there appears in the log and nothing it prints can be a frame. It has no notion of a request/response pair, and that is the point.
//
// It used to own a `request()` that sent, awaited a terminal `result`, and abandoned
// the stream on timeout. Async execs (loom-design §5) made that shape wrong: an exec
// that outruns the wait keeps producing, so somebody must still be listening after
// the harness stopped awaiting. A persistent handler is the whole fix — and it also
// deleted the line-pull machinery, the timeout plumbing, and the `body_done` event.
import type { Part } from "./js/value.ts";
import type { ReplLink } from "./channel.ts";

export type WireEvent =
  /** `console.log` — the LOG, never context. */
  | { event: "output"; text: string }
  /**
   * An exec finished. `id` is the exec it belongs to — the tool call id the harness sent — because a
   * repl runs several at once and more than one caller may be waiting. Optional so a repl that dies
   * without one still settles everybody.
   *
   * `parts` is the encoded return (text, and the files that ride with it — `Part` in ./js/value.ts), and
   * it is the ONLY thing that reaches context from a repl. There
   * used to be a second event for that (`notify`), which meant output could arrive at any moment and
   * the harness had to decide where a given piece belonged; now the answer is structural — an exec
   * produces exactly one value, when it ends.
   *
   * `background` and `resources` are what the exec LEFT RUNNING, and they are two different kinds of
   * thing: `background` names commands whose values will still arrive as messages of their own, while
   * `resources` names what is open and will never speak (a listener, a socket, a file handle). Both
   * absent when there are none, which is the usual case.
   *
   * `coerced` is what was CONVERTED to deliver `parts` rather than refused — an `undefined` leaf, a
   * `Date` (`coercedSummary` in ./js/value.ts), and the harness appends the attachments past the cap —
   * and it becomes the call's `[meta] coerced`. Absent when nothing was.
   */
  | {
    event: "result";
    id?: string;
    error?: string | null;
    parts?: Part[];
    coerced?: string;
    background?: string[];
    resources?: string[];
  }
  /**
   * A value NOBODY HELD, arriving after the exec that started it: an `sh()` a body did not wait for,
   * so there was never anybody to return it to (`js_repl.ts`'s `deliver`). It names no exec, because
   * there is no call left for it to answer, and it settles nothing.
   *
   * The harness writes it to the agent as a MESSAGE — the same buffer a promoted exec's value goes
   * through — which is the whole point of the event: work that used to finish in silence now says what
   * it produced, in the one channel that reaches a model.
   */
  | { event: "background"; parts?: Part[]; error?: string };

interface ProcOptions {
  cwd: string;
  env?: Record<string, string>;
  /**
   * ENVIRONMENT THE CALLER NAMED, applied AFTER `mustScrub` - the one door through that rule.
   *
   * `mustScrub` keeps every `_API_KEY`, every `LOOM_*` and the provider's own variables out of a process
   * the agent chooses (`inheritableEnv`), because configuration is not supposed to arrive as an environment
   * variable. A PII value a person flagged `agent: true` and the agent asked for by name IS that
   * configuration arriving as one, on purpose: this is where the caller says so. The names are still
   * checked - they were validated against `PII_VAR_NAME` before they got here.
   */
  namedEnv?: Record<string, string>;
  /** The channel the frames travel on, already minted for this child. */
  link: ReplLink;
  /**
   * What the child is told on the FIRST LINE OF ITS STDIN, which is then closed: where to connect and the
   * credentials to present. Never the environment (every grandchild inherits it) and never argv (same-user
   * `ps` reads it). The link's own token is added here.
   */
  hello: Record<string, unknown>;
  /**
   * The repl's GROUP FILE (`../cmdgroups.ts`, in its log folder): the BOUNDED `sh()` calls in flight it lists,
   * which `#watch` kills once the repl is dead. Handed to the child in `hello`. Absent: nothing lists
   * the repl's commands (a repl without `sh`).
   */
  groupFile?: string;
  /** Called for EVERY event, including `result`, whether or not anyone is awaiting. Plain stdout arrives
   * as `output`, one line at a time. */
  onEvent: (ev: WireEvent) => void;
}

/**
 * NO `LOOM_*` VARIABLE, NO `_API_KEY` AND NO KEY A CONFIG ENTRY NAMED reaches a process the agent
 * chooses, not even one the HARNESS inherited: configuration arrives on ONE channel, the init line on stdin
 * (`hello`), and an env var is inherited by every process the agent then runs.
 *
 * THE RULE LIVES IN ONE FUNCTION (`../providers/keyvars.ts` `mustScrub`), and THIS FILE DOES NOT RESTATE
 * ANY PART OF IT. `inheritableEnv` below asks it of every variable, and the constructor asks it again of the
 * environment a caller supplies, because `opts.env` can carry a credential the base environment never had.
 * Two places APPLY the rule; neither of them DECIDES it.
 *
 * MEASURED 2026-10-02, from inside a repl child: `ANTHROPIC_API_KEY` and `SILICONFLOW_API_KEY` were VISIBLE
 * while `LOOM_OPENAI_API_KEY` was not. That measurement is why the rule is a PATTERN over `_API_KEY`
 * rather than a list of the services we knew about - a list is one adapter behind the moment another
 * arrives.
 */

/** This process's environment minus every `LOOM_` variable — what any process the AGENT chooses may
 * inherit: a repl child here, and an MCP server command in `../mcp.ts`. One rule, one place. */
export function inheritableEnv(): Record<string, string> {
  const env = Deno.env.toObject();
  for (const k of Object.keys(env)) if (mustScrub(k)) delete env[k];
  return env;
}

export class Proc {
  #child: Deno.ChildProcess;
  /** The group the child leads — swept when the repl exits on its own, and never signalled after that. */
  #group: OwnedGroup;
  #out?: ReadableStreamDefaultReader<Uint8Array>;
  #exitCode: number | null = null;
  /** Settles once the repl is dead AND the command groups it listed have been killed (`#watch`). */
  #reaped: Promise<void>;
  #markReaped!: () => void;

  constructor(cmd: string, args: string[], private opts: ProcOptions) {
    const env = { ...inheritableEnv(), ...(opts.env ?? {}) };
    for (const k of Object.keys(env)) if (mustScrub(k)) delete env[k];
    // AND A NAME THE CHILD ALREADY HAS IS REFUSED, not overwritten: `PATH`, `HOME`, `TMPDIR` - or a name the
    // harness's own shell exported - would replace what the repl's own `sh` resolves by. What is checked is
    // the env AS BUILT ABOVE, after `mustScrub`, so the names it just removed (`*_API_KEY`) are not in it
    // any more and those still get through: that is the one door this field is for. A name nothing had set
    // (`LD_PRELOAD`, `DYLD_*` on a shell that never set one) is not refused by this rule; it is simply set.
    for (const k of Object.keys(opts.namedEnv ?? {})) {
      if (Object.prototype.hasOwnProperty.call(env, k)) {
        throw new Error(
          "pii: " + JSON.stringify(k) + " is already a variable of the repl's own environment" +
            " (" + k + "=" + "…) — a value cannot replace it",
        );
      }
    }
    for (const [k, v] of Object.entries(opts.namedEnv ?? {})) env[k] = v;
    this.#child = new Deno.Command(cmd, {
      args,
      cwd: opts.cwd,
      env,
      clearEnv: true,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
      // ITS OWN PROCESS GROUP, which everything the repl's code starts inherits — `sh()`, a browser, a
      // server left running — so `kill()` below ends the lot with one signal (`../proctree.ts`).
      ...OWN_GROUP,
    }).spawn();
    this.#group = new OwnedGroup(this.#child);
    this.#hello();
    this.#readOutput();
    this.#reaped = new Promise<void>((r) => this.#markReaped = r);
    this.#watch();
  }

  get pid(): number {
    return this.#child.pid;
  }

  /**
   * The exit code the child ended with, or null while it is alive.
   *
   * Reported because a child that died before it ran anything has no other evidence: the code and its
   * stderr are what `deno_cli.ts` childNeverCameUp puts in front of a person.
   */
  get exitCode(): number | null {
    return this.#exitCode;
  }

  /** Raw stderr, for a LogSink to drain. Never parsed, never context. */
  get stderr(): ReadableStream<Uint8Array> | null {
    return this.#child.stderr ?? null;
  }

  /** One line, then EOF. After this fd 0 of the child is a pipe at end-of-file, so a grandchild that
   * inherits it reads nothing and needs no guard. */
  async #hello(): Promise<void> {
    const line = JSON.stringify({
      ...this.opts.hello,
      channelToken: this.opts.link.token,
      ...(this.opts.groupFile ? { groupFile: this.opts.groupFile } : {}),
    }) + "\n";
    try {
      const w = this.#child.stdin.getWriter();
      await w.write(new TextEncoder().encode(line));
      await w.close();
    } catch { /* died before reading it; #watch reports that */ }
  }

  /** Plain stdout — the child's own writes and every grandchild that inherited it — as `output` lines. */
  async #readOutput(): Promise<void> {
    const dec = new TextDecoder();
    const reader = this.#out = this.#child.stdout.getReader();
    let carry = "";
    const line = (text: string) => this.opts.onEvent({ event: "output", text: text + "\n" });
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        carry += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = carry.indexOf("\n")) >= 0) {
          line(carry.slice(0, nl));
          carry = carry.slice(nl + 1);
        }
      }
    } catch { /* cancelled on kill */ }
    if (carry) line(carry);
  }

  /**
   * LIVENESS: the process exited AND its socket has closed — the second so every frame it sent before
   * dying is delivered before the death is. Not stdout EOF, which is what it used to be: a grandchild
   * that inherits stdout holds that pipe open after the repl is gone, and the death went unreported.
   */
  async #watch(): Promise<void> {
    try {
      this.#exitCode = (await this.#child.status).code;
    } catch { /* a rejected status still means the process is over, which is all this waits for */ }
    // EVERY DEATH of the repl comes through here — `kill()`, a crash, `Deno.exit` — and only once the exit
    // status is in, so nothing can append to the group file after this read (`../cmdgroups.ts`).
    try {
      if (this.opts.groupFile) killListedGroups(this.opts.groupFile);
    } finally {
      this.#markReaped();
    }
    this.opts.link.abandon();
    await this.opts.link.closed;
    // Anyone awaiting an exec must hear about it, or a killed repl leaves its caller waiting.
    this.opts.onEvent({ event: "result", error: "repl died" });
  }

  send(req: unknown): void {
    this.opts.link.send(req);
  }

  /**
   * Kill the repl AND everything its code started, by process GROUP — no `ps`.
   *
   * This is where the leaked-repl-subprocess-trees fix lives: a subprocess started by repl code and still
   * running at quit used to SURVIVE loom (this killed the `deno` child and nothing below it, so
   * `sh("sleep 3671")` without an await was reparented to init and outlived the session). It was fixed with
   * a `ps` walk collected before the kill; the child now leads its own group (`OWN_GROUP` above), and
   * every descendant that has not left the group dies with one `kill(-pid)` — including one forked during
   * the teardown. One left behind by a repl that died FIRST was already killed when it died (`OwnedGroup`
   * sweeps the group on the leader's own exit), so this sends nothing to the group then. A BOUNDED `sh()`
   * (`killAfterSec`) leads a group of its OWN while in flight, so it is not in that kill: the repl lists
   * each one in its group file, and `#watch` kills the listed groups once the repl is dead, before this
   * resolves. A descendant that called `setsid` itself is the doctor's
   * (`../proctree.ts` says why the teardown does not walk for it).
   *
   * Returns whether the group was ALIVE just before the kill, for the shutdown record's "killed" vs
   * "already gone"; it costs a signal 0, not a scan.
   */
  kill(): Promise<boolean> {
    const alive = this.#group.alive();
    // The socket BEFORE the SIGKILL. The other order — kill, then close a socket whose peer is already
    // dead — left Deno busy ~15 s after close() returned: a harness that did not call `Deno.exit` sat
    // there (measured 15.2 s; closing first, 0.37 s). tests/hang_backstop_test.ts holds it.
    this.opts.link.abandon();
    if (!this.#group.kill("SIGKILL")) {
      // No group to signal: everything in it is gone already, or the repl exited first and its group was
      // swept then (`OwnedGroup` — a second `kill(-pid)` could reach a reused id). The leader alone, in
      // case it is a zombie Deno has not reaped yet — a no-op otherwise.
      try {
        this.#child.kill("SIGKILL");
      } catch { /* already dead */ }
    }
    // The command groups are killed by `#watch` once the repl is dead — the list is complete only then.
    return this.#reaped.then(() => alive).finally(() => {
      // A process that LEFT the group (a daemon) may still hold stdout open; stop reading it.
      this.#out?.cancel().catch(() => {});
    });
  }
}
