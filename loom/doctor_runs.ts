/**
 * `loom --doctor`'s RUNS and SCRATCH rows: what this workdir's old runs and leftover scratch cost, and the two
 * questions that clear them — each DEFAULT NO, each on a terminal only (Xiaohu, 2026-12-18).
 *
 * WHY THE DOCTOR AND NOT THE STOP. A session's stop used to prune its conversation's old runs, and its start
 * swept the scratch of runs it judged dead, by pid and `ps` start time (`prune_runs.ts` has the history). Both
 * were deletions decided about ANOTHER process. Now a run is SEALED by its own close (`prune_runs.ts`
 * `sealRun`) and its final files are compressed by their own writers (`run_gzip.ts`), so what is left to
 * decide is a person's: whether the old record is worth its disk. This file reports it and asks.
 *
 *   RUNS     every run outside the keep rules (newest 10 / 14 days / since the root's last compaction), with
 *            its size. Only a SEALED one is offered; an unsealed one — still running, killed, or written by a
 *            loom from before sealing — is counted and never touched. No pid is read and no `ps` is taken:
 *            a live run is not a candidate because it has not sealed, which is by construction.
 *            A run written by a loom from before sealing (LEGACY) is therefore never offered either: the row
 *            says so, and removing one is a person's `rm -rf` (Xiaohu, 2026-12-18: no guess about its writer).
 *   SCRATCH  every `<run>/tmp` still on disk. A clean exit removes its own, so what is here is a killed run's,
 *            or a removal a quit handed to a background `rm -rf` that has not finished — or a LIVE run's. So
 *            it is TWO questions: the scratch of SEALED runs (over by their writer's word), and the scratch of
 *            UNSEALED runs, each listed with when it was last modified — information for the person, not a
 *            liveness verdict. Both default no. The run holding this doctor's own `TMPDIR` or cwd is never in
 *            either: that is a fact about the doctor itself (an agent running `loom --doctor` from its repl),
 *            not a guess about another process.
 *   PLAIN    final streams a SEALED run left uncompressed — a release whose compression budget ran out
 *            (`run_gzip.ts` `COMPRESS_BUDGET_MS`) — offered for compressing, default no. Sealed means every
 *            writer of the run is done, so this is the same `compressFinal` its writer would have run.
 *
 * Sizing a scratch tree can take a minute on a big one (13 s for 33,509 entries, `tmpdir.ts`), so it has a
 * budget, and a size it could not finish is printed as a floor (`>=`).
 */
import { join, resolve } from "@std/path";
import { isSealed, type PruneResult, pruneRuns, runTime, sizeOf } from "./prune_runs.ts";
import { compressAll, type Compressed, finalStreamsOf } from "./run_gzip.ts";
import { CHILD_KINDS } from "./segments.ts";

/** How long the report may spend sizing scratch trees before it prints floors instead. */
export const SIZE_BUDGET_MS = 3000;

export interface OldRun {
  /** The session folder's name, `<workdir>/.loom/sessions/<session>`. */
  session: string;
  name: string;
  /** The bytes a prune would delete (everything but the root archives) — for an unsealed run, its record
   * outside `tmp/`, which is what pruning it would have cost. */
  bytes: number;
}

export interface Scratch {
  /** `<run>/tmp`, absolute. */
  path: string;
  /** `<session>/<run>`, or `runs/<run>` for a run with no session. */
  label: string;
  sealed: boolean;
  bytes: number;
  /** False when the sizing budget ran out inside this tree: `bytes` is a floor. */
  sized: boolean;
  /** The newest modification time seen in the tree (ms), within the sizing budget — shown, never judged. */
  modifiedAt: number;
}

/** A final stream a sealed run left plain: what the PLAIN question offers to compress. */
export interface PlainFinal {
  path: string;
  append: boolean;
  bytes: number;
}

