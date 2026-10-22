// THE SYSTEM LIBRARY ON REAL DISK, WHEN IT IS EMBEDDED-ONLY.
//
// `deno compile --include` embeds a file at its ABSOLUTE BUILD PATH, and that path is readable only by the
// artifact's own Deno: `ls`, `cat` and every `deno run` on the machine get ENOENT for it. That is enough
// for the harness, which reads the system tree in-process - `--doctor` counts the same entries the checkout
// has - and it is not enough for anything the harness STARTS, because a child is another process.
//
// WHAT IT STARTS IS THE POINT. `loom/library` holds PROGRAMS: an agent launches
// `loom/library/file-viewer/viewer_mcp.ts` (its SKILL.md says how), and the task board's and the app
// server's the same way. Measured 2026-10-15 against brew 0.2.0 and release 0.2.4 alike: the launch dies
// `Module not found ".../viewer_mcp.ts"`, the repl child's own `read` dies `NotFound ... realpath`, and the
// path the system prompt advertises is the BUILD machine's temp dir. On a machine with no other copy of the
// tree - which is what installing a binary means - the file viewer and the two servers beside it simply do
// not exist, and nothing says why.
//
// So the tree is WRITTEN OUT, once, before anything is told where it is, and the copy is the system root.
// The shape is `snapshotBundled`'s (`loom/repl/child_snapshot.ts`), which does this for the repl child and
// gives the reason in one sentence - the child's path is "inside Deno's EMBEDDED filesystem, which only the
// artifact's own Deno can read" - with `loom/repl/repl.ts` as its caller. Not a second pattern: the same
// read-then-write, for the same reason, a tree instead of a single file.
//
// WHERE IT LANDS: BESIDE THE BINARY, WHICH IS THE ONLY ADDRESS. A compiled loom is INSTALLED, and an
// installation is a prefix with `bin/loom` in it, so its data belongs at `$prefix/share/loom/` - where FHS
// puts a program's read-only data, and which `Deno.execPath()` names without asking whose HOME happens to
// be set (`installRoot` below). Nothing else is looked in: not `$HOME`, whose writability has nothing to do
// with where the binary is, and not a temp directory, which this build's own start-time sweep
// (`loom/tmpdir.ts`) takes away along with the process that made it.
//
// IT IS WRITTEN BY THE INSTALLER, ONCE, AND BY NOTHING ELSE (Xiaohu, 2026-10-21: "I do not like the write
// at startup. Remove it; keep only the install-time write"). `installSystemLibrary` is that write, run by
// `loom --install-system-library` - the last step of `install.sh` on a compiled artifact, and of the brew
// formula - and a RUN ONLY LOOKS. The version before this one mirrored the tree on every start, 6.8 MB
// under TMPDIR measured, into a directory a sweep owns, and grew two fallback copies to make that look
// tidy; the write and both copies are gone rather than kept as legacy reads ("do not carry history: we do
// a clean implementation only").
//
// AN INSTALL THAT CANNOT WRITE ITS PREFIX FAILS, AND NOBODY NEEDS A FALLBACK: if the prefix were unwritable,
// how did the binary get written into it? It cannot happen. So a run that finds no tree beside its binary
// does not copy, complain or fall back - it reads its own embedded tree and keeps going, which is a
// developer who downloaded an artifact and ran it in place, and no user's machine does that. Nothing is
// printed at startup. The one place it is SAID is `loom --doctor`, in one row (`systemRow`).
//
// ONCE PER VERSION, AND ONLY WHILE THE CONTENT MATCHES. The directory is named for `VERSION` and a marker
// beside the copy records a DIGEST of the tree that was written; a start recomputes that digest from the
// embedded files and reuses the copy only when the two agree. The version ALONE is not enough, and that is
// not hypothetical: every build before a release carries the same unreleased version string, so a rebuilt
// binary would read the previous build's library and a FIXED library would measure as unfixed, in silence.
// The digest is over the paths and the bytes (`node:crypto`, as `loom/shown.ts` does), which costs a couple
// of milliseconds over the system tree and is the only thing that makes reuse honest.
// what `install.sh` and the brew formula both run.
import { basename, dirname, join } from "@std/path";
import { createHash } from "node:crypto";
import { rootPath } from "./root.ts";
import { VERSION } from "./version.ts";

