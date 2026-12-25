// `search(pattern, { in, files, depth, limit, context, budgetMs })` — one verb for code and for library entries,
// with no shell and so no quoting. Design and measurement: tracking:search-verb,
// tracking:search-verb-measurement (240 trials: Haiku pass 36/60 -> 48/60, code-task tokens halved).
//
// THE CONTRACT (Xiaohu, 2026-10-20, card t20261020-041001-f536; it REPLACES the two-array one of
// 2026-10-19, card t20261019-055831-dbf5): ONE array of rows, ONE row shape, and `lib` saying which kind of
// row it is — `files: [{ path, score?, hits: [{ line, text }], lib }]`:
//
//   score   present when the ENTRY ranking scored this row (the field was already optional on entry rows);
//           absent on every row the ranking did not score, which is every ordinary file
//   hits    the file's first matching lines — HITS_PER_ROW of them, or HITS_PER_ENTRY on a row the ranking
//           scored — for EVERY file kind: a library entry is a FILE, so its matching lines are as real as
//           any file's. One row per LINE however many matches that line holds, and NEVER filtered: a match
//           on a front-matter line is a SIGNAL (the file is about that thing), not a duplicate to hide
//   more    present only when the file had MORE matching lines than that: how many were left out, so the
//           row still says how many matched
//   lib     the entry's front matter, PROJECTED to { name, description, asOf } — or `null`, which is how a
//           row says "not a library entry" as DATA, rather than as something a caller infers from a path
//
// ONE ORDER, and it is the only thing a caller has to know: a row the ranking SCORED comes first, by score
// then path; every other row follows in path order. TWO ARRAYS (`files` for code, `entries` for the library)
// answered two questions and nothing in the object said which — the failure card t20261019-074316-e80c
// recorded. A row's `text` is the line AS `read` renders it (indentation kept; only a line past LINE_CAP is
// cut, and the cut is marked), and `context: n` brings the neighbouring lines back as further hits in the
// same list, so a hit block is exactly what `read` prints for those lines.
//
// THE RESULT CARRIES ONLY WHAT CANNOT BE COMPUTED FROM `files`: `truncated` (something was left out — the
// row cap, a row's hit cap, or the time budget), `stopped` (the time budget ran out, and what it had searched when it did),
// `hint` (a string that looks like grep syntax, or a phrase of several words, matched nothing as the literal
// it is) and `missing` (`in`
// paths that do not exist). The counts `total`/`shown` are GONE: with a cap they would be arithmetic over
// the array, and a caller can do that sum itself.
//
// WHY THE ROWS ARE A FIELD AND NOT THE RETURN VALUE ITSELF. The agreed shape is a bare array, and a bare JS
// array cannot say a cap happened: `encode` (loom/repl/js/value.ts) stringifies a top-level array ELEMENT BY
// ELEMENT, so a non-index property (`rows.truncated = true`) is dropped in SILENCE — the very omission
// `truncated` and `stopped` exist to prevent. So the array is ONE field and the flags sit beside it.
//
// ONE RULE FOR BOTH MODES, which is why `limit` is simple again: it is the most ROWS returned and it
// defaults to `DEFAULTS.rows`, whether the call is a search or a listing — or to `DEFAULTS.rankedRows` when
// the ranking scored a row (see DEFAULTS for why the two differ). The rows are already in the order
// the caller would have seen them — scored rows first, then path order — so a cut cannot hide the best of
// them, and `truncated` says when it cut. The ranked-entries cap and `limit`'s old three meanings are GONE:
// the caller is a program and can cut its own result.
//
// THE HIT CAP CAME BACK, as a fixed number per ROW and not an option, because the caller's program is not
// the only reader: the agent reads the VALUE, and the repl shows about 8 KB of it. Measured on 0.3.20: a search of
// a library entry folder holding a 300-case file returned 400 hit lines and 59 KB, so the agent got a
// preview and a pointer to a log (the test's 300-case file: 38.7 KB before the cap, 2.9 KB after). HITS_PER_ROW says why it is 20; `more` keeps the count, and the
// lines themselves are `read`'s, from the line numbers the row already gives.
//
// WHAT ELSE STAYS: the TIME bound (`budgetMs`/`stopped`), because it cannot be computed from the result and
// it says when it happened.
//
// ONE ranking still stays, of library ENTRIES (`rankEntries` below), because the prompt's first instruction
// leans on it — ranked on the query KIND the line half read the same query with: a literal string matches
// entries as the literal it is, and only an array of WORDS is tokenized. There is no file-level BM25: it
// was the one reason the order was ever unpredictable (measured: one word in one file came back 474, 772,
// 1), and a file list is read in path order.
//
// WHAT AN ENTRY IS RANKED ON, in one line, heaviest first: `name` > `keywords` > `description` (a heading
// with it) > body. `keywords:` is the field the owner asked for (card t20261107-041750-8f8c) and what it buys
// is RANK: recall is already complete — file TEXT is matched literally — so the field is how an entry whose
// subject the reader names with another word comes first (presence / heartbeat / liveness / 心跳 are one
// subject, and the entry says only the first). A keyword may therefore REPEAT THE BODY'S PROSE, and that is
// the point rather than a defect: it is how the entry the word is ABOUT outranks one that mentions it in
// passing. `keywordProblems` in loom/library.ts refuses only internal repetition — the same word twice, or a
// copy of the entry's own `name`. `lib` does NOT grow a field:
// the row's front matter stays `{ name, description, asOf }`, which is what a listing shows.
//
// Decisions it carries (Xiaohu, 2026-09-27/28/29): `in` takes PATHS only and defaults to the workdir — no
// keyword: this agent's library roots are the value `loom.libraries`, passed like any array of paths
// (tracking:search-verb, "Can the keyword go?": Haiku pass 24/30 with it vs 19/30 with the keyword); the result is
// STRUCTURED; the engine is pure JS (rg measured and left out: as fast or slower on loom, and on a 437k-file tree
// both are far over an interactive budget). A library ENTRY is recognised by its FILE — a README.md or README.md
// with front matter — wherever it lives, not by a keyword naming a set of roots.
//
// It reads only through Deno's permissions, so it sees no more than `read()` can; every `in` path is resolved and
// its REAL path checked against the read grant first, so a refused path is a clear error rather than an empty
// result, and a symlink is not a way out (the walk does not follow links at all).

