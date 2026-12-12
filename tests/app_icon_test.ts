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

import { rulesIn } from "./css_rules.ts";
import { ownCss } from "./page_css.ts";

const PAGES = {
  "task-board": new URL("../loom/library/task-board/src/index.html", import.meta.url),
  "file-viewer": new URL("../loom/library/file-viewer/src/index.html", import.meta.url),
};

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
      'href="/assets/theme.css"',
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
    const own = await ownCss(url);
    const page = own.html;
    const tag = /<[a-z]+[^>]*\sclass="[^"]*\bloom-icons\b[^"]*"[^>]*>/.exec(page);
    if (tag === null) {
      bad.push(name + " carries no .loom-icons element: its strip would get no gap at all");
      continue;
    }
    const classes = (/\sclass="([^"]*)"/.exec(tag[0]) as RegExpExecArray)[1].trim().split(/\s+/);
    const id = /\sid="([^"]*)"/.exec(tag[0]);
    const names = [...classes, ...(id === null ? [] : [id[1]])];
    for (const d of spacingOnStrip(own.sheet, names)) {
      bad.push(name + " " + own.where(d.at) + " -- " + d.sel + " { " + d.decl + " }");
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
