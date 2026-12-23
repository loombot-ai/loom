/**
 * loom's own children are killed by PROCESS GROUP, and a teardown takes NO `ps` (`loom/proctree.ts`).
 *
 * WHAT IS CLAIMED, path by path — `repl_stop`, `stopWorker`, closing an MCP server, and a quit's whole
 * cascade (an agent, its repl, a shell worker under it):
 *
 *   - a backgrounded `sleep` and a LISTENING SERVER started under the thing torn down are alive just before
 *     the teardown and gone just after, by pid identity (`Deno.kill(pid, 0)`), and
 *   - the teardown ran `ps` ZERO times. Proved with a `ps` on `PATH` that records every call, in a child
 *     process (`fixtures/group_teardown.ts`), and a positive control that a walk DOES reach it.
 *
 * THE CASE THE WALK ITSELF MISSED, measured 2026-12-18 by running this file's fixture against the walk it
 * replaces: repl code that runs `await sh("sleep N >/dev/null 2>&1 & ...")` returns as soon as `sh -c` exits,
 * so the background job is REPARENTED to init before any teardown starts. The walk found nothing under the
 * repl and `repl_stop` and a quit both left the sleep and the server running (`after: true` for both). It is
 * still in the repl's group, so the group kill takes it.
 *
 * AND THE CASE THE GROUP MISSES, pinned so nobody believes otherwise: a descendant that leaves the group
 * (`setsid`, here a `detached` spawn — the shape of a nested loom) survives the teardown, and is then an
 * orphan carrying its marker, which `loom --doctor`'s `classify` names as OURS. The teardown deliberately
 * does not walk for it (`loom/proctree.ts` says why).
 *
 * A PLAIN `sh()` STAYS IN THE REPL'S GROUP; A BOUNDED ONE (`killAfterSec`) LEADS ITS OWN while it is in flight,
 * and owns its tree: the deadline, the call's end, the repl's death (from the group file,
 * `loom/cmdgroups.ts`) and a SIGKILLed harness (the repl kills its list when its socket closes) each take
 * all of it.
 *
 * AND THE STALE HANDLE: a leader that exits ON ITS OWN has its group swept right then, while what it left
 * running still reserves the group id, and a later teardown sends nothing to that id — after the last
 * member is gone the id can be reused by an unrelated group leader (`OwnedGroup` in `loom/proctree.ts`).
 */
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { classify, snapshot } from "../loom/doctor.ts";
import { killGroup } from "../loom/proctree.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { pidAlive, reapTree, unusedSleepSeconds } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { until } from "./poll.ts";

const FIXTURE = fromFileUrl(new URL("./fixtures/group_teardown.ts", import.meta.url));
const HARNESS_FIXTURE = fromFileUrl(new URL("./fixtures/harness_sigkill.ts", import.meta.url));

/** A `ps` that appends its argv to `$PS_LOG`, then is the real one. */
async function recordingPs(dir: string): Promise<{ bin: string; log: string }> {
  const bin = join(dir, "bin");
  await Deno.mkdir(bin, { recursive: true });
  const real = ["/bin/ps", "/usr/bin/ps"].find((p) => {
    try {
      return Deno.statSync(p).isFile;
    } catch {
      return false;
    }
  }) ?? "ps";
  await Deno.writeTextFile(
    join(bin, "ps"),
    '#!/bin/sh\necho "$@" >> "$PS_LOG"\nexec ' + real + ' "$@"\n',
  );
  await Deno.chmod(join(bin, "ps"), 0o755);
  return { bin, log: join(dir, "ps.log") };
}

interface Outcome {
  pids: Record<string, number>;
  before: Record<string, boolean>;
  after: Record<string, boolean>;
  ms: number;
}

