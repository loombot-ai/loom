/**
 * Every process descended from `pid`, deepest FIRST.
 *
 * ONE implementation, because there are two kill paths and only one of them used to have this. A
 * subprocess started by REPL code and still running at quit survived loom entirely: `Proc.kill()`
 * SIGKILLed the repl's `deno` child and reaped it, and nothing walked that child's descendants, so
 * `sh("sleep 3671")` without an await was reparented to init and outlived the session. Reproduced by pid
 * identity — pid 16708 alive before the quit and after, `ppid 1`, `etime 00:53` with loom gone.
 * `ShellWorker.dispose()` had the walk; the repl path had no equivalent. Extracted here rather than
 * copied, so the next path to need it cannot get a subtly different version.
 *
 * `ps -Ao pid=,ppid=` is the portable way to ask — POSIX, and identical on macOS and Linux, where
 * `pgrep -P` needs a loop anyway and `--ppid` is GNU-only. Deepest first so a parent cannot notice a
 * child dying and react (a supervisor restarting it, a shell reporting Terminated) before it is killed
 * itself.
 *
 * A process group would be the neat fix — one `kill(-pgid)` — and **`Deno.kill(-pgid)` does work**: measured
 * 2026-11-09 on this macOS box, a child in its own group (`pgid == pid`) has `Deno.kill(-pgid, 0)` accepted
 * and `Deno.kill(-pgid, "SIGKILL")` took the whole group. What is missing is a way to PUT a child in its own
 * group: `Deno.Command` has no `setpgid`, and macOS ships no `setsid(1)` (`/usr/bin/setsid` does not exist;
 * `/usr/local/bin/python3` and `/usr/bin/perl` both can). So the tidy kill is one spawn-wrapper away rather
 * than impossible, and until a spawn can name its own group the walk below is the only way — which is why
 * a walk that CANNOT READ is the subject of `walkDescendants`.
 *
 * **The `ps` is the expensive part, so a caller tearing many things down at once should share one.**
 * Measured 2026-09-23 on this machine at ~800 live processes: a bare `ps -Ao` costs 39-43 ms and one of
 * these walks 23-31 ms, and a quit with 12 shell workers and 10 repls spent 560-597 ms of which 22 `ps`
 * calls were essentially all of it. Pass a
 * `ProcScan` (below) and every caller in that teardown reads ONE snapshot — see `tracking:serial-shutdown-teardown`.
 */
import type { ShutdownRecorder } from "./shutdown.ts";

/**
 * WHAT ONE WALK COULD SEE — and the two answers that must never be the same value.
 *
 * THE DEFECT (card t20261109-232317-f26b, one layer down from the doctor's own that night): this module
 * answered `[]` for "the `ps` failed", and `[]` also means "this pid has no children". A teardown that
 * walks BEFORE it kills — `reapTree` and `killTree` in `tests/spawned.ts`, `tools/orphans.ts` — then killed
 * its ROOT ALONE, silently, and a test asserting "the grandchild is gone" passed on a half kill because
 * the walk it rested on had failed instead of found nothing. `loom/doctor.ts`'s `snapshotOrNull` had
 * established the rule one layer up the same night (a sweep that could not read the machine sweeps
 * nothing); this is that rule arriving where the killing happens.
 *
 * THE FOUR WAYS A READ FAILS, each with its own `why` because whoever diagnoses this needs to know which:
 * `ps` could not be run at all; it exited non-zero; it printed nothing; or it printed nothing that parses.
 * The exit code is checked BEFORE the bytes, deliberately — a broken `ps` can print a perfectly plausible
 * table and exit 1, and only the code says so.
 *
 * NOT A TIMEOUT AND NOT A RETRY. A `ps` that exits 1 or prints garbage is not slow, it is wrong, and
 * asking it again buys a postponement rather than a fact (`loom/library/a-raised-timeout-is-a-postponed-
 * failure`). Nor is there anything else to ask: "is that grandchild still alive" has no second source from
 * here — `Deno.kill(pid, 0)` answers about the pid you already hold, not about the tree under it. So the
 * callers ACT on `unreadable` instead of asking twice: a test fails with a sentence, the sweep says so.
 */
export type TreeWalk =
  | { read: "walked"; pids: number[] }
  | { read: "unreadable"; why: string };

/** One `ps` reading, indexed by parent pid. Data, which is what makes it shareable. */
export type ProcTree = ReadonlyMap<number, readonly number[]>;

