/**
 * The command-group file (`loom/cmdgroups.ts`): the list the repl keeps of its bounded calls in flight, the
 * harness's read of it, the repl's own kill of it when its socket closes, and the doctor's sweep of a
 * recorded bounded shell's group. The end-to-end paths (`repl_stop` of a busy repl, a repl's own death
 * mid-call, a SIGKILLed harness) are in `process_group_test.ts`.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { GroupList, killListedGroups, readGroupFile } from "../loom/cmdgroups.ts";
import { recordSpawn, snapshot, sweepDeadRuns } from "../loom/doctor.ts";
import { groupAlive, killGroup, OWN_GROUP } from "../loom/proctree.ts";
import { pidAlive, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

const exists = (p: string) => {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
};

/** A group of our own whose leader is `sleep secs` itself — the group lives exactly as long as it does. */
function sleepGroup(secs: number): Deno.ChildProcess {
  return new Deno.Command("sleep", {
    args: [String(secs)],
    stdin: "null",
    stdout: "null",
    stderr: "null",
    ...OWN_GROUP,
  }).spawn();
}

async function end(child: Deno.ChildProcess): Promise<void> {
  try {
    Deno.kill(-child.pid, "SIGKILL");
  } catch { /* gone */ }
  await child.status;
}

/** A pid that is certainly dead: a process that has exited and been reaped. */
async function deadPid(): Promise<number> {
  const c = new Deno.Command("true", { stdin: "null", stdout: "null", stderr: "null" }).spawn();
  await c.status;
  return c.pid;
}

/** THE REPL'S SIDE: a line per call in flight, rewritten by rename (no temp file left), gone with the last. */
Deno.test("cmdgroups: the list is a file while a call is in flight, and nothing once none is", async () => {
  const dir = await scratchDir("loom-cmdgroups-list-");
  const file = join(dir, "groups-t");
  const list = new GroupList(file);
  list.add(101);
  list.add(102);
  list.add(103);
  assertEquals(readGroupFile(file), [101, 102, 103]);
  list.remove(101);
  assertEquals(readGroupFile(file), [102, 103]);
  assertEquals([...Deno.readDirSync(dir)].map((e) => e.name), ["groups-t"], "a temp file was left");
  list.remove(102);
  list.remove(103);
  assert(!exists(file), "the file outlived its last entry");
});

/** THE HARNESS'S SIDE: every listed group is SIGKILLed, and the file is deleted. */
Deno.test("cmdgroups: the harness kills every listed group, then deletes the file", async () => {
  const dir = await scratchDir("loom-cmdgroups-harness-");
  const file = join(dir, "groups-t");
  const child = sleepGroup(30);
  try {
    Deno.writeTextFileSync(file, child.pid + "\n");
    assertEquals(killListedGroups(file), [child.pid]);
    await child.status;
    assert(!groupAlive(child.pid), "the listed group survived");
    assert(!exists(file), "the harness left the file behind");
  } finally {
    await end(child);
  }
});

/** THE SOCKET-CLOSE SIDE: the repl kills its own list (a SIGKILLed harness never reads the file). */
Deno.test("cmdgroups: killAll kills every listed group and drops the file", async () => {
  const dir = await scratchDir("loom-cmdgroups-killall-");
  const file = join(dir, "groups-t");
  const a = sleepGroup(30);
  const b = sleepGroup(30);
  try {
    const list = new GroupList(file);
    list.add(a.pid);
    list.add(b.pid);
    assertEquals(list.killAll().sort(), [a.pid, b.pid].sort());
    await Promise.all([a.status, b.status]);
    assert(!groupAlive(a.pid) && !groupAlive(b.pid), "a listed group survived killAll");
    assert(!exists(file), "killAll left the file behind");
    assertEquals(list.size, 0);
  } finally {
    await end(a);
    await end(b);
  }
});

/**
 * HARNESS AND REPL BOTH SIGKILLED, the bounded shell still running: nothing read the group file, but the
 * shell's spawn record is there, and the startup sweep that proves it by marker kills its GROUP too — which is
 * what reaches a job it backgrounded that is already reparented to init (no walk finds that one). The
 * shell is left an orphan in a group of its own by a short-lived parent, the shape a dead repl leaves.
 */
Deno.test("cmdgroups: the startup sweep kills a recorded bounded shell's whole group", async () => {
  const dir = await scratchDir("loom-cmdgroups-doctor-");
  const state = join(dir, "state");
  await Deno.mkdir(state);
  const secs = await unusedSleepSeconds(48_000, 2_000);
  const marker = "loom-cmdgroups-doctor-" + crypto.randomUUID().slice(0, 8);
  const shellPid = join(dir, "shell.pid");
  const jobPid = join(dir, "job.pid");
  // The job is backgrounded from a subshell that exits at once, so it is reparented to init while its group
  // (the shell's) lives on; the shell waits, carrying the marker.
  const cmd = "(sleep " + secs + " >/dev/null 2>&1 & echo $! > '" + jobPid + "'); sleep " +
    (secs + 1) +
    "; : # " + marker;
  const js = 'const c = new Deno.Command("sh", { args: ["-c", ' + JSON.stringify(cmd) +
    '], detached: true, stdin: "null", stdout: "null", stderr: "null" }).spawn(); ' +
    "Deno.writeTextFileSync(" + JSON.stringify(shellPid) + ", String(c.pid)); Deno.exit(0);";
  await new Deno.Command(Deno.execPath(), {
    args: ["eval", js],
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).output();
  const shell = Number(Deno.readTextFileSync(shellPid).trim());
  let job = 0;
  try {
    await until(
      "the job to be reparented and the shell orphaned",
      async () => {
        job = Number((await Deno.readTextFile(jobPid).catch(() => "")).trim());
        if (!(job > 0)) return false;
        const procs = await snapshot();
        const j = procs.find((p) => p.pid === job);
        const s = procs.find((p) => p.pid === shell);
        return j !== undefined && s !== undefined && !procs.some((p) =>
          p.pid === s.ppid && p.pid > 1
        ) &&
          j.ppid !== shell;
      },
      () => "shell " + shell + " / job " + job + " never took the orphaned shape",
      { timeoutMs: 10_000, everyMs: 50 },
    );
    assert(groupAlive(shell), "the shell does not lead its own group, so this proves nothing");
    recordSpawn(shell, { workdir: dir, marker, owner: await deadPid(), dir: state });
    const swept = await sweepDeadRuns(dir, { dir: state, protect: [] });
    assert(
      swept.killed.includes(shell),
      "the sweep did not claim the shell: " + swept.lines.join("\n"),
    );
    await until(
      "the reparented job to die with its group",
      () => !pidAlive(job) && !groupAlive(shell),
      () => "job " + job + " outlived the sweep of its shell's group",
      { timeoutMs: 2_000, everyMs: 20 },
    );
  } finally {
    killGroup(shell, "SIGKILL");
  }
});

removeScratchAtEnd();
