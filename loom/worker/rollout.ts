// Rollout — one run: one workdir, one bridge, one worker tree, one clock.
//
// It replaces the old "registry per agent" idea with the thing that actually needs
// to exist: a shared owner. Each agent still owns *its* children (Worker.children),
// but the worker cap is one counter for the whole rollout, so no registry keeps a
// count of its own (loom-hq/docs/object-design.md §4).
import type { ChatMessage, Provider } from "../providers/types.ts";
import type { AttachmentLimits } from "../repl/sendable.ts";
import { AgentWorker, toolSchemas } from "./agent.ts";
import { ShellWorker } from "./shell.ts";
import { type SpawnRequest, ToolBridge } from "./bridge.ts";
import { basename, dirname, isAbsolute, join, resolve, SEPARATOR as SEP } from "@std/path";
import { compactionAgentDir, rootAgentDir, shellWorkerDir, subAgentDir } from "../layout.ts";
import type { AgentTrace } from "../traces.ts";
import type { Usage } from "./worker.ts";
import {
  BUILTIN_DIR,
  ensureUserLibrary,
  libraryContext,
  libraryRoots,
  userLibrary,
} from "../library.ts";
import { makeProvider } from "../providers/factory.ts";
import { keyForSpec } from "../providers/config.ts";
import { type HomeArg, homeOf } from "../home.ts";

/**
 * A path's real spelling (macOS `/var` is `/private/var`), for a path that may not exist YET: the
 * nearest existing ancestor is resolved and the rest appended. A library folder is created on first
 * write, so granting only the spelling of a directory that exists would miss the one about to.
 */
const realOr = (p: string): string => {
  let rest = "";
  for (let d = resolve(p);;) {
    try {
      return join(Deno.realPathSync(d), rest);
    } catch {
      const up = dirname(d);
      if (up === d) return resolve(p);
      rest = join(basename(d), rest);
      d = up;
    }
  }
};
import type { SpawnCompactor } from "./compactor.ts";
import type { FrontEnd } from "./system_prompt.ts";
import type { Worker } from "./worker.ts";
import { ProcScan } from "../proctree.ts";
import type { Sink } from "../trace_upload.ts";
import { traceSinkFor } from "../trace_sink.ts";
import { makeRunTmpDir, removeWithinBudget, TMP_REMOVE_MS } from "../tmpdir.ts";
import type { ShutdownRecorder } from "../shutdown.ts";
import { settleAll } from "../teardown.ts";
import type { Message, Progress, WorkerInfo, WorkerStatus } from "./types.ts";

export interface RolloutOptions {
  workdir: string;
  /** Every worker of this run keeps its final files gzipped (`WorkerInit.compressFinal`). A Session sets it. */
  compressFinal?: boolean;
  /**
   * WHERE THIS RUN'S COMPACTED SEGMENTS GO (`../trace_sink.ts`), when the workdir has consented to uploads.
   *
   * RESOLVED FROM `workdir` WHEN IT IS ABSENT, which is the normal case: `traceSinkFor` answers
   * `undefined` for a workdir that has not consented — so with consent off this field is absent and every
   * agent of the run behaves exactly as it did before there was a transport. A driver that has already
   * resolved one (a test, or a future queue) passes it here and nothing is read twice.
   */
  traceSink?: Sink;
  /**
   * How long an agent's run END waits for its upload (default `END_OF_RUN_UPLOAD_MS`, 5 s). Handed to
   * every agent of the run, because every agent at every depth ends the same way. A TEST SEAM, like
   * `compactionTtlMs`: 5 s of wall clock is not a test.
   */
  endOfRunUploadMs?: number;
  /** The ROOT's provider. A sub-agent inherits it unless its spawn names another (`providerSpec`). */
  provider: Provider;
  /**
   * The spec `provider` was built from, as `--provider` spelled it. What `meta.json`, the turn lines and a
   * spawn report NAME the root's model as, and the key a child asking for the same string finds the root's
   * instance under — so one spec is one Provider in a session. Absent (a rollout built around a bare
   * Provider, as tests do), the root is labelled `ROOT_PROVIDER_LABEL`.
   */
  providerSpec?: string;
  /**
   * Spec -> Provider, for a sub-agent spawned with `{ provider }`. Defaults to `factory.ts`'s `makeProvider`
   * with its defaults; a Session binds its `--max-tokens` in, so every provider of the
   * session is built by the same factory with the same flags. Called once per distinct spec.
   */
  providerFor?: (spec: string) => Promise<Provider>;
  task: string;
  /** `repl_run` bodies the ROOT runs as one harness turn before its first message (`AgentWorker.#opening`). */
  opening?: string[];
  system?: string;
  /**
   * The SYSTEM skill tree, read where it lies. Defaults to this build's `loom/library/`.
   *
   * A path rather than a copy because this is the knob prompt optimization turns: a rollout evaluating
   * a candidate library points at its own directory, so N candidates run at once with nothing shared.
   * The old install-time copy wrote one machine-global folder, which made that impossible.
   *
   * Whatever is passed must also be READABLE by the repls (`readAlso` below), or the prompt names a
   * root the sandbox refuses.
   */
  libraryDir?: string;
  /**
   * THE SYSTEM LIBRARY for this run — the tree whose README is preloaded and whose entries are LISTED in the
   * prompt. Omitted: loom's own (`BUILTIN_DIR`), which is every caller but `loom acp` given
   * `LOOM_SYSTEM_LIBRARY` (a candidate library under evaluation, or loom's own plus a task's skills). loom's
   * own tree stays READABLE either way, since the programs in it import across it.
   */
  systemLibraryDir?: string;
  /**
   * Whose home this run's personal library root is under (`HomeArg` in ../home.ts): omitted, this
   * process's HOME, which is every production caller; `null`, no personal root at all. Read ONCE, at
   * construction, like `serveRegistry`'s `home`: a run's prompt and its grants must name one root, and
   * a HOME re-read per agent let any other code in the process that moved HOME change it mid-run.
   */
  home?: HomeArg;
  /**
   * THIS RUN'S SCRATCH DIRECTORY — granted to every repl, exported to them and to every MCP server this
   * run starts as `TMPDIR`, and where an MCP image is written (see `tmpDir` below).
   *
   * A Session passes `<runDir>/tmp`, made before this Rollout exists (2026-10-01): a run's scratch is
   * then removed at this run's clean exit, and a killed run's is offered by `loom --doctor`. Omitted — a bare
   * Rollout, which is every test and `child_snapshot.ts` — keeps `makeRunTmpDir()`, a `loom-run-…`
   * folder under the OS temp root with this pid written inside it, which the next start sweeps
   * (`loom/tmpdir.ts`). The CALLER creates it; a path named here that does not exist is an agent with no
   * scratch space, and the grant it is handed would name nothing.
   */
  tmpDir?: string;
  /** A saved conversation for the ROOT to continue (see `../sessions.ts`). Sub-agents are
   * never resumed — a restart loses the tree, and their transcripts live in `traces/`. */
  resume?: ChatMessage[];
  /**
   * Packages OUTSIDE the workdir the agent may read and write (`--add-dir`, repeatable).
   *
   * For work that spans checkouts: the workdir is the package you are in, and each of these is
   * another the same task needs. Read AND write, because write-without-read is a trap rather than a
   * tighter grant — an agent that may edit a file it cannot open can only guess at its contents.
   *
   * NAMED in the prompt as well as granted, or the agent has an access it never uses: the surface it
   * is told about must equal the surface it has (AGENTS.md).
   */
  addDirs?: string[];
  /** Which front end the ROOT talks through — `SessionOptions.frontEnd` documents it. Reaches the root (and
   * the root's compactor, whose prompt must equal its parent's) and nothing else. */
  frontEnd?: FrontEnd;
  /** Live worker processes in the whole tree; at the cap, evict the longest-idle. */
  maxProcesses?: number;
  /** How long to wait for a `repl_run` before looking at whether to promote it (default
   * `REPL_WAIT_MS`). Not a CLI flag: no deployment needs a different value. Tests lower it. */
  replWaitMs?: number;
  /** The hang backstop. A test seam, not a flag — see `replWaitMs`. */
  replMaxWaitMs?: number;
  /**
   * How long the ROOT's last park may last before the run ends anyway (`Worker.read()`'s quiescence
   * grace, default `QUIESCE_GRACE_DEFAULT_MS`). A test seam, like `replMaxWaitMs`: the defect it bounds
   * is a run that never returns, so a test MUST be able to shorten it or it is testing the constant.
   *
   * A SPAWNED loom has no way in through here — the CLI is not given a flag for it, deliberately, and
   * `LOOM_QUIESCE_GRACE_MS` is the door for the test that asserts the PROCESS returns.
   */
  quiesceGraceMs?: number;
  /** A shell worker's idle-flush timer (default `IDLE_FLUSH_MS`, `worker/shell.ts`). A test seam,
   * like `replMaxWaitMs`: three tests must outlast this timer and then outlast a process, which at
   * the shipped 5s costs 27s of suite time. */
  shellIdleFlushMs?: number;
  /** The provider call's stall bounds (defaults `FIRST_EVENT_MS` / `SILENCE_MS`, `providers/retry.ts`)
   * and the compaction clock (default `COMPACTION_TTL_MS`). Test seams, like `replMaxWaitMs`: minutes of
   * wall clock are not a test. */
  firstEventMs?: number;
  silenceMs?: number;
  compactionTtlMs?: number;
  /**
   * The model's context window in tokens; compaction is a fraction of it (`SOFT`/`HARD` in
   * `agent.ts`). **Required, and it must be POSITIVE.**
   *
   * Required rather than optional because an absent window used to mean NEVER COMPACT, decided by
   * `?? 0` deep inside the agent — so a rollout built by anything but the CLI ran until the provider
   * refused its context and died there (audit item 9, `tracking:modes-in-loom`; it
   * was really happening in `loombot`). A caller with no opinion passes `DEFAULT_MAX_CONTEXT`, which
   * is a window, not a switch. 0 is refused by the constructor: there is no never-compact mode.
   */
  maxContext: number;
  /** Where worker and repl logs go. Defaults to `<workdir>/.loom/logs`; a Session points
   * it at the current run's folder so two runs cannot overwrite each other's logs. */
  logDir?: string;
  /** Whole-run wall clock, the only harness clock. Defaults to 1 h for a task-mode run
   * and to none when interactive (a human is present and can stop it). */
  rolloutTtlSec?: number;
  /** Context budget per payload; past it, output spills to a file + head/tail preview. */
  maxInlineBytes?: number;
  maxInlineImages?: number;
  /**
   * Which of the two products this run is. **`"interactive"`**: a person at a keyboard, so the root
   * parks and waits for input, there is no wall clock at all, and a provider error that outlived its
   * retries is handed back to be retried by saying "continue". **`"task"`**: nobody is there, so the
   * root ends at its first park, a TTL is the backstop, and that same provider error is fatal.
   *
   * Defaults to `"task"` — see `DEFAULT_RUN_MODE`, which is the only place that is decided.
   */
  mode?: RunMode;
  /**
   * The capability grant, applied identically to every repl in the tree — the code in all of them
   * comes from the same agent, so there is no principled reason to split it by location. It also
   * gates `startWorker.shell`, which is the same capability with a longer life — granting subprocesses
   * through an exec while a worker could spawn them freely would be a hole in the flag, not a feature.
   *
   * `allowSh` gates `sh`, `Deno.Command`, and `startWorker.shell`.
   *
   * Defaults ON — loom is a dev tool that runs with your privileges, like any coding
   * agent. Turn it off for anything untrusted; that is the only setting in which the read/write
   * scoping is a boundary rather than a guardrail (§8).
   *
   * **There is no `allowNet` sibling any more** (removed 2026-09-22). It existed for benchmarks,
   * and a benchmark that may not reach the network denies it at the container, which is airtight
   * where the flag was a guardrail. The same outsourcing is impossible for subprocesses: loom
   * spawns its own, so a container that denied process creation would stop the harness with the
   * agent — which is why this one is still loom's to enforce.
   */
  allowSh?: boolean;
  /**
   * WHETHER THIS HOST IS A RELEASE — resolved ONCE by `resolveProd` in the shared flag mapping
   * (`flags.ts`), and read by LOOMBOT alone: `serve.ts` hands it to `serveRegistry` as `prod`, which decides
   * the page half the daemon serves (`page_assets.ts`, `closeable`) and whether the dev-only `/apis/close`
   * route is registered at all (`routes.ts`). Two jobs, one answer, one reading of `LOOM_PROD` — a second
   * reading is two answers the day they disagree.
   *
   * **IT NO LONGER REACHES THE PROMPT, AND THAT IS THE POINT** (2026-10-29). It used to gate a "do not
   * disclose how you are built" section, so a bundle and a checkout built DIFFERENT system prompts for the
   * same caps. Xiaohu deleted the section — "不要透露你是怎么被构建的，我觉得也可以删，以后反正打算开源" — and
   * `Caps` has no `prod`, so the prompt is byte-identical in a checkout and in a bundle
   * (`tests/rollout_surface_test.ts` pins it on the builder itself). Nothing under `loom/` reads this field
   * any more, and nothing should start: an agent-side behaviour that differs by build shape is what was
   * removed.
   */
  prod?: boolean;
  // `allowGlobalUpdate` WAS HERE UNTIL 2026-10-05 and is gone with the flag that named it
  // (`--no-global-update`, Xiaohu: "我觉得不需要做隔离"). Its job is `libraryDir`'s now: a run that must
  // not touch the machine's personal library NAMES its own user library, which REPLACES the personal one
  // rather than sitting beside it, so there is no write grant left for a switch to withhold.
  /** Called on every root handoff — how an interactive front end renders progress. */
  onHandoff?: (h: Extract<Message, { kind: "handoff" }>) => void;
  /**
   * After each ROOT turn — the hook a durable transcript needs.
   *
   * `onHandoff` fires at idle or terminal, and a task-mode root never idles between turns, so a
   * handoff-driven save writes nothing until the run ends. Only the root is wired, because the file this
   * feeds is the root CONVERSATION. Every agent's TRACE is saved per turn by the agent itself
   * (`AgentWorker.persistTrace`), so no rollout hook is needed for a sub-agent's.
   */
  onTurn?: () => void;
  /** The ROOT's reply-picture snapshotter (`WorkerInit.shownFor`, `loom/shown.ts`). Root-only. */
  shownFor?: (text: string) => Record<string, string> | undefined;
  /** Called as the ROOT works, for a driver that wants to show what happens between
   * handoffs. Root-only: a sub-agent's internals stay opaque (§6). */
  onProgress?: Progress;
  /** What `/bin/sh` is here ("bash 3.2" / "POSIX sh"), for the prompt. See `Caps.shell`. */
  shell?: string;
  /**
   * How long the quit may spend removing this run's temp dir before it stops waiting (default
   * `TMP_REMOVE_MS`, `loom/tmpdir.ts`).
   *
   * A TEST SEAM, like `replMaxWaitMs` — not a flag, because no deployment wants a different number and the
   * one place it is decided explains itself. A test lowers it to prove the bound holds without sleeping for a
   * real second, or RAISES it when it needs the removal to actually finish.
   */
  tmpRemoveMs?: number;

