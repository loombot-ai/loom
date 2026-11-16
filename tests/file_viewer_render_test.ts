// The file viewer's markdown renderer (loom/library/file-viewer/render.ts), as a unit. tests/app_viewer_test.ts
// mounts the whole app; this is the renderer alone, for rules that need a table of inputs.
import { assert, assertEquals } from "@std/assert";
import { headingIds, markdownHtml } from "../loom/library/file-viewer/render.ts";
import { EMPHASIS_EXAMPLES } from "./fixtures/commonmark_emphasis.ts";

const C = (t: string) => "<code>" + t + "</code>";
const H = (t: string) =>
  t.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll(
    '"',
    "&quot;",
  );
const P = (s: string) => "<p>" + s + "</p>";

/**
 * A MARKDOWN LINK AS THIS RENDERER DRAWS IT: an `a` with NO href, the url offered in `data-href`, and the
 * page's own `title` — which says what IS so about a URL instead of offering a way out of loombot's panel
 * frame (the ↗ "Open in Tab" that used to be that way out was deleted on 2026-10-24: a tab is the one
 * place an app cannot work at the edge). Written once here so the shape has one spelling; `DEAD` is the
 * same anchor for a url the allowlist refused, drawn as the text it can only be. The two titles are
 * render.ts's `linkTitle`, spelled out here because this file asserts the markup a browser is handed,
 * sentence and all.
 */
const URL_TITLE = "opens in a new tab";
const PAGE_TITLE = "opens that file on this page";
const DEAD_TITLE = "not a url this viewer may open";
/** A WORKSPACE PATH: the page owns the click, so no href a browser would follow. */
const A = (url: string, text: string) =>
  `<a data-href="${H(url)}" title="${PAGE_TITLE}">${text}</a>`;
/**
 * A URL: the BROWSER owns it, in a tab of its own. `target` and `rel` are not decoration — the panel is a
 * sandboxed frame, so a tab is the one place a URL can open without taking the frame away, and `noopener`
 * keeps the opened page out of this one's `window` (and its `Referer`).
 */
const EXT = (url: string, text: string) =>
  `<a href="${H(url)}" target="_blank" rel="noopener noreferrer" title="${URL_TITLE}">${text}</a>`;
const DEAD = (text: string) => `<a data-href="" title="${DEAD_TITLE}">${text}</a>`;
const FRAG_TITLE = "jumps to that heading in this file";
const FRAG = (url: string, text: string) =>
  `<a data-href="${H(url)}" title="${FRAG_TITLE}">${text}</a>`;

/**
 * CODE SPANS OF ANY BACKTICK RUN (CommonMark 6.1). Reported on the web UI by Xiaohu 2026-09-25 and present
 * here too: `inline` knew only single-backtick spans, so `` `x ${await read(p)}` `` matched its two INNER
 * backticks around a space, and a `|` inside a span split the table cell.
 */
Deno.test("file viewer: the reported double-backtick span, in bold and in a table cell", () => {
  assertEquals(
    markdownHtml("**`` `x ${await read(p)}` `` now throws**"),
    P("<strong>" + C("`x ${await read(p)}`") + " now throws</strong>"),
  );
  const table = markdownHtml(
    "| form | before | after |\n|---|---|---|\n" +
      "| `` `chart: ${show(p)}` `` | works | throws, naming the list form (0 real call sites) |",
  );
  // FROM THE BODY ON, to the table's own close. The wrapper around the table is a separate claim, made by
  // `tableEl`'s counterpart test below -- a cell's text is what this one is about.
  assertEquals(
    table.slice(table.indexOf("<tbody>"), table.indexOf("</table>") + "</table>".length),
    "<tbody><tr><td>" + C("`chart: ${show(p)}`") +
      "</td><td>works</td><td>throws, naming the list form (0 real call sites)</td></tr></tbody></table>",
  );
});

