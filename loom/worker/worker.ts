// Worker — the base every worker kind shares: an id, a workdir, ONE input
// queue, ONE public output buffer (the one its parent drains), children, and a
// derived status. See loom-hq/docs/object-design.md §1.
import { InputQueue } from "./input_queue.ts";
import { logBytesOf, LogSink, OutputBuffer } from "./output.ts";
import { join, resolve } from "@std/path";
import type { ContentBlock, McpLayer, Message, WorkerId, WorkerStatus } from "./types.ts";
import type { SendScope } from "../blocks.ts";
import { ProcScan } from "../proctree.ts";
import { settleAll } from "../teardown.ts";
import { compressAgentFolder } from "../run_gzip.ts";
import type { HomeArg } from "../home.ts";
import type { WorkerKind } from "../provenance.ts";

/**
 * HOW LONG A RUN THAT HAS NOTHING LEFT TO SAY WAITS FOR WORK OF ITS OWN — the quiescence grace.
 *
 * `read()` ends an `endOnIdle` worker (a task-mode root, and only ever a root) the moment it parks
 * IDLE, which is what makes `rollout.run()` resolve exactly once. AND IDLE IS NOT REACHED WHILE MY OWN
 * WORK IS STILL GOING: `AgentWorker.hasLiveWork` is true while any of my repls is mid-exec, so a
 * PROMOTED exec — one that already outran its wait window, whose value "will arrive later as a message"
 * — parks me instead. That is deliberate and load-bearing (`tests/rollout_e2e_repl_test.ts` holds it:
 * a slow exec IS promoted, and its value wakes the run for one more turn).
 *
 * AND IT WAS UNBOUNDED — TWICE OVER, and the second one was an omission rather than a decision. A body
 * that never settles (`await new Promise(() => {})`) sends no message and never ends, so the park was a
 * promise nobody resolves. Measured on 5a7aed3 through the real CLI: a run whose final answer was on
 * disk at 121.9s was still alive at 200s, and nothing else ended it before the time limit loom had then (3600s) — which
 * then reports a TIMEOUT, exit 1, with the answer already written. A gym paid an hour for a trial that
 * had answered, and scored it as a failure.
 *
 * AND THE FIRST GRACE WAS ARMED ONLY FOR WORK OF THE ROOT'S OWN (`hasLiveWork && #childrenIdle()`), on
 * the reading that a delegation will hand off and the run's time limit (since deleted) is its bound. Neither half survives a run
 * that has ANSWERED. A child spawned from a repl has NO clock of its own — `Rollout.spawn` arms one only
 * when the spawner passed `ttlSec`, and `startWorker.shell` passes none — so a run-wide clock was not the
 * child's bound, it was the HARNESS FAULT this grace exists to avoid. Measured 2026-10-19, card
 * t20261019-092208-0ddc, the same CLI shape with `startWorker.shell('bg', 'sleep 100000')` as the child
 * instead of a repl exec: the answer was on disk at 1.8s and the process lived to 21.4s = a 20 s time limit,
 * exit 1, the answer thrown away — the very ending the grace had been added to remove. And what a
 * child's handoff is FOR is to wake the run for ONE MORE TURN; the grace bounds the WAIT and does not
 * touch the waker, so a child that speaks inside the window wakes the run exactly as before.
 *
 * TWO MINUTES, and the BOUND matters more than the number. A run that has ANSWERED holds the RUN for
 * work that has not spoken, and not indefinitely: the answer is the deliverable, and every second past
 * it is a second the run is scored on the clock instead. For an exec the justification is sharpened — it
 * has already had a full wait window in which loom was willing to hold a TURN for it (`REPL_MAX_WAIT_MS`,
 * `repl/repl.ts`) — and for a CHILD there has been no such window. That is why the number is REUSED
 * rather than retyped: the question is one ('how long after my answer may something still going wake
 * me?'), `REPL_MAX_WAIT_MS` is the harness's answer to it elsewhere, and a second arbitrary number two
 * lines away would be a second thing to keep true. Every value in this range is equally arbitrary, which
 * `REPL_MAX_WAIT_MS` says of itself — and what the number buys either way is the difference between work
 * that was still going to speak (it lands well inside this) and work that was not (the run ends on its
 * answer instead of on the clock).
 */
export const QUIESCE_GRACE_DEFAULT_MS = 120_000;

/**
 * The grace in force for this worker: the `Rollout`'s own number when it has one (the seam a test uses
 * — the same shape as `replWaitMs` and `replMaxWaitMs`), else `LOOM_QUIESCE_GRACE_MS`, else the shipped
 * default. The environment is the only door a SPAWNED loom has, which is what lets a test assert that
 * the PROCESS returns rather than that a promise does; `LOOM_QUIT_GRACE_MS` (`session.ts`) exists for
 * exactly that reason, and is read the same way.
 *
 * Read at CALL time rather than at module load, so a test can set it around the one park it is
 * measuring instead of at import. A junk or non-positive value falls back to the default — a typo must
 * not be a way to disable a bound, because the failure it protects against (a run that never returns)
 * is invisible until someone is waiting on it.
 */
export function quiesceGraceMs(override?: number): number {
  if (override !== undefined) return override;
  const raw = Deno.env.get("LOOM_QUIESCE_GRACE_MS");
  if (raw === undefined || raw === "") return QUIESCE_GRACE_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : QUIESCE_GRACE_DEFAULT_MS;
}

