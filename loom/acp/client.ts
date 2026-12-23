/**
 * AN ACP CLIENT FOR `loom acp`, FOR THE REPO'S OWN HARNESSES — the tests under `tests/`, the tools under
 * `tools/` (`smoke.ts`, `agent-ab/`) that drive a whole loom run, and `loom_harbor/`, which runs it as a
 * command (`main` below). Nothing in loom imports it: a client is what
 * an editor or Harbor is, and this is the smallest one that can stand in for them. It lives beside the server
 * (`protocol.ts`) so a change to the wire and a change to its one in-repo client are the same diff, and so
 * `tests/` and `tools/` can both import it without either importing the other.
 *
 * One process per client: `spawn` starts `loom acp` (by default `deno run -A loom/main.ts acp` from THIS tree)
 * with the env given — a caller passes its own (`tests/spawned.ts` `childEnv` in a test). stdout is
 * newline-delimited JSON-RPC and NOTHING else, so a line that does not parse is kept in `stray` rather than
 * thrown on the reader, and the caller asserts it empty. `send()` swallows a write error ON PURPOSE: a write to a
 * child that has already exited rejects, and that failure is reported where someone is waiting for it — the
 * pending call or wait fails as soon as stdout ends (`live()`), with stderr's tail. Every wait is bounded (`waitMs`, default 60 s): a
 * bound is a HANG DETECTOR, its number a guess. `close()` ends input, waits for the exit, drains both pipes
 * and returns the status; a session ends at end of input or a signal, never on its own answer.
 */
import { fromFileUrl } from "@std/path";
// What the client SPAWNS, imported so `tools/test_changed.ts`'s graph joins every user of this client to the
// code it drives (a subprocess is not an import edge).
import "./mod.ts";

export type Msg = Record<string, unknown>;

export interface AcpSpawn {
  /** The `loom acp` process's cwd (a session's own cwd is `session/new`'s). */
  cwd: string;
  /** Set on top of the inherited environment — or, with `clearEnv`, the child's whole environment. */
  env: Record<string, string>;
  clearEnv?: boolean;
  /** Flags after `acp` (`--library`, `--max-processes`, ...). */
  args?: string[];
  /** The argv before `acp`; default `deno run -A <this tree>/loom/main.ts`. */
  command?: string[];
  /** The bound on every call and wait, ms. */
  waitMs?: number;
}

const MAIN = fromFileUrl(import.meta.resolve("../main.ts"));

