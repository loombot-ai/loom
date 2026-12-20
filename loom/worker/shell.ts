// ShellWorker — a worker with no LLM: run this COMMAND LINE, and every line it prints becomes a
// message to the agent that started it.
//
// This is the one thing `sh` cannot do, and the reason it exists (2026-09-11). `sh` runs a command
// inside an exec, so its output arrives once, when the exec's value does. A process that must speak
// while the agent is parked — a scheduler ticking every ten minutes, a log tail, a build watcher —
// has nothing to ride back on. Nor can it be written TO: `sh` has no handle, so an interactive
// program (ssh, a language repl, a debugger) cannot be driven at all.
//
// **LINES REACH THE PARENT AS THEY ARRIVE**, not batched into a handoff when the process exits: a worker
// that buffers delivers a ten-minute scheduler's first tick when the process dies.
//
// What it deliberately does NOT do:
//
//  - **`exec_file` + argv.** A command LINE, like `sh`, because that is the shape measured to be used: a
//    confined file-plus-argv spawn was called zero times across every benchmark trace.
//  - **A sandbox of its own.** It inherits, exactly like `sh`, and is gated by the same `allowSh`. A
//    `cmd`/`args` split would exist only to build a confined argv, and there is no confined spawn path
//    to build one for.
import { OWN_GROUP, OwnedGroup, type ProcScan } from "../proctree.ts";
import { inheritableEnv } from "../repl/proc.ts";
import type { HomeArg } from "../home.ts";
import { endingFor } from "../shutdown.ts";
import { join } from "@std/path";
import { LogSink } from "./output.ts";
import { type Describe, Worker, type WorkerInit } from "./worker.ts";

/**
 * How long a line fragment may sit unterminated before it is delivered anyway. See `#pipe`: this is
 * the fallback for a prompt that withholds its newline on purpose, not a general flush interval.
 */
const IDLE_FLUSH_MS = 5_000;

/**
 * How long the pipes get to finish AFTER the command itself has exited.
 *
 * This exists because a pipe reaches EOF when its LAST WRITER closes it, which is not the same event
 * as the direct child exiting. `/bin/sh -c "cmd &"` hands the backgrounded grandchild an inherited
 * copy of our stdout fd, so the shell can exit while the fd stays open — and `await drained` then
 * waits for a process we are not even watching.
 *
 * Measured, which is why this is a bound and not a comment: `startWorker.shell("bg", "sleep 30 & echo
 * started")` handed off after 0 lines and never finished. `#child.status` resolved in 27ms;
 * stdout was still open at 8s and would have stayed open for the `sleep`'s full 30s. Through the
 * harness that read as the worker being `running` for the whole run: a 25s TTL expired with the
 * root `parked` and the worker `running`, and the rollout was scored `timedOut: true` — a
 * harness fault for a command that had succeeded in 27ms.
 *
 * Only ever armed once the command has EXITED, so it is not a cap on output: a legitimately chatty
 * long-running command streams for hours without this timer existing. What it bounds is the window
 * between "the thing I launched is gone" and "its inherited fds are closed", where anything still
 * holding the pipe is by definition not the process this worker was asked to run.
 *
 * One second, because at this point the writer we care about has already exited: what remains is the
 * OS handing over bytes already written, which is sub-millisecond. It is generous by three orders of
 * magnitude and still bounded, and the loser is only ever a straggler's trailing line — which the log
 * has regardless, since `#pipe` writes every line there as it arrives.
 */
export const DRAIN_GRACE_MS = 1_000;

interface ShellWorkerInit extends WorkerInit {
  /** The command LINE, run through `/bin/sh -c` — the same contract as `sh`. */
  cmd: string;
  /**
   * How long a fragment may sit unterminated before `#pipe` delivers it anyway. Defaults to
   * `IDLE_FLUSH_MS`, which stays the only copy of the number.
   *
   * A TEST SEAM, like `Rollout`'s `replMaxWaitMs`. The three tests that prove a withheld prompt reaches
   * the agent have to outlast this timer AND then outlast the process, so at the shipped 5s they cost
   * 27s of suite time between them — and the ordering each of them needs (flush before close, flush
   * after close, flush while the process lives) is a property of the RATIOS, not of the absolute
   * number. Shortening it keeps every ordering and tests the same timer. Never a flag: 5s is a
   * judgement about human-visible corruption vs lateness.
   */
  idleFlushMs?: number;
}

