// THE CHILD-START DECISION, the deno-subcommand decision, and what a compiled child can narrow.
//
// This is the unit half of the 2026-10-21 change (card t20261021-150542-d5ad). The REAL half - a
// compiled artifact run with PATH emptied of `deno`, a repl turn that writes a file, a read outside the
// scope, a write outside it - cannot be a unit test at all (it needs `deno compile`, ~50s per artifact),
// so `tools/package.ts` runs it on every release build and the task report carries the numbers:
//
//   PATH=<empty dir> loom --doctor     exit 0, .loom/doctor/repl-ran.txt written by the child
//
// Until 2026-10-21 that same run had to FAIL naming "a compiled loom needs the Deno CLI on PATH",
// because the release spawned `deno run` for its repl. A compiled loom now re-execs ITSELF, so the
// assertion in the packaging step flipped from "must fail" to "must succeed" - and the note it must
// print about its OWN grant (what a revoke cannot narrow) is asserted there too.
//
// What is here is everything those decisions are made of, driven through injected inputs so no test
// needs a real PATH, a real artifact or a real missing deno - plus ONE subprocess, because
// `Deno.permissions.revoke` cannot be measured in the test runner's own process: revoking `run` here
// would take subprocesses away from every test after it.
import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import {
  CHILD_MARKER,
  CHILD_NO_RUN,
  childNeverCameUp,
  DENO_CLI,
  DENO_ON_PATH_REQUIRED,
  interpreterFor,
  missingDeno,
  onPath,
  replChildStart,
  ReplUnavailableError,
} from "../loom/deno_cli.ts";
import { BAKED_GRANT_MARK, bakedGrantNote, runReplChild } from "../loom/repl/child_host.ts";

const ROOT = fromFileUrl(new URL("../", import.meta.url));

// ── how the repl child is started ───────────────────────────────────────────────────────────────────

Deno.test("child start: from source it is `deno run` with the flags #spawn built, entry LAST", () => {
  const runArgs = ["run", "--quiet", "--allow-read=/w", "--allow-write=/w", "--allow-env"];
  const start = replChildStart({
    standalone: false,
    execPath: "/opt/deno/bin/deno-2.9.7",
    entry: "/tmp/snap/js_repl.ts",
    runArgs,
    allowRun: true,
  });
  assertEquals(start.cmd, "/opt/deno/bin/deno-2.9.7");
  assertEquals(start.args, [...runArgs, "/tmp/snap/js_repl.ts"]);
  assertEquals(
    start.grant,
    "scoped",
    "a source child's grant is the flags, and it can see the scope",
  );
});

Deno.test("child start: compiled, the child is THIS BINARY re-exec'd and no `deno run` flag survives", () => {
  const artifact = "/tmp/dist/loom-0.3.0-x86_64-apple-darwin";
  const start = replChildStart({
    // Every one of these is a `deno run` flag. An artifact answers one as a TASK or drops it - which is
    // exactly the 2026-09-30 bug: it printed `[loom] unknown option --quiet` and EXITED 0.
    runArgs: ["run", "--quiet", "--allow-read=/w", "--deny-write=/w/x", "--allow-run"],
    standalone: true,
    execPath: artifact,
    entry: "/var/folders/x/loom-run-1/repl-child/js_repl.js",
    allowRun: true,
  });
  assertEquals(start.cmd, artifact, "the interpreter is the artifact itself");
  assertEquals(start.args[0], CHILD_MARKER, "the hidden first word says what this process must be");
  assertEquals(
    start.args.at(-1),
    "/var/folders/x/loom-run-1/repl-child/js_repl.js",
    "the child's bundle is the last word",
  );
  assertEquals(start.grant, "baked");
  for (const flag of start.args) {
    assert(
      !flag.startsWith("--allow-") && !flag.startsWith("--deny-") && flag !== "run" &&
        flag !== "--quiet",
      "a `deno run` argument must not reach an artifact's argv: " + flag,
    );
  }
});

