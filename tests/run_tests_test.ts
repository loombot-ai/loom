// THE TEST STEP'S DOOR, AND THE ONE ANSWER IT MUST NEVER GIVE (`tools/run_tests.ts`).
//
// Measured 2026-10-24: `deno test -A --parallel tests/` died of SIGSEGV 3 times in 6 runs, always in the
// `deno test` process itself, always with ZERO failures and the last lines of output being passing tests.
// The wrapper's whole job is the sentence that exit produces, so the sentence is what is pinned here -
// without running a suite, because a test that reproduces the death would need the death.
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import {
  deathSentence,
  parseJunit,
  sweepTemp,
  TEST_ARGS,
  timingTable,
} from "../tools/run_tests.ts";
import { scratchDir } from "./fixtures/scratch.ts";

Deno.test("a runner killed by SIGSEGV is named as the RUNNER, with the exit and no failing test", () => {
  const line = deathSentence(139, "SIGSEGV");
  assert(line !== null, "139 must have a sentence");
  assertStringIncludes(line, "SIGSEGV");
  assertStringIncludes(line, "exit 139");
  assertStringIncludes(line, "NOT A TEST");
  assertStringIncludes(line, "RED");
  assertStringIncludes(line, "a-runner-that-dies-without-a-failing-test");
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

// THE PER-FILE TABLE (`parseJunit` / `timingTable`, tools/run_tests.ts). A run's per-file numbers exist only
// inside `deno test`'s JUnit report, so the door now writes one on every run and prints the table from it.
// Two things make that table readable and both are pinned here: it is ordered by COST, and it says out loud
// that its column is not wall time - a table that quietly claims to be wall time is the figure the next
// argument about suite speed starts from.
const JUNIT = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<testsuites name="deno test" tests="3" failures="0" errors="0" time="2.5">',
  '    <testsuite name="./tests/b_test.ts" tests="2" disabled="0" errors="0" failures="0">',
  '        <testcase name="b one" classname="./tests/b_test.ts" time="0.250" line="1" col="6">',
  "        </testcase>",
  '        <testcase name="b two" classname="./tests/b_test.ts" time="0.250" line="2" col="6">',
  "        </testcase>",
  "    </testsuite>",
  '    <testsuite name="./tests/a_test.ts" tests="1" disabled="0" errors="0" failures="0">',
  '        <testcase name="a one" classname="./tests/a_test.ts" time="1.500" line="1" col="6">',
  "        </testcase>",
  "    </testsuite>",
  "</testsuites>",
].join("\n");

Deno.test("timings: the table is per FILE, ordered by cost, and a file's tests are summed", () => {
  const rows = parseJunit(JUNIT);
  assertEquals(rows.length, 2);
  assertEquals(rows[0].file, "./tests/a_test.ts", "the expensive file comes first");
  assertEquals(rows[0].ms, 1500);
  assertEquals(rows[1].ms, 500, "two testcases of 250ms are 500ms of test time");
  assertEquals(rows[1].tests, 2);
  assertEquals(rows[1].slowest[0].name, "b one");
});

Deno.test("timings: the table says what its column is NOT, and names the file without the ./", () => {
  const table = timingTable(parseJunit(JUNIT));
  assertMatch(table, /\b2 files\b/);
  assertMatch(table, /\b3 tests\b/);
  assertStringIncludes(table, "2.0s");
  assertStringIncludes(table, "tests/a_test.ts");
  assert(
    !table.includes("./tests/a_test.ts"),
    "the ./ is dropped so the line reads as a path in this tree",
  );
  assertStringIncludes(table, "Module load is NOT in it");
  assertStringIncludes(table, "parallel");
  assertStringIncludes(table, "the `ok | N passed` line");
});

Deno.test("timings: a report with nothing in it is an empty table, not a throw", () => {
  assertEquals(parseJunit("<testsuites></testsuites>"), []);
  assertEquals(parseJunit(""), []);
});

Deno.test("temp sweep: the run's root goes, and each test file's dirs are counted by the name scratchDir gives them", async () => {
  const made = await scratchDir("probe-");
  assert(
    made.split("/").pop()!.startsWith("run_tests_test-probe-"),
    "scratchDir names its file: " + made,
  );
  const root = await Deno.makeTempDir({ prefix: "loom-test-run-" });
  for (const n of ["a_test-x-1", "a_test-y-2", "b_test-z-3", "stray-4"]) {
    await Deno.mkdir(root + "/" + n);
  }
  const swept = await sweepTemp(root);
  assert(swept.startsWith("TEMP DIRS:"), swept);
  assertMatch(swept, /\b4\b/);
  assertEquals(
    ["a_test 2", "b_test 1"].filter((f) => !swept.includes(f)),
    [],
  );
  assertEquals(await Deno.stat(root).then(() => true, () => false), false, "the root is gone");
  assertEquals(await sweepTemp(root), "TEMP DIRS: the run left none.");
});

Deno.test("temp sweep: a run through the runner points TMPDIR at its own root and names the file that left a dir", async () => {
  const dir = await scratchDir("runner-probe-");
  const probe = dir + "/zz_sweep_probe_test.ts";
  await Deno.writeTextFile(
    probe,
    "import { scratchDir } from " +
      JSON.stringify(new URL("./fixtures/scratch.ts", import.meta.url).href) + ";\n" +
      'Deno.test("makes one dir", async () => { await scratchDir("left-"); });\n',
  );
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", new URL("../tools/run_tests.ts", import.meta.url).pathname, probe],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const said = new TextDecoder().decode(out.stdout);
  assertEquals(out.code, 0, said + new TextDecoder().decode(out.stderr));
  assertStringIncludes(said, "TEMP DIRS:");
  assertStringIncludes(said, "zz_sweep_probe_test 1");
});
