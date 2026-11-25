// The ONE markdown parser, tested on its TREE (loom/markdown/parse.js). Conformance lives here, once:
// CommonMark 6.1 (code spans) and 6.2 (emphasis) are asserted against the parser, and each output's own
// test file checks only what that output does with a tree. The HTML below is CommonMark's own reference
// rendering of a tree (softbreak as a newline, `&"<>` escaped) so the spec's examples compare verbatim;
// it is a test oracle, not one of the three outputs.
import { assert, assertEquals } from "@std/assert";
import { type Inline, parse, parseInline, plainText } from "../loom/markdown/parse.js";
import { EMPHASIS_EXAMPLES, SKIPPED } from "./fixtures/commonmark_emphasis.ts";

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
    '"',
    "&quot;",
  );
function html(list: Inline[]): string {
  return list.map((n) => {
    if (n.type === "text") return esc(n.text);
    if (n.type === "softbreak") return "\n";
    if (n.type === "code") return "<code>" + esc(n.text) + "</code>";
    // A formula has no HTML of its own here: this oracle compares the SPEC'S examples, and the one thing
    // it can say about math is which LaTeX the node carries and whether it asked for display.
    if (n.type === "math") {
      return (n.display ? '<math display="block">' : "<math>") + esc(n.text) + "</math>";
    }
    if (n.type === "link") return '<a href="' + esc(n.href) + '">' + html(n.children) + "</a>";
    if (n.type === "image") {
      return '<img src="' + esc(n.href) + '" alt="' + esc(plainText(n.children)) + '" />';
    }
    const tag = n.type === "strike" ? "del" : n.type;
    return "<" + tag + ">" + html(n.children) + "</" + tag + ">";
  }).join("");
}
/** The one paragraph a source parses to, as CommonMark HTML without the <p>. */
function para(md: string): string {
  const doc = parse(md);
  assertEquals(doc.children.length, 1, JSON.stringify(md) + " is one block");
  const b = doc.children[0];
  assert(b.type === "paragraph", JSON.stringify(md) + " is a paragraph, not a " + b.type);
  return html(b.children);
}

Deno.test("parse: CommonMark 6.1 code spans, including the ones that cross a line", () => {
  // 344 and 346 are skipped: raw HTML and an autolink winning over a code span, neither of which this
  // parser reads. 334-337 cross a line: the old TUI and viewer never saw a whole paragraph, the tree does.
  const cases: [number, string, string][] = [
    [328, "`foo`", "<code>foo</code>"],
    [329, "`` foo ` bar ``", "<code>foo ` bar</code>"],
    [330, "` `` `", "<code>``</code>"],
    [331, "`  ``  `", "<code> `` </code>"],
    [332, "` a`", "<code> a</code>"],
    [333, "`\u00a0b\u00a0`", "<code>\u00a0b\u00a0</code>"],
    [334, "` `\n`  `", "<code> </code>\n<code>  </code>"],
    [335, "``\nfoo\nbar  \nbaz\n``", "<code>foo bar   baz</code>"],
    [336, "``\nfoo \n``", "<code>foo </code>"],
    [337, "`foo   bar \nbaz`", "<code>foo   bar  baz</code>"],
    [338, "`foo\\`bar`", "<code>foo\\</code>bar`"],
    [339, "``foo`bar``", "<code>foo`bar</code>"],
    [340, "` foo `` bar `", "<code>foo `` bar</code>"],
    [341, "*foo`*`", "*foo<code>*</code>"],
    [342, "[not a `link](/foo`)", "[not a <code>link](/foo</code>)"],
    [343, '`<a href="foo`">`', "<code>&lt;a href=&quot;foo</code>&quot;&gt;`"],
    [345, "`<https://foo.bar.`baz>`", "<code>&lt;https://foo.bar.</code>baz&gt;`"],
    [347, "```foo``", "```foo``"],
    [348, "`foo", "`foo"],
    [349, "`foo``bar``", "`foo<code>bar</code>"],
  ];
  const failed = cases.filter(([, md, want]) => para(md) !== want)
    .map(([n, md, want]) => n + ": " + JSON.stringify(md) + " want " + want + " got " + para(md));
  assertEquals(failed, []);
  // A code span binds tighter than emphasis, at run length one and two.
  assertEquals(para("*a`*`b*"), "<em>a<code>*</code>b</em>");
  assertEquals(para("*a`` * ``b*"), "<em>a<code>*</code>b</em>");
});