/** The marker beside a mirrored tree: its presence is what says the copy is COMPLETE. */
const MARKER = ".loom-system.json";

/** One file of the embedded tree: where it sits, and its bytes. */
interface EmbeddedFile {
  rel: string;
  bytes: Uint8Array;
}

/** What the marker holds: enough to tell THIS build's tree from another build's. */
interface Marker {
  version: string;
  tree: string;
  digest: string;
  files: number;
  bytes: number;
  at: string;
}

export interface SystemPathOptions {
  /**
   * The install directory's share root (`installRoot`): a path, `null` for none, omitted for THIS binary's.
   * A seam like `execPath` - the suite must not look beside the `deno` that is running it - and the same
   * address `loom --install-system-library` writes at install time.
   */
  install?: string | null;
  /** The tree's identity: the directory name and the marker's `version`. Defaults to this build's. */
  version?: string;
  /**
   * Is the tree readable ONLY by this process's own Deno? Defaults to `Deno.build.standalone`, which is the
   * exact test for "the tree is embedded-only" - and it is an OPTION only so a test can reach the arm, which
   * no source run on a developer machine can.
   */
  embeddedOnly?: boolean;
}

/**
 * THE MIRRORED UNIT IS THE ARTIFACT'S `loom/` TREE - the TOP-LEVEL DIRECTORY `rel` names - and not the
 * library alone. That is the difference between a copy that works and one that does not.
 *
 * A library's PROGRAMS are positioned inside this tree and import ACROSS it: `file-viewer/render.ts`
 * reaches `../../markdown/parse.js`, `building-a-loom-app/app_mcp.ts` reaches `../../proctree.ts`. A copy
 * holding only `loom/library/` therefore hands them an import that leads nowhere, which is what this module
 * did first and what the viewer answered: `Module not found
 * ".../state/system/0.2.4/loom/markdown/parse.js"`. Mirroring `loom/` keeps every relative path inside it
 * valid, and WHAT the copy holds is then decided by `--include` (`RUNTIME_FILES` in `tools/package.ts`)
 * rather than by a second list here - the kind of second list this whole bug was born from.
 */
function treeOf(rel: string): string {
  return rel.split("/")[0] + "/";
}

function reason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Remove a directory, best effort: absent is the common case and not a fault. */
function rm(dir: string): void {
  try {
    Deno.removeSync(dir, { recursive: true });
  } catch { /* already gone, or never there */ }
}

/**
 * Every file under `root`, DEPTH FIRST AND IN NAME ORDER - so two walks of one tree digest the same, on any
 * machine, whatever order the filesystem hands entries back in.
 */
function embeddedTree(root: string): EmbeddedFile[] {
  const files: EmbeddedFile[] = [];
  const walk = (dir: string, rel: string): void => {
    const entries = [...Deno.readDirSync(dir)].sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const path = join(dir, e.name);
      const at = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) walk(path, at);
      else if (e.isFile) files.push({ rel: at, bytes: Deno.readFileSync(path) });
    }
  };
  walk(root, "");
  return files;
}

/**
 * A digest of the whole tree: every path, then every byte.
 *
 * One algorithm over BOTH, rather than a listing's digest plus a count of bytes, so no change to the system
 * tree can leave an old copy readable - which is the only property this exists for. It is a cache key and
 * nothing else: no attacker chooses what it names, so a fast hash is the right weight.
 */
function digestOf(files: EmbeddedFile[]): string {
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f.rel);
    h.update(new Uint8Array([0]));
    h.update(f.bytes);
  }
  return h.digest("hex");
}

function markerOf(files: EmbeddedFile[], version: string, tree: string, digest: string): Marker {
  return {
    version,
    tree,
    digest,
    files: files.length,
    bytes: files.reduce((n, f) => n + f.bytes.length, 0),
    at: new Date().toISOString(),
  };
}

/**
 * Is `dir` already THIS tree, whole? The marker is written LAST, so its presence is the completeness proof;
 * the digest is what makes a rebuilt binary with an unchanged version string re-mirror rather than read a
 * tree that is not its own. The tree's own root is asked for as well, because a directory emptied from
 * under it is not a library whatever its marker says.
 */
