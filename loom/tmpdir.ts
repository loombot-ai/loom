/**
 * THE RUN TEMP DIRECTORY — made, marked, BOUNDED at the quit, and swept at the next start.
 *
 * A private scratch dir under the OS temp root, exported as `TMPDIR` to the repl children it starts — the
 * design that stays: a narrow grant, cleaned up, per run. What it also means is that every
 * `Deno.makeTempDir()` in a suite an AGENT runs lands inside it, and a killed test cleans up nothing.
 *
 * WHAT STILL LIVES HERE, AND WHAT DOES NOT (corrected 2026-10-11). A SESSION stopped using this on
 * 2026-10-01: a session run's scratch is `<workdir>/.loom/sessions/<name>/run-<stamp>/tmp` (`session.ts`), and
 * it goes at that run's own clean exit (`Rollout.close`), or on `loom --doctor`'s prompt after a killed run
 * (`doctor_runs.ts`). What is still made HERE is the scratch of a BARE `Rollout`
 * (every test — which is why this module has its own sweep at all) and of `child_snapshot`, the module graph
 * a repl child runs from. That second one is worth knowing before deleting anything here: a live worker
 * HOLDS THE PATH to its child's snapshot, so removing that directory under it makes every new repl in that
 * worker fail to start (`Error reading config file .../repl-child/deno.json`) until it is restarted.
 * `main.ts` sweeps stale ones at the next start.
 *
 * **MEASURED, 2026-09-25.** One run dir held 3,862,873 files in 5,618 subdirectories — `loom-rollout-…`,
 * `loom-ttl-…`, `loom-dispose-fail-…`, test dirs, ~50 suite runs of them in a night. Deletion runs at
 * ~34,000 files/s on this machine (2,021 files in 189 ms; `rm -rf` no faster), so Ctrl-C took 113.9 s and
 * the shutdown report named the phase: `run loom — closed in 113.9s — temp dir 113.8s`. `d5e6698` had
 * already made that removal async and last, so nothing was blocked and no kill was delayed — the human was
 * simply WAITING for it. And the method conceded the work was optional: "the OS would get to it
 * eventually; removing it now keeps a long-lived machine tidy."
 *
 * So: nobody waits for optional tidying.
 * 1. AT THE QUIT the removal gets `TMP_REMOVE_MS` and no more (`removeWithinBudget`). Past that the tree is
 *    HANDED to `rm -rf` in a child that outlives the process (`handOffRemoval`): 33,509 entries take ~13 s
 *    and 93,778 ~38 s (measured 2026-10-21) against a budget that can never exceed 2 s (`STALL_MS`), and an
 *    in-process removal does not survive that boundary — both doors exit through `Deno.exit`, which runs no
 *    more ops. Only a host that cannot hand off reports
 *    `temp dir 1.0s GAVE UP — left behind <path> (rm -rf to reclaim)`, and there a path a person can
 *    `rm -rf` is the difference between a leak and a note.
 * 2. AT THE NEXT START the stale dirs go (`sweepStaleRunDirs`): awaited up to `START_SWEEP_BUDGET_MS`, so a
 *    task run finishes the common small sweep before it exits, then left running in the background, so a
 *    big one never holds a start. A removal that fails says why, once (`failureLine`).
 *    There were 259 abandoned `loom-run-*` dirs in the temp root when this was written, and an unrelated
 *    `find` over that folder took 12 s because of the big one.
 *
 * **WHAT MAKES A DIR STALE, and why it is safe.** Several loombot workspaces and several `loom` CLIs run at
 * once on this machine, so "old" alone would delete a live run's scratch dir out from under it. Two routes,
 * and neither uses the name alone (`doctor.ts` rule 2, rule 3 — a run folder outlives its run, so its
 * existence proves nothing):
 *
 *   MARKED: the dir holds an `OWNER_FILE` naming the pid that made it, and that pid is not in a `ps`
 *   snapshot. That is proof the owner is gone, so the floor is only `MARKED_MIN_AGE_MS` — long enough to
 *   cover a run that is exiting right now and the microseconds between `makeTempDir` and the marker write.
 *
 *   UNMARKED: no owner file, so nothing can be proved and AGE is the only evidence — `UNMARKED_MIN_AGE_MS`,
 *   a WEEK. Every dir this build makes is marked, so an unmarked one was made by an older build (or died
 *   between the mkdir and the mark), and that case is exactly where age is least trustworthy: a loombot
 *   session from last week's build with no repl running has an EMPTY run dir, nothing naming it in any argv,
 *   and a creation-time mtime — measured, there were 11 of those on this machine while this was written. A
 *   week costs the sweep nothing (its real targets are marked from this commit on) and is longer than any
 *   daemon has stayed up here. As a second guard, a dir whose path a live process names is kept whatever
 *   its age.
 *
 * With no `ps` snapshot at all the sweep removes NOTHING: without it "the owner is gone" is not a fact.
 */
