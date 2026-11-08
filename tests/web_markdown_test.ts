// The page's markdown parser, through the page itself: GFM tables, headings, lists and rules, emphasis
// and code spans, the CommonMark example tables, and what is NOT parsed (a non-http link, markup in
// model output, machine and notice lanes).
//
// SPLIT 2026-10-10 (board t20261009-223009-ad45): the markdown quarter of the web half of
// `loombot_disk_history_and_push_test.ts`. The parser is BUNDLED into the page's script (`client/markdown.js`
// imports it; `tools/page_build.ts` bundles it), so these drive it through the fake DOM in
// `fixtures/loombot_page.ts` rather than importing the parser directly.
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
} from "./fixtures/loombot_page.ts";

/**
 * MARKDOWN, through the real page script against the DOM fake.
 *
 * Xiaohu reported that a table "looks bad" in loombot while rendering properly in the CLI. It did: the web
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

/**
 * A NESTED LIST IS A LIST INSIDE AN `<li>` -- the page appends it to the item, which is why one more
 * `ol` in the source draws one more step of the browser's own `padding-left: 40px`. There is no list CSS
 * in the page or the app to do it (measured in Chrome 2026-10-22).
 *
 * THE ALL-1s RULE IS PER LEVEL, which is why this is worth pinning through the DOM: the outer items are
 * written 1. 2., so they keep li@value; the four `1.`s a document writes under a parent are ALL 1s, so
 * that nested list claims no numbers at all and the browser counts it 1..n from its own start.
 */
