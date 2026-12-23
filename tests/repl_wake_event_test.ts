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

const NEVER = new Promise<never>(() => {});
const HUNG = "await new Promise(() => {});";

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
  const wake = new Promise<void>((r) => release = r);
  return { wake, release };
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
});

Deno.test("a wake that settles DURING the grace waits for the grace, then promotes at once", async () => {
  // MUTANT: attach `wake.then(promote)` before the grace timer instead of inside it. It promotes at 500ms.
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

// The temp dirs this file made go with it (`fixtures/scratch.ts`): the LAST declaration in the file.
removeScratchAtEnd();
