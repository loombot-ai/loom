/**
 * THE RETIRED BINARY NAME GATE - the word that must not come back, and the module that can forbid it
 * without exempting itself.
 *
 * WHY IT EXISTS (card `t20261108-001156-9015`, owner's ruling 2026-11-08). The product had a third word in
 * it: a daemon suffix on the browser-UI binary, which leaked onto pages, into error text and into install
 * output, so a person met three words for one harness. The ruling is that there are exactly TWO commands -
 * `loom` (a terminal, one session) and `loombot` (a browser page, many sessions) - and the third word is
 * retired, not merely unprinted.
 *
 * A RENAME DONE BY HAND DECAYS. The next person writes the old name from memory, or pastes it out of an old
 * issue, and nothing refuses it: the diff looks like documentation. So the rename's own residue is a gate,
 * and the gate is the thing that makes "0 occurrences" a fact about tomorrow rather than about today.
 *
 * THE NEEDLE IS ASSEMBLED (`["loom", "d"].join("")`), and that is not cleverness for its own sake: it is the
 * one detail that lets this module forbid a word it would otherwise contain. A gate that must exempt its own
 * source is a gate with a carve-out on the first day, and the carve-out is where the word comes back.
 *
 * WHAT IS SKIPPED - each rule here is a decision with a reason, and the reasons are the deliverable:
 *
 *   .git            GIT HISTORY. Commit messages and old blobs are the record of what was; rewriting them is
 *                   a lie about the past, and a person reading a log knows they are reading a log.
 *   .loom           A PERSON'S RUNTIME STATE: sessions, traces, logs. Nothing here ships, and it is the same
 *                   tree the `~/.loom` rule keeps out of the rename for the same reason: data is not a name.
 *   node_modules    installed dependencies, not our text.
 *   .wrangler       wrangler's local build cache.
 *   dist/           BUILD OUTPUT at the repo root, regenerated from the sources this gate reads.
 *   landing/        a generated copy of the landing page, ignored by git.
 *   relay/worker/   the built relay worker, ignored by git.
 *
 * NOTHING ELSE IS EXEMPT, and `deno.lock` is the one worth naming: a lock file holds specifiers, so a rename
 * that missed it would leave the lock pointing at the old directory and the tree would fail to resolve. It
 * IS scanned, and `tests/retired_name_gate_test.ts` asserts that it is (an exclusion nobody can check is how
 * a gate stops covering the file that mattered).
 *
 * CAPTURED LOGS (`.log`) are skipped too, and the reason is the same one that keeps git history out: a log is
 * the record of what a process printed during one run, and no log ships. NOT `.lock` - a lock file holds the
 * specifiers the tree resolves through, so it IS read (see above).
 *
 * BINARY FILES (a NUL byte in the first 4 KiB) are skipped by CONTENT rather than by extension, so a font, an
 * image or a compiled bundle is not read as text and no allowlist of extensions has to be maintained.
 */

/** The retired name, ASSEMBLED from two pieces: this module holds no copy of it. */
export const RETIRED: string = ["loom", "d"].join("");

/**
 * The needle as a PATTERN, and the lookahead is load-bearing: `loomDir` (a child's loom folder) and
 * `loomDevice` (a page module) both begin with the retired letters and are names this tree KEEPS, so a plain
 * substring search reported 132 "occurrences" that were all a different word. What is forbidden is the word
 * itself - followed by punctuation, a separator, an underscore, a capital, or the end of a line - never the
 * first five letters of an unrelated one.
 */
const HIT = new RegExp(RETIRED + "(?![A-Za-z0-9])", "i");

/**
 * One directory this gate does not scan, and the reason it does not.
 *
 * The path is written in one of two forms, because both kinds of directory exist: `dist` is the ROOT's own
 * build output and nothing else, so it is a root-relative path; `.wrangler` and `node_modules` appear at
 * whatever depth a workspace puts them, so a path that STARTS with a star and a slash means "a directory of
 * name starts with this, at any depth" - started with, because wrangler leaves a whole .wrangler.bak-<date>
 * beside its cache, and a rule that matched the name exactly let a 2,900-hit backup through. Writing the second one as a path is a gate that covers the root and misses the
 * workspace that actually holds the cache (measured: `loom-hq/apps/loom-account/.wrangler` held 3,000+
 * copies of the retired name, all of them in a cache nobody serves).
 */
