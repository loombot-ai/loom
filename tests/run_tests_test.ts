// THE TEST STEP'S DOOR, AND THE ONE ANSWER IT MUST NEVER GIVE (`tools/run_tests.ts`).
//
// Measured 2026-10-24: `deno test -A --parallel tests/` died of SIGSEGV 3 times in 6 runs, always in the
// `deno test` process itself, always with ZERO failures and the last lines of output being passing tests.
// The wrapper's whole job is the sentence that exit produces, so the sentence is what is pinned here -
// without running a suite, because a test that reproduces the death would need the death.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { deathSentence, TEST_ARGS } from "../tools/run_tests.ts";

Deno.test("a runner killed by SIGSEGV is named as the RUNNER, with the exit and no failing test", () => {
  const line = deathSentence(139, "SIGSEGV");
  assert(line !== null, "139 must have a sentence");
  assertStringIncludes(line, "SIGSEGV");
  assertStringIncludes(line, "exit 139");
  assertStringIncludes(line, "NOT A TEST");
  assertStringIncludes(line, "RED");
  assertStringIncludes(line, "t20261024-074409-7785");
});

Deno.test("the sentence never invites the reader to run it again until it is green", () => {
  const line = deathSentence(139, "SIGSEGV") ?? "";
  assertStringIncludes(line, "DO NOT RE-RUN THIS UNTIL IT IS GREEN");
  // and it must send the reader somewhere that is not another whole run
  assertStringIncludes(line, "deno task test tests/<x>_test.ts");
  assertStringIncludes(line, "count runs");
});

Deno.test("every signal gets a sentence; an ordinary failing exit does not", () => {
  assertEquals(deathSentence(0, null), null);
  assertEquals(deathSentence(1, null), null, "a red test is read, not explained away");
  assertEquals(deathSentence(2, null), null);
  for (const [code, signal] of [[139, "SIGSEGV"], [137, "SIGKILL"], [134, "SIGABRT"]] as const) {
    const line = deathSentence(code, signal);
    assert(line !== null, code + " must have a sentence");
    assertStringIncludes(line, signal);
    assertStringIncludes(line, "exit " + code);
  }
});

Deno.test("a death with no signal name still says which signal the number means", () => {
  const line = deathSentence(139, null) ?? "";
  assertStringIncludes(line, "SIG11");
  assertStringIncludes(line, "exit 139");
});

Deno.test("the step keeps the flags the death was measured under", () => {
  assertEquals(TEST_ARGS, ["test", "-A", "--parallel"]);
  assert(TEST_ARGS.includes("--parallel"), "the 2026-10-24 deaths were measured in parallel mode");
});
