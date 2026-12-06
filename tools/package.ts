#!/usr/bin/env -S deno run -A
/**
 * THE RELEASE BUILDER - `deno task package`, and there is ONE artifact: a bundle.
 *
 * WHAT IT IS FOR. `deno task install` writes two ~165-byte sh launchers into ~/.deno/bin, each of which
 * runs `deno run --allow-all --config ... <checkout>/main.ts`: that needs the DENO RUNTIME and THIS
 * CHECKOUT on disk, forever. That is the development path. The released path is one .tar.gz holding the
 * same two programs as JavaScript bundles, the launcher that runs them, every file they read at run time,
 * and the pinned Deno version - a few MB, for a machine whose Deno `install.sh` put there.
 *
 * THE COMPILED FLAVOUR IS GONE (2026-10-22, Xiaohu: "compiled can be deleted - why does it have to become
 * an internal artifact?"). It was two ~104 MB standalone binaries per target, built by `deno compile` with
 * permissions baked in, and it was deleted for reasons that were measured rather than argued:
 *
 *  - it existed on LINUX ONLY (`install.sh` refused Darwin), so half the platforms never had that door;
 *  - BOTH flavours needed Deno anyway, because a repl child is a spawned `deno` process
 *    (`loom/deno_cli.ts`), so "needs neither Deno nor a checkout" was true of `--version` and false of
 *    every conversation;
 *  - it was the only thing that made the 2026-10-21 bug possible, where a compiled loom re-execed ITSELF
 *    for the repl child and its baked-in `--allow-all` could not be narrowed by `Deno.permissions.revoke`;
 *  - and the bundle's payload does not depend on the target at all (see `tarballName` for the byte
 *    comparison), so the per-target machinery was cutting the same file once per platform.
 *
 * HOW. Each entry point is `deno bundle`d (minified, one JavaScript file with every module and every npm
 * package it reaches inside it). The repl child is a bundle of its own. Everything the programs read that
 * is not an import - the library, the compactor's instruction, the child - sits beside the bundles at the
 * path it has in the checkout, and `loom/root.ts` is the one place that turns "the root" into a location,
 * so source and bundle find the same files (`stageBundles`, `RUNTIME_FILES`).
 *
 * WHAT IT PRODUCES, in `dist/`:
 *
 *     loom-bundle-<version>.tar.gz   THE SHIPPED FILE: both programs, the files they read at run time,
 *                                    bin/loom and bin/loombot, and DENO_VERSION
 *     SHA256SUMS                     one line per file above - the bytes a reader downloads
 *     bundle/                        the stage: what the tarball holds inside its top directory
 *
 * ONE STAGE, ONE SHIPPED SHAPE: the shelf the tarball holds IS the stage, so a file left out of
 * RUNTIME_FILES is missing from the release rather than from one of two doors.
 *
 * THE SYSTEM LIBRARY'S ENTRIES COME FROM A PINNED COMMIT (owner's decision, 2026-11-11). The public repo
 * `loombot-ai/library` is the ONE source of the 16 entry folders - prose, the thing an agent reads - so the
 * build copies them into the stage from a local cache of `library.pin.json`'s commit (`tools/library_pin.ts`
 * `stagePinnedLibrary`), and NOTHING AT RUN TIME reaches the network. The seven folders that carry code loom
 * RUNS (the `*_mcp.ts` servers, the browser drivers, `build_step.ts`) stay in this repo and travel as
 * source, exactly as before. The tarball holds `loom/library/PIN.json`, and `verifyTarball` recomputes it
 * from the unpacked bytes: a bundle cannot silently carry a stale library.
 *
 * THE VERSION comes from deno.json "version", the ONE place that declares it. loom/version.ts imports
 * that same field, so `loom --version` and the name of the file say the same number, and one test asserts
 * it for every entry point.
 *
 * THE DENO VERSION comes from DENO_VERSION at the repo root, the ONE place that declares it, and it
 * travels INSIDE the tarball, so a mismatch is a refusal with a sentence rather than a stack trace out of
 * a minified file nobody can read. Which Deno a machine ends up with is `install.sh`'s business: it
 * downloads that exact version from dl.deno.land when the machine has none (or a different one).
 *
 * VERIFICATION IS PART OF THE BUILD. The tarball is unpacked into a temp directory and RUN through its
 * own launcher before this exits 0: `--version`, the system library counted against the checkout, every
 * shipped `*_mcp.ts` program started, a `loombot` boot that must answer 401 on `/`, `--doctor`'s RUNTIME row
 * (a real repl exec) with its evidence file, and a PATH with no `deno` on it, where the launcher must
 * refuse and name the version. `--no-verify` is for the unusual case; a build nobody ran is not a release.
 *
 * THE PIN IS ENFORCED. Building on a Deno that is not DENO_VERSION is refused, because a release built and
 * verified on one runtime and run on another is not the release that was tested (`LOOM_ANY_DENO=1` builds
 * anyway, says so, and then does not run the tarball).
 *
 * USAGE
 *     deno task package                       release options, verified
 *     deno task package --list                the plan, building nothing
 *     deno task package --out dist --version 0.2.0
 */
import { copy } from "@std/fs";
import { dirname, fromFileUrl, join, resolve } from "@std/path";
import { ENTRY_FILES } from "../loom/entry_files.ts";
import {
  clean as libraryClean,
  type Pin as LibraryPin,
  PIN_FILE,
  PIN_OUT,
  readPin,
  type StagedLibrary,
  stagePinnedLibrary,
  verifyPinnedTree,
} from "./library_pin.ts";

/** The repo root, from the URL of this file: the task works from any cwd. */
const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");

export type Entry = { name: string; source: string };
/**
 * THE TWO ENTRY POINTS, and they are the ones `deno task install` installs - see
 * `installedEntryPoints` and the check in `main`. Adding a third here without adding it there (or the
 * reverse) stops the build. The doctor is NOT one of them: `loom --doctor` is a flag of the CLI
 * (2026-10-05), so there is no doctor binary to ship.
 */
export const ENTRIES: readonly Entry[] = [
  { name: "loom", source: "loom/main.ts" },
  { name: "loombot", source: "loombot/main.ts" },
];

/**
 * THE INSTALL TASK OWN `-n NAME SRC` PAIRS, as data.
 *
 * Read out of deno.json rather than restated, because the value of the check is exactly that a human did
 * not have to keep two lists in step. Loose on purpose - anything between `deno install` and the name -
 * so a flag added to the task does not break the parse; what it must never do is MISS a pair.
 */
export function installedEntryPoints(task: string): Entry[] {
  const found: Entry[] = [];
  for (const m of task.matchAll(/deno install[^&]*?-n\s+(\S+)\s+(\S+)/g)) {
    found.push({ name: m[1], source: m[2] });
  }
  return found;
}

/** A semver string, the only thing a release name may carry. */
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The version, from the one place that declares it. Throws rather than guessing: a release named
 * "loom-undefined-..." is worse than a build that stops and says the field is missing.
 */
export function versionFrom(config: unknown): string {
  const v = (config as { version?: unknown } | undefined)?.version;
  if (typeof v !== "string" || !SEMVER.test(v)) {
    throw new Error(
      "deno.json has no usable version field (found " + JSON.stringify(v) +
        "). It is the artifact NAME," +
        " what --version prints, and the only version a release has, so it is a string like 0.1.0.",
    );
  }
  return v;
}

/**
 * One line of SHA256SUMS: the hex digest, TWO spaces, the file name.
 *
 * Two spaces is not cosmetic - `shasum -a 256 -c` and `sha256sum -c` both read it, and the single-space
 * form is parsed as a binary marker on some systems. The name is the BARE file name, so the file verifies
 * from inside dist/ (`cd dist && shasum -a 256 -c SHA256SUMS`).
 */
