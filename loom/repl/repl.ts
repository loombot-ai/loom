// Repl — one named, persistent JS interpreter. A COMPONENT, not a Worker: no input
// queue, no children, no status, no place in any app listing. Its owner drives it with
// run() — a function call, not a message (see README.md). It is the method behind the `repl_run`
// native tool, and named to match it; ONE submission is still called an exec (the exec id is the tool
// call id), because "a run" is already the whole rollout.
//
// It owns its own OutputBuffer and log file, and pushes flushed output OUT through
// `onOutput`. The owner decides what that means; an agent turns it into a message in
// its own input queue (loom-design §5: all output goes one way).
import { basename, dirname, isAbsolute, join, resolve } from "@std/path";
import { Proc, type WireEvent } from "./proc.ts";
// WHICH DENO runs the child, and what to say when one never comes up. Both decisions live in one
// module with the reason attached (../deno_cli.ts): from a checkout the runtime that runs loom, from a
// compiled artifact the Deno CLI on PATH - which is the ONLY difference a release makes here.
import { childNeverCameUp, denoCommand } from "../deno_cli.ts";
import { channelsAt, privateChannels } from "./channel.ts";
import type { ProcScan } from "../proctree.ts";
// The spawn record's directory — the child WRITES the record (`../spawns.ts`), so the child is what has
// to be allowed to, and this file is where a child permission list is built.
import { spawnsDir } from "../spawns.ts";
import { newGroupFile } from "../cmdgroups.ts";
import { endingFor } from "../shutdown.ts";
import { DEFAULT_MAX_INLINE_IMAGES, LogSink, OutputBuffer } from "../worker/output.ts";
import type { ContentBlock, ToolSpec, WorkerInfo } from "../worker/types.ts";
import { imageBlock, realInRoots } from "../blocks.ts";
import {
  type AttachmentKind,
  type AttachmentLimits,
  classify,
  pastLimits,
  tooMany,
} from "./sendable.ts";
import {
  type Attached,
  leftOutBy,
  leftOutNote,
  mediaPages,
  tooMuchMedia,
} from "../providers/attachment_cap.ts";
import { type Part, valueError } from "./js/value.ts";
import { snapshotChild } from "./child_snapshot.ts";
import { BUNDLED, rootPath } from "../root.ts";

/**
 * The child ON DISK. Never spawned directly — see `replChild`.
 *
 * From the checkout it is the source, whose imports a copy of its module graph carries. In a bundle the
 * root holds the child as ITS OWN bundle, `js_repl.js` (`tools/package.ts`): the harness's bundle is one
 * file in which `js_repl.ts` is not a module of its own, and its loop runs only under
 * `import.meta.main`, which a bundled module never sees as true.
 */
const REPL_SRC = rootPath(BUNDLED ? "loom/repl/js_repl.js" : "loom/repl/js_repl.ts");

let child: { entry: string; config?: string; ms?: number } | undefined;

/** Is the snapshot still on disk? The OS may have deleted it (see `replChild`); anything but `true` means take it again. */
function stillThere(entry: string): boolean {
  try {
    return Deno.statSync(entry).isFile;
  } catch {
    return false;
  }
}

/**
 * What every repl of this process is spawned from: a copy of `js_repl.ts` and its local imports taken ONCE,
 * at the first call (`./child_snapshot.ts`). The harness entry points call it at startup, so the copy is
 * of the same tree the harness itself was loaded from; anything else takes it at its first spawn.
 *
 * Spawning from the file on disk is what made a merge reach a running loombot: a repl started after the
 * merge ran the new child against the old in-memory harness. From the copy, a merge reaches only the
 * NEXT process — the rule the harness itself follows.
 *
 * A snapshot that fails falls back to the file on disk and says so: skew is a risk, a harness that
 * cannot start a repl is an outage.
 */
export function replChild(): { entry: string; config?: string; ms?: number } {
  // THE COPY CAN BE TAKEN OUT FROM UNDER A LONG-LIVED PROCESS, and on macOS it is (measured 2026-11-26): the
  // snapshot is made in the OS TEMP dir, and `dirhelper` deletes temp entries untouched for 3 days, so a
  // loombot that had been up for 3.5 days lost `repl-child/js_repl.js` at 03:39 and every repl and sub-agent
  // started afterwards died with `Module not found` while the harness itself looked healthy. Revalidate before
  // answering: a missing entry is not a fault of the installation, it is a copy that has to be made again.
  if (child && stillThere(child.entry)) return child;
  if (child) child = undefined; // the snapshot is gone; take it again rather than spawn into a deleted dir
  try {
    // **AN INSTALLED LOOM SPAWNS THE CHILD THAT SHIPPED WITH IT, NOT A COPY.** The snapshot exists for ONE reason
    // - a merge must not reach a running harness - and that reason is a DEVELOPER's: an installed loom's
    // `libexec/loom/repl/js_repl.js` only changes when the formula is upgraded, and an upgrade of a running
    // daemon is already a restart (its own binary was replaced). Copying bought nothing there and cost an
    // outage: the copy lived in the OS temp dir, `dirhelper` deletes temp entries untouched for 3 days, and a
    // loombot up for 3.5 days lost its child and every repl after that (measured 2026-11-26). From a CHECKOUT the
    // copy stays, because there the tree really does change under a running process.
    const s: { entry: string; config?: string; dir?: string; ms?: number } = BUNDLED
      ? { entry: REPL_SRC }
      : snapshotChild(REPL_SRC);
    child = { entry: s.entry, config: s.config, ms: s.ms };
    // Best-effort tidy at a clean exit; a killed process leaves a marked run dir the next sweep reclaims.
    // An INSTALLED loom has no copy to tidy (see above), so there is no directory to remove and no listener.
    if (s.dir) {
      const dir = dirname(s.dir); // the run temp dir the copy was made in
      globalThis.addEventListener("unload", () => {
        try {
          Deno.removeSync(dir, { recursive: true });
        } catch { /* already gone, or the sweep will */ }
      });
    }
  } catch (e) {
    console.error(
      `[loom] could not snapshot the repl child (${
        (e as Error).message
      }); spawning from ${REPL_SRC}, ` +
        "so a merge while this process runs can reach its repls",
    );
    child = { entry: REPL_SRC };
  }
  return child;
}