import { dirname, join, resolve } from "@std/path";
import type { Proc } from "./doctor.ts";

/** How every run temp dir is named. `Rollout` uses `makeRunTmpDir`, which is the only maker. */
const RUN_PREFIX = "loom-run-";

/**
 * Who owns a run dir, written INSIDE it.
 *
 * Inside rather than beside, so the marker cannot outlive what it describes: one `Deno.remove` recursive
 * takes both, and a sweep can never trust a marker for a dir that is already gone. A dotfile because the
 * dir is `TMPDIR` for every repl and agents list it.
 */
const OWNER_FILE = ".loom-run-owner";

/**
 * The rate a recursive removal ACTUALLY runs at on this machine, in entries per second — files and
 * directories alike.
 *
 * MEASURED 2026-10-21, twice, on one tree of 35,002 entries: 16,177 ms and 13,071 ms, so 2,164 and 2,678
 * entries/s. The number this replaces — "~34,000 files/s", from 2,021 files in 189 ms — was measured on
 * MEDIUM files, and a run's scratch is thousands of TINY ones (board fixtures, `loom-*` dirs, PNG crops):
 * every entry costs a directory lookup and an unlink, so 668 MB of them (93,778 entries) takes longer than
 * 1 GB of big files does. A 13x error, in the direction that made a too-small budget look generous — which
 * is why a "GAVE UP" line was the only sign of it.
 *
 * THE SIZING RULE IS THAT DIVISION: the budget in milliseconds is the entries a quit may remove itself
 * (`TMP_REMOVE_ENTRIES`) over this rate. A tree bigger than that is not abandoned — it is handed to a
 * removal that outlives the process (`handOffRemoval`).
 */
export const REMOVE_ENTRIES_PER_S = 2_500;

/**
 * How many entries a quit removes itself before it hands the rest of the tree on.
 *
 * 2,500 at `REMOVE_ENTRIES_PER_S` is the budget below: 1 s, under `STALL_MS` (2 s, `shutdown.ts`), so
 * optional tidying can never be what makes a quit print "still stopping". An ordinary run dir is a handful
 * of entries and a few ms; a suite-littered one is tens of thousands and needs 13-38 s, which no budget a
 * quit can afford would ever clear.
 */
export const TMP_REMOVE_ENTRIES = 2_500;

/**
 * How long a quit may spend removing the temp dir before it stops waiting and hands the tree off.
 *
 * DERIVED from the two above, never typed twice: a budget in milliseconds and an allowance in entries that
 * disagree is exactly how the 34,000-files/s claim survived as long as it did.
 */
export const TMP_REMOVE_MS = Math.round((TMP_REMOVE_ENTRIES / REMOVE_ENTRIES_PER_S) * 1000);

/** A dir whose owner pid is provably gone is still left alone for this long. See the header. */
const MARKED_MIN_AGE_MS = 60_000;

/** A dir with no owner marker: age is the only evidence, so it takes a WEEK of it. See the header. */
const UNMARKED_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** This run's scratch dir, marked with its owner in the same breath. */
export function makeRunTmpDir(): string {
  const dir = Deno.makeTempDirSync({ prefix: RUN_PREFIX });
  writeOwner(dir);
  return dir;
}

/**
 * Name the owner of a run dir. Best-effort by construction: an unwritable marker costs the sweep its
 * short floor for this dir, and must never cost the run its scratch space.
 */
export function writeOwner(dir: string, pid = Deno.pid): void {
  try {
    Deno.writeTextFileSync(
      join(dir, OWNER_FILE),
      JSON.stringify({ pid, startedAt: Date.now() }) + "\n",
    );
  } catch { /* unmarked: the sweep falls back to the week-long floor */ }
}

