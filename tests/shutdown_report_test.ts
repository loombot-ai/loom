/**
 * THE SHUTDOWN REPORT: what a quit says it killed, and the three ways that could be a lie.
 *
 * Xiaohu asked for visibility on the way down (2026-09-24) and the risk in a report is not that it fails
 * to print — it is that it prints something believable and wrong. So these pin, in order: the counts on
 * the opening line, ONE LINE PER THING with the pid where there is one, an order that does not depend on
 * the order things were torn down in (teardown is parallel; a report that inherited its nondeterminism
 * could not be asserted at all), a summary whose arithmetic equals the lines above it, honesty about an
 * entry that never settled, and a shutdown that survives having nowhere to print.
 *
 * The clock is INJECTED here, so a duration is a fact rather than a race. The real cascade — real
 * processes, real pids, a real closed stdout — is `tests/shutdown_cascade_test.ts`.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
  announceShutdown,
  endingFor,
  fileSink,
  openingLine,
  PHASE_FLOOR_MS,
  ShutdownOut,
  ShutdownReport,
  type Sink,
} from "../loom/shutdown.ts";
import { scratchDir } from "./fixtures/scratch.ts";
import { assertCounts, assertHas, assertLine } from "./fixtures/shutdown_lines.ts";

/** A report line's FACTS: its depth in the tree (two spaces a level) and every token it must carry. */
/** A clock a test owns: every duration below is exactly the ticks it was given. */
function clock() {
  let t = 1000;
  return { now: () => t, tick: (ms: number) => (t += ms) };
}

/** The three things a small session holds, recorded the way the kill sites record them. */
function smallSession(now: () => number) {
  const report = new ShutdownReport(now);
  const run = report.run("api", "api");
  const agent = run.begin({ kind: "agent", id: "w-1", name: "root" });
  const scout = run.begin({ kind: "agent", id: "w-2", name: "scout", parent: "w-1" });
  const repl = run.begin({
    kind: "repl",
    id: "w-1/default",
    name: "default",
    parent: "w-1",
    pid: 4242,
  });
  const shell = run.begin({ kind: "shell", id: "w-3", name: "tail", parent: "w-2", pid: 4343 });
  return { report, run, agent, scout, repl, shell };
}

Deno.test("shutdown: the opening line names the counts, every kind, zeros included", () => {
  const busy = openingLine({ runs: 1, agents: 2, repls: 3, shells: 12, mcp: 1 });
  assertCounts(busy, ["1 run", "2 agents", "3 repls", "12 shell workers", "1 MCP server"]);
  assertStringIncludes(busy, "SIGKILL");
  // Singular forms and the zero: a count that is absent reads as a count nobody took, which is the one
  // thing this line must not do — it is the only thing a person has to go on while the cascade runs.
  assertCounts(
    openingLine({ runs: 1, agents: 1, repls: 1, shells: 1, mcp: 0 }),
    ["1 run", "1 agent", "1 repl", "1 shell worker", "0 MCP servers"],
  );
  // An IDLE daemon — measured against a real loombot stopped with nothing open. Five zeros followed by
  // "SIGKILL, deepest first" promises a kill that is not coming, which is how a line stops being believed.
  const idle = openingLine({ runs: 0, agents: 0, repls: 0, shells: 0, mcp: 0 });
  assert(idle.startsWith("stopping"), "an idle stop still opens the report: " + idle);
  assert(!idle.includes("SIGKILL") && !/\d/.test(idle), "an idle stop promises a kill: " + idle);
});

Deno.test("shutdown: an agent, a sub-agent, a repl and a shell worker each get a LINE, with the pid", () => {
  const c = clock();
  const { report, run, agent, scout, repl, shell } = smallSession(c.now);
  c.tick(12);
  repl.done({ ending: "killed", pid: 4242, procs: 1 });
  c.tick(3);
  shell.done({ ending: "killed", pid: 4343, procs: 2 });
  scout.done({ ending: "closed" });
  agent.done({ ending: "closed" });
  run.done();
  const lines = report.render();
  assertEquals(lines.length, 5);
  assertLine(lines[0], 0, "run api", "closed", "15ms");
  assertLine(lines[1], 1, "agent root", "closed", "15ms");
  assertLine(lines[2], 2, "agent scout", "closed", "15ms");
  assertLine(lines[3], 3, "shell worker tail", "4343", "+2", "killed", "15ms");
  assertLine(lines[4], 2, "repl default", "4242", "+1", "killed", "12ms");
  // Four things terminated, FIVE processes: the repl's pid plus its one descendant, the shell's plus its
  // two. The two agents contribute none — an agent is not a process, and the summary must not invent one.
  const summary = report.summary();
  assertCounts(summary, [
    "1 run",
    "2 agents",
    "1 repl",
    "1 shell worker",
    "0 MCP servers",
    "5 processes",
  ]);
  assertStringIncludes(summary, "15ms");
});