Deno.test("file viewer: a pipe inside a code span does not split a table cell", () => {
  const t = markdownHtml(
    "| a | b |\n|---|---|\n| `x | y` | 2 |\n| `` x|`|y `` | 3 |\n| p \\| q | 4 |",
  );
  const body = t.slice(t.indexOf("<tbody>"), t.indexOf("</table>") + "</table>".length);
  assertEquals(
    body,
    "<tbody><tr><td>" + C("x | y") + "</td><td>2</td></tr><tr><td>" + C("x|`|y") +
      "</td><td>3</td></tr>" +
      "<tr><td>p | q</td><td>4</td></tr></tbody></table>",
  );
});

Deno.test("file viewer: CommonMark 6.1 code-span examples", () => {
  // 344/346: raw HTML (escaped here, by design) and autolinks (unsupported). 335-337 are no longer skipped
  // (see below).
  const cases: [number, string, string][] = [
    [328, "`foo`", C("foo")],
    [329, "`` foo ` bar ``", C("foo ` bar")],
    [330, "` `` `", C("``")],
    [331, "`  ``  `", C(" `` ")],
    [332, "` a`", C(" a")],
    [333, "`\u00a0b\u00a0`", C("\u00a0b\u00a0")],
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
  cases.push([334, "` `\n`  `", C(" ") + " " + C("  ")]);
  // 335-337 cross a line inside the span: skipped while this renderer trimmed lines before reading spans,
  // they pass since it walks the shared parser's tree.
  cases.push([335, "``\nfoo\nbar  \nbaz\n``", C("foo bar   baz")]);
  cases.push([336, "``\nfoo \n``", C("foo ")]);
  cases.push([337, "`foo   bar \nbaz`", C("foo   bar  baz")]);
  for (const [n, src, want] of cases) {
    assertEquals(markdownHtml(src), P(want), "CommonMark example " + n);
  }
  assertEquals(
    markdownHtml("*a`*`b*"),
    P("<em>a" + C("*") + "b</em>"),
    "a code span binds tighter than emphasis",
  );
  assertEquals(
    markdownHtml("*a`` * ``b*"),
    P("<em>a" + C("*") + "b</em>"),
    "at run length two as well",
  );
});

/**
 * NESTED EMPHASIS (Xiaohu, 2026-09-25, reported on the web UI; the same bug here). Bold was the regex
 * \*\*([^*]+)\*\*, which cannot hold the *see* inside it, so the ** stayed on screen as literal stars.
 */
Deno.test("file viewer: the reported line, emphasis nested inside strong", () => {
  const line =
    "**`attach` is for what a model must *see*, not for any file.** That means images and PDFs, recognised";
  const inner = "<strong>" + C("attach") +
    " is for what a model must <em>see</em>, not for any file.</strong>" +
    " That means images and PDFs, recognised";
  assertEquals(
    markdownHtml("- " + line),
    "<ul>\n<li>" + inner + "</li>\n</ul>",
    "inside a list item",
  );
  assertEquals(markdownHtml(line), P(inner), "as a bare paragraph");
});

/**
 * CommonMark numbers an ordered list from its FIRST item and ignores every number after it, and an
 * HTML ol starts at 1 by itself. This renderer already builds a real ol, so the numbering after the
 * first item is the browser work -- which is exactly why a list written "3. 4. 5." drew as 1. 2. 3.
 * (Xiaohu, 2026-10-06).
 */
Deno.test("file viewer: an ordered list starts where its first item says", () => {
  assertEquals(markdownHtml("1. a\n1. b"), "<ol>\n<li>a</li>\n<li>b</li>\n</ol>");
  assertEquals(
    markdownHtml("3. a\n7. b"),
    '<ol start="3">\n<li>a</li>\n<li>b</li>\n</ol>',
    "the first item is where the list starts, and the 7 is ignored",
  );
  // 0 is a start HTML honours and CommonMark allows, so it must not be dropped along with the 1.
  assertEquals(markdownHtml("0. a\n0. b"), '<ol start="0">\n<li>a</li>\n<li>b</li>\n</ol>');
  // An unordered list is untouched: a ul, and no attribute at all.
  assertEquals(markdownHtml("- a\n- b"), "<ul>\n<li>a</li>\n<li>b</li>\n</ul>");
  // A one-item list starting at 1 says nothing, which is what the spec reference renderer emits.
  assertEquals(markdownHtml("1. only"), "<ol>\n<li>only</li>\n</ol>");
});

/**
 * A BLANK LINE BETWEEN ITEMS IS NOT THE END OF THE LIST. The renderer was innocent of the 1. 1. 1.
 * report (Xiaohu, 2026-10-06) -- an ol numbers itself -- and the fault was the parser reading the blank
 * as the end and handing this output three lists. The same three inputs as the parse test, as HTML.
 */
Deno.test("file viewer: a blank line between list items is still one ordered list", () => {
  assertEquals(
    markdownHtml("1. a\n\n1. b\n\n1. c"),
    "<ol>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ol>",
  );
  // The 1. 2. 3. shape: a PLAIN ol, because its first item says 1. Reading the blank as the end is what
  // made the second item a list of its own at start="2".
  assertEquals(
    markdownHtml("1. a\n\n2. b\n\n3. c"),
    "<ol>\n<li>a</li>\n<li>b</li>\n<li>c</li>\n</ol>",
  );
  assertEquals(
    markdownHtml("Intro.\n\n1. a\n\n1. b\n\nTail."),
    "<p>Intro.</p>\n<ol>\n<li>a</li>\n<li>b</li>\n</ol>\n<p>Tail.</p>",
  );
  // A blank line the parser DOES end the list on still ends it here: two lists, numbered apart.
  assertEquals(
    markdownHtml("1. a\n\ntext\n\n1. b"),
    "<ol>\n<li>a</li>\n</ol>\n<p>text</p>\n<ol>\n<li>b</li>\n</ol>",
  );
});

/**
 * A NESTED LIST IS DRAWN INSIDE THE PARENT'S `<li>`, and each level restarts at 1.
 *
 * **What indents it is the browser, not this page**: `page/index.html` has no `ul`/`ol` rule at all, so
 * the step comes from Chrome's own `ol { padding-left: 40px }` applying once more to a list nested in an
 * `li`. Measured 2026-10-22 in Chrome: flat, all seventeen items of the outline sat at 52px, no list
 * inside any li, drawn 1..17 -- so no CSS could have fixed it and none was needed once the tree nested.
 *
 * THE NUMBERING IS PER LEVEL: the four `1.`s a document writes under a parent restart at 1 there, because
 * every level is its own `ol` and CommonMark numbers a list from its first item.
 */
Deno.test("file viewer: a nested list sits inside the parent li, and each level restarts at 1", () => {
  assertEquals(
    markdownHtml("1. top\n   1. sub\n   1. sub\n2. second"),
    "<ol>\n<li>top\n<ol>\n<li>sub</li>\n<li>sub</li>\n</ol>\n</li>\n<li>second</li>\n</ol>",
  );
  // THREE LEVELS, each one inside the item above it -- the outline that was flattened.
  const deep = markdownHtml("1. top\n   1. sub\n      1. deep\n2. second");
  assert(
    deep.includes("<li>sub\n<ol>\n<li>deep</li>\n</ol>\n</li>"),
    "the third level is inside the second item: " + deep,
  );
  assertEquals(deep.split("<ol>").length - 1, 3, "three lists, one per level");
  assertEquals(deep.split("<li>").length - 1, 4, "and four items in all");
  // A nested list keeps the numbering rules of its OWN level, and leaves the outer list alone.
  assert(
    markdownHtml("1. top\n   3. sub\n   4. sub").includes(
      '<ol start="3">\n<li>sub</li>\n<li>sub</li>\n</ol>',
    ),
    "start belongs to the level that wrote it",
  );
  // A WRAPPED PARAGRAPH under an item is that item's text: no list, no indent, no extra li.
  assertEquals(
    markdownHtml("1. a wrapped\n   continuation\n1. second"),
    "<ol>\n<li>a wrapped continuation</li>\n<li>second</li>\n</ol>",
  );
});

/**
 * THE EMPHASIS FIXTURE IS THE SPEC'S OWN HTML, and it draws a link the way the spec does (`<a href="/url">`)
 * while this renderer deliberately does not — no href at all, the url in `data-href` (t20261009-184950-2ba3,
 * and the test below is where that markup is pinned). Folding the one attribute back keeps these examples
 * about emphasis, exactly as tests/markdown_test.ts folds the same one for the same reason.
 */
const specLink = (html: string) =>
  html.replaceAll(/<a [^>]*?data-href="([^"]*)"[^>]*>/g, '<a href="$1">');

