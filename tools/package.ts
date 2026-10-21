#!/usr/bin/env -S deno run -A
/**
 * THE RELEASE BUILDER - `deno task package`.
 *
 * WHAT IT IS FOR. `deno task install` writes two ~165-byte sh launchers into ~/.deno/bin, each of which
 * runs `deno run --allow-all --config ... <checkout>/main.ts`: that needs the DENO RUNTIME and THIS
 * CHECKOUT on disk, forever. This task turns the same two entry points into standalone executables, so an
 * artifact needs neither - and into ONE .tar.gz per target holding the same bundles, for a user who
 * already HAS Deno: a few MB instead of ~104 MB, at the price of a runtime we pin (DENO_VERSION). The
 * checkout launcher stays, for development. docs/release.md says which path is which, and why.
 *
 * HOW. Each entry point is `deno bundle`d (minified, one JavaScript file with every module and every npm
 * package it reaches inside it) and the bundle is what `deno compile` embeds. The repl child is a bundle
 * of its own. Everything the programs read that is not an import - the library, the compactor's
 * instruction, the child - sits beside the bundles at the path it has in the checkout, and
 * `loom/root.ts` is the one place that turns "the root" into a location, so source and bundle find the
 * same files (`stageBundles`, `RUNTIME_FILES`).
 *
 * ONE ARTIFACT PER ENTRY POINT PER TARGET, permissions BAKED IN (`--allow-all`, exactly what the launchers
 * pass), and the entry points are READ FROM THE INSTALL TASK ITSELF: `installedEntryPoints` parses the
 * install task out of deno.json and `main` REFUSES to build when its own ENTRIES disagree with it. Two
 * paths that ship the same programs cannot be allowed to drift; tests/package_test.ts asserts the same
 * invariant from the other side.
 *
 * WHAT IT PRODUCES, in `dist/`:
 *     loom-<version>-<target>           the CLI (the doctor is `loom --doctor`)
 *     loomd-<version>-<target>          the daemon
 *     loom-bundle-<version>-<target>.tar.gz   THE SHIPPED BUNDLE: both programs, the files they read at
 *                                       run time, the launcher and DENO_VERSION, in one tar.gz
 *     SHA256SUMS                        one sha256 per file above, in the format `shasum -a 256 -c`
 *                                       reads - the .tar.gz included, because THAT is what is downloaded
 *     bundle/                           the stage: what the compiled artifacts were compiled from, and
 *                                       what the tarball holds (the tarball adds only its top directory)
 *
 * ONE STAGE, TWO SHIPPED SHAPES, and neither is derived from the other's source: the bundles in `bundle/`
 * are compiled into the binaries AND tarred into the .tar.gz, so a file left out of RUNTIME_FILES is
 * missing from both at once. The tarball carries the target in its name and its top directory even though
 * its payload is JavaScript and one shell script - the same payload on every platform - because the
 * release layout, `install.sh`'s URL and the SHA256SUMS in the bucket are all per target, and a name
 * that is uniform across the flavors is what keeps that one rule rather than three.
 *
 * THE VERSION comes from deno.json "version", the ONE place that declares it. loom/version.ts imports
 * that same file, so what `--version` prints and what an artifact is NAMED cannot disagree, in the
 * checkout or inside a compiled binary.
 *
 * THE DENO VERSION comes from DENO_VERSION at the repo root, the ONE place that declares it, and it is
 * checked twice: this task refuses to BUILD a release with a runtime that is not the pin (a compiled
 * binary embeds the runtime that built it, so the pin binds that path too), and the launcher in the
 * tarball refuses to RUN on any other. `--list` and `--measure` are exempt: they ship nothing.
 *
 * VERIFICATION IS PART OF THE BUILD. Every host artifact is RUN before this exits 0: `--version` for
 * both, a real boot of loomd on a free port asked for `/` (which must answer its 401), and a read of the
 * SYSTEM LIBRARY out of the binary (its own `.loom/doctor/report.json`, written by `loom --doctor`).
 * The CLI gets TWO MORE, both of which FAIL the build rather than being reported as a caveat: a whole
 * agent turn whose tool call is a repl exec, and `loom --doctor` twice - once on this machine and once
 * with a PATH that holds no `deno` AT ALL, where it must now SUCCEED and write its evidence (until
 * 2026-10-21 that run had to FAIL: a release needed a Deno CLI for its repl). A binary that answers
 * `--version` and cannot run a repl is not a release, and it is silent. A packaging task that produces
 * a binary nobody ran is not done either, so `--no-verify` is the unusual case.
 *
 * THE SECOND RUN ALSO ASSERTS WHAT A COMPILED CHILD CANNOT DO. A re-exec'd child starts with the grant
 * the binary was built with, and a revoke cannot narrow a permission granted globally at build time
 * (`repl/child_host.ts`), so the release must SAY that rather than let it be discovered: the run's own
 * stderr has to carry `BAKED_GRANT_MARK`. A build that drops the sentence fails here.
 *
 * THE KNOBS ARE MEASURED, NOT ASSUMED. `--measure` compiles each variant of one entry point and prints
 * its size AND its start time; REJECTED below names the flags that are not worth their cost, each with a
 * reason. The numbers are what `deno task package --measure` prints, on this machine.
 *
 * USAGE
 *     deno task package                       the host target, release options, verified
 *     deno task package --target aarch64-apple-darwin
 *     deno task package --list                the plan and the rejected knobs, building nothing
 *     deno task package --measure             the variant table: size and start time per knob
 *     deno task package --out dist --version 0.2.0
 */
import { copy } from "@std/fs";
import { dirname, fromFileUrl, join, resolve } from "@std/path";
import { ENTRY_FILES } from "../loom/entry_files.ts";
// The sentence a compiled repl child owes a reader, imported rather than restated: the release asserts
// the artifact says THIS, and a second copy here is how the two come to disagree.
import { BAKED_GRANT_MARK } from "../loom/repl/child_host.ts";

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
  { name: "loomd", source: "loomd/main.ts" },
];

/**
 * WHAT THE LAUNCHERS ALREADY GRANT, baked into the artifact: `--allow-all`.
 *
 * Not narrowed here, and that is deliberate: the launcher this replaces passes `-A`, and an artifact that
 * granted LESS would be a different security posture from the thing it stands in for - silently, because
 * nothing in the argv tells you which door you came through. A narrower release is a real proposal (the
 * repl needs subprocesses for `sh`, so it cannot be dropped without dropping a documented verb), and it
 * belongs in its own change with its own measurement, not smuggled into the packaging step.
 */
const PERMISSIONS = ["--allow-all"];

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

