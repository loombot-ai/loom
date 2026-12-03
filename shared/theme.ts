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
import THEME_CSS from "./theme.css" with { type: "text" };
export { THEME_CSS };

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
