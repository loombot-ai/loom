// FRONT MATTER, READ ONCE — the one reader every caller in loom shares.
//
// It was not always one: `search`, `--doctor` and the library listing each scraped `key: value` lines
// themselves, and on the same bytes they had drifted apart. Measured 2026-10-09 on the probe files
// kept in the `hand-rolled-vs-the-real-thing` library entry:
//
//   description: "say \"hi\" now, and a colon: here"     <- valid YAML, with escapes
//     the listing reader and --doctor returned  say \"hi\" now, and a colon: here   (backslashes kept)
//     the board's reader, ruby's YAML and @std/yaml returned  say "hi" now, and a colon: here
//
//   description: ends with a quote: say "hi"            <- not YAML at all
//     --doctor ate the trailing quote and TRUNCATED the value — and that value fed its TF-IDF summary
//     `search` kept it. Two answers to one question and no test compared them, which is why it did not
//     go red; `tests/front_matter_read_test.ts` is that comparison now. Card t20261009-204752-d54d.
//
// WHAT IS LEFT OF OUR OWN CODE IS THE PART THAT IS NOT YAML: finding the block (a file whose FIRST line
// is `---`), and putting a parsed node back as the ONE LINE a listing has room for. Everything about
// quoting, escapes, colons-in-values and comments is `@std/yaml`.
//
// WHY `schema: "core"`: the default schema resolves `as_of: 2026-10-09` to a Date — as ruby's YAML
// does — and every caller here wants the TEXT of a one-line field. The core schema is YAML 1.2 with no
// timestamp type, so the date stays the string the doctor's `/^\d{4}-\d{2}-\d{2}$/` check needs, while
// `350` and `true` still resolve as the scalars they are and come back as their text below.

import { parse } from "@std/yaml";

/** The block's YAML text, or `undefined` when the file's first line is not `---`. */
const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;

/**
 * The front matter's fields, as STRINGS — or `undefined` for a file with no front matter at all,
 * which is how `search` tells a library entry from an ordinary markdown file.
 *
 * Every value is a string because a field is one line in a listing: a scalar becomes its text, and a
 * nested map or a list (which a listing cannot show) becomes the empty string.
 */
export function frontMatter(text: string): Record<string, string> | undefined {
  const doc = blockOf(text);
  if (doc === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc)) out[key] = oneLine(value);
  return out;
}

/**
 * ONE FIELD READ AS A LIST OF WORDS — `keywords:` today, and the one thing `frontMatter` cannot say: its
 * contract is "a field is one line in a listing", so a LIST comes back from it as the empty string.
 *
 * THREE SHAPES A WRITER MAY USE, ONE ANSWER (all three measured against @std/yaml, schema core):
 *
 *   keywords: [heartbeat, liveness, 心跳]     a YAML flow list
 *   keywords:                                 a YAML block list
 *     - heartbeat
 *     - liveness
 *   keywords: heartbeat, liveness, 心跳        a comma-separated string — ONE line, which is the form
 *                                             `deno fmt` leaves exactly as it was written
 *
 * A single word is a list of one, blanks are dropped, and the same word twice is one entry. A block that is
 * not YAML is read by the same salvage reader `frontMatter` falls back to, which keeps `[a, b]` as TEXT — so
 * the brackets are unwrapped and the commas split here, rather than the whole list becoming one word.
 */
export function frontMatterList(text: string, key: string): string[] {
  const doc = blockOf(text);
  if (doc === undefined) return [];
  const out: string[] = [];
  for (const word of wordsOf(doc[key])) if (!out.includes(word)) out.push(word);
  return out;
}

/** A list field's words: a YAML list element by element, a comma-separated string split, one word as itself. */
function wordsOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  if (value === null || value === undefined || typeof value === "object") return [];
  let s = String(value).trim();
  // An inline list that arrived as text — the salvage reader's `[a, b]`, or a value quoted around one.
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  const out: string[] = [];
  for (const raw of s.split(",")) {
    const word = raw.trim().replace(/^["']|["']$/g, "").trim();
    if (word) out.push(word);
  }
  return out;
}

/** The block's parsed fields, or `undefined` for a file with no front matter at all. */
function blockOf(text: string): Record<string, unknown> | undefined {
  const block = text.match(BLOCK)?.[1];
  if (block === undefined) return undefined;
  let doc: unknown;
  try {
    doc = parse(block, { schema: "core" });
  } catch {
    // NOT YAML. Every caller still has to answer: a listing is not a validator, and a library with one
    // hand-edited block in it must not take `search` or `--doctor` down with it.
    return lineFields(block);
  }
  // `---` and no fields, or a block holding one bare scalar: not a mapping, so it has no fields.
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return {};
  return doc as Record<string, unknown>;
}

/** One line: a string as written, a scalar as its text, and a nested map or list as nothing. */
function oneLine(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return "";
  return String(value);
}

/**
 * THE FALLBACK, AND IT IS A MIRROR ON PURPOSE.
 *
 * It reads a block that `@std/yaml` refuses the way the TASK BOARD's own reader reads it
 * (`loom/library/task-board/tasks.ts`, `parseFrontMatter` + `scalar`). The board cannot import this
 * module — it is a library entry, it runs on the six verbs and inside a page's rules, where nothing can
 * be imported — so the card's rule is that the readers give ONE answer for the same bytes, and on a
 * block that is not YAML the board's answer is this one. `tests/front_matter_read_test.ts` pins the
 * mirror, so the two cannot drift apart in silence, and that test is what says when this can go.
 */
function lineFields(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    if (line.trim() === "" || line.startsWith("  ")) continue; // blank, or a nested block's own line
    const at = line.indexOf(":");
    if (at < 0) continue; // the board THROWS here; a listing skips the line rather than fail
    const key = line.slice(0, at).trim();
    const rest = line.slice(at + 1).trim();
    if (rest === "" || rest === "[]" || rest === "{}") continue; // the board's empty shapes, not one line
    out[key] = scalarText(rest);
  }
  return out;
}

/** One scalar of a block that is not YAML: JSON when it is JSON, else the raw text, as the board reads it. */
function scalarText(token: string): string {
  if (token[0] === '"') {
    try {
      return String(JSON.parse(token));
    } catch {
      return token.slice(1, -1); // ill-formed quoting: the board drops the first and the last character
    }
  }
  if (token[0] === "'") return token.slice(1, -1);
  return token;
}
