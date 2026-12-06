#!/usr/bin/env -S deno run -A
/**
 * THE SYSTEM LIBRARY'S ONE SOURCE, AND THE COPY A BUILD EMBEDS.
 *
 * WHAT WAS WRONG (owner's decision, 2026-11-11). `loom/library/` in this repo was a SECOND copy of the
 * entries. The public repo `loombot-ai/library` holds the same tree under `loom/<entry>/` and is what people
 * actually read, but it was pushed BY HAND, so the two could drift with nothing to detect it. Measured
 * 2026-11-11, at the commit this file pins: the two copies already differed in NINE places - eight built
 * pages (each app's `src/app.js` and the `assets/app.js` built from it) and `mcp/deno.lock`, which this
 * repo has and the published tree does not. No gate could see it, because neither copy was checked against
 * the other and nothing said which one was the source.
 *
 * THE DIVISION OF WORK, and it is what "one source" means here:
 *
 *   the ENTRIES (16 folders: prose, the thing an agent reads)  <- `loombot-ai/library`, at the commit in
 *                                                                 `library.pin.json`
 *   what loom has to RUN (the folders that carry a `*_mcp.ts`, the two browser drivers, `example.ts`,
 *   `payload.ts`, and `reading-a-pdf`'s vendored engine) and the root's own `README.md` / `AGENT.md` /
 *   `build_step.ts`. The counts are NOT written here: `library.pin.json` is the list, and a number in
 *   prose went stale every time an entry was added (it said 7 kept folders while the pin held 8).
 *                                                              <- this repo, shipped as source
 *
 * `library.pin.json` names BOTH sets and says why each kept folder is kept. That is not bookkeeping: the
 * fetch learns the pin's whole depth-1 folder list, and `--check` refuses a folder in neither set, so an
 * entry added to the public repo cannot be silently dropped from the next bundle by a manifest nobody
 * updated.
 *
 * THE FOUR STEPS, and each is a separate door on purpose:
 *
 *   FETCH   `syncCache` clones the pin into the cache ONCE (`git fetch --depth 1 <commit>`, then
 *           `git archive`), and writes the entry folders plus a manifest of every file's sha256.
 *           THE CACHE IS THE OFFLINE COPY: `~/.cache/loom/library/<commit>/` (or `LOOM_LIBRARY_CACHE`),
 *           which is what a build reads when it has no network, and what survives `git clean` and a
 *           second worktree of this repo.
 *   EMBED   `materialise` writes those entry folders into `loom/library/` so a checkout, `deno install`
 *           and the shipped bundle all read the tree at the ONE path `loom/library.ts` (`BUILTIN_DIR`)
 *           names, and a developer running from source sees the same 23 entries a user does.
 *   STAGE   `stagePinnedLibrary` (called by `tools/package.ts` `stageBundles`) copies the entries into the
 *           build's stage FROM THE CACHE, never from the checkout, and writes `loom/library/PIN.json`
 *           inside the tarball: the repo, the commit, every file's sha256 and one digest over them.
 *   VERIFY  `verifyPinnedTree` recomputes that digest wherever a library root lies - the stage, the
 *           unpacked tarball - so a bundle cannot carry a tree that disagrees with the pin it claims.
 *
 * WHAT AN EDITOR OF AN ENTRY DOES NOW: edits it in `loombot-ai/library` (a checkout of it), pushes THAT
 * repo, bumps `commit` in `library.pin.json` here, publishes that tree with `deno task library:publish`
 * (tools/library_publish.ts - the hand push this file's header calls a drift hazard, now one command with a
 * dry run), then `deno task library:sync` and rebuild. Nobody is
 * locked out: an entry can still be tried locally, unwritten and unpublished, by putting it in the
 * personal root (`~/.loom/library`) which every run reads. `loom/library/AGENT.md` says all of this where
 * someone changing the tree will look.
 *
 * A LOCAL EDIT OF THE EMBEDDED COPY IS REFUSED, not silently overwritten: `materialise` records the digest
 * it wrote, and a file that differs from BOTH that record and the pin is an edit to an ignored copy that
 * the next sync would destroy, so it stops and says which files. `--force` is the way past it.
 *
 * USAGE
 *     deno run -A tools/library_pin.ts --check          pin, cache and the copy on disk agree (the gate)
 *     deno run -A tools/library_pin.ts --sync           fetch if needed, then write loom/library/
 *     deno run -A tools/library_pin.ts --sync --force   ... even over a local edit
 *     deno run -A tools/library_pin.ts                  what it found, changing nothing
 */
