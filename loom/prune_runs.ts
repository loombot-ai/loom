/**
 * PRUNING A CONVERSATION'S RUN FOLDERS, AT STOP (Xiaohu, 2026-09-25; tracking:on-disk-layout).
 *
 * WHEN: when a session over a conversation STOPS - a loom session closing, and loombot closing each
 * session at shutdown (both go through Session.close) - and, for the SCRATCH ONLY, when one STARTS
 * (`sweepRunScratch`, from `Session.open`). The RUN-FOLDER prune stays stop-only: it judges a
 * conversation that a fresh start may not have yet. Best-effort: each half has its own budget
 * (STOP_PRUNE_BUDGET_MS, SCRATCH_STOP_BUDGET_MS), and idempotent - every decision is read off the
 * disk, so a stop that never ran (SIGKILL, crash) or was cut short by a budget is caught up by the
 * next clean stop, or by the next start.
 *
 * THE RULE, per conversation folder <workdir>/.loom/sessions/<name>/run-*. A run is KEPT if ANY holds:
 *   1. "newest"  it is among the conversation's KEEP_NEWEST (10) newest runs;
 *   2. "young"   it is younger than KEEP_DAYS (14) days;
 *   3. "since-compaction"  it is the run holding the ROOT agent's last compaction archive, or newer. The
 *      conversation file is REWRITTEN at compaction, so it names only the newest archive: it is read out
 *      of the one message marked about.kind "compaction". A conversation that never compacted (or whose
 *      marker names nothing in this folder) keeps EVERY run by this rule.
 *   4. "live"    its run.json (written at run START) names a pid that is alive and is not younger than
 *      the run - two processes can hold one conversation at once (loombot and a TUI, measured), so another
 *      live process's current run can look old. A run with no run.json predates it: rules 1-3 only.
 * Only the root's compactions count: a sub-agent's archives live inside its run and go with it.
 *
 * PRUNING A RUN KEEPS ITS ROOT ARCHIVES: everything goes EXCEPT root/trace/history-*.jsonl,
 * under the name loom wrote before 2026-11-08, and an existing session keeps it. They are the only copy
 * of the history before each compaction, and every message after one points at its own file, so "the
 * full text is in ..." stays true across a prune. A pruned run is a folder holding only that root/trace/;
 * a run with no root archive at all is removed entirely.
 *
 * THE SCRATCH IS NOT THE RECORD, and it is swept by a rule of its own (Xiaohu, 2026-10-11, twice:
 * 'loom 在退出的时候应该清理自己的 tmp folder，不要等 14 天'). A run's `tmp/` is its $TMPDIR
 * (`loom/session.ts`), and the two are three orders of magnitude apart: one measured run held
 * 1.02 GB / 13,016 files of scratch beside a 9.5 MB / 26 file record. The keep rules above are for the
 * RECORD, and they used to hold the scratch with it - which is how GB-scale temp data came to be kept
 * for the full KEEP_DAYS.
 *
 * So, at a clean stop and again at the next start: every run whose run.json names a process that is
 * PROVABLY GONE loses its `tmp/`, whether or not the rules above keep the run itself. Three things are
 * never a candidate: a run whose process is alive (one byte of a live run does not move, whatever else
 * is true of it); a run with no readable run.json (nothing proves its process is gone, and reclaiming
 * scratch is never worth a live run's scratch - note that such a run is nearly unreachable anyway, since
 * `tmp/` only survives a run that was SIGKILLed, and such a run has the run.json it wrote at START); and
 * a path the removal could not reach inside its budget, which is reported with its path and taken next
 * time rather than held on to.
 *
 * Only a conversation in the folder layout (<...>/.loom/sessions/<name>/conversation.jsonl) is judged:
 * a path-named conversation (--session ./notes.jsonl) shares its folder with whatever else is there.
 *
 * A DRY RUN deletes nothing and reports what WOULD go, with bytes:
 *     deno run -A loom/prune_runs.ts [--days-ahead N] <conversation.jsonl>...
 */
import { basename, dirname, join, resolve } from "@std/path";
import { RUN_START_FILE } from "./layout.ts";
import { handOffRemoval, removeWithinBudget } from "./tmpdir.ts";
import type { FrontEnd } from "./worker/system_prompt.ts";

