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
  LOOMBOT_SVG,
  menuMark,
  navMark,
} from "../loomd/brand_icon.ts";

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
  for (const part of SHAPE) {
    assertStringIncludes(LOOMBOT_SVG, part, "the art as copied: " + part);
    assertStringIncludes(navMark(), part, "the top row's form: " + part);
    assertStringIncludes(faviconSvg(), part, "the tab's form: " + part);
  }
  // The two forms are DERIVED from the one literal, so there is no second copy of the drawing to keep in step.
  assertEquals(
    navMark().includes("currentColor"),
    true,
    "the row's form still inherits its colour",
  );
  assertEquals(
    faviconSvg().includes("currentColor"),
    false,
    "the tab's form does not: it has nothing to inherit",
  );
  assertEquals(faviconSvg(), faviconSvg(), "and the strip does not accumulate");
});

Deno.test("a tab costs the page no request: the icon is a data: URI of the drawing", () => {
  const url = faviconUrl();
  assertStringIncludes(url, "data:image/svg+xml;base64,", "the one encoding base64 is good for");
  assertEquals(
    atob(url.slice("data:image/svg+xml;base64,".length)),
    faviconSvg(),
    "the bytes in the URL ARE the drawing",
  );
  // Nothing here can end the href attribute or start a comment: the reason base64 was chosen over percent.
  for (const bad of ['"', "<", ">", "#", " "]) {
    assertEquals(url.includes(bad), false, "a data: URL carries no " + JSON.stringify(bad));
  }
  assertStringIncludes(ICON_LINKS, url, "and the head's lines carry that URL");
});

Deno.test("the tab's icon has an ink of its own, because a favicon has no document to inherit from", () => {
  const svg = faviconSvg();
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
  // The row's form is the one that keeps the author's DRESS, because there the colour MUST follow the theme:
  // the style is in the one copy of the art, and `navMark()` is what takes it off.
  assertStringIncludes(
    LOOMBOT_SVG,
    "--loombot-icon-fg",
    "the author's own colour is in the art as copied",
  );
  assertEquals(navMark().includes("--loombot-icon-fg"), false, "and off in the string a page gets");
  assertEquals(navMark().includes(' style="'), false, "with the attribute, not the value alone");
});

Deno.test("the encoding is the cheaper of the two, and this is what keeps it that way", () => {
  const svg = faviconSvg();
  const percent = '<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,' +
    svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")
      .replace(/"/g, "%22").replace(/ /g, "%20") +
    '">';
  // Measured 2026-10-10: 272 bytes of drawing -> 364 base64 -> 436 as a <link>, against 386 -> 451 percent.
  const link = '<link rel="icon" type="image/svg+xml" href="' + faviconUrl() + '">';
  assert(
    link.length < percent.length,
    "base64 is the smaller <link>: " + link.length + " against " + percent.length,
  );
  assert(faviconSvg().length < 300, "the drawing alone is 272 bytes: " + faviconSvg().length);
  assert(
    ICON_LINKS.length < 600,
    "and both head lines together stay under 600: " + ICON_LINKS.length,
  );
});

Deno.test("the home-screen icon is the landing page's file, and loomd keeps no PNG pipeline of its own", async () => {
  assertStringIncludes(ICON_LINKS, 'rel="apple-touch-icon"');
  assertStringIncludes(ICON_LINKS, APPLE_TOUCH_URL);
  assertEquals(
    APPLE_TOUCH_URL,
    "https://loombot.ai/apple-touch-icon.png",
    "the URL the landing-icon line deploys at",
  );
  // No raster anywhere in what loomd ships: the source's own copy is asserted to have no base64 image in it, and
  // the artifact a PNG pipeline would need is asserted to be gone rather than merely unreferenced.
  assert(!/iVBORw0KGgo|\/9j\//.test(LOOMBOT_SVG), "an SVG, not a raster");
  assert(!ICON_LINKS.includes("data:image/png"), "no PNG travels in a head");
  for (const gone of ["loomd/icon_pngs.json", "tools/icon_build.ts"]) {
    let there = true;
    try {
      await read(gone);
    } catch {
      there = false;
    }
    assertEquals(there, false, "the PNG pipeline is gone, not just unused: " + gone);
  }
});

Deno.test("the four heads carry the same two lines, and they carry them from one place", async () => {
  // Four heads, three of them built in their own file and the door's in auth.ts. A page that forgot the icon
  // would still WORK - the browser asks for /favicon.ico by itself and loomd answers its 204 - so the miss
  // would be invisible, which is what this test is for.
  const heads = {
    "loomd/web_page_html.ts": "the session page",
    "loomd/home_page.ts": "the home page",
    "loomd/settings_page.ts": "the settings page",
    "loomd/auth.ts": "the door's pairing page",
  };
  for (const [path, what] of Object.entries(heads)) {
    const src = await read(path);
    const count = src.split("${ICON_LINKS}").length - 1;
    assertEquals(count, 1, what + " names the icon lines exactly once");
    const iconAt = src.indexOf("${ICON_LINKS}");
    assert(src.indexOf("</head>") > iconAt, what + " interpolates them into its HEAD");
    assert(iconAt < src.indexOf("<body"), what + " and not into its body");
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
  // the expanded state in step (drawMenu, web_panel_js.ts); none of the four may be dropped in markup.
  const pages = ["loomd/web_page_html.ts", "loomd/home_page.ts", "loomd/settings_page.ts"];
  for (const path of pages) {
    const src = await read(path);
    const at = src.indexOf('<button id="menu"');
    assert(at > 0, path + " has the list control");
    const button = src.slice(at, src.indexOf("</button>", at));
    for (const attr of ['title="', 'aria-label="', 'aria-controls="panel"', 'aria-expanded="']) {
      assertStringIncludes(button, attr, path + ": the control keeps " + attr);
    }
    assertStringIncludes(button, "${menuMark()}", path + ": and the glyph is the mark");
    assertEquals(button.includes("☰"), false, path + ": the ☰ is gone");
    assertEquals(/\\u2630/.test(src), false, path + ": and so is the escape that spelled it");
    assert(!button.includes("brandMark"), path + ": the brand is not the mark's place any more");
  }
  // The door's pairing page has no top row at all: it is one code and one button, and the mark there would
  // be the only thing on it.
  const door = await read("loomd/auth.ts");
  assertEquals(door.includes("${menuMark()}"), false, "the pairing page keeps its own shape");
});

Deno.test("the brand is the product's name again, and it is the same span on all three pages", async () => {
  for (const path of ["loomd/web_page_html.ts", "loomd/home_page.ts", "loomd/settings_page.ts"]) {
    assertStringIncludes(
      await read(path),
      '<span id="brand">loom</span>',
      path + " carries the word, not the mark",
    );
  }
});
Deno.test("the mark is sized by the shell, not by the art", async () => {
  const css = await read("loomd/web_shell_css.ts");
  assertStringIncludes(css, "#menu svg", "the rule that sizes the mark in the control");
  assertStringIncludes(
    css,
    "width:16px",
    "16px in the 30px box: measured in Chrome at 390px and 1400px",
  );
  assertStringIncludes(css, "flex:none", "a fixed box, not one the row can squeeze");
  // No stroke-width override anywhere: the drawing's own 10 and 14 ARE the small-size tuning, and a rule here
  // that thickened one of the two strokes would be editing the owner's drawing from a stylesheet.
  assertEquals(/#menu svg[^{}]*\{[^}]*stroke-width/.test(css), false, "no stroke-width override");
});
