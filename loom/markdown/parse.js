// @ts-check
// ONE markdown parser: text -> a tree of plain data. Three outputs walk it — ANSI for the TUI
// (`loom/cli/markdown.ts`), an escaped HTML string for the file viewer
// (`loom/library/file-viewer/render.ts`) and DOM nodes for loombot's page — and none of them parses.
// Design and history: tracking:one-markdown-parser-three-outputs.
//
// **Plain data, never markup.** Nothing here escapes, styles or builds an element; a node holds the
// source's text and the outputs decide what it becomes. That is what lets the DOM output keep the one
// rule that makes model output safe to draw (textContent only) in one place.
//
// **A real module, dependency-free, browser-runnable.** loombot serves this file byte for byte and the
// page imports it, so it uses nothing but the language: no Deno API, no import. `@ts-check` plus JSDoc
// is what gets it linted and type-checked like the rest of the repo.
//
// What it reads, deliberately a subset of CommonMark + GFM that degrades to plain text, never garbage:
//
//   blocks   paragraph, ATX heading, fenced code, GFM table, blockquote (one level, inline content),
//            list — items carrying their source indent and NESTED BY IT (an item's `items` are the
//            list written under it; a more-indented line continues an item, and a blank line between
//            items does not end the list) — thematic rule
//   inlines  code span (CommonMark 6.1, any backtick run, across lines), emphasis and strong
//            (6.2's delimiter-run algorithm), ~~strike~~, [label](href "title"), ![alt](src "title")
//            (6.4, the same destination rule as a link; the description may be empty), math -- four
//            delimiters: a dollar or a backslash-parenthesis each side inline, two dollars or a
//            backslash-bracket each side display -- soft line break
//
// Not read: backslash escapes except the escaped dollar, raw HTML, autolinks, reference links, setext
// headings, hard line breaks.
//
// WHAT MAY SIT INSIDE A QUOTE OR AN ITEM IS EXACTLY ONE THING: A LIST (2026-10-22, `nestItems` below).
// Every other nested block stays what it was: an indented line that starts no item is the item's own
// inline text — a wrapped paragraph, not a block — and a fence, heading, quote or table written under
// an item ends the list there and becomes a block of its own at the left margin. A nested list of a
// DIFFERENT KIND (a bullet under an `1.`, an `1.` under a `-`) ends the list and starts another rather
// than becoming a child, because a block is one kind throughout.

/**
 * @typedef {{ type: "text", text: string }
 *   | { type: "softbreak" }
 *   | { type: "code", text: string }
 *   | { type: "em" | "strong" | "strike", children: Inline[] }
 *   | { type: "link", href: string, children: Inline[] }
 *   | { type: "image", href: string, children: Inline[] }
 *   | { type: "math", text: string, display: boolean, raw: string }} Inline
 *   An image's `children` are its description (CommonMark 6.4); `plainText` of them is its alt text.
 *   A math node's `text` is the LaTeX between its delimiters -- what a renderer typesets -- and `raw` is
 *   the source slice INCLUDING them, which is what an output that cannot typeset draws instead.
 */
/** @typedef {"left" | "right" | "center" | null} Align */
/**
 * @typedef {{ indent: number, marker: string, children: Inline[], items?: ListItem[] }} ListItem
 *   `indent` is the columns of whitespace before the marker; `marker` is the source's own (`-`, `*`,
 *   `+`, `3.`, `3)`), so an output can number or bullet as it likes.
 *   `items` is the list written UNDER this item — same kind, because a block is one kind throughout —
 *   nested by `nestItems`. An output draws these inside the parent's item.
 */
/**
 * Every block carries `line` and `end`: the 0-based source line it starts on and the one after it
 * ends. The TUI draws line for line, and those two numbers are how it keeps the source's blank lines.
 *
 * @typedef {{ line: number, end: number } & (
 *     { type: "paragraph", children: Inline[] }
 *   | { type: "heading", level: number, children: Inline[] }
 *   | { type: "code", info: string, lang: string, text: string }
 *   | { type: "table", align: Align[], head: Inline[][], rows: Inline[][][] }
 *   | { type: "quote", children: Inline[] }
 *   | { type: "list", ordered: boolean, items: ListItem[] }
 *   | { type: "rule" }
 * )} Block
 */
/** @typedef {{ type: "document", lines: number, children: Block[] }} Document */

const BT = "\x60";
/** The backslash: one escape (a dollar) and the two delimiters written with it are made of it. */
const BS = "\\";
/** Private-use codepoint that parks a code span or link while emphasis is read around it. */
const MARK = "\uE000";

// ---- Code spans, CommonMark 6.1 ------------------------------------------------------------------

/**
 * A run of N backticks opens and the next run of EXACTLY N closes; an unmatched opening run is literal
 * and the scan resumes after the whole run. Line endings become spaces, then one space comes off each
 * end when both ends are spaces and the content is not all spaces. No backslash escapes inside.
 *
 * @param {string} s
 * @returns {{ start: number, end: number, text: string }[]}
 */
