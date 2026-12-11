/**
 * THE SYSTEM LIBRARY AS A BUILD SEES IT: `loom/library` IS THE TREE, AND THE TARBALL NAMES ITS DIGEST.
 *
 * THE PIN IS GONE (2026-12-11, card 212f). Until this card the entry folders' one source was a committed
 * pin into the public repo `loombot-ai/library`, fetched into a cache and staged into every build from
 * THERE. The tree in this repository held only the folders loom RUNS, so "the system library" was two
 * places, and the two had already drifted in nine files when the pin was written.
 *
 * WHAT REPLACED IT: every entry folder is IN `loom/library` (tracked, reviewed, part of a commit), the
 * public repo is a PUBLICATION MIRROR of that tree written by `tools/hooks/pre-push`'s companion
 * (`deno task library:mirror`), and a build stages from the tree it has. So the question this file answers
 * is only one: does an artifact carry the bytes this tree holds?
 *
 * THE RECORD A TARBALL CARRIES (`TREE.json`, inside the tarball, not in the repo) is a file list with one
 * sha256 per file and ONE digest over them - the shape the pin's `PIN.json` had - and `verifyLibraryTree`
 * recomputes all of it from the UNPACKED bytes, so a bundle cannot carry a library nobody reviewed. It
 * names no commit: the bytes ARE the record, and the release's own commit says which tree they came from.
 */
import { join } from "@std/path";

/** The path `loom/library.ts` reads, relative to the repo root (`RUNTIME_FILES` `LIBRARY`). */
export const LIBRARY = "loom/library";
/** The record a shipped bundle carries about the library inside it: inside the tarball, invisible to readers. */
export const RECORD_OUT = LIBRARY + "/TREE.json";
/** The record's file name at a library root - what `verifyLibraryTree` reads. */
export const RECORD_NAME = "TREE.json";

/** One file's bytes, as a digest: the unit everything here compares. */
export interface FileDigest {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** Where messages go, so a test can capture one. */
export type Log = (line: string) => void;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // A copy, so the digest takes a plain ArrayBuffer: a Uint8Array parameter is typed over ArrayBufferLike,
  // which WebCrypto refuses.
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Every FILE under a directory, as sorted root-relative paths. No symlink is followed: a link into another
 * checkout is not this tree.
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

/** One digest over a file list: `<path>\0<sha256>\n` per row, sorted - the shape the record carries. */
export async function treeDigest(files: readonly FileDigest[]): Promise<string> {
  const text = files.map((f) => f.path + "\0" + f.sha256 + "\n").sort().join("");
  return await sha256Hex(new TextEncoder().encode(text));
}

/** Every depth-1 FOLDER under a library root, sorted - the tree is the list, so nothing can fall behind it. */
export async function foldersIn(root: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(root)) if (e.isDirectory) out.push(e.name);
  return out.sort();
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

/** What a stage's library is, as the build reports it. */
export interface StagedLibrary {
  readonly folders: readonly string[];
  readonly files: readonly FileDigest[];
  readonly digest: string;
}

/** What a record said, and how a tree compared with it. */
export interface TreeRecord {
  readonly folders: readonly string[];
  readonly files: readonly FileDigest[];
  readonly digest: string;
}

/** The record text an artifact carries: the file list, its digest, and nothing that can go stale. */
export function recordText(
  folders: readonly string[],
  files: readonly FileDigest[],
  digest: string,
): string {
  return JSON.stringify(
    {
      note:
        "the library this artifact carries, by its own bytes: every file under the folders below, one sha256 each," +
        " and one digest over them. `deno run -A tools/library_embed.ts --verify <dir>` re-reads it.",
      folders: [...folders],
      digest,
      files,
    },
    null,
    2,
  ) + "\n";
}

/**
 * STAGE THE LIBRARY INTO A BUILD, and write the record the tarball carries.
 *
 * FROM THE TREE THIS CHECKOUT HOLDS, and there is nowhere else it could come from now: `loom/library` is
 * the system library. A stage's copy of the library is replaced wholesale, so a stale file cannot survive
 * under its own name.
 */
export async function stageLibrary(stage: string, log: Log = () => {}): Promise<StagedLibrary> {
  const from = join(new URL("../", import.meta.url).pathname, LIBRARY);
  const to = join(stage, LIBRARY);
  const folders = await foldersIn(from);
  const files = await treeFiles(from, folders);
  const digest = await treeDigest(files);
  await Deno.remove(to, { recursive: true }).catch(() => {});
  await Deno.mkdir(to, { recursive: true });
  for (const folder of folders) {
    for (const path of await filesUnder(join(from, folder))) {
      const bytes = await Deno.readFile(join(from, folder, path));
      const dest = join(to, folder, path);
      await Deno.mkdir(join(dest, ".."), { recursive: true });
      await Deno.writeFile(dest, bytes);
    }
  }
  for (const name of await filesUnderRoot(from)) {
    const bytes = await Deno.readFile(join(from, name));
    await Deno.writeFile(join(to, name), bytes);
  }
  await Deno.writeTextFile(join(stage, RECORD_OUT), recordText(folders, files, digest));
  log(
    "  library:  " + folders.length + " folder(s), " + files.length + " file(s), digest " +
      digest.slice(0, 12),
  );
  return { folders, files, digest };
}

/** The library root's OWN files (README.md, AGENT.md, build_step.ts): the ones that are not under a folder. */
export async function filesUnderRoot(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) if (e.isFile) out.push(e.name);
  return out.sort();
}

/**
 * VERIFY A LIBRARY ROOT AGAINST THE RECORD IT CARRIES - the stage, the unpacked tarball, a shipped
 * artifact: one function, because the question is the same in all three places.
 */
export async function verifyLibraryTree(root: string): Promise<{
  readonly record: TreeRecord;
  readonly drift: Drift;
  readonly digest: string;
}> {
  const path = join(root, RECORD_NAME);
  let record: { folders?: unknown; files?: unknown; digest?: string };
  try {
    record = JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    throw new Error(
      "no " + path + " (" + (e as Error).message +
        "): this library root does not record its own bytes, so nothing can check that an artifact carries" +
        " the library it claims.",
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
    record: {
      folders: (Array.isArray(record.folders) ? record.folders : []) as string[],
      files: want,
      digest: String(record.digest ?? ""),
    },
    drift,
    digest,
  };
}

// A VERIFIER THAT CAN BE ASKED FROM A SHELL, because the record travels inside a tarball and a reader there
// has no build script: `deno run -A tools/library_embed.ts --verify <library root>`.
if (import.meta.main) {
  const argv = Deno.args;
  if (argv[0] !== "--verify" || argv.length < 2) {
    console.error("usage: deno run -A tools/library_embed.ts --verify <library root>");
    Deno.exit(2);
  }
  const { record, drift, digest } = await verifyLibraryTree(argv[1]);
  if (digest !== record.digest || !clean(drift)) {
    console.error(
      "NOT the bytes its record names: digest " + digest.slice(0, 12) + " vs recorded " +
        record.digest.slice(0, 12),
    );
    console.error(JSON.stringify(drift).slice(0, 2000));
    Deno.exit(1);
  }
  console.log(
    "clean: " + record.files.length + " file(s) over " + record.folders.length +
      " folder(s), digest " + digest.slice(0, 12),
  );
}