Deno.test("child start: compiled, nothing is looked up on PATH, so nothing can be missing", () => {
  // The shape of this is the argument: `replChildStart` takes no PATH and no lookup, so there is no
  // branch in which an artifact could go looking for a `deno` and fail to find one. The proof is that a
  // start comes back with no environment at all consulted.
  const start = replChildStart({
    standalone: true,
    execPath: "/tmp/dist/loom",
    entry: "/tmp/child.js",
    runArgs: [],
    allowRun: true,
  });
  assertEquals(start.cmd, "/tmp/dist/loom");
  // And the ONE flag that does reach a compiled child is the harness's decision about `sh`, because
  // `run` is a grant a revoke CAN take away (`child_host.ts`).
  const noRun = replChildStart({
    standalone: true,
    execPath: "/tmp/dist/loom",
    entry: "/tmp/child.js",
    runArgs: [],
    allowRun: false,
  });
  assertEquals(noRun.args, [CHILD_MARKER, "/tmp/child.js", CHILD_NO_RUN]);
  assertEquals(noRun.grant, "baked");
});

Deno.test("runReplChild: a missing bundle path is refused, and says this is not a human command", async () => {
  const err = await assertRejects(() => runReplChild([]), ReplUnavailableError);
  assertStringIncludes(err.message, CHILD_MARKER);
  assertStringIncludes(err.message, "re-execs itself");
});

// ── `deno info` / `deno doc`: the ONE thing that still needs a real Deno CLI ────────────────────────

Deno.test("interpreter: from source the runtime running loom is used, unchanged", () => {
  // No PATH dependency on the DEVELOPMENT path, deliberately: a checkout must not start failing because
  // somebody's PATH changed. The stub is `find` returning a decoy, to prove it is never consulted.
  const cmd = interpreterFor({
    standalone: false,
    execPath: "/opt/deno/bin/deno-2.9.7",
    path: "/nowhere",
    find: () => "/usr/local/bin/deno",
  });
  assertEquals(cmd, "/opt/deno/bin/deno-2.9.7");
});

Deno.test("interpreter: standalone spawns `deno` from PATH, never the artifact itself", () => {
  const found = "/usr/local/bin/" + DENO_CLI;
  const cmd = interpreterFor({
    standalone: true,
    execPath: "/tmp/dist/loom-0.1.0-x86_64-apple-darwin",
    path: "/usr/local/bin:/usr/bin",
    find: (name, path) => {
      assertEquals(name, DENO_CLI, "the name looked up is what PATH decides");
      assertEquals(
        path,
        "/usr/local/bin:/usr/bin",
        "the PATH handed to the lookup is the one given",
      );
      return found;
    },
  });
  assertEquals(cmd, found);
  // The mutant that shipped: the artifact's own path is a VALID-LOOKING command that answers
  // `unknown option --json` and exits 0, so a fallback here is silent by construction.
  assert(cmd !== "/tmp/dist/loom-0.1.0-x86_64-apple-darwin");
});

Deno.test("interpreter: standalone with no deno on PATH THROWS, and says the REPL does not need one", () => {
  const err = assertThrows(
    () =>
      interpreterFor({
        standalone: true,
        execPath: "/tmp/dist/loom-0.1.0-x86_64-apple-darwin",
        path: "/usr/bin:/bin",
        find: () => null,
      }),
    ReplUnavailableError,
  );
  // What is needed, where it goes, the way out - and, since 2026-10-21, that this is NOT the repl: a
  // compiled loom re-execs itself for that, so telling a person otherwise would send them after a runtime
  // they do not need.
  assertStringIncludes(err.message, "this needs the Deno CLI on PATH");
  assertStringIncludes(err.message, "`deno info` and `deno doc`");
  assertStringIncludes(err.message, "Install it");
  assertStringIncludes(err.message, "or run from source");
  assertStringIncludes(err.message, "The repl does not need it");
  // Neither silent nor ambiguous: the binary that CANNOT do this is named, and so is the PATH searched.
  assertStringIncludes(err.message, "/tmp/dist/loom-0.1.0-x86_64-apple-darwin");
  assertStringIncludes(err.message, "/usr/bin:/bin");
});

Deno.test("interpreter: no PATH at all is said in its own words, not as an empty list", () => {
  const err = assertThrows(
    () => interpreterFor({ standalone: true, execPath: "/tmp/loom", path: null, find: () => null }),
    ReplUnavailableError,
  );
  assertStringIncludes(err.message, "PATH is not set in this process");
  assertStringIncludes(err.message, DENO_ON_PATH_REQUIRED);
  // And `missingDeno` is the one place that wording is built, so nothing can disagree with it.
  assertEquals(err.message, missingDeno("/tmp/loom", null));
});