export interface Describe {
  id: string;
  name: string;
  /**
   * WHICH KIND of worker this is. Sent since 2026-09-22, when it was found declared and never emitted.
   *
   * The class has always known: `Worker.kind` is `abstract`, so every subclass names itself, and
   * `session.ts` already branches on it. `describe()` simply did not put it on the wire, while the
   * repl's own copy of this shape (`repl/js_repl.ts`) DECLARED `kind: string` — so repl code reading
   * `w.kind` got `undefined` and no error, and the only way to tell a shell worker from an agent was
   * the inference recorded on `cmd` and `usage` below: guess from which optional fields are present.
   * A declared field nothing populates is a lie to every reader, and this one was declared twice.
   *
   * This is the field the old apps design called `.type` (tracking:apps-one-namespace). Its values are
   * `WorkerKind` — the SAME type a handoff's `worker` and a notice's `about.kind` are
   * (`../provenance.ts`), so the kind a status row names and the kind a stored notice is about cannot
   * drift. It used to be coupled to the `[loom] kind:name` TEXT prefixes by a comment asking them to
   * match; now the compiler does it. The point of sending it is that the inference above can then be
   * deleted rather than extended to four kinds.
   */
  kind: WorkerKind;
  status: WorkerStatus;
  depth: number;
  pid?: number;
  children: string[];
  /** Seconds since the last handoff. Absent before the FIRST one, where it has no meaning — and
   * `status` narrows to `thinking` when the only thing outstanding is the model. */
  quietForSec?: number;
  /** Processes this child may hold — what its parent reserved for it. */
  procBudget: number;
  /**
   * This worker's FOLDER — everything it wrote and everything below it, one `cd` from the whole story.
   * "What is happening" is `ls`: `log/handoff.log` is what it said upward, `repl/<name>/stdout` is
   * what a repl of its printed, `agents/<name>/` are its children, `trace/trace.jsonl` its
   * conversation. `loom/layout.ts` holds the tree.
   *
   * One field, not a path per artifact: the old `logPath` named a single file and a repl's output
   * went to a DIFFERENT one, named by a convention you had to already know — so an empty advertised
   * file read as "hung" while the real output sat elsewhere. A folder has nothing to pick wrong.
   */
  logDir: string;
  /** Bytes under `logDir`, EXCLUDING nested worker folders — a child's output is its own entry's
   * number, and counting it here would report the same bytes at every level of the tree. */
  logBytes: number;
  /** The command line, for a process worker. Absent for an agent — it has a task, not a command. */
  cmd?: string;
  /** Token cost, for an agent worker that made provider calls. Absent for a shell worker,
   * which makes none — so its presence also tells you what kind of worker this was. */
  usage?: {
    turns: number;
    input: number;
    output: number;
    cacheRead: number;
    /**
     * Tokens written INTO the prompt cache, which is not a free side effect: a write bills at 1.25x on
     * Anthropic, so a call that writes a large prefix and reads none of it costs more than one with caching
     * off. Kept because without it a run's cost cannot be derived from its own numbers — the gap that hid a
     * compaction fork writing ~200k tokens per run and reading 3% of them
     * (tracking:compaction-fork-misses-the-prompt-cache).
     */
    cacheWrite: number;
    lastInput: number;
    llmMs: number;
    execMs: number;
  };
}

export interface WorkerInit {
  id: WorkerId;
  name: string;
  workdir: string;
  token: string;
  parent?: Worker;
  /**
   * WHOSE HOME this worker reads a person's per-user files under (`../home.ts` `HomeArg`), and today
   * that is one file: `~/.loom/pii.json`, the list of values that must not leave the machine
   * (`../pii.ts`). Told, never looked up, for `RolloutOptions.home`'s reason: a test names the home it
   * means instead of moving the process-wide HOME, and a sub-agent is handed the RUN's home rather than
   * its own workdir's.
   */
  home?: HomeArg;
  /**
   * Going idle ENDS this worker: `read()` returns null instead of parking, so `run()` resolves exactly
   * once. Derived from the run's `mode` in one place (`rollout.ts`, where the root is built) and set for
   * a TASK-mode root only — an interactive root and every sub-agent, whatever the mode, park and wait to
   * be woken. Worker-scoped on purpose, which is why it is not called `mode`.
   */
  endOnIdle?: boolean;
  /**
   * HOW LONG THIS WORKER'S PARK MAY LAST — `read()`'s quiescence grace, in ms. See `quiesceGraceMs()`
   * for what it bounds and why. A TEST SEAM, like `replWaitMs` and `replMaxWaitMs`: two minutes of wall
   * clock is not a test, and a test that waits it out is a test of the constant rather than of the bound.
   *
   * Unset — every worker but a task-mode root, and every production run — means NO OPINION, and the
   * grace then comes from the environment or from the shipped default.
   */
  quiesceGraceMs?: number;
  /**
   * The MCP layer, so a worker can ask what its own servers cost and close them when it dies.
   *
   * Handed down from the `Rollout` that built this worker (`bridge.mcp`, installed by `Session`), not
   * looked up: a worker must be able to answer `procSpent` without knowing the harness's shape. Unset
   * in a `Rollout` with no `Session` — most of the suite — and then a worker simply holds no servers.
   */
  mcp?: McpLayer;
  /**
   * A provider error that outlived its retry budget ENDS this worker with exit 1, instead of being
   * handed back to be retried.
   *
   * Set from the same place and today by the same test (`mode === "task"`), but a SEPARATE field
   * because it is a separate question: this one is about what a 503 MEANS, not about when a loop ends.
   * It used to read `endOnIdle`, so two runs of one task could differ on a rate limit — one exiting 1,
   * the other waiting for a human — with nothing in the code naming that as a decision.
   */
  fatalOnProviderError?: boolean;
  /**
   * How many live subprocesses this worker may account for: its own repls plus
   * the budgets of its live children. Reserved from its parent's budget for as long as
   * it lives, so the root's budget is the whole rollout's ceiling.
   *
   * A shell worker costs exactly 1 and can spawn nothing, so its budget is 1 by
   * definition. An agent needs at least 1 for its own repl, which is what makes a
   * budget-1 agent a leaf by construction rather than by rule.
   */
  procBudget?: number;
  /** Context budget per payload: past this, output spills to a file + preview. */
  maxInlineBytes?: number;
  maxInlineImages?: number;
  /** MY FOLDER, already created — `<parent's folder>/agents/<name>/` for a sub-agent, `<run>/root/`
   * for the root. Made by whoever spawns me (the `Rollout`), because only it knows where the parent's
   * folder is; a worker that derived its own would have to know the layout twice. */
  logDir: string;
  /**
   * MY LOOM FOLDER — where my workdir library lives (`<loomDir>/library`). Told, never searched for:
   * the root's is `<workdir>/.loom` (a human runs loom in the folder whose `.loom` it means), and a
   * sub-agent's is whatever its parent passed as `startWorker.agent(..., { loomDir })`, else the
   * parent's own — handed down at spawn time exactly as `logDir` is. Omitted: `<workdir>/.loom`.
   */
  loomDir?: string;
  /**
   * KEEP MY FINAL FILES GZIPPED (`../run_gzip.ts`): set by a SESSION's rollout, whose folders are a run that
   * every reader opens in either form. A bare `Rollout` (every test, a tool) leaves its files plain, so what
   * a test reads back does not depend on whether a loom run happens to sit above its temp dir.
   */
  compressFinal?: boolean;
}

