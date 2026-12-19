/**
 * THE TWO ENVIRONMENT GUARDS, and why they outlived the file they were written in.
 *
 * Both were in `tests/lanes_guard_test.ts`, deleted with the lanes (2026-10-01) — and NEITHER is about
 * timing. `deno test --parallel` runs every test FILE in ONE process with ONE environment, so a HOME that
 * one file moves in-process is the HOME every sibling reads at that moment. Measured on main: `loombot_notices_test`
 * red with another file's temp home in its system prompt, `channel_mcp_test` SKIPPED in 10 of 10 runs (it
 * reads HOME at import), and a 37-file subset red in 57s with `stream_differential` and `document_cap`
 * signing for each other's endpoint. The lanes' timing table is what went; these two are what the table was
 * sitting on top of.
 *
 * THEY MATTER MORE NOW, NOT LESS. The lanes ran a FIXED grouping; the inner loop now runs whatever subset a
 * change reaches (`tools/test_changed.ts`), so which files share a process differs on every run. Pinning the
 * two process-global things a subset can collide over is part of that freedom's price.
 *
 * Both scans are SOURCE scans, knowingly: the failure is grouping-dependent, so a test that provokes it on
 * demand does not exist — see each test for what it cannot see.
 *
 * WHERE THE REST WENT: the assertion that `check` still runs the whole suite moved to
 * `tests/test_changed_test.ts`, beside the task wiring it belongs to. `timingRow`, `repoRoot` and the timing
 * margins were the deleted table's own arithmetic and are gone with it.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { fromFileUrl, join } from "@std/path";

/** The repo root, from this file's location — the scans below need absolute paths. */
function repoRoot(): string {
  return fromFileUrl(new URL("..", import.meta.url)).replace(/\/$/, "");
}