Deno.test("parse: CommonMark 6.2 emphasis, every example the fixture does not skip", () => {
  // 353 (a no-break space either side of a star) is NOT skipped here: it was skipped by all three old
  // renderers because their list marker took `\s` after a star. The parser takes a space or a tab.
  const failed: string[] = [];
  let n0 = 0;
  for (const [n, md, want] of EMPHASIS_EXAMPLES) {
    if (SKIPPED.includes(n)) continue;
    n0++;
    const got = para(md);
    if (got !== want) {
      failed.push(n + ": " + JSON.stringify(md) + "\n   want " + want + "\n   got  " + got);
    }
  }
  assertEquals(failed, [], failed.length + " of " + n0 + " differ");
  assert(n0 > 120, "the fixture was read: " + n0);
});

Deno.test("parse: the two reported lines of 2026-09-25", () => {
  assertEquals(
    para("**`` `x ${await read(p)}` `` now throws**"),
    "<strong><code>`x ${await read(p)}`</code> now throws</strong>",
  );
  assertEquals(
    para("**`attach` is for what a model must *see*, not for any file.** That means"),
    "<strong><code>attach</code> is for what a model must <em>see</em>, not for any file.</strong>" +
      " That means",
  );
  const doc = parse(
    "| form | before |\n|---|---|\n| `` `chart: ${show(p)}` `` | works |\n| `` x|`|y `` | 2 |",
  );
  const t = doc.children[0];
  assert(t.type === "table");
  assertEquals(t.rows.map((r) => r.map(html)), [
    ["<code>`chart: ${show(p)}`</code>", "works"],
    ["<code>x|`|y</code>", "2"],
  ]);
});

Deno.test("parse: a code span beside a delimiter flanks as the punctuation it replaced", () => {
  // Checked against npm:commonmark@0.31.2: foo**BTxBT** is literal, BTxBT_foo_ is emphasis.
  assertEquals(para("foo**`x`**"), "foo**<code>x</code>**");
  assertEquals(para("`x`_foo_"), "<code>x</code><em>foo</em>");
});

Deno.test("parse: blocks, with the line each starts and ends on", () => {
  const src = [
    "# Title ##", //          0
    "", //                    1
    "para one", //            2
    "  continues *here*", //  3
    "```ts title", //         4
    "const x = **1**;", //    5
    "```", //                 6
    "| a | b | c |", //       7
    "|:--|--:|:-:|", //       8
    "| 1 | `x | y` | p \\| q |", // 9
    "> quoted", //            10
    "> more", //              11
    "---", //                 12
    "- one", //               13
    "  still one", //         14
    "- two", //               15
    "1. first", //            16
    "2) second", //           17
    "",
  ].join("\n");
  const doc = parse(src);
  assertEquals(doc.lines, 19);
  assertEquals(
    doc.children.map((b) => b.type + " " + b.line + "-" + b.end),
    [
      "heading 0-1",
      "paragraph 2-4",
      "code 4-7",
      "table 7-10",
      "quote 10-12",
      "rule 12-13",
      "list 13-16",
      "list 16-18",
    ],
  );
  const [h, p, code, table, quote, , ul, ol] = doc.children;
  assert(h.type === "heading" && h.level === 1);
  assertEquals(html(h.children), "Title", "closing hashes are not content");
  assert(p.type === "paragraph");
  assertEquals(html(p.children), "para one\ncontinues <em>here</em>");
  // Spaces at a line break are not content (CommonMark 6.13); inside a code span they are (335).
  assertEquals(para("a  \nb *c*   \n d"), "a\nb <em>c</em>\nd");
  assertEquals(code, {
    type: "code",
    info: "ts title",
    lang: "ts",
    text: "const x = **1**;\n",
    line: 4,
    end: 7,
  });
  assert(table.type === "table");
  assertEquals(table.align, ["left", "right", "center"]);
  assertEquals(table.head.map(html), ["a", "b", "c"]);
  assertEquals(table.rows.map((r) => r.map(html)), [["1", "<code>x | y</code>", "p | q"]]);
  assert(quote.type === "quote");
  assertEquals(html(quote.children), "quoted\nmore");
  assert(ul.type === "list" && !ul.ordered);
  assertEquals(ul.items.map((i) => i.marker + " " + html(i.children)), [
    "- one\nstill one",
    "- two",
  ]);
  assert(ol.type === "list" && ol.ordered);
  assertEquals(ol.items.map((i) => i.marker), ["1.", "2)"]);
});

