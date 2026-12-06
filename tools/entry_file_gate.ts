/**
 * THE RETIRED ENTRY-FILE GATE — the two file names that must never come back, and the `as_of` every entry
 * now carries.
 *
 * WHY IT EXISTS (card `t20261108-193153-57a1`, owner 2026-11-08). A library entry's own file used to be
 * either the SKILL file — "how to do something" — or the MEMORY file — "something a later run should know".
 * The boundary between those two is blurred in the entries themselves, so the name sometimes asserted a
 * FALSE type, and an agent selecting on it was misled by the thing it selected on. One file name replaced
 * both: `README.md`, what the entry is and how to USE it. What carried the selection job — WHEN TO READ THIS
 * — is `description`, and `tools/description_gate.ts` is the enforceable form of that move.
 *
 * A HALF-RENAMED LIBRARY LOSES ENTRIES SILENTLY, which is why this gate is one half of a pair: every reader
 * decides "is this folder an entry?" by the FILE NAME, so a folder whose file was not renamed simply stops
 * being found, with no error and no line in any report. `tests/library_entry_conservation_test.ts` is the
 * other half — it asserts the ENTRY COUNT and that every folder holding a README is found by `search`.
 *
 * THE NEEDLE IS ASSEMBLED (`word("SKILL")` below joins a stem to the extension), and that is the one detail
 * that lets this module forbid names it would otherwise contain: a gate that must exempt its own source is a
 * gate with a carve-out on the first day, and the carve-out is where the word comes back. Prose MAY name the
 * retired STEMS — a changelog entry or a rename's own explanation has to be able to say what was retired —
 * but the whole FILE NAME never comes back.
 *
 * WHICH FILES THIS READS is not decided here: the skip lists are `tools/retired_name_gate.ts`'s, imported
 * (git history, a person's runtime state, a lane's checkout, dependencies, wrangler's cache, build output,
 * captured rig evidence), plus two this gate adds and documents below. Two gates answering "which files are
 * this tree's own text" from two lists is how the two lists drift, and the day they disagree is the day one
 * of them goes quietly blind.
 *
 * NOTHING ELSE IS EXEMPT, and two of the leftovers are worth naming: `deno.lock` IS read (a lock file holds
 * specifiers, so a rename that missed it leaves the tree unresolvable), and the gym fixtures under `tasks/`
 * are read with their FILE NAMES checked, because a task that copies `fixture/<some entry file>` into a
 * machine's library would otherwise point at a file that is not there.
 */
import { join } from "@std/path";
import {
  findHqRoot,
  HQ_SKIP as BASE_HQ_SKIP,
  LOOM_SKIP as BASE_LOOM_SKIP,
  type Skip,
} from "./retired_name_gate.ts";
import { ENTRY_FILES } from "../loom/entry_files.ts";
import { frontMatter } from "../loom/front_matter.ts";
import { BUILTIN_DIR, libraryRoots, NOT_ENTRIES, userLibrary } from "../loom/library.ts";

/** The extension both retired names carried. */
const MD = "." + "md";
/** One retired name, ASSEMBLED from its stem: this module holds no copy of either whole name. */
const word = (stem: string): string => stem + MD;

/**
 * The two retired entry-file names, built rather than written: the stems plus the markdown extension the
 * library used to require.
 *
 * Exported so a test can PLANT one and watch this gate catch it — a gate that is only ever green on the tree
 * has proved nothing about the tree.
 */
export const RETIRED_ENTRY_FILES: readonly string[] = [word("SKILL"), word("MEMORY")];

/** The retired name as a PATTERN, for one line of text. Escaped, because a name here holds a dot. */
const HIT = new RegExp(
  "(" + RETIRED_ENTRY_FILES.map((n) => n.replace(/\./g, "\\.")).join("|") + ")",
  "i",
);

/** One directory a scan does not enter, and why it does not: the other gate's type, re-exported. */
export type { Skip };

/** Where to look: one tree, and the directories inside it that are not this tree's text. */
export interface Tree {
  readonly root: string;
  readonly skip: readonly Skip[];
}