function current(dir: string, tree: string, digest: string): boolean {
  try {
    const marker = JSON.parse(Deno.readTextFileSync(join(dir, MARKER))) as Partial<Marker>;
    if (marker.digest !== digest || marker.tree !== tree) return false;
    return Deno.statSync(join(dir, tree, "library", "SKILL.md")).isFile;
  } catch {
    return false;
  }
}

/**
 * Write the tree to `dir`, and NEVER to the path a reader already has: everything goes into a directory
 * beside it and the swap is ONE rename, so the copy is either absent or whole. The marker goes in LAST, and
 * a process killed mid-write therefore leaves a directory the next INSTALL REPLACES rather than trusts.
 *
 * The rename can lose a race with a second install writing the same version - two processes, one version and
 * different content is a development machine only, but losing it must not lose the library: if what landed
 * is this tree after all, it is the answer.
 */
function write(
  dir: string,
  tree: string,
  files: EmbeddedFile[],
  version: string,
  digest: string,
): void {
  const staging = dir + ".staging-" + Deno.pid;
  rm(staging);
  Deno.mkdirSync(staging, { recursive: true });
  for (const f of files) {
    const to = join(staging, tree, f.rel);
    Deno.mkdirSync(dirname(to), { recursive: true });
    Deno.writeFileSync(to, f.bytes);
  }
  Deno.writeTextFileSync(
    join(staging, MARKER),
    JSON.stringify(markerOf(files, version, tree, digest), null, 2) + "\n",
  );
  Deno.mkdirSync(dirname(dir), { recursive: true });
  rm(dir);
  try {
    Deno.renameSync(staging, dir);
  } catch (e) {
    rm(staging);
    if (!current(dir, tree, digest)) throw e;
  }
}

/** `<prefix>/share`'s name in every Unix layout. */
const SHARE = "share";

/** The directory name that makes `<prefix>` a prefix. */
const BIN = "bin";

export interface InstallRootOptions {
  /** The running program's own path. Defaults to `Deno.execPath()`; a test passes one. */
  execPath?: string;
}

/**
 * THE INSTALL DIRECTORY'S SHARE ROOT: `<prefix>/share/loom` for a binary at `<prefix>/bin/loom`.
 *
 * THE ADDRESS IS THE BINARY'S OWN, which is the whole point of it: `Deno.execPath()` is a fact about where
 * loom IS, while `$HOME` is a fact about who is running it, and the two have nothing to do with each other.
 * It is also why `install.sh` never computes this path - it runs the binary and the binary answers, so the
 * installer and every later run resolve the same directory by construction.
 *
 * `bin` IS THE TEST FOR A PREFIX. `<prefix>/bin/loom` -> `<prefix>/share/loom` is the layout every Unix
 * system already has (`/usr/local/bin` -> `/usr/local/share`, `~/.local/bin` -> `~/.local/share`), and the
 * alternative - treating the parent as a prefix whatever it is called - turns a binary at `~/loom` into
 * `/Users/share/loom`, which is somebody else's directory. A binary that is not in a `bin` directory names
 * no prefix at all, and that is the honest answer to it: no guess is better than a wrong one.
 *
 * SYMLINKS ARE RESOLVED FIRST, so a link in `~/.local/bin`, or a Homebrew `bin/loom` pointing into its
 * Cellar, names the directory the bytes really live in - the same answer the installer got, and the one
 * `brew upgrade` replaces together with the binary. A `realPathSync` that fails (a path that is not there,
 * or a caller asking hypothetically) keeps the path as given.
 */
export function installRoot(opts: InstallRootOptions = {}): string | undefined {
  let exe: string;
  try {
    exe = opts.execPath ?? Deno.execPath();
  } catch {
    return undefined; // no exec path at all: nothing to derive, and nothing to guess
  }
  try {
    exe = Deno.realPathSync(exe);
  } catch { /* not there, or not a link: the path as given is the best answer */ }
  const bin = dirname(exe);
  if (basename(bin) !== BIN) return undefined;
  return join(dirname(bin), SHARE, "loom");
}

