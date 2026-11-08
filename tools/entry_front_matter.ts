// THE ENTRY-FILE FRONT-MATTER GUARD, as a command — one predicate, two callers: this and
// `tests/library_front_matter_guard_test.ts` (both read `frontMatterProblems` in `loom/library.ts`).
//
//   deno run -A tools/entry_front_matter.ts <files...>   EXACTLY these files (what the hook stages)
//   deno run -A tools/entry_front_matter.ts              every entry file in the roots a run reads
//   deno run -A tools/entry_front_matter.ts --fix [...]  quote the value that broke the block, when that is
//                                                        the cause, and verify before writing
// Every finding says WHICH root read it and whether it is under `_removed/` - a retired entry is skipped by the
// library listing and read by `search` and by this guard, so it can still refuse a push of another repo.
//
// WHY IT EXISTS: a `description` holding a bare `: ` is not YAML, so `deno fmt` INDENTS the keys under that
// description and the front-matter reader — answering through its salvage path, which skips indented lines —
// then drops every key it indented, `as_of` first among them. `deno fmt --check` is RED on the bytes as
// written and GREEN after, so the one red reading a writer could have seen is gone by the time a commit
// carries the file; the hook therefore runs THIS BEFORE it applies fmt, and refuses. Nothing else in the tree
// notices: measured 2026-10-19, card `t20261019-121452-8e5a`.
import { resolve } from "@std/path";
import { parse } from "@std/yaml";
import { frontMatter } from "../loom/front_matter.ts";
import {
  BUILTIN_DIR,
  FRONT_MATTER_FIELDS,
  frontMatterProblems,
  libraryFrontMatterProblems,
  libraryRoots,
  userLibrary,
} from "../loom/library.ts";

/**
 * THE BLOCK AND ITS TWO DELIMITERS, as three captured groups, so a repair can put the file back together
 * AROUND the block. It captured the block ALONE until this change, and `--fix` rebuilt the whole file from
 * lines - which would have quoted a `description:` line inside a fenced example in a BODY as soon as the
 * field name below was captured again (the test beside this file asserts the body comes back byte for
 * byte, and that assertion is what this shape exists for).
 */
const BLOCK = /^(---\r?\n)([\s\S]*?)(\r?\n---)/;
// THE FIELDS ARE READ FROM THE READER, NOT COPIED: FRONT_MATTER_FIELDS is what `loom/library.ts` requires,
// and a second copy here is a second decision about the same thing - the audit in tools/list_audit.ts says
// so, and it caught exactly this the night the guard landed.
// THE FIELD NAME IS A CAPTURE GROUP, and that is a BUG FIX rather than a style (card t20261020-035139-91f8).
// Commit 57652d4 replaced the literal alternation with `FRONT_MATTER_FIELDS.join("|")` to kill a list_audit
// duplicate of the field list, and wrote the group as `(?:` - while the loop below still destructured THREE
// groups out of the match. So `key` was the VALUE and `rest` was `undefined`: `key === "description"` was
// never true, `--fix` refused EVERY file it was handed ("the fault is not a `description` value"), and an
// already-`deno fmt`'d key (`  as_of:`) would have thrown on `rest.trim()`. Measured 2026-10-20: `deno run
// -A tools/entry_front_matter.ts --fix <file>` printed that refusal and left the file BYTE-IDENTICAL, while
// this file's own header, its `fix()` below, the pre-commit hook's refusal text and
// `tests/library_front_matter_guard_test.ts` all said the value would be quoted for you.
const KEY = new RegExp("^([ \\t]*)(" + FRONT_MATTER_FIELDS.join("|") + ")[ \\t]*:(.*)$");

/** The reader's own answer, for the fix's before/after check: the same reader every caller shares. */
function fieldsOf(body: string): Record<string, string> {
  return frontMatter(body) ?? {};
}

/**
 * THE FIX, AND WHAT IT REFUSES. It quotes a `description` that is not YAML (the whole value, JSON-escaped,
 * which is a valid YAML double-quoted scalar and reads back as the SAME string), and it moves a key back to
 * column 0 when `deno fmt` indented it under that description. It writes NOTHING unless the result VERIFIES:
 * the block parses, `frontMatterProblems` is empty, and `name` and `description` read back exactly as the
 * salvage reader read them. An unquoted colon is the only cause it repairs; anything else it reports.
 */