import { copy } from "@std/fs";
import { dirname, fromFileUrl, join } from "@std/path";
import { ENTRY_FILES } from "../loom/entry_files.ts";

/** The repo root, from the URL of this file: the tool works from any cwd. */
const ROOT = fromFileUrl(new URL("../", import.meta.url)).replace(/\/$/, "");

/** The pin: one file, at the root, because a bump is a one-line diff a reviewer can read. */
export const PIN_FILE = "library.pin.json";
/** The build cache. `LOOM_LIBRARY_CACHE` moves it - a rig, or a machine with a shared build volume. */
export const CACHE_ENV = "LOOM_LIBRARY_CACHE";
/** The path `loom/library.ts` reads, relative to the repo root (`RUNTIME_FILES` `LIBRARY`). */
export const LIBRARY = "loom/library";
/** The record a shipped bundle carries about its own library: inside the tarball, invisible to readers. */
export const PIN_OUT = LIBRARY + "/PIN.json";
/** The two names an entry may use: ONE declaration, at `loom/entry_files.ts` (the list audit's reason). */

/** A kept folder and the one-line reason it is not an entry in the published repo. */
export interface Kept {
  readonly name: string;
  readonly why: string;
}

/** `library.pin.json`, read and validated. */
export interface Pin {
  readonly repo: string;
  readonly commit: string;
  /** The folders whose ONE source is the public repo (the entries). */
  readonly entries: readonly string[];
  /** The folders that stay here because loom RUNS them. */
  readonly kept: readonly Kept[];
}