function codeSpans(s) {
  /** @type {{ start: number, end: number, text: string }[]} */
  const out = [];
  /** @param {number} i */
  const run = (i) => {
    let j = i;
    while (s[j] === BT) j++;
    return j - i;
  };
  let i = 0;
  while (i < s.length) {
    if (s[i] !== BT) {
      i++;
      continue;
    }
    const n = run(i);
    let j = i + n;
    let close = -1;
    while (j < s.length) {
      if (s[j] !== BT) {
        j++;
        continue;
      }
      const m = run(j);
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      i += n;
      continue;
    }
    let text = s.slice(i + n, close).replace(/\r\n?|\n/g, " ");
    if (text.length >= 2 && text[0] === " " && text[text.length - 1] === " " && /[^ ]/.test(text)) {
      text = text.slice(1, -1);
    }
    out.push({ start: i, end: close + n, text });
    i = close + n;
  }
  return out;
}

// ---- Emphasis, CommonMark 6.2 --------------------------------------------------------------------

/**
 * @typedef {{ t: "text", s: string }
 *   | { t: "park", n: number }
 *   | { t: "delim", ch: string, n: number, orig: number, open: boolean, close: boolean }
 *   | { t: "strong" | "em" | "strike", mark: string, kids: ENode[] }} ENode
 *   `mark` is the delimiter one side of the span used (`*`, `__`, `~~`), kept for `sourceOf`.
 */
/** @typedef {Extract<ENode, { t: "delim" }>} Delim */

const EM_PUNCT = /[\p{P}\p{S}]/u;
/** @param {string} ch */
const emWs = (ch) => ch === "" || /\s/.test(ch);
/** A parked code span or link flanks as the punctuation (backtick, bracket) it replaced. */
/** @param {string} ch */
const emPunct = (ch) => ch === MARK || EM_PUNCT.test(ch);
/**
 * THE SCRIPTS THAT DO NOT PUT SPACES BETWEEN WORDS, WHICH IS THE WHOLE REASON THIS EXISTS.
 *
 * MEASURED 2026-10-15, both here and against GitHub own renderer (`gh api -X POST /markdown`, mode
 * gfm), on the case Xiaohu reported: 这是**"下一次发版"**的坑 rendered with the asterisks LITERAL in
 * CommonMark, in GFM, and (before this) here. The inner side of each `**` is a quotation mark, so the
 * outer side has to be whitespace or punctuation for the run to be a delimiter at all - and an
 * ideograph is a LETTER (`\p{Lo}`), not punctuation, so Chinese prose never qualified. Chinese puts no
 * spaces between words, so **"..."**, **（...）** and **「...」** are the natural way to write and were read
 * as literal asterisks. Where the language does not write the boundary, the script stands in for it.
 *
 * ONLY the two flanking tests use this: `_` intraword rule below still asks `emPunct`, so nothing
 * about underscores, code spans, links or arithmetic changes.
 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** @param {string} ch */
const emCjk = (ch) => ch !== "" && CJK.test(ch);
/** A character that flanks like a boundary: punctuation, a symbol, or a script that writes no spaces. */
/** @param {string} ch */
const emFlank = (ch) => emPunct(ch) || emCjk(ch);

/**
 * The delimiter-run algorithm ("process emphasis"): every run of `*` or `_` (and exactly two `~`) is a
 * delimiter whose left/right-flanking decides whether it can open or close; each closer, left to right,
 * pairs with the nearest compatible opener below it, honouring the rule of three; unpaired runs stay
 * literal. `text` holds parked spans as MARK n MARK.
 *
 * @param {string} text
 * @returns {ENode[]}
 */