Deno.test("web markdown: a nested list is drawn inside its parent li, and all-1s restarts per level", () => {
  const doc = renderMd("1. top\n   1. sub a\n   1. sub b\n2. second\n   1. sub c");
  assertEquals(byTag(doc, "ol").length, 3, "the outer list and one per parent");
  const outer = byTag(doc, "ol")[0];
  const items = outer.children.filter((c) => c.tag === "li");
  assertEquals(
    items.length,
    2,
    "two items at the outer level, and the sub-items are not among them",
  );
  const nested = items[0].children.filter((c) => c.tag === "ol");
  assertEquals(nested.length, 1, "the sub-items are INSIDE the first li, not beside it");
  assertEquals(nested[0].children.map((c) => textOf(c)), ["sub a", "sub b"]);
  assertEquals(
    items[1].children.filter((c) => c.tag === "ol").length,
    1,
    "and one under the second",
  );
  // The all-1s rule, level by level: the outer list is not all 1s, so its items keep their numbers...
  assertEquals(items.map((li) => li.getAttribute("value")), ["1", "2"]);
  // ...while each nested level IS all 1s, so it claims nothing and the browser numbers it from 1 there.
  assertEquals(
    nested[0].children.filter((li) => (li.getAttribute("value") ?? "") !== "").length,
    0,
    "all 1s under a parent: the browser numbers 1..n THERE, not the outer count continued",
  );
  // A WRAPPED PARAGRAPH stays one item's text: no list under it.
  const wrapped = renderMd("1. a wrapped\n   continuation\n1. second");
  assertEquals(byTag(wrapped, "ol").length, 1, "one list, no nest");
  assertEquals(byTag(wrapped, "li").length, 2, "two items");
  // A soft break is kept as the NEWLINE it was in the DOM (a browser draws it as a space, which is
  // why the file viewer's own output joins it): the point here is that no list was made of it.
  assertEquals(textOf(byTag(wrapped, "li")[0]), "a wrapped\ncontinuation");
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
 * MARKDOWN STILL RENDERS, through the page's OWN parser -- the one BUNDLED into the page's script
 * (`client/markdown.js` imports it, and the build carries the module's source in with everything else), not
 * the module the test rig used to pass in.
 *
 * The bundle puts the parser's source in the page's own scope, so this is the assertion that the result is
 * a WORKING parser and not merely a text that parses: a fence and an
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
 *     - **`grep notifyWhenIdle loombot/*.ts`** finds one *comment* and no code.
 *
 * It rendered with no bold, a stray leading star, and `loombot/.ts` -- the star INSIDE the code span deleted.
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
      "- **" + B + "grep notifyWhenIdle loombot/*.ts" + B + "** finds one *comment* and no code.",
      'div(div(ul(li(strong(code("grep notifyWhenIdle loombot/*.ts"))" finds one "em("comment")" and no code."))))',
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
  const strong = renderMd("**`` `x ${await read(p)}` `` now throws**");
  assertEquals(mdShape(strong), 'div(div(div(strong(code("`x ${await read(p)}`")" now throws"))))');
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

/**
 * MATH, THROUGH THE REAL PAGE. The parser decides where a formula starts and ends
 * (tests/markdown_parse_test.ts asserts that tree); every one of these goes through the page script's own
 * KaTeX, which is INLINED into that script -- so a test that finds MathML here has proved the page really
 * carries the library and not a stub.
 *
 * Asserted on ELEMENTS, not on text: the question is whether MathML was built or the source was drawn, and
 * the two can carry the same characters.
 */
Deno.test("web markdown: every delimiter draws real MathML, and inline and display differ", () => {
  const inline = renderMd("the value is $x^2$ here");
  assertEquals(byTag(inline, "math").length, 1, "a dollar pair is a formula on the page too");
  const one = byTag(inline, "math")[0];
  assertEquals(one.getAttribute("display"), null, "an inline formula is not a display one");
  // KATEX'S OWN ANNOTATION, which is the proof that what the page handed the library was TYPESET and not
  // echoed: KaTeX writes the LaTeX it read into the element it renders.
  assertEquals(byTag(one, "annotation").map(textOf), ["x^2"]);
  assertEquals(byTag(one, "msup").length, 1, "the superscript the LaTeX asked for");
  assertEquals(byClass(inline, "math").length, 1, "and it sits in a span of the page's own");
  assertEquals(byClass(inline, "math display").length, 0);
  assertStringIncludes(textOf(inline), "the value is ");

  // THE OTHER THREE FORMS. Two dollars and a backslash-bracket are display; backslash-parenthesis is the
  // escape hatch, inline.
  for (const md of ["$$E = mc^2$$", String.raw`\[c+d\]`]) {
    const node = renderMd(md);
    assertEquals(byTag(node, "math").length, 1, md);
    assertEquals(byTag(node, "math")[0].getAttribute("display"), "block", md);
    assertEquals(byClass(node, "math display").length, 1, md);
  }
  for (const md of [String.raw`\(a+b\)`]) {
    const node = renderMd(md);
    assertEquals(byTag(node, "math").length, 1, md);
    assertEquals(byTag(node, "math")[0].getAttribute("display"), null, md);
  }

  // A DISPLAY FORMULA WRITTEN ON ITS OWN LINES, which is how one is nearly always written.
  const block = renderMd("$$\n\\int_0^1 x^2 dx\n$$");
  assertEquals(byTag(block, "math").length, 1);
  assertEquals(
    byTag(byTag(block, "math")[0], "msubsup").length,
    1,
    "the limits the LaTeX asked for",
  );

  // AND THE ESCAPED DOLLAR IS A DOLLAR: text, with the formula beside it still a formula.
  const both = renderMd(String.raw`costs \$5 and $x$`);
  assertEquals(byTag(both, "math").length, 1);
  assertStringIncludes(textOf(both), "costs $5 and ");
});

/**
 * THE SENTENCE THE DOLLAR RULES EXIST FOR, and the one that must not become a formula: two prices in one
 * line. The opening dollar wants to open and the only dollar that could close it has a space in front of it.
 */
Deno.test("web markdown: a dollar that is money draws as money", () => {
  const node = renderMd("this machine $5 a month, that one $10");
  assertEquals(byTag(node, "math").length, 0, "two prices are not a formula");
  assertEquals(byClass(node, "math").length, 0);
  assertStringIncludes(textOf(node), "this machine $5 a month, that one $10");
  // THE ONE CASE THE RULES GET WRONG IS PINNED RATHER THAN HIDDEN: two prices against each other close on
  // a character that is not whitespace. It is rare, the damage is a mangled pair of prices, and
  // backslash-parenthesis is what to write when it matters.
  const tight = renderMd("$5-$10");
  assertEquals(
    byTag(tight, "math").length,
    1,
    "a tight pair IS a formula: this is the accepted cost",
  );
});

Deno.test("web markdown: the math fence is typeset, and every other fence is still code", () => {
  const node = renderMd("```math\n\\frac{a}{b}\n```");
  assertEquals(byTag(node, "pre").length, 0, "a math fence is not drawn as a code block");
  assertEquals(byTag(node, "math").length, 1);
  assertEquals(byTag(node, "math")[0].getAttribute("display"), "block");
  assertEquals(byTag(node, "mfrac").length, 1, "KaTeX read the fraction");
  assertStringIncludes(textOf(byTag(node, "annotation")[0]), "\\frac{a}{b}");
  // NOTHING ELSE CHANGED: a text fence still draws its source, and a dollar inside it stays a dollar.
  const other = renderMd("```text\n$x$\n```");
  assertEquals(byTag(other, "pre").length, 1);
  assertEquals(byTag(other, "math").length, 0);
  assertStringIncludes(textOf(other), "$x$");
});

/**
 * THE DOOR, FROM THE OUTSIDE. KaTeX is a library fed model text, and the page puts ITS OUTPUT in the DOM
 * through DOMParser (an inert document). What must never happen is a model's characters becoming an element.
 */
Deno.test("web markdown: markup a model writes inside a formula is TEXT, never an element", () => {
  const node = renderMd("$<img src=x onerror=alert(1)>$");
  assertEquals(byTag(node, "img").length, 0, "an element a model wrote is never built");
  // It IS there, as the characters it is: KaTeX reads them as mathematical symbols, and its own annotation
  // records the source verbatim -- escaped by the library, decoded by the parser, and still text.
  assertStringIncludes(textOf(node), "<img");
  assertEquals(byTag(byTag(node, "math")[0], "annotation").map(textOf), [
    "<img src=x onerror=alert(1)>",
  ]);
});

Deno.test("web markdown: a formula KaTeX cannot survive draws its source, and the rest of the reply lives", () => {
  // MEASURED, and the reason the page's own fallback is not decoration: throwOnError answers PARSE errors,
  // and 20,000 nested braces exhaust the stack inside the library instead (a RangeError, not a ParseError).
  // Without the catch that escaped as an exception out of the page's message handler, which is every later
  // frame of the conversation.
  const deep = "{".repeat(20000);
  const node = renderMd("before $" + deep + "$ after and $y$");
  assertEquals(byTag(node, "math").length, 1, "the formula AFTER it still renders");
  assertEquals(byTag(byTag(node, "math")[0], "annotation").map(textOf), ["y"]);
  assertEquals(
    byClass(node, "katex-error").length,
    0,
    "the stack overflow never reached the library's path",
  );
  assertStringIncludes(
    textOf(node),
    "before $" + deep.slice(0, 40),
    "the source, delimiters and all",
  );
  assertStringIncludes(textOf(node), "{".repeat(200));
});
/**
 * THE PRECONDITION OF THE WHOLE DECISION: KaTeX is an upgrade to how a formula is DRAWN, it is never what
 * makes what was written SURVIVE. This is the page a browser is in the day the library is split out into a
 * second request that 404s, times out, or is blocked -- a state no other test can reach, because a page
 * that carries the library cannot be asked what it does without it. `runPage({ noKatex: true })` cuts the
 * bytes out of the script it compiles, and the rig REFUSES that switch when there is nothing to cut, so a
 * silent no-op cannot leave this test passing for the wrong reason.
 *
 * THE FALLBACK IS THE SOURCE, and the two halves differ on purpose: delimited math is the parser's raw
 * slice, delimiters and all, which is what this page drew before any of this existed; a math fence falls
 * through to the ORDINARY CODE BLOCK it was, lang chip and all.
 */
Deno.test("web markdown: a page whose KaTeX never arrived draws the source, and the reply lives", () => {
  const md = [
    "before **bold** and $x^2$ and $$x+y$$",
    "",
    "```math",
    String.raw`\frac{a}{b}`,
    "```",
    "",
    String.raw`\(a+b\) and \[c+d\]`,
    "",
    "after the formulas, still here",
  ].join("\n");
  const node = renderMd(md, { noKatex: true });
  assertEquals(byTag(node, "math").length, 0, "nothing was typeset: there is no library");
  const text = textOf(node);
  assertStringIncludes(text, "before bold and $x^2$", "the delimiters come back with the LaTeX");
  assertStringIncludes(text, "$$x+y$$", "both of the display dollars too, and its LaTeX");
  assertStringIncludes(text, String.raw`\(a+b\) and \[c+d\]`, "and the escape hatch");
  assertStringIncludes(
    text,
    "after the formulas, still here",
    "and the rest of the reply is drawn",
  );
  // THE FENCE IS THE CODE BLOCK IT WAS -- the fall-through in codeBlock, not a bare text node -- and the
  // chip is what tells a reader this was written as math.
  const pre = byTag(node, "pre");
  assertEquals(pre.length, 1, "the fence drew its pre");
  assertEquals(byClass(pre[0], "code").length, 1);
  assertStringIncludes(textOf(pre[0]), "math", "with the fence's own lang chip");
  assertStringIncludes(textOf(pre[0]), "\\frac{a}{b}", "and its LaTeX, readable");
});

Deno.test("web markdown: a formula works in a heading, a list item, a quote and a table cell", () => {
  const node = renderMd("# $x$\n\n- $y$\n\n> $z$\n\n| $a$ | b |\n|---|---|\n| 1 | 2 |");
  assertEquals(byTag(node, "math").length, 4, "one in each container");
  assertEquals(byTag(byTag(node, "h1")[0], "math").length, 1);
  assertEquals(byTag(byTag(node, "li")[0], "math").length, 1);
  assertEquals(byTag(byTag(node, "blockquote")[0], "math").length, 1);
  assertEquals(byTag(byTag(node, "tr")[0], "math").length, 1, "the header row's cell");
});

/**
 * THE ONE PLACE THIS PARSER DIVERGES FROM CommonMark AND GFM ON PURPOSE, and why.
 *
 * Xiaohu reported it on 2026-10-15 with a screenshot: `这是**"下一次发版"**的坑` came out with the
 * asterisks literal. It is not a Chinese-quote problem - the same ASCII quotes bold fine in an English
 * sentence, because there the delimiter run's OUTER side is a space. CommonMark wants whitespace or
 * punctuation outside a run whose inner side is punctuation, and an ideograph is a LETTER (`\p{Lo}`), so
 * Chinese prose - which writes no spaces between words - could never open or close there. MEASURED the
 * same day: GitHub's own renderer (`gh api -X POST /markdown`, mode gfm) renders the reported line
 * LITERAL too, so this is a divergence ON PURPOSE and not us catching up. The scripts that write no
 * spaces now flank like punctuation; `emFlank` in loom/markdown/parse.js is the whole of it.
 */
Deno.test("web markdown: bold beside CJK punctuation works, because Chinese writes no spaces", () => {
  // The reported line, then the two neighbours a person actually writes. Each is one bold node whose
  // text is the inside, so the assertion is the shape and not the pixels.
  for (
    const src of [
      '这是**"下一次发版"**的坑',
      '这是 **"下一次发版"**的坑',
      "这是**「下一次发版」**的坑",
    ]
  ) {
    const strong = byTag(renderMd(src), "strong");
    assertEquals(strong.length, 1, src);
    assertStringIncludes(textOf(strong[0]), "下一次发版");
  }
  // THE HALF THAT MUST NOT MOVE: English already writes those spaces, and the rule that made the
  // reported line literal is the rule that makes this one work.
  assertEquals(byTag(renderMd('This is **"the next release"** to ship'), "strong").length, 1);
  // AND THE OTHER HALF: no punctuation inside means the delimiter was never in question.
  assertEquals(byTag(renderMd("这是**下一次发版**的坑"), "strong").length, 1);
  // A LITERAL STAR PAIR STILL STAYS LITERAL where it should: an ideograph is not a licence to bold
  // everything. `a * b * c` is arithmetic in CommonMark and stays arithmetic in Chinese.
  assertEquals(byTag(renderMd("三 * 五 * 二"), "em").length, 0);
});
