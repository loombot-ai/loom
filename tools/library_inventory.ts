import { ENTRY_FILES } from "../loom/entry_files.ts";
import { frontMatter } from "../loom/front_matter.ts";
import { subEntries } from "../loom/library.ts";
/**
 * THE LIBRARY INVENTORY — which entries in the PERSONAL library are about THIS repo, and how a reader can
 * tell that the answer is not a guess.
 *
 * THE QUESTION THIS EXISTS FOR (card t20261018-191003-b4f6). The personal library is one flat directory of
 * ~370 entries, and about a quarter of them are about loom's own code — the drawing order of the loombot
 * panel, what the test channels are, why the source scan looks the way it does. The person editing
 * `client/panel.js` does not have them and will not go looking, because a directory of 370 entries gives
 * nobody a reason to suspect it has something to say about the file in front of them. Before any of them
 * MOVES anywhere, somebody has to know WHICH ones they are, and be able to check that answer.
 *
 *   deno task library:inventory                  # numbers, the areas, and the read half
 *   deno task library:inventory -- --list        # every entry, with the line that puts it in the list
 *   deno task library:inventory -- --write docs/library-inventory.md
 *   deno task library:inventory -- --library ~/.loom/library --repo .
 *
 * REGENERATING `docs/library-inventory.md` IS NOT A DIFF ANYONE CAN READ — READ THE OUTPUT INSTEAD
 * (measured 2026-10-19). The committed file was 946 lines / 103,139 bytes; `--write` now gives 1269
 * lines / 149,419 bytes: PLUS 323 LINES AND 46,280 BYTES, 45 PERCENT, in one commit. The growth is
 * STRUCTURAL, not drift — every entry line now carries its AREA, an entry whose area rests on a path
 * this repo no longer has prints a GONE line (182 of the 345 homes), and 43 entries are newly visible
 * because the walk reads DEPTH and a category now counts as an entry. So do not diff this file and
 * conclude something went wrong: run the command, then READ THE OUTPUT, and take the numbers above
 * as the reading. (The card that regenerated it measured 1271 lines / 149,737 bytes with one more
 * entry in the personal library; the difference is that entry, not a second change.)
 *
 * WHAT "ABOUT THIS REPO" MEANS HERE: the entry names a file of this repo, or one of this repo's own parts
 * by its own name. That is a DEFINITION, not a heuristic, and it is checked rather than believed:
 *
 *   path      the entry names something that looks like a path, AND that path EXISTS in this repo (a glob
 *             is checked by its directory). Evidence is the token with its `file:line`.
 *   basename  the entry names a BARE file name (`panel.js`, `tasks.ts`) that exists in this repo. Evidence
 *             is the name plus where it lives. Weaker than a path only because it does not say WHERE.
 *   name      no file at all, but one of this repo's own names for its parts (`repl_run`, `loombot`, the
 *             board, `deno task`). Evidence is the name with its line.
 *   read      names none of those, and was READ: the row in LEDGER below says whether it is about this
 *             repo (in) or not (out), and carries a line quoted from the entry.
 *
 * WHAT IT REFUSES TO GUESS. The last class is where a machine cannot decide, so it does not: every entry in
 * the residue must have a LEDGER row, and a row whose quote no longer appears in the entry is STALE. The
 * command exits 1 on either, which is what makes this a thing to re-run rather than a report somebody once
 * read. An entry that names nothing of the repo's is not evidence of anything — it is a question, and the

 *
 * THE TABLE IS A CANDIDATE LIST, NEVER THE COUNT (measured across four areas of the move; card
 * t20261019-115959-9a51). THREE separate ways the areas below have been wrong in one night, and what each
 * one is now:
 *
 *   DEPTH — an entry is a folder holding an entry file, at the ROOT or inside a folder that holds one of
 *   its own (a CATEGORY, which is the shape a filed area takes: `~/.loom/library/loombot/` holds its own
 *   README.md and 43 entries that a one-level read could not see AT ALL). Each entry is named by its path
 *   under the root (`loombot/loombot-panel-notices`), so nothing that was already counted moved.
 *   THE HOME IS THE ENTRY'S OWN CITATION — an entry's area is the first path it cites, its front matter
 *   first and then its text, WHETHER OR NOT THIS REPO STILL HAS THAT PATH. It used to be the first path
 *   that still EXISTS, which let a DELETED file move an entry to another area without a word: the fixtures
 *   area went 9 -> 8 in one night when a commit deleted two fixture files and took two entries' first path
 *   token with them. A citation the repo no longer has is COUNTED and PRINTED, and it is never a verdict.
 *   NOTHING IS DROPPED WITHOUT SAYING SO — every area is printed, and a limit that ever drops rows must say
 *   how many rows and how many entries it dropped. A truncated list a reader believes is worse than no list.
 *
 * AND THE NUMBER SAYS WHICH SENTENCE IT IS. `inventory()` filtered on `home` is "N entries whose own first
 * cited path is under tools/"; the plan's `tools` category, and "entries that name a file tools/ still
 * has", are counts of two other things, and the report prints the sentence per area rather than leaving a
 * reader to guess which one it got. A number that LEAVES this output — a card, a recipe, a plan — must
 * carry the DATE it was taken: the count moves when an entry's text moves, and it moved three times in one
 * night. * answer is one line here.
 */

export const SOURCE_EXT = new Set([
  "ts",
  "tsx",
  "js",
  "mjs",
  "jsx",
  "json",
  "jsonc",
  "md",
  "html",
  "css",
  "sh",
  "toml",
  "yaml",
  "yml",
  "lock",
]);

/** A path in the repo, or a bare file name that exists in it. */
export interface Hit {
  token: string;
  /** `README.md:12` — where the entry says it. */
  at: string;
  /** The line as it reads, so the classification can be checked without opening the entry. */
  line: string;
  /** For a basename: which files of the repo carry it. For a name: what the name is. */
  how: string;
}

export interface Entry {
  /** The folder's path under the library root: `loombot/loombot-panel-notices`, or `browser-for-online-tasks`. */
  name: string;
  /** The folder's own name — what somebody who went looking BY FOLDER would have typed. */
  folder: string;
  /**
   * THE NAME EACH FILE OF THIS ENTRY IS LISTED UNDER: its front-matter `name:`, or "" when it declares
   * none. Per FILE, because one folder's two files can be listed under two different names —
   * `loombot/loombot-panel-notices` holds a README.md that is listed as
   * `driving-a-loombot-panel-verb-in-the-safari-rig` and a README.md that is listed as
   * `loombot-panel-notices` — and a person acting on the wrong one is confidently wrong (measured
   * 2026-10-19: an agent concluded from the FOLDER's name that the entry did not exist).
   */
  listed: { file: string; name: string }[];
  /** Which entry files the folder holds, in the order read. */
  files: string[];
  /** The entry's own text, so a ledger row's quote can be CHECKED against it. */
  text: string;
  paths: Hit[];
  basenames: Hit[];
  names: Hit[];
  /** Every path-shaped citation, IN TEXT ORDER, whether or not this repo still has it. */
  cited: Hit[];
  /** The citations above this repo no longer has (`how: "gone"`): reported, never a verdict. */
  gone: Hit[];
  /** The verdict, and the line that supports it. */
  verdict: Verdict;
  why: string;
  /** Where in the repo it belongs: the area of the first citation, or the basename's own folder. */
  home: string;
  /** The sentence `home` is: `its own front matter`, `its own text`, `the folder of panel.js`, or "". */
  homeFrom: string;
  /** Did the citation the home came from name a path this repo no longer has? */
  homeGone: boolean;
  /** The citation the home came from, `token (file:line)`, so a reader can go and check the area. */
  homeAt: string;
  /** Does `subEntries` — the walker the prompt's list is built from — reach this entry? A filed one, it
   *  does not: the walk is one level. */
  readByLoader: boolean;
}

