// THE START-TIME CLEANUP, measured from the outside: `loom`, `loom acp` and `loombot` sweep the temp dirs of
// runs that are over (`loom/tmpdir.ts`), and a start now WAITS for that sweep up to `START_SWEEP_BUDGET_MS` (C4 in
// `tracking:on-disk-layout`). Fired and not awaited, it never finished in a task run: a dead
// run's dir survived three task starts in a row (P5). And a sweep that FAILS says why, once, on stderr and in
// the run's log, where it used to be a bare `failed++`.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { START_SWEEP_BUDGET_MS, sweepStaleRunDirsAtStart, writeOwner } from "../loom/tmpdir.ts";
import { childEnv, reapTree, unusedSleepSeconds } from "./spawned.ts";
import { spawnAcp } from "../loom/acp/client.ts";
import { recordSpawn, snapshot as psSnapshot } from "../loom/doctor.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { atTerminal, ptySupport } from "./fixtures/tui_pty.ts";
import { startNotes } from "../loom/start_notes.ts";
import { notice, resetStore, snapshot } from "../loom/cli/store.ts";

const repo = fromFileUrl(import.meta.resolve("../"));
const HOUR = 60 * 60 * 1000;

/** A pid that is certainly not running: a process that has already exited. */
async function deadPid(): Promise<number> {
  const p = new Deno.Command("true", { stdout: "null", stderr: "null" }).spawn();
  await p.status;
  return p.pid;
}

/** A run temp dir as a KILLED run leaves it: marked with an owner that is gone, and old enough to sweep. */
async function deadRunDir(root: string, name: string, pid: number): Promise<string> {
  const dir = join(root, name);
  await Deno.mkdir(dir);
  writeOwner(dir, pid);
  await Deno.writeTextFile(join(dir, "scratch.txt"), "left by a SIGKILLed run");
  return dir;
}

async function age(dir: string): Promise<void> {
  const then = new Date(Date.now() - 2 * HOUR);
  await Deno.utime(dir, then, then);
}

const exists = (p: string) => Deno.stat(p).then(() => true, () => false);

/** One CLI conversation at a terminal (`atTerminal`) with `TMPDIR` at `root`: its first message, the answer, Ctrl-D. */
async function cliRun(root: string) {
  const workdir = await scratchDir("loom-startsweep-wd-");
  const home = await scratchDir("loom-startsweep-home-");
  const script = join(workdir, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "DONE" }]));
  const r = await atTerminal(
    workdir,
    [
      Deno.execPath(),
      "run",
      "-A",
      join(repo, "loom", "main.ts"),
      "--provider",
      "scripted:" + script,
      "task",
    ],
    { env: { TMPDIR: root, HOME: home }, converse: "DONE" },
  );
  return { code: r.code, err: r.err, workdir, home };
}

async function runLogs(workdir: string): Promise<string[]> {
  const found: string[] = [];
  const sessions = join(workdir, ".loom", "sessions");
  for await (const s of Deno.readDir(sessions)) {
    for await (const r of Deno.readDir(join(sessions, s.name))) {
      const log = join(sessions, s.name, r.name, "root", "log", "handoff.log");
      if (r.name.startsWith("run-") && await exists(log)) found.push(await Deno.readTextFile(log));
    }
  }
  return found;
}