// NO `path` PARAMETER ANY MORE: it was only ever handed to `frontMatterProblems`, whose second argument went
// when `as_of` became a rule for every entry (card t20261108-193153-57a1).
function fix(body: string): { fixed: string } | { refuse: string } {
  const span = BLOCK.exec(body);
  if (span === null) return { refuse: "it has no `---` block to repair" };
  const block = span[2];
  let parses = true;
  try {
    parse(block, { schema: "core" });
  } catch {
    parses = false;
  }
  if (parses) return { refuse: "its block parses as YAML, so there is nothing here to quote" };

  const before = fieldsOf(body);
  // THE BLOCK'S LINES ONLY: a repair that rewrites a body is a worse tool than no repair (see BLOCK above).
  const lines = block.split("\n");
  const out: string[] = [];
  let quoted = false;
  for (const line of lines) {
    const m = KEY.exec(line);
    if (m === null) {
      out.push(line);
      continue;
    }
    const [, indent, key, rest] = m;
    if (key === "description") {
      // THE SAME VALUE, SAID SO YAML READS IT: the salvage reader is what recovered it, and `JSON.stringify`
      // is a valid YAML double-quoted scalar (escapes are YAML's too).
      out.push("description: " + JSON.stringify(before.description ?? rest.trim()));
      quoted = true;
      continue;
    }
    if (indent === "") {
      out.push(line);
      continue;
    }
    // A KEY `deno fmt` INDENTED UNDER THE DESCRIPTION: back to column 0, which is where the writer had it.
    out.push(key + ":" + (rest === "" ? "" : " " + rest.trim()));
  }
  if (!quoted) {
    return { refuse: "the fault is not a `description` value, so there is nothing to quote" };
  }

  // THE FILE PUT BACK TOGETHER AROUND THE BLOCK, not rebuilt from lines: the bytes before the opening `---`
  // and from the closing one to EOF come back exactly as they were.
  const fixed = span[1] + out.join("\n") + span[3] + body.slice(span[0].length);
  const fixedBlock = BLOCK.exec(fixed)?.[2];
  let ok = fixedBlock !== undefined;
  if (ok) {
    try {
      parse(fixedBlock!, { schema: "core" });
    } catch {
      ok = false;
    }
  }
  const after = ok ? fieldsOf(fixed) : {};
  if (ok && frontMatterProblems(fixed).length === 0) {
    for (const f of FRONT_MATTER_FIELDS) {
      if ((before[f] ?? "") !== (after[f] ?? "")) {
        // `as_of` was the field the trap ate, and recovering it from the indented line is the point; a
        // DIFFERENT value for the same field is not a repair, so nothing is written.
        if (f !== "as_of" || (before[f] ?? "") !== "") ok = false;
      }
    }
  } else {
    ok = false;
  }
  return ok
    ? { fixed }
    : { refuse: "the repair did not verify (the value would change), so nothing was written" };
}

/** The roots a run on THIS machine reads: the tree that ships with the code, then the personal library. */
const roots = libraryRoots(BUILTIN_DIR, userLibrary(undefined));

/**
 * WHICH ROOT A FINDING WAS READ IN, AND WHETHER IT IS RETIRED - the two things the line a writer sees has to
 * carry, and neither is readable from an absolute path alone.
 *
 * WHY `_removed/` EARNS A LINE (card t20261020-035139-91f8): this guard reads BOTH roots, so an entry that is
 * OUT OF CIRCULATION can still refuse a push - measured 2026-10-20, when a retired entry's bare `Was: ` in
 * `~/.loom/library/_removed/relay-phone-scroll-jump/README.md` refused a push of `loom-hq`, a repo that does
 * not contain the file. `_removed/` is skipped by the library LISTING and read by `search` and by this guard,
 * which is exactly the shape that hides: the one problem among 490 files was the one no listing shows.
 */
