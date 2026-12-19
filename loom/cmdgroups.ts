/**
 * THE COMMAND-GROUP FILE — the ONE list of a repl's BOUNDED `sh()` calls still in flight, and the only
 * holder of it.
 *
 * A bounded call (`sh(cmd, { killAfterSec })`) runs in a process group of its own while it is in flight
 * (`proctree.ts`, section 2), so it does not die with the repl's group and something has to remember it.
 * That something is a FILE in the repl's log folder (`<logDir>/groups-<tag>`, one pgid per line; the tag is
 * fresh per repl PROCESS, so a repl restarted in the same folder never appends to what its predecessor left,
 * and the harness grants the child write access to that one file and nothing else in the folder), because a
 * file is the only list that is complete at the instant the repl dies however it dies:
 *
 *   - THE REPL WRITES IT, SYNCHRONOUSLY. A group is appended in the same synchronous step as its spawn, so
 *     no code of the repl — a body spinning in a loop, `Deno.exit` in the same tick, a crash — runs between
 *     the two. (The command itself may already be running: its pid exists only once `spawn()` returns. The
 *     one way to lose an entry is an outside SIGKILL landing in the microseconds between those two
 *     statements.) An entry is dropped when its call ends, AFTER whatever was left in its group has been
 *     swept (`OwnedGroup`), and the file goes with the last one. A plain `sh(cmd)` is never listed: it stays
 *     in the repl's own group and dies with it.
 *   - THE HARNESS READS IT, AFTER THE REPL IS DEAD. `Proc` (`repl/proc.ts`) calls `killListedGroups` from
 *     `#watch`, which runs on EVERY death of the repl — a `repl_stop`, a quit, a SIGHUP, a loombot close, a
 *     crash, an exit — once its exit status is in, so the list can no longer grow.
 *   - A SIGKILLED HARNESS runs no `#watch`, but its socket closes, and the repl exits on that
 *     (`repl/js/wire.ts`): it kills its own in-memory list first (`GroupList.killAll`). A repl busy in
 *     synchronous code reaches that handler once it yields.
 *   - HARNESS AND REPL BOTH SIGKILLED: the doctor's sweep (`doctor.ts` `sweep`) kills the group of a bounded
 *     shell it proves by its spawn record's marker, so a shell STILL RUNNING at the next start takes its
 *     group with it. THE LIMIT: a bounded shell that has already EXITED by then leaves its leftovers (a job it
 *     backgrounded) running — nothing records them, the same class as a `setsid` escapee.
 *
 * THE FRAME THIS REPLACED. The repl used to report each group to the harness as a `group` frame on its
 * socket, and the harness killed what it had been told. A frame is QUEUED, so a repl whose body is stuck in
 * synchronous work never sent it: `sh("sleep N &"); while (busy) {}` and then `repl_stop` left the sleep
 * running — on macOS and Linux — which is exactly the moment somebody reaches for `repl_stop`.
 *
 * PID REUSE. A group id can be handed out again only once the group is EMPTY (POSIX keeps a live group's id
 * reserved) and the pid space has wrapped round to it. An entry never outlives its call, and the harness reads
 * the file milliseconds after the repl died, so the window is the one `OwnedGroup` already has for its sweep.
 *
 * IMPORTED BY THE REPL CHILD, so it stays small: `proctree.ts` and `@std/path`.
 */
import { join } from "@std/path";
import { killGroup } from "./proctree.ts";

/** A fresh group file name in a repl's log folder — one per repl PROCESS (see the header). */
export function newGroupFile(logDir: string): string {
  return join(logDir, "groups-" + crypto.randomUUID().slice(0, 8));
}

function removeQuietly(path: string | undefined): void {
  if (path === undefined) return;
  try {
    Deno.removeSync(path);
  } catch { /* never written, or already gone */ }
}

/**
 * THE REPL'S SIDE: the list, kept in a file as it changes. Every method is synchronous, and every error is
 * swallowed — an unwritable log folder costs the kill of the repl's bounded commands, never the command.
 */
export class GroupList {
  #pgids = new Set<number>();

  /** `file` undefined (a repl built without a log folder) keeps the list in memory only. */
  constructor(readonly file: string | undefined) {}

  get size(): number {
    return this.#pgids.size;
  }

  /** List a group — call it in the same synchronous step as the spawn. */
  add(pgid: number): void {
    this.#pgids.add(pgid);
    if (this.file === undefined) return;
    try {
      // `create`, so the first entry makes the file; the log folder exists (the harness logs there).
      Deno.writeTextFileSync(this.file, pgid + "\n", { append: true, create: true });
    } catch { /* see the class comment */ }
  }

  /**
   * Drop a group whose call has ended; the file goes with the last one. The rest are written to a temp file
   * renamed over it, so a SIGKILL mid-rewrite leaves the old list or the new one, never a truncated one.
   */
  remove(pgid: number): void {
    if (!this.#pgids.delete(pgid)) return;
    if (this.#pgids.size === 0) return removeQuietly(this.file);
    if (this.file === undefined) return;
    const tmp = this.file + ".tmp";
    try {
      Deno.writeTextFileSync(tmp, [...this.#pgids].map((p) => p + "\n").join(""));
      Deno.renameSync(tmp, this.file);
    } catch {
      removeQuietly(tmp);
    }
  }

  /** The socket closed (a SIGKILLed harness): SIGKILL every listed group and drop the file. */
  killAll(): number[] {
    const killed = [...this.#pgids].filter((pgid) => killGroup(pgid, "SIGKILL"));
    this.#pgids.clear();
    removeQuietly(this.file);
    return killed;
  }
}

/** The groups a group file lists, or undefined when there is no file. */
export function readGroupFile(file: string): number[] | undefined {
  let text: string;
  try {
    text = Deno.readTextFileSync(file);
  } catch {
    return undefined;
  }
  return text.split("\n").map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number)
    .filter((p) => p > 1);
}

/**
 * THE HARNESS'S SIDE: SIGKILL every group the dead repl listed, then delete the file. Call it only once the
 * repl's exit status is in (`Proc#watch`), so nothing can be appended after the read. Returns the groups that
 * existed and were signalled.
 */
export function killListedGroups(file: string): number[] {
  const killed = (readGroupFile(file) ?? []).filter((pgid) => killGroup(pgid, "SIGKILL"));
  removeQuietly(file);
  return killed;
}