async function runPath(mode: string): Promise<{ out: Outcome; psCalls: string[] }> {
  const dir = await scratchDir("loom-pgroup-" + mode + "-");
  const work = join(dir, "work");
  await Deno.mkdir(work, { recursive: true });
  const ps = await recordingPs(dir);
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", FIXTURE, mode, work, String(secs)],
    env: { PATH: ps.bin + ":" + (Deno.env.get("PATH") ?? ""), PS_LOG: ps.log },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(r.stdout).trim();
  const line = text.split("\n").pop() ?? "";
  let out: Outcome;
  try {
    out = JSON.parse(line);
  } catch {
    throw new Error(
      mode + ": the fixture printed no outcome (exit " + r.code + "):\n" + text + "\n" +
        new TextDecoder().decode(r.stderr).slice(-2000),
    );
  }
  const psCalls = (await Deno.readTextFile(ps.log).catch(() => "")).split("\n").filter(Boolean);
  return { out, psCalls };
}

/** A repl with no bridge behind it — it gets a channel server of its own, which is all these need. */
function newRepl(dir: string): Repl {
  return new Repl({
    name: "default",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: () => {},
  });
}

/** One column of `ps` for one pid, or "" once it is gone. The TEST asks; nothing under test does. */
async function psField(pid: number, field: string): Promise<string> {
  const out = await new Deno.Command("ps", { args: ["-o", field + "=", "-p", String(pid)] })
    .output();
  return new TextDecoder().decode(out.stdout).trim();
}

/** The text an exec returned. */
function valueText(out: { value?: unknown }): string {
  const blocks = out.value as Array<{ type: string; text?: string }> | undefined;
  return blocks?.map((b) => b.text ?? "").join("") ?? "";
}

/** Never leave a survivor, even when the assertion that found it is about to fail. */
async function reapAll(pids: Record<string, number>): Promise<void> {
  for (const pid of Object.values(pids)) if (pidAlive(pid)) await reapTree(pid);
}

Deno.test("process group: the recording ps is the one a walk reaches (positive control)", async () => {
  const { psCalls } = await runPath("control");
  assert(
    psCalls.length > 0,
    "a descendants() walk ran no recorded ps: the PATH shim is not in effect",
  );
});

for (
  const [mode, what] of [
    ["repl_stop", "repl_stop (Repl.close)"],
    ["stop_worker", "stopWorker (ShellWorker.stop)"],
    ["mcp_close", "closing an MCP server (McpConnection.close)"],
    ["quit", "a quit's cascade (Rollout.close over an agent, its repl and a shell worker)"],
  ] as const
) {
  Deno.test(
    "process group: " + what + " kills a backgrounded sleep and a server, with NO ps",
    async () => {
      const { out, psCalls } = await runPath(mode);
      try {
        const names = Object.keys(out.pids);
        assertEquals(
          names.length,
          mode === "quit" ? 4 : 2,
          "the children did not all start: " + JSON.stringify(out),
        );
        for (const n of names) {
          assert(out.before[n], n + " was not alive before the teardown: " + JSON.stringify(out));
        }
        for (const n of names) {
          assertEquals(
            out.after[n],
            false,
            n + " (pid " + out.pids[n] + ") survived " + what + ": " + JSON.stringify(out),
          );
        }
        assertEquals(
          psCalls,
          [],
          what + " ran ps — something on the teardown path still walks a tree",
        );
      } finally {
        await reapAll(out.pids);
      }
    },
  );
}