Deno.test("file viewer: CommonMark 6.2 emphasis examples", () => {
  // The fixture names what is skipped and why. This renderer joins a paragraph's lines with a space, so the
  // spec's line break inside a paragraph is a space on the expected side; nothing else is changed. 353 is no
  // longer skipped: the old list marker took the no-break space after a star as a bullet; the parser does not.
  const failed: string[] = [];
  for (const [n, md, html] of EMPHASIS_EXAMPLES) {
    const got = specLink(markdownHtml(md));
    const want = P(html.replaceAll("\n", " "));
    if (got !== want) {
      failed.push(n + ": " + JSON.stringify(md) + "\n   want " + want + "\n   got  " + got);
    }
  }
  assertEquals(failed, [], failed.length + " of " + EMPHASIS_EXAMPLES.length + " examples differ");
});

Deno.test("file viewer: a code span beside a delimiter flanks as the punctuation it replaced", () => {
  // Same two cases as the web renderer, checked against npm:commonmark@0.31.2 (BT is a backtick).
  const B = "\x60";
  assertEquals(markdownHtml("foo**" + B + "x" + B + "**"), P("foo**" + C("x") + "**"));
  assertEquals(markdownHtml(B + "x" + B + "_foo_"), P(C("x") + "<em>foo</em>"));
});