export class ShellWorker extends Worker {
  readonly kind = "shell" as const;
  #cmd: string;
  #child?: Deno.ChildProcess;
  /** The group the shell leads: swept when the shell exits on its own, never signalled after that. */
  #group?: OwnedGroup;
  #stdin?: WritableStreamDefaultWriter<Uint8Array>;
  /** Real stderr, in its OWN file, so one stream can be read without the other. A shared log with a
   * `[stderr]`-shaped prefix cannot be told apart from a program's own line that looks like one, and
   * interleaving two concurrent drains is only a guess. `stdout` beside it is what the agent was told. */
  readonly stderrLog: LogSink;
  #idleFlushMs: number;
  /** Whose `~/.loom/pii.json` the environment is scrubbed against: the RUN's, as it arrived (`null` = none). */
  #home: HomeArg;

  constructor(init: ShellWorkerInit) {
    super(init, "stdout"); // my folder holds the two streams and nothing else — no trace, no log/
    this.stderrLog = new LogSink(join(init.logDir, "stderr"));
    this.#cmd = init.cmd;
    this.#idleFlushMs = init.idleFlushMs ?? IDLE_FLUSH_MS;
    this.#home = init.home;
  }

  get pid(): number | undefined {
    try {
      return this.#child?.pid;
    } catch {
      return undefined; // already reaped
    }
  }

  /** The command line, for whoever asks what it is — otherwise a process is a name with no clue in it. */
  override describe(): Describe {
    return { ...super.describe(), cmd: this.#cmd };
  }

  /**
   * Text to the child's stdin, newline-terminated.
   *
   * This is why a process worker beats `sh` for anything interactive, and it is a DIFFERENT mechanism
   * from `Worker.send` — which pushes an `input` message into an agent's queue. Both are "send text to
   * its input", which is why they share the agent-facing name (`workers.<name>.stdin(…)`); one ends up
   * in a transcript and one in a pipe.
   */
  write(text: string): void {
    if (this.terminal) {
      throw new Error(`${this.id} (${this.name}) is ${this.status} — its stdin is closed`);
    }
    if (!this.#stdin) throw new Error(`${this.id} (${this.name}) has no stdin yet`);
    const line = text.endsWith("\n") ? text : text + "\n";
    this.#stdin.write(new TextEncoder().encode(line)).catch((e) => {
      // A dead pipe is not worth crashing the parent over: the child exited, which its own handoff
      // already reports. Say it in the log so a lost write is not a mystery.
      this.logs.writeLine(`[loom] stdin write failed: ${e instanceof Error ? e.message : e}`);
    });
  }