export function sha256Line(hex: string, file: string): string {
  return hex + "  " + file;
}

/** The digest, from WebCrypto: no subprocess, and no dependency on a platform sha256 tool. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // A copy, so the digest takes a plain ArrayBuffer: a Uint8Array parameter is typed over ArrayBufferLike,
  // which WebCrypto refuses (the same call made inline on Deno.readFile output type-checks).
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * THE PINNED DENO VERSION, and its ONE declaration: this file, at the repo root, one line.
 *
 * WHY A FILE OF ITS OWN, and not deno.json beside the version it already declares or a constant in this
 * module. Four consumers have to read it and they do not share a language: this task (TypeScript), the
 * launcher a bundle ships with (POSIX sh, on a machine where nothing is installed), `install.sh` (POSIX
 * sh - it must refuse BEFORE it unpacks, and a JSON parser is not something it may assume), and the
 * release workflow (YAML, IT MUST BUILD THE ARTIFACTS WITH THE RUNTIME THEY ARE PINNED TO - the literal
 * it used to carry in .github/workflows/release.yml is gone). A one-line text file is what all four can
 * read with nothing installed, and a test asserts nobody has quietly restated the number somewhere else.
 *
 * WHAT THE PIN IS FOR, in one sentence: a bundle is JavaScript, so "which Deno" is a property of the one
 * artifact we ship - and it is shipped INSIDE the tarball (`DENO_VERSION`, beside the bundles), which is
 * what makes a mismatch a refusal with a sentence rather than a stack trace out of a minified file nobody
 * can read. It is also the version `install.sh` downloads for the machine it is installing on.
 */
export const DENO_PIN_FILE = "DENO_VERSION";

/** The pin, out of one line of text. Throws rather than returning something that cannot be compared. */
export function parseDenoPin(text: string, where: string): string {
  const first = (text.split("\n")[0] ?? "").trim();
  if (!/^\d+\.\d+\.\d+$/.test(first)) {
    throw new Error(
      where + " does not hold a Deno version (found " +
        JSON.stringify(text.slice(0, 40)) +
        "). It is ONE line, like 2.9.7: the version every artifact built from this tree is built and run" +
        " with, and the version the launcher in a bundle refuses to run on anything but.",
    );
  }
  return first;
}

/** The pin, read from the tree this build is for. */
export function denoPin(root: string = ROOT): string {
  const file = join(root, DENO_PIN_FILE);
  let text: string;
  try {
    text = Deno.readTextFileSync(file);
  } catch {
    throw new Error(
      DENO_PIN_FILE + " is not in " + root +
        ". It is the ONE place the pinned Deno version is declared" +
        " - one line, like 2.9.7 - and it travels into every bundle, so a release cannot be built" +
        " without it.",
    );
  }
  return parseDenoPin(text, file);
}

/** Set in the environment to build anyway, knowing the artifact is not the release. */
export const ANY_DENO_ENV = "LOOM_ANY_DENO";

/**
 * THE REFUSAL, or null when the runtime IS the pin. The message is the whole point: it names the version
 * this tree is pinned to, the version you are running, and the two ways to get the pinned one.
 */
export function denoVersionRefusal(
  running: string,
  pin: string,
): string | null {
  if (running === pin) return null;
  return "package: this tree is pinned to Deno " + pin + " (" + DENO_PIN_FILE +
    ") and this is " +
    running +
    ".\n" +
    "  The pin is a property of the artifact: the launcher a bundle ships refuses a Deno outside the\n" +
    "  range it was built for, and install.sh downloads exactly this version, so a release built here\n" +
    "  would not be the release. Build it with the pinned runtime:\n" +
    "    deno upgrade --version " + pin + "\n" +
    "  (the release workflow installs it with denoland/setup-deno, from this same file.)\n" +
    "  To build anyway, knowing the artifacts are not the release:\n" +
    "    " + ANY_DENO_ENV + "=1 deno task package";
}

/**
 * THE LAUNCHER A BUNDLE SHIPS WITH: `<root>/bin/loom` and `<root>/bin/loombot`, one sh script, staged
 * twice. It is the only place a bundle's runtime is decided - it reads DENO_VERSION beside itself and
 * refuses anything else - and install.sh writes two two-line scripts that exec it, so the logic exists
 * once. It resolves its own directory through symlinks, so it works from an unpacked tarball, from a
 * symlink in ~/.local/bin and from the copy of itself that install.sh puts there.
 */
export const LAUNCHER = "packaging/loom.sh";

/** The two names the one launcher is staged under, each running the bundle of the same name. */
export const LAUNCHER_NAMES: readonly string[] = ENTRIES.map((entry) => entry.name);

/** The launcher's directory under the bundle root. */
export const BIN_DIR = "bin";

/** Where `packBundle` builds a tarball's top directory before tarring it. Never shipped, never a glob hit. */
export const PACK_DIR = ".pack";

/**
 * THE ONE SHIPPED FILE'S NAME: `loom-bundle-<version>.tar.gz`, and nothing about a platform in it.
 *
 * A PER-PLATFORM NAME WOULD BE A LIE, and a target in it is what would make one. MEASURED 2026-10-22,
 * rather than assumed: two independent stagings of this tree are the same 64 files byte for byte
 * (6,870,279 bytes, 0 differing); tarring ONE stage under two different target names gives the same 64
 * members byte for byte, with only the leading directory name differing; and no `.js` member contains the
 * host triple. So one file serves every platform, and which platform a machine is decides only which Deno
 * `install.sh` downloads.
 *
 * WHAT IT IS NOT: reproducible byte for byte. Two builds a second apart differ - gzip's header carries the
 * wall clock and tar records each member's copy time (measured: identical members, 2,055,897 vs
 * 2,055,894 bytes when the two copies land in different seconds). So a digest belongs to ONE RELEASE:
 * `install.sh` verifies the bytes it downloaded against the SHA256SUMS published beside them, and nothing
 * may predict the number in advance.
 *
 * tar AND gzip, in ONE file (Xiaohu, 2026-10-15), `gzip -9` measured that day on the compiled binaries:
 * 109,469,888 bytes in, 35,704,683 out. One file because the payload is a DIRECTORY - two bundles, the
 * launcher, the pinned Deno version and every RUNTIME_FILES entry - and because SHA256SUMS has to cover
 * the bytes that are DOWNLOADED, which is the .tar.gz and not its members. Windows has no tar in the box
 * and is not a platform this release targets, so tar.gz is a format every platform it does target reads.
 *
 * `loom-bundle-` rather than `loom-` because the file holds BOTH programs: a tarball that held loombot
 * under a name that says loom would be a file whose name is wrong about half of itself.
 */
export function tarballName(version: string): string {
  return "loom-bundle-" + version + ".tar.gz";
}

/** The directory that name unpacks to: the same name without the suffix. */
export function tarballRoot(version: string): string {
  return tarballName(version).replace(/\.tar\.gz$/, "");
}

/**
 * The system library, which is why it is one of the files a bundle carries beside it: the programs an agent
 * STARTS (a child `deno run` can only open paths that are real on disk), the root's own two entry files, and
 * the entry folders `stageBundles` embeds from the pin - which is why what lands in the stage is not
 * byte-for-byte this checkout's copy of the tree.
 */
export const LIBRARY = "loom/library";

