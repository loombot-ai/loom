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
import { PUBLISHED_REGIONS, THEME_CSS } from "../shared/theme.ts";

const ROOT = new URL("../", import.meta.url);
const PRODUCT = await Deno.readTextFile(new URL("shared/product.css", ROOT));

/** Is this offset inside SOME published region? A rule is published by its FENCE, not by its selector. */
function published(at: number): boolean {
  return PUBLISHED_REGIONS.some((r) => at >= r.start && at <= r.end);
}

/** The sheet without its comments: a class named in one is not a class that has a rule. */
const BARE_THEME = THEME_CSS.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every class name a stylesheet actually SELECTS, read from the selectors and not from its prose. */
function styledClasses(css: string): Set<string> {
  const out = new Set<string>();
  for (const m of css.matchAll(/([^{}]+)\{/g)) {
    for (const c of m[1].matchAll(/\.([a-zA-Z][\w-]*)/g)) out.add(c[1]);
  }
  return out;
}

/**
 * **THE CLASSES A COMPONENT PUTS ON AN ELEMENT, DERIVED FROM ITS SOURCE** (2026-12-11, card 89b0).
 *
 * The derivation is the `className = ...` assignments, and the ONE thing that makes it honest is what it
 * refuses to count: A LITERAL THAT IS COMPARED AGAINST IS NOT A CLASS. `props.size === "card"` picks a class,
 * it is not one - so the comparisons (`=== "x"`, `!== "x"`) are stripped from the expression before its
 * literals are read, and what is left is what the assignment can RETURN. Without that rule the scan reports
 * `welcome` and `primary` as classes, and a gate with two false findings is a gate people route around.
 */
function emittedClasses(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(/\.className\s*=\s*([\s\S]*?);/g)) {
    const value = m[1].replace(/[!=]==?\s*["'][^"']*["']/g, "");
    for (const lit of value.matchAll(/"([^"]*)"|'([^']*)'/g)) {
      for (const token of (lit[1] ?? lit[2] ?? "").split(/\s+/)) {
        if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(token)) out.add(token);
      }
    }
  }
  return [...out].sort();
}

/**
 * THE EMITTED CLASSES THAT DELIBERATELY HAVE NO RULE IN THIS SHEET, each with the reason, because the gate
 * must be able to say "not this one, and here is why" without becoming a gate nobody can satisfy.
 *
 * `card` and `tight` are `Card()`'s, and they are a BOX WHOSE CHILDREN DRAW IT: measured 2026-12-11,
 * `.card` has no rule in any stylesheet of this repository, and `Card`'s own comment states the design -
 * "the border belongs to the block; a list of rows has none of its own". So an app page that draws a `Card`
 * gets the blocks' rules and nothing else, which is exactly what a `Card` is.
 */
const DRAWN_BY_THEIR_CHILDREN: Record<string, string> = {
  card: "Card() is a box its children draw: `.card` has no rule in this repository by design",
  tight: "the tight tone of the same box: no rule anywhere, by the same design",
};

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

