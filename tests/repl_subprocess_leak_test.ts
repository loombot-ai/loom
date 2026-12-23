import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Repl } from "../loom/repl/repl.ts";
// `spawnsDir` is imported from `doctor.ts` on purpose: the record's code lives in `spawns.ts` now and the
// doctor RE-EXPORTS it, so this also holds the re-export that `tests/spawned.ts` depends on.
import { recordSpawn, snapshot, spawnsDir, sweepDeadRuns } from "../loom/doctor.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { reapTree, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { NEVER } from "./fixtures/never.ts";

/** Is this pid alive? `Deno.kill(pid, "SIGCONT")` throws NotFound when it is not. */
function alive(pid: number): boolean {
  try {
    Deno.kill(pid, "SIGCONT");
    return true;
  } catch {
    return false;
  }
}

/**
 * A subprocess started by repl code must not outlive the repl.
 *
 * MEASURED before the fix, by pid identity rather than by count: a repl ran `sh("sleep 3671")` without
 * awaiting it, the session was quit through the real path, and the sleep was still there afterwards —
 * pid 16708 alive before and after, reparented to `ppid 1`, `etime 00:53` with loom gone. `Proc.kill()`
 * SIGKILLed the repl's `deno` child and reaped it, and nothing walked that child's descendants;
 * `ShellWorker.dispose()` had that walk for exactly this reason and the repl path had no equivalent.
 *
 * Asserted on the PID the probe reports, not on a count of survivors: a count passes by accident on a
 * quiet machine, and this suite runs in parallel with other tests that spawn things.
 *
 * `sh -c` matters. The pid returned is the SHELL, and `sleep` is its child, so this exercises the walk
 * rather than a single direct kill — which is the whole difference between the two code paths.
 */
