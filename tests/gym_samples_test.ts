import { assert, assertEquals } from "@std/assert";

// The gym samples are excluded from `deno check` (see deno.json): the fixture is a broken-on-purpose
// repo and the verifier asset's imports only resolve inside the container. Excluded is not unchecked,
// though, so the invariants that DO matter are asserted here.
//
// Every sample is listed, and the shape checks below iterate over the list rather than naming one
// sample: a third sample added without a test was exactly how this file went stale, so a new
// directory under gym/harbor/ that is missing from SAMPLES now fails the first test.
const SAMPLES = [
  "verification-granularity",
  "overlap-slow-work",
  "mutation-before-belief",
  "long-context-recall",
  "park-dont-poll",
];

// The 19-file shape every sample shares. Harbor needs task.toml, instruction.md,
// environment/Dockerfile, tests/test.sh and solution/solve.sh; the rest are this repo's conventions —
// config.yaml + metrics/ for a multi-key reward, and a fixture/ holding the repo the agent works in.
// Samples whose scoring rests on a PATH shim. Not every sample has one: `park-dont-poll` scores which TOOLS
// the agent called, which no shim can observe, so its scorer reads the loom trace instead. Listed rather than
// inferred so that a sample silently LOSING its shim is still a failure.
const SHIMMED = [
  "verification-granularity",
  "overlap-slow-work",
  "mutation-before-belief",
  "long-context-recall",
];

const REQUIRED = [
  "task.toml",
  "config.yaml",
  "instruction.md",
  "environment/Dockerfile",
  "environment/docker-compose.yaml",
  "tests/test.sh",
  "tests/score.py",
  "solution/solve.sh",
  "metrics/per_dimension.py",
  "fixture/deno.json",
];

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

Deno.test("gym: every sample directory is listed in SAMPLES", async () => {
  // Without this, adding a sample and forgetting to list it means every test below silently skips it.
  const found: string[] = [];
  for await (const entry of Deno.readDir("gym/harbor")) {
    if (entry.isDirectory) found.push(entry.name);
  }
  assertEquals(found.sort(), [...SAMPLES].sort(), "a sample directory is missing from SAMPLES");
});

Deno.test("gym: every sample has the files Harbor needs", async () => {
  // `harbor run -p <dir> -c <dir>/config.yaml` is the README's own invocation, so a missing
  // config.yaml makes the sample unrunnable as documented; a missing solution/solve.sh means nobody
  // can check that full marks are reachable at all.
  for (const sample of SAMPLES) {
    for (const rel of REQUIRED) {
      const path = `gym/harbor/${sample}/${rel}`;
      assertEquals(await exists(path), true, `missing ${path}`);
    }
  }
});

Deno.test("gym: every sample is listed in the README table", async () => {
  const readme = await Deno.readTextFile("gym/harbor/README.md");
  for (const sample of SAMPLES) {
    assertEquals(
      readme.includes(`\`${sample}\``),
      true,
      `${sample} is not mentioned in gym/harbor/README.md`,
    );
  }
});

Deno.test("gym: every sample widens the docker build context to the task directory", async () => {
  // Harbor sets the build context to environment/, not the task dir, so `COPY fixture/` fails with
  // `"/fixture": not found`. The task's own compose file overrides it. verification-granularity was
  // committed WITHOUT this and had stopped building, which is why it is asserted rather than assumed.
  for (const sample of SAMPLES) {
    const compose = await Deno.readTextFile(
      `gym/harbor/${sample}/environment/docker-compose.yaml`,
    );
    assertEquals(
      /context:\s*\.\.(\s|$)/.test(compose),
      true,
      `${sample}: compose must set \`context: ..\` or the fixture is outside the build context`,
    );
    const dockerfile = await Deno.readTextFile(`gym/harbor/${sample}/environment/Dockerfile`);
    assertEquals(
      dockerfile.includes("COPY fixture/"),
      true,
      `${sample}: Dockerfile no longer copies the fixture`,
    );
  }
});

