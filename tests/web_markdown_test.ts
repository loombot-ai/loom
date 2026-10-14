// The page's markdown parser, through the page itself: GFM tables, headings, lists and rules, emphasis
// and code spans, the CommonMark example tables, and what is NOT parsed (a non-http link, markup in
// model output, machine and notice lanes).
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): the markdown quarter of the web half of
// `loomd_disk_history_and_push_test.ts`. The parser is inlined into the page script at assembly time
// (loomd/web_parser_js.ts), so these drive it through the fake DOM in `fixtures/loomd_page.ts` rather
// than importing the parser directly.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { EMPHASIS_EXAMPLES } from "./fixtures/commonmark_emphasis.ts";
import {
  byClass,
  byTag,
  El,
  mdHtml,
  mdShape,
  renderAs,
  renderMd,
  textOf,
} from "./fixtures/loomd_page.ts";

/**
 * MARKDOWN, through the real page script against the DOM fake.
 *
 * Xiaohu reported that a table "looks bad" in loomd while rendering properly in the CLI. It did: the web
 * renderer handled fenced code and inline code and NOTHING else, so a table arrived as literal pipes. This
 * covers the twelve constructs `loom/cli/markdown.ts` renders, now that the page can use regexes at all.
 *
 * Asserted on TAGS, not text: a paragraph and a table have the same text and completely different meaning.
 */
Deno.test("web markdown: a GFM table becomes a real table, with alignment from the delimiter row", () => {
  const node = renderMd("| a | b | c |\n|---|---:|:--:|\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |");
  const tables = byTag(node, "table");
  assertEquals(tables.length, 1, "a delimiter row makes the line above it a header");
  assertEquals(byTag(node, "tr").length, 3, "header plus two body rows");
  assertEquals(byTag(node, "th").length, 3);
  assertEquals(byTag(node, "td").length, 6);
  // The browser does the layout, so alignment is just text-align — this is the whole reason the web version
  // is smaller than the terminal one, which has to measure and pad.
  const lastRow = byTag(node, "tr")[2];
  assertEquals(lastRow.children.map((c) => c.style.textAlign ?? ""), ["", "right", "center"]);

  // AND IT SITS IN A SCROLL CONTAINER OF ITS OWN (reported 2026-10-01, from a phone: a table too wide for the
  // screen was squeezed into it, every cell wrapping onto three lines). The wrapper is what scrolls and what
  // carries the width cap; the table keeps the width its columns ask for inside it. A PARENT assertion,
  // because one element cannot do both -- that is the trap web_test.ts pins in the CSS.
  // MUTANT: return the table itself from tableEl. Fails here.
  const wraps = byClass(node, "tablewrap");
  assertEquals(wraps.length, 1, "one scroll container for the one table");
  assertEquals(wraps[0].children.length, 1, "holding just the table");
  assertEquals(wraps[0].children[0], tables[0], "the very table measured above");
});

Deno.test("web markdown: a line of pipes WITHOUT a delimiter row stays prose", () => {
  // The delimiter is what makes a table; pipes alone are a paragraph. Getting this wrong turns any sentence
  // containing a pipe into a one-row table.
  //
  // TWO LINES, deliberately. The first version of this test passed a single line — and the table branch is
  // guarded by `i + 1 < lines.length`, so it was never even reached: the test proved nothing, and a mutant
  // that removed the delimiter check survived it. A following line is what forces the check to run.
  const node = renderMd("this | that | other\nand a second line | with pipes");
  assertEquals(byTag(node, "table").length, 0, "only a delimiter row may create a table");
  // And a table that IS valid still works two lines in, so this is not passing by refusing everything.
  const real = renderMd("intro\n\n| a | b |\n|---|---|\n| 1 | 2 |");
  assertEquals(byTag(real, "table").length, 1);
});

Deno.test("web markdown: headings, lists, blockquote and rule all get their own element", () => {
  const node = renderMd(
    "# h one\n## h two\n\n- a\n- b\n\n1. one\n2. two\n\n> quoted\n> more\n\n---\n",
  );
  assertEquals(byTag(node, "h1").length, 1);
  assertEquals(byTag(node, "h2").length, 1);
  assertEquals(byTag(node, "ul").length, 1);
  assertEquals(byTag(node, "ol").length, 1);
  // Consecutive items merge into ONE list rather than one list each.
  assertEquals(byTag(node, "li").length, 4);
  assertEquals(byTag(node, "blockquote").length, 1);
  assertEquals(byTag(node, "hr").length, 1);
});