Deno.test("file viewer: the HTML output escapes every string the tree holds, and a bad url loses its url", () => {
  // The parser returns plain text; escaping is this output's job, and doing it once is the whole contract.
  assertEquals(
    markdownHtml('# <h>\n\n**<script>x</script>** [<b>"q"</b>](javascript:void) `<i>&`'),
    '<h1 id="h">&lt;h&gt;</h1>\n<p><strong>&lt;script&gt;x&lt;/script&gt;</strong> ' +
      '<a data-href="" title="' + DEAD_TITLE +
      '">&lt;b&gt;&quot;q&quot;&lt;/b&gt;</a> <code>&lt;i&gt;&amp;</code></p>',
  );
  assertEquals(
    markdownHtml("| <a> |\n|---|\n| & |"),
    // THE SCROLL CONTAINER IS THE RENDERER'S, AND THE NAMES ARE THE PANEL SHEET'S (card
    // t20261108-043648-5961): a bare table ran past the panel's edge with nothing to scroll, so the
    // wrapper is emitted here -- one seam for the file viewer and the board alike -- and .tablewrap is
    // the class shared/theme.ts spends, which every panel document links at /theme.css.
    '<div class="tablewrap"><table class="md"><thead><tr><th>&lt;a&gt;</th></tr></thead><tbody><tr><td>&amp;</td></tr></tbody></table></div>',
  );
});

