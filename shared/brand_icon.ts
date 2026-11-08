// THE loombot MARK: the ONE copy of it in this repository, and the TWO forms loombot makes of it.
//
// **THE ART IS THE OWNER'S, AND IT IS COPIED RATHER THAN REDRAWN** (Xiaohu, 2026-10-10). The source is
// `loom-hq/apps/loombot-homepage/icons/loombot.svg` - the loombot.ai home page's own favicon and its `#mark`
// - 1795 bytes. What the test asserts about it is not a hash but the DRAWING: the viewBox, both `d`
// values, both stroke widths and the two cap/join declarations, because a hash of a file this repository does
// not own would be a claim about somebody else's edit. It is draft 3 of five ("a thread goes in, a caret
// comes out"), the one that was chosen; the other four drafts are not in this repository at all. Nothing here
// redraws it, and nothing here may: a change to the shape is a change to loom-hq's file first.
//
// **ONE COPY, EVERYTHING ELSE DERIVED FROM IT.** loombot cannot read a file beside itself - a compiled loombot
// carries its module graph and not a checkout, the argument `page_assets.ts` makes for the JSON artifact it
// reads - so the bytes are the literal at the foot of this file. Both forms below are FUNCTIONS of that one
// string, so there is never a second copy of the drawing to keep in step: the tab's icon, the mark in the top
// row, and nothing else.
//
// **THE TAB'S ICON IS A `data:` URI IN THE HEAD, AND THERE IS NO ICON ROUTE** (Xiaohu, 2026-10-10). This
// replaces a decision of the SAME DAY, which served `/icon.svg` from a route above the cookie guard: a route
// costs a request and a `data:` URI costs none. Nothing is fetched, so there is nothing to cache, nothing to
// revalidate, nothing to carry down the relay's tunnel, and nothing that waits on the relay's service worker
// having taken control of the page - a first visit and a hundredth are the same, which is the case a route is
// worst at. What it costs is bytes in the document, measured below rather than estimated.
//
// **THE INK IS TWO INKS, BECAUSE A TAB STRIP CAN BE DARK** (Xiaohu, 2026-10-10). The first version of this
// file named one colour, and the canvas measurement then showed the mark was INVISIBLE on a dark strip: zero
// light pixels, the ink and the strip both dark. The fix is a rule inside the SVG - the only place a favicon
// can keep its own state, since it has no parent document - and it is preferred over a grey that is "just about
// visible on both": the bare glyph is kept, and the light strip keeps the colour the art was authored with:
//
//     <style>@media (prefers-color-scheme: dark){svg{stroke:#ddddee}}</style>
//
// The light ink is loombot's OWN dark-theme body colour (`--fg`), so at night the mark is the colour of the text
// it is drawn for rather than a new one. Nothing else is added: `color-scheme: light dark` on the root is NOT
// needed (measured: identical pixels with and without it), and neither form runs any script.
//
// WHAT IF A BROWSER IGNORES THE RULE? The ink falls back to the root's own #141414, which is exactly the
// behaviour of the one-ink version - a dark strip loses the icon and nothing breaks. That is the failure mode
// this choice has, and it is also why the fallback is named on the ROOT and not inside the rule.
//
// WHAT IS CUT, AND WHAT IS NOT. The shape is the authored one entire. What comes off - `CUTS`, one line each -
// is everything that is not the drawing: the author's `<!-- CODE IS ACTION -->` note, the `<title>` that names
// the DRAFT, `role="img"` with its `aria-labelledby`, the newlines and the indent between elements, and the
// `style` whose `--loombot-icon-fg` fallback is a colour for loom-hq's own page. A FAVICON HAS NO DOCUMENT TO
// INHERIT `currentColor` FROM, so that colour has to become the ink itself, and the ink used is the file's OWN
// fallback: #141414, the colour this drawing was authored against. Nothing was chosen here.
//
// **THE ENCODING IS base64, AND THE MEASUREMENT IS THE REASON.** Percent-encoding was the expectation, and
// base64 is smaller here because the SVG is quote-heavy: each of its twelve `"` costs three characters as
// `%22`, which is where the whole of base64's narrow win comes from:
//
//     the file as copied                                 706 bytes
//     the drawing alone, after the strip                 272 bytes
//     the drawing plus the dark-scheme rule              343 bytes
//     base64 of that                                      460 bytes
//     percent-encoded instead (same drawing)              464 bytes
//     the whole <link>, base64                            532 bytes
//     the whole <link>, percent-encoded                   536 bytes
//
// Base64 wins by four bytes now rather than fifteen - the rule is mostly characters percent-encoding leaves
// alone - and it is still the choice, for the reason that has not changed: nothing in base64 needs escaping
// inside an attribute.
//
// **THE HOME-SCREEN ICON IS NOT OURS** (Xiaohu, 2026-10-10): iOS does not read an SVG for a home screen, so a
// PNG is needed, and loombot grows no PNG pipeline for it. The link names the landing page's own file at the
// public root. TWO REAL CONSEQUENCES: that request belongs to iOS and NOT to a page load (nothing fetches it
// until somebody taps "Add to Home Screen"), so the no-request property above is untouched; and ON A MACHINE
// THAT CANNOT REACH THE INTERNET the fetch fails and iOS falls back to a SCREENSHOT OF THE PAGE it was looking
// at. That is a hole this line accepts knowingly, and the file is the `landing-icon` line's, not this
// repository's.