/** One artifact file name: the entry point, the version and the target, and nothing else. */
export function artifactName(entry: string, version: string, target: string): string {
  return entry + "-" + version + "-" + target;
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
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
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
 * WHAT THE PIN IS FOR, in one sentence: a bundle is JavaScript and a compiled binary embeds a runtime, so
 * "which Deno" is a property of every artifact we ship - and it is shipped INSIDE the tarball
 * (`DENO_VERSION`, beside the bundles), which is what makes a mismatch a refusal with a sentence rather
 * than a stack trace out of a minified file nobody can read.
 */
export const DENO_PIN_FILE = "DENO_VERSION";

/** The pin, out of one line of text. Throws rather than returning something that cannot be compared. */
export function parseDenoPin(text: string, where: string): string {
  const first = (text.split("\n")[0] ?? "").trim();
  if (!/^\d+\.\d+\.\d+$/.test(first)) {
    throw new Error(
      where + " does not hold a Deno version (found " + JSON.stringify(text.slice(0, 40)) +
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
export function denoVersionRefusal(running: string, pin: string): string | null {
  if (running === pin) return null;
  return "package: this tree is pinned to Deno " + pin + " (" + DENO_PIN_FILE + ") and this is " +
    running +
    ".\n" +
    "  The pin is a property of the artifacts: a compiled binary embeds the runtime that built it, and\n" +
    "  the launcher a bundle ships refuses to run on any other, so a release built here would not be the\n" +
    "  release. Build it with the pinned runtime:\n" +
    "    deno upgrade --version " + pin + "\n" +
    "  (the release workflow installs it with denoland/setup-deno, from this same file.)\n" +
    "  To build anyway, knowing the artifacts are not the release:\n" +
    "    " + ANY_DENO_ENV + "=1 deno task package";
}

/**
 * THE LAUNCHER A BUNDLE SHIPS WITH: `<root>/bin/loom` and `<root>/bin/loomd`, one sh script, staged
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
 * THE ONE SHIPPED BUNDLE'S FILE NAME: `loom-bundle-<version>-<target>.tar.gz`.
 *
 * tar AND gzip, in ONE file (Xiaohu, 2026-10-15), `gzip -9` measured that day on the compiled binaries:
 * 109,469,888 bytes in, 35,704,683 out. One file because the payload is a DIRECTORY - the two bundles,
 * the launcher and every RUNTIME_FILES entry - and because SHA256SUMS has to cover the bytes that are
 * DOWNLOADED, which is the .tar.gz and not its members; `install.sh` verifies the digest and only then
 * unpacks, exactly as it verifies the two binaries before writing them. The targets are macOS and Linux
 * only, so tar.gz is a format every one of them reads with the tar already installed; Windows (which has
 * no tar in the box, and which this release does not target anyway) is not a case this name has to carry.
 *
 * `loom-bundle-` rather than `loom-` because the file holds BOTH programs: the compiled artifacts are
 * named for their one entry point, and a tarball that held loomd under a name that says loom would be a
 * file whose name is wrong about half of itself.
 */
export function tarballName(version: string, target: string): string {
  return "loom-bundle-" + version + "-" + target + ".tar.gz";
}

/** The directory that name unpacks to: the same name without the suffix. */
export function tarballRoot(version: string, target: string): string {
  return tarballName(version, target).replace(/\.tar\.gz$/, "");
}

/**
 * WHAT DENO 2.9.7 ACCEPTS for `--target`, in its own words: `deno compile --target bogus` refuses and
 * lists them. Kept here so a typo is refused by US with the list in front of you, and so `--list` can say
 * which targets the release is for without reaching into the runtime.
 */
export const TARGETS: readonly string[] = [
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
];

/**
 * THE FOUR WORTH SHIPPING. No Windows artifact: nothing in the source blocks it (there is no
 * `Deno.build.os` branch under loom/ that would refuse), but nobody has ever run loom there, and a release
 * asset is a claim that it works. Build one when someone has.
 */
export const RELEASE_TARGETS: readonly string[] = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
];

/** The host triple, from deno itself rather than from a hand-written table of os/arch pairs. */
export function hostTarget(): string {
  return Deno.build.target;
}

/** The system library, which is why it is one of the files a bundle carries beside it. */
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
 * to be missing from every door at once. loomd's pages are NOT read at run
 * time: their markup, script and style are in `loomd/page_assets.json`, which the bundle holds as a module. A file missing here is not an error at build time and not at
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
  "loom/worker/compactor.md",
  CHILD_BUNDLE,
];

/**
 * THE ONE PACKAGE THE BUNDLER CANNOT RESOLVE, handled on purpose. ink's `devtools.js` imports
 * `react-devtools-core`, an optional peer that this repo does not depend on, and ink loads that file
 * only when `DEV=true` AND `import.meta.resolve("react-devtools-core")` succeeds. `deno bundle` fails on
 * the unresolvable import, so it is passed `--external`; that leaves a STATIC `import x from
 * "react-devtools-core"` at the top of the bundle, which `deno compile` then refuses to embed (and an
 * unembedded one would make the artifact fail to load on every run, DEV or not).
 *
 * `dropDevtools` rewrites that one import into `var x=void 0;`. Nothing else changes: the
 * `import.meta.resolve` guard stays and throws in a compiled binary (measured: "Import
 * "react-devtools-core" not a dependency"), so with `DEV=true` ink behaves exactly as on a machine
 * without the package - it skips devtools - and the binding that would hold the module is never read.
 * THROWS when the bundle names the package in any other shape, because a changed ink would otherwise
 * ship an artifact that dies at load.
 */
export const DEVTOOLS = "react-devtools-core";

export function dropDevtools(code: string): string {
  const staticImport = /import\s*([\w$]+)\s*from\s*"react-devtools-core"\s*;?/g;
  const out = code.replace(staticImport, (_all, name: string) => "var " + name + "=void 0;");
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
export const BUNDLE_FLAGS: readonly string[] = ["--platform", "deno", "--minify"];

/** The external a bundle that reaches ink is passed (see `DEVTOOLS`). */
export const DEVTOOLS_EXTERNAL: readonly string[] = ["--external", DEVTOOLS];

/**
 * WHAT A RELEASE COMPILE PASSES, on top of `PERMISSIONS`: one `--include` per file the bundle reads at
 * run time (`RUNTIME_FILES`). A compiled binary's embedded filesystem holds the entry and what is
 * included, and `loom/root.ts` resolves those paths beside the bundle, so a file that is not
 * listed is simply not there. Each flag's size is in the table `deno task package --measure` prints.
 */
export const RELEASE_FLAGS: readonly string[] = RUNTIME_FILES.flatMap((f) => ["--include", f]);

/**
 * REJECTED, each with the reason. These are data so `--list` can print them, and so nobody has to
 * rediscover why the flag that sounds like free size is not free.
 */
export const REJECTED: readonly { flag: string; why: string }[] = [
  {
    flag: "--engine=quickjs",
    why:
      "smaller and experimental, and its own help says it does not receive the same security updates" +
      " as v8. This artifact runs an agent that fetches code and executes a great deal of it; a JS engine" +
      " that is not patched on the same schedule is not a size decision.",
  },
  {
    flag: "deno compile --bundle / --minify",
    why:
      "deno compile's own experimental bundling of the entrypoint. It bundles ONE entry, and this" +
      " release needs two bundles per program (the harness and the repl child, whose loop runs only as" +
      " an entry) plus the react-devtools-core handling above, none of which it has a place for." +
      " `deno bundle` is run here directly, per entry, and `deno compile` embeds the result.",
  },
  {
    flag: "--self-extracting",
    why:
      "extracts the embedded filesystem to disk on first run. It trades the one thing a standalone" +
      " artifact is for (it can be run from a read-only path, a mount, a container image layer) for a" +
      " first-run write and a second copy of the binary on disk.",
  },
  {
    flag: "--no-code-cache",
    why:
      "measured 2026-10-15 (`deno task package --measure`): identical bytes with and without it for a bundled entry, and no" +
      " faster start (slower in both runs, within what load explains), so it is not on the release line.",
  },
];

/** One row of the `--measure` table: a name, what to compile, the flags beyond PERMISSIONS, a note. */
type Variant = {
  name: string;
  /** Compile the bundle (true) or the entry's sources from the checkout (false). */
  bundled: boolean;
  flags: readonly string[];
  note: string;
};

/**
 * THE VARIANTS `--measure` COMPILES. The first row is the sources compiled as they are, with the npm
 * snapshot and the module graph embedded: it is here as the thing the bundle is measured AGAINST, and it
 * is not a release - its repl cannot start (a source child needs a checkout to copy, and there is none),
 * so it is built for its size and its `--version` only. The others are bundles.
 */
const VARIANTS: readonly Variant[] = [
  {
    name: "sources",
    bundled: false,
    flags: [
      "--include",
      LIBRARY,
      "--include",
      "loom/",
      "--include",
      "deno.json",
      "--include",
      "deno.lock",
    ],
    note: "compiled from the checkout, npm snapshot and all: size and --version only, no repl",
  },
  { name: "bundle", bundled: true, flags: [], note: "the release: bundled, RELEASE_FLAGS" },
  {
    name: "bundle+no-code-cache",
    bundled: true,
    flags: ["--no-code-cache"],
    note: "no V8 code cache: does it buy size or start time?",
  },
];

// ── the build ────────────────────────────────────────────────────────────────────────────────────────

type Built = {
  target: string;
  entry: Entry;
  path: string;
  file: string;
  bytes: number;
  ms: number;
};
type BuildOpts = {
  /** Where the artifact lands: absolute, or resolved against `cwd`. */
  out: string;
  version: string;
  flags: readonly string[];
  suffix?: string;
  /** The directory to compile FROM: the repo root for sources, the stage for a bundle. */
  cwd?: string;
  /** What to compile, relative to `cwd`: the bundle's file name. Defaults to the entry's sources. */
  input?: string;
  /**
   * Skip type-checking. TRUE ONLY FOR A BUNDLE: what `deno compile` would check is minified JavaScript,
   * which has no types to find wrong, so the check proves nothing the sources' own check
   * (`deno task check`, and `deno bundle` reading them) has not.
   */
  noCheck?: boolean;
};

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
  ms: number;
};

/** One `deno bundle`, run from the repo root so the repo's own deno.json and lock apply. Loud on failure. */
async function bundle(source: string, to: string, external: boolean): Promise<void> {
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
    console.error("\ndeno bundle failed for " + source + ":\n" + err.slice(-4000));
    Deno.exit(1);
  }
}

/**
 * THE STAGE: the root a release runs in (`loom/root.ts`). One bundle per entry point beside the repl
 * child's bundle and `RUNTIME_FILES`, at the same paths they have in the checkout, plus the launcher and
 * the pinned Deno version. Built once per run, compiled for every target and tarred for every target: a
 * bundle does not depend on the target. The directory is emptied first so a file from an earlier build
 * cannot be embedded by accident.
 *
 * THE LAUNCHER AND THE PIN ARE STAGED HERE rather than added to the tarball afterwards, so there is ONE
 * layout: `dist/bundle/` IS what a bundle tarball holds inside its top directory, and `--measure` and
 * tests/bundle_release_test.ts run against the same tree the tarball ships. The compiled artifacts read
 * only their entry and their `--include`d files, so two extra files in the working directory they are
 * compiled from are ignored - which is why this is not a second stage.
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
  // The pin, read (and refused if it is not a version) before a copy of it can be shipped.
  denoPin();
  await copy(join(ROOT, DENO_PIN_FILE), join(dir, DENO_PIN_FILE), { overwrite: true });
  await Deno.mkdir(join(dir, BIN_DIR), { recursive: true });
  for (const name of LAUNCHER_NAMES) {
    const to = join(dir, BIN_DIR, name);
    await copy(join(ROOT, LAUNCHER), to, { overwrite: true });
    // A launcher that is not executable is a bundle that does not run, and a git checkout's mode bits are
    // not the thing this build should depend on.
    await Deno.chmod(to, 0o755);
  }
  return { dir, bundles, ms: performance.now() - t0 };
}

/** What packing one target produced, and both sizes - the bytes that are downloaded and the bytes they hold. */
type Packed = {
  /** `loom-bundle-<version>-<target>.tar.gz`: the name in SHA256SUMS and in the bucket. */
  file: string;
  path: string;
  /** The target in the name and the top directory. The payload is not platform-specific; the NAME is. */
  target: string;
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
 * THE SHIPPED BUNDLE: one .tar.gz per target, holding the whole stage - both bundles, the launcher, the
 * pinned Deno version and every RUNTIME_FILES entry at the path it expects - under ONE top directory.
 *
 * WHY A COPY RATHER THAN TARRING THE STAGE ITSELF: tar has no portable way to rename the leading path
 * (`--transform` is GNU tar's, `-s` is bsdtar's, and this runs on both), and a tarball whose members are
 * bare file names spills into whatever directory it is unpacked in. So the stage is copied under the name
 * the tarball unpacks to, tarred from there, and the copy is removed: the stage itself is what the
 * compiled artifacts are compiled from and must not move.
 *
 * WHAT IT DOES NOT DO: no `--exclude` list, no filtering. The stage holds exactly the files a bundle
 * needs (that is what `stageBundles` and RUNTIME_FILES are), so the tarball cannot hold a stale extra -
 * and a file the bundles DO need cannot be left out of the tarball by an exclusion nobody updated.
 */
export async function packBundle(
  opts: { staged: Staged; out: string; version: string; target: string },
): Promise<Packed> {
  const t0 = performance.now();
  const top = tarballRoot(opts.version, opts.target);
  const packRoot = join(opts.out, PACK_DIR);
  const dir = join(packRoot, top);
  await Deno.remove(dir, { recursive: true }).catch(() => {});
  await Deno.mkdir(dir, { recursive: true });
  await copy(opts.staged.dir, dir, { overwrite: true });
  const unpacked = await treeBytes(dir);
  const file = tarballName(opts.version, opts.target);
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
        "): a bundle is shipped as ONE .tar.gz per" +
        " target, and tar is in the box on both platforms this release targets. Install it, or take" +
        " " + join(opts.out, STAGE_DIR) + " and tar it up yourself.",
    );
  }
  if (!r.success) {
    throw new Error(
      "tar failed for " + file + ":\n" + new TextDecoder().decode(r.stderr).slice(-2000),
    );
  }
  const bytes = (await Deno.stat(path)).size;
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(packRoot).catch(() => {});
  return { file, path, target: opts.target, bytes, unpacked, ms: performance.now() - t0 };
}

