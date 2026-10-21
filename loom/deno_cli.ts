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
// THE SHAPE (Xiaohu, 2026-10-21, "option B"): ONE artifact, which re-execs ITSELF for the child. The
// release that needed a `deno` install for its repl no longer does, and `--version`, `--help`,
// `--doctor` and every command that spawns no repl keep working with none at all.
//
// HOW THE ARTIFACT BECOMES THE CHILD: a hidden FIRST WORD, `__repl-child`, then the path of the child's
// bundle. `main.ts` answers it before `--version` (before the parse, before a provider is resolved) and
// `repl/child_host.ts` runs the child program from there. It is the smallest honest mechanism available:
// `deno compile` embeds ONE entry point and offers no way to say "run that other module instead", so the
// entry point has to be willing to do it. MEASURED 2026-10-21 on deno 2.9.7: a compiled artifact CAN
// `import()` a module off the real filesystem - the `js_repl.js` that `repl/child_snapshot.ts`
// `snapshotBundled` has already written out - which is why no second artifact and no recompile exists.
//
// THE GRANT, and this is the part a reader must not mistake. From a checkout the child is `deno run`
// with the flags `#spawn` builds: `--allow-read=<the scope it documents>`, a scoped write,
// `--allow-env`, `--allow-net`, and `--allow-run` unless the run denies `sh`. A re-exec'd artifact
// child starts instead with the grant `deno compile` BAKED in - `--allow-all` (`tools/package.ts`
// PERMISSIONS, the same grant the install launchers pass) - and its first act is
// `Deno.permissions.revoke` to cut that down to the grant `#spawn` documents. `repl/child_host.ts`
// holds that code and the measured list of what a revoke can and cannot do.
import { DELIMITER, join } from "@std/path";

/** The name looked up, not a path: PATH itself decides which install wins. */
export const DENO_CLI = "deno";

/**
 * THE HIDDEN FIRST WORD: `<artifact> __repl-child <child-bundle> [--no-run]` is this program acting as
 * the repl child instead of as the harness.
 *
 * Checked in `main.ts` before `--version`, so it can never be reached by accident: a person who types it
 * gets exactly what it says, a repl child that reads its init line from stdin and serves a channel - the
 * same thing `deno run js_repl.js` gives, from a program that needs no `deno`.
 *
 * `Deno.args` inside the repl shows it. That is not a secret worth keeping (it names this file), and
 * passing the decision in argv is deliberate: `#spawn` scrubs every `LOOM_` variable from the child's
 * environment, so the environment is not a channel that exists.
 */
export const CHILD_MARKER = "__repl-child";

/**
 * What a compiled child is told when the run denies `sh`. It is the ONE flag that reaches the child,
 * because `run` is one of the few grants a revoke CAN take away (`child_host.ts`), and the harness is
 * the only side that knows what the run configured.
 */
export const CHILD_NO_RUN = "--no-run";

/**
 * THE SENTENCE A PERSON MUST READ WHEN A REAL DENO IS WHAT IS MISSING.
 *
 * It is NOT about the repl any more (2026-10-21): a compiled loom's repl re-execs the artifact itself.
 * What still needs the CLI is `deno info` and `deno doc` - questions about SOURCE, asked by
 * `repl/child_snapshot.ts` and `worker/docspec.ts` - and a compiled binary carries no copy of either.
 */
export const DENO_ON_PATH_REQUIRED =
  "this needs the Deno CLI on PATH: `deno info` and `deno doc` are Deno's own commands, and a compiled " +
  "loom carries no copy of them. Install it (https://deno.land/install), or run from source " +
  "(`deno task loom`). The repl does not need it: a compiled loom re-execs itself for that.";

