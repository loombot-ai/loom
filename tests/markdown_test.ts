// The terminal markdown renderer. `style` is passed explicitly throughout: a test run is
// never a TTY, so the default would silently be "plain" and the styled paths untested.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { renderMarkdown, STYLES } from "../loom/cli/markdown.ts";
import { EMPHASIS_EXAMPLES } from "./fixtures/commonmark_emphasis.ts";

const plain = (s: string) => renderMarkdown(s, false);
const styled = (s: string) => renderMarkdown(s, true);

Deno.test("markdown: markers are stripped even with styling off", () => {
  // The point: piping to a file is still an improvement over the raw source.
  assertEquals(plain("**bold** and *em* and `code`"), "bold and em and code");
  assertEquals(plain("## A heading"), "A heading");
  assertEquals(plain("- one\n- two"), "• one\n• two");
  assertEquals(plain("~~gone~~"), "gone");
});

Deno.test("markdown: styling wraps content and drops the markers", () => {
  const out = styled("**bold** and *em*");
  assertStringIncludes(out, "\x1b[1mbold\x1b[22m");
  assertStringIncludes(out, "\x1b[3mem\x1b[23m");
  assert(!out.includes("**"), "asterisks should be consumed");
});

Deno.test("markdown: code is a colour, not reverse video", () => {
  // Reverse video smeared a highlighter across every paragraph, and the padding spaces it
  // needed widened identifiers by two columns inside tables.
  const out = styled("use `Deno.cwd()` here");
  // Asserted through STYLES rather than a literal escape: the invariant is that a code span is
  // wrapped in a COLOUR and closed again, not that the colour is one particular blue. Pinning
  // the value made retuning saturation a test edit, which is how a preference masquerades as a
  // regression.
  assertStringIncludes(out, `\x1b[${STYLES.code[0]}mDeno.cwd()\x1b[${STYLES.code[1]}m`);
  assert(STYLES.code[0].startsWith("38;5;"), "a 256-colour foreground, not an attribute");
  assert(!out.includes("\x1b[7m"), "no reverse video");
  assert(!out.includes(" Deno.cwd() "), "no padding spaces");
  // A fenced block is not dimmed — that is the part you most need to read.
  const fence = styled("```\nconst x = 1;\n```");
  assert(!fence.includes("\x1b[2m"), "a code block must not be dim");
});

Deno.test("markdown: a fenced block is syntax highlighted, not painted one colour", () => {
  const ts = styled('```ts\nconst greeting = "hi"; // note\nlet n = 42;\n```');
  assertStringIncludes(ts, "\x1b[38;5;176mconst\x1b[39m", "keyword");
  assertStringIncludes(ts, '\x1b[38;5;114m"hi"\x1b[39m', "string");
  assertStringIncludes(ts, "\x1b[38;5;179m42\x1b[39m", "number");
  assertStringIncludes(ts, "\x1b[38;5;245m// note\x1b[39m", "comment");
  // Identifiers stay default-coloured: colouring everything is as useless as nothing.
  assertStringIncludes(ts, "greeting");
  assert(!ts.includes("\x1b[38;5;176mgreeting"), "an identifier is not a keyword");
});

