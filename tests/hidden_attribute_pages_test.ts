/**
 * THE SITES A SHAPE SCAN COULD ONLY FLAG, IN THE PAGES THAT STILL EXIST: the board's #q/#back/#list/
 * #detail (loom/library/task-board/page/app.js), and #loom-banner as the PHONE CLIENT CREATES IT AGAIN on
 * loomd's own page (relay/peer/main.ts). Card t20261009-221539-9107.
 *
 * THE PHONE PAGE'S OWN TWO SUBJECTS WENT WITH THE PAGE (2026-10-19): #loom-form was deleted from its markup
 * in 2026-10-13 and #loom-unpaired replaced it, and #loom-banner also stood in that markup - all three were
 * elements of `relay/peer_page.ts`'s shell, shipped as the committed bundle `relay/peer/page.js`. The relay
 * retired that document on 2026-10-17 and the layer (module, bundle, rig) was deleted on 2026-10-19, so the
 * rows that read that markup went with it. WHAT IS KEPT IS EVERY SUBJECT THAT OUTLIVES THE PAGE: the board's
 * four ids, and the banner's SECOND LIFE below - a div the CLIENT appends onto the panel page it wrote
 * (`installPage`), under that page's own sheet. The table underneath is what was MEASURED on 2026-10-09 and
 * says so; the retired page's own rendering is evidenced in the card rather than re-run through this rig.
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
 * ... and the banner's SECOND LIFE, which is the indirect path this card is about: installPage() creates
 * it again after document.write has replaced the document with the panel's, so there it is a div on LOOMD's
 * own page -- measured on /a/s1 with the div appended exactly as that code appends it:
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
 * none, the already-fixed case, with .fieldcol{display:flex} still matching it.
 *
 * SO THESE OWE NO LINE, and that is a decision rather than an oversight. web_panel_css.ts's own words: a
 * blanket [hidden] { display:none !important } would answer for every [hidden] on every page and HIDE the
 * next trap instead of making somebody look at it. What is asserted here instead is the property that MAKES
 * them safe -- no author display declaration reaches any of the six -- so the day one arrives this file goes
 * red naming the element, the file and the selector, rather than a switch going quiet on somebody's phone.
 *
 * WOULD BREAK: a display arriving on any rule that reaches one of the six by tag, id or class (display:flex
 * on main, on section, on a p, on a .back); an id leaving the markup (found here, not listed);
 * one of this file's own controls ceasing to carry a display (the checker has gone blind); a hiding site
 * moving out of the script named below.
 *
 * WHAT IT GIVES UP, said out loud: attribute selectors and pseudo-classes are dropped before matching, so a
 * rule that reaches the element only through one of those (and therefore cannot beat [hidden]) is reported
 * as if it could -- a red where a person should look, never a quiet pass; a selector the brace scan cannot
 * pair with a body is not seen; and the browser's UA sheet is deliberately not read, since the UA rule is
 * exactly what these six rest on. The measurement above is the evidence; this file is the leash on it.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { rulesIn } from "./css_rules.ts";
import { THEME_CSS } from "../shared/theme.ts";
import { SHELL_CSS } from "../loomd/web.ts";

interface El {
  tag: string;
  id: string;
  classes: string[];
}

/** The opening tag carrying id="..." -- the element's OWN bytes, and a throw when the markup lost it. */
function elementIn(page: string, id: string): El {
  const at = page.indexOf('id="' + id + '"');
  if (at < 0) throw new Error("#" + id + " is not in this page's markup any more");
  const open = page.lastIndexOf("<", at);
  const tag = page.slice(open + 1).match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0];
  if (tag === undefined) throw new Error("cannot read the tag of #" + id);
  const cls = page.slice(open, page.indexOf(">", at)).match(/class="([^"]*)"/)?.[1] ?? "";
  return { tag: tag.toLowerCase(), id, classes: cls.split(" ").filter((c) => c !== "") };
}

/** The <style> block a page carries, which is where an app page's own rules are. */
function sheetOf(page: string): string {
  const at = page.indexOf("<style>");
  if (at < 0) throw new Error("this page carries no <style> block");
  return page.slice(at + "<style>".length, page.indexOf("</style>", at));
}

/**
 * EVERY DISPLAY DECLARATION IN THE SHEET THAT LANDS ON THIS ELEMENT. The rule's own SUBJECT decides -- its
 * LAST compound, since "#detail dl" is about the dl and not about #detail -- and attribute selectors and
 * pseudo-classes are dropped from that compound first, so #id[hidden] and #id:not([hidden]) both count as
 * being about #id even though neither can beat the user agent's rule. Erring towards the element is
 * deliberate: the day a display reaches one of these six BY TAG OR CLASS (the indirect path this card
 * exists for -- nothing here looks for an assignment, so nothing here depends on the shape of the code),
 * this is where it has to be said, and a red a person looks at is the cheap direction.
 */
