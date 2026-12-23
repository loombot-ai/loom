// THE TWO CLOCKS A REPL HAS, and which one it reports.
//
// A repl used to publish `idleForSec` alone — how long since it last did anything — which is the wrong
// direction for the case that cost the most: an exec was outstanding for 13.5 hours and every surface
// said `RUNNING` with no number beside it, because the only clock available was about staleness
// (tracking:an-exec-can-hang-for-hours-unseen-and-unkillable). So `busyForSec` exists, and the two are
// reported one at a time, chosen by state: a reader cannot misread a number whose key names it.
import { assert, assertEquals } from "@std/assert";
import { Repl } from "../loom/repl/repl.ts";
import { until } from "./poll.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("a busy repl reports the age of its OLDEST exec, and flips to idle when they finish", async () => {
  const dir = await scratchDir("busyclock-");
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
    assertEquals(repl.busyForSec, undefined, "nothing has run, so there is no exec to be old");
    // A settled `wake` promotes once the grace is over — what a fast sibling does in a real turn, and the
    // only way a test gets its hands back while the body is still running.
    const first = await repl.run(
      "await new Promise((r) => setTimeout(r, 7000)); return 'old';",
      "old",
      { waitMs: 20, wake: Promise.resolve() },
    );
    assert(!first.finished, "the long exec must be PROMOTED, or there is no live exec to time");
    assertEquals(typeof repl.busyForSec, "number", "a live exec has an age");

    // THE MASKING CASE, and the one the incident turned on: a SECOND exec starts while the first is
    // still going. Concurrent execs are allowed, so the newest one is always nearly 0 seconds old —
    // reporting it would hide the hung exec behind every fresh command typed after it.
    // THE CONDITION, POLLED: the first exec has to be over 2s old before the second one starts, which
    // is what the assertion below reads. Sleeping 2200ms was that condition stated as a duration, and
    // 200ms of margin on an idle machine; polling on `busyForSec` itself cannot be early or late.
    await until(
      "the first exec to be more than 2s old, which is what makes the masking case visible",
      () => (repl.busyForSec ?? 0) >= 2,
      () => `busyForSec=${repl.busyForSec}`,
      10_000,
    );
    const second = await repl.run(
      "await new Promise((r) => setTimeout(r, 1200)); return 'new';",
      "new",
      { waitMs: 20, wake: Promise.resolve() },
    );
    assert(!second.finished, "the second exec must also be promoted, or they do not overlap");
    const age = repl.busyForSec ?? -1;
    assert(
      age >= 2,
      `the OLDEST outstanding exec is >2s old, so that is the age to report; got ${age}s — ` +
        "reporting the newest gives 0 and is how a 13.5-hour exec stayed invisible",
    );

    // And the clock flips rather than both being live at once: with nothing outstanding there is no
    // busy age at all, which is what makes `busyForSec` the discriminator every caller picks by.
    const by = Date.now() + 20_000;
    while (repl.busy && Date.now() < by) await new Promise((r) => setTimeout(r, 50));
    assert(!repl.busy, "both execs should have finished well inside 20s");
    assertEquals(
      repl.busyForSec,
      undefined,
      "no exec, no busy age — not 0, which reads as 'just started'",
    );
    assertEquals(typeof repl.idleForSec, "number", "and the staleness clock is what is left");
  } finally {
    await repl.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("close() forgets the execs it killed, so a dead repl has no busy age", async () => {
  // `#startedAt` is paired with `#outstanding` and cleared wherever that is. A leak here would report a
  // repl as busy for ever — the bookkeeping failure this bug was first, wrongly, filed as.
  const dir = await scratchDir("busyclock-kill-");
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
    await repl.run("await new Promise(() => {});", "hung", { waitMs: 20, wake: Promise.resolve() });
    assertEquals(typeof repl.busyForSec, "number", "a hung exec is outstanding");
    await repl.close();
    assertEquals(repl.busy, false);
    assertEquals(repl.busyForSec, undefined, "killed, so nothing is outstanding to be timed");
  } finally {
    await repl.close().catch(() => {});
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
