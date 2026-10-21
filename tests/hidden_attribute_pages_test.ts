/**
 * THE SITES A SHAPE SCAN COULD ONLY FLAG, IN THE PAGES THAT STILL EXIST: the board's #q/#back/#list/
 * #detail (loom/library/task-board/page/app.js). Card t20261009-221539-9107.
 *
 * EVERY OTHER SUBJECT THIS FILE WAS WRITTEN FOR IS GONE, EACH ONE WITH THE CODE THAT MADE IT. #loom-form was
 * deleted from the phone page's markup on 2026-10-13 and #loom-unpaired replaced it; #loom-banner stood in
 * that markup too - all three were elements of `relay/peer_page.ts`'s shell, shipped as the committed bundle
 * `relay/peer/page.js`. The relay retired that document on 2026-10-17, the layer (module, bundle, rig) was
 * deleted on 2026-10-19, and the CLIENT that appended #loom-banner onto the panel page it wrote
 * (`relay/peer/main.ts`, `installPage`) was deleted in the pass that closed card t20261019-072258-74fb:
 * nothing imported that file, nothing loaded it, and no route served the document it belonged to - the edge's
 * page is the client at `/client/`, built from `client/pages/session.js`. A banner appended by a client that
 * does not exist is not a subject, so the board's four ids are what is left.
 *
 * THE TABLES BELOW ARE WHAT WAS MEASURED ON 2026-10-09 and say so: the retired page's own rendering is
 * evidenced in the card rather than re-run through this rig.
 *
 * It comes out of d485, whose lesson was that a scan by SHAPE misses the INDIRECT path: #provkeys was
 * hidden by provShow(id, shown) rather than by an assignment, so a grep for el.hidden = never saw it, and
 * the key fields sat on screen beside the line that replaced them.
 *
 * THE SHAPE OF THE BUG: the user agent's own [hidden] { display:none } is a UA rule, and ANY author display
 * declaration outranks it whatever the specificity. So setting the attribute on an element whose own rule
 * (or whose class's) sets a display does NOTHING AT ALL, and no unit test can see it: the JS is right and
 * the sheet is wrong. CSS text is not evidence; only a real browser is.
 *
 * MEASURED, and this is the evidence behind this file: real headless Chrome, with the rig in
 * ~/.loom/library/measuring-an-app-pages-layout-in-chrome/hiddenprobe.ts (given a /phone page and the
 * board's four ids for this card). Per cell: the element's hidden attribute is set in the page, a forced
 * reflow is taken, and the COMPUTED display is read -- plus the author rules whose selector MATCHES the
 * element (the UA sheet is not in the CSSOM, so the UA's own [hidden] rule cannot appear there).
 * 2026-10-09, worktree hidprobe at a8b162b7, six elements x three viewports:
 *
 *   element (tag)        page   1400x900   phone 390x844   tablet 720x900   author rules setting a display
 *   #q (input)           board  none       none            none             NONE
 *   #back (button)       board  none       none            none             NONE
 *   #list (main)         board  none       none            none             NONE
 *   #detail (section)    board  none       none            none             NONE
 *   #loom-form (form)    phone  none       none            none             NONE
 *   #loom-banner (div)   phone  none       none            none             NONE
 *
 * ... and the banner's SECOND LIFE, which was the INDIRECT path this card was about: installPage() created it
 * again after document.write had replaced the document with the panel's, so there it was a div on LOOMD's own
 * page -- measured on /a/s1 with the div appended exactly as that code appended it:
 *
 *   #loom-banner (div)   conv   none       none            none             NONE   [plain]
 *   #loom-banner.bad     conv   none       none            none             NONE   [message state]
 *
 * All twenty-four cells (the eighteen above, plus the banner's six): hidden -> computed display NONE, box
 * 0px. NONE in the last column is the finding:
 * nothing but the user agent's own rule is in play, so the attribute wins by itself and no restatement line
 * is owed. And the rig was NOT BLIND, which is what makes a clean table worth having: in the same runs the
 * same toggle on .bar and .rowtop (board, display:flex) and on #loom-form label (phone, display:block) read
 * those displays WHILE HIDDEN -- a dead switch, caught by this exact scan -- and #provform (settings) read
 * none, the already-fixed case. The phone half of that control went with the box it belonged to, and the
 * board's .rowtop is the one this file still carries (the `control` below).
 *
 * SO THESE OWE NO LINE, and that is a decision rather than an oversight. shared/web_panel_css.ts's own words: a
 * blanket [hidden] { display:none !important } would answer for every [hidden] on every page and HIDE the
 * next trap instead of making somebody look at it. What is asserted here instead is the property that MAKES
 * them safe -- no author display declaration reaches any of the four -- so the day one arrives this file goes
 * red naming the element, the file and the selector, rather than a switch going quiet on somebody's phone.
 *
 * WOULD BREAK: a display arriving on any rule that reaches one of the four by tag, id or class (display:flex
 * on main, on section, on a p, on a .back); an id leaving the markup (found here, not listed);
 * one of this file's own controls ceasing to carry a display (the checker has gone blind); a hiding site
 * moving out of the script named below.
 *
 * WHAT IT GIVES UP, said out loud: attribute selectors and pseudo-classes are dropped before matching, so a
 * rule that reaches the element only through one of those (and therefore cannot beat [hidden]) is reported
 * as if it could -- a red where a person should look, never a quiet pass; a selector the brace scan cannot
 * pair with a body is not seen; and the browser's UA sheet is deliberately not read, since the UA rule is
 * exactly what these four rest on. THE ANCESTOR CHAIN IS CHECKED, and that is what changed on 2026-10-21: a
 * rule scoped to a COMPONENT (`shared/theme.ts`'s `.loom-menu-panel > button`) used to be reported against
 * #back, because only a selector's subject was matched and #back is a button -- one that sits in the header's
 * search row and not inside any menu panel. The chain is now read from the same markup that already answers
 * an element's tag and classes, so a rule is reported when it can actually REACH the element. A selector
 * whose ancestor the page builds at RUNTIME is the shape this still cannot see; none of the four has one.
 * The measurement above is the evidence; this file is the leash on it.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { elementsIn, type MarkupEl, reaches, rulesIn } from "./css_rules.ts";
import { THEME_CSS } from "../shared/theme.ts";

/** The element carrying id="..." in the page's OWN markup, WITH the chain it sits inside -- and a throw when
 *  the markup lost it, which is how a deleted id is caught rather than quietly passing. */
