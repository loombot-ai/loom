/**
 * Killing what loom started: by PROCESS GROUP for loom's own children, by `ps` walk for everything else.
 *
 * TWO MECHANISMS, and which one a kill site uses is decided by WHO SPAWNED the process.
 *
 * **1. loom's own long-lived children lead a group of their own, and are killed with ONE `kill(-pgid)`.**
 * A repl (`repl/proc.ts`), a shell worker (`worker/shell.ts`) and an MCP server (`mcp_stdio.ts`) are
 * spawned with `OWN_GROUP` (`detached: true`). Measured 2026-12-18 on macOS with Deno 2.9.9: the child
 * comes back as a SESSION leader — `ps -o pid,pgid,sess,tt,stat` showed `pgid == pid`, `tt ??`, `stat Ss`,
 * i.e. Deno calls `setsid()` — every process it forks inherits that group, and `Deno.kill(-pid, "SIGKILL")`
 * took the shell and both of its `sleep`s. This header used to say the opposite ("`Deno.Command` has no
 * `setpgid`, macOS ships no `setsid(1)`", 2026-11-09); `detached` is the option it was missing.
 *
 * What the group buys over the walk below:
 *   - NO `ps` ON A NORMAL TEARDOWN. The walk was the whole cost of a quit (12 shell workers and 10 repls:
 *     560-597 ms serial, almost all of it `ps`; 31-34 ms once the walks shared one snapshot). A group kill
 *     is a syscall.
 *   - NO ENUMERATE-THEN-KILL RACE. A walk misses whatever forks between the `ps` and the kill; the kernel
 *     signals a group atomically with respect to fork, so a process born during the teardown dies with it.
 *   - IT STILL WORKS AFTER THE LEADER IS GONE — but only while the group does. A group outlives its leader
 *     while any member is alive, and POSIX does not hand out a pid that is still in use as a process
 *     GROUP id, so while a member lives `kill(-pid)` can only reach that group; the walk, by then, found
 *     an empty tree (the children were already `ppid 1`). Once the last member is gone the id is free
 *     again, and a pid that wraps to a NEW group leader would take a `kill(-pid)` sent from a stale
 *     handle. So the kill is not sent from a stale handle: `OwnedGroup` (below) sweeps the group the
 *     moment its leader's exit is seen — while it is still reserved, if anything is left in it — and
 *     every later teardown of that child skips the group kill.
 *
 * WHAT A GROUP DOES NOT CATCH: a descendant that LEAVES it — calls `setsid`/`setpgid` itself (a daemon,
 * `ssh -f`, a nested loom whose own children are detached in turn). The teardown does NOT walk for them,
 * deliberately: such a process is almost always a double-forking daemon whose parent has already exited, so
 * it is `ppid 1` before the teardown starts and the walk never saw it either; the one shape the walk did
 * catch (a `setsid` that stays under a live parent) is not worth a `ps` on every quit. Both shapes are
 * orphans with a marker afterwards, which is `loom --doctor`'s and `sweepDeadRuns`' subject — pinned by
 * `tests/process_group_test.ts`.
 *
 * NOT ON WINDOWS: there is no negative-pid kill there, so `killGroup` fails and every site falls back to
 * killing the leader alone.
 *
 * SIDE EFFECTS OF `detached`, each checked: the child has NO CONTROLLING TERMINAL, so a Ctrl-C, a Ctrl-Z or
 * a terminal hangup reaches loom only and never the child directly — loom does not rely on that delivery,
 * because `flush_on_signal.ts` turns SIGINT/SIGHUP/SIGTERM into `close()`, which is the teardown here (and
 * in raw mode Ctrl-C/Ctrl-Z are bytes anyway). A child that opens `/dev/tty` gets ENXIO. Pipes are
 * unaffected, and so is exit: `detached` is not `unref`, so a pending `status` keeps the event loop alive
 * exactly as before. What it changes is a KILL FROM OUTSIDE aimed at loom's group (`kill -- -<pgid>`):
 * that used to take the children too and now takes loom alone, so an outside SIGKILL of the group leaves
 * them to the same doctor/sweep path an outside `kill -9 <loom>` always did.
 *
 * **2. A BOUNDED command loom starts INSIDE one of those children leads a group of its own while it runs** —
 * an `sh(cmd, { killAfterSec })` in a repl (`repl/js_repl.ts`) and an app's build
 * (`library/building-a-loom-app/app_mcp.ts`). The rule: A BOUNDED COMMAND OWNS EVERYTHING IT STARTS, AND WHEN
 * THE CALL ENDS, SO DOES ITS TREE. Its deadline or cancel is one `kill(-pgid)` that takes its whole tree and
 * NOT the parent — including a `sleep 999 &` already reparented to init, which the walk this replaced could
 * not find, so it escaped (`tests/process_group_test.ts`) — and when the leader exits, on time or not,
 * whatever is left in the group is swept (`OwnedGroup`, below).
 *
 * A PLAIN `sh(cmd)` IS NOT DETACHED: it stays in the repl's group, dies with it, and what it backgrounds lives
 * until the repl stops — the behaviour every agent already relies on (`sh("server &")`). A bounded command no
 * longer dies with its parent's group, so the parent LISTS it while it is in flight, in a FILE
 * (`cmdgroups.ts`): the repl appends the group as it spawns it and drops it after the leftover sweep, and the
 * harness kills whatever is still listed once the repl is dead, however it died — `Proc.kill()` on a
 * `repl_stop`, a quit, a SIGHUP, a loombot close, or the repl dying on its own (`repl/proc.ts` `#watch`);
 * a repl whose harness was SIGKILLed kills its list itself when the socket closes (`repl/js/wire.ts`).
 * An app's build is killed by the app's own teardown (stdin closed or SIGTERM, the first two rungs of the
 * MCP close ladder); an app server that crashes mid-build leaves the build to finish on its own.
 *
 * **3. The walk is left only where only `ps` can answer**: the doctor, `tools/orphans.ts` and the test
 * helpers judge processes that are NOT our children (orphans, a spawned loom whose own children are in
 * groups of their own).
 *
 * The walk: `ps -Ao pid=,ppid=` is the portable way to ask — POSIX, identical on macOS and Linux. Deepest
 * first so a parent cannot notice a child dying and react (a supervisor restarting it, a shell reporting
 * Terminated) before it is killed itself. Measured 2026-09-23 at ~800 live processes: a bare `ps -Ao` costs
 * 39-43 ms and one walk 23-31 ms.
 */
