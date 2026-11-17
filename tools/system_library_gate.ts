/**
 * THE SYSTEM LIBRARY'S COORDINATE GATE — `loom/library/` is the product's own knowledge, so nothing under
 * it may name OUR filing system.
 *
 * WHY IT EXISTS (owner's ruling, 2026-11-11: 我们希望系统库是干净的不管是怎么发布的 — the system library must
 * be clean however it is published). What it holds is read by
 * people who never saw this repository, and to them a card id, an absolute path in one developer's home,
 * the name of an internal repository or an internal `apps/` folder is either meaningless or a path that
 * does not exist on their machine. A coordinate is not an error of taste: it is a reference a reader
 * cannot follow, in the one tree that is published.
 *
 * THE SIX DOCUMENTATION ENTRIES ARE EXEMPT, AND THAT IS THE REFRAME THIS GATE ENCODES RATHER THAN A
 * CARVE-OUT. Measured over the 23 entries (lead, 2026-11-11): seven carried a coordinate, and they were
 * TWO KINDS. Six are documentation whose SUBJECT IS loom's own paths and API — an app's folder, a verb's
 * name, a flag's history, the board's own file layout — so a path in them is the TOPIC and taking it out
 * would make them unable to say what they exist to say. One was a LESSON with our coordinates IN it: the
 * lesson is universal and its evidence is real, so the answer there was to KEEP the numbers and drop the
 * filing system. `SYSTEM_DOCUMENTATION` is the six, each with its one-line reason, so an exemption is a
 * claim a reader can disagree with rather than a name on a list.
 *
 * NOTHING ELSE IS EXEMPT — not the entries' own code, not the root `README.md`/`AGENT.md`, which are the
 * first thing a reader of the published tree sees. An entry that keeps its coordinates beside a `README`
 * that was cleaned has not been cleaned: a reader who opens `wire.ts` meets them there.
 *
 * AND THE THIRD ANSWER IS MOVE, NOT DELETE. An entry whose SUBJECT really is our workspace (a finding
 * about our own board, our own release rig) belongs in the personal root `~/.loom/library`, which is not
 * published and IS allowed to be internal. That is what the failure message says, because "the entry is
 * bad" is the wrong conclusion nine times in ten.
 *
 * WHAT IT READS, and this is the half that moved on 2026-11-11. The entry folders' ONE source is the commit
 * `library.pin.json` names in the public repo, fetched into a cache by `deno task library:sync`; this repo
 * keeps the folders that carry code loom RUNS. So `main` judges THE SOURCE (`scanSystemSource`: this
 * repo's folders + the pinned entries in the cache), not the materialised copy in `loom/library/`, which is
 * a build's output. `scanLibrary` still takes any root, which is what its tests use.
 *
 * RUN IT: `deno run -A tools/system_library_gate.ts`, and it is in `deno task check`'s chain beside
 * `tools/entry_file_gate.ts` — this is the gate the owner approved on 2026-11-11, not a report.
 *
 * WHICH FILES ARE NOT READ, and each is a reader's own scope rather than a convenience: a directory whose
 * name starts with `.` (an editor's junk), `_removed` (the library's retirement folder — `search` skips a
 * directory of that name whole, so a retired entry is read by NO reader), a symlink (a link into another
 * checkout is not this tree), a file whose first 4 KiB hold a NUL byte (not text), and a file over
 * `MAX_BYTES` (a generated bundle is not a claim; the count is printed, because a file this gate did not
 * read is not a file it cleared).
 */
import { join } from "@std/path";
import { ENTRY_FILE_SET } from "../loom/entry_files.ts";
import { BUILTIN_DIR } from "../loom/library.ts";
import { cacheDir, readManifest, readPin } from "./library_pin.ts";

/** One kind of text the system library must never carry. */
export interface Coordinate {
  /** The name a failure prints, so a reader can group the findings. */
  readonly name: string;
  /** The pattern that is refused, anywhere under the root. */
  readonly pattern: RegExp;
  /** What the text NAMES, in the reader's terms. */
  readonly why: string;
  /** What to write instead — the cure is per kind, because the kinds are not the same mistake. */
  readonly cure: string;
}

/**
 * THE FOUR, and they are the filing system of THIS workspace rather than of the product.
 *
 * `t20\d{6}-` is a card id (a date and a suffix) from our own board; `/Users/` is one developer's home as
 * an absolute path; `loom-hq` is the internal repository that depends on this one; `apps/loom-` is the
 * app-folder shape inside it. They are patterns rather than words because a word without its shape lets
 * `loom-hq` through inside a longer path, and the count is what a measurement can be compared against.
 */
