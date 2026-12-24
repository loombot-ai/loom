/**
 * A run with no more input coming (`endOnIdle`, which `Session.end()` sets) ends once its last turn is
 * answered, even while a repl exec of its own, or a child it delegated to, is still going.
 *
 * A promoted exec counts as live work (its value must be able to wake the run for one more turn), so
 * `endOnIdle` alone would park such a run for ever when the exec never settles; the quiescence grace in
 * `Worker.read()` is what ends it.
 *
 * Every test here fails on a clock it names (`bounded` below) rather than hanging: this defect's own
 * failure mode is a process that never returns, and loom has no clock of its own for it.
 */
import { assertEquals } from "@std/assert";
import { RoutedProvider, run, type Step, testProvider } from "./rollout_fixtures.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd } from "./fixtures/scratch.ts";

/** The grace both tests run under. Short enough to be free, long enough to be a window. */
const GRACE_MS = 400;

/** THE RED BOUND for an in-process run: one that never returns FAILS here, naming the bound, instead of hanging. */
async function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let bound: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, no) =>
        bound = setTimeout(
          () => no(new Error(`the run did not return within ${ms} ms — it is wedged`)),
          ms,
        )
      ),
    ]);
  } finally {
    clearTimeout(bound);
  }
}

Deno.test("a run whose last turn is answered ends while its own exec is still going", async () => {
  // THE STATE AT THE MOMENT THE LOOP ENDED, read before `close()`: after it, the repls are gone and the
  // assertion below could not tell "the run ended while the exec was going" from "the exec finished first
  // and the run ended normally" — a test that would pass for the wrong reason.
  let replsWhenTheLoopEnded: { name: string; running: boolean }[] | undefined;
  const { result, rollout } = await bounded(
    run([
      {
        tool: "repl_run",
        args: {
          code: "await new Promise(() => {}); return 'never';",
          name: "slow",
          create: true,
        },
      },
      { final: "done" },
    ], {
      replWaitMs: 100,
      // The hang backstop SHORT, so the exec is promoted at 300ms rather than at `REPL_MAX_WAIT_MS`
      // (120s). What is pinned is the ending, not the wait window, and 120s of promotion is not a test.
      replMaxWaitMs: 300,
      afterStart: (worker) => {
        void worker.done.then(() => {
          replsWhenTheLoopEnded = worker.repls.map((r) => ({ name: r.name, running: r.running }));
        });
      },
      rollout: { quiesceGraceMs: GRACE_MS },
    }),
    20_000,
  );

  assertEquals(result.exitCode, 0, "an answered run is exit 0, however its exec ended");
  assertEquals(result.finalText.trim(), "done", "the answer the run had already produced");
  // ...and it really was still going, or the two assertions above are about a run that had nothing left.
  assertEquals(
    replsWhenTheLoopEnded,
    [{ name: "slow", running: true }],
    "the exec must still be mid-exec when the loop ends, or nothing was pinned",
  );
  // AND THE TREE WENT WITH IT. `run()` returns only after `close()`, which is the fixture's `finally`
  // — the same path `main.ts` takes (`session.close()` in ITS `finally`) — so the abandoned exec's
  // process is gone rather than left behind the way a killed run leaves one.
  assertEquals(rollout.root?.repls.length, 0, "close() stops what the run left");
});

/**
 * The same park with a live CHILD instead of an exec: a shell worker whose program is alive and silent
 * reports `running` until it exits, and a child spawned from a repl has no clock of its own unless the
 * spawner passed `ttlSec`. A live child is inside the grace, and the waker survives it:
 * `#parkUntilReady` still settles on a message, so a child that speaks inside the window wakes the run
 * for one more turn. Both halves are pinned below.
 */
