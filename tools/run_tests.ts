/**
 * THE TEST STEP'S OWN DOOR, because `deno test` can die WITHOUT failing a test.
 *
 * MEASURED 2026-10-24 (this Mac, deno 2.9.7, x86_64-apple-darwin, 8 cores / 8 GiB): `deno test -A
 * --parallel tests/` died with **exit 139 / SIGSEGV 3 times in 6 runs**, and every one of them was the
 * `deno test` process ITSELF - not a test's subprocess - with **zero failures recorded** and the last
 * lines of the output being tests that PASSED. The three macOS crash reports agree byte for byte: the
 * same 13 native frames, 8 JIT frames, `KERN_INVALID_ADDRESS at 0x8`, on a `tokio-runtime-worker`
 * thread, after ~200 s. The machine's own limits were clear at every death: ~32 deno processes and
 * ~950 processes total against `kern.maxprocperuid` 1,392, ~2.5 GiB of deno RSS on 8 GiB, and 1,048,575
 * open files available - so this is not a process, descriptor or memory ceiling the suite reaches.
 * Counts and crash reports: card `t20261024-074409-7785`, library entry
 * `a-runner-that-dies-without-a-failing-test`.
 *
 * WHY A DOOR AND NOT ANOTHER FLAG. The suite already carries
 * `DENO_V8_FLAGS=--no-concurrent-recompilation` (2026-10-16, denoland/deno#37025, on upstream's 19/1000
 * without it against 0/1000 with it). Every one of those six measured runs was WITH that flag on, so
 * this door does not pretend a V8 flag closes the hole - it keeps the flag and reports the death.
 *
 * WHAT IT ADDS, and it is the whole point: a run that ended this way printed nothing but passing tests
 * and returned 139. A gate whose last words are passing tests teaches the reader to re-run it until it
 * is green - the reflex `a-red-gate-is-a-question` exists to stop. The wrapper turns that exit into a
 * sentence that names the runner, says there is no failing test behind it, and says the gate is still
 * red. It NEVER turns a death into a pass: the child's exit code is passed through unchanged.
 */

/** The flag the test step has carried since 2026-10-16, kept as the step's own string. */
const FLAG = "--no-concurrent-recompilation";

/** What `deno test` is run with. Here, not only in `deno.json`, so the door and the flags are one thing. */
export const TEST_ARGS: readonly string[] = ["test", "-A", "--parallel"];

/**
 * The sentence for a runner that died of a signal, or `null` for any other exit.
 *
 * Pure and exported so `tests/run_tests_test.ts` can pin the words without running the suite: the
 * sentence IS the deliverable, so the sentence is the thing under test.
 */
export function deathSentence(code: number, signal: string | null): string | null {
  if (signal === null && code < 128) return null;
  const name = signal ?? "SIG" + (code - 128);
  return [
    "",
    "KNOWN DEATH - THE RUNNER, NOT A TEST. This gate is RED and there is nothing in the suite to read.",
    "",
    "  `deno test` was terminated by " + name + " (exit " + code +
    "). No test failed: the last lines",
    "  above are tests that PASSED, and the run stopped wherever it was. MEASURED 2026-10-24 on this",
    "  machine: 3 of 6 runs died this way, every one of them the `deno test` process itself, every one",
    "  after ~2,000 of 2,554 tests inside ./tests/stream_differential_test.ts, with the same 13 native",
    "  frames and the same `KERN_INVALID_ADDRESS at 0x8` in all three crash reports",
    "  (~/Library/Logs/DiagnosticReports/deno-*.ips). The process, descriptor and memory ceilings were",
    "  clear at every death: ~32 deno and ~950 processes total under a 1,392 limit, ~2.5 GiB of deno RSS",
    "  of 8 GiB, and 1,048,575 files available.",
    "",
    "  DO NOT RE-RUN THIS UNTIL IT IS GREEN. A second run is a coin toss, not a check: the file that",
    "  appears to fail passes alone (32 tests, 0.6 s, 3 of 3), and the",
    "  `DENO_V8_FLAGS=--no-concurrent-recompilation` already on this step does not prevent it. To read",
    "  the code you changed, run the FILES you changed: `deno task test tests/<x>_test.ts`. To say",
    "  whether the death rate moved, count runs - never a single green one.",
    "  Evidence: card t20261024-074409-7785, library entry a-runner-that-dies-without-a-failing-test.",
    "",
  ].join("\n");
}

if (import.meta.main) {
  const child = new Deno.Command("deno", {
    args: [...TEST_ARGS, ...Deno.args],
    env: { ...Deno.env.toObject(), DENO_V8_FLAGS: FLAG },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const status = await child.status;
  const sentence = deathSentence(status.code, status.signal);
  if (sentence !== null) Deno.stderr.writeSync(new TextEncoder().encode(sentence + "\n"));
  Deno.exit(status.code);
}