/**
 * A NUMBER THE MODEL CHOSE IS A REFERENCE, NOT A STYLE (Xiaohu, 2026-10-12). A list written 1. 4. 2. is a
 * deliberate order, and the prose around it points at those numbers, so drawing it 1. 2. 3. makes the page
 * point at the wrong item. A list written ALL 1s is the lazy convention instead, and numbering it is what
 * its writer wanted -- so all 1s goes to the browser (which numbers 1..n) and any other numbering is kept
 * verbatim. It replaces the start= attribute this used to set: "3. 4. 5." drew as 1. 2. 3. without it
 * (Xiaohu, 2026-10-06), and value on the first item still says where the list begins.
 */
Deno.test("web markdown: a list keeps the numbers it was written with, and all-1s is the browser\u2019s", () => {
  const ones = renderMd("1. a\n1. b\n1. c");
  assertEquals(byTag(ones, "ol").length, 1, "one list");
  assertEquals(byTag(ones, "li").length, 3, "three items, numbered by the browser");
  assertEquals(
    byTag(ones, "ol")[0].getAttribute("start"),
    null,
    "a list written all 1s needs no attribute",
  );
  assertEquals(
    byTag(ones, "li").filter((li) => (li.getAttribute("value") ?? "") !== "").length,
    0,
    "and none of its items claims a number",
  );
  // THE CASE THAT MATTERS: 1. 4. 2. is four, then two, and every number is kept exactly.
  const mixed = renderMd("1. a\n4. b\n2. c");
  assertEquals(byTag(mixed, "ol")[0].getAttribute("start"), null);
  assertEquals(byTag(mixed, "li").map((li) => li.getAttribute("value")), ["1", "4", "2"]);
  assertEquals(byTag(mixed, "li").map(textOf), ["a", "b", "c"]);
  // A list that starts away from 1 is kept the same way, since value on the first item sets the start.
  const three = renderMd("3. a\n7. b\n9. c");
  assertEquals(byTag(three, "ol")[0].getAttribute("start"), null);
  assertEquals(byTag(three, "li").map((li) => li.getAttribute("value")), ["3", "7", "9"]);
  // 0 is a number a person means, so it is kept and not dropped along with the 1.
  assertEquals(byTag(renderMd("0. a\n0. b"), "li").map((li) => li.getAttribute("value")), [
    "0",
    "0",
  ]);
  // An unordered list stays a ul and gets no attribute at all.
  const ul = renderMd("- a\n- b");
  assertEquals(byTag(ul, "ul").length, 1, "still an unordered list");
  assertEquals(byTag(ul, "ol").length, 0);
  assertEquals(byTag(ul, "ul")[0].getAttribute("start"), null);
});

Deno.test("web markdown: bold, italic, strike and links", () => {
  const node = renderMd("**b** and *i* and ~~s~~ and [t](https://e.com/x)");
  assertEquals(byTag(node, "strong").length, 1);
  assertEquals(byTag(node, "em").length, 1);
  assertEquals(byTag(node, "s").length, 1);
  const links = byTag(node, "a");
  assertEquals(links.length, 1);
  assertEquals(links[0].getAttribute("href"), "https://e.com/x");
});

/**
 * MARKDOWN STILL RENDERS, through the page's OWN parser -- the one INLINED into the page's script at
 * assembly time (loomd/web_parser_js.ts), not the module the test rig used to pass in.
 *
 * The assembly strips the parser's export keywords and puts its source in a scope of its own, so this is
 * the assertion that the result is a WORKING parser and not merely a text that parses: a fence and an
 * http link come out as the elements the renderer is supposed to build.
 */