Deno.test("no test moves HOME in-process: the code under test is HANDED its home", async () => {
  // `--parallel` runs every test FILE in ONE process with ONE environment, so a HOME a file moves in-process
  // is the HOME every sibling file reads at that moment. Measured on main (2026-09-29,
  // tracking:a-test-leaks-its-temporary-home): loombot_notices_test red with another file's temp home in its
  // system prompt, and channel_mcp_test SKIPPED in 10 of 10 runs (it reads HOME at import), and
  // before that global_update (a write granted to another directory) and the /dirs route (a label under the
  // wrong home). `homeInProcess` pinned DENO_DIR for the window, which cured the cache half of the damage
  // and none of this half: every reader of HOME in the same process still saw the moved one.
  //
  // So no test moves it. The code under test takes its home as a parameter (`HomeArg`, loom/home.ts:
  // `libraryContext`/`libraryRoots`/`globalDir`, `Rollout`'s `home`, `Registry`'s `home`, `workspacePath`,
  // `serveRegistry`'s `home`, `homeDir`'s environment reader), and a test that needs a whole process with
  // another HOME spawns one with `childEnv({ HOME })` (tests/spawned.ts). DENO_DIR is banned beside it for
  // the reason `homeInProcess` existed: a sibling's child derives its module cache from it.
  //
  // A SOURCE SCAN, and knowingly — for the reason retry_h2_test gives for its own: the failure it prevents
  // cannot be provoked on demand. `Deno.env` is not interceptable, and an in-process swap has no behaviour a
  // test can observe until a sibling file happens to read HOME inside its window (1 run in 2, or 1 in 10,
  // depending on the machine). Between a guard that cannot fire deterministically and a crude one that
  // catches the regression at review, the crude one wins. What it cannot see — a key spelled through a
  // variable — is said here rather than pretended away. There is NO exemption: spawned.ts is scanned too.
  const offenders: string[] = [];
  const swap = /\benv\.(set|delete)\(\s*["'\x60](HOME|USERPROFILE|DENO_DIR)["'\x60]/;
  for await (const e of Deno.readDir(join(repoRoot(), "tests"))) {
    if (!e.isFile || !/\.tsx?$/.test(e.name)) continue;
    const lines = (await Deno.readTextFile(join(repoRoot(), "tests", e.name))).split("\n");
    lines.forEach((l, i) => {
      if (swap.test(l)) offenders.push("tests/" + e.name + ":" + (i + 1) + "  " + l.trim());
    });
  }
  assertEquals(
    offenders,
    [],
    "a test never moves this process's HOME: hand the code under test its home (`home` / HomeArg), or run" +
      " the subject in a subprocess with childEnv({ HOME }):\n  " + offenders.join("\n  "),
  );
});

Deno.test("AWS env is swapped in ONE place, which serialises the window", async () => {
  // The sibling of the HOME guard above, in the variables that bit us instead. `--parallel` is one process
  // with one environment, so a file that points AWS_ENDPOINT_URL_* at its own server points every
  // concurrent file at it too. Measured on main 2026-09-29: the full fast lane green in 10s, a 37-file
  // subset red in 57s, `stream_differential` and `document_cap` failing against
  // each other's endpoint — which also made that subset unrunnable, and its timings unmeasurable (the
  // deleted `tools/lanes.ts` timed exactly such subsets; the lock is what made a subset trustworthy).
  //
  // The cure here is NOT the HOME cure. There is no seam to hand an endpoint through: `BedrockProvider`
  // resolves region and credentials through the real AWS chain deliberately, so a local server means the
  // environment. So the swap is allowed, in exactly ONE helper that serialises the windows
  // (`withFakeAws`), and this asserts nobody opens a second, unsynchronised one somewhere else.
  //
  // A SOURCE SCAN, for the reason the HOME guard gives for its own: the failure is grouping-dependent, so
  // a test that provokes it on demand does not exist.
  // EMPTY, and it is meant to stay that way. It held five entries: `tool_meta_wire` took an `AwsTarget`
  // instead, and `bedrock_shape` (3 blocks), `poisoned_history`, `aws_creds_test` and `prewire_stall`
  // (3 blocks, one of them wedging the credential chain through `AWS_CONFIG_FILE` + `AWS_PROFILE` + a
  // sleeping `credential_process`) all go through the lock — the last two keeping their own env semantics
  // via the `extra` overrides and the in-window `set` callback, because for them the environment is the
  // SUBJECT and not the plumbing.
  //
  // So the rule is now absolute rather than aspirational: AWS env is swapped in exactly one place, and
  // that place serialises. A new entry here is a regression, not a TODO.
  const KNOWN: string[] = [];
  const OWNER = "tests/fixtures/fake_rejecting_providers.ts";
  const swap = /\benv\.(set|delete)\(\s*["'\x60]AWS_/;
  const offenders: string[] = [];
  for await (const e of Deno.readDir(join(repoRoot(), "tests"))) {
    if (!e.isFile || !/\.tsx?$/.test(e.name)) continue;
    if ("tests/" + e.name === OWNER || KNOWN.includes("tests/" + e.name)) continue;
    const lines = (await Deno.readTextFile(join(repoRoot(), "tests", e.name))).split("\n");
    lines.forEach((l, i) => {
      if (swap.test(l)) offenders.push("tests/" + e.name + ":" + (i + 1) + "  " + l.trim());
    });
  }
  for await (const e of Deno.readDir(join(repoRoot(), "tests", "fixtures"))) {
    if (!e.isFile || !/\.tsx?$/.test(e.name)) continue;
    if ("tests/fixtures/" + e.name === OWNER) continue;
    if (KNOWN.includes("tests/fixtures/" + e.name)) continue;
    const lines = (await Deno.readTextFile(join(repoRoot(), "tests", "fixtures", e.name)))
      .split("\n");
    lines.forEach((l, i) => {
      if (swap.test(l)) {
        offenders.push("tests/fixtures/" + e.name + ":" + (i + 1) + "  " + l.trim());
      }
    });
  }
  assertEquals(
    offenders,
    [],
    "AWS_* environment is swapped outside " + OWNER +
      ", so two files can race for the SDK's endpoint." +
      " Use `withFakeAws(url, fn)`, which serialises the window:\n  " + offenders.join("\n  "),
  );
  // And the owner really does serialise: a second window must queue, not interleave.
  const src = await Deno.readTextFile(join(repoRoot(), OWNER));
  assert(
    /awsEnvWindow\s*=\s*run\.catch/.test(src),
    OWNER + " no longer chains its windows — withFakeAws must queue behind the open one",
  );
});

Deno.test("withFakeAws windows do not interleave, and a failure does not wedge the queue", async () => {
  // The lock's own behaviour, in the two ways it can be got wrong: overlapping windows, and a rejected
  // window left as the tail so every later caller inherits the rejection.
  const { withFakeAws } = await import("./fixtures/fake_rejecting_providers.ts");
  let open = 0;
  const seen: number[] = [];
  const window = (url: string) =>
    withFakeAws(url, async () => {
      seen.push(++open);
      await new Promise((r) => setTimeout(r, 5));
      assertEquals(
        Deno.env.get("AWS_ENDPOINT_URL_BEDROCK_RUNTIME"),
        url,
        "its own endpoint, throughout",
      );
      open--;
    });
  const failing = withFakeAws("http://127.0.0.1:1", () => Promise.reject(new Error("boom")));
  const after = Promise.all([window("http://127.0.0.1:2"), window("http://127.0.0.1:3")]);
  await assertRejects(() => failing, Error, "boom", "the caller still sees its own failure");
  await after; // and the queue kept moving
  assertEquals(seen, [1, 1], "never two windows open at once");
});

Deno.test("a spawned child is TOLD its bedrock endpoint: a window's is not inherited", async () => {
  // THE THIRD GUARD, and the one the window lock cannot be: a child's environment is COPIED at spawn, so
  // a spawn that happens while a window is open hands the child that window's endpoint and its fake keys,
  // and the child keeps them after the window is over. `clearEnv` defaults to false and Deno 2.9.7 cannot
  // unset one key (`env: { K: undefined }` throws `serde_v8 error: expected: string, got: undefined`), so
  // the endpoint is NAMED in `childEnv` instead (`tests/spawned.ts`): the wall by default, whatever the
  // caller says when it wants its own. This is the measurement, and it bites: the window url below is
  // distinguishable from the wall, so an inheriting `childEnv` fails the assertion.
  const { childEnv } = await import("./spawned.ts");
  const { AWS_WALL, withFakeAws } = await import("./fixtures/fake_rejecting_providers.ts");
  const PROBE = "console.log(Deno.env.get('AWS_ENDPOINT_URL_BEDROCK_RUNTIME') ?? '(unset)')";
  const endpointInChild = async (): Promise<string> => {
    const r = await new Deno.Command(Deno.execPath(), {
      args: ["eval", PROBE],
      env: childEnv({}),
      stdout: "piped",
      stderr: "piped",
    }).output();
    return new TextDecoder().decode(r.stdout).trim();
  };
  assertEquals(await endpointInChild(), AWS_WALL, "outside a window, a child gets the wall");
  await withFakeAws("http://127.0.0.1:7", async () => {
    assertEquals(
      await endpointInChild(),
      AWS_WALL,
      "a child spawned while a window is open must NOT inherit that window's bedrock endpoint",
    );
  });
  // And the escape hatch is explicit, not inherited: a test whose child must see its fake server says so.
  assertEquals(
    childEnv({ AWS_ENDPOINT_URL_BEDROCK_RUNTIME: "http://127.0.0.1:8" })
      .AWS_ENDPOINT_URL_BEDROCK_RUNTIME,
    "http://127.0.0.1:8",
    "the caller still wins — a child is pointed at a fake server by NAME, never by luck",
  );
});

Deno.test("withFakeAws serialises windows ACROSS isolates, not merely within one", async () => {
  // THE LOCK IS A DIRECTORY UNDER TMPDIR, NOT A MODULE-LEVEL PROMISE CHAIN, and this is the test that says
  // why. `deno test --parallel` gives each test FILE its OWN ISOLATE — measured 2026-10-09 with four probe
  // files: "MODULE LOADED" printed FOUR times, each file saw its own array, and all four reported the SAME
  // `Deno.pid` — while the ENVIRONMENT they all swap is the OS's and is shared by every one of them. So the
  // chain above is one lock PER FILE: with two probe files it let both windows open at once (B read A's
  // endpoint, A read `undefined`) and both probes went red.
  //
  // The pair is a SUBPROCESS, because the case under test cannot exist inside one isolate: it needs two
  // files of one run. A probe named without `_test` is not collected by the suite, so this costs one
  // `deno test` of two tiny modules and nothing on a normal run.
  const pair = ["tests/fixtures/aws_window_probe_a.ts", "tests/fixtures/aws_window_probe_b.ts"];
  const out = await new Deno.Command(Deno.execPath(), {
    args: ["test", "-A", "--no-check", "--parallel", ...pair],
    cwd: repoRoot(),
    env: { NO_COLOR: "1" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
  assert(
    out.success,
    "two windows overlapped across two files of one run — withFakeAws must exclude across ISOLATES " +
      "(a promise chain in its module cannot; the lock has to live in the file system):\n" + text,
  );
});

Deno.test("a fake-AWS window never leaves the endpoint UNSET, so a sibling's import cannot overwrite it", async () => {
  // THE GAP THIS PINS (afcf210). `fake_rejecting_providers.ts` installs the wall at IMPORT, in whichever isolate
  // loads it next, whenever the endpoint is unset - and that install takes no lock. A window that DELETED the
  // endpoint before setting its own url left a moment in which a sibling's import wrote the wall over it: one
  // test reached 127.0.0.1:1 inside its own window and rode the whole retry ladder (8m28s). So the window must
  // OVERWRITE the endpoint, never delete it. A sibling isolate samples the variable while windows open and
  // close here; it must never read it unset. Measured with the delete put back: unset reads in every run.
  const { withFakeAws } = await import("./fixtures/fake_rejecting_providers.ts");
  const sampler = new Worker(new URL("./fixtures/aws_endpoint_sampler.ts", import.meta.url).href, {
    type: "module",
  });
  try {
    const result = new Promise<{ reads: number; unset: number }>((resolve, reject) => {
      sampler.onmessage = (e) => resolve(e.data);
      sampler.onerror = (e) => {
        e.preventDefault();
        reject(new Error("the sampler isolate failed: " + e.message));
      };
    });
    let done = false;
    result.then(() => done = true, () => done = true);
    const stop = new SharedArrayBuffer(8);
    sampler.postMessage({ stop });
    // The sampler is READING before the first window opens: a cold Worker load could otherwise outlast all the
    // windows, and the sample would cover none of them.
    while (!done && Atomics.load(new Int32Array(stop), 1) === 0) {
      await new Promise((r) => setTimeout(r, 1));
    }
    let windows = 0;
    // A second AND a count of windows, not the second alone: in the full suite a sibling Bedrock file can hold the
    // window lock for most of a minute, and a one-second sample then saw ONE window here (3,108,481 reads, 1
    // window). The loop YIELDS a macrotask every 20 windows so a failed sampler (`done`) is noticed.
    const until = Date.now() + 1000;
    while (!done && (windows < 200 || Date.now() < until)) {
      await withFakeAws("http://127.0.0.1:9", async () => {});
      if (++windows % 20 === 0) await new Promise((r) => setTimeout(r, 0));
    }
    Atomics.store(new Int32Array(stop), 0, 1);
    const { reads, unset } = await result;
    assert(
      reads > 1000 && windows > 50,
      `the sampler and the windows must both have run: ${reads} reads, ${windows} windows`,
    );
    assertEquals(
      unset,
      0,
      `the endpoint was UNSET for ${unset} of ${reads} reads across ${windows} windows`,
    );
  } finally {
    sampler.terminate();
  }
});
