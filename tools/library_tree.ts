/**
 * THE MECHANICAL CHECK BEFORE AND AFTER A MOVE (Xiaohu, 2026-10-18): "搬动是最容易悄悄丢东西的动作, 而
 * '丢了一条'不该靠人眼发现" — before: 368 entries at the root; after: what is left at the root PLUS what
 * each category folder holds must still be 368. And it has to catch the two ways a move goes wrong that a
 * count alone does not: an entry moved TWICE, and an entry moved HALF (SKILL.md went, MEMORY.md stayed).
 *
 *   deno task library:tree snapshot     # record the current tree as the baseline
 *   deno task library:tree verify       # every baseline entry exists EXACTLY ONCE, with the same bytes
 *
 * WHAT COUNTS, read off `listEntries` (loom/library.ts): a folder holding `SKILL.md` or `MEMORY.md` is an
 * entry, at the root or inside a category; a folder with neither is not an entry and is not descended
 * into; and a CATEGORY is a root folder that holds its own entry file AND holds entries of its own. The
 * 368 is the count of ENTRY FOLDERS that are not categories, so the category folder a batch creates is
 * reported beside the number rather than inside it.
 *
 * WHY IT CATCHES A HALF MOVE: a leftover `MEMORY.md` still makes the old folder an entry, so the name
 * appears twice — 369 — and `verify` names both paths. A second move of the same entry leaves the first
 * category's folder without its member, which `verify` reports as MISSING at that path.
 */

import { ENTRY_FILES } from "../loom/entry_files.ts";
import { listEntries } from "../loom/library.ts";

export interface TreeEntry {
  name: string;
  /** Relative to the library root: the entry's own folder. */
  dir: string;
  /** Every file in the folder, hashed, so a move that loses one line of one file is not a move. */
  files: Record<string, string>;
}

export interface Tree {
  as_of: string;
  library: string;
  /** Entry folders that are not categories — the number that must not change across a move. */
  total: number;
  /** Root folders that hold their own entry file AND hold entry folders of their own. */
  categories: { name: string; members: number }[];
  /** What `listEntries(library)` returns: one line per entry FILE, so a category is one line. */
  rootListing: number;
  entries: TreeEntry[];
}

async function sha(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

async function folderFiles(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  async function walk(d: string, rel: string) {
    for await (const e of Deno.readDir(d)) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) await walk(d + "/" + e.name, r);
      else out[r] = await sha(await Deno.readFile(d + "/" + e.name));
    }
  }
  await walk(dir, "");
  return out;
}

async function holdsEntry(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const f of ENTRY_FILES) {
    try {
      await Deno.stat(dir + "/" + f);
      found.push(f);
    } catch { /* not this one */ }
  }
  return found;
}