import type { ShutdownRecorder } from "./shutdown.ts";

/**
 * The spawn option that puts a child in a process group (and session) of its own, so `killGroup` can end it
 * and everything it forks in one call. For loom's own children, and for a BOUNDED command one of them starts
 * — which must then be on its parent's list while it runs (the header's section 2), because it no longer
 * dies with the parent's group.
 */
export const OWN_GROUP = { detached: true } as const;

/**
 * Signal the process group `pgid` leads — the child and every descendant still in its group.
 *
 * `true` when the group existed and was signalled, `false` when there is no such group (everything in it
 * is gone, or the pid was never spawned with `OWN_GROUP`). REFUSES pgid <= 1 and our own pid: `kill(-1)`
 * is every process we may signal and `kill(-0)` is our own group, so a bad pid must never get this far.
 */
export function killGroup(pgid: number | undefined, sig: Deno.Signal = "SIGKILL"): boolean {
  if (pgid === undefined || !Number.isInteger(pgid) || pgid <= 1 || pgid === Deno.pid) return false;
  try {
    Deno.kill(-pgid, sig);
    return true;
  } catch {
    return false; // ESRCH: no such group; EPERM: not ours — either way nothing of ours was signalled
  }
}

/**
 * Is anything still alive in the group `pgid` leads? Signal 0 — a permission and existence check, no `ps`.
 * Asked BEFORE a teardown's kill, so the shutdown record can say "killed" rather than "signalled".
 */
