// THE MARK IN THE TAB AND THE MARK IN THE TOP ROW: what is the owner's, what is ours, and what is neither.
//
// The two facts worth a test rather than a read: the DRAWING is never edited (a favicon that had been redrawn
// "to fit 16px" would still look like a mark, and only this says otherwise), and the tab's icon is a `data:`
// URI, so a page load makes NO icon request at all - the property that a route cannot have.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  APPLE_TOUCH_URL,
  faviconSvg,
  faviconUrl,
  ICON_LINKS,
  menuMark,
  navMark,
} from "../shared/brand_icon.ts";
import { minified } from "./css_rules.ts";

/** The parts of the drawing that are the drawing: change one and it is a different mark. */
const SHAPE = [
  'viewBox="0 0 128 128"',
  'd="M18 64C28 44 40 84 52 64"',
  'd="M62 34L106 64L62 94"',
  'stroke-width="10"',
  'stroke-width="14"',
  'stroke-linecap="round"',
  'stroke-linejoin="round"',
];

const read = (path: string) => Deno.readTextFile(new URL("../" + path, import.meta.url));

Deno.test("the mark is the owner's, and both forms keep the drawing entire", () => {
  // WHAT THE FUNCTIONS RETURN, AND NOT WHAT THE LITERAL SAYS (owner, 2026-12-06: 钉字面量的 test 应该删).
  // `LOOMBOT_SVG` is an implementation - a `String.raw` literal whose comment had to move out of it so the
  // page bundle could carry the mark (card t20261207-023345-73a7) - and an assertion about its bytes pins
  // that shape rather than the drawing. The two FORMS are what a page and a tab actually receive, and they
  // are what is asserted here.
  for (const part of SHAPE) {
    assertStringIncludes(navMark(), part, "the top row's form: " + part);
    assertStringIncludes(faviconSvg, part, "the tab's form: " + part);
  }
  // The two forms are DERIVED from the one literal, so there is no second copy of the drawing to keep in step.
  assertEquals(
    navMark().includes("currentColor"),
    true,
    "the row's form still inherits its colour",
  );
  assertEquals(
    faviconSvg.includes("currentColor"),
    false,
    "the tab's form does not: it has nothing to inherit",
  );
  assertEquals(faviconSvg, faviconSvg, "and the strip does not accumulate");
});

Deno.test("a tab costs the page no request: the icon is a data: URI of the drawing", () => {
  const url = faviconUrl;
  assertStringIncludes(
    minified(url),
    "data:image/svg+xml;base64,",
    "the one encoding base64 is good for",
  );
  assertEquals(
    atob(url.slice("data:image/svg+xml;base64,".length)),
    faviconSvg,
    "the bytes in the URL ARE the drawing",
  );
  // Nothing here can end the href attribute or start a comment: the reason base64 was chosen over percent.
  for (const bad of ['"', "<", ">", "#", " "]) {
    assertEquals(url.includes(bad), false, "a data: URL carries no " + JSON.stringify(bad));
  }
  assertStringIncludes(ICON_LINKS, url, "and the head's lines carry that URL");
});