/** The pid that made this dir, or `undefined` for a dir with no readable marker. */
function readOwner(dir: string): number | undefined {
  try {
    const pid = JSON.parse(Deno.readTextFileSync(join(dir, OWNER_FILE)))?.pid;
    return typeof pid === "number" && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where run dirs land — whatever `Deno.makeTempDirSync` calls the temp root, including a `TMPDIR` set by
 * a parent loom. Asked by MAKING one and removing it, so this cannot drift from where they actually go.
 */
function osTempRoot(): string {
  const probe = Deno.makeTempDirSync({ prefix: "loom-tmproot-" });
  try {
    Deno.removeSync(probe);
  } catch { /* someone else will */ }
  return dirname(probe);
}

/** Where POSIX puts `rm`. Absolute first, so a quit whose PATH a parent mangled still removes its tree. */
const RM_CANDIDATES = ["/bin/rm", "/usr/bin/rm", "rm"];

/**
 * Hand a tree to a removal that OUTLIVES this process, and answer whether it was handed over.
 *
 * WHY THIS EXISTS. A quit may spend `TMP_REMOVE_MS` on its own scratch, but an in-process `Deno.remove` is
 * not CANCELLED at that boundary — it is ABANDONED, because both doors leave through `Deno.exit`, which
 * runs no more ops. A tree of 33,509 entries needs ~13 s and one of 93,778 ~38 s (measured 2026-10-21)
 * against a budget that can never exceed 2 s (`STALL_MS`, `shutdown.ts`), so the abandoned removal is the
 * whole removal: nothing holds the directory, the budget is simply too small. Naming the path for a later
 * pass only retired the same attempt one process later.
 *
 * So the tree is given to `rm -rf` in a child nobody waits for: `stdio: null` (no pipe holds anything
 * alive), `unref()` (neither the event loop nor a test's op sanitizer is held by it), and no `await` on its
 * status. Starting it is O(1), and the cost of a wrong answer is one retry at the next start, which is
 * where a leftover goes anyway.
 *
 * WHAT IT DOES NOT SURVIVE: a Ctrl-C, which signals the whole foreground process GROUP and so reaches `rm`
 * too. Partial progress then stays on disk: under the OS temp root the next start finishes it
 * (`sweepStaleRunDirs`); inside a session's run, `loom --doctor` reports it and offers to remove it.
 *
 * `false` when no `rm` could be started — a Windows host, a sandbox that refuses to exec — and the caller
 * then reports the path the way it used to.
 */
export function handOffRemoval(path: string): boolean {
  for (const rm of RM_CANDIDATES) {
    try {
      const child = new Deno.Command(rm, {
        args: ["-rf", "--", path],
        stdin: "null",
        stdout: "null",
        stderr: "null",
      }).spawn();
      // NOTHING WAITS FOR IT, and `unref` is what makes that true of the event loop as well: without it a
      // test — or a `loombot` that is not quitting yet — would be held open by a process it does not need.
      child.unref();
      return true;
    } catch { /* not here, or not startable: the next candidate, then the caller's report */ }
  }
  return false;
}

/**
 * Remove a tree, waiting AT MOST `budgetMs` for it.
 *
 * The removal is not cancellable and is not cancelled: `finished: false` means we stopped waiting, and the
 * returned `removal` is still running. That promise dies with the process — both doors exit through
 * `Deno.exit`, which runs no more ops — hence `handOffRemoval`, which takes the tree over at the boundary
 * unless the caller says otherwise (`handedOff`). A caller that must not spawn a process — a dry run, a
 * host without `rm`, a test asserting the report — passes `handOff: false` and gets the old answer: the
 * tree stays where it is, and the caller names it.
 *
 * `removal` is still returned so a TEST can await the leftover work instead of tripping the op sanitizer.
 */
export async function removeWithinBudget(
  path: string,
  budgetMs: number,
  opts: { handOff?: boolean } = {},
): Promise<{ finished: boolean; removal: Promise<void>; handedOff: boolean }> {
  // `.catch` up front: an already-gone dir, or one something still holds, is not an error here, and the
  // promise is handed out to be awaited later — an unhandled rejection would outlive this function.
  const removal = Deno.remove(path, { recursive: true }).catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, budgetMs));
  });
  const finished = await Promise.race([removal.then(() => true), expired]);
  // Always: a pending timer would keep a test alive and a process from exiting.
  clearTimeout(timer);
  const handedOff = finished || opts.handOff === false ? false : handOffRemoval(path);
  return { finished, removal, handedOff };
}