Deno.test("a subprocess started by repl code dies with the repl", async () => {
  const dir = await scratchDir("loom-replkill-");
  const repl = new Repl({
    name: "leaky",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
  let pid = 0;
  try {
    // NOT awaited inside the repl: that is the shape that leaked. The exec returns while `sleep` runs on.
    const outcome = await repl.run(
      'const c = new Deno.Command("sh", { args: ["-c", "sleep 3671"] }).spawn(); return String(c.pid);',
      "e1",
      { waitMs: 5000, wake: NEVER },
    );
    assert(outcome.finished, "the probe exec must finish: " + JSON.stringify(outcome));
    const blocks = outcome.value as Array<{ type: string; text?: string }> | undefined;
    const text = blocks?.map((b) => b.text ?? "").join("") ?? "";
    pid = Number(text.trim());
    assert(
      Number.isInteger(pid) && pid > 0,
      "the probe must report its pid, got " + JSON.stringify(outcome.value),
    );
    assert(alive(pid), "the probe must be running before the repl is closed");
  } finally {
    await repl.close();
  }
  // The kill is a signal, so allow the OS a moment to reap before asserting.
  for (let i = 0; i < 40 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  const survived = alive(pid);
  // Never leave the probe behind, even when the assertion below is about to fail.
  if (survived) {
    try {
      Deno.kill(pid, "SIGKILL");
    } catch { /* best effort */ }
  }
  assertEquals(
    survived,
    false,
    "pid " + pid + " survived the repl close — the subprocess tree leaked",
  );
});

// ---------------------------------------------------------------------------------------------------
// THE RECORD — the net for the paths that run NO code at all
// ---------------------------------------------------------------------------------------------------

/**
 * An orphan with NO PATH in argv, in the shape `doctor_test.ts` measured: `sh -c 'A; :'` and not `sh -c 'A'`,
 * because a shell given ONE simple command EXECs it and what `ps` then shows is that command alone. The
 * outer shell exits at once, so the inner one is reparented to init — a REAL orphan, `ppid 1`.
 */
async function pathFreeOrphan(command: string): Promise<number> {
  // `>/dev/null` on the inner process: a backgrounded grandchild inherits the pipe, so `output()` would
  // wait for the SLEEP instead of the shell (the trap `tests/spawned.ts` documents).
  const script = "sh -c '" + command + "' >/dev/null 2>&1 & echo $!";
  const out = await new Deno.Command("sh", {
    args: ["-c", script],
    stdout: "piped",
    stderr: "null",
  }).output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  // The reparenting is the OS to do, and `ps` has to see it before any verdict means anything.
  for (let i = 0; i < 40; i++) {
    const p = (await snapshot()).find((x) => x.pid === pid);
    if (p && p.ppid <= 1) return pid;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pid;
}

// Never leave a probe behind, however the test ends — the TREE, not the process: `pathFreeOrphan` holds a
// shell whose child is the `sleep`, so a root-only kill reparents that sleep to init (`reapTree` in
// `tests/spawned.ts` records the 40 that accumulated here).

/**
 * A command the repl `sh` spawns is RECORDED, so a sweep in a LATER process can prove it was ours.
 *
 * THE BUG THIS ASSERTS AGAINST, measured 2026-09-30: `deno run -A --inspect=127.0.0.1:9334 .probe_hang.ts`
 * ran for ten hours at 97.9% CPU under `ppid 1`. Its owner had died and nothing reclaimed it, and both
 * ways the doctor proves ownership missed: the command carried a RELATIVE name and the file it named had
 * been deleted, so there was no path in argv and no source on disk. The pidfile is the third way to prove
 * it — and until this fix the repl `sh` never wrote one.
 *
 * NO HOME IS MOVED HERE, and it cannot be: `tests/env_isolation_test.ts` fails any test that sets the
 * process HOME, because `--parallel` runs every test file in one process with one environment. So this
 * asserts on the REAL spawns directory, which is also what the writer uses in production — and the file
 * is named after the WRITER (`repl.pid`, the repl child), which is what makes it unambiguous. The test
 * removes what it wrote, and its workdir is a temp dir nobody will ever start loom in.
 */
Deno.test("a command the repls sh spawns is recorded, with a marker and a live pid", async () => {
  const dir = spawnsDir();
  // No `~` on this machine means no record can land anywhere: `recordSpawn` is a no-op by design
  // (`home.ts` — "no HOME means no ~"), so there is nothing here to assert about a file with no directory
  // to live in.
  if (dir === undefined) return;
  const workdir = await scratchDir("loom-spawnrec-");
  // A DURATION NOTHING ON THIS MACHINE IS SLEEPING FOR (`tests/spawned.ts` `unusedSleepSeconds`, the check the
  // two sibling files already use): this marker goes into a MACHINE-WIDE scan, and `sleep` takes no second
  // argument on macOS, so the seconds are the only place an identity can go — while
  // `tests/rollout_batch_shell_test.ts` asserts ZERO machine-wide matches for its own `sleep <n>`. A draw with
  // no check is a marker another file's test can see, and one a later sweep cannot tell from an orphan.
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const marker = "sleep " + secs;
  const repl = new Repl({
    name: "recorded",
    workdir,
    logDir: workdir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
  });
  const owner = repl.pid;
  const file = join(dir, owner + ".pids");
  try {
    // NOT awaited inside the repl: that is the shape that leaked, and a record is only worth anything
    // while its pid is still RUNNING — a record for a pid that is gone is what the writer prunes.
    const outcome = await repl.run(
      'sh("' + marker + '"); return "started";',
      "e1",
      { waitMs: 5000, wake: NEVER },
    );
    assert(outcome.finished, "the probe exec must finish: " + JSON.stringify(outcome));
    const text = await Deno.readTextFile(file).catch(() => "");
    assert(
      text !== "",
      "the child wrote no record at " + file +
        " — the spawn was not recorded, or the child was not granted write access to it",
    );
    assertEquals(
      text.split("\n").find((l) => l.startsWith("owner ")),
      "owner " + owner + " " + workdir,
      "the header is what the sweep matches this workdir against, so it must name it",
    );
    const line = text.split("\n").find((l) => l.startsWith("pid "));
    assert(line !== undefined, "the record has no pid line: " + JSON.stringify(text));
    const pid = Number(line.slice(4).split(" ")[0]);
    assert(Number.isInteger(pid) && pid > 0, "no pid on the record: " + line);
    assert(
      line.includes(marker),
      "the marker must name the command, or a REUSED pid would look like the recorded one: " + line,
    );
    assert(
      alive(pid),
      "pid " + pid + " is recorded and must still be running, or nothing can sweep it",
    );
    const seen = (await snapshot()).find((p) => p.pid === pid);
    assert(seen !== undefined, "the recorded pid is not a process any more");
    assert(
      seen.command.includes(marker),
      "the marker must be a substring of what `ps` shows, which is what the sweep compares it with: " +
        seen.command,
    );
  } finally {
    await repl.close();
    // The record of a pid that is now gone is exactly what a later sweep prunes; removing it here leaves
    // the real state directory as this test found it.
    await Deno.remove(file).catch(() => {});
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

/**
 * THE INCIDENT'S SHAPE, end to end: a process whose argv carries NO PATH, recorded by a run that is already
 * OVER, is reclaimed by the sweep that runs at the next loom start. This is the assertion that would have
 * caught the ten-hour `.probe_hang.ts` — nothing else in the snapshot could prove that process was ours.
 *
 * TWO IDENTICAL ORPHANS, one recorded. The unrecorded twin is the CONTROL and it must SURVIVE: ownership is
 * a marker or nothing, so a sweep that took both would be killing by shape.
 */
Deno.test("sweepDeadRuns reclaims a recorded spawn that argv cannot prove", async () => {
  // A workdir that never existed and never will: existence proves nothing, and the record names this path.
  const workdir = "/tmp/loom-spawnsweep-wd-" + Math.random().toString(16).slice(2, 10);
  const stateDir = await scratchDir("loom-spawnsweep-state-");
  // CHECKED, for the reason the record test above gives: `sleep N` is what a MACHINE-WIDE scan matches.
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const command = "sleep " + secs + "; :";
  let recorded = 0, control = 0;
  try {
    // The owner is provably gone: spawned, awaited, reaped — a record is what a run leaves BEHIND it, and
    // a record whose owner is still alive is never acted on (that is the live-run guard, left intact).
    const corpse = new Deno.Command("sh", { args: ["-c", "exit 0"] }).spawn();
    await corpse.status;
    recorded = await pathFreeOrphan(command);
    control = await pathFreeOrphan(command);
    for (const pid of [recorded, control]) {
      const seen = (await snapshot()).find((x) => x.pid === pid);
      assert(seen !== undefined && seen.ppid <= 1, "pid " + pid + " must be a real orphan by now");
      assert(
        !seen.command.includes(workdir),
        "the whole point is that argv names no path: " + seen.command,
      );
    }
    recordSpawn(recorded, { workdir, marker: command, owner: corpse.pid, dir: stateDir });
    const out = await sweepDeadRuns(workdir, { dir: stateDir, protect: [] });
    assert(
      out.killed.includes(recorded),
      "a recorded pid whose own command proves nothing must be swept: " + JSON.stringify(out),
    );
    assert(
      out.lines.some((l) => l.includes("recorded by run")),
      "and the line it prints must say the RECORD is what proved it: " + JSON.stringify(out.lines),
    );
    assertEquals(
      out.killed.includes(control),
      false,
      "the unrecorded twin has no proof, so it must survive: " + JSON.stringify(out),
    );
    for (let i = 0; i < 40 && alive(recorded); i++) await new Promise((r) => setTimeout(r, 50));
    assertEquals(alive(recorded), false, "pid " + recorded + " survived the sweep");
    assertEquals(alive(control), true, "pid " + control + " was swept and should not have been");
  } finally {
    await reapTree(recorded);
    await reapTree(control);
    await Deno.remove(stateDir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