Deno.test("onPath: finds an executable, refuses a directory and a file without the bit", async () => {
  const dir = await Deno.makeTempDir({ prefix: "loom-onpath-" });
  const empty = await Deno.makeTempDir({ prefix: "loom-onpath-empty-" });
  try {
    assertEquals(onPath(DENO_CLI, dir), null, "an empty directory holds no deno");
    assertEquals(onPath(DENO_CLI, null), null, "no PATH is no deno, and no throw");
    assertEquals(onPath(DENO_CLI, ""), null, "an empty PATH is no deno");
    // A DIRECTORY named deno is not a program: returning it would put a command in argv that fails at
    // spawn, which is the silent shape this module exists to remove.
    await Deno.mkdir(join(dir, DENO_CLI));
    assertEquals(onPath(DENO_CLI, dir), null, "a directory called deno is not an executable");
    await Deno.remove(join(dir, DENO_CLI), { recursive: true });
    await Deno.writeTextFile(join(dir, DENO_CLI), "#!/bin/sh\nexit 0\n");
    assertEquals(onPath(DENO_CLI, dir), null, "a file without the executable bit is not a program");
    await Deno.chmod(join(dir, DENO_CLI), 0o755);
    assertEquals(onPath(DENO_CLI, dir), join(dir, DENO_CLI), "an executable deno is found");
    // The FIRST match wins, the way a shell resolves it — so an install earlier in PATH is the one run.
    assertEquals(onPath(DENO_CLI, empty + ":" + dir), join(dir, DENO_CLI));
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    await Deno.remove(empty, { recursive: true }).catch(() => {});
  }
});

// ── a child that never became a repl ────────────────────────────────────────────────────────────────

Deno.test("childNeverCameUp: quotes the child's own stderr and says nothing was run", () => {
  const said = childNeverCameUp({
    standalone: true,
    exitCode: 0,
    firstStderr: "[loom] unknown option --quiet. Run 'loom --help' for the list.",
  });
  assertStringIncludes(said, "died before it ran anything (exit code 0)");
  assertStringIncludes(said, "unknown option --quiet");
  // A compiled child is this same binary re-exec'd, so its own words ARE the evidence - and the message
  // says so instead of guessing at a missing prerequisite (`deno_cli.ts` `CHILD_MARKER`).
  assertStringIncludes(said, CHILD_MARKER);
  assertStringIncludes(said, "its own account");
  assertEquals(
    said.includes("Deno CLI on PATH"),
    false,
    "a compiled child no longer needs a Deno CLI, so naming one here would be a false lead",
  );
  // The one line that says this is not an answer to the exec, so nobody reads it as one.
  assertStringIncludes(said, "not an answer to the exec");
  // A child killed by a signal has no code, and "exit code null" would be a lie about it.
  const signal = childNeverCameUp({ standalone: false, exitCode: null, firstStderr: "" });
  assertStringIncludes(signal, "exit by signal");
  assertStringIncludes(signal, "child stderr: (nothing)");
  // From source there is no re-exec to explain.
  assertEquals(signal.includes(CHILD_MARKER), false);
});

// ── what a compiled child owes a reader ─────────────────────────────────────────────────────────────

Deno.test("bakedGrantNote: nothing to say when the grant is scoped, and the whole truth when it is not", () => {
  assertEquals(bakedGrantNote([]), null, "a scoped child has no widening to report");
  const note = bakedGrantNote(["read", "write", "net"])!;
  assertStringIncludes(note, BAKED_GRANT_MARK);
  // It must name WHAT is wide, WHY it cannot be narrowed, and WHAT the child did drop - otherwise it is
  // a shrug rather than a report.
  assertStringIncludes(note, "read, write, net");
  assertStringIncludes(note, "WHOLE machine");
  assertStringIncludes(note, "cannot narrow a permission granted globally at build time");
  assertStringIncludes(note, "ffi, sys, remote imports");
  assertStringIncludes(note, "denies `sh`");
  assertStringIncludes(note, "deno task loom");
});

