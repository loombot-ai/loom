// The report an agent gets when its own exec body will not parse.
//
// A pure text formatter with a test of its own (`tests/syntax_report_test.ts`), which is why it is worth
// its own module, and the test imports it from HERE. It must never import `../js_repl.ts`, which runs the
// repl's stdin request loop on import (tracking:repl-sh-inherits-request-pipe).

/**
 * A parse failure, reported so it can be FIXED.
 *
 * `new AsyncFunction(body)` throws a bare `SyntaxError: Unexpected token ')'` whose stack points
 * into this file — no line, no column, nothing about the submitted code. Measured consequence: an
 * agent wrote `sh('sh',['-c','…')` (one missing `]`), got that message three times, and re-emitted
 * the same broken line each time, because nothing in the error told it where to look or even that
 * the fault was its own. Three turns and the reasoning that goes with them, for a bracket.
 *
 * So the report says whose code it is and prints it with line numbers, the way a compiler would.
 *
 * ponytail: no column. V8 gives no position for a Function-constructor parse error; getting one
 * means parsing the body ourselves (swc/acorn — a dependency) or a bracket scanner that has to
 * understand strings, templates, regexes and comments to avoid pointing at the wrong line. Numbered
 * source is what the model needs to self-correct; add the scanner only if that turns out false.
 */
export function syntaxReport(code: string, e: unknown): string {
  const msg = e instanceof Error ? "" + e.name + ": " + e.message : String(e);
  const lines = code.split("\n");
  const w = String(lines.length).length;
  // A pasted file would bury the message; the head is where a bracket bug almost always is.
  const shown = lines.length > 120 ? lines.slice(0, 120) : lines;
  const body = shown.map((l, i) => String(i + 1).padStart(w) + " | " + l).join("\n");
  const more = lines.length > shown.length
    ? "\n… " + (lines.length - shown.length) + " more lines"
    : "";
  // The one cause worth naming, because a generic "check your brackets" sends you to the wrong line.
  // A doubled backslash before a backtick escapes the BACKSLASH, leaving the backtick live: it closes
  // the template literal, and everything after is reparsed as code — so V8 reports the fault far
  // below the typo. Measured over 41 session traces: 6 of 7 parse rejections were exactly this, and
  // no legitimate construct (an escaped backtick, a Windows path, a regex escape) matches it.
  const BS2 = String.fromCharCode(92, 92, 96);
  const culprits = lines
    .map((l, i) => (l.includes(BS2) ? i + 1 : 0))
    .filter((n) => n > 0);
  const hint = culprits.length
    ? "\n[loom] Line" + (culprits.length > 1 ? "s" : "") + " " + culprits.join(", ") +
      " contain a DOUBLED backslash before a backtick. That escapes the backslash, so the " +
      "backtick ends the template literal and the rest is parsed as code — the error above " +
      "points BELOW the real fault. Write a single backslash, or build the payload as an " +
      "array of single-quoted lines with String.fromCharCode(96) for each backtick."
    : "";
  return msg + "\n[loom] This is a parse error in the code YOU submitted — it never ran, so " +
    "nothing in the repl changed. Re-read it below and fix the syntax; sending the same text " +
    "again will fail identically. Unbalanced brackets in a nested call are the usual cause.\n" +
    body + more + hint;
}