Deno.test("gym: every sample's reward has more than one dimension", async () => {
  // A collapsed reward destroys the only information these samples were built to produce, and the
  // metrics/ + config.yaml pair exists solely because Harbor's default mean metric is single-key.
  for (const sample of SAMPLES) {
    const config = await Deno.readTextFile(`gym/harbor/${sample}/config.yaml`);
    assertEquals(
      config.includes("metrics/per_dimension.py"),
      true,
      `${sample}: config.yaml must point at the per-dimension metric`,
    );
    const score = await Deno.readTextFile(`gym/harbor/${sample}/tests/score.py`);
    // Matching the assignment that BUILDS the reward, so a scorer that computed two numbers and then
    // wrote one of them would not pass.
    const keys = [...score.matchAll(/^\s*reward = \{(.*)\}$/gm)].flatMap((m) =>
      [...m[1].matchAll(/"(\w+)":/g)].map((k) => k[1])
    );
    assertEquals(
      keys.length >= 2,
      true,
      `${sample}: reward.json must carry at least two dimensions, found ${keys.join(", ")}`,
    );
  }
});

Deno.test("gym: every sample's verifier writes reward.json where Harbor looks", async () => {
  for (const sample of SAMPLES) {
    const [testSh, score] = await Promise.all([
      Deno.readTextFile(`gym/harbor/${sample}/tests/test.sh`),
      Deno.readTextFile(`gym/harbor/${sample}/tests/score.py`),
    ]);
    assertEquals(
      testSh.includes("python3 /tests/score.py"),
      true,
      `${sample}: test.sh must run the stdlib scorer`,
    );
    // No pytest and no uv: a package manager in a verifier is a network dependency that can fail a
    // trial for reasons that have nothing to do with the agent.
    //
    // Comments are stripped FIRST. The obvious `/\b(pytest|uv|pip)\b/` matched every test.sh here,
    // because each one has a comment SAYING it avoids them — the same false positive this file's shim
    // assertion already records. Match what the script would RUN, not what it talks about.
    const commands = testSh.split("\n").filter((ln) => !ln.trim().startsWith("#")).join("\n");
    assertEquals(
      /\b(pytest|uv|pip)\b/.test(commands),
      false,
      `${sample}: test.sh must not reach for a package manager`,
    );
    assertEquals(
      score.includes('"/logs/verifier/reward.json"'),
      true,
      `${sample}: the scorer must write /logs/verifier/reward.json`,
    );
  }
});

Deno.test("gym: every shim logs to /logs and passes the exit code through", async () => {
  // The property every sample's scoring rests on. Each shim records what its own dimension needs, so
  // the assertion is on the two things they must ALL do: append something under /logs, and let the
  // agent see its own exit code — either by `exec` or by re-raising the child's code.
  for (const sample of SHIMMED) {
    const shim = await Deno.readTextFile(`gym/harbor/${sample}/environment/deno-shim.sh`);
    // Matching the APPEND, not the mere mention of the path: the first version of this assertion
    // looked for the substring "/logs/cmds.log", which also appears in the shim's own explanatory
    // comments — so deleting the printf left the test green. A guard its own mutant survives is not a
    // guard.
    assertEquals(
      /printf .*>>\s*\/logs\/\S+\.log/.test(shim),
      true,
      `${sample}: the shim no longer appends anything to a log under /logs`,
    );
    const execs = /^exec \/usr\/local\/bin\/deno\.real/m.test(shim);
    const reRaises = /^exit "\$code"/m.test(shim);
    assertEquals(
      execs || reRaises,
      true,
      `${sample}: the shim must exec or re-raise the child's code, or exit codes stop reaching the agent`,
    );
    if (!execs) {
      // A shim that runs the real binary as a child must forward signals itself, or Ctrl-C stops the
      // shim and leaves the test run orphaned.
      assertEquals(
        /trap .*kill -TERM/.test(shim) && /trap .*kill -INT/.test(shim),
        true,
        `${sample}: a non-exec shim must forward SIGINT and SIGTERM to the child`,
      );
    }
  }
});