export interface RunsReport {
  /** Sealed runs outside every keep rule: what the RUNS question offers. */
  prunable: OldRun[];
  /** Runs outside every keep rule that never sealed: counted, never offered. */
  unsealed: OldRun[];
  scratch: Scratch[];
  /** Runs left out of every question because they hold this doctor's own `TMPDIR` or cwd: their labels. */
  own: string[];
  /** Final streams sealed runs left plain. */
  plainFinal: PlainFinal[];
  /** Session folders read, and runs in them. */
  sessions: number;
  runs: number;
  /** The conversation each session with something prunable is judged by — what the prune re-reads. */
  judgedBy: Map<string, string>;
  elapsedMs: number;
}

const ARCHIVED = /^(deleted|cleared)-.*\.jsonl$/;

/** The conversation a session folder is judged by: `conversation.jsonl`, else its newest archive. */
function conversationOf(folder: string): string {
  const live = join(folder, "conversation.jsonl");
  try {
    Deno.statSync(live);
    return live;
  } catch { /* archived, or never written */ }
  let newest: string | undefined;
  try {
    for (const e of Deno.readDirSync(folder)) {
      if (e.isFile && ARCHIVED.test(e.name) && (newest === undefined || e.name > newest)) {
        newest = e.name;
      }
    }
  } catch { /* unreadable */ }
  return newest ? join(folder, newest) : live;
}

