#!/usr/bin/env -S deno run -A
/**
 * THE RELEASE BUILDER - `deno task package`.
 *
 * WHAT IT IS FOR. `deno task install` writes two ~165-byte sh launchers into ~/.deno/bin, each of which
 * runs `deno run --allow-all --config ... <checkout>/main.ts`: that needs the DENO RUNTIME and THIS
 * CHECKOUT on disk, forever. This task turns the same two entry points into standalone executables, so an
 * artifact needs neither. The launcher path stays, for development: `deno task package` is what a release ships
 * and why.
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
 *     SHA256SUMS                        one sha256 per artifact, in the format `shasum -a 256 -c` reads
 *     bundle/                           the stage the artifacts were compiled from (not shipped)
 *
 * THE VERSION comes from deno.json "version", the ONE place that declares it. loom/version.ts imports
 * that same file, so what `--version` prints and what an artifact is NAMED cannot disagree, in the
 * checkout or inside a compiled binary.
 *
 * VERIFICATION IS PART OF THE BUILD. Every host artifact is RUN before this exits 0: `--version` for
 * both, a real boot of loomd on a free port asked for `/` (which must answer its 401), and a read of the
 * SHIPPED LIBRARY out of the binary (its own `.loom/doctor/report.json`, written by `loom --doctor`).
 * The CLI gets TWO MORE, both of which FAIL the build rather than being reported as a caveat: a whole
 * agent turn whose tool call is a repl exec, and `loom --doctor` twice - once on this machine and once
 * with a PATH that holds no `deno`, where it must exit NONZERO naming the requirement. A binary that
 * answers `--version` and cannot run a repl is not a release, and it is silent. A packaging task that
 * produces a binary nobody ran is not done either, so `--no-verify` is the unusual case.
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

/** The shipped library, which is why it is one of the files a bundle carries beside it. */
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
 * from two sides: the shipped library (`loom/library.ts`), the compactor's instruction
 * (`loom/worker/compactor.ts`) and the repl child (`loom/repl/repl.ts`). loomd's pages are NOT read at run
 * time: their markup, script and style are in `loomd/page_assets.json`, which the bundle holds as a module. A file missing here is not an error at build time and not at
 * `--version`: it is the first turn that needs it, which is why `verifyLibrary`, `verifyRepl` and
 * `verifyReplCheck` run the artifact. `relay/peer_page.ts` reads one more file through the root and is
 * reached from neither entry point, so it is not carried.
 *
 * The design READMEs under `loom/` are not here and not copied: the stage holds exactly these paths, so
 * their absence is true by construction rather than by an exclusion list that has to keep up with the tree.
 */