/** One `ps`, read or not read: the snapshot when it answered, and WHY not when it did not. */
export type TreeReading =
  | { read: "walked"; tree: ProcTree }
  | { read: "unreadable"; why: string };

/**
 * The pid's descendants, deepest-first — or the reason the machine could not be asked.
 *
 * **`unreadable` is not an empty tree.** An empty tree is a fact about the pid; this is a fact about the
 * reading, and a caller that confuses them kills a root and calls the orphan under it gone.
 */
export async function walkDescendants(pid: number, scan?: ProcScan): Promise<TreeWalk> {
  const reading = await (scan ? scan.reading() : scanProcTree());
  if (reading.read === "unreadable") return reading;
  return { read: "walked", pids: descendantsIn(reading.tree, pid) };
}

/**
 * The LOSSY form: `[]` whether the pid has no children or the machine could not be asked.
 *
 * It survives because the production teardowns (`loom/mcp.ts`, `loom/worker/shell.ts`, `loom/repl/proc.ts`,
 * `loom/repl/js_repl.ts`, `loom/doctor.ts`) kill the tree they can see and carry on, and none of them has a
 * channel to report an unread one from inside a `stop()`. **Anything that ASSERTS about a tree, and every
 * sweep that reports, uses `walkDescendants` and looks at the answer** — `reapTree` and `tools/orphans.ts`
 * do, and `loom/doctor.ts` gets it through `snapshotOrNull`.
 */
export async function descendants(pid: number, scan?: ProcScan): Promise<number[]> {
  const walk = await walkDescendants(pid, scan);
  return walk.read === "walked" ? walk.pids : [];
}

/**
 * One `ps -Ao pid=,ppid=`, or the reason there is no reading.
 *
 * `pid=,ppid=` SUPPRESSES the column-name header on purpose (POSIX `=`), so "no header" cannot be the test
 * here and the equivalent is NO ROW AT ALL. pid 1 exists on every POSIX box, so a table with no rows is
 * never the truth about a machine — it is the truth about the reading, word for word the doctor's argument.
 */
async function scanProcTree(): Promise<TreeReading> {
  let code: number, bytes: Uint8Array;
  try {
    const out = await new Deno.Command("ps", { args: ["-Ao", "pid=,ppid="], stdin: "null" })
      .output();
    code = out.code;
    bytes = out.stdout;
  } catch (e) {
    return { read: "unreadable", why: "ps could not be run (" + String(e).slice(0, 120) + ")" };
  }
  // The CODE before the bytes: a broken `ps` can print a plausible table and exit non-zero.
  if (code !== 0) return { read: "unreadable", why: "ps exited " + code };
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) return { read: "unreadable", why: "ps printed nothing at all" };
  const byParent = new Map<number, number[]>();
  for (const line of text.split("\n")) {
    const [kid, parent] = line.trim().split(/\s+/).map(Number);
    if (!kid || Number.isNaN(parent)) continue;
    const sibs = byParent.get(parent);
    if (sibs) sibs.push(kid);
    else byParent.set(parent, [kid]);
  }
  if (byParent.size === 0) {
    return { read: "unreadable", why: "ps printed no process line that parses" };
  }
  return { read: "walked", tree: byParent };
}

/** `pid`'s descendants inside a snapshot already taken, deepest first. */
export function descendantsIn(tree: ProcTree, pid: number): number[] {
  const found: number[] = [];
  const walk = (p: number) => {
    for (const kid of tree.get(p) ?? []) {
      walk(kid);
      found.push(kid); // after its own children: deepest first
    }
  };
  walk(pid);
  return found;
}

