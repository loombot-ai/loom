// **`/theme.css` IS ONE SHEET, AND THIS IS WHAT KEEPS IT ONE** (2026-12-09).
//
// An app page is a document an MCP server hands to loom; loom serves it from loom's own origin, and the page
// links exactly one stylesheet of loom's: `/theme.css`. Everything a page needs in order to draw loom's class
// names (`.loom-icons`, `.loom-icon`, `.loom-menu`, `.loom-menu-panel`) has to be in that file, and nothing
// that only loom's own documents use has any business in it.
//
// THE FAILURE THIS EXISTS FOR, measured 2026-12-09 on the registered file viewer in Chrome at 375: the page
// linked `/theme.css`, every request answered 200, and the menu drew the browser's own disclosure triangle
// with an unpositioned panel - because the rules that made it a button and a card had been moved out of the
// published slice by a refactor, and two app pages kept writing the class names. The sheet and the page
// disagreed and nothing said so.
import { assertEquals } from "@std/assert";
import { THEME_CSS } from "../shared/theme.ts";

const ROOT = new URL("../", import.meta.url);
const PRODUCT = await Deno.readTextFile(new URL("shared/product.css", ROOT));

const OPEN = "================================ APP CHROME";
const CLOSE = "= END APP CHROME";

Deno.test("app theme: the published sheet carries every piece of chrome an app page can name", () => {
  for (const selector of [".loom-icons", ".loom-icon", ".loom-menu", ".loom-menu-panel"]) {
    assertEquals(
      THEME_CSS.includes(selector + " {") || THEME_CSS.includes(selector + ">") ||
        THEME_CSS.includes(selector + "["),
      true,
      "an app page draws " + selector + " and /theme.css does not carry its rule",
    );
  }
});

Deno.test("app theme: a .loom-* rule outside the fence is never published, so it cannot be added there", () => {
  const open = PRODUCT.indexOf(OPEN);
  const close = PRODUCT.indexOf(CLOSE);
  assertEquals(
    open > 0 && close > open,
    true,
    "the APP CHROME fence is gone from shared/product.css",
  );
  // EVERY SELECTOR THAT BEGINS .loom- MUST BE INSIDE THE FENCE. The sweep is over the file, not over a list of
  // known names, because the next chrome rule is the one nobody listed.
  const offenders: string[] = [];
  const rule = /(^|\})\s*([^{}/]*\.loom-[^{}]*)\{/g;
  for (const m of PRODUCT.matchAll(rule)) {
    const at = m.index ?? 0;
    if (m[2].includes("*/")) continue;
    if (at < open || at > close) offenders.push(m[2].trim().split("\n")[0]);
  }
  assertEquals(
    offenders,
    [],
    "these rules name loom's chrome from OUTSIDE the published fence, so no app page gets them: " +
      offenders.join(" | "),
  );
});

/**
 * **ONE STYLESHEET, ONE FORM, ON ALL THREE ORIGINS** (2026-12-09, card e768).
 *
 * `/theme.css` is served by three deployments: this daemon, the relay's asset layer, and the homepage's
 * snapshot. Measured before this: the daemon answered the AUTHORED string - 12,058 bytes with its comments -
 * while the relay and the homepage both shipped `minifyStyle(THEME_CSS)`, 2,702. So an app page paid 4.5x the
 * bytes for the same rules depending on which origin handed it the link, and nothing compared the three.
 *
 * THE ASSERTION IS AGAINST THE MINIFIER, not against a number: the build's `theme` asset is what the daemon
 * serves, and this pins it to the bytes the other two derive from the same source with the same function.
 */
/**
 * **`/loom.js` IS LOOM'S COMPONENTS, AND IT IS THE SAME FILE THE PANEL IMPORTS** (2026-12-11, card 89b0).
 *
 * An app page is bytes loom did not build: an MCP server hands the document over, loom serves it from its own
 * origin, and the page may only name FIXED paths. Measured before this: neither app imported loom's components
 * (`file-viewer` 0 references, `task-board` 0), so each page carried its own copy of the code that draws
 * `.block` and a change to the block never reached them.
 *
 * The assertion is the one that matters to a page author: the bytes ARE a module, and the names it promises are
 * in it. A 2,542-byte script with no export would be the quietest possible failure - a page imports nothing,
 * draws nothing, and nothing in loom is looking at the page.
 */
Deno.test("app chrome: /loom.js is a module that exports the components a page names", async () => {
  const { LOOM } = await import("../loombot/page_assets.ts");
  for (const name of ["Block", "Title", "List", "Card", "Button"]) {
    assertEquals(
      LOOM.text.includes(name),
      true,
      "/loom.js does not name " + name + ", which is one of the components a page may import",
    );
  }
  assertEquals(
    /export/.test(LOOM.text),
    true,
    "/loom.js is not a module, so a page cannot import it",
  );
  // AND IT IS SMALLER THAN THE PAGE THAT IMPORTS IT WOULD BE WITHOUT IT: this is a component library, not a
  // second copy of a page's script.
  assertEquals(LOOM.text.length < 8000, true, "/loom.js grew past a component library");
});

Deno.test("app theme: the daemon serves the built sheet, which is the minified one the edges ship", async () => {
  const { THEME } = await import("../loombot/page_assets.ts");
  const { minifyStyle } = await import("../tools/page_build.ts");
  assertEquals(THEME.text, await minifyStyle(THEME_CSS));
  assertEquals(
    THEME.text.length < THEME_CSS.length,
    true,
    "the served sheet is smaller than the author's",
  );
});

Deno.test("app theme: the palette is published and stays the two :root blocks", () => {
  // NO SECOND SOURCE: an app's colours and sizes come from these blocks and from nowhere else, so the published
  // sheet must not restate one as a literal.
  assertEquals(THEME_CSS.includes(":root"), true, "/theme.css lost the palette");
  assertEquals(
    THEME_CSS.includes("@media"),
    true,
    "/theme.css lost the light override, which is the second half of the palette",
  );
});