function elementIn(page: string, id: string): MarkupEl {
  const el = elementsIn(page).find((e) => e.id === id);
  if (el === undefined) throw new Error("#" + id + " is not in this page's markup any more");
  return el;
}

/** The <style> block a page carries, which is where an app page's own rules are. */
function sheetOf(page: string): string {
  const at = page.indexOf("<style>");
  if (at < 0) throw new Error("this page carries no <style> block");
  return page.slice(at + "<style>".length, page.indexOf("</style>", at));
}

/**
 * EVERY DISPLAY DECLARATION IN THE SHEET THAT REACHES THIS ELEMENT, which is the property this file is for:
 * #back rests on the user agent's [hidden] rule only while NO author display declaration lands on it. What
 * decides is the rule's subject (its last compound: "#detail dl" is about the dl, not about #detail) AND the
 * chain above it -- `.loom-menu-panel > button` is a button whose PARENT is a menu panel, so it says nothing
 * about a button in the header's search row. Attribute selectors and pseudo-classes are dropped from every
 * compound before matching (a rule reaching an element only through one of those cannot beat [hidden]
 * either), and a sibling combinator is taken as satisfied: both are the red-ward direction, a red a person
 * looks at rather than a quiet pass. The day a display reaches one of these four BY TAG, CLASS OR THE
 * COMPONENT IT SITS IN -- the indirect path this card exists for -- this is where it is said.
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
  const board = await Deno.readTextFile(
    new URL("../loom/library/task-board/page/index.html", import.meta.url),
  );
  const appJs = await Deno.readTextFile(
    new URL("../loom/library/task-board/page/app.js", import.meta.url),
  );
  // THE BOARD LINKS THEME_CSS (served at /theme.css), which is the second sheet the measurement ran against:
  // a display arriving on a shared component is as much this page's problem as one in its own <style>.
  const SHEETS: Record<string, string> = { board: sheetOf(board) + "\n" + THEME_CSS };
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
    inPanel.some((d) => d.sel === ".loom-menu-panel > button"),
    "the chain is CHECKED and not a blanket no: a button INSIDE the panel is reached by the panel's rule",
  );

  // THE TABLE: the element (found in the markup), the page whose sheets are read for it, and every site that
  // hides it. A hiding site that moves fails here, so this cannot rot into a list of safe ids nobody hides.
  const ROWS: Array<{ id: string; markup: string; hides: Array<[string, string, string]> }> = [
    {
      id: "q",
      markup: "board",
      hides: [["loom/library/task-board/page/app.js", appJs, 'el("q").hidden = !on']],
    },
    {
      id: "back",
      markup: "board",
      hides: [["loom/library/task-board/page/app.js", appJs, 'el("back").hidden = on']],
    },
    {
      id: "list",
      markup: "board",
      hides: [["loom/library/task-board/page/app.js", appJs, "list.hidden = true"]],
    },
    {
      id: "detail",
      markup: "board",
      hides: [["loom/library/task-board/page/app.js", appJs, "detail.hidden = true"]],
    },
  ];

  // FOUR AND NOT SIX (2026-10-19): the card's other two were elements of the phone page's own markup, which
  // is deleted - `relay/peer_page.ts` and the bundle it inlined - and the banner's second life went the same
  // way, with the shell that appended it (`relay/peer/main.ts`, deleted under card t20261019-072258-74fb).
  // The count stays an assertion so a row deleted to make a red go away is caught right here.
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
