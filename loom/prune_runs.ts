/**
 * A CONVERSATION'S OLD RUN FOLDERS: which ones a person may prune, and the prune itself (Xiaohu, 2026-09-25;
 * reshaped 2026-12-18).
 *
 * NOTHING HERE RUNS ON ITS OWN ANY MORE. Until 2026-12-18 a session's STOP pruned its conversation's old
 * runs, and its START swept the scratch of every run whose process was "provably gone" — which needed a pid
 * record, a `ps` start time to tell a reused pid from the run's own, a `kill(pid, 0)` for when `ps` failed
 * under load, and a keep rule ("live") built on all three. Every one of those was a guess about ANOTHER
 * process, and each one failed in the suite at least once (2026-11-09: `ps` came back empty twice in a row).
 * What replaced them asks no question of any process:
 *
 *   * A run's files are COMPRESSED when their writer says they are final (`run_gzip.ts`), and the run is
 *     SEALED (`sealRun`, `run.json`'s `sealedAt`) by its own session's close, after every worker has been
 *     released. A sealed run's writer is gone by its own word.
 *   * `loom --doctor` reports the old runs and OFFERS to prune them, default no (`doctor_runs.ts`). Only a
 *     SEALED run is a candidate, so a live run — or a killed one, which never sealed — is never pruned: that
 *     is by construction, not by a liveness check.
 *   * A run's scratch (`tmp/`) goes at its own clean exit (`worker/rollout.ts` `#removeTmpDir`), and what a
 *     killed run left is reported by the doctor and removed only on its prompt.
 *   * loombot's DELETE of a session (`loombot/registry.ts`) prunes that archived session's sealed runs: a
 *     person asked for it.
 *
 * THE RULE, per conversation folder <workdir>/.loom/sessions/<name>/run-*. A run is KEPT if ANY holds:
 *   1. "newest"  it is among the conversation's KEEP_NEWEST (10) newest runs;
 *   2. "young"   it is younger than KEEP_DAYS (14) days;
 *   3. "since-compaction"  it is the run holding the ROOT agent's last compaction archive, or newer. The
 *      conversation file is REWRITTEN at compaction, so it names only the newest archive: it is read out
 *      of the one message marked about.kind "compaction". A conversation that never compacted (or whose
 *      marker names nothing in this folder) keeps EVERY run by this rule.
 *   4. "unsealed"  its `run.json` has no `sealedAt`: its session never closed it — it is still running, it was
 *      killed, or it was written by a loom from before sealing existed. None of those is ours to delete.
 * Only the root's compactions count: a sub-agent's archives live inside its run and go with it. An ARCHIVED
 * session (the path names `deleted-<stamp>.jsonl`, not `conversation.jsonl`) has no conversation to keep a
 * run for, so only rule 4 holds there.
 *
 * PRUNING A RUN KEEPS ITS ROOT ARCHIVES: everything goes EXCEPT root/trace/history-*.jsonl (and
 * quarantined-*.jsonl), in either stored form (`.jsonl` or `.jsonl.gz`). They are the only copy of the
 * history before each compaction, and every message after one points at its own file, so "the full text is
 * in ..." stays true across a prune — `read()` opens the `.gz` under the name the summary quotes. A pruned run
 * is a folder holding only that root/trace/; a run with no root archive at all is removed entirely.
 *
 * Only a conversation in the folder layout (<...>/.loom/sessions/<name>/conversation.jsonl) is judged:
 * a path-named conversation (--session ./notes.jsonl) shares its folder with whatever else is there.
 *
 * A DRY RUN deletes nothing and reports what WOULD go, with bytes:
 *     deno run -A loom/prune_runs.ts [--days-ahead N] <conversation.jsonl>...
 */
import { basename, dirname, join, resolve } from "@std/path";
import { RUN_START_FILE } from "./layout.ts";
import type { FrontEnd } from "./worker/system_prompt.ts";

export const KEEP_NEWEST = 10;
export const KEEP_DAYS = 14;
/**
 * How long a prune may spend when its caller names no budget. A person waiting at a doctor prompt, or a
 * DELETE that has no next time, would rather it finished: the worst real prune measured was 21 runs in
 * 136 ms (2026-09-25).
 */
export const PRUNE_BUDGET_MS = 10_000;

const RUN_NAME = /^run-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/;
/**
 * A root archive: `history-<n>.jsonl` (what compaction n removed) and `quarantined-<n>.jsonl`, plain or
 * kept gzipped (`run_gzip.ts`). This is the gate that deletes: a prune that did not recognise a form would
 * take the only copy of that history with the run.
 */
const ARCHIVE = /^(history|quarantined)-\d+\.jsonl(\.gz)?$/;
const DAY_MS = 86_400_000;