Deno.test("shutdown: the order is deterministic, whatever order the cascade settled in", () => {
  // Teardown is parallel across siblings, so the order things are RECORDED in is nondeterministic by
  // construction. Three different settle orders must render byte-identically, or no test could assert
  // this output and a human could not diff two shutdowns.
  const renders = new Set<string>();
  for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1]]) {
    const c = clock();
    const s = smallSession(c.now);
    const dones = [
      () => s.repl.done({ ending: "killed", pid: 4242, procs: 1 }),
      () => s.shell.done({ ending: "killed", pid: 4343, procs: 2 }),
      () => s.scout.done({ ending: "closed" }),
      () => s.agent.done({ ending: "closed" }),
    ];
    for (const i of order) dones[i]();
    s.run.done();
    renders.add(s.report.render().join("\n") + "\n" + s.report.summary());
  }
  assertEquals(
    renders.size,
    1,
    "the report depends on the order the cascade settled in: " + [...renders].join("\n--\n"),
  );
});

/** What a line CLAIMS, parsed back out of it: the arithmetic check reads the report, not the record. */
function claimed(lines: string[]): { kinds: Record<string, number>; processes: number } {
  const kinds: Record<string, number> = {};
  let processes = 0;
  for (const line of lines) {
    const one = line.match(/^\s*(run|agent|repl|shell worker|MCP server) \S/);
    const many = line.match(/^\s*(\d+) (agents|repls|shell workers|MCP servers) —/);
    if (one) kinds[one[1]] = (kinds[one[1]] ?? 0) + 1;
    if (many) kinds[many[2]] = (kinds[many[2]] ?? 0) + Number(many[1]);
    if (/ killed in /.test(line)) {
      const procs = line.match(/\(\+(\d+) procs?\)/);
      processes += 1 + (procs ? Number(procs[1]) : 0);
    }
    const group = line.match(/(\d+) killed \((\d+) processe?s?\)/);
    if (group) processes += Number(group[2]);
  }
  return { kinds, processes };
}

Deno.test("shutdown: the summary arithmetic equals the lines above it", () => {
  const c = clock();
  const { report, run, agent, scout, repl, shell } = smallSession(c.now);
  c.tick(5);
  repl.done({ ending: "killed", pid: 4242, procs: 1 });
  shell.done({ ending: "killed", pid: 4343, procs: 2 });
  scout.done({ ending: "closed" });
  agent.done({ ending: "closed" });
  run.done();
  const lines = report.render();
  const got = claimed(lines);
  const summary = report.summary();
  assertEquals(got.processes, 5);
  assertStringIncludes(summary, got.processes + " processes killed");
  assertEquals(got.kinds["agent"], 2);
  assertStringIncludes(summary, "2 agents");
  assertStringIncludes(summary, "1 repl,");
  assertStringIncludes(summary, "1 shell worker");
});

Deno.test("shutdown: 12 shell workers are ONE summarised line, and it still adds up", () => {
  const c = clock();
  const report = new ShutdownReport(c.now);
  const run = report.run("api", "api");
  const agent = run.begin({ kind: "agent", id: "w-1", name: "root" });
  const dones = [];
  for (let i = 0; i < 12; i++) {
    dones.push(run.begin({
      kind: "shell",
      id: "w-" + (i + 2),
      name: "burst-" + String(i).padStart(2, "0"),
      parent: "w-1",
      pid: 5000 + i,
    }));
  }
  c.tick(31);
  // One of them was dead before we got to it, which the group line must not report as a kill.
  dones.forEach((d, i) =>
    d.done(i === 3 ? { ending: "already gone" } : { ending: "killed", procs: 2 })
  );
  agent.done({ ending: "closed" });
  run.done();
  const lines = report.render();
  assertEquals(lines.length, 3);
  assertLine(lines[0], 0, "run api", "closed", "31ms");
  assertLine(lines[1], 1, "agent root", "closed", "31ms");
  assertLine(
    lines[2],
    2,
    "12 shell workers",
    "11 killed",
    "33 processes",
    "1 already gone",
    "31ms",
  );
  // A normal shutdown stays inside a screenful: the whole point of collapsing.
  assert(
    lines.length + 2 <= 15,
    "a 12-worker shutdown must not fill the terminal: " + lines.length,
  );
  assertEquals(claimed(lines).processes, 33);
  assertStringIncludes(report.summary(), "33 processes killed, 1 already gone");
  assertStringIncludes(report.summary(), "12 shell workers");
});