/**
 * THIS REPO'S OWN NAMES FOR ITS OWN PARTS, and what each one is. These are the words that only exist in
 * this world: a library entry that uses one is talking about loom, whatever else it is about. A word that
 * a thousand other projects also use (`config`, `test`, `server`) is deliberately NOT here — it would turn
 * the class into noise, and noise is what the classes above it exist to avoid.
 */
export const PART_NAMES: Record<string, string> = {
  "repl_run": "a repl verb",
  "repl_sh": "a repl verb",
  "repl_list": "a repl verb",
  "repl_stop": "a repl verb",
  "loadTools": "a repl verb",
  "unloadTools": "a repl verb",
  "startWorker": "the worker namespace",
  "stopWorker": "the worker namespace",
  "workers.": "the worker namespace",
  "help(": "the repl's own help",
  "loombot": "the daemon",
  "loom/library": "the system library",
  "loom.tmpdir": "the run's scratch root",
  "task-board": "the board module",
  "--library": "the flag that points a run at a library",
  "AGENT.md": "an entry file beside the code",
};

/** The six words that decide a token's verdict, in ONE place: the union is DERIVED from the list, so the
 * report cannot enumerate a set the type forbids (the gate calls the other shape a shadow-union). */
export const VERDICTS = ["path", "basename", "name", "in", "out", "unjudged"] as const;
export type Verdict = (typeof VERDICTS)[number];

const OWN_VOCAB = new Set<string>(ENTRY_FILES);
const TOKEN = /[A-Za-z0-9_.@\/\*-]+/g;

/** The files and directories of `root`, so a token can be CHECKED rather than believed. */
export async function repoIndex(root: string) {
  const files = new Set<string>();
  const dirs = new Set<string>();
  const byBase = new Map<string, string[]>();
  async function walk(dir: string, rel: string) {
    for await (const e of Deno.readDir(dir)) {
      if ([".git", "node_modules", ".loom", "dist", "workspaces"].includes(e.name)) continue;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory) {
        dirs.add(r);
        await walk(dir + "/" + e.name, r);
      } else {
        files.add(r);
        byBase.set(e.name, [...(byBase.get(e.name) ?? []), r]);
      }
    }
  }
  await walk(root, "");
  return { files, dirs, byBase };
}

/**
 * Where a repo path belongs, for the move: the FOLDER it names, at the depth that is useful to a reader
 * looking for the entry - one level under a top-level area, or the area itself.
 */
export const WIDE = [
  "loom",
  "loombot",
  "relay",
  "client",
  "shared",
  "tools",
  "tests",
  "docs",
  "gym",
  "servers",
];

export function homeOf(token: string): string {
  const parts = token.replace(/\/+$/, "").split("/");
  const last = parts[parts.length - 1];
  // a file or a glob names the folder it sits in; a bare file name is at the repo root
  if (parts.length > 1 && (last.includes(".") || last === "*")) parts.pop();
  if (!parts.length || (parts.length === 1 && parts[0].includes("."))) return "(repo root)";
  const depth = WIDE.includes(parts[0]) ? Math.min(2, parts.length) : 1;
  return parts.slice(0, depth).join("/") + "/";
}
/** The evidence in ONE entry file's text. */
/** Does this token READ as a path of this repo — one of its areas, then a file or a directory?
 *  `relay/peer/main.ts` and `tests/fixtures/` are citations; a bare `in/out`, a `s*inherit/` fragment or a
 *  three-word slug is not, which is what keeps the dead-citation count out of the prose. */
function isCitation(clean: string): boolean {
  const parts = clean.replace(/\/+$/, "").split("/");
  if (parts.length < 2 || !WIDE.includes(parts[0])) return false;
  return clean.includes("*") || clean.endsWith("/") || parts[parts.length - 1].includes(".");
}

/**
 * The evidence in ONE entry file's text. FIVE lists, and the difference between two of them is the point:
 * `paths` is a VERDICT (the entry names a file this repo has, or a glob whose directory it has), while
 * `cited` is what the entry NAMES, in text order, live or dead. The home is taken from `cited` — its front
 * matter first — so a deleted file cannot move an entry to another area, and `gone` is the difference
 * between the two: printed, and never a reason to call an entry a `path` one.
 */
function hitsIn(rel: string, text: string, idx: Awaited<ReturnType<typeof repoIndex>>) {
  const paths: Hit[] = [];
  const basenames: Hit[] = [];
  const names: Hit[] = [];
  const cited: Hit[] = [];
  const front: Hit[] = [];
  const lines = text.split("\n");
  // WHERE THE FRONT MATTER ENDS. An entry's opening is what it says it is about; a token eight paragraphs
  // down is a weaker statement of the same thing — the plan already reads it that way, and this is the
  // same rule applied to an area.
  let frontEnd = -1;
  if (lines[0] === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i] === "---") {
        frontEnd = i;
        break;
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const at = rel + ":" + (i + 1);
    const line = lines[i].trim().slice(0, 130);
    for (const [word, what] of Object.entries(PART_NAMES)) {
      if (lines[i].includes(word)) names.push({ token: word, at, line, how: what });
    }
    for (const m of lines[i].matchAll(TOKEN)) {
      const raw = m[0];
      if (!/[A-Za-z]/.test(raw) || raw.includes("://")) continue;
      if (raw.includes("/")) {
        const clean = raw.replace(/^[^A-Za-z0-9_.]+/, "").replace(/[^A-Za-z0-9_\/\*-]+$/, "");
        if (clean.startsWith("~/") || clean.startsWith("/")) continue;
        // A CITATION IS RECORDED WHETHER OR NOT THE REPO HAS IT: that is the whole of defect (ii).
        const see = (hit: Hit) => {
          cited.push(hit);
          if (frontEnd >= 0 && i <= frontEnd) front.push(hit);
        };
        if (clean.includes("*")) {
          // A GLOB is checked by its DIRECTORY, not by a prefix: `s*inherit/` once matched every file
          // starting with `s` and put a stylesheet entry in the list for nothing.
          const slash = clean.lastIndexOf("/", clean.indexOf("*") - 1);
          const dir = slash > 0 ? clean.slice(0, slash) : "";
          if (dir && idx.dirs.has(dir)) {
            const hit = { token: clean, at, line, how: "glob in " + dir };
            paths.push(hit);
            see(hit);
          } else if (isCitation(clean)) {
            see({ token: clean, at, line, how: "gone: no " + (dir || clean) + "/ in the repo" });
          }
        } else if (idx.files.has(clean.replace(/\/$/, ""))) {
          const hit = { token: clean, at, line, how: "file exists" };
          paths.push(hit);
          see(hit);
        } else if (isCitation(clean)) {
          const bare = clean.replace(/\/$/, "");
          see({ token: clean, at, line, how: idx.dirs.has(bare) ? "directory exists" : "gone" });
        }
      } else {
        const base = raw.replace(/[^A-Za-z0-9_.-]+$/, "");
        if (OWN_VOCAB.has(base) || !SOURCE_EXT.has(base.split(".").pop()!.toLowerCase())) continue;
        const found = idx.byBase.get(base);
        if (found) basenames.push({ token: base, at, line, how: found.slice(0, 3).join(", ") });
      }
    }
  }
  return { paths, basenames, names, cited, front };
}

