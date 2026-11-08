// Markdown → ANSI, for the agent's answers in a conversation.
//
// Models write markdown whether or not you ask them to, so the CLI was showing `**bold**`,
// backticks and `###` as literal punctuation. This renders the common subset and, just as
// importantly, *strips the markers it cannot style* — even with colour off the output is
// cleaner than the source.
//
// Hand-rolled rather than a dependency, but NOT for want of one — this repo already depends on
// npm (`zod`, `ink`, `openai`, the AWS SDK). `marked` + `marked-terminal` was measured against
// this file and rejected on behaviour, not principle: `cli-table3` sizes a table to its CONTENT
// and ignores the width you pass it (a 3-column table came out 127 columns wide at
// `width: 60`, and `reflowText`/`wordWrap` changed nothing), so a wide table still overflows
// an 80-column terminal — the exact bug tables were added here to fix. It also arrived with 44
// transitive packages and lost the `•` bullets and heading styling this file already had.
//
// **Not a parser.** `loom/markdown/parse.js` is — the one parser shared with the file viewer and
// loombot's page — and this file is the ANSI output that walks its tree. What the parser does not
// read (nested blocks, reference links, setext headings) arrives as text, never as garbage.
// Because the parser sees whole paragraphs, a code span or emphasis may cross a line here now.
//
// Wrapping is left to the terminal, with tables the one exception. A table cannot reflow —
// its columns are positional — so it is the one construct that must fit the width itself, and
// the only place here that measures *visible* width and emits hard line breaks.
//
// The one other import is `unicodeWidth` from `@std/cli` (already a direct dependency of this repo,
// for `parse-args`). Character width is the one part of this file that is a 140,000-codepoint
// Unicode property rather than a rendering choice, so it is the one part not worth hand-rolling;
// `visibleWidth` explains what the hand-written range table got wrong in both directions.

import { unicodeWidth } from "@std/cli/unicode-width";
import { type Block, type Inline, type ListItem, parse } from "../markdown/parse.js";

/**
 * Off-codes, not `\x1b[0m`: a blanket reset would end an enclosing style too.
 *
 * `code` is a **colour**, unlike the faint chrome in `tui.tsx`. That file avoids colour
 * on purpose — a status line should not fight your theme — but content is not chrome, and
 * reverse video for inline code reads as a highlighter smear across a paragraph. Blue is
 * what every terminal renderer uses for code and it stays legible on light and dark
 * backgrounds alike; 256-colour is safe anywhere `TERM` says `-256color`, which is
 * everything current.
 *
 * **Muted, not vivid.** Inline code is the one style that recurs mid-sentence, many times per
 * paragraph, so saturation costs more here than anywhere else: a fully-saturated hue makes the
 * eye re-focus on every span. But muted is not the same as dark: drop LIGHTNESS as well and the
 * span sinks toward the background instead, which is just as hard to read for the opposite
 * reason. 110 (#87afd7) separates the two axes — half the saturation of the original 39, and
 * *lighter* than it (69% vs 50%), so it recedes in colour while standing out in contrast: 7.3:1
 * on a dark terminal against 4.4:1 for the slate 67 it replaced. Fenced blocks keep their vivid
 * palette — you stop and read a block, so there is nothing to interrupt.
 */
/** Exported so tests can assert the *property* (code is a colour) without pinning the value. */
export const STYLES = {
  bold: ["1", "22"],
  dim: ["2", "22"],
  italic: ["3", "23"],
  underline: ["4", "24"],
  strike: ["9", "29"],
  code: ["38;5;110", "39"],
  // Syntax colours. Conventional assignments — green strings, grey comments, purple
  // keywords — so the result looks like every other editor rather than like a new scheme
  // to learn.
  str: ["38;5;114", "39"],
  comment: ["38;5;245", "39"],
  num: ["38;5;179", "39"],
  kw: ["38;5;176", "39"],
  add: ["38;5;114", "39"],
  del: ["38;5;167", "39"],
} as const;