/**
 * A BLANK LINE BETWEEN LIST ITEMS DOES NOT END THE LIST (CommonMark 5.2), and reading it as the end is
 * how one ordered list became three, each numbering from its own first item -- reported by Xiaohu
 * 2026-10-06, the parser half of the same report as the terminal copying each marker. It survived this
 * long because a document written 1. 2. 3. with blank lines looks completely normal: every list starts
 * at the number its own first item wrote. Only 1. 1. 1. shows it, and that is how a model writes one.
 *
 * Every shape here and its CommonMark answer were measured against npm:commonmark@0.31.2, 2026-10-06.
 */
Deno.test("parse: a blank line between list items does not end the list", () => {
  // The reported case: three items, every one written 1.
  const a = parse("1. a\n\n1. b\n\n1. c");
  assertEquals(a.children.map((b) => b.type), ["list"]);
  const la = a.children[0];
  assert(la.type === "list" && la.ordered);
  assertEquals(la.items.map((i) => i.marker), ["1.", "1.", "1."]);
  assertEquals([la.line, la.end], [0, 5], "the block runs to its last item");

  // The 1. 2. 3. shape, where the bug is invisible in the rendered text: the same one list.
  const b = parse("1. a\n\n2. b\n\n3. c");
  assertEquals(b.children.map((x) => x.type), ["list"]);
  const lb = b.children[0];
  assert(lb.type === "list" && lb.ordered);
  assertEquals(lb.items.map((i) => i.marker), ["1.", "2.", "3."]);

  // A paragraph either side: two blocks, not four.
  const c = parse("Intro.\n\n1. a\n\n1. b\n\nTail.");
  assertEquals(c.children.map((x) => x.type), ["paragraph", "list", "paragraph"]);
  const lc = c.children[1];
  assert(lc.type === "list" && lc.ordered);
  assertEquals([lc.items.length, lc.line, lc.end], [2, 2, 5], "not the blank after it");

  // A blank line whose only content is whitespace is a blank line.
  const d = parse("1. a\n   \n1. b");
  assertEquals(d.children.map((x) => x.type), ["list"]);
  const ld = d.children[0];
  assert(ld.type === "list" && ld.ordered);
  assertEquals(ld.items.length, 2);

  // Several blank lines in a row are still one item boundary, not several.
  assertEquals(parse("1. a\n\n\n1. b").children.map((x) => x.type), ["list"]);

  // A MORE-INDENTED item after the blank stays in the list, and it is a CHILD of the item above it --
  // CommonMark's nesting, which this parser reads since 2026-10-22 (`nestItems`). Still ONE list: the
  // child is an item of the parent, not a second block.
  const f = parse("1. a\n\n   1. b");
  assertEquals(f.children.map((x) => x.type), ["list"]);
  const lf = f.children[0];
  assert(lf.type === "list" && lf.ordered);
  assertEquals(lf.items.map((i) => i.indent), [0], "one item at the left margin");
  assertEquals(lf.items[0].items?.map((i) => i.indent), [3], "with the more-indented one under it");

  // So is an item at a SHALLOWER indent: an outdented item continues this list rather than opening a
  // second one. That was a guess when this test was first written, and the reference says it is wrong.
  const g = parse("  1. a\n\n1. b");
  assertEquals(g.children.map((x) => x.type), ["list"]);
  const lg = g.children[0];
  assert(lg.type === "list" && lg.ordered);
  assertEquals(lg.items.map((i) => i.indent), [2, 0]);
});

