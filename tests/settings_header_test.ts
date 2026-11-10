/**
 * THE SHEET'S OWN HEADER (card t20261028-223848-8416): the mark, the name, and the one way out.
 *
 * WHY THE SHEET HAS ONE AT ALL. `settingsView()` is a `viewscrim` - `position:fixed; inset:0` - so it covers
 * `#top`, and on a phone the page became ANONYMOUS while it was open. Xiaohu, 2026-10-28: should the sheet
 * not hide the navigation bar and the loom icon, or should it rebuild a navigation bar with the icon? The
 * two halves of that answer differ: the APP STRIP does not come back (apps are the session surface's, and a
 * strip over a modal could swap the frame underneath it), and the IDENTITY does - so the sheet carries its
 * own header, and this file holds the claims that are true of it without a browser.
 *
 * WHAT EACH ASSERTION IS A CLAIM ABOUT, because each one is something somebody could reverse by accident:
 *
 *   one header, both homes  the card's FIRST ROW, in the same string, on the machine's document and on the
 *                           relay client's - one `settingsView()` builds both, so the two cannot come to
 *                           disagree about what a full-screen view owes a person.
 *   one writer per element  the mark, the word "settings" and `#viewclose` are inside that header and
 *                           nowhere else: one header, one close control, one drawing of the glyph in the
 *                           whole sheet. This is the file viewer's rule (`header()` owns `#title`/`#path`).
 *   the shared drawing      the mark is `navMark()` from `shared/brand_icon.ts`, INLINED. No `<img>`, no
 *                           `data:` URI, no fallback style: an SVG fetched as an image resolves
 *                           `currentColor` against nothing and draws its own fallback ink, which is the
 *                           measured bug that file records (the mark drawn #141414 on a dark page).
 *   the strip is not here   no `#appmenu`, `#appmenubtn`, `#tabs`, `#appclose`. The scrim covering `#top` is
 *                           correct and stays.
 *   the ink                 the glyph keeps `stroke="currentColor"` and the header sets `color:var(--fg)`,
 *                           which `shared/theme.ts` defines in BOTH scheme blocks. That pair - and nothing
 *                           else - is what makes ONE drawing legible in the light and the dark page.
 *   no second title row     `.viewtitle` is gone from the markup and from the sheet: a second row that
 *                           paints a title is a second writer.
 *   no z-index              the sheet's rules set none, which is the zero `tests/web_test.ts` pins for the
 *                           pages. The header is an in-flow first row and needs none.
 *
 * WHAT THIS FILE CANNOT HOLD IS THE LOOK: rendered size, colour, overlap, strip reachability. That is a real
 * browser at 390x844 - `test/browser-test/settings_header.ts`, whose evidence is
 * `test/browser-test/evidence-settings-header/` - because "a rule reaches the element" and "the screen is
 * right" are different facts, and only the second one is what the owner sees.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { navMark } from "../shared/brand_icon.ts";
import {
  MACHINE_SETTINGS_VIEW,
  RELAY_SETTINGS_VIEW,
  VIEW_HEADER,
} from "../shared/settings_view.ts";
import { THEME_CSS } from "../shared/theme.ts";
import { PANEL_CSS } from "../shared/web_panel_css.ts";
import { rulesIn } from "./css_rules.ts";

const HOMES: Array<[string, string]> = [
  ["the machine's document", MACHINE_SETTINGS_VIEW],
  ["the relay client's document", RELAY_SETTINGS_VIEW],
];

/** The glyph's own path - the second of the two the drawing is made of, and the one a person reads. */
const MARK_CARET = 'd="M62 34L106 64L62 94"';

/** How many times `needle` appears. A COUNT, because "one writer" is a statement about how many there are. */
function count(hay: string, needle: string): number {
  return hay.split(needle).length - 1;
}

Deno.test("settings: the header is the card's FIRST row, on both homes", () => {
  for (const [home, html] of HOMES) {
    assertStringIncludes(html, VIEW_HEADER, home + ": the header is not in this document");
    const card = html.indexOf('<div class="viewcard"');
    const head = html.indexOf('<header id="viewhead"');
    assert(card > 0, home + ": the sheet has a card");
    assert(head > card, home + ": and the header is inside it");
    // NOTHING IS PAINTED ABOVE THE HEADER: the only tag between the card's own opening tag and the header is
    // the card's own. A row that came before it would be a second thing claiming to be the top of the sheet.
    assertEquals(
      count(html.slice(card, head), "<"),
      1,
      home + ": something is painted above the header",
    );
  }
});

Deno.test("settings: the header owns the mark, the name and exactly ONE close control", () => {
  // THE TITLE IS THE HEADER'S, in words: the word the sheet is called by is the one the header shows.
  assertStringIncludes(
    VIEW_HEADER,
    '<span class="viewname">settings</span>',
    "the header does not carry the title",
  );
  // THE MARK IS DECORATION, because the title beside it already says what this is - the same reason
  // `menuMark()` wraps it. Asserted where a screen reader would meet it.
  assertStringIncludes(
    VIEW_HEADER,
    '<span class="viewmark" aria-hidden="true">',
    "the mark is a drawing, not a name",
  );
  for (const [home, html] of HOMES) {
    assertEquals(count(html, 'id="viewclose"'), 1, home + ": there is not exactly one way out");
    assertEquals(count(html, "<header"), 1, home + ": there is not exactly one header");
    // AND THE CLOSE IS INSIDE IT - present is not the claim. A close at the bottom of the sections is the
    // shape this card replaced (three sections of scrolling on a phone with no Escape key).
    const at = html.indexOf('<header id="viewhead"');
    const close = html.indexOf('id="viewclose"');
    assert(
      close > at && close < html.indexOf("</header>", at),
      home + ": the close control is not in the header",
    );
    // ONE DRAWING OF THE MARK in the whole sheet, measured on the art itself: a second copy - a brand mark in
    // the top row spelled out again, an icon in a section - shows up here as a second occurrence.
    assertEquals(count(html, MARK_CARET), 1, home + ": something else paints the mark");
  }
});