/**
 * THE REPL CHILD'S BUNDLE, by its path from the root (`loom/root.ts`). Every repl is a child process
 * running the interpreter, and the harness's own bundle cannot be that program: in a bundle
 * `import.meta.main` is false for every module but the entry, and the child's loop runs only under it.
 * So the child is a bundle of its own, entered at `loom/repl/js_repl.ts`, with zod, the std libraries and
 * what it imports across `loom/` inside it - one file, which is why the artifact needs no import map or
 * lock for it (`repl/child_snapshot.ts` `snapshotBundled`).
 */
export const CHILD_BUNDLE = "loom/repl/js_repl.js";

/**
 * THE FILES A BUNDLE READS AT RUN TIME, by path from the root. Every lookup that is not an import goes
 * through `loom/root.ts`, so this list and the `rootPath`/`rootUrl` call sites are the same set seen
 * from two sides: the system library (`loom/library.ts`), the compactor's instruction
 * (`loom/worker/compactor.ts`) and the repl child (`loom/repl/repl.ts`). **AND THE LIBRARY'S OWN
 * PROGRAMS** - the MCP servers an agent launches as a child `deno run` - whose imports cross OUT of
 * `loom/library/` and into the harness, which is how `loom/markdown/parse.js` and `loom/proctree.ts` came
 * to be missing from every door at once. loombot's pages are NOT read at run
 * time: their markup, script and style are in `loombot/page_assets.json`, which the bundle holds as a module. A file missing here is not an error at build time and not at
 * `--version`: it is the first turn that needs it, which is why `verifyLibrary`, `verifyRepl` and
 * `verifyReplCheck` run the artifact. (`relay/peer_page.ts` read one more file through the root and was
 * reached from neither entry point, so it was never carried; the phone page's layer was deleted on
 * 2026-10-19.)
 *
 * The design READMEs under `loom/` are not here and not copied: the stage holds exactly these paths, so
 * their absence is true by construction rather than by an exclusion list that has to keep up with the tree.
 */
export const RUNTIME_FILES: readonly string[] = [
  LIBRARY,
  // WHAT THE PROGRAMS INSIDE THE LIBRARY IMPORT, and they are listed here because a COMPILED artifact
  // embeds only what is listed. The library's own files arrive with LIBRARY; these two are harness files
  // their module graphs reach OUT to, and being outside the list they were in no door at all - measured
  // 2026-10-15: an unpacked 0.2.4 tarball answered `Module not found ".../loom/markdown/parse.js"` from
  // viewer_mcp.ts (through file-viewer/render.ts) and `".../loom/proctree.ts"` from board_mcp.ts (through
  // building-a-loom-app/app_mcp.ts). The assumption in root.ts that the servers "import nothing from the
  // harness" had been false for two hops, and nothing checked. `tests/system_programs_test.ts` now walks
  // their real value-import graph instead of trusting this list to be remembered.
  //
  // NOT here, and it is the one that looks like it should be: `loom/shutdown.ts`, which `loom/proctree.ts`
  // reaches through an `import type`. A type-only edge is erased before the module graph exists, so no
  // runtime needs the file - measured, all three servers reach their own startup with these two staged and
  // no shutdown.ts beside them.
  "loom/markdown/parse.js",
  "loom/proctree.ts",
  // AND THE LIBRARY MCP SERVER'S ONE HARNESS FILE (2026-11-08). `mcp/library_mcp.ts` imports the front-matter
  // reader so that its LOCAL refusal ("no name/description/as_of in share/<entry>/README.md") is the same
  // answer as the gate's and the account's, rather than one more reading of the same block. Everything else
  // that server needs is beside it under `loom/library/mcp/` and arrives with LIBRARY.
  "loom/front_matter.ts",
  // THE MAP BESIDE THE LIBRARY SERVER (2026-11-11): a shipped program runs as SOURCE from the tarball, so a
  // bare specifier resolves only through the nearest config - which is this file, and why it is carried.
  "loom/library/mcp/deno.json",
  "loom/worker/compactor.md",
  // **THE LICENCE TRAVELS WITH THE BYTES** (2026-12-05): AGPL-3.0 section 4 asks that a copy be given with
  // the program, and `brew install` hands a person this tarball and nothing else. Measured before this line:
  // the 0.3.11 tarball carried two vendored `*.LICENSE.txt` and no `LICENSE` and no `NOTICE` at all.
  "LICENSE",
  "NOTICE",
  CHILD_BUNDLE,
];

/**
 * THE ONE PACKAGE THE BUNDLER CANNOT RESOLVE, handled on purpose. ink's `devtools.js` imports
 * `react-devtools-core`, an optional peer that this repo does not depend on, and ink loads that file
 * only when `DEV=true` AND `import.meta.resolve("react-devtools-core")` succeeds. `deno bundle` fails on
 * the unresolvable import, so it is passed `--external`; that leaves a STATIC `import x from
 * "react-devtools-core"` at the top of the bundle, and a static import of a package that is not a
 * dependency fails to RESOLVE when the bundle runs, on every run, DEV or not.
 *
 * `dropDevtools` rewrites that one import into `var x=void 0;`. Nothing else changes: the
 * `import.meta.resolve` guard stays and answers "not a dependency" (measured: "Import
 * "react-devtools-core" not a dependency"), so with `DEV=true` ink behaves exactly as on a machine
 * without the package - it skips devtools - and the binding that would hold the module is never read.
 * THROWS when the bundle names the package in any other shape, because a changed ink would otherwise
 * ship an artifact that dies at load.
 */
export const DEVTOOLS = "react-devtools-core";

export function dropDevtools(code: string): string {
  const staticImport = /import\s*([\w$]+)\s*from\s*"react-devtools-core"\s*;?/g;
  const out = code.replace(
    staticImport,
    (_all, name: string) => "var " + name + "=void 0;",
  );
  const guard = /import\.meta\.resolve\(\s*"react-devtools-core"\s*\)/g;
  const left = out.replaceAll(guard, "").split(DEVTOOLS).length - 1;
  if (left !== 0) {
    throw new Error(
      "the bundle names " + DEVTOOLS + " in " + left +
        " place(s) that are neither a static import" +
        " nor an import.meta.resolve guard, so dropDevtools does not know what they are. Look at how" +
        " ink loads devtools before shipping this.",
    );
  }
  return out;
}

/** What every `deno bundle` is passed: the deno platform, minified. */
export const BUNDLE_FLAGS: readonly string[] = [
  "--platform",
  "deno",
  "--minify",
];

/** The external a bundle that reaches ink is passed (see `DEVTOOLS`). */
export const DEVTOOLS_EXTERNAL: readonly string[] = ["--external", DEVTOOLS];

/** MiB, to one decimal: the number every size in the build log is printed in. */
function mib(bytes: number): string {
  return (bytes / 1048576).toFixed(1);
}

/** The stage directory under the output directory: bundles and the files they read, as a release's root. */
const STAGE_DIR = "bundle";

/** What staging the bundles produced, for the build log. */
type Staged = {
  /** The root the bundles run in: `<name>.js` beside `loom/library` and the other runtime files. */
  dir: string;
  /** Bytes of each bundle, by file name relative to `dir`. */
  bundles: Record<string, number>;
  /**
   * THE SYSTEM LIBRARY'S ENTRIES, as the stage now holds them: the pinned commit, its digest and its file
   * count. The tarball carries a record of exactly this (`loom/library/PIN.json`), so the build can be
   * asked afterwards which library it embedded - and so can a machine that downloads it.
   *
   * `stageBundles` always sets it. Optional only because `tests/package_test.ts` packs a SYNTHETIC stage
   * (six files, no pin) to exercise `packBundle`, and a fixture that had to fake a whole pin would be a
   * fixture testing the pin.
   */
  library?: StagedLibrary;
  ms: number;
};

