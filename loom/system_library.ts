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
// WHERE IT LANDS, AND WHY NOT $TMPDIR. `<home>/.loom/state/system/<version>/`: the state root `spawns.ts`
// keeps its records under, persistent, and outside every sweep. A temp dir would be swept by the OS and by
// this build's own start-time sweep (`loom/tmpdir.ts`) - and the copy has to outlive the process that made
// it as well as any server started from it.
//
// ONCE PER VERSION, AND ONLY WHILE THE CONTENT MATCHES. The directory is named for `VERSION` and a marker
// beside the copy records a DIGEST of the tree that was written; a start recomputes that digest from the
// embedded files and reuses the copy only when the two agree. The version ALONE is not enough, and that is
// not hypothetical: every build before a release carries the same unreleased version string, so a rebuilt
// binary would read the previous build's library and a FIXED library would measure as unfixed, in silence.
// The digest is over the paths and the bytes (`node:crypto`, as `loom/shown.ts` does), which costs a couple
// of milliseconds over the system tree and is the only thing that makes reuse honest.
//
// A HOME THAT CANNOT BE WRITTEN falls back to the run's own temp dir - real for the life of the run, which
// is the life of any server started from it - and SAYS SO once, naming the home and the failure, because
// where the copy lives is exactly what a person would want to know if this ever misbehaves. With neither,
// the embedded path comes back unchanged and the failure is LOUD: from there the harness still reads its
// own library and no `deno run` on the machine ever will.
import { dirname, join } from "@std/path";
import { createHash } from "node:crypto";
import { type HomeArg, homeOf } from "./home.ts";
import { rootPath } from "./root.ts";
import { VERSION } from "./version.ts";
import { makeRunTmpDir } from "./tmpdir.ts";

/** The marker beside a mirrored tree: its presence is what says the copy is COMPLETE. */
const MARKER = ".loom-system.json";

/** The state root's own subdirectory, beside `spawns/` (`./spawns.ts`). */
const STATE = "system";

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
   * Whose HOME to write under - a path, `null` for none, omitted for this process's. A `HomeArg`, so a
   * test says which home it means rather than moving the process-wide HOME (`./home.ts`).
   */
  home?: HomeArg;
  /** The tree's identity: the directory name and the marker's `version`. Defaults to this build's. */
  version?: string;
  /** Where a machine with no writable home puts it. Defaults to this run's temp dir. */
  fallbackRoot?: () => string;
  /** Where the lines go when it cannot be done quietly. Defaults to `console.error`. */
  say?: (line: string) => void;
  /**
   * Is the tree readable ONLY by this process's own Deno? Defaults to `Deno.build.standalone`, which is the
   * exact test for "the tree is embedded-only" - and it is an OPTION only so a test can reach the arm, which
   * no source run on a developer machine can.
   */
  embeddedOnly?: boolean;
}

