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

/**
 * ONE TEST FILE'S SHARE OF A RUN. `deno test` already knows this and throws it away: the JUnit report is the
 * only place the per-file numbers are written down, and the summary line prints the run total alone. So the
 * door writes that report and reads it back - "the suite is slow" is not a finding anything can act on, and
 * "these six files are 60% of it" is. KEPT, not a one-off measurement: the question comes back every time a
 * file is added, and it should be answered with a number instead of an opinion.
 */
export type FileTiming = {
  /** The path as `deno test` reported it, relative to this tree ("./tests/x_test.ts"). */
  file: string;
  tests: number;
  /** Sum of this file's testcase durations. MODULE LOAD is not in it - see `timingTable`. */
  ms: number;
  slowest: { name: string; ms: number }[];
};

/** Per-file totals from a JUnit report. Pure, so a test can pin it on a literal without running a suite. */
export function parseJunit(xml: string): FileTiming[] {
  const byFile = new Map<string, FileTiming>();
  const re = /<testcase name="([^"]*)" classname="([^"]*)"[^>]*?time="([0-9.]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const ms = parseFloat(m[3]) * 1000;
    const row = byFile.get(m[2]) ?? { file: m[2], tests: 0, ms: 0, slowest: [] };
    row.tests += 1;
    row.ms += ms;
    row.slowest.push({ name: m[1], ms });
    byFile.set(m[2], row);
  }
  const rows = [...byFile.values()];
  for (const row of rows) {
    row.slowest.sort((a, b) => b.ms - a.ms);
    row.slowest = row.slowest.slice(0, 5);
  }
  return rows.sort((a, b) => b.ms - a.ms || a.file.localeCompare(b.file));
}

/**
 * The table a run ends with, and the sentence saying what the numbers are and are not.
 *
 * WHAT THEY ARE NOT: wall time. The sum of testcase durations leaves out the file's module load, and the
 * files run in parallel, so the column adds up to more than the run took. Both facts matter when reading it
 * - a file at 4% can still be the one holding the run open - which is why the header says so rather than
 * leaving the reader to work it out from a number that looks wrong.
 */
export function timingTable(rows: FileTiming[], top = 20): string {
  const tests = rows.reduce((s, r) => s + r.tests, 0);
  const ms = rows.reduce((s, r) => s + r.ms, 0);
  const secs = (n: number) => (n / 1000).toFixed(1);
  const out = [
    "",
    "THE SUITE, BY FILE - " + rows.length + (rows.length === 1 ? " file, " : " files, ") + tests +
    " tests, " + secs(ms) + "s of test time.",
    "  test time = the sum of each file's testcase durations. Module load is NOT in it, and the files run in",
    "  parallel, so this column adds up to more than the run took (the run total is the `ok | N passed` line).",
    "",
    "  test-s   tests  file",
  ];
  for (const row of rows.slice(0, top)) {
    const slow = row.slowest[0];
    out.push(
      "  " + secs(row.ms).padStart(6) + "   " + String(row.tests).padStart(4) + "  " +
        row.file.replace(/^\.\//, "") +
        (slow && slow.ms >= 500 ? "   <- slowest: " + secs(slow.ms) + "s " + slow.name : ""),
    );
  }
  if (rows.length > top) {
    out.push(
      "  ... " + (rows.length - top) + " more files, all at or under " + secs(rows[top].ms) + "s",
    );
  }
  return out.join("\n");
}

/** Where a run's timings are written, and read back from: `.loom`, which the tree ignores. */
export const TIMING_DIR = new URL("../.loom/test-timings/", import.meta.url);

/** Read the report the run just wrote and print the table. Never fatal: a timing is a report, not a gate. */
export async function reportTimings(xmlPath: string): Promise<string> {
  try {
    const rows = parseJunit(await Deno.readTextFile(xmlPath));
    await Deno.writeTextFile(
      new URL("latest.json", TIMING_DIR),
      JSON.stringify(
        rows.map((r) => ({
          file: r.file,
          tests: r.tests,
          ms: Math.round(r.ms),
          slowest: r.slowest.map((s) => ({ name: s.name, ms: Math.round(s.ms) })),
        })),
        null,
        1,
      ) + "\n",
    );
    return timingTable(rows);
  } catch (err) {
    return "\nNO PER-FILE TIMINGS: this run wrote no JUnit report (" + (err as Error).message +
      ").";
  }
}

/**
 * THE RUN'S TEMP DIRS, REMOVED WHEN IT ENDS. A test that needs the files an agent wrote cannot remove its own
 * workdir, so the suite's tests remove none (`tests/fixtures/scratch.ts`): the runner points `TMPDIR` at a
 * directory of its own, and this removes it and says how many dirs each test file left, read off the file name
 * `scratchDir` puts first in each dir's name. `newTempRoot` makes the directory; every runner of the suite uses both.
 */
export function newTempRoot(): Promise<string> {
  return Deno.makeTempDir({ prefix: "loom-test-run-" });
}

/** Removes `root` and says what was in it. A runner that is killed never gets here, and its root stays. */
export async function sweepTemp(root: string): Promise<string> {
  const byFile = new Map<string, number>();
  let total = 0;
  try {
    for await (const e of Deno.readDir(root)) {
      const who = /^(.+?_test)-/.exec(e.name)?.[1] ?? "(made by no named test file)";
      byFile.set(who, (byFile.get(who) ?? 0) + 1);
      total++;
    }
  } catch { /* no root: nothing to say */ }
  await Deno.remove(root, { recursive: true }).catch(() => {});
  if (total === 0) return "TEMP DIRS: the run left none.";
  const rows = [...byFile].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return "TEMP DIRS: removed the " + total + " the run left - " +
    rows.map(([who, n]) => who + " " + n).join(", ") + ".";
}

if (import.meta.main) {
  // A JUNIT REPORT IS WRITTEN ON EVERY RUN unless the caller named their own - it is the ONLY place the
  // per-file numbers exist, and asking for them after the fact means a second, slower run.
  const named = Deno.args.some((a) => a.startsWith("--junit-path"));
  let timingXml: string | null = null;
  if (!named) {
    await Deno.mkdir(TIMING_DIR, { recursive: true });
    // PER PID, because two lanes can run the suite in one checkout: a fixed name lets the second run's
    // report overwrite the first's mid-flight, and the table a run prints is then someone else's numbers.
    timingXml = new URL("run-" + Deno.pid + ".xml", TIMING_DIR).pathname;
  }
  const tempRoot = await newTempRoot();
  const child = new Deno.Command("deno", {
    args: [...TEST_ARGS, ...(timingXml ? ["--junit-path=" + timingXml] : []), ...Deno.args],
    env: { ...Deno.env.toObject(), DENO_V8_FLAGS: FLAG, TMPDIR: tempRoot },
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const status = await child.status;
  // THE NUMBERS, AFTER THE SUITE AND BEFORE THE VERDICT: a run that died has no report, and `reportTimings`
  // says so instead of throwing over a red gate.
  if (timingXml !== null) {
    Deno.stdout.writeSync(new TextEncoder().encode((await reportTimings(timingXml)) + "\n"));
  }
  Deno.stdout.writeSync(new TextEncoder().encode((await sweepTemp(tempRoot)) + "\n"));
  const sentence = deathSentence(status.code, status.signal);
  if (sentence !== null) Deno.stderr.writeSync(new TextEncoder().encode(sentence + "\n"));
  Deno.exit(status.code);
}
