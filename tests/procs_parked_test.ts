/**
 * `procs_parked`: the metadata line says WHY a nearly-spent process budget is nearly spent.
 *
 * Two tests here are the card's, and they are a PAIR on purpose — each one is the other's regression:
 * one goes red if the field creeps onto a healthy result (the per-exec cost the old decision refused),
 * and one goes red if it silently disappears below the threshold (the diagnostic nobody would notice
 * missing until the night it was needed, which is how it got built: card t20261022-045021-eaaf,
 * `procs_free: 0` for hours while twenty-one finished agents held slots at 97-99% context).
 *
 * The rest is arithmetic on plain numbers rather than spawned processes, deliberately: the thing worth
 * pinning is the RULE — which of five kinds of quiet count and which do not — and a test that spawned a
 * parked agent to check it would be slow, flaky, and would still need a clock seam to reach the bound.
 */
import { assert, assertEquals } from "@std/assert";
import {
  countParkedSlots,
  PARKED_IDLE_SEC,
  PARKED_REPORT_BELOW_FREE,
  type ParkedClaim,
  parkedMeta,
} from "../loom/worker/agent.ts";
import { js, metas, run } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { join } from "@std/path";
import { AgentWorker } from "../loom/worker/agent.ts";
import { ShellWorker } from "../loom/worker/shell.ts";
import { ScriptedProvider } from "../loom/providers/scripted.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";

/** A claim shaped like a claim: `over` is what a caller wants to say about it. */
function claim(over: Partial<ParkedClaim> = {}): ParkedClaim {
  return { slots: 1, idle: true, quietForSec: PARKED_IDLE_SEC, terminal: false, ...over };
}

Deno.test("procs_parked: a HEALTHY result carries no such field, and pays nothing for its absence", async () => {
  // The cost half of the old decision, and the reason it was a threshold: this is every result in a
  // normal run. `procBudget: 8` with one repl leaves 7 free, well clear of the threshold.
  const { result } = await run([js("return 1"), { final: "done" }], { procBudget: 8 });
  const lines = metas(result.transcript);
  assert(lines.length > 0, "no metadata was emitted at all");
  const free = lines.map((m) => m.procs_free).filter((n) => n !== undefined);
  assert(free.length > 0, "no result carried procs_free");
  assert(
    Math.min(...free) >= PARKED_REPORT_BELOW_FREE,
    `the run is supposed to be healthy, and it was not: ${JSON.stringify(free)}`,
  );
  for (const m of lines) {
    assert(
      !("procs_parked" in m),
      `a healthy result grew the field back: ${JSON.stringify(m)}`,
    );
  }
});

Deno.test("procs_parked: BELOW the threshold it is there, and 0 is an answer rather than an absence", async () => {
  // `procBudget: 3` and one repl leaves 2 free. Nothing is parked here — the slots are the agent's own
  // repl — and that is exactly the reading worth having: RECLAIM would free nothing, so the answer to
  // "what would make room" is "nothing you can stop". Omitting the field would be indistinguishable
  // from a run that never counted.
  const { result } = await run([js("return 1"), { final: "done" }], { procBudget: 3 });
  const lines = metas(result.transcript).filter((m) => m.procs_free !== undefined);
  const tight = lines.filter((m) => m.procs_free < PARKED_REPORT_BELOW_FREE);
  assert(tight.length > 0, `no result was below the threshold: ${JSON.stringify(lines)}`);
  for (const m of tight) {
    assertEquals(
      m.procs_parked,
      0,
      `a result below the threshold lost its count: ${JSON.stringify(m)}`,
    );
  }
});

Deno.test("procs_parked: the FIELD follows the threshold, and nothing else", () => {
  // The decision itself, both sides of the boundary, so neither test above can pass by accident of
  // what a budget happened to be.
  assertEquals(parkedMeta(PARKED_REPORT_BELOW_FREE, 4), {}, "at the threshold it costs nothing");
  assertEquals(parkedMeta(PARKED_REPORT_BELOW_FREE + 9, 4), {});
  assertEquals(parkedMeta(PARKED_REPORT_BELOW_FREE - 1, 4), { procs_parked: 4 });
  assertEquals(parkedMeta(0, 21), { procs_parked: 21 });
  // Still a field below the threshold when nothing is parked — see the test above for why.
  assertEquals(parkedMeta(0, 0), { procs_parked: 0 });
});

