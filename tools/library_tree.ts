/**
 * THE MECHANICAL CHECK BEFORE AND AFTER A MOVE (Xiaohu, 2026-10-18): "搬动是最容易悄悄丢东西的动作, 而
 * '丢了一条'不该靠人眼发现" — before: 368 entries at the root; after: what is left at the root PLUS what
 * each category folder holds must still be 368. And it has to catch the two ways a move goes wrong that a
 * count alone does not: an entry moved TWICE, and an entry moved HALF (its files went different ways).
 *
 *   deno task library:tree snapshot     # record the current tree as the baseline
 *   deno task library:tree verify       # every baseline entry exists EXACTLY ONCE, with the same bytes
 *
 * WHAT COUNTS, the rule `subEntries` (loom/library.ts) and `search` share: a folder holding an entry file
 * (`README.md`, or an `AGENT.md` beside code) is an entry, at the root or inside a category; a folder with
 * neither is not an entry and is not descended
 * into; and a CATEGORY is a root folder that holds its own entry file AND holds entries of its own. The
 * 368 is the count of ENTRY FOLDERS that are not categories, so the category folder a batch creates is
 * reported beside the number rather than inside it.
 *
 * WHERE THE BASELINE LIVES, and why it is not committed: BESIDE THE LIBRARY IT DESCRIBES - a snapshot
 * of the personal library cannot live in this repo, because that library is not in git, is written by
 * every agent on the machine, and moves WHILE a batch is in flight. Measured 2026-10-18: a sibling wrote
 * `loom-trace-segments` at 17:38 and the run that started at 17:40 read `before 369, now 370`. A
 * committed baseline is stale within minutes, and `verify` against one is red for a reason that is not a
 * loss - so the snapshot is taken IN THE SAME BREATH as the move, and `--apply` reads the same default
 * (`--baseline`, default `<the library's parent>/library-tree.tsv`; for the default library, that is
 * `~/.loom/library-tree.tsv`).
 *
 * WHAT A LOST NAME MEANS: MISSING / TWICE / LOST FILE / CHANGED name an entry the baseline had that the
 * tree no longer has, has twice, or has with different bytes. This tool cannot tell a deliberate
 * deletion from a loss, so it NAMES it and a human judges. The last committed baseline (2026-10-18) was
 * missing two names: `compiled-door-cannot-run-the-shipped-apps`, deleted on purpose on 2026-10-19 (card
 * cba7, its subject was fixed), and `deno-task-fast-is-the-inner-loop`, which left no trace in either
 * repo or on the board - the shape this check exists to put in front of someone. NOTHING IN THE REPO RUNS
 * IT, on purpose: it is not in `deno task check`, not in the hooks and not in CI. `deno task library:tree`
 * is a hand-run door for a move (tools/AGENT.md lists it as one).
 *
 * WHY IT CATCHES A HALF MOVE: a move that left a file behind still makes the old folder an entry, so the
 * name appears twice — 369 — and `verify` names both paths. A second move of the same entry leaves the
 * first category's folder without its member, which `verify` reports as MISSING at that path.
 *
 * A HALF-`RENAME` IS A DIFFERENT FAILURE, and this tool cannot see it (2026-11-08, card
 * t20261108-193153-57a1): when the entry file was renamed, a folder whose file was not renamed simply
 * stopped being an entry, so the count DROPS rather than naming a duplicate - and this tool reports that
 * as MISSING. That is why the rename has its own gates: `tools/entry_file_gate.ts` reds on the retired
 * name, and `tests/library_entry_conservation_test.ts` asserts that every folder holding a README is
 * found by `search`.
 */

import { ENTRY_FILES } from "../loom/entry_files.ts";
import { subEntries } from "../loom/library.ts";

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
  /** What `subEntries(library)` returns: one row per entry FOLDER, so a category is one row — the number
   *  the prompt's list of system entries has, and the number that must not change across a move. */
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

/**
 * The baseline's home: BESIDE THE LIBRARY IT DESCRIBES, following `--library` - a COPY is a legitimate
 * subject (the loombot batch was rehearsed on one, with `--baseline <copy>.tsv`). So the rule is one
 * line: the snapshot of a library is its sibling, `<the library's parent>/library-tree.tsv`; for the
 * default library that is `~/.loom/library-tree.tsv`. Nothing a run does by default lands in a
 * checkout.
 */