/**
 * Is there a process with this pid, asked OF THE PID rather than of the process table?
 *
 * `kill(pid, 0)` is the null signal: nothing is delivered, the kernel only answers whether the pid is
 * there. `undefined` is "cannot say" — not a pid at all (a negative or non-integer one is read as a
 * process GROUP by `kill`, so it is never asked), or an error that is neither ESRCH nor EPERM — and every
 * caller treats that as alive, which is the same refusal a missing `ps` gets.
 *
 * WHY THIS EXISTS, MEASURED 2026-11-09. Spawning `ps` fails under the suite's own load: `snapshot()`
 * came back empty twice in a row (the two asks `processStarts` makes) while 900+ processes were listed
 * on this machine a moment earlier and a moment later. The answer used to be "the table cannot be read,
 * so nothing can be proved dead" — correct about the RECORD, useless about the SCRATCH: the start sweep
 * then swept nothing and wrote no line, so `prune_runs_test.ts`'s two sweep tests went red inside the
 * parallel suite while passing alone in a second. The fact a liveness question needs is "does this pid
 * exist", and the kernel answers it in one syscall that cannot run out of process slots. A second `ps`
 * was the same fact asked twice (072da96); this is a DIFFERENT source for it, which is what a failing
 * source needs — a longer wait for the same failing source is a postponed failure, not a fact.
 */
export function pidIsThere(pid: number): boolean | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    Deno.kill(pid, 0);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false; // ESRCH: no such process
    if (e instanceof Deno.errors.PermissionDenied) return true; // EPERM: it is there, it is not ours
    return undefined;
  }
}

/**
 * Is the run's process still there, given what `ps` could say — `null` when it could not be read at all?
 *
 * THE ONLY ANSWER THIS ACTS ON IS "THE PID DOES NOT EXIST": that is the one thing only a gone process
 * produces. Everything else is kept — a table that could not be read, a pid missing from a table that was
 * read (`ps` answers in one shot and can come back short on a loaded machine, which is why its silence is
 * not taken as death), a pid that belongs to a younger process (a reused number, so it is not the run's).
 * `probe` is injectable so a test can pin this decision without a process table at all.
 */
export function aliveByRecord(
  rec: RunStart,
  starts: Map<number, number> | null,
  probe: (pid: number) => boolean | undefined = pidIsThere,
): boolean {
  if (starts === null) return probe(rec.pid) !== false;
  const began = starts.get(rec.pid);
  if (began === undefined) return probe(rec.pid) !== false;
  // A reused pid: this process started after the run did, so it is not the run's.
  return began <= Date.parse(rec.startedAt) + START_SLACK_MS;
}

export const KEEP_NEWEST = 10;
export const KEEP_DAYS = 14;
/**
 * How long a stop may spend pruning. The worst case measured: a temp copy of loombot's real conversation
 * (31 runs, 54 MB) dated 30 days ahead, so 21 runs go in one stop - 136 ms in five of five runs, not cut
 * short. A stop with nothing to prune: 3-4 ms.
 */
export const STOP_PRUNE_BUDGET_MS = 250;
/**
 * How long a stop may spend removing the SCRATCH of runs that are over - its own budget rather than a
 * share of the one above, because judging a run is milliseconds and a GB of scratch is not.
 *
 * One second is the number `tmpdir.ts` derives for the run's OWN scratch (`TMP_REMOVE_MS`) and the argument
 * is the same: it is under STALL_MS (2 s, `shutdown.ts`), so a tidy-up can never be what makes a quit print
 * 'still stopping'.
 *
 * WHAT FITS IN IT WAS OVERSTATED HERE. "1,065 MB / 13,000 files went in 870 ms" (~15,000 entries/s) was big
 * files in a hot cache; a run's scratch is thousands of TINY ones, which remove at 2,164-2,678 entries/s
 * (`REMOVE_ENTRIES_PER_S`, measured twice on 2026-10-21). So most of what this pass exists for does NOT fit,
 * and that is the point of the change: what the budget cannot finish is HANDED to a background `rm -rf`
 * (`handOffRemoval`) rather than named for the next stop, which only retired the same attempt one process
 * later - 668 MB and 110 MB of it were still on this machine's disk on 2026-10-21.
 */
export const SCRATCH_STOP_BUDGET_MS = 1000;

/**
 * How long a START waits for the same sweep before carrying on without it (the removal keeps going).
 *
 * The same number and the same argument as `tmpdir.ts` START_SWEEP_BUDGET_MS: a task run leaves through
 * Deno.exit about 0.4 s after it starts, so a sweep nobody waits for never finishes in one.
 */
export const SCRATCH_START_BUDGET_MS = 300;

const RUN_NAME = /^run-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/;
/**
 * A root archive: `history-<n>.jsonl` (what compaction n removed), `quarantined-<n>.jsonl`, and
 * migration (a session that already has one keeps it), and this is the gate that deletes: a prune that
 * did not recognise the old name would take the only copy of that history with the run.
 */