function dirs(path: string): string[] {
  try {
    return [...Deno.readDirSync(path)].filter((e) => e.isDirectory).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/** Bytes under `path` until `deadline`; `sized` false when the walk was cut. */
async function sizeWithin(
  path: string,
  deadline: number,
): Promise<{ bytes: number; sized: boolean; modifiedAt: number }> {
  let bytes = 0;
  let sized = true;
  let modifiedAt = 0;
  const walk = async (p: string): Promise<void> => {
    if (Date.now() > deadline) {
      sized = false;
      return;
    }
    let st: Deno.FileInfo;
    try {
      st = await Deno.lstat(p);
    } catch {
      return;
    }
    modifiedAt = Math.max(modifiedAt, st.mtime?.getTime() ?? 0);
    if (!st.isDirectory) {
      bytes += st.size;
      return;
    }
    try {
      for await (const e of Deno.readDir(p)) {
        await walk(join(p, e.name));
        if (!sized) return;
      }
    } catch { /* gone, or unreadable */ }
  };
  await walk(path);
  return { bytes, sized, modifiedAt };
}

/** A run's record outside its `tmp/`. */
async function recordBytes(run: string): Promise<number> {
  let n = 0;
  for (const e of [...Deno.readDirSync(run)]) {
    if (e.name === "tmp") continue;
    n += await sizeOf(join(run, e.name));
  }
  return n;
}

/** `path`, real where it exists, so `/var/...` and `/private/var/...` compare as the one folder they are. */
function realOr(path: string): string {
  try {
    return Deno.realPathSync(path);
  } catch {
    return resolve(path);
  }
}

/** Is `path` the folder `run`, or inside it? */
function within(path: string, run: string): boolean {
  return path === run || path.startsWith(run + "/");
}

/** THE PROCESS'S OWN PLACES: its `TMPDIR` and its cwd. The run that holds either is the doctor's own. */
function selfPaths(): string[] {
  const out: string[] = [];
  const tmp = Deno.env.get("TMPDIR");
  if (tmp) out.push(tmp);
  try {
    out.push(Deno.cwd());
  } catch { /* cwd removed */ }
  return out;
}

/** Every agent folder of a run: `root`, and its children along `CHILD_KINDS` (`segments.ts`), recursively. */
function agentFolders(run: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    out.push(dir);
    for (const kind of CHILD_KINDS) {
      for (const child of dirs(join(dir, kind))) walk(join(dir, kind, child));
    }
  };
  try {
    if (Deno.statSync(join(run, "root")).isDirectory) walk(join(run, "root"));
  } catch { /* a pruned run, or one with no agent */ }
  return out;
}

/** The final streams of a sealed run still PLAIN on disk — what a release ran out of budget for. */
function plainFinalOf(run: string): PlainFinal[] {
  const out: PlainFinal[] = [];
  for (const dir of agentFolders(run)) {
    for (const s of finalStreamsOf(dir)) {
      try {
        const st = Deno.lstatSync(s.path);
        if (st.isFile && st.size > 0) out.push({ path: s.path, append: s.append, bytes: st.size });
      } catch { /* compressed already: the usual case */ }
    }
  }
  return out;
}

/**
 * THE REPORT: read the disk, delete nothing. `now` is for a test; the real clock otherwise. `self` is the
 * process's own places (default its `TMPDIR` and cwd): a run holding one is left out of every question.
 */
export async function runsReport(
  workdir: string,
  opts: { now?: number; sizeBudgetMs?: number; self?: string[] } = {},
): Promise<RunsReport> {
  const t0 = Date.now();
  const rep: RunsReport = {
    prunable: [],
    unsealed: [],
    scratch: [],
    own: [],
    plainFinal: [],
    sessions: 0,
    runs: 0,
    judgedBy: new Map(),
    elapsedMs: 0,
  };
  const self = (opts.self ?? selfPaths()).map(realOr);
  const isOwn = (run: string) => {
    const r = realOr(run);
    return self.some((p) => within(p, r));
  };
  const sessionsRoot = join(workdir, ".loom", "sessions");
  const allRuns: { run: string; label: string }[] = [];
  for (const session of dirs(sessionsRoot)) {
    const folder = join(sessionsRoot, session);
    const runs = dirs(folder).filter((n) => runTime(n) !== undefined);
    if (runs.length === 0) continue;
    rep.sessions++;
    rep.runs += runs.length;
    for (const r of runs) allRuns.push({ run: join(folder, r), label: session + "/" + r });
    const conversation = conversationOf(folder);
    let r: PruneResult;
    try {
      r = await pruneRuns(conversation, { now: opts.now, dryRun: true, budgetMs: 60_000 });
    } catch {
      continue;
    }
    for (const v of r.runs) {
      if (v.alreadyPruned) continue;
      if (v.keep.length === 0) {
        rep.prunable.push({ session, name: v.name, bytes: v.bytes });
        rep.judgedBy.set(session, conversation);
      } else if (v.keep.length === 1 && v.keep[0] === "unsealed") {
        rep.unsealed.push({
          session,
          name: v.name,
          bytes: await recordBytes(join(folder, v.name)),
        });
      }
    }
  }
  // A run with no session (`<workdir>/.loom/runs/<run>`) has no conversation to judge, so only its scratch
  // and its plain final streams.
  const bare = join(workdir, ".loom", "runs");
  for (const r of dirs(bare)) allRuns.push({ run: join(bare, r), label: "runs/" + r });
  const found: { run: string; label: string; path: string }[] = [];
  for (const { run, label } of allRuns) {
    if (isOwn(run)) {
      rep.own.push(label);
      continue;
    }
    if (isSealed(run)) rep.plainFinal.push(...plainFinalOf(run));
    const path = join(run, "tmp");
    try {
      if ((await Deno.lstat(path)).isDirectory) found.push({ run, label, path });
    } catch { /* none: the usual case, a clean exit took it */ }
  }
  // THE BUDGET IS SHARED OUT, so one huge tree cannot leave every other folder unsized.
  const share = Math.max(100, (opts.sizeBudgetMs ?? SIZE_BUDGET_MS) / Math.max(1, found.length));
  for (const { run, label, path } of found) {
    const { bytes, sized, modifiedAt } = await sizeWithin(path, Date.now() + share);
    rep.scratch.push({ path, label, sealed: isSealed(run), bytes, sized, modifiedAt });
  }
  rep.elapsedMs = Date.now() - t0;
  return rep;
}

/** Bytes as a person reads them. */
export function size(n: number): string {
  return n < 1e6
    ? (n / 1e3).toFixed(1) + " KB"
    : n < 1e9
    ? (n / 1e6).toFixed(1) + " MB"
    : (n / 1e9).toFixed(2) + " GB";
}

const sum = (xs: { bytes: number }[]) => xs.reduce((a, x) => a + x.bytes, 0);
const plural = (n: number, one: string, many = one + "s") => n + " " + (n === 1 ? one : many);
/** At most this many entries are listed under a row; the rest are a count. */
const LIST = 10;

/** A modification time as a person reads it: local, to the minute. */
function when(ms: number): string {
  if (!ms) return "unknown";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " +
    p(d.getHours()) +
    ":" + p(d.getMinutes());
}

const sealedScratch = (rep: RunsReport) => rep.scratch.filter((s) => s.sealed);
const unsealedScratch = (rep: RunsReport) => rep.scratch.filter((s) => !s.sealed);
const floorOf = (xs: Scratch[]) => xs.some((s) => !s.sized) ? ">= " : "";

/** THE ROWS, in `render`'s style: a verdict line, then the entries it holds. */
export function renderRuns(rep: RunsReport): string[] {
  const out: string[] = [];
  const pBytes = sum(rep.prunable);
  out.push(
    "RUNS      old runs outside every keep rule (newest 10, 14 days, since the last compaction): " +
      (rep.prunable.length === 0
        ? "none to prune"
        : plural(rep.prunable.length, "sealed run") + ", " + size(pBytes) +
          " — prunable; root compaction archives are kept") +
      "  (" + plural(rep.runs, "run") + " in " + plural(rep.sessions, "session") + ")",
  );
  for (const r of rep.prunable.slice(0, LIST)) {
    out.push("  " + size(r.bytes).padStart(9) + "  " + r.session + "/" + r.name);
  }
  if (rep.prunable.length > LIST) out.push("  … and " + (rep.prunable.length - LIST) + " more");
  if (rep.unsealed.length) {
    out.push(
      "          not offered: " + plural(rep.unsealed.length, "run") + ", " +
        size(sum(rep.unsealed)) +
        ", never sealed — still running, killed, or written by a loom from before runs were sealed" +
        " (those are never offered; remove one by hand if it is yours to remove)",
    );
  }
  const all = rep.scratch;
  out.push(
    "SCRATCH   tmp/ a run left behind (a clean exit removes its own): " +
      (all.length === 0 ? "none" : plural(sealedScratch(rep).length, "sealed run") + ", " +
        floorOf(sealedScratch(rep)) + size(sum(sealedScratch(rep))) + "; " +
        plural(unsealedScratch(rep).length, "unsealed run") + ", " +
        floorOf(unsealedScratch(rep)) + size(sum(unsealedScratch(rep)))),
  );
  for (const s of all.slice(0, LIST)) {
    out.push(
      "  " + ((s.sized ? "" : ">= ") + size(s.bytes)).padStart(13) + "  " + s.label + "/tmp  " +
        (s.sealed
          ? "sealed"
          : "NOT SEALED — last modified " + when(s.modifiedAt) + "; killed, or still running"),
    );
  }
  if (all.length > LIST) out.push("  … and " + (all.length - LIST) + " more");
  for (const label of rep.own) {
    out.push("          not offered: " + label + " — the run this doctor is running in");
  }
  if (rep.plainFinal.length) {
    out.push(
      "PLAIN     final files a sealed run left uncompressed (a release ran out of its budget): " +
        plural(rep.plainFinal.length, "file") + ", " + size(sum(rep.plainFinal)),
    );
  }
  return out;
}

/** The RUNS question, or null: none prunable, or no terminal to ask on. */
export function pruneOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  if (!opts.tty || rep.prunable.length === 0) return null;
  return "Prune " + plural(rep.prunable.length, "old sealed run") + " (" + size(sum(rep.prunable)) +
    "; their root compaction archives are kept)? [y/N] ";
}

