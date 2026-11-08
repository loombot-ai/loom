import { ENTRY_FILES } from "./entry_files.ts";
/**
 * THE LIBRARY CHECKS — what has gone stale, what is dated wrong, what is duplicated, what sits in the
 * wrong root, what nobody reads, and what points nowhere. Each returns a `Group`: the items, and why.
 *
 * THE REPORT THAT ASSEMBLED THEM IS GONE (2026-10-05). `libraryReport`, `renderLibrary` and `libraryJson`
 * rendered every group into one page, and `loom-doctor --library` was the only door onto it; when the
 * doctor became `loom --doctor` that door went with it, and a surface nobody can reach is a lie about how
 * the product works. What a machine reads now is `loom --doctor`'s own `report.json`, which uses
 * `loadEntries` and `LibRoot` from here and nothing else.
 *
 * A CHECK deletes, moves and edits NOTHING, and adds nothing to the harness: no counter, no new file, no
 * change to a verb. Every fact comes from files that already exist — the entries themselves, git,
 * and the transcripts loom already writes. Each item carries the entry's path, the reason, and a
 * SUGGESTED action for a person (or an agent told to) to take.
 *
 * Built as C of `tracking:library-design-review`, which automates what the 2026-09-27
 * cleanup did by hand. The two similarity thresholds below (near-duplicates, wrong root) were
 * CALIBRATED on the backups taken before that cleanup: run on them, the checks flag the five pairs it
 * merged and the eight entries it moved. The doc records both calibration runs and today's output.
 */
import { dirname, join, relative } from "@std/path";

import { frontMatter } from "./front_matter.ts";
import { gitEnv } from "./gitenv.ts";

/**
 * THE ROOTS THE REPORT KNOWS, IN THE VOCABULARY THERE IS NOW ONE OF: `library.ts` says the library is TWO
 * trees - the SYSTEM one, read-only and never what a flag points at, and the USER library, which is
 * `~/.loom/library` unless `--library PATH` names another. `workdir` is the third thing this report still
 * audits (`<cwd>/.loom/library`, the repo-scoped root loom stopped reading on 2026-10-01).
 *
 * IT IS `user` AND NOT `global` (Xiaohu, 2026-10-05): `--global-root` retired with the flags, and this word
 * is what a person reads in `--json` - it has to be the word the flag uses, or the report describes the one
 * user library with the name that was just taken away from it.
 */
type RootKind = "system" | "user" | "workdir";

/** A library root and which of the three it is. */
export interface LibRoot {
  kind: RootKind;
  dir: string;
}

/**
 * One `README.md` (an entry's own file) or `AGENT.md` (beside code) inside an entry folder.
 *
 * IT CARRIED A `file: EntryFileName` UNTIL 2026-11-08 (card `t20261108-193153-57a1`), read by exactly one
 * rule — "a MEMORY declares `as_of`" — and `as_of` is now required of every entry, so nothing read the name
 * any more and the field went with the rule. A union type was there because a hand-written union went stale
 * the moment a third name was added; there is nothing left for it to hold.
 */
interface EntryFile {
  path: string;
  body: string;
  fm: Record<string, string>;
  mtime: number;
}

/** An entry: a folder holding at least one entry file (`README.md`, or `AGENT.md` beside code). */
export interface Entry {
  root: LibRoot;
  name: string;
  dir: string;
  files: EntryFile[];
  /** Every entry file's text, joined: what the similarity and citation checks read. */
  body: string;
}

/** One finding. `action` is a suggestion; nothing here ever carries it out. */
export interface Item {
  path: string;
  reason: string;
  action: string;
  detail?: string[];
}

type CheckId =
  | "broken-references"
  | "front-matter"
  | "dates"
  | "stale-entries"
  | "duplicates"
  | "wrong-root"
  | "not-read";

export interface Group {
  check: CheckId;
  title: string;
  items: Item[];
  notes: string[];
}

/** Over this many characters a description stops being one line in a listing. */
const MAX_DESCRIPTION = 350;

/**
 * Near-duplicate score = cosine(name + description + headings, TF-IDF) + 0.08 per direction the two
 * entries NAME each other + 0.25 x overlap of their names' words. Calibrated 2026-09-27 on the
 * pre-cleanup backups: the five merged pairs scored 0.224-0.40 (the lowest, loom-repo-gotchas vs
 * loom-repo-traps, shares almost no words — only the name and nothing else), so the line sits just
 * under the lowest. Text similarity alone put two of the five pairs below 100 unrelated ones.
 */
const NEAR_DUP_THRESHOLD = 0.22;

/**
 * Wrong root: a USER-LIBRARY entry whose citations (paths into one repo, plus names of that repo's workdir
 * library entries) number at least 3, are at least 80% of everything it cites that resolves to a repo,
 * and come at 0.6+ per KB of text. Calibrated on the same backups: the eight entries the cleanup moved
 * score 0.62-4.27 per KB. The density is what separates them — nearly every user-library entry was written
 * while working in ONE repo, so "all its paths are from one repo" alone flags most of the root.
 */