import {
  basename,
  dirname,
  globToRegExp,
  isAbsolute,
  join,
  relative,
  resolve,
  SEPARATOR,
} from "@std/path";

import { frontMatter, frontMatterList } from "./front_matter.ts";
import { gunzipBytes, GZIP_SUFFIX, isGzipKey } from "./run_gzip.ts";
import { isGzipBytes } from "./trace_gzip.ts";

type Pattern = string | string[] | RegExp | undefined | null;
interface SearchOpts {
  in?: string | string[];
  files?: string;
  /**
   * The most ROWS returned, for a search and a listing alike (default `DEFAULTS.rows`, `DEFAULTS.rankedRows` when a row is scored), because a result cannot be unbounded.
   */
  limit?: number;
  /** Lines either side of each hit, brought back as further hit entries (default 0: the hit lines alone). */
  context?: number;
  /** Folder levels below each `in` root to descend: 0 = the root's own files, 1 = its subfolders too. Default: all. */
  depth?: number;
  /** Wall-clock guard for a huge tree, ms (default 10 000). What was found before it ran out is returned. */
  budgetMs?: number;
}
export interface Hit {
  line: number;
  text: string;
}
/**
 * ONE ROW FOR ONE FILE, whatever kind of file it is — which is the whole point of this shape.
 *
 * Every row carries `path`, `hits` and `lib`. `score` is present when the entry ranking scored this row, and
 * absent on every row the ranking did not score; `more` is present only when the file matched on more lines
 * than `hits` holds. `hits` and `lib` are always there —
 * `lib: null` is what says "not a library entry", so a caller never asks whether a field exists, and there
 * is only ever ONE row for a file: an entry's lines and its front matter are the same row.
 */
export interface Row {
  path: string;
  /** Present when the entry ranking scored this row; absent on every row it did not score. */
  score?: number;
  /** The first HITS_PER_ROW matching lines (HITS_PER_ENTRY on a scored row), in line order, one per line —
   * `[]` when no line matched. */
  hits: Hit[];
  /** Present when more lines matched than `hits` holds: how many were left out. */
  more?: number;
  /** The entry's front matter, or `null` for a file that is not a library entry. `keywords` is NOT here: it
   * shapes the RANK, and a listing line shows the other three. */
  lib: Lib | null;
}
/** A library entry's front matter, PROJECTED: `asOf` is the file's own `as_of`, `""` when it has none. */
export interface Lib {
  name: string;
  description: string;
  asOf: string;
}
interface SearchResult {
  /** THE rows: one array, one shape, one order — see the contract at the top of this file. */
  files: Row[];
  /** Something was left out (the row cap, a row's hit cap, or the time budget). Never a silent omission. */
  truncated: boolean;
  stopped?: string;
  /** Set when a string query that looks like grep/regex syntax, or a phrase, matched nothing as the literal it is. */
  hint?: string;
  /** `in` paths that do not exist (only when at least one other does — all missing throws). */
  missing?: string[];
}

const OPTS = ["in", "files", "depth", "limit", "context", "budgetMs"];
const SIZE_CAP = 1_000_000; // bytes; bigger files are skipped (generated, data, bundles)
const LINE_CAP = 160; // chars of one hit line
// A RANKED SEARCH'S DEFAULT RESULT FITS THE PREVIEW the repl shows of a value (~8 KB, half head, half tail), so
// an agent that returns it whole sees the top of the ranking. Measured on a real personal library (224 entries,
// descriptions ~300 chars): a scored entry row is ~650 B with two hit lines, so 8 of them are 5.2-6.5 KB over
// eight queries, and 10 of them reach 8.1 KB. A code search's rows cost what their hits cost (HITS_PER_ROW
// bounds one), so its default is the row count of a typical code result: over the loom tree, the results
// that fit the preview had at most 20 rows. The two are told apart by what already distinguishes them, a
// scored row.
export const DEFAULTS = { rows: 20, rankedRows: 8, budgetMs: 10_000 };
// MATCHING LINES PER ROW. A hit is at most LINE_CAP chars plus ~30 bytes of JSON, so 20 of them are under 4 KB
// — half of the ~8 KB the repl shows of a value, leaving the other half for the rest of the result. That bound
// is for the hit lines alone: `context: n` asks for up to 2n more lines per hit, and gets them. And 20
// lines are enough to see where a file matches and pick a narrower query or a `read` range.
export const HITS_PER_ROW = 20;
// MATCHING LINES ON A ROW THE RANKING SCORED: its `lib` front matter is what picks an entry, and the lines say
// where it matched; `more` counts the rest and `read` shows them.
export const HITS_PER_ENTRY = 2;