for (const via of ["shell worker", "repl sh()"] as const) {
  Deno.test(
    "process group: a descendant that LEAVES the group survives the teardown (" + via +
      "), and the doctor claims it",
    async () => {
      const dir = await scratchDir("loom-pgroup-escape-");
      // A run folder in argv is the doctor's marker (`loom/doctor.ts`); one that never existed, for the reason
      // `tests/doctor_test.ts`'s `fakeRun` gives.
      const run = "/tmp/loom-doctor-box-" + Math.random().toString(16).slice(2, 10) + "/loom-run-" +
        Math.random().toString(16).slice(2, 18);
      const secs = await unusedSleepSeconds(37_000, 9_000);
      const pidFile = join(dir, "escapee.pid");
      // A deno that spawns its child DETACHED — a group of its own, as a nested loom does with its repls — and
      // stays alive under the shell, which is the one escape shape a walk would have seen.
      const js = 'const c = new Deno.Command("sh", { args: ["-c", "sleep ' + secs + "; : # " + run +
        '/escape"], detached: true, stdin: "null", stdout: "null", stderr: "null" }).spawn(); ' +
        "Deno.writeTextFileSync(" + JSON.stringify(pidFile) + ", String(c.pid)); await c.status;";
      await Deno.mkdir(join(dir, "log"), { recursive: true });
      const cmd = "'" + Deno.execPath() + "' eval '" + js + "' >/dev/null 2>&1 & wait";
      // The same escape from the two places a command runs: a shell worker's group, and a BOUNDED `sh()`'s
      // group of its own inside a repl (UNAWAITED, so the call is still in flight at the teardown).
      let stop: () => Promise<void>;
      if (via === "shell worker") {
        const w = new ShellWorker({
          id: "w-1",
          name: "escape",
          workdir: dir,
          token: "t",
          logDir: join(dir, "log"),
          cmd,
        });
        w.start();
        stop = () => w.stop();
      } else {
        const repl = newRepl(dir);
        const out = await repl.run(
          "sh(" + JSON.stringify(cmd) + ", { killAfterSec: 600 }); return 'up';",
          "e1",
          {
            waitMs: 15_000,
            wake: new Promise(() => {}),
          },
        );
        assert(out.finished, "the exec did not finish: " + JSON.stringify(out));
        stop = () => repl.close();
      }
      let escapee = 0;
      try {
        await until(
          "the escapee to record its pid",
          async () => {
            escapee = Number((await Deno.readTextFile(pidFile).catch(() => "")).trim());
            return escapee > 0 && pidAlive(escapee);
          },
          () => "no live pid in " + pidFile,
          { timeoutMs: 20_000, everyMs: 50 },
        );
        await stop();
        // THE LIMIT, asserted: the group kill did not reach it.
        assert(
          pidAlive(escapee),
          "the escapee died with the group — then it never left it, and this test proves nothing",
        );
        // Its parent (the deno, in the group) is dead, so it is reparented: the shape the doctor judges.
        let found: ReturnType<typeof classify>[number] | undefined;
        await until(
          "the doctor to name the escapee as an orphan",
          async () => {
            const procs = await snapshot();
            const p = procs.find((x) => x.pid === escapee);
            if (!p || p.ppid > 1) return false;
            found = classify(procs, { roots: [dir], protect: [] }).find((f) =>
              f.proc.pid === escapee
            );
            return found !== undefined;
          },
          () => "pid " + escapee + " was never parentless and classified",
          { timeoutMs: 20_000, everyMs: 100 },
        );
        assertEquals(found!.verdict, "orphan", JSON.stringify(found));
        assertEquals(
          found!.ours,
          true,
          "the run folder in argv must make it OURS: " + JSON.stringify(found),
        );
      } finally {
        // It leads a group of its own (it was spawned detached), so one kill takes it AND its sleep — not a
        // walk, which missed the sleep under load and leaked it.
        if (escapee) killGroup(escapee, "SIGKILL");
        await stop().catch(() => {});
      }
    },
  );
}

