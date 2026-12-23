// A PROMOTED EXEC IS PROMOTED BY THE EVENT, not by the next look at a timer.
//
// `Repl.run` used to re-check a `wake()` predicate every `waitMs`, so a reason to hand the turn back (a
// queued message, a sibling's answer) that arrived just after a look was not seen until the next one -
// a poll. `wake` is now a promise: once the `waitMs` grace has passed, its settling promotes at once.
//
// On a FAKE clock, so the claim is about order, not duration: the grace is ticked past, `wake` is
// settled, and NO further time passes. A poll can only notice at a later tick, so it fails here.
import { assert, assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("a wake that settles after the grace promotes the exec at once, with no further tick", async () => {
  const dir = await scratchDir("wake-event-");
  const repl = new Repl({
    name: "t",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
  });
  try {
    // On the REAL clock: the child has to come up before time is faked.
    const warm = await repl.run("return 'up';", "warm", {
      waitMs: 60_000,
      wake: new Promise(() => {}),
    });
    assert(warm.finished, "the warm-up exec answers inside its grace");

    let release = () => {};
    const wake = new Promise<void>((r) => release = r);
    let outcome: { finished: boolean } | undefined;
    {
      using time = new FakeTime();
      const running = repl.run("await new Promise(() => {});", "hung", {
        waitMs: 1_000,
        maxWaitMs: 3_600_000,
        wake,
      });
      running.then((o) => outcome = o);
      await time.tickAsync(1_000); // the grace is over; nothing to wake for yet
      assertEquals(
        outcome,
        undefined,
        "inside the grace and with no reason, the exec is still waited on",
      );
      release(); // the reason arrives - and the clock does not move again
      await time.runMicrotasks();
      await time.runMicrotasks();
      assertEquals(
        outcome?.finished,
        false,
        "the settled wake must promote the exec without another tick",
      );
    }
  } finally {
    await repl.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// The temp dirs this file made go with it (`fixtures/scratch.ts`): the LAST declaration in the file.
removeScratchAtEnd();