export const COORDINATES: readonly Coordinate[] = [
  {
    name: "card-id",
    pattern: /t20\d{6}-/,
    why: "a task card id from our own board, which no reader of the product can open",
    cure:
      "drop the citation and keep its claim: `... (card t20..., measured 2026-10-19)` becomes " +
      "`... (measured 2026-10-19)`",
  },
  {
    name: "home-path",
    pattern: /\/Users\//,
    why: "an absolute path in one developer's home, which does not exist on the reader's machine",
    cure:
      "name the SHAPE instead: `/Users/<name>/Library/Caches/deno` becomes `the tool's own cache`",
  },
  {
    name: "internal-repo",
    pattern: /loom-hq/,
    why: "the name of an internal repository that is not part of what is published",
    cure:
      "`loom-hq/apps/shared/build_step.ts` becomes `a shared build step in a repo that depends on " +
      "this one`",
  },
  {
    name: "internal-app",
    pattern: /apps\/loom-/,
    why: "an app folder inside that repository, which no reader of this tree has",
    cure: "`apps/loom-account/src/clients.ts` becomes `the account service's clients`",
  },
];

/** One entry whose SUBJECT is the product's own paths and API, and why it may carry them. */
export interface Documented {
  readonly name: string;
  /** One line. `tests/system_library_gate_test.ts` refuses an exemption that does not say why. */
  readonly why: string;
}

/**
 * THE SIX, each with the reason it is allowed coordinates. Deleting one of these lines is how an entry
 * stops being documentation and starts being a leak — so the test asserts every entry here has a reason,
 * and the six are exactly the names measured in the lead's scan.
 */
export const SYSTEM_DOCUMENTATION: readonly Documented[] = [
  {
    name: "building-a-loom-app",
    why:
      "its subject IS a loom app's API and the files an app writes, so a path in it is the topic",
  },
  {
    name: "file-viewer",
    why:
      "it IS a program of loom's own — the viewer's sources and assets — and a path is how it is started",
  },
  {
    name: "loom-itself",
    why: "it exists to answer where loom's own pieces sit and what the wire calls them",
  },
  {
    name: "modes-in-loom",
    why: "it is the record of loom's own flags, and a flag is named by the entry it became",
  },
  {
    name: "task-board",
    why:
      "its subject is the board's own file layout and verbs, and a card id in it is a board's own record",
  },
  {
    name: "writing-a-tool-module",
    why: "its subject is the shape of a module `loadTools` accepts, quoted from loom's own surface",
  },
];

/** The exemption a root-relative path falls under, or `null`: keyed by the FIRST path segment. */
function exemptName(relative: string): string | null {
  const top = relative.split("/")[0];
  return SYSTEM_DOCUMENTATION.some((d) => d.name === top) ? top : null;
}

/** One occurrence: the root-relative file, the line, the kind, and the text. */
export interface Hit {
  readonly file: string;
  readonly line: number;
  readonly coordinate: string;
  readonly text: string;
}

/** One exempt entry and how much of it was therefore not read. */
export interface ExemptRead {
  readonly name: string;
  readonly files: number;
}

/** What one scan read, passed over, and found. */
export interface ScanResult {
  readonly root: string;
  /** Root-relative paths of every file READ, sorted — so a coverage claim can be asserted, not assumed. */
  readonly scanned: readonly string[];
  readonly hits: readonly Hit[];
  /** The entry folders at depth 1, sorted, exempt and judged alike. */
  readonly entries: readonly string[];
  /** The exempt ones among `entries`, with the file count each cost. */
  readonly exempt: readonly ExemptRead[];
  /** Root-relative directories passed over by rule, sorted. */
  readonly skippedDirs: readonly string[];
  readonly binaries: number;
  readonly large: number;
}

/** A file bigger than this is a generated artifact, not a claim — and it is COUNTED, never assumed clean. */
export const MAX_BYTES = 1024 * 1024;

/** The directory `search` skips whole: an entry in it is read by no reader. */
const RETIRED_DIR = "_removed";

/**
 * Every coordinate in one line of text. EVERY ONE, not the first: a line that carries a card id AND a
 * home path reports both, so one pass finds everything and a fix cannot look green by removing the kind
 * this gate happened to report.
 */
function coordinatesIn(row: string): string[] {
  return COORDINATES.filter((c) => c.pattern.test(row)).map((c) => c.name);
}

/**
 * Scan one system-library root: the four coordinates in every text file, minus the documented entries.
 *
 * `skip` is a set of DEPTH-1 folder names not descended: the merged scan below reads those from the pin
 * instead, and a tree counted twice would report one coordinate as two.
 */