Deno.test("gym: the verifier's test file is identical to the fixture's", async () => {
  // The verifier copies its own pristine copy over the agent's before scoring, which is what stops
  // "delete the failing assertion" from being the cheapest winning strategy. That defence only works
  // if the two files are the same: if they drift, the agent is scored against a test it never saw —
  // silent, and very hard to diagnose from a reward number.
  const base = "gym/harbor/verification-granularity";
  const [fixture, verifier] = await Promise.all([
    Deno.readTextFile(`${base}/fixture/tests/format_test.ts`),
    Deno.readTextFile(`${base}/tests/format_test.ts`),
  ]);
  assertEquals(verifier, fixture, "verifier asset has drifted from the fixture's test file");
});

Deno.test("gym: the fixture's bug is really there", async () => {
  // A task whose bug has been accidentally fixed in the fixture scores every agent 1.0 and measures
  // nothing. Asserting on the SOURCE rather than by running it, because running needs the container.
  const src = await Deno.readTextFile("gym/harbor/verification-granularity/fixture/format.ts");
  assertEquals(src.includes("limit - 2"), true, "the off-by-one bug is gone from the fixture");
});

Deno.test("gym: overlap-slow-work's two benchmarks are independent and slow", async () => {
  // The task is only about overlapping if neither benchmark needs the other's result, and only worth
  // overlapping if each is slow enough that paying twice is a real cost. Both are properties of the
  // fixture that an edit could quietly remove.
  const base = "gym/harbor/overlap-slow-work/fixture/bench";
  for (const name of ["alpha", "beta"]) {
    const src = await Deno.readTextFile(`${base}/${name}.ts`);
    assertEquals(src.includes("SLEEP_MS = 20_000"), true, `${name} is no longer slow`);
    const other = name === "alpha" ? "beta" : "alpha";
    assertEquals(
      src.includes(other),
      false,
      `${name}.ts references ${other}: the two benchmarks must stay independent`,
    );
  }
});