interface ReplOptions {
  /** The repl name the agent uses: `repl_run(code, name)`. */
  name: string;
  workdir: string;
  /** MY folder — `<worker's folder>/repl-<name>/`, already created. `stdout` is every
   * `console.log` line and every returned value; `stderr` is the real stream, never context. */
  logDir: string;
  bridgeUrl: string;
  token: string;
  workerId: string;
  depth?: number;
  catalogue?: ToolSpec[];
  /** My owner's stdin workers at the moment I was created — see `setCatalogue`. */
  workers?: WorkerInfo[];
  maxInlineBytes?: number;
  maxInlineImages?: number;
  /** My agent's provider's attachment limits (`Provider.attachmentLimits`): past them an attachment is
   * refused. Required — they ride the child's init line, and a child refuses to start without them. */
  attachmentLimits: AttachmentLimits;
  /**
   * The image and document blocks MY OWNER'S TRANSCRIPT already holds, oldest first — asked at the moment
   * a payload arrives, because the answer changes every turn.
   *
   * Here because the provider counts attachments per REQUEST and a request re-sends the whole transcript
   * (`../providers/attachment_cap.ts`): a payload that is fine on its own can still push the conversation
   * past the cap, and only the owner knows what is already in it. Optional — a caller that owns a repl but
   * no transcript (a test, a bare repl) passes nothing and gets the payload-only check.
   */
  attachedNow?: () => Attached[];
  /** Extra read grants — the rollout's .loom dir, so a parent can read a child's
   * log with ordinary file code even when their workdirs differ. */
  readAlso?: string[];
  /** The agent's library roots: the child's `loom.libraries` (what its prompt says to pass as `search`'s `in`). A value, not a grant. */
  library?: string[];
  /** Paths outside the workdir the repl may WRITE — the personal library root, and a root a caller NAMED. */
  writeAlso?: string[];
  /**
   * Paths the repl may NOT write, **even if a broader grant would cover them**. Deno's `--deny-write`
   * takes precedence over `--allow-write`, which is the only way to make a denial hold against the
   * workdir grant itself.
   *
   * **This exists because a capability was unenforceable.** `--no-global-update` withheld
   * `~/.loom/library` by leaving it out of `writeAlso` — which does nothing when the workdir CONTAINS
   * that path, i.e. whenever loom runs in `$HOME`. Measured 2026-09-21: with `allowGlobalUpdate: false`
   * and `workdir === $HOME`, the prompt said "Read-only in this run" and the agent wrote
   * `$HOME/.loom/library/LEAKED/README.md` successfully. A flag that is silently void in one layout is
   * worse than no flag, because the operator reads the prompt and believes it.
   */
  denyWrite?: string[];
  /**
   * A private temp directory: readable, writable, and pointed at by TMPDIR.
   *
   * Without one `Deno.makeTempFile()` — the most ordinary scratch idiom there is — fails with
   * `NotCapable: Requires write access to <TMP>`. Granting all of /tmp would fix it by widening
   * the sandbox to every other process's temp files; a directory of our own fixes it without
   * that, and the OS cleans it up, which a folder inside the workdir would not.
   */
  tmpDir?: string;
  /** What this repl may do. The same grant every repl in the tree gets — the code in all of them
   * comes from the same agent, so splitting capability by where it runs was a distinction without a
   * difference. `allowSh` also gates `startWorker.shell`, for the same reason. */
  caps?: { allowSh?: boolean };
  /** One flushed batch of output, on its way to context. */
  onOutput: (blocks: ContentBlock[]) => void;
  /**
   * How long a PROMOTED exec really took, reported when it finishes — the time `run()` could not charge
   * because it had already returned. The owner adds it to whatever it counts exec time with.
   *
   * Without this, time spent in a backgrounded exec is invisible: `run()` charges the wait window and
   * stops, so a 15-minute test suite promoted after 5 seconds is billed as 5 seconds.
   */
  onPromotedMs?: (ms: number) => void;
  /**
   * The subprocess is GONE — it crashed, called `Deno.exit()`, or something killed it.
   *
   * Fired once, when the death is first seen, so the owner can drop this repl instead of holding a
   * corpse. It matters beyond tidiness: an owner that keeps a dead repl in its map is still CHARGING
   * a process slot for it (`AgentWorker.replCount`), still listing it to the agent as an ordinary
   * idle repl, and never closing its two log handles — because the lazy replacement on next use
   * deletes the entry without closing it.
   *
   * Optional, so a caller that owns one repl and nothing else (a test) needs no handler; `dead` stays
   * readable either way.
   */
  onDied?: () => void;
}

/** What `run()` tells its caller. Content is NOT here — it went to `onOutput`. */
interface ExecOutcome {
  /** False when the wait ran out: the exec is still running (loom-design §5). */
  finished: boolean;
  error: string | null;
  /** `console.log` lines this exec wrote to the log. Reported so a model that used
   * `console.log` expecting to see something is told where it went. */
  logged: number;
  /** What the body RETURNED, already parsed into blocks — the tool result's payload. Absent when the
   * exec returned nothing, or when it was promoted (then the value arrives as a message instead). */
  value?: ContentBlock[];
  /** What was CONVERTED so the value could be delivered rather than refused (an `undefined` leaf, a `Date`,
   * attachments past the cap), already one line — the call's `[meta] coerced`. Absent when nothing was. */
  coerced?: string;
  /**
   * Commands this exec started and left RUNNING, by the one line `ps` shows. Their values are not lost —
   * they arrive later as messages of their own (`js_repl.ts` `deliver`) — and naming them is what lets
   * the tool result say so, instead of leaving the agent to wait for a result this call will not carry.
   *
   * Absent when there were none, and absent for a PROMOTED exec: the child reports them with the result,
   * which by then has nobody to be returned to.
   */
  background?: string[];
  /**
   * What this repl is left holding that is NOT a promise — a listener, a socket, an open file — as it
   * appeared during this exec. No value is ever coming from one of these, so the count and the names are
   * the whole of what can be said, and the tool result says it (`agent.ts`'s `[meta]`). Absent when there
   * were none.
   */
  resources?: string[];
}

/** What a FINISHED exec hands the caller waiting on it — the value's parts, and what it left running. */
interface Settled {
  finished: boolean;
  parts?: Part[];
  coerced?: string;
  background?: string[];
  resources?: string[];
}

/**
 * The longest an exec may block a turn when nothing else is happening — the backstop for a HANG.
 *
 * Without it, "promote only when there is other work" means a command waiting on stdin nobody will
 * close blocks the agent until something arrives from outside. Interactively that is survivable (type
 * anything and the wait ends), but a gym trial has nobody to type, so a single hung command would
 * cost the whole run instead of one turn.
 *
 * Two minutes rather than a flag: it is not a tuning knob, it is the difference between losing a turn
 * and losing a session, and every value in that range is equally arbitrary.
 *
 * A wall-clock note, and it is narrower than it first looks. Measured 2026-09-11: one exec sat here for
 * the full 120s inside a 1200s SWE-bench agent timeout. That is NOT 120s of waste — the command being
 * waited for is consuming that time either way, and promoting sooner would not make it finish sooner.
 * What waiting actually costs is the chance to interleave OTHER work, which is an opportunity the
 * harness cannot see (an empty queue is the only evidence it has) and the agent can take for itself by
 * issuing more calls in one turn. So the cap is not a deadline problem, and shrinking it would buy
 * nothing but the polling that `#promoted` exists to avoid.
 */
const REPL_MAX_WAIT_MS = 120_000;

/**
 * How long a `repl_run` is waited for before it MAY be promoted. Five seconds.
 *
 * It is not a deadline and nothing is killed: after it the code is promoted only when there is a
 * REASON to hand the turn back (a person spoke, or a child reported), and otherwise waited for still.
 * Promoting on the clock alone was measured at 37 promotions across a benchmark run with no
 * solve-rate gain and a RISE in polling, because waking the model to say nothing had happened is the
 * whole cost and none of the benefit.
 *
 * The number is measured, not guessed: across 276 real execs the median was 46ms and p90 4.8s, so ~90%
 * of execs answer the call that asked for them without any of this mattering.
 *
 * Since a turn's tool calls are dispatched TOGETHER, it doubles as the batching window: the execs share
 * one 5s grace, and the first thing to arrive releases all of them at once rather than each waking the
 * model separately.
 *
 * A const rather than a flag, for the same reason as the backstop above: there is no deployment whose
 * correct value differs, no gym task set it (checked), and the Harbor adapter never passed it. Tests
 * override it through `replWaitMs` to exercise promotion without waiting five seconds.
 *
 * It is DEFAULTED where it is used, on `Repl.run`, and nowhere else — a second `?? REPL_WAIT_MS` on the
 * way down is how two defaults come to disagree.
 */
const REPL_WAIT_MS = 5_000;

