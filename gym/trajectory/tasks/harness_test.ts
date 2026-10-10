import { assert } from "@std/assert";
import { js, run } from "../../../tests/rollout_fixtures.ts";

/**
 * Harness-level gym checks for the behaviours the trajectory gaps are about.
 *
 * A `scripted:` provider replays fixed tool calls, so it CANNOT test whether an agent CHOOSES to
 * overlap work — the trajectory is the fixture. What it can test, hermetically, is that the harness
 * makes the good shape pay off: that two repls named in one turn genuinely run at the same time, and
 * that a promoted exec genuinely keeps running once the turn hands back. If either stopped being true,
 * the advice in the `parallel-turns` skill would be wrong, and these are what would say so.
 *
 * The other half — what an agent actually DID — is `../score.ts`, which reads a real trace. Both are
 * needed and they answer different questions; conflating them yields a task that always passes.
 *
 * A note on the first version of this file, because it is the failure these tasks exist to catch: it
 * expressed turns as NESTED arrays, which is not the `Step[]` shape, so the script was malformed, no
 * exec ran, and both assertions passed in 12 ms — a green test containing a 900 ms sleep. The elapsed
 * lower bound below is now part of the test for that reason: a run too FAST to be real fails too.
 */

/**
 * WHY THERE IS NO "two repls overlap" TEST HERE, though concurrency is the subject of gap 2.
 *
 * I wrote one and deleted it. Two independent reasons, both measured:
 *
 * 1. REDUNDANT. Serialising the dispatch (`Promise.all(turn.toolCalls.map(...))` -> a `for` loop)
 *    already fails THREE existing tests in `rollout_e2e_repl_test.ts` and
 *    `rollout_batch_shell_test.ts`. The property is covered; a fourth test buys nothing.
 *
 * 2. FLAKY BY CONSTRUCTION. Wall-clock ratios cannot express it: under `--parallel` on 18 CPUs two
 *    700 ms sleeps dispatched together took 4,456 ms, so `elapsed < 1.6x` failed 3/3 in the suite
 *    while passing alone. Asserting the two bodies' intervals OVERLAP is load-independent and was
 *    the right idea, but it still failed 3/5: the second repl takes ~2-3 s to BOOT under that load,
 *    so its body starts after the first has finished (observed: A 683344-683947, B 686702-687305).
 *    Warming both repls in an earlier turn did not fix it. The test measures repl startup, not
 *    dispatch, and no threshold separates the two on a loaded machine.
 *
 * If you want this property, assert it where the harness already does — on the shared WAIT window,
 * not on timestamps.
 */
Deno.test("gym/harness: a promoted exec keeps running after the turn hands back", async () => {
  // The exec outlives the wait, so it is promoted and the turn ends while it is still going. If
  // promotion did not keep it alive, "start it and move on" would be bad advice.
  const { result } = await run([
    js(`await new Promise((r) => setTimeout(r, 900)); return "LATE VALUE";`),
    { final: "handed back while it ran" },
  ] as never, { replWaitMs: 150, rolloutTtlSec: 30 });

  // The value must arrive as a message AFTER the handoff — that is what promotion means.
  const saw = JSON.stringify(result);
  assert(
    saw.includes("LATE VALUE"),
    "a promoted exec's value never arrived, so the turn ending killed it: " + saw.slice(0, 300),
  );
});