export async function scanLibrary(
  root: string,
  opts: { skip?: ReadonlySet<string> } = {},
): Promise<ScanResult> {
  const scanned: string[] = [];
  const hits: Hit[] = [];
  const skippedDirs = new Set<string>();
  const entries: string[] = [];
  const exemptFiles = new Map<string, number>();
  let binaries = 0;
  let large = 0;

  // The entry folders are read off the ROOT's own listing, which is where a reader meets them (`subEntries`).
  const skip = opts.skip ?? new Set();
  try {
    for await (const entry of Deno.readDir(root)) {
      if (!entry.isDirectory || skip.has(entry.name)) continue;
      for await (const child of Deno.readDir(join(root, entry.name))) {
        if (child.isFile && ENTRY_FILE_SET.has(child.name)) {
          entries.push(entry.name);
          break;
        }
      }
    }
  } catch {
    // An absent root is an empty scan, and `summary` says `0 files`: a green on nothing is not a green.
  }
  entries.sort();

  async function descend(relative: string): Promise<void> {
    const dir = relative === "" ? root : join(root, relative);
    let items: Deno.DirEntry[];
    try {
      items = [];
      for await (const entry of Deno.readDir(dir)) items.push(entry);
    } catch {
      return; // absent or unreadable: an empty tree is not an error
    }
    // A stable order, so a failure names its files in the same order on every machine.
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      const child = relative === "" ? item.name : relative + "/" + item.name;
      if (relative === "" && item.isDirectory && skip.has(item.name)) continue;
      if (item.name.startsWith(".") || item.name === RETIRED_DIR) {
        if (item.isDirectory) skippedDirs.add(child);
        continue;
      }
      if (item.isSymlink) continue;
      const exempt = exemptName(child);
      if (exempt !== null) {
        if (item.isFile) exemptFiles.set(exempt, (exemptFiles.get(exempt) ?? 0) + 1);
        else if (item.isDirectory) await descendInto(child, exempt);
        continue;
      }
      if (item.isDirectory) {
        await descend(child);
        continue;
      }
      if (!item.isFile) continue;
      const bytes = await Deno.readFile(join(dir, item.name)).catch(() => null);
      if (bytes === null) continue;
      if (bytes.length > MAX_BYTES) {
        large++;
        continue;
      }
      if (bytes.subarray(0, 4096).includes(0)) {
        binaries++;
        continue;
      }
      scanned.push(child);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      const rows = text.split("\n");
      for (let i = 0; i < rows.length; i++) {
        for (const coordinate of coordinatesIn(rows[i])) {
          hits.push({
            file: child,
            line: i + 1,
            coordinate,
            text: rows[i].trim().length > 200 ? rows[i].trim().slice(0, 200) + "…" : rows[i].trim(),
          });
        }
      }
    }
  }

  /** An exempt entry's files are COUNTED and not read: the exemption is a claim, and its size is part of it. */
  async function descendInto(relative: string, exempt: string): Promise<void> {
    try {
      for await (const item of Deno.readDir(join(root, relative))) {
        const child = relative + "/" + item.name;
        if (item.isDirectory) await descendInto(child, exempt);
        else if (item.isFile) exemptFiles.set(exempt, (exemptFiles.get(exempt) ?? 0) + 1);
      }
    } catch {
      return;
    }
  }

  await descend("");
  return {
    root,
    scanned: scanned.sort(),
    hits,
    entries,
    exempt: [...exemptFiles.entries()]
      .map(([name, files]) => ({ name, files }))
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
    skippedDirs: [...skippedDirs].sort(),
    binaries,
    large,
  };
}

/**
 * THE FAILURE MESSAGE, which has to do two jobs: name the place to fix, and say WHICH of the two answers
 * is the one that keeps the knowledge. It prints the kinds before the hits, because the most common red is
 * one kind in five files and the cure is the same in all five.
 */