  /**
   * Hand this run's temp dir to a background `rm -rf` when the budget above runs out (default TRUE). The one
   * reason to say false is a test asserting what a host with no `rm` reports — see `removeWithinBudget` and
   * `handOffRemoval` in `loom/tmpdir.ts`.
   */
  tmpHandOff?: boolean;
}

type RunOutcome = "completed" | "refused" | "failed" | "timed_out";

export interface RolloutResult {
  finalText: string;
  steps: number;
  transcript: unknown[];
  /** Non-zero only for harness faults, never for agent outcomes (runner-and-gym §A) — and 3 for
   * `refused`, which is neither (loom-hq/docs/runner.md §Exit code). */
  exitCode: number;
  timedOut: boolean;
  /**
   * How the run ENDED, as a category an eval can count — `meta.json`'s `outcome`:
   *
   *     completed   the root ended on its own; right or wrong is the verifier's business   exit 0
   *     refused     the root's last model call was a content refusal (`ContentRefusal`)   exit 3
   *     failed      any other harness fault: a provider error, a crashed loop            exit 1
   *     timed_out   `--task-ttl`                                                         exit 1
   *
   * `refused` is its own category because it is neither an answer nor a fault: the provider declined
   * THIS content, deterministically (12/12 trials of one eval), so scoring it as a wrong answer blames the
   * agent and scoring it as a harness fault invites a retry that is refused the same way.
   */
  outcome: RunOutcome;
  /** The refusal, when `outcome` is `refused` — its provider, signal and words. */
  refusal?: { provider: string; signal: string; message: string };
  handoffs: Extract<Message, { kind: "handoff" }>[];
}

/**
 * What a sub-agent gets unless its parent says otherwise (see `spawn`).
 *
 * **3 since 2026-09-22, when mounting an MCP server started costing a slot** — and the number is the
 * same sentence it always was, with one more process in it: one slot for a repl, one for the app channel
 * the brief told it to mount, one spare to sub-delegate. At 2 the honest description of a child that
 * mounts anything became "you may hold a server and run code, and nothing else, ever": `repl_run` with
 * `create: true` and `startWorker.agent` both became refusals the brief's author never anticipated,
 * because until now mounting was free and no brief in this repo grants extra budget for it
 * (`apps-refactor-survey.md` §2.5 — "a silent breakage of existing briefs, not of code").
 *
 * The mount slot is also the one a child cannot give back: a repl can be stopped, a channel is held for
 * as long as the task lasts.
 *
 * **The cost, named rather than discovered later:** a budget is RESERVED from the parent, so a parent
 * with 8 now holds 2 concurrent children instead of 3, and pays for a slot most children never use. That
 * is the trade — a third of one parent's fan-out against every mounting child hitting a cap mid-task —
 * and it is reversible in one line if fan-out turns out to matter more.
 */
export const DEFAULT_SUB_BUDGET = 3;

/**
 * What a SHELL worker costs, and it is not `DEFAULT_SUB_BUDGET`.
 *
 * 2 is the smallest budget that is not a leaf — one slot for a repl, one spare to sub-delegate — and a
 * shell worker is a leaf by construction: `replCount` is 0 for it (only an agent owns repls) and it
 * has no verb for spawning anything, so the second slot can never be used by anyone. Charging it
 * reserved a process that could not exist, and the status line showed the consequence: one repl plus
 * one shell worker read `procs 3/24` when only two things were running.
 *
 * A reservation is still a PROMISE, not a hope (see `Worker.procSpent`) — 1 is exactly the promise a
 * shell worker needs, because the one subprocess it owns is the one thing it can hold.
 */
const SHELL_BUDGET = 1;

/**
 * A child's `dir`, relative to its parent's workdir unless absolute — and CONTAINED to the scope the
 * operator granted.
 *
 * An absolute path used to be passed through untouched, so `startWorker.agent(name, "/tmp", task)` gave
 * the child `/tmp` as its workdir and the OS grant that comes with it. Measured before this check
 * existed, with every capability denied (`allowSh: false`, plus the network, which was a flag of its
 * own until 2026-09-22): the child wrote `/tmp/loom-escape-probe.txt`
 * successfully, outside the root's workdir entirely.
 *
 * That is a different thing from the symlink hole §8 documents. That one is about what a workdir
 * already CONTAINS and the agent cannot arrange (`Deno.symlink` needs unscoped read and write); this
 * one the agent arranges by naming a string. The permission model is explicit that scope is the workdir
 * plus `addDirs` (see `readAlso`/`writeAlso` below), and `--add-dir` is how an operator widens it —
 * deliberately at the CLI, where they can see it. A child `dir` that silently widened the same scope let
 * the agent grant itself what the operator would otherwise have had to pass a flag for.
 *
 * So an absolute `dir` is allowed only if it is inside the workdir or inside a granted `addDirs` entry.
 * This does NOT break the worktree workflow that motivates absolute dirs — running a sub-agent in
 * `~/workspace/x-worktree` still works, because that path is passed with `--add-dir` anyway; without
 * the flag the child could not have read its own tree.
 *
 * Refused rather than silently rewritten: a caller that names a directory and gets a different one is
 * worse than an error, and "nothing is spawned" is the same choice `spawn` makes for an unknown `kind`.
 */
function resolveDir(
  dir: string | undefined,
  parent: string,
  granted: string[] = [],
): string {
  if (!dir || dir === ".") return parent;
  if (!isAbsolute(dir)) return join(parent, dir);
  const target = resolve(dir);
  // `parent` first: the common case is a path inside my own workdir, written absolutely.
  for (const root of [parent, ...granted]) {
    if (!root) continue;
    const r = resolve(root);
    if (target === r || target.startsWith(r + SEP)) return target;
  }
  throw new Error(
    `dir "${dir}" is outside my workdir and every --add-dir: a child cannot be given a directory the ` +
      `operator did not grant. Use a relative path, or start loom with --add-dir ${dir}. Nothing is spawned.`,
  );
}

/**
 * A child's LOOM FOLDER: `startWorker.agent(name, dir, task, { loomDir })`, else its PARENT's.
 *
 * Told, never searched for (Xiaohu, 2026-09-27, replacing the upward walk `0368118` added). A human
 * runs loom in the folder whose `.loom` they mean, so the root's is `<workdir>/.loom`; a sub-agent's
 * workdir is chosen by its parent, often a worktree with no `.loom` of its own, so the parent says
 * which loom folder it belongs to — by default the parent's own, handed down at spawn time exactly as
 * the log folder is (`subAgentDir(parent.logDir, name)`), and so recursively to a grandchild.
 *
 * **ABSOLUTE only.** A relative `loomDir` could mean the parent's workdir or the child's `dir`, and the
 * two differ in exactly the worktree case this exists for — so it is refused rather than guessed.
 * **Contained** like an absolute `dir` (`resolveDir`): inside the root's workdir, an `--add-dir`, or
 * the parent's own loom folder, because `<loomDir>/library` is GRANTED read and write, and an agent
 * naming a string must not grant itself what the operator did not. A folder that does not exist yet is
 * fine: the library in it is created on first write, as the workdir's own always was.
 */
