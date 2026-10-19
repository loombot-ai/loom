// A census of the text agents push THROUGH a JS literal, measured from the traces on disk.
//
// WHY THIS EXISTS. Card t20261019-002801-42b8 asks whether loom should grow `repl_write` - a tool
// whose text argument is a tool argument and never a JS string literal. The quantity that decides it
// is: how often does this user generate a LONG TEXT THAT CONTAINS QUOTES and has to get it into a
// file? That number is in the traces, one JSON line per message, and this is the command that counts
// it instead of an impression of it.
//
//     deno task census:repl-payloads
//     deno run -A tools/repl_payload_census.ts --since 2026-10-18 --until 2026-10-19
//     deno run -A tools/repl_payload_census.ts --sessions ~/.loom/sessions --json
//
// WHAT EACH NUMBER MEANS, so nobody has to guess what a number here is:
//   call           one `repl_run` tool call in an assistant message of a trace.jsonl, deduped by
//                  tool_call_id. trace.jsonl is the CURRENT transcript and compacted-N.jsonl holds
//                  what compaction REMOVED, so the two together are the history and neither alone.
//   literal bytes  every string and template literal in that call's `code`, summed. Found by a lexer
//                  that understands comments, regexes and nested templates - NOT by a regex, because
//                  the array-of-lines form (`["a","b"].join("\n")`) is the form the library
//                  RECOMMENDS and a longest-single-literal measure would score it zero.
//   quoted         at least one character of QUOTES appears inside those literals.
//   purpose        worker-message (`.stdin(`), file-write (`writeTextFile`, `edit(`, a `cat > ... <<`
//                  heredoc), else other. A call that is both counts as worker-message.
//   parse failure  a repl_run RESULT that says so in the harness's own words. `SyntaxError` alone
//                  over-counts 40x - measured 2026-10-09: 171 results matched the word and 169 of
//                  them merely QUOTED it (a library file being read, a prompt, an answer about the
//                  error). The two markers below are the ones that mean a payload died.

import { parseArgs } from "@std/cli";

/** The harness's own sentence in `syntaxReport` (loom/repl/js/syntax.ts), which is what an agent
 * gets when its `repl_run` body will not parse. It names the fault as the agent's and prints the
 * code with line numbers. Nothing else in a repl result says this. */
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
  bytes: number;
  quoted: boolean;
  longest: number;
  purpose: string;
  /** The first 400 characters of `code`, for the samples. */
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
    for await (const chunk of file.readable.pipeThrough(new TextDecoderStream())) {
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
    if (e.isFile && e.name.endsWith(".jsonl") && /\/trace\/[^/]*\.jsonl$/.test(e.path)) {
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
  calls: Map<string, Call>;
  failures: Map<string, Failure>;
  /** The same pass counted the WRONG ways, so the over-count is a number here rather than a warning
   * in a comment: any message holding the word, and the library's `SyntaxError` + `js_repl.ts` rule. */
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
          if (tc.function?.name !== "repl_run") continue;
          const id = typeof tc.id === "string" ? tc.id : "";
          if (id && calls.has(id)) continue; // the same call in trace.jsonl and a compacted file
          let args: { code?: unknown };
          try {
            args = JSON.parse(String(tc.function.arguments ?? "")) as { code?: unknown };
          } catch {
            unreadableArguments++;
            continue;
          }
          const code = typeof args.code === "string" ? args.code : "";
          if (!code) continue;
          const m = payloadMeasure(code);
          calls.set(id || "noid:" + path + ":" + lines, {
            id,
            at,
            bytes: m.bytes,
            quoted: m.quoted,
            longest: m.longest,
            purpose: purpose(code),
            head: code.slice(0, 400),
          });
        }
      }
      // A result arrives one of TWO ways: in the tool result when the exec finished inside the wait,
      // and as a `[loom] repl:<name> ...` message of its own when it outran it. On 2026-10-18 all eight
      // parse failures came the second way, so a counter that read only tool results would say zero.
      const isReplResult = msg.name === "repl_run" || (role === "user" && msg.from === "loom");
      if (isReplResult) {
        const text = blocksText(msg.content);
        if (text.includes("SyntaxError")) {
          const id = (typeof msg.tool_call_id === "string" && msg.tool_call_id) ||
            path + ":" + lines;
          naive.add(id);
          if (text.includes(STACK_MARKER)) stack.add(id);
          const found = text.includes(HARNESS_PARSE_SENTENCE) ? parseFailure(text) : null;
          // ONE FAILURE, ONE RECORD. The same message is re-read wherever the transcript was copied
          // - the agent's own trace, the compaction agent's copy of it, a compacted-N file - and a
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
  return { files: files.length, bytes, lines, calls, failures, naive, stack, unreadableArguments };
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
  return end ? t + 86_400_000 : t;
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
  const shaped = inWindow.filter((c) => c.purpose !== "other");
  const days = new Set(inWindow.map((c) => day(c.at)));
  const perDay = (n: number) => days.size ? (n / days.size).toFixed(1) : "-";

  // Two measures of the same text, because a payload has two shapes: prose written straight into a
  // heredoc is ONE long literal, while the array-of-lines form the library recommends is MANY short
  // ones. `longest` finds the first, `total` finds both, and neither is enough on its own.
  const rows = (kind: Measure) =>
    THRESHOLDS.map((n) => {
      const size = (c: Call) => kind === "total" ? c.bytes : c.longest;
      const at = inWindow.filter((c) => size(c) >= n);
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
  for (const c of inWindow) {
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
    "  repl_run calls  " + scan_.calls.size + " in the corpus, " + inWindow.length +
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