/** One `deno bundle`, run from the repo root so the repo's own deno.json and lock apply. Loud on failure. */
async function bundle(
  source: string,
  to: string,
  external: boolean,
): Promise<void> {
  await Deno.mkdir(dirname(to), { recursive: true });
  const flags = external ? [...BUNDLE_FLAGS, ...DEVTOOLS_EXTERNAL] : BUNDLE_FLAGS;
  const r = await new Deno.Command(Deno.execPath(), {
    args: ["bundle", ...flags, "-o", to, source],
    cwd: ROOT,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!r.success) {
    const err = new TextDecoder().decode(r.stderr);
    console.error(
      "\ndeno bundle failed for " + source + ":\n" + err.slice(-4000),
    );
    Deno.exit(1);
  }
}

/**
 * THE STAGE: the root a release runs in (`loom/root.ts`). One bundle per entry point beside the repl
 * child's bundle and `RUNTIME_FILES`, at the same paths they have in the checkout, plus the launcher and
 * the pinned Deno version. Built ONCE per run, for no target in particular: the bundles are JavaScript and
 * the launcher is sh (see `tarballName` for the byte comparison that settles it). The directory is
 * emptied first so a file from an earlier build cannot be shipped by accident.
 *
 * THE LAUNCHER AND THE PIN ARE STAGED HERE rather than added to the tarball afterwards, so there is ONE
 * layout: `dist/bundle/` IS what the tarball holds inside its top directory, and tests/
 * bundle_release_test.ts runs against the same tree the tarball ships.
 */
export async function stageBundles(out: string): Promise<Staged> {
  const t0 = performance.now();
  const dir = join(out, STAGE_DIR);
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  await Deno.mkdir(dir, { recursive: true });
  const bundles: Record<string, number> = {};
  const jobs: { source: string; file: string }[] = [
    ...ENTRIES.map((e) => ({ source: e.source, file: e.name + ".js" })),
    { source: "loom/repl/js_repl.ts", file: CHILD_BUNDLE },
  ];
  for (const job of jobs) {
    const to = join(dir, job.file);
    // The child is bundled WITHOUT the devtools external: nothing it imports names the package, and
    // an `--external` it never uses would hide the day something starts to.
    await bundle(job.source, to, job.file !== CHILD_BUNDLE);
    const code = await Deno.readTextFile(to);
    await Deno.writeTextFile(to, dropDevtools(code));
    bundles[job.file] = (await Deno.stat(to)).size;
  }
  for (const path of RUNTIME_FILES) {
    if (path === CHILD_BUNDLE) continue;
    await Deno.mkdir(dirname(join(dir, path)), { recursive: true });
    await copy(join(ROOT, path), join(dir, path), { overwrite: true });
  }
  // THE SYSTEM LIBRARY'S ENTRIES ARE EMBEDDED HERE, and this is the one place they enter a build. The copy
  // of `loom/library` just above is whatever THIS CHECKOUT has - a dev tree, a materialised copy from
  // before the last pin bump, a folder somebody edited in the ignored copy - so the pin's entry folders are
  // removed from the stage and written again FROM THE CACHE, at the pinned commit. `loom/library/PIN.json`
  // then records what went in, inside the tarball, and `verifyTarball` re-reads it from the unpacked
  // bytes: a bundle that carries a stale library cannot pass its own build.
  const libraryPin = await readPin(ROOT);
  const library = await stagePinnedLibrary(dir, libraryPin, (line) => console.log(line));
  // The pin, read (and refused if it is not a version) before a copy of it can be shipped.
  denoPin();
  await copy(join(ROOT, DENO_PIN_FILE), join(dir, DENO_PIN_FILE), {
    overwrite: true,
  });
  await Deno.mkdir(join(dir, BIN_DIR), { recursive: true });
  for (const name of LAUNCHER_NAMES) {
    const to = join(dir, BIN_DIR, name);
    await copy(join(ROOT, LAUNCHER), to, { overwrite: true });
    // A launcher that is not executable is a bundle that does not run, and a git checkout's mode bits are
    // not the thing this build should depend on.
    await Deno.chmod(to, 0o755);
  }
  return { dir, bundles, library, ms: performance.now() - t0 };
}

/** What packing produced, and both sizes - the bytes that are downloaded and the bytes they hold. */
type Packed = {
  /** `loom-bundle-<version>.tar.gz`: the name in SHA256SUMS and in the bucket. */
  file: string;
  path: string;
  /** The bytes on disk. This is what a digest is over and what a reader downloads. */
  bytes: number;
  /** The sum of the members' sizes: the bundle as it sits on disk, before gzip. */
  unpacked: number;
  ms: number;
};

/**
 * THE NAME THE LAUNCHER LOOKS UP, and the one thing a "no runtime" check may not assume: a directory on
 * PATH is a PATH entry, so the check has to name the same word the launcher does.
 */
const DENO_CLI_NAME = "deno";

/**
 * THIS MACHINE'S PATH, WITH EVERY DIRECTORY THAT HOLDS A `deno` TAKEN OUT.
 *
 * The check below needs a machine that has no DENO and still has `sh`, `head`, `tr`, `dirname` and
 * `readlink`, which is what a person without a runtime has. An EMPTY path is not that machine: it makes
 * the launcher fail before it can say anything useful (measured 2026-10-15, the first run of this check:
 * `dirname: command not found`, and the refusal that came out named no version at all), so the tool
 * directories are kept and only the runtime is taken away.
 */
async function pathWithoutDeno(): Promise<string> {
  const dirs = (Deno.env.get("PATH") ?? "").split(":").filter((d) => d !== "");
  const kept: string[] = [];
  for (const dir of dirs) {
    const there = await Deno.stat(join(dir, DENO_CLI_NAME)).then((s) => s.isFile).catch(() =>
      false
    );
    if (!there) kept.push(dir);
  }
  return kept.length ? kept.join(":") : "/usr/bin:/bin";
}

/** The bytes a whole tree holds, members summed. A walk, so nothing here has to be kept in step by hand. */
async function treeBytes(dir: string): Promise<number> {
  let total = 0;
  for await (const entry of Deno.readDir(dir)) {
    const path = join(dir, entry.name);
    if (entry.isDirectory) total += await treeBytes(path);
    else if (entry.isFile) total += (await Deno.stat(path)).size;
  }
  return total;
}

/**
 * THE SHIPPED FILE: one .tar.gz, holding the whole stage - both bundles, the launcher, the pinned Deno
 * version and every RUNTIME_FILES entry at the path it expects - under ONE top directory.
 *
 * WHY A COPY RATHER THAN TARRING THE STAGE ITSELF: tar has no portable way to rename the leading path
 * (`--transform` is GNU tar's, `-s` is bsdtar's, and this runs on both), and a tarball whose members are
 * bare file names spills into whatever directory it is unpacked in. So the stage is copied under the name
 * the tarball unpacks to, tarred from there, and the copy is removed: the stage itself is what `--out`'s
 * bundle/ keeps, and a build must not rearrange it.
 *
 * WHAT IT DOES NOT DO: no `--exclude` list, no filtering. The stage holds exactly the files a bundle
 * needs (that is what `stageBundles` and RUNTIME_FILES are), so the tarball cannot hold a stale extra -
 * and a file the bundles DO need cannot be left out of the tarball by an exclusion nobody updated.
 */
export async function packBundle(
  opts: { staged: Staged; out: string; version: string },
): Promise<Packed> {
  const t0 = performance.now();
  const top = tarballRoot(opts.version);
  const packRoot = join(opts.out, PACK_DIR);
  const dir = join(packRoot, top);
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  await Deno.mkdir(dir, { recursive: true });
  await copy(opts.staged.dir, dir, { overwrite: true });
  const unpacked = await treeBytes(dir);
  const file = tarballName(opts.version);
  const path = join(opts.out, file);
  await Deno.remove(path).catch(() => {});
  let r: Deno.CommandOutput;
  try {
    r = await new Deno.Command("tar", {
      args: ["-czf", path, "-C", packRoot, top],
      cwd: ROOT,
      stdout: "piped",
      stderr: "piped",
    }).output();
  } catch (cause) {
    throw new Error(
      "tar could not be run (" + (cause as Error).message +
        "): a release is shipped as ONE .tar.gz, and tar is in the box on every platform this" +
        " runs on. Install it, or take" +
        " " + join(opts.out, STAGE_DIR) + " and tar it up yourself.",
    );
  }
  if (!r.success) {
    throw new Error(
      "tar failed for " + file + ":\n" +
        new TextDecoder().decode(r.stderr).slice(-2000),
    );
  }
  const bytes = (await Deno.stat(path)).size;
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(packRoot).catch(() => {});
  return { file, path, bytes, unpacked, ms: performance.now() - t0 };
}

/** A port nothing is listening on: bound to 0, read, closed. A small race, and better than a fixed one. */
function freePort(): number {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

async function run(
  bin: string,
  args: string[],
  cwd = ROOT,
  // MERGED over this process's environment, not a replacement: callers pass a PATH (one with no `deno`
  // in it, for the refusal check), and HOME, TMPDIR and the rest must stay exactly as a person's shell
  // would give them.
  env?: Record<string, string>,
): Promise<{ code: number; out: string; err: string }> {
  const r = await new Deno.Command(bin, {
    args,
    cwd,
    env,
    stdout: "piped",
    stderr: "piped",
  })
    .output();
  const dec = new TextDecoder();
  return {
    code: r.code,
    out: dec.decode(r.stdout).trim(),
    err: dec.decode(r.stderr).trim(),
  };
}

/** How many entries the SYSTEM library has ON DISK, by the rule the listing itself uses: a folder holding
 * any of `ENTRY_FILES`. The names are IMPORTED rather than written out here - this comment used to say
 * "the rule library.ts uses" beside its own copy of two of the three names, which is how a count and a
 * listing come to disagree about a folder. Forty lines of walk, so a partial include is caught as well as
 * a missing one. */
async function systemEntriesOnDisk(): Promise<number> {
  // WHAT THE STAGE WILL CARRY, not what this checkout happens to have: the folders that stay here, plus
  // every entry the pin names. A developer's tree may not have been synced yet (`deno task library:sync`),
  // and comparing the tarball against THAT would fail a correct bundle for the state of one machine.
  const pin = await readPin(ROOT);
  const embedded = new Set(pin.entries);
  let n = 0;
  for await (const e of Deno.readDir(join(ROOT, LIBRARY))) {
    if (!e.isDirectory || embedded.has(e.name)) continue;
    for (const file of ENTRY_FILES) {
      if (
        await Deno.stat(join(ROOT, LIBRARY, e.name, file)).then(() => true)
          .catch(() => false)
      ) {
        n++;
        break;
      }
    }
  }
  return n + pin.entries.length;
}

/**
 * THE LINE EACH SHIPPED PROGRAM PRINTS WHEN ITS OWN STARTUP HAS RUN - what the smoke check looks for after an
 * unpacked tarball has been started with no checkout around it. A program with no entry here keeps the bridge
 * rule, which is what the servers that need `LOOM_BRIDGE_URL` say when they are started without it.
 */
const STARTUP_MARKERS: Record<string, string> = {
  // `systemPrograms`/`mcpPrograms` give `<folder>/<file>` under the system library root.
  "mcp/library_mcp.ts": "library: up",
};

/**
 * THE SYSTEM LIBRARY INSIDE THE RELEASE, counted against the checkout - asked of the launcher in the
 * tarball, because a bundle reads a library BESIDE itself and can be built without one.
 *
 * THE FACTS COME OUT OF THE FILE THE DOCTOR WRITES, not out of its stdout (2026-10-05): every run of
 * `loom --doctor` leaves `<workdir>/.loom/doctor/report.json` - the roots, and the entries in each - and
 * this check reads that. There is ONE artifact to ask, rather than a special case for a doctor binary.
 * It runs in an EMPTY temp workdir, so the only root whose count is compared
 * is the SYSTEM one, against the same tree on disk. The other two roots are the user library and
 * `<cwd>/.loom/library`, and a number from either must not be able to keep the count above zero: the
 * derived system root is LISTED whether or not it exists (it is built from the module URL), so without
 * that a binary with NO library at all would pass.
 *
 * MEASURED 2026-09-30, which is why it is written this way: staged with the library, 12 entries against
 * the checkout 12; staged without it, 0 (14 both ways on 2026-10-05, the day of the merge).
 */
async function verifyLibrary(
  bin: string,
  label: string,
  env?: Record<string, string>,
): Promise<{ note: string; root: string }> {
  const empty = await Deno.makeTempDir({ prefix: "loom-package-roots-" });
  try {
    const r = await run(bin, ["--doctor"], empty, env);
    if (r.code !== 0) {
      throw new Error(
        label + " --doctor exited " + r.code + "\n" +
          (r.err || r.out).slice(0, 800),
      );
    }
    const file = join(empty, ".loom", "doctor", "report.json");
    const raw = await Deno.readTextFile(file).catch((e) => {
      throw new Error(
        label + " --doctor exited 0 and left no " + file + " (" + e.message +
          "): the machine-readable report is the thing this check reads.",
      );
    });
    const report = JSON.parse(raw) as {
      roots?: { kind?: string; dir?: string; entries?: number }[];
    };
    const system = (report.roots ?? []).find((root) => root.kind === "system");
    const n = system?.entries ?? 0;
    const want = await systemEntriesOnDisk();
    if (!system || n !== want) {
      throw new Error(
        label + " carries " + n +
          " system library entries, and this repo + the pin make " + want +
          " (system root " + (system ? system.dir : "(none listed)") +
          "). Everything it reads at run time has to sit beside it, which is what RUNTIME_FILES and" +
          " packBundle are: a file missing from the list is missing from the tarball.",
      );
    }
    if (!system.dir) {
      throw new Error(
        label + " --doctor listed a system root with no dir: " +
          JSON.stringify(system) +
          ". The path is the thing the next check runs the shipped programs from.",
      );
    }
    return {
      note: "--doctor report.json: " + n +
        " system entries, all of them, from " + system.dir,
      // WHERE THE PROGRAMS ACTUALLY LIVE for this door, handed on so `verifySystemPrograms` runs them from
      // the path a user's agent is handed rather than from a guess.
      root: system.dir,
    };
  } finally {
    await Deno.remove(empty, { recursive: true }).catch(() => {});
  }
}

/**
 * THE PROGRAMS THE SYSTEM LIBRARY HOLDS, RUN FROM WHAT THIS BUILD CARRIES.
 *
 * The gap this closes, measured 2026-10-15. `loom/library` holds MCP SERVERS an agent starts as a CHILD
 * `deno run` - the file viewer, the task board, the app server - and their module graphs reach OUT of
 * `loom/library/`: `file-viewer/render.ts` imports `../../markdown/parse.js`, `building-a-loom-app/
 * app_mcp.ts` imports `../../proctree.ts`. Neither file was carried by ANY door, and `verifyLibrary` was
 * perfectly satisfied: the count it compares comes from the harness reading its own EMBEDDED filesystem,
 * which is exactly the access a child process does not have. So a release passed every check and a user's
 * first `startWorker.mcp("viewer", ...)` died with `Module not found ".../loom/markdown/parse.js"`, with
 * nothing on the machine to say why.
 *
 * WHAT IS ASSERTED IS THE OUTCOME, NOT A LIST OF FILES: every `*_mcp.ts` under `root` is run, with the
 * arguments a child is run with, and each must reach the refusal it prints when it has no bridge
 * (`LOOM_BRIDGE_URL`). That sentence is only reachable once the WHOLE module graph has resolved, so a file
 * missing from the build fails here - and it fails for a file nobody thought to list, which is the half a
 * list cannot do. `root` is the path the harness hands the agent (the doctor's own answer, from the
 * unpacked tree), so the layout verified is the layout a user gets.
 */
async function verifySystemPrograms(
  root: string,
  label: string,
): Promise<string> {
  const programs = await mcpPrograms(root);
  if (!programs.length) {
    throw new Error(
      label + " carries no `*_mcp.ts` under " + root +
        ": the shipped apps are the reason anyone opens the library, and a build that carries none of " +
        "them should fail here rather than on a user's first request.",
    );
  }
  const work = await Deno.makeTempDir({ prefix: "loom-package-program-" });
  try {
    for (const program of programs) {
      const file = join(root, program);
      // THE DENO RUNNING THIS BUILD, not a PATH lookup: the question is whether the files are there and
      // resolve, and a check that also depended on where a developer's `deno` is installed would fail for
      // a reason that is not this one. The launcher's own PATH rule is `verifyTarball`'s business.
      const r = await new Deno.Command(Deno.execPath(), {
        args: ["run", "-A", file],
        cwd: work,
        stdin: "null",
        stdout: "piped",
        stderr: "piped",
      }).output();
      const said = new TextDecoder().decode(r.stdout) +
        new TextDecoder().decode(r.stderr);
      // An unresolved import is reported as the import error before any of the program's own code runs, so
      // it is checked for by name rather than inferred from a non-zero exit - these programs EXIT non-zero
      // on purpose (2, having printed why).
      const missing = said.match(
        /Module not found "[^"]+"|Cannot find module "[^"]+"/,
      );
      if (missing) {
        throw new Error(
          label + " cannot start " + program + " from " + root + ": " +
            missing[0] +
            "\n  A module a shipped program imports is not in the build. It is either missing from " +
            "RUNTIME_FILES, so the tarball does not carry it.\n  " +
            said.trim().split("\n")[0].slice(0, 300),
        );
      }
      // EACH PROGRAM NAMES THE LINE ONLY ITS OWN STARTUP PRINTS (2026-11-11). `LOOM_BRIDGE_URL` was the
      // marker because every server refused without loom's bridge env; the library's server takes no bridge
      // (it is the local share/publish door), so with none it starts anyway and prints `library: up` - which
      // the check read as "never reached startup", exit 0 and all. The table says which line to look for.
      const marker = STARTUP_MARKERS[program] ?? "LOOM_BRIDGE_URL";
      if (!said.includes(marker)) {
        throw new Error(
          label + " started " + program + " from " + root +
            " and it never reached its own startup\n" +
            "(exit " + r.code + "): " +
            JSON.stringify(said.trim().slice(0, 400)),
        );
      }
    }
  } finally {
    await Deno.remove(work, { recursive: true }).catch(() => {});
  }
  return "ran " + programs.length + " shipped program(s) from " + root + ": " +
    programs.join(", ");
}

/**
 * The `*_mcp.ts` files under a system library ROOT, relative and sorted - the programs, found rather than
 * listed, so a fourth one is checked the day it lands.
 */
async function mcpPrograms(root: string): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of Deno.readDir(root)) {
    if (!entry.isDirectory) continue;
    for await (const file of Deno.readDir(join(root, entry.name))) {
      if (file.isFile && file.name.endsWith("_mcp.ts")) {
        found.push(entry.name + "/" + file.name);
      }
    }
  }
  return found.sort();
}