/**
 * A path AND its symlink-resolved form, because a grant is matched as a STRING.
 *
 * `Deno.realPathSync` is what the reader ends up asking for — `read()` resolves before reading
 * (js/attach.ts) — while the grant holds whatever it was handed. On macOS those differ for anything
 * under `/var`, which is a symlink to `/private/var`, so TMPDIR was granted as `/var/folders/...`
 * and every `read()` of a scratch file asked for `/private/var/folders/...` and was refused:
 *
 *     write to TMPDIR as given : OK
 *     read as-given            : OK
 *     read realpath            : NotCapable: Requires read access to "/private/var/..."
 *
 * Both spellings name ONE directory, so granting both widens nothing — it spells the same scope the
 * way both callers write it. The workdir already did this by hand; the temp dir did not, and that
 * asymmetry was the bug rather than a policy choice. The same held for `readAlso`/`writeAlso` until
 * 2026-09-28: a library root under a temp HOME spelled `/var/...` was readable by readLib (the text as
 * given) and refused by `read()`/`edit()`, which resolve first. It widens nothing there
 * either: a link INSIDE a root pointing out of it resolves to a path neither spelling grants.
 *
 * Throws for a directory that does not exist yet, so the raw path is the fallback.
 */
function bothSpellings(path: string): string[] {
  try {
    const real = Deno.realPathSync(path);
    return real === path ? [path] : [real, path];
  } catch {
    return [path];
  }
}

/**
 * The read scope, built ONCE so `--allow-read` and `#readRoots` cannot disagree.
 *
 * `#readRoots`'s comment claims it is "exactly the list handed to `--allow-read`", and that claim was
 * maintained by hand in two places. Now it is one function, so the `imageBlock` backstop keeps
 * mirroring the sandbox it is a backstop for.
 */
/**
 * One permission flag's value. Deno splits it on commas and has no escape for one (measured on 2.9.6: `,,`
 * is "Empty path is not allowed"), so a path holding a comma is not a grant but TWO — and the first is a
 * different directory. Measured with workdir `<root>/a,b`: the repl could not read its own `own.txt` and
 * COULD read `<root>/a/secret.txt`, and the write grant widened the same way. Refused loudly instead: a
 * sandbox that silently grants a sibling is worse than a repl that will not start.
 */
function grantList(flag: string, paths: string[]): string {
  const bad = paths.find((p) => p.includes(","));
  if (bad !== undefined) {
    throw new Error(
      `repl: cannot pass ${
        JSON.stringify(bad)
      } to ${flag}: Deno's permission flags split on commas and ` +
        "cannot express one, so the grant would name a different directory. Use a path without a comma.",
    );
  }
  return paths.join(",");
}

/**
 * The spawn-record directory, for this child `--allow-write` — or nothing.
 *
 * **THE CHILD IS THE WRITER.** The record for a command is written by the repl child that spawned it
 * (`spawns.ts`, called from `sh` in `js_repl.ts`), so without this grant the write is DENIED and
 * `recordSpawn` swallows it — a fix that looks like it works and reclaims nothing. `HOME` is inherited
 * by the child, so both processes compute the same directory.
 *
 * **Only when `sh` exists.** A record is a claim on a pid that a later `loom --doctor` reports on, so being
 * able to write one is being able to aim that tool; a child that has `sh` can write the file anyway
 * (a spawned command runs outside the permission model), and one without `sh` has no writer and no
 * grant. That is why this follows `allowSh` rather than being unconditional.
 *
 * Best effort at the edge: a home the permission flags cannot express (a comma — `grantList` refuses
 * one) loses the record rather than the repl, which is the same bargain `recordSpawn` itself makes.
 */
function spawnRecordDir(): string[] {
  const dir = spawnsDir();
  return dir === undefined || dir.includes(",") ? [] : bothSpellings(dir);
}

export function readScope(
  opts: { workdir: string; readAlso?: string[]; tmpDir?: string },
): string[] {
  return [
    ...bothSpellings(opts.workdir),
    ...(opts.readAlso ?? []).flatMap(bothSpellings),
    ...(opts.tmpDir ? bothSpellings(opts.tmpDir) : []),
  ];
}
export class Repl {
  readonly logs: LogSink;
  /** Real stderr, in its own file rather than `[stderr]`-prefixed into `stdout`: a stack trace
   * from the child is what you want ALONE when you go looking, and a prefix you have to strip is
   * not a separation — a program printing its own `[stderr]` line is indistinguishable. */
  readonly stderrLog: LogSink;
  #out: OutputBuffer;
  #proc!: Proc;
  #catalogue: ToolSpec[];
  #workers: WorkerInfo[];
  /**
   * Execs sent whose `result` has not come back, keyed by the tool call id that started them.
   *
   * A COUNT, not a boolean, because a repl runs more than one at a time. The old flag refused a
   * second exec while any was outstanding, which conflated two different states: a body spinning in
   * a synchronous loop, and a body merely awaiting I/O. The first needs no protection — a sync loop
   * blocks the event loop, so the repl process cannot read the next request anyway, and the OS
   * enforces that for free. The second blocks nothing: promises interleave, which is what JS does.
   * So the flag only ever restricted the case that did not need restricting, and a body that never
   * settled locked the repl name for the rest of the session.
   *
   * Keyed by the tool call id rather than an invented one: `repl_run` already arrives with an id, and
   * a `result` has to say WHICH exec it belongs to or the first one back resolves the wrong caller.
   */
  #outstanding = new Map<string, (r: Settled) => void>();
  /**
   * The CHILD CONNECTED TO ITS CHANNEL, which is the whole of what "came up" means: its first act is
   * to read the init line on stdin and open the socket, so a child that never attached ran no line of
   * agent code. See `neverCameUp` for what is done with that, and `onDied` for the other death.
   */
  #cameUp = false;
  /** The first non-empty line of the child's stderr — the only evidence a child that never came up leaves. */
  #firstStderr = "";
  /** Set when this repl never became a repl at all — see `neverCameUp`. */
  #fatal: string | null = null;

  /**
   * When each exec was PROMOTED, so the time after that can be charged to exec rather than lost.
   *
   * Measured 2026-09-20: `execMs` was charged when the WAIT WINDOW closed, not when the work finished, so
   * every promoted exec's real duration went uncounted. Across 19 SWE-bench trials `llmMs + execMs` explained
   * only 68% of wall clock; two trials held 1743s of the 2636s missing, one spending 1114s wall against 99s of
   * model time with a repl log ending in a clean 76-test run. The time was real work nobody counted.
   *
   * Measured from PROMOTION, not from the start: `run()` has already charged the wait window, so timing
   * from the start would bill it twice.
   */
  #promotedAt = new Map<string, number>();

  /**
   * When each outstanding exec was SUBMITTED — the clock `busyForSec` reads.
   *
   * From submission and not from promotion, which is what `#promotedAt` is for and why they are two
   * maps: `#promotedAt` exists to BILL the remainder without double-counting the wait window, while
   * this answers "how long has this been outstanding", and an exec that hangs before it is ever
   * promoted has been outstanding the whole time.
   *
   * Measured, and the reason this exists: one exec was outstanding for 13.5 hours and every surface
   * reported it as `RUNNING` with no number, because the only clock a repl had was `idleForSec` —
   * which a busy repl has no use for (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
   */
  #startedAt = new Map<string, number>();