export interface Inventory {
  library: string;
  repo: string;
  entries: Entry[];
  /** Entries whose folder holds no entry file at all — listed, never judged. */
  notEntries: string[];
}

/** The entry files a folder holds, read. Empty means the folder is not an entry — and, as `subEntries`'s
 *  one-level walk says of the same tree, it is not descended into: a category is reached through its own
 *  entry file. FILE-level, because this tool counts and reads the files of one folder. */
async function entryFilesIn(dir: string): Promise<{ name: string; text: string }[]> {
  const files: { name: string; text: string }[] = [];
  for (const f of ENTRY_FILES) {
    try {
      files.push({ name: f, text: await Deno.readTextFile(dir + "/" + f) });
    } catch { /* not this name */ }
  }
  return files;
}

/** Where a file of this repo lives, for an entry that only names the file: `loombot/web.ts` -> `loombot/`.
 *  A file AT THE REPO ROOT is "(repo root)" and not "/": seven entries reported "/", no area matched it,
 *  and so those entries were in no area at all with nothing saying so. */
function homeOfFileInRepo(rel: string): string {
  const slash = rel.lastIndexOf("/");
  return slash > 0 ? rel.slice(0, slash) + "/" : "(repo root)";
}

export async function inventory(library: string, repo: string): Promise<Inventory> {
  const idx = await repoIndex(repo);
  const entries: Entry[] = [];
  const notEntries: string[] = [];
  const root = library.replace(/\/+$/, "");
  // WHAT THE LOADER READS, ASKED OF THE LOADER. `subEntries` is the ONE walker the prompt's list is built
  // from (one level, one row per entry FOLDER), so "is it read by the loader?" is answered by CALLING it
  // rather than by a second opinion about depth kept here.
  const loader = new Set(subEntries(root).map((e) => e.path));
  const build = (name: string, folder: string, files: { name: string; text: string }[]): Entry => {
    const paths: Hit[] = [];
    const basenames: Hit[] = [];
    const names: Hit[] = [];
    const cited: Hit[] = [];
    const front: Hit[] = [];
    const listed: { file: string; name: string }[] = [];
    for (const f of files) {
      const h = hitsIn(f.name, f.text, idx);
      paths.push(...h.paths);
      basenames.push(...h.basenames);
      names.push(...h.names);
      cited.push(...h.cited);
      if (!front.length) front.push(...h.front);
      // THE READER, NOT A SECOND READER: `frontMatter` is the one every caller in loom shares, and a
      // hand-rolled `name:` scrape here is how two callers of one file come to disagree about it.
      listed.push({ file: f.name, name: frontMatter(f.text)?.name ?? "" });
    }
    const row = LEDGER[name];
    const verdict: Entry["verdict"] = paths.length
      ? "path"
      : basenames.length
      ? "basename"
      : names.length
      ? "name"
      : row
      ? row.verdict
      : "unjudged";
    let why = "";
    if (paths.length) {
      why = paths[0].token + " (" + paths[0].at + ') -> "' + paths[0].line + '"';
    } else if (basenames.length) {
      why = basenames[0].token + " (" + basenames[0].at + " -> " + basenames[0].how + ') -> "' +
        basenames[0].line + '"';
    } else if (names.length) {
      why = "`" + names[0].token + "` (" + names[0].at + " — " + names[0].how + ') -> "' +
        names[0].line + '"';
    } else if (row) {
      why = row.why + '  ["' + row.quote + '"]';
    }
    // THE HOME, AND WHAT IT IS NOT: the entry's own first citation, its front matter first, gone or not.
    // The verdict above is untouched by this — a citation the repo no longer has is not evidence that the
    // entry names this repo, and it is not allowed to become one.
    const byHome = front[0] ?? cited[0];
    const home = byHome
      ? homeOf(byHome.token)
      : basenames.length
      ? homeOfFileInRepo(basenames[0].how.split(", ")[0])
      : "";
    const homeFrom = !home
      ? ""
      : byHome
      ? (front.length ? "its own front matter" : "its own text")
      : "the folder of " + basenames[0].token;
    return {
      name,
      folder,
      listed,
      files: files.map((f) => f.name),
      text: files.map((f) => f.text).join("\n"),
      paths,
      basenames,
      names,
      cited,
      gone: cited.filter((c) => c.how === "gone"),
      verdict: verdict as Entry["verdict"],
      why,
      home,
      homeFrom,
      homeGone: byHome !== undefined && byHome.how === "gone",
      homeAt: byHome ? byHome.token + " (" + byHome.at + ")" : "",
      readByLoader: loader.has(root + "/" + name),
    };
  };
  for await (const e of Deno.readDir(root)) {
    if (!e.isDirectory) continue;
    const mine = await entryFilesIn(root + "/" + e.name);
    if (!mine.length) {
      notEntries.push(e.name);
      continue;
    }
    entries.push(build(e.name, e.name, mine));
    // A CATEGORY: a folder that holds its own entry file AND holds entry folders of its own — the shape a
    // FILED AREA takes. Its members are named by their PATH under the root, so a filed entry's name cannot
    // collide with a root entry's, and a ledger row always names exactly one folder.
    for await (const c of Deno.readDir(root + "/" + e.name)) {
      if (!c.isDirectory) continue;
      const member = await entryFilesIn(root + "/" + e.name + "/" + c.name);
      if (member.length) entries.push(build(e.name + "/" + c.name, c.name, member));
    }
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  return { library, repo, entries, notEntries };
}

/**
 * THE READ HALF: the entries that name nothing of this repo's, and the judgement somebody made after
 * reading them. `quote` is a LINE OF THE ENTRY, and it is checked: an entry whose line has been rewritten
 * makes its row STALE, which is the only way to notice that a judgement has gone out of date. `verdict`
 * is `in` (about this repo — a file, a module, or one of its mechanisms) or `out` (about something else:
 * another repo of Xiaohu's, a third-party tool, a general technique, or the agent's own workflow).
 *
 * A row here is not a downgrade: these entries are the ones a file-path scan CANNOT see, which is exactly

 *
 * A QUOTE IS A PIN, AND IT IS THE PART OF A ROW ANOTHER FILE'S EDIT CAN BREAK SILENTLY. The entry file's
 * front matter is re-quoted whenever `tools/entry_front_matter.ts --fix` repairs a `description` — measured
 * 2026-10-19, that fix turned `("x")` into `(\"x\")` and the row quoting it went STALE for that alone — and
 * a rewritten entry moves out from under its quote the same way. So quote the stable half of a line, and
 * read a STALE row as "the entry moved under this row", not as a bug in one of the two files. * why they are the expensive half of the inventory.
 */
export interface Row {
  verdict: "in" | "out";
  why: string;
  quote: string;
}

export const LEDGER: Record<string, Row> = {
  "a-branch-can-be-ahead-with-nothing-in-it": {
    verdict: "out",
    why:
      "git merge semantics, and verifying an agent's branch - the workflow, not this repo's code.",
    quote:
      'Read before trusting "git merge <agent-branch>" as evidence that an agent work landed - an agent can finish with every change UNCOMMITTED in its worktree, the b',
  },
  "a-development-door-reaches-one-account": {
    verdict: "out",
    why: "a design rule for a development login (/auth/dev); no file of this repo's is named.",
    quote:
      "Read before adding or changing any development/test login, and before describing its risk \u2014 the owner's rule that such a door must reach EXACTLY ONE fixed accou",
  },
  "a-fresh-repo-with-no-history": {
    verdict: "in",
    why:
      "the sequence that republished THIS repo as a single-commit tree (2026-10-10) - the other half of `before-the-rewrite`.",
    quote:
      "Read when a repository has to be re-published under a new owner with no history - the exact sequence that keeps the content identical, proves it, and finds the ",
  },
  "a-host-dig-resolves-but-curl-cannot": {
    verdict: "out",
    why: "DNS and curl's own behaviour on macOS.",
    quote:
      "Read when curl or Deno fetch says 'Could not resolve host' or 'fetch failed' for a domain that is plainly live - and before reading curl's 000 as a 404.",
  },
  "a-mitigation-covers-the-careless-form": {
    verdict: "in",
    why:
      "this repo's OWN `edit` verb — the fix that rendered `await` in the signature covered the careless form and left the careful one (`await Promise.all([edit(...), edit(...)])`) losing 20 of 20 edits on the shipped code, both calls reporting a line number. It names the verb and no path, which is why the scan above cannot see it.",
    quote: "**That fix covered the careless form and not the careful one.** The careful form is",
  },
  "a-navigation-is-proved-by-document-age": {
    verdict: "out",
    why: "a DOM technique for proving a navigation in a test.",
    quote:
      "Read when a test has to prove that a click NAVIGATED rather than switched content in place - performance.getEntriesByType('navigation')[0].type says 'navigate' ",
  },
  "a-new-workers-route-is-not-live-at-once": {
    verdict: "out",
    why: "Cloudflare's edge serving an old config for a few seconds.",
    quote:
      "Read before probing a Cloudflare Workers route you just created (or just after deleting one) \u2014 the edge serves the OLD config for a few seconds, so a probe sent",
  },
  "a-probe-must-report-what-it-holds": {
    verdict: "out",
    why: "a general lesson about instrumenting an intermittent fault.",
    quote:
      "Read before instrumenting an intermittent fault - especially one where a value has two shapes, or a later writer overwrites an earlier one. What the obvious fie",
  },
  "a-resealed-credential-can-be-byte-identical": {
    verdict: "out",
    why:
      "the account service's sliding device sessions (`readDeviceSession`, `DEVICE_SESSION_MS`): re-sealing the same account's session inside one millisecond returns the same bytes, so the assertion holds alone and fails in a full run. Nothing in this repo mints or seals a session.",
    quote:
      "over `{v, kind, sub, user, exp}`. **Nothing in it is random.** So a service that re-seals a session",
  },
  "a-route-with-no-caller": {
    verdict: "out",
    why: "a general rule for deleting an endpoint nothing calls; the three it saved are not named.",
    quote:
      "Read before deleting a route, an endpoint or a public function because nothing calls it -- the question that decides it is WHEN it is consumed, and three answer",
  },
  "a-substring-count-is-not-a-classifier": {
    verdict: "out",
    why: "a counting technique (indexOf over base64 data URLs).",
    quote:
      "Read when classifying element attributes (image srcs, hrefs) with indexOf/substring tests - a base64 data: URL can contain any short substring, so a count like ",
  },
  "a-working-tree-is-not-the-repo": {
    verdict: "out",
    why: "git worktrees, and what 'on disk' does and does not prove.",
    quote:
      '\u4ec0\u4e48\u65f6\u5019\u8be5\u8bfb\u2014\u2014\u4f60\u8981\u65ad\u8a00"\u4ed3\u5e93\u91cc\u5df2\u7ecf\u6709/\u4ece\u6765\u6ca1\u6709 X"\u7684\u65f6\u5019\uff1b\u5c24\u5176\u5728**\u4f60\u81ea\u5df1\u521a\u8d77\u4e86 agent**\u3001\u6216\u8005**\u5f53\u524d\u76ee\u5f55\u662f worktree** \u7684\u65f6\u5019\u30022026-10-13 \u8fd9\u5751\u82b1\u6389\u4e00\u6b21\u5b8c\u6574\u5224\u65ad\u3002',
  },
  "after-a-force-push-the-old-history-is-still-reachable": {
    verdict: "out",
    why: "GitHub keeps serving old commits by SHA after a force-push.",
    quote:
      "Read right after a force-push that was meant to remove content from a GitHub repo - the old commits are STILL served by SHA and through any tag or branch that s",
  },
  "an-icon-hand-copied-is-not-the-official-one": {
    verdict: "out",
    why: "vendor marks and icons embedded in a page.",
    quote:
      "Read before embedding a vendor mark or icon (an octicon, a brand logo, a payment badge) in a page \u2014 a hand-copied SVG path renders plausibly, ships, and is NOT ",
  },
  "ask-the-tool-and-read-it-to-the-end": {
    verdict: "out",
    why: "never infer a tool's state from a directory; ask the tool (wrangler).",
    quote:
      "Read before reporting a tool's state as missing or as lacking permission - do not infer it from whether a config directory exists, and do not judge from a trunc",
  },
  "before-the-rewrite": {
    verdict: "in",
    why:
      "THIS repo's 2026-10-10 history rewrite: the three pre-rewrite emails, and the old -> new commit-id map the tree still cites.",
    quote:
      "\u8981\u7406\u89e3 2026-10-10 \u90a3\u6b21\u300c\u53ea\u7edf\u4e00\u90ae\u7bb1\u300d\u7684\u5386\u53f2\u91cd\u5199\u3001\u4ee5\u53ca\u5b83\u4e4b\u540e\u4ed3\u5e93\u88ab\u91cd\u65b0\u53d1\u5e03\u6210\u5355\u63d0\u4ea4\u65f6\u54ea\u4e9b\u5f15\u7528\u5f7b\u5e95\u5931\u6548\u65f6\u8bfb\u5b83 \u2014\u2014 \u91cd\u5199\u524d\u7684\u4e09\u4e2a\u90ae\u7bb1\u3001\u65b0\u65e7\u63d0\u4ea4 id \u5bf9\u7167\u8868\u5728\u54ea\u3001\u4ee5\u53ca\u54ea\u4e9b\u5199\u5728\u4eca\u5929\u5df2\u7ecf\u6307\u4e0d\u5230\u4e1c\u897f\u3002",
  },
  "cdp-fulfilled-document-has-no-address-space": {
    verdict: "out",
    why: "Chrome's DevTools Protocol Fetch domain.",
    quote:
      "Read before letting Chrome's Fetch domain deliver a page (Fetch.fulfillRequest) in any rig that then opens a WebSocket or a fetch to a loopback/local address - ",
  },
  "cloudflare-prices-for-a-long-lived-relay": {
    verdict: "in",
    why:
      "the cost model of this repo's relay and user directory, to be read before quoting a price for them.",
    quote:
      "Read before quoting any Cloudflare cost for the relay or the user directory \u2014 the four published price tables as they read on 2026-10-06, the two numbers that a",
  },
  "commit-only-when-told": {
    verdict: "out",
    why: "a rule of the workspace: when to commit, not what the code is.",
    quote:
      "\u4ec0\u4e48\u65f6\u5019\u8be5\u8bfb\u2014\u2014\u5728 Xiaohu \u7684\u4ed3\u5e93\u91cc\u5e72\u5b8c\u4e00\u6bb5\u6d3b\u3001\u6b63\u51c6\u5907 `git commit` \u4e4b\u524d\uff08\u6216\u51c6\u5907\u628a worktree \u5408\u8fdb main \u4e4b\u524d\uff09\u3002",
  },
  "cross-origin-in-a-real-browser": {
    verdict: "out",
    why: "proving CORS in a real browser; the rig spans loom-hq's account service.",
    quote:
      "Read before claiming a CORS fix works, before writing a rig that drives a real browser against the loom account service (or any service whose allowed origin is ",
  },
  "d1-for-a-small-account-service": {
    verdict: "out",
    why: "Cloudflare D1 prices for the account service (loom-hq's app).",
    quote:
      "Read before choosing or pricing the database behind the loom account service (users, devices, subscriptions) \u2014 D1 measured free-tier numbers, the consistency fa",
  },
  "deno-fmt-check-colored-output": {
    verdict: "out",
    why: "the deno CLI colourises piped output.",
    quote:
      "Read before PARSING deno fmt --check / deno lint output with grep - deno colorizes even when the output is piped, so a grep for a line it prints can match nothi",
  },
  "deno-pipeto-needs-the-files-writable": {
    verdict: "out",
    why:
      'a Deno 2.x runtime fact, measured while capturing a spawned loom: `pipeTo(fsFile)` throws where `pipeTo(fsFile.writable)` works, and behind a `catch` it leaves a 0-byte file that reads as "the child said nothing". The runtime is the subject; the capture was the occasion.',
    quote:
      "`Deno.FsFile` is a `Reader`/`Writer` and exposes `readable` / `writable` as streams; it is NOT itself a",
  },
  "denos-websocket-client-headers": {
    verdict: "out",
    why: "the Deno runtime's own WebSocket client.",
    quote:
      "Read before dialling a WebSocket from Deno with custom headers or subprotocols, or before writing a WebSocket proxy in Deno \u2014 the options object goes in the SEC",
  },
  "durable-objects-for-the-relay": {
    verdict: "in",
    why:
      "the Durable Object the relay runs on (hibernation, getWebSockets, compat dates), and why its shape is what it is.",
    quote:
      'Read before writing any Durable Object for the relay - how hibernation is actually implemented (auto-response, getWebSockets, compat dates), and why "empty cost',
  },
  "evidence-branches-archived-20261014": {
    verdict: "in",
    why:
      "the five measured-but-unlanded branches of this repo (dedup-monolith, gate-cost, panel-flicker, relay-scroll, suite-flake).",
    quote:
      "Read when a question comes up about the five measured-but-unlanded branches (dedup-monolith, gate-cost, panel-flicker, relay-scroll, suite-flake) - they were DE",
  },
  "existence-is-not-ownership": {
    verdict: "out",
    why: "GitHub's anonymous queries say a name exists, not whose it is.",
    quote:
      "\u5728\u628a\u300c\u540d\u5b57\u88ab\u5360\u4e86\u300d\u5f53\u6210\u7ed3\u8bba\u544a\u8bc9 Xiaohu \u4e4b\u524d\u8bfb\u5b83 \u2014\u2014 2026-10-09 \u6211\u628a github.com/loombot-ai \u7684 200 \u8bfb\u6210\u300c\u88ab\u522b\u4eba\u5360\u4e86\u300d\uff0c\u90a3\u5176\u5b9e\u662f\u4ed6\u81ea\u5df1\u5efa\u7684 org\u3002\u533f\u540d\u67e5\u8be2\u53ea\u56de\u7b54\u5b58\u5728\u4e0e\u5426\u3002",
  },
  "fmt-reflows-what-you-wrote": {
    verdict: "out",
    why: "deno fmt reflows lines, so an anchor copied out of a file is not one.",
    quote:
      "Read before editing a file you or anyone else has already run deno fmt on, and before trusting an anchor string you copied out of a file - the exact bytes you w",
  },
  "gating-a-commit": {
    verdict: "out",
    why: "the practice of gating a commit on the check that matters.",
    quote:
      "Read before committing a change to code other people's tests pin \u2014 how to gate the commit on the check that actually matters, rather than on the check that happ",
  },
  "his-primary-surface-is-the-phone": {
    verdict: "out",
    why: "the owner's own constraint: phone width is the default that has to pass.",
    quote:
      "Read before calling any UI work done \u2014 Xiaohu works mainly from his phone, so phone width in a real browser is the default that has to pass, and the tunnel addr",
  },
  "homebrew-tap-naming": {
    verdict: "out",
    why: "Homebrew's own tap naming rules.",
    quote:
      "Read before naming or creating a Homebrew tap, or before writing a brew install line into a page or a card - the one-argument form does NOT exist, homebrew- is ",
  },
  "how-a-measurement-lies": {
    verdict: "out",
    why: "four ways a check answered confidently and wrongly.",
    quote:
      "Read before saying 'it didn't work', 'it's not there', 'the fix had no effect' \u2014 the four ways a check lied to us during the two days of the remote-client rewri",
  },
  "instructions-about-a-document-you-did-not-re-read": {
    verdict: "out",
    why: "briefing a sub-agent about a document you did not just read.",
    quote:
      'Read before sending a sub-agent an instruction of the form "remove/change the passage about X" in a document you did not just read. Two instructions of exactly ',
  },
  "linux-vm-on-this-mac": {
    verdict: "out",
    why: "colima + Docker, for a real Linux on macOS.",
    quote:
      "Read before running anything on a REAL Linux from this Mac - a release artifact, an install script, a container-only tool - the colima recipe that works here, t",
  },
  "loom-dev-vars-two-stacks": {
    verdict: "out",
    why:
      "`~/.loom.dev.vars` and the two loom-hq deployments it is symlinked into (`apps/loom-account/.dev.vars`, `apps/loom-relay/.dev.vars`), every key proved against https://loombot.ai. Written by card e15d; its only thread into this repo is the relay's own verifier.",
    quote:
      "`~/.loom.dev.vars` (mode 600, in `$HOME`, outside every repo) is the single store; `apps/loom-account/.dev.vars`",
  },
  "loom-hq-a-devices-column-has-three-mirrors": {
    verdict: "out",
    why:
      "loom-hq's `devices` column and its three mirrors — the statement in loom-hq's `src/db.ts`, the stub in its `tests/harness.ts` that performs the write BY INDEX, and ~16 inline row literals across five of its test files. None of the three is a file of this repo's.",
    quote: "# A column on `devices` has three other places to move, and two of them are positional",
  },
  "loom-hq-shared-checkout-branch-flips": {
    verdict: "out",
    why: "another repo of Xiaohu's: loom-hq's shared checkout.",
    quote:
      "Read before creating a branch in ~/Workspace/loombot-ai/loom-hq - the MAIN checkout is shared with other sessions and the checked-out BRANCH CHANGED U",
  },
  "loom-hq-shared-checkout-sweeps-uncommitted-work": {
    verdict: "out",
    why: "another repo of Xiaohu's: loom-hq's shared checkout.",
    quote:
      "Read before editing ~/Workspace/loombot-ai/loom-hq - take a branch or a worktree BEFORE the first edit, because other sessions work in that same main ",
  },
  "loombot-ai-custom-domain-lags-the-deployment": {
    verdict: "out",
    why: "another repo's deployment (the loombot.ai homepage).",
    quote:
      "Read right after deploying the loombot.ai homepage, before checking that the new bytes are live \u2014 the custom domain trails the deployment URL by about 30 second",
  },
  "mutations-need-no-check": {
    verdict: "out",
    why: "a mutation-testing technique: without --no-check a compile failure looks like a catch.",
    quote:
      "Read before claiming a mutation test proved something in a Deno or TypeScript repo -- without --no-check a mutation that merely fails to COMPILE looks exactly l",
  },
  "no-tombstones": {
    verdict: "out",
    why: "a code-comment convention for all of Xiaohu's repos, not a fact about this one.",
    quote:
      "Read before writing or deleting a comment or a test in Xiaohu's repos - his rule (2026-10-05): delete outright and leave NO tombstone; every line must be clean ",
  },
  "one-origin-proxy-in-front-of-wrangler-dev": {
    verdict: "out",
    why:
      "loom-hq's dev stack — `apps/loom-relay/tools/dev_stack.ts`, which puts its two wrangler-dev Workers on one port — and the Deno fact measured there: `fetch` drops the `host` header you set, so the upstream builds its redirects from its own port. This repo's `relay/AGENT.md` files that dev stack in loom-hq, and there is no `dev_stack` and no `relay/worker/` here any more.",
    quote:
      'Read before building or trusting a local "one origin" reverse proxy in front of wrangler dev',
  },
  "one-value-many-readers-not-the-same-shape": {
    verdict: "in",
    why:
      "this repo's lease: four readers of one value (the dial, `readCredential`, sessionStorage, the server) that disagree about its shape.",
    quote:
      'Read when a guard, gate or renewal quietly never fires, or a fix "succeeds" and changes nothing - one value with several readers where the readers do not agree ',
  },
  "pick-a-test-element-by-href": {
    verdict: "in",
    why:
      "how to address a row of THIS repo's loombot panel from WebDriver - the session list redraws on a timer.",
    quote:
      "Read before driving a loom page's panel from WebDriver by position - the session list redraws on a timer and inserts DIV.wsgap between groups, so :nth-of-type c",
  },
  "public-face-identities-after-the-rewrite": {
    verdict: "in",
    why:
      "this repo's git identities, .mailmap and archive tags, and which pre-public addresses must not come back.",
    quote:
      "Read before touching loom's git identities, .mailmap, the archive tags, or any pre-public email/identity claim \u2014 the 2026-10-10 rewrite has ALREADY run, the per",
  },
  "reading-a-stylesheet-after-fmt-and-the-worker": {
    verdict: "out",
    why: "three ways a served stylesheet lies; measured on loom-hq's sign-in page.",
    quote:
      "Read BEFORE concluding a CSS change did not deploy, or before grepping a served stylesheet or a computed colour by eye \u2014 `deno fmt` reflows CSS one-liners so a ",
  },
  "replacing-a-wildcard-route-needs-probing-the-real-paths": {
    verdict: "out",
    why: "Cloudflare worker routes: probe the real paths before tightening a wildcard.",
    quote:
      "Read before tightening a Cloudflare worker route from a wildcard to explicit patterns - the wildcard was covering EVERY path under it, and the replacement must ",
  },
  "safaridriver-held-by-a-stale-session": {
    verdict: "out",
    why: "Safari's driver on this machine, held by a session that was never quit.",
    quote: "Read BEFORE creating a WebDriver session in Safari on this machine",
  },
  "sessionstorage-is-per-origin-so-the-lease-is-too": {
    verdict: "in",
    why:
      "this repo's client lease in sessionStorage: a tab that claimed its ticket on localhost cannot see it from 127.0.0.1.",
    quote:
      "Read before navigating a local rig by a different hostname than the one its ticket was claimed on (127.0.0.1 vs localhost), or when a loom client page is silent",
  },
  "the-exit-code-was-tail-s": {
    verdict: "out",
    why: "a shell pipeline's exit code belongs to its last stage.",
    quote:
      "Read before reporting that a push, deploy or upload succeeded - a command's exit code after a pipe belongs to the last stage of the pipe, and re-reading a file ",
  },
  "two-repos-called-loom-hq": {
    verdict: "out",
    why: "another repo of Xiaohu's: where loom-hq actually lives.",
    quote:
      "Read before writing any path into the loom-hq repository - I typed ~/Workspace/loom-hq twice in two consecutive calls and both failed; the real one is",
  },
  "verifying-a-homebrew-formula-locally": {
    verdict: "out",
    why: "Homebrew's verify-local script against a directory tap.",
    quote:
      "Read BEFORE running a tap own verify-local script, or any local (directory) brew tap \u2014 four things about a real machine stop it, and one of them makes the check",
  },
  "when-a-brief-is-longer-than-the-work": {
    verdict: "out",
    why: "briefing a sub-agent with content you already know.",
    quote:
      "Read BEFORE briefing a sub-agent to write or edit a document, or to do anything whose ANSWER you already know. If your brief contains the content (the sentences",
  },
  "wrangler-local-d1-and-vars": {
    verdict: "out",
    why: "wrangler's local D1, and how it takes secrets.",
    quote:
      "Read before running a Worker against LOCAL D1, before passing a secret or a JSON value to wrangler dev, or before assuming local state is shared between wrangle",
  },
  "wrangler-r2-put-is-local-by-default": {
    verdict: "out",
    why: "wrangler's R2 put is local by default.",
    quote:
      "Read before uploading anything to Cloudflare R2 with wrangler, or when an upload says it worked and the object 404s over the network - `wrangler r2 object put` ",
  },
  "xiaohu-personal-details": {
    verdict: "out",
    why: "the owner's own identity details, for a form.",
    quote:
      "Read when a form, booking or account needs Xiaohu's OWN identity details - legal name, date of birth, sex, and which email address to use for personal vs work c",
  },
  "a-branch-checked-out-in-a-worktree-cannot-be-checked-out-again": {
    verdict: "out",
    why:
      "git refuses to check out a branch a worktree holds - the shared-repo workflow, not this repo's code.",
    quote:
      "Read BEFORE verifying another agent's branch in a shared repo \u2014 git REFUSES to check out a branch that is live in a worktree, and with `-q` the refusal is silen",
  },
  "a-deployment-address-is-not-a-constant": {
    verdict: "out",
    why: "another repo's deployment: the address an app is reached at (loom-hq's apps).",
    quote:
      "Read before running anything locally in loom-hq (a rig, wrangler dev, a browser) \u2014 the account had the relay's address HARD-CODED, so a local run sent its phone",
  },
  "browser-policy-rig": {
    verdict: "out",
    why:
      "how to build a rig that proves a browser-enforced policy (CSP, SameSite, a content-editor).",
    quote:
      "How to prove a browser-enforced policy (CSP form-action / frame-ancestors / script-src, SameSite, a content-encoding that disagrees with the body) instead of as",
  },
  "deploying-loombot-ai-and-the-pages-project": {
    verdict: "out",
    why: "another repo's deployment: the loombot.ai homepage and its Pages project.",
    quote:
      "Read before deploying anything to loombot.ai \u2014 which credential publishes the Pages site (the wrangler OAuth login, NOT the API token), the project name, the on",
  },
  "verifying-what-an-agent-reports": {
    verdict: "out",
    why: "how to check what a sub-agent reports - the agent workflow.",
    quote:
      "Read before believing a sub-agent's report -- the four shapes a report is wrong in, and the one cheap action that catches each. Written after a night when a gre",
  },
  "when-red-first-is-worth-it": {
    verdict: "out",
    why: "when to write a failing test first - a practice.",
    quote:
      "Read BEFORE writing an agent brief or a verification plan - the default is NO red-first, no mutation pass, no full gate; this is the standing ruling (2026-10-10",
  },
};

export interface Result {
  inv: Inventory;
  counts: Record<string, number>;
  /** Every area a home names, most first — ALL of them, never a slice: a candidate list, not a count. */
  areas: [string, number][];
  /** The areas as PREFIXES: `tools/` with every area under it, and the total they add up to. */
  prefixes: [string, number, [string, number][]][];
  stale: string[];
  unjudged: string[];
}

export async function run(library: string, repo: string): Promise<Result> {
  const inv = await inventory(library, repo);
  const counts: Record<string, number> = {};
  for (const e of inv.entries) counts[e.verdict] = (counts[e.verdict] ?? 0) + 1;
  const areas = new Map<string, number>();
  for (const e of inv.entries) {
    if (!e.home) continue;
    areas.set(e.home, (areas.get(e.home) ?? 0) + 1);
  }
  const sorted: [string, number][] = [...areas].sort((a, b) =>
    b[1] - a[1] || a[0].localeCompare(b[0])
  );
  // THE SAME NUMBERS AS SENTENCES. "32 entries whose home is under tools/" is the count an area's own
  // readers mean, and it is NOT the row `tools/` above it: that one holds the entries whose first cited
  // path is in tools/ ITSELF, and a reader who takes a row for an area's count is short by every sub-area.
  const prefixes: [string, number, [string, number][]][] = [];
  for (const w of WIDE) {
    const under = sorted.filter(([a]) => a.startsWith(w + "/"));
    if (!under.length) continue;
    prefixes.push([w + "/", under.reduce((n, [, c]) => n + c, 0), under]);
  }
  prefixes.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const stale: string[] = [];
  const byName = new Map(inv.entries.map((e) => [e.name, e]));
  for (const [name, row] of Object.entries(LEDGER)) {
    const e = byName.get(name);
    if (!e) {
      stale.push(name + ": the entry is gone from the library");
      continue;
    }
    if (!e.text.includes(row.quote)) {
      stale.push(name + ': the row quotes a line the entry no longer holds: "' + row.quote + '"');
      continue;
    }
    if (e.paths.length || e.basenames.length || e.names.length) {
      stale.push(
        name + ": it names this repo after all (" +
          (e.paths[0] ?? e.basenames[0] ?? e.names[0]!).token +
          "), so this row is no longer the reason it is listed",
      );
    }
  }
  const unjudged = inv.entries.filter((e) => e.verdict === "unjudged").map((e) => e.name);
  return {
    inv,
    counts,
    areas: sorted,
    prefixes,
    stale,
    unjudged,
  };
}

const LETTER: Record<Entry["verdict"], string> = {
  path: "path",
  basename: "basename",
  name: "name",
  in: "read-in",
  out: "read-out",
  unjudged: "UNJUDGED",
};

const MEANS: Record<Entry["verdict"], string> = {
  path: "names a file of this repo, and the file is THERE",
  basename: "names a bare file name that exists in this repo (which file is not said)",
  name: "names one of this repo's own parts, with no file",
  in: "names nothing of the repo's; READ, and it is about this repo",
  out: "names nothing of the repo's; READ, and it is about something else",
  unjudged: "names nothing of the repo's, and NOBODY HAS READ IT — the command fails on this",
};

export function report(res: Result, opts: { list?: boolean } = {}): string {
  const { inv, counts } = res;
  const out: string[] = [];
  const filed = inv.entries.filter((e) => !e.readByLoader);
  const renamed = inv.entries.filter((e) =>
    e.listed.some((l) => l.name !== "" && l.name !== e.folder)
  );
  const gone = inv.entries.filter((e) => e.gone.length);
  const withHome = inv.entries.filter((e) => e.home).length;
  const categories = inv.entries.filter((e) =>
    !e.name.includes("/") && inv.entries.some((c) => c.name.startsWith(e.name + "/"))
  );
  out.push(
    "LIBRARY INVENTORY over " + inv.library + "   (taken " + new Date().toISOString().slice(0, 10) +
      ")",
  );
  out.push("  against the repo at " + inv.repo);
  out.push(
    "  " + inv.entries.length +
      " entries (a folder holding README.md, README.md or AGENT.md — at the root, or inside a folder " +
      "that holds one of its own)" +
      (inv.notEntries.length
        ? ", " + inv.notEntries.length + " folder(s) that are not entries"
        : ""),
  );
  out.push("");
  for (const v of VERDICTS) {
    out.push("  " + LETTER[v].padEnd(9) + String(counts[v] ?? 0).padStart(4) + "   " + MEANS[v]);
  }
  const about = (counts.path ?? 0) + (counts.basename ?? 0) + (counts.name ?? 0) + (counts.in ?? 0);
  out.push(
    "",
    "  ABOUT THIS REPO: " + about + " of " + inv.entries.length + " (" +
      Math.round((about / inv.entries.length) * 100) +
      "%), by the definition in this file's header.",
  );
  out.push(
    "",
    "WHERE THEY BELONG, for the move — A CANDIDATE LIST, NEVER THE COUNT.",
    '  Every number below is the sentence "N entries whose OWN FIRST CITED PATH is under <area>" — the',
    "  entry's front matter first, then its text — whether or not this repo still has that path, so a",
    "  DELETED file cannot move an entry out of its area. It is NOT the plan's category of the same name,",
    '  and NOT "entries that name a file the area still has".',
    "  " + gone.length + " of the " + withHome +
      " homes rest on a path that is GONE today: each of those says so in `--list`, with the" +
      " citation it came from.",
  );
  out.push(
    "",
    "  THE OTHER TABLE THIS IS NOT. The CATEGORY table in docs/library-plan.md answers a different",
    "  question — where an entry would GO, by a rule about its own opening — and it counts what a",
    "  plan would MOVE, not what the library holds. This block answers which area an entry NAMES",
    "  today, measured against the repo. The two disagree and neither is the count: for the number of",
    "  entries an area has, filter `inventory()` on `home`, and say which sentence that number is.",
    "  " + res.areas.length + " areas, and all of them are printed (this list is never cut):",
  );
  for (const [area, n] of res.areas) out.push("  " + String(n).padStart(4) + "  " + area);
  out.push(
    "",
    "  THE SAME NUMBERS AS SENTENCES, by prefix — the count an area's own readers mean, and it is BIGGER",
    "  than the row of the same name above it, because the sub-areas are inside it:",
  );
  for (const [prefix, total, under] of res.prefixes) {
    out.push(
      "  " + prefix.padEnd(9) + String(total).padStart(4) + "   entries whose home is under " +
        prefix +
        "  (" + under.map(([a, n]) => n + " " + a).join(", ") + ")",
    );
  }
  out.push(
    "",
    "FILED ENTRIES — inside a folder rather than at the library root: " + filed.length + " of " +
      inv.entries.length,
  );
  if (filed.length) {
    const reached = filed.filter((e) => e.readByLoader).length;
    out.push(
      "  The listing a prompt is built from is `subEntries`: ONE level, one row per entry FOLDER. It",
      "  reaches " + reached + " of these " + filed.length +
        ", so a filed entry is found by `search` over the root, or by `read(<root>/<path>/<file>)`.",
    );
    for (const c of categories) {
      const members = inv.entries.filter((e) => e.name.startsWith(c.name + "/")).length;
      out.push(
        "  A CATEGORY — a folder that is both an entry and an area: `" + c.name + "/` (" + members +
          " entries inside, each named `<folder>/<entry>` in this report)",
      );
    }
  }
  if (renamed.length) {
    out.push(
      "",
      "WHAT IT IS LISTED AS — " + renamed.length +
        " entries whose front matter lists them under a name",
      "  that is not their folder's. Neither name is wrong, and the two are not interchangeable: the FOLDER",
      "  is where to open it, the NAME is what a search and a listing call it, and one folder's two files",
      "  can be listed under two different names.",
    );
    for (const e of renamed) {
      out.push("      " + e.name + "   (folder `" + e.folder + "`)");
      for (const l of e.listed) {
        out.push(
          "          " + l.file.padEnd(10) + " is listed as `" + (l.name || e.folder) + "`" +
            (l.name !== "" && l.name !== e.folder ? "   <- NOT the folder's name" : ""),
        );
      }
    }
  }
  out.push("", "THE READ HALF (" + (counts["in"] ?? 0) + " in, " + (counts.out ?? 0) + " out):");
  for (const e of inv.entries) {
    if (e.verdict !== "in" && e.verdict !== "out") continue;
    out.push(
      "  " + (e.verdict === "in" ? "IN " : "out") + "  " + e.name + "\n        " +
        LEDGER[e.name]?.why +
        '\n        "' + LEDGER[e.name]?.quote + '"',
    );
  }
  if (opts.list) {
    out.push(
      "",
      "EVERY ENTRY, with the area its own first cited path names, and the line that puts it in the list:",
    );
    for (const e of inv.entries) {
      out.push(
        "  " + LETTER[e.verdict].padEnd(9) + e.name + "  [" + e.files.join("+") + "]" +
          (e.home
            ? "  ->  " + e.home + "   (" + e.homeFrom +
              (e.homeGone ? ", and that path is gone" : "") +
              ")"
            : ""),
      );
      if (e.homeGone) out.push("      " + e.homeAt + " — GONE: the area above is the one it NAMES");
      out.push("      " + (e.why || "(nothing)"));
    }
  }
  if (res.unjudged.length) {
    out.push(
      "",
      "UNJUDGED — read the entry and add a row to LEDGER in tools/library_inventory.ts (" +
        'verdict "in" or "out", why, and a line quoted from the entry):',
    );
    for (const n of res.unjudged) out.push("  " + n);
  }
  if (res.stale.length) {
    out.push("", "STALE LEDGER ROWS — the ledger and the library disagree:");
    for (const s of res.stale) out.push("  " + s);
  }
  out.push(
    "",
    res.unjudged.length || res.stale.length
      ? "FAILED: " + res.unjudged.length + " unjudged, " + res.stale.length + " stale"
      : "OK: every entry is classified, and every judgement is still true",
  );
  return out.join("\n");
}

if (import.meta.main) {
  const args = Deno.args;
  const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const library = flag("--library", (Deno.env.get("HOME") ?? "") + "/.loom/library");
  const repo = flag("--repo", new URL("..", import.meta.url).pathname).replace(/\/+$/, "");
  const res = await run(library, repo);
  if (args.includes("--skeleton")) {
    // The rows a person has to write, ready to paste: the quote is a line of the entry, so the row cannot
    // go stale silently, and the verdict is the part that has to be decided by reading it.
    for (const name of res.unjudged) {
      const e = res.inv.entries.find((x) => x.name === name)!;
      const desc = (e.text.match(/^description:\s*(.*)$/m) || [])[1] ?? e.text.split("\n")[0];
      console.log(
        "  " + JSON.stringify(name) + ': { verdict: "out", why: "", quote: ' +
          JSON.stringify(desc.slice(0, 160)) + " },",
      );
    }
    Deno.exit(0);
  }
  const text = report(res, { list: args.includes("--list") || args.includes("--write") });
  console.log(text);
  const write = flag("--write", "");
  if (write) {
    await Deno.writeTextFile(
      write,
      "<!-- generated by `deno task library:inventory -- --write " + write +
        "`; do not edit by hand -->\n\n```\n" + text + "\n```\n",
    );
    console.log("\nwritten to " + write);
  }
  Deno.exit(res.unjudged.length || res.stale.length ? 1 : 0);
}
