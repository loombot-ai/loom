// `search(pattern, { in, files, depth, limit, context, budgetMs })` — one verb for code and for library entries,
// with no shell and so no quoting. Design and measurement: tracking:search-verb,
// tracking:search-verb-measurement (240 trials: Haiku pass 36/60 -> 48/60, code-task tokens halved).
//
// THE CONTRACT (Xiaohu, 2026-10-19; card t20261019-055831-dbf5): pattern + in + context + limit, and a result
// that carries EVERY match, in path order then line order, as `{ path, hits: [{ line, text }] }` — no file-level
// ranking, no per-file score and no `mode` field, because the honest simplification was to REMOVE the variation
// rather than to declare it. `context: n` brings the neighbouring lines back as further hit entries in the same
// list, so a hit block is exactly what `read` prints for those lines, and a hit's `text` is the line AS `read`
// renders it (indentation kept; only a line past LINE_CAP is cut, and the cut is marked). ONE ranking stays, of
// library ENTRIES (`rankEntries` below), because the prompt's first instruction leans on it — ranked on the
// query KIND the line half read the same query with: a literal string matches entries as the literal it is, and
// only an array of WORDS is tokenized. The file-level BM25 a word array used to rank files by is GONE, with the
// reorder it caused: it was the only reason the order was ever unpredictable (measured: one word in one file
// came back 474, 772, 1).
//
// Decisions it carries (Xiaohu, 2026-09-27/28/29): `in` takes PATHS only and defaults to the workdir — no
// keyword: this agent's library roots are the value `loom.libraries`, passed like any array of paths
// (tracking:search-verb, "Can the keyword go?": Haiku pass 24/30 with it vs 19/30 with the keyword); the result is
// STRUCTURED; the engine is pure JS (rg measured and left out: as fast or slower on loom, and on a 437k-file tree
// both are far over an interactive budget). A library ENTRY is recognised by its FILE — a SKILL.md or MEMORY.md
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

import { frontMatter } from "./front_matter.ts";

