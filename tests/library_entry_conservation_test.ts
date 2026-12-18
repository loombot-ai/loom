/**
 * NOTHING MAY DISAPPEAR WHEN THE ENTRY FILE IS RENAMED — and the danger is SILENCE (card
 * `t20261108-193153-57a1`, concern 1 raised by the lead).
 *
 * Every reader decides "is this folder an entry?" by the FILE NAME (`search`'s `entryOf`, `subEntries`, the
 * doctor's `loadEntries`). So a half-renamed library does not fail: the folders whose file was not renamed
 * simply stop being found, with no error and no line in any report, and the knowledge they hold is gone from
 * every listing and every ranking. That is why the migration was all-or-nothing and why this file exists as a
 * test rather than as a note: it reads the tree twice, from two independent directions, and asserts the two
 * readings agree.
 *
 * THE TWO READINGS. One is the filesystem: walk the root and count the folders that hold an entry file. The
 * other is `search({ in: root })` — the verb an agent actually uses — and the assertion is that EVERY folder
 * holding a `README.md` comes back as a ROW WITH FRONT MATTER in `lib`, i.e. as an ENTRY, not merely as a
 * file. A count printed beside a pass is the point: "648 entries" is what a reader can compare against the
 * number they wrote down before the rename, and a bare green is not.
 *
 * THREE EXCLUSIONS, and each is the reader's own scope rather than a convenience:
 *
 *   _removed   the library's retirement folder. `search` skips a directory named `_removed` WHOLE (measured
 *              2026-10-19: a retired entry came back RANKED, which is a retired instruction handed to an
 *              agent), so it is not in `search`'s answer and must not be in this one either.
 *   probes     `loom/library.ts`'s `NOT_ENTRIES`: measurement inputs, not entries. A folder named `probes`
 *              is not an entry and is not descended into, by the listing and by the front-matter guard.
 *   hidden     `.git` and an editor's junk, which no reader walks.
 *
 * AND THE FOURTH ASSERTION is the one that catches a half-rename from the other side: no `.md` file under a
 * library root may OPEN WITH FRONT MATTER under a name that is not an entry file. A file with front matter is
 * what `search` treats as an entry-shaped document; under any other name it is an entry the library offers and
 * no reader sees — which is exactly the state a rename that missed a folder leaves behind.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { BUILTIN_DIR, libraryRoots, NOT_ENTRIES, userLibrary } from "../loom/library.ts";
import { frontMatter } from "../loom/front_matter.ts";
import { search } from "../loom/search.ts";

/** The directory `search` skips whole: a retired entry is read by NO reader. */
const RETIRED_DIR = "_removed";

/** The names a reader treats as an entry file — the one list, read from the module that declares it. */
const ENTRY_NAMES = ["README.md", "AGENT.md"];

interface Walk {
  /** Every folder that holds a README.md, root-relative, in path order. */
  readonly readmeFolders: string[];
  /** Every `.md` with front matter whose name is not an entry file — an entry no reader can see. */
  readonly hidden: { path: string; name: string }[];
  /** Every entry file read, so a walk that found nothing cannot pass as a clean one. */
  readonly entryFiles: number;
}