/**
 * THE INDENT IS DEPTH, AND IT IS READ IN EXACTLY ONE PLACE (`nestItems`). A three-level outline written the
 * way a person and a model both write one -- every sub-item `1.` -- arrived as SEVENTEEN SIBLINGS: the item
 * loop recorded each item's indent and compared it to nothing, so the file viewer drew 1..17 and the
 * terminal, reading the same flat list, numbered them the same way (2026-10-22, board
 * t20261022-194318-a30f). Every output walks this tree, so the nesting belongs here and no renderer is
 * allowed to compare an indent of its own.
 */
Deno.test("parse: a list nests by indent, three levels deep, and an item's own text is not a list", () => {
  const doc = parse("1. top\n   1. sub a\n   1. sub b\n      1. deep\n2. second\n   1. sub c");
  const l = doc.children[0];
  assert(l.type === "list" && l.ordered);
  assertEquals(l.items.map((i) => i.marker), ["1.", "2."], "two items at the left margin");
  assertEquals(l.items.map((i) => plainText(i.children)), ["top", "second"]);
  assertEquals(l.items[0].items?.length, 2, "two items under the first");
  assertEquals(
    l.items[0].items?.[1].items?.map((i) => plainText(i.children)),
    ["deep"],
    "and a third level under one of those",
  );
  assertEquals(
    l.items[1].items?.map((i) => plainText(i.children)),
    ["sub c"],
    "each parent gets its OWN level: the second one does not continue the first's",
  );
  assertEquals(doc.children.length, 1, "still one block, whatever its depth");

  // THE CASE NESTING IS MOST LIKELY TO BREAK: an INDENTED LINE WITH NO MARKER is the item's own text -- a
  // wrapped paragraph -- and NOT a child list. `startsBlock` counts only an ITEM marker as a block start,
  // so the item loop's continuation rule already took this line and `nestItems` never sees it.
  const wrapped = parse("1. a wrapped\n   paragraph continues here\n1. second");
  const w = wrapped.children[0];
  assert(w.type === "list" && w.ordered);
  assertEquals(w.items.length, 2, "two items, not three");
  assertEquals(w.items.map((i) => i.items), [undefined, undefined], "and neither has a child list");
  assertEquals(
    plainText(w.items[0].children),
    "a wrapped paragraph continues here",
    "the continuation is the item's own inline text, joined across the line break",
  );
});

Deno.test("parse: a blank line still ends the list when what follows is not the same item", () => {
  // A non-item line after the blank ends it -- CommonMark 5.2's "the indentation no longer belongs to
  // the list" -- and the list stops BEFORE the blank, so the blank is still drawn as a gap.
  const p = parse("1. a\n\nTail.");
  assertEquals(p.children.map((b) => b.type), ["list", "paragraph"]);
  const lp = p.children[0];
  assert(lp.type === "list");
  assertEquals([lp.line, lp.end], [0, 1]);
  // Indented, and still not an item.
  assertEquals(parse("1. a\n\n  Tail.").children.map((b) => b.type), ["list", "paragraph"]);
  // The other KIND of item is not the same list: a bullet after an ordered item.
  const k = parse("1. a\n\n- b");
  assertEquals(k.children.map((b) => b.type), ["list", "list"]);
  const [k0, k1] = k.children;
  assert(k0.type === "list" && k1.type === "list");
  assertEquals([k0.ordered, k1.ordered], [true, false]);
  // A block BETWEEN two lists separates them, which is ordinary and must keep working.
  assertEquals(
    parse("1. a\n\n> q\n\n1. b").children.map((b) => b.type),
    ["list", "quote", "list"],
  );
});

Deno.test("parse: what is NOT a block stays text, and an open fence runs to the end", () => {
  // A pipe line without a delimiter row is prose; a row whose only pipes are inside a span is not one.
  assertEquals(parse("this | that\nand | more").children.map((b) => b.type), ["paragraph"]);
  assertEquals(parse("`a | b`\n|---|---|").children[0].type, "paragraph");
  // The delimiter row must match the header's cell count (GFM).
  assertEquals(parse("| a | b |\n|---|\n").children[0].type, "paragraph");
  // A rule is not a one-column table, and `---` under text is a rule, not a setext heading.
  assertEquals(parse("text\n---").children.map((b) => b.type), ["paragraph", "rule"]);
  // A table is not read inside a fence; an unterminated fence keeps the rest verbatim.
  const f = parse("```md\n| a | b |\n|---|---|\n```").children;
  assertEquals(f.map((b) => b.type), ["code"]);
  const open = parse("```\nraw\nstill raw").children[0];
  assert(open.type === "code");
  assertEquals(open.text, "raw\nstill raw\n");
  // A backtick fence whose info string holds a backtick is a code span, not a fence.
  assertEquals(parse("```a`b```").children[0].type, "paragraph");
  // A heading needs its space.
  assertEquals(parse("#nope").children[0].type, "paragraph");
});