Deno.test("markdown: a repl_run block is highlighted as the JavaScript it is", () => {
  // A `repl_run` block reaches the renderer because agents write them — in prose, in a doc, in this
  // repo's own markdown. The fenced CALL syntax that first put them on screen is gone (`84918cb`); the
  // highlighting was kept with the blocks, deliberately, because they still have to be readable.
  //
  // Without the mapping, `repl_run` is an unknown info string and `language()` falls back to the UNION
  // of every keyword set, which colours Python's `def` and shell's `fi` inside JavaScript.
  const md =
    'Let me try.\n\n```repl_run --create build\nconst x = await sh("ls");\nreturn x;\n```\n';
  const shown = renderMarkdown(md, true);
  // The code survives to the screen at all — the design decision, asserted here rather than assumed.
  assertStringIncludes(shown, "sh(");
  // ...and its keywords are coloured, which is what distinguishes highlighting from plain text.
  assert(
    // deno-lint-ignore no-control-regex -- matching an ANSI escape is the point of the assertion.
    /\u001b\[[0-9;]*m(const|await|return)/.test(shown),
    "a repl_run block must be syntax highlighted as JavaScript",
  );
  // AND IT IS THE JS SET, not the catch-all. A mutant reverting the mapping SURVIVED the assertions
  // above, because the fallback for an unknown info string is the UNION of every keyword set — which
  // contains JavaScript's keywords, so `const` is coloured either way. `def` is the discriminator:
  // Python's keyword, absent from `KEYWORDS.js`, coloured only under the fallback. Measured both ways.
  const pythonish = renderMarkdown("\`\`\`repl_run\nconst def = 1;\n\`\`\`\n", true);
  assert(
    // deno-lint-ignore no-control-regex -- matching an ANSI escape is the point of the assertion.
    !/\u001b\[[0-9;]*mdef/.test(pythonish),
    "repl_run must map to the JS keyword set, not fall through to the union of all of them",
  );

  // THE HEADER'S ARGUMENTS MUST NOT BREAK THE MAPPING. `language()` splits the info string on
  // whitespace, so `repl_run --create build` has to resolve exactly as bare `repl_run` does — a
  // fence with a name is the common case for a model juggling two repls.
  const bare = renderMarkdown("```repl_run\nconst y = 1;\n```\n", true);
  const named = renderMarkdown("```repl_run --create b\nconst y = 1;\n```\n", true);
  assertEquals(
    named.replace(/--create b/, "").trim(),
    bare.trim(),
    "the header's arguments must not change how the code is coloured",
  );
});

Deno.test("markdown: a keyword inside a string or comment is not highlighted", () => {
  // The ordering trap: strings and comments must win, or `"const"` lights up mid-sentence.
  const out = styled('```js\nconst s = "const class return";\n```');
  // deno-lint-ignore no-control-regex -- counting ANSI spans means matching ESC.
  const strings = out.match(/\x1b\[38;5;114m/g) ?? [];
  assertEquals(strings.length, 1, "one string span, not one per keyword inside it");
  assert(!out.includes("\x1b[38;5;176mclass"), "no keyword colour inside a string");
});

Deno.test("markdown: a diff block colours whole lines", () => {
  const out = styled("```diff\n@@ -1 +1 @@\n-old line\n+new line\n unchanged\n```");
  assertStringIncludes(out, "\x1b[38;5;167m-old line");
  assertStringIncludes(out, "\x1b[38;5;114m+new line");
  assertStringIncludes(out, "\x1b[38;5;176m@@ -1 +1 @@");
});

Deno.test("markdown: highlighting is off entirely without styling", () => {
  assertEquals(plain('```ts\nconst x = "y"; // c\n```'), '  const x = "y"; // c');
});

Deno.test("markdown: emphasis inside a code span is left alone", () => {
  // The classic ordering bug: styling ** before extracting code corrupts real text, and
  // `**kwargs` in a code span is a thing people actually write.
  const out = styled("call `f(**kwargs)` now");
  assertStringIncludes(out, "**kwargs");
  assert(!out.includes("\x1b[1m"), "no bold should be applied inside code");
});

Deno.test("markdown: a lone asterisk between spaces is not emphasis", () => {
  assertEquals(styled("2 * 3 * 4"), "2 * 3 * 4");
  assertEquals(plain("a_b_c and snake_case_name"), "a_b_c and snake_case_name");
});

Deno.test("markdown: fenced code is verbatim, and the fence itself disappears", () => {
  const out = plain("text\n```ts\nconst x = **not bold**;\n```\nafter");
  assertEquals(out, "text\n  const x = **not bold**;\nafter");
});

Deno.test("markdown: an unterminated fence does not swallow styling state forever", () => {
  // Degrade to plain text, never to garbage — the file ends, the loop ends.
  const out = plain("```\nraw\nstill raw");
  assertEquals(out, "  raw\n  still raw");
});

Deno.test("markdown: a link keeps its target", () => {
  assertEquals(plain("see [docs](https://x.dev/a)"), "see docs (https://x.dev/a)");
  assertStringIncludes(styled("see [docs](https://x.dev/a)"), "https://x.dev/a");
});

Deno.test("markdown: ordered lists, quotes and rules", () => {
  assertEquals(plain("1. first\n2) second"), "1. first\n2. second");
  assertEquals(plain("> quoted"), "> quoted");
  assert(/^─+$/.test(plain("---")), "a rule becomes a bar");
  // A setext-looking line is not a heading here, but must not vanish either.
  assertEquals(plain("plain text"), "plain text");
});

/**
 * CommonMark numbers an ordered list from its FIRST item and ignores every number after it (6.3).
 * Reported by Xiaohu 2026-10-06: an agent numbers every item "1. " and the terminal printed the
 * marker the SOURCE wrote, so the reply read "1. 1. 1." on screen.
 *
 * The test above cannot see this bug: "1. first\n2) second" renders 1. 2. under either rule,
 * because those two source numbers are already sequential. Each case below is chosen so that
 * printing the source numbers and numbering sequentially give DIFFERENT output.
 */
Deno.test("markdown: an ordered list is numbered from its first item, sequentially", () => {
  // The reported case: every line says 1.
  assertEquals(plain("1. a\n1. b\n1. c"), "1. a\n2. b\n3. c");
  // Every number after the first is IGNORED, not just a repeated 1 -- the 7 and the 9 go.
  assertEquals(plain("3. a\n7. b\n9. c"), "3. a\n4. b\n5. c");
  // A start of 0 is a number CommonMark allows and HTML honours, so it is not rounded up to 1.
  assertEquals(plain("0. a\n0. b"), "0. a\n1. b");
  // A ")" marker is a start number too, and the renderer always writes ".".
  assertEquals(plain("2) a\n2) b"), "2. a\n3. b");
  // TWO DIGITS: the item after 9. is 10., and a continuation line stays indented past it.
  assertEquals(plain("9. a\n9. b\n   more"), "9. a\n10. b\n    more");
  // An indented list numbers the same way, and keeps its indent.
  assertEquals(plain("  1. a\n  1. b"), "  1. a\n  2. b");
  // An unordered list is untouched, whatever markers the source mixed.
  assertEquals(plain("- a\n- b"), "• a\n• b");
  assertEquals(plain("* a\n+ b"), "• a\n• b");
});

/**
 * The SAME report through the terminal: the blank line is the blank line of tests/markdown_parse_test.ts
 * ("a blank line between list items does not end the list"). One list is numbered 1. 2. 3. where three
 * lists used to draw, each from its own first item.
 *
 * WHAT THIS PINS THAT THE PARSER TEST CANNOT: a loose list draws TIGHT here. The parser does not wrap an
 * item in a paragraph (the decision is written out in loom/markdown/parse.js), so the source's blank
 * lines between items do not reach the terminal -- measured, and the cost of not threading a loose flag
 * through all three outputs. The blank line AFTER the list is still drawn.
 */
Deno.test("markdown: a blank line between items does not restart the numbering", () => {
  assertEquals(plain("1. a\n\n1. b\n\n1. c"), "1. a\n2. b\n3. c");
  assertEquals(plain("1. a\n\n2. b\n\n3. c"), "1. a\n2. b\n3. c");
  assertEquals(plain("Intro.\n\n1. a\n\n1. b\n\nTail."), "Intro.\n\n1. a\n2. b\n\nTail.");
  assertEquals(plain("1. a\n\nTail."), "1. a\n\nTail.");
});

/**
 * A NESTED LEVEL RESTARTS ITS NUMBERING, and the indent stays the SOURCE's. The same outline as the parser
 * and page tests, through the terminal: read flat, seventeen items numbered 1..17 across three authored
 * groups (2026-10-22). Keeping `it.indent` is what keeps the terminal line-for-line with the file.
 */
Deno.test("markdown: a nested list restarts at 1 under its parent, and keeps the source indent", () => {
  assertEquals(
    plain("1. top\n   1. sub a\n   1. sub b\n      1. deep\n2. second"),
    "1. top\n   1. sub a\n   2. sub b\n      1. deep\n2. second",
  );
  // A wrapped paragraph is the item's OWN line, drawn under the item's text -- not a sub-item.
  assertEquals(plain("1. a wrapped\n   continuation"), "1. a wrapped\n   continuation");
});

// ── tables ───────────────────────────────────────────────────────────────────────────────────
// The bug these fix: a table fell through to the inline path, so `|---|---|` and every pipe
// printed literally and nothing lined up. A table is the one construct here that cannot reflow,
// so it is also the only one that measures visible width and breaks lines itself.

/**
 * Visible columns, the way a terminal counts them: escapes are free, CJK is two wide.
 *
 * **Deliberately not `unicodeWidth`, which is what the renderer now uses.** A test that measures
 * with the implementation's own oracle cannot fail when that oracle is wrong — it just agrees with
 * it, which is exactly how the emoji bug stayed invisible: this helper used to carry a COPY of
 * `markdown.ts`'s hand-written range table, so it scored ✅ as one column too, and every "every row
 * is the same width" assertion passed on a table whose right edge was visibly ragged.
 *
 * So the widths below are the *terminal's* answer, obtained by printing each character to a real
 * Apple Terminal (`TERM=xterm-256color`) and reading back the cursor column with a DSR
 * (`\x1b[6n`) report. They are measurements, not a second guess at the Unicode tables.
 */
const WIDE_MEASURED = new Set(
  // Measured 2 columns. The dingbats/symbols the renderer used to score as 1 are the bug.
  [
    0x2705,
    0x274c,
    0x2b50,
    0x2b55,
    0x2757,
    0x26aa,
    0x26d4,
    0x2728,
    0x2753,
    0x270a,
    0x2795,
    0x231a,
    0x23f0,
    0x2614,
    0x26a1,
    0x2b1b,
    0x1f600,
    0x1f4a1,
  ],
);
const NARROW_MEASURED = new Set(
  // Measured 1 column, and each is a character this renderer either emits or was reported with:
  // → is in the user's own table, and the box-drawing runs are the frame itself.
  [
    0x2192,
    0x2714,
    0x26a0,
    0x2605,
    0x2611,
    0x2764,
    0x2708,
    0x27a1,
    0x2500,
    0x2502,
    0x250c,
    0x2510,
    0x2514,
    0x2518,
    0x251c,
    0x2524,
    0x252c,
    0x2534,
    0x253c,
    0x2022,
    0x2122,
    0x00a9,
    0x1f321,
    0x1f441,
  ],
);
const cols = (s: string) => {
  // deno-lint-ignore no-control-regex -- measuring around ANSI means matching ESC.
  const bare = s.replace(/\x1b\[[0-9;]*m/g, "");
  let n = 0;
  for (const ch of bare) {
    const c = ch.codePointAt(0)!;
    // U+FE0F and combining marks take no column of their own — measured, and the reason a
    // "variation selector widens its base" rule would have broken ⚠️/✔️ rather than fixed them.
    if (c === 0xfe0f || c === 0x200d || (c >= 0x0300 && c <= 0x036f)) continue;
    if (NARROW_MEASURED.has(c)) n += 1;
    else if (WIDE_MEASURED.has(c)) n += 2;
    else {
      n += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0x303e) ||
          (c >= 0x3041 && c <= 0x33ff) || (c >= 0x3400 && c <= 0x4dbf) ||
          (c >= 0x4e00 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
          (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xff60) ||
          (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1f64f) ||
          (c >= 0x1f900 && c <= 0x1f9ff)
        ? 2
        : 1;
    }
  }
  return n;
};
const rowWidths = (s: string) => [...new Set(s.split("\n").map(cols))];

Deno.test("markdown: a table becomes aligned columns, not literal pipes", () => {
  const out = plain("| a | b |\n| - | - |\n| 1 | 2 |");
  assert(!out.includes("|"), "no source pipe should survive");
  assert(!out.includes("-"), "the delimiter row must not print");
  assertStringIncludes(out, "┌───┬───┐");
  assertStringIncludes(out, "│ a │ b │");
  assertStringIncludes(out, "├───┼───┤");
  assertStringIncludes(out, "│ 1 │ 2 │");
  assertStringIncludes(out, "└───┴───┘");
});

Deno.test("markdown: every row of a table is the same visible width", () => {
  // The property that makes a table READ as a table. Asserted in visible columns, so it holds
  // with styling on — where cell text carries escape codes that occupy no space on screen.
  const src = "| name | detail |\n|---|---|\n| **bold** | `code` and *em* |\n| x | y |";
  assertEquals(rowWidths(plain(src)).length, 1, "plain rows differ in width");
  assertEquals(rowWidths(styled(src)).length, 1, "styled rows differ in width");
  // And styling must not change the geometry at all.
  assertEquals(rowWidths(styled(src)), rowWidths(plain(src)));
});

Deno.test("markdown: a wide table is budgeted to the terminal, not left to overflow", () => {
  // This is the reason the renderer is not `cli-table3`: it sizes to content and ignores the
  // width you give it, so a table like this one overflowed an 80-column screen and the terminal
  // hard-wrapped it into garbage. Here the widest column gives way and its cells wrap inside
  // the box, so the frame still closes.
  const src = "| k | v |\n|---|---|\n| short | " +
    "a very long cell that would run well past the right edge of any normal terminal window |";
  const out = plain(src);
  const w = rowWidths(out);
  assertEquals(w.length, 1, "the frame must stay rectangular while wrapping");
  assert(w[0] <= 100, `${w[0]} columns is wider than the 100-column cap`);
  assert(out.split("\n").length > 5, "the long cell should wrap onto extra rows");
  assertStringIncludes(out, "short");
  // No text is lost to the wrap.
  for (const word of ["terminal", "window", "past"]) assertStringIncludes(out, word);
});

Deno.test("markdown: a pipe inside a code span does not split a cell", () => {
  // `a | b` is one cell, not two — the same ordering trap as emphasis inside code, and the
  // reason the splitter parks code behind the shared sentinel before it splits.
  const out = plain("| cmd | what |\n|---|---|\n| `a | b` | union |");
  assertStringIncludes(out, "a | b");
  assertEquals(rowWidths(out).length, 1);
  assertStringIncludes(out, "union");
});

Deno.test("markdown: alignment markers place the text", () => {
  // Headers set the widths (4, 6, 5) and every cell is 2 wide, so the leftover gap can only sit
  // on the right, be split, or sit on the left — one observable position per alignment.
  const out = plain("| left | centre | right |\n|:---|:---:|---:|\n| xx | yy | zz |");
  assertStringIncludes(out, "│ xx   │", "left stays flush left");
  assertStringIncludes(out, "│   yy   │", "centre splits the gap");
  assertStringIncludes(out, "│    zz │", "right is padded on the left");
});

Deno.test("markdown: a pipe line is only a table when a delimiter row follows", () => {
  // Otherwise an ordinary sentence containing a pipe would turn into a one-cell box.
  assertEquals(
    plain("| just a pipe line |\nnext paragraph"),
    "| just a pipe line |\nnext paragraph",
  );
  // And a real rule is still a rule, not a one-column table.
  assert(/^─+$/.test(plain("---")), "a rule must not be read as a delimiter row");
});

Deno.test("markdown: ragged and borderless rows still make a rectangle", () => {
  // Models emit both: leading/trailing pipes omitted, and rows with the wrong cell count.
  assertEquals(rowWidths(plain("a | b\n--- | ---\n1 | 2")).length, 1);
  assertEquals(
    rowWidths(plain("| a | b | c |\n|---|---|---|\n| 1 |\n| 1 | 2 | 3 | 4 |")).length,
    1,
  );
});

Deno.test("markdown: a table is not read inside a fenced block", () => {
  // Verbatim means verbatim: a markdown table in a code block is the source, not a table.
  const out = plain("```md\n| a | b |\n|---|---|\n```");
  assertStringIncludes(out, "| a | b |");
  assert(!out.includes("┌"), "no frame inside a fence");
});

Deno.test("markdown: wide characters are measured as two columns", () => {
  // `.length` would say 7 for 日本語テキスト and skew the whole column.
  const out = plain("| 名前 | value |\n|---|---|\n| 日本語テキスト | ok |");
  assertEquals(rowWidths(out).length, 1, "CJK cells must not skew the frame");
});

Deno.test("markdown: an emoji outside the CJK and 0x1f300 blocks is still two columns", () => {
  // Reported with this exact table: the rows containing ✅/❌ came out one column WIDER than the
  // border, so the right edge was ragged. ✅ is U+2705 and ❌ is U+274C — Miscellaneous Symbols and
  // Dingbats, which sit BELOW the 0x2e80 lower bound of the old CJK range and nowhere near
  // 0x1f300, so the hand-written table scored them 1 while every terminal draws 2.
  //
  // Measured in Apple Terminal before the fix: rows 4-7 advanced the cursor to column 101 while
  // the frame was 100 — and `markdown.ts`'s own oracle called all of them 100, which is why this
  // shipped. Asserted here with the independent `cols` above, not with `unicodeWidth`.
  const src = "| command | result |\n|---|---|\n" +
    "| `open -a Preview main.pdf` (app already running) | ✅ frontmost = Preview |\n" +
    '| bare `tell application "Preview" to activate` | ❌ returns 0, frontmost stays Terminal |\n' +
    '| `System Events` → `set frontmost of process "Preview"` | ❌ returns 0, stays Terminal |';
  for (const c of [60, 80, 100, 120]) {
    for (const style of [false, true]) {
      const w = rowWidths(atWidth(c, src, style));
      assertEquals(w.length, 1, `cols=${c} style=${style} ragged frame: ${w.join()}`);
      assert(w[0] <= Math.min(c, 100), `cols=${c} style=${style}: ${w[0]} overflows`);
    }
  }
});

Deno.test("markdown: → and the frame's own box-drawing stay ONE column", () => {
  // The trap in fixing the above: widening all of 0x2600-0x27bf would catch ✅ and ❌ but also
  // → U+2192, which appears in the very table that was reported. Each of these was measured at 1
  // column in a real terminal; if any were counted as 2, a table that aligns today would break.
  // Two cells of equal measured width must produce an identically wide frame.
  const arrow = plain("| a | b |\n|---|---|\n| → | x |");
  const letter = plain("| a | b |\n|---|---|\n| y | x |");
  assertEquals(rowWidths(arrow), rowWidths(letter), "→ must occupy exactly one column, like y");
  // ✔ U+2714, ★ U+2605, ⚠ U+26A0 and ☑ U+2611 are narrow ALONE — the ones it is tempting to
  // assume are wide because their emoji-presentation cousins are.
  for (const ch of ["✔", "★", "⚠", "☑", "❤", "✈", "➡"]) {
    const out = plain(`| a | b |\n|---|---|\n| ${ch} | x |`);
    assertEquals(rowWidths(out), rowWidths(letter), `${ch} must be one column`);
  }
  // And a wide one really is wide: ⭐ U+2B50 measured 2, so its frame is one column wider.
  const star = plain("| a | b |\n|---|---|\n| ⭐ | x |");
  assertEquals(rowWidths(star)[0], rowWidths(letter)[0] + 1, "⭐ occupies two columns");
});

Deno.test("markdown: VARIATION SELECTOR-16 costs no column of its own", () => {
  // U+FE0F must count 0. The intuitive rule — "VS16 requests emoji presentation, so it makes the
  // base wide" — is what `wcwidth` implements, and it is WRONG for this terminal: ⚠️ (U+26A0
  // U+FE0F) measured 1 column in Apple Terminal, as did ✔️, ❤️, ©️, ✈️ and ➡️. Adopting the
  // widening rule would have introduced a ragged edge in tables that are correct today, so this
  // test is here to keep it out.
  const bare = plain("| a | b |\n|---|---|\n| ⚠ | x |");
  const vs16 = plain("| a | b |\n|---|---|\n| ⚠️ | x |");
  assertEquals(rowWidths(vs16), rowWidths(bare), "U+FE0F must not change the frame's width");
  assertEquals(rowWidths(vs16).length, 1, "a cell with a variation selector stays rectangular");
  // A combining mark is likewise free: "é" as e + U+0301 is one column, not two.
  assertEquals(
    rowWidths(plain("| a | b |\n|---|---|\n| e\u0301 | x |")),
    rowWidths(plain("| a | b |\n|---|---|\n| e | x |")),
  );
});

/**
 * Render at a forced terminal width. `width()` calls `Deno.consoleSize()` at RENDER time, so the
 * stub has to stay installed across the call — restoring it first is what made this look fixed
 * when it was not, and cost a turn.
 */
const atWidth = (cols: number, src: string, style = false) => {
  const real = Deno.consoleSize;
  Deno.consoleSize = () => ({ columns: cols, rows: 40 });
  try {
    return renderMarkdown(src, style);
  } finally {
    Deno.consoleSize = real;
  }
};

Deno.test("markdown: a wrapped line that exactly fills its column stays inside the frame", () => {
  // The regression, reported from a 100-column terminal and reproduced byte-for-byte: one row came
  // out 101 columns while every other row was 100.
  //
  // `wrapCell` appends a space between words and flushes when the NEXT word does not fit, so a
  // flushed line could end in a space. Usually that is invisible — `pad` computes
  // `w - visibleWidth`, so a trailing space merely eats one column of padding. But when the line
  // already fills the column exactly, `w - (w + 1)` is negative, `Math.max(0, …)` clamps it, and
  // the cell renders one column wider than its own border. It needs a wrap point landing exactly
  // on the boundary, which is why every 80-column test passed while this was broken.
  const src = "| | assistantbenchmark.com | lobster-gym |\n|---|---|---|\n" +
    "| Published task text | yes | yes (instruction.md) |\n" +
    "| Judge | human, 1-10 anchors | BedrockJudge vs reference.md rubric |\n" +
    "| Determinism | none (real world, one run) | pinned state + clock + version-locked corpus |\n" +
    "| N runs | 1 | best-of-N, bootstrap CIs, sharding + gym:merge |\n" +
    "| Coverage | 16 fixed dimensions, all assistants | ~96 directed + ~140 proactive samples |";
  const out = atWidth(100, src);
  assertEquals(rowWidths(out).length, 1, `ragged frame: ${rowWidths(out).join()}`);
  assert(rowWidths(out)[0] <= 100, `${rowWidths(out)[0]} columns overflows a 100-column terminal`);
  // The row that used to be 101 still carries its text, wrap and all.
  assertStringIncludes(out, "sharding +");
  assertStringIncludes(out, "gym:merge");
});

Deno.test("markdown: a table is rectangular at every width, not just the ones we tried", () => {
  // The bug above appeared at exactly one width, so a couple of hand-picked widths is not
  // evidence. This sweeps them: 20…120 columns × several shapes, asserting the frame is
  // rectangular and never wider than the cap. Catches the whole class rather than the instance.
  const tables = [
    "| a | b |\n|---|---|\n| 1 | 2 |",
    "| k | v |\n|---|---|\n| x | " + "word ".repeat(40) + "|",
    "| one | two | three |\n|---|---|---|\n| aaaa | bbbbbbbb | cc |",
    "| 名前 | value |\n|---|---|\n| 日本語テキストがとても長い場合はどうなるか | ok |",
    "| **bold** | `code | pipe` |\n|:---|---:|\n| *em long enough to wrap somewhere* | tail |",
    "| single |\n|---|\n| " + "x".repeat(200) + " |",
    // A code span near a wrap point: the styled path put the wrap's space BEFORE the opening
    // escape, so `/\s+$/` matched nothing and only the styled table overflowed. Reported from a
    // 100-column terminal; every plain width passed while this was broken.
    "| N runs | 1 | best-of-N, bootstrap CIs, sharding + `gym:merge` |\n|---|---|---|\n" +
    "| Judge | human | `BedrockJudge` vs `reference.md` rubric |\n" +
    "| What's scored | note | **outcome** (`finalState` + judged response); trace is diagnostic |",
    // Emoji that are wide but outside the CJK/0x1f300 ranges, mixed with a NARROW → and a
    // variation selector in the same table — the three cases that have to hold at once, at a
    // wrap point that moves with the width.
    "| command | result |\n|---|---|\n" +
    "| `open -a Preview main.pdf` (app already running) | ✅ frontmost = Preview |\n" +
    '| `System Events` → `set frontmost of process "Preview" to true` | ❌ returns 0, stays Terminal |\n' +
    "| ⚠️ `activate` + `delay 0.5` | ⭐ best-of-N, ✔ ok, ★ fine |",
  ];
  const bad: string[] = [];
  for (let c = 20; c <= 120; c++) {
    for (const [ti, src] of tables.entries()) {
      for (const style of [false, true]) {
        const w = rowWidths(atWidth(c, src, style));
        if (w.length > 1) bad.push(`cols=${c} table=${ti} style=${style} ragged ${w.join()}`);
        // A table narrower than its own floor (3 columns per cell plus chrome) cannot fit; that
        // is a documented limit, not a wrap bug, so the cap allows for it.
        const floor = 4 * src.split("\n")[0].split("|").filter((x) => x.trim()).length + 1;
        const cap = Math.max(Math.min(c, 100), floor);
        if (w[0] > cap) bad.push(`cols=${c} table=${ti} style=${style} overflow ${w[0]}>${cap}`);
      }
    }
  }
  assertEquals(bad.length, 0, bad.slice(0, 8).join("\n"));
});

Deno.test("markdown: a header cell is bold, and the chrome is dim", () => {
  const out = styled("| head | other |\n|---|---|\n| body | cell |");
  assertStringIncludes(out, "\x1b[1mhead\x1b[22m");
  assert(!out.includes("\x1b[1mbody"), "a body cell is not bold");
  assertStringIncludes(out, `\x1b[${STYLES.dim[0]}m┌`);
});

/**
 * CODE SPANS OF ANY BACKTICK RUN (CommonMark 6.1). Reported on the web UI by Xiaohu 2026-09-25 and present
 * here too: `inline` knew only single-backtick spans, so `` `x ${await read(p)}` `` matched its two INNER
 * backticks around a space. 344/346 are raw HTML and autolinks, unsupported. 334-337 cross a line: skipped
 * while this renderer was line-based, they pass since it walks the shared parser's tree.
 */
const C = (t: string) => "\x1b[" + STYLES.code[0] + "m" + t + "\x1b[" + STYLES.code[1] + "m";
const H = (t: string) => t;
Deno.test("markdown: the reported double-backtick span, in bold and in a table cell", () => {
  assertEquals(
    styled("**`` `x ${await read(p)}` `` now throws**"),
    "\x1b[1m" + C("`x ${await read(p)}`") + " now throws\x1b[22m",
  );
  const table = styled(
    "| form | before | after |\n|---|---|---|\n" +
      "| `` `chart: ${f(p)}` `` | works | throws, naming the list form (0 real call sites) |",
  );
  assertStringIncludes(table, C("`chart: ${f(p)}`"));
  // And a pipe inside a double-backtick span stays in its cell.
  const piped = plain("| a | b |\n|---|---|\n| `` x|`|y `` | 2 |");
  assertStringIncludes(piped, "x|`|y");
  assertEquals(rowWidths(piped).length, 1);
});

Deno.test("markdown: CommonMark 6.1 code-span examples", () => {
  const cases: [number, string, string][] = [
    [328, "`foo`", C("foo")],
    [329, "`` foo ` bar ``", C("foo ` bar")],
    [330, "` `` `", C("``")],
    [331, "`  ``  `", C(" `` ")],
    [332, "` a`", C(" a")],
    [333, "`\u00a0b\u00a0`", C("\u00a0b\u00a0")],
    [334, "` `\n`  `", C(" ") + "\n" + C("  ")],
    [335, "``\nfoo\nbar  \nbaz\n``", C("foo bar   baz")],
    [336, "``\nfoo \n``", C("foo ")],
    [337, "`foo   bar \nbaz`", C("foo   bar  baz")],
    [338, "`foo\\`bar`", C("foo\\") + "bar`"],
    [339, "``foo`bar``", C("foo`bar")],
    [340, "` foo `` bar `", C("foo `` bar")],
    [341, "*foo`*`", "*foo" + C("*")],
    [342, "[not a `link](/foo`)", "[not a " + C("link](/foo") + ")"],
    [343, '`<a href="foo`">`', C(H('<a href="foo')) + H('">`')],
    [345, "`<https://foo.bar.`baz>`", C(H("<https://foo.bar.")) + H("baz>`")],
    [347, "```foo``", H("```foo``")],
    [348, "`foo", "`foo"],
    [349, "`foo``bar``", "`foo" + C("bar")],
  ];
  for (const [n, src, want] of cases) assertEquals(styled(src), want, "CommonMark example " + n);
  // A code span binds tighter than emphasis, at run length one and two.
  assertEquals(styled("*a`*`b*"), "\x1b[3ma" + C("*") + "b\x1b[23m");
  assertEquals(styled("*a`` * ``b*"), "\x1b[3ma" + C("*") + "b\x1b[23m");
});

/**
 * NESTED EMPHASIS (Xiaohu, 2026-09-25, reported on the web UI; the same bug here). Bold was the regex
 * \*\*(?=\S)([^*]+?)\*\*, which cannot hold the *see* inside it, so the ** stayed on screen as literal stars.
 */
Deno.test("markdown: the reported line, emphasis nested inside strong", () => {
  const line =
    "**`attach` is for what a model must *see*, not for any file.** That means images and PDFs, recognised";
  const body = "\x1b[1m" + C("attach") +
    " is for what a model must \x1b[3msee\x1b[23m, not for any file.\x1b[22m" +
    " That means images and PDFs, recognised";
  assertEquals(styled("- " + line), "\x1b[1m•\x1b[22m " + body, "inside a list item");
  assertEquals(styled(line), body, "as a bare paragraph");
  assertEquals(
    plain(line),
    "attach is for what a model must see, not for any file. That means images and PDFs, recognised",
  );
});

Deno.test("markdown: bold inside bold stays bold after the inner one closes", () => {
  // 22 is the off-code for bold, so an inner span that closed with it would unbold the rest of the outer.
  assertEquals(styled("**a **b** c**"), "\x1b[1ma b c\x1b[22m");
  // And a link inside bold: its dim href also closes with 22, so bold is re-opened after it.
  assertEquals(bolds(styled("**a [t](https://e.com) c**")), "a t https://e.com c");
});

/** Which characters a terminal draws bold, italic or struck: text with each run tagged, codes gone. */
function runs(ansi: string): string {
  const on = { b: false, i: false, s: false };
  let out = "";
  let cur = "";
  // deno-lint-ignore no-control-regex
  for (const part of ansi.split(/(\x1b\[[0-9;]*m)/)) {
    // deno-lint-ignore no-control-regex
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (m) {
      const c = m[1];
      if (c === "1") on.b = true;
      else if (c === "22") on.b = false;
      else if (c === "3") on.i = true;
      else if (c === "23") on.i = false;
      else if (c === "9") on.s = true;
      else if (c === "29") on.s = false;
      continue;
    }
    for (const ch of part) {
      const tag = (on.b ? "b" : "") + (on.i ? "i" : "") + (on.s ? "s" : "");
      if (tag !== cur) out += "{" + tag + "}";
      cur = tag;
      out += ch;
    }
  }
  return out;
}
/** Only the bold characters of a styled line. */
function bolds(ansi: string): string {
  return runs(ansi).replace(/\{(?!b)[is]*\}[^{]*/g, "").replace(/\{[bis]*\}/g, "");
}

/** The same tagging for the spec's HTML. A link is drawn as its label, a space and its URL. */
function htmlRuns(html: string): string {
  const ansi = html
    .replace(/<a href="([^"]*)">(.*?)<\/a>/g, "$2 $1")
    .replace(/<strong>/g, "\x01B").replace(/<\/strong>/g, "\x01b")
    .replace(/<em>/g, "\x01I").replace(/<\/em>/g, "\x01i")
    .replace(/<\/?code>/g, "")
    .replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll(
      "&amp;",
      "&",
    );
  // Nesting counts: em inside em is still one italic run to a terminal.
  let b = 0, i = 0;
  let flat = "";
  for (let k = 0; k < ansi.length; k++) {
    if (ansi[k] !== "\x01") {
      flat += ansi[k];
      continue;
    }
    const t = ansi[++k];
    if (t === "B" && b++ === 0) flat += "\x1b[1m";
    if (t === "b" && --b === 0) flat += "\x1b[22m";
    if (t === "I" && i++ === 0) flat += "\x1b[3m";
    if (t === "i" && --i === 0) flat += "\x1b[23m";
  }
  return runs(flat);
}

Deno.test("markdown: CommonMark 6.2 emphasis examples, as a terminal draws them", () => {
  // The fixture names what the three renderers skip. Nothing more is skipped HERE since this renderer walks
  // the shared parser's tree: the sources spanning lines (367 384 394 405 423 432) and 353 (NBSP after a
  // star, once taken as a list marker) were skipped while it was line-based. A line break is drawn as one.
  // Compared as runs of bold/italic characters, since a terminal cannot show em(em(x)) as other than
  // italic -- and against the text alone with styling off.
  const failed: string[] = [];
  let n0 = 0;
  for (const [n, md, html] of EMPHASIS_EXAMPLES) {
    n0++;
    const want = htmlRuns(html);
    const got = runs(styled(md));
    if (got !== want) {
      failed.push(n + " styled: " + JSON.stringify(md) + "\n   want " + want + "\n   got  " + got);
    }
    const text = want.replace(/\{[bis]*\}/g, "").replace(/ \/url/g, " (/url)");
    if (plain(md) !== text) {
      failed.push(n + " plain: " + JSON.stringify(md) + " -> " + JSON.stringify(plain(md)));
    }
  }
  assertEquals(failed, [], failed.length + " differ of " + n0);
});

Deno.test("markdown: a code span beside a delimiter flanks as the punctuation it replaced", () => {
  // Same two cases as the web renderer, checked against npm:commonmark@0.31.2 (BT is a backtick):
  // foo**BTxBT** is literal, BTxBT_foo_ is emphasis.
  const B = "\x60";
  assertEquals(plain("foo**" + B + "x" + B + "**"), "foo**x**");
  assertEquals(styled(B + "x" + B + "_foo_"), C("x") + "\x1b[3mfoo\x1b[23m");
});

Deno.test("markdown: an image is drawn as it was before the shared parser, a '!' and its link", () => {
  // A terminal cannot draw the picture. main's renderer matched the link INSIDE the image, so the "!" stayed
  // as text; an empty description matched no link at all and stayed its source. Both kept on purpose.
  assertEquals(
    plain("see ![a pic](https://e.com/p.png) here"),
    "see !a pic (https://e.com/p.png) here",
  );
  assertEquals(plain("![](https://e.com/p.png)"), "![](https://e.com/p.png)");
  assertEquals(
    styled("![a pic](shot.png)"),
    "!\x1b[" + STYLES.underline[0] + "ma pic\x1b[" + STYLES.underline[1] + "m \x1b[" +
      STYLES.dim[0] +
      "mshot.png\x1b[" + STYLES.dim[1] + "m",
  );
  assertEquals(bolds(styled("**b ![i](https://e.com/i.png) b**")), "b !i https://e.com/i.png b");
});

Deno.test("markdown: a code line with a long whitespace run renders in linear time", () => {
  const src = "~~~\na" + " ".repeat(150_000) + "a\n~~~";
  const t = performance.now();
  renderMarkdown(src, false);
  const ms = performance.now() - t;
  assert(ms < 1000, "took " + Math.round(ms) + " ms");
});