Deno.test("shutdown: structure is never collapsed away — a group with children stays one line each", () => {
  const c = clock();
  const report = new ShutdownReport(c.now);
  const run = report.run("api", "api");
  for (let i = 0; i < 8; i++) {
    run.begin({ kind: "agent", id: "a" + i, name: "kid-" + i }).done({ ending: "closed" });
  }
  // The eighth one owns a repl, so the eight agents cannot be summarised into a line that would hide it.
  run.begin({ kind: "repl", id: "a7/default", name: "default", parent: "a7", pid: 9 })
    .done({ ending: "killed", procs: 0, pid: 9 });
  run.done();
  const lines = report.render();
  assertEquals(lines.filter((l) => l.includes("agent kid-")).length, 8);
  assertStringIncludes(lines.join("\n"), "    repl default — pid 9 killed");
});

Deno.test("shutdown: an entry that never settled says so, and does not hold up the report", () => {
  const c = clock();
  const report = new ShutdownReport(c.now);
  const run = report.run("api", "api");
  const wedged = run.begin({ kind: "agent", id: "w-9", name: "wedged" });
  const shell = run.begin({ kind: "shell", id: "w-8", name: "tail", parent: "w-9", pid: 77 });
  c.tick(6000);
  shell.done({ ending: "killed", pid: 77 });
  // The run is done — the daemon closes it in a `finally` — but `wedged` is deliberately never done,
  // exactly as a child that does not settle leaves it.
  run.done();
  const lines = report.render();
  assertHas(lines[1], "agent wedged", "DID NOT SETTLE", "6.0s");
  assertHas(lines[2], "shell worker tail", "77", "killed", "6.0s");
  assertStringIncludes(report.summary(), "1 still not settled");
  // And the kill it DID manage is still counted: one process, not two, and not none.
  assertStringIncludes(report.summary(), "1 process killed");
  assertEquals(claimed(lines).processes, 1);
  void wedged;
});

Deno.test("shutdown: endingFor never claims a kill it cannot support", () => {
  assertEquals(endingFor(undefined, undefined), "no process");
  assertEquals(endingFor(undefined, true), "no process");
  assertEquals(endingFor(77, true), "killed");
  assertEquals(endingFor(77, false), "already gone");
  // No `ps` snapshot at all: we signalled it and cannot say it was alive. The report prints exactly that.
  assertEquals(endingFor(77, undefined), "signalled");
});