const ARCHIVE = /^(history|quarantined)-\d+\.jsonl$/;
const DAY_MS = 86_400_000;
/** A pid's process may have started a little AFTER the run's stamp was taken - never before it. */
const START_SLACK_MS = 5_000;

/** What a run says about itself at START: enough to tell, later, whether its process is still alive. */
export interface RunStart {
  pid: number;
  startedAt: string;
  provider?: string;
  /** The front end the run was opened through (`SessionOptions.frontEnd`). Absent for task mode, and for
   * every run written before it was recorded — which is why absent means UNKNOWN, never "the same". */
  frontEnd?: FrontEnd;
}

/** Write run.json into a run folder, making it. Never throws: a missing record costs only rule 4. */
export function writeRunStart(
  run: string,
  provider?: string,
  pid = Deno.pid,
  now = new Date(),
  frontEnd?: FrontEnd,
): void {
  try {
    Deno.mkdirSync(run, { recursive: true });
    const rec: RunStart = {
      pid,
      startedAt: now.toISOString(),
      ...(provider ? { provider } : {}),
      ...(frontEnd ? { frontEnd } : {}),
    };
    Deno.writeTextFileSync(join(run, RUN_START_FILE), JSON.stringify(rec) + "\n");
  } catch { /* the run proceeds; only the liveness rule loses its evidence */ }
}

export type Keep = "newest" | "young" | "since-compaction" | "live";

interface RunVerdict {
  name: string;
  /** Every rule that keeps it; EMPTY means it is pruned (or would be, in a dry run). */
  keep: Keep[];
  /** Bytes a DRY RUN would delete: everything but the root archives. 0 for a kept run, and 0 in a real
   * prune, which does not size what it deletes (the count is only for the report). */
  bytes: number;
  /** A run already pruned earlier: nothing left to delete. */
  alreadyPruned?: boolean;
}

interface PruneResult {
  folder: string;
  /** Why nothing was judged, when nothing was. */
  skipped?: string;
  /** The run named by the root's last compaction, if any - rule 3's line. */
  lastCompaction?: string;
  runs: RunVerdict[];
  /** Runs actually pruned now (in a dry run: that WOULD be). */
  pruned: string[];
  bytes: number;
  /**
   * Runs whose SCRATCH (`<run>/tmp`) was taken: every run whose process is provably gone, whether or
   * not the rules above hold its RECORD. In a dry run: which WOULD be taken.
   */
  scratchSwept: string[];
  /** Every run whose scratch was LEFT, with the reason - the claim a reader checks instead of trusting. */
  scratchKept: { name: string; why: string }[];
  /** Bytes the scratch would give back. A DRY RUN only: a real sweep does not size what it deletes. */
  scratchBytes: number;
  /** Paths a removal was still walking when its budget ran out: what a person can `rm -rf`. */
  scratchLeft: string[];
  /**
   * Paths a removal HANDED to a background `rm -rf` instead of leaving on disk: a tree too big for any
   * budget a stop can afford (13-38 s measured 2026-10-21) which a child finishes after we exit. Not a
   * leftover - there is nothing to reclaim by hand - but named, because what this process started should
   * be visible in its own report.
   */
  scratchHandedOff: string[];
  /**
   * Removals still running when this returned - the budget ran out, and the work does not stop for it.
   * Returned so a TEST can await them instead of tripping the op sanitizer (`tmpdir.ts`).
   */
  scratchRemovals: Promise<void>[];
  /** The budget the scratch sweep was given, for the report line. */
  scratchBudgetMs: number;
  /**
   * The folder is an ARCHIVED session — the path named an archive, not `conversation.jsonl` — so rules 1
   * to 3 are moot and only a LIVE run is kept (see `pruneRuns`).
   */
  archived?: true;
  /** The budget ran out before every run was judged or pruned; the next stop continues. */
  cutShort: boolean;
  elapsedMs: number;
}

export interface PruneOptions {
  now?: number;
  budgetMs?: number;
  dryRun?: boolean;
  /**
   * Judge and prune RUN FOLDERS by the keep rules above. FALSE is the START sweep (`sweepRunScratch`):
   * no conversation is there to judge rule 3 against, so nothing but scratch goes.
   */
  prune?: boolean;
  /** How long the scratch sweep may take. Defaults to SCRATCH_STOP_BUDGET_MS. */
  scratchBudgetMs?: number;
  /**
   * Hand scratch too big for the budget to a background `rm -rf` rather than naming it for the next stop
   * (default TRUE; never in a dry run, which deletes and starts nothing). False is for a host without `rm`
   * and for a test that is asserting the leftover report.
   */
  scratchHandOff?: boolean;
  /**
   * Liveness of a run's recorded process. Defaults to one ps snapshot, taken only if some run needs it.
   * Answers true when it cannot tell: a run that cannot be proved dead is kept.
   */
  alive?: (start: RunStart) => boolean | Promise<boolean>;
}