export function report(result: ScanResult): string {
  if (result.hits.length === 0) return "";
  const lines = [
    "THE SYSTEM LIBRARY CARRIES OUR COORDINATES, in " + result.hits.length + " place(s).",
    "",
    "`loom/library/` IS THE PRODUCT'S KNOWLEDGE: it ships with loom and is read by people who never saw",
    "this repository. A coordinate is a reference that reader cannot follow, so the four below are",
    "refused everywhere under the root - in the entry's `README.md`, in its code, and in the root's own",
    "`README.md`/`AGENT.md`.",
    "",
  ];
  for (const c of COORDINATES) lines.push("  " + c.name.padEnd(15) + c.why);
  lines.push(
    "",
    'WHAT TO DO — either answer is honest, and neither is "the entry is bad":',
    "  1. TAKE THE COORDINATE OUT, and keep the claim. The number, the argument, the mechanism and the",
    "     measurement are the entry's value; the filing system that cites them is not:",
  );
  for (const c of COORDINATES) lines.push("       " + c.cure);
  lines.push(
    "  2. MOVE THE ENTRY OUT of the system library. An entry whose SUBJECT really is our workspace",
    "     belongs in the personal root (`~/.loom/library`), which is not published and IS allowed to be",
    "     internal.",
    "",
    "THE SIX DOCUMENTATION ENTRIES ARE EXEMPT (`SYSTEM_DOCUMENTATION` in `tools/system_library_gate.ts`,",
    "one reason each): their subject IS loom's own paths and API, so a path in them is the TOPIC. Adding",
    "a name there is a decision about what the product documents, not a way to pass.",
    "",
  );
  for (const hit of result.hits.slice(0, 40)) {
    lines.push("  " + hit.file + ":" + hit.line + "  [" + hit.coordinate + "]  " + hit.text);
  }
  if (result.hits.length > 40) lines.push("  … and " + (result.hits.length - 40) + " more");
  return lines.join("\n");
}

/** What a GREEN prints: the counts, so "clean" is a number a later run can be compared against. */
export function summary(result: ScanResult): string {
  const exempt = new Set(result.exempt.map((e) => e.name));
  const judged = result.entries.filter((e) => !exempt.has(e));
  return "system-library gate: no internal coordinate in " + result.scanned.length +
    " file(s) under " +
    result.root + "; " + judged.length + " of " + result.entries.length +
    " entry folder(s) judged (" + judged.join(", ") + "); exempt as documentation: " +
    result.exempt.map((e) => e.name + " (" + e.files + " files)").join(", ") +
    "; not read: " + result.binaries + " binary, " + result.large + " over " + MAX_BYTES +
    " bytes, " +
    "skipped " + (result.skippedDirs.length ? result.skippedDirs.join(", ") : "nothing") + ".";
}

/**
 * THE SOURCE, WHICH IS NOW TWO ROOTS THAT ARE ONE TREE.
 *
 * Until 2026-11-11 this gate scanned `loom/library/` and that directory was the single copy. It is not any
 * more: the ENTRY folders' ONE source is the commit `library.pin.json` names, fetched into the cache by
 * `deno task library:sync`, and this repo keeps only the folders that carry code loom RUNS. So the gate
 * reads both - and SKIPS the pinned folders in this repo, because the copy on disk is a build's OUTPUT:
 * judging the output instead of the source is the bug this whole change is about.
 *
 * NO CACHE, NO GREEN. A machine that never fetched the pin has not read the text it is about to publish; a
 * green over 7 folders when the pin names 23 is exactly the silent pass this gate exists to refuse, so
 * `readManifest` throws with the one command that fixes it.
 */
export async function scanSystemSource(): Promise<ScanResult> {
  const pin = await readPin();
  const dir = cacheDir(pin);
  const manifest = await readManifest(dir);
  const repo = await scanLibrary(BUILTIN_DIR.replace(/\/+$/, ""), { skip: new Set(pin.entries) });
  const pinned = await scanLibrary(join(dir, "entries"));
  if (pinned.scanned.length === 0) {
    throw new Error(
      "the pin cache at " + dir +
        " holds no readable text under entries/, so the entries were not judged." +
        " Run `deno task library:sync`.",
    );
  }
  const missing = pin.entries.filter((name) => !pinned.entries.includes(name));
  if (missing.length) {
    throw new Error(
      "the pin names entry folder(s) the cache did not yield: " + missing.join(", ") +
        ". A green that cleared " + (pin.entries.length - missing.length) + " of " +
        pin.entries.length +
        " entries is not a green.",
    );
  }
  return {
    root: BUILTIN_DIR + " + the pinned entries at " + manifest.commit.slice(0, 12) + " (" + dir +
      ")",
    scanned: [...repo.scanned, ...pinned.scanned].sort(),
    hits: [...repo.hits, ...pinned.hits],
    entries: [...repo.entries, ...pinned.entries].sort(),
    exempt: [...repo.exempt, ...pinned.exempt].sort((a, b) => (a.name < b.name ? -1 : 1)),
    skippedDirs: [...new Set([...repo.skippedDirs, ...pinned.skippedDirs])].sort(),
    binaries: repo.binaries + pinned.binaries,
    large: repo.large + pinned.large,
  };
}

if (import.meta.main) {
  const result = await scanSystemSource();
  const text = report(result);
  if (text) {
    console.error(text);
    Deno.exit(1);
  }
  console.log(summary(result));
}
