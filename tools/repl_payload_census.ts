// A census of the text agents push THROUGH a JS literal, measured from the traces on disk.
//
// WHY THIS EXISTS. Card t20261019-002801-42b8 asked whether loom should grow `file_write` - a tool
// whose text argument is a tool argument and never a JS string literal. The quantity that decides it
// is: how often does this user generate a LONG TEXT THAT CONTAINS QUOTES and has to get it into a
// file? That number is in the traces, one JSON line per message, and this is the command that counts
// it instead of an impression of it.
//
// AND IT WAS BUILT, THEN DELETED. `file_write` shipped on 2026-10-19 and went the same day (card
// t20261019-151158-4da5), replaced by `repl_run`'s `literal` argument: the payload is a tool argument
// there too, and it needs no second tool. This census is unchanged by that - it reads history, and the
// numbers it reports for a window are the numbers that were argued from.
//
//     deno task census:repl-payloads
//     deno run -A tools/repl_payload_census.ts --since 2026-10-18 --until 2026-10-19
//     deno run -A tools/repl_payload_census.ts --sessions ~/.loom/sessions --json
//
// WHAT EACH NUMBER MEANS, so nobody has to guess what a number here is:
//   call           one tool call in an assistant message of a trace.jsonl, WHATEVER tool made it,
//                  deduped by tool_call_id. trace.jsonl is the CURRENT transcript and
//                  history-N.jsonl holds what compaction REMOVED, so the two together are the
//                  history and neither alone. Until 2026-10-19 this pass kept only
//                  `function.name === "repl_run"`, which is why every number here was a number
//                  about one instrument; it now groups BY TOOL, because three questions - which
//                  tool finds text, which tool carries text into a file, and how a `repl_sh` call
//                  fails - are questions about the instrument rather than about the payload.
//   literal bytes  every string and template literal in a `repl_run` call's `code`, summed. Found
//                  by a lexer that understands comments, regexes and nested templates - NOT by a
//                  regex, because the array-of-lines form (`["a","b"].join("\n")`) is the form the
//                  library RECOMMENDS and a longest-single-literal measure would score it zero.
//                  Only `repl_run` has literals: a `repl_sh` command's text is a quoted string or
//                  a HEREDOC BODY, and a `file_write` (deleted 2026-10-19) carried its whole `text`
//                  - so `longest` is each tool's OWN measure and the three are comparable in every
//                  way except that a heredoc body is not a literal.
//   quoted         at least one character of QUOTES appears inside those literals.
//   purpose        worker-message (`.stdin(`), file-write (`writeTextFile`, `edit(`, a
//                  `cat > ... <<` heredoc), else other. A call that is both counts as
//                  worker-message.
//   find           A. what the call's SHELL text was doing - `text:code`, `text:library-or-docs`,
//                  `text:stdout` (a grep reading a pipe), `fs:code`, `fs:library-or-docs` - with a
//                  find word counted only at a COMMAND POSITION, so prose cannot pollute it.
//   searchIn       A. what a `search(...)` call inside a `repl_run` body was aimed at.
//   file           B. the file verb the call IS, by the tool's own rule.
//   parse failure  a repl_run RESULT that says so in the harness's own words. `SyntaxError` alone
//                  over-counts 40x - measured 2026-10-09: 171 results matched the word and 169 of
//                  them merely QUOTED it (a library file being read, a prompt, an answer about the
//                  error). The two markers below are the ones that mean a payload died.
//   repl_sh failure  C. its argument never has to parse as JavaScript, so the rule above reports
//                  zero for it by CONSTRUCTION. What applies is the harness's own exit marker in
//                  the RESULT - see `shOutcome`.

import { parseArgs } from "@std/cli";
import { isHarness } from "../loom/provenance.ts";

/** The harness's own sentence in `syntaxReport` (loom/repl/js/syntax.ts), which is what an agent
 * gets when its `repl_run` body will not parse. It names the fault as the agent's and prints the
 * code with line numbers. Nothing else in a repl result says this. */
// THREE NAMES FOR ONE VERB IN THE TRACES, and all three are history: `repl_write` until 2026-10-19,
// `file_write` after that, and NOTHING after 2026-10-19 - the tool was DELETED that day (card
// t20261019-151158-4da5) and its work moved into `repl_run`'s `literal` argument plus
// `Deno.writeTextFile`. A count that read one name would show a drop that never happened, and a count
// over a window ENDING AT THE DELETION would show a drop that means the opposite of what it looks
// like: files are still written, only the instrument changed.
const WRITE_TOOLS = ["file_write", "repl_write"];

const HARNESS_PARSE_SENTENCE = "This is a parse error in the code YOU submitted";
/** The rule the library entry (`writing-payloads-in-repl-code`) says to use instead of the word
 * `SyntaxError`: the stack of a failure is what makes it OURS, and a JS error thrown inside the
 * eval'd body carries `js_repl.ts` in that stack. Counted here alongside the sentence above so the
 * two can be compared rather than trusted. */
const STACK_MARKER = "js_repl.ts";

/** ASCII quote, both kinds, plus the full-width and CJK ones this user actually types: the night
 * the card is about produced payloads holding the corner brackets and full-width parens, which is
 * the class of character a JS literal is NOT protected against. */
const QUOTES = new Set(Array.from("\"'`「」『』“”‘’（）"));

export interface Lit {
  start: number;
  end: number;
  /** The text the literal carries. For a string, the cooked-ish inner text; for a template, the
   * chunks around its holes; for a regex, its source between the slashes. */
  raw: string;
  kind: "string" | "template" | "regex";
}

/**
 * Every literal in a piece of JS, in order.
 *
 * It has to be a real scanner rather than a pattern: a payload is routinely a template literal
 * holding a heredoc holding prose, and a scanner that does not know about comments, escapes,
 * character classes and `${ }` nesting reports literal bytes for text that is not in a literal.
 * The one heuristic is where a `/` opens a regex (after an operator), which can only ever fail
 * towards NOT recognising a regex - a division seen as a regex start would swallow the rest of the
 * line - and a missed regex costs one pair of quotes mis-read as a string.
 */
export function literals(code: string): Lit[] {
  const out: Lit[] = [];
  const n = code.length;
  let i = 0;

  const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\r";
  function prevChar(j: number): string {
    let k = j - 1;
    while (k >= 0 && isSpace(code[k])) k--;
    return k >= 0 ? code[k] : "";
  }
  const REGEX_AFTER = "(,=:[!&|?{};+-*%~^<>";

  function readString(quote: string): void {
    const start = i;
    i++;
    while (i < n) {
      const c = code[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === quote) {
        i++;
        break;
      }
      if (c === "\n") break; // unterminated: a real parse error, and it ends here
      i++;
    }
    out.push({
      start,
      end: i,
      raw: code.slice(start + 1, Math.max(start + 1, i - 1)),
      kind: "string",
    });
  }

  function readTemplate(): void {
    const start = i;
    i++; // the opening backtick
    let text = "";
    while (i < n) {
      const c = code[i];
      if (c === "\\") {
        if (i + 1 < n) text += code[i + 1];
        i += 2;
        continue;
      }
      if (c === "`") {
        i++;
        break;
      }
      if (c === "$" && code[i + 1] === "{") {
        i += 2;
        scanToBrace();
        continue;
      }
      text += c;
      i++;
    }
    out.push({ start, end: i, raw: text, kind: "template" });
  }

  function readRegex(): void {
    const start = i;
    i++;
    let inClass = false;
    while (i < n) {
      const c = code[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) {
        i++;
        break;
      } else if (c === "\n") break;
      i++;
    }
    while (i < n && /[a-z]/i.test(code[i])) i++;
    out.push({ start, end: i, raw: code.slice(start, i), kind: "regex" });
  }

  /** One step of ordinary code. True when it consumed something (and recorded a literal). */
  function stepCode(): boolean {
    const c = code[i];
    if (c === "/" && code[i + 1] === "/") {
      while (i < n && code[i] !== "\n") i++;
      return true;
    }
    if (c === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < n && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i += 2;
      return true;
    }
    if (c === "/" && REGEX_AFTER.includes(prevChar(i))) {
      readRegex();
      return true;
    }
    if (c === '"' || c === "'") {
      readString(c);
      return true;
    }
    if (c === "`") {
      readTemplate();
      return true;
    }
    return false;
  }

  /** Inside a template's `${ }`: consume up to and including the brace that closes the hole. */
  function scanToBrace(): void {
    let depth = 0;
    while (i < n) {
      const c = code[i];
      if (c === "}") {
        i++;
        if (depth === 0) return;
        depth--;
        continue;
      }
      if (c === "{") {
        depth++;
        i++;
        continue;
      }
      if (!stepCode()) i++;
    }
  }

  while (i < n) if (!stepCode()) i++;
  return out;
}