export async function readTree(library: string): Promise<Tree> {
  const entries: TreeEntry[] = [];
  const categories: { name: string; members: number }[] = [];
  for await (const e of Deno.readDir(library)) {
    if (!e.isDirectory) continue;
    const dir = library + "/" + e.name;
    if ((await holdsEntry(dir)).length === 0) continue; // not an entry, and not descended into
    const members: TreeEntry[] = [];
    for await (const c of Deno.readDir(dir)) {
      if (!c.isDirectory) continue;
      const cdir = dir + "/" + c.name;
      if ((await holdsEntry(cdir)).length === 0) continue;
      members.push({ name: c.name, dir: e.name + "/" + c.name, files: await folderFiles(cdir) });
    }
    if (members.length) {
      categories.push({ name: e.name, members: members.length });
      entries.push(...members);
    } else {
      entries.push({ name: e.name, dir: e.name, files: await folderFiles(dir) });
    }
  }
  const total = entries.length;
  return {
    as_of: new Date().toISOString(),
    library,
    total,
    categories,
    rootListing: listEntries(library).length,
    entries: entries.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export interface Verdict {
  ok: boolean;
  lines: string[];
}

export function compare(before: Tree, after: Tree): Verdict {
  const lines: string[] = [];
  const movedFromTo: string[] = [];
  let ok = true;
  const nowByName = new Map<string, TreeEntry[]>();
  for (const e of after.entries) nowByName.set(e.name, [...(nowByName.get(e.name) ?? []), e]);
  const lost: string[] = [];
  for (const b of before.entries) {
    const at = nowByName.get(b.name) ?? [];
    if (at.length === 0) {
      ok = false;
      lost.push(b.name);
      lines.push("MISSING    " + b.name + " (was at " + b.dir + ", now nowhere)");
      continue;
    }
    if (at.length > 1) {
      ok = false;
      lines.push(
        "TWICE      " + b.name + " is at " + at.map((x) => x.dir).join(" AND ") +
          " — a half move (one entry file left behind) looks exactly like this",
      );
      continue;
    }
    const a = at[0];
    if (a.dir !== b.dir) movedFromTo.push(a.name + " -> " + a.dir);
    const moved = a.dir !== b.dir ? "  (moved " + b.dir + " -> " + a.dir + ")" : "";
    for (const [rel, hash] of Object.entries(b.files)) {
      const nowHash = a.files[rel];
      if (nowHash === undefined) {
        ok = false;
        lines.push("LOST FILE  " + b.name + "/" + rel + moved);
      } else if (nowHash !== hash) {
        ok = false;
        lines.push("CHANGED    " + b.name + "/" + rel + moved);
      }
    }
    const added = Object.keys(a.files).filter((r) => !(r in b.files));
    if (added.length) lines.push("GREW       " + b.name + " gained " + added.join(", ") + moved);
  }
  const beforeNames = new Set(before.entries.map((e) => e.name));
  for (const e of after.entries) {
    if (!beforeNames.has(e.name)) {
      ok = false;
      lines.push("UNEXPECTED " + e.name + " at " + e.dir + " — an entry the baseline never had");
    }
  }
  lines.unshift(
    "entries (not counting the category folders): before " + before.total + ", now " + after.total +
      (before.total === after.total ? "  — the number holds" : "  — THE NUMBER MOVED"),
    "root listing lines: before " + before.rootListing + ", now " + after.rootListing +
      "  (a category takes one line where its members took " +
      (before.rootListing - after.rootListing - after.categories.length +
        before.categories.length) +
      ")",
    "categories: " +
      (after.categories.map((c) => c.name + " (" + c.members + " members)").join(", ") || "none"),
  );
  if (movedFromTo.length) {
    lines.push(
      "moved      " + movedFromTo.length + " entries: " + movedFromTo.slice(0, 4).join(", ") +
        (movedFromTo.length > 4 ? " …" : ""),
    );
  }
  if (lost.length) lines.push("LOST: " + lost.join(", "));
  if (ok && lines.length === 3) {
    lines.push("every entry exists exactly once, with every file unchanged");
  }
  return { ok, lines };
}

/**
 * The baseline on disk: ONE LINE PER ENTRY — `name<TAB>dir<TAB>rel:hash rel:hash…`. Plain text, so the
 * repo's formatter leaves it alone, and diffable, so a move that changes what a folder holds is visible
 * in the commit rather than hidden inside a JSON blob. (Writing it as .json was the first attempt and
 * `deno fmt --check` refused it: this repo formats JSON and markdown — and formatting the SKILL.md also
 * ate the `*` in `loom/markdown/*`, which is why the bytes are handed over as .txt.)
 */
export function manifest(tree: Tree): string {
  // The header carries the two numbers the entries alone cannot reproduce — the root listing (one line
  // per entry FILE, so a folder with a SKILL.md AND a MEMORY.md takes two) and the library path — so
  // "before" is a reading, not whatever the tree happens to say now.
  return "# entries=" + tree.total + " rootListing=" + tree.rootListing + "\n" + tree.entries
    .map((e) =>
      [e.name, e.dir, Object.entries(e.files).map(([rel, h]) => rel + ":" + h).sort().join(" ")]
        .join("\t")
    )
    .join("\n") +
    "\n";
}

export function parseManifest(text: string, library: string, rootListing: number): Tree {
  const entries: TreeEntry[] = [];
  let total = 0;
  let listing = rootListing;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("# ")) {
      total = Number((line.match(/entries=(\d+)/) || [])[1] ?? 0);
      listing = Number((line.match(/rootListing=(\d+)/) || [])[1] ?? rootListing);
      continue;
    }
    const parts = line.split("\t");
    const name = parts[0];
    const dir = parts[1] ?? name;
    const map: Record<string, string> = {};
    for (const pair of (parts[2] ?? "").split(" ")) {
      if (!pair) continue;
      const at = pair.lastIndexOf(":");
      map[pair.slice(0, at)] = pair.slice(at + 1);
    }
    entries.push({ name, dir, files: map });
  }
  return {
    as_of: "",
    library,
    total: total || entries.length,
    categories: [],
    rootListing: listing,
    entries,
  };
}

if (import.meta.main) {
  const args = Deno.args;
  const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const library = flag("--library", (Deno.env.get("HOME") ?? "") + "/.loom/library");
  const baseline = flag("--baseline", "docs/library-tree.tsv");
  const tree = await readTree(library);
  if (args.includes("snapshot")) {
    await Deno.writeTextFile(baseline, manifest(tree));
    console.log(
      "baseline: " + tree.total + " entries, " + tree.rootListing + " root listing lines, " +
        (tree.categories.length
          ? tree.categories.length + " category folders"
          : "no category folders yet") +
        "\nwritten to " + baseline,
    );
  } else {
    const before: Tree = parseManifest(
      await Deno.readTextFile(baseline),
      library,
      tree.rootListing,
    );
    const v = compare(before, tree);
    console.log(v.lines.join("\n"));
    if (!v.ok) Deno.exit(1);
  }
}