export function resolveLoomDir(loomDir: unknown, parent: string, granted: string[]): string {
  if (loomDir === undefined) return parent;
  if (typeof loomDir !== "string" || !loomDir) {
    throw new Error(
      `loomDir must be an absolute path string, got ${
        JSON.stringify(loomDir)
      }. Nothing is spawned.`,
    );
  }
  if (!isAbsolute(loomDir)) {
    throw new Error(
      `loomDir "${loomDir}" is relative, which is ambiguous — your workdir or the child's dir? Pass an ` +
        `ABSOLUTE path, or omit it to give the child your own loom folder (${parent}). Nothing is spawned.`,
    );
  }
  const target = resolve(loomDir);
  // Both spellings of each side: a repl's `Deno.cwd()` is the REAL path (macOS `/private/var/...`) while
  // the rollout's workdir may be the `/var/...` one — measured, the first explicit-loomDir test was
  // refused on exactly that.
  const real = realOr(target);
  for (const root of [parent, ...granted]) {
    for (const [t, r] of [[target, resolve(root)], [real, realOr(root)]]) {
      if (t === r || t.startsWith(r + SEP)) return target;
    }
  }
  throw new Error(
    `loomDir "${loomDir}" is outside my workdir, every --add-dir and my own loom folder: its library ` +
      `would be granted read and write, and a child cannot be given what the operator did not grant. ` +
      `Start loom with --add-dir ${loomDir}, or omit loomDir. Nothing is spawned.`,
  );
}

/**
 * Defaults the CLI's `--help` also quotes, so they are declared ONCE.
 *
 * One declaration only: a second one is a second source of truth for a number a reader will trust, and
 * nothing checks that the two agree. `main.ts` interpolates these.
 */
export const DEFAULT_MAX_PROCESSES = 32; // The AGENTS' OWN quota rather than this host's capacity (the long
// note at `procBudget` below), so what it decides is how much concurrency an agent may CHOOSE. It has to clear
// 24: three sub-agents and their repls ran together on the first day, and the budget rather than the machine
// refused the next one. It must not go much higher: more slots let an agent leave twenty sub-agents IDLE
// rather than stop them, because nothing forces the choice — a quota large enough that nobody spends it is not
// generous, it is unspent attention, and `idle` is not `done`: a finished worker still holds a slot.
/**
 * The two products loom is, under ONE pair of names.
 *
 * It used to be three names for the same switch: `interactive: boolean` at the CLI and in
 * `RolloutOptions`, `endOnIdle: !interactive` at the worker, and "one-shot" in every comment. A reader
 * at `agent.ts`'s fatal-error branch saw only `endOnIdle` and could not tell that a lifetime flag was
 * deciding an error policy. One vocabulary: a run is INTERACTIVE or it is a TASK.
 *
 * `endOnIdle` survives and is not a third name — it is worker-scoped, false for every CHILD whatever
 * the run's mode, and `Session.end()` sets it on a live interactive root to mean "no more input is
 * coming". Calling that field `mode` would tell a reader children carry the run's mode, which they
 * must not.
 */
export type RunMode = "interactive" | "task";

/**
 * Which mode a run is when nobody says — and this is the ONE place it is decided.
 *
 * `"task"`, because every door except the CLI is a machine: a gym trial, a Harbor run, a test,
 * `new Rollout({...})`. The CLI derives the answer instead of defaulting (`main.ts`: a task argument
 * means task mode, no task plus a TTY means interactive), so it never reads this.
 */
export const DEFAULT_RUN_MODE: RunMode = "task";

/** Wall clock for a TASK run. Interactive gets `Infinity`: somebody is there to stop it. */
export const DEFAULT_TTL_SEC = 3600;

/**
 * The context window a door assumes when nobody names one.
 *
 * **200K is the standard Claude window, and being wrong LOW is the cheap direction**: it compacts
 * sooner than needed, costing a summary. Wrong high sends a request the endpoint refuses, and a
 * context-length error is not transient — retry cannot help, so the session is what is lost. There is
 * no detection to fall back on: loom talks to whatever a `--provider` spec names.
 *
 * A 1M deployment is therefore one flag (`--max-context 1000000`), which is the point of naming the
 * WINDOW rather than the trigger — this was `--compact-at 120000`, a mark that silently discarded 88%
 * of such a window and left the arithmetic to whoever remembered to redo it.
 *
 * **Here rather than in `main.ts`, where it used to live because the CLI was its only reader.** It is
 * now the value every door that may omit the number supplies — the CLI, `loombot`, a test fixture — and
 * a default per door is exactly how compaction came to be silently off in one of them. Being a
 * default for OMISSION and never a fallback for 0 is what keeps "not stated" and "turned off" from
 * being the same thing again.
 */
export const DEFAULT_MAX_CONTEXT = 200_000;

/** What the root's provider is called when the rollout was not told its spec (`RolloutOptions.providerSpec`). */
const ROOT_PROVIDER_LABEL = "(the root's provider)";

/** What a sub-agent runs on, decided once at its spawn (`Rollout.#childModel`). */
interface ChildModel {
  provider: Provider;
  spec: string;
  maxContext: number;
  /** One line for the spawn report: the spec, where it came from, and how the budget was reached. */
  runsOn: string;
}

/**
 * ONE agent's stdin workers, as its repls are told about them.
 *
 * Its CHILDREN, and nothing else: `startWorker.shell` and `startWorker.agent` are the only things that
 * spawn one, both through `/worker/spawn`, so the child list IS the worker list — there is no second
 * registry to keep in step with it, which is what `Session.#clients` had to be for MCP.
 *
 * TERMINAL records are included, deliberately: a worker that has exited stays listed until it is stopped
 * by name, which is how an agent reads `status()` on the thing that just died and how it still finds the
 * log folder. A record is dropped by `purge`, and that is also what takes it out of every repl's
 * `workers`.
 */
function workersOf(w: Worker): WorkerInfo[] {
  return w.children.map((c) => ({ name: c.name, kind: c.kind, id: c.id, logDir: c.logDir }));
}

/** One agent's trace record. `dir` is the agent's own folder, which is where its trace goes: the rollout
 * is the only thing that knows the tree, so `writeTraces` is told rather than deriving a path of its own. */
function traceOf(a: AgentWorker): AgentTrace {
  return {
    id: a.id,
    name: a.name,
    dir: a.logDir,
    transcript: a.transcript,
    tools: toolSchemas(),
    provider: a.providerSpec,
    maxContext: a.maxContext,
    // The agent's OWN per-turn file: close appends what is left rather than dumping the transcript again.
    persist: () => a.persistTrace(),
  };
}

export class Rollout {
  readonly bridge: ToolBridge;
  readonly workers = new Map<string, Worker>();
  /**
   * The root agent — **undefined until `start()`**.
   *
   * Declared honestly rather than with `!`: that assertion is what let a driver open a
   * conversation, quit without typing, and crash in `result()` reading `root.steps`. The type
   * now forces every reader to say what it does with an unstarted rollout.
   */
  root?: AgentWorker;
  readonly handoffs: Extract<Message, { kind: "handoff" }>[] = [];

  #n = 0;
  #maxProcesses: number;
  /** The ONE reading of `home` (`null`: none) - whose personal default the user root falls back to. */
  readonly #home: string | null;
  /**
   * THE USER LIBRARY, resolved once: `--library`'s path when one was named, else the personal default
   * under `#home`. ONE field, because the prompt's sentence, the repl's `loom.libraries` binding and
   * both read/write grants have to name the same directory - three derivations of one path is how a run
   * comes to be told about a root it cannot open (or, worse, to be granted one the prompt never mentions).
   */
  readonly #userLib: string | undefined;
  /** Whether that path was NAMED (`--library`), which is the only thing that changes what the prompt says. */
  readonly #userLibNamed: boolean;
  /**
   * WHY THE USER LIBRARY COULD NOT BE MADE WRITABLE, or `undefined` when it could - the ONE line
   * `ensureUserLibrary` writes, with the path, the reason and the flag that fixes it. Read by
   * `main.ts` (which stops) and available to any other door.
   */
  readonly libraryError?: string;
  /**
   * The ONE reading of `mode`, normalised once against `DEFAULT_RUN_MODE`.
   *
   * Same discipline as `#globalUpdate` above, for the same reason: three sites read the old boolean for
   * themselves, so an absent option was a decision in three places.
   */
  readonly #mode: RunMode;
  /**
   * THE TRACE SINK FOR THIS RUN, resolved at most once — `#traceSink` below.
   *
   * ONE SINK AND NOT ONE PER AGENT, because the credential is the MACHINE's and a run is one machine: its
   * workdir is the scope an account was paired with, so every agent of the tree sends through the same device
   * session. Whether a particular agent's segments MAY be sent is a different question, and it is asked per
   * segment by `captureSegment` against THAT agent's own workdir (`workdir: this.init.workdir`) — which is
   * why handing the same sink to a child in another worktree cannot upload on a consent nobody gave.
   *
   * `undefined` here means "not resolved yet" as well as "no sink at all", so the resolution is remembered
   * in the wrapper rather than read off a field that cannot tell the two apart.
   */
  #trace?: { sink?: Sink };

  constructor(private opts: RolloutOptions) {
    // POSITIVE, refused rather than coerced, because this is the door where the never-compact mode used
    // to be asked for. 0 meant "compaction off" and the type let it be omitted entirely, so an agent
    // that never compacts was two keystrokes or one forgotten field away. Refused rather than replaced
    // with `DEFAULT_MAX_CONTEXT`: somebody who passes 0 believes something about this run, and quietly
    // substituting a window would give them a different run than they asked for. NaN is here too because
    // `Number("abc")` is how a number arrives from a flag or a JSON config.
    if (!Number.isFinite(opts.maxContext) || opts.maxContext <= 0) {
      throw new Error(
        `maxContext must be a positive number of tokens, got ${opts.maxContext} — ` +
          "compaction cannot be disabled (see DEFAULT_MAX_CONTEXT)",
      );
    }
    // WHOSE HOME, first: the user library falls back to the personal default under it.
    this.#home = homeOf(opts.home) ?? null;
    this.#userLib = userLibrary(opts.libraryDir, this.#home);
    this.#userLibNamed = opts.libraryDir !== undefined && !!opts.libraryDir.trim();
    // AND PROVED WRITABLE, once, here rather than at each write: the prompt tells the agent to keep what
    // it learns in that directory, and a destination the sandbox refuses is the one failure
    // `libraryContext` exists to prevent. `main.ts` prints this line and stops; a programmatic caller
    // reads it off the Rollout, which is where the check has to live for loombot and the gym to get it too.
    const ensured = ensureUserLibrary(this.#userLib);
    this.libraryError = ensured.ok ? undefined : ensured.message;

    this.#mode = opts.mode ?? DEFAULT_RUN_MODE;
    // First, before anything that could want it: the scratch dir itself. See the field.
    this.#tmpDir = opts.tmpDir ?? makeRunTmpDir();
    // THE LIBRARY SECTION, built once: two roots, both properties of the RUN rather than of a workdir -
    // the system tree and the user library (`#library` explains why it stopped being per-worker).
    this.#context = this.#library().context;
    this.#maxProcesses = opts.maxProcesses ?? DEFAULT_MAX_PROCESSES;
    this.#providers.set(this.#rootSpec, {
      key: keyForSpec(this.#rootSpec),
      promise: Promise.resolve(opts.provider),
    });
    this.bridge = new ToolBridge({
      spawn: (req, parent) => this.spawn(req, parent),
      get: (id) => this.workers.get(id),
      heldElsewhere: (name) => !!this.root?.subtree().some((w) => !w.terminal && w.name === name),
      purge: (target) => this.purge(target),
    }).start();
  }

