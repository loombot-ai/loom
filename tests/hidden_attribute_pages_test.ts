/**
 * The board's #q, #back, #list and #detail are hidden by setting the `hidden` attribute, which works
 * only while nothing but the user agent's own `[hidden] { display: none }` is in play: ANY author
 * `display` declaration outranks a UA rule whatever its specificity, so the attribute would then do
 * nothing, and no unit test of the JS could see it.
 *
 * A blanket `[hidden] { display: none !important }` would hide the next such trap instead of surfacing
 * it, so this file asserts the property that makes the four safe: no author display declaration reaches
 * any of them. It goes red naming the element, the file and the selector when one does, when an id
 * leaves the markup, when a hiding site moves out of the script it reads, or when its own control
 * (`.rowtop`, which does carry a display) stops being seen -- the checker gone blind.
 *
 * Attribute selectors and pseudo-classes are dropped before matching, which errs toward a red; a
 * selector the brace scan cannot pair with a body is not seen. The ancestor chain is checked, so a rule
 * scoped to a component (`.loom-menu-panel button`) is not reported against a #back outside one; a
 * selector whose ancestor the page builds at runtime is not seen, and none of the four has one.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { elementsIn, type MarkupEl, reaches, rulesIn } from "./css_rules.ts";
import { ownCss } from "./page_css.ts";
import { SHEET_TEXT } from "../shared/sheet_text.ts";

/** The element carrying id="..." in the page's OWN markup, WITH the chain it sits inside -- and a throw when
 *  the markup lost it, which is how a deleted id is caught rather than quietly passing. */
function elementIn(page: string, id: string): MarkupEl {
  const el = elementsIn(page).find((e) => e.id === id);
  if (el === undefined) throw new Error("#" + id + " is not in this page's markup any more");
  return el;
}

/**
 * Every display declaration in the sheet that reaches `el`: the rule's subject (its last compound --
 * "#detail dl" is about the dl) and the chain above it must both match. Attribute selectors and
 * pseudo-classes are dropped from every compound and a sibling combinator is taken as satisfied; both
 * err toward a red a person looks at rather than a quiet pass.
 */
function displaysOn(sheet: string, el: MarkupEl): Array<{ sel: string; value: string }> {
  const out: Array<{ sel: string; value: string }> = [];
  rulesIn(sheet, (sel, body) => {
    const value = displayIn(body);
    if (value === null) return;
    for (const one of sel.split(",")) {
      const part = one.trim();
      if (part === "") continue;
      if (reaches(part, el)) out.push({ sel: part, value });
    }
  });
  return out;
}

/** What a rule's body declares for display, or null: read by property, never by matching a string in it. */
function displayIn(body: string): string | null {
  for (const decl of body.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    if (decl.slice(0, at).trim().toLowerCase() !== "display") continue;
    return decl.slice(at + 1).trim().toLowerCase();
  }
  return null;
}

Deno.test("the board: every element its script hides rests on the user agent's [hidden] rule", async () => {
  const BOARD_PAGE = new URL("../loom/library/task-board/src/index.html", import.meta.url);
  const board = await Deno.readTextFile(BOARD_PAGE);
  const appJs = await Deno.readTextFile(
    new URL("../loom/library/task-board/src/app.js", import.meta.url),
  );
  // THE BOARD LINKS SHEET_TEXT.product (served at /theme.css), which is the second sheet the measurement ran against:
  // a display arriving on a shared component is as much this page's problem as one in its own <style>.
  // The page's OWN rules are the sheet it links now (src/board.css) plus anything inline: ownCss
  // resolves that from the page, in document order, and names the file a rule came from.
  const SHEETS: Record<string, string> = {
    board: (await ownCss(BOARD_PAGE)).sheet + "\n" + SHEET_TEXT.product,
  };
  // ONE PAGE IN THIS TABLE, and it is the only one this file can have: the board's markup is the only page
  // left whose bytes carry any of the four, and `app.js` finds them by id - so the markup is the oracle for
  // the element's tag, its classes AND the chain it sits inside (which is what tells a scoped rule from one
  // that reaches it: tests/css_rules.ts's `reaches`).
  const MARKUP: Record<string, string> = { board };

  // THE CONTROL, and it is what stops this test from passing blind: the same check, on an element of this
  // very page that really does carry one. A checker reading the wrong sheet, or splitting selectors wrong,
  // finds nothing here and fails -- the same trap as a scan of a sheet that is not the one served.
  const control = displaysOn(SHEETS.board, { tag: "div", id: "", classes: ["rowtop"], inside: [] })
    .filter((d) => d.value !== "none");
  assert(
    control.length > 0,
    "the checker can see a display rule at all: .rowtop on the board page is display:flex, measured flex " +
      "while hidden in the rig -- a checker that reports nothing here would pass this whole file blind",
  );

  // THE SECOND CONTROL, for the half that changed: the SAME sheet, an element that IS inside the menu panel,
  // and the panel's scoped rule reaches it. Without this, `reaches` answering "no" to everything would pass
  // this whole file -- it would report no display rule on any of the four, which is exactly what it reports
  // now, and nobody would know the difference.
  const inPanel = displaysOn(SHEETS.board, {
    tag: "button",
    id: "refresh",
    classes: [],
    inside: [{ tag: "div", id: "", classes: ["loom-menu-panel"], inside: [] }],
  }).filter((d) => d.value !== "none");
  assert(
    inPanel.some((d) => d.sel === ".loom-menu-panel button"),
    "the chain is CHECKED and not a blanket no: a button INSIDE the panel is reached by the panel's rule",
  );

  // THE TABLE: the element (found in the markup), the page whose sheets are read for it, and every site that
  // hides it. A hiding site that moves fails here, so this cannot rot into a list of safe ids nobody hides.
  const ROWS: Array<{ id: string; markup: string; hides: Array<[string, string, string]> }> = [
    {
      id: "q",
      markup: "board",
      hides: [["loom/library/task-board/src/app.js", appJs, 'el("q").hidden = !on']],
    },
    {
      id: "back",
      markup: "board",
      hides: [["loom/library/task-board/src/app.js", appJs, 'el("back").hidden = on']],
    },
    {
      id: "list",
      markup: "board",
      hides: [["loom/library/task-board/src/app.js", appJs, "list.hidden = true"]],
    },
    {
      id: "detail",
      markup: "board",
      hides: [["loom/library/task-board/src/app.js", appJs, "detail.hidden = true"]],
    },
  ];

  // The count stays an assertion so that a row deleted to make a red go away is caught right here.
  assert(ROWS.length >= 4, "the card's four surviving elements are all here: " + ROWS.length);
  for (const row of ROWS) {
    const el = elementIn(MARKUP[row.markup], row.id);
    // THE ASSERTION THE WHOLE FILE IS FOR: nothing but the user agent's rule may reach this element. A
    // display:flex arriving on input, on button, on main, on section, or on a class one of them wears, fails
    // here naming the selector -- instead of the element sitting on a phone's screen with hidden set.
    assertEquals(
      displaysOn(SHEETS[row.markup], el),
      [],
      "#" + row.id + " (" + el.tag + " on the " + row.markup +
        " page) must have no author display declaration: the attribute is beaten by any one of them",
    );
    for (const [file, text, code] of row.hides) {
      assertStringIncludes(text, code, file + " still hides #" + row.id + ": " + code);
    }
  }
});