Deno.test("web markdown: a fence and a link render through the page's inlined parser", () => {
  const node = renderMd("```js\nconst x = 1; // note\n```\n\nsee [docs](https://e.com/x)");
  const pre = byTag(node, "pre");
  assertEquals(pre.length, 1, "a fence is a pre");
  assertEquals(pre[0].className, "code");
  assertEquals(byTag(pre[0], "span")[0].className, "lang");
  assertEquals(
    byTag(pre[0], "span")[0].textContent,
    "js",
    "the fence's own language, on the block",
  );
  const code = byTag(pre[0], "code");
  assertEquals(code.length, 1);
  // The fence's MARKERS are gone and its text is there, as text nodes and token spans.
  const text = (e: El): string => e.children.length ? e.children.map(text).join("") : e.textContent;
  assertStringIncludes(text(code[0]), "const x = 1;", "the code, not the backticks");
  assert(!text(code[0]).includes("```"), "no fence markers survive");
  assert(byTag(pre[0], "span").length > 1, "the highlighter tokenised it into spans");
  const links = byTag(node, "a");
  assertEquals(links.length, 1, "the link is an anchor");
  assertEquals(links[0].getAttribute("href"), "https://e.com/x");
});

/**
 * The three ordering traps `loom/cli/markdown.ts` already paid for.
 *
 * Each is invisible until it corrupts output. CORRECTED 2026-09-24: these used to be credited to the
 * ALTERNATION ORDER of a single scan, and that claim was false -- see the table-driven test below, where a
 * FAILED `**` left a lone `*` to the LEFT of a code span and emphasis won on leftmost matching. `inlineInto`
 * now parks code spans and links behind a sentinel first, which is what actually keeps emphasis out of them.
 */
Deno.test("web markdown: emphasis never reaches inside code or a url, and spaced stars are not italic", () => {
  // 1. An underscore inside a code span is not italics — and neither is a STAR, which is the case that
  // catches the ** branch being reordered ahead of the code branch.
  const stars2 = renderMd("use `a**b**c` here");
  assertEquals(byTag(stars2, "strong").length, 0, "bold must not be found inside a code span");
  assertEquals(byTag(stars2, "code")[0].textContent, "a**b**c");
  const code = renderMd("use `snake_case_name` here");
  assertEquals(byTag(code, "em").length, 0, "emphasis must not see inside a code span");
  assertEquals(byTag(code, "code")[0].textContent, "snake_case_name");

  // 2. A url's underscores are not italics, and the href survives whole.
  const link = renderMd("see [docs](https://e.com/a_b_c) now");
  assertEquals(byTag(link, "em").length, 0, "emphasis must not see inside a url");
  assertEquals(byTag(link, "a")[0].getAttribute("href"), "https://e.com/a_b_c");

  // 3. `a * b * c` is arithmetic, not italics — the non-space lookahead is what makes that true.
  const stars = renderMd("a * b * c");
  assertEquals(byTag(stars, "em").length, 0, "a star followed by a space cannot open emphasis");
});

/**
 * THE PRECEDENCE RULE, TABLE-DRIVEN: a code span binds tighter than emphasis, which is CommonMark and was not
 * what this renderer did.
 *
 * Reported by Xiaohu 2026-09-24, as a list item whose bold wrapped a code span containing a star:
 *
 *     - **`grep notifyWhenIdle loomd/*.ts`** finds one *comment* and no code.
 *
 * It rendered with no bold, a stray leading star, and `loomd/.ts` -- the star INSIDE the code span deleted.
 * The old single scan's bold branch could not cross that star ([^*]), so `**` never matched at the item's
 * first star; one character later the ITALIC branch did, opening to the LEFT of the code span and closing on
 * the star inside it, and leftmost matching handed emphasis a code span it had swallowed. `inlineInto` now
 * parks code spans and links behind a private-use sentinel before any delimiter is looked for.
 *
 * A TABLE, because the risk in this fix is repairing one input and breaking three.
 *
 * `***both***` USED to be pinned as `*<strong>both</strong>*`, the regex renderer's limitation. Since the
 * delimiter-run algorithm (2026-09-25, nested emphasis) it is CommonMark's `<em><strong>both</strong></em>`
 * (spec example 467); the full 6.2 table is its own test below.
 *
 * MUTANTS of the REGEX renderer this table was written against (2026-09-24), all four confirmed to fail it: the old single-scan regex restored; the italic branch's
 * non-space lookahead removed; the bold branch's [^*] made a lazy .+?; and `parked` dropped from one
 * `emphInto` recursion, which leaks the sentinel into the text.
 */