  /** Fire-and-forget: the parent does not await a child (loom-design §6). */
  start(): void {
    this.#run()
      .catch((e) => {
        if (this.terminal) return;
        this.#say([
          `[loom] process crashed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
        ]);
        this.finish("failed", 1);
      })
      .finally(() => this.settleDone());
  }

  /**
   * One line, straight into the PARENT's queue as an `output` message.
   *
   * Not through `this.output` (the buffer a handoff drains): that would hold every line until the
   * process exits, which is exactly backwards for something whose whole job is to speak while it
   * lives. `output` and not `input` because from the parent's side this is its own machinery talking
   * to it — the same claim a repl's value makes — and `render` labels it `[loom] shell:<name>`.
   *
   * A parked parent wakes on the push, since any queued message ends a `wait`.
   */
  #say(lines: string[]): void {
    if (lines.length === 0) return;
    for (const line of lines) this.logs.writeLine(line);
    // ONE message for however many lines arrived together. The count is what the parent pays: each
    // message gets its own `[loom] shell:<name>` header when rendered, so twenty echos in one 151-byte
    // read produced twenty headers around twenty single lines — measured — for one turn's worth of
    // information. The lines are joined instead, which is also how they looked on the way out.
    //
    // It cannot batch more than the OS handed over at once: a chunk boundary is where the writer's
    // output actually paused, so this groups what was written together and never waits for more.
    const text = lines.join("\n");
    const parent = this.parent;
    if (!parent || parent.terminal) return; // nobody will read it; the log has it
    parent.inputQueue.push({
      from: this.id,
      name: this.name,
      at: Date.now(),
      kind: "output",
      source: "shell",
      blocks: [{ type: "text", text }],
    });
  }

  async #run(): Promise<void> {
    // Resolve symlinks: on macOS a temp dir is /var/… while Deno checks permissions against the real
    // /private/var/…, so a grant built from the raw path would miss.
    let cwd = this.workdir;
    try {
      cwd = Deno.realPathSync(this.workdir);
    } catch { /* not created yet */ }

    // The same scrubbed environment a repl child gets (`../repl/proc.ts` `inheritableEnv`).
    this.#child = new Deno.Command("/bin/sh", {
      args: ["-c", this.#cmd],
      cwd,
      env: inheritableEnv(this.#home),
      clearEnv: true,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
      // A GROUP OF ITS OWN, so `dispose()` ends the shell and everything it starts with one signal.
      ...OWN_GROUP,
    }).spawn();
    // Registered BEFORE the status is awaited below, so the sweep at the shell's own exit runs first: what
    // the command left in the group dies then, and the pipes it held close with it.
    this.#group = new OwnedGroup(this.#child);
    this.#stdin = this.#child.stdin.getWriter();

    // Read both streams concurrently so a chatty program cannot deadlock on a full stderr pipe.
    // stdout speaks to the agent; stderr goes to the log only — the same split a repl uses, so a
    // program that natters on stderr cannot flood a context window.
    const drained = Promise.all([
      this.#pipe(this.#child.stdout, (lines) => this.#say(lines)),
      // stderr goes to the log a line at a time: nothing reads it as messages, so there is no header
      // to coalesce and a log is easier to grep one line per entry.
      this.#pipe(this.#child.stderr, (lines) => {
        for (const line of lines) this.stderrLog.writeLine(line);
      }),
    ]);
    const status = await this.#child.status;
    // Don't hand off before the last line is delivered — but don't wait FOREVER for it either.
    //
    // `drained` resolves when both pipes hit EOF, and EOF is the last writer closing, not this child
    // exiting. Anything the command backgrounded inherited these fds and keeps them open, so awaiting
    // `drained` unconditionally makes a worker whose command finished in 27ms report `running`
    // until the straggler dies (see `DRAIN_GRACE_MS` for the measurement). A straggler still in the
    // shell's group is SIGKILLed at this exit (`OwnedGroup`), so the timer is left deciding one that left
    // the group (`setsid`, a daemon).
    //
    // Racing is what keeps both properties: the drain is still awaited, so the ordinary case — a
    // command whose output is mid-flight when it exits — delivers every line before the handoff, and
    // the timer only decides the case where the pipe belongs to something we are not waiting for.
    // Relative to child exit, never absolute: nothing is armed while the command is alive.
    let grace: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      drained,
      new Promise<void>((r) => {
        grace = setTimeout(() => {
          // Say it where a reader looking for the missing tail will find it. Not context: the parent
          // hears the lines that DID arrive, and a note about fd inheritance is operator detail.
          this.logs.writeLine(
            `[loom] the command exited but its output pipes were still open after ${DRAIN_GRACE_MS}ms ` +
              `— something it started inherited them. Handing off; later lines go to this log only.`,
          );
          r();
        }, DRAIN_GRACE_MS);
      }),
    ]);
    // Always cleared: a pending timer holds the event loop, which is what would make a short task-mode
    // run hang after its work was done. Same reason `#pipe` disarms in a `finally`.
    if (grace !== undefined) clearTimeout(grace);
    // No `if (this.terminal) return` here. There was one, labelled "purged or reaped mid-run", and
    // the state it named IS reachable — instrumenting it showed it firing with `stopped` when a
    // purge lands mid-command. But it could not be shown to DO anything: `Worker.finish` opens with
    // the same check ("already gone; don't emit a second handoff"), so removing this line changes no
    // observable behaviour and no test can kill it. Mutation-tested to confirm that rather than
    // assumed — the mutant with it deleted passed the whole suite.
    //
    // Deleted rather than kept, because a guard that reads as protection while being unable to fail
    // is worse than no guard: the next reader trusts it and looks no further. The real one is in
    // `finish`, which is where every worker kind gets it.
    this.finish(status.success ? "exited" : "failed", status.code);
  }

  /**
   * Split a stream into lines, with a TIMER for the fragment that never gets one.
   *
   * A newline is the only boundary that can drive this. The two alternatives were measured and both
   * fail: a **flush** is invisible, because a pipe does not preserve flush boundaries (5 flushed
   * fragments arrived as 3 reads, the first fusing three of them); and a **chunk** is unrelated to
   * lines, because it is a pipe buffer — one 200 KB line arrived as 189 chunks of exactly 1024 B with
   * no newline in any of them, while 500 short lines arrived as 68 chunks the first of which held 7.
   * Notifying per chunk would turn one log line into 189 messages, each waking a parked parent, cut at
   * arbitrary bytes mid-character. So: newline is what the PROGRAM intends, and the reader can see.
   *
   * The timer exists because a prompt deliberately withholds that newline — `Password: `, `(gdb) `,
   * `>>> ` all keep the cursor on the line, and that is the case an interactive worker is FOR. Before
   * this, such a prompt sat in `carry` for the process's whole life: measured `logBytes: 0` at t+1.5s
   * on `printf "Password: "; sleep 3`, then delivered fused with the rest at exit.
   *
   * 5 s, and deliberately not shorter: a wrongly split line is silent corruption, where a late prompt
   * is merely late. A well-behaved program ends its lines and the timer never fires, so this costs
   * nothing in the common case. Emitting CLEARS `carry`, so if output does resume on that line it
   * arrives as a second message rather than repeating the first — the alternative is holding it
   * forever, which is the bug.
   */
  async #pipe(
    stream: ReadableStream<Uint8Array>,
    onLines: (lines: string[]) => void,
  ): Promise<void> {
    const dec = new TextDecoder();
    let carry = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disarm = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    // Rearmed on every chunk, so the 5 s is idleness on THIS stream, not an age cap on the fragment.
    const rearm = () => {
      disarm();
      if (!carry) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!carry) return;
        const fragment = carry;
        carry = "";
        onLines([fragment]);
      }, this.#idleFlushMs);
    };
    try {
      for await (const chunk of stream) {
        carry += dec.decode(chunk, { stream: true });
        // Collected per CHUNK, then delivered once: everything the OS handed over in one read was
        // written without pausing, so it belongs together.
        const batch: string[] = [];
        let nl: number;
        while ((nl = carry.indexOf("\n")) >= 0) {
          batch.push(carry.slice(0, nl));
          carry = carry.slice(nl + 1);
        }
        if (batch.length) onLines(batch);
        rearm(); // a leftover fragment starts (or restarts) the clock; a clean split cancels it
      }
    } catch {
      /* closed on kill */
    } finally {
      // Belt and braces, and honestly so: the timer's own `if (!carry) return` already makes a late
      // fire harmless, and the close path below clears `carry` — so dropping this changes no observed
      // behaviour and mutation testing correctly reports it unkillable. It stays because leaving a
      // timer pending on a dead stream keeps the event loop holding a reference to this closure for up
      // to 5 s after the process is gone, which is a leak rather than a bug.
      disarm();
    }
    // Last line without a trailing newline. Clearing `carry` matters for the same reason it matters in
    // the timer: whichever path delivers the fragment must make it unavailable to the other, or a
    // prompt is delivered twice.
    if (carry) {
      const fragment = carry;
      carry = "";
      onLines([fragment]);
    }
  }

  /**
   * Kill the command AND everything it started.
   *
   * `#child` is `/bin/sh -c <cmd>`, so the actual program is a GRANDCHILD, and anything it backgrounds
   * is deeper still. SIGKILL cannot be caught, which is the point — and also why the shell cannot pass
   * it on: it dies instantly and its children are reparented to init and keep running. Measured:
   * `sleep 400 & sleep 401` left 2 of 3 processes alive after `stopWorker()`, and a session that spawned one
   * MCP server per call accumulated 9 orphans across three tool versions.
   *
   * So the shell is spawned as the leader of its OWN process group (`OWN_GROUP`), everything it starts
   * inherits that group, and one `kill(-pid, SIGKILL)` takes them all — no `ps`, and nothing forked during
   * the teardown is missed. This was a `ps` walk (`descendants()` + `killAll()`) until Deno's `detached`
   * was found to `setsid` the child; `../proctree.ts` has the measurement, and why a descendant that
   * leaves the group is left to the doctor rather than walked for here.
   */
  protected async dispose(scan?: ProcScan): Promise<void> {
    // RECORDED, never printed: teardown is parallel across siblings, so a line from in here would
    // interleave into noise and would not be reproducible. The recorder rides on the shared `ProcScan`
    // and the tree is rendered once, at the end — see `loom/shutdown.ts`.
    const record = scan?.report?.begin({
      kind: "shell",
      id: this.id,
      name: this.name,
      parent: this.parent?.id,
      pid: this.pid,
    });
    try {
      this.#stdin?.close();
    } catch { /* already closed */ }
    const pid = this.#child?.pid;
    // BEFORE the kill, and a signal 0 rather than a scan: the difference between "killed" and "already
    // gone" is exactly what someone hunting a leftover process needs to be able to believe.
    const alive = this.#group?.alive() ?? false;
    if (!this.#group?.kill("SIGKILL")) {
      // No group left to signal, or the shell exited first and its group was swept then (`OwnedGroup`: a
      // late `kill(-pid)` could reach a reused id); the leader alone, in case it is a zombie not yet reaped.
      try {
        this.#child?.kill("SIGKILL");
      } catch { /* already dead */ }
    }
    // Reaped before the record says so — the walk's `ps` used to be this method's only await, so the stop
    // returned with the shell not yet collected; a SIGKILLed leader's status settles at once.
    await this.#child?.status.catch(() => {});
    record?.done({
      ending: endingFor(pid, pid === undefined ? undefined : alive),
      pid,
      group: true,
    });
    this.logs.close();
    this.stderrLog.close();
  }
}