Deno.test("file viewer: an image is an <img>, and a WORKSPACE one waits for the server to fill it in", () => {
  // A RELATIVE PICTURE CARRIES `data-src` AND NO `src` (t20261009-201706-c56d). A `src` here is a request
  // to LOOMBOT — /session/<ws>/app/<name>/shot.png — which has never heard of a file in the workspace, so it was a
  // 404 in the middle of the rendered page. `data-src` is a url no browser follows; the SERVER replaces it
  // with the bytes, as a data: URL, before the page is handed this html (files.ts `inlineImages`).
  assertEquals(
    markdownHtml("see ![a pic](shot.png) here"),
    P('see <img alt="a pic" data-src="shot.png" /> here'),
  );
  // AN ABSOLUTE URL IS NOT THE SERVER'S TO READ, and keeps the src the browser fetches for itself.
  assertEquals(
    markdownHtml("![](https://e.com/p.png)"),
    P('<img alt="" src="https://e.com/p.png" />'),
  );
  // …and so do the two that name THIS origin rather than the workspace, which is loombot's and not a file.
  for (const other of ["/abs.png", "//e.com/p.png"]) {
    assertEquals(
      markdownHtml("![x](" + other + ")"),
      P('<img alt="x" src="' + other + '" />'),
      other,
    );
  }
  // javascript:, data: and vbscript: lose their src, exactly as a link loses its href.
  for (const bad of ["javascript:alert", "data:image/png;base64,AAAA", "VBScript:x"]) {
    assertEquals(markdownHtml("![x](" + bad + ")"), P('<img alt="x" src="" />'), bad);
  }
  // The alt is escaped text; an image inside strong and beside a link keeps both.
  assertEquals(
    markdownHtml('![<b>"q"</b>](a.png)'),
    P('<img alt="&lt;b&gt;&quot;q&quot;&lt;/b&gt;" data-src="a.png" />'),
  );
  assertEquals(
    markdownHtml("**![i](i.png) [l](https://e.com)**"),
    P('<strong><img alt="i" data-src="i.png" /> ' + EXT("https://e.com", "l") + "</strong>"),
  );
});

/**
 * A URL THE BROWSER READS AS javascript: LOSES ITS href, however it is spelled. The WHATWG parser strips a
 * leading C0 control, so `\x01javascript:alert(1)` IS a javascript: URL (`new URL(...)` says so below), and
 * the old denylist-after-trim() emitted it verbatim into an href on loombot's origin.
 */
Deno.test("file viewer: a scheme hidden behind a C0 control or a tab is still refused", () => {
  for (
    const bad of [
      "\x01javascript:alert(1",
      "\x1fjavascript:x",
      "\x00data:text/html,x",
      "file:///etc/passwd",
    ]
  ) {
    const html = markdownHtml("[a](" + bad + ")");
    assertEquals(html, P(DEAD("a")), JSON.stringify(bad) + " => " + html);
  }
  assertEquals(new URL("\x01javascript:x").protocol, "javascript:");
  // What must still pass, in the two kinds it now passes as: the three allowed schemes are URLs a browser
  // opens in a tab, and a path — including one with a colon later on — is a file THIS page opens.
  for (const url of ["https://e.com/a", "http://e.com", "mailto:x@e.com"]) {
    assertEquals(markdownHtml("[a](" + url + ")"), P(EXT(url, "a")), url);
  }
  for (const path of ["docs/a.md", "a/b:c"]) {
    assertEquals(markdownHtml("[a](" + path + ")"), P(A(path, "a")), path);
  }
  // A FRAGMENT IS OFFERED, AND IT SAYS SOMETHING ELSE ON HOVER (t20261009-201706-c56d): it opens no file
  // and copies nothing, so the URL title would be a lie about the one url that stays in the page.
  assertEquals(markdownHtml("[a](#top)"), P(FRAG("#top", "a")));
});

// ── the headings, which are what a `#fragment` can point at ──────────────────────────────────────────