// ── tokens (library ranking and word queries) ─────────────────────────────────
const STOP = new Set(
  ("a an the and or of to in on for with by at from is are was were be been it its this that these those as " +
    "not no do does did we our you your i my me they them their he she his her what why how when which who " +
    "there here than then so if but can could would should will just only also into out about after before " +
    "every each any all one two some more most very even though while yet ever never same other")
    .split(" "),
);
// A TOKEN IS A RUN OF LETTERS OR DIGITS IN ANY SCRIPT, AND ONE STRING IS ONE TOKEN ON BOTH SIDES — the same
// function reads the QUERY and the DOCUMENTS, so the two cannot disagree about what a word is unless this line
// makes them. `[^a-z0-9]+` agrees for ASCII and DROPS every other character: `心跳` tokenized to `[]`, so
// `search(["心跳"])` still found the lines (the line matcher compares substrings) and scored every row 0 —
// `rankEntries` keeps only `score > 0` — and the rows came back UNRANKED in path order while `search("心跳")`
// ranked the same rows 5, 1, 1 (card t20261107-054120-c3f1, measured both ways). NO character splitting and
// no n-grams: a CJK word is ONE token, exactly as an English one is, and splitting it into characters would
// rank a file that holds the characters anywhere above the entry that is ABOUT the word.
//
// What is unchanged: lowercasing, the stop-word list and the suffix stemming. All three are English prose
// rules, and none of them fires on a token that carries no Latin word inside it.
export function tokens(s: string): string[] {
  const out: string[] = [];
  for (const raw of s.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!raw || STOP.has(raw)) continue;
    let w = raw;
    for (const suf of ["ing", "ed", "es", "s"]) {
      if (w.length > suf.length + 3 && w.endsWith(suf)) {
        w = w.slice(0, -suf.length);
        break;
      }
    }
    out.push(w);
  }
  return out;
}

// ── the query as a line matcher ───────────────────────────────────────────────
interface Matcher {
  /** Does this line hold the query — the literal, the pattern, or ANY of the words? */
  line(s: string): boolean;
  /** Cheap whole-file prefilter: can this text hold any match at all? */
  any(text: string): boolean;
  /** The query's words, for centring a capped line's window on the reason it matched. */
  names: string[];
  caseSensitive: boolean;
}

function matcher(q: string | string[] | RegExp): Matcher {
  if (q instanceof RegExp) {
    const re = new RegExp(q.source, q.flags.replace(/[gy]/g, ""));
    return {
      line: (s) => re.test(s),
      any: (t) =>
        new RegExp(q.source, q.flags.replace(/[gy]/g, "") + (q.multiline ? "" : "m")).test(t),
      names: [],
      caseSensitive: !q.ignoreCase,
    };
  }
  if (typeof q === "string") {
    const cs = /[A-Z]/.test(q); // smart case
    const needle = cs ? q : q.toLowerCase();
    const f = (s: string) => (cs ? s : s.toLowerCase()).includes(needle);
    return { line: f, any: f, names: /^[\w$]+$/.test(q) ? [q] : [], caseSensitive: cs };
  }
  const ws = [...new Set(q.map((w) => w.toLowerCase()).filter(Boolean))];
  const hit = (s: string) => {
    const l = s.toLowerCase();
    return ws.some((w) => l.includes(w));
  };
  return { line: hit, any: hit, names: ws.filter((w) => /^[\w$]+$/.test(w)), caseSensitive: false };
}

// ── .gitignore, a working subset: comments, blank lines, `!` negation, trailing `/` = dirs only, a `/`
// anywhere but the end = anchored to the .gitignore's folder, otherwise matched against the basename at any
// depth. Last matching rule wins. Only .gitignore files at or below the searched folder are read.
interface Rule {
  base: string; // the folder holding the .gitignore
  re: RegExp;
  neg: boolean;
  dirOnly: boolean;
  anchored: boolean;
}
async function readIgnore(dir: string): Promise<Rule[]> {
  let text: string;
  try {
    text = await Deno.readTextFile(join(dir, ".gitignore"));
  } catch {
    return [];
  }
  const rules: Rule[] = [];
  for (let raw of text.split("\n")) {
    raw = raw.replace(/\r$/, "");
    if (!raw.trim() || raw.startsWith("#")) continue;
    let p = raw.replace(/(?<!\\)\s+$/, "");
    const neg = p.startsWith("!");
    if (neg) p = p.slice(1);
    const dirOnly = p.endsWith("/");
    if (dirOnly) p = p.slice(0, -1);
    const anchored = p.includes("/");
    if (p.startsWith("/")) p = p.slice(1);
    if (!p) continue;
    const re = globToRegExp(p, { extended: true, globstar: true, caseInsensitive: false });
    rules.push({ base: dir, re, neg, dirOnly, anchored });
  }
  return rules;
}
function ignored(rules: Rule[], path: string, name: string, isDir: boolean): boolean {
  let out = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    const target = r.anchored ? relative(r.base, path).split(SEPARATOR).join("/") : name;
    if (r.re.test(target)) out = !r.neg;
  }
  return out;
}

// ── the files glob ─────────────────────────────────────────────────────────────
function fileGlob(glob: string | undefined): ((rel: string, name: string) => boolean) | undefined {
  if (!glob) return undefined;
  const opts = { extended: true, globstar: true };
  if (!glob.includes("/")) {
    const re = globToRegExp(glob, opts);
    return (_rel, name) => re.test(name);
  }
  const re = globToRegExp(glob, opts);
  // `**/x` also matches `x` at the top, as rg's -g and gitignore do.
  const top = glob.startsWith("**/") ? globToRegExp(glob.slice(3), opts) : undefined;
  return (rel) => re.test(rel) || !!top?.test(rel);
}

// ── the walk and the match, STREAMED ────────────────────────────────────────────
// Listing and matching run together: files are matched as the walk lists them, so a search that hits its time
// budget returns what it found so far. Measured on the prototype, which listed first and matched after: on the
// whole apex tree (437k files) the 10 s budget ran out DURING THE WALK and the result was "after 0 files".
interface Stop {
  at?: string;
  /** Files read and matched. */
  searched: number;
  /** Files the walk handed over. */
  listed: number;
  /** The walk had not finished when the budget ran out. */
  walkCut?: boolean;
}
/** Walk `root` and call `onFile` for every candidate: skips `.git`, loom's own run records (`.loom/sessions`),
 *  a library's RETIREMENT folder `_removed/`, what .gitignore ignores, and symlinks (not followed). Stops (sets
 *  `stop.at`) once `over()` says so. */