Deno.test("parse: the tree is plain data — no markup, nothing but JSON", () => {
  const md = "<script>alert(1)</script> **<b>x</b>** [<i>](https://e.com) `<br>`";
  const doc = parse(md);
  assertEquals(JSON.parse(JSON.stringify(doc)), doc, "survives a JSON round trip unchanged");
  // Angle brackets arrive as TEXT, unescaped: escaping is an output's job, and doing it here would
  // double-escape in the HTML output and show &lt; in the DOM one.
  assertEquals(
    html(parseInline(md)),
    "&lt;script&gt;alert(1)&lt;/script&gt; <strong>&lt;b&gt;x&lt;/b&gt;</strong> " +
      '<a href="https://e.com">&lt;i&gt;</a> <code>&lt;br&gt;</code>',
  );
  const texts: string[] = [];
  const walk = (l: Inline[]) =>
    l.forEach((n) => "children" in n ? walk(n.children) : "text" in n && texts.push(n.text));
  walk(parseInline(md));
  assert(texts.includes("<script>alert(1)</script> "), "raw text is kept verbatim");
  assert(!JSON.stringify(doc).includes("\uE000"), "no sentinel reaches the tree");
});

Deno.test("parse: a link keeps its target, and a title after it is dropped", () => {
  assertEquals(
    html(parseInline('see [docs](https://x.dev/a "t")')),
    'see <a href="https://x.dev/a">docs</a>',
  );
  assertEquals(html(parseInline("~~gone~~ ~one~")), "<del>gone</del> ~one~");
});

/**
 * THE SPACE AFTER THE OPENING PAREN (2026-10-01). CommonMark allows whitespace between `(` and the
 * destination -- its own example 481 is `[link](   /uri` newline `  "title"  )` -- and this parser did not,
 * so the reference was never a node at all: nothing to snapshot for the human, no refusal in shown.log, and
 * the source text drawn on the page. Xiaohu wrote an image exactly that way and saw the markdown.
 */
Deno.test("parse: whitespace after the opening paren is part of a link and of an image (CommonMark 481)", () => {
  assertEquals(para('[link](   /uri\n  "title"  )'), '<a href="/uri">link</a>');
  assertEquals(para("![after]( /path/shot.png )"), '<img src="/path/shot.png" alt="after" />');
  assertEquals(para("![after](  /path/shot.png)"), '<img src="/path/shot.png" alt="after" />');
  // A tab is whitespace too, and the destination is still trimmed of it.
  assertEquals(para("![a](	/x.png	)"), '<img src="/x.png" alt="a" />');
  // AN EMPTY DESTINATION STAYS LITERAL: the one place this rule is narrower than CommonMark on purpose.
  assertEquals(para("[a]()"), "[a]()");
  assertEquals(para("[a](   )"), "[a](   )");
  // And the reference that cost the pictures, verbatim -- now a node, which is what the snapshotter reads.
  const [only] = parseInline("![the status row back at 12px]( /tmp/shot.png)");
  assert(only.type === "image", "an image reference has to BE an image node: " + only.type);
  assertEquals(only.href, "/tmp/shot.png");
});

