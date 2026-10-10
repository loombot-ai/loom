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
 * A process group would be the neat fix — one `kill(-pgid)` — but Deno cannot `setsid` a child, and
 * `Deno.kill(-pid, ...)` throws `NotFound` because the child shares OUR group, so killing the group would
 * kill loom. Hence the explicit walk: enumerate, then signal each.
 *
 * **The `ps` is the expensive part, so a caller tearing many things down at once should share one.**
 * Measured 2026-09-23 on this machine at ~800 live processes: a bare `ps -Ao` costs 39-43 ms and one of
 * these walks 23-31 ms, and a quit with 12 shell workers and 10 repls spent 560-597 ms of which 22 `ps`
 * calls were essentially all of it. Pass a
 * `ProcScan` (below) and every caller in that teardown reads ONE snapshot — see `tracking:serial-shutdown-teardown`.
 */
import type { ShutdownRecorder } from "./shutdown.ts";

export async function descendants(pid: number, scan?: ProcScan): Promise<number[]> {
  const tree = await (scan ? scan.tree() : scanProcTree());
  return tree ? descendantsIn(tree, pid) : []; // no ps: the direct kill is all the caller has
}

/** One `ps` reading, indexed by parent pid. Data, which is what makes it shareable. */
export type ProcTree = ReadonlyMap<number, readonly number[]>;

/** One `ps -Ao pid=,ppid=`, indexed by parent. `null` when there is no `ps` to ask. */
async function scanProcTree(): Promise<ProcTree | null> {
  let text: string;
  try {
    const out = await new Deno.Command("ps", { args: ["-Ao", "pid=,ppid="], stdin: "null" })
      .output();
    text = new TextDecoder().decode(out.stdout);
  } catch {
    return null;
  }
  const byParent = new Map<number, number[]>();
  for (const line of text.split("\n")) {
    const [kid, parent] = line.trim().split(/\s+/).map(Number);
    if (!kid || Number.isNaN(parent)) continue;
    const sibs = byParent.get(parent);
    if (sibs) sibs.push(kid);
    else byParent.set(parent, [kid]);
  }
  return byParent;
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
  #tree?: Promise<ProcTree | null>;
  /** The RESOLVED snapshot, so a question can be asked synchronously — see `sawPid`. */
  #taken?: ProcTree | null;
  #pids?: Set<number>;

  /**
   * `report` is the shutdown record, and it rides HERE because this object is already handed to every
   * kill site in a teardown (`loom/shutdown.ts` says why that matters). Absent — a lone `stopWorker()`,
   * a rollout closing itself, every test that makes its own scan — nothing is recorded and nothing
   * changes.
   */
  constructor(readonly report?: ShutdownRecorder) {}

  /** The snapshot, taken on first ask. */
  tree(): Promise<ProcTree | null> {
    return this.#tree ??= scanProcTree().then((t) => (this.#taken = t));
  }

  /** How many `ps` calls this scan has cost: 0 until someone asks, 1 forever after. Pinned by a test. */
  get scans(): number {
    return this.#tree ? 1 : 0;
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