/** One `deno compile`. Loud on failure: the tail of the deno report, then a non-zero exit. */
async function compile(entry: Entry, target: string, opts: BuildOpts): Promise<Built> {
  // `input` and every `--include` in `opts.flags` are relative to the working directory, so that is the
  // stage for a release and the repo root for the sources. Resolved here so a relative `out` still lands
  // in the checkout rather than inside the stage.
  const cwd = opts.cwd ?? ROOT;
  const outDir = resolve(cwd, opts.out);
  const file = artifactName(entry.name, opts.version, target) + (opts.suffix ?? "");
  const path = join(outDir, file);
  await Deno.mkdir(outDir, { recursive: true });
  const args = ["compile", ...PERMISSIONS, ...opts.flags];
  if (opts.noCheck) args.push("--no-check");
  if (target !== hostTarget()) args.push("--target", target);
  // A bundle is compiled WITHOUT the repo's config: the config's lock and import map are what make
  // `deno compile` embed the npm snapshot, and a bundle has no specifiers left to resolve with them.
  if (!opts.input) args.push("-c", "deno.json");
  args.push("-o", path, opts.input ?? entry.source);
  const cross = target === hostTarget() ? "" : "cross ";
  console.log("  " + entry.name + " -> " + file + "  [" + cross + target + "]");
  const t0 = Date.now();
  const r = await new Deno.Command(Deno.execPath(), {
    args,
    cwd,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const ms = Date.now() - t0;
  if (!r.success) {
    const err = new TextDecoder().decode(r.stderr);
    console.error("\ndeno compile failed for " + entry.source + ":\n" + err.slice(-4000));
    Deno.exit(1);
  }
  const bytes = (await Deno.stat(path)).size;
  return { target, entry, path, file, bytes, ms };
}

// ── verification: RUN the artifact ────────────────────────────────────────────────────────────────────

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
  // MERGED over this process's environment, not a replacement: the one caller that passes anything
  // passes a PATH with no `deno` in it (`verifyReplCheck`), and HOME, TMPDIR and the rest must stay
  // exactly as a person's shell would give them.
  env?: Record<string, string>,
): Promise<{ code: number; out: string; err: string }> {
  const r = await new Deno.Command(bin, { args, cwd, env, stdout: "piped", stderr: "piped" })
    .output();
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout).trim(), err: dec.decode(r.stderr).trim() };
}