Deno.test("web markdown: a code span binds tighter than emphasis, across a table of inline cases", () => {
  /** tag(text, children) -- a paragraph and a table have the same text, so the SHAPE is the claim. */
  const shape = (e: El): string =>
    e.tag === "#text" ? JSON.stringify(e.textContent) : e.tag + "(" +
      (e.textContent ? JSON.stringify(e.textContent) : "") + e.children.map(shape).join("") + ")";
  const B = "`"; // a backtick, named so the sources below stay readable
  const cases: [string, string, string][] = [
    [
      "the reported case: bold wrapping a code span whose content holds a star",
      "- **" + B + "grep notifyWhenIdle loomd/*.ts" + B + "** finds one *comment* and no code.",
      'div(div(ul(li(strong(code("grep notifyWhenIdle loomd/*.ts"))" finds one "em("comment")" and no code."))))',
    ],
    ["bold", "**bold**", 'div(div(div(strong("bold"))))'],
    ["italic", "*italic*", 'div(div(div(em("italic"))))'],
    ["a code span", B + "code" + B, 'div(div(div(code("code"))))'],
    [
      "underscores inside a code span are not italics",
      "x " + B + "_underscores_" + B + " y",
      'div(div(div("x "code("_underscores_")" y")))',
    ],
    [
      "stars inside a code span are not bold",
      "x " + B + "a**b**c" + B + " y",
      'div(div(div("x "code("a**b**c")" y")))',
    ],
    ["a * b * c is arithmetic, not italics", "a * b * c", 'div(div(div("a * b * c")))'],
    [
      "***both*** is em wrapping strong, CommonMark example 467",
      "***both***",
      'div(div(div(em(strong("both")))))',
    ],
    ["strikethrough", "~~strike~~", 'div(div(div(s("strike"))))'],
    [
      "a url whose path holds an underscore keeps it, and is not italicised",
      "see [docs](https://e.com/a_b_c) now",
      'div(div(div("see "a("docs")" now")))',
    ],
    ["bold wrapping a link", "**[t](https://e.com/x)**", 'div(div(div(strong(a("t")))))'],
    [
      "bold SPANNING a code span, which the parked sentinel must not break",
      "**a " + B + "b" + B + " c**",
      'div(div(div(strong("a "code("b")" c"))))',
    ],
  ];
  for (const [name, src, want] of cases) {
    const node = renderMd(src);
    assertEquals(shape(node), want, name);
    // The sentinel is an implementation detail; a single one on screen is a rendering bug of its own.
    assert(!textOf(node).includes("\uE000"), name + ": no sentinel reached the text");
  }
  // THE PROPERTY THE BUG VIOLATED, asserted on its own and against the SOURCE rather than a literal: a code
  // span's text is the bytes between its backticks, whatever emphasis surrounds it.
  for (const [name, src] of cases) {
    const want = [...src.matchAll(new RegExp(B + "([^" + B + "]+)" + B, "g"))].map((m) => m[1]);
    assertEquals(
      byTag(renderMd(src), "code").map((c) => c.textContent),
      want,
      name + ": every code span holds the source between its backticks, byte for byte",
    );
  }
  // And the URL survives whole, which the shape above cannot show.
  assertEquals(
    byTag(renderMd("see [docs](https://e.com/a_b_c) now"), "a")[0].getAttribute("href"),
    "https://e.com/a_b_c",
  );
});
Deno.test("web markdown: markup in model output is TEXT — the DOM output builds nodes, never parses HTML", () => {
  // The parser hands the DOM output plain strings, and the DOM output only ever sets textContent or makes a
  // text node. So a tag in a label, in emphasis, in a heading, in a cell or in a code span stays visible text.
  const md =
    "# <img src=x onerror=alert(1)>\n\n**<script>alert(1)</script>** [<b>x</b>](https://e.com) `<i>`\n\n" +
    "| <u>h</u> |\n|---|\n| <s>c</s> |";
  const node = renderMd(md);
  for (const tag of ["script", "img", "b", "i", "u"]) assertEquals(byTag(node, tag).length, 0, tag);
  const text = textOf(node);
  for (
    const raw of [
      "<img src=x onerror=alert(1)>",
      "<script>alert(1)</script>",
      "<b>x</b>",
      "<i>",
      "<u>h</u>",
    ]
  ) {
    assertStringIncludes(text, raw);
  }
  // The structure around the text is still real: strong, the link, the inline code and the table.
  assertEquals(byTag(node, "strong").length, 1);
  assertEquals(byTag(node, "a").length, 1);
  assertEquals(byTag(node, "table").length, 1);
  // A soft line break is part of its text node, not a node of its own: the paragraph reads as it was written.
  assertEquals(mdShape(renderMd("a\nb *c*")), 'div(div(div("a\\nb "em("c"))))');
});