async function walk(
  root: string,
  keep: ((rel: string, name: string) => boolean) | undefined,
  over: () => boolean,
  stop: Stop,
  onFile: (p: string) => void,
  maxDepth = Infinity,
): Promise<void> {
  const st = await Deno.stat(root);
  if (st.isFile) {
    stop.listed++;
    return onFile(root);
  }
  // Breadth-first with 32 folder reads in flight: the walk is syscall-bound, and sequential readDir was 10x
  // slower than rg's parallel walk on a 437k-file tree (measured, see the design doc).
  // Each folder carries its depth below the root: its files are kept at depth <= maxDepth, and a subfolder is
  // queued only if IT is within maxDepth — so depth 0 is the root's own files, 1 adds its immediate subfolders.
  const queue: [string, Rule[], number][] = [[root, [], 0]];
  let active = 0;
  await new Promise<void>((done) => {
    // The clock is read once per pump (about once per folder), not per file: cheap, and fine-grained enough.
    const pump = () => {
      if (queue.length && over()) {
        stop.at ??= queue[0][0];
        stop.walkCut = true;
        queue.length = 0;
      }
      while (queue.length && active < 32) {
        const [dir, rules, d] = queue.shift()!;
        active++;
        visit(dir, rules, d).finally(() => {
          active--;
          pump();
        });
      }
      if (!queue.length && !active) done();
    };
    const visit = async (dir: string, rules: Rule[], d: number) => {
      const ents: Deno.DirEntry[] = [];
      try {
        for await (const e of Deno.readDir(dir)) ents.push(e);
      } catch {
        return; // unreadable folder: skipped, like rg
      }
      // Sorted, so which files are reached first under a budget does not depend on the OS's listing order.
      ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      // Only open a .gitignore that the listing shows exists: a failed open per folder cost as much as the read.
      const mine = ents.some((e) => e.name === ".gitignore" && e.isFile)
        ? [...rules, ...await readIgnore(dir)]
        : rules;
      for (const e of ents) {
        if (e.isSymlink) continue;
        const p = join(dir, e.name);
        if (e.isDirectory) {
          if (e.name === ".git") continue;
          // `_removed/` IS THE LIBRARY'S RETIREMENT FOLDER, AND IT IS SKIPPED WHOLE: `entryOf` below
          // recognises an entry file at ANY depth. An entry is read BEFORE acting, so a retired
          // entry that answers a search is a confidently wrong instruction - the one thing this library's
          // own rule says an entry must never be. SO THE RULE IS ONE RULE, for every reader of the tree:
          // nothing reads `_removed/`. The way back in is a PATH - `read()` and a shell - which is what the
          // tombstone in a retired entry's own description is for.
          if (e.name === "_removed") continue;
          if (e.name === "sessions" && dir.endsWith(`${SEPARATOR}.loom`)) continue;
          if (ignored(mine, p, e.name, true)) continue;
          if (d + 1 <= maxDepth) queue.push([p, mine, d + 1]);
        } else if (e.isFile) {
          if (ignored(mine, p, e.name, false)) continue;
          if (keep && !keep(relative(root, p).split(SEPARATOR).join("/"), e.name)) continue;
          stop.listed++;
          onFile(p);
        }
      }
    };
    pump();
  });
}

async function textOf(p: string): Promise<string | undefined> {
  let f: Deno.FsFile;
  try {
    f = await Deno.open(p);
  } catch {
    return undefined;
  }
  try {
    const { size } = await f.stat();
    if (size > SIZE_CAP) return undefined;
    const buf = new Uint8Array(size);
    let n = 0;
    while (n < size) {
      const r = await f.read(buf.subarray(n));
      if (r === null) break;
      n += r;
    }
    let bytes: Uint8Array = buf.subarray(0, n);
    // A RUN FILE KEPT GZIPPED (`./run_gzip.ts`) is searched as the text it holds, under its own `.gz` name -
    // which `read()` opens too. Past the cap once unpacked, or not gzip after all: skipped, like any binary.
    if (isGzipKey(p) && isGzipBytes(bytes)) {
      try {
        bytes = await gunzipBytes(bytes);
      } catch {
        return undefined;
      }
      if (bytes.length > SIZE_CAP) return undefined;
    }
    // Binary: a NUL in the first 8 KB, git's own test.
    if (bytes.subarray(0, 8192).includes(0)) return undefined;
    return new TextDecoder().decode(bytes);
  } finally {
    f.close();
  }
}

function granted(path: string): boolean {
  try {
    return Deno.permissions.querySync({ name: "read", path }).state === "granted";
  } catch {
    return false;
  }
}

function shownPath(p: string, cwd: string): string {
  const r = relative(cwd, p);
  return r && !r.startsWith("..") && !isAbsolute(r) ? r.split(SEPARATOR).join("/") : p;
}

