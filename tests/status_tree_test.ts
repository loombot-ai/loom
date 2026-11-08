// The other half of the status row: reading the tree. A real Rollout, real repl subprocesses, a
// real live child — because the counts exist to answer "why did my spawn fail", and a fixture
// cannot be wrong about that in the way the tree can.
import { assert, assertAlmostEquals, assertEquals, assertStringIncludes } from "@std/assert";
import { Session } from "../loom/session.ts";
import { formatStatus, systemStatus } from "../loom/cli/status.ts";
import type { SystemStatus } from "../loom/cli/status.ts";
import { DEFAULT_MAX_CONTEXT, Rollout } from "../loom/worker/rollout.ts";
import { AgentWorker } from "../loom/worker/agent.ts";
import type { AssistantTurn, ChatMessage, Provider } from "../loom/providers/types.ts";
import type { Worker } from "../loom/worker/worker.ts";
import { agentStats, cacheRate } from "../loombot/agent_stats.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** Drive a scripted conversation to its first park, then read the row. */
async function statusAfter(script: unknown[]) {
  const workdir = await scratchDir("loom-status-");
  const file = `${workdir}/script.json`;
  await Deno.writeTextFile(file, JSON.stringify(script));
  const session = await Session.open({
    workdir,
    provider: `scripted:${file}`,
    task: "",
    mode: "interactive",
    maxContext: 120_000,
    maxProcesses: 24,
  });
  try {
    const before = systemStatus(session);
    const root = session.start();
    session.send("go");
    // Wait for the session to SETTLE, and fail loudly if it does not.
    //
    // This was `for (i < 100) sleep 50` — a 5s wall-clock budget — and falling out of it returned the
    // status of a HALF-FINISHED session. Under `--parallel` the suite oversubscribes the machine (measured:
    // 31 deno processes on 18 cores, and this test file starved for over 2 minutes), so the budget expired
    // routinely and the assertions then compared a real count against a settled-state expectation. The
    // failure read "the count is 1, expected 0" — indistinguishable from a genuine defect, and a DIFFERENT
    // test in this file failed on each run, which is what a shared-timeout artefact looks like.
    //
    // Generous because it is a CEILING, not a delay: it returns the moment the status settles, so the
    // common case is unchanged and only a starved machine uses the slack.
    const deadline = Date.now() + 60_000;
    while (root.status !== "parked" && root.status !== "idle") {
      if (Date.now() > deadline) {
        throw new Error(
          `the session never settled: status stuck at "${root.status}" after 60s. ` +
            `That is a HANG or a starved machine, not a wrong count — assert nothing about it.`,
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return { before, status: systemStatus(session)!, session };
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
}

Deno.test("status: nothing to report before the conversation starts", async () => {
  // `rollout.root` is undefined until `start()` — the same absence that used to crash `result()`.
  // A row of zeroes for a session you have not spoken in is worse than no row.
  const { before } = await statusAfter([{ final: "hi" }]);
  assertEquals(before, undefined);
});

Deno.test("status: a repl the agent named is a repl the row counts", async () => {
  // Each repl is a subprocess charged to the same budget children are (loom-design §4), so the
  // count and the budget have to move together or the row cannot explain a refused spawn.
  const { status } = await statusAfter([
    { tool: "repl_run", args: { code: "return 1" } },
    { tool: "repl_run", args: { code: "x = 1", name: "build", create: true } },
    { final: "two repls", usage: { input: 40_000, output: 500, cacheRead: 8_000 } },
  ]);
  assertEquals(status.repls, 2, "the default one and the one it named");
  assertEquals(status.procsUsed, 2, "both charged to the budget");
  assertEquals(status.procBudget, 24);
  // Context is what the LAST call paid for, cache included — the number compaction reasons about.
  assertEquals(status.context, 48_000, "input + cacheRead, not input alone");
  // `idle`, not `parked`: the root has handed off AND its whole subtree is quiet, which is the
  // reapable, rollout-ending state. The row said "parked" here for as long as it existed only
  // because it printed a word derived from the CLI's `busy` flag instead of the status it was
  // handed — so it could not say `idle` even when that was the truth. It agrees with describe() now.
  // The cache share appears BECAUSE this turn reported cache traffic: 8,000 read and nothing written is
  // 100%, and the write parenthetical is dropped when there is no write to report.
  assertEquals(
    formatStatus(status),
    // On two source lines so the ctx pair does not share one with the CACHE share's `%`.
    "  idle · 2 repls · procs 2/24 · ctx 48.0k/120k" +
      " · cache 100%",
  );
});

Deno.test("status: the row reports the cache SHARE and what was written into it", async () => {
  // Added the day the compaction fork was found writing ~200k tokens per run and reading 3% of them, after
  // months in which the numbers were collected and never shown. The share is health — a fall means a prompt
  // change started invalidating the prefix — and the write is the BILL, at 1.25x, which is exactly what a
  // miss costs. See tracking:compaction-fork-misses-the-prompt-cache.
  const { status } = await statusAfter([
    {
      final: "paid for both",
      usage: { input: 1_000, output: 10, cacheRead: 8_000, cacheWrite: 2_000 },
    },
  ]);
  assertEquals(status.cacheRead, 8_000);
  assertEquals(
    status.cacheWrite,
    2_000,
    "a write is accumulated now, not merely folded into context",
  );
  assertEquals(status.context, 11_000, "input + read + write is what the model actually read");
  const row = formatStatus(status);
  assertStringIncludes(row, "cache 80% (wrote 2.0k)");

  // NOTHING to report stays silent rather than saying "cache 0%": a scripted run, or a provider with no
  // prompt caching, would otherwise grow a number that is about loom's test fixtures.
  const quiet = await statusAfter([{ final: "no usage at all" }]);
  assert(!formatStatus(quiet.status).includes("cache"), formatStatus(quiet.status));
});

Deno.test("status: a stopped repl stops being counted", async () => {
  // The row is about what is HELD, not what has happened: `repl_stop` frees a process and the
  // next spawn depends on the row agreeing.
  //
  // It also pins the lazy-creation surprise. A repl exists because an exec NAMED it, so a session
  // that only ever used 'build' and stopped it holds nothing at all — not one leftover default.
  const { status } = await statusAfter([
    { tool: "repl_run", args: { code: "x = 1", name: "build", create: true } },
    { tool: "repl_stop", args: { name: "build" } },
    { final: "done" },
  ]);
  assertEquals(status.repls, 0, "the only repl was stopped, and 'repl' was never created");
  assertEquals(status.procsUsed, 0);
  assertEquals(
    formatStatus(status),
    "  idle",
    "nothing held, so only the one word that is always worth printing",
  );
});

Deno.test("status: a live sub-agent is counted, a finished one is not", () => {
  // `terminal` is the distinction: a finished worker is a RECORD and holds no process. Counting
  // records would report load that has already gone, which is the opposite of useful.
  //
  // This used to spawn a code worker. Those are gone — `sh` covered every measured use of
  // `spawn_exec`, and `spawn_deno` was never called once in any trace — so a sub-agent is the only
  // child there is to count.
  return statusAfter([
    {
      tool: "repl_run",
      args: {
        code: "await startWorker.agent('helper', '.', 'wait for instructions'); return 'spawned'",
      },
    },
    { final: "spawned" },
  ]).then(({ status }) => {
    assertEquals(status.agents, 1, "the helper is live");
    // Its budget is DEFAULT_SUB_BUDGET (3), on top of the repl that spawned it.
    assertEquals(status.procsUsed, 4, "repl + the sub-agent's 3");
    assert(formatStatus(status).includes("1 sub-agent"), formatStatus(status));
  });
});
Deno.test("status: the context row always has its mark, because a run cannot be without one", async () => {
  // This was "compaction disabled means no denominator": `--max-context 0` left `contextLimit` at 0
  // and the row printed a bare `ctx 900` — which was the ONLY visible sign that the run would grow
  // until the provider refused it. That mode is gone (audit item 9: 0 is refused at the door, and the
  // option is required), so the row it produced can no longer be produced, and the branch in
  // `formatStatus` that dropped the mark went with it. The PERCENTAGE went separately and by choice
  // (2026-10-10, Xiaohu), on both rows at once, which is why what this test pins is only the mark.
  //
  // Pinned here rather than on a hand-built `SystemStatus`, because the fact being tested is about the
  // PRODUCER: `contextLimit` comes from `Session.contextLimit`, and a session cannot be opened without
  // a positive window. `compact_test.ts` pins the refusal itself, at both doors.
  //
  // A turn that answered without running anything, so context is the only thing there is to report.
  const { status } = await statusAfter([{ final: "hi", usage: { input: 900, output: 10 } }]);
  assertEquals(status.contextLimit, 120_000);
  assertEquals(status.repls, 0);
  assertEquals(formatStatus(status), "  idle · 0 repls · procs 0/24 · ctx 900/120k");
});

Deno.test("status: my own live exec is ME running, not a descendant working", async () => {
  // Reported from the CLI: "parked · 3 repls · procs 4/24" while the agent was running commands and
  // producing output. `parked` is documented as "I stopped producing, but a DESCENDANT is still
  // working", so reporting it for a promoted exec of the worker's OWN blamed that work on a child
  // that may not even exist.
  //
  // `#quiet()` already consulted `hasLiveWork`, so this never wrongly read `idle` and the reaper was
  // always safe. The gap was the fall-through: anything not idle became parked, and nothing routed a
  // live exec of my own back to `running`.
  //
  // TWO things make this test real rather than vacuous, both learned by getting them wrong. The
  // window needs an EMPTY input queue: while a message is queued, `status` already returns "running"
  // from the branch above, so an assertion sampled then passes whatever this fix does — the first
  // version of this test survived deleting the line it was written for. And the agent must be woken
  // by something that is not the user, because a turn that simply ends leaves the rollout finished
  // with no second turn to promote an exec. A shell worker whose line lands after the handoff does
  // both, which is how the reported session was shaped. Measured: 10 bad samples without the fix, 0
  // with it.
  const workdir = await scratchDir("loom-live-");
  const file = `${workdir}/script.json`;
  await Deno.writeTextFile(
    file,
    JSON.stringify([
      {
        tool: "repl_run",
        args: {
          code: 'await startWorker.shell("tick", "sh -c \'sleep 4; echo LATE\'"); return 1;',
        },
      },
      { final: "parked, waiting for the tick" },
      {
        tool: "repl_run",
        args: { code: "await new Promise((r) => setTimeout(r, 6000)); return 2;" },
      },
      { final: "done" },
    ]),
  );
  const session = await Session.open({
    workdir,
    provider: `scripted:${file}`,
    task: "",
    mode: "interactive",
    maxContext: 120_000,
    maxProcesses: 24,
  });
  try {
    const root = session.start();
    session.send("go");
    let sawWindow = false;
    for (let i = 0; i < 160; i++) {
      await new Promise((r) => setTimeout(r, 100));
      // deno-lint-ignore no-explicit-any
      const w = root as any;
      if (!w.hasLiveWork || (w.inputQueue?.length ?? 0) > 0) continue;
      sawWindow = true;
      // EITHER WORKING WORD will do, and that is not laxity: this test is about `parked`, which
      // blames my own exec on a descendant. Since 2026-09-23 `thinking` shadows `running` whenever a
      // provider call is open (`AgentWorker.thinking`), and whether one happens to be open at the
      // instant this samples is timing — the scripted provider answers synchronously, so in practice
      // it is `running`, but pinning that would be pinning the fixture. Both words say "I am
      // working"; the mid-exec count below says the subprocess is mine either way.
      assert(
        root.status === "running" || root.status === "thinking",
        `my own promoted exec is me working — parked would blame it on a descendant (got ${root.status})`,
      );
      assertStringIncludes(formatStatus(systemStatus(session)!), "mid-exec");
      assertEquals(formatStatus(systemStatus(session)!).includes("parked"), false);
      break;
    }
    assert(sawWindow, "never caught a live exec with an empty queue, so this proved nothing");
  } finally {
    await session.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

Deno.test("status: a live provider call wins the word, even while a repl is mid-exec", async () => {
  // THE PRECEDENCE, and it is the opposite of the one this file was written under — Xiaohu's call,
  // 2026-09-23 (`tracking:thinking-is-masked-by-any-busy-repl`).
  //
  // `AgentWorker.thinking` used to return false whenever ANY repl was busy, on the grounds that saying
  // "thinking" would hide the subprocess holding the run alive. But a repl still busy WHILE a provider
  // call is open has been PROMOTED: nothing in the turn is waiting on it, its value arrives later as a
  // `[loom] repl:<name>` message, and the thing the user's patience is being spent on is the call. So
  // `running` described what was blocking nothing and hid what was.
  //
  // NOTHING IS HIDDEN BY THE NEW RULE, which is what makes it safe rather than a matter of taste: the
  // busy subprocess is reported as its own FIELD, not by the word — the row says "2 repls (1 mid-exec)"
  // beside the status, and `cli/status.ts` spells it "mid-exec" precisely because `running` was already
  // taken by the word. Both halves are asserted below, so neither can be lost without this failing.
  //
  // WHY THIS WINDOW WAS UNREACHABLE for three earlier attempts (the comment in `rollout_surface_test.ts`
  // this replaces): a scripted provider returns synchronously, so `#inFlight` is never open at a
  // sampleable moment. It takes both halves — two execs in ONE turn, so the fast one's answer promotes
  // the slow one (`#answeredThisTurn`), and a provider that HOLDS the next call open until the test has
  // looked.
  const workdir = await scratchDir("loom-shadow-");
  let release!: () => void;
  const looked = new Promise<void>((r) => release = r);
  let calls = 0;
  const provider: Provider = {
    attachmentLimits: TEST_LIMITS,
    generate(): Promise<AssistantTurn> {
      calls++;
      if (calls === 1) {
        return Promise.resolve({
          text: "",
          toolCalls: [
            { id: "fast", name: "repl_run", arguments: { code: "return 'fast'" } },
            {
              id: "slow",
              name: "repl_run",
              arguments: {
                name: "slow",
                create: true,
                code: "await new Promise((r) => setTimeout(r, 4000)); return 'slow';",
              },
            },
          ],
        });
      }
      // THE WINDOW: held open until the assertions have sampled it.
      return looked.then(() => ({ text: "done", toolCalls: [] }));
    },
  };
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "hold a call open over a promoted exec",
    provider,
    // The promotion seam: look every 100 ms, so the slow exec is promoted at its first look after the
    // fast one answered rather than at `REPL_MAX_WAIT_MS`.
    replWaitMs: 100,
    maxProcesses: 8,
    rolloutTtlSec: 300,
  });
  const fake = (r: Rollout) => ({ rollout: r, contextLimit: 120_000 }) as unknown as Session;
  const running = rollout.run();
  try {
    // Two samples, because a precedence has two directions and one of them is the over-tightening
    // mistake: a repl busy with NO call open must still read `running`, or `thinking` has swallowed a
    // state it does not describe.
    let noCall: SystemStatus | undefined;
    let midCall: SystemStatus | undefined;
    let elapsed: number | undefined;
    const deadline = Date.now() + 60_000;
    while (!midCall) {
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 20));
      const root = rollout.root;
      if (!(root instanceof AgentWorker)) continue;
      const s = systemStatus(fake(rollout));
      // `running` here is the row's mid-exec count: no live exec means this is not the window.
      if (!s || !s.running) continue;
      if (root.thinkingSec === undefined) {
        noCall ??= s;
        continue;
      }
      elapsed = root.thinkingSec;
      midCall = s;
    }
    release();

    assert(
      noCall,
      "never sampled a live exec with NO call open, so the other direction is unproven",
    );
    assertEquals(
      noCall.status,
      "running",
      "a busy repl and no call open is `running`: thinking must not swallow a state with nothing in flight",
    );
    assert(midCall, "never caught a live exec WITH a call open, so this test proved nothing");
    assertEquals(
      midCall.status,
      "thinking",
      "a call in flight is what the turn is waiting on; a promoted exec is not",
    );
    assertEquals(midCall.running, 1, "and the mid-exec repl is still counted — nothing is hidden");
    // AT MOST ONE CLOCK PER REPL, and this window has one of each: the slow repl is mid-exec, the
    // default one answered and went quiet. `busyForSec` while running, `idleForSec` while not — the
    // key names the meaning, so a number cannot be read as the other thing
    // (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable).
    const byName = new Map(
      (rollout.root as AgentWorker).repls.map((r) => [r.name, r]),
    );
    const slow = byName.get("slow")!;
    const quiet = byName.get("default")!;
    assertEquals(typeof slow.busyForSec, "number", "the live exec has an age");
    assertEquals(
      slow.idleForSec,
      undefined,
      "a repl with a live exec is not idle, in either direction",
    );
    assertEquals(typeof quiet.idleForSec, "number", "the one that answered is timed by staleness");
    assertEquals(quiet.busyForSec, undefined, "and has no exec to be the age of");
    // Not yet on the row: the age is young, and `SLOW_EXEC_SEC` keeps a ticking digit out of normal work.
    assertEquals(midCall.execSec, undefined, "a seconds-old exec is not news");
    assertStringIncludes(
      formatStatus(midCall),
      "(1 mid-exec)",
      "the subprocess is reported by its own field, which is what makes the word safe to give away",
    );
    // THE HARM THE BUG DOC RECORDS: past `QUIET_WAIT_SEC` the row prints the elapsed counter and the
    // way out, and with a repl busy that read "running 143s — Ctrl-C to abandon" — a hint that named
    // the wait but blamed it on the subprocess, which is not what Ctrl-C abandons.
    //
    // `waitingSec` is forced rather than waited out: the 20 s threshold is pinned in `status_test.ts`,
    // and the clock behind it is `thinkingSec`, asserted here to be RUNNING in exactly this window —
    // a repl mid-exec does not stop it, so crossing the threshold is a matter of time and not of
    // precedence. What only the tree can say is which WORD the counter ends up qualifying.
    assert(
      elapsed !== undefined && elapsed >= 0,
      "the elapsed clock must run while a repl is mid-exec, or the counter can never appear",
    );
    assertStringIncludes(
      formatStatus({ ...midCall, waitingSec: 143 }),
      "thinking 143s — Ctrl-C to abandon",
    );
    assertStringIncludes(formatStatus({ ...midCall, waitingSec: 143 }), "(1 mid-exec)");
  } finally {
    release();
    await running.catch(() => {});
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------------
// THE AGENT COUNT AND ITS CACHE CARD — the projection loombot pushes (`loombot/agent_stats.ts`): the arithmetic,
// and the count moving through a REAL rollout when a sub-agent starts, ends and is purged. Here rather than
// in a file of its own because it is the same kind of projection as the status row above, and a new file
// would cost the fast lane a compile it has no headroom for.

Deno.test("cache rate: reads over ALL input (reads + writes + uncached), summed before dividing", () => {
  // Agent A: 800 read, 100 written, 100 uncached -> 800/1000. Agent B: 30 read, 0 written, 70 uncached.
  assertEquals(cacheRate([{ cacheRead: 800, cacheWrite: 100, input: 100 }]), 0.8);
  assertEquals(cacheRate([{ cacheRead: 30, cacheWrite: 0, input: 70 }]), 0.3);
  // Two requests of one agent sum first: (800+30) / (1000+100).
  assertAlmostEquals(
    cacheRate([{ cacheRead: 800, cacheWrite: 100, input: 100 }, {
      cacheRead: 30,
      cacheWrite: 0,
      input: 70,
    }])!,
    830 / 1100,
  );
  // A write alone is cache ACTIVITY with no hit: 0%, not a dash.
  assertEquals(cacheRate([{ cacheRead: 0, cacheWrite: 500, input: 10 }]), 0);
});

Deno.test("cache rate: a provider that reports no cache fields is null (drawn —), never 0", () => {
  assertEquals(cacheRate([{ cacheRead: 0, cacheWrite: 0, input: 5000 }]), null);
  assertEquals(cacheRate([]), null);
});

/** A worker-shaped record, enough for `agentStats`. */
function fakeWorker(
  id: string,
  name: string,
  u: { input: number; cacheRead: number; cacheWrite: number } | undefined,
  o: { terminal?: boolean; kind?: "agent" | "shell"; status?: string } = {},
) {
  return {
    id,
    name,
    kind: o.kind ?? "agent",
    status: o.status ?? (o.terminal ? "stopped" : "idle"),
    terminal: !!o.terminal,
    usage: u && { turns: 1, output: 0, lastInput: 0, llmMs: 0, execMs: 0, ...u },
  } as unknown as Worker;
}

Deno.test("compaction: ONE token-weighted rate across all compactions, not the mean of their percentages", () => {
  // Compaction 1: 10 tokens, 0% hit. Compaction 2: 990 read of 1000, 99%. Mean of percentages = 49.5%;
  // token-weighted = 990 / 1010 = 98.0%. The two DIFFER, and the weighted one is what is reported.
  const workers = new Map<string, Worker>([
    ["w-1", fakeWorker("w-1", "root", { input: 50, cacheRead: 50, cacheWrite: 0 })],
    [
      "w-2",
      fakeWorker("w-2", "w-2", { input: 10, cacheRead: 0, cacheWrite: 0 }, { terminal: true }),
    ],
    [
      "w-3",
      fakeWorker("w-3", "w-3", { input: 10, cacheRead: 990, cacheWrite: 0 }, { terminal: true }),
    ],
  ]);
  const s = agentStats({ workers, retiredAgents: [], compactorIds: new Set(["w-2", "w-3"]) });
  assertEquals(s.compaction.count, 2);
  assertAlmostEquals(s.compaction.cache!, 990 / 1010);
  assert(
    Math.abs(s.compaction.cache! - 0.495) > 0.4,
    "the weighted rate is not the average of percentages",
  );
  // Compactors are their own line, not agents in the count or the list.
  assertEquals(s.live, 1);
  assertEquals(s.agents.map((a) => a.name), ["root"]);
});

Deno.test("agent stats: live first then ended, shells ignored, no-cache agents null, no compactions said so", () => {
  const workers = new Map<string, Worker>([
    ["w-1", fakeWorker("w-1", "root", { input: 100, cacheRead: 800, cacheWrite: 100 })],
    [
      "w-2",
      fakeWorker("w-2", "done-kid", { input: 70, cacheRead: 30, cacheWrite: 0 }, {
        terminal: true,
      }),
    ],
    [
      "w-3",
      fakeWorker("w-3", "live-kid", { input: 400, cacheRead: 0, cacheWrite: 0 }, {
        status: "running",
      }),
    ],
    ["w-4", fakeWorker("w-4", "sh", undefined, { kind: "shell", status: "running" })],
  ]);
  const s = agentStats({ workers, retiredAgents: [], compactorIds: new Set() });
  assertEquals(s.live, 2, "root + live-kid; the ended child and the shell are not counted");
  assertEquals(s.agents, [
    { name: "root", status: "idle", ended: false, cache: 0.8 },
    { name: "live-kid", status: "running", ended: false, cache: null },
    { name: "done-kid", status: "stopped", ended: true, cache: 0.3 },
  ]);
  assertEquals(s.compaction, { count: 0, cache: null });
});

/**
 * THE POPUP IS NOT THE RUN'S HISTORY (Xiaohu, 2026-10-05). The card listed every agent the run had ever
 * had -- 16 rows, 13 of them ended, under a footer reading "4 agents" -- while the count, the CLI's tree
 * and status.ts all speak of what is LIVE. The payload now carries at most ENDED_AGENTS_SHOWN ended rows
 * and COUNTS the rest, so every reader of the projection agrees about the cut.
 *
 * MUTANTS, each fails below: raise ENDED_AGENTS_SHOWN to 100 (gone-3 and gone-2 become rows and the
 * summary number drops); delete the cap (all six are rows, and it is 0); count the hidden ones into
 * `live` (the one number this change was told not to touch).
 */
Deno.test("agent stats: the ended rows are capped, and the rest are one number", () => {
  const workers = new Map<string, Worker>([
    ["w-1", fakeWorker("w-1", "root", { input: 100, cacheRead: 800, cacheWrite: 100 })],
    [
      "w-2",
      fakeWorker("w-2", "live-kid", { input: 10, cacheRead: 0, cacheWrite: 0 }, {
        status: "running",
      }),
    ],
  ]);
  // A retired record is one the rollout PURGED; its usage is the same shape a live worker's is.
  const usage = fakeWorker("r", "r", { input: 10, cacheRead: 0, cacheWrite: 0 }).usage!;
  const gone = (n: number) => ({
    id: "r-" + n,
    name: "gone-" + n,
    status: "stopped" as const,
    compactor: false,
    usage,
  });
  // SIX ended, oldest first: the tail is the most recent, so gone-4..gone-6 are the rows that stay.
  const s = agentStats({
    workers,
    retiredAgents: [1, 2, 3, 4, 5, 6].map(gone),
    compactorIds: new Set(),
  });
  assertEquals(s.live, 2, "the count beside ctx is LIVE agents, and this change does not touch it");
  assertEquals(
    s.agents.map((a) => a.name),
    ["root", "live-kid", "gone-4", "gone-5", "gone-6"],
    "the root, the live child, and the three most recently ended",
  );
  assertEquals(s.endedEarlier, 3, "and the rest are the summary row's number");
  assert(
    !s.agents.some((a) => a.name === "gone-3"),
    "the 4th ended one is NOT a row: " + s.agents.map((a) => a.name).join(","),
  );

  // A RUN THAT JUST FITS: three ended rows, and nothing for a summary row to say.
  const fits = agentStats({ workers, retiredAgents: [1, 2, 3].map(gone), compactorIds: new Set() });
  assertEquals(fits.agents.map((a) => a.name), ["root", "live-kid", "gone-1", "gone-2", "gone-3"]);
  assertEquals(fits.endedEarlier, 0, "nothing to account for");

  // THE ROOT IS NEVER WHAT GETS CUT. Normally live, but a stopped session leaves an ended root, and it
  // must still be a row -- and not at the price of one of the three ended ones.
  const stoppedRoot = agentStats({
    workers: new Map<string, Worker>([
      ["w-1", fakeWorker("w-1", "root", undefined, { terminal: true })],
    ]),
    retiredAgents: [1, 2, 3, 4].map(gone),
    compactorIds: new Set(),
    root: fakeWorker("w-1", "root", undefined, { terminal: true }) as unknown as AgentWorker,
  });
  assertEquals(
    stoppedRoot.agents.map((a) => a.name),
    ["root", "gone-2", "gone-3", "gone-4"],
    "the ended root first, then the three most recent",
  );
  assertEquals(stoppedRoot.endedEarlier, 1, "gone-1 is the one inside the number");
});

/**
 * THROUGH A REAL ROLLOUT: the count goes 1 -> 2 when a sub-agent is spawned and back to 1 when it ends,
 * and the ended child stays on the card — also after `purge` has dropped its record.
 */
Deno.test("agent stats: a real rollout counts a sub-agent in when it starts and out when it ends", async () => {
  const workdir = await scratchDir("loom-agentstats-");
  let release!: () => void;
  const held = new Promise<void>((r) => release = r);
  const provider: Provider = {
    attachmentLimits: TEST_LIMITS,
    generate(messages: ChatMessage[]): Promise<AssistantTurn> {
      const kid = JSON.stringify(messages).includes("KIDTASK");
      const usage = kid
        ? { input: 70, output: 1, cacheRead: 30 }
        : { input: 100, output: 1, cacheRead: 800, cacheWrite: 100 };
      // The kid is HELD mid-call until the test has seen it live; the root answers at once.
      const turn = { text: "ok", toolCalls: [], usage };
      return kid ? held.then(() => turn) : Promise.resolve(turn);
    },
  };
  const rollout = new Rollout({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir,
    task: "say ok",
    provider,
    mode: "interactive",
    maxProcesses: 8,
    rolloutTtlSec: 60,
  });
  const until = async (what: string, ok: () => boolean) => {
    const deadline = Date.now() + 20_000;
    while (!ok()) {
      if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  try {
    const root = rollout.start();
    await until("the root to answer", () => root.usage.turns > 0);
    assertEquals(agentStats(rollout).live, 1, "the root alone");

    const kid = await rollout.spawn({ name: "kid", task: "KIDTASK" }, root);
    const during = agentStats(rollout);
    assertEquals(during.live, 2, "the sub-agent is counted the moment it starts");
    assertEquals(during.agents.map((a) => [a.name, a.ended]), [["root", false], ["kid", false]]);

    release();
    await until("the kid to finish its turn", () => (kid.usage?.turns ?? 0) > 0);
    await kid.stop();
    const after = agentStats(rollout);
    assertEquals(after.live, 1, "an ENDED sub-agent is not counted");
    assertEquals(after.agents.map((a) => [a.name, a.ended]), [["root", false], ["kid", true]]);
    assertEquals(after.agents[0].cache, 0.8);
    assertEquals(after.agents[1].cache, 0.3, "and its cache rate stays on the card");

    await rollout.purge(kid);
    const purged = agentStats(rollout);
    assertEquals(purged.live, 1);
    assertEquals(
      purged.agents.map((a) => [a.name, a.ended, a.cache]),
      [["root", false, 0.8], ["kid", true, 0.3]],
      "a PURGED agent is still an agent of this run",
    );
  } finally {
    release();
    await rollout.close();
    await Deno.remove(workdir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