Deno.test("parse: CommonMark 6.4 images, the inline ones", () => {
  // Spec HTML with the title attribute removed: a title is read past and dropped, as for a link. SKIPPED:
  // 573 576 577 582-591 reference images (no reference definitions here); 574 575 a bracket inside the
  // description; 580 an <angle> destination; 592 593 backslash escapes -- each unsupported for links too.
  const cases: [number, string, string][] = [
    [572, '![foo](/url "title")', '<img src="/url" alt="foo" title="title" />'],
    [578, "![foo](train.jpg)", '<img src="train.jpg" alt="foo" />'],
    [
      579,
      'My ![foo bar](/path/to/train.jpg  "title"   )',
      'My <img src="/path/to/train.jpg" alt="foo bar" title="title" />',
    ],
    [581, "![](/url)", '<img src="/url" alt="" />'],
  ];
  const failed = cases.filter(([, md, want]) => para(md) !== want.replace(/ title="[^"]*"/, ""))
    .map(([n, md]) => n + ": " + JSON.stringify(md) + " got " + para(md));
  assertEquals(failed, []);
  // The description is inlines, and its alt text is their plain text (6.4: ![foo *bar*] has alt "foo bar").
  const [img] = parseInline("![foo *bar* `c`](u.png)");
  assert(img.type === "image");
  assertEquals(html(img.children), "foo <em>bar</em> <code>c</code>");
  assertEquals(plainText(img.children), "foo bar c");
  // An image is not a link with a "!" left over, and a URL's underscores are never emphasis.
  assertEquals(
    para("a ![x](p_q_r.png) b [y](s_t_u) c"),
    'a <img src="p_q_r.png" alt="x" /> b <a href="s_t_u">y</a> c',
  );
});

// The link/image rule as a REGEX, kept as the reference for what a match is, so the scan can be checked
// against something that is not itself. It backtracked cubically as written before 2026-09-25 ("[a](" x 2000
// = 8 KB did not finish in 25 s), which is why the parser scans instead; the RULE it states is CommonMark's,
// whitespace after the opening paren included (see the space that broke a reply's pictures on 2026-10-01).
const RULE_IMAGE = /!\[([^\]]*)\]\(\s*([^)\s]+)[^)]*\)/g;
const RULE_LINK = /\[([^\]]+)\]\(\s*([^)\s]+)[^)]*\)/g;
function ruleLinks(s: string): string {
  const parked: string[] = [];
  const put = (v: string) => "\u0001" + (parked.push(v) - 1) + "\u0002";
  // deno-lint-ignore no-control-regex -- \u0001/\u0002 are the placeholders this differential test parks spans behind
  const back = (t: string): string => t.replace(/\u0001(\d+)\u0002/g, (_m, n) => parked[Number(n)]);
  let t = s.replace(RULE_IMAGE, (_m, l, h) => put("I{" + back(l) + "|" + h + "}"));
  t = t.replace(RULE_LINK, (_m, l, h) => put("L{" + back(l) + "|" + h + "}"));
  return back(t);
}
function flat(list: Inline[]): string {
  return list.map((n) =>
    n.type === "text"
      ? n.text
      : n.type === "link"
      ? "L{" + flat(n.children) + "|" + n.href + "}"
      : n.type === "image"
      ? "I{" + flat(n.children) + "|" + n.href + "}"
      : "?"
  ).join("");
}

Deno.test("parse: links and images match exactly the rule, on random input", () => {
  // A seeded LCG, so a failure names a reproducible string. The alphabet is every character the rule
  // reads plus a letter and a space, and nothing emphasis or code would claim.
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const abc = ["[", "]", "(", ")", "](", "![", "!", "a", " ", "\t", "x)"];
  let links = 0;
  for (let k = 0; k < 20000; k++) {
    let s = "";
    const n = 1 + Math.floor(rnd() * 10);
    for (let j = 0; j < n; j++) s += abc[Math.floor(rnd() * abc.length)];
    const want = ruleLinks(s);
    if (want.includes("{")) links++;
    assertEquals(flat(parseInline(s)), want, JSON.stringify(s));
  }
  assert(links > 300, "the probe reached links at all: " + links);
});

Deno.test("parse: an unclosed link destination is linear, not cubic", () => {
  // Each shape took more than 25 s at a few KB before the scanner; the page, the TUI and loombot (`shown.ts`)
  // all run this parser on model output.
  for (
    const s of [
      "[a](".repeat(50_000),
      "[x](" + "a".repeat(200_000),
      "![a](".repeat(50_000),
      "[a](b ".repeat(40_000),
    ]
  ) {
    const t = performance.now();
    parse(s);
    const ms = performance.now() - t;
    assert(ms < 1500, s.slice(0, 12) + "... x" + s.length + " took " + Math.round(ms) + " ms");
  }
});