/**
 * The one piece of dress on the authored mark that has to come off, and it comes off for a reason worth
 * naming: it names a colour (#141414), so it BEATS the stroke's own `currentColor`, and a mark that is one
 * fixed grey on both themes is not what the owner asked for. Off, the mark IS the colour of the element it
 * sits in - measured in Chrome 2026-10-10, `rgb(107,113,128)` on the light theme and `rgb(102,102,119)` on
 * the dark one, which is `#brand`'s own `--dim` in each.
 */
const STYLE = ' style="color:var(--loombot-icon-fg,#141414)"';

/**
 * WHAT NEITHER FORM NEEDS, one line per thing removed, so that this list IS the code and the test can name
 * the same four things. Both forms strip it; the tab's form then changes one thing more (the ink), because
 * a favicon has no element to inherit `currentColor` from.
 */
/** Where the rule goes: the root start tag's own end, never before it - an element in ATTRIBUTE position makes
 * the document unparseable, which is how the first experiment with this measured two empty results. */
const ANCHOR = 'stroke-linejoin="round">';
const ICON_ROOT = 'stroke="#141414"';

/**
 * THE DARK STRIP, in the only place a favicon can hold state. Measured in Chrome 2026-10-10 as an EMBEDDED SVG
 * IMAGE (the way a tab loads one), by counting the pixels a 32px raster puts on a strip of each colour:
 * one ink - 111 dark pixels on white, and ZERO light pixels on #202124, the mark gone; this rule - 111 dark on
 * white under the light scheme, and 123 LIGHT pixels on the dark strip under the dark one. `color-scheme: light
 * dark` on the root changes nothing here (measured: identical pixels), so it is not added. A browser that
 * ignores the rule keeps the root's ink: the icon is lost on a dark strip and nothing else changes.
 */
const DARK_STRIP_RULE = "<style>@media (prefers-color-scheme: dark){svg{stroke:#ddddee}}</style>";

const CUTS: Array<[string | RegExp, string]> = [
  // The author's note about the drawing: it explains the DRAFT, and it is on every page that shows the mark.
  [/<!--[\s\S]*?-->/, ""],
  // The title names the draft - and inside a button it would also pop as a TOOLTIP over the control, over the
  // button's own title, which is the sentence that says what a press DOES ("Hide the session list").
  [/\s*<title[\s\S]*?<\/title>/, ""],
  // The role and its labelled-by pointed at that title: with the title gone they name nothing.
  [/\s*role="img" aria-labelledby="ttl"/, ""],
  // And with the style gone the stroke's own `currentColor` is what is left, which is the whole point of it.
  [STYLE, ""],
];

function stripped(): string {
  let out = LOOMBOT_SVG;
  for (const [from, to] of CUTS) {
    // A string is asked whether it is THERE and a RegExp whether it MATCHES: an edit to the authored file that
    // moved one of these would leave the strip quietly incomplete, and a half-stripped mark is not something a
    // screenshot would catch.
    const found = typeof from === "string" ? out.includes(from) : from.test(out);
    if (!found) {
      throw new Error(
        "brand_icon: the mark does not carry " +
          (typeof from === "string" ? JSON.stringify(from.slice(0, 40)) : String(from)) +
          " any more - re-copy loom-hq's file",
      );
    }
    out = out.replace(from, to);
  }
  // The newlines and the two-space indents between the elements: not the drawing and not content, and one of
  // the two forms rides in EVERY page's markup. Whitespace between SVG elements is not rendered.
  return out.replace(/\n\s*/g, "");
}

/**
 * The mark as THE TOP ROW paints it: the four things above off, `currentColor` kept, so the mark IS the colour
 * of the control it sits in and a theme change moves the mark and the row together.
 */