/**
 * THE VERSION AN ARTIFACT CLAIMS, which must be the version it is NAMED for.
 *
 * This is what the naming scheme rests on: an artifact called 0.1.0 that answers 0.2.0 is a release nobody
 * can describe. EVERY artifact answers `--version` now: `loom-doctor` was the one that had none (it
 * answered a question about the machine, not about a build) and it is `loom --doctor` since 2026-10-05.
 */
async function verifyVersion(b: Built, version: string): Promise<string> {
  const args = ["--version"];
  const r = await run(b.path, args);
  if (r.code !== 0) {
    throw new Error(b.file + " " + args.join(" ") + " exited " + r.code + "\n" + (r.err || r.out));
  }
  if (r.out !== version) {
    throw new Error(
      b.file + " " + args.join(" ") + " printed " + JSON.stringify(r.out) + ", not " + version,
    );
  }
  return "--version: " + r.out;
}

/** How many entries the SYSTEM library has ON DISK, by the rule the listing itself uses: a folder holding
 * any of `ENTRY_FILES`. The names are IMPORTED rather than written out here - this comment used to say
 * "the rule library.ts uses" beside its own copy of two of the three names, which is how a count and a
 * listing come to disagree about a folder. Forty lines of walk, so a partial include is caught as well as
 * a missing one. */
async function systemEntriesOnDisk(): Promise<number> {
  let n = 0;
  for await (const e of Deno.readDir(join(ROOT, LIBRARY))) {
    if (!e.isDirectory) continue;
    for (const file of ENTRY_FILES) {
      if (await Deno.stat(join(ROOT, LIBRARY, e.name, file)).then(() => true).catch(() => false)) {
        n++;
        break;
      }
    }
  }
  return n;
}

/**
 * THE SYSTEM LIBRARY INSIDE THE ARTIFACT, counted against the checkout - asked of a compiled binary AND
 * of the launcher in the tarball, because both read a library BESIDE themselves and both can be built
 * without one.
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
 * MEASURED 2026-09-30, which is why it is written this way: with the include, 12 entries against the
 * checkout 12; compiled without it, 0 (14 both ways on 2026-10-05, the day of the merge).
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
      throw new Error(label + " --doctor exited " + r.code + "\n" + (r.err || r.out).slice(0, 800));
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
        label + " carries " + n + " system library entries, and the checkout has " + want +
          " (system root " + (system ? system.dir : "(none listed)") +
          "). Everything it reads at run time has to sit beside it - in the compiled artifact by" +
          " --include, in a bundle by being tarred in (RUNTIME_FILES, packBundle).",
      );
    }
    if (!system.dir) {
      throw new Error(
        label + " --doctor listed a system root with no dir: " + JSON.stringify(system) +
          ". The path is the thing the next check runs the shipped programs from.",
      );
    }
    return {
      note: "--doctor report.json: " + n + " system entries, all of them, from " + system.dir,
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
 * list cannot do. `root` is the path the harness hands the agent (the doctor's own answer for a binary, the
 * unpacked tree for a bundle), so the layout verified is the layout a user gets.
 *
 * A separate, smaller question is asked of a compiled artifact by `loom/system_library.ts`: a binary's
 * files are inside its own embedded filesystem, so it writes the tree out and the path the agent is handed
 * is that copy. This check reads the path the binary itself names, which is how the two meet.
 */
async function verifySystemPrograms(root: string, label: string): Promise<string> {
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
      const said = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
      // An unresolved import is reported as the import error before any of the program's own code runs, so
      // it is checked for by name rather than inferred from a non-zero exit - these programs EXIT non-zero
      // on purpose (2, having printed why).
      const missing = said.match(/Module not found "[^"]+"|Cannot find module "[^"]+"/);
      if (missing) {
        throw new Error(
          label + " cannot start " + program + " from " + root + ": " + missing[0] +
            "\n  A module a shipped program imports is not in the build. It is either missing from " +
            "RUNTIME_FILES (so no door carries it) or outside the tree a compiled artifact writes out " +
            "(loom/system_library.ts).\n  " + said.trim().split("\n")[0].slice(0, 300),
        );
      }
      if (!said.includes("LOOM_BRIDGE_URL")) {
        throw new Error(
          label + " started " + program + " from " + root +
            " and it never reached its own startup\n" +
            "(exit " + r.code + "): " + JSON.stringify(said.trim().slice(0, 400)),
        );
      }
    }
  } finally {
    await Deno.remove(work, { recursive: true }).catch(() => {});
  }
  return "ran " + programs.length + " shipped program(s) from " + root + ": " + programs.join(", ");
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
 * LOOMD, BOOTED FROM THE BINARY AND ASKED FOR `/`.
 *
 * The one check that says the daemon is a server and not a file that runs: it binds a socket, it serves,
 * and it refuses an unauthenticated request with its own 401. `--version` exiting 0 would not have noticed
 * a broken route table, an unbound port or a crash on startup.
 *
 * The scope is a TEMP DIRECTORY, never the checkout: loomd writes <scope>/.loom/loomd/workspaces.json and
 * leaves a run dir under TMPDIR, and a packaging task must not write into the repo it was run in.
 */
async function verifyLoomdBoot(b: Built): Promise<string> {
  const port = freePort();
  const scope = await Deno.makeTempDir({ prefix: "loom-package-scope-" });
  const child = new Deno.Command(b.path, {
    args: [
      "--port",
      String(port),
    ],
    // THE SCOPE IS THE CWD, and the model comes out of this HOME's config file: a loomd flag list holds
    // neither. The temp dir is also what keeps the run out of the repo it was started in.
    cwd: scope,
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
      throw new Error(b.file + " never answered " + url + " within 30s (" + lastError + ")");
    }
    if (status !== 401) {
      throw new Error(
        b.file + " answered " + url + " with " + status +
          ", not the 401 it owes an unauthenticated request",
      );
    }
    return "booted on 127.0.0.1:" + port + ", GET / -> 401 (a paired device is required)";
  } finally {
    try {
      child.kill("SIGTERM");
    } catch { /* already gone */ }
    await child.status;
    await Deno.remove(scope, { recursive: true }).catch(() => {});
  }
}

