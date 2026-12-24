/**
 * A `ps` THAT CANNOT ANSWER IS NOT A MACHINE WITH NO CHILDREN — proved by fault injection, not by reading.
 *
 * THE DEFECT (card t20261109-232317-f26b). `descendants()` got its answer from ONE `ps` and answered `[]`
 * when that `ps` failed, so a teardown that walks BEFORE it kills — `reapTree`, `tools/orphans.ts`'s
 * `killTree` — killed its ROOT ALONE and reported success. A test then passed on a half kill because the
 * walk it rested on had failed instead of found nothing. The same shape was a real product bug the same
 * night one layer up in `loom/doctor.ts` (its process-table read collapsed "I could not ask" into `[]` and the sweep
 * pruned every pidfile of a live run); the doctor's `snapshotOrNull` fixed that, and this is the rule
 * arriving where the killing happens.
 *
 * THE INJECTION IS A `ps` EARLIER ON `PATH`, the same instrument the doctor's fix was proved with, and the
 * reason it needs no seam in the code under test is measured: `new Deno.Command("ps", …)` resolves a bare
 * name through the PATH of the process that spawns it, so a shell script called `ps` in a directory put
 * first on PATH is what the code runs. It goes on the PATH of a CHILD that runs the code (`inFakePs`), never
 * on this process's.
 *
 * ASSERTED BY PID IDENTITY, never by a count or a grep: `pidAlive` is `Deno.kill(pid, 0)`, and the two
 * pids under the shell are asked about one at a time.
 */
import { assert, assertEquals } from "@std/assert";
import { pidAlive, reapTree, unusedSleepSeconds } from "./spawned.ts";
import { until } from "./poll.ts";
import { scratchDir } from "./fixtures/scratch.ts";

/**
 * THE CODE UNDER TEST, RUN IN A CHILD PROCESS whose `PATH` starts with a `ps` that runs `script`
 * (`fixtures/fake_ps_child.ts` holds the cases). Returns the child's result and what it printed.
 *
 * THE WHOLE FILE'S INSTRUMENT, and why the fake goes on a CHILD's `PATH`: `PATH` is process state, and
 * `deno test --parallel` runs every test file in one process, so a fake `ps` put on this process's `PATH`
 * (`Deno.env.set`) was found by every other file's `ps` too — repl_subprocess_leak / mcp_owner /
 * provider_config failed with "ps exited 127" whenever they overlapped this file (measured: 3 of 3 runs
 * together, 0 of 3 without it). A child's environment reaches the code that child runs and nothing else,
 * so the production modules need no hook for the injection: `new Deno.Command("ps", …)` resolves the bare
 * name through the PATH of the process that spawns it.
 */
/** What a child case returns: JSON, shaped by the case it ran, asserted on field by field. */
// deno-lint-ignore no-explicit-any
type ChildValue = any;

async function inFakePs(
  script: string,
  which: string,
  args: Record<string, unknown> = {},
): Promise<{
  ok: boolean;
  value?: ChildValue;
  error?: { name?: string; message: string };
  stdout: string;
  stderr: string;
}> {
  const dir = await scratchDir("fake-ps-");
  const file = dir + "/ps";
  await Deno.writeTextFile(file, "#!/bin/sh\n" + script + "\n");
  await Deno.chmod(file, 0o755);
  const resultFile = dir + "/result.json";
  const had = Deno.env.get("PATH");
  try {
    const out = await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--quiet",
        new URL("./fixtures/fake_ps_child.ts", import.meta.url).pathname,
        which,
        JSON.stringify(args),
        resultFile,
      ],
      env: { PATH: dir + (had ? ":" + had : "") },
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    const stdout = new TextDecoder().decode(out.stdout);
    const stderr = new TextDecoder().decode(out.stderr);
    let result: { ok: boolean; value?: unknown; error?: { name?: string; message: string } };
    try {
      result = JSON.parse(await Deno.readTextFile(resultFile));
    } catch {
      throw new Error(
        "the fake-ps child wrote no result (exit " + out.code + "):\n" + stdout + stderr,
      );
    }
    return { ...result, stdout, stderr };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** `inFakePs` for a case that must RETURN: its value, or the child's error with what it printed. */
async function valueIn(
  script: string,
  which: string,
  args: Record<string, unknown> = {},
): Promise<ChildValue> {
  const r = await inFakePs(script, which, args);
  if (!r.ok) {
    throw new Error(which + " threw in the fake-ps child: " + r.error?.message + "\n" + r.stderr);
  }
  return r.value;
}

/**
 * `pid`'s DIRECT children, read with an ABSOLUTE path.
 *
 * `/bin/ps`, never `ps`: while the injection is on PATH the code under test cannot see the tree, and the
 * test has to — that difference IS the claim. A direct child is enough because the shape under test is one
 * shell over one `sleep`.
 */
async function realChildren(pid: number): Promise<number[]> {
  const out = await new Deno.Command("/bin/ps", { args: ["-Ao", "pid=,ppid="] }).output();
  const kids: number[] = [];
  for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
    const [kid, parent] = line.trim().split(/\s+/).map(Number);
    if (kid && parent === pid) kids.push(kid);
  }
  return kids;
}