/** Reject with `what` unless `p` settles within `ms`; the timer is cleared either way. */
function bounded<T>(p: Promise<T>, what: string, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, rej) => {
      t = setTimeout(() => rej(new Error(`${what}: none in ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(t));
}

export function spawnAcp(o: AcpSpawn) {
  const ms = o.waitMs ?? 60_000;
  const [cmd, ...pre] = o.command ?? [Deno.execPath(), "run", "-A", MAIN];
  const child = new Deno.Command(cmd, {
    args: [...pre, "acp", ...(o.args ?? [])],
    cwd: o.cwd,
    env: o.env,
    clearEnv: o.clearEnv ?? false,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  const enc = new TextEncoder();
  /** Every message read off stdout, in order; `stray` holds a line that was not JSON. */
  const got: Msg[] = [];
  const stray: string[] = [];
  const errText: string[] = [];
  const answered = new Map<number, (m: Msg) => void>();
  const waiters: { pred: (m: Msg) => boolean; res: (m: Msg) => void }[] = [];
  /** Set when stdout ends: every call or wait still open fails at once, naming it, instead of at its bound. */
  let ended: Error | undefined;
  const failOnEnd: ((e: Error) => void)[] = [];
  let nextId = 1;
  const errPump = (async () => {
    for await (const c of child.stderr.pipeThrough(new TextDecoderStream())) errText.push(c);
  })().catch(() => {});
  const reader = (async () => {
    let buf = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let m: Msg;
        try {
          m = JSON.parse(line);
        } catch {
          stray.push(line);
          continue;
        }
        got.push(m);
        if (typeof m.id === "number" && !("method" in m)) answered.get(m.id)?.(m);
        for (const x of [...waiters]) {
          if (x.pred(m)) {
            waiters.splice(waiters.indexOf(x), 1);
            x.res(m);
          }
        }
      }
    }
    if (buf) stray.push(buf);
  })().catch(() => {}).finally(() => {
    ended = new Error("loom acp closed its stdout: " + err().slice(-1000));
    for (const f of failOnEnd.splice(0)) f(ended);
  });
  /** `p`, failing as soon as stdout ends, and bounded. */
  const live = <T>(p: Promise<T>, what: string) =>
    bounded(
      Promise.race([
        p,
        new Promise<T>((_, rej) => ended ? rej(ended) : failOnEnd.push(rej)),
      ]),
      what,
      ms,
    );
  const send = (m: Msg) =>
    w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n")).catch(() => {});

  /** A request; resolves with the whole response (`result` or `error`), bounded. */
  const call = (method: string, params: unknown): Promise<Msg> => {
    const id = nextId++;
    const p = new Promise<Msg>((r) => answered.set(id, r));
    void send({ id, method, params });
    return live(p, method);
  };
  const result = async (method: string, params: unknown): Promise<Msg> => {
    const r = await call(method, params);
    if (r.error) throw new Error(`${method}: ${JSON.stringify(r.error)}\n${err().slice(-2000)}`);
    return r.result as Msg;
  };
  const notify = (method: string, params: unknown) => void send({ method, params });
  /** The first message from now on that `pred` accepts, bounded. */
  const until = (pred: (m: Msg) => boolean, what: string) => {
    const x = { pred, res: (_: Msg) => {} };
    waiters.push(x);
    // Gone however it settles: a waiter that timed out (or outlived stdout) must never match a later message.
    return live(new Promise<Msg>((res) => x.res = res), what).finally(() => {
      const i = waiters.indexOf(x);
      if (i >= 0) waiters.splice(i, 1);
    });
  };
  const err = () => errText.join("");
  /** `session/update` payloads, optionally one session's, from message index `from`. */
  const updates = (sessionId?: string, from = 0): Msg[] =>
    got.slice(from).filter((m) =>
      m.method === "session/update" &&
      (sessionId === undefined || (m.params as Msg).sessionId === sessionId)
    ).map((m) => (m.params as Msg).update as Msg);
  /** The reply's prose: every `agent_message_chunk`'s text, joined. */
  const answer = (sessionId?: string, from = 0) =>
    updates(sessionId, from).filter((u) => u.sessionUpdate === "agent_message_chunk")
      .map((u) => String((u.content as Msg | undefined)?.text ?? "")).join("");

  const initialize = () => result("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const newSession = async (cwd = o.cwd, mcpServers: unknown[] = []) =>
    (await result("session/new", { cwd, mcpServers })).sessionId as string;
  /** `initialize` then `session/new`: the session id. */
  const open = async (cwd = o.cwd, mcpServers: unknown[] = []) => {
    await initialize();
    return await newSession(cwd, mcpServers);
  };
  const prompt = (sessionId: string, text: string) =>
    call("session/prompt", { sessionId, prompt: [{ type: "text", text }] });

  /** End input, wait for the exit (bounded; SIGKILL past it), drain both pipes: the exit status. */
  const close = async (): Promise<Deno.CommandStatus> => {
    await w.close().catch(() => {});
    const status = await bounded(child.status, "loom acp's exit after end of input", ms)
      .catch(async (e) => {
        try {
          child.kill("SIGKILL");
        } catch { /* already gone */ }
        await child.status;
        throw e;
      });
    await reader;
    await errPump;
    return status;
  };
  const signal = (sig: Deno.Signal) => {
    try {
      child.kill(sig);
    } catch { /* already exited */ }
  };

  return {
    child,
    got,
    stray,
    err,
    call,
    result,
    notify,
    until,
    updates,
    answer,
    initialize,
    newSession,
    open,
    prompt,
    signal,
    close,
  };
}

/**
 * ONE PROMPT'S ENDING AS AN EXIT CODE — the codes CLI task mode gave before `loom acp` was the only way to run a
 * task unattended, which a harness's results still read (`loom/acp/README.md` "How a turn ends"): `end_turn`
 * with a clean exit is 0, a `refusal` is 3, and anything else — a JSON-RPC error (a provider error past its
 * retries), no answer, a `loom acp` that did not exit 0 — is 1.
 */
export function exitCodeOf(done: Msg | undefined, exit: number): number {
  const result = done?.result as { stopReason?: string } | undefined;
  if (!result) return 1;
  if (result.stopReason === "refusal") return 3;
  if (result.stopReason !== "end_turn") return 1;
  return exit === 0 ? 0 : 1;
}

/** The longest a `setTimeout` can wait: a bound past it fires at once. */
const NO_BOUND_MS = 2 ** 31 - 1;

/**
 * `deno run -A loom/acp/client.ts <loom command...> acp [flags...] -- <task>`: ONE `loom acp` session in the cwd,
 * the task as its ONE prompt, then end of input. The reply's text goes to stdout, `loom acp`'s stderr to stderr,
 * and the exit code is `exitCodeOf`. The command before `acp` is the one `spawnAcp` takes, so a harness passes
 * the same `deno run` flags (`--config`, `--cached-only`) it runs loom with. No deadline of its own: the
 * caller's applies (loom has none either).
 */
async function main(argv: string[]): Promise<number> {
  const at = argv.indexOf("acp");
  const end = argv.indexOf("--", at);
  if (at < 1 || end < 0 || end !== argv.length - 2) {
    console.error("usage: client.ts <loom command...> acp [flags...] -- <task>");
    return 2;
  }
  const acp = spawnAcp({
    command: argv.slice(0, at),
    args: argv.slice(at + 1, end),
    cwd: Deno.cwd(),
    env: {},
    waitMs: NO_BOUND_MS,
  });
  let done: Msg | undefined;
  try {
    const sid = await acp.open();
    done = await acp.prompt(sid, argv[end + 1]);
    console.log(acp.answer(sid));
  } catch (e) {
    console.error("[client] " + String(e).slice(0, 300));
  }
  const status = await acp.close().catch(() => ({ code: 1 }));
  await Deno.stderr.write(new TextEncoder().encode(acp.err()));
  if (done?.error) console.error("[client] the prompt failed: " + JSON.stringify(done.error));
  return exitCodeOf(done, status.code);
}

if (import.meta.main) Deno.exit(await main(Deno.args));