export interface Skip {
  /** Root-relative path (`dist`, `relay/worker`), or `STAR/name` for a directory name at any depth. */
  readonly path: string;
  readonly why: string;
}

/** Which tree to scan: where it is, and the directories skipped inside it. */
export interface Tree {
  readonly root: string;
  readonly skip: readonly Skip[];
}

/** One occurrence: the file that holds it, the line, and the line's own text. */
export interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

/** What a scan read, what it refused, and what it found. */
export interface ScanResult {
  readonly root: string;
  /** Root-relative paths of every file that was READ, sorted - so an exclusion can be asserted, not assumed. */
  readonly scanned: readonly string[];
  /** Root-relative directories that were skipped by rule, sorted. */
  readonly skippedDirs: readonly string[];
  readonly hits: readonly Hit[];
  /** Files passed over because their bytes are not text. */
  readonly binaries: number;
  /** Captured logs passed over: a run's own stderr, which is a record of what happened, not shipped text. */
  readonly logs: number;
}

/** The loom tree's skip rules, as documented at the top of this file. */
export const LOOM_SKIP: readonly Skip[] = [
  { path: ".git", why: "GIT HISTORY: commit messages and old blobs are the record of what was" },
  {
    path: ".loom",
    why: "a person's runtime state (sessions, traces, logs) - data, not a name, and not shipped",
  },
  {
    path: ".worktrees",
    why:
      "A LANE'S OWN CHECKOUT: a git worktree put inside the repo (measured 2026-11-08 - a lane working " +
      "here held a whole copy of this tree, including its board/, and the gate counted 961 hits in it). " +
      "It is never served and never committed; the lane merges the work in and the copy goes.",
  },
  { path: "*/node_modules", why: "installed dependencies, not our text" },
  {
    path: "*/.wrangler",
    why: "wrangler's local build cache, at whatever depth a workspace puts it",
  },
  {
    path: "dist",
    why: "build output at the repo root, regenerated from the sources this gate reads",
  },
  { path: "landing", why: "a generated copy of the landing page, ignored by git" },
  { path: "relay/worker", why: "the built relay worker, ignored by git" },
  {
    path: "test/browser-test/evidence",
    why:
      "CAPTURED RIG EVIDENCE: a real browser run's stderr log and JSON reports, ignored by git - what a " +
      "process printed on 2026-10-21 is a record of that run, not text this tree ships",
  },
  {
    path: "test/browser-test/evidence-*",
    why:
      "THE SAME, ONE FOLDER PER CARD (2026-12-05): 39 of them, 20 MB, each a capture of somebody's own " +
      "machine. They left the tree with the rest of the rig's pictures, and a run writes them to " +
      "--evidence instead",
  },
  {
    path: "docs",
    why:
      "WORKING NOTES, NOT THE TREE (2026-12-05, owner: docs也可以先不开源): relay reviews, a blog plan, " +
      "downloaded papers. They stay on the machine that wrote them, and the folder is ignored by git",
  },
];

/**
 * The loom-hq tree's skip rules. Its pages are the reason the card names two repos: the homepage, the
 * account pages and the relay's pages are served to a person, and its `dist/` directory is TRACKED and
 * SERVED, so it is NOT skipped here - unlike the loom tree's build output.
 */
export const HQ_SKIP: readonly Skip[] = [
  { path: ".git", why: "GIT HISTORY: commit messages and old blobs are the record of what was" },
  {
    path: "board",
    why:
      "BOARD RECORDS: a card is what was said and decided on a day, and several quote the owner's own " +
      "words about this very rename - rewriting a quote to hide a word is a lie about the past, which is " +
      "the same standing git history has. Nothing under board/ is served.",
  },
  {
    path: "apps/loom-relay/dist",
    why:
      "the relay worker's dry-run bundle (gitignored): compiled output, re-cut by the app's own build",
  },
  {
    path: ".worktrees",
    why:
      "A LANE'S OWN CHECKOUT: a git worktree put inside the repo (measured 2026-11-08 - a lane working " +
      "here held a whole copy of this tree, including its board/, and the gate counted 961 hits in it). " +
      "It is never served and never committed; the lane merges the work in and the copy goes.",
  },
  { path: "*/node_modules", why: "installed dependencies, not our text" },
  {
    path: "*/.wrangler",
    why: "wrangler's local build cache, at whatever depth a workspace puts it",
  },
];