/**
 * LOOMBOT, BOOTED FROM THE BINARY AND ASKED FOR `/`.
 *
 * The one check that says the daemon is a server and not a file that runs: it binds a socket, it serves,
 * and it refuses an unauthenticated request with its own 401. `--version` exiting 0 would not have noticed
 * a broken route table, an unbound port or a crash on startup.
 *
 * The scope is a TEMP DIRECTORY, never the checkout: loombot reads and writes HOME (`~/.loom/loombot/` for the
 * session index, `<scope>/.loom/` for the workdir's own relay, lease and device table) and leaves a run dir
 * under TMPDIR, and a packaging task must not write into the repo it was run in.
 */
async function verifyLoombotBoot(
  bin: string,
  label: string,
  env?: Record<string, string>,
): Promise<string> {
  const port = freePort();
  const scope = await Deno.makeTempDir({ prefix: "loom-package-scope-" });
  const child = new Deno.Command(bin, {
    args: [
      "--port",
      String(port),
    ],
    // THE SCOPE IS THE CWD, and the model comes out of this HOME's config file: a loombot flag list holds
    // neither. The temp dir is also what keeps the run out of the repo it was started in.
    cwd: scope,
    env,
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const url = "http://127.0.0.1:" + port + "/";
  try {
    let status = 0;
    let lastError = "no response yet";
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(url, { redirect: "manual" });
        status = res.status;
        await res.body?.cancel();
        break;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (status === 0) {
      throw new Error(
        label + " never answered " + url + " within 30s (" + lastError + ")",
      );
    }
    if (status !== 401) {
      throw new Error(
        label + " answered " + url + " with " + status +
          ", not the 401 it owes an unauthenticated request",
      );
    }
    return "booted on 127.0.0.1:" + port +
      ", GET / -> 401 (a paired device is required)";
  } finally {
    try {
      child.kill("SIGTERM");
    } catch { /* already gone */ }
    await child.status;
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
}

const USAGE = [
  "usage: deno task package [options]",
  "",
  "  --out DIR          where the artifact goes (default: dist)",
  "  --version V        build as version V instead of the one deno.json declares",
  "  --list             print what would be built and the pin; build nothing",
  "  --no-verify        skip running the artifact. A build nobody ran is not a release, so this is",
  "                     the unusual case.",
  "  -h, --help         this",
  "",
  "Every run writes ONE " + tarballName("<version>") +
  ": both programs as JavaScript bundles,",
  "the launcher, every file they read at run time and the pinned Deno version, in one file - and one",
  "file for every platform, because its payload is JavaScript and one sh script. Which Deno runs it is",
  "install.sh's business, from " + DENO_PIN_FILE +
  " at the repo root, and this task refuses to BUILD with a",
  "runtime that is not it (" + ANY_DENO_ENV + "=1 builds anyway, and says so).",
].join("\n");

// ── main ─────────────────────────────────────────────────────────────────────────────────────────────

type Options = {
  out: string;
  version?: string;
  list: boolean;
  verify: boolean;
};

/**
 * THE SHIPPED FILE, UNPACKED AND RUN - the acceptance this whole path exists for, done by the build.
 *
 * WHAT IT PROVES, and each one is a thing that would otherwise be found by a USER: the tarball unpacks;
 * both launchers are executable; the DENO_VERSION inside it is the tree's pin; the launcher runs the
 * bundle on the Deno it finds on PATH; `--version` is the version the file is NAMED for; `loom --doctor`
 * passes its RUNTIME row and writes the repl's evidence file (a real repl exec, one process, no model);
 * the system library the bundle sees is the pin's entries plus this repo's, and that the entry text it
 * carries is the pinned commit's own bytes (`PIN_OUT`); every shipped `*_mcp.ts` program
 * starts; `loombot` boots and answers 401 on `/`; and with NO deno on PATH the launcher refuses, ON
 * STDERR, naming the version the bundle is pinned to - which is the one sentence a user with no runtime
 * must be handed.
 *
 * IT RUNS THE LAUNCHER, NOT `deno run <bundle>.js`, and that is the point: the launcher is the thing that
 * resolves the program from its own name and the bundle root from its own path, and it is the thing that
 * decides which runtime is allowed. A check that ran the bundle directly would prove nothing about either.
 *
 * THE PATH HANDED IN IS THIS MACHINE'S, with the directory of the Deno running this build in FRONT of it,
 * so the check does not depend on where a developer's `deno` happens to be installed while still going
 * through the real PATH lookup a user's shell would.
 */
async function verifyTarball(
  p: Packed,
  version: string,
  pin: string,
): Promise<string[]> {
  const dir = await Deno.makeTempDir({ prefix: "loom-package-tarball-" });
  const work = await Deno.makeTempDir({ prefix: "loom-package-tarball-work-" });
  const path = dirname(Deno.execPath()) + ":" + (Deno.env.get("PATH") ?? "");
  try {
    const unpack = await run("tar", ["-xzf", p.path, "-C", dir]);
    if (unpack.code !== 0) {
      throw new Error(
        p.file + " did not unpack: " + (unpack.err || unpack.out),
      );
    }
    const root = join(dir, tarballRoot(version));
    for (const name of LAUNCHER_NAMES) {
      const bin = join(root, BIN_DIR, name);
      const stat = await Deno.stat(bin).catch(() => null);
      if (!stat?.isFile) {
        throw new Error(
          p.file + " has no " + BIN_DIR + "/" + name +
            " after unpacking: a bundle whose" +
            " launcher is not in it is a directory nobody can run.",
        );
      }
      if ((stat.mode ?? 0) & 0o111) continue;
      throw new Error(
        bin +
          " is not executable: a launcher that does not run is not a launcher.",
      );
    }
    const notes: string[] = [];

    // 1. the pin the tarball carries, and the version it answers with.
    const shipped = (await Deno.readTextFile(join(root, DENO_PIN_FILE))).trim();
    if (shipped !== pin) {
      throw new Error(
        p.file + " carries Deno " + JSON.stringify(shipped) +
          " and the tree is pinned to " + pin,
      );
    }
    notes.push("carries " + DENO_PIN_FILE + ": " + shipped);
    const bin = join(root, BIN_DIR, LAUNCHER_NAMES[0]);
    const v = await run(bin, ["--version"], work, { PATH: path });
    if (v.code !== 0 || v.out !== version) {
      throw new Error(
        bin + " --version exited " + v.code + " and printed " +
          JSON.stringify(v.out) + ", not " +
          JSON.stringify(version) + "\n" + (v.err || v.out),
      );
    }
    notes.push("unpacked, bin/loom --version: " + v.out);

    // 2a. THE LIBRARY THE TARBALL CARRIES IS THE PIN, by the record it carries ITSELF. `PIN_OUT` sits
    // inside the tarball and names the commit, every entry file's sha256 and one digest over them; this
    // recomputes all three from the UNPACKED BYTES, so a bundle cannot carry a library that has drifted from
    // the commit it came from - and a machine that only has the tarball can ask the same question.
    const shippedLibrary: LibraryPin = await readPin(ROOT);
    const pinned = await verifyPinnedTree(join(root, LIBRARY));
    if (pinned.commit !== shippedLibrary.commit) {
      throw new Error(
        p.file + " carries a library pinned to " + JSON.stringify(pinned.commit) +
          " and `library.pin.json` says " + shippedLibrary.commit +
          ": the stage was not built from the pin, or it was built before a bump.",
      );
    }
    if (!libraryClean(pinned.drift) || pinned.digest !== pinned.expected) {
      throw new Error(
        p.file + " carries a library that is not the bytes its own " + PIN_OUT + " claims (" +
          JSON.stringify(pinned.drift).slice(0, 500) + "; digest " + pinned.digest.slice(0, 12) +
          " vs recorded " + pinned.expected.slice(0, 12) +
          "). A release whose entry text is not the" +
          " pinned commit's text is a release nobody reviewed.",
      );
    }
    notes.push(
      PIN_OUT + ": " + pinned.commit.slice(0, 12) + ", " + pinned.entries.length +
        " entries, digest " +
        pinned.digest.slice(0, 12) + " recomputed from the unpacked bytes",
    );

    // 2b. the library it reads, and a repl that really runs: --doctor's RUNTIME row is one exec through
    // the same Repl the agent drives, and it leaves the evidence file for THIS process to check.
    const lib = await verifyLibrary(bin, p.file, { PATH: path });
    notes.push(lib.note);
    // AND THE PROGRAMS, which is the check a bundle door needed and never had: `RUNTIME_FILES` is the
    // stage's own list, so a file it forgot is simply absent here, and reading the list back cannot see it.
    notes.push(await verifySystemPrograms(lib.root, p.file));
    const doctor = await run(bin, ["--doctor"], work, { PATH: path });
    const ran = join(work, ".loom", "doctor", "repl-ran.txt");
    if (
      doctor.code !== 0 || !doctor.out.includes("RUNTIME") ||
      !doctor.out.includes("YES")
    ) {
      throw new Error(
        p.file + " --doctor exited " + doctor.code +
          " without a passing RUNTIME row: " +
          JSON.stringify((doctor.err || doctor.out).slice(0, 600)),
      );
    }
    if (!await Deno.stat(ran).then((s) => s.isFile).catch(() => false)) {
      throw new Error(
        p.file + " --doctor exited 0 and left no " + ran +
          ": a bundle whose repl does nothing is" +
          " worse than one that fails, because nothing says so.",
      );
    }
    await Deno.remove(ran);
    notes.push(
      "--doctor: RUNTIME row passed and wrote .loom/doctor/repl-ran.txt (a real repl exec)",
    );

    // 3. the daemon: booted from the release's own launcher and asked for `/`, which must be a 401.
    // This was asked of a compiled artifact until 2026-10-22; it is asked here now because a booted
    // loombot is the one thing a `--version` check cannot notice, and the bundle is the only door left.
    notes.push(
      await verifyLoombotBoot(join(root, BIN_DIR, "loombot"), p.file, {
        PATH: path,
      }),
    );

    // 4. the refusal a user with no runtime must read: no deno on PATH, and the launcher says so.
    const no = await run(bin, ["--version"], work, {
      PATH: await pathWithoutDeno(),
    });
    const said = (no.err || no.out).trim();
    if (no.code === 0) {
      throw new Error(
        bin +
          " ran with NO deno on PATH: it cannot, and a bundle that pretends otherwise is the" +
          " failure this check exists for.",
      );
    }
    if (!said.includes(pin)) {
      throw new Error(
        bin + " refused without naming the Deno version it needs (" + pin +
          "): " +
          JSON.stringify(said.slice(0, 300)),
      );
    }
    notes.push(
      "with no deno on PATH: exit " + no.code + ", " +
        JSON.stringify(said.split("\n")[0]),
    );
    return notes;
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    await Deno.remove(work, { recursive: true }).catch(() => {});
  }
}

function parseArgv(argv: string[]): Options {
  const opts: Options = {
    out: "dist",
    list: false,
    verify: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(arg + " needs a value");
      return v;
    };
    if (arg === "--out") opts.out = value();
    else if (arg === "--version") opts.version = value();
    else if (arg === "--list") opts.list = true;
    else if (arg === "--no-verify") opts.verify = false;
    else if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      Deno.exit(0);
    } else {
      console.error("package: unexpected argument " + arg + "\n\n" + USAGE);
      Deno.exit(2);
    }
  }
  return opts;
}
/** The install task and this file must name the same programs. Refused, not warned about. */
function checkEntryPoints(installed: Entry[]): void {
  const key = (e: Entry) => e.name + " " + e.source;
  const mine = ENTRIES.map(key).sort().join(", ");
  const theirs = installed.map(key).sort().join(", ");
  if (mine !== theirs) {
    console.error(
      "package: the entry points have DRIFTED.\n" +
        "  deno task install:  " +
        (theirs || "(none parsed - did the install task change shape?)") +
        "\n  tools/package.ts:   " + mine +
        "\n  Fix whichever is wrong. Both paths ship the same programs, and an artifact for a program" +
        " nobody installs (or the reverse) is the drift this check exists for.",
    );
    Deno.exit(2);
  }
}

async function main(): Promise<number> {
  const opts = parseArgv(Deno.args);
  const config = JSON.parse(
    await Deno.readTextFile(join(ROOT, "deno.json")),
  ) as {
    version?: unknown;
    tasks?: Record<string, string>;
  };
  if (opts.version !== undefined && !SEMVER.test(opts.version)) {
    console.error(
      "package: --version " + opts.version + " is not a semver version",
    );
    return 2;
  }
  const version = opts.version ?? versionFrom(config);
  checkEntryPoints(installedEntryPoints(config.tasks?.install ?? ""));

  // THE PIN, BEFORE ANY WORK IS DONE. A bundle's launcher refuses a Deno outside the range it was built
  // for, and install.sh downloads exactly this version, so a build on a different Deno is a release that
  // is not the release - refused here, rather than discovered by a user.
  // `--list` is exempt because it ships nothing. The escape hatch exists because a throwaway build for a
  // test is a real thing to want; it says so in the log, and the tarball is then NOT run (nothing here
  // can).
  const pin = denoPin();
  const anyDeno = Deno.env.get(ANY_DENO_ENV) === "1";
  if (!opts.list) {
    const refusal = denoVersionRefusal(Deno.version.deno, pin);
    if (refusal !== null) {
      if (!anyDeno) {
        console.error(refusal);
        return 2;
      }
      console.log(refusal.split("\n")[0]);
      console.log(
        "  ...building anyway, because " + ANY_DENO_ENV + "=1 is set.\n",
      );
    }
  }

  if (opts.list) {
    console.log(
      "package: version " + version + " (deno.json), deno " + Deno.version.deno,
    );
    console.log("  out:      " + opts.out);
    console.log(
      "  pin:      " + pin + " (" + DENO_PIN_FILE +
        ", the runtime this is built and run with)",
    );
    const libraryPin = await readPin(ROOT);
    console.log(
      "  library:  " + libraryPin.repo + " " + libraryPin.commit.slice(0, 12) +
        "  (the " + libraryPin.entries.length + " entry folders, embedded at build time from " +
        PIN_FILE + "; " + libraryPin.kept.length + " folder(s) kept here because loom runs them)",
    );
    console.log(
      "  stage:    " + join(opts.out, STAGE_DIR) + "  (bundled, then tarred)",
    );
    console.log(
      "  bundle:   deno bundle " + BUNDLE_FLAGS.join(" ") + " (+ " +
        DEVTOOLS_EXTERNAL.join(" ") +
        ")",
    );
    for (const e of ENTRIES) {
      console.log("  program:  " + e.name + ".js  <- " + e.source);
    }
    console.log("  child:    " + CHILD_BUNDLE + "  <- loom/repl/js_repl.ts");
    console.log(
      "  file:     " + tarballName(version) + "  <- " + STAGE_DIR + "/ (" +
        ENTRIES.length +
        " bundles, the launchers, " + DENO_PIN_FILE + " and " +
        RUNTIME_FILES.length +
        " runtime path(s))",
    );
    console.log(
      "  verify:   " +
        (opts.verify
          ? "the tarball unpacked and run through its own launcher (--version, the library, every" +
            " shipped program, --doctor, a loombot boot, and the refusal with no deno on PATH)"
          : "SKIPPED (--no-verify)"),
    );
    return 0;
  }

  const out = resolve(ROOT, opts.out);
  console.log("packaging loom " + version + " into " + opts.out + "\n");

  // THE STAGE (see `stageBundles`): the bundles, everything they read, the launchers and the pin.
  const staged = await stageBundles(out);
  for (const [file, bytes] of Object.entries(staged.bundles)) {
    console.log(
      "  bundle:   " + file.padEnd(24) + mib(bytes).padStart(6) + " MiB",
    );
  }
  console.log(
    "  stage:    " + opts.out + "/" + STAGE_DIR + "  " + RUNTIME_FILES.length +
      " runtime path(s) beside the bundles, " + staged.ms.toFixed(0) + " ms",
  );
  if (staged.library) {
    console.log(
      "  library:  " + staged.library.pin.commit.slice(0, 12) + "  " +
        staged.library.pin.entries.length + " entr(ies) embedded from " + PIN_FILE + ", digest " +
        staged.library.digest.slice(0, 12) + "  (" + PIN_OUT + " in the tarball)",
    );
  }

  // THE SHIPPED FILE, and the only one: the whole stage inside its own top directory.
  const p = await packBundle({ staged, out, version });
  console.log(
    "  tarball:  " + p.file + "  " + mib(p.bytes).padStart(6) + " MiB  " +
      p.bytes +
      " bytes  <- " + mib(p.unpacked).padStart(6) + " MiB / " + p.unpacked +
      " bytes unpacked (" +
      (p.unpacked / p.bytes).toFixed(1) + "x), " + (p.ms / 1000).toFixed(1) +
      " s",
  );

  // SHA256SUMS over the bytes a reader DOWNLOADS - the tarball alone, which is the whole release now.
  // install.sh looks up its own line here and verifies before it writes anything. Written BEFORE
  // verification, so the checksum exists even when a verification fails, which is exactly when it is
  // wanted.
  const hex = await sha256Hex(await Deno.readFile(p.path));
  const sums = join(out, "SHA256SUMS");
  await Deno.writeTextFile(sums, sha256Line(hex, p.file) + "\n");

  console.log("");
  console.log(
    "  " + "file".padEnd(48) + "MiB".padStart(7) + "bytes".padStart(12) +
      "  sha256",
  );
  console.log(
    "  " + p.file.padEnd(48) + mib(p.bytes).padStart(7) +
      String(p.bytes).padStart(12) + "  " +
      hex.slice(0, 16) + "  (tar.gz, the bytes downloaded)",
  );
  console.log("  " + sums.replace(ROOT + "/", "") + ", 1 line");

  if (!opts.verify) {
    console.log(
      "\nverified: NO (--no-verify). An artifact nobody ran is not a release.",
    );
    return 0;
  }
  if (anyDeno) {
    console.log(
      "\nverified: NO - this machine's Deno is " + Deno.version.deno +
        ", the launcher refuses a Deno outside the range this release was built for (" +
        pin +
        "), and " + ANY_DENO_ENV +
        "=1 said to build anyway. The tarball is built and hashed, and" +
        " nobody has run it.",
    );
    return 0;
  }
  console.log("\nverifying by RUNNING what was built:");
  try {
    for (const note of await verifyTarball(p, version, pin)) {
      console.log("  " + p.file + "  " + note);
    }
  } catch (e) {
    console.error(
      "\npackage: VERIFICATION FAILED\n  " +
        (e instanceof Error ? e.message : String(e)),
    );
    return 1;
  }
  console.log(
    "\npackaged and verified: " + p.file +
      " - unpacked and run through its own launcher, including a real repl exec, every shipped" +
      " program started, a loombot boot on a free port, and the refusal a machine with no deno gets.",
  );
  return 0;
}

if (import.meta.main) Deno.exit(await main());
