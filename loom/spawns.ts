/**
 * THE SPAWN RECORD — a pid a run spawned, written to `~/.loom/state/spawns/<owner>.pids` so that a LATER
 * process can reclaim it.
 *
 * **WHY THIS IS ITS OWN MODULE, and it is a measured boundary rather than tidiness.** The WRITER is a repl
 * CHILD (`repl/js_repl.ts` calls `recordSpawn` beside every `sh` it spawns), and a child is a fresh
 * `deno run` per repl: whatever it imports is loaded and then COPIED into every session's child snapshot.
 * This code used to live in `doctor.ts`, which drags the doctor's whole report in with it — the library
 * scan, `@std/cli/parse-args` — measured at +5 modules and +137 KB of source in the child's graph. Here
 * it is one file, plus `home.ts` and `@std/path` (already in the child's graph). The doctor RE-EXPORTS
 * these names, so the doctor and `tests/spawned.ts` do not have to know where it went.
 *
 * **THE OTHER NET, which covers a different half.** A record is what survives a process that ran NO code:
 * a SIGKILL, a crash, a `kill -9` on the harness. Every path that gets to RUN an instruction is covered
 * where it happens instead, by a process-group kill at the kill site — `Proc.kill()` (`repl/proc.ts`, which
 * also kills every bounded `sh()` group the repl listed in its group file, `cmdgroups.ts`),
 * `ShellWorker.dispose()`, `Repl.close()` — so a
 * `repl_stop`, a replaced child and a clean quit need no record at all. Neither net replaces the other.
 */
import { homeDir } from "./home.ts";
import { join } from "@std/path";

/**
 * One recorded spawn: a pid, who recorded it, and enough of its command line to detect pid REUSE.
 *
 * WHY A FILE AND NOT A HANDLER. A `finally`, an `unload` handler and a signal handler are all defeated
 * by SIGKILL, and two of the leaks measured for this file outlived their own SOURCE — `leakprobe_tmp.ts`
 * and `tests/.wsreal.ts` no longer exist in the repo, so there is no file left in which to add a
 * cleanup. What a dying process cannot do, a LATER process can: this is the shape
 * `bugs/merged/leaked-slack-mcp-trees.md` arrived at (recordTree / stillOurs / stillAlive), and it is
 * reused rather than reinvented.
 */
export interface SpawnRecord {
  /** The process that spawned it — a test run, a tool. Its death is what makes the entry sweepable. */
  owner: number;
  /** Where the owner was working. The startup sweep acts only on entries naming ITS OWN workdir. */
  workdir: string;
  pid: number;
  /** A snippet of the command line, so a REUSED pid is not mistaken for the recorded one. */
  marker: string;
  file: string;
}

/** `~/.loom/state/spawns`, beside the state the slack channel's own sweep keeps. */
export function spawnsDir(): string | undefined {
  const home = homeDir();
  return home === undefined ? undefined : join(home, ".loom", "state", "spawns");
}

/**
 * A pid is still a process — and **a record for a pid that is GONE is worth nothing**: there is nothing
 * left to kill, and the only thing it can still do is match a REUSED pid. So the writer drops those
 * entries. `kill(pid, 0)` signals nothing and is the cheap way to ask; `EPERM` means the process
 * EXISTS and belongs to somebody else, which is alive and must keep its record.
 */
function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    Deno.kill(pid, 0);
    return true;
  } catch (e) {
    return e instanceof Deno.errors.PermissionDenied;
  }
}

/** The pid on a `pid <n> <marker>` line, or 0 for a line that is not one. */
const pidOn = (line: string): number => {
  const m = line.match(/^pid (\d+) /);
  return m ? Number(m[1]) : 0;
};

/**
 * Record a spawned pid so a later sweep can reclaim it.
 *
 * Best-effort by construction: a spawn must not fail because the state directory is unwritable, so every
 * error here is swallowed. `owner` is an argument rather than always `Deno.pid` so a test can write the
 * record of a run that is already over, which is the only interesting case.
 *
 * **THE FILE IS PRUNED ON EVERY WRITE, and the writer is what keeps it from growing.** It is written once
 * per spawn — for a repl child, once per `sh` call — and a session of a hundred commands used to leave a
 * hundred lines, none of which could ever be swept once its process was gone. Entries whose pid is still
 * ALIVE are kept: those are the ones a sweep in a later process can still prove something about. The file
 * is rewritten in ONE write rather than appended to, so its header stays first and a crash mid-write can
 * only lose the line being added.
 */