/** Every regular file under `root`, minus the skipped directories, walked without following symlinks. */
async function walk(root: string, skip: readonly Skip[], result: ScanResult): Promise<void> {
  const skipped = new Set<string>();
  const scanned: string[] = [];
  const hits: Hit[] = [];
  let binaries = 0;
  let logs = 0;

  const skippedPaths = skip.map((rule) => rule.path.replace(/\/+$/, "")).filter((path) =>
    path !== ""
  );

  /**
   * Is this root-relative directory skipped by a rule? `dist` is the root's own directory, matched by its
   * path (a nested `landing/dist` is a SERVED page and must still be read); a rule written as a star and a
   * slash before a NAME matches that directory at any depth, which is what a workspace's cache needs.
   */
  function skippedBy(relative: string): string | null {
    for (const path of skippedPaths) {
      if (path.startsWith("*/")) {
        const name = path.slice(2);
        if (relative.split("/").some((part) => part.startsWith(name))) return path;
        continue;
      }
      if (relative === path || relative.startsWith(path + "/")) return path;
    }
    return null;
  }

  async function descend(relative: string): Promise<void> {
    const dir = relative === "" ? root : root + "/" + relative;
    const entries = [];
    for await (const entry of Deno.readDir(dir)) entries.push(entry);
    // A stable order, so a failure names its files in the same order on every machine.
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const child = relative === "" ? entry.name : relative + "/" + entry.name;
      const skippedAt = skippedBy(child);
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
      // A CAPTURED LOG is what a process printed during some run - the same standing as git history, and
      // nothing here ships. Both leftovers this rule exists for are browser rigs' stderr under
      // test/browser-test/evidence*/ , where the process was started by the rig and named itself.
      if (entry.name.endsWith(".log")) {
        logs++;
        continue;
      }
      const bytes = await Deno.readFile(dir + "/" + entry.name).catch(() => null);
      if (bytes === null) continue;
      const head = bytes.subarray(0, 4096);
      if (head.includes(0)) {
        binaries++;
        continue;
      }
      scanned.push(child);
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      let lineNumber = 0;
      for (const line of text.split("\n")) {
        lineNumber++;
        if (HIT.test(line)) {
          hits.push({
            file: child,
            line: lineNumber,
            text: line.length > 200 ? line.slice(0, 200) + "…" : line,
          });
        }
      }
    }
  }

  await descend("");

  (result as { scanned: readonly string[] }).scanned = scanned.sort();
  (result as { skippedDirs: readonly string[] }).skippedDirs = [...skipped].sort();
  (result as { hits: readonly Hit[] }).hits = hits;
  (result as { binaries: number }).binaries = binaries;
  (result as { logs: number }).logs = logs;
}

/** Scan one tree: every text file it holds, and every copy of the retired name in them. */
export async function scanTree(tree: Tree): Promise<ScanResult> {
  const result: ScanResult = {
    root: tree.root,
    scanned: [],
    skippedDirs: [],
    hits: [],
    binaries: 0,
    logs: 0,
  };
  await walk(tree.root, tree.skip, result);
  return result;
}

/**
 * Where loom-hq is, if it is on this machine at all. `deno task test` on a clone that has only this repo is
 * an ordinary case (and CI's is), so the hq half of the gate is IGNORED rather than failed when the tree is
 * absent - and the test says so in its name, because "not scanned" must never read as "clean".
 */
export async function findHqRoot(loomRoot: string): Promise<string | null> {
  const candidates = [
    Deno.env.get("LOOM_HQ_DIR") ?? "",
    loomRoot + "/../loom-hq",
    loomRoot + "/../loombot-ai/loom-hq",
  ].filter((path) => path !== "");
  for (const candidate of candidates) {
    const stat = await Deno.stat(candidate).catch(() => null);
    if (stat !== null && stat.isDirectory) return candidate;
  }
  return null;
}