/** The literal bytes of one call and whether any of that text carries a quote. Regexes are code,
 * not authored text, so they are not counted. */
export function payloadMeasure(code: string): { bytes: number; quoted: boolean; longest: number } {
  let bytes = 0;
  let longest = 0;
  let quoted = false;
  for (const lit of literals(code)) {
    if (lit.kind === "regex") continue;
    bytes += lit.raw.length;
    if (lit.raw.length > longest) longest = lit.raw.length;
    if (!quoted) {
      for (const ch of lit.raw) {
        if (QUOTES.has(ch)) {
          quoted = true;
          break;
        }
      }
    }
  }
  return { bytes, quoted, longest };
}

// ---------------------------------------------------------------------------
// GROUPING BY TOOL (2026-10-19). The census kept only calls whose
// `function.name === "repl_run"`, so every number it printed was a number about
// ONE instrument. Three of the questions this card asks need the tool name:
//
//   A  search versus a shell find. `search` is a VERB inside a repl, never a tool
//      call, so the count is: `repl_sh` calls whose `cmd` is a find, PLUS
//      `repl_run` bodies whose `sh("...")` argument is a find, against `repl_run`
//      bodies that call `search(`. The unit is a CALL's own argument and never a
//      message, so prose cannot pollute the count - and a find word only counts at
//      a COMMAND POSITION, so a brief that says "grep is nice" is not a find.
//   B  which tool carried the text into a file. `longest` is the measure, and it
//      means the tool's own longest stretch of AUTHORED TEXT: a JS literal for
//      `repl_run`; a quoted string or a HEREDOC BODY for `repl_sh` (a heredoc body
//      is NOT a literal - the one place the three tools have no common unit); and
//      the whole `text` argument for `file_write` (a name that is historical now: see
//      `WRITE_TOOLS` above).
//   C  a `repl_sh` failure. Its argument never has to parse as JavaScript, so the
//      parse-failure criterion above reports zero for it BY CONSTRUCTION. The rule
//      that applies is the one the harness writes into the RESULT text.
// ---------------------------------------------------------------------------

/** A path that is a LIBRARY entry, a document or a task card rather than code.
 *  One rule, used by both sides of question A, so the two sides are comparable. */
const NOT_CODE = /librar(y|ies)|\.loom|\.md\b|docs|tasks/i;

/** Where a find word can START A COMMAND: the beginning, or after a separator.
 *  Group 1 is that separator, which is how a `|` is told from a `&&`. */
const COMMAND_BOUNDARY = "(^|[\\n;|&(])\\s*";
const TEXT_FIND = new RegExp(COMMAND_BOUNDARY + "(grep|egrep|fgrep|rg|ag|ack|git\\s+grep)\\b");
const FS_FIND = new RegExp(COMMAND_BOUNDARY + "(find|fd|ls|du|mdfind|tree)\\b");

/** The code with every literal blanked out, for looking for CALL SITES: a
 *  `search(` or a `sh(` written inside a brief is text, not a call. */
export function blankLiterals(code: string): string {
  const chars = code.split("");
  for (const lit of literals(code)) {
    for (let i = lit.start; i < lit.end; i++) chars[i] = " ";
  }
  return chars.join("");
}

/** The first literal argument of every `sh( ... )` call in a repl_run body - the
 *  text actually handed to a shell. A `sh(` written inside a literal is skipped,
 *  and so is a call whose argument is a VARIABLE or an expression: that is
 *  unclassifiable, and it is left in neither bucket rather than guessed into one. */