Deno.test("web markdown: a non-http link is rendered as TEXT, never as an href", () => {
  // This renders MODEL OUTPUT, so a javascript: url is the one injection a DOM-building renderer can still
  // let through. Anything that is not http(s) stays visible text.
  for (const bad of ["javascript:alert(1)", "data:text/html,<b>x", "vbscript:x"]) {
    const node = renderMd("click [here](" + bad + ")");
    assertEquals(byTag(node, "a").length, 0, bad + " must not become a link");
  }
});

Deno.test("web markdown: the reported double-backtick span, in strong and in a table cell", () => {
  // The two lines of the reply that showed it, verbatim.
  const strong = renderMd("**`` `x ${attach(p)}` `` now throws**");
  assertEquals(mdShape(strong), 'div(div(div(strong(code("`x ${attach(p)}`")" now throws"))))');
  const table = renderMd(
    "| form | before | after |\n|---|---|---|\n" +
      "| `` `chart: ${f(p)}` `` | works | throws, naming the list form (0 real call sites) |",
  );
  const tds = byTag(table, "td");
  assertEquals(tds.length, 3, "one body row of three cells");
  assertEquals(mdShape(tds[0]), 'td(code("`chart: ${f(p)}`"))');
  assertEquals(textOf(tds[1]), "works");
  assertEquals(textOf(tds[2]), "throws, naming the list form (0 real call sites)");
});

Deno.test("web markdown: CommonMark 6.1 code-span examples", () => {
  // [spec example number, source, shape of the paragraph]. 344 and 346 are skipped: they are about raw HTML
  // and autolinks winning over a code span, and this renderer has neither.
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [number, string, string][] = [
    [328, "`foo`", P('code("foo")')],
    [329, "`` foo ` bar ``", P('code("foo ` bar")')],
    [330, "` `` `", P('code("``")')],
    [331, "`  ``  `", P('code(" `` ")')],
    [332, "` a`", P('code(" a")')],
    [333, "`\u00a0b\u00a0`", P('code("\u00a0b\u00a0")')],
    [334, "` `\n`  `", P('code(" ")"\\n"code("  ")')],
    [335, "``\nfoo\nbar  \nbaz\n``", P('code("foo bar   baz")')],
    [336, "``\nfoo \n``", P('code("foo ")')],
    [337, "`foo   bar \nbaz`", P('code("foo   bar  baz")')],
    [338, "`foo\\`bar`", P('code("foo\\\\")"bar`"')],
    [339, "``foo`bar``", P('code("foo`bar")')],
    [340, "` foo `` bar `", P('code("foo `` bar")')],
    [341, "*foo`*`", P('"*foo"code("*")')],
    [342, "[not a `link](/foo`)", P('"[not a "code("link](/foo")")"')],
    [343, '`<a href="foo`">`', P('code("<a href=\\"foo")"\\">`"')],
    [345, "`<https://foo.bar.`baz>`", P('code("<https://foo.bar.")"baz>`"')],
    [347, "```foo``", P('"```foo``"')],
    [348, "`foo", P('"`foo"')],
    [349, "`foo``bar``", P('"`foo"code("bar")')],
  ];
  for (const [n, src, want] of cases) {
    const node = renderMd(src);
    assertEquals(mdShape(node), want, "CommonMark example " + n + ": " + JSON.stringify(src));
    assert(!textOf(node).includes("\uE000"), n + ": no sentinel reached the text");
  }
});