export function recordSpawn(
  pid: number,
  opts: { workdir: string; marker: string; owner?: number; dir?: string },
): void {
  const dir = opts.dir ?? spawnsDir();
  if (!dir) return;
  const owner = opts.owner ?? Deno.pid;
  try {
    Deno.mkdirSync(dir, { recursive: true });
    const file = join(dir, owner + ".pids");
    let header = "owner " + owner + " " + opts.workdir;
    const kept: string[] = [];
    try {
      for (const line of Deno.readTextFileSync(file).split("\n")) {
        // The header the file already has wins: it names the owner this file belongs to.
        if (line.startsWith("owner ")) header = line;
        else if (line.startsWith("pid ") && pidAlive(pidOn(line))) kept.push(line);
      }
    } catch { /* first record: the file does not exist yet */ }
    // One line per pid: two runs of one owner — or a pid recorded again after a failure to forget it —
    // must not make the file say the same thing twice.
    const fresh = kept.filter((l) => pidOn(l) !== pid);
    // One write, not an append: the header, every entry still alive, and this one.
    Deno.writeTextFileSync(
      file,
      [header, ...fresh, "pid " + pid + " " + opts.marker.replace(/\n/g, " ")].join("\n") + "\n",
    );
  } catch { /* unwritable state directory: the sweep loses this pid, the spawn still happens */ }
}

/** Forget a pid that was killed properly, so the file shrinks to nothing on a clean run. */
export function forgetSpawn(pid: number, dir?: string): void {
  const d = dir ?? spawnsDir();
  if (!d) return;
  const file = join(d, Deno.pid + ".pids");
  try {
    const kept = Deno.readTextFileSync(file).split("\n").filter((l) =>
      l.trim() !== "" && !l.startsWith("pid " + pid + " ")
    );
    // Only the header left: nothing outstanding, so the file itself goes.
    if (kept.every((l) => l.startsWith("owner "))) Deno.removeSync(file);
    else Deno.writeTextFileSync(file, kept.join("\n") + "\n");
  } catch { /* never written, already gone */ }
}

/** Every recorded spawn, from every owner. Unreadable files are skipped, not fatal. */
export function readRecords(dir?: string): SpawnRecord[] {
  const d = dir ?? spawnsDir();
  const out: SpawnRecord[] = [];
  if (!d) return out;
  let names: string[] = [];
  try {
    names = [...Deno.readDirSync(d)].filter((e) => e.isFile && e.name.endsWith(".pids")).map((e) =>
      e.name
    );
  } catch {
    return out;
  }
  for (const name of names) {
    const file = join(d, name);
    let text = "";
    try {
      text = Deno.readTextFileSync(file);
    } catch {
      continue;
    }
    let owner = 0, workdir = "";
    for (const line of text.split("\n")) {
      const head = line.match(/^owner (\d+) (.*)$/);
      if (head) {
        owner = Number(head[1]);
        workdir = head[2];
        continue;
      }
      const entry = line.match(/^pid (\d+) (.*)$/);
      if (entry) out.push({ owner, workdir, pid: Number(entry[1]), marker: entry[2], file });
    }
  }
  return out;
}

/**
 * Drop the entries of ONE file that are over — the same rule the writer applies, for the sweep's side of
 * it, where the owner is gone and nothing will rewrite the file again.
 *
 * **THE FILE GOES ONLY WHEN ITS ENTRIES DO.** Removing a file whole because ONE of its lines names a pid
 * that is gone takes a record for a process still RUNNING with it — the one thing that could have
 * reclaimed that process later. `forget` is for pids this run just killed, which `ps` may still show as
 * a zombie.
 */
export function pruneSpawnFile(file: string, forget?: Iterable<number>): void {
  const gone = new Set(forget ?? []);
  try {
    const kept = Deno.readTextFileSync(file).split("\n").filter((line) => {
      if (line.startsWith("owner ")) return true;
      const pid = pidOn(line);
      return pid > 0 && !gone.has(pid) && pidAlive(pid);
    });
    if (kept.length <= 1) Deno.removeSync(file); // nothing but the header: there is no file's worth of news
    else Deno.writeTextFileSync(file, kept.join("\n") + "\n");
  } catch { /* another sweep got there first, or it was never readable */ }
}