Deno.test("procs_parked: which quiet workers count, and the three that must not", () => {
  // COUNTS: idle and quiet past the bound, one slot each — an agent and a shell are the same claim
  // here, which is the point of counting every kind: nothing in the rule knows what a worker IS.
  assertEquals(countParkedSlots([claim()]), 1);
  assertEquals(countParkedSlots([claim(), claim()]), 2);
  // A sub-agent reserves its whole budget, so stopping it hands back that many.
  assertEquals(countParkedSlots([claim({ slots: 4 })]), 4);

  // NOT COUNTED — a worker still doing something, however long it has been quiet. This is the
  // 2026-10-19 trap: an agent read two hours of reading-and-writing as two hours hung, because the
  // only number available was time since it last REPORTED. `idle` is what makes it safe.
  assertEquals(countParkedSlots([claim({ idle: false, quietForSec: 100_000 })]), 0);

  // NOT COUNTED — terminal. Its budget is already back (`Worker.procSpent` skips it), so it cannot be
  // part of a low `procs_free` and naming it would promise a refund that never arrives.
  assertEquals(countParkedSlots([claim({ terminal: true })]), 0);

  // NOT COUNTED — never handed off, so "how long quiet" has no meaning yet.
  assertEquals(countParkedSlots([claim({ quietForSec: undefined })]), 0);

  // NOT COUNTED — idle, but only just: a child that has this moment reported is about to be given its
  // next instruction, and counting it would make every delegation look like a leak for a moment.
  assertEquals(countParkedSlots([claim({ quietForSec: 0 })]), 0);
  assertEquals(countParkedSlots([claim({ quietForSec: PARKED_IDLE_SEC - 1 })]), 0);
  assertEquals(countParkedSlots([claim({ quietForSec: PARKED_IDLE_SEC })]), 1);

  // The ONE state on the night: 21 finished agents, none of them stopped.
  assertEquals(countParkedSlots(Array.from({ length: 21 }, () => claim())), 21);
  assertEquals(countParkedSlots([]), 0);
});

Deno.test("procs_parked: the count reads the real worker kinds, and every kind is one", async () => {
  // The rule above is arithmetic; this is the WIRING — that the gather feeds it every child whatever
  // its kind, that MCP is added at all (it is not in `children`: a server is charged separately, which
  // is precisely how a count over children alone would have missed it), and that a terminal child adds
  // nothing. No process is spawned here: a worker that was never started holds a reserved budget and
  // answers `status`, which is the whole of what the count reads.
  const dir = await scratchDir("loom-parked-");
  const base = { workdir: dir, token: "t", bridgeUrl: "http://127.0.0.1:1" };
  // A live server per the layer's own definition — `count` is LIVE servers only, so an ended one has
  // already given its slot back and is not what this returns.
  const mcp = {
    mount: () => Promise.resolve([]),
    unmount: () => Promise.resolve(false),
    count: () => 2,
    closeAll: () => Promise.resolve(),
  };
  const root = new AgentWorker({
    ...base,
    id: "w-1",
    name: "root",
    logDir: join(dir, "root"),
    task: "",
    provider: new ScriptedProvider([]),
    maxContext: DEFAULT_MAX_CONTEXT,
    procBudget: 8,
    mcp,
  });
  // MY OWN servers, holding slots and producing nothing until called.
  assertEquals(root.parkedSlots, 2, "two live MCP servers are two parked slots");

  // A live shell worker: it holds a slot and it is `running`, so it is not parked — WAIT, not RECLAIM.
  const shell = new ShellWorker({
    ...base,
    id: "w-2",
    name: "sh",
    logDir: join(dir, "sh"),
    cmd: "echo hi",
    parent: root,
    procBudget: 1,
  });
  assertEquals(shell.status, "running");
  assertEquals(root.parkedSlots, 2, "a running shell worker is not parked");

  // A sub-agent, likewise, and it is a CHILD — the kind that was twenty-one of them on the night.
  const scout = new AgentWorker({
    ...base,
    id: "w-3",
    name: "scout",
    logDir: join(dir, "scout"),
    task: "",
    provider: new ScriptedProvider([]),
    maxContext: DEFAULT_MAX_CONTEXT,
    parent: root,
  });
  assertEquals(scout.status, "running");
  assertEquals(root.parkedSlots, 2, "a running agent is not parked either");

  // Terminal: `stop()` on a never-started shell has no process to end, and its budget goes back.
  await shell.stop();
  assert(shell.terminal, "the shell did not reach terminal");
  assertEquals(root.parkedSlots, 2, "a terminal worker holds no slot, so it is not parked");

  // The one thing this CANNOT construct is a parked CHILD, which needs a real handoff plus the idle
  // bound — two minutes of clock. That rule is the arithmetic test above, and it is the same function
  // this test has just shown the children feeding.
});

removeScratchAtEnd();