/** What a run says about itself: written at START (pid, startedAt, ...), and `sealedAt` added at its close. */
export interface RunStart {
  /** The process that ran it. Informational: nothing decides anything on it any more. */
  pid: number;
  startedAt: string;
  provider?: string;
  /** The front end the run was opened through (`SessionOptions.frontEnd`). Absent when none was passed, and for
   * every run written before it was recorded — which is why absent means UNKNOWN, never "the same". */
  frontEnd?: FrontEnd;
  /** When its session closed it, every worker released and every final file compressed (`sealRun`). */
  sealedAt?: string;
}

/** Write run.json into a run folder, making it. Never throws: a missing record costs the run its seal. */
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
  } catch { /* the run proceeds; it will not be sealed, so it is never a prune candidate */ }
}

/**
 * SEAL A RUN: its session is closing and nothing of it will be written again, so `run.json` gains
 * `sealedAt`. Called by `Session.close` AFTER the rollout is closed — every worker released, so every final
 * stream compressed (`worker/worker.ts` `release`). A run with no readable run.json is not sealed: its
 * record is what a reader would check, and a seal written without one would be a claim nothing else backs.
 * Through a temp file and a rename, so a reader sees the old record or the new one. Never throws.
 */
export function sealRun(run: string, now = new Date()): boolean {
  const file = join(run, RUN_START_FILE);
  try {
    const rec = JSON.parse(Deno.readTextFileSync(file));
    if (rec === null || typeof rec !== "object" || Array.isArray(rec)) return false;
    const tmp = join(run, "." + crypto.randomUUID().slice(0, 8) + ".run.json.tmp");
    Deno.writeTextFileSync(tmp, JSON.stringify({ ...rec, sealedAt: now.toISOString() }) + "\n");
    Deno.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** Has this run's session sealed it? Read off its run.json, and nothing else. */
export function isSealed(run: string): boolean {
  try {
    const rec = JSON.parse(Deno.readTextFileSync(join(run, RUN_START_FILE)));
    return typeof rec?.sealedAt === "string";
  } catch {
    return false;
  }
}

export type Keep = "newest" | "young" | "since-compaction" | "unsealed";

export interface RunVerdict {
  name: string;
  /** Every rule that keeps it; EMPTY means it is pruned (or would be, in a dry run). */
  keep: Keep[];
  /** Bytes a DRY RUN would delete: everything but the root archives. 0 for a kept run, and 0 in a real
   * prune, which does not size what it deletes. */
  bytes: number;
  /** A run already pruned earlier: nothing left to delete. */
  alreadyPruned?: boolean;
}

export interface PruneResult {
  folder: string;
  /** Why nothing was judged, when nothing was. */
  skipped?: string;
  /** The run named by the root's last compaction, if any - rule 3's line. */
  lastCompaction?: string;
  runs: RunVerdict[];
  /** Runs actually pruned now (in a dry run: that WOULD be). Already-pruned runs are not in it. */
  pruned: string[];
  bytes: number;
  /** The folder is an ARCHIVED session — the path named an archive, not `conversation.jsonl` — so rules 1
   * to 3 are moot and only an unsealed run is kept. */
  archived?: true;
  /** The budget ran out before every run was judged or pruned; asking again continues. */
  cutShort: boolean;
  elapsedMs: number;
}

export interface PruneOptions {
  now?: number;
  budgetMs?: number;
  dryRun?: boolean;
}

const CONVO = "conversation.jsonl";

/**
 * THE SESSION FOLDER a path belongs to, or undefined when the path is not in the folder layout.
 *
 * `<dir>/.loom/sessions/<session>/<file>.jsonl`, where the file need not be `conversation.jsonl`: a
 * session whose conversation was ARCHIVED — deleted through loombot, or cleared — has a
 * `deleted-<stamp>.jsonl` where the conversation was, and its run folders are still that session's.
 *
 * A path that is not inside a `.loom/sessions/` folder is refused, which is what keeps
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

/** The instant a run folder's NAME stamps, or undefined when the name is not a run's. */
export function runTime(name: string): number | undefined {
  const m = name.match(RUN_NAME);
  if (!m) return undefined;
  const [, y, mo, d, h, mi, s] = m;
  const t = Date.parse(y + "-" + mo + "-" + d + "T" + h + ":" + mi + ":" + s + "Z");
  return Number.isNaN(t) ? undefined : t;
}

/**
 * The run holding the ROOT's last compaction archive, read from the conversation: the message marked
 * about.kind "compaction" (there is one - the file is rewritten at each compaction), and the archive
 * path in its text, which must be <folder>/run-X/root/trace/history-N.jsonl. A sub-agent's archive is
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
 * run, a run with no run.json (it predates the record), or one that recorded none (written before
 * `frontEnd` was, or by a caller that passes none). Only the newest counts: an older run's front end is not where it was LAST open.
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
  // As recorded: `frontEndNotice` is what knows the front ends, and says nothing for one it does not.
  return fe;
}

function readRunStart(run: string): RunStart | undefined {
  try {
    const rec = JSON.parse(Deno.readTextFileSync(join(run, RUN_START_FILE)));
    if (typeof rec?.pid === "number" && typeof rec?.startedAt === "string") return rec as RunStart;
  } catch { /* no record: the run predates run.json, or its start could not write one */ }
  return undefined;
}

