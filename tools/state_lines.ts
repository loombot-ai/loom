/**
 * A FILE'S STATE LINE, AND THE FOLDER IT CONTRADICTS - a census, printed as a table.
 *
 * WHY THIS EXISTS, AND WHY IT IS A RUN AND NOT A TEST. Card t20261020-033331-46a8: ONE file was noticed
 * while reading for another reason - `docs/tracking/findings/community-before-product.md` says
 * `## STATE` / `**OPEN, 2026-10-02.**` and it sits in a folder of RECORDS - and the card is about a
 * COUNT nobody had taken. Same shape as `tools/prose_paths.ts`, and a report for the same measured
 * reason: most of what a guard would fail on MUST stay. Every `merged/` entry in `docs/tracking/` keeps
 * its own pre-merge record on purpose, and a sentence that RECORDS "it was open" is not a live claim.
 *
 * WHAT A STATE LINE IS - the definition every number below is counted under:
 *   a markdown heading (level 1-6) whose text BEGINS with `STATE` or `Status`, together with the status
 *   word it asserts - on the heading itself (`## State: MERGED (2026-09-20), with one operational step
 *   outstanding`) or in the first word of its first content line (`**OPEN, 2026-10-02.**`, `Fixed.`,
 *   `**DEFERRED 2026-09-23 - ...**`).
 * IT EXCLUDES, on purpose, and these two are the only judgement calls in the code:
 *   - a heading that is not about a status at all, because its remainder is prose - `## State and
 *     identity`, `## State outside the workdir`, `# Status while it was held back: ... NOT merged`;
 *   - a heading whose VALUE is not a status - `### STATE: WHAT THE APP DECIDES, AND WHAT IT DOES NOT`,
 *     `**WHAT WE SELL, answered 2026-10-01:**`. The heading is there and the value is not a status.
 *   - a status line that is not a heading at all (`Status: review, 2026-10-16`, `状态：已上线`): counted
 *     SEPARATELY by `otherStatusLines`, because 0 of them can contradict a folder - the folder they sit
 *     in is not named after a status.
 *
 * WHAT IT DOES NOT DECIDE, and this is the whole point. WHICH SIDE IS RIGHT IS NOT THE TOOL'S ANSWER,
 * and the folder is not automatically the wrong one: a `STATE` line saying OPEN inside `merged/` may be
 * the entry's own record of the day it WAS open, and rewriting a design doc's history line is prose a
 * whole team reads. The census prints the contradiction with BOTH sides and stops.
 *
 * MEASURED ON 2026-10-20. The tree it was measured on is `loom-hq`, a DIFFERENT repository, which is
 * why nothing about it is committed here: a snapshot of a tree outside this repo can only be green
 * until the next write (`~/.loom/library/a-committed-baseline-of-something-outside-the-repo-is-a-fossil`).
 * The NUMBER from that run is in the card's answer and in the commit that added this file.
 *
 *     deno run -A tools/state_lines.ts /Users/xxie/Workspace/loombot-ai/loom-hq
 *     deno run -A tools/state_lines.ts --list /Users/xxie/Workspace/loombot-ai/loom-hq/docs/tracking
 *     deno run -A tools/state_lines.ts ..                       # this repository, for a control
 *
 * `--root <dir>` or a positional <dir>, one or more. `--list` prints only the contradictions.
 * `--json` prints the rows as JSON.
 */

import { parseArgs } from "@std/cli";
import { walk } from "@std/fs";
import { relative } from "@std/path";

/** Folder names that ARE a status, and the family each belongs to. A folder not named here makes no
 * claim, so nothing in it can contradict its folder - that is a separate row and a separate verdict. */
const FOLDER_FAMILY: Record<string, string> = {
  "open": "open",
  "claimed": "open",
  "wip": "open",
  "merged": "done",
  "done": "done",
  "closed": "done",
  "deferred": "held",
  "parked": "held",
  "dropped": "retired",
  "archived": "retired",
  "superseded": "retired",
};

/** Every status word the tree asserts, and its family. Multi-word ones are used by `wordsIn` only:
 * the asserted word is the FIRST TOKEN of the value, so `IN FLIGHT 2026-09-30` asserts nothing by the
 * primary rule and lands in the `review` row - which is where a human reads it. */
const PHRASES: Record<string, string> = {
  "ACTED ON": "done",
  "ABANDONED": "retired",
  "BUILDING": "open",
  "BUILT": "done",
  "CLOSED": "done",
  "COMPLETE": "done",
  "CONFIRMED": "open",
  "DECIDED": "open",
  "DEFERRED": "held",
  "DONE": "done",
  "DRAFT": "open",
  "FIXED": "done",
  "IN FLIGHT": "open",
  "IN PROGRESS": "open",
  "LANDED": "done",
  "MERGED": "done",
  "NOT A PRODUCT": "retired",
  "NOT STARTED": "open",
  "OPEN": "open",
  "PARKED": "held",
  "PROPOSED": "open",
  "PUT DOWN": "held",
  "RELEASED": "done",
  "RESOLVED": "done",
  "SHELVED": "held",
  "SHIPPED": "done",
  "SUPERSEDED": "retired",
  "SURVEY": "open",
  "WITHDRAWN": "retired",
  "WIP": "open",
};