Deno.test("web markdown: a code span binds tighter than emphasis and links, at any run length", () => {
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [string, string, string][] = [
    [
      "the brief's case: the star inside the span is not a delimiter",
      "*a`*`b*",
      P('em("a"code("*")"b")'),
    ],
    ["the same at run length two", "*a`` * ``b*", P('em("a"code("*")"b")')],
    [
      "a span wrapping link syntax is code, not a link",
      "``[t](https://e.com/x)``",
      P('code("[t](https://e.com/x)")'),
    ],
    [
      "a span inside link text holding a ]",
      "[a `]` b](https://e.com/x)",
      P('a("a "code("]")" b")'),
    ],
    [
      "a span swallowing a link's url breaks the link",
      "[a](https://e.com/`x)`",
      P('"[a](https://e.com/"code("x)")'),
    ],
    ["a span wholly inside a url stays part of it", "[a](https://e.com/`x`)", P('a("a")')],
    [
      "bold spanning a double-backtick span with a lone backtick inside",
      "**a `` ` `` b**",
      P('strong("a "code("`")" b")'),
    ],
    ["an unmatched run is literal and a later span still opens", "``a `b`", P('"``a "code("b")')],
  ];
  for (const [name, src, want] of cases) {
    assertEquals(mdShape(renderMd(src)), want, name);
  }
  assertEquals(
    byTag(renderMd("[a](https://e.com/`x`)"), "a")[0].getAttribute("href"),
    "https://e.com/`x`",
  );
});

/**
 * NESTED EMPHASIS, reported by Xiaohu 2026-09-25 as one line of an agent reply (BT is a backtick):
 *
 *     - **BTattachBT is for what a model must *see*, not for any file.** That means images and PDFs, recognised
 *
 * rendered as a stray star, an italic run from the SECOND star of the opening ** to the star before see, and
 * a second italic to the star after it. Bold was a regex whose content class was [^*], so it could not hold
 * the *see* inside it and never matched; the italic branch then paired stars one at a time. The list, the
 * code span and the trailing .** were all innocent: the bare paragraph fails identically.
 */
Deno.test("web markdown: the reported line, emphasis nested inside strong", () => {
  const line =
    "**`attach` is for what a model must *see*, not for any file.** That means images and PDFs, recognised";
  const inner = 'strong(code("attach")" is for what a model must "em("see")", not for any file.")' +
    '" That means images and PDFs, recognised"';
  assertEquals(
    mdShape(renderMd("- " + line)),
    "div(div(ul(li(" + inner + "))))",
    "inside a list item",
  );
  assertEquals(mdShape(renderMd(line)), "div(div(div(" + inner + ")))", "as a bare paragraph");
});

Deno.test("web markdown: a code span beside a delimiter flanks as the punctuation it replaced", () => {
  // The sentinel stands where a backtick stood, and a backtick is punctuation to 6.2's flanking rules. Checked
  // against the reference parser's rule: foo**BTxBT** is literal (a ** after a letter and before punctuation
  // is not left-flanking), and BTxBT_foo_ is emphasis (an _ after punctuation may open).
  const B = "\x60";
  assertEquals(
    mdShape(renderMd("foo**" + B + "x" + B + "**")),
    'div(div(div("foo**"code("x")"**")))',
  );
  assertEquals(mdShape(renderMd(B + "x" + B + "_foo_")), 'div(div(div(code("x")em("foo"))))');
});

Deno.test("web markdown: CommonMark 6.2 emphasis examples", () => {
  // The fixture names what is skipped and why. This renderer follows only http(s) links, so the spec's
  // relative /url is rewritten to an absolute one on both sides; nothing else is changed. 353 (NBSP-a-NBSP
  // between stars) is no longer skipped: the old list marker took the NBSP as a bullet; the parser does not.
  const abs = (s: string) =>
    s.replaceAll("(/url)", "(https://e.com/url)").replaceAll('"/url"', '"https://e.com/url"');
  const failed: string[] = [];
  for (const [n, md, html] of EMPHASIS_EXAMPLES) {
    const para = renderMd(abs(md)).children[0].children[0];
    const got = para.children.map(mdHtml).join("");
    if (got !== abs(html)) {
      failed.push(n + ": " + JSON.stringify(md) + "\n   want " + abs(html) + "\n   got  " + got);
    }
  }
  assertEquals(failed, [], failed.length + " of " + EMPHASIS_EXAMPLES.length + " examples differ");
});