// TWO WAYS TO DIE ON ITS OWN: `Deno.exit` and a SIGKILL. A plain `sh()` is in the repl's own group, so either
// way its job is swept with that group at the repl's exit (`OwnedGroup`), and nothing is sent to the id later.
for (
  const [how, death] of [
    ["Deno.exit", "Deno.exit(3)"],
    ["a SIGKILL", 'Deno.kill(Deno.pid, "SIGKILL")'],
  ] as const
) {
  Deno.test(
    "process group: a repl that dies on its own (" + how +
      ") has its commands swept THEN, and a later close sends no group kill",
    async () => {
      const dir = await scratchDir("loom-pgroup-reuse-");
      const secs = await unusedSleepSeconds(38_000, 9_000);
      const pidFile = join(dir, "member.pid");
      const repl = newRepl(dir);
      const realKill = Deno.kill;
      const sent: [number, Parameters<typeof Deno.kill>[1]][] = [];
      let member = 0;
      let leader = 0;
      try {
        // A member in the repl's group (a plain `sh()`'s job), then the repl EXITS ON ITS OWN a moment later —
        // nobody closes it. The Repl object lives on, as it does in a session until `repl_stop` or the quit, which can be hours.
        const out = await repl.run(
          "await sh(" +
            JSON.stringify("sleep " + secs + " >/dev/null 2>&1 & echo $! > '" + pidFile + "'") +
            "); setTimeout(() => " + death + ", 300); return 'up';",
          "e1",
          { waitMs: 15_000, wake: new Promise(() => {}) },
        );
        assert(out.finished, "the exec did not finish: " + JSON.stringify(out));
        leader = repl.pid;
        member = Number((await Deno.readTextFile(pidFile)).trim());
        assert(
          member > 0 && pidAlive(member),
          "the member is not running, so 'swept' would prove nothing",
        );
        // THE SWEEP, with no close issued: the repl's own exit is what takes the member.
        await until(
          "the repl to exit and its member to be swept",
          // `dead` too: the harness hears of the death only after its own sweep of the listed command
          // groups (`Proc` `#watch`), which belongs to the death, not to the LATER close watched below.
          () => repl.dead && !pidAlive(leader) && !pidAlive(member),
          () =>
            "dead: " + repl.dead + ", leader alive: " + pidAlive(leader) + ", member alive: " +
            pidAlive(member),
          { timeoutMs: 20_000, everyMs: 20 },
        );
        // THE LATER TEARDOWN, watched: every signal it sends is recorded, and none may be aimed at a group —
        // with the group empty its id is free, and a reused one is somebody else's.
        Deno.kill = (pid: number, sig?: Parameters<typeof Deno.kill>[1]) => {
          sent.push([pid, sig]);
          return realKill(pid, sig);
        };
        await repl.close();
      } finally {
        Deno.kill = realKill;
        if (member && pidAlive(member)) await reapTree(member);
        await repl.close().catch(() => {});
      }
      assertEquals(
        sent.filter(([pid]) => pid < 0),
        [],
        "a close after the repl's own exit sent a group kill (leader " + leader + ")",
      );
    },
  );
}

/**
 * THE CASE THE WALK MISSED, for `killAfterSec`: a job the command backgrounded and whose parent then EXITED
 * is `ppid 1` before the deadline, so the walk (collect the tree, then kill) never saw it and it outlived
 * the deadline in the repl's group — measured on main: alive past the deadline, killed only at the later
 * `repl_stop`. The command now leads a group of its own, and the deadline is one `kill(-pgid)` that takes it.
 * Asserted BEFORE the repl is closed, and with the repl still running, so neither teardown can be the
 * reason it died.
 */
Deno.test("process group: killAfterSec takes a job ALREADY reparented to init, and leaves the repl running", async () => {
  const dir = await scratchDir("loom-pgroup-deadline-");
  const secs = await unusedSleepSeconds(39_000, 9_000);
  const pidFile = join(dir, "orphan.pid");
  const ppidFile = join(dir, "orphan.ppid");
  // The subshell forks the sleep and exits at once, so the sleep is reparented while the outer shell is
  // still waiting out the deadline; its ppid is recorded from inside, before the kill.
  const cmd = "( sleep " + secs + " >/dev/null 2>&1 & echo $! > '" + pidFile + "' ); sleep 0.3; " +
    "ps -o ppid= -p $(cat '" + pidFile + "') > '" + ppidFile + "'; sleep 30";
  const repl = newRepl(dir);
  let orphan = 0;
  try {
    const t0 = Date.now();
    const out = await repl.run(
      "const r = await sh(" + JSON.stringify(cmd) + ", { killAfterSec: 1 }); " +
        "return JSON.stringify({ timedOut: !!r.timedOut });",
      "e1",
      { waitMs: 15_000, wake: new Promise(() => {}) },
    );
    const took = Date.now() - t0;
    assert(out.finished, "the exec did not finish: " + JSON.stringify(out));
    assertEquals(JSON.parse(valueText(out)).timedOut, true, "the deadline did not fire");
    orphan = Number((await Deno.readTextFile(pidFile)).trim());
    assert(orphan > 0, "the command never reported the backgrounded sleep");
    assertEquals(
      (await Deno.readTextFile(ppidFile)).trim(),
      "1",
      "the sleep was not reparented before the deadline, so this proves nothing about the case the walk missed",
    );
    await until(
      "the reparented sleep to die at the deadline",
      () => !pidAlive(orphan),
      () => "pid " + orphan + " outlived killAfterSec (" + took + " ms after the call)",
      { timeoutMs: 2_000, everyMs: 20 },
    );
    assert(
      pidAlive(repl.pid),
      "the deadline took the repl too: it must take the COMMAND's group only",
    );
  } finally {
    await repl.close();
    if (orphan && pidAlive(orphan)) await reapTree(orphan);
  }
});

