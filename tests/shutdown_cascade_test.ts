/**
 * THE REAL CASCADE, with real pids — the half of the shutdown report a fake cannot check.
 *
 * `tests/shutdown_report_test.ts` pins the rendering against a record built by hand. What it cannot see is
 * whether the actual kill sites still RECORD: a site that quietly stopped calling `scan.report.begin()`
 * would leave that test green and a leftover process unnamed. So this one builds the thing itself — an
 * agent with a real repl, a sub-agent, a shell worker whose shell has two children of its own — tears it
 * down through `Rollout.close()`, and then asks the OS whether the report told the truth.
 *
 * TWO PROPERTIES BEYOND THE TEXT (that the cascade runs NO `ps` is `tests/process_group_test.ts`'s, with a
 * `ps` on PATH that records every call):
 * - A pid the report calls KILLED is dead, checked with a signal rather than believed.
 * - A closed stdout does not break the shutdown, in a child process with genuinely cancelled pipes —
 *   which is what a detached loombot is, and the only case here that cannot be simulated in-process.
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import { AgentWorker } from "../loom/worker/agent.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { Repl } from "../loom/repl/repl.ts";
import { groupAlive, ProcScan } from "../loom/proctree.ts";
import { announceShutdown, ShutdownOut, ShutdownReport } from "../loom/shutdown.ts";
import { sweepStaleRunDirs, writeOwner } from "../loom/tmpdir.ts";
import type { Proc } from "../loom/doctor.ts";
import type { Provider } from "../loom/providers/types.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** Nothing in here talks to a model: a provider call is a bug in the test, not a fixture to write. */
const provider = {
  name: "stub",
  attachmentLimits: TEST_LIMITS,
  generate: () => {
    throw new Error("no provider calls in a teardown test");
  },
} as unknown as Provider;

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
 * A FIFO in `dir` for a shell worker to report on. THE EVENT, NOT A SLEEP: reading it returns when the shell
 * has opened and then closed its end, so the test hears that the processes it needs exist instead of
 * guessing how long a spawn takes on a loaded machine (the same fixed 400 ms failed the temp-dir test under the
 * full suite, #55).
 */
async function pidPipe(dir: string): Promise<string> {
  const path = join(dir, "pids.fifo");
  const made = await new Deno.Command("mkfifo", { args: [path] }).output();
  assert(made.success, "mkfifo failed: " + new TextDecoder().decode(made.stderr));
  return path;
}

/**
 * What the shell wrote to `fifo`, as numbers. A shell that ENDS without writing fails the test by name rather
 * than hanging it: its `done` opens the FIFO read-write — an open that never blocks, and a writer for the
 * parked read — so the read returns empty and the assertion below names the shell.
 */
async function heard(fifo: string, shell: ShellWorker): Promise<number[]> {
  let read = false;
  shell.done.then(async () => {
    if (!read) (await Deno.open(fifo, { read: true, write: true })).close();
  }).catch(() => {});
  const text = await Deno.readTextFile(fifo);
  read = true;
  assert(text.trim(), "the shell worker ended before it wrote to " + fifo + ": " + shell.status);
  return text.trim().split(/\s+/).map(Number);
}

/**
 * Pids vary; structure does not. Durations too — a loaded machine can spend a second in a teardown.
 *
 * The PHASE suffix goes for the same reason, and it is not a hole: whether a 40ms cascade clears
 * `PHASE_FLOOR_MS` is a duration fact about the machine, so leaving it in would make this structural
 * assertion flake under `--parallel`. What the phases say is pinned where it can be pinned — against an
 * injected clock in `tests/shutdown_report_test.ts`, and against a deliberately slow removal below.
 */
function shape(line: string): string {
  return line.replace(/pid \d+/g, "pid N").replace(/in [\d.]+m?s/g, "in T")
    .replace(/ — (workers|temp dir) [\d.]+m?s( so far)?/g, "");
}

/**
 * A real repl inside a real agent, through the agent's own `repl_run`.
 *
 * Reached past `private` on purpose. The alternative is a hand-made repl the agent does not own, which
 * would not exercise `AgentWorker.dispose()` — the site that has to record the agent AND hand the scan to
 * each repl. A cast is the honest version of "there is no public way to do this".
 */
async function giveItARepl(agent: AgentWorker): Promise<void> {
  const priv = agent as unknown as {
    repl_run(a: unknown, reply: (x: unknown) => void, id: string): Promise<void>;
  };
  const replies: unknown[] = [];
  await priv.repl_run({ code: "return 1" }, (x) => replies.push(x), "call-1");
  // ASSERTED, because a tool handler REPORTS its refusals instead of throwing them: the first version of
  // this test ran out of `procBudget` (a sub-agent had taken the only slot), got a polite "process budget
  // exhausted" through `reply`, and carried on with no repl at all — which the real cascade then
  // faithfully failed to mention.
  assertEquals(agent.replCount, 1, "the agent made no repl: " + JSON.stringify(replies));
}

Deno.test("shutdown: a real cascade records the agent, the sub-agent, the repl and the shell worker", async () => {
  const dir = await scratchDir("loom-shutdown-cascade-");
  // Randomised, because the suite runs --parallel and these markers are matched against a live process.
  const marker = 40000 + Math.floor(Math.random() * 20000);
  try {
    const rootDir = join(dir, "root");
    const scoutDir = join(dir, "scout");
    const shellDir = join(dir, "shell");
    for (const d of [rootDir, scoutDir, shellDir]) await Deno.mkdir(d, { recursive: true });
    const sleepPids = await pidPipe(dir);
    const root = new AgentWorker({
      id: "w-1",
      name: "root",
      workdir: dir,
      token: "t",
      logDir: rootDir,
      task: "",
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      bridgeUrl: "http://127.0.0.1:1",
      // A repl AND a sub-agent both come out of this budget (`Worker.procSpent`), and the default is 1.
      procBudget: 4,
    });
    const scout = new AgentWorker({
      id: "w-2",
      name: "scout",
      workdir: dir,
      token: "t",
      logDir: scoutDir,
      parent: root,
      task: "",
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      bridgeUrl: "http://127.0.0.1:1",
    });
    await giveItARepl(root);
    const replPid = root.pid;
    // `sleep & sleep & wait`: the shell does NOT exec, so there are two grandchildren to kill, and "and
    // its process group" on the line below is a claim about them — checked against the OS further down.
    const shell = new ShellWorker({
      id: "w-3",
      name: "tail",
      workdir: dir,
      token: "t",
      logDir: shellDir,
      parent: scout,
      // Each sleep's pid down the FIFO, so the test names them without `ps`: the shell worker leads its own group,
      // and the claim below is about the members of that group.
      cmd: "sleep " + marker + " & a=$!; sleep " + (marker + 1) + " & echo $a $! > " +
        JSON.stringify(sleepPids) + "; wait",
    });
    shell.start();
    const sleeps = await heard(sleepPids, shell);
    const shellPid = shell.pid;
    assert(
      replPid && shellPid,
      "the test needs both processes running: " + replPid + ", " + shellPid,
    );
    assertEquals(
      sleeps.filter((p) => alive(p)).length,
      2,
      "expected two live grandchildren under the shell: " + sleeps.join(","),
    );
    assert(groupAlive(shellPid!), "the shell worker does not lead a process group of its own");

    const rollout = new Rollout({
      task: "",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      mode: "interactive",
    });
    for (const w of [root, scout, shell]) rollout.workers.set(w.id, w);

    const report = new ShutdownReport();
    const record = report.run("api", "api");
    const scan = new ProcScan(record);
    await rollout.close(scan);
    record.done();

    const lines = report.render();
    assertEquals(lines.map(shape), [
      "run api — closed in T",
      "  agent root — closed in T",
      "    agent scout — closed in T",
      "      shell worker tail — pid N and its process group killed in T",
      "    repl default — pid N and its process group killed in T",
    ], lines.join("\n"));
    // THE PIDS ARE THE REAL ONES. A line with a plausible pid belonging to something else would be worse
    // than no line at all: this output is read by someone hunting a process.
    assertStringIncludes(lines[3], "pid " + shellPid + " ");
    assertStringIncludes(lines[4], "pid " + replPid + " ");
    // Two processes COUNTED: the repl and the shell, the leaders of the two groups. The shell's two children
    // died with its group and are not counted — counting them is the `ps` the group kill exists to skip —
    // and the loop below proves they are dead instead.
    assertStringIncludes(
      report.summary(),
      "stopped 1 run, 2 agents, 1 repl, 1 shell worker, 0 MCP servers — 2 processes killed",
    );
    // And the claim is true: ask the OS, do not believe the report.
    for (const pid of sleeps) {
      assertEquals(alive(pid), false, "pid " + pid + " was reported killed and is alive");
    }
    assertEquals(alive(replPid!), false, "the repl was reported killed and is alive");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("shutdown: what it cannot claim, it does not — a dead repl and a worker with no process", async () => {
  const dir = await scratchDir("loom-shutdown-honest-");
  try {
    const replDir = join(dir, "repl");
    const shellDir = join(dir, "shell");
    for (const d of [replDir, shellDir]) await Deno.mkdir(d, { recursive: true });
    // THE REPL'S OWN DEATH NOTICE, not a poll of the pid: `onDied` fires once the child is reaped and its
    // link closed (`loom/repl/proc.ts` `#watch`).
    let reaped!: () => void;
    const gone = new Promise<void>((resolve) => reaped = resolve);
    const repl = new Repl({
      name: "default",
      workdir: dir,
      logDir: replDir,
      bridgeUrl: "http://127.0.0.1:1",
      token: "t",
      workerId: "w-1",
      attachmentLimits: TEST_LIMITS,
      onOutput: () => {},
      onPromotedMs: () => {},
      onDied: () => reaped(),
    });
    const pid = repl.pid;
    // Killed behind loom's back — a crash, an operator, an OOM. Deno reaps its own children, so once it
    // is gone it is gone from `ps` too, which is what makes "already gone" knowable at no cost.
    Deno.kill(pid, "SIGKILL");
    await gone;
    assertEquals(alive(pid), false, "the test could not get the repl to die");

    // A shell worker that was never started holds no process at all.
    const shell = new ShellWorker({
      id: "w-2",
      name: "unstarted",
      workdir: dir,
      token: "t",
      logDir: shellDir,
      cmd: "sleep 1",
    });

    const report = new ShutdownReport();
    const record = report.run("api", "api");
    const scan = new ProcScan(record);
    await repl.close(scan);
    await shell.stop(scan);
    record.done();

    const lines = report.render().join("\n");
    assertStringIncludes(
      lines,
      "repl default — pid " + pid + " already gone before the kill — nothing to do",
    );
    assertStringIncludes(lines, "shell worker unstarted — no process to kill");
    // NEITHER is counted as a kill. This is the whole point: the number in the summary is the number of
    // processes this shutdown actually ended, so a leftover hunt can trust it.
    assertStringIncludes(report.summary(), "0 processes killed, 1 already gone");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("shutdown: a CLOSED stdout does not break the shutdown, and the file keeps the record", async () => {
  const dir = await scratchDir("loom-shutdown-epipe-");
  try {
    const log = join(dir, "logs", "shutdown.log");
    const child = new Deno.Command("deno", {
      args: ["run", "-A", "tests/fixtures/shutdown_closed_stdout.ts", log, dir],
      // The trap this whole test exists for: an inherited stdin can hang a child that reads it, and a
      // PIPED stdout that nobody drains is a pipe that fills. Both are given away deliberately.
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    // CANCELLED, not read: the child now has two dead pipes and every write to them raises EPIPE, which is
    // exactly what a loombot started with `&` and a closed terminal has.
    await child.stdout.cancel();
    await child.stderr.cancel();
    const status = await child.status;
    assertEquals(status.code, 0, "a shutdown with no terminal must still exit cleanly");
    const text = await Deno.readTextFile(log);
    assertStringIncludes(
      text,
      "[loombot] stopping 1 run, 0 agents, 0 repls, 1 shell worker, 0 MCP servers",
    );
    assertStringIncludes(text, "[loombot]   shell worker detached — pid ");
    assertStringIncludes(text, "killed in ");
    assertStringIncludes(
      text,
      "[loombot] stopped 1 run, 0 agents, 0 repls, 1 shell worker, 0 MCP servers — 1 process killed",
    );
    // NON-VACUOUS: the writes really did fail. Without this the test would pass just as well against a
    // terminal that was never closed, which is the version of this test that proves nothing.
    const dropped = Number(text.match(/\[dropped\] (\d+)/)?.[1] ?? "0");
    // FIVE lines: the opening line, the temp dir BOUNDARY line the removal prints as it starts
    // (`PhaseOpts.announce`), the run line, the shell worker's line, and the summary — each refused by both
    // dead pipes.
    assertEquals(dropped, 10, "expected 5 lines x 2 dead pipes to have been refused: " + text);
    // And the process it said it killed is dead.
    const pid = Number(text.match(/\[pid\] (\d+)/)?.[1] ?? "0");
    assert(pid > 0, "the fixture did not report its pid: " + text);
    assertEquals(
      alive(pid),
      false,
      "the shell worker survived a shutdown that reported killing it",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/**
 * THE TEMP DIR IS NOT ALLOWED TO HOLD UP THE QUIT — the defect this cascade found after the report shipped.
 *
 * `Rollout.close()` opened with `Deno.removeSync(tmpDir, {recursive: true})`. A run temp dir is granted to
 * every repl, so anything can end up in it; with a DENO_DIR module cache in there the sync delete blocked the
 * event loop for 36.4s, during which nothing had been signalled and no timer could fire. Measured here at
 * 40,000 files before the fix: the first kill began at 5,084ms and the 2s interim tree printed at 5,086ms
 * with FINAL durations (`tracking:a-sync-tempdir-delete-blocks-the-quit`).
 *
 * So this asserts the three properties that were broken, and none of them is a wall-clock ratio: the kills
 * finish BEFORE the removal starts, the removal SAYS it has started while it is still running, and the line
 * that closes the quit names it.
 *
 * WHY AN EVENT AND NOT THE INTERIM TREE (2026-10-05). Proving "it renders while the removal runs" with the tree
 * the stall timer prints makes the assertion a race it loses on a loaded machine: the
 * timer fires 100ms into the QUIT, and whether the removal has started by then — or has been running long
 * enough to clear `PHASE_FLOOR_MS` and be named at all — is a fact about the machine, not about the removal.
 * Measured under load, 20 runs out of 20 failed with `still stopping after 102ms — workers 69ms`, which is
 * true and says nothing about the tidy-up. The phase now announces its own boundary
 * (`PhaseOpts.announce`, `loom/shutdown.ts`), so every assertion below is the ORDER of two events, which is
 * a fact at any speed — and the interim tree's own rendering stays pinned where it can be pinned, against an
 * injected clock, in `tests/shutdown_report_test.ts`.
 */
Deno.test("shutdown: a slow temp dir removal runs LAST, and the report names it while it runs", async () => {
  // THE COUNT IS WHAT KEEPS THE PHASE OPEN past the probe below, which fires on the loop's next turn: measured
  // 2026-12-19, 24,000 files -> 190 ms on the Linux runner and 8,000 -> ~800 ms on macOS.
  const FILES = 40000;
  // Kept, but NOT load-bearing: a machine slow enough still prints the interim tree, which is
  // worth exercising, but nothing below asserts on it — every assertion is the phase boundary, which
  // fires by construction whatever the clock does.
  const STALL_MS = 100;
  const dir = await scratchDir("loom-shutdown-tempdir-");
  const marker = 40000 + Math.floor(Math.random() * 20000);
  let tmpDir = "";
  try {
    await Deno.mkdir(join(dir, "shell"), { recursive: true });
    const ready = await pidPipe(dir);
    const rollout = new Rollout({
      task: "",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      mode: "interactive",
      // THIS test is about the removal running last and being VISIBLE while it runs, so it has to be
      // allowed to finish — the bound is the next test's subject. Without this the default 1s budget would
      // abandon 40,000 files on a loaded machine and the assertion below ("it really was removed") would
      // flake for a reason that has nothing to do with what is being tested here.
      tmpRemoveMs: 60_000,
    });
    tmpDir = rollout.tmpDir;
    const shell = new ShellWorker({
      id: "w-1",
      name: "tail",
      workdir: dir,
      token: "t",
      logDir: join(dir, "shell"),
      cmd: "echo up > " + JSON.stringify(ready) + "; exec sleep " + marker,
    });
    shell.start();
    // THE PROCESS IS HEARD, NOT SLEPT AFTER OR POLLED FOR. The 400 ms that once stood here failed under the
    // full suite with "the test needs a real process to kill"; what the test needs is the FACT that the
    // shell process exists, and the shell writing to the FIFO is that fact.
    await heard(ready, shell);
    const shellPid = shell.pid;
    assert(shellPid, "the test needs a real process to kill");
    rollout.workers.set(shell.id, shell);
    // THE REPRODUCTION, and deliberately NOT a downloaded cache: the cost is the file COUNT, so a few
    // thousand empty files buy the same blocked loop in a second of setup.
    const enc = new TextEncoder().encode("x");
    for (let i = 0; i < FILES; i++) Deno.writeFileSync(join(tmpDir, "f" + i), enc);

    const printed: { line: string }[] = [];
    // THE LINE THE WHOLE TEST TURNS ON: emitted by the phase OPENING, not by a timer that must be lucky.
    const BOUNDARY = "run loom — temp dir started";
    const report = new ShutdownReport();
    // The state of the record AT THE INSTANT each line was printed, captured inside the sink. "The kill had
    // settled when the tidy-up announced itself" is then the order of two EVENTS, and no clock is consulted.
    const seen: { workersDone: boolean; tmpOpen: boolean; killDone: boolean }[] = [];
    const state = () => {
      const phases = report.entries.find((e) => e.kind === "run")?.phases ?? [];
      return {
        workersDone: phases.find((p) => p.name === "workers")?.ms !== undefined,
        tmpOpen: phases.find((p) => p.name === "temp dir")?.ms === undefined,
        killDone: report.entries.find((e) => e.kind === "shell")?.ms !== undefined,
      };
    };
    // The probe: a timer armed AT the boundary, so it can only fire while the removal is running UNLESS the
    // removal blocks the loop — which is the defect. Nothing here compares a clock to a deadline.
    let probeArmed = false, probeRan = false, probeSaw = false;
    const out = new ShutdownOut("", [(line) => {
      printed.push({ line });
      seen.push(state());
      if (line === BOUNDARY) {
        probeArmed = true;
        setTimeout(() => {
          probeRan = true;
          probeSaw = state().tmpOpen;
        }, 0);
      }
    }]);
    // THE PRECONDITION, NAMED: ordering the kill against the removal needs a shell that is still running at
    // the quit. Seen once ended by then (1 of 62 runs of this file, cause not found), which surfaced further
    // down as a TypeError on a missing record instead of as this.
    assertEquals(shell.terminal, false, "the shell worker ended before the quit: " + shell.status);
    const record = report.run("loom", "loom");
    const scan = new ProcScan(record);
    await announceShutdown({
      out,
      report,
      inventory: { runs: 1, agents: 0, repls: 0, shells: 1, mcp: 0 },
      stallMs: STALL_MS,
      close: async () => {
        // The daemon awaits before it reaches `Rollout.close` (traces, then the run's leftover MCP
        // servers) and that is what ARMS the stall timer. Without this yield the blocking version would
        // not even have a timer to miss, which is a weaker bug than the one we had.
        await new Promise((r) => setTimeout(r, 1));
        try {
          await rollout.close(scan);
        } finally {
          record.done();
        }
      },
    });

    // It really was removed — async, but not fire-and-forget.
    await assertRejects(() => Deno.stat(tmpDir), Deno.errors.NotFound);
    const run = report.entries.find((e) => e.kind === "run")!;
    const phases = run.phases ?? [];
    assertEquals(phases.map((p) => p.name), ["workers", "temp dir"]);
    const tmp = phases[1];
    // NON-VACUOUS WITHOUT A DURATION FLOOR: the probe (3. below) is what the blocking version fails, at any
    // speed — a sync delete returns before any timer can run, so the probe finds the phase already closed.
    // 1. THE KILL DID NOT WAIT FOR THE TIDY-UP. Order, not duration, so a loaded machine cannot flake it:
    // the shell worker had already settled before the removal began.
    const killed = report.entries.find((e) => e.kind === "shell");
    assert(killed, "the quit recorded no shell worker: " + JSON.stringify(report.entries));
    assert(
      killed.startedAt + (killed.ms ?? 0) <= tmp.startedAt,
      "the kill finished after the temp dir removal started — the removal is not last",
    );
    assertEquals(alive(shellPid!), false, "the process the report called killed is alive");
    // 2. THE TIDY-UP ANNOUNCES ITSELF AT ITS OWN BOUNDARY, and that line is the whole difference between an
    // event and a race: it is emitted by the phase OPENING, so it cannot be missing on a fast machine (no
    // 100ms window to land in) and cannot be a summary of a phase that has already ended.
    const began = printed.findIndex((p) => p.line === BOUNDARY);
    assert(
      began > 0,
      "the removal never announced its boundary: " + printed.map((p) => p.line).join(" | "),
    );
    // IT IS THE BOUNDARY: every kill had settled when it was printed, and the phase it opens was still
    // running. A quit that reached the tidy-up before the killing was done fails here.
    assert(
      seen[began].killDone && seen[began].workersDone,
      "the tidy-up announced itself before the killing had settled: " + JSON.stringify(seen[began]),
    );
    assert(
      seen[began].tmpOpen,
      "the boundary line was printed with the removal already finished: " + printed[began].line,
    );
    // 3. THE EVENT LOOP TURNED WHILE THE REMOVAL RAN — the property the blocking delete broke, which could
    // not let any timer of ours fire until it had returned. Armed by the boundary and compared against the
    // removal's own record rather than a deadline: a sync delete returns before any timer can run, so the
    // blocking version fails this at any speed (checked by mutating `removeWithinBudget` to `removeSync`).
    // What it does need is the async removal outlasting one turn of the loop, which 40,000 files do.
    assert(probeArmed, "the boundary line was not recognised, so nothing was probed");
    assert(
      probeRan && probeSaw,
      "a timer armed at the boundary did not fire while the removal was running: ran=" + probeRan +
        ", saw the phase open=" + probeSaw,
    );
    // 4. THE FINAL LINE NAMES THE PHASE AND ITS COST, with the tidy-up LAST in the list. This is the whole
    // observability fix: the next slow quit explains itself instead of being asked about.
    // AND "LAST" IS THE ASSERTION, NOT "ONLY": whether `workers` is named too is `PHASE_FLOOR_MS` against
    // this machine — 56ms on the run that caught it — so a regex demanding a phase list of exactly `temp dir`
    // would be a second timing dependency in this test. What must hold is the tail.
    // FOUND BY WHAT IT IS, NOT BY ITS INDEX IN THE LIST: how many lines the report prints — the interim tree the
    // stall timer prints at 100 ms, and how many entries it renders — is a fact about the MACHINE, so under load
    // an index names another line altogether.
    const closed = printed.filter((p) => p.line.startsWith("run loom — closed in")).pop();
    assert(closed, "no closing line: " + printed.map((p) => p.line).join(" | "));
    assertMatch(
      closed.line,
      /^run loom — closed in [\d.]+m?s — (?:[a-z ]+ [\d.]+m?s, )*temp dir [\d.]+m?s$/,
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    if (tmpDir) await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});

/**
 * NOBODY WAITS FOR OPTIONAL TIDYING — the other half of the same defect, measured 2026-09-25.
 *
 * The removal above is async and last, so it blocks nothing and delays no kill. It is still what the human
 * WAITS for: a run dir holding 3,862,873 files left by killed test suites (TMPDIR is this dir, so every
 * `Deno.makeTempDir()` in a suite an agent runs lands in it) made one Ctrl-C take 113.9s, of which 113.8s
 * was this phase, and the method itself calls the work optional.
 *
 * So it gets a budget and the quit goes on without it. Three claims, none of them a sleep race — the budget
 * is INJECTED (`tmpRemoveMs`) as ZERO, so it expires on the loop's next turn, and finishing 20,000 unlinks
 * before that would need the main thread starved for the whole removal:
 *
 *   1. the quit completed while the tree was still there,
 *   2. the phase says GAVE UP rather than implying a success it cannot support,
 *   3. the line names the PATH, which is what makes a leftover a note instead of a leak.
 *
 * THIS IS THE FALLBACK, and it is kept because a host can refuse the handoff (no `rm`, a sandbox that will
 * not exec): `tmpHandOff: false` is that host. What a real quit does with a tree this big — hand it to a
 * child that finishes it — is the test below (`t20261021-003316`).
 */ Deno.test("shutdown: a huge temp dir is ABANDONED at its budget, and the report says where it is", async () => {
  // 20,000 files measured ~160-350 ms of removal on the Linux runner (2026-12-19) and ~1.6 s on a laptop. A
  // ZERO budget, as in `tests/tmpdir_test.ts`: the claim is what happens past the budget, and a budget in
  // milliseconds made it a race between that number and this machine's disk.
  const FILES = 20000;
  const BUDGET_MS = 0;
  const dir = await scratchDir("loom-shutdown-bound-");
  let tmpDir = "";
  let removal: Promise<void> | undefined;
  try {
    const rollout = new Rollout({
      task: "",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      mode: "interactive",
      tmpRemoveMs: BUDGET_MS,
      // `tmpHandOff: false` — this test is the FALLBACK's claim, for a host that cannot hand a tree to a
      // background `rm` (no `rm`). The handoff itself is the test below.
      tmpHandOff: false,
    });
    tmpDir = rollout.tmpDir;
    const enc = new TextEncoder().encode("x");
    for (let i = 0; i < FILES; i++) Deno.writeFileSync(join(tmpDir, "f" + i), enc);

    const printed: string[] = [];
    const out = new ShutdownOut("", [(line) => printed.push(line)]);
    const report = new ShutdownReport();
    const record = report.run("loom", "loom");
    const scan = new ProcScan(record);
    await announceShutdown({
      out,
      report,
      inventory: { runs: 1, agents: 0, repls: 0, shells: 0, mcp: 0 },
      // High, so a "still stopping" tree cannot be what this test is reading. The point is that the quit
      // never gets near a stall now, not that the stall prints.
      stallMs: 60_000,
      close: async () => {
        try {
          await rollout.close(scan);
        } finally {
          record.done();
        }
      },
    });
    removal = rollout.tmpRemoval;

    // 1. THE QUIT DID NOT WAIT. Stated as "the tree was still on disk when close() returned" rather than as
    // a wall-clock ratio: a loaded machine can make any duration assertion lie, and this one cannot hold at
    // all against an unbounded removal, which does not return until the last file is gone.
    const left = await Deno.stat(tmpDir);
    assert(left.isDirectory, "the temp dir is not a directory any more?");
    const run = report.entries.find((e) => e.kind === "run")!;
    const tmp = (run.phases ?? []).find((p) => p.name === "temp dir")!;
    assert(tmp, "the removal did not record a phase: " + JSON.stringify(run.phases));
    // 2. IT SAYS SO. `gaveUp` is the only vocabulary in the record that can mean "this did not finish", and
    // a phase that finished must not set it — that is the mutation this catches.
    assertEquals(
      typeof tmp.gaveUp,
      "string",
      "the abandoned phase reported no leftover: " + tmp.gaveUp,
    );
    // 3. AND IT NAMES THE PATH, in the line a person actually reads — the rendered TREE line, which is the
    // LAST one starting with the run's name: the first is the boundary line the removal printed when it
    // opened, and that one has no cost to report yet.
    const runLines = printed.filter((l) => l.startsWith("run loom"));
    const line = runLines[runLines.length - 1]!;
    assertStringIncludes(line, "temp dir ");
    assertStringIncludes(line, "GAVE UP — left behind " + tmpDir + " (rm -rf to reclaim it)");
    // The removal is still going, and it is meant to be: in production it dies with the process (`Deno.exit`
    // runs no more ops). Here it is awaited so the op sanitizer judges loom rather than the test.
    assert(removal, "the rollout did not hand back the removal it abandoned");
  } finally {
    await removal;
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    if (tmpDir) await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});

/**
 * AND THE TREE THAT DOES NOT FIT IS HANDED OFF, not abandoned — the other half of the same fix
 * (t20261021-003316).
 *
 * The claim is about the RECORD and the line, not about the tree: the in-process walk keeps going past the
 * budget and finishes the tree on its own either way, so "the path is gone" would pass for a handoff that
 * started nothing. What cannot pass by accident is the phase — `handedOff` set, `gaveUp` NOT set, and a line that says what took the work over. The
 * handoff's own proof, that a child outlives the process that started it, is in `tests/tmpdir_test.ts`.
 */
Deno.test("shutdown: a tree too big for the budget is HANDED OFF to a background rm", async () => {
  // 20,000 files and a ZERO budget, for the reasons the test above states.
  const FILES = 20000;
  const BUDGET_MS = 0;
  const dir = await scratchDir("loom-shutdown-handoff-");
  let tmpDir = "";
  let removal: Promise<void> | undefined;
  try {
    const rollout = new Rollout({
      task: "",
      workdir: dir,
      logDir: join(dir, "logs"),
      provider,
      maxContext: DEFAULT_MAX_CONTEXT,
      mode: "interactive",
      tmpRemoveMs: BUDGET_MS,
      // `tmpHandOff` LEFT AT ITS DEFAULT (true) on purpose: that is what a real quit does.
    });
    tmpDir = rollout.tmpDir;
    const enc = new TextEncoder().encode("x");
    for (let i = 0; i < FILES; i++) Deno.writeFileSync(join(tmpDir, "f" + i), enc);

    const printed: string[] = [];
    const out = new ShutdownOut("", [(line) => printed.push(line)]);
    const report = new ShutdownReport();
    const record = report.run("loom", "loom");
    const scan = new ProcScan(record);
    await announceShutdown({
      out,
      report,
      inventory: { runs: 1, agents: 0, repls: 0, shells: 0, mcp: 0 },
      stallMs: 60_000,
      close: async () => {
        try {
          await rollout.close(scan);
        } finally {
          record.done();
        }
      },
    });
    removal = rollout.tmpRemoval;

    const run = report.entries.find((e) => e.kind === "run")!;
    const tmp = (run.phases ?? []).find((p) => p.name === "temp dir")!;
    assert(tmp, "the removal did not record a phase: " + JSON.stringify(run.phases));
    assertEquals(tmp.gaveUp, undefined, "a handed-off tree is not a leftover: " + tmp.gaveUp);
    assert(typeof tmp.handedOff === "string", "the phase did not say where the work went");
    const runLines = printed.filter((l) => l.startsWith("run loom"));
    const line = runLines[runLines.length - 1]!;
    assertStringIncludes(line, "temp dir ");
    assertStringIncludes(line, "handed off — a background rm -rf finishes it after this quit");
  } finally {
    await removal;
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    if (tmpDir) await Deno.remove(tmpDir, { recursive: true }).catch(() => {});
  }
});
/**
 * AND THE LEFTOVERS GO AT THE NEXT START, where nobody is waiting at all.
 *
 * The bound above is honest about what it leaves, which only helps if something eventually removes it: a
 * SIGKILLed run removes nothing either, and there were 259 abandoned `loom-run-*` dirs in the temp root when
 * this was written — one of them the 3.86M-file one, costing an unrelated `find` over that folder 12s.
 *
 * The whole risk of a sweep is deleting the scratch dir of a run that is still using it, and several loombot
 * workspaces and several `loom` CLIs run here at once. So this pins the REFUSALS as hard as the removals —
 * every dir below is old enough and named right, and only two of them may go (`loom/tmpdir.ts` argues each).
 */
Deno.test("startup sweep: stale run temp dirs go, and a live run's dir is untouchable", async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const root = await scratchDir("loom-sweep-root-");
  try {
    // `utime` LAST: writing the marker is what sets a real mtime, so the age has to be applied after it.
    const mk = async (name: string, opts: { owner?: number; ageMs: number }) => {
      const dir = join(root, name);
      await Deno.mkdir(dir);
      await Deno.writeTextFile(join(dir, "payload"), "x");
      if (opts.owner !== undefined) writeOwner(dir, opts.owner);
      const when = new Date(Date.now() - opts.ageMs);
      await Deno.utime(dir, when, when);
      return dir;
    };
    const LIVE = 4242, DEAD = 9999;
    const live = await mk("loom-run-live", { owner: LIVE, ageMs: 9 * DAY });
    const self = await mk("loom-run-self", { owner: DEAD, ageMs: 9 * DAY });
    const dead = await mk("loom-run-dead", { owner: DEAD, ageMs: 2 * HOUR });
    const fresh = await mk("loom-run-fresh", { owner: DEAD, ageMs: 5_000 });
    // A WEEK for an unmarked dir, and `recent` is three days old: age is weak evidence exactly where the
    // marker is missing, so the floor there is deliberately longer than any run that has happened here.
    const legacy = await mk("loom-run-legacy", { ageMs: 9 * DAY });
    const recent = await mk("loom-run-legacy-recent", { ageMs: 3 * DAY });
    const inArgv = await mk("loom-run-legacy-in-argv", { ageMs: 9 * DAY });
    const alien = await mk("somebody-elses-tmp", { ageMs: 9 * DAY });
    const exists = async (d: string) => await Deno.stat(d).then(() => true).catch(() => false);

    // A process holding `inArgv` in its command line, which is the only guard an UNMARKED dir has besides
    // its age — a repl of a live run names its TMPDIR in its own `--allow-write`.
    const procs = [{
      pid: LIVE,
      ppid: 1,
      state: "S",
      tty: "??",
      etime: "01:00",
      rssKb: 0,
      command: "deno run -A --allow-write=" + inArgv + " repl.ts",
    }] as Proc[];

    // WITH NO `ps` SNAPSHOT NOTHING IS REMOVED: "the owner is gone" is not a fact you can infer from a
    // failed `ps`, and a sweep that guessed would be the bug this test exists to prevent.
    const blind = await sweepStaleRunDirs({ root, self, procs: null });
    assertEquals(blind.removed, [], "a sweep with no process snapshot removed something");
    assertEquals(await exists(dead), true);

    const swept = await sweepStaleRunDirs({ root, self, procs, alive: (pid) => pid === LIVE });
    assertEquals(swept.scanned, 7, "the alien dir was scanned, or a run dir was not");
    assertEquals(swept.removed, [dead, legacy].sort(), "the wrong set of dirs was removed");
    assertEquals(swept.failed, 0);
    const why = new Map(swept.kept.map((k) => [k.dir, k.why]));
    assertEquals(why.get(live), "owner pid " + LIVE + " is alive");
    assertEquals(why.get(self), "this run");
    assertEquals(why.get(inArgv), "a live process names it in argv");
    assertStringIncludes(why.get(fresh) ?? "", "is gone but it is only");
    assertStringIncludes(why.get(recent) ?? "", "no owner marker, and only");
    // The disk, not the report: every refusal above is a directory that is still there.
    for (const kept of [live, self, fresh, recent, inArgv, alien]) {
      assertEquals(await exists(kept), true, kept + " was removed and should not have been");
    }
    for (const gone of [dead, legacy]) {
      assertEquals(await exists(gone), false, gone + " survived the sweep");
    }
    // What a person would see in a loombot log — the path, the age, and why it was fair game.
    assertEquals(swept.lines.length, 2);
    assertStringIncludes(swept.lines[0], "swept a stale run temp dir: " + dead);
    assertStringIncludes(swept.lines[0], "owner pid " + DEAD + " is gone");
    assertStringIncludes(swept.lines[1], "no owner marker");
  } finally {
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