const on = (k: keyof typeof STYLES, s: string) => `\x1b[${STYLES[k][0]}m${s}\x1b[${STYLES[k][1]}m`;

/** Same test as `tui.tsx`: no styling when piped or when NO_COLOR is set. */
const plainByDefault = Deno.env.get("NO_COLOR") !== undefined ||
  !Deno.stdout.isTerminal();

/**
 * Keywords per language. Deliberately shallow: highlighting exists to make a block skimmable,
 * and a lexer good enough for that is a few dozen words, not a grammar. An unknown tag falls
 * back to the union, which reads fine for anything C-like or scripty.
 */
const KEYWORDS: Record<string, string[]> = {
  js:
    "const let var function return if else for while of in new await async class extends import export from default try catch finally throw typeof instanceof delete void yield this null undefined true false"
      .split(" "),
  py:
    "def class return if elif else for while in not and or is None True False import from as try except finally raise with lambda yield global await async pass break continue"
      .split(" "),
  sh:
    "if then else elif fi for while do done case esac function return export local readonly set unset echo exit trap"
      .split(" "),
};
KEYWORDS.ts = KEYWORDS.js.concat(
  "interface type enum implements private public protected readonly override satisfies as".split(
    " ",
  ),
);
KEYWORDS.json = ["true", "false", "null"];