Deno.test("parse: a long whitespace run inside a line is linear — the trailing-space trims were quadratic", () => {
  // `/\s+$/` and `/[ \t]+$/` restart at every space of a run that is not at the end: 128 KB of one line took
  // 5 s. Each shape reaches a different trim: a paragraph, a list item, a quote, a soft break, a heading.
  const run = " \t".repeat(75_000);
  for (
    const s of [
      "a" + run + "a",
      "- a" + run + "a\n- b",
      "> a" + run + "a",
      "a" + run + "a\nb",
      "# a" + run + "a",
    ]
  ) {
    const t = performance.now();
    parse(s);
    const ms = performance.now() - t;
    assert(ms < 1000, JSON.stringify(s.slice(0, 3)) + " took " + Math.round(ms) + " ms");
  }
});

Deno.test("parse: a heading's closing hashes go exactly as /[ \\t]+#+$/ took them", () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const abc = ["#", " ", "\t", "a"];
  for (let k = 0; k < 5000; k++) {
    let s = "";
    for (let j = 1 + Math.floor(rnd() * 8); j > 0; j--) s += abc[Math.floor(rnd() * abc.length)];
    const doc = parse("# x" + s);
    const h = doc.children[0];
    assert(h.type === "heading");
    const want = ("x" + s).trimEnd().replace(/[ \t]+#+$/, "").replace(/^#+$/, "");
    assertEquals(
      plainText(h.children),
      want.trim() === "" ? "" : want.replace(/[ \t]+$/, ""),
      JSON.stringify(s),
    );
  }
});

Deno.test("parse: emphasis nested thousands deep does not throw, and keeps every character", () => {
  // "*a " x 6000 then "a* " x 6000 is 6000 nested <em>s: 36 KB, and it threw "Maximum call stack size
  // exceeded" out of parse() — and every output walks the tree recursively too. Past a bound the rest of
  // the nest is kept as its own source text.
  // 6,000 IS THE SIZE THAT FAILED, and the guard is about the SHAPE of the parse, not its size: the
  // same three sources at n = 20,000 asserted exactly the same things and cost 51s of this suite's
  // CPU (measured 2026-11-24: 20,000 -> 10.3s per parse, 6,000 -> 0.7s, 2,000 -> 0.06s - the parse is
  // super-linear, so tripling n buys no new case at eight times the price). Anything past the bound
  // reads back as its source either way, which is what the last two assertions check.
  const n = 6_000;
  for (
    const s of [
      "*a ".repeat(n) + "a* ".repeat(n),
      "**".repeat(n) + "a" + "**".repeat(n),
      "~~a ".repeat(n) + "a~~ ".repeat(n),
    ]
  ) {
    const doc = parse(s);
    let deepest = 0;
    const walk = (list: Inline[], d: number) => {
      deepest = Math.max(deepest, d);
      for (const x of list) if ("children" in x) walk(x.children, d + 1);
    };
    const b = doc.children[0];
    assert(b.type === "paragraph");
    walk(b.children, 0);
    assert(deepest <= 64, "nested " + deepest + " deep");
    const text = plainText(b.children);
    assertEquals(text.split("a").length - 1, s.split("a").length - 1, "every letter survives");
  }
  // What is kept as text is the SOURCE, delimiters and all: the nest past the bound reads back balanced.
  const deep = parse("**".repeat(n) + "a" + "**".repeat(n)).children[0];
  assert(deep.type === "paragraph");
  const [left, right] = plainText(deep.children).split("a");
  assertEquals(left.length, right.length);
  assert(left.length > 0 && /^\*+$/.test(left), "the delimiters past the bound are kept");
  // A shallow nest is untouched: the bound is not reached by anything a person writes.
  assertEquals(para("*a **b ~~c~~ b** a*"), "<em>a <strong>b <del>c</del> b</strong> a</em>");
});

