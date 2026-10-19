// THE ENTRY-FILE FRONT-MATTER GUARD, as a command — one predicate, two callers: this and
// `tests/library_front_matter_guard_test.ts` (both read `frontMatterProblems` in `loom/library.ts`).
//
//   deno run -A tools/entry_front_matter.ts <files...>   EXACTLY these files (what the hook stages)
//   deno run -A tools/entry_front_matter.ts              every entry file in the roots a run reads
//   deno run -A tools/entry_front_matter.ts --fix [...]  quote the value that broke the block, when that is
//                                                        the cause, and verify before writing
//
// WHY IT EXISTS: a `description` holding a bare `: ` is not YAML, so `deno fmt` INDENTS the keys under that
// description and the front-matter reader — answering through its salvage path, which skips indented lines —
// then drops every key it indented, `as_of` first among them. `deno fmt --check` is RED on the bytes as
// written and GREEN after, so the one red reading a writer could have seen is gone by the time a commit
// carries the file; the hook therefore runs THIS BEFORE it applies fmt, and refuses. Nothing else in the tree
// notices: measured 2026-10-19, card `t20261019-121452-8e5a`.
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

const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;
// THE FIELDS ARE READ FROM THE READER, NOT COPIED: FRONT_MATTER_FIELDS is what `loom/library.ts` requires,
// and a second copy here is a second decision about the same thing - the audit in tools/list_audit.ts says
// so, and it caught exactly this the night the guard landed.
const KEY = new RegExp("^([ \\t]*)(?:" + FRONT_MATTER_FIELDS.join("|") + ")[ \\t]*:(.*)$");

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
function fix(path: string, body: string): { fixed: string } | { refuse: string } {
  const opening = body.indexOf("\n");
  const block = body.match(BLOCK)?.[1];
  if (opening < 0 || block === undefined) return { refuse: "it has no `---` block to repair" };
  let parses = true;
  try {
    parse(block, { schema: "core" });
  } catch {
    parses = false;
  }
  if (parses) return { refuse: "its block parses as YAML, so there is nothing here to quote" };

  const before = fieldsOf(body);
  const lines = body.split("\n");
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

  const fixed = out.join("\n");
  const fixedBlock = fixed.match(BLOCK)?.[1];
  let ok = fixedBlock !== undefined;
  if (ok) {
    try {
      parse(fixedBlock!, { schema: "core" });
    } catch {
      ok = false;
    }
  }
  const after = ok ? fieldsOf(fixed) : {};
  if (ok && frontMatterProblems(fixed, path.split("/").pop() ?? "").length === 0) {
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

const argv = [...Deno.args];
const fixMode = argv.includes("--fix");
const paths = argv.filter((a) => a !== "--fix");

const findings: { path: string; problems: string[] }[] = [];
if (paths.length === 0) {
  const scan = libraryFrontMatterProblems(roots);
  console.log(
    "entry front matter: read " + scan.checked.length + " entry file(s) in " + roots.join(", "),
  );
  findings.push(...scan.problems);
} else {
  for (const path of paths) {
    let body: string;
    try {
      body = await Deno.readTextFile(path);
    } catch {
      continue; // staged but absent from the working tree: nothing deno can read
    }
    findings.push({ path, problems: frontMatterProblems(body, path.split("/").pop() ?? "") });
  }
}

let repaired = 0;
const remaining: { path: string; problems: string[] }[] = [];
for (const f of findings) {
  if (f.problems.length === 0) continue;
  if (fixMode) {
    const body = await Deno.readTextFile(f.path);
    const result = fix(f.path, body);
    if ("fixed" in result) {
      await Deno.writeTextFile(f.path, result.fixed);
      const left = frontMatterProblems(
        await Deno.readTextFile(f.path),
        f.path.split("/").pop() ?? "",
      );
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
  console.log("problem: " + f.path);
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
console.log(
  "entry front matter: ok - " +
    (paths.length === 0 ? "every entry file read" : paths.length + " file(s)") +
    (repaired > 0 ? ", " + repaired + " repaired" : "") +
    " (deno-fmt-safe: quote a value holding a colon)",
);
