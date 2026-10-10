// THE INTERPRETER DECISION, and the sentence a person reads when there is none.
//
// This is the unit half of the 2026-09-30 fix. The REAL half - a compiled artifact run twice, once with
// the Deno CLI on PATH and once without - cannot be a unit test at all (it needs `deno compile`, ~50s per
// artifact), so `tools/package.ts` runs it on every release build and the numbers are in the task report:
//
//   loom --doctor                        exit 0, .loom/doctor/repl-ran.txt written by the child
//   PATH=<empty dir> loom --doctor        exit 1, "a compiled loom needs the Deno CLI on PATH ..."
//
// What is here is everything that decision is made of, driven through the injected lookup so no test
// needs a real PATH, a real artifact or a real missing deno.
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { join } from "@std/path";
import {
  childNeverCameUp,
  DENO_CLI,
  DENO_ON_PATH_REQUIRED,
  interpreterFor,
  missingDeno,
  onPath,
  ReplUnavailableError,
} from "../loom/deno_cli.ts";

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
  // `unknown option --quiet` and exits 0, so a fallback here is silent by construction.
  assert(cmd !== "/tmp/dist/loom-0.1.0-x86_64-apple-darwin");
});

Deno.test("interpreter: standalone with no deno on PATH THROWS the requirement, never a fallback", () => {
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
  // The requirement, in the words the task asks for: what is needed, where it goes, and the way out.
  assertStringIncludes(err.message, "a compiled loom needs the Deno CLI on PATH to run the repl");
  assertStringIncludes(err.message, "install it");
  assertStringIncludes(err.message, "or run from source");
  // Neither silent nor ambiguous: the binary that CANNOT do this is named, and so is the PATH searched.
  assertStringIncludes(err.message, "/tmp/dist/loom-0.1.0-x86_64-apple-darwin");
  assertStringIncludes(err.message, "/usr/bin:/bin");
  assertStringIncludes(err.message, "Nothing was run");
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

Deno.test("childNeverCameUp: quotes the child's own stderr and says nothing was run", () => {
  const said = childNeverCameUp({
    standalone: true,
    exitCode: 0,
    firstStderr: "[loom] unknown option --quiet. Run 'loom --help' for the list.",
  });
  assertStringIncludes(said, "died before it ran anything (exit code 0)");
  assertStringIncludes(said, "unknown option --quiet");
  assertStringIncludes(
    said,
    DENO_ON_PATH_REQUIRED,
    "a compiled loom must name the requirement here too",
  );
  // The one line that says this is not an answer to the exec, so nobody reads it as one.
  assertStringIncludes(said, "not an answer to the exec");
  // A child killed by a signal has no code, and "exit code null" would be a lie about it.
  const signal = childNeverCameUp({ standalone: false, exitCode: null, firstStderr: "" });
  assertStringIncludes(signal, "exit by signal");
  assertStringIncludes(signal, "child stderr: (nothing)");
  // From source the requirement does NOT apply: deno is running loom, so telling a person to install it
  // would send them after the thing they already have.
  assertEquals(signal.includes(DENO_ON_PATH_REQUIRED), false);
});
