/**
 * ONE ICON BUTTON, DEFINED ONCE — the palette's lesson applied to a piece of chrome.
 *
 * `shared/theme.ts` exists because the palette was copied four times and one copy disagreed, so a shipped
 * app drew a dark viewer inside a light loombot. The icon button then did the same thing more quietly: two
 * shipped app pages each carried their own 40 x 40 / 20 px / stroked-glyph rules, and a third copy was
 * written by hand before anyone looked (2026-10-09). Nothing about that fails a test -- the pages simply
 * drift apart a pixel and a stroke weight at a time.
 *
 * So the rule lives in the theme, under a PREFIXED class (the sheet is linked by pages we do not own, and
 * `.icon` is a name an app may already use), and this file is what stops copy four: a page that defines its
 * own icon geometry, or forgets the class, fails here.
 *
 * AND THE STRIP THEY SIT IN, which is how the very same fault came back a second time (2026-10-09). The
 * button's geometry was collected; the space BETWEEN two of them was not -- the board's .icons said
 * gap:0.75rem and the viewer's #actions gap:0.4rem, one declaration per page, 12px against 6.4px, and a
 * person comparing the two pages saw it. So the strip's gap is a piece of chrome too: the theme names it
 * (--icon-gap) and spends it in .loom-icons, both pages name that class, and the two tests at the bottom of
 * this file are what keeps a third copy from being written.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { THEME_CSS } from "../shared/theme.ts";
import { rulesIn } from "./css_rules.ts";

const PAGES = {
  "task-board": new URL("../loom/library/task-board/page/index.html", import.meta.url),
  "file-viewer": new URL("../loom/library/file-viewer/assets/index.html", import.meta.url),
};

/** The geometry that IS the decision: instead of a copy, a page names the class and gets these. */
const GEOMETRY = [
  ".loom-icon {",
  "width: 40px;",
  "height: 40px;",
  "stroke-width: 2;",
  "pointer-events: none;",
  // AND THE FACE: 6px of radius against the viewer's own 4px is the same drift one level down, so the shared
  // rule carries the border, the fill and the hover too -- a size-only rule gave two buttons of the same size
  // that were visibly not the same button.
  "border: 1px solid var(--line);",
  "border-radius: 6px;",
  "background: var(--panel);",
];

Deno.test("theme: the icon button's geometry is defined HERE, once", () => {
  for (const piece of GEOMETRY) assertStringIncludes(THEME_CSS, piece);
  assertStringIncludes(
    THEME_CSS,
    ".loom-icon svg {",
    "the glyph is sized with the button, not by each page",
  );
});

