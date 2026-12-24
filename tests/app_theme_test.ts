// **`/theme.css` IS ONE SHEET, AND THIS IS WHAT KEEPS IT ONE.** An app page is a document an MCP server
// hands to loom; loom serves it from its own origin, and the page links exactly one stylesheet of
// loom's: `/theme.css`. Everything a page needs to draw loom's class names (`.loom-icons`, `.loom-icon`,
// `.loom-menu`, `.loom-menu-panel`) has to be in that file, and nothing only loom's own documents use
// belongs in it. If the sheet and an app page disagree, every request still answers 200 and the menu
// draws the browser's own disclosure triangle with an unpositioned panel, so this test is what says so.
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
 * THE CLASSES A COMPONENT PUTS ON AN ELEMENT, DERIVED FROM ITS SOURCE: the `className = ...` assignments.
 * What makes it honest is what it refuses to count: A LITERAL THAT IS COMPARED AGAINST IS NOT A CLASS.
 * `props.size === "card"` picks a class, it is not one, so the comparisons (`=== "x"`, `!== "x"`) are
 * stripped before the literals are read, and what is left is what the assignment can RETURN. Without
 * that rule the scan reports `welcome` and `primary` as classes, and a gate with false findings is a
 * gate people route around.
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
 * THE EMITTED CLASSES THAT DELIBERATELY HAVE NO RULE IN THIS SHEET, each with the reason, so the gate can
 * say "not this one, and here is why" without becoming a gate nobody can satisfy.
 *
 * `card` and `tight` are `Card()`'s, a BOX WHOSE CHILDREN DRAW IT: `.card` has no rule in any stylesheet of
 * this repository, and `Card`'s own comment states the design ("the border belongs to the block; a list
 * of rows has none of its own"). An app page that draws a `Card` gets the blocks' rules and nothing else.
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
 * THE PAGE ASSETS ARE OUTSIDE THE DOOR. The door exists so that nobody USES this daemon without pairing;
 * it does not keep the front end's code secret (loom is a public repository and every byte under
 * `/assets/` is a build output). The exemption buys UNIFORMITY: the pairing page links its sheets like
 * every other page. THE LINE IT MUST KEEP: a name under `/assets/` is ALWAYS a build output, so the sheet
 * is reachable with no session, and the artifact it comes from holds only the files the build wrote.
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

/**
 * `/theme.css` is served by three deployments: this daemon, the relay's asset layer, and the homepage's
 * snapshot, and all three serve ONE form. The assertion is against the MINIFIER, not a number: the
 * build's `theme` asset is what the daemon serves, and this pins it to the bytes the other two derive
 * from the same source with the same function (`minifyStyle(THEME_CSS)`).
 */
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