/** One file's bytes, as a digest: the unit everything here compares. */
export interface FileDigest {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** What a fetch wrote: the pin's whole folder list, every entry file, and one digest over them. */
export interface Manifest {
  readonly repo: string;
  readonly commit: string;
  /** Every depth-1 directory in the pin's `loom/`, so a new entry cannot go unclassified. */
  readonly folders: readonly string[];
  readonly files: readonly FileDigest[];
  readonly digest: string;
}

/** Where messages go, so a test can capture one. */
export type Log = (line: string) => void;

const COMMIT = /^[0-9a-f]{40}$/;
const FOLDER = /^[a-z0-9][a-z0-9-]*$/;

/**
 * READ THE PIN, and refuse anything that would make it ambiguous: a short commit (a branch name would
 * re-point), a folder listed twice, a folder in both sets, a kept folder with no reason.
 */
export async function readPin(root = ROOT): Promise<Pin> {
  const path = join(root, PIN_FILE);
  let raw: unknown;
  try {
    raw = JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    throw new Error(
      "no readable pin at " + path + " (" + (e as Error).message +
        "). The system library's entries come " +
        "from a pinned commit of the public repo, and without the pin a build has no library to embed.",
    );
  }
  const o = raw as { repo?: unknown; commit?: unknown; entries?: unknown; kept?: unknown };
  if (typeof o.repo !== "string" || !/^https:\/\//.test(o.repo)) {
    throw new Error(PIN_FILE + ": `repo` must be an https:// URL, got " + JSON.stringify(o.repo));
  }
  if (typeof o.commit !== "string" || !COMMIT.test(o.commit)) {
    throw new Error(
      PIN_FILE + ": `commit` must be a full 40-hex sha, got " + JSON.stringify(o.commit) +
        ". A branch or a short sha would re-point the library without a diff anyone reviews.",
    );
  }
  const entries = o.entries;
  if (
    !Array.isArray(entries) || entries.length === 0 || entries.some((n) => typeof n !== "string")
  ) {
    throw new Error(PIN_FILE + ": `entries` must be a non-empty array of folder names");
  }
  for (const name of entries) {
    if (!FOLDER.test(name as string)) {
      throw new Error(PIN_FILE + ": `entries` has " + JSON.stringify(name));
    }
    if (entries.indexOf(name) !== entries.lastIndexOf(name)) {
      throw new Error(PIN_FILE + ": `entries` lists " + JSON.stringify(name) + " twice");
    }
  }
  const keptRaw = o.kept;
  if (!Array.isArray(keptRaw)) {
    throw new Error(PIN_FILE + ": `kept` must be an array of {name, why}");
  }
  const kept: Kept[] = [];
  for (const item of keptRaw) {
    const k = item as { name?: unknown; why?: unknown };
    if (typeof k.name !== "string" || !FOLDER.test(k.name)) {
      throw new Error(PIN_FILE + ": a `kept` row has no usable name: " + JSON.stringify(item));
    }
    if (typeof k.why !== "string" || k.why.trim().length < 20) {
      throw new Error(
        PIN_FILE + ": `kept` " + k.name +
          " has no reason. The reason is the decision - a folder stays here" +
          " because loom RUNS it, and a reader of the next change has to be able to check that.",
      );
    }
    if ((entries as string[]).includes(k.name)) {
      throw new Error(
        PIN_FILE + ": " + k.name +
          " is both an `entry` (from the pin) and `kept` (from this repo). One" +
          " folder, one source, or a build carries one of them and nobody knows which.",
      );
    }
    kept.push({ name: k.name, why: k.why });
  }
  return {
    repo: o.repo,
    commit: o.commit,
    entries: [...(entries as string[])].sort(),
    kept: kept.sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}

/** The cache root: this user's, unless `LOOM_LIBRARY_CACHE` says otherwise. */
export function cacheRoot(
  env: (key: string) => string | undefined = (k) => Deno.env.get(k),
): string {
  const set = env(CACHE_ENV);
  if (set) return set;
  const home = env("HOME");
  if (!home) {
    throw new Error(
      "no HOME and no " + CACHE_ENV +
        ": there is nowhere to keep the fetched library, and a build that" +
        " cannot find the pin offline cannot carry it. Set " + CACHE_ENV + " to a directory.",
    );
  }
  return join(home, ".cache", "loom", "library");
}

/** One commit's cache directory. Keyed by the sha, so a bump never overwrites the copy under test. */
export function cacheDir(pin: Pin, root = cacheRoot()): string {
  return join(root, pin.commit);
}

/** `sha256` of some bytes, in hex. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // A copy, so the digest takes a plain ArrayBuffer: a Uint8Array parameter is typed over ArrayBufferLike,
  // which WebCrypto refuses (the same call made inline on Deno.readFile output type-checks).
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every FILE under a directory, as sorted root-relative paths. No symlink is followed: a link into another
 * checkout is not this tree, and a cache that read one would carry the wrong bytes.
 */
export async function filesUnder(dir: string, relative = ""): Promise<string[]> {
  const out: string[] = [];
  const items: Deno.DirEntry[] = [];
  try {
    for await (const e of Deno.readDir(dir)) items.push(e);
  } catch {
    return out;
  }
  items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of items) {
    const child = relative === "" ? item.name : relative + "/" + item.name;
    if (item.isSymlink) continue;
    if (item.isDirectory) out.push(...await filesUnder(join(dir, item.name), child));
    else if (item.isFile) out.push(child);
  }
  return out;
}

/** The digest of every file under the given folders, paths as `<folder>/<relative>`, sorted. */
export async function treeFiles(root: string, folders: readonly string[]): Promise<FileDigest[]> {
  const out: FileDigest[] = [];
  for (const folder of folders) {
    for (const relative of await filesUnder(join(root, folder))) {
      const bytes = await Deno.readFile(join(root, folder, relative));
      out.push({
        path: folder + "/" + relative,
        sha256: await sha256Hex(bytes),
        bytes: bytes.length,
      });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** One digest over a file list: `<path>\0<sha256>\n` per row, sorted - the shape `PIN.json` carries. */
export async function treeDigest(files: readonly FileDigest[]): Promise<string> {
  const text = files.map((f) => f.path + "\0" + f.sha256 + "\n").sort().join("");
  return await sha256Hex(new TextEncoder().encode(text));
}

/** How a tree differs from the file list it should hold: three kinds, each named. */
export interface Drift {
  readonly missing: string[];
  readonly changed: string[];
  readonly extra: string[];
}

/** Compare a tree against a file list. `extra` is limited to the listed folders, so a shared root is safe. */
export async function driftOf(root: string, want: readonly FileDigest[]): Promise<Drift> {
  const folders = [...new Set(want.map((f) => f.path.split("/")[0]))].sort();
  const have = await treeFiles(root, folders);
  const wantBy = new Map(want.map((f) => [f.path, f.sha256]));
  const haveBy = new Map(have.map((f) => [f.path, f.sha256]));
  const missing: string[] = [];
  const changed: string[] = [];
  const extra: string[] = [];
  for (const f of want) if (!haveBy.has(f.path)) missing.push(f.path);
  for (const f of have) if (!wantBy.has(f.path)) extra.push(f.path);
  for (const f of want) {
    const got = haveBy.get(f.path);
    if (got !== undefined && got !== f.sha256) changed.push(f.path);
  }
  return { missing, changed, extra };
}

/** Is this drift empty? */
export function clean(d: Drift): boolean {
  return d.missing.length === 0 && d.changed.length === 0 && d.extra.length === 0;
}

/** What one `git` run answered, with its stderr kept: a fetch that fails must say why. */
async function git(
  args: string[],
  cwd: string,
): Promise<{ code: number; out: string; err: string }> {
  let r: Deno.CommandOutput;
  try {
    r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output();
  } catch (e) {
    throw new Error(
      "git is not on PATH (" + (e as Error).message +
        "): fetching the pin needs it, and a build with no" +
        " cache needs the fetch. Run `deno task library:sync` on a machine that has both.",
    );
  }
  const dec = new TextDecoder();
  return { code: r.code, out: dec.decode(r.stdout).trim(), err: dec.decode(r.stderr).trim() };
}

/** The manifest a cache directory should hold, or a sentence saying to run the sync. */
export async function readManifest(dir: string): Promise<Manifest> {
  const path = join(dir, "manifest.json");
  try {
    return JSON.parse(await Deno.readTextFile(path)) as Manifest;
  } catch {
    throw new Error(
      "no fetched copy of the pinned library at " + dir +
        ". Run `deno task library:sync` (it fetches the" +
        " pin ONCE and keeps it, so every later build is offline), or point " + CACHE_ENV +
        " at a machine's" +
        " existing cache.",
    );
  }
}

/**
 * FETCH THE PIN INTO THE CACHE - the only code here that touches the network, and it is never on a
 * runtime path. `git fetch --depth 1 <sha>` is tried first (cheap); when a server refuses a bare sha it
 * falls back to fetching the branch, which still has to ANSWER with the pinned commit - a cache that
 * holds a different commit than the pin is the exact drift this file exists to stop.
 */
export async function fetchPin(pin: Pin, log: Log = () => {}): Promise<Manifest> {
  const tmp = await Deno.makeTempDir({ prefix: "loom-library-pin-" });
  try {
    const repo = join(tmp, "repo");
    await Deno.mkdir(repo, { recursive: true });
    const step = async (args: string[]) => {
      const r = await git(args, repo);
      return r;
    };
    await step(["init", "--quiet"]);
    await step(["remote", "add", "origin", pin.repo]);
    const attempts = [
      ["fetch", "--quiet", "--depth", "1", "origin", pin.commit],
      ["fetch", "--quiet", "--depth", "1", "origin", "HEAD"],
      ["fetch", "--quiet", "origin", "HEAD"],
    ];
    let ok = false;
    const failures: string[] = [];
    for (const args of attempts) {
      const r = await step(args);
      if (r.code !== 0) {
        failures.push(args.join(" ") + ": " + (r.err || r.out).split("\n")[0]);
        continue;
      }
      const has = await step(["cat-file", "-e", pin.commit + "^{commit}"]);
      if (has.code === 0) {
        ok = true;
        break;
      }
      failures.push(args.join(" ") + ": the commit is not in what it fetched");
    }
    if (!ok) {
      throw new Error(
        "could not fetch " + pin.commit + " from " + pin.repo + ": " + failures.join("; ") +
          ". A machine with no network still builds IF the cache has the commit - run the sync somewhere" +
          " it does, or copy " + cacheDir(pin) + " across.",
      );
    }
    log("  fetch:    " + pin.repo + " " + pin.commit);

    // THE TREE, by `git archive`: no checkout, no hooks, no working-tree rules - the bytes at that commit.
    const tar = join(tmp, "tree.tar");
    const archived = await step(["archive", "--format=tar", "-o", tar, pin.commit]);
    if (archived.code !== 0) throw new Error("git archive failed: " + archived.err);
    const tree = join(tmp, "tree");
    await Deno.mkdir(tree, { recursive: true });
    const untar = await new Deno.Command("tar", { args: ["-xf", tar, "-C", tree] }).output();
    if (untar.code !== 0) {
      throw new Error(
        "tar could not unpack git's archive: " + new TextDecoder().decode(untar.stderr),
      );
    }

    const pinned = join(tree, "loom");
    const folders: string[] = [];
    for await (const e of Deno.readDir(pinned)) if (e.isDirectory) folders.push(e.name);
    folders.sort();
    for (const entry of pin.entries) {
      if (!folders.includes(entry)) {
        throw new Error(
          "the pinned commit does not hold `loom/" + entry +
            "`. The pin names it, so the bundle would" +
            " carry one fewer entry than the pin says. Fix `entries` in " + PIN_FILE +
            " or bump `commit`.",
        );
      }
      let hasEntryFile = false;
      for (const name of ENTRY_FILES) {
        if (await Deno.stat(join(pinned, entry, name)).then(() => true).catch(() => false)) {
          hasEntryFile = true;
          break;
        }
      }
      if (!hasEntryFile) {
        throw new Error(
          "`loom/" + entry +
            "` at the pinned commit holds no README.md or AGENT.md, so it is not an" +
            " entry: a reader meeting it in the prompt would have nothing to open.",
        );
      }
    }
    // AND THE FOLDERS NOBODY CLASSIFIED, which is the trap this manifest closes: an entry added to the
    // public repo and not added to `entries` would be in the pin, in nobody's list, and in no bundle.
    const known = new Set([...pin.entries, ...pin.kept.map((k) => k.name)]);
    const unclassified = folders.filter((f) => !known.has(f));
    if (unclassified.length) {
      throw new Error(
        "the pinned commit holds folder(s) in neither `entries` nor `kept`: " +
          unclassified.join(", ") +
          ". Classify each one in " + PIN_FILE +
          ": an ENTRY (prose, its source is the public repo) or KEPT" +
          " (something loom RUNS, so it stays here). Until then a bundle would silently carry neither.",
      );
    }

    // THE CACHE, written under a temporary name and renamed: a half-written cache dir that later verifies
    // as "present" is worse than none.
    const target = cacheDir(pin);
    const staging = target + ".tmp-" + crypto.randomUUID();
    await Deno.remove(staging, { recursive: true }).catch(() => {});
    await Deno.mkdir(join(staging, "entries"), { recursive: true });
    for (const entry of pin.entries) {
      await copy(join(pinned, entry), join(staging, "entries", entry), { overwrite: true });
    }
    const files = await treeFiles(join(staging, "entries"), pin.entries);
    const manifest: Manifest = {
      repo: pin.repo,
      commit: pin.commit,
      folders,
      files,
      digest: await treeDigest(files),
    };
    await Deno.writeTextFile(
      join(staging, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    await Deno.mkdir(dirname(target), { recursive: true });
    await Deno.remove(target, { recursive: true }).catch(() => {});
    await Deno.rename(staging, target);
    log("  cache:    " + target + "  " + files.length + " file(s)");
    return manifest;
  } finally {
    await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
}

/** A cache directory that agrees with its own manifest: the check a build does before it trusts it. */
export async function verifyCache(
  pin: Pin,
  log: Log = () => {},
  cacheRootDir: string = cacheRoot(),
): Promise<Manifest | null> {
  const dir = cacheDir(pin, cacheRootDir);
  const manifest = await readManifest(dir).catch(() => null);
  if (!manifest) return null;
  if (manifest.commit !== pin.commit) {
    throw new Error(
      "the cache at " + dir + " says it holds " + manifest.commit + " and the pin says " +
        pin.commit +
        ": they are keyed by the sha, so this directory was written by hand. Remove it and sync.",
    );
  }
  const drift = await driftOf(join(dir, "entries"), manifest.files);
  const total = manifest.files.length;
  const digest = await treeDigest(await treeFiles(join(dir, "entries"), pin.entries));
  if (!clean(drift) || digest !== manifest.digest) {
    throw new Error(
      "the cache at " + dir + " does not match its own manifest (" +
        JSON.stringify(drift).slice(0, 400) +
        "). A tampered cache is worse than a missing one: it would embed bytes the pin never had. Remove" +
        " it and sync.",
    );
  }
  log("  cached:   " + dir + "  " + total + " file(s), digest " + manifest.digest.slice(0, 12));
  return manifest;
}

/** The record of what `materialise` wrote, so a local edit of the ignored copy can be told apart. */
interface Materialised {
  readonly files: readonly FileDigest[];
}

async function readMaterialised(dir: string): Promise<Materialised | null> {
  return await Deno.readTextFile(join(dir, "materialised.json")).then((t) =>
    JSON.parse(t) as Materialised
  )
    .catch(() => null);
}

/** What a materialise (or a staging) did. */
export interface Embedded {
  readonly commit: string;
  readonly entries: readonly string[];
  readonly files: number;
  readonly digest: string;
  /** Files written; `pruned` were removed because the pin no longer has them. */
  readonly written: number;
  readonly pruned: number;
}

/**
 * WRITE THE PIN'S ENTRIES INTO A LIBRARY ROOT - `loom/library/` in a checkout, `loom/library/` in a build's
 * stage. `files` are the ones to write, `prune` the entry folders whose stale files must go.
 *
 * The local-edit guard is the caller's: `materialise` has the record of what it wrote, a stage has none.
 */
async function embed(
  to: string,
  from: string,
  pin: Pin,
  files: readonly FileDigest[],
  opts: { prune: boolean },
): Promise<{ written: number; pruned: number }> {
  let written = 0;
  let pruned = 0;
  const want = new Set(files.map((f) => f.path));
  if (opts.prune) {
    for (const entry of pin.entries) {
      for (const relative of await filesUnder(join(to, entry))) {
        const path = entry + "/" + relative;
        if (want.has(path)) continue;
        await Deno.remove(join(to, path));
        pruned++;
      }
    }
  }
  for (const file of files) {
    const target = join(to, file.path);
    await Deno.mkdir(dirname(target), { recursive: true });
    await copy(join(from, file.path), target, { overwrite: true });
    written++;
  }
  return { written, pruned };
}

/**
 * THE COPY A CHECKOUT READS. `loom/library/` holds what this repo ships - the programs and the root's own
 * two files - and the pin's entry folders beside them, at the paths every reader already uses
 * (`BUILTIN_DIR`, `subEntries`, the doctor, `search`). A developer's tree and a user's bundle then hold the
 * same 23 entries, which is the whole point of doing it in a directory rather than in a resolver.
 */
export async function materialise(
  pin: Pin,
  manifest: Manifest,
  opts: { force?: boolean; log?: Log; root?: string } = {},
): Promise<Embedded> {
  const log = opts.log ?? (() => {});
  const root = opts.root ?? ROOT;
  const to = join(root, LIBRARY);
  const from = join(cacheDir(pin), "entries");
  const recorded = await readMaterialised(cacheDir(pin));
  const wasBy = new Map((recorded?.files ?? []).map((f) => [f.path, f.sha256]));
  const pinBy = new Map(manifest.files.map((f) => [f.path, f.sha256]));

  // A FILE THAT DIFFERS FROM BOTH THE RECORD AND THE PIN is someone's edit to a copy this repo ignores:
  // the next sync would destroy it without a word. Refuse, name them, and let `--force` be the decision.
  const edits: string[] = [];
  const additions: string[] = [];
  for (const entry of pin.entries) {
    for (const relative of await filesUnder(join(to, entry))) {
      const path = entry + "/" + relative;
      if (!pinBy.has(path)) {
        additions.push(path);
        continue;
      }
      const onDisk = await sha256Hex(await Deno.readFile(join(to, path)));
      const was = wasBy.get(path);
      if (onDisk !== pinBy.get(path) && was !== undefined && onDisk !== was) edits.push(path);
    }
  }
  if ((edits.length || additions.length) && !opts.force) {
    const lines = [...edits, ...additions].slice(0, 10).join("\n    ");
    throw new Error(
      "the copy in " + to + " holds " + (edits.length + additions.length) +
        " file(s) that came from" +
        " neither this sync nor the pin - an edit to a copy this repo does not track, so a sync would" +
        " destroy it silently:\n    " + lines +
        "\n  An entry is edited in `loombot-ai/library` (its source), then the pin is bumped here; a local" +
        " experiment belongs in the personal root `~/.loom/library`. `deno task library:sync --force`" +
        " overwrites anyway.",
    );
  }
  const { written, pruned } = await embed(to, from, pin, manifest.files, { prune: true });
  await Deno.writeTextFile(
    join(cacheDir(pin), "materialised.json"),
    JSON.stringify({ files: await treeFiles(to, pin.entries) }, null, 2) + "\n",
  );
  log(
    "  embed:    " + to + "  " + written + " file(s) written" +
      (pruned ? ", " + pruned + " pruned" : ""),
  );
  return {
    commit: pin.commit,
    entries: pin.entries,
    files: written,
    digest: manifest.digest,
    written,
    pruned,
  };
}

/** What a build's stage got, and what it must be able to prove about itself. */
export interface StagedLibrary {
  readonly pin: Pin;
  readonly files: readonly FileDigest[];
  readonly digest: string;
}

/**
 * STAGE THE PIN'S ENTRIES INTO A BUILD, and write the record the tarball carries.
 *
 * FROM THE CACHE, NEVER FROM THE CHECKOUT: a developer whose `loom/library/` was materialised a week ago
 * (or edited) would otherwise ship their tree, and the bundle's library would be whatever that machine had.
 * The stage is emptied of the pin's folders first, so a stale file cannot survive under its own name.
 */
export async function stagePinnedLibrary(
  stage: string,
  pin: Pin,
  log: Log = () => {},
): Promise<StagedLibrary> {
  const manifest = await verifyCache(pin) ?? await fetchPin(pin, log);
  const to = join(stage, LIBRARY);
  for (const entry of pin.entries) {
    await Deno.remove(join(to, entry), { recursive: true }).catch(() => {});
  }
  const { written } = await embed(to, join(cacheDir(pin), "entries"), pin, manifest.files, {
    prune: true,
  });
  const files = await treeFiles(to, pin.entries);
  const digest = await treeDigest(files);
  if (digest !== manifest.digest) {
    throw new Error(
      "the stage at " + to + " does not hold the pin's bytes after the copy: " + digest + " vs " +
        manifest.digest +
        ". Refusing to pack a library that disagrees with the commit it came from.",
    );
  }
  const record = {
    repo: pin.repo,
    commit: pin.commit,
    digest,
    entries: [...pin.entries],
    files,
    note:
      "this tree's entry folders are the pinned commit's bytes; `deno run -A tools/library_pin.ts --verify-tree` re-reads it",
  };
  await Deno.writeTextFile(join(stage, PIN_OUT), JSON.stringify(record, null, 2) + "\n");
  log(
    "  library:  " + pin.commit.slice(0, 12) + "  " + pin.entries.length + " entr(ies), " +
      written +
      " file(s), digest " + digest.slice(0, 12),
  );
  return { pin, files, digest };
}

/** What a record said, and how a tree compared with it. */
export interface PinnedTree {
  readonly commit: string;
  readonly entries: readonly string[];
  readonly drift: Drift;
  readonly digest: string;
  readonly expected: string;
}

/**
 * VERIFY A LIBRARY ROOT AGAINST THE RECORD IT CARRIES - the stage, the unpacked tarball, a shipped
 * artifact: one function, because the question is the same in all three places. "Does the library sitting
 * here hold the pinned commit's bytes, and is there anything in it the pin never had?"
 */
export async function verifyPinnedTree(root: string): Promise<PinnedTree> {
  const path = join(root, "PIN.json");
  let record: { commit?: string; entries?: unknown; files?: unknown; digest?: string };
  try {
    record = JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    throw new Error(
      "no " + path + " (" + (e as Error).message +
        "): this library root does not say which commit it is," +
        " so nothing can check that the bundle carries what the pin says it does.",
    );
  }
  const files = record.files;
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error(
      path + " carries no file list: a record that cannot be re-read verifies nothing",
    );
  }
  const want = files as FileDigest[];
  const drift = await driftOf(root, want);
  const have = await treeFiles(root, [...new Set(want.map((f) => f.path.split("/")[0]))].sort());
  const digest = await treeDigest(have);
  return {
    commit: String(record.commit ?? ""),
    entries: (Array.isArray(record.entries) ? record.entries : []) as string[],
    drift,
    digest,
    expected: String(record.digest ?? ""),
  };
}

/** Everything `--check` asks, and the sentences it answers with. */
export interface CheckReport {
  readonly pin: Pin;
  readonly cache: string;
  readonly problems: string[];
  readonly notes: string[];
}

/**
 * THE GATE. Four questions, and each of them is a way this design could rot silently:
 *
 *   1. THE PIN IS A COMMIT AND A LIST, not a branch and a glob (`readPin` does this by throwing).
 *   2. THE CACHE HOLDS IT and matches its own manifest - the offline copy a build embeds.
 *   3. THE COPY ON DISK IS THE PIN'S: `loom/library/<entry>` equals the cache, file for file. A tree that
 *      drifted from the pin is a developer editing against something no user will ever see.
 *   4. NO FOLDER HAS TWO SOURCES: an `entries` folder must not also be tracked in this repo, and every
 *      `kept` folder must be here. That is what "only pure-entry folders move" means as a check.
 */
export async function check(opts: { root?: string; log?: Log } = {}): Promise<CheckReport> {
  const log = opts.log ?? (() => {});
  const root = opts.root ?? ROOT;
  const pin = await readPin(root);
  const problems: string[] = [];
  const notes: string[] = [];
  const dir = cacheDir(pin);

  let manifest: Manifest | null = null;
  try {
    manifest = await verifyCache(pin, log);
  } catch (e) {
    problems.push((e as Error).message);
  }
  if (!manifest) {
    problems.push(
      "the pinned library has never been fetched on this machine: " + dir + " is not there. Run" +
        " `deno task library:sync` (once; every build after it is offline).",
    );
    return { pin, cache: dir, problems, notes };
  }

  // 3. THE COPY ON DISK.
  const drift = await driftOf(join(root, LIBRARY), manifest.files);
  if (!clean(drift)) {
    const show = (label: string, list: string[]) =>
      list.length ? label + " " + list.slice(0, 8).join(", ") + (list.length > 8 ? " …" : "") : "";
    problems.push(
      "`" + LIBRARY + "/` is not the pinned commit's tree: " +
        [
          show("missing:", drift.missing),
          show("changed:", drift.changed),
          show("not in the pin:", drift.extra),
        ]
          .filter(Boolean).join("; ") +
        ". Run `deno task library:sync` - a dev tree that differs from the pin tests something nobody ships.",
    );
  } else {
    notes.push(
      "`" + LIBRARY + "/` holds the pin's " + manifest.files.length + " file(s) for" +
        " " + pin.entries.length + " entr(ies), digest " + manifest.digest.slice(0, 12),
    );
  }

  // 4a. AN ENTRY MUST NOT ALSO BE SOURCE HERE.
  const tracked = await git(["ls-files", "--", ...pin.entries.map((e) => LIBRARY + "/" + e)], root);
  if (tracked.code === 0) {
    const rows = tracked.out.split("\n").filter(Boolean);
    if (rows.length) {
      problems.push(
        "two sources: " + rows.length + " file(s) of the pinned entries are still TRACKED here (" +
          rows.slice(0, 5).join(", ") + (rows.length > 5 ? " …" : "") +
          "). An entry's source is the public" +
          " repo; this repo's copy is the build's output and must be ignored, or a change lands in the copy" +
          " no user reads.",
      );
    }
  } else {
    notes.push(
      "git could not list the tracked tree (" + (tracked.err.split("\n")[0] || "no answer") +
        "), so the two-sources check did not run",
    );
  }

  // 4b. A KEPT FOLDER MUST BE HERE, and must hold what is run rather than only prose.
  for (const kept of pin.kept) {
    const files = await filesUnder(join(root, LIBRARY, kept.name));
    if (files.length === 0) {
      problems.push(
        "`kept` " + kept.name + " is not in `" + LIBRARY +
          "/`, and it is the folder that carries the" +
          " program an agent runs. Either the folder moved and the pin was not told, or it was deleted.",
      );
      continue;
    }
    if (!files.some((f) => /\.(ts|js|json|sh)$/.test(f))) {
      problems.push(
        "`kept` " + kept.name +
          " holds no .ts/.js/.json/.sh file, so nothing in it can be RUN: the reason" +
          " it is kept here is that loom starts it. Move it to `entries` if it is only prose.",
      );
    }
  }

  return { pin, cache: dir, problems, notes };
}

/** What `main` prints when nothing is wrong. */
export function summary(report: CheckReport): string {
  return "library pin: " + report.pin.repo + " " + report.pin.commit.slice(0, 12) + "; " +
    report.pin.entries.length + " entr(ies) embedded from it, " + report.pin.kept.length +
    " folder(s) kept here because loom runs them; cache " + report.cache + ".\n" +
    report.notes.map((n) => "  - " + n).join("\n");
}

if (import.meta.main) {
  const args = new Set(Deno.args);
  const log: Log = (line) => console.log(line);
  if (args.has("--sync")) {
    const pin = await readPin();
    const manifest = await verifyCache(pin, log) ?? await fetchPin(pin, log);
    const embedded = await materialise(pin, manifest, { force: args.has("--force"), log });
    console.log(
      summary({
        pin,
        cache: cacheDir(pin),
        problems: [],
        notes: ["embedded " + embedded.written + " file(s)"],
      }),
    );
    Deno.exit(0);
  }
  if (args.has("--verify-tree")) {
    // For an unpacked bundle: `deno run -A tools/library_pin.ts --verify-tree <dir>`.
    const target = Deno.args.find((a) => !a.startsWith("--"));
    if (!target) {
      console.error("--verify-tree needs the library root to check, e.g. <unpacked>/loom/library");
      Deno.exit(2);
    }
    const t = await verifyPinnedTree(target);
    if (!clean(t.drift) || t.digest !== t.expected) {
      console.error(
        "library root " + target + " does not hold the bytes its PIN.json claims (" +
          t.commit.slice(0, 12) +
          "): " + JSON.stringify(t.drift).slice(0, 600),
      );
      Deno.exit(1);
    }
    console.log(
      "library pin: " + target + " holds " + t.commit.slice(0, 12) + "'s " + t.entries.length +
        " entr(ies), digest " + t.digest.slice(0, 12),
    );
    Deno.exit(0);
  }
  const report = await check({ log });
  if (report.problems.length) {
    console.error("LIBRARY PIN: " + report.problems.length + " problem(s)\n");
    for (const p of report.problems) console.error("  - " + p + "\n");
    Deno.exit(1);
  }
  console.log(summary(report));
}