/**
 * A PLAIN `sh()` IS UNCHANGED: it stays in the repl's process group, so what it backgrounds outlives the call
 * (an `sh("server &")` an agent relies on) and dies with the repl's group at `repl_stop`. The pgid check is
 * what makes this mean something: a job in a group of its own would pass the second half by the file.
 */
Deno.test("process group: a plain sh() stays in the repl's group — its job survives the call and dies at repl_stop", async () => {
  const dir = await scratchDir("loom-pgroup-plain-");
  const secs = await unusedSleepSeconds(40_000, 9_000);
  const repl = newRepl(dir);
  let job = 0;
  try {
    const out = await repl.run(
      "const r = await sh(" + JSON.stringify("sleep " + secs + " >/dev/null 2>&1 & echo $!") +
        "); return r.stdout.trim();",
      "e1",
      { waitMs: 15_000, wake: new Promise(() => {}) },
    );
    assert(out.finished, "the exec did not finish: " + JSON.stringify(out));
    job = Number(valueText(out).trim());
    await new Promise((r) => setTimeout(r, 300));
    assert(
      job > 0 && pidAlive(job),
      "the backgrounded sleep did not survive the call: " + valueText(out),
    );
    // `ps` under the suite's own load can print nothing (2026-11-09, `loombot_close_test`), so ask until it answers.
    let pgid = "";
    await until(
      "ps to name the job's group",
      async () => (pgid = await psField(job, "pgid")) !== "",
      () => "no pgid",
      {
        timeoutMs: 5_000,
        everyMs: 50,
      },
    );
    assertEquals(
      Number(pgid),
      repl.pid,
      "a plain sh() left the repl's group",
    );
    const files = [...Deno.readDirSync(dir)].filter((e) => e.name.startsWith("groups-"));
    assertEquals(files.length, 0, "a plain sh() was listed in the group file");
    await repl.close();
    await until(
      "the plain sh()'s job to die with the repl",
      () => !pidAlive(job),
      () => "pid " + job + " outlived repl_stop",
      { timeoutMs: 2_000, everyMs: 20 },
    );
  } finally {
    await repl.close().catch(() => {});
    if (job && pidAlive(job)) await reapTree(job);
  }
});

/**
 * A BOUNDED CALL OWNS EVERYTHING IT STARTS, AND WHEN THE CALL ENDS, SO DOES ITS TREE: a job it backgrounded
 * is gone as soon as it returns — on time, no deadline involved — the repl is still running, and the
 * group file holds nothing.
 */
Deno.test("process group: a bounded sh() that returns normally leaves nothing behind", async () => {
  const dir = await scratchDir("loom-pgroup-bounded-");
  const secs = await unusedSleepSeconds(40_000, 9_000);
  const repl = newRepl(dir);
  let job = 0;
  try {
    const out = await repl.run(
      "const r = await sh(" + JSON.stringify("sleep " + secs + " >/dev/null 2>&1 & echo $!") +
        ", { killAfterSec: 600 }); return JSON.stringify({ job: r.stdout.trim(), timedOut: !!r.timedOut });",
      "e1",
      { waitMs: 15_000, wake: new Promise(() => {}) },
    );
    assert(out.finished, "the exec did not finish: " + JSON.stringify(out));
    const v = JSON.parse(valueText(out));
    assertEquals(v.timedOut, false, "the deadline fired, so this is not the normal return");
    job = Number(v.job);
    assert(job > 0, "the command never reported its backgrounded sleep");
    await until(
      "the bounded call's job to be gone once the call returned",
      () => !pidAlive(job),
      () => "pid " + job + " outlived its bounded call",
      { timeoutMs: 2_000, everyMs: 20 },
    );
    assert(pidAlive(repl.pid), "the call's end took the repl too");
    const files = [...Deno.readDirSync(dir)].filter((e) => e.name.startsWith("groups-"));
    assertEquals(files.map((e) => e.name), [], "the group file outlived the call");
  } finally {
    await repl.close();
    if (job && pidAlive(job)) await reapTree(job);
  }
});