function emphasis(text) {
  /** @type {ENode[]} */
  const nodes = [];
  /** @type {Delim[]} */
  const delims = [];
  let buf = "";
  const flush = () => {
    if (buf) nodes.push({ t: "text", s: buf });
    buf = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === MARK) {
      const e = text.indexOf(MARK, i + 1);
      flush();
      nodes.push({ t: "park", n: Number(text.slice(i + 1, e)) });
      i = e + 1;
      continue;
    }
    if (ch !== "*" && ch !== "_" && ch !== "~") {
      buf += ch;
      i++;
      continue;
    }
    let k = i;
    while (text[k] === ch) k++;
    if (ch === "~" && k - i !== 2) {
      buf += text.slice(i, k);
      i = k;
      continue;
    }
    const before = i > 0 ? text[i - 1] : "";
    const after = text[k] ?? "";
    const lf = !emWs(after) && (!emFlank(after) || emWs(before) || emFlank(before));
    const rf = !emWs(before) && (!emFlank(before) || emWs(after) || emFlank(after));
    /** @type {Delim} */
    const d = {
      t: "delim",
      ch,
      n: k - i,
      orig: k - i,
      open: ch === "_" ? lf && (!rf || emPunct(before)) : lf,
      close: ch === "_" ? rf && (!lf || emPunct(after)) : rf,
    };
    flush();
    nodes.push(d);
    if (d.open || d.close) delims.push(d);
    i = k;
  }
  flush();

  let c = 0;
  while (c < delims.length) {
    const cl = delims[c];
    if (!cl.close) {
      c++;
      continue;
    }
    let o = c - 1;
    for (; o >= 0; o--) {
      const op = delims[o];
      if (op.ch !== cl.ch || !op.open) continue;
      // The rule of three: a run that can both open and close does not pair across a multiple of 3.
      if (
        (op.close || cl.open) && (op.orig + cl.orig) % 3 === 0 &&
        (op.orig % 3 !== 0 || cl.orig % 3 !== 0)
      ) continue;
      break;
    }
    if (o < 0) {
      // No opener: a closer that cannot also open is done for good.
      if (!cl.open) delims.splice(c, 1);
      else c++;
      continue;
    }
    const opn = delims[o];
    const use = cl.ch === "~" ? 2 : opn.n >= 2 && cl.n >= 2 ? 2 : 1;
    const io = nodes.indexOf(opn);
    const ic = nodes.indexOf(cl);
    const t = cl.ch === "~" ? "strike" : use === 2 ? "strong" : "em";
    nodes.splice(io + 1, ic - io - 1, {
      t,
      mark: cl.ch.repeat(use),
      kids: nodes.slice(io + 1, ic),
    });
    opn.n -= use;
    cl.n -= use;
    // Delimiters between the pair can no longer pair with anything outside it.
    delims.splice(o + 1, c - o - 1);
    c = o + 1;
    if (opn.n === 0) {
      nodes.splice(nodes.indexOf(opn), 1);
      delims.splice(o, 1);
      c--;
    }
    if (cl.n === 0) {
      nodes.splice(nodes.indexOf(cl), 1);
      delims.splice(c, 1);
    }
  }
  return nodes;
}

// ---- Mathematics ---------------------------------------------------------------------------------
//
// ONE NODE, FOUR WAYS TO WRITE IT: a dollar each side or a backslash and a parenthesis each side,
// inline; two dollars or a backslash and a square bracket each side, display. This decides WHERE a
// formula starts and ends, and nothing else -- what the node becomes is each output's own business, and
// only the page typesets it.
//
// THE DOLLAR IS THE ONLY DELIMITER THAT CAN BE WRONG, so it is the only one with rules, and they are the
// narrow ones rather than "an even number of dollars": an opening dollar may not be followed by
// whitespace and may not be preceded by a backslash, and a closing one may not be preceded by
// whitespace. "this machine is $5 a month and that one $10" is therefore prose: the first dollar wants
// to open, and the only dollar after it that could close has a space in front of it, so there is no
// formula to find. An INLINE pair also may not cross a line ending, which is what keeps a price ending a
// line and a dollar starting the next from pairing up. TWO dollars have no tightness rule at all: a
// display formula is written on lines of its own far more often than not, so whitespace around it and new
// lines inside it are what it normally looks like.
//
// THE ONE CASE THESE RULES GET WRONG, accepted rather than fixed with more of them: two prices against
// each other -- "$5-$10" -- close on a character that is not whitespace, so "5-" reads as a formula. It
// is rare, the damage is a mangled pair of prices and nothing worse, and another rule for it would make
// the common cases harder to predict. Backslash-parenthesis typesets the same formula wherever a dollar
// is not what is meant.
//
// The backslash before a dollar is the ONE escape this parser reads (`dollarText` below): a dollar sign
// that is text and never an opener, which is how a model writes a price inside a sentence it also wants a
// formula in.

/**
 * Every math span in `s`, replaced by what `park` returns.
 *
 * A SCANNER, like `codeSpans` and `links` above, and for the same reason: the forms overlap (a display
 * pair is two dollars) so one pattern for all four would have to settle precedence anyway, and a regex
 * over model output is what the two scanners above exist to replace. Every character is visited once.
 *
 * @param {string} s
 * @param {(m: { math: string, display: boolean, raw: string }) => string} park
 */