/** What a worker's turns cost. Named, because the rollout sums these across the tree. */
export type Usage = NonNullable<Describe["usage"]>;

/** Suppress an all-zero block, but not a run that spent time without reporting tokens. */
function usageWorthReporting(u: Describe["usage"]): boolean {
  return !!u && !!(u.turns || u.llmMs || u.execMs);
}

export abstract class Worker {
  readonly id: WorkerId;
  readonly name: string;
  readonly workdir: string;
  readonly token: string;
  readonly parent?: Worker;
  readonly depth: number;
  readonly children: Worker[] = [];
  /**
   * Things the HARNESS did to me that I could not have asked for and must be told about.
   *
   * Drained into the meta block of the exec that triggered them, so the notice is synchronous with its
   * cause rather than arriving a turn later. Eviction is the founding case: `Rollout.#makeRoom` stops one
   * of my idle children to fit a spawn, and before this the notice it builds was DISCARDED — the child
   * vanished and nothing said why. That tracking entry was DELETED when the bug closed (`7227bb4`) rather
   * than moved to `bugs/merged/`, so `git show 7227bb4^:docs/tracking/bugs/wip/eviction-notice-is-built-then-discarded.md`
   * is where the record is — cited as a commit because a path that no longer resolves teaches a reader nothing.
   *
   * Not an `inputQueue` message: that would arrive at the next turn boundary, after the agent had already
   * acted on a worker listing short by one. Not a throw either — eviction is what makes `maxProcesses` a
   * cap rather than an error.
   */
  readonly harnessNotices: string[] = [];

  readonly inputQueue = new InputQueue();
  /** MY FOLDER: everything I wrote, my conversation, and my children's folders inside it. See
   * `loom/layout.ts` for the tree. */
  readonly logDir: string;
  /** `WorkerInit.compressFinal`: whether my release, and my compactions, keep my final files gzipped. */
  readonly compressFinal: boolean;
  /** `WorkerInit.loomDir`, resolved: always absolute, so a child can inherit it as it stands. */
  readonly loomDir: string;
  readonly logs: LogSink;
  /** PUBLIC buffer — what my parent gets from me. Not necessarily my Repl's. */
  readonly output: OutputBuffer;

  endOnIdle: boolean;
  /** See `WorkerInit.fatalOnProviderError`. Not mutable: only `endOnIdle` has a reason to change
   * mid-run (`Session.end()` — "no more input"), and an error policy has none. */
  readonly fatalOnProviderError: boolean;
  readonly procBudget: number;
  /** See `WorkerInit.mcp`. */
  readonly mcp?: McpLayer;
  lastHandoff?: Extract<Message, { kind: "handoff" }>;
  /** Resolves when this worker's loop or program has settled. Nobody *awaits a
   * child* through this — it is how the rollout learns the root finished. */
  readonly done: Promise<void>;
  #settle!: () => void;