Deno.test("shutdown: a closed stdout does not break the shutdown, and the file keeps the record", async () => {
  const dir = await scratchDir("loom-shutdown-out-");
  try {
    const log = dir + "/nested/shutdown.log"; // nested: the sink makes its own directory
    let closed = false;
    const broken: Sink = () => {
      throw new Deno.errors.BrokenPipe("EPIPE");
    };
    const out = new ShutdownOut("[loombot] ", [broken, fileSink(log)]);
    const report = new ShutdownReport();
    const run = report.run("api", "api");
    await announceShutdown({
      out,
      report,
      inventory: { runs: 1, agents: 0, repls: 0, shells: 1, mcp: 0 },
      close: async () => {
        const shell = run.begin({ kind: "shell", id: "w-1", name: "tail", pid: 4242 });
        await new Promise((r) => setTimeout(r, 5));
        shell.done({ ending: "killed", pid: 4242, procs: 1 });
        run.done();
        closed = true;
      },
    });
    assert(closed, "the teardown must still have run with nowhere to print");
    const text = await Deno.readTextFile(log);
    const got = text.trimEnd().split("\n");
    for (const l of got) assert(l.startsWith("[loombot] "), "a line without the prefix: " + l);
    assertCounts(got[0], ["1 run", "0 agents", "0 repls", "1 shell worker", "0 MCP servers"]);
    assertLine(got[2].slice("[loombot] ".length), 1, "shell worker tail", "4242", "+1", "killed");
    assertCounts(got[3], [
      "1 run",
      "0 agents",
      "0 repls",
      "1 shell worker",
      "0 MCP servers",
      "2 processes",
    ]);
    // Non-vacuous: the broken sink really did refuse every line, and every line still reached the file.
    assertEquals(out.dropped, 4);
    assertEquals(text.trimEnd().split("\n").length, 4);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("shutdown: a teardown that THROWS still reports what it killed", async () => {
  const lines: string[] = [];
  const out = new ShutdownOut("", [(l) => lines.push(l)]);
  const report = new ShutdownReport();
  const run = report.run("api", "api");
  await assertRejects(() =>
    announceShutdown({
      out,
      report,
      inventory: { runs: 1, agents: 1, repls: 0, shells: 0, mcp: 0 },
      close: () => {
        run.begin({ kind: "agent", id: "w-1", name: "root" }).done({ ending: "closed" });
        return Promise.reject(new Error("teardown blew up"));
      },
    })
  );
  assertStringIncludes(lines.join("\n"), "agent root — closed in");
  assertStringIncludes(lines.join("\n"), "stopped 1 run, 1 agent");
});

Deno.test("shutdown: a quit that is taking too long prints the partial tree rather than nothing", async () => {
  const lines: string[] = [];
  const out = new ShutdownOut("", [(l) => lines.push(l)]);
  const report = new ShutdownReport();
  const run = report.run("api", "api");
  const slow = run.begin({ kind: "shell", id: "w-1", name: "slow", pid: 1234 });
  await announceShutdown({
    out,
    report,
    inventory: { runs: 1, agents: 0, repls: 0, shells: 1, mcp: 0 },
    stallMs: 20,
    close: async () => {
      await new Promise((r) => setTimeout(r, 200));
      slow.done({ ending: "killed", pid: 1234 });
      run.done();
    },
  });
  const interim = lines.findIndex((l) => l.startsWith("still stopping after"));
  assert(interim > 0, "no interim report while the teardown ran long: " + lines.join(" | "));
  assertHas(lines[interim + 2], "shell worker slow", "1234", "DID NOT SETTLE");
  // And the final tree is the honest one, printed after the cascade settled.
  assertHas(lines[lines.length - 2], "shell worker slow", "1234", "killed");
  assertStringIncludes(lines[lines.length - 1], "1 process killed");
});

Deno.test("shutdown: the run line says WHERE a slow quit spent its time", () => {
  const c = clock();
  const report = new ShutdownReport(c.now);
  const run = report.run("loom", "loom");
  // The two phases `Rollout.close()` times, in the order it times them.
  const workers = run.phase("workers");
  const shell = run.begin({ kind: "shell", id: "w-1", name: "tail", pid: 4242 });
  c.tick(120);
  shell.done({ ending: "killed", pid: 4242 });
  workers();
  const tmp = run.phase("temp dir");
  c.tick(36200);
  tmp();
  run.done();
  // THE POINT OF THE PHASES: "closed in 36.3s" said a quit was slow and left Xiaohu to ask WHAT was
  // slow. This line answers it, on the same line and without a second tree
  // (`tracking:a-sync-tempdir-delete-blocks-the-quit`).
  const lines = report.render();
  assertLine(lines[0], 0, "run loom", "closed", "36.3s", /workers\W+120ms/, /temp dir\W+36\.2s/);
  assertLine(lines[1], 1, "shell worker tail", "4242", "killed", "120ms");
  // ONE line for the run, however many phases it had: this report has to stay inside a screenful.
  assertEquals(report.render().length, 2);
  // Ending a phase twice keeps the FIRST duration — the idempotence `done` has, so a teardown that
  // retries cannot inflate its own report.
  c.tick(5000);
  workers();
  tmp();
  assertLine(report.render()[0], 0, "run loom", "36.3s", /workers\W+120ms/, /temp dir\W+36\.2s/);
});

Deno.test("shutdown: an instant phase is not named, and one still RUNNING says so far", () => {
  const c = clock();
  const report = new ShutdownReport(c.now);
  const run = report.run("loom", "loom");
  const workers = run.phase("workers");
  c.tick(PHASE_FLOOR_MS - 1);
  workers();
  const tmp = run.phase("temp dir");
  c.tick(1900);
  // Rendered while the removal is STILL RUNNING and the run is not done: this is the interim tree, and
  // it is the only thing on screen while a quit is stuck. It must name what it is stuck on.
  const interim = report.render();
  assertLine(interim[0], 0, "run loom", "DID NOT SETTLE", /temp dir\W+1\.9s so far/);
  // A phase under the floor is NOISE. Every teardown has a temp dir and almost every one takes 3ms;
  // naming that on every quit is what teaches a reader to skim the line that matters.
  assert(
    !interim[0].includes("workers"),
    "a phase under the floor was named anyway: " + interim[0],
  );
  c.tick(100);
  tmp();
  run.done();
  const final = report.render()[0];
  assertLine(final, 0, "run loom", "closed", /temp dir\W+2\.0s/);
  assert(!final.includes("so far"), "a finished phase still says so far: " + final);
});