/** Path order: the order of a listing, of every unranked row, and the tie-break inside a score. */
function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ── library entries: recognised by the FILE, wherever it lives ─────────────────
// TWO NAMES, ONE MEANING: an entry is a file whose NAME says it is one, wherever it lives. `README.md` is
// an entry's own file (what it is, how to use it); `AGENT.md` is the one that sits beside the code it is
// about (`loombot/AGENT.md`), so the reader is already in the directory - the alternative was a library
// 350 entries wide that nobody in that directory suspects. The RANKING still uses the front matter, and
// what a reader picks on is `description`: "when to read this".
import { ENTRY_FILE_SET as ENTRY_FILES } from "./entry_files.ts";
interface Doc {
  name: string;
  /**
   * The entry's `keywords:` — the words a READER would type for this entry's subject where they differ from
   * its `name`, read by `frontMatterList`. `[]` for an entry that declares none, which is most of them.
   */
  keywords: string[];
  description: string;
  /** Every markdown heading, one per line: prose ABOUT the entry, which is why it is not the name. */
  headings: string;
  path: string;
  /** The entry's `as_of`, or "" — what `lib.asOf` carries. */
  asOf: string;
  body: string;
}
// Front matter is read by the ONE reader every caller shares (loom/front_matter.ts): it decides
// whether this file IS an entry (a README.md with no block is an ordinary markdown file), and @std/yaml
// is behind it. Two hand-rolled readers of the same bytes had drifted apart on quoting and escapes;
// card t20261009-204752-d54d measured it.
/** An entry, if `p` is an entry file: named README.md/README.md AND opening with front matter. */
function entryOf(p: string, text: string): Doc | undefined {
  if (!ENTRY_FILES.has(basename(p))) return undefined;
  const fm = frontMatter(text);
  if (fm === undefined) return undefined;
  const name = fm.name || basename(dirname(p));
  const description = fm.description ?? "";
  return {
    name,
    // READ BY THE ONE READER FOR A LIST field (`frontMatterList`): a YAML list and a comma-separated
    // string both answer here, and an entry that omits the field answers `[]` — the field is optional.
    keywords: frontMatterList(text, "keywords"),
    description,
    headings: text.split("\n").filter((l) => /^#{1,6} /.test(l)).join("\n"),
    asOf: fm.as_of ?? "",
    path: p,
    body: text,
  };
}
/** The three keys the ROW carries — always all three, an absent one as "" — so the shape never varies. */
function libOf(doc: Doc): Lib {
  return { name: doc.name, description: doc.description, asOf: doc.asOf };
}
/**
 * How many times `needle` occurs in `hay`, non-overlapping: each scan resumes past the hit it just counted. An
 * EMPTY needle occurs nowhere to be counted — `indexOf("")` answers 0 at every offset and would never advance.
 */
function occurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) n++;
  return n;
}

/**
 * WHAT A FIELD IS WORTH, heaviest first: `name` > `keywords` > `description` > body.
 *
 * THE ORDER IS THE WHOLE POINT OF `keywords` (card t20261107-041750-8f8c). `search` already matches file TEXT
 * literally, so recall was never the gap; what a keyword buys is RANK, for the entry whose subject the reader
 * calls by another name — presence / heartbeat / liveness / 心跳 are one subject, and an entry about it says
 * only the first. A field's weight is also what a body mention cannot outshout: an entry that merely mentions
 * a word in passing must not rank above the entry that word is ABOUT.
 *
 * A HEADING IS COUNTED WITH THE DESCRIPTION, not with the name: a heading is prose about the entry, and the
 * entry's own title is the name. The numbers are relative and they are read by BOTH branches below — the
 * literal counts occurrences, the word ranking repeats each field's tokens this many times — so one query
 * cannot be ranked two ways.
 */
const WEIGHT = { name: 6, keywords: 4, description: 3, heading: 3, body: 1 } as const;

/** The fields the entry ranking weighs, each with the text it contributes. */
function fieldsOf(doc: Doc): { text: string; weight: number }[] {
  return [
    // The name's hyphens become spaces so a two-word phrase can match it: "such-words" holds "such words".
    { text: doc.name.replace(/-/g, " "), weight: WEIGHT.name },
    { text: doc.keywords.join("\n"), weight: WEIGHT.keywords },
    { text: doc.description, weight: WEIGHT.description },
    { text: doc.headings, weight: WEIGHT.heading },
    { text: doc.body, weight: WEIGHT.body },
  ];
}

/**
 * The entry ranking, dispatched on the SAME three query kinds as the line matcher above, so ONE query answers
 * ONE question in both halves of a result. A RegExp and a literal string are matched AS WRITTEN — how often
 * the query itself occurs in each field, times that field's `WEIGHT` — and only an array of WORDS is
 * tokenized by `tokens()` and scored by BM25 (k1 1.2, b 0.75) over a bag built the same way. Tokenizing a
 * literal too is how `search("no-such-word-xyzzy")` came back with 0 hit lines and 131 ranked entries whose
 * only connection to the query was the words 'such' and 'word': the two halves answered different questions
 * and nothing in the object said so (card t20261019-074316-e80c).
 */
function rankEntries(docs: Doc[], q: string | string[] | RegExp): { doc: Doc; score: number }[] {
  if (q instanceof RegExp || typeof q === "string") {
    let countIn: (text: string) => number;
    if (q instanceof RegExp) {
      const g = new RegExp(q.source, q.flags.replace(/[gy]/g, "") + "g");
      countIn = (text) => text.match(g)?.length ?? 0;
    } else {
      // Smart case, exactly as `matcher` reads the same string: case-insensitive unless it has a capital.
      const cs = /[A-Z]/.test(q);
      const needle = cs ? q : q.toLowerCase();
      const hay = (s: string) => cs ? s : s.toLowerCase();
      countIn = (text) => occurrences(hay(text), needle);
    }
    return docs.map((doc) => ({
      doc,
      score: fieldsOf(doc).reduce((sum, f) => sum + f.weight * countIn(f.text), 0),
    }))
      .filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  }
  const words = [...new Set(tokens(q.join(" ")))];
  const toks = docs.map((d) => {
    // A FIELD IS WORTH ITS WEIGHT: its tokens are repeated that many times, and BM25's tf saturates, so the
    // order BETWEEN the fields is monotone rather than proportional — a weight 6 hit still beats a 4.
    const bag: string[] = [];
    for (const f of fieldsOf(d)) {
      const t = tokens(f.text);
      for (let i = 0; i < f.weight; i++) bag.push(...t);
    }
    return bag;
  });
  const avg = toks.reduce((s, t) => s + t.length, 0) / Math.max(1, toks.length);
  const df = new Map<string, number>();
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) ?? 0) + 1);
  const N = docs.length;
  return docs.map((doc, i) => {
    const tf = new Map<string, number>();
    for (const w of toks[i]) tf.set(w, (tf.get(w) ?? 0) + 1);
    let score = 0;
    for (const w of words) {
      const f = tf.get(w);
      if (!f) continue;
      const n = df.get(w) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * (f * 2.2) / (f + 1.2 * (1 - 0.75 + 0.75 * toks[i].length / avg));
    }
    return { doc, score };
  }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
}