/** A candidate root, resolved only if it is reached: making the temp dir for nothing leaves it behind. */
interface Candidate {
  /** The directory the version directory goes under. */
  dir: () => string;
  /** How to name it in a line, to a person. */
  what: string;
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
 * a process killed mid-write therefore leaves a directory the next start REPLACES rather than trusts.
 *
 * The rename can lose a race with a second loom writing the same version - two processes, one version and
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

/**
 * Where a copy may go, in the order it is tried. The home first - persistent, and outside every sweep - and
 * the run's temp dir second, which is real for as long as anything started from it can be.
 */
function candidates(opts: SystemPathOptions): Candidate[] {
  const out: Candidate[] = [];
  const home = homeOf(opts.home);
  if (home !== undefined) {
    out.push({
      dir: () => join(home, ".loom", "state", STATE),
      what: "under " + join(home, ".loom", "state"),
    });
  }
  const fallback = opts.fallbackRoot ?? makeRunTmpDir;
  out.push({
    dir: () => join(fallback(), STATE),
    what: "in this run's temp dir (" +
      (home === undefined ? "there is no HOME" : home + " could not be written") + ")",
  });
  return out;
}

/**
 * WHAT A PERSON IS TOLD when the tree is where no other process can read it. It names the EMBEDDED path,
 * because that is the path the prompt is about to advertise and the path in the failure they will see, and
 * it says what will not work rather than leaving a launch to die with `Module not found` and nobody to
 * explain it. The precedent for saying it in one line, at the moment it is known, with the compiled case
 * called out as a dead end, is `loom/repl/repl.ts` and the child it cannot spawn.
 */
function embeddedNote(embedded: string, why: string): string {
  return "[loom] the system library could not be written out to a real directory (" + why + "). " +
    "A COMPILED loom reads it ONLY through its own embedded filesystem, at " + embedded +
    ", which no " +
    "other process can open: this loom still lists the entries, and every `read` of one from a repl, and " +
    "every MCP server under it (the file viewer, the task board, the app server), will fail with " +
    "NotFound or Module not found for that path. Give loom a writable HOME, or install the BUNDLE " +
    "(install.sh --flavor=bundle), which carries the tree as real files.";
}

/**
 * THE SYSTEM LIBRARY, as a path other processes can read. `rel` is a path from the artifact's root that must
 * live under `loom/` - in practice `loom/library/`, the one thing anybody asks for.
 *
 * A checkout or a bundle already has a real one, so that is what comes straight back and nothing is copied.
 * A COMPILED artifact does not, so its `loom/` tree is mirrored under the state root and the same `rel`
 * INSIDE THE COPY comes back: the path the prompt names, the path `search` is pointed at, and the path an
 * agent hands a `deno run`.
 *
 * Never throws. A tree that cannot be written out is a loom whose own reading still works, which is
 * strictly better than refusing to start - and the line it prints is the difference between that and a
 * launch that dies for no stated reason.
 */
export function systemPath(rel: string, opts: SystemPathOptions = {}): string {
  if (!(opts.embeddedOnly ?? Deno.build.standalone)) return rootPath(rel);
  const tree = treeOf(rel);
  /** What a checkout or a bundle would answer with: the path the prompt advertises, before any of this. */
  const real = rootPath(rel);
  /** The tree the artifact carries, and the thing that gets mirrored. */
  const embedded = rootPath(tree);
  const say = opts.say ?? ((line: string) => console.error(line));
  const version = opts.version ?? VERSION;
  /**
   * The same path inside the mirror, spelled the way `rel` was: a DIRECTORY keeps its trailing slash,
   * because `BUILTIN_DIR` is a directory and every caller joins onto it. Asked of `join` rather than
   * assumed - it keeps the separator, so appending another one made `.../loom/library//`.
   */
  const inside = (dir: string) => {
    const path = join(dir, rel);
    return rel.endsWith("/") && !path.endsWith("/") ? path + "/" : path;
  };

  let files: EmbeddedFile[];
  let digest: string;
  try {
    files = embeddedTree(embedded);
    digest = digestOf(files);
  } catch (e) {
    say(embeddedNote(real, "its own tree could not be read: " + reason(e)));
    return real;
  }

  const failed: string[] = [];
  for (const candidate of candidates(opts)) {
    try {
      const dir = join(candidate.dir(), version);
      if (current(dir, tree, digest)) return inside(dir);
      write(dir, tree, files, version, digest);
      // A FALLBACK IS NOT SILENT: it is a working loom whose system library lives somewhere the OS or the
      // next sweep can take away, and that is a fact about this machine rather than a detail.
      if (candidate.what.startsWith("in this run's")) {
        say("[loom] the system library is at " + inside(dir) + " " + candidate.what + ".");
      }
      return inside(dir);
    } catch (e) {
      failed.push(candidate.what + ": " + reason(e));
    }
  }
  say(embeddedNote(real, "nowhere would take it - " + failed.join("; ")));
  return real;
}
