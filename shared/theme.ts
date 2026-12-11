/**
 * LOOMBOT'S PALETTE, in ONE place, and the stylesheet every other surface gets it from.
 *
 * IT WAS COPIED THREE TIMES (the panel in web.ts, the home page in serve.ts, the door in auth.ts)
 * and a fourth time, with its own hex codes and its own guess at the theme, in a shipped APP. Three of
 * those copies agreed by luck; the app's did not, and Xiaohu got a dark file viewer inside a light loombot.
 * So the palette lives here, is INLINED into loombot's own pages, and is SERVED at /theme.css so an app
 * opts in with one line:
 *
 *     <link rel="stylesheet" href="/theme.css">
 *
 * That one line works in BOTH places an app page is opened: inside the panel's iframe, and in a
 * standalone tab from the URL workers.viewer.show() hands back. It is a stylesheet and not a message into the frame,
 * because a message arrives AFTER first paint (a flash of the wrong colours) and never arrives at all in
 * a standalone tab. The route is answered BEFORE the cookie gate: a colour is not a secret, and the
 * login page needs it before any session exists.
 *
 * WHY AN APP MUST NOT GUESS, measured 2026-09-24 in the Firefox on this laptop with the OS in LIGHT mode:
 * a nested document's preferred colour scheme is its EMBEDDER'S USED colour scheme (Media Queries 5), so
 * the panel's iframe asked Firefox for prefers-color-scheme and was told DARK while the panel around it
 * was light. loombot had brought that on itself with a stray :root { color-scheme: dark } fifty lines under
 * its own color-scheme: dark light -- one declaration saying the page is dark-only while the rules above
 * it painted it light. That line is gone (and its twin in serve.ts with it), which is the whole colour
 * change in this commit: no hex moved. Chromium does not propagate the preference at all, which is why
 * the mismatch could not be reproduced from the code in one browser and reproduced instantly in another.
 *
 * So: loombot declares the scheme honestly, once, here; every surface inherits both the declaration and the
 * variables from this string; and an app that links it CANNOT disagree with the panel, in either browser.
 * Do not add a toggle or a stored preference -- see the note on the drawer's state in client/panel.js
 * (nothing about it is persisted, deliberately).
 */
// **THE PALETTE IS A SLICE OF THE ONE SHEET** (2026-12-03): every page loombot serves loads shared/loom.css.
// An APP links /theme.css and must get the palette ALONE - the page chrome is not its to inherit - so this
// export is the palette part of that file, cut at the end of its :root block.
import LOOM_CSS from "./product.css" with { type: "text" };