function mathSpans(s, park) {
  const n = s.length;
  let out = "";
  let at = 0;
  let i = 0;
  while (i < n) {
    if (s[i] === BS && (s[i + 1] === "(" || s[i + 1] === "[")) {
      const display = s[i + 1] === "[";
      const j = mathBackslashClose(s, i, display);
      if (j < 0) {
        i += 2;
        continue;
      }
      const end = j + 2;
      out += s.slice(at, i) +
        park({ math: s.slice(i + 2, j).trim(), display, raw: s.slice(i, end) });
      at = i = end;
      continue;
    }
    // A DOLLAR AFTER A BACKSLASH IS THAT ESCAPE, never an opener.
    if (s[i] !== "$" || s[i - 1] === BS) {
      i++;
      continue;
    }
    const display = s[i + 1] === "$";
    const open = i + (display ? 2 : 1);
    // AN INLINE OPENING DOLLAR MUST BITE INTO TEXT: whitespace after it (or the end of the source) makes
    // it prose -- a price, a shell variable, a lone character. TWO DOLLARS ARE EXEMPT, and must be: a
    // display formula written on lines of its own puts a newline right here, which is the commonest way
    // one is written at all.
    if (!display && /\s/.test(s[open] ?? "")) {
      i++;
      continue;
    }
    const j = mathClose(s, open, display);
    if (j < 0) {
      i++;
      continue;
    }
    const end = j + (display ? 2 : 1);
    out += s.slice(at, i) + park({ math: s.slice(open, j).trim(), display, raw: s.slice(i, end) });
    at = i = end;
  }
  return out + s.slice(at);
}

/**
 * Where the closer of a backslash-parenthesis (or -bracket) span opened at `i` sits, or -1. The next one
 * of its kind closes it; an INLINE span may not cross a line ending, a display one may.
 *
 * @param {string} s
 * @param {number} i
 * @param {boolean} display
 */
function mathBackslashClose(s, i, display) {
  const j = s.indexOf(BS + (display ? "]" : ")"), i + 2);
  return j >= 0 && (display || !s.slice(i, j).includes("\n")) ? j : -1;
}

/**
 * Where the dollar that closes a span opened at `at` sits, or -1 for none. `at` is the content's first
 * character, so an empty span can never close on its own opener; an escaped dollar inside is skipped,
 * which is the LaTeX for a dollar that is not a delimiter.
 *
 * @param {string} s
 * @param {number} at
 * @param {boolean} display
 */
function mathClose(s, at, display) {
  for (let j = at; j < s.length; j++) {
    if (s[j] === "\n" && !display) return -1;
    if (s[j] === BS && s[j + 1] === "$") {
      j++;
      continue;
    }
    if (s[j] !== "$" || j === at) continue;
    // One dollar closes one dollar; two close two. Display is the only form whose closer may follow
    // whitespace, because that is what a display formula's last line looks like.
    if (display ? s[j + 1] !== "$" : /\s/.test(s[j - 1])) continue;
    return j;
  }
  return -1;
}

// ---- Inlines -------------------------------------------------------------------------------------

/**
 * What a code span, a link or a math span WAS, parked behind MARK while emphasis is read around it.
 *
 * @typedef {{ code: string, raw: string } | { label: string, href: string, image: boolean }
 *   | { math: string, display: boolean, raw: string }} Parked
 */

/**
 * Every `[label](href ...)` (or `![alt](src ...)` when `image`) in `s`, replaced by what `park` returns.
 *
 * The rule is the one these regexes stated, and `tests/markdown_parse_test.ts` holds them as the reference:
 *
 *     image  /!\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g     link  /\[([^\]]+)\]\(\s*([^)\s]+)[^)]*\)/g
 *
 * **A SCAN, because as regexes they were CUBIC.** `[^)\s]+` and `[^)]*` can both take the same characters,
 * so an unclosed destination backtracks over every split of every suffix: `"[a](".repeat(2000)` — 8 KB —
 * did not finish in 25 s, and this runs on model output in the TUI, the page, and loombot itself (`shown.ts`).
 * Nothing in the rule needs backtracking: the label ends at the FIRST `]`, the destination is the LONGEST
 * run of non-space non-`)` characters (at least one) after any run of whitespace, and the match ends at the
 * first `)` from there. Four next-index tables make each attempt O(1), so the pass is linear.
 *
 * WHITESPACE AFTER THE OPENING PAREN IS PART OF THE REFERENCE, since 2026-10-01: CommonMark allows it -- its
 * own example 481 is `[link](   /uri` newline `  "title"  )` -- and this rule did not, so the space turned
 * the reference into plain text. Xiaohu wrote `![after]( /path/shot.png)` in a reply, the page drew the
 * source text, and NOTHING was logged anywhere: loom/shown.ts only logs a refusal for a reference the parser
 * produced, and this one was never a node. One space cost a conversation's worth of pictures.
 * An EMPTY destination -- `[a]()` or `[a](  )` -- stays literal, and that is where this rule is narrower
 * than CommonMark on purpose: a destination is required here.
 *
 * @param {string} s
 * @param {boolean} image
 * @param {(p: Parked) => string} park
 */