/** WHAT A RUN CAN SAY ABOUT THE SYSTEM TREE: where it looked, and whether it found one. */
export interface SystemLibraryStatus {
  /**
   * The path a caller gets: the install copy's `rel` when there is one, and the EMBEDDED path otherwise -
   * which is the answer a checkout, a bundle and a compiled loom that was never installed all get.
   */
  dir: string;
  /** Is there a tree a run can read - read in place where it lies, or written beside the binary? */
  installed: boolean;
  /** The directory the installer writes, WHETHER OR NOT ANYTHING IS THERE, so a failure can name it. */
  address?: string;
  /** Why `installed` is false, in one clause that names `address`. Absent when it is true. */
  why?: string;
}

/** Is there a marker at all in `dir`? The difference between "never installed" and "another build's". */
function marked(dir: string): boolean {
  try {
    return Deno.statSync(join(dir, MARKER)).isFile;
  } catch {
    return false;
  }
}

/**
 * WHERE THE TREE IS LOOKED FOR, AND WHETHER IT IS THERE: the INSTALL DIRECTORY beside the binary, and nowhere
 * else (`installRoot`). A run never writes it - `installSystemLibrary` does, once, at install time.
 *
 * IT WAS THREE PLACES, AND THE LOOP MIRRORED INTO WHICHEVER WOULD TAKE IT. A compiled loom therefore wrote
 * itself out on every start - 6.8 MB under TMPDIR, measured, into a directory a sweep owns - and the two
 * fallback copies existed to make that look tidy. Xiaohu removed the write on 2026-10-21 ("I do not like the
 * write at startup. Remove it; keep only the install-time write") and then the copies ("do not carry
 * history: we do a clean implementation only"), so `$HOME/.loom/state/system` and this run's temp dir are
 * GONE rather than kept as legacy reads.
 *
 * A COMPILED LOOM THAT WAS NEVER INSTALLED finds nothing here and gets NO SPECIAL HANDLING: it reads its own
 * embedded filesystem and keeps going, silently. That is a developer who downloaded an artifact and ran it
 * in place - no user's machine does it - and the one thing that mentions it is `loom --doctor`.
 */
export function systemLibrary(
  rel = "loom/library/",
  opts: SystemPathOptions = {},
): SystemLibraryStatus {
  /** What a checkout or a bundle answers with, and the last honest answer here. */
  const real = rootPath(rel);
  if (!(opts.embeddedOnly ?? Deno.build.standalone)) return { dir: real, installed: true };

  const tree = treeOf(rel);
  const version = opts.version ?? VERSION;
  const install = opts.install === undefined ? installRoot() : opts.install;
  if (install === undefined || install === null) {
    return {
      dir: real,
      installed: false,
      why: "this binary is not in a `bin` directory, so it names no prefix to install into",
    };
  }
  const dir = join(install, version);
  let digest: string;
  try {
    digest = digestOf(embeddedTree(rootPath(tree)));
  } catch (e) {
    return {
      dir: real,
      installed: false,
      address: dir,
      why: "its own tree could not be read: " + reason(e),
    };
  }
  if (current(dir, tree, digest)) return { dir: insideOf(dir, rel), installed: true, address: dir };
  return {
    dir: real,
    installed: false,
    address: dir,
    why: marked(dir) ? "the tree at " + dir + " belongs to another build" : "no tree at " + dir,
  };
}

/**
 * The same path inside a mirrored tree, spelled the way `rel` was: a DIRECTORY keeps its trailing slash,
 * because `BUILTIN_DIR` is a directory and every caller joins onto it. Asked of `join` rather than
 * assumed - it keeps the separator, so appending another one made `.../loom/library//`.
 */
function insideOf(dir: string, rel: string): string {
  const path = join(dir, rel);
  return rel.endsWith("/") && !path.endsWith("/") ? path + "/" : path;
}

/**
 * THE SYSTEM LIBRARY, as a path other processes can read. `rel` is a path from the artifact's root that must
 * live under `loom/` - in practice `loom/library/`, the one thing anybody asks for.
 *
 * A checkout or a bundle already has a real one, so that is what comes straight back. A COMPILED artifact
 * gets the same path INSIDE the copy its installer wrote beside it - the path the prompt names, the path
 * `search` is pointed at, and the path an agent hands a `deno run` - because that copy is the one address a
 * second process can open.
 *
 * NEVER THROWS, NEVER WRITES AND NEVER SAYS ANYTHING (Xiaohu, 2026-10-21). A run that finds no copy reads its
 * own embedded tree and keeps going: the cost of that is a launch which dies `Module not found`, never a loom
 * that refuses to start, and the ONE place such a machine is told about is `loom --doctor` (`./doctor.ts`,
 * `systemRow`). `systemLibrary` is the same answer with the address and the reason attached, which is what
 * that row needs and what a test can assert on.
 */