const CONVO = "conversation.jsonl";

/**
 * THE SESSION FOLDER a path belongs to, or undefined when the path is not in the folder layout.
 *
 * `<dir>/.loom/sessions/<session>/<file>.jsonl`, where the file need not be `conversation.jsonl`: a
 * session whose conversation was ARCHIVED — deleted through loombot, or cleared — has a
 * `deleted-<stamp>.jsonl` where the conversation was, and its run folders are still that session's to
 * sweep. This read `conversation.jsonl` and nothing else, which made an archived session's runs
 * unreachable by any caller and left them on disk for good.
 *
 * A path that is not inside a `.loom/sessions/` folder is still refused, which is what keeps
 * `--session ./notes.jsonl` out of this function however it is spelled.
 */
function layoutFolder(path: string): string | undefined {
  const file = resolve(path);
  const folder = dirname(file);
  const sessions = dirname(folder);
  if (basename(sessions) !== "sessions" || basename(dirname(sessions)) !== ".loom") {
    return undefined;
  }
  return folder;
}

function runTime(name: string): number | undefined {
  const m = name.match(RUN_NAME);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  const t = Date.parse(y + "-" + mo + "-" + d + "T" + h + ":" + mi + ":" + s + "Z");
  return Number.isNaN(t) ? undefined : t;
}

/**
 * The run holding the ROOT's last compaction archive, read from the conversation: the message marked
 * about.kind "compaction" (there is one - the file is rewritten at each compaction), and the archive
 * path in its text, which must be <folder>/run-X/root/trace/history-N.jsonl (or the older
 * sub-agent's archive is
 * under root/agents/, so it can never match. undefined: never compacted, or it names nothing here.
 */
function lastRootCompactionRun(conversation: string, folder: string): string | undefined {
  let text: string;
  try {
    text = Deno.readTextFileSync(conversation);
  } catch {
    return undefined;
  }
  let newest: string | undefined;
  for (const line of text.split("\n")) {
    // Cheap prefilter: a multi-megabyte conversation is parsed only where the marker can be.
    if (!line.includes('"compaction"')) continue;
    let msg: { about?: { kind?: string }; content?: unknown };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.about?.kind !== "compaction") continue;
    const body = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? "");
    for (
      const m of body.matchAll(
        // one compaction message, and rule 3 has to read that too or the run that holds it is pruned.
        /(\/[^\s"\\]+)\/(run-[^\s"\\/]+)\/root\/trace\/history-\d+\.jsonl/g,
      )
    ) {
      if (resolve(m[1]) !== folder) continue;
      if (newest === undefined || m[2] > newest) newest = m[2];
    }
  }
  return newest;
}

/**
 * The front end the conversation in `folder` was last open through: the NEWEST run folder other than
 * `except` (the run starting now), read from its run.json. `undefined` when that is unknown — no earlier
 * run, a run with no run.json (it predates the record), or one that recorded none (task mode, or written
 * before `frontEnd` was). Only the newest counts: an older run's front end is not where it was LAST open.
 */
export function lastFrontEnd(folder: string, except?: string): FrontEnd | undefined {
  let newest: string | undefined;
  try {
    for (const e of Deno.readDirSync(folder)) {
      if (!e.isDirectory || e.name === except || runTime(e.name) === undefined) continue;
      if (newest === undefined || e.name > newest) newest = e.name; // the stamp sorts as the time
    }
  } catch {
    return undefined;
  }
  if (newest === undefined) return undefined;
  const fe = readRunStart(join(folder, newest))?.frontEnd;
  return fe === "web" || fe === "terminal" ? fe : undefined;
}

function readRunStart(run: string): RunStart | undefined {
  try {
    const rec = JSON.parse(Deno.readTextFileSync(join(run, RUN_START_FILE)));
    if (typeof rec?.pid === "number" && typeof rec?.startedAt === "string") return rec as RunStart;
  } catch { /* no record: the run predates run.json, or its start could not write one */ }
  return undefined;
}