function links(s, image, park) {
  const n = s.length;
  const nextClose = new Int32Array(n + 1).fill(n); // first "]" at or after i
  const nextParen = new Int32Array(n + 1).fill(n); // first ")" at or after i
  const nextStop = new Int32Array(n + 1).fill(n); // first ")" or whitespace at or after i
  const nextText = new Int32Array(n + 1).fill(n); // first character that is not whitespace, at or after i
  for (let i = n - 1; i >= 0; i--) {
    const ch = s[i];
    nextClose[i] = ch === "]" ? i : nextClose[i + 1];
    nextParen[i] = ch === ")" ? i : nextParen[i + 1];
    nextStop[i] = ch === ")" || /\s/.test(ch) ? i : nextStop[i + 1];
    nextText[i] = /\s/.test(ch) ? nextText[i + 1] : i;
  }
  let out = "";
  let at = 0;
  for (let p = 0; p < n; p++) {
    const lb = image ? p + 1 : p;
    if ((image && s[p] !== "!") || s[lb] !== "[") continue;
    const q = nextClose[lb + 1];
    if (q >= n || (!image && q === lb + 1) || s[q + 1] !== "(") continue;
    const d = nextText[q + 2]; // whitespace between "(" and the destination is allowed (CommonMark 481)
    if (d >= n) continue;
    const e = nextStop[d];
    if (e === d) continue; // nothing but whitespace: an empty destination stays literal
    const c = nextParen[e];
    if (c >= n) continue;
    out += s.slice(at, p) + park({ label: s.slice(lb + 1, q), href: s.slice(d, e), image });
    at = c + 1;
    p = c;
  }
  return out + s.slice(at);
}

/**
 * Trailing trims, by hand. **Not `/[ \t]+$/`**: an end-anchored regex restarts at every space of a run that
 * is NOT at the end and scans it to its end, so one 128 KB line with a long whitespace run inside it took 5 s.
 * (`/\s+$/` had the same shape; `trimEnd()` removes exactly the characters `\s` matches, and is linear.)
 *
 * @param {string} s
 */
function trimSpaceTab(s) {
  let j = s.length;
  while (j > 0 && (s[j - 1] === " " || s[j - 1] === "\t")) j--;
  return s.slice(0, j);
}

/**
 * An ATX heading's closing sequence, as `/[ \t]+#+$/` removed it: hashes at the end, preceded by at least one
 * space or tab, go together with that whitespace; hashes glued to the text stay.
 *
 * @param {string} s
 */
function closingHashes(s) {
  let j = s.length;
  while (j > 0 && s[j - 1] === "#") j--;
  if (j === s.length || j === 0 || (s[j - 1] !== " " && s[j - 1] !== "\t")) return s;
  return trimSpaceTab(s.slice(0, j));
}

/**
 * One run of inline source as a list of inlines. Code spans bind tightest, then links, then math, then
 * emphasis: each form is parked behind MARK before the next is read, so emphasis can never reach inside
 * any of them and no delimiter is read twice.
 *
 * @param {string} src
 * @returns {Inline[]}
 */
export function parseInline(src) {
  /** @type {Parked[]} */
  const parked = [];
  /** @param {Parked} p */
  const park = (p) => {
    parked.push(p);
    return MARK + (parked.length - 1) + MARK;
  };
  const s0 = src.replace(/\r\n?/g, "\n").split(MARK).join("");
  let s = "";
  let at = 0;
  for (const sp of codeSpans(s0)) {
    s += s0.slice(at, sp.start) + park({ code: sp.text, raw: s0.slice(sp.start, sp.end) });
    at = sp.end;
  }
  s += s0.slice(at);
  // Images before links, or a link would match inside every image and leave its "!" behind as text.
  s = links(s, true, park);
  s = links(s, false, park);
  // MATH LAST, AFTER THE LINKS, and that is a decision about which mistake is cheaper: a dollar sign
  // is far more common inside a URL or a link's own text than a formula is inside one, and a dollar
  // that ate half of a destination would cost the LINK. A formula written inside a link's label is
  // therefore read as the text it is, which is a formula that does not typeset -- not a broken link.
  s = mathSpans(s, park);
  return tidy(convert(emphasis(s), parked));
}

/**
 * @param {string} s
 * @param {Parked[]} parked
 */
function unpark(s, parked) {
  return s.replace(new RegExp(MARK + "(\\d+)" + MARK, "g"), (_m, n) => {
    const p = parked[Number(n)];
    return "code" in p ? p.raw : "";
  });
}

/**
 * How deep emphasis may nest in the TREE. Past it, a span is kept as its own source text (`sourceOf`).
 *
 * Not a style rule — nothing a person writes nests this far — but a bound on recursion: `convert` and all
 * three outputs walk the tree recursively, and `"*a ".repeat(6000) + "a* ".repeat(6000)` (36 KB, 6000
 * nested spans) threw `Maximum call stack size exceeded` out of `parse()`.
 */
const MAX_DEPTH = 32;

/**
 * A span's subtree as the source text it came from, WITHOUT recursion — this is what runs at the depth
 * where recursion is the problem. Code keeps its backticks; a link is its bracketed source.
 *
 * @param {ENode} root
 * @param {Parked[]} parked
 * @returns {string}
 */