/**
 * MATH. Where a formula starts and ends is the whole of the parser's part in it, so this file asserts the
 * TREE: the four delimiters, the two things the node carries (the LaTeX for an output that typesets, the
 * source for one that cannot), and the dollar rules that keep prose prose. What an output DRAWS from a math
 * node is that output's own test file's business -- tests/web_markdown_test.ts for the page.
 */
Deno.test("parse: the four delimiters make one node, which keeps the LaTeX and the source", () => {
  const cases: [string, string, boolean, string][] = [
    ["$x^2$", "x^2", false, "$x^2$"],
    ["$$E = mc^2$$", "E = mc^2", true, "$$E = mc^2$$"],
    [String.raw`\(a+b\)`, "a+b", false, String.raw`\(a+b\)`],
    [String.raw`\[c+d\]`, "c+d", true, String.raw`\[c+d\]`],
    // Whitespace inside is TRIMMED off the LaTeX and KEPT in the source, which is what makes a display
    // formula written on lines of its own the same node as one written inline.
    ["$$\n x \n$$", "x", true, "$$\n x \n$$"],
  ];
  for (const [src, text, display, raw] of cases) {
    const list = parseInline(src);
    assertEquals(list.length, 1, JSON.stringify(src));
    const n = list[0];
    assert(n.type === "math", JSON.stringify(src) + " is a math node, not a " + n.type);
    assertEquals(n.text, text, JSON.stringify(src));
    assertEquals(n.display, display, JSON.stringify(src));
    assertEquals(n.raw, raw, JSON.stringify(src));
    // A formula has no plain text, so what an image's alt would carry is its SOURCE.
    assertEquals(plainText(list), raw, JSON.stringify(src));
  }
  // THE FORMULA IS PARKED BEFORE EMPHASIS IS READ, so a delimiter inside one is LaTeX and not markdown.
  assertEquals(para("$a *b* c$"), "<math>a *b* c</math>");
  // AND A CODE SPAN STILL WINS: a dollar inside one is not an opener, as it never was.
  assertEquals(para("`$x$`"), "<code>$x$</code>");
});

/**
 * THE SENTENCE THE DOLLAR RULES EXIST FOR. The pair must be TIGHT: an opening dollar may not be followed by
 * whitespace and may not be preceded by a backslash, a closing one may not be preceded by whitespace, and an
 * inline pair may not cross a line ending. "this machine is $5 a month and that one $10" is prose by the
 * first of those and the last: the first dollar wants to open, and the only dollar that could close it has a
 * space in front of it and sits on the next line.
 */
Deno.test("parse: a tight dollar pair is a formula and a loose one is money", () => {
  assertEquals(
    para("this machine $5 a month, that one $10"),
    "this machine $5 a month, that one $10",
  );
  assertEquals(para("$5"), "$5", "a dollar with nothing to close on is a dollar");
  assertEquals(para("a $ b $ c"), "a $ b $ c", "both dollars are loose");
  assertEquals(
    para("$5\nand $x$"),
    "$5\nand <math>x</math>",
    "an inline pair does not cross a line",
  );
  // A TIGHT pair IS a formula, INCLUDING THE ONE CASE THIS RULE GETS WRONG: two prices against each other
  // close on a character that is not whitespace. Accepted, and pinned here so it cannot change in silence.
  assertEquals(para("$5-$10"), "<math>5-</math>10");
  // The escape is what to write when a dollar is meant -- and a formula beside it still renders.
  assertEquals(para(String.raw`costs \$5 and $x$`), "costs $5 and <math>x</math>");
  assertEquals(para(String.raw`\$5`), "$5");
  // An escaped dollar INSIDE a formula stays LaTeX: the library is what understands it there.
  assertEquals(para(String.raw`$\$5$`), "<math>\\$5</math>");
});

Deno.test("parse: a math fence is still a CODE block, and typesetting it is the page's business", () => {
  // One block shape for every fence, so the CLI and the file viewer go on drawing the source of a math
  // fence exactly as they always did; only an output that can typeset looks at the info word.
  const fence = parse("```math\n\\frac{a}{b}\n```").children[0];
  assert(fence.type === "code");
  assertEquals(fence.lang, "math");
  assertEquals(fence.text, "\\frac{a}{b}\n");
});