Deno.test("a run whose last turn is answered ends while a CHILD is still alive", async () => {
  // THE STATE AT THE MOMENT THE LOOP ENDED, read before `close()`: after it the workers are gone, and
  // the assertion below could not tell "the run ended with the child still going" from "the child had
  // finished and the park was idle" — a test that would pass for the wrong reason.
  let childrenWhenTheLoopEnded: { name: string; kind: string; status: string }[] | undefined;
  const { result } = await bounded(
    run([
      {
        tool: "repl_run",
        args: { code: "await startWorker.shell('bg', 'sleep 100000'); return 'bg started';" },
      },
      { final: "done" },
    ], {
      afterStart: (worker) => {
        void worker.done.then(() => {
          childrenWhenTheLoopEnded = worker.children.map((c) => ({
            name: c.name,
            kind: c.kind,
            status: c.status,
          }));
        });
      },
      rollout: { quiesceGraceMs: GRACE_MS },
    }),
    20_000,
  );

  assertEquals(result.exitCode, 0, "an answered run is exit 0, whatever it left alive");
  assertEquals(result.finalText.trim(), "done", "the answer the run had already produced");
  // ...and the child really was alive and non-idle, or the assertions above are about a run that had
  // nothing left under it.
  assertEquals(
    childrenWhenTheLoopEnded,
    [{ name: "bg", kind: "shell", status: "running" }],
    "the child must still be going when the loop ends, or nothing was pinned",
  );
});

Deno.test("a child that speaks inside the grace still wakes the run for one more turn", async () => {
  const { result } = await bounded(
    run([
      {
        // ALIVE, SPEAKS once at ~0.5s, then stays alive and SILENT — so the one message this run can be
        // woken by is the child's line. It deliberately does not exit: a shell worker hands off again when
        // its program ends, so a child that exited would buy a second turn and the answer below would no
        // longer say which wake it came from.
        tool: "repl_run",
        args: {
          code:
            "await startWorker.shell('bg', 'sleep 0.5; echo HELLO; sleep 100000'); return 'bg started';",
        },
      },
      { final: "first answer" },
      { final: "after the child spoke" },
    ], {
      // The grace OUTLASTS the child's silence, so the third turn can only come from its message: with
      // the wake broken the run still ends, at ~3 s, on the first answer — the assertion on `finalText`
      // is what fails, and 20 s is the outer red bound that says the run returned at all.
      rollout: { quiesceGraceMs: 3_000 },
    }),
    20_000,
  );

  assertEquals(result.exitCode, 0, "the child spoke, the run answered again, and it ended on that");
  assertEquals(
    result.finalText.trim(),
    "after the child spoke",
    "the child's handoff must buy one more turn, not be swallowed by the grace",
  );
});

/**
 * The grace the sub-agent test below runs under. Its gate holds the answer that ends the run until the
 * child exists, so this grace covers nothing but the ending itself and can be small. (The shipped number
 * is `QUIESCE_GRACE_DEFAULT_MS`, 120 s; this is a test seam.)
 */
const SUB_AGENT_GRACE_MS = 50;

/**
 * How long the gate waits for that child before letting the run end anyway: a hang detector, not a
 * measurement. The wait returns the moment the child exists (about 1 s under load), and 20 s stays well
 * inside the fixture's own 300 s backstop, so a spawn that never completes is a named red.
 */
const SUB_AGENT_SPAWN_CEILING_MS = 20_000;

/**
 * The other kind of child, because the rule is about the state and not the class: a sub-agent parked
 * on its own promoted exec is `running` and one awaiting the model is `thinking`, and a run that has
 * answered must not wait for either for ever. This one is delegated, answers nothing, and leaves an exec
 * of its own mid-flight.
 *
 * The ending is driven by clocks (the exec's promotion backstop, the grace) while the child's arrival is
 * an event with nothing bounding it, so the gate below makes the ending wait for the child.
 */
