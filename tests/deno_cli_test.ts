// WHICH DENO RUNS A CHILD THAT IS ITSELF A DENO PROGRAM, AND WHAT A PERSON IS TOLD WHEN IT NEVER BECOMES ONE.
//
// The answer is one line (`denoCommand()` returns `Deno.execPath()`), and the point of this file is that it
// STAYS one line. The reflex it replaced is worth naming, because it is the wrong answer: a `deno compile`d
// artifact's `execPath()` is the ARTIFACT, which answers `unknown option --quiet` AND EXITS 0 - so a repl
// child dies with nothing written and nothing said, and every gate stays green because it reads the exit
// code. Measured 2026-09-30, both ways: from the checkout the repl wrote its file; from the artifact the
// turn exited 0 having written nothing.
//
// No compiled artifact ships (`docs/release.md`, 2026-10-21), which is why there is no PATH lookup and no
// fallback here any more. `packaging/loom.sh` is the ONE place that says there is no deno on this machine,
// it says it before this process exists, and it names the supported RANGE - so a second copy of that
// sentence in TypeScript could only ever drift from it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { childNeverCameUp, denoCommand, ReplUnavailableError } from "../loom/deno_cli.ts";

Deno.test("denoCommand: this process's own Deno, which is what a bundle is run by", () => {
  // Not a PATH lookup and not a guess. A checkout is `deno run loom/main.ts`; a shipped loom is
  // `deno run <root>/loom.js` (`packaging/loom.sh`). On both layouts the runtime running loom IS a Deno
  // CLI, so the exact runtime that launched loom is the exact runtime every child gets.
  assertEquals(denoCommand(), Deno.execPath());
  assert(denoCommand().length > 0, "an empty command fails at spawn, and names nothing");
});

Deno.test("ReplUnavailableError: a distinct name, because two surfaces dispatch on it", () => {
  // `main.ts` prints one line and exits 1 for it, and `loombot` logs it and stalls the panel - both by
  // recognising it among ordinary faults, so the NAME is part of the contract.
  assertEquals(new ReplUnavailableError("x").name, "ReplUnavailableError");
});

Deno.test("childNeverCameUp: quotes the child's own stderr and says nothing was run", () => {
  const said = childNeverCameUp({
    exitCode: 0,
    firstStderr: "[loom] unknown option --quiet. Run 'loom --help' for the list.",
  });
  assertStringIncludes(said, "died before it ran anything (exit code 0)");
  // The child's stderr is the ONLY evidence there is, so it is quoted rather than summarised.
  assertStringIncludes(said, "child stderr: [loom] unknown option --quiet");
  // The one line that says this is not an answer to the exec, so nobody reads it as one.
  assertStringIncludes(said, "not an answer to the exec");
  // NO INSTALL INSTRUCTION. The launcher owns that sentence and knows the version range; this message is
  // about a child that started and died, which no install step can fix.
  assertEquals(said.includes("PATH"), false);
});

Deno.test("childNeverCameUp: a child killed by a signal has no code, and an empty stderr is said", () => {
  const signal = childNeverCameUp({ exitCode: null, firstStderr: "" });
  // "exit code null" would be a lie about a process that was killed.
  assertStringIncludes(signal, "exit by signal");
  assertStringIncludes(signal, "child stderr: (nothing)");
});