const SINGLE: Set<string> = new Set(
  Object.keys(PHRASES).filter((p) => !p.includes(" ")),
);

type Verdict =
  | "agree"
  | "CONTRADICTION"
  | "no-folder-status"
  | "no-status-word"
  | "review";

type Row = {
  rel: string;
  folder: string;
  folderFamily: string | null;
  line: number;
  heading: string;
  value: string;
  word: string | null;
  family: string | null;
  words: string[];
  verdict: Verdict;
};

type Section = { line: number; heading: string; value: string; words: string[] };

const HEAD = /^(#{1,6})[ \t]+(STATE|STATUS)(.*)$/i;
const FENCE = /^[ \t]*(```|~~~)/;
/** The heading's remainder must be empty or start with punctuation/`**`/a digit. `State and identity`
 * and `Status while it was held back: ...` are prose ABOUT a status, not a status line. */
const REST_OK = /^([:：\-–—*]|\d|$)/;

/** Every state heading in one file, with the first content line of each section as its value, and
 * every status word in the first two content lines (the safety net for a primary word I misread). */
export function sections(text: string): Section[] {
  const lines = text.split("\n");
  const out: Section[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = line.match(HEAD);
    if (!m) continue;
    if (!REST_OK.test(m[3].trim())) continue;
    const level = m[1].length;
    const body: string[] = [];
    let f = false;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (FENCE.test(l)) {
        f = !f;
        continue;
      }
      if (f) continue;
      const h = l.match(/^(#{1,6})[ \t]/);
      if (h && h[1].length <= level) break;
      if (l.trim() === "") continue;
      body.push(l.trim().replace(/^>[ \t]*/, ""));
      if (body.length >= 2) break;
    }
    const inline = m[3].trim().replace(/^[:：][ \t]*/, "");
    if (body.length === 0 && inline === "") continue;
    const value = inline !== "" ? inline : body[0];
    out.push({
      line: i + 1,
      heading: line.trim(),
      value,
      words: wordsIn(inline + " " + body.join(" ")),
    });
  }
  return out;
}

/** Every status word present in a block of text, uppercased, longest phrase first so `IN FLIGHT`
 * is not also reported as `IN` + `FLIGHT` (no single-word `IN` exists, so this is belt and braces). */
export function wordsIn(text: string): string[] {
  const hay = text.replace(/[*`]/g, " ").toUpperCase();
  const found: string[] = [];
  const phrases = Object.keys(PHRASES).sort((a, b) => b.length - a.length);
  let rest = hay;
  for (const p of phrases) {
    const re = new RegExp(`(?<![A-Z])${p}(?![A-Z])`, "g");
    if (re.test(rest)) {
      found.push(p);
      rest = rest.replace(re, " ".repeat(p.length));
    }
  }
  return found;
}

/** The word the value ASSERTS: its first token, after the markup a markdown line starts with.
 * `(Built on \`feat/app-close-buttons\`` yields null on purpose - `built on a branch` is not a status,
 * and the BUILT that IS in the line comes back through `wordsIn` as a `review` row instead. */
