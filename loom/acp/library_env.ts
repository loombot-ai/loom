// THE LIBRARY A `loom acp` SESSION READS, FROM THE ENVIRONMENT — because an ACP client has no field for one,
// and an evaluation that swaps the library (a candidate system library, a task's skills) must not need an
// adapter to do it.
//
//   LOOM_SYSTEM_LIBRARY   the system root: its README is preloaded and its entries are LISTED in the prompt.
//                         A candidate library under evaluation goes here. Default: loom's own.
//   LOOM_EXTRA_LIBRARY    more roots, `:`-separated (a task's skills folder, a benchmark's tools entry). Each
//                         entry folder in them is added to the system library, so it is LISTED like one of
//                         loom's own — the user root is only NAMED in the prompt, and an entry there is found
//                         only by searching (measured on BrowseComp-Plus).
//   LOOM_LIBRARY          the user library (`--library`), the one writable root.
//
// With extras, the system library is COMPOSED into a fresh directory: the base's README and entries copied,
// then each extra entry (a folder holding one of `FOLDER_ENTRY_FILES`: our two entry files, or another
// ecosystem's skill file — a folder holding only that one gets it copied to README.md, since only our two names
// are listed). A copy, not links: the listing skips a
// symlinked folder. When the base is loom's own, the composed tree sits at `<dir>/loom/library` with loom's
// other folders linked beside it, so the tree's programs that import across it (`file-viewer` ->
// `../../markdown`) still resolve.
import { basename, dirname, join } from "@std/path";
import { copy } from "@std/fs/copy";
import { BUILTIN_DIR, FOLDER_ENTRY_FILES } from "../library.ts";
import { ENTRY_FILES, README_FILE } from "../entry_files.ts";

// The foreign skill file is never written out here: `FOLDER_ENTRY_FILES` (`../library.ts`) carries it, assembled,
// because `tools/entry_file_gate.ts` keeps that whole name out of this tree as one of OUR retired names.
const ENTRY = FOLDER_ENTRY_FILES;
const FOREIGN = FOLDER_ENTRY_FILES.filter((n) => !(ENTRY_FILES as readonly string[]).includes(n));

function isEntry(dir: string): boolean {
  return ENTRY.some((f) => {
    try {
      return Deno.statSync(join(dir, f)).isFile;
    } catch {
      return false;
    }
  });
}

function dirs(root: string): string[] {
  try {
    return [...Deno.readDirSync(root)]
      .filter((e) => (e.isDirectory || e.isSymlink) && !e.name.startsWith("."))
      .map((e) => join(root, e.name))
      .filter((p) => {
        try {
          return Deno.statSync(p).isDirectory;
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

export interface ComposedLibrary {
  /** The system root to run with, or undefined for loom's own unchanged. */
  systemLibraryDir?: string;
  /** Entry folders added from the extra roots, by name. */
  added: string[];
  /** A sentence per extra entry that could not be added (a name already taken, no entry file). */
  skipped: string[];
  /** The scratch directory the composed copy lives in, when there is one: the caller removes it at exit. */
  scratch?: string;
}

export async function composeSystemLibrary(
  base: string | undefined,
  extras: string[],
  scratch: () => Promise<string>,
): Promise<ComposedLibrary> {
  const baseDir = (base ?? BUILTIN_DIR).replace(/\/+$/, "");
  if (!extras.length) {
    return { systemLibraryDir: base ? baseDir : undefined, added: [], skipped: [] };
  }
  const top = await scratch();
  const own = !base || baseDir === BUILTIN_DIR.replace(/\/+$/, "");
  const out = own ? join(top, "loom", "library") : join(top, "library");
  await Deno.mkdir(out, { recursive: true });
  if (own) {
    // loom's other top-level folders beside the copy, linked, so cross-tree imports resolve.
    const loomDir = dirname(baseDir);
    for (const p of dirs(loomDir)) {
      if (basename(p) === "library") continue;
      await Deno.symlink(p, join(top, "loom", basename(p))).catch(() => {});
    }
    for (const e of Deno.readDirSync(loomDir)) {
      if (e.isFile) {
        await Deno.symlink(join(loomDir, e.name), join(top, "loom", e.name)).catch(() => {});
      }
    }
  }
  // The base, whole: its own files (README.md, TREE.json, ...) and every folder.
  for (const e of Deno.readDirSync(baseDir)) {
    await copy(join(baseDir, e.name), join(out, e.name), { overwrite: true });
  }
  const added: string[] = [];
  const skipped: string[] = [];
  for (const root of extras) {
    const candidates = isEntry(root) ? [root] : dirs(root);
    for (const src of candidates) {
      const name = basename(src);
      if (!isEntry(src)) {
        skipped.push(`${src}: no ${ENTRY.join(", ")}`);
        continue;
      }
      const dest = join(out, name);
      try {
        Deno.statSync(dest);
        skipped.push(`${src}: an entry named ${name} is already in the system library`);
        continue;
      } catch { /* free */ }
      await copy(src, dest);
      const has = (f: string) => {
        try {
          return Deno.statSync(join(dest, f)).isFile;
        } catch {
          return false;
        }
      };
      const foreign = FOREIGN.find(has);
      if (!ENTRY_FILES.some(has) && foreign) {
        await Deno.copyFile(join(dest, foreign), join(dest, README_FILE));
      }
      added.push(name);
    }
  }
  return { systemLibraryDir: out, added, skipped, scratch: top };
}