/**
 * One ps, lazily: pid -> the instant its process started. null when ps failed.
 *
 * A FAILED ps IS ASKED A SECOND TIME, and that is a fact asked twice rather than a failure postponed
 * (MEASURED 2026-11-09: inside the parallel suite `ps` fails intermittently on this 8-core Mac, and the
 * conservative answer - "cannot prove it dead, so keep everything" - makes a start sweep find nothing.
 * Two prune tests red on it while passing alone in a second; the serial suite is green). The second ask is
 * the same fact, not a longer wait: `a-raised-timeout-is-a-postponed-failure` is about a clock, and there
 * is no clock here - the process table is either readable or it is not, and the machine answers a moment
 * later when it was only out of process slots.
 *
 * AND WHEN BOTH ASKS FAIL, that is no longer the end of the question: `aliveByRecord` asks the pid itself
 * (`pidIsThere`), which is the second SOURCE a fact needs rather than a longer wait for a failing one.
 * The retry is still worth its 250 ms for what one pid cannot answer - a readable table gives a pid's own
 * start time, which is how a REUSED number is told from the run's process.
 */
async function processStarts(now: number): Promise<Map<number, number> | null> {
  const once = async (): Promise<Map<number, number> | null> => {
    try {
      const { snapshot, ageSeconds } = await import("./doctor.ts");
      const procs = await snapshot();
      if (procs.length === 0) return null;
      return new Map(procs.map((p) => [p.pid, now - ageSeconds(p.etime) * 1000]));
    } catch {
      return null;
    }
  };
  const first = await once();
  if (first !== null) return first;
  await new Promise((r) => setTimeout(r, 250));
  return await once();
}

/**
 * Is there a DIRECTORY here? The one question the scratch pass asks before it needs a liveness answer,
 * and `lstat` on purpose: a `tmp` that is a symlink is not a candidate, so nothing here can be talked
 * into walking out of the run folder it was asked about.
 */
async function isDir(path: string): Promise<boolean> {
  try {
    return (await Deno.lstat(path)).isDirectory;
  } catch {
    return false;
  }
}

/** Bytes under a path, not following links. */
async function sizeOf(path: string): Promise<number> {
  let st: Deno.FileInfo;
  try {
    st = await Deno.lstat(path);
  } catch {
    return 0;
  }
  if (!st.isDirectory) return st.size;
  let total = 0;
  for await (const e of Deno.readDir(path)) total += await sizeOf(join(path, e.name));
  return total;
}

/** What pruning a run deletes: every path in it except root/trace/<archive>. */
async function doomed(run: string): Promise<string[]> {
  const out: string[] = [];
  const list = async (dir: string): Promise<Deno.DirEntry[]> => {
    const es: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) es.push(e);
    } catch { /* gone */ }
    return es;
  };
  for (const e of await list(run)) {
    if (e.name === "root" && e.isDirectory) {
      const root = join(run, "root");
      for (const r of await list(root)) {
        if (r.name === "trace" && r.isDirectory) {
          const trace = join(root, "trace");
          for (const t of await list(trace)) {
            if (!(t.isFile && ARCHIVE.test(t.name))) out.push(join(trace, t.name));
          }
        } else out.push(join(root, r.name));
      }
    } else out.push(join(run, e.name));
  }
  return out;
}

/** Remove a run's now-empty skeleton: trace, root, the run itself - each only if empty. */
async function removeIfEmpty(run: string): Promise<void> {
  for (const p of [join(run, "root", "trace"), join(run, "root"), run]) {
    try {
      await Deno.remove(p); // NOT recursive: anything still in it (an archive) stops it
    } catch { /* not empty, or not there */ }
  }
}

