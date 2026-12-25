// THE PROCESSES WE LEAVE BEHIND, AND THE ONE COMMAND THAT TAKES THEM AWAY.
//
// MEASURED 2026-11-08 at the end of one night: 23 of them. Seven `esbuild --service` processes (the oldest 8
// DAYS old), six `workerd` children of `wrangler dev` (one of them a day old, one holding port 8797 for five
// hours and answering another lane's rig health check), and one `wrangler` CLI whose parent had died. None of
// them was doing anything; all of them held memory, ports and file handles, and one of them silently made a
// lane measure ANOTHER checkout's database.
//
// WHY THEY SURVIVE, and each reason has its own fix:
//   1. A RIG THAT BOOTS A DEV SERVER AND IS KILLED. `wrangler dev` forks `workerd`; when the shell that
//      started it dies (a test runner's SIGSEGV, a lane that ran out of budget, `sh`'s killAfterSec), the
//      child is reparented to pid 1 and keeps the port. Fix: a rig tears its server down in a `finally`, and
//      refuses to boot when something already answers on its port (`worker/profile_states_check.ts` does).
//   2. ESBUILD'S SERVICE PROCESS. It lingers after the parent build dies. Fix: this tool.
//   3. NOBODY LOOKS. There is no gate for "what did we leave running", so it accumulates across nights.
//
// A SECOND CLASS, added 2026-11-09, for a reason that had nothing to do with a dev server: A **PLAIN `sleep`**
// WITH NO LIVE PARENT. `reap(pid)` in `tests/doctor_test.ts` killed the shell it was handed and left the
// `sleep` under it; the suite had accumulated **40** of them (about 20 of them older than the lane that
// counted them) and this tool could not see a single one, because a bare `sleep` carries no loom marker and
// every pattern above names a BUILD. They were killed by hand with `pkill -f 'sleep 3671'`.
//
// WHY THE GROUP FORM WAS REJECTED, measured on this machine at 11:04 that night: "an orphan in a process
// group whose leader is gone" is the tidy-sounding half of the same card, and it catches NONE of them. All
// eleven leftover `sleep`s had `pgid 36520`, and 36520 was ALIVE — it is the loombot daemon, because loom's
// repl children are spawned into the daemon's process group rather than one of their own. A rule written on
// the process group would have reported "none" on a machine holding eleven. (Since 2026-12-18 they are not:
// loom spawns each repl, shell worker and MCP server as the leader of its own group — `loom/proctree.ts` — so
// a leftover's pgid now names the repl it came from. The rule here is unchanged; it judges what `ps` shows.)
//
// WHY A BARE `sleep` CANNOT BE SOMETHING A PERSON STARTED. Three things have to hold at once:
//   - THE WHOLE ARGV IS `sleep <n>`, or its multi-call coreutils form (see `PLAIN_SLEEP`). Matching is on
//     the command LINE, never on the process NAME — `pkill` matches the name and was measured tonight to
//     match nothing useful at all. So the argv of a shell running a sleep (`/bin/sh -c sleep 3671; :`), a
//     `grep sleep 3671`, and a `while :` loop that happens to contain one are all different rows and none
//     of them matches.
//   - ITS PARENT IS GONE. A `sleep` somebody is WAITING on always has a live parent: the shell that runs it
//     in the foreground, the subshell that runs it in a background job (`(sleep 1h; make) &` — the subshell
//     is the sleep's parent, and it is alive until the sleep ends), or the `sh -c` of a script. Reparenting
//     to init takes the parent dying, and a parent that owns a foreground job does not die while it waits.
//   - IT IS OLDER THAN `MIN_AGE_S`. A build that is running right now looks exactly like a leftover, and the
//     difference is time — the rule this tool already lived by, kept.
// The one shape left is a person's DELIBERATELY detached sleep (`nohup sleep 2h &`, terminal since closed):
// it is matched, and killing it costs nobody anything — a `sleep` holds no data, no port, no lock and no
// file handle, so the only thing a kill can change is that a wait nobody is in ends early.
//
// WHAT IT DOES NOT DO: it never kills a process this machine did not start (it matches our own commands by
// pattern, and the plain-sleep class by the three conditions above), and it never kills anything younger than
// `MIN_AGE_S`.
//
// AND WHAT IT KILLS, IT KILLS AS A TREE. A matched process with children (`while :; do …; done`) is signalled
// descendants-first, then itself: the same walk and the same order `loom/proctree.ts` exists for, and the
// same defect this tool was handed to sweep.

import { killAll, type ReapOutcome, walkDescendants } from "../loom/proctree.ts";