/**
 * The install cannot run a repl - or cannot prepare the child it needs - so the run is OVER. Thrown
 * where the child would be spawned, and rethrown rather than answered where a tool result would
 * otherwise swallow it (`worker/agent.ts`). Also what a compiled child throws when it cannot narrow its
 * own grant (`repl/child_host.ts`): that is "this installation cannot run a repl", said exactly once,
 * at the only moment it is true.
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
 * THE ONE DECISION FOR A DENO SUBCOMMAND (`deno info`, `deno doc`), taking its inputs as arguments so a
 * test can drive it without compiling anything.
 *
 * Throws `ReplUnavailableError` - never returns a fallback - because a fallback is what made this
 * silent: the artifact's own path is a valid-looking command that answers `unknown option --json` and
 * exits 0, which a caller reads as "deno info failed" or (worse) as a successful empty answer.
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

/**
 * HOW THE REPL CHILD IS STARTED - the decision the card this module was rewritten for is about, and it
 * is a DIFFERENT decision from `interpreterFor` above.
 *
 * From a checkout: `deno run --quiet <the scoped grant> <entry>`, which is `Deno.execPath()` and has
 * always been. From a compiled artifact: THIS BINARY, with the hidden first word and the child's bundle,
 * and NOTHING ELSE on the command line - every `--allow-*` in `runArgs` is a `deno run` flag, and an
 * artifact answers one as a TASK or ignores it. `child_host.ts` narrows the baked grant at the child's
 * first line instead.
 *
 * NO PATH LOOKUP, and no return value that could silently be the wrong thing: the artifact IS the
 * interpreter, so there is nothing to find and nothing that can be missing.
 */
export type ChildStart = {
  cmd: string;
  args: string[];
  /**
   * `scoped`: the child's grant is the flags in `args`, and `Deno.permissions.querySync` in it can see
   * the scope. `baked`: the child starts with the build's grant, so it can only ever LOSE permissions -
   * `child_host.ts` `bakedGrantNote()` is what a reader is owed in that case.
   */
  grant: "scoped" | "baked";
};

export function replChildStart(i: {
  /** `Deno.build.standalone`. */
  standalone: boolean;
  /** `Deno.execPath()`: the runtime from a checkout, the artifact when compiled. */
  execPath: string;
  /** The child's bundle on real disk (`replChild().entry`). */
  entry: string;
  /** The `deno run` flags `#spawn` built, WITHOUT the entry. Unused when compiled, and kept as an
   * argument rather than rebuilt here so that flag list has exactly one author. */
  runArgs: string[];
  /** May this run spawn subprocesses (`caps.allowSh`)? */
  allowRun: boolean;
}): ChildStart {
  if (!i.standalone) {
    return { cmd: i.execPath, args: [...i.runArgs, i.entry], grant: "scoped" };
  }
  return {
    cmd: i.execPath,
    args: [CHILD_MARKER, i.entry, ...(i.allowRun ? [] : [CHILD_NO_RUN])],
    grant: "baked",
  };
}

/** What to say when a compiled loom has no Deno CLI to run a subcommand with. Names the PATH. */
export function missingDeno(execPath: string, path: string | null): string {
  return [
    "[loom] the command did not run.",
    "  " + DENO_ON_PATH_REQUIRED,
    "  this loom is a standalone binary (" + execPath + ").",
    path === null
      ? "  PATH is not set in this process, so no `" + DENO_CLI + "` could be found."
      : "  PATH was searched and holds no `" + DENO_CLI + "`: " + path,
    "  Install Deno, put it at the front of PATH, and run this command again.",
  ].join("\n");
}

/**
 * WHAT TO SAY WHEN A CHILD DIED BEFORE IT BECAME A REPL - the second silent hole.
 *
 * The child is a program that opens a channel as its FIRST act, so a child that dies without ever
 * connecting never read its init line and never ran a line of agent code. Its own stderr is the only
 * evidence there is, and it is quoted: `[loom] unknown option --quiet` and `Module not found` are the
 * two this reproduced on 2026-09-30. Since 2026-10-21 a compiled child is this same binary re-exec'd,
 * so a child that refused to start says so in its own words - `child_host.ts` throws
 * `ReplUnavailableError` when its grant could not be narrowed - and this quotes them rather than
 * guessing at them.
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
    ...(o.standalone
      ? [
        "  this loom is a compiled binary, and its child IS this binary re-exec'd (`" +
        CHILD_MARKER +
        "`): the line above is its own account of why it would not start.",
      ]
      : []),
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