export function systemPath(rel: string, opts: SystemPathOptions = {}): string {
  return systemLibrary(rel, opts).dir;
}

/** What an install-time write did, or why it could not be done. */
export interface InstallResult {
  ok: boolean;
  /** The share root beside the binary: the directory a version directory goes under. */
  root?: string;
  /** The system library as a prompt will advertise it, with `rel`'s trailing slash. */
  dir?: string;
  /** True when this call WROTE the tree; false when the one already there is this very tree. */
  wrote?: boolean;
  /** Why it could not be done, in one line, when `ok` is false. */
  why?: string;
}

/**
 * WRITE THIS BUILD'S TREE BESIDE THE BINARY - `loom --install-system-library`, and the last step
 * `install.sh` takes for a compiled artifact.
 *
 * IT IS THE SAME MECHANISM A RUN USES, called at the one moment when nobody can be reading. `write` fills a
 * directory BESIDE its destination and swaps it in with ONE rename, and the marker goes in LAST - so the
 * tree at `<root>/<version>/` is either absent or whole, never half of one. A directory that already holds
 * THIS tree is not touched at all (same tree root, same marker digest), which is what makes a second
 * install of the same version a no-op - and what makes a REBUILT binary with an unchanged version string
 * re-write it rather than read a tree that is not its own.
 *
 * `install.sh` AND THE BREW FORMULA ARE WHY IT EXISTS, and it is the whole of the difference from before:
 * the tree is written once, by the thing that owns it, instead of by every process that starts. A RUN NEVER
 * CALLS IT (Xiaohu, 2026-10-21: "keep only the install-time write"), so a binary whose install step never
 * ran has no copy until somebody runs `loom --install-system-library` - and until then it reads its own
 * embedded files, silently, which is a developer running an artifact in place.
 *
 * WHY IT RETURNS A REPORT INSTEAD OF THROWING. The installer's job is to install, and the caller is the one
 * that knows what a failure means: `loom --install-system-library` exits 1 with `why` on stderr, which is
 * what makes `brew`'s `system` fail the install and `install.sh` stop at the same line. So the failure is a
 * value here and a failed install there - never a quiet one, because a prefix that cannot take the tree is
 * a loom whose library nothing it starts can read.
 */
export function installSystemLibrary(
  opts: { execPath?: string; version?: string } = {},
): InstallResult {
  /** The one thing anybody asks for, and the tree root the marker records: the artifact's `loom/`. */
  const rel = "loom/library/";
  const tree = treeOf(rel);
  const root = installRoot({ execPath: opts.execPath });
  if (root === undefined) {
    return {
      ok: false,
      why:
        "this binary is not in a `bin` directory, so it names no prefix to put a share directory in",
    };
  }
  const version = opts.version ?? VERSION;
  const dir = join(root, version);
  try {
    pruneStaging(root, version);
    const files = embeddedTree(rootPath(tree));
    const digest = digestOf(files);
    const wrote = !current(dir, tree, digest);
    if (wrote) write(dir, tree, files, version, digest);
    return { ok: true, root, dir: insideOf(dir, rel), wrote };
  } catch (e) {
    return { ok: false, root, why: reason(e) };
  }
}

/**
 * Remove the `<version>.staging-<pid>` directories a KILLED install left beside its destination.
 *
 * Only this caller prunes, and it is the only one that may: `write` cannot, because the staging directory
 * next to its own is a CONCURRENT writer's work in progress, while an install knows the previous installer
 * is gone - it either finished or it did not. Without this, an install that was interrupted leaves a copy
 * of the tree beside the real one for ever.
 */
function pruneStaging(root: string, version: string): void {
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(root)];
  } catch {
    return; // no share directory yet: there is nothing a killed install could have left
  }
  for (const e of entries) {
    if (e.name.startsWith(version + ".staging-")) rm(join(root, e.name));
  }
}