/** The commands OUR tooling runs. Matched against argv — a process NAME matches everything and nothing. */
const MARKED = [
  /@cloudflare\/workerd-darwin.*workerd serve/,
  /@esbuild\/darwin.*esbuild --service/,
  /node_modules\/wrangler\/wrangler-dist\/cli/, // A LANE'S OWN LOAD GENERATOR: the spinners a lane pins on every core to prove a test is not fighting the
  // clock. Measured 2026-11-09: one was still spinning 4h40m after its lane reported, and it is a `while :`
  // shell in $TMPDIR - a shape invisible to every other check here.
  /while :/,
  // A RIG'S BROWSER: `--headless`, or a `--user-data-dir` under a loom run's scratch. MEASURED 2026-11-09:
  // 112 of these were standing from screenshot rigs whose lanes had finished, and they were the load that
  // made the pre-push suite red 1-5 tests on four consecutive pushes (each red file passed alone in 12 s).
  // The person's own Chrome is never matched: it is not headless and its profile is the default one.
  /Google Chrome.*--(?:headless|user-data-dir=\S*loom[-_])/,
];

/**
 * A PLAIN `sleep` AND NOTHING ELSE: `sleep 3671`, or `/bin/sleep 3671` after a redirect-free exec — or,
 * where `sleep` is a shebang script for a multi-call coreutils (`#!/usr/bin/coreutils
 * --coreutils-prog-shebang=sleep`, as on Amazon Linux 2023), the argv the kernel builds from that line:
 * `/usr/bin/coreutils --coreutils-prog-shebang=sleep /usr/bin/sleep 3671`.
 *
 * ANCHORED AT BOTH ENDS, which is the whole safety of the class: `/bin/sh -c sleep 3671; :`, `grep sleep
 * 3671`, and a `while :; do sleep 3671; done` loop all have "sleep 3671" in their command line and none of
 * them is a row this matches. Exactly one numeric argument, because macOS `sleep` rejects a second one and a
 * process with two is not the `sleep` this is about.
 */
const PLAIN_SLEEP =
  /^(?:(?:\/[^\s]+\/)?coreutils --coreutils-prog-shebang=sleep )?(?:\/[^\s]+\/)?sleep \d+$/;

/** Anything younger than this is probably a build someone started a moment ago. */
export const MIN_AGE_S = 600;

export interface Proc {
  readonly pid: number;
  readonly ppid: number;
  readonly age: number;
  readonly command: string;
}

/**
 * Does this argv name something this tool may reclaim? `while :` counts as a shell with nothing to lose; a
 * bare `sleep` only counts together with the two conditions in `suspect` (no parent, and time).
 */
export function matchesCommand(command: string): boolean {
  return MARKED.some((re) => re.test(command)) || PLAIN_SLEEP.test(command);
}

/**
 * The rows this tool acts on: NO LIVE PARENT, and an argv a class above names.
 *
 * `ppid <= 1` rather than `=== 1`: some kernels report 0 for a process already reaped out of its parent.
 */
export function suspect(p: Proc): boolean {
  return p.ppid <= 1 && matchesCommand(p.command);
}

/** Everything `ps` printed, parsed. Pure, so the classes can be asserted against fixtures. */
export function parseProcs(text: string): Proc[] {
  const rows: Proc[] = [];
  for (const line of text.split("\n").slice(1)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const [, pidText, ppid, etime, command] = m;
    rows.push({
      pid: Number(pidText),
      ppid: Number(ppid),
      age: secondsOf(etime),
      command: command.trim(),
    });
  }
  return rows;
}

/** The suspects, oldest first — the order the report prints them in. */
export function suspects(procs: Proc[]): Proc[] {
  return procs.filter(suspect).sort((a, b) => b.age - a.age);
}

/** What `--kill` may take: the rule that keeps a build running right now out of it. */
export function oldEnough(procs: Proc[]): Proc[] {
  return procs.filter((r) => r.age >= MIN_AGE_S);
}

/** `[DD-]HH:MM:SS` -> seconds. */
function secondsOf(etime: string): number {
  const days = /^(\d+)-/.exec(etime);
  const clock = etime.slice(etime.lastIndexOf("-") + 1).split(":").map(Number);
  const [h, m, s] = clock.length === 3 ? clock : [0, clock[0], clock[1]];
  return (days ? Number(days[1]) * 86_400 : 0) + h * 3_600 + m * 60 + s;
}

/** What this machine looks like — or WHY it could not be looked at. The two are never the same value. */
export type OrphanRows =
  | { read: "rows"; rows: Proc[] }
  | { read: "unreadable"; why: string };

/**
 * This machine's parentless suspects — or the reason there are none to report.
 *
 * IT NEVER ANSWERS `[]` FOR "no `ps`": "I could not ask" is not "there is nothing" (the same rule as
 * `loom/doctor.ts`'s `snapshotOrNull`).
 *
 * THE THREE WAYS IT IS UNREADABLE, each with its own `why`, because the person reading the line needs to
 * know which: `ps` could not be run; it exited non-zero (**checked before the bytes** — a broken `ps` can
 * print a perfectly good table); it printed no HEADER row; or it printed a header and no row that parses.
 * `-eo pid,ppid,etime,command` does print the header — `parseProcs` drops it, and it is the signature of a
 * real reading, which `-Ao pid=,ppid=` in `loom/proctree.ts` deliberately does not have (there the
 * equivalent is no row at all, and the argument is the same: pid 1 always exists).
 *
 * NOT A RETRY, and not a bigger budget: a `ps` that exits 1 or prints garbage is not slow, it is wrong
 * (`loom/library/a-raised-timeout-is-a-postponed-failure`), so `main` says the machine could not be read
 * and claims no sweep instead of asking twice.
 */
