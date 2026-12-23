// A PROMOTED EXEC IS PROMOTED BY THE EVENT, not by the next look at a timer.
//
// `Repl.run` used to re-check a `wake()` predicate every `waitMs`, so a reason to hand the turn back (a
// queued message, a sibling's answer) that arrived just after a look was not seen until the next one -
// a poll. `wake` is now a promise: once the `waitMs` grace has passed, its settling promotes at once.
//
// On a FAKE clock (all but the infinite-ceiling test, which says why), so every claim is about order: the parent's timers move only when a test
// ticks them. The child's clock is real and separate, which is how an exec here finishes on its own.
import { assert, assertEquals } from "@std/assert";
import { FakeTime } from "@std/testing/time";
import { Repl } from "../loom/repl/repl.ts";
import type { ContentBlock } from "../loom/worker/types.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { NEVER } from "./fixtures/never.ts";

const HUNG = "await new Promise(() => {});";
/** The REAL `setTimeout`, captured before any `FakeTime` replaces it: a real event-loop turn under a fake clock. */
const realSetTimeout = globalThis.setTimeout;

/** A repl whose child is already up, so the fake clock never has to cover its start. */
async function upRepl(prefix: string, output: ContentBlock[] = []) {
  const dir = await scratchDir(prefix);
  const repl = new Repl({
    name: "t",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: (blocks) => output.push(...blocks),
  });
  const warm = await repl.run("return 'up';", "warm", { waitMs: 60_000, wake: NEVER });
  assert(warm.finished, "the warm-up exec answers inside its grace");
  return {
    repl,
    async [Symbol.asyncDispose]() {
      await repl.close();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
    },
  };
}

function gate() {
  let release = () => {};
  let reject = (_e: Error) => {};
  const wake = new Promise<void>((r, j) => {
    release = r;
    reject = j;
  });
  return { wake, release, reject };
}

Deno.test("a wake that settles after the grace promotes the exec at once, with no further tick", async () => {
  await using r = await upRepl("wake-event-");
  const { wake, release } = gate();
  let outcome: { finished: boolean } | undefined;
  using time = new FakeTime();
  r.repl.run(HUNG, "hung", { waitMs: 1_000, maxWaitMs: 3_600_000, wake }).then((o) => outcome = o);
  await time.tickAsync(1_000); // the grace is over; nothing to wake for yet
  assertEquals(
    outcome,
    undefined,
    "at the end of the grace and with no reason, the exec is still waited on",
  );
  release(); // the reason arrives - and the clock does not move again
  await time.runMicrotasks();
  await time.runMicrotasks();
  assertEquals(
    outcome?.finished,
    false,
    "the settled wake must promote the exec without another tick",
  );
});

Deno.test("a wake that settles DURING the grace waits for the grace, then promotes at once", async () => {
  // MUTANT: promote on `reason` straight away instead of inside the grace timer. It promotes at 500ms.
  await using r = await upRepl("wake-grace-");
  const { wake, release } = gate();
  let outcome: { finished: boolean } | undefined;
  using time = new FakeTime();
  r.repl.run(HUNG, "hung", { waitMs: 1_000, maxWaitMs: 3_600_000, wake }).then((o) => outcome = o);
  await time.tickAsync(500);
  release(); // a reason, but inside the grace
  await time.runMicrotasks();
  await time.runMicrotasks();
  assertEquals(outcome, undefined, "inside the grace nothing promotes, whatever has settled");
  await time.tickAsync(500); // the grace ends: the already-settled wake promotes now
  await time.runMicrotasks();
  await time.runMicrotasks();
  assertEquals(
    outcome?.finished,
    false,
    "the grace's end promotes on the wake that already settled",
  );
});

Deno.test("an infinite ceiling arms no timer, and the exec is still promoted on its wake", async () => {
  // On the REAL clock, because the fake one does not reproduce the trap: Deno's `setTimeout(f, Infinity)`
  // overflows to 1 ms and fires at once, while `FakeTime` never fires it.
  // MUTANT: drop the `Number.isFinite(maxWaitMs)` guard. The exec is promoted with no wake at all.
  await using r = await upRepl("wake-infinite-");
  const { wake, release } = gate();
  let outcome: { finished: boolean } | undefined;
  const running = r.repl.run(HUNG, "hung", { waitMs: 0, maxWaitMs: Infinity, wake }).then((o) =>
    outcome = o
  );
  // ORDER, not duration: timers of one delay fire in the order they were armed. The first hop runs after
  // the grace timer (armed inside `run()`, before it); the second after anything that grace armed at 1 ms,
  // which is what `setTimeout(f, Infinity)` becomes.
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 1));
  assertEquals(outcome, undefined, "no ceiling, no reason: the exec is still waited on");
  release();
  await running;
  assertEquals(outcome?.finished, false, "the wake still promotes it");
});