function sourceOf(root, parked) {
  let out = "";
  /** @type {(ENode | string)[]} */
  const stack = [root];
  while (stack.length) {
    const n = /** @type {ENode | string} */ (stack.pop());
    if (typeof n === "string") out += n;
    else if (n.t === "text") out += n.s;
    else if (n.t === "delim") out += n.ch.repeat(n.n);
    else if (n.t === "park") {
      const p = parked[n.n];
      if ("code" in p || "math" in p) out += p.raw;
      else {out += (p.image ? "![" : "[") + unpark(p.label, parked) + "](" +
          unpark(p.href, parked) + ")";}
    } else {
      stack.push(n.mark);
      for (let k = n.kids.length - 1; k >= 0; k--) stack.push(n.kids[k]);
      stack.push(n.mark);
    }
  }
  return out;
}

/**
 * The ONE backslash escape this parser reads: a dollar that is TEXT and never an opener, which is how a
 * price sits inside a sentence that also holds a formula.
 *
 * Done HERE, on the way out, rather than on the source: a formula's own LaTeX is parked before this runs,
 * so an escaped dollar inside one reaches the renderer as the LaTeX it is -- the library understands it
 * there, and this parser has no business rewriting it.
 *
 * @param {string} s
 */
function dollarText(s) {
  return s.includes(BS + "$") ? s.split(BS + "$").join("$") : s;
}

/**
 * @param {ENode[]} nodes
 * @param {Parked[]} parked
 * @param {number} [depth]
 * @returns {Inline[]}
 */
function convert(nodes, parked, depth = 0) {
  /** @type {Inline[]} */
  const out = [];
  for (const n of nodes) {
    if (n.t === "text") out.push({ type: "text", text: dollarText(n.s) });
    else if (n.t === "delim") out.push({ type: "text", text: n.ch.repeat(n.n) });
    else if (n.t === "park") {
      const p = parked[n.n];
      if ("code" in p) out.push({ type: "code", text: p.code });
      else if ("math" in p) {
        out.push({ type: "math", text: p.math, display: p.display, raw: p.raw });
      } else {
        out.push({
          type: p.image ? "image" : "link",
          href: unpark(p.href, parked),
          children: tidy(convert(emphasis(p.label), parked, depth + 1)),
        });
      }
    } else if (depth >= MAX_DEPTH) out.push({ type: "text", text: sourceOf(n, parked) });
    else out.push({ type: n.t, children: tidy(n.kids ? convert(n.kids, parked, depth + 1) : []) });
  }
  return out;
}

/**
 * Merge adjacent text, and turn each line ending in text into a `softbreak`, dropping the spaces on
 * either side of it (CommonMark 6.13). Done after emphasis, because flanking reads the newline as the
 * whitespace it is.
 *
 * @param {Inline[]} list
 * @returns {Inline[]}
 */
function tidy(list) {
  /** @type {Inline[]} */
  const merged = [];
  for (const n of list) {
    const last = merged[merged.length - 1];
    if (n.type === "text" && last && last.type === "text") last.text += n.text;
    else if (n.type === "text") merged.push({ type: "text", text: n.text });
    else merged.push(n);
  }
  /** @type {Inline[]} */
  const out = [];
  for (const n of merged) {
    if (n.type !== "text" || !n.text.includes("\n")) {
      if (n.type !== "text" || n.text !== "") out.push(n);
      continue;
    }
    const parts = n.text.split("\n");
    parts.forEach((part, k) => {
      let t = part;
      if (k > 0) {
        out.push({ type: "softbreak" });
        t = t.replace(/^[ \t]+/, "");
      }
      if (k < parts.length - 1) t = trimSpaceTab(t);
      if (t) out.push({ type: "text", text: t });
    });
  }
  return out;
}

/**
 * The text a reader would see in some inlines, markers gone: an image's alt text (CommonMark 6.4 renders
 * `![foo *bar*](u)` with alt "foo bar"). A soft break is a space.
 *
 * @param {Inline[]} nodes
 * @returns {string}
 */
export function plainText(nodes) {
  return nodes.map((n) =>
    n.type === "text" || n.type === "code"
      ? n.text
      : n.type === "softbreak"
      ? " "
      : n.type === "math"
      ? n.raw
      : plainText(n.children)
  ).join("");
}

// ---- Blocks --------------------------------------------------------------------------------------

const FENCE = /^\s*(\x60{3,}|~{3,})(.*)$/;
const RULE = /^[ \t]*([-*_])[ \t]*(\1[ \t]*){2,}$/;
const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const QUOTE = /^[ \t]*>[ \t]?(.*)$/;
// `[ \t]`, not `\s`, after the marker: `\s` takes a no-break space, and `*\u00a0a\u00a0*` (CommonMark
// 353) is text, not a list item.
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;