/** The first SCRATCH question — the scratch of SEALED runs, whose writers are done — or null. */
export function sealedScratchOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  const xs = sealedScratch(rep);
  if (!opts.tty || xs.length === 0) return null;
  return "Remove " + plural(xs.length, "scratch folder") + " of sealed runs (" + floorOf(xs) +
    size(sum(xs)) + ")? [y/N] ";
}

/**
 * The second SCRATCH question — the scratch of runs that never SEALED — or null. It says plainly that one
 * may be running, and points at the last-modified times listed above it: the person judges, not loom.
 */
export function unsealedScratchOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  const xs = unsealedScratch(rep);
  if (!opts.tty || xs.length === 0) return null;
  return "Remove " + plural(xs.length, "scratch folder") + " of runs that never sealed (" +
    floorOf(xs) +
    size(sum(xs)) +
    ")? A run that never sealed was killed — or is STILL RUNNING, and its scratch would go" +
    " with it; the last-modified times are listed above. [y/N] ";
}

/** The PLAIN question, or null: nothing a sealed run left plain, or no terminal. */
export function compressOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  if (!opts.tty || rep.plainFinal.length === 0) return null;
  return "Compress " + plural(rep.plainFinal.length, "final file") + " sealed runs left plain (" +
    size(sum(rep.plainFinal)) + "; every reader opens either form)? [y/N] ";
}