export function navMark(): string {
  return stripped();
}

/**
/**
 * The mark as A TAB paints it: the row's form plus an ink, because there is no element up there to inherit one
 * from - the file's OWN fallback, #141414, the colour this drawing was authored against.
 *
 * AND PLUS THE ONE RULE A FAVICON NEEDS AND A ROW DOES NOT: a tab strip can be dark, and a favicon is the one
 * drawing in this repository with no parent document to inherit a colour from and no page to restyle it - so
 * the switch lives INSIDE the SVG, and nowhere else can carry it. The ink it switches to is loombot's own dark
 * theme body colour; the light strip keeps the authored one.
 */
export function faviconSvg(): string {
  const drawn = stripped().replace('stroke="currentColor"', ICON_ROOT);
  if (!drawn.includes(ANCHOR)) {
    throw new Error(
      "brand_icon: the mark's root no longer carries " + JSON.stringify(ANCHOR) +
        ", so the dark-strip rule has nowhere to go - and a tab is where nobody would see it missing",
    );
  }
  return drawn.replace(ANCHOR, ANCHOR + DARK_STRIP_RULE);
}

/** The `data:` URL a `<link rel="icon">` carries: the drawing, base64, and nothing to escape. */
export function faviconUrl(): string {
  return "data:image/svg+xml;base64," + btoa(faviconSvg());
}

/**
 * WHERE THE HOME-SCREEN ICON LIVES: the landing page's own root, produced and deployed by the `landing-icon`
 * line. Named here rather than typed into `ICON_LINKS` so that this file, and the test, can say where it comes
 * from - loombot serves no PNG, and this URL is the only thing in the mark's story that does not.
 */
export const APPLE_TOUCH_URL = "https://loombot.ai/apple-touch-icon.png";

/**
 * THE LIST CONTROL'S GLYPH IS THE MARK (Xiaohu, 2026-10-10), in place of the ☰ that used to be typed into the
 * button. WHAT SAYS WHAT THE CONTROL IS STAYS ON THE BUTTON, and none of it is decoration: `title` for the
 * mouse, `aria-label` for a screen reader, `aria-controls` for what it operates and `aria-expanded` for its
 * state - the page script keeps the label and the expanded state in step as the list opens and closes
 * (`drawMenu()`, client/panel.js). The drawing is wrapped `aria-hidden` for the same reason the file's title
 * is stripped: a label already says it, and the title named a draft.
 */
export function menuMark(): string {
  return '<span aria-hidden="true">' + navMark() + "</span>";
}
// THE ART, LAST: a file like this one is a stray backtick away from being unparseable, and a stray backtick ends
// the string and makes everything after it dead (`shared/settings_view.ts` keeps its big literals last for the
// same reason, and `loombot/settings_page.ts` did until it was deleted on 2026-10-23). Copy loom-hq's file byte
// for byte; the functions above and
// `tests/brand_icon_test.ts` are what tell you whether you did.
export const LOOMBOT_SVG = String
  .raw`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="color:var(--loombot-icon-fg,#141414)" role="img" aria-labelledby="ttl">
  <title id="ttl">loombot icon draft 3: a thread goes in, a caret comes out</title>
  <!-- CODE IS ACTION: a thread coming in from the left, and the thing that comes out the other
       side is a caret - the glyph a person reads as "this is where it happens next". The point
       of the draft is that the input is thread, not an arrow. -->
  <path d="M18 64C28 44 40 84 52 64" stroke-width="10"/>
  <path d="M62 34L106 64L62 94" stroke-width="14"/>
</svg>`;

/**
 * THE TWO LINES EVERY PAGE'S HEAD CARRIES - and this constant, rather than four copies, is the part that has
 * already bitten this repository once: there are FOUR heads (the session page, the home page, the settings page
 * and the door's pairing page), and a page that forgot them would still WORK - the browser asks for
 * /favicon.ico by itself and loombot answers that with its 204 (`routes.ts`) - so the miss would be INVISIBLE
 * rather than loud. `tests/brand_icon_test.ts` asserts all four carry this, which is what makes a fifth page
 * think about it. There is no head CONSTRUCTOR to hang it on (each of the four builds its own head, three in
 * their own file and the door in `auth.ts`), so this is the one place the icon is named.
 *
 * IT IS DECLARED HERE, BELOW THE ART, because it is COMPUTED FROM IT: a `const` at the top of the file would
 * read `LOOMBOT_SVG` before the literal had been evaluated, and the module would throw on import.
 */
export const ICON_LINKS = '<link rel="icon" type="image/svg+xml" href="' + faviconUrl() + '">';