/**
 * A fence opener, or null. A backtick fence whose info string holds a backtick is not a fence
 * (CommonMark 4.5) — that is how a line like ``` ```foo`` ``` stays a code span.
 *
 * @param {string} line
 */
function fenceOpen(line) {
  const m = line.match(FENCE);
  if (!m || (m[1][0] === BT && m[2].includes(BT))) return null;
  return { mark: m[1], info: m[2].trim() };
}

/**
 * One table row's cells as source text. Code spans are parked first, so a `|` inside one stays in its
 * cell; outside a span `\|` is a literal pipe. A row whose only pipes are inside spans has no cells.
 *
 * @param {string} line
 * @returns {string[]}
 */
function splitRow(line) {
  /** @type {string[]} */
  const code = [];
  const src = line.split(MARK).join("");
  let parked = "";
  let at = 0;
  for (const sp of codeSpans(src)) {
    parked += src.slice(at, sp.start) + MARK + code.length + MARK;
    code.push(src.slice(sp.start, sp.end));
    at = sp.end;
  }
  parked += src.slice(at);
  /** @param {string} s */
  const restore = (s) => s.replace(new RegExp(MARK + "(\\d+)" + MARK, "g"), (_m, i) => code[i]);
  let s = parked.trim();
  if (!s.includes("|")) return [];
  if (s.startsWith("|")) s = s.slice(1);
  if (/[^\\]\|$/.test(s) || s === "|") s = s.replace(/\|$/, "");
  return s.split(/(?<!\\)\|/).map((c) => restore(c.replace(/\\\|/g, "|")).trim());
}

/**
 * A GFM delimiter row's alignments, or null when the line is not one.
 *
 * @param {string} line
 * @returns {Align[] | null}
 */
function alignments(line) {
  const cells = splitRow(line);
  if (cells.length === 0) return null;
  /** @type {Align[]} */
  const out = [];
  for (const c of cells) {
    const m = c.match(/^(:?)-+(:?)$/);
    if (!m) return null;
    out.push(m[1] && m[2] ? "center" : m[2] ? "right" : m[1] ? "left" : null);
  }
  return out;
}

/**
 * ONE LIST, FLAT IN SOURCE ORDER, BECOMES A TREE — and this is the ONLY place an indent is read as depth.
 * The item loop above collects every item of one list in source order with the columns of whitespace
 * before its marker; nothing there compares one item's indent to another's, which is why a document
 * written "1." on every line arrived as seventeen siblings and drew 1..17.
 *
 * The rule is CommonMark's own: an item belongs to the last item it is MORE indented than, and an item at
 * the same or a shallower indent closes every deeper one. That is a stack, so this is one pass.
 *
 * **No output may re-derive this.** Three of them walk the tree (TUI, file viewer, the page) and each one
 * that compared indents of its own is how the flattening would come back; they draw `items` or they draw
 * nothing.
 *
 * An item indented DEEPER THAN ITS PARENT WITH NO MARKER IS NOT A LIST ITEM AT ALL: it never reaches here,
 * because `startsBlock` counts only an ITEM marker as a block start, so the continuation loop in the item
 * loop already took it as the parent's inline text. A wrapped paragraph therefore stays a paragraph.
 *
 * @param {ListItem[]} items
 * @returns {ListItem[]}
 */
function nestItems(items) {
  /** @type {ListItem[]} */
  const roots = [];
  /** @type {{ indent: number, item: ListItem }[]} */
  const open = [];
  for (const item of items) {
    while (open.length > 0 && open[open.length - 1].indent >= item.indent) open.pop();
    const parent = open[open.length - 1];
    if (parent) (parent.item.items ??= []).push(item);
    else roots.push(item);
    open.push({ indent: item.indent, item });
  }
  return roots;
}

/**
 * Markdown source as a document tree.
 *
 * @param {string} src
 * @returns {Document}
 */