Deno.test("start sweep: the start's sweep removes a marked dead dir, and spares a live one", async () => {
  // P5's first half — a marked dir whose owner is gone, aged past the floor, goes at start — driven
  // through THE SAME CALL `main.ts` makes, with the SHIPPED budget and a REAL `ps` snapshot, in a root
  // of this test's own, and AWAITED at the end.
  //
  // NOT a child process any more, and the reason is measured rather than preferred. The old version ran
  // a real task run and asserted the dir was gone BEFORE the run exited, which is true only when the
  // sweep fits in `START_SWEEP_BUDGET_MS`. The sweep's cost is `ps` and almost nothing else: measured
  // 2026-10-06, `snapshot()` is 135-148 ms idle and 338-459 ms with the suite running — the whole sweep
  // of ONE dead dir was 274-289 ms idle against a 300 ms budget, and the removal itself is 1 ms. So that
  // assertion was a measurement of `ps` on this machine, and it reported "the dead run's temp dir
  // survived a task start" whenever the machine was busy, which is always while an agent works.
  //
  // What the start LEAVES BEHIND when the budget defeats it is the sweep's own promise, and this awaits
  // it — which is what `sweepStaleRunDirsAtStart` returns it for. The bounded WAIT is a separate claim
  // and has its own test below ("holds the start for the budget"); the child-process wiring has one too
  // ("a task run says a cleanup it cannot get past").
  const root = await scratchDir("loom-startsweep-root-");
  try {
    const dead = await deadRunDir(root, "loom-run-deadbeef", await deadPid());
    await age(dead);
    const warned: string[] = [];
    const lines: string[] = [];
    const start = await sweepStaleRunDirsAtStart({
      root,
      warn: (l) => warned.push(l),
      log: (l) => lines.push(l),
    });
    await start.sweep;
    assertEquals(await exists(dead), false, "a marked dir whose owner is gone must go");
    assertEquals(warned, [], "a sweep that worked says nothing on the failure channel");
    assert(
      lines.some((l) => l.includes("swept a stale run temp dir: " + dead)),
      "and it says what it removed: " + JSON.stringify(lines),
    );

    // THE OTHER HALF, in the same root and with the same real snapshot: a dir whose owner is ALIVE is
    // not a dead one, whatever its age. Without this the first half would pass for a sweep that removed
    // everything it saw, which is the failure this rule exists to prevent.
    const live = await deadRunDir(root, "loom-run-alive", Deno.pid);
    await age(live);
    const second = await sweepStaleRunDirsAtStart({ root });
    await second.sweep;
    assertEquals(await exists(live), true, "a dir whose owner is alive is not swept");
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("start sweep: a removal that FAILS says why, once, on the failure channel", async () => {
  // A dir the sweep cannot delete: a read-only folder inside the dead run's dir, holding a file. The
  // claim is the LINE — one, naming the dir, carrying the OS's reason rather than a count — and the
  // sweep's own `procs` is injected for the reason the budget test injects it: the subject is the
  // removal's failure, and `ps` (135-148 ms idle, 338-459 ms loaded) is not part of it. That `ps` is
  // what the child-process version of this test was really measuring when it reported "0 lines about
  // the failure": a sweep that has not reached its first candidate has said nothing at all.
  const root = await scratchDir("loom-startsweep-root-");
  const locked = join(root, "loom-run-stuck", "locked");
  try {
    const dead = await deadRunDir(root, "loom-run-stuck", await deadPid());
    await Deno.mkdir(locked);
    await Deno.writeTextFile(join(locked, "pinned.txt"), "cannot be unlinked");
    await Deno.chmod(locked, 0o555);
    await age(dead);
    const lines: string[] = [];
    const start = await sweepStaleRunDirsAtStart({
      root,
      procs: [],
      alive: () => false,
      warn: (l) => lines.push(l),
    });
    await start.sweep;
    assertEquals(lines.length, 1, "exactly one line about the failure: " + JSON.stringify(lines));
    assertStringIncludes(lines[0], "[loom] start-time cleanup could not remove " + dead + ": ");
    // The REASON, not a count: the OS error the removal threw.
    assert(/denied|not permitted|os error/i.test(lines[0]), "no reason in: " + lines[0]);
    assertEquals(await exists(dead), true, "a dir it cannot remove is left where it is");
  } finally {
    await Deno.chmod(locked, 0o755).catch(() => {});
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

/** A `loom acp` on a scripted model in a workdir of its own, with its own temp root and HOME. */
async function acpRun(root: string, steps: unknown[] = [{ final: "DONE" }]) {
  const workdir = await Deno.realPath(await scratchDir("loom-startsweep-wd-"));
  const home = await scratchDir("loom-startsweep-home-");
  const script = join(home, "script.json");
  await Deno.writeTextFile(script, JSON.stringify(steps));
  const acp = spawnAcp({
    cwd: workdir,
    args: ["--provider", "scripted:" + script],
    env: childEnv({ TMPDIR: root, HOME: home }),
  });
  return { acp, workdir, home };
}

// STAGED SO THAT NO CLOCK IS INVOLVED, in both door tests below: the temp root the child is given cannot be
// LISTED, which is the one failure the sweep reaches BEFORE the `ps` snapshot that makes every other outcome a
// race with `START_SWEEP_BUDGET_MS`. The child still makes its own run temp dir inside that root — creating one
// needs write and search, not read — so the run really ran. THE ROOT IS THE TEST'S OWN.

Deno.test("start sweep: `loom acp` sweeps at its start, and says a cleanup it cannot get past once, on stderr", async () => {
  // THE WIRING through `loom acp` (`start_notes.ts` `sweepAtStart`, the call the CLI makes too): that it sweeps
  // at all, that a failure is one line on STDERR — stdout is the protocol and carries nothing else — and that a
  // failed cleanup never fails the session.
  const root = await scratchDir("loom-startsweep-unlistable-");
  let r: Awaited<ReturnType<typeof acpRun>> | undefined;
  try {
    await Deno.chmod(root, 0o300);
    r = await acpRun(root);
    const sid = await r.acp.open();
    const done = await r.acp.prompt(sid, "go");
    assertEquals(
      (done.result as Record<string, unknown>)?.stopReason,
      "end_turn",
      JSON.stringify(done),
    );
    assertStringIncludes(r.acp.answer(sid), "DONE");
    assertEquals(
      (await r.acp.close()).code,
      0,
      "a failed sweep must never fail the server: " + r.acp.err(),
    );
    assertEquals(r.acp.stray, [], "stdout carried a line that is not JSON-RPC");
    const lines = r.acp.err().split("\n").filter((l) => l.includes("start-time cleanup"));
    assertEquals(lines.length, 1, "exactly one line about the failure:\n" + r.acp.err());
    assertStringIncludes(lines[0], "[loom] start-time cleanup could not remove " + root + ": ");
    assert(/denied|not permitted|os error/i.test(lines[0]), "no reason in: " + lines[0]);
  } finally {
    await Deno.chmod(root, 0o755).catch(() => {});
    for (const d of [root, r?.workdir, r?.home]) {
      if (d) await Deno.remove(d, { recursive: true }).catch(() => {});
    }
  }
});

const noPty = await ptySupport();
if (noPty) console.log("start sweep CLI pty test SKIPPED: " + noPty);

Deno.test({
  name: "start sweep: the CLI writes a cleanup it cannot get past into the run's log, once",
  ignore: noPty !== null,
  sanitizeResources: false,
  fn: async () => {
    // KEPT ON THE CLI because it is the CLI's: `main.ts` hands the start notes to the run's own log
    // (`notes.toRunLog`), and `loom acp` has no one run to log into (its sessions come later, and several).
    // Run at a terminal, the only way the CLI starts. The stderr half is the ACP test above.
    const root = await scratchDir("loom-startsweep-unlistable-");
    let r: Awaited<ReturnType<typeof cliRun>> | undefined;
    try {
      await Deno.chmod(root, 0o300);
      r = await cliRun(root);
      assertEquals(r.code, 0, "a failed sweep must never fail the run: " + r.err);
      const lines = r.err.split("\n").filter((l) => l.includes("start-time cleanup"));
      assertEquals(lines.length, 1, "exactly one line about the failure:\n" + r.err);
      const logs = await runLogs(r.workdir);
      assertEquals(logs.length, 1, "one run, one log");
      assertEquals(
        logs[0].split("\n").filter((l) => l === lines[0]).length,
        1,
        "the run's log has the line once",
      );
    } finally {
      await Deno.chmod(root, 0o755).catch(() => {});
      for (const d of [root, r?.workdir, r?.home]) {
        if (d) await Deno.remove(d, { recursive: true }).catch(() => {});
      }
    }
  },
});

/** An orphan (`ppid 1`) whose argv names `path`: `sh -c 'sleep N; : path'`, its spawner already gone. */
async function orphanNaming(secs: number, path: string): Promise<{ pid: number; marker: string }> {
  const marker = "sleep " + secs + "; : " + path;
  const out = await new Deno.Command("sh", {
    args: ["-c", "sh -c '" + marker + "' >/dev/null 2>&1 & echo $!"],
    stdout: "piped",
    stderr: "null",
  }).output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  for (let i = 0; i < 40; i++) {
    const p = (await psSnapshot()).find((x) => x.pid === pid);
    if (p && p.ppid <= 1) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  return { pid, marker };
}

const alive = (pid: number) => {
  try {
    Deno.kill(pid, "SIGCONT");
    return true;
  } catch {
    return false;
  }
};

Deno.test("start sweep: a second `loom acp` in a workdir sweeps a DEAD run's leftover there and leaves a LIVE concurrent session alone", async () => {
  // THE SAFETY CLAIM, end to end: an editor's `loom acp` (A) is serving in a workdir — mid-session, a repl up —
  // when another loom (B) starts in the same workdir. B's start sweep must take what a dead run left and nothing
  // of A's. Two orphans that name the workdir, identical but for their record: one recorded by an owner that is
  // GONE (a SIGKILLed run's leak — swept), one recorded by A, which is ALIVE (left alone). Plus A itself: its
  // repl answers again afterwards with the same pid, and its marked temp dir is still there.
  const root = await scratchDir("loom-startsweep-live-root-");
  const replPid = { tools: [{ name: "repl_run", args: { code: "return Deno.pid" } }] };
  const a = await acpRun(root, [replPid, { final: "one" }, replPid, { final: "two" }]);
  const home = a.home;
  let b: ReturnType<typeof spawnAcp> | undefined;
  let dead = 0, live = 0;
  /** The pid the repl answered `return Deno.pid` with, in the session's updates from `from`. */
  const pidOf = (acp: typeof a.acp, sid: string, from: number) =>
    acp.updates(sid, from).filter((u) => u.sessionUpdate === "tool_call_update")
      .map((u) => (u.rawOutput as { output?: string } | undefined)?.output).find(Boolean);
  try {
    const sidA = await a.acp.open();
    assertEquals((await a.acp.prompt(sidA, "first")).error, undefined);
    const repl1 = pidOf(a.acp, sidA, 0);
    assert(repl1 && alive(Number(repl1)), "A's repl is up: " + JSON.stringify(a.acp.updates(sidA)));
    const aDirs = [...Deno.readDirSync(root)].map((e) => e.name);
    assert(
      aDirs.length > 0,
      "A made a marked temp dir in its root, or the temp half proves nothing",
    );

    const corpse = new Deno.Command("sh", { args: ["-c", "exit 0"] }).spawn();
    await corpse.status;
    const secs = await unusedSleepSeconds(41_000, 9_000, 1, 1);
    const d = await orphanNaming(secs, a.workdir);
    const l = await orphanNaming(secs + 1, a.workdir);
    dead = d.pid;
    live = l.pid;
    const dir = join(home, ".loom", "state", "spawns");
    recordSpawn(dead, { workdir: a.workdir, marker: d.marker, owner: corpse.pid, dir });
    recordSpawn(live, { workdir: a.workdir, marker: l.marker, owner: a.acp.child.pid, dir });

    // B: the same workdir, HOME and temp root — what a second editor window, or a CLI, would share with A.
    b = spawnAcp({
      cwd: a.workdir,
      args: ["--provider", "scripted:" + join(home, "script.json")],
      env: childEnv({ TMPDIR: root, HOME: home }),
    });
    assert(await b.open(), "B serves");
    assertEquals((await b.close()).code, 0, b.err());
    assertStringIncludes(b.err(), "swept a leftover of a dead run: pid " + dead);
    for (let i = 0; i < 40 && alive(dead); i++) await new Promise((res) => setTimeout(res, 50));
    assertEquals(alive(dead), false, "the dead run's leftover survived B's start:\n" + b.err());
    assertEquals(alive(live), true, "B's start killed a process recorded by the LIVE session A");

    const from = a.acp.got.length;
    const again = await a.acp.prompt(sidA, "second");
    assertEquals(
      (again.result as Record<string, unknown>)?.stopReason,
      "end_turn",
      JSON.stringify(again),
    );
    assertEquals(pidOf(a.acp, sidA, from), repl1, "A's repl is the same process after B's start");
    for (const n of aDirs) {
      assert(await exists(join(root, n)), "B's start removed A's temp dir " + n);
    }
    assertEquals((await a.acp.close()).code, 0, a.acp.err());
  } finally {
    await a.acp.close().catch(() => {});
    await b?.close().catch(() => {});
    if (dead) await reapTree(dead);
    if (live) await reapTree(live);
    for (const x of [root, a.workdir, home]) {
      await Deno.remove(x, { recursive: true }).catch(() => {});
    }
  }
});

Deno.test("start sweep: `loom acp` answers while a cwd's sweep is held, and sweeps each NEW session cwd exactly once", async () => {
  // HELD WITHOUT A CLOCK: the child's PATH starts with a `ps` that records its call and waits for a file this test
  // creates, then is the real one. The sweep's first act is `ps` (`doctor.ts` `sweepDeadRuns`), so until the
  // file exists no sweep can finish. Each cwd holds a DEAD run's recorded leftover; a sweep of a cwd is seen as
  // its leftover gone. After ws1's sweep a second leftover is planted there, and a THIRD session in ws1 must not
  // take it: one sweep per distinct cwd, per process.
  const root = await scratchDir("loom-startsweep-cwds-root-");
  const home = await scratchDir("loom-startsweep-cwds-home-");
  const bin = await scratchDir("loom-startsweep-cwds-bin-");
  const ws1 = await Deno.realPath(await scratchDir("loom-startsweep-ws1-"));
  const ws2 = await Deno.realPath(await scratchDir("loom-startsweep-ws2-"));
  const release = join(bin, "release");
  const calls = join(bin, "calls");
  const realPs = new TextDecoder().decode(
    (await new Deno.Command("sh", { args: ["-c", "command -v ps"], stdout: "piped" }).output())
      .stdout,
  ).trim();
  await Deno.writeTextFile(
    join(bin, "ps"),
    `#!/bin/sh\necho x >> '${calls}'\nwhile [ ! -f '${release}' ]; do sleep 0.02; done\nexec '${realPs}' "$@"\n`,
  );
  await Deno.chmod(join(bin, "ps"), 0o755);
  const script = join(home, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "DONE" }]));
  const secs = await unusedSleepSeconds(41_000, 9_000, 1, 1);
  const spawns = join(home, ".loom", "state", "spawns");
  const planted: number[] = [];
  const plant = async (ws: string, k: number) => {
    const o = await orphanNaming(secs + k, ws);
    // Its OWN dead owner: a pidfile's header names one workdir, so two cwds' records in one file would be one cwd's.
    recordSpawn(o.pid, { workdir: ws, marker: o.marker, owner: await deadPid(), dir: spawns });
    planted.push(o.pid);
    return o.pid;
  };
  const d1 = await plant(ws1, 0);
  const d2 = await plant(ws2, 1);
  const acp = spawnAcp({
    cwd: ws1,
    args: ["--provider", "scripted:" + script],
    env: childEnv({ TMPDIR: root, HOME: home, PATH: bin + ":" + Deno.env.get("PATH") }),
    waitMs: 30_000,
  });
  const sweptLines = (pid: number) =>
    acp.err().split("\n").filter((l) =>
      l.includes("swept a leftover of a dead run: pid " + pid + " ")
    ).length;
  const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
    for (let i = 0; i < 400 && !(await ok()); i++) await new Promise((res) => setTimeout(res, 25));
    assert(await ok(), what + "\n" + acp.err());
  };
  try {
    await acp.initialize();
    await acp.newSession(ws1);
    await until(() => exists(calls), "ws1's session started its sweep (the held ps was called)");
    // Both answers are in while that sweep sits in its `ps`: nothing waited on it.
    assert(!(await exists(release)) && alive(d1), "the sweep cannot have finished yet");
    Deno.writeTextFileSync(release, "");
    await until(() => sweptLines(d1) === 1, "ws1's sweep took ws1's dead leftover");
    const d1b = await plant(ws1, 2);
    await acp.newSession(ws2);
    await acp.newSession(ws1);
    assertEquals((await acp.close()).code, 0, acp.err()); // close waits for every sweep it started
    assertEquals([sweptLines(d1), sweptLines(d2), sweptLines(d1b)], [1, 1, 0], acp.err());
    assertEquals(alive(d1b), true, "a third session in an already-swept cwd swept it again");
    assertEquals(acp.stray, []);
  } finally {
    await acp.close().catch(() => {});
    for (const pid of planted) await reapTree(pid);
    for (const x of [root, home, bin, ws1, ws2]) {
      await Deno.remove(x, { recursive: true }).catch(() => {});
    }
  }
});

Deno.test("start sweep: a start that runs out of budget leaves the sweep running, and it finishes", async () => {
  // THE BOUNDED WAIT — C4's whole point: the start pays its budget and not the sweep's LENGTH, and what
  // it leaves behind still finishes the removal.
  //
  // THE BUDGET IS SET, NOT RACED. This used to run on the shipped 300 ms and then assert "the whole
  // sweep took longer than the budget, or this measured nothing" — a premise about THIS FILESYSTEM, and
  // the comment above it promised "~0.5-0.7 s to remove". Measured 2026-10-06 warm: the same
  // ~8,000-file removal took 42 ms, so the test failed with "held the start 304 ms; the whole sweep
  // took 346 ms" — on a machine that was too fast for its own fixture. A 0 ms budget cannot have
  // finished any removal that is not instantaneous, which is a fact about the budget and not about
  // the disk.
  const root = await scratchDir("loom-startsweep-big-");
  const plant = async (name: string) => {
    const dead = await deadRunDir(root, name, 999_999);
    for (let i = 0; i < 80; i++) {
      const sub = join(dead, "s" + i);
      Deno.mkdirSync(sub);
      for (let j = 0; j < 100; j++) Deno.writeFileSync(join(sub, "f" + j), new Uint8Array(0));
    }
    await age(dead);
    return dead;
  };
  try {
    // 1. THE SHIPPED BUDGET BOUNDS THE START. `procs` is injected so that the wait being measured is
    //    the removal's rather than `ps`'s, which is a variable this test has no business measuring.
    const big = await plant("loom-run-huge");
    const t0 = performance.now();
    const start = await sweepStaleRunDirsAtStart({ root, procs: [], alive: () => false });
    const held = performance.now() - t0;
    // The promise it left behind is the removal's own, and awaiting it is what keeps the claim about the
    // start rather than about the sweep.
    await start.sweep;
    const whole = performance.now() - t0;
    // THE CLAIM IS AN ORDER, NOT A MILLISECOND READING. This was `held <= START_SWEEP_BUDGET_MS + 100`,
    // and under the full suite it read "the start held 421 ms for a 300 ms budget" — because what was LATE
    // was the `setTimeout` CALLBACK, not the start: the budget is a timer, and a loaded event loop fires it
    // when the loop comes back to it, 121 ms after the wall clock this line was reading. The start itself
    // was on time; nothing it does can make a timer punctual. What the budget has to do is bound the wait to
    // less than the SWEEP, so what is compared is the start's return with the sweep's own finish: `finished`
    // is false when the budget won the race, and then the start returned BEFORE the sweep ended — which no
    // unbounded wait can do.
    if (!start.finished) {
      assert(
        held < whole,
        "the start held " + Math.round(held) + " ms of a sweep that took " + Math.round(whole) +
          " ms: its " + START_SWEEP_BUDGET_MS + " ms budget did not bound the wait",
      );
    }
    assertEquals(await exists(big), false, "and the background part finished the removal");

    // 2. "STILL RUNNING" IS BY CONSTRUCTION HERE: a 0 ms budget has not finished a tree this size, so
    //    `finished: false` is a fact about the budget on every machine — and the leftover still finishes.
    const huge = await plant("loom-run-huger");
    const t1 = performance.now();
    const zero = await sweepStaleRunDirsAtStart({
      root,
      procs: [],
      alive: () => false,
      budgetMs: 0,
    });
    const heldZero = performance.now() - t1;
    assertEquals(zero.finished, false, "a 0 ms budget cannot have finished a sweep this size");
    await zero.sweep;
    const wholeZero = performance.now() - t1;
    // THE SAME ORDER AS ABOVE, and not `heldZero < 250`: a 0 ms `setTimeout` that fires 250 ms late is the
    // machine's event loop, not the start's wait. What the read has to show is the start returning before
    // the sweep it left running.
    assert(
      heldZero < wholeZero,
      "a 0 ms budget held the start " + Math.round(heldZero) + " ms of a " + Math.round(wholeZero) +
        " ms sweep",
    );
    assertEquals(await exists(huge), false, "and that leftover finished too");

    // 3. AND THE VALUE A REAL START PAYS, pinned as the constant it is: it is the wait every `loom`
    //    start makes, so changing it should have to be deliberate. The number itself came from a
    //    measurement (238 ms for the common sweep), which is exactly why no test can re-derive it.
    assertEquals(START_SWEEP_BUDGET_MS, 300);
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("start sweep: a failure that lands AFTER the interactive UI is up is drawn as a notice, not raw stderr", async () => {
  // The sweep outlives its budget, and by then an interactive `loom` is ink: a raw stderr line lands in the
  // middle of a frame. `main.ts` attaches the TUI store's `notice` as soon as the UI loads; this drives the
  // same `startNotes` with the real sweep and the real store. A big dead dir sorts first, so the failing one
  // is reached well after a 0 ms budget has expired.
  const root = await scratchDir("loom-startsweep-late-");
  const locked = join(root, "loom-run-stuck", "locked");
  const stderr: string[] = [];
  resetStore();
  try {
    const big = await deadRunDir(root, "loom-run-a-big", 999_999);
    for (let i = 0; i < 20; i++) {
      const sub = join(big, "s" + i);
      Deno.mkdirSync(sub);
      for (let j = 0; j < 100; j++) Deno.writeFileSync(join(sub, "f" + j), new Uint8Array(0));
    }
    const stuck = await deadRunDir(root, "loom-run-stuck", 999_999);
    await Deno.mkdir(locked);
    await Deno.writeTextFile(join(locked, "pinned.txt"), "cannot be unlinked");
    await Deno.chmod(locked, 0o555);
    await age(big);
    await age(stuck);
    const notes = startNotes((line) => stderr.push(line));
    const start = await sweepStaleRunDirsAtStart({
      root,
      procs: [],
      alive: () => false,
      budgetMs: 0,
      warn: notes.note,
    });
    const said = () =>
      snapshot().entries.filter((e) => JSON.stringify(e).includes("start-time cleanup"));
    // LATE, or this proves nothing: the start stopped waiting and nothing has been said yet.
    assertEquals(start.finished, false, "the sweep finished inside a 0 ms budget");
    assertEquals(stderr.length + said().length, 0, "the failure landed before the UI was up");
    notes.toScreen(notice); // the UI loads here, as `main.ts` does right after the sweep returns
    await start.sweep;
    assertEquals(stderr, [], "a late failure went raw to stderr while ink was drawing");
    assertEquals(
      said().length,
      1,
      "the late failure is one notice in the store: " + JSON.stringify(snapshot().entries),
    );
    assertStringIncludes(
      JSON.stringify(said()[0]),
      "could not remove " + stuck.replaceAll("\\", "\\\\"),
    );
  } finally {
    resetStore();
    await Deno.chmod(locked, 0o755).catch(() => {});
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("start notes: with no UI attached a note is stderr (loom acp, loombot)", () => {
  const stderr: string[] = [];
  const notes = startNotes((line) => stderr.push(line));
  notes.note("[loom] start-time cleanup could not remove X: denied");
  assertEquals(stderr, ["[loom] start-time cleanup could not remove X: denied"]);
});

// The fixture workdirs `scratchDir()` makes go with this file (`fixtures/scratch.ts`).
removeScratchAtEnd();