Deno.test("theme: no app page carries its own copy of the icon button", async () => {
  for (const [name, url] of Object.entries(PAGES)) {
    const page = await Deno.readTextFile(url);
    // A selector for the button itself, whether the old bare `.icon` or `button.icon`. `.icons` (a strip of
    // them, which IS a page's own layout) does not match, deliberately: only the button's geometry is shared.
    assert(
      !/\.icon\s*\{/.test(page),
      name + " defines its own .icon rule; that belongs in shared/theme.ts",
    );
    assert(!/button\.icon/.test(page), name + " defines its own button.icon rule");
    assert(
      !/place-items/.test(page) && !/stroke-width/.test(page),
      name + " carries icon geometry (place-items / stroke-width); it must come from the theme",
    );
    assertStringIncludes(page, 'class="loom-icon"', name + " must use the theme's class");
    assertStringIncludes(
      page,
      'href="/theme.css"',
      name + " must link the sheet the class comes from",
    );
  }
});

/**
 * Every spacing declaration a sheet makes in a rule that NAMES one of `names` -- a name being the strip's own
 * id or class, so ".icons" does not fire on ".icons2". "gap" AND "margin" are the two the fault is made of;
 * 0 and auto are let through, because the absence of space and ALIGNMENT are not rhythm (the same line
 * loombot's own spacing audit draws in web_test.ts).
 */
function spacingOnStrip(
  sheet: string,
  names: string[],
): Array<{ sel: string; decl: string; at: number }> {
  const out: Array<{ sel: string; decl: string; at: number }> = [];
  rulesIn(sheet, (sel, body, at) => {
    if (!names.some((n) => new RegExp("[.#]" + n + "(?![\\w-])").test(sel))) return;
    for (const d of body.matchAll(/([a-z-]+)\s*:\s*([^;]*)/g)) {
      const prop = d[1];
      const value = d[2].trim();
      const margin = prop === "margin" || /^margin-(top|right|bottom|left)$/.test(prop);
      const gap = prop === "gap" || prop === "row-gap" || prop === "column-gap";
      if (!gap && !margin) continue;
      if (margin && value.split(/\s+/).every((t) => t === "0" || t === "auto")) continue;
      out.push({ sel, decl: prop + ": " + value, at: at + (d.index ?? 0) });
    }
  });
  return out;
}

Deno.test("theme: the icon strip's gap is defined HERE, once", () => {
  assertStringIncludes(
    THEME_CSS,
    "--icon-gap: 0.75rem;",
    "the space between two icon buttons has to be a value the theme names",
  );
  const at = THEME_CSS.indexOf(".loom-icons {");
  assert(
    at > 0,
    "the theme has no .loom-icons rule: a gap per page is the bug this is here to stop",
  );
  const strip = THEME_CSS.slice(at, THEME_CSS.indexOf("}", at));
  assertStringIncludes(strip, "display: flex", "the strip is a row, and the row is the theme's");
  assertStringIncludes(
    strip,
    "gap: var(--icon-gap)",
    "the strip must SPEND the named gap rather than carry a number of its own",
  );
});

/**
 * **THE APP MENU, AND IT IS THE SAME DISCIPLINE ONE PIECE OF CHROME LATER** (card t20261020-181818-5573).
 * The viewer's header had four buttons; they became ONE menu button whose panel holds Back, Refresh, Edit and
 * Close. loombot's own two menus then disagreed about what a panel IS — the Apps menu is one rounded box with
 * plain rows, the agent menu draws every row as its own bordered box — and a third, written on its own, would
 * have picked one at random. So the look is here, and what is pinned is the DECISION rather than the pixels:
 * ONE border on the panel, PLAIN ROWS inside it (a bordered row inside a bordered panel is a box in a box, and
 * it makes a four-item menu read as four buttons), hover and focus as the affordance, and an action that
 * cannot be taken drawn DISABLED and dim rather than taken away — because inside a closed menu the absence of
 * an item can no longer be the sentence it used to be.
 *
 * AND THE DISCLOSURE IS NATIVE: `<details>`/`<summary>`, so there is no menu component to drift. The page may
 * close it (state), not re-implement it.
 */
Deno.test("theme: the app menu's panel is defined HERE, once, and a page names it", async () => {
  for (
    const piece of [
      ".loom-menu {",
      // the panel: one border, and rows that have NONE of their own
      ".loom-menu-panel {",
      "border: 1px solid var(--line);",
      "background: var(--panel);",
      // ONE ROW, for a BUTTON and for a LINK: the app switcher's app rows are real <a>s (cmd-click puts one
      // in its own tab), so the two wear one face rather than two that agree by luck.
      ".loom-menu-panel button,",
      ".loom-menu-panel a {",
      "border: 0;",
      "background: none;",
      // the affordance, and the disabled state
      ".loom-menu-panel button:hover,",
      ".loom-menu-panel button:disabled {",
      // THE MARKER AND THE SEPARATOR, which are what a fourth menu inherits rather than invents
      '.loom-menu-panel [aria-current="true"] {',
      ".loom-menu-panel .danger {",
      ".loom-menu-sep {",
      // the disclosure marker a browser draws inside a summary is taken back out
      ".loom-menu > summary::-webkit-details-marker {",
    ]
  ) {
    assertStringIncludes(THEME_CSS, piece, "the menu's look belongs in shared/theme.ts");
  }
  const panel = THEME_CSS.slice(
    THEME_CSS.indexOf(".loom-menu-panel button,"),
    THEME_CSS.indexOf("}", THEME_CSS.indexOf(".loom-menu-panel button,")),
  );
  // A ROW MAY NOT DRAW A BOX OF ITS OWN — IT TAKES ONE AWAY. `border: 0` is the point ("plain rows"): a page's
  // own `header button` rule gives every button a border, and the panel's rows must not inherit it. Any OTHER
  // border declaration on a row is the fault: a bordered row inside a bordered panel is what makes a
  // four-item menu read as four buttons (loombot's own agent menu, 2026-10-20). `border-radius` is not the
  // fault — it rounds the HOVER HIGHLIGHT, which without it pokes out of the panel's rounded corners.
  assertEquals(
    [...panel.matchAll(/(?:^|[;\s])border:\s*([^;]+);/g)].map((m) => m[1].trim()),
    ["0"],
    "a menu row draws no border of its own, and no radius is a border: one border on the panel — " +
      panel,
  );

  // **BOTH PAGES NAME IT**, which is the whole point of a sheet two apps share: the viewer's header and the
  // board's row are the SAME chrome now (the card asks for "the same treatment" on both), each a native
  // disclosure in the theme's class with the theme's panel — and neither writes a look of its own.
  const ITEMS = {
    // (the Back row went with the tree screen — card t20261026-023551-35ae: the crumb and the ".." row
    // are the upward paths, and one menu row fewer is one row fewer to read)
    "file-viewer": ["refresh", "edit", "close"],
    "task-board": ["refresh", "close"],
  };
  for (const [name, items] of Object.entries(ITEMS)) {
    const page = await Deno.readTextFile(PAGES[name as keyof typeof PAGES]);
    assertStringIncludes(page, 'class="loom-menu"', name + " must name the theme's menu class");
    assertStringIncludes(page, "<details", name + ": the disclosure is NATIVE, not a component");
    assertStringIncludes(page, "<summary", name + ": and its trigger is a <summary>");
    assertStringIncludes(
      page,
      'class="loom-menu-panel"',
      name + ": and the panel is the theme's too",
    );
    for (const item of items) {
      assertStringIncludes(page, 'id="' + item + '"', name + "'s menu holds " + item);
    }
    const at = page.indexOf("<style>");
    const sheet = page.slice(at, page.indexOf("</style>", at));
    const restyled: string[] = [];
    rulesIn(sheet, (sel, body) => {
      assert(
        !/\bloom-menu\b/.test(sel),
        name + " may not restyle the menu (" + sel + "): its look is the theme's",
      );
      if (/\bloom-menu\b/.test(body)) restyled.push(sel);
    });
    assertEquals(restyled, [], name + " may not reach the menu through a body rule either");
  }
});

/**
 * WHAT THIS REFUSES, precisely: a rule in either page's own <style> naming the element that carries the
 * theme's .loom-icons class, declaring a gap or a margin. NOT a shape -- the names come from the page's OWN
 * MARKUP, read by the test, so a page that renames its container is still read -- and the two declarations
 * refused are exactly the ones the fault was made of.

 *
 * WHAT IT GIVES UP, said out loud: a page could still space its icon buttons with a margin on the BUTTONS, or
 * by wrapping one in an element; an app that links /theme.css may write any gap it likes, and only the two
 * pages loombot ships are read here; and a strip reached by a selector that does not name it (say
 * "header > span:nth-child(3)") is not read at all. Each of those is a new, deliberate act -- what happened
 * twice was a declaration copied from the page next door.
 */
Deno.test("theme: no app page spaces its own icon strip", async () => {
  const bad: string[] = [];
  for (const [name, url] of Object.entries(PAGES)) {
    const page = await Deno.readTextFile(url);
    const tag = /<[a-z]+[^>]*\sclass="[^"]*\bloom-icons\b[^"]*"[^>]*>/.exec(page);
    if (tag === null) {
      bad.push(name + " carries no .loom-icons element: its strip would get no gap at all");
      continue;
    }
    const classes = (/\sclass="([^"]*)"/.exec(tag[0]) as RegExpExecArray)[1].trim().split(/\s+/);
    const id = /\sid="([^"]*)"/.exec(tag[0]);
    const names = [...classes, ...(id === null ? [] : [id[1]])];
    const styleAt = page.indexOf("<style>") + "<style>".length;
    const sheet = page.slice(styleAt, page.indexOf("</style>", styleAt));
    for (const d of spacingOnStrip(sheet, names)) {
      const line = page.slice(0, styleAt + d.at).split("\n").length;
      bad.push(name + " page/index.html:" + line + " -- " + d.sel + " { " + d.decl + " }");
    }
  }
  assertEquals(
    bad,
    [],
    "an app page wrote its own gap or margin on the icon strip. The space between two icon buttons is ONE " +
      "value, --icon-gap, spent by .loom-icons in shared/theme.ts, and that is what stops the two pages " +
      "drifting apart a pixel at a time: this exact pair of declarations (0.75rem in the board, 0.4rem in " +
      "the viewer) was reported from the two pages side by side on 2026-10-09, four months after the button's " +
      "own radius had been collected from the same two pages. Alignment stays a page's own (margin: auto " +
      "passes); the space BETWEEN the buttons does not.",
  );
});