export function primaryWord(value: string): string | null {
  const t = value.replace(/^[>*#\s\-–—★·([{]+/, "");
  const m = t.match(/^([A-Za-z][A-Za-z-]*)/);
  if (!m) return null;
  const w = m[1].toUpperCase();
  if (!SINGLE.has(w)) return null;
  // A status word followed by a lower-case word is PROSE, not an assertion: "Built on
  // \`feat/app-close-buttons\`, awaiting Xiaohu's gate" is an entry in open/ that is RIGHT about itself.
  // The BUILT in that line still comes back through \`wordsIn\` as a \`review\` row, so nothing is hidden.
  const after = t.slice(m[1].length);
  if (/^ +[a-z]/.test(after)) return null;
  return w;
}

export function folderOf(rel: string): string {
  const parts = rel.split("/");
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

export function classify(
  rel: string,
  file: string,
): Row[] {
  return sections(file).map((s) => {
    const folder = folderOf(rel);
    const folderFamily = FOLDER_FAMILY[folder] ?? null;
    const word = primaryWord(s.value);
    const family = word ? PHRASES[word] : null;
    const conflicting = folderFamily ? s.words.filter((w) => PHRASES[w] !== folderFamily) : s.words;
    let verdict: Verdict;
    if (!folderFamily) {
      verdict = s.words.length > 0 ? "no-folder-status" : "no-status-word";
    } else if (family === null) {
      verdict = conflicting.length > 0 ? "review" : "no-status-word";
    } else if (family === folderFamily) {
      verdict = conflicting.length > 0 ? "review" : "agree";
    } else if (folderFamily === "held" && s.words.includes("DEFERRED")) {
      // "Open, deferred, small." asserts BOTH and the folder picks one of them: agreed, not a conflict.
      verdict = "agree";
    } else {
      verdict = "CONTRADICTION";
    }
    return {
      rel,
      folder,
      folderFamily,
      line: s.line,
      heading: s.heading,
      value: s.value.length > 150 ? s.value.slice(0, 147) + "..." : s.value,
      word,
      family,
      words: s.words,
      verdict,
    };
  });
}

/** A status line that is NOT a heading - the spelling the definition excludes, counted so the
 * definition can be argued with instead of trusted. */
export function otherStatusLines(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (/^[ \t>*_]*\*{0,2}(STATE|STATUS|Status|状态)\*{0,2}[ \t]*[:：]/.test(line)) {
      out.push(line.trim().slice(0, 120));
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(Deno.args, {
    boolean: ["json", "list", "help"],
    string: ["root"],
    collect: ["root"],
    alias: { h: "help" },
  });

  if (args.help || (args._.length === 0 && args.root.length === 0)) {
    console.log(
      "usage: deno run -A tools/state_lines.ts [--list] [--json] <root> [<root>...]",
    );
    Deno.exit(args.help ? 0 : 1);
  }

  const roots = [...args.root, ...args._.map(String)];
  const rows: Row[] = [];
  const seen = new Set<string>();
  const others: Array<{ rel: string; line: string }> = [];
  let mdFiles = 0;

  for (const root of roots) {
    for await (
      const e of walk(root, {
        includeDirs: false,
        skip: [/\/\.git\//, /\/node_modules\//, /\/\.wrangler\//, /\/dist\//],
      })
    ) {
      if (!e.isFile || !e.name.endsWith(".md")) continue;
      if (seen.has(e.path)) continue;
      seen.add(e.path);
      mdFiles++;
      const text = await Deno.readTextFile(e.path);
      const rel = relative(root, e.path);
      for (const o of otherStatusLines(text)) others.push({ rel: `${root}:${rel}`, line: o });
      rows.push(...classify(rel, text));
    }
  }

  const count = (v: Verdict) => rows.filter((r) => r.verdict === v).length;
  const filesWithState = new Set(rows.map((r) => r.rel)).size;

  if (args.json) {
    console.log(JSON.stringify(
      {
        roots,
        md_files: mdFiles,
        files_with_a_state_heading: filesWithState,
        state_headings: rows.length,
        agree: count("agree"),
        contradictions: count("CONTRADICTION"),
        no_folder_status: count("no-folder-status"),
        review: count("review"),
        no_status_word: count("no-status-word"),
        other_status_lines: others,
        rows,
      },
      null,
      2,
    ));
    Deno.exit(0);
  }

  console.log(`roots                  ${roots.join(" ")}`);
  console.log(`markdown files          ${mdFiles}`);
  console.log(`files with a STATE head ${filesWithState}`);
  console.log(`STATE headings          ${rows.length}   (a file may hold more than one)`);
  console.log(`  agree                 ${count("agree")}`);
  console.log(`  CONTRADICTION         ${count("CONTRADICTION")}`);
  console.log(`  no-folder-status      ${count("no-folder-status")}`);
  console.log(`  review (mixed words)  ${count("review")}`);
  console.log(`  no status word        ${count("no-status-word")}`);
  console.log(
    `non-heading status lines ${others.length}  (excluded by the definition; 0 can contradict a folder)`,
  );
  console.log("");

  const show = args.list
    ? rows.filter((r) => r.verdict === "CONTRADICTION" || r.verdict === "no-folder-status")
    : rows;

  if (args.list) {
    for (const r of show) {
      console.log(`${r.verdict}  ${r.rel}:${r.line}`);
      console.log(`    folder=${r.folder || "(none)"}  folder_family=${r.folderFamily ?? "-"}`);
      console.log(`    heading: ${r.heading}`);
      console.log(`    value: ${r.value}`);
      console.log(`    asserts: ${r.word ?? "(none)"} -> ${r.family ?? "-"}`);
    }
    Deno.exit(0);
  }

  const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
  console.log(pad("verdict", 17) + pad("folder", 10) + pad("asserts", 22) + "path");
  for (const r of show) {
    console.log(
      pad(r.verdict, 17) + pad(r.folder || "-", 10) +
        pad(`${r.word ?? "-"} (${r.family ?? "-"})`, 22) + `${r.rel}:${r.line}`,
    );
    console.log(`    ${r.heading}`);
    console.log(`    ${r.value}`);
  }
}

if (import.meta.main) await main();