  /** The ROOT's library section - the one `#library` builds, shared by every worker in the tree. */
  #context: string;
  /**
   * ONE Provider per distinct spec per session, built on first use and shared - seeded with the root's -
   * TOGETHER WITH THE KEY IT WAS BUILT WITH (`key`, from the pii list at build time).
   *
   * A promise, so two children spawned at once on a new spec build it once. A build that fails is dropped,
   * so the refusal is the spawner's answer and a corrected retry is not handed the stale throw.
   *
   * **THE KEY IS RE-READ EVERY TIME A PROVIDER IS HANDED OUT**, and a provider built with a different key
   * is REBUILT (`#providerFor`). That is the whole of "a key saved takes effect without a restart": a
   * session that is already running asks for its provider at the top of each turn (`AgentWorker`
   * `#refreshProvider`), so a key written by `loom pii add`, by the settings page or by a hand edit reaches
   * the next turn of a live session - from any writer, with nothing to notify.
   */
  #providers = new Map<string, { key: string | undefined; promise: Promise<Provider> }>();
  get #rootSpec(): string {
    return this.opts.providerSpec ?? ROOT_PROVIDER_LABEL;
  }
  #providerFor(spec: string): Promise<Provider> {
    const key = keyForSpec(spec);
    const held = this.#providers.get(spec);
    if (held !== undefined && held.key === key) return held.promise;
    const promise = (this.opts.providerFor ?? ((s: string) => makeProvider(s)))(spec);
    this.#providers.set(spec, { key, promise });
    promise.catch(() => {
      if (this.#providers.get(spec)?.promise === promise) this.#providers.delete(spec);
    });
    return promise;
  }

  /**
   * What a sub-agent runs on and the context budget it compacts inside — decided HERE, at its spawn, and
   * never changed afterwards (Xiaohu, 2026-09-27: a different provider at the spawn, no mid-session switch,
   * so no window ever changes under a transcript).
   *
   * BOTH default to the PARENT's, as they stand — so a grandchild inherits its parent's, recursively, like
   * `loomDir`, and a spawn naming neither is exactly what it was before these options existed. A `provider`
   * spec is built by the same factory as `--provider`; a malformed one throws the factory's message before
   * anything is reserved. `maxContext` is TAKEN AS GIVEN — loom looks up no model windows (Xiaohu,
   * 2026-09-27, dropping the clamp) — and only its shape is checked: a positive integer, else refused.
   *
   * IT USED TO SAY "never changed afterwards" (Xiaohu, 2026-09-27). A mid-session switch exists now —
   * `AgentWorker.adoptModelAtNextTurn`, Xiaohu 2026-10-11 — adopted at the worker own next turn boundary, so
   * what is decided HERE is what a worker STARTS on. A worker that starts after such a switch inherits the new
   * model by itself: this method reads the parent fields that moved.
   */
  async #childModel(opts: Record<string, unknown>, parent: Worker): Promise<ChildModel> {
    const from = parent instanceof AgentWorker ? parent : undefined;
    const parentSpec = from?.providerSpec ?? this.#rootSpec;
    const parentMax = from?.maxContext ?? this.opts.maxContext;
    if (
      opts.provider !== undefined && (typeof opts.provider !== "string" || !opts.provider.trim())
    ) {
      throw new Error(
        "startWorker.agent: provider must be a spec string like --provider takes " +
          "(bedrock:MODEL, anthropic:MODEL[@URL], openai:MODEL@URL); omit it to inherit yours, " +
          parentSpec,
      );
    }
    const asked = opts.maxContext;
    if (asked !== undefined && (!Number.isInteger(asked) || (asked as number) <= 0)) {
      throw new Error(
        `startWorker.agent: maxContext must be a positive integer number of tokens, got ${
          JSON.stringify(asked)
        } — omit it to inherit yours (${parentMax})`,
      );
    }
    const spec = (opts.provider as string | undefined)?.trim() ?? parentSpec;
    const provider = spec === parentSpec && from ? from.provider : await this.#providerFor(spec);
    const maxContext = (asked as number | undefined) ?? parentMax;
    const runsOn =
      `runs on ${spec} (${opts.provider === undefined ? "inherited from you" : "as asked"}), ` +
      `context budget ${maxContext} tokens (${
        asked === undefined ? "inherited from you" : "as asked"
      })`;
    return { provider, spec, maxContext, runsOn };
  }

  /**
   * The library section, and the grant it needs, per (workdir, loom folder) — read once each: a skill
   * added mid-run would change the cache prefix, and every worker in one place must see one prompt.
   *
   * Per WORKER PLACE, not per rollout: a sub-agent in a worktree whose loom folder is its parent's is
   * told `<loomDir>/library` by ABSOLUTE path, while a run whose loom folder is its OWN `.loom` is
   * told no workdir root at all. That is what `own` decides here, and since 2026-10-01 it is the whole
   * difference between a root a CALLER named and the default — which names none, because the
   * per-workdir library stopped being one. One string for the whole rollout (as before `0368118`)
   * handed such a child the root's relative line, naming a directory it did not have.
   *
   * `grant` is that one folder, both spellings (macOS `/var` is `/private/var`, as `repl.ts` grants
   * the workdir itself), and nothing above it — empty when it is the workdir's own `.loom/library`,
   * which the workdir grant already covers.
   */
  /**
   * THE LIBRARY SECTION AND THE ROOTS IT NAMES - ONE string and ONE list for the whole rollout, computed
   * once on first use (2026-10-05).
   *
   * The user library is a property of the RUN, not of the workdir: every worker in the tree gets the same
   * two roots and the same sentence. A per-(workdir, loom folder) answer is the class of bug where a child
   * is handed its parent's relative line and names a directory it does not have.
   */
  #lib?: { context: string; grant: string[]; roots: string[] };
  get #systemLib(): string {
    return this.opts.systemLibraryDir ?? BUILTIN_DIR;
  }
  #library(): { context: string; grant: string[]; roots: string[] } {
    if (!this.#lib) {
      this.#lib = {
        context: libraryContext(this.#systemLib, this.#userLib, this.#userLibNamed),
        // The one folder the prompt names outside the workdir, both spellings (macOS `/var` is
        // `/private/var`). Nothing above it: the system tree is granted below from its own value.
        grant: this.#userLib === undefined
          ? []
          : [...new Set([this.#userLib, realOr(this.#userLib)])],
        // The repl's `loom.libraries` (what `search(q, { in: loom.libraries })` searches): the same roots the
        // context above names, from the same arguments.
        roots: libraryRoots(this.#systemLib, this.#userLib),
      };
    }
    return this.#lib;
  }
  /**
   * One scratch directory per run: `<runDir>/tmp` when a Session named one, else a `loom-run-…` folder
   * under the OS temp root.
   *
   * THE OS-ROOT FALLBACK is for a Rollout with no session around it, and it is private to this run rather
   * than shared `/tmp` so the grant stays narrow: the agent gets a scratch space, not everyone else's.
   * `makeRunTmpDir` and not `Deno.makeTempDirSync` for one reason: it writes the OWNER pid inside, which
   * is what lets the next start sweep the dirs of runs that are over WITHOUT being able to touch a live one
   * (`loom/tmpdir.ts`).
   *
   * A SESSION'S SCRATCH USED TO LIVE THERE TOO, and that was the wrong home: "the system reclaims it" is
   * false on macOS at any timescale a person notices (259 abandoned run dirs were measured in the temp
   * root), so the sweep existed to do the system's job — and it had to guess staleness from a pid and an
   * age, because nothing else knew whether the run was over. `<runDir>/tmp` needs neither: the run folder
   * IS the lifetime, and deleting the run takes it.
   *
   * ASSIGNED IN THE CONSTRUCTOR rather than initialised here, because the DEFAULT depends on a caller
   * (`opts.tmpDir`) and `this.opts` is not readable from a field initializer.
   */
  readonly #tmpDir: string;

  /** This run's scratch directory. Granted to every repl, so anything written here is readable by
   * agent code — which is what lets an MCP image become a path it can `read()`. */
  /**
   * The limits an attachment to the ROOT is held to: the root's provider's (`Provider.attachmentLimits`).
   * It exists from construction, before `start()` makes a root, which is what a loombot paste reads — and a
   * paste only ever goes to the root. A sub-agent on another provider is held to ITS provider's, which
   * `AgentWorker` reads off its own `provider` (`sendScope().limits`, its repls' `attachmentLimits`).
   */
  get attachmentLimits(): AttachmentLimits {
    return this.opts.provider.attachmentLimits;
  }

  get tmpDir(): string {
    return this.#tmpDir;
  }

  #tmpRemoval?: Promise<void>;

  /**
   * The temp dir removal — still running if the quit stopped waiting for it.
   *
   * Exposed for the TEST that proves the quit does not wait: the removal is a pending op, and a test that
   * returned while it ran would be failed by the op sanitizer rather than by anything about loom. In
   * production nobody reads this: both doors leave through `Deno.exit`, which abandons it, which is the
   * whole point.
   */
  get tmpRemoval(): Promise<void> | undefined {
    return this.#tmpRemoval;
  }

  #id(): string {
    return `w-${++this.#n}`;
  }

  /** `Worker`, not `AgentWorker`: a process worker is tracked and registered identically — it needs a
   * token for the bridge (its parent reaches it by id) and a place in `workers`. */
  #track(w: Worker): void {
    this.workers.set(w.id, w);
    this.bridge.register(w);
    // A spawn CHANGES a parent's worker list, so the same push that carries a new MCP namespace carries
    // this one: every live repl of the parent learns the worker, and so does a repl created later, from
    // the snapshot. One carrier for both, because "what is in my workers namespace" is one question.
    this.refreshCatalogue();
  }

  /**
   * What purged workers cost, kept after their records are gone.
   *
   * `purge` exists to free budget, so a long run drops children deliberately — and every token and
   * millisecond they spent used to vanish with them. Measured: a SWE-bench trial's log directory
   * held `w-4.log` while `meta.json` listed only `w-1`..`w-3`, so the run's reported cost was
   * missing a whole worker. An agent tidying up should not be able to hide what it spent.
   */
  readonly #retired: Usage[] = [];
  /** What purged AGENTS said, kept so the close still writes their traces — see `purge`. */
  readonly #retiredTraces: AgentTrace[] = [];
  /**
   * The AGENTS among the purged, by name — what `#retired` keeps as bare numbers, kept with who spent them.
   * loombot's agent card lists every agent of the run, ended ones included, so a purge must not make a
   * finished child's cache rate vanish from it (`loombot/agent_stats.ts`). Agents only: a shell worker makes
   * no provider calls and has no rate to show.
   */
  readonly retiredAgents: {
    id: string;
    name: string;
    status: WorkerStatus;
    compactor: boolean;
    usage: Usage;
  }[] = [];
  /**
   * Which workers are harness COMPACTORS (`#compactorFor`). They are agents with no parent, which is also
   * what the root is, so the id is recorded where one is made rather than inferred from the tree's shape.
   */
  readonly compactorIds = new Set<string>();

  /** Kill and forget: `purge` differs from stop by dropping the record too. A TARGET is required — the
   * no-target sweep went with the agent verb that reached it (`tracking:tools-and-workers-split`), and
   * the `caller` argument went with it: it existed to name whose finished children to sweep, and
   * OWNERSHIP is checked at the bridge, which resolves the name or id against the caller's own subtree
   * before this is reached. Returns how many records went. */
  async purge(target: Worker): Promise<number> {
    const victims = [target];
    for (const v of victims) {
      await v.stop();
      for (const w of v.subtree()) {
        // Take the usage BEFORE dropping the record, or it is unrecoverable.
        const u = w.usage;
        if (u) this.#retired.push(u);
        // And the TRANSCRIPT, for the same reason: `agentTraces()` reads `workers`, so a stopped child's
        // conversation was never written by any close — `stopWorker` is called about once per two
        // `startWorker.agent` in this machine's sessions (tracking:session-review-2026-09, item 2).
        if (w instanceof AgentWorker) this.#retiredTraces.push(traceOf(w));
        if (u && w.kind === "agent") {
          this.retiredAgents.push({
            id: w.id,
            name: w.name,
            status: w.status,
            compactor: this.compactorIds.has(w.id),
            usage: u,
          });
        }
        this.workers.delete(w.id);
      }
      const kids = v.parent?.children;
      // GUARDED: a second purge of the same worker racing this one finds it already gone, and an
      // unguarded `splice(-1, 1)` removed the LAST child instead — a running sibling, dropped from the tree.
      const at = kids ? kids.indexOf(v) : -1;
      if (at >= 0) kids!.splice(at, 1);
    }
    // THE OTHER END of the agent-level handle: a record this repl dropped must not survive as
    // `workers.<name>` in another repl of the same agent, answering `no such worker: w-N`. The push is
    // what forgets it there — which is why a stop crossing repls is coherent rather than the leak it
    // was (`tracking:agent-level-apps`, pathology 3).
    if (victims.length) this.refreshCatalogue();
    return victims.length;
  }

  /**
   * What the whole run cost — live workers plus the ones that were purged.
   *
   * Per-worker usage answers "which agent burned the context", which is the better question most of
   * the time. It cannot answer "what did this trial cost", because that means summing a tree whose
   * membership changed while it ran. A benchmark needs the second number, and reconstructing it
   * from the per-worker list silently omits everything purged.
   */
  totals(): Usage & { workers: number } {
    const all = [...[...this.workers.values()].map((w) => w.usage), ...this.#retired];
    const t = {
      turns: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      lastInput: 0,
      llmMs: 0,
      execMs: 0,
      workers: 0,
    };
    for (const u of all) {
      if (!u) continue;
      t.workers++;
      t.turns += u.turns;
      t.input += u.input;
      t.output += u.output;
      t.cacheRead += u.cacheRead;
      t.cacheWrite += u.cacheWrite;
      t.llmMs += u.llmMs;
      t.execMs += u.execMs;
      // A high-water mark, not a sum: contexts do not add up across workers.
      t.lastInput = Math.max(t.lastInput, u.lastInput);
    }
    return t;
  }

  /**
   * Make room in the SPAWNING AGENT's budget for `cost` more processes. Scoped to that
   * agent, which is the point: a spawn now fails because of what the agent itself spent,
   * never because a cousin elsewhere in the tree was greedy — a non-local failure is
   * unlearnable for a policy and unexplainable to a human.
   *
   * Eviction targets the caller's own **idle** children only; a merely parked one still
   * has working descendants to orphan, and a repl is never evicted because destroying
   * an agent's variables behind its back is worse than an error naming `repl_stop`.
   */
  async #makeRoom(parent: Worker, cost: number): Promise<void> {
    if (parent.procFree >= cost) return;
    // Only LIVE children can be evicted, and that is not an oversight: `procSpent` counts
    // `!c.terminal` children only (`worker.ts:254`), so a stopped, failed or exited child has already
    // released its budget and evicting one would free NOTHING. Among the living, `idle` — a `running`
    // child is mid-work and stopping it destroys work in flight, where a parked one loses revivable
    // state. Longest-quiet first.
    const idle = parent.children
      .filter((c) => !c.terminal && c.status === "idle")
      .sort((a, b) => (b.quietForSec ?? 0) - (a.quietForSec ?? 0));
    for (const victim of idle) {
      await victim.stop();
      // PUSHED, not returned. This notice used to be built and handed back to a caller that dropped
      // it, so an agent's parked sub-agent vanished with no explanation — the bug was never the choice
      // of victim, it was the silence.
      parent.harnessNotices.push(
        `[loom] evicted ${victim.id} (idle ${Math.round(victim.quietForSec ?? 0)}s) to make room`,
      );
      if (parent.procFree >= cost) return;
    }
    // No "purge a finished child": a finished child is terminal, and `procSpent` already excludes
    // terminal children, so purging one changes `children` and not `procFree`. An agent following
    // that advice frees nothing and retries into this same error.
    //
    // A LIVE worker is the other half, and it is named because repls and workers spend the same quota: a
    // mounted server or a shell command holds a slot until it is unmounted, so advice that named only
    // `repl_stop` would point at one of the two places an agent can actually free one.
    throw new Error(
      `process budget exhausted: ${parent.name} has ${parent.procFree} of ${parent.procBudget} free and needs ${cost} — repl_stop a repl, stopWorker a LIVE worker, or give the child a smaller procBudget`,
    );
  }

  /**
   * The RUN root — the folder the whole agent tree hangs off, holding `root/` and nothing else of its
   * own. One place, so every worker, repl and trace in this rollout agrees.
   *
   * There is no `logs/` level any more: an agent's conversation lives with its own logs, so the tree
   * under here IS the worker tree (`loom/layout.ts`). For a `Session` this is the run directory, which
   * is why the run's `meta.json` and `prompt/` sit beside `root/`; named `#runRoot` rather than
   * `#logDir` because a `Worker.logDir` is a PER-WORKER folder and the two must not be confused.
   */
  #runRoot(): string {
    return this.opts.logDir ?? join(this.opts.workdir, ".loom", "logs");
  }

  /**
   * The harness's COMPACTOR spawner for one agent — a fork of it, asked to summarise its own
   * conversation (`worker/compactor.ts` has the design; the tracking entry has the argument).
   *
   * **Not the agent's child, and that is the whole point of it living here.** `procBudget` is a
   * governor on what an agent CHOOSES to spawn; compaction is not a choice — it fires on a threshold
   * the agent never asked for and cannot decline. Charging infrastructure to the governed party is the
   * bug, and a budget-1 agent with a repl open would be starved of compaction exactly when it needs it.
   * So: no `parent`, hence no charge against `procFree`, absent from the agent's `help(workers)`,
   * never considered by `#makeRoom`, and no exemption written anywhere.
   *
   * `#track`ed all the same, so it is in `close()`'s sweep and in `agentTraces()` — a compaction that
   * went wrong is readable afterwards, which the direct call never was.
   *
   * `procBudget: 1` because its work is sequential (read the history it already has, maybe check one
   * file, reply) and because with its one process held by its own repl it cannot sub-delegate — a
   * constraint that falls out of the accounting instead of being a rule someone has to enforce.
   *
   * `purpose: "compaction"` is the recursion guard, and it is the same field the provider call is
   * marked with. The fork arrives above the mark by construction — its history IS the parent's whole
   * history, and the parent crossed the HARD or SOFT mark on exactly that history a moment ago — so with
   * compaction left on it would summarise the conversation it was just handed and spawn a compactor of
   * its own, for as long as the arithmetic held. `#maybeCompact` returns on that purpose.
   *
   * It was spelled `maxContext: 0` while 0 meant never-compact, which read as a config value rather
   * than as a guard and tied the guard's existence to the mode audit item 9 removed. A compactor that
   * does not compact is a property of BEING a compactor, so it is now written as that fact.
   */
  #compactorFor(
    workdir: string,
    logDir: string,
    loomDir: string,
    model: Pick<ChildModel, "provider" | "spec" | "maxContext">,
    frontEnd?: FrontEnd,
  ): SpawnCompactor {
    return (req) => {
      const id = this.#id();
      const w = new AgentWorker({
        providerFor: (spec: string) => this.#providerFor(spec),
        // The parent's loom folder too: the fork's prompt must be the parent's, byte for byte.
        ...this.#common(id, req.name, undefined, workdir, loomDir),
        // A fork is an agent and could in principle compact, so it is handed the run's sink like every other
        // worker. It does not (the `purpose` guard below stops it), which costs nothing: the sink is one
        // object either way, and the SEGMENT the card cares about — `<this agent>/trace/history-<n>.jsonl`
        // — is written and uploaded by the agent that IS compacting, one frame up.
        traceSink: this.#traceSink(),
        // CONSENT IS THE RUN'S, not the folder this fork compacts in (`traceWorkdir` in `agent.ts`).
        traceWorkdir: this.opts.workdir,
        workdir,
        // Inside the parent's folder even though it is not the parent's child: the tree on disk is
        // where someone reads a bad summary back, and it belongs beside the conversation it summarised.
        // `compact/<n>/`, a full agent folder, because a fork IS an agent — while the ARCHIVE of what it
        // summarised is the PARENT's own removed history and stays in the parent's `trace/`.
        logDir: compactionAgentDir(logDir),
        // The provider of the agent it COMPACTS, never the root's: the prefix cache is per model, and
        // reusing that agent's cached prefix is the fork's whole point (`worker/compactor.ts`).
        provider: model.provider,
        providerSpec: model.spec,
        maxContext: model.maxContext,
        system: this.opts.system,
        // The ROOT's compactor carries the root's front end: its system prompt must be byte-identical to
        // its parent's or the prefix cache misses. A sub-agent's compactor gets none, as its parent did.
        frontEnd,
        replWaitMs: this.opts.replWaitMs,
        firstEventMs: this.opts.firstEventMs,
        silenceMs: this.opts.silenceMs,
        replMaxWaitMs: this.opts.replMaxWaitMs,
        // The prefix it shares with its parent: the parent's whole history, verbatim, under a freshly
        // built system prompt — identical to the parent's, which is what makes the cache match from
        // token zero. It was the 60% slice and that was the cache miss: see `runCompaction`.
        resume: req.resume,
        task: req.task,
        procBudget: 1,
        // A provider error ENDS it. As an ordinary interactive agent it printed the error, handed off and
        // parked waiting for a human to say "continue", and `runCompaction` — seeing a handoff with no
        // prose — waited on it until the clock: measured, a fork whose call failed in 15ms held its parent
        // for the whole compaction clock (180s in production). Nobody retries a fork; the provider layer has
        // already retried whatever was transient, and failing is what lets the parent fall back now.
        fatalOnProviderError: true,
        // The recursion guard AND the provider marker, in one field: see `#maybeCompact`. The fork
        // carries its parent's `maxContext` (above) like any other worker, because the number is no longer
        // what decides whether it compacts.
        purpose: "compaction",
      });
      // Set BEFORE `start()`: the fork can answer, park and hand off before this function returns, and
      // a report missed in that window would be waited out to the clock.
      w.onHandoff = () => req.onHandoff();
      this.compactorIds.add(id);
      this.#track(w);
      this.#armTtl(w, req.ttlSec);
      w.start();
      return Promise.resolve(w);
    };
  }

  /**
   * THE SINK FOR THIS RUN'S WORKDIR, resolved once: what a driver handed in (`RolloutOptions.traceSink`),
   * else `traceSinkFor(workdir)` — which answers `undefined` unless uploads are ON here, and in that case
   * reads nothing at all. `traceSinkFor` never throws: a workdir whose consent record cannot be parsed is a
   * workdir that has not consented, and a run must not die of a config file.
   *
   * CALLED WHERE AN AGENT IS CONSTRUCTED, and that is the whole of the wiring: the three construction sites
   * below take this one answer, so they cannot come to disagree about which machine the run sends under. With
   * consent off the answer is `undefined` and every one of them is handed exactly what it was handed before
   * this existed.
   *
   * SYNC, because `start()` is: a run's root is built by a synchronous call (`run()`, and an interactive
   * driver before it paints), and the two reads behind this — the consent record and the credential — are
   * small files read synchronously everywhere else in loom (`providers/config.ts` readConsentSection is the
   * precedent). Nothing here is on a hot path: it happens once per run, per worker tree.
   */
  #traceSink(): Sink | undefined {
    if (!this.#trace) {
      this.#trace = { sink: this.opts.traceSink ?? traceSinkFor(this.opts.workdir) };
    }
    return this.#trace.sink;
  }

  /**
   * What every repl of the run may READ beyond its workdir and tmp dir - one list, for the root and every
   * worker alike, so the two cannot drift.
   */
  #readAlso(): string[] {
    return [
      join(this.opts.workdir, ".loom"),
      // THE RUN FOLDER, which may lie outside the workdir: every log path loom hands an agent is in it.
      // A comma cannot be granted (`grantList`), so such a folder loses the grant rather than the repl.
      ...(this.#runRoot().includes(",") ? [] : [this.#runRoot()]),
      // THE SYSTEM TREE, read where it lies and never moved by a flag: it is the read-only half, and
      // granting it from this same value is what keeps the prompt's path and the sandbox's grant equal.
      BUILTIN_DIR,
      ...(this.opts.systemLibraryDir ? [this.opts.systemLibraryDir] : []),
      // THE USER LIBRARY, both spellings - the one writable root, and the one the prompt tells the
      // agent to keep what it learns in.
      ...this.#library().grant,
      // Every extra package, because writing one you cannot read is not a tighter grant.
      ...(this.opts.addDirs ?? []),
    ].filter(Boolean);
  }

  /**
   * Everything EVERY worker gets, whoever spawns it and whatever kind it is.
   *
   * Extracted so the harness-owned compactor is built from this same block rather than a copy of it.
   * A compactor whose caps, granted roots, catalogue or system prompt drifted from its parent's would
   * still work and would silently miss the provider's prefix cache — the one failure in that feature
   * that costs real money and reports nothing (`worker/compactor.ts`).
   */
  #common(
    id: string,
    name: string,
    parent: Worker | undefined,
    /** The worker's workdir. Named for the reader: the LIBRARY no longer depends on it (2026-10-05) - it
     * is a property of the run - but the grant lists and the spawn path still spell it out. */
    _workdir: string,
    loomDir: string,
  ) {
    const lib = this.#library();
    return {
      loomDir,
      compressFinal: this.opts.compressFinal === true,
      // The RUN's home, so every agent of the run reads the same `~/.loom/pii.json` (`../pii.ts`) - the
      // list of values that must not leave the machine is this person's, not this workdir's.
      home: this.#home,
      id,
      name,
      token: crypto.randomUUID().replaceAll("-", ""),
      parent,
      bridgeUrl: this.bridge.url,
      // ITS OWN, which for a worker being born is the unowned harness tools and nothing else: a child
      // starts with what it mounted, and it has mounted nothing. Not `catalogue()` — that was the
      // snapshot half of the broadcast, and it handed a new child its parent's servers before it had
      // run a line of code.
      catalogue: this.bridge.catalogue(id),
      // How this worker's servers get counted and closed. See `WorkerInit.mcp`.
      mcp: this.bridge.mcp,
      // Every root the prompt NAMES has to be readable, or the agent sees a path it cannot open —
      // the one failure `libraryContext` is written to prevent. The system, personal and NAMED roots
      // all lie outside the workdir, and the system one may be anywhere (a candidate tree under ASD),
      // which is exactly why it is granted from the same value the prompt was built from.
      library: lib.roots,
      readAlso: this.#readAlso(),
      // ALWAYS WRITABLE, and there is no `denyWrite` any more (2026-10-05): that is what the prompt
      // promises, and what `ensureUserLibrary` proved at construction. A run that must not write the
      // machine's library NAMES ITS OWN with `--library`, and then this IS that one - a replacement
      // rather than a second root, so there is nothing left to withhold.
      writeAlso: [
        ...lib.grant,
        ...(this.opts.addDirs ?? []),
      ].filter(Boolean),
      tmpDir: this.#tmpDir,
      maxInlineBytes: this.opts.maxInlineBytes,
      maxInlineImages: this.opts.maxInlineImages,
      // A sub-agent inherits the capabilities: it would otherwise be told about a verb
      // the harness will refuse, or denied one its parent has.
      caps: {
        allowSh: this.opts.allowSh,
        shell: this.opts.shell,
      },
      // Told as well as granted, and told to EVERY worker: a sub-agent that could not see the extra
      // packages would be denied what its parent has, which is the asymmetry `caps` avoids above.
      addDirs: this.opts.addDirs,
      // Read once per (workdir, loom folder) — `#library` — and a sub-agent that could not see the
      // skills would re-derive what one already records.
      context: lib.context,
      maxContext: this.opts.maxContext,
      // No `compactDir`. An archive is the agent's OWN removed history, so it goes in that agent's
      // `trace/` — which the agent derives from its `logDir`, the one path it is already given. This
      // used to say "the RUN dir, beside main.jsonl", and two sites had to agree about it.
    };
  }

  async spawn(req: SpawnRequest, parent: Worker): Promise<Worker> {
    // REFUSED, not defaulted — an unknown `kind` is a mistake and must not pick a branch for you.
    //
    // `SpawnRequest.kind` is typed `"agent" | "shell"`, which binds the two repl verbs and nothing
    // else: the bridge is reachable directly with the token from the environment, and there the field
    // is whatever JSON said. Measured through that surface —
    // `POST /worker/spawn {kind: "banana", …}` returned `{ok: true, id: "w-3"}` and an AGENT was
    // created, because the shell branch is an `if` and everything that is not `"shell"` fell through
    // to it.
    //
    // Two reasons that is worth refusing even though `workers.*` can never send it. The default lands
    // on the MORE privileged branch: an agent gets a provider loop, a repl and a budget that can
    // sub-delegate, where a shell worker is a leaf costing one process — so a typo silently buys more
    // than it asked for. And it is the shape this repo has a scar from: a type that says
    // `"agent" | "shell"` while the runtime accepts any string is an invariant promised in one place
    // and enforced nowhere, which is how the `/mcp/mount` `allowSh` rule came to be believed and
    // unimplemented. The check belongs HERE rather than in the route, beside the `allowSh` gate below
    // and for the same reason: this is the one path both the verb and the raw bridge go through.
    if (req.kind !== undefined && req.kind !== "agent" && req.kind !== "shell") {
      throw new Error(
        `unknown worker kind '${req.kind}' — it must be "agent" (the default) or "shell". ` +
          `Nothing is spawned: a kind that names neither is a mistake, not a request for the default.`,
      );
    }
    // A sub-agent defaults to DEFAULT_SUB_BUDGET — an absolute number, not a share of the
    // parent's. A share would make a sub-agent's capability depend on where it sits in the
    // tree: the same task delegated one level deeper would silently get less. 3 (since
    // 2026-09-22, its own comment above): one slot for its own repl, one for an app channel a
    // brief told it to mount, one spare to sub-delegate. At 2 the honest description of a child
    // that mounts anything was "a server and code and nothing else, ever" — and deep chains,
    // costing a full agent loop per level, stay an explicit request rather than a default.
    const opts = (req.opts ?? {}) as Record<string, unknown>;
    // A shell worker is a leaf and costs 1; only a sub-agent needs room to run code and delegate.
    // An explicit `procBudget` still wins for either, so a caller can say what it means.
    const defaultBudget = req.kind === "shell" ? SHELL_BUDGET : DEFAULT_SUB_BUDGET;
    const procBudget = Math.max(
      1,
      typeof opts.procBudget === "number" ? Math.floor(opts.procBudget) : defaultBudget,
    );
    // A per-child CLOCK, replacing the per-child step budget (`maxSteps`, deleted). ONE bounding
    // concept for the whole tree instead of two: roots were bounded by time (`rolloutTtlSec`) and
    // children by turns, so a reader had to know which kind of worker they were looking at to know
    // what would stop it. Time is also the bound that matters for a blocking compaction — what hurts
    // is how long the parent stalls, not how many attempts the child made.
    const ttlSec = typeof opts.ttlSec === "number" && opts.ttlSec > 0 ? opts.ttlSec : undefined;
    // BEFORE anything is reserved: a malformed spec, an unbuildable provider or a budget above the model's
    // window is the spawner's answer, with no slot, id or name spent on it.
    const model = req.kind === "shell" ? undefined : await this.#childModel(opts, parent);
    // Unique among the PARENT'S own living workers, as an MCP server's name is per owner. Checked before
    // `#makeRoom`, so a refused name evicts nothing, and again after it, since the eviction awaits.
    const refuseClash = (name: string) => {
      const clash = parent.children.find((w) => !w.terminal && w.name === name);
      if (!clash) return;
      throw new Error(
        // SAY WHAT TO DO, in the verb that exists. This said "purge it once it has finished" long after
        // `purge` was deleted — and an agent types what it reads, so a message teaching dead vocabulary is
        // worse than one that says nothing (Xiaohu, 2026-09-23; same call as deleting `meta.workers`). One
        // form now, because there is one: `stopWorker(name)` ends a live worker and drops the record of a
        // finished one, and the no-argument sweep is gone (`tracking:tools-and-workers-split`). Spelled
        // with the name substituted in, so it can be pasted.
        `worker name '${name}' is in use by a live worker (${clash.id}, ${clash.status}) — pick ` +
          `another name, or free this one: stopWorker("${name}"). A name is reusable as soon as its ` +
          `worker has ended.`,
      );
    };
    if (req.name !== undefined) refuseClash(req.name);
    await this.#makeRoom(parent, procBudget);
    const id = this.#id();
    const name = req.name ?? id;
    refuseClash(name);
    this.opts.onProgress?.();
    // The granted roots, so an absolute `dir` is contained rather than trusted. `addDirs` is what the
    // operator passed; the root's own workdir is covered by `parent.workdir` for a depth-1 child and by
    // the recursion for deeper ones (a child's workdir is already contained, so its children inherit a
    // scope that cannot widen).
    const workdir = resolveDir(req.dir, parent.workdir, [
      this.opts.workdir,
      ...(this.opts.addDirs ?? []),
    ]);
    // Told by the parent, else the parent's own — never searched for (`resolveLoomDir`). A shell
    // worker takes no options and inherits it as it stands.
    const loomDir = resolveLoomDir(
      req.kind === "shell" ? undefined : opts.loomDir,
      parent.loomDir,
      [
        this.opts.workdir,
        ...(this.opts.addDirs ?? []),
      ],
    );
    // After both: the library a worker is told about and granted is its workdir's and loom folder's.
    const common = this.#common(id, name, parent, workdir, loomDir);

    // A PROCESS worker: a command line, no LLM, and every line it prints becomes a message to its
    // parent. Gated by the same flag as `sh`, because it is the same capability with a longer life —
    // granting subprocesses only through an exec, while a worker could spawn them freely, would be a
    // hole in one flag rather than two features.
    if (req.kind === "shell") {
      if (this.opts.allowSh === false) {
        throw new Error(
          "subprocesses are denied (--no-repl-sh), so startWorker.shell is not available",
        );
      }
      const cmd = String(req.cmd ?? "").trim();
      if (!cmd) throw new Error("startWorker.shell needs a command line");
      const p = new ShellWorker({
        ...common,
        workdir,
        cmd,
        procBudget,
        idleFlushMs: this.opts.shellIdleFlushMs,
        // `worker/<name>/`, INSIDE the parent's folder: a shell worker holds only its two streams, so
        // the folder it is in tells a reader what to expect before they look.
        logDir: shellWorkerDir(parent.logDir, name),
      });
      this.#track(p);
      this.#armTtl(p, ttlSec);
      p.start();
      return p;
    }

    // Nested in the PARENT's folder, which is what makes the tree on disk the worker tree. The
    // parent's own `logDir` is the only input, so the flow stays the one it already was: downward,
    // decided by the spawner at spawn time.
    const logDir = subAgentDir(parent.logDir, name);
    const w = new AgentWorker({
      providerFor: (spec: string) => this.#providerFor(spec),
      ...common,
      traceSink: this.#traceSink(),
      // CONSENT IS THE RUN'S, not this child's `dir` — see `traceWorkdir` in `agent.ts`.
      traceWorkdir: this.opts.workdir,
      workdir,
      logDir,
      task: req.task ?? "",
      taskBlocks: req.taskBlocks,
      // ITS provider and budget, decided at the spawn (`#childModel`) and fixed for its life.
      provider: model!.provider,
      providerSpec: model!.spec,
      maxContext: model!.maxContext,
      runsOn: model!.runsOn,
      system: this.opts.system,
      replWaitMs: this.opts.replWaitMs,
      firstEventMs: this.opts.firstEventMs,
      silenceMs: this.opts.silenceMs,
      compactionTtlMs: this.opts.compactionTtlMs,
      endOfRunUploadMs: this.opts.endOfRunUploadMs,
      replMaxWaitMs: this.opts.replMaxWaitMs,
      procBudget,
      // Every agent can compact, so every agent is handed the harness's own spawner for it.
      compactor: this.#compactorFor(workdir, logDir, loomDir, model!),
    });
    this.#track(w);
    this.#armTtl(w, ttlSec);
    w.start();
    return w;
  }

  /**
   * A child's own clock. Cleared when it finishes, so a worker that ends on its own leaves no timer.
   *
   * `stop()` rather than a throw: a TTL is a BACKSTOP, and one that raises would turn a bounded child
   * into a failed run. The child's parent sees a terminal worker and can read its handoff, which is
   * the same shape as any other ending.
   */
  #armTtl(w: Worker, ttlSec?: number): void {
    if (!ttlSec || !Number.isFinite(ttlSec)) return;
    const timer = setTimeout(() => void w.stop(), ttlSec * 1000);
    w.done.finally(() => clearTimeout(timer));
  }

  /**
   * Create and start the root. Returns immediately — nobody awaits a worker.
   *
   * Idempotent: a second call used to build a SECOND root, overwrite `this.root`, and leave
   * the first one running with a repl and a slice of the budget that nothing would ever
   * reclaim. Two drivers can reasonably both want the root (`run()` calls this, and an
   * interactive driver calls it before rendering), so returning the existing one is the only
   * safe reading.
   */
  start(): AgentWorker {
    if (this.root) return this.root;
    const id = this.#id();
    // The root's folder is the run's `root/`, and every descendant's nests inside it.
    const rootLogDir = rootAgentDir(this.#runRoot());
    this.root = new AgentWorker({
      providerFor: (spec: string) => this.#providerFor(spec),
      id,
      name: "root",
      onTurn: () => this.opts.onTurn?.(),
      shownFor: this.opts.shownFor,
      workdir: this.opts.workdir,
      token: crypto.randomUUID().replaceAll("-", ""),
      task: this.opts.task,
      // No task: nothing is mine to do until the user speaks, so my first wait is for them.
      firstReadAwaitsUser: !this.opts.task,
      opening: this.opts.opening,
      provider: this.opts.provider,
      providerSpec: this.#rootSpec,
      system: this.opts.system,
      resume: this.opts.resume,
      bridgeUrl: this.bridge.url,
      logDir: rootLogDir,
      compressFinal: this.opts.compressFinal === true,
      // THE RUN'S TRACE SINK, resolved from this workdir's own consent record and credential.
      traceSink: this.#traceSink(),
      // CONSENT IS THE RUN'S, and for the root that is the same folder — named anyway, because the two must
      // NOT be able to disagree (`traceWorkdir` in `agent.ts`).
      traceWorkdir: this.opts.workdir,
      // A human runs loom in the folder whose `.loom` they mean: no search, and every child inherits it.
      loomDir: join(this.opts.workdir, ".loom"),
      // The RUN's home, not the workdir's: `~/.loom/pii.json` is this PERSON's list (`../pii.ts`), so the
      // root and everything spawned under it read the same one. `#common` carries it for the children;
      // the root is spelled out field by field, which is why it is spelled here as well.
      home: this.#home,
      catalogue: this.bridge.catalogue(id),
      mcp: this.bridge.mcp,
      // Every root the prompt NAMES has to be readable, or the agent sees a path it cannot open —
      // the one failure `libraryContext` is written to prevent. Both roots lie outside the workdir, and
      // the system one may be anywhere (a candidate tree under ASD), which is exactly why it is granted
      // from the same value the prompt was built from.
      library: this.#library().roots,
      readAlso: this.#readAlso(),
      // A fork is a worker like any other, and its grant has to equal the one the prompt it inherits
      // describes: the user library, writable, exactly as the root's init has it.
      writeAlso: [
        ...this.#library().grant,
        ...(this.opts.addDirs ?? []),
      ].filter(Boolean),
      tmpDir: this.#tmpDir,
      maxInlineBytes: this.opts.maxInlineBytes,
      maxInlineImages: this.opts.maxInlineImages,
      replWaitMs: this.opts.replWaitMs,
      firstEventMs: this.opts.firstEventMs,
      silenceMs: this.opts.silenceMs,
      compactionTtlMs: this.opts.compactionTtlMs,
      endOfRunUploadMs: this.opts.endOfRunUploadMs,
      replMaxWaitMs: this.opts.replMaxWaitMs,
      caps: {
        allowSh: this.opts.allowSh,
        shell: this.opts.shell,
      },
      // Told as well as granted, and told to EVERY worker: a sub-agent that could not see the extra
      // packages would be denied what its parent has, which is the asymmetry `caps` avoids above.
      addDirs: this.opts.addDirs,
      // The ROOT alone is told its front end. `#common` does not carry it, so no sub-agent is.
      frontEnd: this.opts.frontEnd,
      context: this.#context,
      maxContext: this.opts.maxContext,
      // One-shot: going idle ends the rollout, so run() resolves exactly once and the
      // CLI contract is unchanged. An interactive root parks and waits for the user.
      // The root's ENDING and its error POLICY, both derived from the mode here and nowhere else.
      //
      // Two fields rather than one read twice: `endOnIdle` is about lifetime (end at the first park),
      // `fatalOnProviderError` about what a 503 that outlived its retries means (exit 1, or hand it
      // back so "continue" retries it). They agree today, and they are not the same question — keying
      // the second on the first is how two runs of one task came to differ on a provider error with
      // nothing in the code naming that as a decision.
      endOnIdle: this.#mode === "task",
      quiesceGraceMs: this.opts.quiesceGraceMs,
      fatalOnProviderError: this.#mode === "task",
      // The root's budget IS the rollout's ceiling for AGENT work, since every descendant's budget is
      // reserved out of it.
      //
      // **`maxProcesses` is the AGENTS' quota, not the host's capacity** — Xiaohu's definition,
      // 2026-09-21, and it is what makes the number honest: a compacting agent's compactor is harness-owned
      // and parentless (which is what lets a `procBudget: 1` agent still compact at all), so its repl is a
      // real OS process that no budget reserves. It sits outside the quota by design, which is why a host
      // cannot be sized from this number alone.
      //
      // **So a host is sized as `maxProcesses` PLUS the system processes**, and the only system process
      // today is the compactor's repl — at most one per compacting agent, bounded by `#compaction`
      // (`agent.ts:1258` refuses a second rather than queueing it). The alternative considered and
      // rejected was gating the compactor on a host semaphore: that makes compaction BLOCK when the host
      // is saturated, and an agent that cannot compact dies at its context limit, which is the exact
      // failure compaction exists to prevent. Trading a bounded, known overshoot for a new deadlock is a
      // bad trade.
      procBudget: this.#maxProcesses,
      onProgress: this.opts.onProgress,
      compactor: this.#compactorFor(
        this.opts.workdir,
        rootLogDir,
        join(this.opts.workdir, ".loom"),
        { provider: this.opts.provider, spec: this.#rootSpec, maxContext: this.opts.maxContext },
        this.opts.frontEnd,
      ),
    });
    this.#track(this.root);
    this.root.onHandoff = (h) => {
      this.handoffs.push(h);
      this.opts.onHandoff?.(h);
    };
    this.root.start();
    return this.root;
  }

  async run(): Promise<RolloutResult> {
    // Hold the worker `start()` returns rather than reading `this.root` back: it is the same
    // object, and it is the one place that knows the root now exists.
    const root = this.start();
    let timedOut = false;
    // The root has no step budget by design, so this clock is its ONLY backstop
    // against a model that never stops. Unattended runs must not be unbounded.
    const ttl = this.opts.rolloutTtlSec ??
      (this.#mode === "interactive" ? Infinity : DEFAULT_TTL_SEC);
    if (ttl && Number.isFinite(ttl)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        root.done.finally(() => clearTimeout(timer)),
        new Promise<void>((r) => {
          timer = setTimeout(() => {
            timedOut = true;
            r();
          }, ttl * 1000);
        }),
      ]);
    } else {
      await root.done;
    }
    // A BACKSTOP HAS TO STOP SOMETHING. Racing the TTL only decides when `run()` RETURNS; without
    // this the tree is still live as it does — the turn loop still looping, repls still up, shell
    // workers still running whatever they were running. Measured before this line: a 25s TTL expired
    // and `run()` returned `timedOut: true` with the root `parked` and a shell worker `running`
    // its `sleep 30`, which outlived the call that was supposed to be the bound on it.
    //
    // The CLI never noticed because `main.ts` calls `session.close()` in a `finally` and that
    // cascades `stop()` depth-first — so this is not a leak you can reproduce through `loom`. It is
    // a leak for a programmatic caller that treats a resolved `run()` as "the run is over", which is
    // exactly what the resolved promise says. `tests/rollout_fixtures.ts` closes in a `finally` too;
    // the one in-repo caller that would leak is any future one written to that reasonable belief.
    //
    // Only on the TTL path: `root.done` resolving means the tree already went quiescent on its own,
    // and calling `stop()` there would be killing something already finished.
    if (timedOut) {
      await root.stop();
    } else {
      this.#reportLeftRunning();
    }

    return this.result(timedOut);
  }

  /**
   * WHAT THE RUN ENDED WITH, when it ended while something was still going: a repl of its own still
   * mid-exec, or a CHILD that had not spoken.
   *
   * There is one way to reach this: the loop was parked with something still live under it and the
   * quiescence grace ran out (`Worker.read()`, `QUIESCE_GRACE_DEFAULT_MS` — which carries the
   * measurement for the child case). It is the honest other half of ending the run anyway — past the
   * grace the work is NOT waited for, nothing more arrives from it, and `close()` kills it — and
   * without a line here, "the answer and nothing else" and "the answer, with live work silently
   * abandoned" come out looking identical. Which matters because `main.ts` prints the answer and exits
   * 0 either way: the operator, and whoever reads the log afterwards, are the only readers of this.
   *
   * FROM HERE rather than from the worker, because this is the layer that can NAME the work:
   * `root.repls` carries each repl's name and how long it has been mid-exec, and `root.children` the
   * workers — each with its kind and how long it has been ALIVE (`Worker.aliveForSec`; a child that
   * never spoke has no `quietForSec`, which is `undefined` before a first handoff by design).
   *
   * A LIVE BRANCH IS NAMED BY ITS TOP: `status !== 'idle'` is the same test the grace used
   * (`#childrenIdle`, `worker.ts`), so a child that is itself parked on a live grandchild appears here
   * as one non-idle child — the name to start from, not a count to sum.
   *
   * NOT on the TTL path: `root.stop()` has just closed those repls and workers, so the list would be
   * empty by the time this could ask — and `--task-ttl exceeded` is already the line for that ending.
   */
  #reportLeftRunning(): void {
    const busy = this.root?.repls.filter((r) => r.running) ?? [];
    const children = this.root?.children.filter((c) => !c.terminal && c.status !== "idle") ?? [];
    if (busy.length === 0 && children.length === 0) return;
    const what = [
      ...busy.map((r) => `repl:${r.name} (mid-exec ${(r.busyForSec ?? 0).toFixed(1)}s)`),
      ...children.map((c) => `worker:${c.name} (${c.kind}, alive ${c.aliveForSec.toFixed(1)}s)`),
    ].join(", ");
    const n = busy.length + children.length;
    const line = `[loom] the run ended with ${n} still going: ${what} — ` +
      `not waited for, so nothing they would have said can arrive; close() stops them`;
    // BOTH SINKS, for the reason `settleAll` gives: the log is what a post-mortem reads, and the line
    // on stderr is for whoever is watching the run end.
    this.root?.logs.writeLine(line);
    console.error(line);
  }

  /** Snapshot the run so far — what run() returns, and what an interactive
   * session reports when the user disconnects. */
  result(timedOut = false): RolloutResult {
    const last = this.handoffs.at(-1);
    // A root that FAILED on a content refusal (`fatalOnProviderError`: a task run's) ends `refused`, not
    // `failed` — the one reading of `AgentWorker.refusal` that decides an outcome.
    const failed = this.root?.status === "failed";
    const refusal = failed && !timedOut ? this.root?.refusal : undefined;
    const outcome: RunOutcome = timedOut
      ? "timed_out"
      : !failed
      ? "completed"
      : refusal
      ? "refused"
      : "failed";
    return {
      finalText: last
        ? last.blocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text)
          .join(
            "\n",
          )
        : "",
      // `start()` may never have been called — a conversation opened and closed without a
      // message. That is a legitimate rollout with nothing in it, not an error.
      steps: this.root?.steps ?? 0,
      transcript: this.root?.transcript ?? [],
      // Agent outcomes exit 0; a wall-clock kill is a harness fault, and so is a ROOT that ended
      // `failed`. Only two things end the root that way, both harness faults: a provider error that
      // outlived its retries in a task run (`fatalOnProviderError`, agent.ts) and a crashed loop. This
      // read `timedOut` alone, so a task run whose every model call failed printed
      // `[loom] provider error: ...` as its answer and exited 0 — a gym scored a harness fault as a
      // trial. A failed DESCENDANT still does not propagate: only the root's own status is read here.
      // A REFUSAL is the third kind, exit 3: neither an answer nor a fault (`RolloutResult.outcome`).
      exitCode: outcome === "completed" ? 0 : outcome === "refused" ? 3 : 1,
      timedOut,
      outcome,
      ...(refusal
        ? {
          refusal: { provider: refusal.provider, signal: refusal.signal, message: refusal.message },
        }
        : {}),
      handoffs: this.handoffs,
    };
  }

  /** Every AGENT's transcript, root first — what writeTraces() dumps. The `kind` filter is why: a process
   * worker has no transcript, so not every worker contributes one. */
  agentTraces(): AgentTrace[] {
    const live = [...this.workers.values()]
      .filter((w): w is AgentWorker => w.kind === "agent")
      .map(traceOf);
    // Root first, as documented; the purged after the live (each has its own folder — `claim` suffixes a
    // reused name — so the order decides nothing else).
    return [...live, ...this.#retiredTraces];
  }

  /**
   * Re-push each agent's OWN tool catalogue. Call after a server is connected or disconnected mid-run.
   *
   * Both halves are needed: a LIVE repl only learns from the push, while a repl created LATER copies
   * the worker's snapshot — so updating the snapshot alone leaves running repls stale, and pushing
   * alone leaves the next repl stale.
   *
   * **EACH AGENT IS ASKED FOR ITS OWN LIST.** One shared `bridge.catalogue()` handed to every agent tells
   * a child it can call servers whose pushes it would never receive, and lets a sibling's `tally` be
   * reached under the name its owner chose. Still a loop over every agent, because a mount can change what
   * a PARENT sees too (its own server) — what matters is that each one is asked for its own list.
   *
   * A child does NOT inherit its parent's servers, deliberately: call-but-not-be-notified is exactly
   * the asymmetry that made the old behaviour confusing. A child mounts what it needs and its brief
   * says so (`tracking:mcp-registry-is-global`, "What NOT to fix").
   */
  refreshCatalogue(): void {
    for (const w of this.workers.values()) {
      if (w.kind === "agent") {
        (w as AgentWorker).setCatalogue(this.bridge.catalogue(w.id), workersOf(w));
      }
    }
  }

  /**
   * Stop every live worker, **one depth at a time, deepest depth first**.
   *
   * This was `for (const w of [...this.workers.values()].reverse()) await w.stop()` — insertion order
   * reversed, one whole `stop()` at a time — and it is the loop a quit actually spends its time in: the
   * shell workers of a session are stopped from HERE, not through the root's cascade, so parallelising
   * `Worker.stop()`'s children alone would have changed nothing about the wall clock
   * (`tracking:serial-shutdown-teardown`).
   *
   * **Depth is the axis, and it is explicit rather than inherited from the registry's order.** Everything
   * at one depth is siblings or cousins — no two of them are in each other's subtree — so one wave is
   * exactly the parallelism `proctree.ts` permits, and the wave is AWAITED before the next one up, so a
   * parent is never disposed while anything below it is still being killed. Flattening all depths into
   * one `allSettled` would happen to work (`Worker.stop()` recurses into its children first, and
   * `release()` memoises `#releasing`, so a parent launched beside its child still waits for it) — but it
   * would rest the deepest-first invariant on two mechanisms in other files. One wave per depth says it
   * here.
   *
   * The scan is created by the caller (`Session.close()`) or here and carries the shutdown record; the kill
   * sites kill by PROCESS GROUP (`proctree.ts`), so no wave reads a `ps` from it.
   */
  async close(scan: ProcScan = new ProcScan()): Promise<void> {
    // TIMED AS A PHASE, so a slow quit says WHERE it was slow — the run line becomes
    // `run loom — closed in 36.3s — workers 0.1s, temp dir 36.2s` and nobody has to ask
    // (`tracking:a-sync-tempdir-delete-blocks-the-quit`). A phase that cost nothing is not named.
    const workers = scan.report?.phase?.("workers");
    const byDepth = new Map<number, Worker[]>();
    for (const w of this.workers.values()) {
      const at = byDepth.get(w.depth);
      if (at) at.push(w);
      else byDepth.set(w.depth, [w]);
    }
    for (const depth of [...byDepth.keys()].sort((a, b) => b - a)) {
      await settleAll(
        "stopping the workers at depth " + depth,
        byDepth.get(depth)!.map((w) => w.stop(scan)),
      );
    }
    await this.bridge.close();
    workers?.();
    await this.#removeTmpDir(scan.report);
  }

  /**
   * This run's scratch directory — removed LAST, and never on the main thread.
   *
   * This was `Deno.removeSync(this.#tmpDir, { recursive: true })` as the FIRST statement of `close()`,
   * and it cost one quit 36.4 s of which 26 ms was killing things
   * (`tracking:a-sync-tempdir-delete-blocks-the-quit`). A run temp dir is normally a handful of files, but
   * it is granted to every repl, so anything can put a module cache in it — and a recursive SYNC delete of
   * thousands of files blocks the event loop for all of it. Nothing had been signalled yet, and the 2 s
   * interim tree could not fire until the delete returned, so it printed at 36.4 s with final durations:
   * the report said a quit was slow and could not say what was slow.
   *
   * Two changes and both load-bearing. `await`, so the loop keeps running: timers fire, the interim tree
   * is on time, and a second Ctrl-C reaches the signal handler. And AFTER the cascade, so the kills a
   * person is waiting for are never behind an optional tidy-up — the comment this replaces conceded the
   * tidiness was optional ("the OS would get to it eventually"), which is exactly why it has no business
   * preceding the work that matters or the report's numbers.
   *
   * AND IT IS BOUNDED, because "last" still means the human waits for it. One run dir held 3.86M files
   * left by killed test suites and a Ctrl-C took 113.9s of which 113.8s was this method — nothing blocked,
   * nothing delayed, a person watching a progress-free terminal for two minutes for a tidy-up the comment
   * itself calls optional. So it gets `TMP_REMOVE_MS` and the quit goes on without it — and what the budget
   * cannot finish is HANDED to a background `rm -rf` rather than abandoned (`handOffRemoval`,
   * `loom/tmpdir.ts`): measured 2026-10-21, 33,509 entries need ~13 s and 93,778 ~38 s, so no budget a quit
   * can afford ever removed a big tree, and the abandoned removal died with the `Deno.exit` right behind
   * it. A host with no `rm` still reports the dir as LEFT and where it is.
   *
   * IT ANNOUNCES ITSELF AT ITS BOUNDARY (`announce: true`), and it is the only phase that does. The kill wave
   * is already announced by the opening line — "SIGKILL, deepest first" IS the `workers` phase — while this
   * one runs after every kill is done and is the last thing the quit does, so without the announcement a
   * person gets no word about it until it is over. It also makes the ORDER readable without a clock: the
   * phase sequence
   * is `workers` opening, then `temp dir` opening, on a fast machine and a loaded one alike.
   *
   * WHAT SWEEPS WHAT IS LEFT DEPENDS ON WHICH HOME IT HAD. A `loom-run-…` folder under the OS temp root is
   * swept by the next START (`sweepStaleRunDirs`), where nobody is waiting. A session's `<runDir>/tmp` that
   * this could not finish stays inside the run folder, which is where a person goes looking for what a dead
   * run left rather than a bare name in the temp root — and `loom --doctor` reports it and offers to remove it. A
   * tree a handoff started and a Ctrl-C killed is a PARTIAL one, and both sweeps finish it where it stands.
   */
  async #removeTmpDir(record?: ShutdownRecorder): Promise<void> {
    const end = record?.phase?.("temp dir", { announce: true });
    const { finished, removal, handedOff } = await removeWithinBudget(
      this.#tmpDir,
      this.opts.tmpRemoveMs ?? TMP_REMOVE_MS,
      { handOff: this.opts.tmpHandOff !== false },
    );
    this.#tmpRemoval = removal;
    end?.(
      finished
        ? undefined
        // HANDED OVER is not the same as ABANDONED: a child `rm -rf` finishes the tree after this quit, so
        // the phase says where the work went instead of handing a person a path to reclaim by hand.
        : handedOff
        ? { handedOff: "a background rm -rf finishes it after this quit" }
        // The PATH, because that is what makes this a note rather than a leak — and `rm -rf` because a
        // person reading a shutdown report at 2am should not have to work out that it is safe to.
        : { gaveUp: this.#tmpDir + " (rm -rf to reclaim it)" },
    );
  }
}