/** One occurrence of a retired name: the file, the line (`0` for the file's own name), and the text. */
export interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** An entry file that carries no `as_of`. */
export interface UndatedEntry {
  readonly path: string;
  readonly file: string;
}

/** What a scan read, what it refused, and what it found. */
export interface ScanResult {
  readonly root: string;
  /** Root-relative paths of every file READ, sorted — so an exclusion can be asserted, not assumed. */
  readonly scanned: readonly string[];
  /** Root-relative directories skipped by rule, sorted. */
  readonly skippedDirs: readonly string[];
  readonly hits: readonly Hit[];
  readonly binaries: number;
  readonly logs: number;
}

/**
 * The loom tree's rules: the other gate's, plus the one this gate adds.
 *
 * `docs/blog/lit` is SOMEBODY ELSE'S TEXT — downloaded arXiv papers, whose `skills/<n>` + the old extension
 * is Harness²'s vocabulary (arXiv:2610.14224), not a name of ours — and rewriting a source document to
 * match our rename would falsify the citation it exists for.
 */
export const LOOM_SKIP: readonly Skip[] = [
  ...BASE_LOOM_SKIP,
  // **`docs/blog/lit` WAS HERE AND IS GONE** (2026-12-05): the whole of `docs/` left the tree, so there is no
  // downloaded paper left to exempt. The exemption went with the files rather than staying as a path nothing
  // walks - an entry for a folder that is not there is a claim about a tree that no longer exists.
];

/**
 * loom-hq's rules, and they are the OTHER gate's, imported — that one already decided `board` is a record:
 * "a card is what was said and decided on a day, and several quote the owner's own words about this very
 * rename - rewriting a quote to hide a word is a lie about the past". That is this gate's own judgement
 * about git history and the CHANGELOG, so the same list answers for the same reason.
 */
export const HQ_SKIP: readonly Skip[] = BASE_HQ_SKIP;

/**
 * Files skipped BY NAME wherever they are, at any depth, each because it is a RECORD rather than a claim.
 *
 * `CHANGELOG.md` is the record of what shipped, entry by entry: an entry that ANNOUNCES a retirement has to
 * be able to name the retired thing, and rewriting past entries is a lie about the past — the standing git
 * history already has. The new entry for this rename says `README.md` and names the retired stems, so the
 * file stays readable either way.
 */
export const SKIP_FILES: readonly string[] = ["CHANGELOG.md"];

/** Does this root-relative directory fall under a skip rule? `STAR/name` matches by name at any depth. */
function skippedBy(rules: readonly Skip[], relative: string): string | null {
  for (const rule of rules) {
    const path = rule.path.replace(/\/+$/, "");
    if (path === "") continue;
    if (path.startsWith("*/")) {
      const name = path.slice(2);
      if (relative.split("/").some((part) => part === name)) return path;
      continue;
    }
    if (relative === path || relative.startsWith(path + "/")) return path;
  }
  return null;
}

/** Does the file's own NAME say it is retired, at any depth? */
function isRetiredName(name: string): boolean {
  const lower = name.toLowerCase();
  return RETIRED_ENTRY_FILES.some((n) => n.toLowerCase() === lower);
}