Deno.test("file viewer: every heading carries an id, sluggified once, repeats numbered", () => {
  // THE IDS ARE THE ANCHORS. They were missing, so a `[toc](#why)` clicked and reported "no anchors to
  // jump to" — a small step BACKWARDS from a browser (t20261009-201706-c56d). GitHub's rule, near enough
  // to be unsurprising: lowercase, punctuation dropped, spaces to `-`, and a repeat given `-1`, `-2`…
  assertEquals(
    markdownHtml("# Hello, world!\n\n## Hello, world!\n\n### Why?\n\n#### !!!"),
    '<h1 id="hello-world">Hello, world!</h1>\n' +
      '<h2 id="hello-world-1">Hello, world!</h2>\n' +
      '<h3 id="why">Why?</h3>\n' +
      '<h4 id="section">!!!</h4>',
  );
  // The TEXT is drawn unchanged — only the id is folded — and a heading inside a list or a quote is not a
  // heading of the document (the tree says so), so it gets no id and cannot be linked to.
  assertEquals(markdownHtml("## A B &amp; C"), '<h2 id="a-b-amp-c">A B &amp;amp; C</h2>');
  assertEquals(markdownHtml("> ## quoted"), "<blockquote>## quoted</blockquote>");
  // THE IDS ARE ALSO WHAT THE SERVER CHECKS A FRAGMENT AGAINST, from the same walk (render.ts), so the
  // two cannot be two spellings of one rule.
  assertEquals(headingIds("# Why?\n\ntext\n\n## Why?"), ["why", "why-1"]);
});

/**
 * THE KIND OF A LINK IS THE RENDERER'S TO DECIDE, and it already knows the one thing the decision needs:
 * `workspacePath` — a path in this workspace, or a url (t20261009-184950-2ba3, revised 2026-11-02).
 *
 *   A PATH    `data-href` and no href, unchanged: a press on an href inside the panel's frame navigates the
 *             FRAME itself — measured in headless Chrome 2026-10-09, relative and absolute alike — and the
 *             PAGE owns that click (`page/app.js` posts `open`, `viewer_mcp.ts` decides).
 *   A URL     a REAL href with `target="_blank"` and `rel="noopener noreferrer"`: a tab of the real browser,
 *             which is the one place a url can open without taking the frame away. Inside the panel the
 *             sandbox has no allow-popups, so the press is handed to the panel (`loom/open-url`), which
 *             opens the tab; on its own the page is an ordinary document and the browser does it.
 *
 * The ABSENCE that must survive is the first row: no workspace path may carry an href. The second row is
 * the defect of 2026-11-02, where every url arrived in `data-href` and the server refused it with a
 * sentence ("a URL is not a file in this workspace") that was true and useless.
 */
Deno.test("file viewer: a url is an anchor the browser opens in a NEW tab, and a workspace path is not", () => {
  const html = markdownHtml(
    "[rel](docs/a.md) [abs](https://e.com/x) [mail](mailto:x@e.com) [bad](javascript:alert)",
  );
  assertEquals(
    html,
    P(
      A("docs/a.md", "rel") + " " + EXT("https://e.com/x", "abs") + " " +
        EXT("mailto:x@e.com", "mail") + " " + DEAD("bad"),
    ),
  );
  // AND NOTHING ELSE GETS AN `href`: an anchor that carries one must be a url the browser may follow, and
  // an anchor that carries `data-href` must carry nothing a browser would follow by itself.
  for (const [, attrs] of html.matchAll(/<a ([^>]*)>/g)) {
    const bare = /(?:^|\s)href="([^"]*)"/.exec(attrs);
    if (bare) {
      assert(
        /^(?:https?|mailto):/i.test(bare[1]),
        "an href that is not a url a browser may follow: " + attrs,
      );
      assertEquals(
        /\starget="_blank"/.test(attrs) && /\srel="noopener noreferrer"/.test(attrs),
        true,
        "a url opens in its own tab or not at all: " + attrs,
      );
    } else if (/\sdata-href=/.test(attrs)) {
      assertEquals(/\shref=/.test(attrs), false, "a workspace path carries an href: " + attrs);
    }
  }
});

Deno.test("file viewer: a fence is ESCAPED TEXT tagged with its language, for the page's CodeMirror", () => {
  // No highlighter here since the editor merged in: the page colours the fence, so the server's only job
  // is that nothing inside it is markup.
  assertEquals(
    markdownHtml("```TS extra\n<b>x</b> && y\n```"),
    '<pre class="fence" data-lang="ts"><code>&lt;b&gt;x&lt;/b&gt; &amp;&amp; y</code></pre>',
  );
  assertEquals(
    markdownHtml("```\nplain\n```"),
    '<pre class="fence" data-lang=""><code>plain</code></pre>',
  );
});