/** A bounded call's shell wrote its pid to `<pidFile>.lead`: SIGKILL that group, whatever the test found. */
async function killLead(pidFile: string): Promise<void> {
  const lead = Number((await Deno.readTextFile(pidFile + ".lead").catch(() => "")).trim());
  if (lead > 1) {
    try {
      Deno.kill(-lead, "SIGKILL");
    } catch { /* already gone */ }
  }
}

/**
 * THE BLOCKER THE FRAME HAD (review of 2026-12-18): the repl reported each command group to the harness as
 * a QUEUED socket frame, so a body that spawned a command and then held the event loop never sent it, and
 * `repl_stop` — the verb for exactly that repl — killed the repl and left the command running. The group
 * file is appended in the same synchronous step as the spawn, so the harness has the list however long the
 * body spins. Fails on the frame (the sleep outlives `close()`); passes on the file.
 */
async function busyThenStop(
  label: string,
  body: (pidFile: string, secs: number) => string,
): Promise<void> {
  const dir = await scratchDir("loom-pgroup-" + label + "-");
  const pidFile = join(dir, "job.pid");
  const secs = await unusedSleepSeconds(41_000, 5_000);
  const repl = newRepl(dir);
  let job = 0;
  try {
    const warm = await repl.run("return 1", "warm", {
      waitMs: 10_000,
      wake: new Promise(() => {}),
    });
    assert(warm.finished, "the repl never came up: " + JSON.stringify(warm));
    const running = repl.run(body(pidFile, secs), "e1", {
      waitMs: 2_000,
      wake: new Promise(() => {}),
    });
    await until(
      "the command to report its backgrounded sleep",
      async () => {
        job = Number((await Deno.readTextFile(pidFile).catch(() => "")).trim());
        return job > 0 && pidAlive(job);
      },
      () => "no pid in " + pidFile,
      { timeoutMs: 10_000, everyMs: 20 },
    );
    // Long enough for a queued frame to have been sent by any repl that could send one.
    await new Promise((r) => setTimeout(r, 1_000));
    assert(pidAlive(job), "the sleep died before the stop, so this proves nothing");
    await repl.close();
    await running.catch(() => {});
    await until(
      "the command's job to die with the stopped repl",
      () => !pidAlive(job),
      () => label + ": pid " + job + " outlived repl_stop",
      { timeoutMs: 2_000, everyMs: 20 },
    );
  } finally {
    await repl.close().catch(() => {});
    await killLead(pidFile);
    if (job && pidAlive(job)) await reapTree(job);
  }
}

Deno.test("process group: repl_stop takes a bounded sh() whose repl is stuck in synchronous code", async () => {
  await busyThenStop(
    "busy",
    (f, s) =>
      // BOUNDED, and still in flight (its shell waits): its group is its own, so only the list can reach it.
      "sh(" +
      JSON.stringify(
        "echo $$ > '" + f + ".lead'; sleep " + s + " >/dev/null 2>&1 & echo $! > '" + f +
          "'; sleep 60",
      ) +
      ", { killAfterSec: 600 }); " +
      "const t = Date.now(); while (Date.now() - t < 60_000) {} return 1;",
  );
});

/**
 * A repl that dies on its OWN in the middle of a bounded call — right after the spawn, without once yielding,
 * so no frame, no timer and no `unload` could have run — still has the call's group killed: `Proc#watch`
 * reads the file on every death. (A plain `sh()`'s job would die with the repl's own group anyway; the
 * bounded call's is in a group of its own, so only the file reaches it.)
 */
