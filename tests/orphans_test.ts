/**
 * `deno task orphans` must name the leftovers NOBODY ELSE CAN SEE, and must never name somebody's own work.
 *
 * WHAT THIS FILE EXISTS FOR, measured 2026-11-09. The tool matched four builds by argv (workerd, esbuild's
 * service process, the wrangler CLI, a lane's `while :` spinner) and only ever a process with no parent, so a
 * machine holding **40** reparented `sleep`s reported "orphans: none". Those came from `reap(pid)` in
 * `tests/doctor_test.ts` killing a shell and leaving the `sleep` under it, and they were eventually killed by
 * hand. So the tool gained a class — a PLAIN `sleep` with no live parent — and the two things a class like
 * that can get wrong are asserted here: it misses the real thing, or it takes somebody's.
 *
 * THE ASSERTIONS ARE ON PID IDENTITY, not on counts. A machine-wide count of `sleep <n>` passes by accident
 * here — the suite's own orphans were exactly that — and a `ps` grep matches the grep.
 *
 * THE FIXTURES ARE `ps` OUTPUT AND THE SPAWNS ARE REAL, for the reason `tests/spawned.ts` gives about scans:
 * a synthetic row cannot prove the detector reads real `ps`, and a real spawn cannot produce the shapes that
 * must NOT match (a person's foreground sleep, a shell whose command line holds one) safely.
 */
import { assert, assertEquals } from "@std/assert";
import { descendants } from "../loom/proctree.ts";
import {
  killTree,
  matchesCommand,
  MIN_AGE_S,
  oldEnough,
  orphanRows,
  parseProcs,
  type Proc,
  suspects,
} from "../tools/orphans.ts";
import { pidAlive, reapTree, unusedSleepSeconds, withSpawned } from "./spawned.ts";
import { until } from "./poll.ts";

/** This machine's `ps`, all of it — the real input the tool reads, not a fixture. */
async function psRows(): Promise<Proc[]> {
  const out = await new Deno.Command("ps", {
    args: ["-eo", "pid,ppid,etime,command"],
    stdin: "null",
  }).output();
  return parseProcs(new TextDecoder().decode(out.stdout));
}

/**
 * A BARE `sleep` WITH NO PARENT LEFT — the shape the 40 were.
 *
 * `sleep <n> & echo $!` is two commands, so the shell FORKS the sleep instead of execing it, and the shell
 * exits at once; the inner redirect is what keeps `output()` from waiting for the sleep instead of the shell
 * (the trap `tests/spawned.ts` records: a backgrounded child inherits the pipe).
 */
async function orphanSleep(secs: number): Promise<number> {
  const out = await new Deno.Command("sh", {
    args: ["-c", "sleep " + secs + " >/dev/null 2>&1 & echo $!"],
    stdout: "piped",
    stderr: "null",
  })
    .output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  return pid;
}

/**
 * The suspects, or a FAILURE naming why the machine could not be read.
 *
 * `orphanRows` answers `{ read: "unreadable" }` rather than `[]` now (card t20261109-232317-f26b), and a
 * test that read that as "no suspects" would go green on a machine nobody looked at — which is the defect
 * one file over, in the tool's own sweep.
 */
async function suspectRows(): Promise<Proc[]> {
  const reading = await orphanRows();
  if (reading.read === "unreadable") {
    throw new Error("orphans could not read this machine: " + reading.why);
  }
  return reading.rows;
}

Deno.test("a bare sleep whose parent is gone is NAMED, and is too young to be TAKEN", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  let pid = 0;
  try {
    pid = await orphanSleep(secs);
    // Reparenting is the OS's to do, and the tool has to see it before any verdict means anything.
    await until(
      "the sleep to be reparented to init",
      async () => (await suspectRows()).some((r) => r.pid === pid),
      () => "pid " + pid + " is not in the suspect list yet",
      20_000,
    );
    const rows = await suspectRows();
    const row = rows.find((r) => r.pid === pid);
    assert(row, "a parentless sleep must be a suspect: " + JSON.stringify(rows.slice(0, 8)));
    // THE ARGV ENDS IN THE SLEEP — the report prints what it matched, so a row that matched something else
    // would be visible as a wrong command rather than a wrong count. Its head is the host's: `sleep`, or
    // the multi-call coreutils that a shebang `sleep` runs as.
    assert(
      ["sleep " + secs, "/usr/bin/coreutils --coreutils-prog-shebang=sleep /usr/bin/sleep " + secs]
        .includes(row.command),
      "the matched row is the sleep itself, not a shell around it: " + row.command,
    );
    // THE RULE THAT KEEPS A BUILD RUNNING RIGHT NOW: it is listed, and --kill may not take it.
    assertEquals(
      oldEnough(rows).some((r) => r.pid === pid),
      false,
      "a fresh sleep must never be taken",
    );
    assert(
      MIN_AGE_S === 600,
      "the age floor is ten minutes, and it is the tool's whole safety margin",
    );
  } finally {
    await reapTree(pid);
  }
});

/**
 * REAL `ps` LINES, one per shape that must NOT become a suspect, and the leak that must.
 *
 * Every one of them is a shape that EXISTS on a working machine — somebody's Slack, somebody's foreground
 * sleep, a shell whose command line merely holds the word, a `grep` looking for one, a name that begins with
 * "sleep" — and the leak: `sleep 3671`, orphaned, which is what forty of them looked like.
 */