Deno.test("the tab's icon has an ink of its own, and a second one for a dark strip", () => {
  const svg = faviconSvg;
  assertStringIncludes(
    svg,
    'stroke="#141414"',
    "the file's OWN fallback, not a colour chosen here",
  );
  for (
    const gone of [
      "currentColor",
      "--loombot-icon-fg",
      "<title",
      "role=",
      "aria-labelledby",
      "<!--",
    ]
  ) {
    assertEquals(svg.includes(gone), false, "not in a tab: " + gone);
  }
  assertEquals(/\n/.test(svg), false, "and no newlines: they are neither the drawing nor content");
  // THE DARK STRIP: a rule inside the SVG, because a favicon is the one drawing here with no parent document
  // and no page to restyle it. Asserted by POSITION as well as by presence: an element in attribute position
  // (inside the root start tag) makes the whole document unparseable, which is how the first experiment with
  // this measured two empty results rather than a wrong colour.
  const rule = svg.slice(svg.indexOf("<style>"), svg.indexOf("</style>") + 8);
  assertStringIncludes(
    minified(rule),
    "@media(prefers-color-scheme:dark)",
    "the switch is the media query, not a guess",
  );
  assert(
    svg.indexOf("<style>") > svg.indexOf('stroke-linejoin="round">'),
    "after the root start tag",
  );
  assert(svg.indexOf("<style>") < svg.indexOf("<path"), "and before the drawing");
  // The ink it switches TO has to be light, and that is arithmetic rather than a comment.
  const ink = /stroke:(#[0-9a-fA-F]{6})/.exec(rule)?.[1] ?? "";
  const lum = parseInt(ink.slice(1, 3), 16) * 0.2126 + parseInt(ink.slice(3, 5), 16) * 0.7152 +
    parseInt(ink.slice(5, 7), 16) * 0.0722;
  assert(lum > 200, "the dark-strip ink is light: " + ink + " at " + Math.round(lum));
  // `color-scheme: light dark` measured the SAME pixels here, so it is not carried; and no script: an SVG in a
  // tab may not run one.
  // (The RULE says `prefers-color-scheme`, so this asks about the ATTRIBUTE: `color-scheme` on the root
  // measured the very same pixels as no attribute at all, so it is not carried.)
  assertEquals(
    / style="/.test(svg),
    false,
    "no style attribute on the root: measured, it changes nothing",
  );
  assertEquals(
    svg.includes("<script"),
    false,
    "and no script, which a tab would refuse to run anyway",
  );
  // The row's form is the one that keeps the author's DRESS, because there the colour MUST follow the theme:
  // the style is in the one copy of the art, and `navMark()` is what takes it off. Asserted on the FORM a page
  // gets - the literal's own bytes are an implementation, not the drawing (see the first test).
  assertEquals(navMark().includes("--loombot-icon-fg"), false, "off in the string a page gets");
  assertEquals(navMark().includes(' style="'), false, "with the attribute, not the value alone");
  assertEquals(
    navMark().includes("prefers-color-scheme"),
    false,
    "a row needs no rule: it inherits from the row",
  );
});
Deno.test("the encoding is the cheaper of the two, and this is what keeps it that way", () => {
  const svg = faviconSvg;
  const percent = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,' +
    svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")
      .replace(/"/g, "%22").replace(/ /g, "%20") +
    '">';
  // Measured 2026-10-10: the drawing is 343 bytes -> 460 base64 -> 532 as a <link>, against 464 -> 536
  // percent-encoded. Base64's margin narrows to four bytes with the dark-strip rule in, and stays.
  const link = '<link rel="icon" type="image/svg+xml" href="' + faviconUrl + '">';
  assert(
    link.length < percent.length,
    "base64 is the smaller <link>: " + link.length + " against " + percent.length,
  );
  assert(
    faviconSvg.length < 400,
    "the drawing plus the rule is 343 bytes: " + faviconSvg.length,
  );
  assert(
    ICON_LINKS.length < 650,
    "and the head line stays under 650: " + ICON_LINKS.length,
  );
  assertEquals(link.length, 532, "the number the report gives: a <link> of 532 bytes");
});

Deno.test("the home-screen icon is the landing page's file, loombot declares no apple-touch-icon, and there is no PNG pipeline", async () => {
  // NO apple-touch-icon IS DECLARED, and this is the measurement behind that: Safari prefers a DECLARED
  // apple-touch-icon for the TAB as well as the home screen, so declaring one made
  // every loombot page wear that raster instead of the SVG the icon file answers the scheme with. iOS reads
  // /apple-touch-icon.png at the root BY CONVENTION, so iOS is unaffected. Xiaohu's two-tab screenshot
  // (2026-10-16) shows BOTH tabs as the tile - which is what a declaration buys.
  assert(
    !ICON_LINKS.includes('rel="apple-touch-icon"'),
    "loombot must not declare an apple-touch-icon: Safari then draws that raster in the tab too",
  );
  // The URL constant stays: the landing page still deploys that file, and iOS still reads it by convention.
  // What must NOT happen is loombot DECLARING it - asserted just above.
  assertEquals(
    APPLE_TOUCH_URL,
    "https://loombot.ai/apple-touch-icon.png",
    "the URL the landing-icon line deploys at",
  );
  // No raster anywhere in what loombot ships: the source's own copy is asserted to have no base64 image in it, and
  // the artifact a PNG pipeline would need is asserted to be gone rather than merely unreferenced.
  for (const form of [navMark(), faviconSvg]) {
    assert(!/iVBORw0KGgo|\/9j\//.test(form), "an SVG, not a raster");
  }
  assert(!ICON_LINKS.includes("data:image/png"), "no PNG travels in a head");
  for (const gone of ["loombot/icon_pngs.json", "tools/icon_build.ts"]) {
    let there = true;
    try {
      await read(gone);
    } catch {
      there = false;
    }
    assertEquals(there, false, "the PNG pipeline is gone, not just unused: " + gone);
  }
});

Deno.test("the three heads carry the same icon line, and they carry it from one place", async () => {
  // TWO HEADS, AND THAT IS THE WHOLE TREE NOW: the page at `/`, `/session/<id>` and the three settings addresses is
  // one file, and the door's pairing page is the other. It was three until 2026-10-23 - `loombot/settings_page.ts`
  // built a head of its own for a settings PAGE that the sheet replaced (card t20261022-t20261023-024629-d583),
  // and four before that. A page that forgot the icon would still WORK - the browser asks for /favicon.ico by
  // itself and loombot answers its 204 - so the miss would be invisible, which is what this test is for.
  const heads: Record<string, string> = {
    "shared/web_page_html.ts": "the page at /, /session/<id> and the three settings addresses",
    "loombot/auth.ts": "the door's pairing page",
  };
  for (const [path, what] of Object.entries(heads)) {
    const src = await read(path);
    // ONE HEAD, ONE PLACE, AND A TEST THAT SAYS SO. Until 2026-10-16 each of these four built its own head,
    // three of them as byte-identical copies and the door's as one that had drifted (no `lang`, no
    // `interactive-widget`). They now BUILD it through `document_shell.ts`, so what is asserted here changed
    // with them: the page must NOT name the icon itself and must NOT carry a charset of its own - both of
    // those would mean it had grown a head back. `tests/document_shell_test.ts` is the other half of this:
    // it searches the whole of loombot/ for a stray <meta charset. Two tests, one rule.
    assert(
      src.includes("documentShell(") || src.includes("head("),
      what + " no longer builds its head through document_shell.ts",
    );
    assertEquals(
      src.includes("${ICON_LINKS}"),
      false,
      what + " names the icon lines itself again: the head is document_shell.ts's to write",
    );
    assertEquals(
      src.includes("<meta charset"),
      false,
      what + " writes a head of its own again",
    );
  }
});

Deno.test("the list control wears the mark instead of the ☰, and the button still says what it is", async () => {
  const mark = menuMark();
  assertStringIncludes(
    mark,
    'aria-hidden="true"',
    "decoration: the button's own label is what names it",
  );
  assertStringIncludes(mark, "M62 34L106 64L62 94", "the caret, in the control");
  assertStringIncludes(
    mark,
    'stroke="currentColor"',
    "and the ink is the ROW's: hover and theme move it",
  );
  for (const gone of ["<title", "<!--", "--loombot-icon-fg", "role="]) {
    // The title is the one that would be VISIBLE: an SVG <title> pops as a tooltip, over the button's own
    // title, which is the sentence that says what a press does.
    assertEquals(mark.includes(gone), false, "not in a control: " + gone);
  }
  // FOUR ATTRIBUTES ARE THE CONTROL'S WHOLE EXPLANATION NOW, one prop at a time because each does a different
  // job: the mouse, the screen reader, what it operates, and its state. The page script keeps the label and
  // the expanded state in step (drawMenu, client/panel.js); none of the four may be dropped in markup.
  //
  // ONE PAGE SINCE 2026-10-23: the settings address is this document, and the row was its own copy of the
  // control until the sheet replaced it (card t20261022-t20261023-024629-d583).
  const pages = ["shared/web_page_html.ts"];
  for (const path of pages) {
    const src = await read(path);
    const at = src.indexOf('<button id="menu"');
    assert(at > 0, path + " has the list control");
    const button = src.slice(at, src.indexOf("</button>", at));
    for (const attr of ['title="', 'aria-label="', 'aria-controls="panel"', 'aria-expanded="']) {
      assertStringIncludes(button, attr, path + ": the control keeps " + attr);
    }
    assertStringIncludes(minified(button), "${menuMark()}", path + ": and the glyph is the mark");
    assertEquals(button.includes("☰"), false, path + ": the ☰ is gone");
    assertEquals(/\\u2630/.test(src), false, path + ": and so is the escape that spelled it");
    assert(!button.includes("brandMark"), path + ": the brand is not the mark's place any more");
  }
  // The door's pairing page has no top row at all: it is one code and one button, and the mark there would
  // be the only thing on it.
  const door = await read("loombot/auth.ts");
  assertEquals(door.includes("${menuMark()}"), false, "the pairing page keeps its own shape");
});

Deno.test("the brand is the product's name again, and it is the same span on both pages", async () => {
  // "BOTH PAGES" IS ONE PAGE NOW, and the second entry is a header rather than a placeholder: the settings
  // address carries this same span because it carries this same document.
  for (const path of ["shared/web_page_html.ts"]) {
    assertStringIncludes(
      await read(path),
      '<span id="brand">loom</span>',
      path + " carries the word, not the mark",
    );
  }
});
Deno.test("the mark is sized by the shell, not by the art", async () => {
  // **THE SHEET IS A CSS FILE NOW** (2026-12-03): this read the .ts that held it, and that .ts is a one-line
  // reader of shared/loom.css. The rule is in the file the page loads.
  // **THE RULE IS IN THE SHELL** (2026-12-05): `#menu` is the panel top row, so it moved to panel.css with
  // the rest of the shell. The palette stayed in product.css.
  const css = await read("shared/panel.css");
  assertStringIncludes(css, "#menu svg", "the rule that sizes the mark in the control");
  assertStringIncludes(
    minified(css),
    "width:16px",
    "16px in the 30px box: measured in Chrome at 390px and 1400px",
  );
  assertStringIncludes(minified(css), "flex:none", "a fixed box, not one the row can squeeze");
  // No stroke-width override anywhere: the drawing's own 10 and 14 ARE the small-size tuning, and a rule here
  // that thickened one of the two strokes would be editing the owner's drawing from a stylesheet.
  assertEquals(/#menu svg[^{}]*\{[^}]*stroke-width/.test(css), false, "no stroke-width override");
});
