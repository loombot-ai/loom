// WHICH DENO RUNS A CHILD THAT IS ITSELF A DENO PROGRAM.
//
// THE ANSWER IS `Deno.execPath()`: the runtime that is running loom. This repo has two layouts and the
// same answer covers both, because BOTH are `deno run`: from a checkout the entry point is
// `loom/main.ts`, and the shipped artifact is a JavaScript bundle that `packaging/loom.sh` execs as
// `deno run <root>/loom.js` with the Deno this release was verified against. So the process's own
// interpreter is always a Deno CLI, and the exact runtime that launched loom is the exact runtime every
// child gets. A development path therefore never depends on what happens to be on PATH.
//
// THE SHAPE THAT MAKES THIS FILE EXIST, and it must not come back: a `deno compile`d artifact, where
// `Deno.execPath()` is the ARTIFACT itself. The child command then came out as
//
//     <artifact> run --quiet --allow-read=<workdir> --allow-write=<workdir> js_repl.ts
//
// and the artifact answered `[loom] unknown option --quiet` AND EXITED 0. Measured 2026-09-30, both ways:
// from the checkout the repl wrote its file; from the artifact the turn exited 0 having written nothing. A
// shipped loom that looks alive and is silently useless is the bug this module exists to end. The compiled
// flavour was deleted on 2026-10-21 (`docs/release.md`), and it was the only way this process's own path
// could ever be something that is not a Deno CLI - so there is nothing to look up and no fallback to get
// wrong.
//
// AND NO SECOND MESSAGE ABOUT A MISSING DENO. "no deno on PATH" is said by `packaging/loom.sh`, which
// checks BEFORE this process exists and names the supported RANGE; a TypeScript copy of that sentence
// could only ever run in a world where the launcher had already let the run through, and two copies are
// free to disagree.
//
// NOTHING HERE RUNS AT STARTUP. This is called at the moment a child is spawned - and by
// `runtime_check.ts`, which is a command someone asked for - so `--version`, `--help`, `loom --doctor` and
// every command that never spawns a repl never call it.

/**
 * A REPL THAT CANNOT EXIST IS A FAULT, NOT A TOOL RESULT: the run is OVER.
 *
 * Thrown by `worker/agent.ts` for a child that died BEFORE it connected (`repl/repl.ts` `neverCameUp`) and
 * rethrown rather than answered where a tool result would otherwise swallow it.
 *
 * A class and not a string, because the two surfaces that must show it - `main.ts` (exit 1, one line,
 * no stack) and `loombot` (log + `stalled` on the panel) - have to recognise it among ordinary faults.
 */
export class ReplUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplUnavailableError";
  }
}

/**
 * THE INTERPRETER FOR A CHILD THAT IS ITSELF A DENO PROGRAM: this process's own runtime.
 *
 * Named rather than inlined at its three call sites (`repl/repl.ts` `#spawn`, `repl/child_snapshot.ts`
 * `deno info`, `worker/docspec.ts` `deno doc`) so the reason above is one thing a reader meets once, and so
 * no caller can quietly grow a PATH lookup of its own.
 */
export function denoCommand(): string {
  return Deno.execPath();
}

/**
 * WHAT TO SAY WHEN A CHILD DIED BEFORE IT BECAME A REPL - the second silent hole.
 *
 * The child is a `deno run` of a program that opens a channel as its FIRST act, so a child that dies
 * without ever connecting never read its init line and never ran a line of agent code. Its own stderr
 * is the only evidence there is, and it is quoted: `[loom] unknown option --quiet` and
 * `Module not found` are the two this reproduces.
 */
export function childNeverCameUp(o: {
  exitCode: number | null;
  firstStderr: string;
}): string {
  return [
    "[loom] the repl child died before it ran anything (exit " +
    (o.exitCode === null ? "by signal" : "code " + o.exitCode) + "), so nothing was run.",
    "  child stderr: " + (o.firstStderr.trim() || "(nothing)"),
    "  This is a fault of the installation, not an answer to the exec: the repl never became a repl.",
  ].join("\n");
}