export async function pruneRuns(
  conversation: string,
  opts: PruneOptions = {},
): Promise<PruneResult> {
  const t0 = Date.now();
  const deadline = t0 + (opts.budgetMs ?? STOP_PRUNE_BUDGET_MS);
  const now = opts.now ?? Date.now();
  const keepMs = KEEP_DAYS * DAY_MS;
  const folder = layoutFolder(conversation) ?? resolve(dirname(conversation));
  const out: PruneResult = {
    folder,
    runs: [],
    pruned: [],
    bytes: 0,
    scratchSwept: [],
    scratchKept: [],
    scratchBytes: 0,
    scratchLeft: [],
    scratchHandedOff: [],
    scratchRemovals: [],
    scratchBudgetMs: opts.scratchBudgetMs ?? SCRATCH_STOP_BUDGET_MS,
    cutShort: false,
    elapsedMs: 0,
  };
  const done = (skipped?: string) => {
    if (skipped) out.skipped = skipped;
    out.elapsedMs = Date.now() - t0;
    return out;
  };
  if (!layoutFolder(conversation)) return done("not a folder-layout conversation");
  // A LIVE CONVERSATION OR AN ARCHIVED ONE, and the path the caller handed in is what decides:
  // `conversation.jsonl` is a session whose transcript is still there, an archive
  // (`deleted-<stamp>.jsonl`, `cleared-<stamp>.jsonl`) is a session nobody will open again.
  //
  // A `conversation.jsonl` that is GONE keeps the old refusal: rules 1 to 3 cannot be judged over a
  // conversation that is not there, so every run is kept and the caller is told why.
  const live = basename(resolve(conversation)) === CONVO;
  // WHY THE RUN FOLDERS ARE NOT JUDGED, when they are not. It is NOT a reason to skip the scratch:
  // nothing about a run's `tmp/` depends on the conversation, so a stop whose conversation was never
  // written still takes the scratch of the runs that are over.
  let unjudged: string | undefined;
  if (live && opts.prune !== false) {
    try {
      Deno.statSync(conversation);
    } catch {
      unjudged = "no conversation file: rule 3 cannot be judged, so every run is kept";
    }
  }
  if (!live) out.archived = true;
  const names: string[] = [];
  try {
    for (const e of Deno.readDirSync(folder)) {
      if (e.isDirectory && runTime(e.name) !== undefined) names.push(e.name);
    }
  } catch (e) {
    return done("cannot list the folder: " + (e as Error).message);
  }
  names.sort(); // the stamp sorts as the time
  // RULE 3 IS ABOUT THE CONVERSATION. An archived session has none to keep a run for, and its compaction
  // archives survive a pruned run anyway (`doomed` keeps every `<run>/root/trace/*.jsonl`), so the whole
  // chain a person could still read stays.
  // (Not read at all on a START sweep: a multi-megabyte conversation parsed for a rule the caller has
  // switched off.)
  const last = live && opts.prune !== false
    ? lastRootCompactionRun(conversation, folder)
    : undefined;
  if (last) out.lastCompaction = last;
  const newest = new Set(names.slice(-KEEP_NEWEST));

  let starts: Map<number, number> | null | undefined; // undefined: not taken yet
  const alive = opts.alive ?? (async (rec: RunStart) => {
    // The REAL clock, not opts.now: ps ages are measured from this instant, whatever date a dry run pretends.
    if (starts === undefined) starts = await processStarts(Date.now());
    return aliveByRecord(rec, starts);
  });

  // Oldest first: they are the ones most worth reclaiming if the budget runs out.
  //
  // PASS 1, THE RECORD: the keep rules, and the whole run folder of a run none of them holds. Skipped
  // entirely when the caller asked for the scratch alone (`sweepRunScratch`, the START sweep).
  // (An EMPTY list is how the START sweep switches this pass off, which is why the flag is read once
  // here rather than inside the loop.)
  const judge = opts.prune === false ? [] : names;
  for (const name of judge) {
    if (Date.now() > deadline) {
      out.cutShort = true;
      break;
    }
    const run = join(folder, name);
    const keep: Keep[] = [];
    // NOT FOR AN ARCHIVED SESSION: nothing will read this run again, so the rules that keep a run near a
    // conversation — the newest ten, the last fourteen days, the one the stack is still resting on — are
    // exactly the ones that would hold its logs and its pastes on disk for good. What survives is the
    // session's transcript, archived beside it, and the compaction archives inside whatever goes.
    if (live) {
      if (newest.has(name)) keep.push("newest");
      if (now - runTime(name)! < keepMs) keep.push("young");
      if (last === undefined || name >= last) keep.push("since-compaction");
    }
    if (keep.length === 0) {
      const rec = readRunStart(run);
      // AN ARCHIVED SESSION AND THIS PROCESS. The run.json of a session deleted through loombot names
      // THIS process's pid — that is what a harness is — so rule 4 would keep every run of the very
      // session this call exists to sweep, for good. The rule is about a process that might still be
      // WRITING the run; the one that called this stopped the session first, so it is not that. Any
      // OTHER live process still is, and its run is kept.
      const self = !live && rec?.pid === Deno.pid;
      if (rec && !self && await alive(rec)) keep.push("live");
    }
    const verdict: RunVerdict = { name, keep, bytes: 0 };
    out.runs.push(verdict);
    if (keep.length > 0) continue;
    const paths = await doomed(run);
    if (paths.length === 0) {
      verdict.alreadyPruned = true;
      continue;
    }
    for (const p of paths) {
      // SIZED ONLY IN A DRY RUN: the count is for the report, and walking every file before deleting it
      // took the worst real stop from 240 ms to 136. A stop's own prune reports runs, not bytes.
      if (opts.dryRun) {
        verdict.bytes += await sizeOf(p);
        continue;
      }
      if (Date.now() > deadline) {
        out.cutShort = true;
        break;
      }
      try {
        await Deno.remove(p, { recursive: true });
      } catch { /* gone already, or held: the next stop tries again */ }
    }
    if (!opts.dryRun) await removeIfEmpty(run);
    out.pruned.push(name);
    out.bytes += verdict.bytes;
    if (out.cutShort) break;
  }

  // PASS 2, THE SCRATCH: the `tmp/` of every run whose process is provably gone. ONE walk with two jobs,
  // because a stop should pay for one ps snapshot rather than one per job (a ps is ~150 ms on this machine
  // and the judging budget alone is 250 ms). Its OWN clock, started when it starts: judging a run is
  // milliseconds and a GB of scratch is not, so a share of the same budget would cut the deletion off at
  // nothing.
  const scratchBudget = opts.scratchBudgetMs ?? SCRATCH_STOP_BUDGET_MS;
  // THE CLOCK STARTS AT THE FIRST REMOVAL, not here: the one `ps` a liveness answer costs (~150 ms on
  // this machine, over a second under load) is not the deleting being budgeted, and charging the one to
  // the other is how a loaded machine would decide it had run out of time before it removed anything.
  // It is taken at most once (`alive` keeps its snapshot), so every later removal starts from a full
  // budget minus what the deletions before it spent.
  let until = 0;
  let spent = false; // the deadline has passed: every later run is REPORTED, none is started in process
  const handOff = !opts.dryRun && (opts.scratchHandOff ?? true);
  for (const name of names) {
    const dir = join(folder, name, "tmp");
    // THE CHEAP QUESTION FIRST. Most runs have no scratch at all - their own stop took it - and a run
    // with none must not cost a liveness answer, which is what keeps an ordinary stop free of the ps.
    if (!(await isDir(dir))) continue;
    const rec = readRunStart(join(folder, name));
    if (!rec) {
      out.scratchKept.push({ name, why: "no run.json: nothing proves its process is gone" });
      continue;
    }
    if (await alive(rec)) {
      out.scratchKept.push({ name, why: "its process (pid " + rec.pid + ") is alive" });
      continue;
    }
    if (until === 0) until = Date.now() + scratchBudget;
    if (spent || Date.now() >= until) {
      // NOT STARTED IN PROCESS, and deliberately not started as `removeWithinBudget(dir, 0)`: that races a
      // zero timer and leaves the removal RUNNING, so a stop with a dozen over-budget runs would launch a
      // dozen recursive deletes into a process that is about to exit.
      //
      // HANDED OFF instead, which is the fix for what this branch used to leak: a tree of 33,509 entries
      // needs ~13 s and one of 93,778 ~38 s (measured 2026-10-21), so NO budget a stop or a start can
      // afford would ever remove it, and naming the path for the next stop only retired the same attempt
      // one process later. `rm -rf` in a child outlives us and finishes; `handOffRemoval` says whether it
      // was started, and only when it was not does the path come back as a leftover.
      spent = true;
      if (handOff && handOffRemoval(dir)) out.scratchHandedOff.push(dir);
      else {
        out.scratchKept.push({ name, why: "the " + scratchBudget + " ms scratch budget ran out" });
        out.scratchLeft.push(dir);
      }
      continue;
    }
    if (opts.dryRun) {
      out.scratchSwept.push(name);
      out.scratchBytes += await sizeOf(dir);
      continue;
    }
    const { finished, removal, handedOff } = await removeWithinBudget(
      dir,
      Math.max(0, until - Date.now()),
      { handOff },
    );
    out.scratchRemovals.push(removal);
    if (finished) out.scratchSwept.push(name);
    else if (handedOff) {
      out.scratchHandedOff.push(dir);
      out.scratchKept.push({ name, why: "handed to a background rm -rf at the budget" });
    } else {
      out.scratchLeft.push(dir);
      out.scratchKept.push({ name, why: "still being removed when the budget ran out" });
    }
  }
  return done(unjudged);
}