interface SweepOpts {
  /** The temp root to scan, non-recursively. Defaults to `osTempRoot()`. */
  root?: string;
  /** This run's own dir, never a candidate however it looks. */
  self?: string;
  /** A `ps` snapshot, injected by a test. `null` means "ps failed" and stops the sweep. */
  procs?: Proc[] | null;
  /** Liveness, for a test that does not want a real `ps`. Defaults to "in the snapshot". */
  alive?: (pid: number) => boolean;
  now?: number;
}

interface SweepResult {
  /** `loom-run-*` dirs seen in the root. */
  scanned: number;
  removed: string[];
  /** Every dir left alone, with the reason — this is the claim a reader checks rather than trusts. */
  kept: { dir: string; why: string }[];
  /** Removals that threw. Counted, never thrown: a sweep is not allowed to be fatal. */
  failed: number;
  /** Each failure with the error it threw, so a start can say WHY (`failureLine`) rather than count. */
  failures: { dir: string; why: string }[];
  lines: string[];
}

function age(ms: number): string {
  if (ms < 60_000) return Math.round(ms / 1000) + "s";
  if (ms < 3_600_000) return Math.round(ms / 60_000) + "m";
  if (ms < 86_400_000) return Math.round(ms / 3_600_000) + "h";
  return Math.round(ms / 86_400_000) + "d";
}

/**
 * Remove the run dirs of runs that are over. Never throws, never touches a live run — see the header.
 *
 * Sequential rather than `Promise.all`: this runs while a session works, and a hundred recursive deletes
 * at once is an IO storm nobody asked for. A start waits for it only up to `START_SWEEP_BUDGET_MS`.
 */
export async function sweepStaleRunDirs(opts: SweepOpts = {}): Promise<SweepResult> {
  const out: SweepResult = {
    scanned: 0,
    removed: [],
    kept: [],
    failed: 0,
    failures: [],
    lines: [],
  };
  const now = opts.now ?? Date.now();
  let root: string;
  try {
    root = opts.root ?? osTempRoot();
  } catch {
    return out; // no temp root we can even name: nothing to do
  }
  const self = opts.self ? resolve(opts.self) : undefined;
  const names: string[] = [];
  try {
    for await (const e of Deno.readDir(root)) {
      if (e.isDirectory && e.name.startsWith(RUN_PREFIX)) names.push(e.name);
    }
  } catch (e) {
    // Unreadable temp root: nothing can be swept, and that is a failure a person should hear about.
    out.failed++;
    out.failures.push({ dir: root, why: "cannot list it: " + (e as Error).message });
    return out;
  }
  out.scanned = names.length;
  if (names.length === 0) return out;

  // ONE `ps` for the whole sweep, and it is the evidence the whole thing rests on: with no snapshot,
  // "the owner is gone" cannot be said, so nothing is removed.
  const procs = opts.procs !== undefined ? opts.procs : await psOrNull();
  if (procs === null) {
    out.kept.push({ dir: root, why: "no ps snapshot: nothing can be proved dead" });
    return out;
  }
  const pids = new Set(procs.map((p) => p.pid));
  const alive = opts.alive ?? ((pid: number) => pids.has(pid));
  const argv = procs.map((p) => p.command).join("\n");

  for (const name of names.sort()) {
    const dir = join(root, name);
    if (self && resolve(dir) === self) {
      out.kept.push({ dir, why: "this run" });
      continue;
    }
    let mtime = 0;
    try {
      mtime = (await Deno.stat(dir)).mtime?.getTime() ?? now;
    } catch {
      continue; // vanished between readDir and here — another sweep, or its own run
    }
    const owner = readOwner(dir);
    if (owner !== undefined && alive(owner)) {
      out.kept.push({ dir, why: "owner pid " + owner + " is alive" });
      continue;
    }
    const floor = owner === undefined ? UNMARKED_MIN_AGE_MS : MARKED_MIN_AGE_MS;
    const old = now - mtime;
    if (old < floor) {
      out.kept.push({
        dir,
        why: (owner === undefined ? "no owner marker, and only " : "owner pid " + owner +
          " is gone but it is only ") + age(old) + " old",
      });
      continue;
    }
    // Belt and braces, and the only guard an unmarked dir has besides its age: something LIVE names this
    // path in its argv, so a run may still be using it whatever the marker says (`doctor.ts` rule 3).
    if (namedIn(argv, dir)) {
      out.kept.push({ dir, why: "a live process names it in argv" });
      continue;
    }
    try {
      await Deno.remove(dir, { recursive: true });
      out.removed.push(dir);
      out.lines.push(
        "[loom] swept a stale run temp dir: " + dir + " — " + age(old) + " old, " +
          (owner === undefined ? "no owner marker" : "owner pid " + owner + " is gone"),
      );
    } catch (e) {
      out.failed++;
      out.failures.push({ dir, why: (e as Error).message });
    }
  }
  return out;
}

