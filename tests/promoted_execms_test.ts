import { assert } from "@std/assert";
import { Repl } from "../loom/repl/repl.ts";
import { TEST_LIMITS } from "./rollout_fixtures.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

Deno.test("a promoted exec charges the time after promotion", async () => {
  // MEASURED 2026-09-20: `execMs` was charged when the WAIT WINDOW closed, not when the work finished, so a
  // promoted exec — loom backgrounding a slow body and delivering its value later — was billed only its wait.
  // Across 19 SWE-bench trials `llmMs + execMs` explained 68% of wall clock, with two trials hiding 1743s.
  //
  // Verified against a real model before and after, same task, a 25s body promoted by a fast sibling:
  //   before  execMs 5112    (the 5s wait window)
  //   after   execMs 25217   (the real duration)
  const dir = await scratchDir("promoted-");
  let charged = 0;
  const repl = new Repl({
    name: "t",
    workdir: dir,
    logDir: dir,
    bridgeUrl: "http://127.0.0.1:1",
    token: "t",
    workerId: "w-1",
    attachmentLimits: TEST_LIMITS,
    onOutput: () => {},
    onPromotedMs: (ms) => {
      charged += ms;
    },
  });
  try {
    // `wake` returning true promotes at the first look, which is what a fast sibling does in a real turn.
    const outcome = await repl.run(
      "await new Promise((r) => setTimeout(r, 900)); return 1;",
      "e1",
      { waitMs: 50, wake: () => true },
    );
    assert(
      !outcome.finished,
      "the exec should have been PROMOTED, not finished — otherwise this tests nothing",
    );
    // Wait for the body to actually finish, which is when the charge happens.
    for (let i = 0; i < 60 && charged === 0; i++) await new Promise((r) => setTimeout(r, 100));
    assert(
      charged >= 500,
      `promoted time was not charged: ${charged}ms — the wait window was 50ms, the body 900ms`,
    );
  } finally {
    await repl.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