/** Every text file under `root`, minus the skipped directories and files: the retired names in them. */
export async function scanTree(tree: Tree): Promise<ScanResult> {
  const skipped = new Set<string>();
  const scanned: string[] = [];
  const hits: Hit[] = [];
  let binaries = 0;
  let logs = 0;
  const skippedFiles = new Set(SKIP_FILES);

  async function descend(relative: string): Promise<void> {
    const dir = relative === "" ? tree.root : join(tree.root, relative);
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const entry of Deno.readDir(dir)) entries.push(entry);
    } catch {
      return; // absent or unreadable: an empty tree is not an error
    }
    // A stable order, so a failure names its files in the same order on every machine.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const child = relative === "" ? entry.name : relative + "/" + entry.name;
      const skippedAt = skippedBy(tree.skip, child);
      if (skippedAt !== null) {
        if (entry.isDirectory) skipped.add(skippedAt);
        continue;
      }
      // A symlink is followed by NOTHING here: a checkout of another tree through a link is not this tree.
      if (entry.isSymlink) continue;
      if (entry.isDirectory) {
        await descend(child);
        continue;
      }
      if (!entry.isFile) continue;
      // THE FILE'S OWN NAME comes before its bytes: a folder whose file kept the old name is exactly the
      // half-done state this gate exists for, and an empty file is still that failure.
      if (isRetiredName(entry.name)) {
        hits.push({ file: child, line: 0, text: "a file named " + entry.name + " still exists" });
      }
      if (skippedFiles.has(entry.name)) continue;
      if (entry.name.endsWith(".log")) {
        logs++;
        continue;
      }
      const bytes = await Deno.readFile(join(dir, entry.name)).catch(() => null);
      if (bytes === null) continue;
      if (bytes.subarray(0, 4096).includes(0)) {
        binaries++;
        continue;
      }
      scanned.push(child);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      let line = 0;
      for (const row of text.split("\n")) {
        line++;
        if (HIT.test(row)) {
          hits.push({
            file: child,
            line,
            text: row.length > 200 ? row.slice(0, 200) + "…" : row,
          });
        }
      }
    }
  }

  await descend("");
  return {
    root: tree.root,
    scanned: scanned.sort(),
    skippedDirs: [...skipped].sort(),
    hits,
    binaries,
    logs,
  };
}

/**
 * The `as_of` rule, over a LIBRARY ROOT: every entry file declares one.
 *
 * It is a MAINTENANCE claim (owner, 2026-11-08) — the date the person who maintains the entry last checked
 * it and still agreed with it — so it is required of a procedure exactly as of a fact, which is why this
 * reads no file name at all. PRESENCE is what this judges; whether the date is a well-formed `YYYY-MM-DD`,
 * plausible and not in the future is `loom/doctor_library.ts`'s `checkDates`, which reports rather than
 * refuses, and the division is on purpose: two gates judging one field is how they come to disagree.
 *
 * `probes` is skipped for the reason `loom/library.ts` states: it is where an entry keeps the MEASUREMENT
 * INPUTS instead of entries, and one of them is malformed on purpose.
 */