export function groupAlive(pgid: number | undefined): boolean {
  if (pgid === undefined || !Number.isInteger(pgid) || pgid <= 1 || pgid === Deno.pid) return false;
  try {
    Deno.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * THE GROUP ONE OF LOOM'S OWN CHILDREN LEADS, and the guard that keeps a kill aimed at it from reaching a
 * stranger's group after the pid is reused.
 *
 * THE HAZARD: a teardown that runs long after the leader exited and was reaped — a shell worker whose
 * command finished an hour ago, an MCP server that crashed at mount — used to send `kill(-pid, SIGKILL)`
 * anyway. If every member had gone too, the id was free, and a pid that had wrapped round to a new group
 * leader (any `setsid` on the machine: a terminal tab, another loom's repl) was killed with its group.
 *
 * THE FIX, in two halves, both decided by the leader's `status`:
 *   - WHEN THE LEADER ENDS ON ITS OWN, ITS GROUP IS SWEPT AT ONCE. Whatever it left running is still in the
 *     group, so the group id is still reserved and the SIGKILL can only reach what loom started. This is
 *     also a change in WHEN those stragglers die: at the leader's exit, not at the later stop.
 *   - FROM THEN ON, `kill` SENDS NOTHING TO THE GROUP and `alive` says false, so `Proc.kill`,
 *     `ShellWorker.dispose`, `McpConnection.close` and the stdio transport's ladder fall back to the leader
 *     alone — a reaped child, so that is a no-op.
 * A group loom SIGKILLed itself is not swept again when the leader's exit arrives: it is already dead, and
 * a second signal could only ever land on a reused id. The one window left is the instant between Deno
 * reaping the leader and the sweep running, and only when nothing was left in the group to reserve it.
 */
export class OwnedGroup {
  /** The group id, which is the leader's pid (`OWN_GROUP` makes the child a session leader). */
  readonly pgid: number;
  #leaderGone = false;
  #killed = false;
  /** Settles once the leader has been reaped AND its group swept — for a test, and for anyone who must
   * know the sweep has happened. Never rejects. */
  readonly settled: Promise<void>;

  constructor(child: Deno.ChildProcess) {
    this.pgid = child.pid;
    const done = () => {
      // The sweep BEFORE the mark: `kill` refuses once the leader is gone, and this is the one signal that
      // must still be sent.
      if (!this.#killed) killGroup(this.pgid, "SIGKILL");
      this.#leaderGone = true;
    };
    this.settled = child.status.then(done, done);
  }

  /** Has the leader's exit been seen? After it, nothing is sent to the group id again. */
  get leaderGone(): boolean {
    return this.#leaderGone;
  }

  /** `killGroup` while the leader is unreaped; `false` without a signal once it is gone. */
  kill(sig: Deno.Signal = "SIGKILL"): boolean {
    if (this.#leaderGone) return false;
    const sent = killGroup(this.pgid, sig);
    if (sent && sig === "SIGKILL") this.#killed = true;
    return sent;
  }

  /** `groupAlive` while the leader is unreaped; `false` once it is gone — its group was swept then. */
  alive(): boolean {
    return !this.#leaderGone && groupAlive(this.pgid);
  }
}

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
export async function walkDescendants(pid: number): Promise<TreeWalk> {
  const reading = await scanProcTree();
  if (reading.read === "unreadable") return reading;
  return { read: "walked", pids: descendantsIn(reading.tree, pid) };
}

/**
 * The LOSSY form: `[]` whether the pid has no children or the machine could not be asked.
 *
 * It survives for `loom/doctor.ts`, which kills the tree it can see and carries on. (Nothing loom spawned
 * is walked any more: its children, and the commands they run, are killed by group.) **Anything that ASSERTS about a tree, and every
 * sweep that reports, uses `walkDescendants` and looks at the answer** — `reapTree` and `tools/orphans.ts`
 * do, and `loom/doctor.ts` gets it through `snapshotOrNull`.
 */
export async function descendants(pid: number): Promise<number[]> {
  const walk = await walkDescendants(pid);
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
 * What a teardown hands down its cascade: the shutdown record, and nothing else.
 *
 * THE NAME IS HISTORY. It was the ONE `ps` snapshot a whole quit shared — 12 shell workers, 10 repls and 5
 * MCP connections were 27 walks of ~25 ms each, and one lazy shared scan made them 1 (measured 31-34 ms for
 * a 12-shell session, against 560-597 ms serial). Since the group kill (2026-12-18) no teardown walks: loom's
 * children are killed by group, a plain `sh()` dies in its repl's, and a bounded `sh()` and an app build
 * lead groups of their own, so nothing loom spawned is walked anywhere. So the snapshot went, and what is left is the carrier the
 * cascade already threads through every kill site (`Worker.stop()` makes one if its caller did not).
 */
export class ProcScan {
  /**
   * `report` is the shutdown record, and it rides HERE because this object is already handed to every
   * kill site in a teardown (`loom/shutdown.ts` says why that matters). Absent — a lone `stopWorker()`,
   * a rollout closing itself, every test that makes its own scan — nothing is recorded and nothing
   * changes.
   */
  constructor(readonly report?: ShutdownRecorder) {}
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