type Pattern = string | string[] | RegExp | undefined | null;
interface SearchOpts {
  in?: string | string[];
  files?: string;
  /** The most of each thing shown: hit LINES (a context line is a line too), ranked entries, or files when listing. */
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
interface FileHits {
  path: string;
  hits?: Hit[];
}
export interface Entry {
  name: string;
  description: string;
  path: string;
  /** Present when ranked (a query); a listing gives entries in path order and no score. */
  score?: number;
}
interface SearchResult {
  total: { matches: number; files: number; entries?: number };
  shown: { files: number; hits: number; entries?: number };
  truncated: boolean;
  stopped?: string;
  /** Set when a string query that looks like grep/regex syntax matched nothing as the literal it is. */
  hint?: string;
  /** `in` paths that do not exist (only when at least one other does — all missing throws). */
  missing?: string[];
  files: FileHits[];
  entries?: Entry[];
}

const OPTS = ["in", "files", "depth", "limit", "context", "budgetMs"];
const SIZE_CAP = 1_000_000; // bytes; bigger files are skipped (generated, data, bundles)
const LINE_CAP = 160; // chars of one hit line
export const DEFAULTS = { hits: 200, listFiles: 50, entries: 5, budgetMs: 10_000 };

// ── tokens (library ranking and word queries) ─────────────────────────────────
const STOP = new Set(
  ("a an the and or of to in on for with by at from is are was were be been it its this that these those as " +
    "not no do does did we our you your i my me they them their he she his her what why how when which who " +
    "there here than then so if but can could would should will just only also into out about after before " +
    "every each any all one two some more most very even though while yet ever never same other")
    .split(" "),
);
export function tokens(s: string): string[] {
  const out: string[] = [];
  for (const raw of s.toLowerCase().split(/[^a-z0-9]+/)) {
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
          // `_removed/` IS THE LIBRARY'S RETIREMENT FOLDER, AND IT IS SKIPPED WHOLE (card
          // t20261020-033011-31c4, closed by the cleanup pass t20261020-035954-7bd3). It was ALREADY out of
          // the LISTING, but only BY DEPTH: `listEntries` prints the entry files of depth-1 folders, so a
          // folder of retired entries produced no line while `entryOf` below recognises an entry file at
          // ANY depth and served a retired one as a ranked ENTRY. Measured 2026-10-19:
          // `search(["quoting inside repl code"], { in: loom.libraries })` returned
          // `_removed/quoting-inside-repl-code/MEMORY.md`. An entry is read BEFORE acting, so a retired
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
    const bytes = buf.subarray(0, n);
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

// ── library entries: recognised by the FILE, wherever it lives ─────────────────
// THREE NAMES, ONE MEANING: an entry is a file whose NAME says it is one, wherever it lives. `AGENT.md`
// is the one that sits beside the code it is about (`loomd/AGENT.md`), so the reader is already in the
// directory - the alternative was a library 350 entries wide that nobody in that directory suspects.
import { ENTRY_FILE_SET as ENTRY_FILES } from "./entry_files.ts";
interface Doc {
  name: string;
  description: string;
  path: string;
  head: string;
  body: string;
}
// Front matter is read by the ONE reader every caller shares (loom/front_matter.ts): it decides
// whether this file IS an entry (a SKILL.md with no block is an ordinary markdown file), and @std/yaml
// is behind it. Two hand-rolled readers of the same bytes had drifted apart on quoting and escapes;
// card t20261009-204752-d54d measured it.
/** An entry, if `p` is an entry file: named SKILL.md/MEMORY.md AND opening with front matter. */
function entryOf(p: string, text: string): Doc | undefined {
  if (!ENTRY_FILES.has(basename(p))) return undefined;
  const fm = frontMatter(text);
  if (fm === undefined) return undefined;
  const name = fm.name || basename(dirname(p));
  const description = fm.description ?? "";
  const headings = text.split("\n").filter((l) => /^#{1,6} /.test(l));
  return {
    name,
    description,
    path: p,
    head: [name.replace(/-/g, " "), description, ...headings].join("\n"),
    body: text,
  };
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
 * The entry ranking, dispatched on the SAME three query kinds as the line matcher above, so ONE query answers
 * ONE question in both halves of a result. A RegExp and a literal string are matched AS WRITTEN — how often the
 * query itself occurs, name + description + headings counted 3x (the boost the RegExp branch always had) — and
 * only an array of WORDS is tokenized by `tokens()` and scored by BM25 (k1 1.2, b 0.75) over that same head
 * (3x) plus the body. Tokenizing a literal too is how `search("no-such-word-xyzzy")` came back with 0 hit lines
 * and 131 ranked entries whose only connection to the query was the words 'such' and 'word': the two halves
 * answered different questions and nothing in the object said so (card t20261019-074316-e80c).
 */
function rankEntries(docs: Doc[], q: string | string[] | RegExp): { doc: Doc; score: number }[] {
  if (q instanceof RegExp || typeof q === "string") {
    let scoreOf: (doc: Doc) => number;
    if (q instanceof RegExp) {
      const g = new RegExp(q.source, q.flags.replace(/[gy]/g, "") + "g");
      scoreOf = (doc) => 3 * (doc.head.match(g)?.length ?? 0) + (doc.body.match(g)?.length ?? 0);
    } else {
      // Smart case, exactly as `matcher` reads the same string: case-insensitive unless it has a capital.
      const cs = /[A-Z]/.test(q);
      const needle = cs ? q : q.toLowerCase();
      const hay = (s: string) => cs ? s : s.toLowerCase();
      scoreOf = (doc) =>
        3 * occurrences(hay(doc.head), needle) + occurrences(hay(doc.body), needle);
    }
    return docs.map((doc) => ({ doc, score: scoreOf(doc) }))
      .filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  }
  const words = [...new Set(tokens(q.join(" ")))];
  const toks = docs.map((d) => {
    const h = tokens(d.head);
    return [...h, ...h, ...h, ...tokens(d.body)];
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
const GREPLIKE = /\||\.[*+?]|\\[dwsbDWSB.|()[\]]|\[\^?[^\]]+\]|\(\?/;
export function grepHint(q: string): string | undefined {
  if (!GREPLIKE.test(q)) return undefined;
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
    // ONE number, not a second shape: `limit` is the most hit LINES returned (and, when listing, the most
    // files/entries). It used to take `{ files, hits, entries }`, so a caller had to know WHICH dimension they
    // were capping before they could cap it.
    if (opts.limit !== undefined && (!Number.isInteger(opts.limit) || opts.limit < 0)) {
      throw new Error(
        "search: limit is a whole number of lines (0 = none shown) — the most hits returned, or the most files when listing",
      );
    }
    if (opts.context !== undefined && (!Number.isInteger(opts.context) || opts.context < 0)) {
      throw new Error(
        "search: context is a whole number of lines either side of a hit (0 = the hit lines alone)",
      );
    }
    const maxFiles = opts.limit ?? DEFAULTS.listFiles;
    const maxHits = opts.limit ?? DEFAULTS.hits;
    const maxEntries = opts.limit ?? DEFAULTS.entries;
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
      } catch (e) {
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
      total: { matches: 0, files: 0 },
      shown: { files: 0, hits: 0 },
      truncated: false,
      files: [],
      ...(missing.length ? { missing } : {}),
    };
    const stop: Stop = { searched: 0, listed: 0 };
    const maxDepth = opts.depth ?? Infinity;
    const keep = fileGlob(opts.files);

    if (listing) {
      // LIST: entry files as entries (their front matter, no ranking, path order), every other file as a path.
      // This is the browse view readLib used to append: `search({ in: <entry folder>, depth: 1 })`.
      const all = new Set<string>();
      for (const r of roots) await walk(r, keep, over, stop, (p) => void all.add(p), maxDepth);
      const sorted = [...all].sort();
      const entries: Entry[] = [];
      const plain: string[] = [];
      await Promise.all(sorted.map(async (p) => {
        const doc = ENTRY_FILES.has(basename(p))
          ? await textOf(p).then((t) => (t === undefined ? undefined : entryOf(p, t)))
          : undefined;
        if (doc) entries.push({ name: doc.name, description: doc.description, path: doc.path });
        else plain.push(p);
      }));
      entries.sort((a, b) => (a.path < b.path ? -1 : 1));
      plain.sort();
      stop.searched = entries.length;
      res.total.files = plain.length;
      res.files = plain.slice(0, maxFiles).map((p) => ({ path: shownPath(p, dir) }));
      res.shown.files = res.files.length;
      res.truncated = plain.length > maxFiles;
      if (entries.length) {
        const cap = opts.limit ?? DEFAULTS.listFiles;
        res.entries = entries.slice(0, cap).map((e) => ({ ...e, path: shownPath(e.path, dir) }));
        res.total.entries = entries.length;
        res.shown.entries = res.entries.length;
        if (entries.length > cap) res.truncated = true;
      }
    } else {
      const q = pattern as string | string[] | RegExp;
      const m = matcher(q);
      type Found = {
        path: string;
        lines: string[];
        /** The 1-based numbers of EVERY matching line, in line order. */
        hits: number[];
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
          const doc = entryOf(p, text);
          if (doc) {
            docs.push(doc); // ranked as an ENTRY below, not listed as lines
            continue;
          }
          if (!m.any(text)) continue;
          const lines = text.split("\n");
          if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop(); // the final newline ends a line
          const hits: number[] = [];
          for (let n = 0; n < lines.length; n++) if (m.line(lines[n])) hits.push(n + 1);
          if (hits.length) found.push({ path: p, lines, hits });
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

      // EVERY match, in PATH ORDER then LINE ORDER. No file-level score and no re-ordering inside a file:
      // the array a caller reads around is the file's own order, which is what makes the lines of a hit block
      // the same lines `read` prints.
      const ordered = [...found].sort((a, b) => {
        const pa = shownPath(a.path, dir);
        const pb = shownPath(b.path, dir);
        return pa < pb ? -1 : pa > pb ? 1 : 0;
      });
      res.total.files = ordered.length;
      res.total.matches = ordered.reduce((s, f) => s + f.hits.length, 0);
      let hitLines = 0; // hit LINES shown so far, the context lines included
      for (const f of ordered) {
        if (hitLines >= maxHits) {
          res.truncated = true; // this file, and every file after it, had matches left out
          break;
        }
        // `context: n` brings n lines either side of each hit back as FURTHER HIT ENTRIES in the same list:
        // one entry per line, merged and in line order, so a hit with its context is the block `read` prints
        // for those lines. Deduped, so hits nearer than 2*context give their shared lines once.
        const rows: Hit[] = [];
        let reached = 0;
        for (const line of f.hits) {
          const to = Math.min(f.lines.length, line + ctx);
          for (let n = Math.max(1, line - ctx); n <= to; n++) {
            if (n <= reached) continue;
            rows.push({ line: n, text: renderLine(f.lines[n - 1], m) });
            reached = n;
          }
        }
        const take = rows.slice(0, maxHits - hitLines);
        if (take.length < rows.length) res.truncated = true;
        hitLines += take.length;
        res.files.push({ path: shownPath(f.path, dir), hits: take });
      }
      res.shown = { files: res.files.length, hits: hitLines };

      // Entries — the ONE ranking this verb keeps, and the one the prompt's first instruction leans on:
      // present only when the searched paths held entry files at all, and ranked from the query the LINE half
      // read (see `rankEntries`), so the entries and the totals answer the same question. Ranked ONCE: it used
      // to be computed twice and only the second result used.
      if (docs.length) {
        docs.sort((a, b) => (a.path < b.path ? -1 : 1)); // ties rank the same whatever the read order
        const ranked = rankEntries(docs, q);
        if (ranked.length) {
          const top = ranked.slice(0, maxEntries);
          res.entries = top.map(({ doc, score }) => ({
            name: doc.name,
            description: doc.description,
            path: shownPath(doc.path, dir),
            score: Math.round(score * 100) / 100,
          }));
          res.total.entries = ranked.length;
          res.shown.entries = top.length;
          if (ranked.length > top.length) res.truncated = true;
        }
      }
      if (
        typeof q === "string" && res.total.matches === 0 && !res.total.entries &&
        stop.at === undefined
      ) {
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
