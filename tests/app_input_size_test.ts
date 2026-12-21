/**
 * A TEXT ENTRY IS 16px, ON BOTH APP PAGES — AND THE NUMBER COMES FROM THE THEME, NOT FROM THE PAGE.
 *
 * Xiaohu, 2026-10-09, of the board's search box: "why is it not 16px?" The mechanism is measurable and was
 * not a forgotten number: the shared layer HAS three audited text sizes (shared/theme.ts: --type-body 16px 'what
 * you read and TYPE', --type-label 14px the chrome you operate, --type-meta 12px de-emphasised), web_shell_css.ts
 * already writes the iOS rule out in its own words — Safari zooms a focused form control below 16px and does
 * NOT restore the scale when focus leaves — and BOTH app pages were outside that scale: the board's body is
 * 15px and its `#q { font: inherit }` inherited it, the viewer's body is 14px and CodeMirror's contenteditable
 * inherited that. Measured in real Chrome on the served pages (2026-10-09): board 15px and viewer 14px at
 * 1400x900 AND at 390x844, against 16px for every shell field (the composer, the provider boxes, the rename
 * field, the pairing readout).
 *
 * WHAT THIS FILE HOLDS, and how, in the shape tests/app_icon_test.ts established: THE ENTRIES COME FROM THE
 * PAGE'S OWN MARKUP (every <input>/<textarea> is found here, not listed), the rules come from the page's OWN
 * <style> read with the same brace scanner, and what is compared is the EFFECTIVE size — the most specific
 * matching declaration, or the page's own base when the rule says `inherit`, or the browser's own ~13.33px
 * for a form control that nothing sizes at all. A hard 16px in the page would pass the size test and fail
 * the second one: the declaration has to SPEND --type-body, so the value lives in one place, which is the whole
 * lesson of the icon gap beside it (--icon-gap) one tier down.
 *
 * THE MACHINERY IS NO LONGER IN THIS FILE: tests/css_size.ts now holds the cascade model, the theme's size
 * names and the effective-size answer, because a SECOND test reads a size as of 2026-10-09 -- the viewer's
 * READING body, tests/app_reading_size_test.ts. What stays here is only what is about a TEXT ENTRY.
 *
 * WHAT IT GIVES UP, said out loud: a text entry reached by a selector the model cannot read (a descendant, a
 * pseudo-class, an attribute) is not checked; a size in em/% is resolved against the page's base only, and
 * against nothing at all it FAILS rather than guesses; only the two pages loombot ships are read; and the
 * viewer's editor container is declared here rather than found, because its contenteditable is created at
 * runtime — the declaration is held to the app's own code by an assertion on that code.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  controlsIn,
  effectiveSize,
  fontShorthandPx,
  px,
  ROOT,
  sizeDeclarations,
  themeSizes,
} from "./css_size.ts";
import type { El } from "./css_size.ts";
import { ownCss } from "./page_css.ts";

const PAGES = {
  "task-board": new URL("../loom/library/task-board/src/index.html", import.meta.url),
  "file-viewer": new URL("../loom/library/file-viewer/src/index.html", import.meta.url),
};

const desc = (el: El) =>
  el.tag + (el.id === "" ? "" : "#" + el.id) + el.classes.map((c) => "." + c).join("");
const BODY: El = { tag: "body", id: "", classes: [] };
Deno.test("app pages: a text entry is 16px, and it gets there by spending the theme's own name", async () => {
  const { vars, clashes } = themeSizes();
  assertEquals(
    clashes,
    [],
    "the theme's size names must each be defined once: a page spending one gets whichever copy it read",
  );
  assertEquals(
    vars["type-body"],
    16,
    "--type-body is the tier the iOS rule needs (16px). A page spends the NAME; the value lives in shared/theme.ts",
  );
  const bad: string[] = [];
  for (const [name, url] of Object.entries(PAGES)) {
    const own = await ownCss(url);
    const page = own.html;
    const sheet = own.sheet;
    const lineAt = (at: number) => own.where(at);
    assertStringIncludes(
      page,
      'href="/assets/theme.css"',
      name + " must link the sheet its size name comes from",
    );
    assert(
      !/^[ \t]*(html|:root)[^{]*\{[^}]*font-size/m.test(sheet),
      name + " sets the root font size, and this file resolves em/rem against " + ROOT +
        "px: that would then be a guess",
    );
    const baseDecls = sizeDeclarations(sheet, BODY);
    const bd = baseDecls[baseDecls.length - 1];
    const basePx = bd === undefined
      ? null
      : bd.prop === "font-size"
      ? px(bd.value, null, vars)
      : fontShorthandPx(bd.value, null, vars);
    const controls = controlsIn(page);
    const entries = controls.map((el) => ({ el, what: "a form control in the markup" }));
    if (name === "task-board") {
      assert(
        controls.some((c) => c.type === "search"),
        name +
          " carries no search box: this test reads what the markup has, so a renamed or deleted one " +
          "would leave nothing to check",
      );
    }
    if (name === "file-viewer") {
      // THE ONE ENTRY THAT IS NOT IN THE MARKUP: CodeMirror's contenteditable is built at the first Edit and
      // mounted into #editor, so that container is what a rule can name. The two assertions below hold this
      // file to the app's own code instead of to a guess: the container is still where the editor goes, and
      // the bundle still sets no size of its own (so #editor's IS the size of what a person types).
      entries.push({
        el: { tag: "div", id: "editor", classes: [] },
        what: "the editor CodeMirror mounts into",
      });
      // THE SOURCE, NOT THE SERVED PAGE (2026-11-09): the viewer's page is BUILT now - `deno task build` in
      // the app writes `assets/` from `src/` and renames what it touches - so this string no longer exists
      // in the artifact. The bundle check below still reads what is SERVED, because the bundle is copied byte
      // for byte and its own text is the fact being asserted.
      assertStringIncludes(
        await Deno.readTextFile(new URL("../loom/library/file-viewer/src/app.js", import.meta.url)),
        'createEditor(el("editor")',
        name +
          " no longer mounts its editor in #editor: the rule this test reads would be about nothing",
      );
      assertEquals(
        // THE SERVED BUNDLE, which the build copies byte for byte from vendor/ into assets/: the page this
        // file reads is src/index.html (the hand-written half), so its sibling is not the bundle.
        (await Deno.readTextFile(new URL("../assets/codemirror.js", url))).includes("font-size"),
        false,
        name +
          "'s editor bundle sets a font-size of its own: the entry then has a size this test cannot " +
          "read out of the page",
      );
    }
    assert(entries.length > 0, name + " has no text entry this test can find");
    for (const entry of entries) {
      const r = effectiveSize(sheet, entry.el, basePx, vars);
      const line = r.at === 0 ? 1 : lineAt(r.at);
      const where = name + " page/index.html:" + line + " -- " + desc(entry.el) + " [" +
        entry.what + "] " +
        (r.px === null ? "CANNOT BE RESOLVED" : r.px + "px") + " (" + r.why + "): " + r.sel +
        " { " + r.said + " }";
      if (r.px === null || r.px < 16) {
        bad.push(where);
        continue;
      }
      if (!r.said.includes("var(--type-body)")) {
        bad.push(
          where + " -- the size is written in the page instead of spent from the theme: " +
            "it must be var(--type-body)",
        );
      }
    }
  }
  assertEquals(
    bad,
    [],
    "a text entry on a page loombot ships is below 16px, or sized by a number of its own. Safari on iOS zooms " +
      "a focused form control below 16px and does NOT restore the scale when focus leaves (the argument is " +
      "written out in shared/sheet_text.ts), so the size is a promise and not a taste -- and the value " +
      "lives in shared/theme.ts (--type-body, the audited tier for what you read and TYPE), which is what the " +
      "second half of this check is for: --icon-gap beside it is the same lesson one tier down.",
  );
});