/** A DETACHED shell running `script`, so the pid handed back is a shell that FORKS (`; :` in a script). */
async function shellPid(script: string): Promise<number> {
  const out = await new Deno.Command("sh", {
    args: ["-c", "sh -c " + JSON.stringify(script) + " >/dev/null 2>&1 & echo $!"],
    stdout: "piped",
    stderr: "null",
  }).output();
  const pid = Number(new TextDecoder().decode(out.stdout).trim());
  assert(Number.isInteger(pid) && pid > 0, "the spawner must report a pid");
  return pid;
}

/** Every parentless `sleep <secs>` on this machine — the orphan a half kill leaves, found by its argv. */
async function sleepOrphans(secs: number): Promise<number[]> {
  const out = await new Deno.Command("/bin/ps", { args: ["-eo", "pid,ppid,command"] }).output();
  const found: number[] = [];
  const re = new RegExp("^\\s*(\\d+)\\s+(\\d+)\\s+(?:/\\S+/)?sleep " + secs + "$");
  for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
    const m = re.exec(line);
    if (m && Number(m[2]) <= 1) found.push(Number(m[1]));
  }
  return found;
}

/** Kill these and wait until `Deno.kill(p, 0)` says each is gone, so one test cannot leak into the next. */
async function killAndWait(pids: number[]): Promise<void> {
  for (const p of pids) {
    try {
      Deno.kill(p, "SIGKILL");
    } catch { /* gone already */ }
  }
  await until(
    "the pids to be gone",
    () => pids.every((p) => !pidAlive(p)),
    () => "still alive: " + pids.filter(pidAlive).join(","),
    10_000,
  );
}

/**
 * THE FOUR READINGS, one case each, and the fourth is the one that proves the ORDER of the checks.
 *
 * A `ps` that exits 1 while printing a perfectly plausible table is why the exit code is checked BEFORE the
 * bytes: read the bytes first and that case is `walked` with two children that do not exist.
 */
Deno.test("walkDescendants: every way a ps can fail to answer is `unreadable`, never an empty tree", async () => {
  const cases: Array<[string, string, RegExp]> = [
    ["exits 1 with nothing on stdout", "exit 1", /exited 1/],
    ["exits 0 and prints nothing at all", "exit 0", /printed nothing at all/],
    [
      "prints bytes that are not a process table",
      "echo 'not a process table'",
      /no process line that parses/,
    ],
    ["prints a plausible table AND exits 1", "printf '  1     0\n  2     1\n'\nexit 1", /exited 1/],
  ];
  for (const [what, script, why] of cases) {
    const walk = await valueIn(script, "walkDescendants", { pid: Deno.pid });
    assertEquals(
      walk.read,
      "unreadable",
      "a ps that " + what + " must not read as a pid with no children",
    );
    if (walk.read === "unreadable") {
      assert(why.test(walk.why), "the answer must name WHICH read failed: " + walk.why);
    }
  }
});

/**
 * THE HALF KILL, MEASURED — and this is the card's claim rather than its warning.
 *
 * `reapTree` still kills the root when it cannot enumerate (a live process is worse than an unattributed
 * grandchild), so the test asserts BOTH facts: the root is dead, and the grandchild is ALIVE — an orphan
 * nobody enumerated, which is exactly the shape the 40 reparented `sleep`s had. It comes back as a value
 * (`walk.read === "unreadable"` with its own `why`), which is what lets a caller refuse to call it a
 * success.
 */