export function shArguments(code: string): string[] {
  const lits = literals(code);
  const ordered = lits.slice().sort((a, b) => a.start - b.start);
  const out: string[] = [];
  for (const m of code.matchAll(/(^|[^.\w$])sh\s*\(/g)) {
    const at = m.index + (m[1] ? m[1].length : 0);
    if (lits.some((l) => l.start <= at && at < l.end)) continue;
    let p = m.index + m[0].length;
    while (p < code.length && " \t\n\r".includes(code[p])) p++;
    const lit = ordered.find((l) => l.start >= p);
    if (lit && lit.start === p) out.push(lit.raw);
  }
  return out;
}

/** Is the SUBJECT of a find code, or a library entry / document? No path-like
 *  argument at all means grep's own default, the cwd - which is the workdir. */
export function findSubject(cmd: string): "code" | "library-or-docs" {
  const toks = cmd.split(/\s+/)
    .map((t) => t.replace(/^['"`]+/, "").replace(/['"`]+$/, ""))
    .filter((t) => t !== "" && !t.startsWith("-"))
    .filter((t) =>
      t === "." || t === ".." || t.includes("/") ||
      /\.(ts|js|tsx|jsx|py|md|json|rs|go|sql|css|html|yml|yaml|toml)$/.test(t)
    );
  if (!toks.length) return "code";
  return toks.some((t) => NOT_CODE.test(t)) ? "library-or-docs" : "code";
}

/** What a shell text was DOING, or null. THREE answers, not two: a grep reading a
 *  PIPE is not finding text in a file at all - its subject is another command's
 *  output - and a filesystem find (find/fd/ls/du) is the edge a search rule must
 *  NOT swallow, so it is its own bucket. One shell text gets one answer: a command
 *  that both greps and finds counts as the grep. */
export function shellFind(cmd: string): string | null {
  const t = TEXT_FIND.exec(cmd);
  if (t) return t[1] === "|" ? "text:stdout" : "text:" + findSubject(cmd);
  if (FS_FIND.test(cmd)) return "fs:" + findSubject(cmd);
  return null;
}

/** A `search(...)` call in a repl_run body, and what it was aimed at: its own
 *  `in:` argument, or the workdir when it has none (the verb's default is the
 *  process cwd). The value is read as RAW TEXT after `in:`, so a bare
 *  `in: loom.libraries` is classified by the same rule as `in: "library"`. */
export function searchTarget(code: string): "code" | "library-or-docs" | null {
  const call = /(^|[^.\w$])search\s*\(/.exec(blankLiterals(code));
  if (!call) return null;
  const rest = code.slice(call.index + call[0].length, call.index + call[0].length + 800);
  const m = /\bin\s*:/.exec(rest);
  if (!m) return "code";
  const from = m.index + m[0].length;
  let i = from;
  while (i < rest.length && !",}\n".includes(rest[i])) i++;
  return NOT_CODE.test(rest.slice(from, i)) ? "library-or-docs" : "code";
}

/** Every region of a shell command that is AUTHORED TEXT rather than syntax: the
 *  inside of a quoted string, and the body of a heredoc. `repl_sh` writes a file
 *  with `cat > f <<'EOF'` and a body, and that body is NOT a JavaScript literal -
 *  which is exactly the property the tool was kept for. */
export function shellRegions(cmd: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '"' || c === "'") {
      const start = i++;
      while (i < cmd.length) {
        if (c === '"' && cmd[i] === "\\") {
          i += 2;
          continue;
        }
        if (cmd[i] === c) {
          i++;
          break;
        }
        i++;
      }
      out.push({ start, end: i });
      continue;
    }
    const h = /^<<-?\s*'?"?([A-Za-z_][A-Za-z0-9_]*)'?"?/.exec(cmd.slice(i));
    if (h && (i === 0 || !"<>-".includes(cmd[i - 1]))) {
      const delim = h[1];
      const nl = cmd.indexOf("\n", i + h[0].length);
      if (nl >= 0) {
        const body = nl + 1;
        let off = body;
        let end = cmd.length;
        for (const line of cmd.slice(body).split("\n")) {
          if (line.trim() === delim) {
            end = off;
            break;
          }
          off += line.length + 1;
        }
        out.push({ start: body, end });
        i = end;
        continue;
      }
      i += h[0].length;
      continue;
    }
    i++;
  }
  return out;
}

/** The longest single stretch of authored text in a shell command - i.e. the
 *  `longest` measure of question B for a `repl_sh` call. */
export function shellLongest(cmd: string): number {
  let best = 0;
  for (const r of shellRegions(cmd)) if (r.end - r.start > best) best = r.end - r.start;
  return best;
}

export function shellBytes(cmd: string): number {
  let n = 0;
  for (const r of shellRegions(cmd)) n += r.end - r.start;
  return n;
}

/** `> file` / `>> file`, with a target that looks like a PATH. `-> 200` in a curl
 *  check is not a redirect, and counting it as one put 269 phantom file writes into
 *  the first draft of this table - so the target's FIRST character is checked in code
 *  rather than in the pattern, where `200` keeps matching `\w`. */
const REDIRECT = /(^|[^<>&])>>?\s*([\w~$./][\w.~$/-]*)/;
/** True when the command redirects output into something that names a FILE: a
 *  letter, `_`, `/`, `~`, `$` or `.` to start the target. `-> 200` is not one. */
export function writesAFile(cmd: string): boolean {
  const m = REDIRECT.exec(cmd);
  return m !== null && /[A-Za-z_/~$.]/.test(m[2][0]);
}
const HEREDOC = /<<-?\s*'?"?[A-Za-z_][A-Za-z0-9_]*'?"?/;
const IN_PLACE_EDIT = /\bsed\b[^\n]*\s-i\b|\bperl\b[^\n]*-i\b/;

/** What a `repl_sh` call IS, by the same three answers `purpose` gives a
 *  `repl_run` body: it writes a file (a heredoc, or a redirect), it edits one in
 *  place (sed -i / perl -i), or it is neither. */
export function shellPurpose(cmd: string): "file-write" | "file-edit" | "other" {
  if (HEREDOC.test(cmd) || writesAFile(cmd)) return "file-write";
  if (IN_PLACE_EDIT.test(cmd)) return "file-edit";
  return "other";
}

/** The marker `repl_sh` (loom/worker/agent.ts) appends as the LAST line of the
 *  result it returns, and ONLY for a nonzero code - a command that succeeded is
 *  reported by the harness with no marker at all. A timed-out command gets its own
 *  marker instead. Anchoring at the END is what makes this the harness's marker
 *  rather than the words appearing in a command's own output. */
const EXIT_MARKER = /(?:^|\n)\[exit (-?\d+)\]\s*$/;
const KILL_MARKER = /(?:^|\n)\[killed after ([0-9.]+)s\]\s*$/;

/** A `repl_sh` call's OUTCOME, read out of its result text. `ok` also covers a
 *  result with no marker, which is what a command that exited 0 looks like. */
export function shOutcome(
  text: string,
): "ok" | "failed" | "timed-out" | "refused" | "loom-error" {
  const t = text.replace(/\s+$/, "");
  if (KILL_MARKER.test(t)) return "timed-out";
  const m = EXIT_MARKER.exec(t);
  if (m) return Number(m[1]) === 0 ? "ok" : "failed";
  if (t.startsWith("[loom] repl_sh:")) return "refused"; // bad arguments: no command ran
  if (t.startsWith("[loom]")) return "loom-error"; // e.g. no repl by that name
  return "ok";
}

/** True when a result text ends in a NONZERO exit marker. Used for the
 *  `[loom] repl:<name> ...` messages, which carry no tool name and no
 *  tool_call_id and so cannot be attributed to a tool at all. */
export function hasNonzeroExit(text: string): boolean {
  const m = EXIT_MARKER.exec(text.replace(/\s+$/, ""));
  return m !== null && Number(m[1]) !== 0;
}

/** ONE call, from its tool name and its parsed arguments. This is where the tool
 *  grouping lives: the original measure (literal bytes through a JS literal) is
 *  only meaningful for `repl_run`, and each other tool gets the measure that
 *  matches what it actually carries. A call of a tool that carries no text at all
 *  (`wait`, `repl_list`, `repl_stop`) still gets a record, so the by-tool table
 *  counts it. */
export function describeCall(tool: string, args: Record<string, unknown>, at: number): Call {
  const base: Call = {
    id: "",
    tool,
    at,
    bytes: 0,
    quoted: false,
    longest: 0,
    purpose: "other",
    find: null,
    finds: 0,
    searchIn: null,
    file: null,
    shellTexts: 0,
    head: "",
  };
  if (tool === "repl_run") {
    const code = typeof args.code === "string" ? args.code : "";
    const m = payloadMeasure(code);
    const p = purpose(code);
    const cmds = shArguments(code);
    let find: string | null = null;
    let finds = 0;
    for (const cmd of cmds) {
      const f = shellFind(cmd);
      if (f !== null) {
        finds++;
        if (find === null) find = f;
      }
    }
    return {
      ...base,
      bytes: m.bytes,
      quoted: m.quoted,
      longest: m.longest,
      purpose: p,
      find,
      finds,
      searchIn: searchTarget(code),
      file: p === "file-write" || p === "file-edit" ? p : null,
      shellTexts: cmds.length,
      head: code.slice(0, 400),
    };
  }
  if (tool === "repl_sh") {
    const cmd = typeof args.cmd === "string" ? args.cmd : "";
    const p = shellPurpose(cmd);
    return {
      ...base,
      bytes: shellBytes(cmd),
      longest: shellLongest(cmd),
      purpose: p,
      find: shellFind(cmd),
      finds: shellFind(cmd) === null ? 0 : 1,
      file: p === "other" ? null : p,
      shellTexts: cmd ? 1 : 0,
      head: cmd.slice(0, 400),
    };
  }
  if (WRITE_TOOLS.includes(tool)) {
    const text = typeof args.text === "string" ? args.text : "";
    return {
      ...base,
      bytes: text.length,
      longest: text.length,
      purpose: "file-write",
      file: "file-write",
      head: text.slice(0, 400),
    };
  }
  return base;
}

/** What the call was FOR. Precedence: a message to a worker first - the card's night was eight
 * sub-agent briefs - then a file write, then everything else (a command, a read, a check). */
export function purpose(code: string): "worker-message" | "file-edit" | "file-write" | "other" {
  if (/\.stdin\s*\(/.test(code)) return "worker-message";
  // EDIT AND WRITE ARE DIFFERENT WORK, and they were one bucket: `edit(` sat inside the
  // file-write regex, so the one ratio nobody had was the one the repl_edit question needed.
  if (/(^|[^.\w])edit\s*\(/.test(code)) return "file-edit";
  if (
    /writeTextFile|Deno\.writeFile|cat\s*>\s|<<-?\s*'?[A-Z_][A-Z0-9_]*'?/m.test(
      code,
    )
  ) return "file-write";
  return "other";
}

export interface Call {
  id: string;
  at: number;
  /** WHICH TOOL made the call. The census read only `repl_run` until 2026-10-19,
   *  which is why every number it printed was a number about one instrument. */
  tool: string;
  bytes: number;
  quoted: boolean;
  /** The tool's OWN longest stretch of authored text - a JS literal for `repl_run`,
   *  a quoted string or a heredoc body for `repl_sh`, the whole `text` for
   *  `file_write` (deleted 2026-10-19; the name survives for the traces). See
   *  `describeCall`. */
  longest: number;
  purpose: string;
  /** A: what this call's SHELL text was doing - `text:code`,
   *  `text:library-or-docs`, `text:stdout` (a grep reading a pipe), `fs:code`,
   *  `fs:library-or-docs` - or null when it had no shell text or none that finds. */
  find: string | null;
  /** How many of this call's own shell texts found something. A call is ONE unit in
   *  the ratio, so a `repl_run` body with three greps counts once there - and `finds`
   *  is how the same corpus reads counted per TEXT instead. */
  finds: number;
  /** A: what a `search(...)` in a repl_run body was aimed at, or null if the body
   *  never called it. */
  searchIn: "code" | "library-or-docs" | null;
  /** B: the file verb this call IS - `file-write` / `file-edit` - or null. */
  file: string | null;
  /** How many shell texts the call carried (a repl_sh call has 0 or 1; a repl_run
   *  body has one per `sh("...")` call site with a literal argument). */
  shellTexts: number;
  /** The first 400 characters of the call's own text (`code`, `cmd` or `text`). */
  head: string;
}

export interface Failure {
  id: string;
  at: number;
  /** The harness's own first line, e.g. `Unexpected identifier` - evidence, not a count. */
  sentence: string;
  /** The trace file and line the record was read from, for the rare case a count looks wrong. */
  where: string;
  /** The literal measure of the body that died, read back out of the report itself - which is how a
   * failure is tied to the text it was carrying rather than to a hunch about it. Null when the
   * report held no numbered body to read. */
  payload: { bytes: number; longest: number; quoted: boolean } | null;
}

/**
 * A parse failure, or null - and the criterion is the whole point of this function.
 *
 * `syntaxReport` (loom/repl/js/syntax.ts) returns `"SyntaxError: " + message` followed by a line
 * beginning `[loom] This is a parse error in the code YOU submitted`. So the exact test is that PAIR:
 * the sentence, with a SyntaxError line immediately above it. The library entry on this trap says to
 * count by `SyntaxError` + `js_repl.ts`, and on today's corpus that rule matches 58 messages that are
 * the library entry ITSELF being read - it quotes both words. `SyntaxError` alone is worse: reading
 * `syntax.ts` matches it. This pair is what the harness actually emits and almost nothing else does.
 */
export function parseFailure(text: string): { sentence: string; code: string } | null {
  let from = 0;
  for (;;) {
    const idx = text.indexOf(HARNESS_PARSE_SENTENCE, from);
    if (idx < 0) return null;
    // `syntaxReport` returns "SyntaxError: ..." + "\n[loom] This is a parse error...", and the
    // message carrying it is itself prefixed "[loom] repl:<name> " - so between the two lines there
    // is a bare "[loom] ". Dropping it is what makes the pair findable.
    const before = text.slice(0, idx).replace(/\[loom\]\s*$/, "");
    const above = before.split("\n").filter((l) => l.trim() !== "").pop() ?? "";
    const hit = /(^|\[loom\] repl:\S+ )SyntaxError: (.*)$/.exec(above);
    if (hit) return { sentence: hit[2].slice(0, 140), code: codeFromReport(text, idx) };
    from = idx + 1;
  }
}

/**
 * The body that died, read back OUT of the report.
 *
 * `syntaxReport` prints the submitted code with line numbers precisely so it can be fixed, and that
 * makes every failure in the corpus carry its own payload: the measure of the text it was carrying
 * needs no second pass and no correlation by timestamp. Rows are `N | line`, ended by the
 * `... k more lines` marker, by the hint, or by anything that is not a numbered row.
 */
function codeFromReport(text: string, at: number): string {
  const rows = /^\s*(\d+) \| ?(.*)$/;
  const code: string[] = [];
  let started = false;
  for (const l of text.slice(at).split("\n").slice(1)) {
    const m = rows.exec(l);
    if (!m) {
      if (started) break;
      continue;
    }
    started = true;
    code.push(m[2]);
  }
  return code.join("\n");
}

/** A trace line at a time, so an 800 MB corpus never has to be in memory at once. */
async function* traceLines(path: string): AsyncGenerator<string> {
  const file = await Deno.open(path, { read: true });
  let parts: string[] = [];
  try {
    // A trace kept gzipped (`loom/run_gzip.ts`) streams through the platform's own gunzip first.
    const raw = path.endsWith(".gz")
      ? file.readable.pipeThrough(new DecompressionStream("gzip"))
      : file.readable;
    for await (const chunk of raw.pipeThrough(new TextDecoderStream())) {
      let start = 0;
      for (;;) {
        const idx = chunk.indexOf("\n", start);
        if (idx < 0) break;
        parts.push(chunk.slice(start, idx));
        yield parts.length === 1 ? parts[0] : parts.join("");
        parts = [];
        start = idx + 1;
      }
      if (start < chunk.length) parts.push(chunk.slice(start));
    }
    if (parts.length) yield parts.join("");
  } finally {
    try {
      file.close();
    } catch { /* the stream already closed it */ }
  }
}

/** A recursive walk that TOLERATES a directory it cannot read. This corpus really does hold one (a
 * test fixture left chmod 000 in a run's tmp), and std/fs's `walk` throws on it instead of skipping
 * it - the whole census died on one unlistable directory. `prune` stops the descent but still yields
 * the directory itself, which is how a `sessions` root is found WITHOUT walking into it. */
export interface Entry {
  path: string;
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}
async function* walkFiles(
  root: string,
  maxDepth: number,
  prune: (path: string) => boolean = () => false,
): AsyncGenerator<Entry> {
  async function* rec(dir: string, depth: number): AsyncGenerator<Entry> {
    if (depth > maxDepth) return;
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return; // unreadable, or gone between the walk and the read
    }
    for (const e of entries) {
      const p = dir + "/" + e.name;
      if (e.isDirectory) {
        yield { path: p, name: e.name, isFile: false, isDirectory: true };
        if (!prune(p)) yield* rec(p, depth + 1);
      } else {
        yield { path: p, name: e.name, isFile: true, isDirectory: false };
      }
    }
  }
  yield* rec(root.replace(/\/$/, ""), 0);
}

const NOT_A_SESSION_TREE =
  /\/(Library|node_modules|\.git|\.deno|\.npm|\.cargo|\.cache|Applications|Music|Pictures|Movies)\//;

/** Every `sessions` directory under a root: one per workdir, which is why one loom machine has
 * several, and a census that read only the current one would see a fraction of the history. */
export async function findSessionsRoots(root: string, maxDepth = 6): Promise<string[]> {
  const out: string[] = [];
  for await (
    const e of walkFiles(
      root,
      maxDepth,
      (p) => NOT_A_SESSION_TREE.test(p + "/") || p.endsWith("/.loom/sessions"),
    )
  ) {
    if (e.isDirectory && e.name === "sessions" && e.path.endsWith("/.loom/sessions")) {
      out.push(e.path);
    }
  }
  return out.sort();
}

/** A trace file, or a compacted one. `tmp/` is PRUNED: a run's tmp holds its own test scratch,
 * including synthetic rollouts of loom itself, some of them planted by tests - and text a test
 * planted is not text this user wrote. Measured on the Workspace root: 14557 files with tmp in,
 * and the real conversations alone without it. */
export async function* traceFiles(sessions: string): AsyncGenerator<string> {
  for await (const e of walkFiles(sessions, 8, (p) => p.endsWith("/tmp"))) {
    if (/\/trace\/[^/]*\.jsonl(\.gz)?$/.test(e.path) && e.isFile) {
      yield e.path;
    }
  }
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let s = "";
  for (const b of content) {
    if (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string") {
      s += (b as { text: string }).text;
    }
  }
  return s;
}

export interface Scan {
  files: number;
  bytes: number;
  lines: number;
  /** Every call, whatever tool made it, deduped by tool_call_id. */
  calls: Map<string, Call>;
  failures: Map<string, Failure>;
  /** C: `repl_sh` call id -> its outcome (`ok` / `failed` / `timed-out` /
   *  `refused` / `loom-error`), read out of the result text by `shOutcome`. */
  shOutcomes: Map<string, string>;
  /** C: results that end in a NONZERO exit marker and name NO tool - the
   *  `[loom] repl:<name> ...` messages that a call which outran its wait arrives
   *  as. Counted here because they cannot be attributed to a tool, and therefore
   *  cannot be counted anywhere else. */
  looseExitMarkers: number;
  /** The same pass counted the WRONG ways, so the over-count is a number here rather than a warning
   *  in a comment: any message holding the word, and the library's `SyntaxError` + `js_repl.ts` rule. */
  naive: Set<string>;
  stack: Set<string>;
  /** Calls whose arguments would not parse at all - a fact about the corpus, not about payloads. */
  unreadableArguments: number;
}

export async function scan(files: string[]): Promise<Scan> {
  const calls = new Map<string, Call>();
  const failures = new Map<string, Failure>();
  const naive = new Set<string>();
  const stack = new Set<string>();
  const shOutcomes = new Map<string, string>();
  let looseExitMarkers = 0;
  let lines = 0;
  let bytes = 0;
  let unreadableArguments = 0;
  for (const path of files) {
    try {
      bytes += (await Deno.stat(path)).size;
    } catch { /* gone between the walk and the read */ }
    let at = 0;
    let lineNo = 0; // per FILE, so `where` names a line `sed -n 'Np'` can actually print
    for await (const line of traceLines(path)) {
      lines++;
      lineNo++;
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (typeof msg.at === "number") at = msg.at;
      const role = msg.role;
      const calls_ = msg.tool_calls;
      if (role === "assistant" && Array.isArray(calls_)) {
        for (const raw of calls_) {
          if (!raw || typeof raw !== "object") continue;
          const tc = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
          const tool = typeof tc.function?.name === "string" ? tc.function.name : "";
          if (!tool) continue;
          const id = typeof tc.id === "string" ? tc.id : "";
          if (id && calls.has(id)) continue; // the same call in trace.jsonl and a compacted file
          let args: Record<string, unknown>;
          try {
            const parsed: unknown = JSON.parse(String(tc.function?.arguments ?? ""));
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
            args = parsed as Record<string, unknown>;
          } catch {
            unreadableArguments++;
            continue;
          }
          // A `repl_run` call with no `code` at all is not a body and is skipped, as
          // it always was; every OTHER tool still gets a record, so the by-tool table
          // and reader C count the call that was refused for a missing argument.
          if (tool === "repl_run" && typeof args.code !== "string") continue;
          const call = describeCall(tool, args, at);
          call.id = id;
          calls.set(id || "noid:" + path + ":" + lines, call);
        }
      }
      // A result arrives one of TWO ways: in the tool result when the exec finished
      // inside the wait, and as a `[loom] repl:<name> ...` message of its own when it
      // outran it. On 2026-10-18 all eight parse failures came the second way, so a
      // counter that read only tool results would say zero. A TOOL RESULT names its
      // tool (`msg.name`) and its call (`tool_call_id`); the message names NEITHER -
      // which is why a `repl_sh` failure that arrived that way cannot be attributed to
      // `repl_sh` at all, and is counted in `looseExitMarkers` instead.
      const namesTool = msg.name === "repl_run" || msg.name === "repl_sh";
      const isReplResult = msg.name === "repl_run" || (role === "user" && isHarness(msg));
      const text = namesTool || isReplResult ? blocksText(msg.content) : "";
      if (msg.name === "repl_sh") {
        // Reader C, and it is keyed by `tool_call_id` for the same reason the calls
        // are: one failed command is re-read in every copy of the transcript.
        const tid = typeof msg.tool_call_id === "string" ? msg.tool_call_id : "";
        if (tid && !shOutcomes.has(tid)) shOutcomes.set(tid, shOutcome(text));
      }
      if (role === "user" && isHarness(msg) && hasNonzeroExit(text)) looseExitMarkers++;
      if (isReplResult) {
        if (text.includes("SyntaxError")) {
          const id = (typeof msg.tool_call_id === "string" && msg.tool_call_id) ||
            path + ":" + lines;
          naive.add(id);
          if (text.includes(STACK_MARKER)) stack.add(id);
          const found = text.includes(HARNESS_PARSE_SENTENCE) ? parseFailure(text) : null;
          // ONE FAILURE, ONE RECORD. The same message is re-read wherever the transcript was copied
          // - the agent's own trace, the compaction agent's copy of it, a history-N file - and a
          // copy keeps its `at` and its text. Keying on those two is what stops one failure being
          // counted once per trace that happens to mention it.
          if (found !== null) {
            const key = at + "|" + found.sentence;
            if (!failures.has(key)) {
              const p = found.code ? payloadMeasure(found.code) : null;
              failures.set(key, {
                id,
                at,
                sentence: found.sentence,
                where: path + ":" + lineNo,
                payload: p && { bytes: p.bytes, longest: p.longest, quoted: p.quoted },
              });
            }
          }
        }
      }
    }
  }
  return {
    files: files.length,
    bytes,
    lines,
    calls,
    failures,
    shOutcomes,
    looseExitMarkers,
    naive,
    stack,
    unreadableArguments,
  };
}

const bytes = (n: number) =>
  n >= 1e9
    ? (n / 1e9).toFixed(2) + " GB"
    : n >= 1e6
    ? (n / 1e6).toFixed(1) + " MB"
    : n >= 1e3
    ? (n / 1e3).toFixed(0) + " kB"
    : n + " B";
const day = (at: number) => {
  const d = new Date(at);
  const p = (x: number) => String(x).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
};

const THRESHOLDS = [200, 500, 2000];

// The two measures, declared ONCE. The union is DERIVED from the list rather than written beside it,
// which is what `deno task audit:lists` exists to force: a hand-written `"total" | "longest"` next to an
// `["total", "longest"]` is two copies of one fact, and the second one goes stale.
const MEASURES = ["total", "longest"] as const;
type Measure = (typeof MEASURES)[number];

function parseWhen(s: string | undefined, end: boolean): number | undefined {
  if (!s) return undefined;
  const t = Date.parse(s.length === 10 ? s + "T00:00:00" : s);
  if (Number.isNaN(t)) throw new Error("bad date: " + s);
  // ONLY A BARE DATE MEANS THE WHOLE DAY, and the SAME test that decided the shape two lines up decides this one. Adding the day to a full TIMESTAMP moves the boundary 24 hours later: measured, `--until 2026-10-19T01:37:39Z` reached the 20th and swallowed the session the measurement was running in, and three runs over one window produced three corpora.
  return end && s.length === 10 ? t + 86_400_000 : t;
}

async function main(): Promise<void> {
  const argv = parseArgs(Deno.args, {
    string: ["since", "until", "home", "samples"],
    boolean: ["json"],
    collect: ["sessions"],
    default: { home: Deno.env.get("HOME") ?? "", samples: "0" },
  });
  const since = parseWhen(argv.since, false) ?? -Infinity;
  const until = parseWhen(argv.until, true) ?? Infinity;

  const given = argv.sessions ?? [];
  const roots: string[] = given.length ? given.map(String) : await findSessionsRoots(argv.home);
  const files: string[] = [];
  for (const r of roots) for await (const f of traceFiles(r)) files.push(f);

  const scan_ = await scan(files);
  const inWindow = [...scan_.calls.values()].filter((c) => c.at >= since && c.at < until);
  // The literal-bytes tables below measure a JS LITERAL, which only `repl_run` has,
  // so they stay about `repl_run` and say so; the by-tool sections add the rest.
  const runs = inWindow.filter((c) => c.tool === "repl_run");
  const shaped = inWindow.filter((c) => c.purpose !== "other");
  const days = new Set(inWindow.map((c) => day(c.at)));
  const perDay = (n: number) => days.size ? (n / days.size).toFixed(1) : "-";

  // Two measures of the same text, because a payload has two shapes: prose written straight into a
  // heredoc is ONE long literal, while the array-of-lines form the library recommends is MANY short
  // ones. `longest` finds the first, `total` finds both, and neither is enough on its own.
  const rows = (kind: Measure) =>
    THRESHOLDS.map((n) => {
      const size = (c: Call) => kind === "total" ? c.bytes : c.longest;
      const at = runs.filter((c) => size(c) >= n);
      const deciding = shaped.filter((c) => c.quoted && size(c) >= n);
      return {
        at: n,
        calls: at.length,
        quoted: at.filter((c) => c.quoted).length,
        deciding: deciding.length,
        workerMessage: deciding.filter((c) => c.purpose === "worker-message").length,
        fileWrite: deciding.filter((c) => c.purpose === "file-write").length,
        fileEdit: deciding.filter((c) => c.purpose === "file-edit").length,
        perDay: perDay(deciding.length),
      };
    });

  const byDay = new Map<string, { calls: number; deciding: number }>();
  for (const c of runs) {
    const d = day(c.at);
    const e = byDay.get(d) ?? { calls: 0, deciding: 0 };
    e.calls++;
    if (c.purpose !== "other" && c.quoted && c.bytes >= 2000) e.deciding++;
    byDay.set(d, e);
  }

  const failed = [...scan_.failures.values()].filter((f) => f.at >= since && f.at < until).sort((
    a,
    b,
  ) => a.at - b.at);

  // ---------------------------------------------------------------------------
  // BY TOOL, and the three readers that need the tool name. Everything below is
  // computed from the SAME pass, grouped differently.
  // ---------------------------------------------------------------------------
  const byTool = new Map<
    string,
    { calls: number; fileWrite: number; fileEdit: number; other: number }
  >();
  for (const c of inWindow) {
    const e = byTool.get(c.tool) ?? { calls: 0, fileWrite: 0, fileEdit: 0, other: 0 };
    e.calls++;
    if (c.file === "file-write") e.fileWrite++;
    else if (c.file === "file-edit") e.fileEdit++;
    else e.other++;
    byTool.set(c.tool, e);
  }
  const TOOL_ORDER = [
    "repl_run",
    "repl_sh",
    "file_write",
    "repl_write",
    "wait",
    "repl_list",
    "repl_stop",
  ];
  const tools = [...byTool.keys()].sort((a, b) => {
    const ia = TOOL_ORDER.indexOf(a);
    const ib = TOOL_ORDER.indexOf(b);
    return (ia < 0 ? TOOL_ORDER.length : ia) - (ib < 0 ? TOOL_ORDER.length : ib) ||
      a.localeCompare(b);
  });

  // A - what the calls that LOOK were aimed at.
  let shellCalls = 0;
  let shellTexts = 0;
  let shellFinds = 0;
  const finds = new Map<string, number>();
  const searchIn = new Map<string, number>();
  for (const c of inWindow) {
    if (c.shellTexts > 0) shellCalls++;
    shellTexts += c.shellTexts;
    shellFinds += c.finds;
    if (c.find) finds.set(c.find, (finds.get(c.find) ?? 0) + 1);
    if (c.searchIn) searchIn.set(c.searchIn, (searchIn.get(c.searchIn) ?? 0) + 1);
  }
  const findOf = (k: string) => finds.get(k) ?? 0;
  const findUnder = (prefix: string) =>
    [...finds.entries()].filter(([k]) => k.startsWith(prefix)).reduce((n, [, v]) => n + v, 0);
  const findsText = findUnder("text:");
  const findsFs = findUnder("fs:");
  const findsGrepCode = findOf("text:code");
  const findsGrepLib = findOf("text:library-or-docs");
  const findsGrepStdout = findOf("text:stdout");
  const searchCode = searchIn.get("code") ?? 0;
  const searchLib = searchIn.get("library-or-docs") ?? 0;
  const searchCalls = searchCode + searchLib;
  const sharpPct = findsGrepCode + searchCode > 0
    ? (100 * findsGrepCode / (findsGrepCode + searchCode)).toFixed(1) + "%"
    : "-";
  const ratioTo = searchCalls > 0 ? (findsText / searchCalls).toFixed(1) : "-";

  // B - the file verbs, by the tool that carried the text. `longest` and not
  // `total`, for the reason the tables above already say: the total is inflated by
  // patch scripts carrying ten short anchors.
  const fileRow = (list: Call[], tool: string): number[] => {
    const mine = list.filter((c) => c.tool === tool && c.file !== null);
    return [
      ...THRESHOLDS.map((n) => mine.filter((c) => c.longest >= n).length),
      mine.filter((c) => c.file === "file-write").length,
      mine.filter((c) => c.file === "file-edit").length,
    ];
  };
  const outsideWindow = [...scan_.calls.values()].filter((c) => c.at < since || c.at >= until);
  const everyTool = [...new Set([...inWindow, ...outsideWindow].map((c) => c.tool))];
  const fileToolsWithCalls = TOOL_ORDER.concat(
    everyTool.filter((t) => !TOOL_ORDER.includes(t)),
  ).filter((t) => {
    const inside = inWindow.some((c) => c.tool === t && c.file !== null);
    const outside = outsideWindow.some((c) => c.tool === t && c.file !== null);
    return inside || outside;
  });

  // C - repl_sh outcomes, by the harness's own rule.
  const outcomes = new Map<string, number>();
  for (const c of inWindow) {
    if (c.tool !== "repl_sh") continue;
    const o = scan_.shOutcomes.get(c.id) ?? "no-result";
    outcomes.set(o, (outcomes.get(o) ?? 0) + 1);
  }
  const outcomeOf = (k: string) => outcomes.get(k) ?? 0;
  const shTotal = [...outcomes.values()].reduce((n, v) => n + v, 0);
  const shFailedPct = shTotal > 0 ? (100 * outcomeOf("failed") / shTotal).toFixed(1) + "%" : "-";

  if (argv.json) {
    console.log(
      JSON.stringify(
        {
          sessionsRoots: roots.length,
          traceFiles: scan_.files,
          traceBytes: scan_.bytes,
          lines: scan_.lines,
          replCallsInWindow: inWindow.length,
          unreadableArguments: scan_.unreadableArguments,
          byTotalLiteralBytes: rows("total"),
          byLongestLiteral: rows("longest"),
          parseFailures: {
            criterion: failed.length,
            anySyntaxErrorWord: scan_.naive.size,
            syntaxErrorWithJsReplTs: scan_.stack.size,
            each: failed,
          },
          byDay: Object.fromEntries([...byDay.entries()].sort()),
          byTool: Object.fromEntries(tools.map((t) => [t, byTool.get(t)])),
          findSearch: {
            shellCalls,
            shellTexts,
            shellTextsThatFound: shellFinds,
            finds: Object.fromEntries([...finds.entries()].sort()),
            searchIn: Object.fromEntries([...searchIn.entries()].sort()),
            shellFindsInCode: findsGrepCode,
            searchInCode: searchCode,
            sharpPercent: sharpPct,
          },
          fileVerbsByTool: Object.fromEntries(
            fileToolsWithCalls.map((t) => [
              t,
              { inside: fileRow(inWindow, t), outside: fileRow(outsideWindow, t) },
            ]),
          ),
          shFailures: {
            calls: shTotal,
            outcomes: Object.fromEntries([...outcomes.entries()].sort()),
            looseExitMarkers: scan_.looseExitMarkers,
          },
        },
        null,
        2,
      ),
    );
    return;
  }

  const out: string[] = [];
  out.push(
    "repl payload census - the text agents push through a JS literal, from the traces on disk",
  );
  out.push("");
  out.push("  sessions roots  " + roots.length);
  out.push(
    "  trace files     " + scan_.files + " (" + bytes(scan_.bytes) +
      "); a run's tmp/ (test scratch) is excluded",
  );
  out.push("  lines read      " + scan_.lines);
  out.push(
    "  tool calls      " + scan_.calls.size + " in the corpus, " + inWindow.length +
      " in the window",
  );
  out.push(
    "  window          " + (since === -Infinity ? "everything" : day(since)) + " .. " +
      (until === Infinity ? "now" : day(until - 1)) + "  (" + days.size + " day(s) with a call)",
  );
  out.push("");
  out.push("  CALLS BY THE TEXT THEY CARRY");
  out.push(
    "    literal text = every string and template literal in the call's `code`, found by a real",
  );
  out.push(
    "    lexer (comments, regexes and nested templates understood). A regex is code, not text.",
  );
  out.push(
    "    DECIDING = the call is a worker message or a file write AND that text carries a quote.",
  );
  for (const kind of MEASURES) {
    out.push("");
    out.push(
      "    " +
        (kind === "total"
          ? "TOTAL literal bytes in the call"
          : "LONGEST single literal in the call (one blob)"),
    );
    out.push(
      "      bytes    calls   quoted   DECIDING  worker-msg  file-edit  file-write   per day",
    );
    for (const r of rows(kind)) {
      out.push(
        "      >=" + String(r.at).padEnd(5) + String(r.calls).padStart(7) + "   " +
          String(r.quoted).padStart(6) + "   " + String(r.deciding).padStart(6) + "   " +
          String(r.workerMessage).padStart(8) + "   " + String(r.fileEdit).padStart(9) + "   " +
          String(r.fileWrite).padStart(9) + "   " +
          r.perDay.padStart(7),
      );
    }
  }
  out.push("");
  out.push(
    "  PARSE FAILURES - a repl_run body that never ran. THE CRITERION, spelled out because the",
  );
  out.push("  obvious one over-counts: the message holds the harness's own sentence");
  out.push("      " + JSON.stringify(HARNESS_PARSE_SENTENCE));
  out.push(
    "  AND the line immediately above that sentence begins `SyntaxError: ` (optionally prefixed with",
  );
  out.push(
    "  `[loom] repl:<name> ` - a repl_run that outran its wait reports as a message of its own, and on",
  );
  out.push(
    "  2026-10-18 all eight arrived that way). That pair is exactly what loom/repl/js/syntax.ts",
  );
  out.push(
    "  returns. Reading that file, or the library entry about this trap, puts the sentence in a",
  );
  out.push("  message WITHOUT the SyntaxError line above it, and is not counted.");
  out.push("    counted this way                   " + failed.length);
  out.push("    any result holding `SyntaxError`    " + scan_.naive.size + "   <- the word alone");
  out.push(
    "    `SyntaxError` AND `js_repl.ts`      " + scan_.stack.size +
      "   <- the library's rule; the library",
  );
  out.push(
    "                                         entry on this trap quotes BOTH words, so reading it matches",
  );
  const longestOf = (f: Failure) => f.payload?.longest ?? 0;
  const held = failed.filter((f) => f.payload !== null);
  out.push(
    "    the body that died, read back out of each report (" + held.length + " of " +
      failed.length +
      " reports carried a numbered body):",
  );
  out.push(
    "      a quote inside that body                    " +
      held.filter((f) => f.payload?.quoted).length,
  );
  out.push(
    "      one literal of 200 characters or more       " +
      held.filter((f) => longestOf(f) >= 200).length,
  );
  out.push(
    "      one literal of 500 characters or more       " +
      held.filter((f) => longestOf(f) >= 500).length,
  );
  for (const f of failed) {
    out.push(
      "      " + day(f.at) + "  SyntaxError: " + f.sentence +
        (f.payload
          ? "   [literal bytes " + f.payload.bytes + ", longest " + f.payload.longest + "]"
          : "   [no numbered body in the report]"),
    );
  }
  out.push("");
  out.push("  BY DAY  (calls / DECIDING at total literal bytes >= 2000)");
  for (const [d, e] of [...byDay.entries()].sort()) {
    out.push("    " + d + "  " + String(e.calls).padStart(5) + " / " + e.deciding);
  }
  out.push("");
  out.push("  CALLS BY TOOL - the grouping the census did not have, so every number it");
  out.push("  printed before 2026-10-19 was a number about ONE instrument. Deduped by");
  out.push("  tool_call_id across every tool in the trace, not just the one it read.");
  out.push("    tool              calls   file-write   file-edit      other");
  for (const t of tools) {
    const e = byTool.get(t) ?? { calls: 0, fileWrite: 0, fileEdit: 0, other: 0 };
    out.push(
      "    " + t.padEnd(16) + String(e.calls).padStart(6) + "   " +
        String(e.fileWrite).padStart(10) + "   " + String(e.fileEdit).padStart(9) + "   " +
        String(e.other).padStart(8),
    );
  }
  out.push("");
  out.push("  A  FINDING TEXT IN CODE - `search` against a SHELL tool");
  out.push(
    "    What counts, and it is the whole reason this section can exist: the unit is a",
  );
  out.push(
    "    TOOL CALL's own argument - a `repl_sh` call's `cmd`, or the `sh(\"...\")` argument",
  );
  out.push(
    "    of a `repl_run` body - and NOT message text. A find word counts only at a",
  );
  out.push(
    "    COMMAND POSITION (the start, or after `&&` `||` `;` `|` `(` and a newline), so a",
  );
  out.push('    brief that says "grep is nice" is not a find.');
  out.push(
    "    `search` is a VERB inside a repl and never a tool call, so it is counted from the",
  );
  out.push("    repl_run bodies that call it, with its own `in:` argument as the subject.");
  out.push("");
  out.push("      shell patterns counted as finding text, at a command position:");
  out.push("        grep  egrep  fgrep  rg  ag  ack  git grep      -> a TEXT find");
  out.push("        find  fd  ls  du  mdfind  tree                 -> a FILESYSTEM find");
  out.push(
    "        (a find reading a PIPE - `cmd | grep x` - is a third answer: its subject is",
  );
  out.push("         another command's output, not a file at all)");
  out.push("");
  out.push(
    "      calls whose shell text was read          " + String(shellCalls).padStart(7) +
      "   (collected from " + shellTexts + " shell texts)",
  );
  out.push(
    "      shell TEXTS that found something        " + String(shellFinds).padStart(7) +
      "   of the " + shellTexts + " texts (" + (findsText + findsFs) + " CALLS)",
  );
  out.push(
    "        find TEXT in files                      " + String(findsText).padStart(7) +
      "      from grep / rg / ag / ack",
  );
  out.push(
    "          subject is CODE                       " + String(findsGrepCode).padStart(7),
  );
  out.push(
    "          subject is a library entry or a doc   " + String(findsGrepLib).padStart(7),
  );
  out.push(
    "          subject is a PIPE (another command)   " + String(findsGrepStdout).padStart(7),
  );
  out.push(
    "        find a FILESYSTEM name (find/ls/du)     " + String(findsFs).padStart(7) +
      "      the EDGE the rule must not swallow",
  );
  out.push("");
  out.push(
    "      repl_run bodies that called `search(`     " + String(searchCalls).padStart(7),
  );
  out.push(
    "        aimed at code (or the workdir default)  " + String(searchCode).padStart(7),
  );
  out.push(
    "        aimed at a library root                 " + String(searchLib).padStart(7),
  );
  out.push("");
  out.push(
    "      THE RATIO  - finds of text, all subjects: " + findsText + " shell / " + searchCalls +
      " search  =  " + ratioTo + " to 1",
  );
  out.push(
    "      THE SHARP VERSION - subject was TEXT IN CODE: " + findsGrepCode + " / (" +
      findsGrepCode + " + " + searchCode + ")  =  " + sharpPct + " went through the shell",
  );
  out.push("");
  out.push("  B  THE FILE VERBS, BY THE TOOL THAT CARRIED THE TEXT (measure: `longest`)");
  out.push(
    "    `longest` means the tool's own longest stretch of AUTHORED TEXT: a JS literal",
  );
  out.push(
    "    for `repl_run`; a quoted string or a HEREDOC BODY for `repl_sh` (a heredoc body",
  );
  out.push(
    "    is NOT a literal, which is the one place the three tools have no common unit);",
  );
  out.push("    the whole `text` argument for `file_write` (deleted 2026-10-19; historical here).");
  out.push("    tool              file-writes  file-edits     >=200     >=500    >=2000");
  for (const t of fileToolsWithCalls) {
    const r = fileRow(inWindow, t);
    out.push(
      "    " + t.padEnd(16) + String(r[3]).padStart(11) + "  " + String(r[4]).padStart(10) +
        "  " + String(r[0]).padStart(8) + " " + String(r[1]).padStart(8) + " " +
        String(r[2]).padStart(8),
    );
  }
  for (const t of fileToolsWithCalls) {
    const outside = [...scan_.calls.values()].filter((c) => c.at < since || c.at >= until);
    const r = fileRow(outside, t);
    if (r[3] + r[4] === 0) continue;
    out.push(
      "    OUTSIDE this window, same measure - " + t + ": file-writes " + r[3] +
        ", file-edits " + r[4] + ", >=200 " + r[0] + ", >=500 " + r[1] + ", >=2000 " + r[2],
    );
  }
  out.push("");
  out.push("  C  repl_sh FAILURES, READ BY ITS OWN RULE");
  out.push(
    "    A `repl_sh` argument is JSON.stringify'd into a generated body and handed to the",
  );
  out.push(
    "    shell verbatim, so it can NEVER fail to parse: the parse-failure criterion above",
  );
  out.push("    reports zero for it BY CONSTRUCTION, not because there were none. The rule");
  out.push("    that does apply is written into the RESULT by the harness");
  out.push("    (loom/worker/agent.ts, `repl_sh`): a timed-out command gets a kill notice,");
  out.push("    and a command that exited 0 gets NO marker at all -");
  out.push("        r.code === 0 ? out : out + a line reading [exit <code>]");
  out.push(
    "    - so the marker is the LAST line of the result, and only a NONZERO code writes",
  );
  out.push("    one. That is the definition used here:");
  out.push(
    "        a `repl_sh` call FAILED when its result text ends with a line `[exit N]`, N != 0",
  );
  out.push("");
  out.push("      repl_sh calls in the window            " + String(shTotal).padStart(7));
  out.push(
    "      EXIT != 0  (THE COUNT)                 " + String(outcomeOf("failed")).padStart(7) +
      "   " + shFailedPct + " of them",
  );
  out.push(
    "      killed after killAfterSec              " + String(outcomeOf("timed-out")).padStart(7) +
      "   never finished, so not an exit code",
  );
  out.push(
    "      refused before it ran (no `cmd`)       " + String(outcomeOf("refused")).padStart(7) +
      "   a tool failure with no command at all",
  );
  out.push(
    "      `[loom]` error, no command at all      " + String(outcomeOf("loom-error")).padStart(7),
  );
  out.push(
    "      exited 0 / no marker of ours           " + String(outcomeOf("ok")).padStart(7) +
      "   the harness writes none for one",
  );
  out.push(
    "      no result at all                       " + String(outcomeOf("no-result")).padStart(7),
  );
  out.push("    WHAT THE DEFINITION CAN MISS:");
  out.push(
    "      - a `repl_sh` that OUTRAN its wait arrives as a `[loom] repl:<name> ...` message",
  );
  out.push(
    "        of its own, which carries NO tool name and NO tool_call_id, so it cannot be",
  );
  out.push(
    "        attributed to `repl_sh` at all. Corpus-wide there are " + scan_.looseExitMarkers +
      " such messages",
  );
  out.push("        ending in a nonzero exit marker, counted nowhere else.");
  out.push(
    "      - a PIPELINE reports the LAST command's code, so `false | true` reads as 0",
  );
  out.push(
    "      - a SILENT no-op (a `sed` whose pattern does not match) exits 0 and is not a",
  );
  out.push("        failure by this rule - which is the family this card is about");
  out.push(
    "      - a command whose own output ENDS in `[exit N]` while exiting 0 cannot be told",
  );
  out.push("        from the harness's marker");
  out.push(
    "      - a result truncated mid-transport would lose the marker; it is written LAST",
  );
  out.push("        precisely so it cannot be, and that is not verifiable from here");
  const samples = Number(argv.samples) || 0;
  if (samples > 0) {
    out.push("");
    out.push("  SAMPLES - the biggest worker-message / file-write calls in the window");
    for (const c of shaped.slice().sort((a, b) => b.longest - a.longest).slice(0, samples)) {
      out.push(
        "    " + day(c.at) + "  " + c.purpose.padEnd(14) + " bytes=" + String(c.bytes).padStart(6) +
          " longest=" + String(c.longest).padStart(5) + "  " +
          c.head.replace(/\s+/g, " ").slice(0, 150),
      );
    }
  }
  console.log(out.join("\n"));
}

if (import.meta.main) await main();