/**
 * THE REPL, RUN FROM THE ARTIFACT - END TO END, through the agent's own tool path.
 *
 * loom runs its repl as a CHILD PROCESS with permissions of its own (`--allow-read=<workdir>`, ...) and
 * spawns it through `repl/deno_cli.ts` `replChildStart`: from a checkout `deno run`, and from a compiled
 * artifact - THIS one - the binary re-exec'd with `__repl-child`. Until 2026-10-21 the release spawned
 * the Deno CLI on PATH instead, because `Deno.execPath()` is the ARTIFACT, which for the 2026-09-30
 * build answered `run --quiet ... js_repl.ts` with `[loom] unknown option --quiet` AND EXITED 0: the
 * turn ended, no file was written, and the model was handed an empty tool result. This check is that
 * turn, run for real, and it FAILS the build rather than reporting a limitation.
 *
 * It is also the only check that exercises the AGENT half of a compiled artifact: a provider is wired, a
 * session is opened, the model's tool call reaches `repl_run`, and the repl's own report comes back. The
 * scripted provider is fixed turns, no network and no model.
 */
async function verifyRepl(b: Built): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix: "loom-package-repl-" });
  try {
    const script = join(dir, "script.json");
    await Deno.writeTextFile(
      script,
      JSON.stringify([
        {
          tool: "repl_run",
          args: { code: "await Deno.writeTextFile('repl-ran.txt', 'yes'); return 42" },
        },
        { final: "the repl was asked" },
      ]),
    );
    const r = await run(b.path, ["--provider", "scripted:" + script, "compute it"], dir);
    const ran = await Deno.stat(join(dir, "repl-ran.txt")).then(() => true).catch(() => false);
    if (ran) return "REPL (agent turn): ran - repl-ran.txt was written by the child process";
    // The child stderr, when the run got far enough to leave one: it names the reason exactly.
    const children = async (p: string): Promise<string[]> => {
      const names: string[] = [];
      try {
        for await (const e of Deno.readDir(p)) names.push(e.name);
      } catch { /* no session or run dir: the run died before it left one */ }
      return names;
    };
    let why = "";
    for (const sessionName of await children(join(dir, ".loom", "sessions"))) {
      const session = join(dir, ".loom", "sessions", sessionName);
      for (const runName of await children(session)) {
        const stderr = join(session, runName, "root", "repl", "default", "stderr");
        const first = (await Deno.readTextFile(stderr).catch(() => "")).trim().split("\n")[0];
        if (first) why = first;
      }
    }
    throw new Error(
      b.file + ": a whole agent turn ran and the REPL DID NOT (the turn exited " + r.code +
        " having done nothing). repl child stderr: " +
        (why || r.err.split("\n")[0] || "(nothing)") +
        "\n  A compiled loom runs its repl by re-execing ITSELF (`repl/deno_cli.ts` `replChildStart`)," +
        " and the child's bundle has to be copied out of the binary onto real disk first" +
        " (RUNTIME_FILES, repl/child_snapshot.ts). No Deno CLI is involved. See `--doctor` below," +
        " which fails on the same two things.",
    );
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/**
 * `loom --doctor` ON THE ARTIFACT - twice, and the second run is the loud half.
 *
 * RUN 1, with the machine's own PATH: the report, whose exit code is the RUNTIME row's alone. That row is
 * one exec through the same `Repl` the agent drives, which writes `.loom/doctor/repl-ran.txt`, reads it
 * back and returns the value. THE FILE IS CHECKED HERE AND NOT REPORTED BY THE CHILD, which is why the
 * evidence path is stable and inside the workdir: the exec runs with the CHILD's grants, so a child
 * reading its own write proves the child could write, and this - stat'ing it from outside - proves it
 * landed where the gate looks. An artifact must not be allowed to grade itself.
 *
 * RUN 2, with a PATH that holds nothing at all: no `deno`, and since 2026-10-21 the repl must still RUN,
 * because a compiled loom re-execs ITSELF for its child (`repl/deno_cli.ts` `replChildStart`). So this
 * run asserts the opposite of what it asserted before - exit 0, the RUNTIME row YES, the evidence file
 * written - and it is the check the shipped 2026-09-30 bug would have been caught by. A check that only
 * proved the good case would leave the silent failure exactly where it was, so the two runs are kept
 * and this one now carries the harder claim.
 *
 * WHY THIS SHAPE, chosen over the agent turn above and over a bigger `deno eval` of the internals: it is
 * ONE process, no provider, no session, no model and no network, so it is fast enough to run on every
 * artifact of every target, and it fails with a sentence rather than a transcript. The agent turn is kept
 * as well because it proves the OTHER half - that a compiled artifact can open a session and dispatch a
 * tool call at all - and the two take a few seconds together.
 */
async function verifyReplCheck(b: Built): Promise<string[]> {
  const dir = await Deno.makeTempDir({ prefix: "loom-package-runtimecheck-" });
  try {
    const ok = await run(b.path, ["--doctor"], dir);
    const file = join(dir, ".loom", "doctor", "repl-ran.txt");
    const wrote = await Deno.stat(file).then((s) => s.isFile).catch(() => false);
    if (ok.code !== 0) {
      throw new Error(
        b.file + " --doctor exited " + ok.code + ":\n  " +
          (ok.err || ok.out).trim().split("\n").join("\n  "),
      );
    }
    if (!ok.out.includes("RUNTIME") || !ok.out.includes("YES")) {
      throw new Error(
        b.file + " --doctor exited 0 without a passing RUNTIME row: " +
          JSON.stringify(ok.out.slice(0, 400)),
      );
    }
    if (!wrote) {
      throw new Error(
        b.file + " --doctor exited 0 and " + file +
          " is not there: the check passed without the evidence its own exec was told to write.",
      );
    }
    await Deno.remove(file);
    // RUN 2: THE SAME COMMAND ON A MACHINE WITH NO DENO AT ALL, and since 2026-10-21 this is the run
    // that must SUCCEED: a compiled loom re-execs itself for the repl, so an empty PATH changes
    // nothing. Until then the same run had to FAIL naming the requirement - so this assertion is the
    // card that changed that decision, and it is the one that would notice it being undone.
    const bare = await Deno.makeTempDir({ prefix: "loom-package-nodeno-" });
    try {
      const no = await run(b.path, ["--doctor"], dir, { PATH: bare });
      const said = no.out + "\n" + no.err;
      const rewrote = await Deno.stat(file).then((s) => s.isFile).catch(() => false);
      if (no.code !== 0) {
        throw new Error(
          b.file + " --doctor exited " + no.code +
            " with NO deno on PATH. A compiled loom runs its" +
            " repl by re-execing this binary, so nothing about the repl needs a Deno CLI; a release" +
            " that still fails here is the 2026-09-30 shape in a new costume. Output:\n  " +
            said.trim().split("\n").join("\n  "),
        );
      }
      if (!no.out.includes("RUNTIME") || !no.out.includes("YES")) {
        throw new Error(
          b.file + " --doctor with no deno on PATH exited 0 without a passing RUNTIME row: " +
            JSON.stringify(no.out.slice(0, 400)),
        );
      }
      if (!rewrote) {
        throw new Error(
          b.file + " --doctor with no deno on PATH did not write " + file +
            ": the RUNTIME row passed without the evidence its own exec was told to write.",
        );
      }
      // AND WHAT THE CHILD CANNOT NARROW IS SAID, on the artifact's own stderr. A re-exec'd child
      // starts with the build's `--allow-all` and a revoke cannot scope read/write/net
      // (`repl/child_host.ts`), so the sentence is the difference between a known widening and the
      // silent one this whole file exists to prevent. A build that drops it fails here.
      if (!said.includes(BAKED_GRANT_MARK)) {
        throw new Error(
          b.file + " --doctor did not say what its compiled repl child cannot narrow (" +
            BAKED_GRANT_MARK + "). stderr: " + JSON.stringify(no.err.slice(0, 600)),
        );
      }
      return [
        "--doctor: the RUNTIME row passed and wrote .loom/doctor/repl-ran.txt (exit 0)",
        "--doctor with NO deno on PATH: exit " + no.code + " and the evidence WAS written" +
        " (the child is this binary, re-exec'd)",
      ];
    } finally {
      await Deno.remove(bare, { recursive: true }).catch(() => {});
    }
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}
// ── the plan, printed ────────────────────────────────────────────────────────────────────────────────

const USAGE = [
  "usage: deno task package [options] [target...]",
  "",
  "  --out DIR          where the artifacts go (default: dist)",
  "  --target T         a deno compile target, repeatable. Default: the HOST only, and the",
  "                     word host means the triple of this machine.",
  "  --version V        build as version V instead of the one deno.json declares",
  "  --list             print what would be built, the release flags and the REJECTED knobs; build nothing",
  "  --measure          compile the variants for --measure-entry; print size and start time for each",
  "  --measure-entry E  which entry point --measure compiles (default: loom)",
  "  --no-verify        skip running the artifacts. A build nobody ran is not a release, so this is",
  "                     the unusual case; a cross-target build is skipped automatically (it cannot run here)",
  "  -h, --help         this",
  "",
  "Every run also writes one " + tarballName("<version>", "<target>") +
  " per target: the same bundles,",
  "the launcher and the pinned Deno version, in ONE file, for a user who already has Deno. The pin is",
  DENO_PIN_FILE + " at the repo root, and this task refuses to BUILD with a runtime that is not it",
  "(" + ANY_DENO_ENV + "=1 builds anyway, and says so).",
  "",
  "The version is deno.json version. Cross-targeting downloads a RUNTIME for that target into $DENO_DIR",
  "on first use, which is why it is never implied: name the target and you have opted in.",
  "",
  "Release targets: " + RELEASE_TARGETS.join(" "),
].join("\n");

// ── main ─────────────────────────────────────────────────────────────────────────────────────────────

type Options = {
  out: string;
  targets: string[];
  version?: string;
  list: boolean;
  measure: boolean;
  measureEntry: string;
  verify: boolean;
};

/**
 * THE SHIPPED BUNDLE, UNPACKED AND RUN - the acceptance this whole path exists for, done by the build.
 *
 * WHAT IT PROVES, and each one is a thing that would otherwise be found by a USER: the tarball unpacks;
 * both launchers are executable; the DENO_VERSION inside it is the tree's pin; the launcher runs the
 * bundle on the Deno it finds on PATH; `--version` is the version the file is NAMED for; `loom --doctor`
 * passes its RUNTIME row and writes the repl's evidence file (a real repl exec, one process, no model);
 * the system library the bundle sees is the checkout's own count; and with NO deno on PATH the launcher
 * refuses, ON STDERR, naming the version the bundle is pinned to - which is the one sentence a user with
 * no runtime must be handed.
 *
 * IT RUNS THE LAUNCHER, NOT `deno run <bundle>.js`, and that is the point: the launcher is the thing that
 * resolves the program from its own name and the bundle root from its own path, and it is the thing that
 * decides which runtime is allowed. A check that ran the bundle directly would prove nothing about either.
 *
 * THE PATH HANDED IN IS THIS MACHINE'S, with the directory of the Deno running this build in FRONT of it,
 * so the check does not depend on where a developer's `deno` happens to be installed while still going
 * through the real PATH lookup a user's shell would.
 */
async function verifyTarball(p: Packed, version: string, pin: string): Promise<string[]> {
  const dir = await Deno.makeTempDir({ prefix: "loom-package-tarball-" });
  const work = await Deno.makeTempDir({ prefix: "loom-package-tarball-work-" });
  const path = dirname(Deno.execPath()) + ":" + (Deno.env.get("PATH") ?? "");
  try {
    const unpack = await run("tar", ["-xzf", p.path, "-C", dir]);
    if (unpack.code !== 0) {
      throw new Error(p.file + " did not unpack: " + (unpack.err || unpack.out));
    }
    const root = join(dir, tarballRoot(version, p.target));
    for (const name of LAUNCHER_NAMES) {
      const bin = join(root, BIN_DIR, name);
      const stat = await Deno.stat(bin).catch(() => null);
      if (!stat?.isFile) {
        throw new Error(
          p.file + " has no " + BIN_DIR + "/" + name + " after unpacking: a bundle whose" +
            " launcher is not in it is a directory nobody can run.",
        );
      }
      if ((stat.mode ?? 0) & 0o111) continue;
      throw new Error(
        bin + " is not executable in " + p.file + ": the launcher is the only way in.",
      );
    }
    const shippedPin = await Deno.readTextFile(join(root, DENO_PIN_FILE)).catch(() => "");
    if (parseDenoPin(shippedPin, p.file + " -> " + DENO_PIN_FILE) !== pin) {
      throw new Error(
        p.file + " carries " + DENO_PIN_FILE + " " + JSON.stringify(shippedPin.trim()) +
          " and this tree is pinned to " + pin +
          ": the number a bundle refuses on is not the number" +
          " this release was built with.",
      );
    }

    const bin = join(root, BIN_DIR, "loom");
    const notes: string[] = [];

    // 1. the version, through the launcher, on the pinned runtime.
    const v = await run(bin, ["--version"], work, { PATH: path });
    if (v.code !== 0 || v.out !== version) {
      throw new Error(
        bin + " --version exited " + v.code + " and printed " + JSON.stringify(v.out) + ", not " +
          JSON.stringify(version) + "\n" + (v.err || v.out),
      );
    }
    notes.push("unpacked, bin/loom --version: " + v.out);

    // 2. the library it reads, and a repl that really runs: --doctor's RUNTIME row is one exec through
    // the same Repl the agent drives, and it leaves the evidence file for THIS process to check.
    const lib = await verifyLibrary(bin, p.file, { PATH: path });
    notes.push(lib.note);
    // AND THE PROGRAMS, which is the check a bundle door needed and never had: `RUNTIME_FILES` is the
    // stage's own list, so a file it forgot is simply absent here, and reading the list back cannot see it.
    notes.push(await verifySystemPrograms(lib.root, p.file));
    const doctor = await run(bin, ["--doctor"], work, { PATH: path });
    const ran = join(work, ".loom", "doctor", "repl-ran.txt");
    if (doctor.code !== 0 || !doctor.out.includes("RUNTIME") || !doctor.out.includes("YES")) {
      throw new Error(
        p.file + " --doctor exited " + doctor.code + " without a passing RUNTIME row: " +
          JSON.stringify((doctor.err || doctor.out).slice(0, 600)),
      );
    }
    if (!await Deno.stat(ran).then((s) => s.isFile).catch(() => false)) {
      throw new Error(
        p.file + " --doctor exited 0 and left no " + ran + ": a bundle whose repl does nothing is" +
          " worse than one that fails, because nothing says so.",
      );
    }
    await Deno.remove(ran);
    notes.push(
      "--doctor: RUNTIME row passed and wrote .loom/doctor/repl-ran.txt (a real repl exec)",
    );

    // 3. the refusal a user with no runtime must read: no deno on PATH, and the launcher says so.
    const no = await run(bin, ["--version"], work, { PATH: await pathWithoutDeno() });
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
        bin + " refused without naming the Deno version it needs (" + pin + "): " +
          JSON.stringify(said.slice(0, 300)),
      );
    }
    notes.push(
      "with no deno on PATH: exit " + no.code + ", " + JSON.stringify(said.split("\n")[0]),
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
    targets: [],
    list: false,
    measure: false,
    measureEntry: "loom",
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
    else if (arg === "--target") opts.targets.push(value());
    else if (arg === "--version") opts.version = value();
    else if (arg === "--list") opts.list = true;
    else if (arg === "--measure") opts.measure = true;
    else if (arg === "--measure-entry") opts.measureEntry = value();
    else if (arg === "--no-verify") opts.verify = false;
    else if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      Deno.exit(0);
    } else if (arg.startsWith("-")) {
      console.error("package: unknown option " + arg + "\n\n" + USAGE);
      Deno.exit(2);
    } else opts.targets.push(arg);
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

/**
 * THE VARIANT TABLE. Every knob compiled, sized and STARTED, because a smaller binary that takes four
 * times as long to answer is not a smaller binary - it is a different trade, and the table is where you
 * see which one you are making. Three runs, the fastest kept: a first run pays for the page cache.
 */
async function measure(opts: Options, version: string): Promise<void> {
  const entry = ENTRIES.find((e) => e.name === opts.measureEntry);
  if (!entry) {
    console.error("package: no entry point called " + opts.measureEntry);
    Deno.exit(2);
  }
  console.log(
    "measuring " + entry.source + " on " + hostTarget() + ", deno " + Deno.version.deno +
      ". The sources row type-checks (deno default), the bundle rows do not (nothing to check).",
  );
  const rows: { name: string; bytes: number; ms: number; startMs: number; note: string }[] = [];
  const out = resolve(ROOT, opts.out);
  const staged = await stageBundles(out);
  for (const variant of VARIANTS) {
    const built = await compile(entry, hostTarget(), {
      out: join(out, "measure"),
      version,
      flags: [...(variant.bundled ? RELEASE_FLAGS : []), ...variant.flags],
      // A name of its own, so a variant can never be mistaken for the release artifact.
      suffix: "-" + variant.name.replace(/[^A-Za-z0-9.+-]/g, ""),
      ...(variant.bundled ? { cwd: staged.dir, input: entry.name + ".js", noCheck: true } : {}),
    });
    const startArgs = ["--version"];
    let startMs = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      await run(built.path, startArgs);
      startMs = Math.min(startMs, performance.now() - t0);
    }
    rows.push({
      name: variant.name,
      bytes: built.bytes,
      ms: built.ms,
      startMs,
      note: variant.note,
    });
    // Each artifact is 80-140 MiB and only its size and start were wanted.
    await Deno.remove(built.path);
  }
  const base = rows[0];
  console.log("");
  console.log(
    "  " + "variant".padEnd(44) + "MiB".padStart(7) + "bytes".padStart(12) +
      "vs base".padStart(10) +
      "build s".padStart(9) + "start ms".padStart(10) + "  note",
  );
  for (const r of rows) {
    const delta = (((r.bytes - base.bytes) / base.bytes) * 100).toFixed(1) + "%";
    console.log(
      "  " + r.name.padEnd(44) + mib(r.bytes).padStart(7) + String(r.bytes).padStart(12) +
        delta.padStart(10) + (r.ms / 1000).toFixed(1).padStart(9) +
        r.startMs.toFixed(0).padStart(10) +
        "  " + r.note,
    );
  }
  console.log(
    "\nstart ms is the FASTEST of three runs of that artifact on this machine, and build s is one compile.",
  );
}

async function main(): Promise<number> {
  const opts = parseArgv(Deno.args);
  const config = JSON.parse(await Deno.readTextFile(join(ROOT, "deno.json"))) as {
    version?: unknown;
    tasks?: Record<string, string>;
  };
  if (opts.version !== undefined && !SEMVER.test(opts.version)) {
    console.error("package: --version " + opts.version + " is not a semver version");
    return 2;
  }
  const version = opts.version ?? versionFrom(config);
  checkEntryPoints(installedEntryPoints(config.tasks?.install ?? ""));

  // THE PIN, BEFORE ANY WORK IS DONE. A compiled binary embeds the runtime that built it and a bundle is
  // refused by its launcher on anything but the pin, so a build on a different Deno is a release that is
  // not the release - refused, rather than discovered by a user.
  // The --list and --measure paths are exempt because they ship nothing: one is a printout, the other is a
  // measurement OF the runtime you are on. The escape hatch exists because a throwaway build for a test
  // is a real thing to want; it says so in the log, and the tarball is then NOT run (nothing here can).
  const pin = denoPin();
  const anyDeno = Deno.env.get(ANY_DENO_ENV) === "1";
  if (!opts.list && !opts.measure) {
    const refusal = denoVersionRefusal(Deno.version.deno, pin);
    if (refusal !== null) {
      if (!anyDeno) {
        console.error(refusal);
        return 2;
      }
      console.log(refusal.split("\n")[0]);
      console.log("  ...building anyway, because " + ANY_DENO_ENV + "=1 is set.\n");
    }
  }

  const targets = opts.targets.length
    ? opts.targets.map((t) => (t === "host" ? hostTarget() : t))
    : [hostTarget()];
  for (const t of targets) {
    if (!TARGETS.includes(t)) {
      console.error(
        "package: " + t + " is not a target deno compile accepts.\n  " + TARGETS.join("\n  "),
      );
      return 2;
    }
  }

  if (opts.list) {
    console.log("package: version " + version + " (deno.json), deno " + Deno.version.deno);
    console.log("  out:      " + opts.out);
    console.log("  targets:  " + targets.join(" "));
    console.log("  perms:    " + PERMISSIONS.join(" "));
    console.log("  flags:    " + RELEASE_FLAGS.join(" "));
    console.log(
      "  pin:      " + pin + " (" + DENO_PIN_FILE + ", the runtime this is built and run with)",
    );
    console.log(
      "  stage:    " + join(opts.out, STAGE_DIR) + "  (bundled, then compiled and tarred from)",
    );
    console.log(
      "  bundle:   deno bundle " + BUNDLE_FLAGS.join(" ") + " (+ " + DEVTOOLS_EXTERNAL.join(" ") +
        ")",
    );
    for (const e of ENTRIES) {
      console.log("  artifact: " + artifactName(e.name, version, targets[0]) + "  <- " + e.source);
    }
    for (const t of targets) {
      console.log(
        "  bundle:   " + tarballName(version, t) + "  <- " + STAGE_DIR + "/ (both bundles, the" +
          " launchers, " + DENO_PIN_FILE + " and " + RUNTIME_FILES.length + " runtime path(s))",
      );
    }
    console.log(
      "  verify:   " +
        (opts.verify
          ? "run every host artifact (--version, loomd booted and asked for /, the system library" +
            " read), and the bundle tarball unpacked and run through its own launcher"
          : "SKIPPED (--no-verify)"),
    );
    console.log("\nREJECTED, and why each one is not here:");
    for (const r of REJECTED) console.log("  " + r.flag + "\n    " + r.why);
    return 0;
  }

  if (opts.measure) {
    await measure(opts, version);
    return 0;
  }

  const out = resolve(ROOT, opts.out);
  console.log(
    "packaging loom " + version + " for " + targets.join(", ") + " into " + opts.out + "\n",
  );
  const crossing = targets.filter((t) => t !== hostTarget());
  if (crossing.length) {
    console.log(
      "  CROSS-COMPILING to " + crossing.join(", ") +
        ": deno compile downloads and caches a RUNTIME for a",
      "  target that is not this machine on first use (tens of MB under $DENO_DIR), and the result cannot be",
      "  RUN here, so it is built and hashed but NOT verified. Naming the target is the opt-in; a bare",
      "  deno task package never does this.\n",
    );
  }

  // THE STAGE, BUNDLED BEFORE ANYTHING IS COMPILED (see `stageBundles`), and compiled FROM.
  const staged = await stageBundles(out);
  for (const [file, bytes] of Object.entries(staged.bundles)) {
    console.log("  bundle:   " + file.padEnd(24) + mib(bytes).padStart(6) + " MiB");
  }
  console.log(
    "  stage:    " + opts.out + "/" + STAGE_DIR + "  " + RUNTIME_FILES.length +
      " runtime path(s) beside the bundles, " + staged.ms.toFixed(0) + " ms",
  );

  const built: Built[] = [];
  for (const target of targets) {
    for (const entry of ENTRIES) {
      built.push(
        await compile(entry, target, {
          out,
          version,
          flags: RELEASE_FLAGS,
          cwd: staged.dir,
          input: entry.name + ".js",
          noCheck: true,
        }),
      );
    }
  }

  // THE SHIPPED BUNDLES, one .tar.gz per target, all of them from the ONE stage: the compiled artifacts,
  // the tarballs and dist/bundle hold the same bundles, so a file missing from RUNTIME_FILES is missing
  // from every door at once and cannot be fixed in one and forgotten in another.
  const packed: Packed[] = [];
  for (const target of targets) {
    packed.push(await packBundle({ staged, out, version, target }));
  }
  for (const p of packed) {
    console.log(
      "  tarball:  " + p.file + "  " + mib(p.bytes).padStart(6) + " MiB  " + p.bytes +
        " bytes  <- " + mib(p.unpacked).padStart(6) + " MiB / " + p.unpacked + " bytes unpacked (" +
        (p.unpacked / p.bytes).toFixed(1) + "x), " + (p.ms / 1000).toFixed(1) + " s",
    );
  }

  // SHA256SUMS over everything built in this run - the compiled artifacts AND the bundle tarballs.
  // install.sh picks one of the two doors by flavor and verifies what it downloaded against its OWN line
  // here, and the tarball is the file that carries every byte a bundle user gets. Written BEFORE
  // verification, so the checksum exists even when a verification fails, which is exactly when it is
  // wanted.
  const products = [
    ...built.map((b) => ({ file: b.file, path: b.path, bytes: b.bytes, kind: "artifact" })),
    ...packed.map((p) => ({ file: p.file, path: p.path, bytes: p.bytes, kind: "tarball" })),
  ];
  products.sort((a, c) => a.file.localeCompare(c.file));
  const lines: string[] = [];
  const digests = new Map<string, string>();
  for (const p of products) {
    const hex = await sha256Hex(await Deno.readFile(p.path));
    digests.set(p.file, hex);
    lines.push(sha256Line(hex, p.file));
  }
  const sums = join(out, "SHA256SUMS");
  await Deno.writeTextFile(sums, lines.join("\n") + "\n");

  // The size table, which is the other half of what we shipped: bytes, MiB, and the digest it will be
  // checked against by whoever downloads it.
  console.log("");
  console.log(
    "  " + "artifact".padEnd(48) + "MiB".padStart(7) + "bytes".padStart(12) + "  sha256",
  );
  for (const p of products) {
    console.log(
      "  " + p.file.padEnd(48) + mib(p.bytes).padStart(7) + String(p.bytes).padStart(12) + "  " +
        (digests.get(p.file) ?? "").slice(0, 16) +
        (p.kind === "tarball" ? "  (tar.gz, the bytes downloaded)" : ""),
    );
  }
  console.log("  " + sums.replace(ROOT + "/", "") + ", " + lines.length + " line(s)");

  if (!opts.verify) {
    console.log("\nverified: NO (--no-verify). An artifact nobody ran is not a release.");
    return 0;
  }
  console.log("\nverifying by RUNNING what was built:");
  let ran = 0;
  try {
    for (const b of built) {
      if (b.target !== hostTarget()) {
        console.log(
          "  " + b.file + "  SKIPPED: a " + b.target + " binary cannot run on " + hostTarget() +
            ".",
        );
        continue;
      }
      ran++;
      const notes = [await verifyVersion(b, version)];
      if (b.entry.name === "loomd") notes.push(await verifyLoomdBoot(b));
      // ONLY `loom` CAN BE ASKED WHAT LIBRARY IT CARRIES, and every artifact carries the same include.
      // The question was `loom-doctor --library --json` while the doctor was an artifact of its own; the
      // same facts are the report.json `loom --doctor` writes now (2026-10-05).
      if (b.entry.name === "loom") {
        const lib = await verifyLibrary(b.path, b.file);
        notes.push(lib.note);
        // THE PROGRAMS, from the path this artifact itself hands an agent - which for a compiled loom is
        // the tree it wrote out, and not the embed it was built from.
        notes.push(await verifySystemPrograms(lib.root, b.file));
      }
      // The REPL, twice over, and only on `loom`: all three share the spawn path, so a third run of
      // the same thing on another artifact would prove nothing. BOTH now FAIL the build rather than
      // being reported as a limitation - a compiled loom whose repl does not run is not a release, and
      // saying so while exiting 0 is how the 2026-09-30 artifact shipped.
      if (b.entry.name === "loom") {
        notes.push(await verifyRepl(b));
        notes.push(...await verifyReplCheck(b));
      }
      for (const note of notes) console.log("  " + b.file + "  " + note);
    }
    // THE BUNDLE TARBALL, TOO, AND IT IS THE ONE THAT RUNS EVEN FOR A CROSS TARGET: nothing inside it is a
    // binary for a platform (two JavaScript files and one sh script), so the only reason to run one of
    // them is that a second run of the same payload proves nothing - and the reason to run the FIRST is
    // that everything a bundle user will get is in it.
    const toRun = packed.find((p) => p.target === hostTarget()) ?? packed[0];
    for (const p of packed) {
      if (anyDeno) {
        console.log(
          "  " + p.file + "  NOT RUN: this machine's Deno is " + Deno.version.deno +
            " and the launcher refuses anything but the pin (" + pin +
            "). The tarball is built and" +
            " hashed, and nobody has run it.",
        );
        continue;
      }
      if (p !== toRun) {
        console.log(
          "  " + p.file +
            "  NOT RUN AGAIN: the same stage tarred under a different top directory," +
            " so the payload is byte-for-byte the one just run.",
        );
        continue;
      }
      ran++;
      for (const note of await verifyTarball(p, version, pin)) {
        console.log("  " + p.file + "  " + note);
      }
    }
  } catch (e) {
    console.error(
      "\npackage: VERIFICATION FAILED\n  " + (e instanceof Error ? e.message : String(e)),
    );
    return 1;
  }
  if (ran === 0) {
    console.log(
      "\npackaged: " + built.length + " artifact(s) and " + packed.length +
        " bundle tarball(s), NONE of them run here, so none verified.",
    );
    return 0;
  }
  console.log(
    "\npackaged and verified: " + built.length + " artifact(s) and " + packed.length +
      " bundle tarball(s), " + targets.join(", ") +
      " - including a real repl exec from the CLI, a loomd boot, the system library read out of each," +
      " and the bundle unpacked and run through its own launcher.",
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