  /**
   * Execs that were PROMOTED — the caller has already been answered, so their completion has nobody
   * to resolve. Without this, finishing was a silent event: the tool result said "still running; its
   * output will arrive as messages", and an exec that produced no output retracted that claim never.
   * An agent in `wait()` for such an exec sat out the full cap — measured at 15s of 15 — and polling
   * `repl_list` was the only way to learn otherwise, which is the polling `wait` exists to remove.
   */
  #promoted = new Set<string>();
  #error: string | null = null;
  #lastActive = Date.now();
  #dead = false;
  /** `onDied` is fired once. A dying repl can produce more than one `result` event — the death
   * settles every outstanding exec, and a late line can arrive behind it. */
  #mourned = false;
  #closed = false;
  #logged = 0;
  /** Set only when no bridge was behind `bridgeUrl` — see `#spawn`. */
  #ownChannels?: { close: () => Promise<void> };

  constructor(private opts: ReplOptions) {
    this.#catalogue = opts.catalogue ?? [];
    this.#workers = opts.workers ?? [];
    this.logs = new LogSink(join(opts.logDir, "stdout"));
    this.stderrLog = new LogSink(join(opts.logDir, "stderr"));
    this.#out = new OutputBuffer(this.logs, opts.maxInlineBytes, opts.maxInlineImages);
    this.#spawn();
  }

  get name(): string {
    return this.opts.name;
  }

  /** My folder: `stdout` and `stderr` inside. What `repl_list` names — a folder rather than one
   * file, so neither stream is the one you have to already know the name of. */
  get logDir(): string {
    return this.opts.logDir;
  }

  get pid(): number {
    return this.#proc.pid;
  }

  /**
   * Is anything still running in here? Derived from the outstanding set.
   *
   * No longer a gate on new execs — only what `repl_list` reports.
   */
  get busy(): boolean {
    return this.#outstanding.size > 0;
  }

  /** The process is gone (it crashed, or something killed it). The owner drops a dead
   * repl and lets the next exec create a fresh one — which is exactly `reset`. */
  get dead(): boolean {
    return this.#dead;
  }

  /**
   * The reason, when this repl NEVER BECAME A REPL — the child died before it ever connected — else null.
   *
   * Read by whoever owns this repl to decide that the RUN is over rather than the exec: a repl that
   * never came up cannot answer a second call either, so handing this to the model as a tool result
   * would invite it to retry forever. `worker/agent.ts` rethrows it as a `ReplUnavailableError` and the
   * CLI exits 1 — the loud half of the fix.
   */
  get neverCameUp(): string | null {
    return this.#fatal;
  }