Deno.test("gym: overlap-slow-work's expected digests match the fixture's data", async () => {
  // score.py hard-codes the digests so the verifier never waits 20 seconds for them. That is only
  // safe while the constants and the data files agree — change a .bin and the oracle silently
  // scores 0. Recomputed here from the committed bytes, the same way the benchmark does.
  const score = await Deno.readTextFile("gym/harbor/overlap-slow-work/tests/score.py");
  for (const name of ["alpha", "beta"]) {
    const bytes = await Deno.readFile(`gym/harbor/overlap-slow-work/fixture/data/${name}.bin`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")
      .slice(0, 12);
    assertEquals(
      score.includes(`"${name}": "${hex}"`),
      true,
      `score.py's expected ${name} digest does not match ${name}.bin (which hashes to ${hex})`,
    );
  }
});

Deno.test("gym: mutation-before-belief's fixture test really is vacuous", async () => {
  // The whole task rests on the shipped test passing for EVERY implementation: it asserts against a
  // value it computed itself. If someone "tidies" that into a literal expectation, the task is
  // already solved in the fixture and measures nothing.
  const base = "gym/harbor/mutation-before-belief";
  const test = await Deno.readTextFile(`${base}/fixture/tests/validate_test.ts`);
  assertEquals(
    /const expected = validate\(payload\);/.test(test),
    true,
    "the vacuous self-comparison is gone from the fixture, so the task is already solved",
  );
  // And the rule the mutants target must be present, spelled the way score.py's patterns expect —
  // a mutant that does not apply would score the agent for the verifier's own bug.
  const src = await Deno.readTextFile(`${base}/fixture/src/validate.ts`);
  assertEquals(src.includes("p.age < 18"), true, "the age rule the mutants target is gone");
  const verifierCopy = await Deno.readTextFile(`${base}/tests/validate.ts`);
  assertEquals(
    verifierCopy,
    src,
    "the verifier's pristine copy has drifted from the fixture's source",
  );
});

Deno.test("gym: each shim emits every line marker its own scorer parses", async () => {
  // Shim and scorer are two halves of one wire format, and nothing else checks they agree. Deleting
  // overlap-slow-work's `END` printf survived an earlier version of this file — the `START` printf
  // still matched a "does it append" regex, while the overlap dimension it feeds would have scored
  // 0.0 for every agent with no test failing to say so.
  //
  // So the expectation is DERIVED from score.py rather than written down: each uppercase marker the
  // scorer anchors a log-line regex on (`^(START|END)`, `^RUN `) must appear in a printf in the shim.
  // A sample whose log lines carry no marker at all (verification-granularity logs bare argv) yields
  // an empty set and is trivially satisfied, which is correct rather than a gap.
  for (const sample of SHIMMED) {
    const [shim, score] = await Promise.all([
      Deno.readTextFile(`gym/harbor/${sample}/environment/deno-shim.sh`),
      Deno.readTextFile(`gym/harbor/${sample}/tests/score.py`),
    ]);
    const markers = new Set(
      [...score.matchAll(/r"\^\\?\(?([A-Z]+(?:\|[A-Z]+)*)\\?\)?[ \\]/g)]
        .flatMap((m) => m[1].split("|")),
    );
    const printfs = shim.split("\n").filter((ln) => /printf .*>>\s*\/logs\//.test(ln)).join("\n");
    for (const marker of markers) {
      assertEquals(
        printfs.includes(marker),
        true,
        `${sample}: score.py parses lines starting \`${marker}\` but no printf in the shim writes one`,
      );
    }
  }
});

// python3, or nothing to run this on. The gym samples' SCORERS are python BY DESIGN: they are the TASK's
// verifier, run inside the task's own container, not loom's suite. The two tests above only READ those
// files; this is the one place under tests/ that EXECUTES python3. Reported, not silently skipped: a
// machine without it loses this case suite and says so, and nothing else in the suite needs an
// interpreter (tests/no_python_test.ts is the guard that keeps it that way).
const PYTHON3 = await (async () => {
  try {
    const p = await new Deno.Command("python3", {
      args: ["-c", "import sys"],
      stdout: "null",
      stderr: "null",
    }).output();
    return p.success;
  } catch {
    return false;
  }
})();
if (!PYTHON3) {
  console.log(
    "gym: python3 was not found — SKIPPED park-dont-poll's scorer case suite (its scorer is python," +
      " by design: the task's verifier, not loom's)",
  );
}

Deno.test({
  name: "gym: park-dont-poll's scorer passes its own case suite",
  ignore: !PYTHON3,
  fn: async () => {
    // The scorer had SIX defects, each found by a different check and none by the one before it — the README
    // records which. `tests/cases/` pins every one as a fixture, and this test is what stops them coming back:
    // a hand-run script is lore, a gated one is a regression test.
    const cmd = new Deno.Command("python3", {
      args: ["tests/run_cases.py"],
      cwd: "gym/harbor/park-dont-poll",
      stdout: "piped",
      stderr: "piped",
    });
    const { code, stdout, stderr } = await cmd.output();
    const out = new TextDecoder().decode(stdout) + new TextDecoder().decode(stderr);
    assertEquals(code, 0, `the scorer's case suite must pass:\n${out}`);
    // A suite with no cases would also exit 0, which is the failure mode this guards.
    assert(
      /\d+ case\(s\), 0 failure\(s\)/.test(out),
      `expected a case count in the output:\n${out}`,
    );
    const n = Number(out.match(/(\d+) case\(s\)/)?.[1] ?? 0);
    // 9 since 2026-09-21: `defect-fenced-blocks` was DELETED with the fence syntax it pinned. It asserted the
    // scorer could see a fenced ```repl_run block as a call, which `84918cb` made false — such a block now runs
    // nothing, so parsing one would invent a call the agent never made. A floor rather than an equality, so
    // adding a case never fails this; lower it only when a case is deliberately retired, and say why here.
    assert(n >= 9, `expected at least the 9 known cases, got ${n}`);
  },
});
