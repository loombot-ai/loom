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
import LOOM_CSS from "./loom.css" with { type: "text" };
// **THE PALETTE IS THE :root BLOCK AND ITS LIGHT OVERRIDE, AND NOTHING ELSE** (2026-12-03): the one sheet's
// first block is the dark default and its second is the @media (prefers-color-scheme: light) override - an app
// that links /theme.css must get BOTH, or it has one scheme and no other. The slice ends at the close of the
// media block, which is the first `}` after the LAST declaration the palette publishes.
const LIGHT_AT = LOOM_CSS.indexOf("@media");
const ROOT_END = LOOM_CSS.indexOf("}", LOOM_CSS.indexOf(":root")) + 1;
// **THE TWO BLOCKS ARE THE PALETTE, AND THEY ARE JOINED WITHOUT THE NEWLINE BETWEEN THEM** (2026-12-03):
// the dark default and the light override are two boxes in one file, and an app that links /theme.css wants
// both and nothing else. The join is `}` + `@media` with no space, which is what a stylesheet already is.
export const THEME_CSS = LIGHT_AT < 0
  ? LOOM_CSS.slice(0, ROOT_END)
  : LOOM_CSS.slice(0, ROOT_END) + "\n" +
    LOOM_CSS.slice(LIGHT_AT, LOOM_CSS.indexOf("}", LOOM_CSS.indexOf("}", LIGHT_AT) + 1) + 1);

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
 */
export function themeResponse(): Response {
  return new Response(THEME_CSS, {
    headers: {
      "content-type": "text/css; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