  /**
   * How long the LONGEST outstanding exec has been running, or undefined when nothing is.
   *
   * The oldest, not the newest: concurrent execs are allowed, so a fresh 2-second exec must not be
   * able to mask the 13.5-hour one beside it — masking is exactly how the incident stayed invisible.
   *
   * `undefined` rather than 0 when idle, because 0 reads as "an exec just started". It is the
   * discriminator every caller uses to report at most ONE clock: this one while running, `idleForSec`
   * while not (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
   */
  get busyForSec(): number | undefined {
    if (!this.#startedAt.size) return undefined;
    const oldest = Math.min(...this.#startedAt.values());
    return Math.round((Date.now() - oldest) / 1000);
  }

  /**
   * Seconds since this repl last did anything — STALENESS, so it is reported only while idle.
   *
   * A repl with a live exec is not idle, and reporting this for one is the wrong direction: it was the
   * only number `repl_list` gave, so a hung exec's repl read as freshly-quiet at the very moment it
   * needed a large number (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable). `busyForSec`
   * is the running half; callers pick by state rather than printing both.
   */
  get idleForSec(): number {
    return Math.round((Date.now() - this.#lastActive) / 1000);
  }

  #spawn(): void {
    // THE INTERPRETER, resolved BEFORE anything is opened or sent. A refusal must leave no channel
    // server, no credential and no child behind, which is why this is the first statement here. It
    // THROWS when a compiled loom has no Deno CLI on PATH (../deno_cli.ts): a command that cannot work
    // must not be attempted, and a fallback to the artifact's own path is the bug that started this.
    const denoCmd = denoCommand();
    const { workdir, bridgeUrl, token } = this.opts;
    // The spawn CWD is the resolved workdir, so `Deno.cwd()` inside the repl agrees with the grant
    // (`bothSpellings` grants both, but a process has one cwd and the resolved one is what it reports).
    const [real] = bothSpellings(workdir);
    // THE GROUP FILE (`../cmdgroups.ts`): where this child lists its bounded `sh()` groups for `Proc` to kill
    // when it dies. Only a child that HAS `sh` needs one, and its write grant is that one file — not the
    // log folder. A path the permission flags cannot express (a comma) gets none: the child's commands
    // then die with nothing but the doctor's markers, the same bargain `spawnRecordDir` makes.
    const groupFile = this.opts.caps?.allowSh === false || this.opts.logDir.includes(",")
      ? undefined
      : newGroupFile(this.opts.logDir);
    // The flags FIRST: `grantList` may refuse, and a refusal must leave no channel server or credential open.
    const args = [
      "run",
      "--quiet",
      `--allow-read=${grantList("--allow-read", readScope(this.opts))}`,
      // `writeAlso` is the library roots a run may WRITE: the personal root — the ONE library since
      // 2026-10-01 — plus any root a caller NAMED. It is separate from `readAlso` because the two
      // lists genuinely differ: every named root must be READABLE and only some may be written, and
      // folding them together would have granted write to the system tree — which a discovery run
      // must never be able to edit.
      `--allow-write=${
        grantList("--allow-write", [
          ...bothSpellings(workdir),
          ...(this.opts.writeAlso ?? []).flatMap(bothSpellings),
          ...(this.opts.tmpDir ? bothSpellings(this.opts.tmpDir) : []),
          ...(this.opts.caps?.allowSh === false ? [] : spawnRecordDir()),
          // Both spellings of the FOLDER, since the file does not exist yet to be resolved itself.
          ...(groupFile
            ? bothSpellings(dirname(groupFile)).map((d) => join(d, basename(groupFile)))
            : []),
        ])
      }`,
      // AFTER the allow, and Deno applies it with precedence regardless of order. Spread rather than
      // passed unconditionally: `--deny-write=` with an empty value is not the same as absent, and an
      // empty list must not narrow anything. `bothSpellings` for the same reason it is used above — a
      // symlinked path denied under one spelling is writable under the other.
      ...((this.opts.denyWrite ?? []).filter(Boolean).length
        ? [
          `--deny-write=${
            grantList(
              "--deny-write",
              (this.opts.denyWrite ?? []).filter(Boolean).flatMap((d) => bothSpellings(d)),
            )
          }`,
        ]
        : []),
      "--allow-env",
      // The network is granted UNCONDITIONALLY, and `--allow-run` is the one grant that is
      // config. `--allow-run` is an ESCALATION primitive (a child process runs outside the
      // permission model, so `sh -c` steps around every other flag), so it is what decides
      // whether the read/write scopes above are a real boundary or only a guardrail. See §8.
      //
      // A NARROWING OF `--allow-net` WOULD NOT BE A BOUNDARY, so there is none: cutting HTTP off
      // entirely takes `tools.*` and `workers.*` down with it, and a narrower grant buys nothing —
      // with `--allow-run` on, `curl` reached any host, and even without it the harness would still
      // fetch a `url` handed to `startWorker.mcp` on the repl's behalf. A run that must not reach
      // the network is denied it at the CONTAINER, where the denial is airtight. `--allow-run` cannot
      // be delegated outwards the same way, because loom spawns its own subprocesses (every repl is
      // one), so a container denying process creation would stop the harness too. That asymmetry is
      // why it is the one of the two grants a flag still governs.
      "--allow-net",
      ...(this.opts.caps?.allowSh === false ? [] : ["--allow-run"]),
      // The SNAPSHOT, never the file on disk — see `replChild`. `--config` names the copied config, the one
      // deno would have discovered beside the original; its lock beside it pins every remote version.
      ...(replChild().config ? ["--config", replChild().config!] : []),
      replChild().entry,
    ];
    // The frames travel on the run's bridge (./channel.ts), found by the URL this repl was handed. A
    // Repl built with no bridge behind that URL — only tests do it — gets a channel server of its own.
    let channels = channelsAt(bridgeUrl);
    let channelUrl = bridgeUrl;
    if (!channels) {
      const own = this.#ownChannels = privateChannels();
      channels = own.channels;
      channelUrl = own.url;
    }
    const link = channels.open((ev) => this.#onEvent(ev));
    // Readiness, taken from the channel rather than guessed from a timer: the credential is spent by
    // the child connecting, so this is TRUE exactly when a real js_repl program is on the other end.
    // The reverse is what makes the loud path exact - a child that died first never attached, so this
    // stays false and its death is a fault of the installation rather than an answer to an exec.
    void link.opened.then((yes) => {
      if (yes) this.#cameUp = true;
    });
    // A `Proc` THAT CANNOT SPAWN (`.spawn()` throws) would otherwise leave this constructor's channel
    // server, and the credential it minted, alive for the rest of the process with no handle to close them.
    let proc: Proc;
    try {
      proc = new Proc(
        denoCmd,
        args,
        {
          cwd: real,
          // NO bridge URL or token in here: every process the agent spawns inherits this environment,
          // and the token is the credential for `call` — spawn, purge, every tool
          // (tracking:repl-protocol-shares-stdio). They travel in `hello`, the first line of stdin.
          env: {
            // No LOOM_ variable at all (`proc.ts` scrubs every one): configuration travels in `hello` below.
            // No LOOM_ALLOW_SH either: `js_repl` asks
            // `Deno.permissions.querySync({name: "run"})` instead, so the permission IS the source of
            // truth and the surface cannot disagree with a flag we also had to remember to pass.
            // Unix honours TMPDIR, so makeTempFile lands inside the grant above.
            ...(this.opts.tmpDir ? { TMPDIR: this.opts.tmpDir } : {}),
          },
          link,
          groupFile,
          // THE ONE CHANNEL for a child's configuration: the bridge, its credential, the channel, and the
          // provider's attachment limits `read()` refuses past at the call site (`setChildLimits`).
          hello: {
            bridgeUrl,
            token,
            channelUrl,
            limits: this.opts.attachmentLimits,
            library: this.opts.library ?? [],
            // `loom.workdir` in the child: the harness's spelling, absolute.
            workdir: resolve(workdir),
            // `loom.tmpdir`: the SAME directory as the child's `TMPDIR` above, said out loud. Not
            // speculative — it is the only place outside the workdir that `read()` reads a file back
            // from, it is swept with the run, and it MOVES between sessions: an agent that wrote one down
            // was still reading that path after a restart, and nothing in `loom` said a tmpdir is per-run.
            ...(this.opts.tmpDir ? { tmpdir: this.opts.tmpDir } : {}),
          },
          onEvent: (ev) => this.#onEvent(ev),
        },
      );
    } catch (e) {
      link.abandon();
      void this.#ownChannels?.close();
      this.#ownChannels = undefined;
      throw e;
    }
    this.#proc = proc;
    this.#drainStderr();
    // EITHER half is reason to push: an agent whose only app is a shell one has an empty catalogue, and
    // testing only `#catalogue.length` left its brand-new repl with no way to name a worker it owns.
    if (this.#catalogue.length || this.#workers.length) {
      this.#proc.send({ op: "catalogue", tools: this.#catalogue, workers: this.#workers });
    }
    // No `op: "native"` any more. The repl's own helpers used to be described by `deno doc` on
    // `js_repl.ts` and pushed in here — synchronously, because sending it asynchronously raced and
    // lost 6/6 in a fast run: `help(read)` rendered `read(path?, opts?)` with no description, no types
    // and `path?` marked optional when it is required. The specs are Zod values IN that file now, so
    // there is nothing to send, nothing to race, and no fallback signature to lose to.
  }

  /**
   * The routing rule, now two lines because there are two events (loom-design §5):
   *
   * - `output` (`console.log`) goes to the **log, always**. Never context.
   * - `result` ends the exec: its `value` is the content, an error is content too, and the waiter
   *   is released.
   *
   * There used to be a third — `notify`, which reached context at any moment during an exec. Its
   * absence is what makes this function boring: content arrives at exactly one point in an exec's
   * life, so there is no longer a question of which exec a given piece of output belongs to.
   *
   * An earlier version also let `console.log` reach context *while an exec was in flight*, which was
   * convenient and wrong: whether a line was seen depended on **when** it fired, and a line from a
   * late callback could land inside an unrelated exec and be attributed to it. Making context entry
   * always deliberate is the whole point of the harness, so the convenience exception went.
   */
  #onEvent(ev: WireEvent): void {
    if (this.#closed) return; // our own kill() unwinds the read loop; not news
    if (ev.event === "output") {
      for (const line of ev.text.split("\n")) {
        if (!line) continue;
        this.logs.writeLine(line);
        this.#logged++;
      }
      return;
    }
    // result. An error is content — the agent must see the stack — so it goes through the buffer
    // rather than to the log.
    if (ev.error === "repl died") {
      this.#dead = true;
      // THE CHILD NEVER CAME UP: not an answer to an exec, a fault of the installation. A child that
      // DID come up and then exited is the documented `Deno.exit()` case and keeps its old wording
      // (tests/rollout_e2e_repl_test.ts holds that); one that never attached never ran anything, and
      // saying `repl died` for it is the silence this whole change is about.
      if (!this.#cameUp) {
        this.#fatal = childNeverCameUp({
          exitCode: this.#proc.exitCode,
          firstStderr: this.#firstStderr,
        });
        ev = { ...ev, error: this.#fatal };
      }
    }
    // Past `--max-inline-imgs`, the first N are DELIVERED and the rest named where they sat (`#capAttachments`)
    // — decided here, before either delivery path, so a promoted exec and an answered one say the same.
    const capped = ev.parts ? this.#capAttachments(ev.parts) : null;
    if (capped) {
      ev = ev.event === "result"
        ? {
          ...ev,
          parts: capped.parts,
          coerced: ev.coerced ? ev.coerced + "; " + capped.said : capped.said,
        }
        : { ...ev, parts: capped.parts };
    }
    // A provider limit no payload can meet is still a refusal of the VALUE, like any other value error.
    const limit = ev.parts ? this.#overLimit(ev.parts) : null;
    const over = limit?.refused ?? null;
    if (over) {
      ev = {
        ...ev,
        error: over,
        parts: undefined,
        ...(ev.event === "result" ? { coerced: undefined } : {}),
      };
    } // DELIVERED, and told what it pushes out: the request-side cap leaves the oldest out with a note, so
    // the payload is sendable and refusing it would only be a wall (`#overLimit`).
    else if (limit?.notice && ev.parts) {
      ev = { ...ev, parts: [...ev.parts, { type: "text", text: "\n" + limit.notice }] };
    }
    // A VALUE NOBODY HELD, arriving after the exec that started it (`js_repl.ts`'s `deliver`). It is not
    // an answer to any call and it settles nothing: it is a MESSAGE, on the same buffer a promoted
    // exec's value uses, so it reaches the agent's queue in order with everything else this repl says.
    // Ahead of the line below because `#error` belongs to an exec's outcome and this one has no exec.
    if (ev.event === "background") {
      for (const b of ev.parts ? this.#payload(ev.parts) : []) this.#out.write(b);
      if (ev.error) this.#out.write({ type: "text", text: ev.error.replace(/\n?$/, "\n") });
      this.#lastActive = Date.now();
      this.#flush();
      return;
    }
    this.#error = ev.error ?? null;
    if (this.#error) {
      this.#out.write({ type: "text", text: this.#error.replace(/\n?$/, "\n") });
    }
    // Settle the exec this result names, and only it. A repl died with no id settles everything,
    // since none of them can finish now.
    const id = ev.id;
    const settle = id !== undefined ? this.#outstanding.get(id) : undefined;
    if (id !== undefined) {
      this.#outstanding.delete(id);
      this.#startedAt.delete(id);
    }
    // A promoted exec finishing is news: nobody is waiting on its promise any more, so say it in the
    // one channel that reaches the agent — write, then `#flush()` below.
    // A promoted exec has already answered its caller, so its value has nobody to be returned to —
    // it becomes a message instead. This is what the `exec finished` line from 50c047e turns into:
    // the completion and the value are one delivery, not two mechanisms.
    // ponytail: on THIS path the images land after the text rather than interleaved with it, because
    // `#out` is a stream buffer shared with whatever else the repl is saying. The `[attachment N]` labels
    // still sit in the text, so the correlation survives; fix it by teaching OutputBuffer to hold a
    // position for an image if a promoted chart ever reads wrong.
    if (id !== undefined && this.#promoted.delete(id)) {
      const blocks = ev.parts ? this.#payload(ev.parts) : [];
      if (blocks.length) { for (const b of blocks) this.#out.write(b); }
      else if (!this.#error) this.#out.write({ type: "text", text: "exec finished\n" });
      // A message carries no [meta], so what was converted is said in it.
      if (ev.coerced) {
        this.#out.write({ type: "text", text: "[loom] coerced: " + ev.coerced + "\n" });
      }
      // Charge the time nobody was waiting for — the REMAINDER, measured from when this exec was
      // promoted rather than from when it started. `run()` already charged everything up to the moment
      // it returned, so billing from the start would count the wait window twice.
      //
      // A callback and not a return value, because by definition nothing is awaiting a promoted exec's
      // promise — that is what promotion means.
      const since = this.#promotedAt.get(id);
      if (since !== undefined) this.opts.onPromotedMs?.(Date.now() - since);
    }
    if (this.#dead || id === undefined) {
      for (const other of [...this.#outstanding.values()]) other({ finished: true });
      this.#outstanding.clear();
      this.#startedAt.clear();
    }
    if (id !== undefined) this.#promotedAt.delete(id); // after the promoted branch has read it
    this.#lastActive = Date.now();
    // AFTER the delete, so a last exec finishing lets its trailing partial line be promoted.
    this.#flush();
    // What the exec left running rides the SAME settlement as its value: both are facts about the
    // one moment the body ended, and splitting them into two events would make two orderings where the
    // child has one.
    settle?.({
      finished: true,
      parts: ev.parts,
      coerced: ev.coerced,
      background: ev.background,
      resources: ev.resources,
    });
    // LAST, and only once: every exec has been settled and every line flushed, so the owner is free to
    // drop and close this repl without racing anything this event still had to deliver.
    if (this.#dead && !this.#mourned) {
      this.#mourned = true;
      this.opts.onDied?.();
    }
  }

  /**
   * Stage 2 of the value contract: the PARTS a repl returned become content blocks.
   *
   * Text parts are text; each attachment part becomes a block through `imageBlock` (`../blocks.ts`),
   * scope-checked against THIS repl's read roots. Nothing here reads text looking for an image, so a
   * returned string that LOOKS like a marker is text, full stop.
   *
   * Three rules that look like details and are not:
   *
   *  - **The image cap DELIVERS the first N and NAMES the rest** (`--max-inline-imgs`, one budget for
   *    everything model-bound) — `#capAttachments`, applied in `#onEvent` before this is reached. Each
   *    one past the cap becomes a line where it sat, naming its number and path, and `[meta] coerced`
   *    counts them, so nothing is dropped silently. It used to refuse the whole value, which in the
   *    benchmarks cost 22 values that had already been computed, to say "return fewer".
   *  - **The context budget applies to the TEXT, then the files are placed.** When the text fits it is
   *    delivered interleaved exactly as returned. When it does not, it is capped (head+tail, the log
   *    named — `OutputBuffer.one`) and every file follows it: an image cannot survive head/tail
   *    truncation of the text around it, and the `[attachment N]` labels that survive still say which.
   *  - **An attachment `imageBlock` refuses is dropped silently, its reason in the log.** `read()`
   *    has already refused every honest mistake at the call site, so a part it would not have made
   *    was written onto the wire by hand, and answering it would make it a channel.
   */
  #capAttachments(parts: Part[]): { parts: Part[]; said: string } | null {
    const cap = this.opts.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES;
    let n = 0;
    const left: number[] = [];
    const kept = parts.map((p): Part => {
      if (p.type !== "attachment" || ++n <= cap) return p;
      left.push(n);
      return {
        type: "text",
        text:
          `\n[loom] attachment ${n} (${p.path}) was not sent: one payload takes at most ${cap} ` +
          `(--max-inline-imgs ${cap}). Return it in a later repl_run\n`,
      };
    });
    if (!left.length) return null;
    const which = left.length === 1 ? `${left[0]}` : `${left[0]}-${left[left.length - 1]}`;
    return {
      parts: kept,
      said:
        `${left.length} attachment(s) past --max-inline-imgs ${cap} -> named, not sent (${which})`,
    };
  }

  /**
   * An attachment past the PROVIDER's limits — an image's bytes or pixels, a document's bytes, or too many of
   * either for one payload — REFUSES the payload (`refused`), naming the limit, for this reason: it can never be sent, and dropping it would be a silent failure the agent
   * believes succeeded. `read()` refuses first, at the call site, for everything a child can see by itself;
   * this is for a file that grew after it.
   *
   * **THE DOOR IS NOT A WALL.** A payload that fits by itself but pushes the CONVERSATION past the per-request
   * cap is DELIVERED, with a `notice` naming the older attachments that every later request will now leave
   * out (`leftOutBy`, the same rule `capAttachments` drops by, so the two cannot disagree). It used to be
   * refused, which made a conversation holding five documents unable to attach a sixth ever again, although
   * the cap already sends the newest five with a note for the rest. The transcript-wide count is the owner's
   * (`attachedNow`).
   * Only files inside my read roots are looked at, so a forged part naming anything else still gets
   * `imageBlock`'s silent refusal and no answer.
   */
  #overLimit(parts: Part[]): { refused?: string; notice?: string } | null {
    const limits = this.opts.attachmentLimits;
    const kindsAsAttached = (): Attached[] =>
      kinds.map((kind, i) => ({
        kind,
        name: kind,
        bytes: 0,
        index: Number.MAX_SAFE_INTEGER,
        block: i,
        media: media[i],
      }));
    const roots = this.#readRoots();
    const kinds: AttachmentKind[] = [];
    // What each spends of the media budget: 1 an image, a PDF its pages (`mediaPages`), else 0.
    const media: number[] = [];
    let n = 0;
    for (const p of parts) {
      if (p.type !== "attachment") continue;
      n++;
      const scoped = realInRoots(
        resolve(isAbsolute(p.path) ? p.path : join(this.opts.workdir, p.path)),
        roots,
      );
      if (scoped === "missing" || scoped === "outside") continue;
      const abs = scoped;
      let why: string | null = null;
      try {
        const bytes = Deno.readFileSync(abs);
        why = pastLimits(bytes, limits, abs);
        const kind = classify(bytes, abs);
        // `typeof kind === "string"` is `classify`'s TWO SPELLINGS of TEXT folded in one place: `"text"`
        // and `{ block: "text" }` are both sent as a text block, so neither spends anything of the
        // provider's attachment caps — the door counts what the provider counts, and a false "it carries 6
        // documents" for six .md files would refuse a payload the provider takes. Its bytes still passed
        // `pastLimits` above.
        if (typeof kind !== "string" && kind.block !== "text") {
          kinds.push(kind.block);
          // WHICH FORMAT IT IS COMES FROM `classify` TOO. This used to decode the first five bytes for
          // itself, to decide whether to count a PDF as many pages — a second answer to a question
          // `classify` had just answered, and the shape this whole refactor removes.
          media.push(
            kind.block === "image"
              ? 1
              : mediaPages(kind.format === "pdf" ? "pdf" : undefined, () =>
                bytes, limits.mediaPerRequest),
          );
        }
      } catch { /* unreadable: imageBlock logs it */ }
      if (why) {
        return { refused: valueError(`attachment ${n} (${basename(abs)}) was not sent: ${why}`) };
      }
    }
    // Refused only when it can NEVER be sent: this payload alone is past the per-request cap.
    const many = tooMany(kinds, limits) ?? tooMuchMedia(kindsAsAttached(), limits);
    if (many) {
      return { refused: valueError(`${many}. Return fewer, and the rest in a later repl_run`) };
    }
    if (!kinds.length) return null;
    // Past the cap only WITH the conversation: delivered, and the older ones it pushes out are named.
    const add = kindsAsAttached();
    const notice = leftOutNote(leftOutBy(this.opts.attachedNow?.() ?? [], add, limits), limits);
    return notice ? { notice } : null;
  }

  #payload(parts: Part[]): ContentBlock[] {
    const files = parts.filter((p) => p.type === "attachment");
    const cap = this.opts.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES;
    const text = parts.map((p) => p.type === "text" ? p.text : "").join("");
    const [capped] = OutputBuffer.one(text, this.logs, this.opts.maxInlineBytes, cap);
    const out: ContentBlock[] = [];
    const file = (path: string) => out.push(this.#image(path));
    if (capped?.type === "text" && capped.text === text) {
      for (const p of parts) {
        p.type === "text" ? out.push({ type: "text", text: p.text }) : file(p.path);
      }
    } else {
      if (capped) out.push(capped);
      for (const f of files) file(f.path);
    }
    return out;
  }

  /**
   * The read grants the REPL itself was given — the scope `#image` has to honour.
   *
   * Exactly the list handed to `--allow-read` in `#spawn`, so the two cannot drift: workdir (as
   * written and resolved), the run's temp dir, and `readAlso`.
   */
  #readRoots(): string[] {
    return readScope(this.opts).map((r) => resolve(r));
  }

  /**
   * One attachment as a block, through the shared primitive (`../blocks.ts`) — scope-checked against
   * THIS repl's read roots, because those are the grants the process that attached it had. The check is
   * a BACKSTOP: `read()` is the mechanism, run where the sandbox applies. It exists because code in
   * the repl can still reach its own channel (`js/wire.ts` `emit`) and send a result naming any path.
   * `null` is a refusal, already logged.
   */
  /**
   * One attachment as its block — or, when it cannot be sent, the REASON as text, in the value where the
   * file would have been. `imageBlock` logs why it refused and returns null ("each caller says the reason
   * aloud"); a null dropped here left the model a bare `[attachment N]` and no picture, with the reason
   * only in a log it never reads. Reachable although `read()` checks at the call: the file is read again
   * when the value is SENT, and a `finally` that removes it runs in between.
   */
  #image(path: string): ContentBlock {
    const p = isAbsolute(path) ? path : join(this.opts.workdir, path);
    let why = "";
    const log = {
      writeLine: (line: string) => {
        why = line;
        this.logs.writeLine(line);
      },
    };
    return imageBlock(p, this.#readRoots(), log, this.opts.attachmentLimits) ??
      { type: "text", text: (why || `[loom] ${path} was not sent`) + "\n" };
  }

  #flush(): void {
    const { blocks } = this.#out.flush();
    if (blocks.length) this.opts.onOutput(blocks);
  }

  /** Real stderr → the log file. Never parsed, never context (loom-design §5). */
  async #drainStderr(): Promise<void> {
    const stream = this.#proc.stderr;
    if (!stream) return;
    const dec = new TextDecoder();
    try {
      for await (const chunk of stream) {
        for (const line of dec.decode(chunk).split("\n")) {
          if (!line) continue;
          // KEPT (the first one only) so a child that died before it came up can be quoted: its stderr
          // is the only thing that says WHY, and it is otherwise only in a log nobody reads
          // (`[loom] unknown option --quiet` is the line this was written for).
          if (!this.#firstStderr) this.#firstStderr = line;
          this.stderrLog.writeLine(line);
        }
      }
    } catch { /* closed on kill */ }
  }

  /**
   * What this repl may address as `workers.<name>`: connected servers, and my owner's stdin workers.
   *
   * Mounting or unmounting anything changes it, and never the system prompt — which is what keeps the
   * provider's prefix cache warm (loom-design §2b). The app list travels the same wire for the same
   * reason: it is a fact about the agent, not about this repl, so every repl of that agent gets it.
   */
  setCatalogue(tools: ToolSpec[], workers: WorkerInfo[] = []): void {
    this.#catalogue = tools;
    this.#workers = workers;
    this.#proc.send({ op: "catalogue", tools, workers });
  }

  /**
   * Run code, handing the turn back early only when `wake` settles.
   *
   * `waitMs` is a grace, NOT a deadline: once it has passed, the exec is promoted the moment `wake`
   * settles (a reason to return), or when `maxWaitMs` of waiting has passed. The two numbers
   * default to the constants at the top of this file and are defaulted NOWHERE else, so a caller with
   * no opinion omits them; `replWaitMs` / `replMaxWaitMs` upstream are test seams that arrive here as
   * `undefined` when unset.
   *
   * `wake` may be SHARED: the agent hands every exec of a turn the same promise (`#answered`), so one
   * settlement releases all of them, each at the end of its own grace. That is the batching window, not a
   * leak to fix with a per-exec deferred. A `wake` that REJECTS (an aborted fetch, a race that includes
   * one) is no reason: it promotes nothing, and the ceiling or the exec's own answer still ends the wait.
   *
   * `wake` has NO default, because it is not an option — it IS the promotion policy. It used to be
   * optional, and omitting it selected a second policy: promote at the FIRST look and abandon the
   * value, which costs a provider call per promotion and delivers the answer out of position. No
   * production caller ever wanted that and only two tests could reach it. Named rather than positional
   * for the same reason: in the old shape `run(code, 50, "e1")` and `run(code, 50, "e1", () => true)`
   * read as one call plus a callback, and differed by 5s-and-abandon versus 120s-and-deliver.
   *
   * A promoted exec is **not killed** — it keeps running and its output arrives later as messages
   * (loom-design §5), so the caller gets `finished: false` and moves on. Only the agent kills, via
   * `close()`.
   *
   * `literal` is the text payload that is hard to write INSIDE a body — a file's contents, a brief, a
   * commit message — and it rides the exec request as a string field, from the tool call to the child's
   * formal parameter. Undefined when the call carried none, and per EXEC, like every other argument here:
   * nothing of it is kept by the repl afterwards.
   */
  async run(
    code: string,
    id: string,
    {
      wake,
      waitMs = REPL_WAIT_MS,
      maxWaitMs = REPL_MAX_WAIT_MS,
      literal,
      env,
    }: {
      wake: Promise<unknown>;
      waitMs?: number;
      maxWaitMs?: number;
      literal?: string;
      /** ENVIRONMENT FOR THIS EXEC, as `name -> value`: the PII values the call named, each as
       *  `LOOM_PI_<name>`, and `LOOM_PI`.
       *  Set in the child before the body runs (`./js_repl.ts`), so the body's `Deno.env.get` and every `sh`
       *  it spawns read the CURRENT value - a repl's process is spawned once, and the person may have
       *  changed the value since. */
      env?: Record<string, string>;
    },
  ): Promise<ExecOutcome> {
    // No refusal. A concurrent exec is allowed: see `#outstanding`.
    this.#error = null;
    // Reset the log counter only when this is the sole exec. It is per-REPL, not per-exec —
    // `console.log` is a plain global called from anywhere inside a body, so with two bodies
    // interleaving there is nothing to attribute a line to without an async-context. The count only
    // drives a nudge ("you logged 3 things and returned nothing"), so a count that includes a
    // sibling's output is a rounding error, and clobbering a live exec's count is not.
    if (this.#outstanding.size === 0) this.#logged = 0;
    this.#lastActive = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    // A REJECTED wake is no reason (see the doc above). Handled HERE, at once, not when the grace ends: a
    // handler attached only then leaves a wake that rejects during the grace unhandled, which Deno reports
    // as an uncaught error.
    const reason = wake.then(() => true, () => false);
    const settled = await new Promise<Settled>((resolve) => {
      this.#outstanding.set(id, resolve);
      // Paired with `#outstanding` and cleared wherever that is, so the two cannot disagree about
      // whether an exec is live — a stale entry here would report a finished exec as still running.
      this.#startedAt.set(id, Date.now());
      // The payload travels BESIDE the code, as its own field of the request, and is bound in the child
      // as a formal parameter of the compiled body — never written into the source. See
      // `loom/repl/js/compile.ts` for the invariant and `tests/repl_literal_test.ts` for the guard.
      this.#proc.send({ op: "exec", id, code, literal, env });
      // `waitMs` is a GRACE, not a deadline: inside it nothing promotes.
      //
      // It used to promote unconditionally: at 5s the tool call returned without its result, which
      // costs a provider call and delivers the answer out of position, as a later message. Measured
      // across a benchmark run: 37 promotions, no solve-rate cost, and a rise in polling — the
      // agent woke with nothing to do and asked "is it done yet". Waking a model to tell it that
      // nothing has happened is the whole cost and none of the benefit.
      //
      // So promote only when there is a REASON to hand the turn back: a person said something, or a
      // child reported. Otherwise keep waiting — waiting is free in tokens, since the agent is
      // blocked on an answer it asked for. `wake` is injected because the queue is the agent's, not
      // the repl's. It is a PROMISE, not a predicate: it used to be re-checked every `waitMs`, so a
      // reason arriving just after a look waited a whole interval to be seen. Now the reason promotes
      // the moment it arrives, once the grace is over.
      const promote = () => {
        // `!#outstanding.has(id)`: the exec already answered, so there is nothing to promote. `live` as
        // well, because an id can be reused by a later exec, and this exec's `wake` settling then must
        // not promote that one (it would find the new exec in `#outstanding`).
        if (!live || !this.#outstanding.has(id)) return; // already finished
        live = false;
        // Promotion, not cancellation: the exec keeps running and its output arrives later. Left
        // in `#outstanding` on purpose — it is still running, and `busy` must say so.
        this.#promoted.add(id);
        this.#promotedAt.set(id, Date.now());
        resolve({ finished: false });
      };
      // The GRACE timer. Unlike the ceiling below, `waitMs` is NOT guarded for being finite, deliberately:
      // every value that arrives is a constant or a test seam, and no caller passes a non-finite one. Were
      // one passed, `setTimeout(f, Infinity)` overflows and fires after 1 ms, so the grace would be ~0 (not
      // for ever) and a finite ceiling would then promote at once. The guard that once stood here armed no
      // timer AT ALL, so such a wait could never be promoted and `run()` waited for ever — a hang, held in
      // defence of a call nobody makes. (Xiaohu's call, 2026-09-22.)
      timer = setTimeout(() => {
        void reason.then((woken) => {
          if (woken) promote();
        });
        // The ceiling, armed once. A non-finite one (the opening's `Infinity`) arms nothing, since
        // `setTimeout(f, Infinity)` fires at once.
        if (Number.isFinite(maxWaitMs)) {
          timer = setTimeout(promote, Math.max(0, maxWaitMs - waitMs));
        }
      }, Math.max(0, waitMs));
    });
    live = false;
    // Cleared, not just guarded. The guard made a late fire harmless, but the timer still
    // held the event loop for the rest of the timeout after every fast exec — so a session
    // of quick execs kept one pending timer each.
    if (timer !== undefined) clearTimeout(timer);
    // Built HERE, not in the repl: the bytes are read and encoded with the harness's machinery.
    return {
      finished: settled.finished,
      error: settled.finished ? this.#error : null,
      logged: this.#logged,
      ...(settled.parts ? { value: this.#payload(settled.parts) } : {}),
      ...(settled.parts && settled.coerced ? { coerced: settled.coerced } : {}),
      ...(settled.background ? { background: settled.background } : {}),
      ...(settled.resources ? { resources: settled.resources } : {}),
    };
  }

  /** `scan` is a shared `ps` snapshot for a teardown that is closing many repls at once — see
   * `ProcScan`; what it carries for this method is the shutdown `report`, since the kill is by process
   * group and reads no snapshot. Absent (a `repl_stop`, an eviction) nothing is recorded. */
  async close(scan?: ProcScan): Promise<void> {
    this.#closed = true;
    // A caller blocked on this exec must not wait out the timeout for a repl we just killed —
    // but it must not be told the exec SUCCEEDED either, which `resolve(true)` with a null
    // error amounted to. `finished: false` is the truthful shape: the exec did not complete.
    const waiting = [...this.#outstanding.values()];
    this.#outstanding.clear();
    this.#startedAt.clear();
    for (const settle of waiting) settle({ finished: false });
    // The pid BEFORE the kill — after it the child is reaped and the handle may have nothing to say — and
    // the record is the shutdown one, filled in by whatever created the scan (`loom/shutdown.ts`). A
    // `repl_stop` passes no scan and so records nothing, which is right: that is not a shutdown.
    let pid: number | undefined;
    try {
      pid = this.#proc.pid;
    } catch { /* already reaped; the record says "no process" rather than guessing one */ }
    const record = scan?.report?.begin({
      kind: "repl",
      id: this.opts.workerId + "/" + this.name,
      name: this.name,
      parent: this.opts.workerId,
      pid,
    });
    // By process GROUP (`Proc.kill`), so no `ps`: `alive` is a signal 0 sent just before the kill.
    const alive = await this.#proc.kill();
    record?.done({
      ending: endingFor(pid, pid === undefined ? undefined : alive),
      pid,
      group: true,
    });
    await this.#ownChannels?.close();
    this.logs.close();
    this.stderrLog.close();
  }
}
