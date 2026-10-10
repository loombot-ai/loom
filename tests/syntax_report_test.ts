// The parse-error report names the ONE cause that a generic "check your brackets" hint sends you
// away from. Mined from 41 session traces: 6 of 7 hard parse rejections were a doubled backslash
// before a backtick, and the reported line was always BELOW the real fault, because the live
// backtick closes the template literal and V8 objects wherever the reparsed prose stops making
// sense. Naming the line is the whole value; the generic hint cost re-reads of code that was fine.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
// From `js/syntax.ts`, NEVER `js_repl.ts`: importing that RUNS the repl, whose request loop blocks at
// module scope on `Deno.stdin` — with stdin an open pipe the test never starts (tracking:repl-sh-inherits-request-pipe).
import { syntaxReport } from "../loom/repl/js/syntax.ts";

/** The bug: backslash-backslash-backtick. Built from char codes so this file cannot contain it. */
const DOUBLED = String.fromCharCode(92, 92, 96);
/** Correct: backslash-backtick, an escaped backtick inside a template literal. */
const SINGLE = String.fromCharCode(92, 96);

Deno.test("syntaxReport: names the line holding a doubled backslash before a backtick", () => {
  const code = [
    "const a = 1;",
    "const s = " + String.fromCharCode(96) + "see " + DOUBLED + "out" + DOUBLED +
    String.fromCharCode(96) + ";",
    "return a;",
  ].join("\n");

  const out = syntaxReport(code, new SyntaxError("Invalid or unexpected token"));

  // The line number, because V8 gives none for a Function-constructor parse error.
  assertStringIncludes(out, "Line 2");
  assertStringIncludes(out, "DOUBLED backslash");
  // And it must say the reported position is untrustworthy, which is the actionable part.
  assertStringIncludes(out, "points BELOW the real fault");
});

Deno.test("syntaxReport: stays quiet for constructs that only LOOK like it", () => {
  // Each of these is legitimate and must not draw the hint, or it becomes noise that gets ignored:
  // a correctly escaped backtick, a Windows path, and a regex escape.
  for (
    const code of [
      "const s = " + String.fromCharCode(96) + "a " + SINGLE + " b" + String.fromCharCode(96) + ";",
      "const p = " + JSON.stringify("C:" + String.fromCharCode(92, 92) + "tmp") + ";",
      "const r = /" + String.fromCharCode(92, 92) + "d+/;",
    ]
  ) {
    const out = syntaxReport(code, new SyntaxError("Unexpected end of input"));
    assert(
      !out.includes("DOUBLED backslash"),
      "hinted at legitimate code: " + code,
    );
  }
});

Deno.test("syntaxReport: still numbers the source and says the code never ran", () => {
  const out = syntaxReport(
    "const x = (;",
    new SyntaxError("Unexpected token " + String.fromCharCode(39) + ";" + String.fromCharCode(39)),
  );
  assertStringIncludes(out, "1 | const x = (;");
  assertStringIncludes(out, "nothing in the repl changed");
  assertEquals(out.includes("DOUBLED backslash"), false);
});