export async function orphanRows(): Promise<OrphanRows> {
  let code: number, text: string;
  try {
    const out = await new Deno.Command("ps", {
      args: ["-eo", "pid,ppid,etime,command"],
      stdin: "null",
    }).output();
    code = out.code;
    text = new TextDecoder().decode(out.stdout);
  } catch (e) {
    return { read: "unreadable", why: "ps could not be run (" + String(e).slice(0, 120) + ")" };
  }
  if (code !== 0) return { read: "unreadable", why: "ps exited " + code };
  const header = text.split("\n")[0] ?? "";
  if (!/^\s*PID\s+PPID\b/.test(header)) {
    return { read: "unreadable", why: "ps printed no header row (PID PPID ELAPSED COMMAND)" };
  }
  if (parseProcs(text).length === 0) {
    return { read: "unreadable", why: "ps printed a header and no process line that parses" };
  }
  return { read: "rows", rows: suspects(parseProcs(text)) };
}

/**
 * Kill `pid` AND every process under it, deepest first — and RETURN how that tree was read.
 *
 * THE WALK IS BEFORE THE KILL, for the reason `loom/proctree.ts` gives: children of a dead parent are
 * already reparented to init and no walk finds them afterwards. Nothing this tool matches is likely to have
 * children — a bare `sleep` has none — but `while :` does, and a sweep that killed the shell and left its
 * loop is the defect this whole file is about, one level in.
 *
 * **A WALK THAT COULD NOT READ IS NOT A WALK THAT FOUND NOTHING.** `walkDescendants` answers `unreadable`
 * rather than `[]`, so `sweep` can print "THE ROOT ALONE" instead of counting that as one clean kill — the
 * old shape counted exactly that as success (card t20261109-232317-f26b).
 */
export async function killTree(pid: number): Promise<ReapOutcome> {
  const walk = await walkDescendants(pid);
  const doomed = walk.read === "walked" ? walk.pids : [];
  killAll(doomed);
  try {
    Deno.kill(pid, "SIGKILL");
  } catch { /* already gone is the outcome we wanted */ }
  const until = Date.now() + 2000;
  const alive = (p: number) => {
    try {
      Deno.kill(p, 0);
      return true;
    } catch (e) {
      return e instanceof Deno.errors.PermissionDenied;
    }
  };
  const all = [...doomed, pid];
  while (all.some(alive) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 20));
  }
  return { root: pid, alive: all.filter(alive), walk };
}

/**
 * The half that KILLS, split from the half that READS so a test can drive it with rows it made up: an
 * orphan older than `MIN_AGE_S` cannot be manufactured on demand in a test, and `oldEnough` would drop
 * anything a test could really spawn. Prints its own lines and returns the two counts `main` reports.
 */
export async function sweep(rows: Proc[]): Promise<{ killed: number; alone: number }> {
  let killed = 0, alone = 0;
  for (const r of oldEnough(rows)) {
    const out = await killTree(r.pid);
    if (out.walk.read === "unreadable") {
      alone++;
      console.log(
        "  " + r.pid + ": THE ROOT ALONE — could not enumerate its tree (" + out.walk.why + ")",
      );
    }
    if (out.alive.length === 0) killed++;
    else console.log("  could not kill " + out.alive.join(","));
  }
  return { killed, alone };
}

/** The command. Exported so a test can drive it without `Deno.exit`; the CLI is the last line of the file. */
export async function main(args: string[]): Promise<number> {
  const kill = args.includes("--kill");
  const reading = await orphanRows();
  if (reading.read === "unreadable") {
    // NOTHING is claimed here: no count, no "none", no "clean". A sweep that could not read the machine
    // swept nothing, and saying otherwise is the very defect this line exists for.
    console.log(
      "orphans: COULD NOT READ THE MACHINE — " + reading.why +
        ". Nothing was swept, and this is NOT a " +
        "clean machine: it is an unread one.",
    );
    return 1;
  }
  const all = reading.rows;
  if (all.length === 0) {
    console.log(
      "orphans: none - no dev server, bundler service or parentless sleep outlived its parent",
    );
    return 0;
  }
  console.log(
    "orphans: " + all.length + " process(es) whose parent is gone" +
      (kill
        ? ""
        : " - run with --kill to take the ones older than " + MIN_AGE_S / 60 + " min away"),
  );
  for (const r of all) {
    const mark = r.age >= MIN_AGE_S ? "old " : "new ";
    console.log(
      "  " + mark + String(r.age).padStart(7) + "s  " + r.pid + "  " + r.command.slice(0, 90),
    );
  }
  if (!kill) return 0;
  const { killed, alone } = await sweep(all);
  console.log(
    "orphans: killed " + killed + " of " + all.length + " (the newer ones were left alone)" +
      (alone === 0 ? "" : " — and " + alone +
        " of them were killed ALONE, so this is NOT a clean sweep: what was under " +
        "them was never enumerated and is still out there"),
  );
  return alone === 0 ? 0 : 1;
}

if (import.meta.main) Deno.exitCode = await main(Deno.args);