const WRONG_ROOT_MIN_CITES = 3;
const WRONG_ROOT_MIN_SHARE = 0.8;
const WRONG_ROOT_MIN_PER_KB = 0.6;

/** An `as_of` more than this many days old is implausible whatever the library's own age. */
const MAX_AS_OF_AGE_DAYS = 365;

// ---------------------------------------------------------------------------------------------------
// reading the roots
// ---------------------------------------------------------------------------------------------------

/**
 * The front matter's fields, as strings — read by the ONE reader loom has (`frontMatter` in
 * `loom/front_matter.ts`), so this report and `search` cannot answer differently about the same bytes.
 *
 * It used to be its own four lines here, and they were wrong in a way nothing could see: on
 * `description: ends with a quote: say "hi"` this reader ATE the trailing quote and truncated the
 * value, which then fed `summaryText` and the TF-IDF below while `search` kept the quote — measured
 * 2026-10-09, card t20261009-204752-d54d (library entry: hand-rolled-vs-the-real-thing).
 */
export function parseFrontMatter(body: string): Record<string, string> {
  return frontMatter(body) ?? {};
}

/** Depth one, like `listEntries`: a folder is an entry exactly when it holds an entry file. */
export function loadEntries(roots: LibRoot[]): Entry[] {
  const out: Entry[] = [];
  for (const root of roots) {
    let dirs: Deno.DirEntry[];
    try {
      dirs = [...Deno.readDirSync(root.dir)];
    } catch {
      continue; // an absent root has no entries, and is not an error
    }
    for (const d of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!d.isDirectory) continue;
      const dir = join(root.dir, d.name);
      const files: EntryFile[] = [];
      for (const file of ENTRY_FILES) {
        const path = join(dir, file);
        try {
          const body = Deno.readTextFileSync(path);
          const mtime = Deno.statSync(path).mtime?.getTime() ?? 0;
          files.push({ path, body, fm: parseFrontMatter(body), mtime });
        } catch { /* not this one */ }
      }
      if (files.length === 0) continue;
      out.push({ root, name: d.name, dir, files, body: files.map((f) => f.body).join("\n") });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------------------------------

/** `YYYY-MM-DD` in local time — the form `as_of` is written in. */
export function day(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A whole-token match of an entry name: `a-b` must not match inside `x-a-b` or `a-b-c`. */
function nameRe(name: string, flags = ""): RegExp {
  return new RegExp("(?<![A-Za-z0-9_-])" + escapeRe(name) + "(?![A-Za-z0-9_-])", flags);
}

async function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  try {
    const r = await new Deno.Command("git", {
      args: ["-C", cwd, ...args],
      // The DIRECTORY decides which repository this reads, never the environment: a git hook exports
      // GIT_DIR, `deno task check` runs under tools/hooks/pre-push, and that variable beats `-C`, so the
      // staleness check read the WRONG history. See loom/gitenv.ts.
      clearEnv: true,
      env: gitEnv(),
      stdout: "piped",
      stderr: "null",
      stdin: "null",
    }).output();
    return { ok: r.success, out: new TextDecoder().decode(r.stdout) };
  } catch {
    return { ok: false, out: "" };
  }
}

async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  const run = async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await f(xs[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, run));
  return out;
}

// ---------------------------------------------------------------------------------------------------
// repositories
// ---------------------------------------------------------------------------------------------------

/** What a repo holds, for resolving a cited path to it. */
interface RepoIndex {
  top: string;
  files: Set<string>;
  dirs: Set<string>;
  /** A trailing part of a tracked path (`environment/Dockerfile`) -> the full paths ending with it. */
  suffix: Map<string, string[]>;
  /** The names of this repo's WORKDIR library entries — citing one is citing the repo. */
  libNames: Set<string>;
}

const topCache = new Map<string, Promise<string | undefined>>();

/** The git top level holding `path`, from its nearest existing ancestor; undefined when none. */
export function repoTop(path: string): Promise<string | undefined> {
  let dir = path;
  while (!exists(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    if (!Deno.statSync(dir).isDirectory) dir = dirname(dir);
  } catch { /* the root */ }
  let p = topCache.get(dir);
  if (!p) {
    p = git(dir, ["rev-parse", "--show-toplevel"]).then((r) => r.ok ? r.out.trim() : undefined);
    topCache.set(dir, p);
  }
  return p;
}

export async function indexRepo(top: string, libDir: string): Promise<RepoIndex> {
  const r = await git(top, ["ls-files"]);
  const files = new Set(r.out.split("\n").filter(Boolean));
  const dirs = new Set<string>();
  const suffix = new Map<string, string[]>();
  const add = (k: string, full: string) => {
    const l = suffix.get(k);
    if (l) {
      if (!l.includes(full)) l.push(full);
    } else suffix.set(k, [full]);
  };
  for (const f of files) {
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    for (let i = 0; i < parts.length; i++) add(parts.slice(i).join("/"), f);
  }
  for (const d of dirs) {
    const parts = d.split("/");
    for (let i = 1; i < parts.length; i++) add(parts.slice(i).join("/"), d);
  }
  const libNames = new Set<string>();
  try {
    for (const e of Deno.readDirSync(libDir)) if (e.isDirectory) libNames.add(e.name);
  } catch { /* no workdir library */ }
  return { top, files, dirs, suffix, libNames };
}

// ---------------------------------------------------------------------------------------------------
// what an entry cites
// ---------------------------------------------------------------------------------------------------

const PATH_RE = new RegExp(
  "(?:^|[\\s`'\"(\\[<=:,])(" +
    "(?:~|\\$HOME|/|\\.\\.?/)?[A-Za-z0-9_@.+-]+(?:/[A-Za-z0-9_@.+-]+)+/?" +
    "|[A-Za-z0-9_-]+\\.(?:ts|tsx|js|mjs|py|md|json|jsonl|sh|toml|yaml|yml|rs|go|txt|lock)" +
    ")(?=$|[\\s`'\"),\\]>:;!?]|\\.(?:\\s|$))",
  "gm",
);

/** Scratch locations: a path there is a place to write, not a citation of code. */
const SCRATCH = /^\/(tmp|private|var\/folders|dev|proc)(\/|$)/;

/**
 * The paths an entry's text names — in code spans or plain prose, the description included. A token
 * is a path when it has a `/` between two names, or is a bare file name with a code extension. Not
 * paths: URLs, `<placeholders>`, ratios like `2/3` (a rooted token is never a ratio), and library
 * paths (the broken-reference check owns those).
 */
export function citedPaths(body: string): string[] {
  const text = body.replace(/^name:.*$/m, "");
  const out = new Set<string>();
  for (const m of text.matchAll(PATH_RE)) {
    const p = m[1].replace(/[.,]+$/, "");
    if (/:\/\//.test(p) || p.includes("<")) continue;
    if (/(^|\/)\.?loom\/library(\/|$)/.test(p)) continue;
    // A segment that is all digits means a ratio (`2/3`) — but a ratio is never ROOTED, and a
    // rooted token with a numeric segment is a real path (`/var/folders/95/x/src/a.ts`,
    // `/opt/2026/report.md`). Measured 2026-10-01: dropping those left an absolute citation
    // silently unchecked — the one thing this check exists to catch.
    const rooted = /^(~|\$HOME|\/)/.test(p);
    if (!rooted && p.split("/").some((s) => /^[\d.]+$/.test(s))) continue;
    out.add(p);
  }
  return [...out];
}

function expandHome(p: string, home: string | undefined): string {
  if (home && (p.startsWith("~/") || p.startsWith("$HOME/"))) {
    return join(home, p.replace(/^[^/]+\//, ""));
  }
  return p;
}

/** A relative path, looked up in one repo: at its top, or as the unique tail of a tracked path. */
function inRepo(rel: string, repo: RepoIndex): string | undefined | "ambiguous" {
  const q = rel.replace(/^\.\//, "").replace(/\/$/, "");
  if (repo.files.has(q) || repo.dirs.has(q)) return q;
  const hits = repo.suffix.get(q);
  if (!hits) return undefined;
  return hits.length === 1 ? hits[0] : "ambiguous";
}

// ---------------------------------------------------------------------------------------------------
// 7. front matter
// ---------------------------------------------------------------------------------------------------

export function checkFrontMatter(entries: Entry[]): Group {
  const items: Item[] = [];
  for (const e of entries) {
    for (const f of e.files) {
      const missing = ["name", "description"].filter((k) => !f.fm[k]);
      if (missing.length) {
        items.push({
          path: f.path,
          reason: "no " + missing.join(" and ") + " in the front matter" +
            (missing.includes("description") ? " — the listing shows an empty line for it" : ""),
          action: "add " +
            missing.map((k) =>
              k === "name" ? "name: " + e.name : "description: <when to read this>"
            )
              .join(" and "),
        });
      }
      const d = f.fm.description ?? "";
      if (d.length > MAX_DESCRIPTION) {
        items.push({
          path: f.path,
          reason: "description is " + d.length + " chars (over " + MAX_DESCRIPTION +
            ") — it is one line in every listing of its root",
          action: "cut it to the trigger (when to read this); move the rest into the body",
        });
      }
    }
  }
  return { check: "front-matter", title: "Front matter", items, notes: [] };
}

// ---------------------------------------------------------------------------------------------------
// 2. dates
// ---------------------------------------------------------------------------------------------------

export function checkDates(entries: Entry[], now: number): Group {
  const items: Item[] = [];
  const today = day(now);
  const ageFloor = day(now - MAX_AS_OF_AGE_DAYS * 86_400_000);
  for (const e of entries) {
    for (const f of e.files) {
      // EVERY entry file, not the one whose old name called the entry a FACT (card
      // t20261108-193153-57a1): `as_of` is required of all of them now, so the loop has no filter.
      const a = f.fm.as_of;
      if (!a) {
        items.push({
          path: f.path,
          reason:
            "an entry without as_of: nothing can tell when it was last checked and agreed with",
          action:
            "add as_of: <the date you last checked this and still agreed with it> (the file " +
            "was last written " + day(f.mtime) + ")",
        });
      } else if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || isNaN(Date.parse(a))) {
        items.push({
          path: f.path,
          reason: "as_of is " + JSON.stringify(a) + ", not a YYYY-MM-DD date",
          action: "write it as YYYY-MM-DD",
        });
      } else if (a > day(now + 86_400_000)) {
        // ONE DAY AHEAD IS A TIMEZONE, NOT A TYPO. `day()` is LOCAL, and an agent that writes `as_of`
        // normally takes the date the session shows it, which is UTC — measured 2026-10-02 at 22:14 PDT
        // (05:14 UTC the next day), when three entries were flagged "in the future" for a date that was
        // correct where it was written. More than a day is still a typo.
        items.push({
          path: f.path,
          reason: "as_of " + a + " is more than a day ahead (today is " + today + ")",
          action: "correct it — probably a typo; the file was last written " + day(f.mtime),
        });
      } else if (a < ageFloor) {
        // Not "older than the file": mtime is the last EDIT, and a fact checked last week is often
        // written down today. A year is past any library on this machine (the oldest is 2026-09).
        items.push({
          path: f.path,
          reason: "as_of " + a + " is implausibly old: more than " + MAX_AS_OF_AGE_DAYS +
            " days ago",
          action: "correct it — probably a typo; the file was last written " + day(f.mtime),
        });
      }
    }
  }
  return { check: "dates", title: "Dates (as_of)", items, notes: [] };
}

// ---------------------------------------------------------------------------------------------------
// 1. stale entries
// ---------------------------------------------------------------------------------------------------

interface StaleCtx {
  home?: string;
  /** The top of the workdir's git repo: relative citations resolve here. Undefined: cannot tell. */
  workdirRepo?: RepoIndex;
  /** Absolute paths that are places to write, not citations. Default: /tmp, /var/folders and the like. */
  scratch?: RegExp;
}

type Resolved =
  | { kind: "repo"; repo: string; rel: string; exists: boolean }
  | { kind: "cannot"; why: string }
  | { kind: "skip" };

async function resolveCitation(p: string, e: Entry, ctx: StaleCtx): Promise<Resolved> {
  const q = expandHome(p, ctx.home);
  if (!q.startsWith("/")) {
    if (exists(join(e.dir, q))) return { kind: "skip" }; // the entry's own file
    const repo = ctx.workdirRepo;
    if (!repo) return { kind: "cannot", why: "relative, and the workdir is not in a git repo" };
    const hit = inRepo(q, repo);
    if (hit === "ambiguous") {
      return {
        kind: "cannot",
        why: "relative, and " + repo.suffix.get(q)!.length + " paths in " + repo.top +
          " end with it",
      };
    }
    if (hit) return { kind: "repo", repo: repo.top, rel: hit, exists: true };
    return {
      kind: "repo",
      repo: repo.top,
      rel: q.replace(/^\.\//, "").replace(/\/$/, ""),
      exists: false,
    };
  }
  if ((ctx.scratch ?? SCRATCH).test(q)) return { kind: "skip" };
  const top = await repoTop(q);
  if (!top) return { kind: "cannot", why: "not inside any git repository" };
  let real = q;
  try {
    real = Deno.realPathSync(q);
  } catch { /* gone: compare as written */ }
  const rel = relative(top, real).replace(/\/$/, "") || ".";
  return { kind: "repo", repo: top, rel, exists: exists(q) };
}

const logCache = new Map<string, Promise<{ line: string; files: string[] }[]>>();

/**
 * Every commit in `repo` strictly AFTER the `asOf` day, with the files it touched — ONE git call per
 * (repo, date), not one per cited path: measured on 2026-09-27, per-path calls took 8.5 s of a 9 s run.
 */
function commitsSince(repo: string, asOf: string): Promise<{ line: string; files: string[] }[]> {
  const key = repo + "\0" + asOf;
  let p = logCache.get(key);
  if (!p) {
    // A commit on the as_of day itself may be the one the memory describes, so the day is excluded.
    p = git(repo, ["log", "--since=" + asOf + " 23:59:59", "--format=%x00%h %cs %s", "--name-only"])
      .then((r) =>
        r.out.split("\0").filter((c) => c.trim()).map((c) => {
          const [line, ...files] = c.split("\n").filter(Boolean);
          return { line, files };
        })
      );
    logCache.set(key, p);
  }
  return p;
}

/**
 * A token that is plainly a path to code: a known extension on its last part, or a trailing slash.
 * `A/B`, `load/modify/store` and a branch name also contain a slash; when such a token is in no repo
 * and never was, it is not reported as "cannot tell" — it was never a path.
 */
const CODE_PATH =
  /(\.(ts|tsx|js|mjs|py|md|json|jsonl|sh|toml|yaml|yml|rs|go|txt|lock|css|html)|\/)$/;

export async function checkStale(entries: Entry[], ctx: StaleCtx): Promise<Group> {
  const items: Item[] = [];
  const cannotItems: Item[] = [];
  const dated = entries.flatMap((e) =>
    e.files.filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f.fm.as_of ?? ""))
      .map((f) => ({ e, f }))
  );
  let cited = 0;
  let notPaths = 0;
  await pool(dated, 6, async ({ e, f }) => {
    const asOf = f.fm.as_of;
    const changed: string[] = [];
    const gone: string[] = [];
    const cannot: string[] = [];
    for (const p of citedPaths(f.body)) {
      const r = await resolveCitation(p, e, ctx);
      if (r.kind === "skip") continue;
      if (r.kind === "cannot") {
        cited++;
        cannot.push(p + " — cannot tell: " + r.why);
        continue;
      }
      const shown = p +
        (r.rel !== p && !p.startsWith("/") && !p.startsWith("~") ? " = " + r.rel : "") +
        " (" + r.repo + ")";
      if (r.exists) {
        cited++;
        // Strictly AFTER the as_of day: a commit on the day itself may be the one the memory describes.
        const commits = (await commitsSince(r.repo, asOf))
          .filter((c) =>
            r.rel === "." || c.files.some((x) => x === r.rel || x.startsWith(r.rel + "/"))
          )
          .map((c) => c.line);
        if (commits.length) {
          changed.push(
            shown + ": " + commits.length + " commit" +
              (commits.length > 1 ? "s" : "") +
              " since " + asOf + ": " + commits.slice(0, 3).join("; ") +
              (commits.length > 3 ? "; ..." : ""),
          );
        }
        continue;
      }
      const last = await git(r.repo, ["log", "--all", "-1", "--format=%h %cs %s", "--", r.rel]);
      if (last.out.trim()) cited++;
      if (last.out.trim()) {
        gone.push(
          shown + ": no longer exists; last commit touching it: " + last.out.trim(),
        );
      } else if (CODE_PATH.test(p)) {
        cited++;
        cannot.push(p + " — cannot tell: not in " + r.repo + ", now or in its history");
      } else notPaths++;
    }
    if (changed.length || gone.length) {
      items.push({
        path: f.path,
        reason: [
          changed.length ? changed.length + " cited path(s) changed since as_of " + asOf : "",
          gone.length ? gone.length + " cited path(s) no longer exist" : "",
        ].filter(Boolean).join("; "),
        action:
          "re-check each fact against the current code; fix or drop what changed, fix moved paths, then bump as_of",
        detail: [...gone, ...changed, ...cannot],
      });
    } else if (cannot.length) {
      cannotItems.push({
        path: f.path,
        reason: "cannot tell for " + cannot.length + " cited path(s): no repo to ask",
        action:
          "nothing, unless one of them is code — then cite it by absolute path so its repo is known",
        detail: cannot,
      });
    }
  });
  const byPath = (a: Item, b: Item) => a.path.localeCompare(b.path);
  return {
    check: "stale-entries",
    title: "Stale entries (a cited file changed after as_of)",
    items: [...items.sort(byPath), ...cannotItems.sort(byPath)],
    notes: [
      dated.length + " dated entries, " + cited + " cited paths checked; " + items.length +
      " stale, " + cannotItems.length + " with only cannot-tell citations (listed last); " +
      notPaths +
      " slash-words that are in no repo and have no code extension were not counted as paths",
    ],
  };
}

// ---------------------------------------------------------------------------------------------------
// 3. duplicates
// ---------------------------------------------------------------------------------------------------

const STOP = new Set(
  ("a an the and or of to in on for is it its with when what how you your this that be by as at from " +
    "not are do does read before after about which one").split(" "),
);

function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []).filter((w) =>
    w.length > 2 && !STOP.has(w)
  );
}

function summaryText(e: Entry): string {
  const parts = [e.name.replace(/-/g, " ")];
  for (const f of e.files) {
    parts.push(f.fm.description ?? "");
    for (const m of f.body.matchAll(/^#{1,3}\s+(.*)$/gm)) parts.push(m[1]);
  }
  return parts.join(" ");
}

function tfidf(docs: string[][]): Map<string, number>[] {
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  return docs.map((d) => {
    const tf = new Map<string, number>();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map<string, number>();
    let norm = 0;
    for (const [w, c] of tf) {
      const x = (1 + Math.log(c)) * Math.log(n / df.get(w)!);
      v.set(w, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size > b.size) [a, b] = [b, a];
  let s = 0;
  for (const [w, x] of a) s += x * (b.get(w) ?? 0);
  return s;
}

function nameOverlap(a: string, b: string): number {
  const A = new Set(a.split("-").filter((w) => w.length > 2));
  const B = new Set(b.split("-").filter((w) => w.length > 2));
  let i = 0;
  for (const w of A) if (B.has(w)) i++;
  return i / (new Set([...A, ...B]).size || 1);
}

export interface Pair {
  a: Entry;
  b: Entry;
  score: number;
  text: number;
  cites: number;
  names: number;
}

/** Every pair of differently-named entries, scored; sorted high to low. */
function similarPairs(entries: Entry[]): Pair[] {
  const vecs = tfidf(entries.map((e) => words(summaryText(e))));
  const res = entries.map((e) => nameRe(e.name));
  const out: Pair[] = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (a.name === b.name) continue;
      const text = cosine(vecs[i], vecs[j]);
      const cites = (res[j].test(a.body) ? 1 : 0) + (res[i].test(b.body) ? 1 : 0);
      const names = nameOverlap(a.name, b.name);
      out.push({ a, b, text, cites, names, score: text + 0.08 * cites + 0.25 * names });
    }
  }
  return out.sort((x, y) => y.score - x.score);
}

const RANK: Record<RootKind, number> = { workdir: 0, system: 1, user: 2 };

export function checkDuplicates(entries: Entry[], threshold = NEAR_DUP_THRESHOLD): Group {
  const items: Item[] = [];
  const byName = new Map<string, Entry[]>();
  for (const e of entries) byName.set(e.name, [...(byName.get(e.name) ?? []), e]);
  let same = 0;
  for (const [name, es] of byName) {
    if (es.length < 2) continue;
    same++;
    const kinds = es.map((e) => e.root.kind);
    const winner = [...es].sort((x, y) => RANK[x.root.kind] - RANK[y.root.kind])[0];
    const why = winner.root.kind === "workdir"
      ? "in this workdir the workdir entry wins — it shadows the user-library one silently, and nothing says so"
      : winner.root.kind === "system"
      ? "the system entry wins — it is the one listed in every prompt; the copy in the user library is found only by browsing"
      : "two copies in one root";
    items.push({
      path: es.map((e) => e.dir).join("  <->  "),
      reason: "the name " + name + " is in " + kinds.join(" and ") + ": " + why,
      action: "merge into ONE (every fact survives), delete the other copy, update what cites it",
    });
  }
  const pairs = similarPairs(entries).filter((p) => p.score >= threshold);
  for (const p of pairs) {
    const bits = ["text " + p.text.toFixed(2)];
    if (p.cites) bits.push(p.cites === 2 ? "they name each other" : "one names the other");
    if (p.names) bits.push("name words " + p.names.toFixed(2));
    items.push({
      path: p.a.dir + "  <->  " + p.b.dir,
      reason: "similar: score " + p.score.toFixed(2) + " (" + bits.join(", ") + ") >= " + threshold,
      action:
        "read both; if they do one job, merge (every fact survives) and point the loser at the winner",
    });
  }
  return {
    check: "duplicates",
    title: "Duplicates (same name in two roots, then near-duplicates)",
    items,
    notes: [
      same + " name(s) in more than one root; " + pairs.length +
      " near-duplicate pair(s) at score >= " + threshold,
    ],
  };
}

// ---------------------------------------------------------------------------------------------------
// 4. wrong root
// ---------------------------------------------------------------------------------------------------

interface RootScore {
  entry: Entry;
  repo?: string;
  cites: number;
  share: number;
  perKb: number;
  paths: string[];
  libRefs: string[];
}

function attribute(
  p: string,
  e: Entry,
  repos: RepoIndex[],
  home?: string,
): string | undefined {
  const q = expandHome(p, home);
  if (q.startsWith("/")) {
    for (const r of repos) if (q === r.top || q.startsWith(r.top + "/")) return r.top;
    return undefined;
  }
  if (exists(join(e.dir, q))) return undefined;
  const hits = repos.filter((r) => {
    const h = inRepo(q, r);
    return h !== undefined && (q.includes("/") || !!h);
  });
  // A bare name or a tail in two repos says nothing about which; only a unique one counts.
  return hits.length === 1 ? hits[0].top : undefined;
}

function rootScores(
  entries: Entry[],
  repos: RepoIndex[],
  home?: string,
): RootScore[] {
  const out: RootScore[] = [];
  for (const e of entries.filter((e) => e.root.kind === "user")) {
    const per = new Map<string, { paths: string[]; libRefs: string[] }>();
    const slot = (top: string) => {
      let s = per.get(top);
      if (!s) per.set(top, s = { paths: [], libRefs: [] });
      return s;
    };
    for (const p of citedPaths(e.body)) {
      const top = attribute(p, e, repos, home);
      if (top) slot(top).paths.push(p);
    }
    for (const r of repos) {
      for (const n of r.libNames) {
        if (n !== e.name && nameRe(n).test(e.body)) slot(r.top).libRefs.push(n);
      }
    }
    let total = 0;
    let best: string | undefined;
    let bestN = 0;
    for (const [top, s] of per) {
      const n = s.paths.length + s.libRefs.length;
      total += n;
      if (n > bestN) [best, bestN] = [top, n];
    }
    const s = best ? per.get(best)! : { paths: [], libRefs: [] };
    out.push({
      entry: e,
      repo: best,
      cites: bestN,
      share: total ? bestN / total : 0,
      perKb: bestN / (e.body.length / 1000),
      paths: s.paths,
      libRefs: s.libRefs,
    });
  }
  return out.sort((a, b) => b.perKb - a.perKb);
}

export function checkWrongRoot(
  entries: Entry[],
  repos: RepoIndex[],
  home?: string,
): Group {
  const scores = rootScores(entries, repos, home);
  const items: Item[] = [];
  for (const s of scores) {
    if (
      s.cites < WRONG_ROOT_MIN_CITES || s.share < WRONG_ROOT_MIN_SHARE ||
      s.perKb < WRONG_ROOT_MIN_PER_KB
    ) continue;
    items.push({
      path: s.entry.dir,
      reason: "a GLOBAL entry (read in every workdir) that cites one repo, " + s.repo + ": " +
        s.cites +
        " citations (" + s.paths.length + " paths, " + s.libRefs.length +
        " of other library entries), " +
        Math.round(s.share * 100) + "% of what it cites in any repo, " + s.perKb.toFixed(2) +
        " per KB",
      action:
        "if it is about that repo, make it a NAMED library root for that repo (a mount, which is the " +
        "only project-scoped library now) or cite less of one repo; if it is general, keep it in the " +
        "personal library and cite less of one repo",
      detail: [...s.paths.slice(0, 6), ...s.libRefs.slice(0, 3).map((n) => "entry " + n)],
    });
  }
  return {
    check: "wrong-root",
    title: "Wrong root (a user-library entry about one repo)",
    items,
    notes: [
      scores.length + " user-library entries scored against " + repos.length + " repo(s): " +
      repos.map((r) => r.top).join(", ") + "; flagged at >= " + WRONG_ROOT_MIN_CITES +
      " citations, >= " +
      WRONG_ROOT_MIN_SHARE * 100 + "% one repo, >= " + WRONG_ROOT_MIN_PER_KB + " per KB",
    ],
  };
}

// ---------------------------------------------------------------------------------------------------
// 5. not read lately
// ---------------------------------------------------------------------------------------------------

/** Every transcript under the session folders: trace, conversation, main, and the compaction archives. */
export function transcriptFiles(sessionDirs: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    let es: Deno.DirEntry[];
    try {
      es = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    for (const e of es) {
      const p = join(dir, e.name);
      if (e.isDirectory) walk(p);
      else if (e.isFile && e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  for (const d of [...new Set(sessionDirs)]) walk(d);
  return out;
}

export interface Usage {
  /** Latest tool call mentioning the name, ms. */
  last: Map<string, number>;
  /** All-time mentions. */
  count: Map<string, number>;
  files: number;
  bytes: number;
}

/**
 * Which entry names any TOOL CALL mentions, and when. A mention is the folder name as a whole token
 * anywhere in a call's arguments — `readLib(...)`, `read(...)`, `sh("cat ...")` and a path built in
 * code all count, because the doc measured agents reading through all of them. A call's time is its
 * message's `at`; a line without one takes its file's mtime.
 */
export async function scanUsage(files: string[], names: string[]): Promise<Usage> {
  const last = new Map<string, number>();
  const count = new Map<string, number>();
  let bytes = 0;
  if (names.length === 0) return { last, count, files: files.length, bytes };
  const re = new RegExp(
    "(?<![A-Za-z0-9_-])(" + [...names].sort((a, b) => b.length - a.length).map(escapeRe).join("|") +
      ")(?![A-Za-z0-9_-])",
    "g",
  );
  await pool(files, 8, async (file) => {
    let text: string;
    let mtime = 0;
    try {
      text = await Deno.readTextFile(file);
      mtime = (await Deno.stat(file)).mtime?.getTime() ?? 0;
    } catch {
      return;
    }
    bytes += text.length;
    for (const line of text.split("\n")) {
      if (!line.includes('"tool_calls"')) continue;
      let msg: { at?: number; tool_calls?: { function?: { arguments?: string } }[] };
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!Array.isArray(msg.tool_calls)) continue;
      const at = typeof msg.at === "number" ? msg.at : mtime;
      for (const c of msg.tool_calls) {
        const args = c?.function?.arguments ?? JSON.stringify(c);
        for (const m of args.matchAll(re)) {
          const n = m[1];
          count.set(n, (count.get(n) ?? 0) + 1);
          if (at > (last.get(n) ?? -1)) last.set(n, at);
        }
      }
    }
  });
  return { last, count, files: files.length, bytes };
}

export async function checkNotRead(
  entries: Entry[],
  sessionDirs: string[],
  days: number,
  now: number,
): Promise<Group> {
  const t0 = performance.now();
  const files = transcriptFiles(sessionDirs);
  const names = [...new Set(entries.map((e) => e.name))];
  const u = await scanUsage(files, names);
  const since = now - days * 86_400_000;
  const items: Item[] = [];
  for (const e of entries) {
    const last = u.last.get(e.name);
    if (last !== undefined && last >= since) continue;
    items.push({
      path: e.dir,
      reason: last === undefined
        ? "never mentioned by any tool call in " + u.files + " transcripts"
        : "no tool call mentions it in the last " + days + " days (last " + day(last) + ", " +
          u.count.get(e.name) + " mention(s) in all)",
      action:
        "if it is still true, make it findable (a sharper description, or name it where it is needed); if not, delete it",
    });
  }
  items.sort((a, b) =>
    (a.reason.startsWith("never") ? 0 : 1) - (b.reason.startsWith("never") ? 0 : 1) ||
    a.path.localeCompare(b.path)
  );
  return {
    check: "not-read",
    title: "Not read lately (no tool call names it in " + days + " days)",
    items,
    notes: [
      "scanned " + u.files + " transcript files (" + (u.bytes / 1e6).toFixed(1) + " MB) under " +
      new Set(sessionDirs).size + " session folders in " + Math.round(performance.now() - t0) +
      " ms; a mention is " +
      "the entry's folder name in any tool call's arguments (read, search, sh cat, readLib in older transcripts, ...)",
    ],
  };
}

// ---------------------------------------------------------------------------------------------------
// 6. broken references
// ---------------------------------------------------------------------------------------------------

const MENTION = new RegExp(
  "(?<![\\w.@+/~$}>-])(?:(~|\\$HOME|\\$\\{[^}\\s]*\\}|<[^>\\s]*>|(?:/[\\w.@+-]+)+|[\\w.@+-]+(?:/[\\w.@+-]+)*)/)?" +
    "(\\.?)loom/library/([a-z0-9][a-z0-9_.-]*)",
  "g",
);

const BINARY = /\.(png|jpe?g|gif|webp|pdf|tgz|gz|zip|ico|woff2?|ttf|mp4|wasm|sqlite|db)$/i;

export interface RefCtx {
  home?: string;
  workdir: string;
  system: string;
  user?: string;
  workdirRoot: string;
}

/** Where a mention points: the root folder it names, by the cleanup's rules. */
function mentionRoot(
  prefix: string | undefined,
  dot: boolean,
  ctx: RefCtx,
  fileDir?: string,
): string | undefined {
  const lib = dot ? join(".loom", "library") : join("loom", "library");
  let base: string | undefined;
  if (prefix === undefined || prefix.startsWith("<")) {
    return dot ? ctx.workdirRoot : ctx.system;
  } else if (prefix === "~" || prefix === "$HOME" || prefix.startsWith("${")) {
    base = ctx.home;
  } else if (prefix.startsWith("/")) {
    base = prefix;
  } else {
    // `../loom/library/x` in `tests/a.ts` is relative to the FILE (a URL off import.meta.url).
    base = join(fileDir ?? ctx.workdir, prefix);
  }
  if (base === undefined) return undefined;
  if (dot && base === ctx.home && ctx.user) return ctx.user;
  if (dot && base === ctx.workdir) return ctx.workdirRoot;
  return join(base, lib);
}

export function checkBrokenRefs(files: { path: string; show: string }[], ctx: RefCtx): Group {
  const broken = new Map<string, string[]>();
  let mentions = 0;
  for (const f of files) {
    if (BINARY.test(f.path)) continue;
    let text: string;
    try {
      if (Deno.statSync(f.path).size > 2_000_000) continue;
      text = Deno.readTextFileSync(f.path);
    } catch {
      continue;
    }
    if (!text.includes("loom/library/")) continue;
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(MENTION)) {
        mentions++;
        const name = m[3].replace(/\.+$/, "");
        const root = mentionRoot(m[1], m[2] === ".", ctx, dirname(f.path));
        const target = root ? join(root, name) : undefined;
        if (target && exists(target)) continue;
        const key = target ?? m[0] + " (no HOME)";
        broken.set(key, [...(broken.get(key) ?? []), f.show + ":" + (i + 1)]);
      }
    });
  }
  const items: Item[] = [...broken.entries()].sort().map(([target, where]) => ({
    path: target,
    reason: "does not exist, and is mentioned at " + where.length + " place(s): " +
      where.slice(0, 4).join(", ") +
      (where.length > 4 ? ", ..." : ""),
    action:
      "fix the path at each place — or, if it is an example name in a doc, leave it (this report lists it anyway)",
  }));
  return {
    check: "broken-references",
    title: "Broken references (a library path that does not resolve)",
    items,
    notes: [files.length + " files scanned, " + mentions + " library mentions"],
  };
}

/** The files the broken-reference check reads: the workdir repo's tracked files, and both writable roots. */
export async function referenceFiles(
  workdir: string,
  roots: LibRoot[],
): Promise<{ path: string; show: string }[]> {
  const out: { path: string; show: string }[] = [];
  const top = await repoTop(workdir);
  if (top) {
    const r = await git(top, ["ls-files"]);
    for (const f of r.out.split("\n").filter(Boolean)) out.push({ path: join(top, f), show: f });
  }
  const walk = (dir: string) => {
    let es: Deno.DirEntry[];
    try {
      es = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    for (const e of es) {
      const p = join(dir, e.name);
      if (e.isDirectory) walk(p);
      else if (e.isFile) out.push({ path: p, show: p });
    }
  };
  for (const r of roots) if (r.kind !== "system") walk(r.dir);
  return out;
}
