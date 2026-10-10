// WHICH DENO RUNS A CHILD THAT IS ITSELF A DENO PROGRAM.
//
// `Deno.execPath()` is the RIGHT answer from a checkout and the WRONG one inside a `deno compile`d
// artifact, where it is the artifact itself. loom spawns a `deno run` child for every repl
// (`repl/repl.ts` `#spawn`), for a `deno info` of who imports what, and for the `deno doc` behind a
// tool module's help. Compiled, the child command used to come out as
//
//     <artifact> run --quiet --allow-read=<workdir> --allow-write=<workdir> js_repl.ts
//
// and the artifact answered `[loom] unknown option --quiet` AND EXITED 0. Measured 2026-09-30, both
// ways: from the checkout the repl wrote its file; from the artifact the turn exited 0 having written
// nothing. A shipped loom that looks alive and is silently useless is the bug this module exists to
// end, so the decision below is made ONCE and the failure is a THROW rather than a fallback.
//
// THE RELEASE SHAPE (Xiaohu, 2026-09-30): a compiled loom spawns the Deno CLI from PATH, with the SAME
// args. The grant flags are the permission model and do not change; a released artifact needs the
// runtime for this ONE verb. The alternative - re-execing the artifact - cannot be given narrower
// permissions than its parent, and `deno compile` bakes `--allow-all` in at BUILD time, so every repl
// would silently get the whole grant that `#spawn` documents as scoped to the workdir.
//
// FROM SOURCE THE ANSWER IS STILL `Deno.execPath()`: the exact runtime that is running loom. A
// development path must not grow a dependency on what happens to be on PATH.
//
// NOTHING HERE RUNS AT STARTUP. This is called at the moment a child is spawned - and by
// `runtime_check.ts`, which is a command someone asked for - so `--version`, `--help`, `loom --doctor` and
// every command that never spawns a repl keep working on a machine with no `deno` on PATH at all.
// Verified in tests/deno_cli_test.ts and, for real, by the packaging step (`tools/package.ts`).
import { DELIMITER, join } from "@std/path";

/** The name looked up, not a path: PATH itself decides which install wins. */
export const DENO_CLI = "deno";

/**
 * THE SENTENCE A PERSON MUST READ, and it is the whole point of failing rather than continuing: it
 * names the requirement, where the missing thing goes, and the way out that needs nothing installed.
 */
export const DENO_ON_PATH_REQUIRED =
  "a compiled loom needs the Deno CLI on PATH to run the repl: install it (https://deno.land/install), " +
  "or run from source (`deno task loom`).";

/**
 * The install cannot run a repl, so the run is OVER. Thrown where the child would be spawned, and
 * rethrown rather than answered where a tool result would otherwise swallow it (`worker/agent.ts`).
 *
 * A class and not a string, because the two surfaces that must show it - `main.ts` (exit 1, one line,
 * no stack) and `loomd` (log + `stalled` on the panel) - have to recognise it among ordinary faults.
 */
export class ReplUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplUnavailableError";
  }
}

/** What a lookup is given, so a test can drive the decision without a real PATH or a real artifact. */
type InterpreterInputs = {
  /** `Deno.build.standalone`: is THIS process the artifact? */
  standalone: boolean;
  /** `Deno.execPath()`: from source, the runtime to use unchanged. */
  execPath: string;
  /** The PATH to search. Absent means this process's; `null` means there is none to search. */
  path?: string | null;
  /** The lookup itself, injected so the unit test needs no PATH. Default: `onPath`. */
  find?: (name: string, path: string | null) => string | null;
};

/**
 * THE ONE DECISION, taking its inputs as arguments so a test can drive it without compiling anything.
 *
 * Throws `ReplUnavailableError` - never returns a fallback - because a fallback is what made this
 * silent: the artifact's own path is a valid-looking command that does nothing and exits 0.
 */
export function interpreterFor(i: InterpreterInputs): string {
  // FROM SOURCE. Unchanged, deliberately: the runtime running loom.
  if (!i.standalone) return i.execPath;
  const path = i.path === undefined ? Deno.env.get("PATH") ?? null : i.path;
  const found = (i.find ?? onPath)(DENO_CLI, path);
  if (!found) throw new ReplUnavailableError(missingDeno(i.execPath, path));
  return found;
}

/** The decision with this process's own inputs: standalone? where is deno? */
export function denoCommand(): string {
  return interpreterFor({ standalone: Deno.build.standalone, execPath: Deno.execPath() });
}

/** What to say when a compiled loom has no Deno CLI. Names the process, the PATH, and the way out. */
export function missingDeno(execPath: string, path: string | null): string {
  return [
    "[loom] the repl cannot start.",
    "  " + DENO_ON_PATH_REQUIRED,
    "  this loom is a standalone binary (" + execPath + "), and every repl is a child this process",
    "  spawns so it can hold its own read/write grant. Nothing was run.",
    path === null
      ? "  PATH is not set in this process, so no `" + DENO_CLI + "` could be found."
      : "  PATH was searched and holds no `" + DENO_CLI + "`: " + path,
    "  Install Deno, put it at the front of PATH, and run this command again.",
  ].join("\n");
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
  standalone: boolean;
  exitCode: number | null;
  firstStderr: string;
}): string {
  return [
    "[loom] the repl child died before it ran anything (exit " +
    (o.exitCode === null ? "by signal" : "code " + o.exitCode) + "), so nothing was run.",
    "  child stderr: " + (o.firstStderr.trim() || "(nothing)"),
    ...(o.standalone ? ["  " + DENO_ON_PATH_REQUIRED] : []),
    "  This is a fault of the installation, not an answer to the exec: the repl never became a repl.",
  ].join("\n");
}

/**
 * `name` as PATH resolves it, or null. A PATH entry that is not an EXECUTABLE FILE does not count: a
 * directory called `deno` would otherwise be returned and then fail at spawn, which is the silent
 * shape this module exists to remove.
 *
 * Windows has no executable bit and needs PATHEXT; no Windows artifact is released
 * (`tools/package.ts` RELEASE_TARGETS says why), so the bit is the whole test on the platforms that are.
 */
export function onPath(name: string, path: string | null): string | null {
  if (!path) return null;
  for (const dir of path.split(DELIMITER)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      const st = Deno.statSync(file);
      if (!st.isFile) continue;
      if (Deno.build.os === "windows" || ((st.mode ?? 0) & 0o111) !== 0) return file;
    } catch { /* not in this directory */ }
  }
  return null;
}