const FIXTURE = [
  "  PID  PPID ELAPSED  COMMAND",
  "  101     1 03-06:00 /Applications/Slack.app/Contents/MacOS/Slack",
  "  102  4242   00:12 sleep 3600", // a person's foreground sleep: its shell is ALIVE and waiting
  "  103     1   00:00 /bin/sh -c sleep 3671; :", // a shell — the command line holds a sleep, it is not one
  "  104     1   00:00 grep sleep 3671", // the grep a person would run to find them
  "  105     1   00:00 sleep 3671 1", // macOS \`sleep\` rejects a second argument: not this shape
  "  106     1   00:00 sleepy 3671", // a name that begins with "sleep"
  "  107     1   00:30 sleep 3671", // THE LEAK — and young, so the report names it and the kill leaves it
  "  108     1   41:49 sleep 39689", // THE LEAK, old: this is what --kill takes
  "  109  9038   02:26 zsh -l", // somebody's shell
  "  110     1   05:00 /usr/bin/coreutils --coreutils-prog-shebang=sleep /usr/bin/sleep 3671", // THE LEAK where `sleep` is a multi-call coreutils script
  "  111     1   00:00 /usr/bin/coreutils --coreutils-prog-shebang=timeout /usr/bin/timeout 3671", // another program of it
  "  112     1   00:00 /usr/bin/coreutils --coreutils-prog-shebang=sleep /usr/bin/sleep 3671 1", // its second argument
].join("\n");

Deno.test("the classes name the leak and NOTHING a person started", () => {
  const rows = parseProcs(FIXTURE);
  assertEquals(rows.length, 12, "the fixture must parse — one row per process");
  assertEquals(
    suspects(rows).map((r) => r.pid),
    [108, 110, 107],
    "only the parentless sleeps are suspects, oldest first",
  );
  assertEquals(
    oldEnough(suspects(rows)).map((r) => r.pid),
    [108],
    "at ten minutes the old one is taken and the half-minute-old one is not",
  );
  // THE TWO HALVES OF THE SAFETY ARGUMENT, said separately so a failure names which one broke.
  assertEquals(
    rows.filter((r) => r.ppid > 1).map((r) => r.pid),
    [102, 109],
    "a live parent is what makes 102 not a candidate, and it is a shape that DOES match the argv",
  );
  assertEquals(
    matchesCommand("sleep 3600"),
    true,
    "102 matches the class by argv, and only time saves it",
  );
  assertEquals(
    rows.filter((r) => !matchesCommand(r.command)).map((r) => r.pid),
    [101, 103, 104, 105, 106, 109, 111, 112],
    "somebody's app, a shell holding the word, a grep, a second argument, a longer name, somebody's " +
      "interactive shell, and another multi-call program or a second argument to it are not rows",
  );
});

/**
 * THE SAME CLAIM AGAINST A REAL PROCESS the suite itself is waiting on: `sh -c 'sleep N; :'` is what
 * `killTree` and `reapTree` hold, and its `sleep` is ALIVE with a live parent for as long as the shell is.
 *
 * This is the half a fixture cannot prove: the row is read out of the real `ps`, so "it is not a suspect"
 * cannot be an artefact of my parser.
 */
Deno.test("a real sleep with a live parent is not a suspect, though its argv matches", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000, 1, 2);
  const marker = "orphans-test-" + Math.random().toString(16).slice(2, 10);
  await withSpawned(
    "sh",
    { args: ["-c", "sleep " + secs + "; : # " + marker], stdout: "null", stderr: "null" },
    async (child) => {
      let kid = 0;
      await until(
        "the shell to fork its sleep",
        async () => {
          const tree = await descendants(child.pid);
          kid = tree[0] ?? 0;
          return kid > 0;
        },
        () => "no descendants of pid " + child.pid,
        20_000,
      );
      const row = (await psRows()).find((r) => r.pid === kid);
      assert(row, "the sleep must be in the real ps: pid " + kid);
      assertEquals(
        matchesCommand(row.command),
        true,
        "its argv IS the class: " + row.command,
      );
      assert(row.ppid > 1, "a live parent: " + row.command + " under ppid " + row.ppid);
      assertEquals(
        suspects([row]).length,
        0,
        "a sleep somebody is waiting on is never a suspect: " + JSON.stringify(row),
      );
    },
  );
});

/**
 * WHAT IT KILLS, IT KILLS AS A TREE — the same defect the tool was handed to sweep, one level in.
 *
 * `while :` is the class that HAS children (the lane's load generator was one), so a sweep that killed the
 * shell and left the loop is exactly the failure this file is about. The pids are captured BEFORE the kill
 * and each one is asked about by identity afterwards; a child that the loop spawns in the window is a new
 * pid and is not what this claim is about (it is a `sleep 1`, and it dies on its own).
 */
Deno.test("killTree takes the descendants of what it matched, deepest first", async () => {
  const marker = "orphans-tree-" + Math.random().toString(16).slice(2, 10);
  const script = "sh -c 'while :; do sleep 1; done # " + marker + "' >/dev/null 2>&1 & echo $!";
  const out = await new Deno.Command("sh", {
    args: ["-c", script],
    stdout: "piped",
    stderr: "null",
  })
    .output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  let tree: number[] = [];
  try {
    await until(
      "the spinner to be reparented AND to have forked a child",
      async () => {
        tree = await descendants(pid);
        return tree.length > 0 && (await psRows()).some((r) => r.pid === pid && r.ppid <= 1);
      },
      () => "the tree under pid " + pid + " was " + JSON.stringify(tree),
      20_000,
    );
    const out = await killTree(pid);
    assertEquals(out.walk.read, "walked", "killTree could not enumerate the spinner's tree");
    assertEquals(out.alive, [], "killTree left pids standing: " + out.alive.join(","));
    for (const p of [pid, ...tree]) {
      assertEquals(pidAlive(p), false, "pid " + p + " survived the sweep of pid " + pid);
    }
  } finally {
    await reapTree(pid);
  }
});