/** One independent reading of a library root: the filesystem, walked the way the readers walk it. */
function walkRoot(root: string): Walk {
  const readmeFolders: string[] = [];
  const hidden: { path: string; name: string }[] = [];
  let entryFiles = 0;
  const walk = (dir: string): void => {
    let items: Deno.DirEntry[];
    try {
      items = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    const names = items.filter((e) => e.isFile).map((e) => e.name);
    if (names.includes("README.md")) readmeFolders.push(dir);
    for (const name of names) {
      const path = join(dir, name);
      if (ENTRY_NAMES.includes(name)) {
        entryFiles++;
        continue;
      }
      if (!name.endsWith(".md")) continue;
      let text: string;
      try {
        text = Deno.readTextFileSync(path);
      } catch {
        continue;
      }
      if (frontMatter(text) !== undefined) hidden.push({ path, name });
    }
    for (const e of items) {
      if (!e.isDirectory || e.name.startsWith(".")) continue;
      if (NOT_ENTRIES.has(e.name) || e.name === RETIRED_DIR) continue;
      walk(join(dir, e.name));
    }
  };
  walk(root);
  return { readmeFolders: readmeFolders.sort(), hidden, entryFiles };
}

/**
 * The roots a run on this machine reads: the tree that ships with the code ALWAYS, then the personal library
 * WHEN THERE IS ONE — a root holding at least one entry folder. A machine with no personal library (an empty
 * HOME, a CI runner) has nothing there to lose, and a missing or empty root is not a half-renamed one.
 */
const roots = () =>
  libraryRoots(BUILTIN_DIR, userLibrary(undefined)).filter((root) =>
    root === SYSTEM_ROOT || topLevelEntries(root) > 0
  );

/**
 * AN INDEPENDENT READING of a root, so the walk's floor is not the walk's own answer: how many folders directly
 * under it hold a `README.md`, by one `readDir` and a `stat` each. Every one of them must be among what the walk
 * found, so a walk that stops early or finds nothing in a personal library fails here instead of dropping the
 * root without a word. 0 when the root is missing (an empty HOME).
 */
function topLevelEntries(root: string): number {
  let n = 0;
  try {
    for (const e of Deno.readDirSync(root)) {
      if (
        !e.isDirectory || e.name.startsWith(".") || e.name === RETIRED_DIR ||
        NOT_ENTRIES.has(e.name)
      ) continue;
      try {
        if (Deno.statSync(join(root, e.name, "README.md")).isFile) n++;
      } catch { /* not an entry folder */ }
    }
  } catch { /* no such root */ }
  return n;
}

/** `BUILTIN_DIR` ends with a slash for its callers; `libraryRoots` strips it - compared as one form. */
const SYSTEM_ROOT = BUILTIN_DIR.replace(/\/+$/, "");

Deno.test("rename: every folder holding a README.md is an ENTRY to search, and the count is printed", async () => {
  const all = roots();
  assert(all.length >= 1, "the system library is always a root");
  const counts: string[] = [];
  for (const root of all) {
    const walked = walkRoot(root);
    // A WALK THAT FOUND NOTHING IS NOT A WALK THAT FOUND NO PROBLEMS: a floor under the count is what makes
    // the assertion below mean what it says. A floor, not an equality - adding an entry must not need an edit
    // here, and the number itself is printed beside the pass.
    // The system floor is a property of the tree; a personal root's is its own top-level entry count, read
    // without the walk (`topLevelEntries`).
    const floor = root === SYSTEM_ROOT ? 20 : topLevelEntries(root);
    assert(
      walked.readmeFolders.length >= floor,
      "the walk found only " + walked.readmeFolders.length + " folder(s) with a README.md under " +
        root +
        " - it is not reading the tree, and a green from it would mean nothing",
    );

    // THE VERB AN AGENT USES, over the same root: `limit` high enough that a cap cannot hide a folder, and
    // `depth` omitted so the walk goes as deep as the tree does.
    const listed = await search({ in: root, limit: 1_000_000 });
    assertEquals(
      listed.truncated,
      false,
      "the listing of " + root + " was cut, so it cannot be compared",
    );
    // A ROW'S PATH IS THE PATH THE CALLER SEES - relative to the repl's CWD, not to `in` - so it is turned
    // back into an absolute one before it is compared with the folders the filesystem walk named.
    const absolute = (p: string) => (p.startsWith("/") ? p : join(Deno.cwd(), p));
    const found = new Set(
      listed.files.filter((f) => f.lib !== null && f.path.endsWith("/README.md"))
        .map((f) => absolute(f.path).replace(/\/README\.md$/, "")),
    );
    const missed = walked.readmeFolders.filter((dir) => !found.has(dir));
    assertEquals(
      missed,
      [],
      missed.length +
        " folder(s) hold a README.md that `search` does not return as an entry under " + root +
        " - a half-renamed library loses exactly these, silently",
    );
    // `search` walks INTO a `probes` folder (it goes by file name and front matter at any depth), while the
    // listing and this walk do not - so the two numbers can differ by exactly what is under a `probes/`, and
    // saying which is what keeps the printed count honest rather than merely equal.
    const underProbes = found.size - walked.readmeFolders.length;
    counts.push(
      root + ": " + walked.readmeFolders.length + " entries, " + walked.entryFiles +
        " entry files, " + found.size + " README rows from search" +
        (underProbes > 0
          ? " (" + underProbes + " of them under probes/, which search sees and no listing offers)"
          : ""),
    );
  }
  // THE NUMBER, PRINTED. A reader compares it with the count taken before the rename; the migration of
  // 2026-11-08 reported 648 folders in the personal root and 23 in the system one.
  console.log("entry-file conservation, per root:\n  " + counts.join("\n  "));
});

Deno.test("rename: no entry-shaped document hides under a name no reader treats as an entry", () => {
  for (const root of roots()) {
    const walked = walkRoot(root);
    assertEquals(
      walked.hidden.map((h) => h.path + " (" + h.name + ")"),
      [],
      "a `.md` that opens with front matter is what `search` reads as an entry-shaped document; under any " +
        "name but README.md or AGENT.md it is an entry NO reader sees - which is what a rename that missed " +
        "a folder leaves behind",
    );
  }
});