/** A fence's info string mapped to a keyword set. */
function language(tag: string): string[] {
  const t = tag.trim().toLowerCase().split(/[\s,{]/)[0];
  // `repl_run` IS JavaScript, and it is the most common block an agent writes — in prose, in a doc, in
  // this repo's own markdown. The fenced CALL syntax is gone (`84918cb`) but the mapping was kept with
  // it, deliberately: the blocks are still written, so they still reach the renderer. Without this the
  // info string is unknown and falls through to the union of every keyword set below, which colours
  // Python and shell keywords inside JavaScript.
  if (t === "repl_run" || t === "javascript" || t === "jsx" || t === "mjs") return KEYWORDS.js;
  if (t === "typescript" || t === "tsx") return KEYWORDS.ts;
  if (t === "python" || t === "py") return KEYWORDS.py;
  if (t === "bash" || t === "shell" || t === "zsh" || t === "console") return KEYWORDS.sh;
  if (KEYWORDS[t]) return KEYWORDS[t];
  // No tag, or one we do not know: every keyword we have. A false positive colours a word
  // that is not a keyword, which is a cosmetic loss; missing them all is the useless case.
  return [...new Set([...KEYWORDS.ts, ...KEYWORDS.py, ...KEYWORDS.sh])];
}

/**
 * One line of code, coloured.
 *
 * Lexed in a single pass with one alternation, longest-first: a comment must win over the
 * `//` inside a string, and a string must win over a keyword inside it. Anything unmatched
 * passes through in the default colour, which is what keeps identifiers readable — colouring
 * everything is as bad as colouring nothing.
 *
 * `diff` is special-cased because it is the most common block an agent emits and the only one
 * where whole lines carry the meaning.
 */
function highlight(line: string, keywords: string[], isDiff: boolean): string {
  if (isDiff) {
    if (/^\+/.test(line)) return on("add", line);
    if (/^-/.test(line)) return on("del", line);
    if (/^@@/.test(line)) return on("kw", line);
    return line;
  }
  const kw = new Set(keywords);
  const token =
    /(\/\/[^\n]*|#[^\n]*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)/g;
  let out = "";
  let last = 0;
  for (const m of line.matchAll(token)) {
    out += line.slice(last, m.index);
    last = m.index + m[0].length;
    if (m[1]) out += on("comment", m[1]);
    else if (m[2]) out += on("str", m[2]);
    else if (m[3]) out += on("num", m[3]);
    else if (m[4]) out += kw.has(m[4]) ? on("kw", m[4]) : m[4];
  }
  return out + line.slice(last);
}

function width(): number {
  try {
    return Math.min(Deno.consoleSize().columns, 100);
  } catch {
    return 80; // not a terminal; only reached when a caller forces styling
  }
}

/**
 * Visible width of a rendered cell: escape codes occupy no columns, and a wide CJK/emoji
 * codepoint occupies two. Counting `.length` instead is what silently skews every column in a
 * table containing styled text — the padding is computed from bytes nobody can see.
 *
 * **The widths come from `@std/cli`, not from a range table here.** This file is otherwise
 * deliberately dependency-free, and the previous version listed the wide ranges by hand — but a
 * hand-written table is the wrong shape for this particular question, and it was wrong in both
 * directions at once. Checked codepoint by codepoint against `EastAsianWidth.txt` (UCD 15.1),
 * it called **139,557** codepoints narrow that are Wide/Fullwidth — including every symbol the
 * bug was reported with (✅ U+2705, ❌ U+274C, ⭐ U+2B50, ❗ U+2757, ⚫ U+26AA, ⛔ U+26D4, ✨ U+2728,
 * ❓ U+2753, ✊ U+270A: Miscellaneous Symbols and Dingbats sit *below* the 0x2e80 CJK bound and
 * nowhere near 0x1f300) — and **376** codepoints wide that are not, because the ranges were
 * rounded outward (0x2e80-0xa4cf swallows unassigned gaps; 0x1f300-0x1f64f swallows the
 * text-presentation symbols 🌡 U+1F321 and 👁 U+1F441, which a terminal draws in ONE column).
 * Fixing that by adding ranges is not a fix, it is the next round of the same bug: the correct
 * answer is a 140,000-codepoint property, so it belongs in a table generated from the UCD.
 *
 * `@std/cli` is **already a direct, lock-pinned dependency** of this repo (`deno.json`;
 * `loom/main.ts` imports `parse-args` from it), so this costs no new dependency, no new
 * lockfile entry and no supply-chain surface — which is why it wins over both a bigger hand
 * table and a new package like `string-width`. `unicodeWidth` is East_Asian_Width-driven
 * (ported from the Rust `unicode-width` crate) and gives combining marks and U+FE0F zero.
 *
 * Two things it does NOT do, both verified against a real terminal (cursor-position reports in
 * Apple Terminal, `TERM=xterm-256color`) rather than assumed:
 *
 * - **VARIATION SELECTOR-16 does not widen its base here.** `wcwidth` says ⚠️ U+26A0 U+FE0F is
 *   2 columns; Apple Terminal draws it in **1**, and likewise ✔️ ✅-lookalike U+2714 U+FE0F, ❤️
 *   U+2764 U+FE0F, ©️, ✈️, ➡️. Treating VS16 as widening — the intuitive reading of "emoji
 *   presentation" — would therefore *introduce* the ragged edge it looks like it prevents. VS16
 *   counts 0 and the base keeps its own width, which is what both the UCD and this terminal say.
 * - **A ZWJ sequence is not one glyph in every terminal**, so no single number is right for it.
 *   Apple Terminal advances a column for U+200D itself and draws 👨‍👩‍👦 in 8; a ligaturing
 *   terminal draws it in 2. `unicodeWidth` says 6 (the parts, ZWJ free). Left alone
 *   deliberately: it is unfixable without knowing the terminal, and a table whose cells contain
 *   family emoji is not the reported bug. Same for keycaps (1️⃣ measures 2, computes 1) and
 *   U+4DC0-4DFF Yijing hexagrams (EAW says narrow, this terminal's fallback font draws 2).
 */
function visibleWidth(s: string): number {
  // deno-lint-ignore no-control-regex -- measuring around ANSI means matching ESC.
  return unicodeWidth(s.replace(/\x1b\[[0-9;]*m/g, ""));
}

/** Pad a rendered cell to `w` visible columns. */
function pad(s: string, w: number, align: Align): string {
  const gap = Math.max(0, w - visibleWidth(s));
  if (align === "right") return " ".repeat(gap) + s;
  if (align === "center") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + s + " ".repeat(gap - left);
  }
  return s + " ".repeat(gap);
}

/**
 * Break one rendered cell into lines that each fit `w` visible columns, preferring word
 * boundaries. Any open style is closed at the end of a line and reopened on the next, because a
 * cell's continuation is not adjacent to it — the border sits in between, and a colour left open
 * would bleed across it and paint the rest of the row.
 */
function wrapCell(s: string, w: number): string[] {
  if (visibleWidth(s) <= w) return [s];
  const lines: string[] = [];
  let line = "";
  let open = ""; // the escape codes currently in effect
  // deno-lint-ignore no-control-regex -- splitting on escapes means matching ESC.
  const tokens = s.split(/(\s+|\x1b\[[0-9;]*m)/).filter((t) => t !== "");
  const flush = () => {
    // Trailing space must go before the cell is measured: a space kept at a wrap point counts as
    // a column, and `pad` clamps a negative gap to zero, so the cell renders one column wider
    // than its border.
    //
    // The space is not always LAST. A wrap landing just after a code span opens leaves
    // `"… sharding + \x1b[38;5;110m"` — space, then an escape — and a plain `/\s+$/` sees the
    // escape, matches nothing, and the column overflows anyway. That is a styled-path-only bug:
    // with colour off there is no escape to hide behind, which is why the plain table was correct
    // at every width while the styled one broke. So strip whitespace that is followed only by
    // escapes, and keep those escapes — dropping them instead would discard a closing code and
    // let a colour bleed across the border.
    // deno-lint-ignore no-control-regex -- an escape after the space is the case being fixed.
    const t = line.replace(/\s+((?:\x1b\[[0-9;]*m)*)$/, "$1");
    if (t !== "") lines.push(open ? t + "\x1b[0m" : t);
    line = "";
  };
  for (const t of tokens) {
    // deno-lint-ignore no-control-regex -- an escape token is matched, not measured.
    if (/^\x1b\[[0-9;]*m$/.test(t)) {
      // An off-code closes whatever was open; anything else becomes the style to reopen with.
      // deno-lint-ignore no-control-regex -- as above.
      open = /^\x1b\[(0|22|23|24|29|39|49)m$/.test(t) ? "" : t;
      line += t;
      continue;
    }
    if (/^\s+$/.test(t)) {
      if (line !== "") line += " ";
      continue;
    }
    if (visibleWidth(line) + visibleWidth(t) > w && line.trim() !== "") {
      flush();
      line = open;
    }
    // A single token longer than the column: hard-split it, since there is no boundary to use.
    let tok = t;
    while (visibleWidth(line) + visibleWidth(tok) > w) {
      let take = "";
      for (const ch of tok) {
        if (visibleWidth(line) + visibleWidth(take + ch) > w) break;
        take += ch;
      }
      if (take === "") break;
      line += take;
      tok = tok.slice(take.length);
      flush();
      line = open;
    }
    line += tok;
  }
  flush();
  return lines.length > 0 ? lines : [""];
}

type Align = "left" | "right" | "center";

/**
 * A GFM table as aligned columns.
 *
 * Column widths come from the content, then are **budgeted down to the terminal** if the total
 * does not fit: the widest column gives up a column at a time (so narrow ones stay intact) and
 * the overflowing cells wrap inside their box. That budgeting is the whole reason this is not
 * `cli-table3`, which sizes to content and overflows the screen instead.
 */
function table(rows: string[][], align: Align[], style: boolean): string[] {
  const cols = Math.max(...rows.map((r) => r.length));
  const grid = rows.map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ""));
  const alignOf = (i: number): Align => align[i] ?? "left";

  const natural = Array.from(
    { length: cols },
    (_, i) => Math.max(...grid.map((r) => visibleWidth(r[i]))),
  );

  // Each column costs its content plus "│ " and " "; the frame adds a final "│".
  const chrome = cols * 3 + 1;
  const widths = [...natural];
  const MIN = 3;
  let total = widths.reduce((a, b) => a + b, 0);
  const room = width() - chrome;
  while (total > room) {
    // Shrink the widest column that is still above the floor. Ties go to the earlier one, which
    // keeps the shrinking deterministic and therefore testable.
    let victim = -1;
    for (let i = 0; i < cols; i++) {
      if (widths[i] <= MIN) continue;
      if (victim === -1 || widths[i] > widths[victim]) victim = i;
    }
    if (victim === -1) break; // every column is at its floor; the terminal wraps from here
    widths[victim]--;
    total--;
  }

  const bar = (l: string, m: string, r: string) =>
    l + widths.map((w) => "─".repeat(w + 2)).join(m) + r;
  const chromeOn = (s: string) => (style ? on("dim", s) : s);

  const out: string[] = [chromeOn(bar("┌", "┬", "┐"))];
  grid.forEach((row, ri) => {
    // One source row can occupy several screen rows once its cells wrap.
    const wrapped = row.map((c, i) => wrapCell(c, widths[i]));
    const height = Math.max(...wrapped.map((w) => w.length));
    for (let line = 0; line < height; line++) {
      const cells = wrapped.map((w, i) => {
        const text = w[line] ?? "";
        return " " + pad(ri === 0 && style ? on("bold", text) : text, widths[i], alignOf(i)) + " ";
      });
      out.push(chromeOn("│") + cells.join(chromeOn("│")) + chromeOn("│"));
    }
    if (ri === 0) out.push(chromeOn(bar("├", "┼", "┤")));
  });
  out.push(chromeOn(bar("└", "┴", "┘")));
  return out;
}

/**
 * A tree's inlines as terminal text. **A style already on is not opened again**, because its off-code
 * would end the OUTER one too: `22` in `**a **b** c**` would leave " c" unbolded. `depth` counts how many
 * of each are open. A link's dim href closes with `22` as well, so bold is re-opened after a link inside
 * bold. No padding spaces on code: they widened every identifier by two columns and broke table alignment.
 *
 * `lead` is what follows each soft line break: the quote bar, or the indent that keeps an item's second
 * line under its first. A line break is drawn as one — this output never joins lines, the terminal wraps.
 */
function inlineAnsi(
  nodes: Inline[],
  style: boolean,
  lead = "",
  depth: Record<"bold" | "italic" | "strike", number> = { bold: 0, italic: 0, strike: 0 },
): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.text;
    else if (n.type === "softbreak") {
      out += "\n" + lead;
      // The quote bar is dim, and dim's off-code is bold's too.
      if (style && depth.bold && lead.includes("\x1b")) out += `\x1b[${STYLES.bold[0]}m`;
    } else if (n.type === "math") {
      // A TERMINAL CANNOT TYPESET, so a formula is drawn as its SOURCE -- delimiters and all, which is what
      // n.raw is for: the shared parser keeps both, the LaTeX for a renderer that can typeset and the
      // source for the two outputs that cannot.
      out += style ? on("code", n.raw) : n.raw;
    } else if (n.type === "code") out += style ? on("code", n.text) : n.text;
    else if (n.type === "image") {
      // As before the shared parser: "!" and then the link inside it, and an empty description (which
      // matched no link) as its source. A terminal cannot draw the picture, so this names it.
      if (n.children.length === 0) out += `![](${n.href})`;
      else out += "!" + inlineAnsi([{ ...n, type: "link" }], style, lead, depth);
    } else if (n.type === "link") {
      const label = inlineAnsi(n.children, style, lead, depth);
      if (!style) out += `${label} (${n.href})`;
      else {
        out += `${on("underline", label)} ${on("dim", n.href)}`;
        if (depth.bold) out += `\x1b[${STYLES.bold[0]}m`;
      }
    } else {
      const k = n.type === "strong" ? "bold" : n.type === "em" ? "italic" : "strike";
      depth[k]++;
      const inner = inlineAnsi(n.children, style, lead, depth);
      depth[k]--;
      out += style && depth[k] === 0 ? on(k, inner) : inner;
    }
  }
  return out;
}

/**
 * A list's items as the lines they draw, ONE LEVEL AT A TIME. The parser is the one place indentation
 * becomes depth (`nestItems`), so a sub-item is drawn from its parent's `items`, and **the indent stays
 * the SOURCE's** (`it.indent`) -- the terminal is line-for-line with the file, and the source already
 * aligned a sub-item under its parent.
 *
 * THE NUMBERING IS PER LEVEL: CommonMark numbers a list from its FIRST item and ignores every number
 * written after it (6.3: the numbers are irrelevant), so `1.` on every line is 1., 2., 3. Printing each
 * item its OWN marker is what made a numbered reply read 1. 1. 1. (Xiaohu, 2026-10-06). Reading the list
 * flat made it worse the other way: seventeen items numbered 1..17 across three authored groups, so a
 * nested level restarts from its own first marker.
 */
function listLines(items: ListItem[], ordered: boolean, style: boolean): string[] {
  const n = Number.parseInt(items[0]?.marker ?? "1", 10);
  const start = Number.isNaN(n) ? 1 : n;
  return items.flatMap((it, i) => {
    const mark = ordered ? `${start + i}.` : "•";
    const pad = " ".repeat(it.indent);
    const lead = " ".repeat(it.indent + mark.length + 1);
    const line = `${pad}${style ? on("bold", mark) : mark} ${inlineAnsi(it.children, style, lead)}`;
    return it.items ? [line, ...listLines(it.items, ordered, style)] : [line];
  });
}

/** One block as the lines it draws. */
function blockLines(b: Block, style: boolean): string[] {
  switch (b.type) {
    case "paragraph":
      return [inlineAnsi(b.children, style)];
    case "heading": {
      // Unstyled inside, then bold (and underlined for the top two levels) as a whole.
      const text = inlineAnsi(b.children, false);
      if (!style) return [text];
      return [b.level <= 2 ? on("bold", on("underline", text)) : on("bold", text)];
    }
    case "code": {
      // The fence itself is punctuation; the indent marks the block.
      const keywords = language(b.info);
      const isDiff = /^(diff|patch)\b/i.test(b.info);
      const body = b.text === "" ? [] : b.text.replace(/\n$/, "").split("\n");
      return body.map((raw) => {
        const line = raw.trimEnd(); // not /\s+$/: quadratic on a long inner whitespace run
        return style ? `  ${highlight(line, keywords, isDiff)}` : `  ${line}`;
      });
    }
    case "table": {
      const cells = [b.head, ...b.rows].map((r) => r.map((c) => inlineAnsi(c, style)));
      return table(cells, b.align.map((a) => a ?? "left"), style);
    }
    case "quote": {
      const bar = `${style ? on("dim", "│") : ">"} `;
      return [bar + inlineAnsi(b.children, style, bar)];
    }
    case "list":
      return listLines(b.items, b.ordered, style);
    case "rule": {
      const bar = "─".repeat(width());
      return [style ? on("dim", bar) : bar];
    }
  }
}

/**
 * One markdown document as terminal text. `style` defaults to whether stdout is a terminal;
 * tests pass it explicitly, since a test run is never a TTY.
 *
 * Line for line with the source, apart from fences (their marker lines are dropped) and tables (drawn
 * to fit): each block's `line`/`end` is where it sat, and the gaps between are drawn as the blank lines
 * they were.
 */
export function renderMarkdown(src: string, style = !plainByDefault): string {
  const doc = parse(src);
  const out: string[] = [];
  let at = 0;
  for (const b of doc.children) {
    for (; at < b.line; at++) out.push("");
    out.push(...blockLines(b, style));
    at = b.end;
  }
  for (; at < doc.lines; at++) out.push("");
  return out.join("\n");
}