function displaysOn(sheet: string, el: El): Array<{ sel: string; value: string }> {
  const out: Array<{ sel: string; value: string }> = [];
  rulesIn(sheet, (sel, body) => {
    const value = displayIn(body);
    if (value === null) return;
    for (const one of sel.split(",")) {
      const compound = one.trim();
      if (compound === "") continue;
      const parts = compound.split(/[>+~]+/).flatMap((p) => p.trim().split(" ")).filter((p) =>
        p !== ""
      );
      if (matchesCompound(parts[parts.length - 1] ?? "", el)) out.push({ sel: compound, value });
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

/**
 * ONE COMPOUND (no combinator left in it) against one element: tag, #id, .class. A bare * matches, and an
 * attribute-only compound matches too (it is about the element's state, and dropping it is the red-ward
 * direction above).
 */
function matchesCompound(raw: string, el: El): boolean {
  const bare = raw.split("[")[0].split(":")[0].trim();
  if (bare === "" || bare === "*") return true;
  const ids = [...bare.matchAll(/#[a-zA-Z0-9_-]+/g)].map((m) => m[0].slice(1));
  if (ids.some((i) => i !== el.id)) return false;
  const classes = [...bare.matchAll(/\.[a-zA-Z0-9_-]+/g)].map((m) => m[0].slice(1));
  if (!classes.every((c) => el.classes.includes(c))) return false;
  const tag = bare.match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0].toLowerCase() ?? "";
  return tag === "" || tag === el.tag;
}

Deno.test("the board and the panel: every element a script hides rests on the user agent's [hidden] rule", async () => {
  const board = await Deno.readTextFile(
    new URL("../loom/library/task-board/page/index.html", import.meta.url),
  );
  const appJs = await Deno.readTextFile(
    new URL("../loom/library/task-board/page/app.js", import.meta.url),
  );
  const peerMain = await Deno.readTextFile(new URL("../relay/peer/main.ts", import.meta.url));
  // THE BOARD LINKS THEME_CSS (served at /theme.css), which is the second sheet the measurement ran against:
  // a display arriving on a shared component is as much this page's problem as one in its own <style>.
  const SHEETS: Record<string, string> = { board: sheetOf(board) + "\n" + THEME_CSS };
  // ONE PAGE IN THIS TABLE, because it is the only one left whose MARKUP carries these elements: the panel's
  // #loom-banner is not in a markup string at all - the client APPENDS it - and it is held against SHELL_CSS
  // at the end of this test instead.
  const MARKUP: Record<string, string> = { board };

  // THE CONTROL, and it is what stops this test from passing blind: the same check, on an element of this
  // very page that really does carry one. A checker reading the wrong sheet, or splitting selectors wrong,
  // finds nothing here and fails -- the same trap as a scan of a sheet that is not the one served.
  const control = displaysOn(SHEETS.board, { tag: "div", id: "", classes: ["rowtop"] })
    .filter((d) => d.value !== "none");
  assert(
    control.length > 0,
    "the checker can see a display rule at all: .rowtop on the board page is display:flex, measured flex " +
      "while hidden in the rig -- a checker that reports nothing here would pass this whole file blind",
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
  // is deleted - `relay/peer_page.ts` and the bundle it inlined. The banner that page carried is still hidden
  // by the client and is still checked, as the div the client APPENDS onto the panel page below. The count
  // stays an assertion so a row deleted to make a red go away is caught right here.
  assert(ROWS.length >= 4, "the card's four surviving elements are all here: " + ROWS.length);
  for (const row of ROWS) {
    const el = elementIn(MARKUP[row.markup], row.id);
    // THE ASSERTION THE WHOLE FILE IS FOR: nothing but the user agent's rule may reach this element. A
    // display:flex arriving on form, on button, on main, on section, or on a class one of them wears, fails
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
  // **AND THE BANNER'S OTHER LIFE, which is the INDIRECT PATH this card is about.** installPage() CREATES
  // #loom-banner AGAIN after document.write has replaced the whole document with the panel's: the element
  // the code hides at that moment is a div on LOOMD's own page under LOOMD's sheet, and the phone shell's
  // sheet went with the document it was in. Measured in the rig the same way and in BOTH class states (the
  // message state wears .bad): hidden -> display none, box 0px, no author rule matching, at all three
  // viewports. Held against SHELL_CSS, which is what the panel page is served with and which PANEL_CSS is
  // interpolated into (asserted in tests/web_test.ts). It is APPENDED and not found in markup, because that
  // is how the code makes it.
  assert(
    displaysOn(SHELL_CSS, { tag: "div", id: "provform", classes: ["fieldcol"] }).some((d) =>
      d.value !== "none"
    ),
    "the checker reads the shell's own sheet too: .fieldcol really does give #provform a display",
  );
  for (const classes of [[], ["bad"]]) {
    assertEquals(
      displaysOn(SHELL_CSS, { tag: "div", id: "loom-banner", classes }),
      [],
      "a #loom-banner appended onto the panel's page (classes: " + JSON.stringify(classes) +
        ") must have no author display declaration either: the UA [hidden] rule is what hides it there",
    );
  }
  // AND THE HIDING SITE ITSELF, kept because the banner outlives the page that was written around it: the
  // client appends #loom-banner onto the panel's page and hides it by this one line. No ROW above can hold
  // it - the element is in no markup string, the code makes it - so it is held here, and a move still fails.
  assertStringIncludes(
    peerMain,
    'banner.hidden = said === "";',
    "relay/peer/main.ts still hides the #loom-banner it appends onto the panel's page",
  );
});