/**
 * One line for the run's log, or undefined when there is nothing worth saying: what went, and - when
 * something did not - the PATH it is still at, because a leftover a person can `rm -rf` is a note and one
 * they cannot find is a leak (`tmpdir.ts`, and `shutdown.ts` PhaseEnd, which say the same about the run's
 * own scratch).
 */
export function pruneLine(r: PruneResult): string | undefined {
  const swept = r.scratchSwept.length;
  const handedOff = r.scratchHandedOff.length;
  if (
    r.pruned.length === 0 && !r.cutShort && swept === 0 && handedOff === 0 &&
    r.scratchLeft.length === 0
  ) {
    return undefined;
  }
  const parts: string[] = [];
  if (r.pruned.length || r.cutShort) {
    parts.push("pruned " + r.pruned.length + " old run(s) (root archives kept)");
  }
  if (swept) parts.push("removed the scratch (tmp/) of " + swept + " run(s) that are over");
  if (handedOff) {
    parts.push(
      "handed the scratch of " + handedOff +
        " run(s) to a background rm -rf, which finishes it after " +
        "this process",
    );
  }
  if (r.scratchLeft.length) {
    parts.push(
      "could not remove the scratch of " + r.scratchLeft.length + " run(s) in the " +
        r.scratchBudgetMs + " ms budget - left behind " +
        r.scratchLeft.join(", ") + " (rm -rf to reclaim it, or the next start continues)",
    );
  }
  if (r.cutShort) {
    parts.push("cut short by the " + STOP_PRUNE_BUDGET_MS + " ms budget, the next stop continues");
  }
  // NO "at stop" IN IT: the START sweep writes through this same line, and a line that names the wrong
  // moment is worse than one that names none.
  return "[loom] " + r.folder + ": " + parts.join("; ") + " in " + r.elapsedMs + " ms" +
    (r.archived ? "; an ARCHIVED session keeps no run but a live one" : "");
}
/**
 * THE START SWEEP: the scratch of every run that is over, taken when a session OPENS.
 *
 * A run that was SIGKILLed never had a close, so its own stop never came and the record rules below are
 * the only thing that would ever have looked at it - which, for a run the rules keep, means KEEP_DAYS of
 * its GB-scale `tmp/` on disk (Xiaohu, 2026-10-11: 'loom 在退出的时候应该清理自己的 tmp folder，不要等 14
 * 天'). This is the same walk with the keep rules switched OFF (`prune: false`): nothing is judged against
 * a conversation that a fresh session may not have yet, and nothing but `tmp/` is removed.
 *
 * Bounded (`SCRATCH_START_BUDGET_MS`) and never fatal. Whatever the budget cut short keeps being removed
 * in the background - the returned `scratchRemovals` are those promises, for a TEST to await - and what
 * was not even started is in `scratchLeft`, which the caller reports.
 */
