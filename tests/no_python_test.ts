// NO PYTHON IN THE SUITE. Until 2026-09-30 five test files needed python3 on PATH: six stdio MCP peer
// fixtures under tests/fixtures/, two pyte PTY drivers, and the shell shims that exec'd them. It is now a
// hard requirement of nothing here — every MCP peer is a Deno fixture run as `deno run -A <file>`, and the
// PTY tests drive loom through a real pty from TypeScript.
//
// This test is what keeps it that way, and it scans tests/ ITSELF, because the failure it exists to prevent
// is a NEW fixture reaching for an interpreter the machine may not have — which used to surface on a machine
// with no python rather than here. The word is spelled out in this file on purpose, so the scan skips it by
// name: a rule that matched itself would be the whole test.
//
// SCOPE, deliberately: tests/. Loom itself never needed python; what an APP's build step runs, or what a gym
// task is written in, is the app's and the task's business (the harbor samples ship python verifiers), and
// the agent running `sh("python x.py")` is a capability, not a dependency.
import { assertEquals } from "@std/assert";
import { walk } from "@std/fs";
import { fromFileUrl, relative } from "@std/path";

const SELF = "no_python_test.ts";
/**
 * The one file allowed to name it, and why: the gym samples' SCORERS are python — the TASK's verifier, run in
 * the task's container. `gym_samples_test.ts` asserts their shape (`test.sh` runs `python3 /tests/score.py`)
 * and executes one of those suites, with a reported skip when python3 is absent. Nothing else may name it.
 */
const ALLOWED = new Set(["gym_samples_test.ts"]);
/** The word, as a command: `"python3"` as an argument, an `exec python3` shim, or a shebang. */
const PYTHON = /python3?\b/;

/**
 * Comments are stripped FIRST: this file's own header names it, and so do several prose comments in the
 * fixtures. (The same precaution, and the same reason, as the pytest grep in `gym_samples_test.ts`.)
 */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

Deno.test("no python: tests/ holds no .py file, and no test or fixture names python as a command", async () => {
  const root = fromFileUrl(new URL(".", import.meta.url));
  const interpreters: string[] = [];
  const callers: string[] = [];
  for await (const e of walk(root, { includeDirs: false })) {
    if (e.name === SELF || ALLOWED.has(e.name)) continue;
    const rel = relative(root, e.path);
    if (e.name.endsWith(".py")) {
      interpreters.push(rel);
      continue;
    }
    if (!/\.(ts|tsx|js)$/.test(e.name)) continue;
    const src = code(await Deno.readTextFile(e.path));
    for (const [i, line] of src.split("\n").entries()) {
      if (PYTHON.test(line)) callers.push(rel + ":" + (i + 1) + "  " + line.trim().slice(0, 96));
    }
  }
  assertEquals(
    interpreters,
    [],
    "a python fixture under tests/: port it to Deno, run as `deno run -A <file>` — see the MCP peers in" +
      " tests/fixtures/ for the shape",
  );
  assertEquals(
    callers,
    [],
    "a test or fixture names python as a command, so the suite would need it on PATH again (the same" +
      " machines that used to break: no python3, or a different one than the developer's)",
  );
});