export const RUNTIME_FILES: readonly string[] = [
  LIBRARY,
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
 * child's bundle and `RUNTIME_FILES`, at the same paths they have in the checkout. Built once per run
 * and compiled for every target: a bundle does not depend on the target. The directory is emptied first
 * so a file from an earlier build cannot be embedded by accident.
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
  return { dir, bundles, ms: performance.now() - t0 };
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

/** How many entries the SHIPPED library has ON DISK, by the rule library.ts uses: a folder holding a
 * SKILL.md or a MEMORY.md. Forty lines of walk, so a partial include is caught as well as a missing one. */
async function shippedEntriesOnDisk(): Promise<number> {
  let n = 0;
  for await (const e of Deno.readDir(join(ROOT, LIBRARY))) {
    if (!e.isDirectory) continue;
    for (const file of ["SKILL.md", "MEMORY.md"]) {
      if (await Deno.stat(join(ROOT, LIBRARY, e.name, file)).then(() => true).catch(() => false)) {
        n++;
        break;
      }
    }
  }
  return n;
}

/**
 * THE SHIPPED LIBRARY INSIDE THE BINARY, counted against the checkout.
 *
 * THE FACTS COME OUT OF THE FILE THE DOCTOR WRITES, not out of its stdout (2026-10-05): every run of
 * `loom --doctor` leaves `<workdir>/.loom/doctor/report.json` - the roots, and the entries in each - and
 * this check reads that. There is ONE artifact to ask, rather than a special case for a doctor binary.
 * It runs in an EMPTY temp workdir, so the only root whose count is compared
 * is the SHIPPED one, against the same tree on disk. The other two roots are the user library and
 * `<cwd>/.loom/library`, and a number from either must not be able to keep the count above zero: the
 * derived shipped root is LISTED whether or not it exists (it is built from the module URL), so without
 * that a binary with NO library at all would pass.
 *
 * MEASURED 2026-09-30, which is why it is written this way: with the include, 12 entries against the
 * checkout 12; compiled without it, 0 (14 both ways on 2026-10-05, the day of the merge).
 */
async function verifyLibrary(b: Built): Promise<string> {
  const empty = await Deno.makeTempDir({ prefix: "loom-package-roots-" });
  try {
    const r = await run(b.path, ["--doctor"], empty);
    if (r.code !== 0) {
      throw new Error(b.file + " --doctor exited " + r.code + "\n" + r.err.slice(0, 800));
    }
    const file = join(empty, ".loom", "doctor", "report.json");
    const raw = await Deno.readTextFile(file).catch((e) => {
      throw new Error(
        b.file + " --doctor exited 0 and left no " + file + " (" + e.message +
          "): the machine-readable report is the thing this check reads.",
      );
    });
    const report = JSON.parse(raw) as {
      roots?: { kind?: string; dir?: string; entries?: number }[];
    };
    const shipped = (report.roots ?? []).find((root) => root.kind === "shipped");
    const n = shipped?.entries ?? 0;
    const want = await shippedEntriesOnDisk();
    if (!shipped || n !== want) {
      throw new Error(
        b.file + " carries " + n + " shipped library entries, and the checkout has " + want +
          " (shipped root " + (shipped ? shipped.dir : "(none listed)") +
          "). Was it compiled without --include loom/library? See RUNTIME_FILES.",
      );
    }
    return "--doctor report.json: " + n + " shipped entries, all of them, from " + shipped.dir;
  } finally {
    await Deno.remove(empty, { recursive: true }).catch(() => {});
  }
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
 * spawns it with the interpreter `repl/deno_cli.ts` decides on. In a compiled artifact that is the Deno CLI
 * on PATH, because `Deno.execPath()` is the ARTIFACT - which for the 2026-09-30 release answered
 * `run --quiet ... js_repl.ts` with `[loom] unknown option --quiet` AND EXITED 0. The turn ended, no file
 * was written, and the model was handed an empty tool result: a shipped loom that looks alive and is
 * useless. This check is that turn, run for real, and it now FAILS the build rather than reporting a
 * limitation. Measured 2026-09-30, both ways, before the fix.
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
        "\n  A compiled loom runs its repl as a `deno run` child, so it needs the Deno CLI on PATH," +
        " and the child's bundle has to be copied out of the binary first (RUNTIME_FILES," +
        " repl/child_snapshot.ts). See `--doctor` below, which fails on the same two things.",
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
 * RUN 2, with a PATH that holds nothing at all: no `deno`, so the repl cannot start. This is the run that
 * would have caught the shipped bug on its own - the requirement must be named on the artifact's own
 * stderr and the exit code must be nonzero. A check that only proved the good case would leave the silent
 * failure exactly where it was.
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
    // RUN 2: the same command, on a PATH that holds nothing. Nothing here needs another tool, so an
    // empty directory is a complete stand-in for a machine without a Deno install.
    const bare = await Deno.makeTempDir({ prefix: "loom-package-nodeno-" });
    try {
      const no = await run(b.path, ["--doctor"], dir, { PATH: bare });
      const said = no.out + "\n" + no.err;
      const rewrote = await Deno.stat(file).then(() => true).catch(() => false);
      if (no.code === 0) {
        throw new Error(
          b.file +
            " --doctor exited 0 with NO deno on PATH. A release artifact that reports a" +
            " working repl it does not have is the failure this whole check exists for. Output: " +
            JSON.stringify(said.trim()),
        );
      }
      if (!said.includes("Deno CLI on PATH")) {
        throw new Error(
          b.file + " --doctor failed without naming the requirement (exit " + no.code +
            "):\n  " + said.trim().split("\n").join("\n  "),
        );
      }
      if (rewrote) {
        throw new Error(
          b.file + " --doctor with no deno on PATH WROTE " + file +
            ": it did something after all.",
        );
      }
      return [
        "--doctor: the RUNTIME row passed and wrote .loom/doctor/repl-ran.txt (exit 0)",
        "--doctor with no deno on PATH: exit " + no.code + ", " +
        JSON.stringify(said.trim().split("\n")[0]),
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
    console.log("  stage:    " + join(opts.out, STAGE_DIR) + "  (bundled, then compiled from)");
    console.log(
      "  bundle:   deno bundle " + BUNDLE_FLAGS.join(" ") + " (+ " + DEVTOOLS_EXTERNAL.join(" ") +
        ")",
    );
    for (const e of ENTRIES) {
      console.log("  artifact: " + artifactName(e.name, version, targets[0]) + "  <- " + e.source);
    }
    console.log(
      "  verify:   " +
        (opts.verify
          ? "run every host artifact: --version, loomd booted and asked for /, the shipped library read"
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

  // SHA256SUMS over everything built in this run. Written BEFORE verification, so the checksum exists even
  // when a verification fails, which is exactly when it is wanted.
  const lines: string[] = [];
  const digests = new Map<string, string>();
  built.sort((a, c) => a.file.localeCompare(c.file));
  for (const b of built) {
    const hex = await sha256Hex(await Deno.readFile(b.path));
    digests.set(b.file, hex);
    lines.push(sha256Line(hex, b.file));
  }
  const sums = join(out, "SHA256SUMS");
  await Deno.writeTextFile(sums, lines.join("\n") + "\n");

  // The size table, which is the other half of what we shipped: bytes, MiB, and the digest it will be
  // checked against by whoever downloads it.
  console.log("");
  console.log(
    "  " + "artifact".padEnd(48) + "MiB".padStart(7) + "bytes".padStart(12) + "  sha256",
  );
  for (const b of built) {
    console.log(
      "  " + b.file.padEnd(48) + mib(b.bytes).padStart(7) + String(b.bytes).padStart(12) + "  " +
        (digests.get(b.file) ?? "").slice(0, 16),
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
      if (b.entry.name === "loom") notes.push(await verifyLibrary(b));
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
  } catch (e) {
    console.error(
      "\npackage: VERIFICATION FAILED\n  " + (e instanceof Error ? e.message : String(e)),
    );
    return 1;
  }
  if (ran === 0) {
    console.log(
      "\npackaged: " + built.length + " artifact(s), NONE of them run here, so none verified.",
    );
    return 0;
  }
  console.log(
    "\npackaged and verified: " + built.length + " artifact(s), " + targets.join(", ") +
      " - including a real repl exec from the CLI, and a refusal worth reading when it cannot.",
  );
  return 0;
}

if (import.meta.main) {
  Deno.exit(await main());
}