/**
 * ONE line for a sweep that failed, or undefined when nothing did: the first failure with its reason, and
 * how many more. One line rather than one per dir, because a start that prints a screenful about tidying
 * is worse than the leak — and the reason is the part that was missing (it used to be a bare `failed++`).
 */
function failureLine(r: Pick<SweepResult, "failures">): string | undefined {
  const [first, ...rest] = r.failures;
  if (!first) return undefined;
  return "[loom] start-time cleanup could not remove " + first.dir + ": " + first.why +
    (rest.length ? " (and " + rest.length + " more)" : "");
}

/**
 * Does any command line name THIS dir — or something inside it?
 *
 * Not `argv.includes(dir)`, which was wrong and was caught by the test: temp dir names share a prefix, so
 * a live repl holding `/T/loom-run-legacy-in-argv` made `/T/loom-run-legacy` look protected and the sweep
 * silently skipped it forever. A hit has to END the path — or continue it with a separator, because a repl
 * names a file INSIDE the run dir and that is the run dir in use.
 */
export function namedIn(argv: string, dir: string): boolean {
  for (let i = argv.indexOf(dir); i >= 0; i = argv.indexOf(dir, i + 1)) {
    const next = argv[i + dir.length];
    if (next === undefined || !/[0-9A-Za-z._-]/.test(next)) return true;
  }
  return false;
}

async function psOrNull(): Promise<Proc[] | null> {
  try {
    const { snapshot } = await import("./doctor.ts");
    const procs = await snapshot();
    // `snapshot()` answers `[]` when `ps` itself failed, which is not the same as an empty machine.
    return procs.length > 0 ? procs : null;
  } catch {
    return null;
  }
}

/**
 * How long a START waits for the sweep before carrying on without it (C4, decided 2026-09-25).
 *
 * It used to be fired and not awaited at all, and a task run leaves through `Deno.exit` ~0.4 s after it
 * starts — so the sweep NEVER finished in a task run: a dead run's temp dir survived three task starts in a
 * row (`tracking:on-disk-layout`, P5). Awaited, the same sweep removed it in 238 ms, `ps`
 * included. 300 ms covers that common case, and a sweep with a lot to do (the 3.86M-file dir) keeps going in
 * the background instead of holding the start.
 */
export const START_SWEEP_BUDGET_MS = 300;

/**
 * The sweep as a START does it: awaited up to `budgetMs`, then left running, and incapable of being fatal.
 *
 * Startup is the only place this can happen — a SIGKILLed run runs no handler. `log` gets the removal
 * lines and is optional, because the CLI is a full-screen ink app a moment from now; `loombot` passes one,
 * its stderr being its log. `warn` gets AT MOST ONE line, and only when something failed: why it failed
 * (`failureLine`). Before or after the budget, whichever the failure lands in — a failure is the one thing
 * a start must not swallow, since a dir it cannot remove is a dir it will fail on at every start.
 *
 * `finished: false` means the start stopped waiting; `sweep` is still running and is returned so a TEST
 * can await it rather than trip the op sanitizer. In production it dies with the process, as before.
 */
export async function sweepStaleRunDirsAtStart(
  opts: SweepOpts & {
    log?: (line: string) => void;
    warn?: (line: string) => void;
    budgetMs?: number;
  } = {},
): Promise<{ finished: boolean; sweep: Promise<void> }> {
  const { log, warn, budgetMs = START_SWEEP_BUDGET_MS, ...rest } = opts;
  const say = (w: ((line: string) => void) | undefined, line: string) => {
    try {
      w?.(line);
    } catch { /* a line that cannot be written is not a reason to fail a start */ }
  };
  const sweep = sweepStaleRunDirs(rest)
    .then((r) => {
      for (const line of r.lines) say(log, line);
      const why = failureLine(r);
      if (why) say(warn, why);
    })
    // `sweepStaleRunDirs` catches its own IO, so this is a bug in it — said once, never fatal.
    .catch((e) => say(warn, "[loom] start-time cleanup failed: " + (e as Error).message));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(0, budgetMs));
  });
  const finished = await Promise.race([sweep.then(() => true), expired]);
  clearTimeout(timer);
  return { finished, sweep };
}