Deno.test("a SUB-AGENT that never reports is inside the same grace", async () => {
  // WHAT THE RUN ENDED WITH, read at that moment and not after `close()`, for the reason the test
  // above gives: after it the tree is gone, and the assertion could not tell "the run ended with the
  // child still going" from "the grace was left covering nothing".
  let childrenWhenTheLoopEnded: { name: string; kind: string; status: string }[] | undefined;
  // THE ROOT, for the gate: the provider is handed to `run()` before the root exists, so the one thing
  // it needs from the run is filled in at the seam the fixture offers for exactly this.
  let root: { children: { name: string; terminal: boolean; status: string }[] } | undefined;
  // WHAT THE WAIT SAW — how long the child took to appear, or the wait's own message when it never did.
  // Only ever read on a red, and it is the first thing a reader of one needs.
  let waited = "the gate never ran";
  // THE TWO SCRIPTS, keyed by the task whose messages they answer. `routes` builds this same
  // `RoutedProvider` inside the fixture; it is built here because the PROVIDER is the seam this test
  // needs — an answer with no tool call is the only thing that ends a turn, and that is where an
  // ending can be held back.
  const rootScript: Step[] = [
    {
      tool: "repl_run",
      args: { code: "await startWorker.agent('sub', '.', 'hold this'); return 'delegated';" },
    },
    { final: "done" },
  ];
  const routed = new RoutedProvider({
    // The same array is handed to `run()` below, which is the fixture's signature; the provider here
    // is the one this run answers from.
    "do the thing": rootScript,
    // THE CHILD'S OWN TURNS, keyed by a string in its task, so the two agents do not race for one
    // script: one repl exec that never settles, in a repl of its own.
    "hold this": [
      {
        tool: "repl_run",
        args: {
          code: "await new Promise(() => {}); return 'never'",
          name: "stuck",
          create: true,
        },
      },
    ],
  });
  // THE GATE. An answer with no tool call ends the root's turn, so it is not produced until the child
  // EXISTS AND IS GOING, read with the report's own predicate (`!terminal && !== "idle"`). The promotion
  // backstop (`replMaxWaitMs`, 300 ms) hands the turn back while `startWorker.agent` is still inside the
  // parent's repl, so without the gate the run can end before the child exists. The ceiling's message is
  // kept for the assertion below rather than thrown, so a red names what was waited for and the tree.
  const gated = testProvider({
    async generate(messages: unknown[]) {
      const answer = await routed.generate(messages);
      if (answer.toolCalls?.length) return answer;
      const w = root;
      if (!w) return answer;
      const t0 = Date.now();
      try {
        await until(
          "the sub-agent the root delegated to to EXIST and be going",
          () => w.children.some((c) => c.name === "sub" && !c.terminal && c.status !== "idle"),
          () => "children: " + JSON.stringify(w.children.map((c) => c.name + ":" + c.status)),
          SUB_AGENT_SPAWN_CEILING_MS,
        );
        waited = "the child was going after " + (Date.now() - t0) + "ms";
      } catch (e) {
        waited = e instanceof Error ? e.message : String(e);
      }
      return answer;
    },
  });
  const { result } = await bounded(
    run(rootScript, {
      // The root's park is what is being measured, so the child may park too; it only has to be non-idle,
      // which live work of its own makes true within its first turn. Both waits stay SHORT so that every run
      // exercises the PROMOTED path; with the gate the ending does not race them.
      replWaitMs: 100,
      replMaxWaitMs: 300,
      afterStart: (worker) => {
        root = worker;
        void worker.done.then(() => {
          childrenWhenTheLoopEnded = worker.children.map((c) => ({
            name: c.name,
            kind: c.kind,
            status: c.status,
          }));
        });
      },
      // THE RED BOUND is the 8 s below: the run is over in 730-860 ms when the grace fires (measured).
      rollout: { quiesceGraceMs: SUB_AGENT_GRACE_MS, provider: gated },
    }),
    8_000,
  );

  assertEquals(result.exitCode, 0, "an answered run is exit 0, whatever child it left");
  // ...and the child really was there and still going when the loop ended, which is the state the
  // grace exists for. Without this, the assertion below could pass on a run that had nothing left.
  assertEquals(
    childrenWhenTheLoopEnded,
    [{ name: "sub", kind: "agent", status: "running" }],
    "the delegated child must still be going when the run ends — " + waited,
  );
  // WHAT THE RUN SAID LAST IS NOT ASSERTED HERE, deliberately: a sub-agent HANDS OFF as it parks, and
  // every one of those handoffs is a message that buys the root another turn — the waker, working. So
  // the root's script can run out before the run ends, and the ending is what this test is about.
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