export function undatedEntries(root: string): { checked: number; undated: UndatedEntry[] } {
  let checked = 0;
  const undated: UndatedEntry[] = [];
  const walk = (dir: string): void => {
    let items: Deno.DirEntry[];
    try {
      items = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    for (const e of items) {
      if (e.isDirectory) {
        if (e.name.startsWith(".") || NOT_ENTRIES.has(e.name)) continue;
        walk(join(dir, e.name));
        continue;
      }
      if (!e.isFile || !(ENTRY_FILES as readonly string[]).includes(e.name)) continue;
      let text: string;
      try {
        text = Deno.readTextFileSync(join(dir, e.name));
      } catch {
        continue;
      }
      checked++;
      // THE READER EVERY CALLER SHARES (`loom/front_matter.ts`), never a second one written here: a rule
      // judged by a hand-rolled parser is a rule that disagrees with `search` about what it just read.
      if (!(frontMatter(text)?.as_of ?? "").trim()) {
        undated.push({ path: join(dir, e.name), file: e.name });
      }
    }
  };
  walk(root);
  return { checked, undated };
}

/** Everything one run reads: the trees, and the library roots whose entries must carry `as_of`. */
export interface GateInput {
  readonly trees: readonly Tree[];
  readonly libraries: readonly string[];
}

/** What the gate found, in one value, so a test can assert on it and the command can print it. */
export interface GateResult {
  readonly hits: readonly (Hit & { where: string })[];
  readonly scannedPerTree: readonly { root: string; scanned: number }[];
  readonly skippedPerTree: readonly { root: string; skippedDirs: readonly string[] }[];
  readonly libraries: readonly {
    root: string;
    checked: number;
    undated: readonly UndatedEntry[];
  }[];
}

/** Scan every tree and every library root. Nothing here decides "is this a problem" — that is the caller. */
export async function runGate(input: GateInput): Promise<GateResult> {
  const hits: (Hit & { where: string })[] = [];
  const scannedPerTree: { root: string; scanned: number }[] = [];
  const skippedPerTree: { root: string; skippedDirs: readonly string[] }[] = [];
  for (const tree of input.trees) {
    const r = await scanTree(tree);
    hits.push(...r.hits.map((h) => ({ ...h, where: tree.root })));
    scannedPerTree.push({ root: tree.root, scanned: r.scanned.length });
    skippedPerTree.push({ root: tree.root, skippedDirs: r.skippedDirs });
  }
  const libraries = input.libraries.map((root) => ({ root, ...undatedEntries(root) }));
  return { hits, scannedPerTree, skippedPerTree, libraries };
}

/**
 * THE TREES AND ROOTS A RUN ON THIS MACHINE READS. loom-hq is scanned when it is here, and the caller is
 * TOLD when it is not: a clone of one repo is an ordinary case (and CI's), and "not scanned" must never
 * read as "clean".
 */
export async function defaultInput(loomRoot: string): Promise<GateInput & { hq: string | null }> {
  const hq = await findHqRoot(loomRoot);
  return {
    hq,
    trees: [
      { root: loomRoot, skip: LOOM_SKIP },
      ...(hq === null ? [] : [{ root: hq, skip: HQ_SKIP }]),
    ],
    libraries: libraryRoots(BUILTIN_DIR, userLibrary(undefined)),
  };
}

/**
 * One readable block per finding: what a red says has to name the place to fix it.
 *
 * It takes the two lists rather than a whole `GateResult`, so a TEST that ran the scanner over one scratch tree
 * can print the same block the command prints, and one finding cannot be reported two ways.
 */
export function report(result: {
  readonly hits: readonly (Hit & { readonly where?: string })[];
  readonly libraries: readonly {
    readonly root: string;
    readonly checked: number;
    readonly undated: readonly UndatedEntry[];
  }[];
}): string {
  const lines: string[] = [];
  if (result.hits.length) {
    lines.push(
      "THE RETIRED ENTRY-FILE NAME IS BACK, in " + result.hits.length +
        " place(s). An entry's own file is",
      "`README.md`; `AGENT.md` sits beside code. Fix the NAME, not this gate (card t20261108-193153-57a1).",
      "",
    );
    for (const hit of result.hits.slice(0, 30)) {
      lines.push(
        hit.line === 0
          ? "  " + (hit.where ?? "") + "/" + hit.file + "  " + hit.text
          : "  " + (hit.where ?? "") + "/" + hit.file + ":" + hit.line + "  " + hit.text,
      );
    }
    if (result.hits.length > 30) lines.push("  … and " + (result.hits.length - 30) + " more");
    lines.push("");
  }
  const undated = result.libraries.flatMap((l) => l.undated);
  if (undated.length) {
    lines.push(
      "AN ENTRY WITH NO `as_of`, " + undated.length +
        " of them. `as_of` is REQUIRED of every entry and it",
      "is a MAINTENANCE claim: the date the person who maintains the entry last checked it and still agreed",
      "with it. Write the date you checked, never one you invented.",
      "",
    );
    for (const u of undated.slice(0, 30)) lines.push("  " + u.path);
    if (undated.length > 30) lines.push("  … and " + (undated.length - 30) + " more");
    lines.push("");
  }
  return lines.join("\n");
}

if (import.meta.main) {
  const loomRoot = new URL("..", import.meta.url).pathname.replace(/\/+$/, "");
  const input = await defaultInput(loomRoot);
  if (input.hq === null) {
    console.log(
      "loom-hq is NOT on this machine, so it was not scanned - not scanned is not clean.",
    );
  }
  const result = await runGate(input);
  const text = report(result);
  if (text) {
    console.error(text);
    Deno.exit(1);
  }
  const scanned = result.scannedPerTree.map((s) => s.root + " (" + s.scanned + " files)").join(
    ", ",
  );
  const judged = result.libraries.reduce((n, l) => n + l.checked, 0);
  console.log(
    "entry-file gate: no retired entry-file name in " + scanned + "; " + judged +
      " entry file(s) under " + result.libraries.length + " library root(s), every one dated.",
  );
}