export function sweepRunScratch(
  conversation: string,
  opts: PruneOptions = {},
): Promise<PruneResult> {
  return pruneRuns(conversation, {
    ...opts,
    prune: false,
    scratchBudgetMs: opts.scratchBudgetMs ?? SCRATCH_START_BUDGET_MS,
  });
}

if (import.meta.main) {
  // DRY RUN ONLY: this entry point never deletes. The real prune happens at a session's stop.
  const args = [...Deno.args];
  let ahead = 0;
  const i = args.indexOf("--days-ahead");
  if (i >= 0) {
    ahead = Number(args[i + 1]);
    args.splice(i, 2);
  }
  if (args.length === 0 || !Number.isFinite(ahead)) {
    console.error(
      "usage: prune_runs.ts [--days-ahead N] <conversation.jsonl>...   (dry run; deletes nothing)",
    );
    Deno.exit(2);
  }
  const now = Date.now() + ahead * DAY_MS;
  for (const file of args) {
    const r = await pruneRuns(file, { dryRun: true, now, budgetMs: 60_000 });
    console.log(
      r.folder + (ahead ? "  (date moved " + ahead + " days ahead)" : "") +
        (r.skipped ? "  SKIPPED: " + r.skipped : "") +
        "\n  runs " + r.runs.length + ", last root compaction in " +
        (r.lastCompaction ?? "(none)") +
        "\n  WOULD prune " + r.pruned.length + " run(s), " + (r.bytes / 1e6).toFixed(1) + " MB" +
        "\n  WOULD remove the scratch (tmp/) of " + r.scratchSwept.length + " run(s), " +
        (r.scratchBytes / 1e6).toFixed(1) + " MB" +
        " (judged in " + r.elapsedMs + " ms)",
    );
    for (const v of r.runs) {
      console.log(
        "    " + v.name + "  " + (v.keep.length ? "keep: " + v.keep.join(",") : "PRUNE " +
          (v.alreadyPruned ? "(already pruned)" : (v.bytes / 1e6).toFixed(2) + " MB")),
      );
    }
  }
}