export function defaultBaseline(library: string): string {
  const dir = library.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
  return (dir || ".") + "/library-tree.tsv";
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
    rootListing: subEntries(library).length,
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
  const head = [
    "entries (not counting the category folders): before " + before.total + ", now " + after.total +
    (before.total === after.total ? "  — the number holds" : "  — THE NUMBER MOVED"),
    "root listing lines: before " + before.rootListing + ", now " + after.rootListing +
    "  (a category takes one line where its members took " +
    (before.rootListing - after.rootListing - after.categories.length +
      before.categories.length) +
    ")",
    "categories: " +
    (after.categories.map((c) => c.name + " (" + c.members + " members)").join(", ") || "none"),
  ];
  // HOW OLD THE BASELINE IS COMES FIRST, when the snapshot carries its own date: that is the question a
  // reader of a red actually has, and the answer decides whether the red is a loss or the library moving.
  if (before.as_of) head.unshift("baseline taken " + before.as_of);
  lines.unshift(...head);
  if (movedFromTo.length) {
    lines.push(
      "moved      " + movedFromTo.length + " entries: " + movedFromTo.slice(0, 4).join(", ") +
        (movedFromTo.length > 4 ? " …" : ""),
    );
  }
  if (lost.length) lines.push("LOST: " + lost.join(", "));
  if (ok && lines.length === head.length) {
    lines.push("every entry exists exactly once, with every file unchanged");
  }
  return { ok, lines };
}

/**
 * The baseline on disk: ONE LINE PER ENTRY — `name<TAB>dir<TAB>rel:hash rel:hash…`. Plain text, so the
 * repo's formatter leaves it alone, and diffable, so a move that changes what a folder holds is visible
 * in the commit rather than hidden inside a JSON blob. (Writing it as .json was the first attempt and
 * `deno fmt --check` refused it: this repo formats JSON and markdown — and formatting the README.md also
 * ate the `*` in `loom/markdown/*`, which is why the bytes are handed over as .txt.)
 */
export function manifest(tree: Tree): string {
  // The header carries the numbers the entries alone cannot reproduce — the entry count and the root
  // listing (one line per entry FILE, so a folder with a README.md AND an AGENT.md takes two) — so
  // "before" is a reading, not whatever the tree happens to say now.
  // `as_of` rides in the same header line: it is the ONE fact that makes a red readable, because a
  // verdict against a week-old baseline is the library moving on rather than a move losing something.
  return "# entries=" + tree.total + " rootListing=" + tree.rootListing +
    (tree.as_of ? " as_of=" + tree.as_of : "") + "\n" + tree.entries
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
  let asOf = "";
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (line.startsWith("# ")) {
      // EVERY FIELD IS OPTIONAL AND NONE IS INVENTED: the old code read `Number(null[1] ?? 0)`, so a
      // second comment line zeroed `total` and replaced the baseline listing count with the LIVE one -
      // a wrong "before" that still printed as an unchanged number.
      const e = line.match(/entries=(\d+)/);
      const r = line.match(/rootListing=(\d+)/);
      const a = line.match(/as_of=(\S+)/);
      if (e) total = Number(e[1]);
      if (r) listing = Number(r[1]);
      if (a) asOf = a[1];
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
    as_of: asOf,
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
  const baseline = flag("--baseline", defaultBaseline(library));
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
    let text: string;
    try {
      text = await Deno.readTextFile(baseline);
    } catch {
      // A MISSING BASELINE IS THE NORMAL FIRST STATE, not a crash: say what to run instead.
      console.log(
        "no baseline at " + baseline + " - take one first:" +
          "\n  deno task library:tree snapshot     # " + library + " as it is now",
      );
      Deno.exit(1);
    }
    const before: Tree = parseManifest(text, library, tree.rootListing);
    const v = compare(before, tree);
    console.log(v.lines.join("\n"));
    if (!v.ok) Deno.exit(1);
  }
}