// ── the measurement, in a subprocess: what `revoke` really does ─────────────────────────────────────

Deno.test("narrowSpawnGrant: the boolean grants go, the SCOPE of read/write cannot - measured", async () => {
  // ITS OWN PROCESS, and it has to be: `deno test -A` grants everything globally here, so a revoke of
  // `run` in this process would take subprocesses away from every test that runs after it.
  const dir = await Deno.makeTempDir({ prefix: "loom-narrow-" });
  try {
    const mod = new URL("../loom/repl/child_host.ts", import.meta.url).href;
    // A module with no `start()`: this build's child bundle exports one (`js_repl.ts`), so this is what
    // "an artifact built without its embedded child" would look like.
    const plain = join(dir, "not-a-child.js");
    await Deno.writeTextFile(plain, "export const notStart = 1;\n");
    const script = join(dir, "probe.ts");
    await Deno.writeTextFile(
      script,
      [
        `import { narrowSpawnGrant, runReplChild } from ${JSON.stringify(mod)};`,
        `const q = (n) => Deno.permissions.querySync({ name: n }).state;`,
        `const out = {} as Record<string, unknown>;`,
        `out.before = { ffi: q("ffi"), sys: q("sys"), import: q("import"), run: q("run") };`,
        `await narrowSpawnGrant({ allowRun: true });`,
        `out.runKept = q("run");`,
        `await narrowSpawnGrant({ allowRun: false });`,
        `out.after = {`,
        `  ffi: q("ffi"), sys: q("sys"), import: q("import"), run: q("run"),`,
        `  read: q("read"), write: q("write"), env: q("env"),`,
        `};`,
        `try {`,
        `  new Deno.Command("/bin/echo", { args: ["hi"] }).outputSync();`,
        `  out.spawn = "RAN";`,
        `} catch (e) { out.spawn = String((e as Error).message).slice(0, 60); }`,
        `try {`,
        `  await import(${JSON.stringify("file://" + plain)});`,
        `  out.localImport = "OK";`,
        `} catch (e) { out.localImport = "FAILED " + String((e as Error).message).slice(0, 60); }`,
        `try {`,
        `  await runReplChild([${JSON.stringify(plain)}]);`,
        `  out.noStart = "NO THROW";`,
        `} catch (e) { out.noStart = (e as Error).name + ": " + (e as Error).message; }`,
        `console.log(JSON.stringify(out));`,
      ].join("\n"),
    );
    const r = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--quiet", "--config", join(ROOT, "deno.json"), script],
      cwd: ROOT,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const said = new TextDecoder().decode(r.stderr);
    assertEquals(r.success, true, "the probe must run: " + said.slice(0, 600));
    const out = JSON.parse(new TextDecoder().decode(r.stdout).trim());
    // 1. `-A` really is global to start with, so the probe is measuring something.
    assertEquals(out.before, { ffi: "granted", sys: "granted", import: "granted", run: "granted" });
    // 2. A boolean grant CAN be taken away - including `run`, which the card believed could not be.
    assertEquals(out.runKept, "granted", "allowRun: true must not quietly drop subprocesses");
    for (const name of ["ffi", "sys", "import", "run"]) {
      assertNotEquals(out.after[name], "granted", `narrowSpawnGrant must drop \`${name}\``);
    }
    assertStringIncludes(
      String(out.spawn),
      "run access",
      "the revocation is enforced, not advisory",
    );
    // 3. AND THE SCOPE CANNOT. This assertion is the limitation itself, pinned: if a future Deno makes a
    //    path revoke narrow a global grant, this fails and the compiled child can be scoped properly.
    for (const name of ["read", "write", "env"]) {
      assertEquals(
        out.after[name],
        "granted",
        `\`${name}\` is global in a compiled child and a revoke does not narrow it - ` +
          "see loom/repl/child_host.ts. If this fails, a real narrowing is now possible: take it.",
      );
    }
    // 4. Dropping `import` does not cost a LOCAL module: `loadTools` still works.
    assertEquals(out.localImport, "OK");
    // 5. And a bundle that is not this build's child is refused by name rather than run.
    assertStringIncludes(String(out.noStart), "exports no `start()`");
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});