// THE LINE AS `read` RENDERS IT. `read` prints `NNN: <the line, byte for byte>`, so a hit's text is that same
// line: the indentation is KEPT (it is structure in code, and the `.trim()` that used to be here ate it), and
// the line is cut only past LINE_CAP, with `…` marking the cut so it is never silent — a window centred on the
// first query word, so the reason the line matched is inside what is shown.
function renderLine(s: string, m: Matcher): string {
  if (s.length <= LINE_CAP) return s;
  let at = 0;
  const l = m.caseSensitive ? s : s.toLowerCase();
  for (const w of m.names) {
    const i = l.indexOf(m.caseSensitive ? w : w.toLowerCase());
    if (i >= 0) {
      at = i;
      break;
    }
  }
  const from = Math.max(0, Math.min(at - 40, s.length - LINE_CAP));
  return (from ? "…" : "") + s.slice(from, from + LINE_CAP) +
    (from + LINE_CAP < s.length ? "…" : "");
}

// ── grep habit ─────────────────────────────────────────────────────────────────
// Measured: of 154 search calls, 25 were strings and 6 of those were REGEX SYNTAX in a string (`"a|b"`,
// `"run.*<ts>"`, `"T\\d\\dZ"`), which as a literal matches nothing. Each cost a call; this says why at once.
// A PHRASE is the same habit from the other side: "submit form" reads as two words to the person who typed
// it and is one literal to this verb, so when it matches nothing the hint offers its words as an array.
const GREPLIKE = /\||\.[*+?]|\\[dwsbDWSB.|()[\]]|\[\^?[^\]]+\]|\(\?/;
export function grepHint(q: string): string | undefined {
  if (!GREPLIKE.test(q)) {
    const words = q.split(/[^\p{L}\p{N}_$-]+/u).filter(Boolean);
    return /\S\s+\S/.test(q) && words.length > 1
      ? `a string query is a LITERAL, and ${
        JSON.stringify(q)
      } matched nothing as one. For any of its words pass an array (${JSON.stringify(words)}).`
      : undefined;
  }
  const words = q.split(/\\?\|/).map((w) => w.trim()).filter(Boolean);
  const arr = words.length > 1 && words.every((w) => /^[\w$-]+$/.test(w))
    ? `, or any of several words as an array (${JSON.stringify(words)})`
    : "";
  return `a string query is a LITERAL, and ${
    JSON.stringify(q)
  } matched nothing as one. For a pattern pass a RegExp (/.../)${arr}.`;
}

// ── the verb ───────────────────────────────────────────────────────────────────
function isOptions(q: unknown): q is SearchOpts {
  return typeof q === "object" && q !== null && !Array.isArray(q) && !(q instanceof RegExp);
}

/**
 * `search` with its clock injected (the time budget is tested with a clock that ticks per check). `in` is
 * paths only: every string in it is a path, "library" included — the library roots are `loom.libraries`.
 *
 * `cwd` is what `in` resolves against and what result paths are reported relative to — an ARGUMENT
 * whose default is the process cwd, not a read of the process global inside the verb. The cwd is
 * PROCESS-wide, so the only other way to aim the verb at a directory is `Deno.chdir`, which moves it for
 * everything else in the process; `deno test --parallel` is ONE process with one isolate per FILE, so a
 * test file that chdir'd made every sibling file's paths belong to its temp dir (audit 2026-10-17:
 * tests/spawned.ts:57, tests/disk_gate_test.ts:19, tests/rollout_surface_test.ts:4198). A THUNK and not
 * a string because `js_repl.ts` builds this verb once at module load and the repl lets a caller
 * `Deno.chdir` afterwards: read per call, the default is the cwd at the moment of the search, which is
 * exactly what production did before this argument existed.
 */
export function makeSearch(now: () => number = Date.now, cwd: () => string = Deno.cwd) {
  return async function search(
    pattern?: Pattern | SearchOpts,
    opts: SearchOpts = {},
  ): Promise<SearchResult> {
    // An options object as the ONLY argument means LIST: `search({ in, depth, files })`. It is told apart
    // from a query by shape — a query is a string, an array or a RegExp, never a plain object.
    if (isOptions(pattern)) {
      if (arguments.length > 1) {
        throw new Error(
          "search: an options object as the FIRST argument means list — pass it alone, or a pattern first",
        );
      }
      opts = pattern;
      pattern = undefined;
    }
    if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
      throw new Error(
        "search(pattern, opts): opts is an object like { in, files, limit, context }",
      );
    }
    const bad = Object.keys(opts).filter((k) => !OPTS.includes(k));
    if (bad.length) {
      throw new Error(
        `search() has no ${bad.map((b) => JSON.stringify(b)).join(", ")} option — it takes ${
          OPTS.join(", ")
        }.`,
      );
    }
    const listing = pattern === undefined || pattern === null || pattern === "";
    if (
      opts.depth !== undefined &&
      !(opts.depth === Infinity || (Number.isInteger(opts.depth) && opts.depth >= 0))
    ) {
      throw new Error(
        "search: depth is a whole number of folder levels (0 = the root's own files)",
      );
    }
    if (!listing) {
      const ok = typeof pattern === "string" || pattern instanceof RegExp ||
        (Array.isArray(pattern) && pattern.length > 0 &&
          pattern.every((w) => typeof w === "string" && w));
      if (!ok) {
        throw new Error(
          "search: pattern is a string (a literal), a non-empty array of strings (any of these words), or a RegExp",
        );
      }
    }
    // ONE number, not a second shape, and ONE meaning: the most ROWS returned. It used to take
    // `{ files, hits, entries }` — a caller had to know WHICH dimension they were capping before they could
    // cap it — and its default capped the hits of EVERY search at 200, which is a terminal's problem and not a
    // program's. One rule for both modes: the most ROWS, default DEFAULTS.rows, and truncated says when it cut.
    if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 0)) {
      throw new Error(
        "search: limit is a whole number of rows (0 = none returned) — the most rows returned, for a search and a listing alike",
      );
    }
    if (opts.context !== undefined && (!Number.isInteger(opts.context) || opts.context < 0)) {
      throw new Error(
        "search: context is a whole number of lines either side of a hit (0 = the hit lines alone)",
      );
    }
    const ctx = opts.context ?? 0;
    const budget = opts.budgetMs ?? DEFAULTS.budgetMs;
    const deadline = now() + budget;
    const over = () => now() > deadline;
    // Read ONCE per call: every path in this search resolves against one directory, even if something
    // chdirs mid-walk. The default is the process cwd, so production is unchanged.
    const dir = cwd();

    const given = opts.in === undefined ? ["."] : Array.isArray(opts.in) ? opts.in : [opts.in];
    if (!given.length) {
      throw new Error("search: in is a path or an array of paths (default: the workdir)");
    }
    const roots: string[] = [];
    const missing: string[] = [];
    const reals = new Set<string>();
    for (const i of given) {
      if (typeof i !== "string" || !i) {
        throw new Error("search: in is a path or an array of paths (default: the workdir)");
      }
      let real: string;
      try {
        real = await Deno.realPath(resolve(dir, i));
      } catch (e0) {
        // ONE FILE KEPT GZIPPED: `in` names `.../history-3.jsonl`, the name a compaction summary quotes, and the
        // file on disk is `history-3.jsonl.gz` (`./run_gzip.ts`). That file is what is searched.
        let e = e0;
        if (e instanceof Deno.errors.NotFound && !isGzipKey(i)) {
          try {
            real = await Deno.realPath(resolve(dir, i + GZIP_SUFFIX));
            if (!granted(real)) throw e;
            if (!reals.has(real)) {
              reals.add(real);
              roots.push(resolve(dir, i + GZIP_SUFFIX));
            }
            continue;
          } catch (e2) {
            e = e2 instanceof Deno.errors.NotCapable || e2 instanceof Deno.errors.PermissionDenied
              ? e2
              : e;
          }
        }
        // Resolving needs read access too, so a path outside the grants fails HERE, not at the check below.
        if (e instanceof Deno.errors.NotCapable || e instanceof Deno.errors.PermissionDenied) {
          throw new Error(
            `search: ${
              JSON.stringify(i)
            } is outside what this repl may read (the same grants as read())`,
          );
        }
        // Missing is not fatal while another path exists: a library root that has no entries YET (the workdir's
        // .loom/library in a fresh repo) is named in the prompt and must not break the search of the others.
        missing.push(i);
        continue;
      }
      // The REAL path is what gets read, so the real path is what is checked (as read() does).
      if (!granted(real)) {
        throw new Error(
          `search: ${
            JSON.stringify(i)
          } is outside what this repl may read (the same grants as read())`,
        );
      }
      // Walked as SPELLED, so paths come back the way the caller wrote them (a root named `/var/...` answers
      // `/var/...`); the real path was what got checked, and the walk follows no link below the root.
      if (!reals.has(real)) {
        reals.add(real);
        roots.push(resolve(dir, i));
      }
    }
    if (!roots.length) {
      throw new Error(
        `search: ${
          missing.map((m) => JSON.stringify(m)).join(", ")
        } does not exist — in takes PATHS (default: the workdir)`,
      );
    }

    const res: SearchResult = {
      files: [],
      truncated: false, // set when a cap or the time budget leaves something out; never silent
      ...(missing.length ? { missing } : {}),
    };
    const stop: Stop = { searched: 0, listed: 0 };
    const maxDepth = opts.depth ?? Infinity;
    const keep = fileGlob(opts.files);

    if (listing) {
      // LIST: ONE row per file, in path order — an entry file carrying its front matter in `lib`, every other
      // file with `lib: null` — and no ranking, so no `score`, and no lines to show, so `hits: []` (the shape
      // does not change with the mode: an empty array is a value, a missing field would be a branch). This is
      // the browse view: `search({ in: <entry folder>, depth: 1 })`.
      const all = new Set<string>();
      for (const r of roots) await walk(r, keep, over, stop, (p) => void all.add(p), maxDepth);
      // THE ROW CAP APPLIES TO BOTH MODES — a result cannot be unbounded — and `truncated` says when it cut, because a cap nobody is told about is the one failure this verb must not have.
      // The order is the path a CALLER sees, and the cap goes on BEFORE anything is read.
      const cap = opts.limit ?? DEFAULTS.rows;
      const listed = [...all].sort((a, b) => byPath(shownPath(a, dir), shownPath(b, dir)));
      const shown = listed.slice(0, cap);
      res.truncated = cap < listed.length;
      const read: string[] = []; // the files whose front matter was read, for the `stopped` sentence
      res.files = await Promise.all(
        shown.map(async (p): Promise<Row> => {
          const named = ENTRY_FILES.has(basename(p));
          if (named) read.push(p);
          const doc = named
            ? await textOf(p).then((t) => (t === undefined ? undefined : entryOf(p, t)))
            : undefined;
          return { path: shownPath(p, dir), hits: [], lib: doc ? libOf(doc) : null };
        }),
      );
      stop.searched = read.length;
    } else {
      const q = pattern as string | string[] | RegExp;
      const m = matcher(q);
      type Found = {
        path: string;
        lines: string[];
        /** The 1-based numbers of EVERY matching line, in line order. */
        hits: number[];
        /** The entry this file IS, when its name and its front matter say so — the row's `lib`. */
        doc?: Doc;
      };
      const found: Found[] = [];
      const docs: Doc[] = [];
      // A producer (the walk) and 16 consumers (read + match), joined by a queue.
      const pending: string[] = [];
      const seen = new Set<string>();
      const waiters: (() => void)[] = [];
      let walking = true;
      const wakeAll = () => waiters.splice(0).forEach((w) => w());
      const onFile = (p: string) => {
        if (seen.has(p)) return;
        seen.add(p);
        pending.push(p);
        waiters.shift()?.();
      };
      const consume = async () => {
        while (true) {
          const p = pending.shift();
          if (p === undefined) {
            if (!walking) return;
            await new Promise<void>((r) => waiters.push(r));
            continue;
          }
          if (over()) {
            stop.at ??= p;
            pending.length = 0;
            return;
          }
          const text = await textOf(p);
          stop.searched++;
          if (text === undefined) continue;
          // A LIBRARY ENTRY IS A FILE. It is ranked AND its matching lines are its own, in the SAME row: it
          // used to be diverted to the entry half before the line half ever saw it, which is why an entry's
          // hits came back empty — and why the two halves seemed to answer different questions
          // (card t20261019-074316-e80c: that measurement was about the QUERY being read two ways, a literal
          // against a tokenized array, and never about an entry's lines being withheld).
          const doc = entryOf(p, text);
          if (doc) docs.push(doc);
          if (!doc && !m.any(text)) continue;
          const lines = text.split("\n");
          if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop(); // the final newline ends a line
          const hits: number[] = [];
          for (let n = 0; n < lines.length; n++) if (m.line(lines[n])) hits.push(n + 1);
          if (doc || hits.length) found.push({ path: p, lines, hits, doc });
        }
      };
      const consumers = Array.from({ length: 16 }, consume);
      try {
        for (const r of roots) await walk(r, keep, over, stop, onFile, maxDepth);
      } finally {
        walking = false;
        wakeAll();
      }
      await Promise.all(consumers);

      // The ENTRY ranking — the ONE ranking this verb keeps, and the one the prompt's first instruction leans
      // on — from the SAME query the line half read (see `rankEntries`), so one query answers one question in
      // both halves. Ranked ONCE: it used to be computed twice and only the second result used. Ties are
      // ranked by path, so the order never depends on the order the files were read in.
      const scoreOf = new Map<string, number>();
      for (const { doc, score } of rankEntries(docs, q)) scoreOf.set(doc.path, score);
      // ONE ROW PER FILE. `context: n` brings n lines either side of each hit back as FURTHER HITS in that
      // row's list: one entry per line, merged and in line order, so a hit with its context is the block
      // `read` prints for those lines. Deduped, so two hits nearer than 2*context give their shared lines once.
      const hitsOf = (x: Found, cap: number): Hit[] => {
        const list: Hit[] = [];
        let reached = 0;
        for (const line of x.hits.slice(0, cap)) {
          const to = Math.min(x.lines.length, line + ctx);
          for (let n = Math.max(1, line - ctx); n <= to; n++) {
            if (n <= reached) continue;
            list.push({ line: n, text: renderLine(x.lines[n - 1], m) });
            reached = n;
          }
        }
        return list;
      };
      // The matching lines NOT in the row: past the last line it returned, so a match that came back as a
      // later hit's `context` neighbour is never also counted as left out.
      const moreOf = (x: Found, cap: number): number => {
        const last = Math.min(x.lines.length, x.hits[cap - 1] + ctx);
        return x.hits.filter((n) => n > last).length;
      };
      let rows: Row[] = found
        // A ROW HAS TO SAY SOMETHING: a matching line, or a ranking. An entry file that matched no line AND
        // that the ranking did not score has nothing to say and is not a row — without this it would be a row
        // with `hits: []` and no score, i.e. every entry in the tree appearing in every search's answer.
        .filter((x) => x.hits.length > 0 || scoreOf.has(x.path))
        .map((x) => {
          const score = scoreOf.get(x.path);
          const cap = score === undefined ? HITS_PER_ROW : HITS_PER_ENTRY;
          return {
            path: shownPath(x.path, dir),
            ...(score === undefined ? {} : { score: Math.round(score * 100) / 100 }),
            hits: hitsOf(x, cap),
            ...(x.hits.length > cap ? { more: moreOf(x, cap) } : {}),
            lib: x.doc ? libOf(x.doc) : null,
          };
        });
      // ONE ORDER, and a caller can predict it: a row the ranking SCORED comes first (by score, then path), and
      // every other row follows in path order.
      rows.sort((a, b) => {
        if (a.score !== undefined || b.score !== undefined) {
          return (b.score ?? -Infinity) - (a.score ?? -Infinity) || byPath(a.path, b.path);
        }
        return byPath(a.path, b.path);
      });
      // A SEARCH IS CAPPED LIKE A LISTING — ONE RULE FOR BOTH MODES: the most rows returned, default
      // `DEFAULTS.rows` (`DEFAULTS.rankedRows` once the ranking scored a row), and `truncated` says when it
      // cut. The rows are already in the order the caller would have seen them (scored first, then path
      // order), so a cut cannot hide the best of them, and a caller who needs every row raises `limit`.
      const cap = opts.limit ??
        (rows[0]?.score === undefined ? DEFAULTS.rows : DEFAULTS.rankedRows);
      if (cap < rows.length) {
        rows = rows.slice(0, cap);
        res.truncated = true;
      }
      res.files = rows;
      if (rows.some((r) => r.more)) res.truncated = true;
      if (typeof q === "string" && !rows.length && stop.at === undefined) {
        const hint = grepHint(q);
        if (hint) res.hint = hint;
      }
    }
    if (stop.at !== undefined) {
      res.stopped =
        `time budget ${
          budget / 1000
        }s reached after searching ${stop.searched} of ${stop.listed} files` +
        `${
          stop.walkCut ? " listed so far (the walk was not finished)" : ""
        }; what was found so far is here — narrow with in or files`;
      res.truncated = true;
    }
    return res;
  };
}

export const search = makeSearch();