Deno.test("web markdown: a pipe inside a code span does not split a table cell", () => {
  const table = renderMd(
    "| expr | note |\n|---|---|\n| `a | b` | one |\n| `` x|`|y `` | two |\n| a \\| b | escaped |",
  );
  const rows = byTag(table, "tr").slice(1);
  assertEquals(rows.map((r) => r.children.length), [2, 2, 2], "every body row keeps two cells");
  assertEquals(mdShape(rows[0].children[0]), 'td(code("a | b"))');
  assertEquals(mdShape(rows[1].children[0]), 'td(code("x|`|y"))');
  // GFM's own escape for a pipe in a cell, outside any span.
  assertEquals(textOf(rows[2].children[0]), "a | b");
  // And a row whose only pipes are inside a span is not a table row at all.
  assertEquals(byTag(renderMd("`a | b`\n|---|---|"), "table").length, 0);
});

/**
 * MARKDOWN IS THE AGENT REPLY ONLY. Every other kind renders as literal text.
 *
 * Asked for by Xiaohu 2026-09-23: "no need to apply markdown syntax to the tool call/results/notification
 * (gray out text) on web UI. markdown format should only be applied to loom response." renderItem called
 * textNodes for EVERY text block regardless of kind, so a tool result containing pipes became a table and
 * one containing stars went bold — machinery output was reformatted as prose.
 *
 * On TAGS, not text, for the reason above: a paragraph and a table have the same text. And the literal text
 * has to SURVIVE, or this would also pass for a renderer that dropped the block altogether.
 */
Deno.test("web markdown: only the agent reply is parsed, machine/notice/you stay literal", () => {
  const md = [
    "| a | b |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "# heading",
    "",
    "**bold** and *italic* and " + "`code`" + " and [x](https://e.com)",
    "",
    "- item one",
  ].join("\n");
  // THE CONTROL, first: the agent still gets all of it. Without this the assertions below would also pass
  // against a renderer that had stopped parsing markdown anywhere at all.
  const agent = renderAs("agent", md);
  for (const tag of ["table", "h1", "strong", "em", "code", "ul", "a"]) {
    assertEquals(byTag(agent, tag).length, 1, tag + " is still built for the agent");
  }
  for (const kind of ["machine", "notice", "you"]) {
    const node = renderAs(kind, md);
    for (
      const tag of ["table", "tr", "th", "td", "h1", "strong", "em", "code", "pre", "ul", "li", "a"]
    ) {
      assertEquals(byTag(node, tag).length, 0, "<" + tag + "> must not be built for kind " + kind);
    }
    // NOT PARSED rather than not rendered: every character the model sent is still on screen.
    const text = textOf(node);
    for (const lit of ["| a | b |", "# heading", "**bold**", "*italic*", "- item one"]) {
      assertStringIncludes(text, lit, lit + " survives verbatim for kind " + kind);
    }
    // The turn markers ("» " for you, "···  " for machine) are ".inner > :first-child::before" rules, and
    // CSS structural pseudo-classes do not count text nodes — so the plain text must stay inside an
    // ELEMENT or both markers silently vanish. A bare createTextNode here would have done exactly that.
    assertEquals(node.children[0].className, "inner");
    assertEquals(
      node.children[0].children[0].className,
      "para",
      "the marker hangs on an element child, never on a text node",
    );
  }
});

Deno.test("web markdown: an image is drawn as it was before the shared parser, a '!' and its link", () => {
  // Image-design step 4 will draw pictures here; until then this is main's behaviour, node for node: the
  // link inside the image (an http(s) one an anchor, any other its source text) after a literal "!".
  const P = (s: string) => "div(div(div(" + s + ")))";
  const cases: [string, string][] = [
    ["see ![a pic](https://e.com/p.png) here", P('"see !"a("a pic")" here"')],
    ["![](https://e.com/p.png)", P('"![](https://e.com/p.png)"')],
    ["![rel](shot.png)", P('"!""[rel](shot.png)"')],
    ["![x](javascript:alert)", P('"!""[x](javascript:alert)"')],
    ["**b ![i](https://e.com/i.png) b**", P('strong("b !"a("i")" b")')],
  ];
  for (const [md, want] of cases) assertEquals(mdShape(renderMd(md)), want, md);
  assertEquals(byTag(renderMd("![x](https://e.com/x.png)"), "img").length, 0, "no <img> yet");
});