Deno.test("an earlier exec's wake does not promote a later exec that reuses its id", async () => {
  // Exec ids are the caller's, and nothing stops one being reused. The first exec's `wake` settling after
  // that exec finished must do nothing to the second: marked promoted, the second's value would be
  // delivered twice - as its `run()` result AND as an output message.
  // MUTANT: drop the `live` flag from `promote`. The second exec's value turns up in the output too.
  const output: ContentBlock[] = [];
  await using r = await upRepl("wake-reuse-", output);
  const first = gate();
  using time = new FakeTime();
  // Finishes on the CHILD's real clock, after the parent's (fake) grace has passed and its wake is attached.
  const one = r.repl.run("await new Promise((r) => setTimeout(r, 300)); return 'one';", "x", {
    waitMs: 1_000,
    maxWaitMs: 3_600_000,
    wake: first.wake,
  });
  await time.tickAsync(1_000);
  assertEquals((await one).finished, true, "the first exec answered its own call");
  const two = r.repl.run("await new Promise((r) => setTimeout(r, 300)); return 'two';", "x", {
    waitMs: 1_000,
    maxWaitMs: 3_600_000,
    wake: NEVER,
  });
  first.release(); // the FIRST exec's reason, arriving while the second holds the id
  await time.runMicrotasks();
  const res = await two;
  assertEquals(res.finished, true, "the second exec answered its own call");
  assertEquals(output, [], "and nothing of it was delivered a second time, as a message");
});

Deno.test("a wake that rejects AFTER the grace is no reason: nothing promotes until the ceiling", async () => {
  // A rejected wake (an aborted fetch, a race that includes one) must neither promote the exec nor escape as
  // an unhandled rejection, which fails this test as an uncaught error.
  // MUTANT: `wake.then(promote)` with no rejection handler. The rejection is unhandled.
  await using r = await upRepl("wake-reject-late-");
  const { wake, reject } = gate();
  let outcome: { finished: boolean } | undefined;
  using time = new FakeTime();
  r.repl.run(HUNG, "hung", { waitMs: 1_000, maxWaitMs: 3_000, wake }).then((o) => outcome = o);
  await time.tickAsync(1_000); // the grace is over
  reject(new Error("the wake's own fetch was aborted"));
  await time.runMicrotasks();
  await time.runMicrotasks();
  assertEquals(outcome, undefined, "a rejected wake promotes nothing");
  await time.tickAsync(2_000); // the ceiling
  await time.runMicrotasks();
  assertEquals(outcome?.finished, false, "the ceiling still ends the wait");
});

Deno.test("a wake that rejects DURING the grace is handled at once, not when the grace ends", async () => {
  // A handler attached only when the grace ends leaves a rejection inside the grace unhandled for the rest
  // of it, and Deno reports that as an uncaught error before the handler ever arrives.
  // MUTANT: drop `reason` and attach the handler inside the grace timer (`wake.then(promote, () => {})`).
  await using r = await upRepl("wake-reject-early-");
  const { wake, reject } = gate();
  let outcome: { finished: boolean } | undefined;
  using time = new FakeTime();
  r.repl.run(HUNG, "hung", { waitMs: 1_000, maxWaitMs: 3_000, wake }).then((o) => outcome = o);
  reject(new Error("the wake's own fetch was aborted"));
  // A REAL event-loop turn inside the grace, which is when Deno decides a rejection is unhandled. The fake
  // clock does not move, so the grace is still running.
  await new Promise((res) => realSetTimeout(res, 20));
  await time.tickAsync(1_000); // the grace ends on a wake that already rejected
  await time.runMicrotasks();
  assertEquals(outcome, undefined, "a rejected wake promotes nothing, even once the grace is over");
  await time.tickAsync(2_000); // the ceiling
  await time.runMicrotasks();
  assertEquals(outcome?.finished, false, "the ceiling still ends the wait");
});

// The temp dirs this file made go with it (`fixtures/scratch.ts`): the LAST declaration in the file.
removeScratchAtEnd();