/** Bytes under a path, not following links. */
export async function sizeOf(path: string): Promise<number> {
  let st: Deno.FileInfo;
  try {
    st = await Deno.lstat(path);
  } catch {
    return 0;
  }
  if (!st.isDirectory) return st.size;
  let total = 0;
  try {
    for await (const e of Deno.readDir(path)) total += await sizeOf(join(path, e.name));
  } catch { /* gone, or unreadable: what was counted stands */ }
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

/** Judge a conversation's runs by the rules above and, unless `dryRun`, prune every run none of them keeps. */
export async function pruneRuns(
  conversation: string,
  opts: PruneOptions = {},
): Promise<PruneResult> {
  const t0 = Date.now();
  const deadline = t0 + (opts.budgetMs ?? PRUNE_BUDGET_MS);
  const now = opts.now ?? Date.now();
  const keepMs = KEEP_DAYS * DAY_MS;
  const folder = layoutFolder(conversation) ?? resolve(dirname(conversation));
  const out: PruneResult = {
    folder,
    runs: [],
    pruned: [],
    bytes: 0,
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
  const live = basename(resolve(conversation)) === CONVO;
  if (live) {
    try {
      Deno.statSync(conversation);
    } catch {
      return done("no conversation file: rule 3 cannot be judged, so every run is kept");
    }
  } else out.archived = true;
  const names: string[] = [];
  try {
    for (const e of Deno.readDirSync(folder)) {
      if (e.isDirectory && runTime(e.name) !== undefined) names.push(e.name);
    }
  } catch (e) {
    return done("cannot list the folder: " + (e as Error).message);
  }
  names.sort(); // the stamp sorts as the time
  const last = live ? lastRootCompactionRun(conversation, folder) : undefined;
  if (last) out.lastCompaction = last;
  const newest = new Set(names.slice(-KEEP_NEWEST));

  // Oldest first: they are the ones most worth reclaiming if the budget runs out.
  for (const name of names) {
    if (Date.now() > deadline) {
      out.cutShort = true;
      break;
    }
    const run = join(folder, name);
    const keep: Keep[] = [];
    // NOT FOR AN ARCHIVED SESSION: nothing will read this run again, so the rules that keep a run near a
    // conversation are exactly the ones that would hold its logs on disk for good. What survives is the
    // session's transcript, archived beside it, and the compaction archives inside whatever goes.
    if (live) {
      if (newest.has(name)) keep.push("newest");
      if (now - runTime(name)! < keepMs) keep.push("young");
      if (last === undefined || name >= last) keep.push("since-compaction");
    }
    const verdict: RunVerdict = { name, keep, bytes: 0 };
    out.runs.push(verdict);
    if (keep.length) continue;
    const paths = await doomed(run);
    // A RUN PRUNED BEFORE holds its archives and nothing else - its run.json went with the rest - so it is
    // asked this BEFORE the seal, which it no longer has a record to carry.
    if (paths.length === 0) {
      verdict.alreadyPruned = true;
      continue;
    }
    // RULE 4 LAST, and only of a run the others would let go: the one rule that is about the run's WRITER.
    if (!isSealed(run)) {
      keep.push("unsealed");
      continue;
    }
    for (const p of paths) {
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
      } catch { /* gone already, or held: the next prune tries again */ }
    }
    if (!opts.dryRun) await removeIfEmpty(run);
    out.pruned.push(name);
    out.bytes += verdict.bytes;
    if (out.cutShort) break;
  }
  return done();
}

/** One line for a log, or undefined when nothing went. */
export function pruneLine(r: PruneResult): string | undefined {
  if (r.pruned.length === 0 && !r.cutShort) return undefined;
  return "[loom] " + r.folder + ": pruned " + r.pruned.length + " old run(s) (root archives kept)" +
    (r.cutShort ? "; cut short by its budget, asking again continues" : "") +
    " in " + r.elapsedMs + " ms" +
    (r.archived ? "; an ARCHIVED session keeps no run but an unsealed one" : "");
}

if (import.meta.main) {
  // DRY RUN ONLY: this entry point never deletes. `loom --doctor` is where a person prunes.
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