function where(path: string): string {
  const at = roots.findIndex((r) => inRoot(r, path));
  if (at < 0) return "no library root reads it";
  const root = roots[at] === BUILTIN_DIR.replace(/\/+$/, "")
    ? "the system library"
    : "the personal library";
  const retired = inRoot(roots[at], path, "_removed");
  return root +
    (retired
      ? ", under `_removed/` - a RETIRED entry, which `search` and this guard still read and which can" +
        " therefore still refuse a push"
      : "");
}

/**
 * Is `path` the root itself or inside it, and - when `segment` is given - under a directory of that name?
 *
 * RESOLVED, because the two callers arrive with different spellings: a scan hands an absolute join and the
 * pre-commit hook hands the repo-relative path git staged.
 */
function inRoot(root: string, path: string, segment?: string): boolean {
  const full = resolve(path);
  if (full !== root && !full.startsWith(root + "/")) return false;
  if (segment === undefined) return true;
  return full.slice(root.length + 1).split("/").includes(segment);
}

const argv = [...Deno.args];
const fixMode = argv.includes("--fix");
const paths = argv.filter((a) => a !== "--fix");

const findings: { path: string; problems: string[] }[] = [];
/**
 * A `README.md` IS ALSO AN ORDINARY WORD, and this is where that costs something: since one entry file replaced
 * the pair (card `t20261108-193153-57a1`) the pre-commit hook's "a path ending in README.md" pattern matches
 * EVERY code README in the tree — `loom/README.md`, `tests/README.md`, a gym task's — and none of them is an entry: they
 * carry no front matter, and no reader ever looks for one. So a file NO library root reads is judged NOT AT ALL
 * when it is named on the command line, and a green here still means "every ENTRY was checked".
 */
const judged = (path: string) => roots.some((r) => inRoot(r, path));
const ignored: string[] = [];
if (paths.length === 0) {
  const scan = libraryFrontMatterProblems(roots);
  console.log(
    "entry front matter: read " + scan.checked.length + " entry file(s) in " + roots.join(", "),
  );
  findings.push(...scan.problems);
} else {
  for (const path of paths) {
    if (!judged(path)) {
      ignored.push(path);
      continue;
    }
    let body: string;
    try {
      body = await Deno.readTextFile(path);
    } catch {
      continue; // staged but absent from the working tree: nothing deno can read
    }
    findings.push({ path, problems: frontMatterProblems(body) });
  }
  if (ignored.length > 0) {
    console.log(
      "entry front matter: " + ignored.length +
        " staged `README.md` file(s) are not entries — no library" +
        " root reads them, so they are not judged: " + ignored.join(", "),
    );
  }
}

let repaired = 0;
const remaining: { path: string; problems: string[] }[] = [];
for (const f of findings) {
  if (f.problems.length === 0) continue;
  if (fixMode) {
    const body = await Deno.readTextFile(f.path);
    const result = fix(body);
    if ("fixed" in result) {
      await Deno.writeTextFile(f.path, result.fixed);
      const left = frontMatterProblems(await Deno.readTextFile(f.path));
      if (left.length === 0) {
        console.log("fixed:  " + f.path + " (the description is quoted now; run deno fmt on it)");
        repaired++;
        continue;
      }
      f.problems = left;
    } else {
      console.log("NOT fixed: " + f.path + " - " + result.refuse);
    }
  }
  remaining.push(f);
}

for (const f of remaining) {
  console.log("problem: " + f.path + " [" + where(f.path) + "]");
  for (const p of f.problems) console.log("    " + p);
}
if (remaining.length > 0) {
  console.log(
    "\n" + remaining.length + " entry file(s) with a front-matter problem" +
      (repaired > 0 ? " (" + repaired + " repaired)" : "") +
      ". The cause is a bare `: ` inside a value: QUOTE it, do NOT run `deno fmt` first - the formatter" +
      " indents the keys under that description and the reader then drops them, `as_of` first.",
  );
  Deno.exit(1);
}
// THE COUNT IS WHAT WAS JUDGED, not what was named: a staged code README is passed by the hook and skipped
// above, and a line that counted it would say "4 file(s)" for one entry.
console.log(
  "entry front matter: ok - " +
    (paths.length === 0 ? "every entry file read" : findings.length + " entry file(s)") +
    (repaired > 0 ? ", " + repaired + " repaired" : "") +
    " (deno-fmt-safe: quote a value holding a colon)",
);
