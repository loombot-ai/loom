// A REPL THAT NEVER CAME UP IS A FAULT, NOT AN ANSWER - the second half of the loud-failure requirement.
//
// The child is a `deno run` program whose FIRST act is to read its init line and open its channel, so a
// child that never attached ran no line of agent code. `Repl.neverCameUp` carries the sentence for that
// case, `worker/agent.ts` rethrows it as a `ReplUnavailableError`, and the CLI exits 1 with it. A machine
// with no deno at all is `packaging/loom.sh`'s refusal, made before this process exists and naming the
// supported range (`tests/deno_cli_test.ts` says why there is no second copy of it here); this file
// proves the classification above on a real child:
//
//   * a real denial  - a published channel that is CLOSED before the child dials: the child cannot
//                      connect, exits, and the exec's error is the loud message rather than `repl died`.
//   * a real healthy repl - which must NOT be marked fatal, or every run would die on its first exec.
//
// The second is not decoration. `neverCameUp` is read as `if (…) throw`, so a guard that fires too often
// ends every session - the mutant worth having.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { privateChannels, publishChannels, withdrawChannels } from "../loom/repl/channel.ts";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { NEVER } from "./fixtures/never.ts";

/** One exec, no promotion policy: the waiter decides when to hand a turn back, and here nobody does. */
const SETTLE = { waitMs: 100, maxWaitMs: 15_000, wake: NEVER };

function replIn(dir: string, bridgeUrl: string): Repl {
  return new Repl({
    name: "default",
    workdir: dir,
    logDir: dir,
    bridgeUrl,
    token: "tok-unavailable",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
  });
}

Deno.test("repl: a child that never connected is neverCameUp, and its exec error says so", async () => {
  const dir = await scratchDir("loom-repl-never-");
  // A channel server that is GONE before the child can dial it. This is the shape of every way a child
  // can die before it attaches: a wrong bridge, a bridge that closed, an artifact that refused its argv.
  const own = privateChannels();
  publishChannels(own.url, own.channels);
  await own.close();
  const repl = replIn(dir, own.url);
  try {
    const out = await repl.run("return 1", "e1", SETTLE);
    assert(repl.dead, "the child is gone");
    const why = repl.neverCameUp;
    assert(why !== null, "a repl that never attached must carry the loud reason");
    assertStringIncludes(why, "the repl child died before it ran anything");
    // The child's OWN stderr is quoted, because it is the only thing that says why - here, that the
    // channel it was told to dial refused it.
    assertStringIncludes(why, "child stderr:");
    // And the exec carries it rather than the old `repl died`, which said nothing about the cause.
    assertEquals(out.error, why);
    assertEquals(out.error === "repl died", false, "`repl died` is the answer for a repl that RAN");
  } finally {
    withdrawChannels(own.url);
    await repl.close().catch(() => {});
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("repl: a repl that DID come up is not marked fatal, and keeps the old death wording", async () => {
  const dir = await scratchDir("loom-repl-cameup-");
  // Nothing is published at this URL, so the repl mints its own private channel (`channel.ts`) - the
  // same path a test and `loom --doctor`'s RUNTIME row use.
  const repl = replIn(dir, "http://127.0.0.1:1");
  try {
    const out = await repl.run("return 'up'", "e1", SETTLE);
    assertEquals(out.error, null);
    assertEquals(
      repl.neverCameUp,
      null,
      "a repl that ran code must NOT be a fault of the installation",
    );
    assertEquals(repl.dead, false);
    // THE OTHER DEATH, which must keep its old shape: `Deno.exit()` in agent code is an ANSWER to the
    // exec (three tests hold it), not a missing prerequisite. The discriminator is the channel: this
    // child attached before it exited, so it came up.
    const died = await repl.run("Deno.exit(7)", "e2", SETTLE);
    assertEquals(died.error, "repl died");
    assert(repl.dead);
    assertEquals(repl.neverCameUp, null, "a repl that had run is not a repl that never came up");
  } finally {
    await repl.close().catch(() => {});
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