Deno.test("settings: the mark is the SHARED drawing, inlined - not a copy and not an image", async () => {
  assertStringIncludes(
    VIEW_HEADER,
    navMark(),
    "the header redraws the glyph instead of carrying it",
  );
  assertStringIncludes(
    navMark(),
    MARK_CARET,
    "and that shared string is the art the top row paints",
  );
  // THE BUG `shared/brand_icon.ts` RECORDS, asserted rather than remembered: an SVG loaded as an IMAGE has no
  // document to inherit `currentColor` from, so it draws the file's own fallback - measured as zero light
  // pixels on a dark strip. So: no img, no data: URI, no style of its own, and the fallback property absent.
  for (const wrong of ["<img", "data:image/svg+xml", "--loombot-icon-fg", "<style"]) {
    assertEquals(VIEW_HEADER.includes(wrong), false, "the header carries " + wrong);
  }
  assertStringIncludes(
    VIEW_HEADER,
    'stroke="currentColor"',
    "the ink is not the element's colour any more",
  );
  // AND THE GLYPH IS NOT WRITTEN OUT IN settings_view.ts: that file imports it, so the drawing in
  // brand_icon.ts stays the one copy. A literal here would be the second one, and nothing would say so but
  // this line.
  const src = await Deno.readTextFile(new URL("../shared/settings_view.ts", import.meta.url));
  assertEquals(count(src, MARK_CARET), 0, "settings_view.ts draws a glyph of its own");
  assertStringIncludes(
    src,
    'import { navMark } from "./brand_icon.ts";',
    "settings_view.ts does not borrow the mark",
  );
});

Deno.test("settings: the sheet carries no app strip - apps are the session surface's", () => {
  for (const [home, html] of HOMES) {
    // THE FOUR IDS THE STRIP IS MADE OF (`shared/web_page_html.ts`, `client/panel.js`). None of them may be in
    // the sheet: a strip over a modal could swap the frame underneath it, and it scrolls on the sheet's own
    // axis. `#top` keeps all four, and the scrim covering it is correct.
    for (const id of ['id="appmenubtn"', 'id="appmenu"', 'id="tabs"', 'id="appclose"']) {
      assertEquals(html.includes(id), false, home + ": the sheet carries " + id);
    }
  }
});

Deno.test("settings: the mark's ink is --fg, and --fg is defined in BOTH schemes", () => {
  // THE HEADER SETS THE COLOUR THE GLYPH INHERITS. `stroke="currentColor"` on the drawing means the mark is
  // whatever colour reaches it, so this one declaration is the whole of "legible in both schemes".
  const headRule = ruleFor(PANEL_CSS, ".viewhead");
  assert(headRule !== "", "the sheet has no .viewhead rule");
  assert(
    /color:\s*var\(--fg\)/.test(headRule),
    "the header does not set the ink the mark inherits",
  );
  // AND THE MARK IS SIZED BY A RULE: the SVG carries width/height 128 as its authored size, and a page that
  // let that through would draw a 128px glyph in a 20px row.
  const markRule = ruleFor(PANEL_CSS, ".viewhead .viewmark svg");
  assert(/width:\s*\d+px/.test(markRule), "the sheet does not size the mark: " + markRule);
  assert(/height:\s*\d+px/.test(markRule), "the sheet does not size the mark: " + markRule);
  // AND THE COLOUR EXISTS IN BOTH BLOCKS - the dark default above the media query, the light one inside it.
  // A name defined in one scheme only is the failure that looks right in the scheme somebody develops in.
  const light = THEME_CSS.indexOf("@media (prefers-color-scheme: light)");
  assert(light > 0, "theme.ts has no light block");
  assertStringIncludes(THEME_CSS.slice(0, light), "--fg:", "the dark default has no --fg");
  assertStringIncludes(THEME_CSS.slice(light), "--fg:", "the light block does not redefine --fg");
});

Deno.test("settings: no z-index on the sheet's rules, and no second title row", () => {
  // THE PAGE SETS NO z-index ANYWHERE AND `tests/web_test.ts` PINS THE ZERO. The sheet is part of that page,
  // so the same scan runs over its own rules - the header is an in-flow first row and needs none.
  let rules = 0;
  rulesIn(PANEL_CSS, (sel, body) => {
    rules++;
    assertEquals(
      /(^|[;\s])z-index\s*:/.test(body),
      false,
      "a rule of the sheet sets z-index: " + sel,
    );
  });
  assert(rules > 20, "the scan found the sheet at all: " + rules + " rules");
  // AND `.viewtitle` IS GONE, both halves of it: a title row that survives in the stylesheet is a second
  // painter waiting for somebody to put the element back.
  assertEquals(PANEL_CSS.includes("viewtitle"), false, "the old title row is still in the sheet");
  for (const [home, html] of HOMES) {
    assertEquals(
      html.includes("viewtitle"),
      false,
      home + ": the old title row is still in the markup",
    );
  }
});

/** One selector's body, exactly as written, or "" - read through the sheet's own brace scan. */
function ruleFor(sheet: string, selector: string): string {
  let found = "";
  rulesIn(sheet, (sel, body) => {
    if (sel === selector) found = body;
  });
  return found;
}