// **THE PALETTE IS THE FIRST TWO :root BLOCKS, AND THE SLICE STOPS AT THE LIGHT ONE'S CLOSE** (2026-12-05).
// It used to stop at the first `@media` in the file, which was the light override only while the palette
// was the whole of the file's head. The sheet now holds the product vocabulary too, and its first @media
// is a media query on a rule - so the slice is anchored to the blocks it publishes rather than to the
// first thing that looks like one.
// A COMMENT MENTIONS `:root` TOO, so the anchor is the RULE and not the word: the first line that IS
// the selector, which is what a block starts with.
const DARK_AT = LOOM_CSS.search(/^:root\s*\{/m);
const LIGHT_AT = LOOM_CSS.indexOf("@media", DARK_AT);
const DARK_END = LOOM_CSS.indexOf("}", DARK_AT) + 1;
// **THE TWO BLOCKS ARE THE PALETTE, AND THEY ARE JOINED WITHOUT THE NEWLINE BETWEEN THEM** (2026-12-03):
// the dark default and the light override are two boxes in one file, and an app that links /theme.css wants
// both and nothing else. The join is `}` + `@media` with no space, which is what a stylesheet already is.
/**
 * **AND THE CLASSES AN APP PAGE DRAWS LOOM'S OWN COMPONENTS WITH** (2026-12-09; the components 2026-12-11,
 * card 89b0). The palette alone was not enough, twice over. First the chrome: the file viewer's header is a
 * native `<details class="loom-menu">` with a `.loom-menu-panel` in it, and the rules that hide the
 * browser's disclosure triangle and position that card live in `shared/product.css` - which loom's own pages
 * load and an APP PAGE CANNOT, because it is served at a content-hashed address the page has no way to name.
 * Then the components themselves: `/loom.js` exports `Block, Title, List, Card, Button`, a page imports them
 * and gets MARKUP - and measured 2026-12-11 `/theme.css` carried zero `.block*` rules, so what it got was
 * unstyled divs. Both halves are published the same way, by being inside a fence.
 *
 * MEASURED 2026-12-09 in Chrome at 375 on the registered viewer: the summary drew the disclosure triangle and
 * the panel arrived unpositioned, on a page whose stylesheet and scripts had both loaded - a page that looks
 * broken while every request it made answered 200.
 *
 * SO THE PUBLISHED SHEET PUBLISHES THE MENU. It is still ONE source: these bytes are cut from
 * `shared/product.css` at its own rules, and no page gains a copy of its own (the page test says so, and it
 * was right). An app that draws a `.loom-menu` is drawing loom's chrome, so loom's chrome is what it links.
 */
/**
 * **EVERY FENCED REGION, FOUND BY ITS MARKERS AND IN FILE ORDER** (2026-12-09, and generalised 2026-12-11 by
 * card 89b0). A fence is a pair of comment markers in `shared/product.css` - `NAME: PUBLISHED TO /theme.css`
 * opens it and `END NAME` closes it - and a rule is published because it is INSIDE one, never because a
 * selector looked like loom's chrome. The whole point is that a rule cannot be published by accident and
 * cannot be left out by an offset that moved: `tests/app_theme_test.ts` refuses a `.loom-*` rule outside every
 * fence AND a class `client/block.js` emits that the published sheet does not style.
 *
 * IT IS A SCAN AND NOT A LIST OF NAMES. A list is the thing that falls behind: the fence that publishes the
 * block vocabulary was added in one commit, and a name list would have had to be edited in another file to
 * make it take effect - with the failure being an app page that draws unstyled divs.
 */
export const PUBLISHED_REGIONS: readonly {
  readonly name: string;
  readonly start: number;
  readonly end: number;
}[] = (() => {
  const out: { name: string; start: number; end: number }[] = [];
  const opening = /\/\* =+ ([A-Z][A-Z0-9 ]+): PUBLISHED TO \/theme\.css =+ \*\//g;
  for (const m of LOOM_CSS.matchAll(opening)) {
    const start = m.index ?? 0;
    const closeAt = LOOM_CSS.indexOf("= END " + m[1] + " =", start + m[0].length);
    if (closeAt < 0) continue;
    const end = LOOM_CSS.indexOf("*/", closeAt) + 2;
    if (end < closeAt) continue;
    out.push({ name: m[1], start, end });
  }
  return out;
})();

/** The dark default: exactly the block the sheet declares its palette in. */
export const PALETTE_DARK = LOOM_CSS.slice(DARK_AT, DARK_END);
/** The light override: the `@media` that restates that palette in the other scheme. */
export const PALETTE_LIGHT = LIGHT_AT < 0 ? "" : LOOM_CSS.slice(
  LIGHT_AT,
  LOOM_CSS.indexOf("}", LOOM_CSS.indexOf("}", LIGHT_AT) + 1) + 1,
);

/**
 * **THE TWO PALETTE BLOCKS ARE EXPORTED SO A TEST CAN COMPARE THEM WITHOUT AN OFFSET** (2026-12-11, card
 * 89b0). `tests/app_viewer_test.ts` asserts that the dark default and the light override define the same
 * names, and it did it by cutting `THEME_CSS` at its first `@media` - true while nothing published past the
 * palette declared a name, and false the moment the block vocabulary arrived: that region opens at the type
 * scale's `:root`, so the light side of the cut gained five names the dark side does not have. The CLAIM is
 * right and the mechanism was an offset. These two exports are the blocks themselves, so a comparison of them
 * cannot move when a fence is added.
 */
export const THEME_CSS = (PALETTE_LIGHT ? PALETTE_DARK + "\n" + PALETTE_LIGHT : PALETTE_DARK) +
  PUBLISHED_REGIONS.map((r) => "\n" + LOOM_CSS.slice(r.start, r.end)).join("");

/**
 * Every variable the palette defines, read out of the CSS itself so the list cannot drift from it.
 *
 * This is what makes a rename LOUD: tests/app_viewer_test.ts checks that every var() an app page uses is
 * a name in here, so dropping or renaming one fails that test instead of silently un-theming every app.
 */
export const THEME_VARS: readonly string[] = [
  ...new Set(
    [...THEME_CSS.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
  ),
].sort();

/**
 * GET /theme.css -- the palette as a stylesheet, for a page loombot does not itself render.
 *
 * no-store for the same reason an app's own assets are no-store (see the app route in serve.ts): the
 * bytes change under a page that is already open, and a browser serving a cached palette against a
 * restarted loombot is a bug nobody would think to look for.
 *
 * **THE BYTES ARE THE BUILT SHEET, NOT `THEME_CSS`** (2026-12-09, card e768): the caller passes
 * `page_assets.ts` `THEME.text`, which is `minifyStyle(THEME_CSS)` - the same bytes the relay's asset layer
 * and the homepage's snapshot ship. This function served the authored string until then, so one stylesheet
 * was 12,058 bytes on the daemon and 2,702 on the two edges.
 */
export function themeResponse(sheet: string): Response {
  return new Response(sheet, {
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