Deno.test("process group: a repl SIGKILLed mid bounded call still has the call's group killed", async () => {
  const dir = await scratchDir("loom-pgroup-selfkill-");
  const pidFile = join(dir, "job.pid");
  const secs = await unusedSleepSeconds(46_000, 4_000);
  const repl = newRepl(dir);
  let job = 0;
  try {
    const warm = await repl.run("return 1", "warm", {
      waitMs: 10_000,
      wake: new Promise(() => {}),
    });
    assert(warm.finished, "the repl never came up: " + JSON.stringify(warm));
    const replPid = repl.pid;
    const running = repl.run(
      "sh(" +
        JSON.stringify(
          "echo $$ > '" + pidFile + ".lead'; sleep " + secs + " >/dev/null 2>&1 & echo $! > '" +
            pidFile + "'; sleep 60",
        ) +
        ", { killAfterSec: 600 }); " +
        // Without ONCE yielding: wait for the pid on disk, then die. No frame, no timer, no `unload`.
        "const t = Date.now(); while (Date.now() - t < 10_000) { try { if (Deno.readTextFileSync(" +
        JSON.stringify(pidFile) + ").trim()) break; } catch { /* not yet */ } } " +
        "Deno.kill(Deno.pid, 'SIGKILL');",
      "e1",
      { waitMs: 5_000, wake: new Promise(() => {}) },
    );
    await running.catch(() => {});
    await until(
      "the repl to be dead",
      () => !pidAlive(replPid),
      () => "repl " + replPid + " alive",
      {
        timeoutMs: 5_000,
        everyMs: 20,
      },
    );
    job = Number((await Deno.readTextFile(pidFile).catch(() => "")).trim());
    assert(job > 0, "the command never reported its backgrounded sleep");
    await until(
      "the command's job to die with the repl",
      () => !pidAlive(job),
      () => "pid " + job + " outlived its repl's SIGKILL",
      { timeoutMs: 2_000, everyMs: 20 },
    );
    // Either way the group file is gone: the harness read it and deleted it.
    const left = [...Deno.readDirSync(dir)].filter((e) => e.name.startsWith("groups-")).map((e) =>
      e.name
    );
    assertEquals(left, [], "the harness left the group file behind");
  } finally {
    await repl.close().catch(() => {});
    await killLead(pidFile);
    if (job && pidAlive(job)) await reapTree(job);
  }
});

/**
 * THE HARNESS SIGKILLED mid bounded call: no `Proc#watch` runs, so nothing reads the group file — but the
 * repl's socket closes, and the repl kills its own list before it exits (`loom/repl/js/wire.ts`). The harness
 * is a process of its own (`fixtures/harness_sigkill.ts`) so it can be `kill -9`ed.
 */
Deno.test("process group: a harness SIGKILLed mid bounded call — the repl kills the call's group", async () => {
  const dir = await scratchDir("loom-pgroup-harnesskill-");
  const pidFile = join(dir, "job.pid");
  const secs = await unusedSleepSeconds(44_000, 2_000);
  const harness = new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", HARNESS_FIXTURE, dir, String(secs)],
    stdin: "null",
    stdout: "piped",
    stderr: "null",
    detached: true,
  }).spawn();
  let replPid = 0;
  let job = 0;
  try {
    const reader = harness.stdout.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("\n")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += value;
    }
    await reader.cancel().catch(() => {});
    replPid = Number(JSON.parse(text.split("\n")[0]).repl);
    await until(
      "the command to report its backgrounded sleep",
      async () => {
        job = Number((await Deno.readTextFile(pidFile).catch(() => "")).trim());
        return job > 0 && pidAlive(job);
      },
      () => "no pid in " + pidFile,
      { timeoutMs: 10_000, everyMs: 20 },
    );
    Deno.kill(harness.pid, "SIGKILL");
    await harness.status;
    await until(
      "the call's job to die once the harness is gone",
      () => !pidAlive(job),
      () => "pid " + job + " outlived its harness's SIGKILL",
      { timeoutMs: 2_000, everyMs: 20 },
    );
    await until("the repl to exit", () => !pidAlive(replPid), () => "repl " + replPid + " alive", {
      timeoutMs: 5_000,
      everyMs: 20,
    });
    const left = [...Deno.readDirSync(dir)].filter((e) => e.name.startsWith("groups-")).map((e) =>
      e.name
    );
    assertEquals(left, [], "the repl left its group file behind");
  } finally {
    killGroup(harness.pid, "SIGKILL");
    if (replPid) killGroup(replPid, "SIGKILL");
    await killLead(pidFile);
    if (job && pidAlive(job)) await reapTree(job);
    await harness.status.catch(() => {});
  }
});

removeScratchAtEnd();