Deno.test("reapTree: a tree it cannot READ is killed at the ROOT ALONE, and the fact comes back", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const root = await shellPid("sleep " + secs + "; :");
  let grandchild = 0;
  try {
    await until(
      "the shell to fork its sleep",
      async () => {
        grandchild = (await realChildren(root))[0] ?? 0;
        return grandchild > 0;
      },
      () => "no child under pid " + root,
      20_000,
    );
    const out = await valueIn("exit 1", "reapTree", { pid: root });
    assertEquals(out.root, root);
    assertEquals(
      out.walk.read,
      "unreadable",
      "a read that failed must never look like a tree with no children",
    );
    if (out.walk.read === "unreadable") assert(/exited 1/.test(out.walk.why), out.walk.why);
    assertEquals(
      pidAlive(root),
      false,
      "the ROOT must still be killed: a live process is worse than an unattributed grandchild",
    );
    assertEquals(
      pidAlive(grandchild),
      true,
      "the half kill is REAL — pid " + grandchild +
        " survived, which is what `unreadable` is warning about",
    );
  } finally {
    // The injected `ps` is gone by now, so this walk can actually see the tree.
    await reapTree(root);
    await killAndWait(grandchild ? [grandchild] : []);
  }
});

/**
 * THE CALLER THAT USED TO DEPEND ON THE WALK: `withSpawned` is what a test uses to hold a process. Its
 * teardown used to be a `ps` walk, and a walk that could not read the machine killed the root alone — so
 * this test pinned the sentence that half kill failed with. Its child now leads a PROCESS GROUP and is
 * killed by group, so the same broken `ps` costs NOTHING: the body's value comes back and the grandchild
 * the old walk left standing is gone. Asserted with the fake `ps` still on PATH, which is the point.
 */
Deno.test("withSpawned: needs no ps — under a ps that exits 1 the whole tree still dies", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const r = await inFakePs("exit 1", "withSpawned", { script: "sleep " + secs + "; :" });
  const orphans = await sleepOrphans(secs);
  try {
    assert(r.ok, "the teardown failed: " + JSON.stringify(r.error));
    assertEquals(r.value, "the body ran");
    assertEquals(orphans, [], "the grandchild outlived a group teardown");
  } finally {
    await killAndWait(orphans);
  }
});

/**
 * THE OTHER HALF OF THE SAME RULE: a body that threw KEEPS ITS OWN ERROR — the teardown must not talk over
 * the failure that got you there — and the tree is still gone. This is the branch a mutant can hide in:
 * replace the rethrow with the teardown's own outcome and every other test still passes.
 */
Deno.test("withSpawned: the body's own error survives the teardown, and the tree is still killed", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const r = await inFakePs("exit 1", "withSpawned", {
    script: "sleep " + secs + "; :",
    bodyThrows: "the body's own failure",
  });
  const caught: unknown = r.ok ? r.value : new Error(r.error?.message);
  const orphans = await sleepOrphans(secs);
  try {
    assert(caught instanceof Error, "the body's error must come out: " + String(caught));
    assertEquals(
      caught.message,
      "the body's own failure",
      "the teardown must not replace the error the body threw",
    );
    assertEquals(orphans, [], "the grandchild outlived a group teardown");
  } finally {
    await killAndWait(orphans);
  }
});

/**
 * THE SWEEPER'S REFUSAL. `orphans --kill` used to print `orphans: none` over a machine it could not read;
 * now it names which read failed, claims no kill, and exits non-zero so a script cannot mistake it for a
 * clean sweep.
 */
Deno.test("orphans --kill: an unreadable machine is a NAMED refusal, not a clean sweep", async () => {
  const r = await inFakePs("exit 1", "orphansMain", { argv: ["--kill"] });
  assert(r.ok, "orphans' main threw: " + r.error?.message + "\n" + r.stderr);
  const code = r.value;
  const text = r.stdout;
  assertEquals(code, 1, "the tool must not exit as if it had swept: " + text);
  assert(text.includes("COULD NOT READ THE MACHINE"), text);
  assert(
    text.includes("ps exited 1"),
    "the line must name WHICH read failed, not that something went wrong: " + text,
  );
  assertEquals(/killed \d+ of/.test(text), false, "it must not claim a kill count: " + text);
  assertEquals(
    text.includes("orphans: none"),
    false,
    "it must not claim the machine holds nothing: " + text,
  );
});