  /**
   * My LIFECYCLE, one field: `running -> stopping -> terminal`. `stopping` is the phase `stop()` enters
   * at its top and leaves only once my children have stopped, because their teardown handoffs land in my
   * queue first and must not wake me into a turn (f9153ff: one billed request per teardown). `finish()`
   * may still end me from `stopping`. The terminal STATUS rides on the terminal phase, so "stopping but
   * already terminal" and "terminal with no status" are unrepresentable.
   */
  #phase: { is: "running" } | { is: "stopping" } | { is: "terminal"; status: WorkerStatus } = {
    is: "running",
  };
  #handedOff = false;
  /** When I was built, for the ONE reader that asks how long I have been ALIVE — see `aliveForSec`. */
  readonly #startedAt = Date.now();
  /** `WorkerInit.quiesceGraceMs` — no opinion when unset, as `quiesceGraceMs()` explains. */
  readonly #quiesceGrace?: number;
  /** Set while parked, so stop()/reaping can release a blocked read(). */
  #wake?: () => void;
  /** The last `read()`'s `awaitUser`: in `read(true)` only my principal's message wakes me (`#queuedWakesMe`). */
  #awaitingPrincipal = false;

  /** `logFile` is RELATIVE to my folder — `log/handoff.log` for an agent (`layout.AGENT_LOG`),
   * `stdout` for a shell worker, which holds its two streams and nothing else. Relative and never
   * absolute, so no subclass can put its log outside the folder it owns. */
  constructor(init: WorkerInit, logFile: string) {
    this.id = init.id;
    this.name = init.name;
    this.workdir = init.workdir;
    this.token = init.token;
    this.parent = init.parent;
    this.depth = init.parent ? init.parent.depth + 1 : 0;
    this.endOnIdle = init.endOnIdle ?? false;
    this.#quiesceGrace = init.quiesceGraceMs;
    this.fatalOnProviderError = init.fatalOnProviderError ?? false;
    this.procBudget = Math.max(1, Math.floor(init.procBudget ?? 1));
    this.mcp = init.mcp;
    this.logDir = init.logDir;
    this.compressFinal = init.compressFinal === true;
    this.loomDir = resolve(init.loomDir ?? join(init.workdir, ".loom"));
    this.logs = new LogSink(join(init.logDir, logFile));
    this.output = new OutputBuffer(this.logs, init.maxInlineBytes, init.maxInlineImages);
    this.done = new Promise<void>((resolve) => this.#settle = resolve);
    init.parent?.children.push(this);
  }

  /**
   * Derived, never stored. The split that matters is between the two non-running
   * states: `parked` means *I* have stopped but work continues below me, `idle`
   * means my whole subtree has stopped. Only `idle` may be evicted at the process cap
   * or end a rollout — acting on a parked worker would orphan its working children.
   */
  get status(): WorkerStatus {
    if (this.#phase.is === "terminal") return this.#phase.status;
    // Above "running" because both are true inside a `wait()` — a tool call is open, so nothing has
    // handed off, but nothing is being computed either, and reporting "running" there is what made a
    // long delegation look like a hang. Below the terminal `#phase`: a stopped worker is not waiting.
    if (this.waiting) return "waiting";
    if (!this.#handedOff || this.#queuedWakesMe()) {
      // `thinking` is a NARROWER running, not a peer of it: the only thing outstanding is the model.
      // It was an `activity` field beside this enum, which is what let the row and describe() disagree
      // about one worker 18 ways; a caller asking "can this progress without me" gets one answer now.
      return this.thinking ? "thinking" : "running";
    }
    // MY OWN live work means I am still working, and that is not what `parked` says. `parked` is
    // documented as "I stopped producing, but a DESCENDANT is still working", so reporting it for a
    // promoted exec of my own blamed my work on a child that may not exist. Reported from the CLI:
    // "parked · 3 repls · procs 4/24" while the agent was running commands and producing output.
    //
    // `#quiet()` already consults `hasLiveWork`, which is why this never wrongly read `idle` — the
    // reaper and rollout-end were always safe. The gap was the fall-through: everything that was not
    // idle became parked, with nothing routing my own exec back to `running`.
    if (this.hasLiveWork) return "running";
    return this.#quiet() ? "idle" : "parked";
  }

  /**
   * Deliberately idle: parked in a `wait()` of my own asking — not working, not stopped.
   *
   * Only an agent can be, so the base is `false`. It feeds `status` rather than being reported
   * beside it: one question, one answer. `SystemStatus` carried its own `waiting` boolean that the
   * CLI combined with this enum, which is two derivations of one fact — and it let `describe()` say
   * "running" about the very worker the status line called "waiting".
   */
  get waiting(): boolean {
    return false;
  }

  /**
   * Work of my own that is still going, even though I have stopped producing — for an
   * agent, an exec that outran its wait and was promoted (loom-design §5). It makes me
   * `parked` rather than `idle`, which is the difference between "wait for it" and
   * "reap me / end the rollout": promoting an exec must not let the run finish under it.
   *
   * A *pending callback* with no exec in flight is deliberately NOT live work — the
   * harness cannot see one, and pretending otherwise is the leaky abstraction §7 refused.
   */
  protected get hasLiveWork(): boolean {
    return false;
  }

  /**
   * Is something queued that my park will wake on? Anything at all, normally; only my principal's message
   * while I am parked in `read(true)` — the queued push that park is ignoring must not make me read
   * `running`, or a driver would wait out a "turn in flight" (`Session.end`) that never started.
   */
  #queuedWakesMe(): boolean {
    return this.#awaitingPrincipal
      ? this.inputQueue.peek().some((m) => this.#fromPrincipal(m))
      : this.inputQueue.length > 0;
  }

  /** Every child of mine has stopped progressing — the CHILD half of `#quiet()`, and a getter of its
   * own because `read()`'s grace asks precisely that alone: is my own work the only thing left? */
  #childrenIdle(): boolean {
    return this.children.every((c) => c.terminal || c.status === "idle");
  }

  /** True when nothing under me — or in me — can progress without new input. Recursive
   * via child.status, so one idle child whose own child is running keeps me parked. */
  #quiet(): boolean {
    return !this.hasLiveWork && this.#childrenIdle();
  }

  get terminal(): boolean {
    return this.#phase.is === "terminal";
  }

  /** Where I am in my lifecycle. Only `running` may start a turn: see `#phase`. */
  get phase(): "running" | "stopping" | "terminal" {
    return this.#phase.is;
  }

  /**
   * Seconds since I stopped producing — how long-idle a worker is, for eviction.
   * Read off the last handoff, because emitting one IS the moment I went quiet;
   * a separate timestamp would just be a second copy of `lastHandoff.at`.
   *
   * `undefined` ONLY before the first handoff, where "how long quiet" has no meaning yet. There is no
   * "how long alive" field to fall back on any more: `ageSec` was emitted into `meta.json` and read by
   * nothing, and was deleted 2026-09-23. Eviction reads this, so a worker still on its first turn must
   * not look evictable.
   */
  get quietForSec(): number | undefined {
    if (!this.#handedOff || !this.lastHandoff) return undefined;
    return (Date.now() - this.lastHandoff.at) / 1000;
  }
  /**
   * Seconds since I was BUILT — how long I have been alive, where `quietForSec` says how long I have
   * been silent. One reader, and it is why this exists: `Rollout.#reportLeftRunning` names the work a run
   * ends past its quiescence grace, and a child that has never handed off has no `quietForSec` to report
   * — `undefined` before the first handoff, by design, because 'how long quiet' has no meaning yet. 'How
   * long it had been going' does.
   *
   * A GETTER rather than a wire field, deliberately: nothing on the wire reads it, and this reader is the
   * only one it has.
   */
  get aliveForSec(): number {
    return (Date.now() - this.#startedAt) / 1000;
  }

  /**
   * What `running` will not tell you: THINKING or EXECUTING.
   *
   * `status` answers "can this progress without me", which is what eviction and rollout-end need, and
   * it is deliberately coarse: `running` means only "has not handed off yet", so `waiting`, `parked`
   * and `idle` are all unreachable for a worker still on its first turn. Asked "why has this been
   * running for 18 minutes" the record therefore had no answer, and the only way to tell a stuck
   * worker from a busy one was `ls -l` on its log — the guessing `describe()` exists to replace.
   *
   * Measured on the sub-agent that prompted this: 82.5% of 1,092 s wall inside provider calls, with
   * `execMs` advancing 96 ms in a 20 s window. Thinking hard, running almost no code, and
   * indistinguishable from wedged.
   *
   * Derived from state that already exists, not a new field to keep in sync: an in-flight provider
   * call in `AgentWorker`, and `hasLiveWork` for a promoted exec. Base is `undefined` — a shell
   * worker is its process and has neither.
   */
  /**
   * Is the ONLY thing in flight the provider call?
   *
   * False in the base, and that is right for a `ShellWorker`: it has no provider call to be inside,
   * so it is plainly `running` until it is terminal. Overridden by `AgentWorker`.
   *
   * It OUTRANKS live work in `status`, and that is the deliberate part: when both are true the exec
   * has been promoted, so it is not what the turn is waiting on, and the busy subprocess is reported
   * beside the word anyway (the row's "N mid-exec" count). `AgentWorker.thinking` carries the whole
   * argument.
   */
  get thinking(): boolean {
    return false;
  }

  /**
   * What I have spent of my budget: my own live repls plus the WHOLE budget of
   * each live child. A child's budget is **reserved, not metered** — one holding 4 costs
   * me 4 even if it uses 1, which is what makes its 4 a promise rather than a hope. It
   * comes back when the child goes **terminal** (not when it is purged: a record holds no
   * process), so a long run can spawn many sub-agents in sequence.
   *
   * `replCount` is 0 here and overridden by AgentWorker — only an agent owns repls.
   *
   * **An MCP server is the third term, added 2026-09-22, and it was free until then.** It is a child
   * process of the harness, spawned more privileged than the repl that asked for it, and `#makeRoom`
   * never saw it: global name-uniqueness was the only thing bounding duplication (one `slack` per run,
   * by accident). Per agent that bound is gone, so this is what stops three children with `procBudget:
   * 2` from holding twelve servers between them. One summation point, so the repl path, the spawn path
   * and the mount path cannot disagree about what is spent.
   */
  get procSpent(): number {
    let n = this.replCount + (this.mcp?.count(this) ?? 0);
    for (const c of this.children) if (!c.terminal) n += c.procBudget;
    return n;
  }

  /** Room left in my own budget. Local by construction: a spawn fails because of what I
   * spent, never because of what a cousin elsewhere in the tree did. */
  get procFree(): number {
    return this.procBudget - this.procSpent;
  }

  /** Live repls I own. Only an agent has any. */
  get replCount(): number {
    return 0;
  }

  /** Every live worker in my subtree, me included. */
  subtree(): Worker[] {
    return [this as Worker, ...this.children.flatMap((c) => c.subtree())];
  }

  /**
   * THE handoff: flush my public buffer and enqueue ONE message upward carrying
   * both the output and why I stopped. Observed, never called by agent code —
   * the runtime does it when a worker stops producing.
   *
   * Nothing is passed in but an exit code: "am I finishing" is the terminal `#phase` (set by
   * finish() before it calls here), and the reason I stopped IS my status, which is
   * derived. Setting #handedOff first is what makes that status read parked/idle
   * rather than running.
   */
  protected emitHandoff(code?: number): void {
    this.#handedOff = true;
    const status = this.status;
    // A terminal handoff promotes a trailing unterminated line — nothing more is
    // coming. A parked one keeps it, since the next write may complete it.
    const flushed = this.output.flush();
    const msg = {
      from: this.id,
      name: this.name,
      at: Date.now(),
      kind: "handoff" as const,
      worker: this.kind,
      status,
      ...(code === undefined ? {} : { code }),
      ...flushed,
    };
    // A root has no parent, so its handoff goes straight to the rollout. A terminal
    // parent should be impossible (finish() cascades), but pushing into a queue
    // nobody will read is silent loss, so say so in the log rather than pretend.
    // A STOPPING parent still takes it: that is where a child's teardown handoff has to land.
    const parentGone = this.parent?.phase === "terminal";
    if (parentGone) {
      this.logs.writeLine(
        `[loom] handoff dropped: parent ${this.parent!.id} is ${this.parent!.status}`,
      );
    }
    const handoff = this.parent && !parentGone
      ? this.parent.inputQueue.push(msg)
      : { ...msg, seq: 0 };
    this.lastHandoff = handoff;
    // A CALLBACK THAT THROWS MUST NOT TAKE THE RUN DOWN. `finish()` calls this BEFORE `#settle()`,
    // `release()` and the child cascade, so a throw here skips the teardown as well as ending the
    // process: measured 2026-10-09, an ENOSPC inside the root conversation save threw through here,
    // out of `finish()` and out of loom, and six sub-agents and five worktrees of uncommitted work
    // went with it. The handoff HAS happened either way — the queue push and `lastHandoff` above — so
    // what a throw costs is a notification, reported loudly rather than swallowed.
    try {
      this.onHandoff?.(handoff);
    } catch (e) {
      const line = `[loom] handoff callback failed: ${e instanceof Error ? e.message : String(e)}`;
      this.logs.writeLine(line);
      console.error(line);
    }
  }

  /** Set by the rollout for the root, so the CLI can render/return its handoffs. */
  onHandoff?: (h: Extract<Message, { kind: "handoff" }>) => void;

  /**
   * The ONE blocking read, and **agents only** — a shell worker has no loom surface and
   * so never reads; it hands off exactly once, when its program ends.
   *
   * Non-empty queue → return it. Empty → hand off (that flush IS the handoff), park,
   * and resolve when something arrives.
   *
   * Returns null when going idle ends the rollout (a task-mode root) or the worker was
   * stopped while parked — either way the caller stops looping.
   */
  async read(awaitUser = false): Promise<Message[] | null> {
    // `awaitUser` says WHO has to speak, not WHEN: after an interrupt, and a no-task root's first read.
    //
    // The mechanism is a REFILL RATE, not a static property, and an earlier version of this comment said
    // "always has handoffs in its queue", which overstates it. What is true: a child hands off every time
    // it parks (`emitHandoff`), and a promoted exec delivers its value as a message, so an agent with a
    // live child or a live exec has machine messages arriving CONTINUOUSLY. Combine that with the drain
    // below returning without parking whenever anything is queued, and an interrupted loop restarts
    // itself before you can press the key again: the abort lands, a queued handoff starts the next
    // provider call, and every press aborts a DIFFERENT call while the prompt never comes back.
    //
    // This was a SEQ MARK (`after?: number`) and the mark was the bug: "newer than everything queued"
    // also skipped what the user had typed before pressing Ctrl-C, stranding it until something newer
    // arrived. Asking who spoke has no ordering to get wrong. Nothing is dropped either way — the
    // queue holds it and the drain below takes everything once we do wake.
    this.#awaitingPrincipal = awaitUser; // before `emitHandoff`, so the handoff and `status` agree
    const ready = awaitUser ? [] : this.inputQueue.drain();
    if (ready.length) {
      this.#resume();
      return ready;
    }
    this.emitHandoff();
    // Only end when genuinely idle: parked means a descendant is still working, and
    // a task-mode root must outlive its children.
    if (this.endOnIdle && this.status === "idle") return null;
    // THE GRACE, armed for exactly the state that line just refused to end on: my turn is over and
    // something under me is STILL GOING — work of my own that has not spoken, or a CHILD I delegated to
    // (`QUIESCE_GRACE_DEFAULT_MS` above carries the measurement for the child case; this condition used
    // to exclude it, and that exclusion was the defect). What the grace does NOT do is drop a child's
    // voice: `#parkUntilReady` still settles on a message, so a child that speaks inside the window
    // wakes me for one more turn, exactly as before.
    const outstanding = this.hasLiveWork || !this.#childrenIdle();
    const grace = this.endOnIdle && outstanding ? quiesceGraceMs(this.#quiesceGrace) : undefined;
    const abandoned = await this.#parkUntilReady(awaitUser, grace);
    this.#wake = undefined;
    // WHAT THE RUN IS ABOUT TO LEAVE. `close()` stops it either way — the grace decides only whether
    // it was waited for first — and the report comes from the ROLLOUT, which can name the work.
    if (abandoned) return null;
    // Stopped while parked — or STOPPING, woken by my own children's teardown handoffs, which must not
    // start a turn (f9153ff). They stay queued, so nothing a child said is dropped.
    if (this.#phase.is !== "running") return null;
    this.#resume();
    return this.inputQueue.drain();
  }

  #resume(): void {
    this.#handedOff = false;
  }

  /**
   * Resolves when a message arrives or `stop()` releases us; `read()` asks `#phase` which it was.
   *
   * There is no idle timer. An earlier version reaped an idle worker after
   * `idleTtlSec`, which turned out to duplicate eviction: both target exactly the
   * `idle` workers, one on a clock and one at the `maxProcesses` cap. Eviction is the
   * one that has to exist (it is what makes room), so the clock went — along with a knob
   * whose single number meant three unrelated things.
   */
  /**
   * Is this from whoever I ANSWER TO — the user for a root, my parent for a sub-agent?
   *
   * The interrupt path resumes only for that. What it excludes is the traffic that made Ctrl-C useless: a
   * child's handoff, and my own promoted exec output. `Worker.send` has recorded the answer all along —
   * `from` defaults to `"user"`, and every machine sender passes a worker id (`bridge.ts:284` sends to a
   * child as `target.send(text, caller.id, caller.name)`).
   *
   * **`kind` cannot serve here.** A promoted repl result and a child parking are BOTH `kind: "input"`
   * (`rollout_surface_test.ts` pins exactly that), so keying on kind treats a subprocess as a person and
   * reintroduces the original bug. That version was written and the gate caught it.
   *
   * **Why the PRINCIPAL and not just `"user"`** (Xiaohu's question, and it improved this): an interrupted
   * sub-agent is right to hand off — and it already does, because `read()` calls `emitHandoff()` before it
   * parks. But a parent reviving it sends `from: <parent id>`, which a `"user"`-only test would never
   * match, so the child would hand off correctly and then be unrevivable. Unreachable today (`interrupt()`
   * has one caller, `session.ts:410`, and it only reaches the ROOT) — but this costs nothing and removes a
   * trap if a cascade is ever added.
   *
   * For a root `parent` is undefined, so this IS `from === "user"` — which is why it leaves the existing
   * interrupt tests untouched. A topology version ("not me, not one of my children") was written and
   * REVERTED: two tests fabricate `from: "w-9"` to stand in for a child with no such child existing, so
   * "not my child" read those as outside and restarted the turn — the very bug being fixed.
   */
  #fromPrincipal(m: Message): boolean {
    return m.kind === "input" && m.from === (this.parent ? this.parent.id : "user");
  }

  #parkUntilReady(awaitUser = false, graceMs?: number): Promise<boolean> {
    // stop() must still be able to release us: an unresolved read() leaves a parked
    // agent's loop suspended on a promise nothing else will resolve. The GRACE is the third arm, and
    // it answers whether it was the grace that ended the park — that caller ends the run, not the turn.
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (abandoned: boolean) => {
        // ALWAYS cleared, whichever arm won: a pending timer holds the event loop for its whole
        // duration — the trap `start()` documents for its progress `ticker`, and here it would turn a
        // run that ended in 10ms into one that exits two minutes later.
        if (timer !== undefined) clearTimeout(timer);
        resolve(abandoned);
      };
      this.#wake = () => settle(false);
      const ready = awaitUser
        ? this.inputQueue.whenMatching((m) => this.#fromPrincipal(m))
        : this.inputQueue.whenReady();
      ready.then(() => settle(false));
      if (graceMs !== undefined) timer = setTimeout(() => settle(true), graceMs);
    });
  }

  /**
   * An instruction from a parent or the user; revives me if parked.
   *
   * Throws if I am terminal, rather than queueing into a mailbox nobody will ever
   * read. A parked or idle worker still holds its repl and can be revived; a
   * finished one cannot, and the sender needs to hear that instead of watching the
   * message disappear.
   */
  send(
    text: string,
    from: WorkerId | "user" = "user",
    name = "user",
    blocks: ContentBlock[] = [],
  ): void {
    if (this.#phase.is === "terminal") {
      throw new Error(`${this.id} (${this.name}) is ${this.#phase.status} — it cannot be sent to`);
    }
    this.inputQueue.push({
      from,
      name,
      at: Date.now(),
      kind: "input",
      text,
      ...(blocks.length ? { blocks } : {}),
    });
  }

  /**
   * What this worker may ATTACH to a send it makes — its read roots, the cap, its log — or `null` when it
   * has no repl to send from. The bridge checks a `stdin` or task's attachments against this, since the
   * sender is the one whose sandbox proved the file (`inputOf` in `../blocks.ts`).
   */
  sendScope(): SendScope | null {
    return null;
  }

  protected finish(status: Extract<WorkerStatus, "exited" | "failed">, code?: number): void {
    if (this.#phase.is === "terminal") return; // already gone; don't emit a second handoff
    this.#phase = { is: "terminal", status };
    this.emitHandoff(code);
    this.#settle();
    // Terminal means the process is gone and the log is closed. Releasing only in
    // stop() leaked a live Repl subprocess and an open file handle for every worker
    // that ended on its own (a program returning, a budget spent, a crash).
    this.release();
    // Children cannot outlive me: their handoffs go to MY queue, which nobody will
    // read again, and a terminal parent counts as quiet — so the rollout could end
    // while they were still working and their output would be discarded. Same
    // cascade stop() does, for the same reason.
    for (const c of [...this.children]) {
      // Fire and forget: a child whose stop throws is still going down, and the cascade must reach the rest.
      if (!c.terminal) c.stop().catch(() => {});
    }
  }

  /** Set once, by `release()`; its PRESENCE is what "released" means — there is no second flag to agree with it. */
  #releasing?: Promise<void>;

  /** True once the process + file handle have been given up (not necessarily reaped
   * yet — see `releasing`). */
  get released(): boolean {
    return this.#releasing !== undefined;
  }

  /** Resolves when the release has actually completed; `close()` awaits it. */
  get releasing(): Promise<void> {
    return this.#releasing ?? Promise.resolve();
  }

  /** Idempotent: drop the process and the file handle. Keeps id/log path/records,
   * which is what makes a terminal worker still answerable via describe(). */
  protected release(scan?: ProcScan): void {
    if (this.#releasing !== undefined) return;
    // finish() is synchronous, so this cannot be awaited here; `releasing` exposes it
    // for anyone who needs the process to be gone rather than merely doomed.
    //
    // **A SERVER DIES WITH ITS OWNER, and here is where it dies.** `Session.close()` closed every
    // client at the end of the RUN and this method said nothing about servers, so a child that mounted
    // one and finished left it running, in the registry and callable by everyone, with its owner gone
    // and its notifications going nowhere. The record could be PURGED while the pid lived on, which is
    // what made the leak invisible.
    //
    // HERE rather than in `stop()` because this is the one place BOTH endings pass through —
    // `finish()` (a loop that ended, a budget spent, a crash) and `stop()` (teardown, a TTL, a purge)
    // — and it is what `releasing` already promises: the processes are gone, not merely doomed.
    // AFTER `dispose()`, so the repl that could still call a tool is dead before the tool goes.
    this.#releasing = (async () => {
      // THE RUN IS OVER AND MY BYTES ARE FINAL — the one moment BOTH endings share, and therefore the
      // one seam an upload may hang from: `finish()` (my loop ended, a budget spent, a crash the process
      // survived) and `stop()` (a teardown, a TTL, a parent's `stopWorker`, a person's Stop, a session
      // being deleted) both land here, and `#releasing` makes this run ONCE per worker. A sub-agent at
      // any depth therefore behaves exactly like the root; depth makes no difference.
      //
      // A seam that throws must not take the teardown with it: `dispose()` still has to run, or the
      // processes this worker owns outlive it. So the hook is wrapped where the failure is known to be
      // harmless rather than caught below with everything else.
      try {
        await this.endOfRun();
      } catch { /* the end is not the upload's to lose */ }
      await this.dispose(scan);
      await this.mcp?.closeAll(this, scan);
      // AND NOW EVERY STREAM IN MY FOLDER IS FINAL: the trace had its last write in `endOfRun`, the repl that
      // wrote `stdout` died in `dispose`, and my servers' `stderr` closed with them. So this is where they are
      // kept gzipped (`../run_gzip.ts` has the rule, and every reader opens either form). Never throws, and
      // only inside a run folder.
      if (this.compressFinal) await compressAgentFolder(this.logDir);
    })().catch(() => {}); // `releasing` promises the attempt is OVER, not that it succeeded
  }

  /**
   * THE LAST MOMENT MY BYTES ARE FINAL — the hook `release()` calls, once per worker.
   *
   * A no-op here, and that is the point: only an agent has a transcript to hand over, so only an agent
   * overrides it. `shell` and `mcp` workers have nothing that a person's traces would ever hold.
   *
   * IT IS NOT A SHUTDOWN HOOK. `kill -9`, a crash, a sleeping machine and a loombot that is killed are
   * moments with NO seam — nothing is uploaded there, and that tail is simply not in the account. That
   * is a decision and not an oversight: delaying a real ending to send bytes trades the ending for the
   * upload, which is the wrong way round.
   */
  protected async endOfRun(): Promise<void> {}

  /** Mark settled without a handoff (the loop ended after its last handoff).
   * Safe to call twice — resolving a settled promise is a no-op — which is what
   * lets start() use it as an unconditional `finally` backstop. */
  protected settleDone(): void {
    this.#settle();
  }

  describe(): Describe {
    return {
      id: this.id,
      name: this.name,
      kind: this.kind,
      status: this.status,
      depth: this.depth,
      pid: this.pid,
      children: this.children.map((c) => c.id),
      quietForSec: this.quietForSec,
      procBudget: this.procBudget,
      logDir: this.logDir,
      logBytes: logBytesOf(this.logDir),
      // Time counts even when TOKENS do not. Gating on `turns` alone threw the wall clock away
      // for any provider that reports no usage, which is exactly the scripted one a gym harness
      // and every e2e test use — so the numbers were absent from the runs easiest to measure.
      ...(usageWorthReporting(this.usage) ? { usage: this.usage } : {}),
    };
  }

  /** Overridden by `AgentWorker`; a worker that makes no provider calls has no usage. */
  get usage(): Describe["usage"] {
    return undefined;
  }

  /** What sort of worker this is. On the BASE because the tree holds more than one sort again — a
   * process worker has no transcript, so anything walking `workers` has to be able to ask. */
  abstract readonly kind: WorkerKind;

  abstract get pid(): number | undefined;

  /**
   * Cancel whatever this worker is waiting ON, so `stop()` releases rather than leaks.
   *
   * A no-op here and overridden by `AgentWorker`, which has a provider call to abort. The base cannot
   * do it: the `AbortController` is the agent's private state, and reaching across for it would put
   * knowledge of the turn loop in a class that has no turns.
   */
  protected cancelInFlight(): void {}

  /** SIGKILL me and my subtree.
   *
   * **SIBLINGS TOGETHER, DEPTH ORDER INTACT.** This was `for (const c of [...this.children]) await
   * c.stop()`, so a quit cost the SUM of every child and a session with 12 shell workers spent 560-597 ms
   * in teardown (`tracking:serial-shutdown-teardown`). Children are independent of each other, so they
   * go together — but each child still stops its OWN children first, which is the invariant that matters:
   * `proctree.ts` kills deepest-first so a parent cannot notice a child dying and react to it, and that
   * would be undone by flattening the tree into one wave. Parallel ACROSS siblings, serial DOWN the tree.
   *
   * `allSettled`, not `all`: one child that throws or hangs must not abandon the teardown of its siblings,
   * which is how a quit leaks the processes it was halfway through killing. `settleAll` reports what
   * rejected instead of swallowing it.
   *
   * `scan` (`ProcScan`) was ONE `ps` snapshot for the whole cascade, the other half of the fix and the
   * larger half: every `descendants()` caller used to take its own, at ~25 ms each. The kill sites now kill
   * by PROCESS GROUP (`proctree.ts`), so a teardown takes no `ps` at all and the snapshot is gone; the
   * scan carries the shutdown `report`. A caller that does not pass one gets a fresh one.
   */
  async stop(scan: ProcScan = new ProcScan()): Promise<void> {
    // BEFORE the children, whose stops hand off into MY queue: a parked loop would wake on the first of
    // those and start a turn that the abort below then throws away — measured, one billed request per
    // teardown of a parent with a working child. The loop reads this and stops instead.
    if (this.#phase.is === "running") this.#phase = { is: "stopping" };
    await settleAll(
      "stopping the children of " + this.name,
      [...this.children].map((c) => c.stop(scan)),
      this.logs,
    );
    // Captured BEFORE the assignment below, because the handoff must fire only when this call is the thing
    // that ended me. Children first, so their handoffs are already in my queue and not lost with me.
    const wasTerminal = this.#phase.is === "terminal";
    if (!wasTerminal) this.#phase = { is: "terminal", status: "stopped" };
    // BEFORE the wake and the settle: an in-flight provider call is not released by either of those —
    // `#wake` frees a blocked `read()`, which is a PARKED worker, and a thinking one is not parked.
    // Measured before this line existed: `stop()` on a `thinking` root returned in 0ms and left the
    // call running, so the process lived until the 600s deadline fired on a turn nobody was reading.
    this.cancelInFlight();
    // AN ENDING HAS TO SAY SO. `finish()` calls `emitHandoff()`; this did not, and the gap was invisible
    // while `stop()` only ever meant teardown or an explicit `stopWorker()` — nobody was waiting in either case.
    // `ttlSec` made `stop()` a ROUTINE ending and exposed it: measured twice on the branch that added it, a
    // parent parked on an expired child was NEVER woken (it sat out the whole 300s hang backstop; in
    // production there is no clock at all), and the child's buffered output was discarded,
    // because `emitHandoff` is what calls `output.flush()` and `release()` only drops the handle.
    // `#armTtl`'s own comment claimed the opposite — "the parent sees a terminal worker and can read its
    // handoff, the same shape as any other ending" — so an agent had to POLL `status()` to notice, which is
    // the polling `wait()` exists to remove.
    //
    // ONLY when this call is the one making me terminal, exactly as `finish()` guards it, or a worker that
    // finished and is then stopped hands off twice.
    //
    // ONLY when I have a PARENT, deliberately. A root's handoff goes to `onHandoff`, which the CLI renders
    // and the rollout returns — emitting one from teardown would add a line to every quit, and a root that
    // parked has already handed off. The bug is about a parent parked on a child; the root is not it.
    if (!wasTerminal && this.parent) this.emitHandoff();
    this.#wake?.(); // release a blocked read() so its bridge request returns
    this.#settle();
    // `release()`, not a second copy of it. These four lines were `#released = true; #releasing =
    // dispose()` inlined here, which is exactly the duplication that let A SERVER SURVIVE A PURGE after
    // `release()` learned to close servers: `finish()` took the new path and `stop()` took the old one,
    // and a purge goes through `stop()`. Measured — the test for it failed with everything else green.
    this.release(scan);
    await this.releasing;
  }

  protected abstract dispose(scan?: ProcScan): Promise<void>;
}
