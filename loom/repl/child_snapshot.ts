// THE REPL CHILD, AS IT WAS WHEN THIS PROCESS STARTED.
//
// The harness is loaded once and lives in memory; every repl is a NEW `deno run` of `js_repl.ts`. Spawned
// from the file on disk, a repl started after a merge ran the MERGED child against the harness that was
// loaded before it — two versions of one wire in one process, in every workspace a loombot serves. That
// skew is why a wire change used to wait for a loombot restart (97 commits on a side branch, 2026-09-25).
//
// So a harness copies the child's LOCAL module graph once, at its start, and spawns every repl from the
// copy. Remote deps need no copy: they are pinned by the lockfile (copied too) and cached by version in
// DENO_DIR, so only local files can skew. A merge then cannot reach a running harness, and a restart
// picks up the new code — the same rule the harness itself has always followed.
import { basename, dirname, fromFileUrl, join, relative, resolve } from "@std/path";
import { makeRunTmpDir } from "../tmpdir.ts";
// The one place that decides WHICH DENO runs a child: from a checkout the runtime running loom, from a
// compiled artifact the Deno CLI on PATH (../deno_cli.ts has the reason and the failure mode).
import { denoCommand } from "../deno_cli.ts";

interface ChildSnapshot {
  /** The copy of the entry module to hand `deno run`. */
  entry: string;
  /**
   * The copied config, passed as `--config` - the one the child found beside its source on disk. A
   * bundled child has none: nothing in it is a bare specifier.
   */
  config?: string;
  /** The snapshot root: the config's directory, with every local module at its original relative path. */
  dir: string;
  /** Local module files copied (config, lock and `.npmrc` not counted). */
  files: number;
  /** What taking it cost, wall-clock. It runs once per harness process. */
  ms: number;
}

/** Beside the config, and read by deno from there: the lock pins remote versions, `.npmrc` the registry. */
const SIDECARS = ["deno.lock", ".npmrc"];

/** The `deno.json`/`deno.jsonc` deno itself discovers for `entry`: the nearest one walking UP from it. */
function configFor(entry: string): string {
  for (let d = dirname(resolve(entry));; d = dirname(d)) {
    for (const name of ["deno.json", "deno.jsonc"]) {
      try {
        if (Deno.statSync(join(d, name)).isFile) return join(d, name);
      } catch { /* not here */ }
    }
    if (dirname(d) === d) throw new Error(`no deno.json above ${entry}`);
  }
}

/** Every `file:` module in `entry`'s static graph, as absolute paths — `deno info --json`. */
function localGraph(entry: string, config: string): string[] {
  // `denoCommand()`, not `Deno.execPath()` written out a second time: which Deno a child gets is ONE
  // decision (`../deno_cli.ts`), and the reason is a trap worth reading once — an interpreter that is
  // not a deno CLI answers `unknown option --json` AND EXITS 0, so this would report `deno info failed`
  // and name nothing that was wrong.
  const out = new Deno.Command(denoCommand(), {
    args: ["info", "--json", "--config", config, entry],
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).outputSync();
  if (!out.success) {
    throw new Error(`deno info ${entry} failed: ${new TextDecoder().decode(out.stderr).trim()}`);
  }
  const info = JSON.parse(new TextDecoder().decode(out.stdout)) as {
    modules: { specifier: string; error?: string }[];
  };
  const bad = info.modules.find((m) => m.error && m.specifier.startsWith("file:"));
  if (bad) throw new Error(`deno info ${entry}: ${bad.specifier}: ${bad.error}`);
  return info.modules.filter((m) => m.specifier.startsWith("file:")).map((m) =>
    fromFileUrl(m.specifier)
  );
}

/**
 * Copy `entry`'s local module graph, its config and the config's sidecars into `dest` (a fresh run temp
 * dir by default: marked with this pid, so the sweep reclaims it once the process is gone), preserving
 * every path relative to the config's directory — which is what keeps `../x.ts` imports and the
 * config's own discovery working in the copy.
 */
export function snapshotChild(entry: string, dest: string = makeRunTmpDir()): ChildSnapshot {
  const t0 = performance.now();
  const config = configFor(entry);
  const root = dirname(config);
  const files = localGraph(entry, config);
  const dir = join(dest, "repl-child");
  for (const f of files) {
    const rel = relative(root, f);
    // A module outside the config's tree has no place in the copy that keeps its relative imports. Refuse
    // rather than copy it somewhere its importers cannot find it.
    if (rel.startsWith("..")) throw new Error(`${f} is outside ${root}; cannot snapshot it`);
    Deno.mkdirSync(join(dir, dirname(rel)), { recursive: true });
    Deno.copyFileSync(f, join(dir, rel));
  }
  const configCopy = join(dir, relative(root, config));
  Deno.copyFileSync(config, configCopy);
  for (const s of SIDECARS) {
    try {
      Deno.copyFileSync(join(root, s), join(dir, s));
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  return {
    entry: join(dir, relative(root, resolve(entry))),
    config: configCopy,
    dir,
    files: files.length,
    ms: performance.now() - t0,
  };
}

/**
 * THE BUNDLED CHILD, copied out of the harness's own tree onto real disk — and it is not optional.
 *
 * In a bundle there is no checkout beside it: the harness is ONE file, in which `js_repl.ts` is not a
 * module of its own (root.ts says how the tree is laid out), and the child ships as its own bundle,
 * `loom/repl/js_repl.js` (`tools/package.ts` `CHILD_BUNDLE`), staged beside the harness. Copying that
 * one file is what gives every repl of this process the same child the harness was built with, so a
 * merge cannot reach a running repl — the skew rule the source case below follows.
 *
 * One file and no config. That bundle already holds zod, the std libraries and everything the child
 * imports across `loom/`, so there is no import map to find, no lock to pin and no module graph to copy.
 */
export function snapshotBundled(entry: string, dest: string = makeRunTmpDir()): ChildSnapshot {
  const t0 = performance.now();
  const dir = join(dest, "repl-child");
  Deno.mkdirSync(dir, { recursive: true });
  const copy = join(dir, basename(entry));
  try {
    Deno.writeFileSync(copy, Deno.readFileSync(entry));
  } catch (e) {
    throw new Error(
      entry + " could not be read (" + (e as Error).message +
        "); was this build shipped without " +
        "the bundled child beside it?",
    );
  }
  return { entry: copy, dir, files: 1, ms: performance.now() - t0 };
}