/** PRUNE WHAT THE QUESTION OFFERED: each session re-judged by the same rules, now, for real. */
export async function pruneOffered(rep: RunsReport, opts: { now?: number } = {}): Promise<string> {
  let runs = 0;
  let bytes = 0;
  for (const [session, conversation] of rep.judgedBy) {
    const r = await pruneRuns(conversation, { now: opts.now });
    runs += r.pruned.length;
    bytes += sum(rep.prunable.filter((p) => p.session === session && r.pruned.includes(p.name)));
  }
  return "loom doctor: pruned " + plural(runs, "run") + " (" + size(bytes) +
    "); their root compaction archives are where they were.";
}

/**
 * REMOVE THE SCRATCH ONE QUESTION OFFERED — the sealed runs' or the unsealed runs' — and say what is left
 * if anything would not go. The doctor's own run was never in `rep.scratch`, so it cannot be here.
 */
export async function removeScratch(rep: RunsReport, which: { sealed: boolean }): Promise<string> {
  const xs = which.sealed ? sealedScratch(rep) : unsealedScratch(rep);
  const left: string[] = [];
  for (const s of xs) {
    try {
      await Deno.remove(s.path, { recursive: true });
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) {
        left.push(s.path + " (" + (e as Error).message + ")");
      }
    }
  }
  return "loom doctor: removed " + plural(xs.length - left.length, "scratch folder") +
    (which.sealed ? " of sealed runs" : " of unsealed runs") +
    (left.length ? "; could not remove " + left.join(", ") : "") + ".";
}

/** COMPRESS WHAT THE PLAIN QUESTION OFFERED: `run_gzip.ts` `compressAll`, with a budget a person waits on. */
export async function compressOffered(
  rep: RunsReport,
  opts: { budgetMs?: number } = {},
): Promise<string> {
  const done: Compressed[] = await compressAll(rep.plainFinal, {
    budgetMs: opts.budgetMs ?? 600_000,
  });
  const left = rep.plainFinal.length - done.length;
  // A LEFTOVER (`run_gzip.ts` `isMergedLeftover`): a crash after a merge's rename left the plain file, whose
  // bytes are already in the `.gz` — deleted, not compressed, and said apart.
  const leftovers = done.filter((c) => c.leftover).length;
  const zipped = done.filter((c) => !c.leftover);
  return "loom doctor: compressed " + plural(zipped.length, "file") + " (" + size(sum(zipped)) +
    " -> " +
    size(zipped.reduce((a, c) => a + c.storedBytes, 0)) + ")" +
    (leftovers ? "; removed " + plural(leftovers, "leftover") + " of a finished merge" : "") +
    (left ? "; " + left + " left plain (still readable)" : "") + ".";
}

/** What `report.json` carries about runs: counts and bytes, for a machine. */
export function runsFacts(rep: RunsReport): Record<string, number> {
  const sealed = sealedScratch(rep);
  return {
    sessions: rep.sessions,
    runs: rep.runs,
    prunable: rep.prunable.length,
    prunableBytes: sum(rep.prunable),
    unsealed: rep.unsealed.length,
    unsealedBytes: sum(rep.unsealed),
    scratch: rep.scratch.length,
    scratchBytes: sum(rep.scratch),
    scratchSealed: sealed.length,
    scratchSealedBytes: sum(sealed),
    plainFinal: rep.plainFinal.length,
    plainFinalBytes: sum(rep.plainFinal),
  };
}