/**
 * ONE `ps` for a whole teardown, taken lazily and shared by everything in it.
 *
 * The cost of a quit was (number of things holding a process) x (cost of `ps` on this machine), because
 * every `descendants()` caller took its own snapshot: 12 shell workers, 10 repls and 5 MCP connections
 * are 27 `ps` calls of ~25 ms each and nothing else worth naming. A scan is created at the top of a stop
 * cascade and handed down, so those 27 calls become 1.
 *
 * **LAZY on purpose.** Most teardowns hold no process that needs a walk (an agent with no repls, a
 * terminal worker), and those must not start paying for a `ps` they never needed. The first caller that
 * asks pays; everyone else — including the concurrent siblings that ask in the same tick — awaits the
 * same promise.
 *
 * **WHAT SHARING COSTS, stated because it is a real widening of an existing race.** `descendants()` has
 * always been enumerate-then-kill, so a process spawned between the `ps` and the `Deno.kill` is missed and
 * orphaned; a per-caller snapshot makes that window ~1 ms, a shared one makes it as long as the teardown.
 * That is why the snapshot and the parallelism in `Worker.stop()` belong together: with siblings
 * concurrent the whole teardown is about one `ps` long (measured 31-34 ms for a 12-shell session, against
 * 560-597 ms serial), so the shared snapshot is at most tens of milliseconds stale — FRESHER than the
 * private `ps` the twelfth serial worker used to take 350 ms in. Pid reuse inside that window would need
 * ~99k spawns on macOS, and the same argument covers it.
 *
 * A scan is per-cascade, never global: `Worker.stop()` makes one if its caller did not, so a single
 * `stopWorker()` behaves exactly as it did before.
 */
export class ProcScan {
  #reading?: Promise<TreeReading>;
  /** The RESOLVED snapshot, so a question can be asked synchronously — see `sawPid`. `null`: unreadable. */
  #taken?: ProcTree | null;
  #pids?: Set<number>;

  /**
   * `report` is the shutdown record, and it rides HERE because this object is already handed to every
   * kill site in a teardown (`loom/shutdown.ts` says why that matters). Absent — a lone `stopWorker()`,
   * a rollout closing itself, every test that makes its own scan — nothing is recorded and nothing
   * changes.
   */
  constructor(readonly report?: ShutdownRecorder) {}

  /**
   * The snapshot, taken on first ask — or the reason there is none, which is NOT an empty tree.
   *
   * One `ps` per scan however many walkers ask (that is `scans`' subject); `#taken` keeps the resolved
   * snapshot so `sawPid` can answer without a second one, and stays `null` when the reading failed.
   */
  reading(): Promise<TreeReading> {
    return this.#reading ??= scanProcTree().then((r) => {
      this.#taken = r.read === "walked" ? r.tree : null;
      return r;
    });
  }

  /** How many `ps` calls this scan has cost: 0 until someone asks, 1 forever after. Pinned by a test. */
  get scans(): number {
    return this.#reading ? 1 : 0;
  }

  /**
   * Was `pid` alive in the snapshot ALREADY TAKEN? `undefined` means nobody has taken one yet.
   *
   * **This must never cause a `ps`, and that is the whole reason it is here rather than in a helper.**
   * A teardown is 31 ms for 12 shell workers and a `ps` is ~40 ms of it, so a report that scanned per
   * line would cost more than the killing does. Every caller asks AFTER its own `descendants()` walk,
   * which is what took the snapshot, so the answer is free — and where there is genuinely no snapshot the
   * honest answer is "cannot know", which is what `undefined` says and what the report prints.
   */
  sawPid(pid: number): boolean | undefined {
    const tree = this.#taken;
    if (!tree) return undefined;
    if (!this.#pids) {
      const seen = new Set<number>();
      for (const [parent, kids] of tree) {
        seen.add(parent);
        for (const kid of kids) seen.add(kid);
      }
      this.#pids = seen;
    }
    return this.#pids.has(pid);
  }
}

/** SIGKILL a list of pids, ignoring ones already gone. Deepest-first order is the caller's to preserve. */
export function killAll(pids: number[]): void {
  for (const p of pids) {
    try {
      Deno.kill(p, "SIGKILL");
    } catch { /* gone already, or not ours to kill */ }
  }
}

/**
 * What one teardown found, as a VALUE rather than as a log line — the shape both teardowns return
 * (`reapTree` in `tests/spawned.ts`, `tools/orphans.ts`'s `killTree`).
 *
 * **`walk` is why this exists.** `alive` answers the old question ("did the kill take"); `walk` answers
 * the one nobody could ask: was the TREE under the root ever ENUMERATED. `{ read: "unreadable" }` there
 * means the root was killed alone and whatever was under it is an orphan, so a caller that only looks at
 * `alive` is looking at the half of the answer that cannot tell it the sweep was blind.
 */
export interface ReapOutcome {
  /** The pid the caller handed in, so a failure can name the process that was half killed. */
  root: number;
  /** Still alive after the grace window — normally `[]`. */
  alive: number[];
  /** How the tree under `root` was read. `unreadable` means the root was killed ALONE. */
  walk: TreeWalk;
}
