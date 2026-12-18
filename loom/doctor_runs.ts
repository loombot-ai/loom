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
 *   SCRATCH  every `<run>/tmp` still on disk. A clean exit removes its own, so what is here is a killed run's,
 *            or a removal a quit handed to a background `rm -rf` that has not finished — or a LIVE run's. The
 *            row says which runs sealed, and the question says plainly that an unsealed one may be running.
 *
 * Sizing a scratch tree can take a minute on a big one (13 s for 33,509 entries, `tmpdir.ts`), so it has a
 * budget, and a size it could not finish is printed as a floor (`>=`).
 */
import { join } from "@std/path";
import { isSealed, type PruneResult, pruneRuns, runTime, sizeOf } from "./prune_runs.ts";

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
}

export interface RunsReport {
  /** Sealed runs outside every keep rule: what the RUNS question offers. */
  prunable: OldRun[];
  /** Runs outside every keep rule that never sealed: counted, never offered. */
  unsealed: OldRun[];
  scratch: Scratch[];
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
): Promise<{ bytes: number; sized: boolean }> {
  let bytes = 0;
  let sized = true;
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
  return { bytes, sized };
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

/** THE REPORT: read the disk, delete nothing. `now` is for a test; the real clock otherwise. */
export async function runsReport(
  workdir: string,
  opts: { now?: number; sizeBudgetMs?: number } = {},
): Promise<RunsReport> {
  const t0 = Date.now();
  const rep: RunsReport = {
    prunable: [],
    unsealed: [],
    scratch: [],
    sessions: 0,
    runs: 0,
    judgedBy: new Map(),
    elapsedMs: 0,
  };
  const sessionsRoot = join(workdir, ".loom", "sessions");
  const scratchOf: { run: string; label: string }[] = [];
  for (const session of dirs(sessionsRoot)) {
    const folder = join(sessionsRoot, session);
    const runs = dirs(folder).filter((n) => runTime(n) !== undefined);
    if (runs.length === 0) continue;
    rep.sessions++;
    rep.runs += runs.length;
    for (const r of runs) scratchOf.push({ run: join(folder, r), label: session + "/" + r });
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
  // A run with no session (`<workdir>/.loom/runs/<run>`) has no conversation to judge, so only its scratch.
  const bare = join(workdir, ".loom", "runs");
  for (const r of dirs(bare)) scratchOf.push({ run: join(bare, r), label: "runs/" + r });
  const found: { run: string; label: string; path: string }[] = [];
  for (const { run, label } of scratchOf) {
    const path = join(run, "tmp");
    try {
      if ((await Deno.lstat(path)).isDirectory) found.push({ run, label, path });
    } catch { /* none: the usual case, a clean exit took it */ }
  }
  // THE BUDGET IS SHARED OUT, so one huge tree cannot leave every other folder unsized.
  const share = Math.max(100, (opts.sizeBudgetMs ?? SIZE_BUDGET_MS) / Math.max(1, found.length));
  for (const { run, label, path } of found) {
    const { bytes, sized } = await sizeWithin(path, Date.now() + share);
    rep.scratch.push({ path, label, sealed: isSealed(run), bytes, sized });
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

/** THE TWO ROWS, in `render`'s style: a verdict line, then the entries it holds. */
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
        ", never sealed — still running, killed, or written before runs were sealed",
    );
  }
  const sBytes = sum(rep.scratch);
  const floor = rep.scratch.some((s) => !s.sized) ? ">= " : "";
  out.push(
    "SCRATCH   tmp/ a run left behind (a clean exit removes its own): " +
      (rep.scratch.length === 0
        ? "none"
        : plural(rep.scratch.length, "folder") + ", " + floor + size(sBytes)),
  );
  for (const s of rep.scratch.slice(0, LIST)) {
    out.push(
      "  " + ((s.sized ? "" : ">= ") + size(s.bytes)).padStart(13) + "  " + s.label + "/tmp  " +
        (s.sealed ? "sealed" : "NOT SEALED — killed, or still running"),
    );
  }
  if (rep.scratch.length > LIST) out.push("  … and " + (rep.scratch.length - LIST) + " more");
  return out;
}

/** The RUNS question, or null: none prunable, or no terminal to ask on. */
export function pruneOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  if (!opts.tty || rep.prunable.length === 0) return null;
  return "Prune " + plural(rep.prunable.length, "old sealed run") + " (" + size(sum(rep.prunable)) +
    "; their root compaction archives are kept)? [y/N] ";
}

/** The SCRATCH question, or null: none, or no terminal. It names how many may belong to a live run. */
export function scratchOffer(rep: RunsReport, opts: { tty: boolean }): string | null {
  if (!opts.tty || rep.scratch.length === 0) return null;
  const open = rep.scratch.filter((s) => !s.sealed).length;
  const floor = rep.scratch.some((s) => !s.sized) ? ">= " : "";
  return "Remove " + plural(rep.scratch.length, "scratch folder") + " (" + floor +
    size(sum(rep.scratch)) + ")?" +
    (open
      ? " " + open + " belong" + (open === 1 ? "s" : "") +
        " to a run that never sealed — killed, or STILL RUNNING, whose scratch would go with it."
      : "") +
    " [y/N] ";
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

/** REMOVE THE SCRATCH THE QUESTION OFFERED, and say what is left if anything would not go. */
export async function removeScratch(rep: RunsReport): Promise<string> {
  const left: string[] = [];
  for (const s of rep.scratch) {
    try {
      await Deno.remove(s.path, { recursive: true });
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) {
        left.push(s.path + " (" + (e as Error).message + ")");
      }
    }
  }
  return "loom doctor: removed " + plural(rep.scratch.length - left.length, "scratch folder") +
    (left.length ? "; could not remove " + left.join(", ") : "") + ".";
}

/** What `report.json` carries about runs: counts and bytes, for a machine. */
export function runsFacts(rep: RunsReport): Record<string, number> {
  return {
    sessions: rep.sessions,
    runs: rep.runs,
    prunable: rep.prunable.length,
    prunableBytes: sum(rep.prunable),
    unsealed: rep.unsealed.length,
    unsealedBytes: sum(rep.unsealed),
    scratch: rep.scratch.length,
    scratchBytes: sum(rep.scratch),
  };
}