/** The other three refusals `orphanRows` has to keep apart — the header is what a real reading carries. */
Deno.test("orphanRows: no ps, no header, and a header with no parseable row are three sentences", async () => {
  const cases: Array<[string, RegExp]> = [
    ["exit 1", /exited 1/],
    ["exit 0", /no header row/],
    ["echo 'not a process table'", /no header row/],
    ["printf '  PID  PPID      ELAPSED COMMAND\nnot a row\n'", /no process line that parses/],
  ];
  for (const [script, why] of cases) {
    const reading = await valueIn(script, "orphanRows");
    assertEquals(
      reading.read,
      "unreadable",
      "a ps that ran " + JSON.stringify(script) + " must not look like an empty machine",
    );
    if (reading.read === "unreadable") assert(why.test(reading.why), reading.why);
  }
});

/**
 * THE KILL LOOP'S OWN LINE. `sweep` is the half of `--kill` that can be driven with rows a test made up —
 * a real orphan older than `MIN_AGE_S` cannot be manufactured — and what it must not do is count a blind
 * kill as one of the clean ones.
 */
Deno.test("orphans --kill: a matched process it cannot enumerate is killed ALONE and NOT counted clean", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const root = await shellPid("sleep " + secs + "; :");
  let kid = 0;
  try {
    await until(
      "the shell to fork its sleep",
      async () => {
        kid = (await realChildren(root))[0] ?? 0;
        return kid > 0;
      },
      () => "no child under pid " + root,
      20_000,
    );
    // `age` is what `oldEnough` reads, and this row stands for a matched leftover: the tool's own
    // ten-minute rule is unchanged, and it is the ROW that pretends to be old, never a spawned process.
    const r = await inFakePs("exit 1", "sweep", {
      rows: [{ pid: root, ppid: 1, age: 9999, command: "while :; do :; done # card sweep" }],
    });
    assert(r.ok, "sweep threw: " + r.error?.message + "\n" + r.stderr);
    const counts: { killed: number; alone: number } = r.value;
    const said = [r.stdout];
    assertEquals(counts.alone, 1, "a blind kill must be counted apart: " + JSON.stringify(counts));
    assertEquals(counts.killed, 1, "the root WAS killed: " + JSON.stringify(counts));
    assert(said.join("\n").includes("THE ROOT ALONE"), said.join("\n"));
    assertEquals(
      pidAlive(root),
      false,
      "the root is still killed — the walk failing is not a reason to leave it",
    );
    assertEquals(pidAlive(kid), true, "and its child is the orphan the line is about");
  } finally {
    await reapTree(root);
    await killAndWait(kid ? [kid] : []);
  }
});

/** `orphans`'s `killTree` returns the same value the tests' `reapTree` does — one shape, two teardowns. */
Deno.test("orphans.killTree: the walk's answer is part of the result, for a young process too", async () => {
  const secs = await unusedSleepSeconds(37_000, 9_000);
  const root = await shellPid("sleep " + secs + "; :");
  let kid = 0;
  try {
    await until(
      "the shell to fork its sleep",
      async () => {
        kid = (await realChildren(root))[0] ?? 0;
        return kid > 0;
      },
      () => "no child under pid " + root,
      20_000,
    );
    const out = await valueIn("exit 1", "killTree", { pid: root });
    assertEquals(out.root, root);
    assertEquals(out.walk.read, "unreadable");
    assertEquals(
      out.alive,
      [],
      "the root is gone, which is why `alive` alone cannot carry the warning",
    );
    assertEquals(pidAlive(kid), true);
  } finally {
    await reapTree(root);
    await killAndWait(kid ? [kid] : []);
  }
});

/** A ps that exits 1 is no snapshot: the sweep removes nothing and says why. */
Deno.test("tmpdir sweep: a ps that cannot answer removes no run dir, and says so", async () => {
  const root = await scratchDir("fake-ps-sweep-");
  await Deno.mkdir(root + "/loom-run-0000deadbeef");
  const out = await valueIn("exit 1", "sweepStaleRunDirs", { root });
  assertEquals(out.removed, [], "nothing can be proved dead");
  assertEquals(
    out.kept,
    [{ dir: root, why: "no ps snapshot: nothing can be proved dead" }],
    JSON.stringify(out),
  );
});
