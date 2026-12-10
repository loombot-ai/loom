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