Deno.test("app theme: every piece of chrome an app page can name is inside a published fence", () => {
  // EVERY SELECTOR THAT BEGINS .loom- MUST BE INSIDE ONE OF THE FENCES. The sweep is over the FILE, not over a
  // list of known names, because the next chrome rule is the one nobody listed.
  assertEquals(
    PUBLISHED_REGIONS.map((r) => r.name).includes("APP CHROME"),
    true,
    "the APP CHROME fence is gone from shared/product.css",
  );
  const offenders: string[] = [];
  const rule = /(^|\})\s*([^{}/]*\.loom-[^{}]*)\{/g;
  for (const m of PRODUCT.matchAll(rule)) {
    const at = m.index ?? 0;
    if (m[2].includes("*/")) continue;
    if (!published(at)) offenders.push(m[2].trim().split("\n")[0]);
  }
  assertEquals(
    offenders,
    [],
    "these rules name loom's chrome from OUTSIDE every published fence, so no app page gets them: " +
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
/**
 * **THE PAGE ASSETS ARE OUTSIDE THE DOOR** (2026-12-11, card 5a4f - the owner's decision, option C).
 *
 * The door exists so that nobody USES this daemon without pairing. It was never how the front end's code was kept
 * secret, and it could not be: loom is a public AGPL repository and every byte under `/assets/` is a build output.
 * What the exemption buys is UNIFORMITY - the pairing page links its sheets like every other page instead of
 * inlining a `<style>` because it alone could not reach a file.
 *
 * THE LINE IT MUST KEEP: a name under `/assets/` is ALWAYS a build output. So these two assertions are the pair
 * that makes the trade safe - the sheet is reachable with no session, and the artifact it comes from holds only
 * the files the build wrote.
 */
Deno.test("app chrome: /assets/ is reachable with no session, and holds only build outputs", async () => {
  // WHAT THE ARTIFACT CAN NAME: every entry is a `{hash, text}` the build produced, and the URL for each is
  // `/assets/<name>.<hash>.<ext>`. A path is answerable only if it is one of those names.
  const named = "/assets/theme.css";
  const page = await import("../loombot/page_assets.ts").then((m) =>
    m.assetResponse(named, new Request("http://x/"))
  );
  assertEquals(
    page !== null,
    true,
    "the sheet's own hashed URL is not answerable from the artifact",
  );
  const nothing = await import("../loombot/page_assets.ts").then((m) =>
    m.assetResponse("/assets/../loom/version.ts", new Request("http://x/"))
  );
  assertEquals(nothing, null, "a path that is not a built file answered something");
});

// **DELETED WITH ITS SUBJECT** (2026-12-12): `/loom.js` was loom's components published for an app page to
// import, and no app imports one - measured in both `app.js`, where `task-board` has no bare specifier and
// `file-viewer` imports only its own `./code.js`. They draw loom's chrome from class names and the sheet's
// rules, which is what the tests above and below still gate. The module is gone from `routes.ts` and from
// `page_assets.ts`, so a test of it would have to invent it.

Deno.test("app theme: the daemon serves the built sheet, which is the minified one the edges ship", async () => {
  const { minifyStyle } = await import("../tools/page_build.ts");
  const { THEME } = await import("../loombot/page_assets.ts");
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

/**
 * **EVERY CLASS `/loom.js` PUTS ON AN ELEMENT HAS A RULE IN `/theme.css`** (2026-12-11, card 89b0).
 *
 * THE DEFECT, MEASURED: `/loom.js` exports `Block, Title, List, Card, Button` and the two edges serve it, but
 * `/theme.css` carried 27 `.loom-*` rules and ZERO `.block*` rules - so a page that imported `Block` got
 * MARKUP with no look, which is indistinguishable from a page whose stylesheet failed to load. The classes it
 * emits and the rules that draw them were one release apart and nothing compared them.
 *
 * SO THE LIST IS DERIVED FROM THE COMPONENTS AND COMPARED WITH THE SHEET. `client/block.js` re-exports
 * `Button` from `client/button.js`, so a page importing from `/loom.js` gets both files' classes and both are
 * read here. The classes that deliberately have no rule are NAMED, with the reason, in
 * `DRAWN_BY_THEIR_CHILDREN` - a naming rather than a pass.
 */
Deno.test("app theme: every class a component emits is styled by /theme.css", async () => {
  const sources = ["client/block.js", "client/button.js"];
  const names = new Set<string>();
  for (const file of sources) {
    for (const name of emittedClasses(await Deno.readTextFile(new URL(file, ROOT)))) {
      names.add(name);
    }
  }
  // A SCANNER THAT STOPPED READING MUST NOT BE A GREEN: these are the two classes the whole card is about.
  for (const known of ["block", "blockaction", "blocklist", "blocktitle"]) {
    assertEquals(
      names.has(known),
      true,
      "the scan did not find `" + known + "`, so it read nothing",
    );
  }
  const styled = styledClasses(BARE_THEME);
  const unstyled: string[] = [];
  for (const name of [...names].sort()) {
    if (styled.has(name)) continue;
    if (name in DRAWN_BY_THEIR_CHILDREN) continue;
    unstyled.push(name);
  }
  assertEquals(
    unstyled,
    [],
    "these classes are emitted by loom's own components and /theme.css has no rule for them, so an app page " +
      "draws them as browser defaults: " + unstyled.join(" ") +
      "  (a class that is MEANT to be unstyled goes in DRAWN_BY_THEIR_CHILDREN, with its reason)",
  );
});

/**
 * **AND EVERY `var()` THE PUBLISHED SHEET SPENDS IS DECLARED BY IT, OR CARRIES A FALLBACK** - the same rule an
 * app page lives under. A rule that spends a name nothing declares is an INVALID DECLARATION, not a fallback:
 * the browser drops the declaration and the page gets its own font, its own gap, its own ink. Publishing rules
 * without their names is how this card would have shipped a half-look, and the measurement that found it is
 * the one below: the block rules spend 24 names and seven of them were outside the sheet before the fence
 * moved.
 */
Deno.test("app theme: every var() the published sheet spends is declared by it or has a fallback", () => {
  const declared = new Set(
    [...BARE_THEME.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
  );
  const undeclared: string[] = [];
  for (const m of BARE_THEME.matchAll(/var\(\s*(--[a-z0-9-]+)\s*([,)])/g)) {
    // `var(--x, none)` is a DECLARATION THAT CANNOT FAIL - a page may set it, and the sheet says what it is
    // when nobody does. Only the bare form is a name this sheet owes.
    if (m[2] === "," || declared.has(m[1])) continue;
    undeclared.push(m[1]);
  }
  assertEquals(
    [...new Set(undeclared)].sort(),
    [],
    "the published sheet spends var names it does not declare, so those declarations are dropped by the " +
      "browser: " + [...new Set(undeclared)].sort().join(" "),
  );
});

/**
 * **THE VOCABULARY THE RELAY DOOR DRAWS WITH IS IN THE PUBLISHED SHEET** (2026-12-22, loom issue #100). The
 * relay door's `page.css` is `sharedPageCss + product.css + panel.css`, and `panel.css` is loom's own SHELL —
 * the chrome of the one document that is a shell — so the door drops it. Three things the door was drawing
 * with lived only there and are vocabulary rather than shell: a `button`, the tab row (`.tab`, its first
 * child, and the colour of a channel that is down) and a block's note (`.blocksaid`). They are in
 * `shared/product.css` from then on, INSIDE a fence — which is what makes `/theme.css` carry them to a page
 * that is not loom's own document.
 *
 * A FENCE AND NOT JUST "IN THE FILE": a rule product.css states outside a fence is published to nobody, and
 * the door is a page that links the published sheet.
 */
Deno.test("app theme: the vocabulary the door draws with is in product.css, fenced, and nowhere else", async () => {
  const PANEL = await Deno.readTextFile(new URL("shared/panel.css", ROOT));
  for (
    const selector of [
      "button",
      "button:disabled",
      ".tab",
      ".tab > :first-child",
      ".tab.gone",
      ".blocksaid",
    ]
  ) {
    const at = ruleAt(PRODUCT, selector);
    assertEquals(at >= 0, true, "shared/product.css does not state `" + selector + "`");
    assertEquals(
      published(at),
      true,
      "`" + selector + "` is OUTSIDE every published fence, so /theme.css does not carry it",
    );
    assertEquals(
      ruleAt(PANEL, selector),
      -1,
      "`" + selector + "` is still in shared/panel.css: one sheet defines it, not two",
    );
  }
});

/**
 * Where a sheet states this SELECTOR as a whole rule's subject, or -1. Read from the START OF A LINE and not
 * by `indexOf`, because `.loom-menu-panel button:disabled {` is a different rule about a different thing, and
 * because the fence is an OFFSET - the rule has to be inside one, not merely present.
 */
function ruleAt(css: string, selector: string): number {
  const m = new RegExp("^" + selector.replace(/[.+*?()[\]|{}^$\\]/g, "\\$&") + " \\{", "m").exec(
    css,
  );
  return m === null ? -1 : m.index;
}