export function parse(src) {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  /** @type {Block[]} */
  const blocks = [];

  /** @param {number} i */
  const isTable = (i) => {
    if (!lines[i].includes("|") || i + 1 >= lines.length) return null;
    const head = splitRow(lines[i]);
    const align = alignments(lines[i + 1]);
    return align && head.length > 0 && align.length === head.length ? { head, align } : null;
  };
  /** @param {number} i */
  const startsBlock = (i) => {
    const line = lines[i].trimEnd();
    return line === "" || fenceOpen(line) !== null || isTable(i) !== null || RULE.test(line) ||
      HEADING.test(line) || QUOTE.test(line) || ITEM.test(line);
  };

  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i].trimEnd();
    if (line === "") {
      i++;
      continue;
    }

    const fence = fenceOpen(line);
    if (fence) {
      const body = [];
      for (i++; i < lines.length; i++) {
        const close = lines[i].match(/^\s*(\x60{3,}|~{3,})\s*$/);
        if (close && close[1][0] === fence.mark[0] && close[1].length >= fence.mark.length) {
          i++;
          break;
        }
        body.push(lines[i]);
      }
      blocks.push({
        type: "code",
        info: fence.info,
        lang: fence.info.split(/[\s,{]/)[0],
        text: body.map((l) => l + "\n").join(""),
        line: start,
        end: i,
      });
      continue;
    }

    const table = isTable(i);
    if (table) {
      /** @type {Inline[][][]} */
      const rows = [];
      for (i += 2; i < lines.length; i++) {
        if (!lines[i].includes("|") || lines[i].trim() === "") break;
        rows.push(splitRow(lines[i]).map(parseInline));
      }
      blocks.push({
        type: "table",
        align: table.align,
        head: table.head.map(parseInline),
        rows,
        line: start,
        end: i,
      });
      continue;
    }

    if (RULE.test(line)) {
      blocks.push({ type: "rule", line: start, end: ++i });
      continue;
    }

    const h = line.match(HEADING);
    if (h) {
      const text = closingHashes(h[2]).replace(/^#+$/, "");
      blocks.push({
        type: "heading",
        level: h[1].length,
        children: parseInline(text),
        line: start,
        end: ++i,
      });
      continue;
    }

    if (QUOTE.test(line)) {
      const body = [];
      for (; i < lines.length; i++) {
        const q = lines[i].trimEnd().match(QUOTE);
        if (!q) break;
        body.push(q[1]);
      }
      blocks.push({ type: "quote", children: parseInline(body.join("\n")), line: start, end: i });
      continue;
    }

    let item = line.match(ITEM);
    if (item) {
      const ordered = /\d/.test(item[2]);
      /** @type {ListItem[]} */
      const items = [];
      while (item) {
        const indent = item[1].replace(/\t/g, "    ").length;
        const body = [item[3]];
        // A line indented past the marker that starts nothing else continues the item.
        for (i++; i < lines.length && !startsBlock(i); i++) {
          const lead = (lines[i].match(/^[ \t]*/)?.[0] ?? "").replace(/\t/g, "    ").length;
          if (lead <= indent) break;
          body.push(lines[i].replace(/^[ \t]+/, ""));
        }
        items.push({ indent, marker: item[2], children: parseInline(body.join("\n").trim()) });
        // A BLANK LINE BETWEEN ITEMS DOES NOT END THE LIST. CommonMark 5.2: the items of a list may be
        // separated by any number of blank lines and it is still ONE list -- the blank only makes it
        // LOOSE. Reading a blank as the end split one list into three, each numbering from its own first
        // item; that is why it lived so long: a document written 1. 2. 3. hides it (every list starts
        // at the number its own first item wrote) and only 1. 1. 1. shows it -- which is how a model
        // writes a list (reported 2026-10-06, the second cause of the 1. 1. 1. report). So look PAST
        // the blanks for the next item, and when there is none end the list BEFORE them: the blanks
        // then belong to no block, so the TUI still draws the gap after the list.
        //
        // Only the SAME KIND of item crosses them. A bullet after an ordered item, or a non-blank
        // line that is not an item at all (a paragraph, a heading, a quote -- CommonMark's own
        // "the indentation no longer belongs to the list"), still ends the list.
        //
        // LOOSE ITEMS ARE NOT WRAPPED IN p, AND THAT IS A DECISION, NOT AN OMISSION. The blanks make
        // the list loose, and CommonMark's own renderer wraps each loose item in a paragraph
        // (npm:commonmark@0.31.2, measured 2026-10-06: 1. a, a blank line, 1. b renders as an ol whose
        // two li each hold a p). Wrapping would need a `loose` field on this block and a paragraph
        // branch in each of the three outputs, and it would buy the TUI nothing: a paragraph and an
        // item's own text already draw the same single line there, so the wrapper is a nested block
        // with no visible effect. What it would cost is HEIGHT -- a p inside a li carries margins in
        // the file viewer and on loombot's page -- so the price of not wrapping is a loose list that
        // draws shorter than GitHub's; in the TUI its items are consecutive lines and the source's
        // blank lines between them are gone (the tree carries no per-item line). The NUMBERING,
        // which is what was reported, is identical either way.
        const after = i;
        while (i < lines.length && lines[i].trimEnd() === "") i++;
        const next = i < lines.length ? lines[i].trimEnd().match(ITEM) : null;
        if (next && /\d/.test(next[2]) === ordered) {
          item = next;
        } else {
          i = after;
          item = null;
        }
      }
      blocks.push({ type: "list", ordered, items: nestItems(items), line: start, end: i });
      continue;
    }

    const body = [lines[i].replace(/^[ \t]+/, "")];
    for (i++; i < lines.length && !startsBlock(i); i++) body.push(lines[i].replace(/^[ \t]+/, ""));
    blocks.push({
      type: "paragraph",
      children: parseInline(body.join("\n").trim()),
      line: start,
      end: i,
    });
  }
  return { type: "document", lines: lines.length, children: blocks };
}
