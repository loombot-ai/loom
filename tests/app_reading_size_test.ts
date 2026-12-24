/**
 * THE TEXT YOU READ IS --type-body, THE SAME TIER AS THE SHELL'S OWN CONVERSATION TEXT. The viewer's
 * reading body (view mode's rendered markdown, the `.md` block) has the same role as the conversation
 * text, which shared/sheet_text.ts sizes with `body { font-size: var(--type-body) }` (16px,
 * shared/theme.ts, the tier for 'what you read and TYPE').
 *
 * In the shape of tests/app_input_size_test.ts, sharing its machinery (tests/css_size.ts): the rule
 * comes from the page's own <style>, the value from THEME_CSS as the page links it, and what is compared
 * is the EFFECTIVE size, never a string grep. Two assertions, and the second is the one that bites: the
 * size must EQUAL the theme's --type-body, and it must be SPENT as `var(--type-body)` rather than written
 * as a number, so the value lives in one place. Mutants: `font: 15px/1.6 ...` -> red at 15px;
 * `font-size: 16px` written out -> red though the size is right; the rule deleted -> red at the page's
 * own base, 14px.
 *
 * THE EXPRESSIVE SCALE IS NOT PINNED HERE: `.md h1` (1.7rem) and `.md h2` (1.35rem) are display sizes
 * that do not follow the body, and a fenced block is a fixed 13px.
 *
 * WHAT IT GIVES UP: only the page loombot ships is read, and only a selector tests/css_size.ts can model;
 * a size reached by a descendant or attribute selector on the reading body would be invisible here.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { effectiveSize, fontShorthandPx, px, sizeDeclarations, themeSizes } from "./css_size.ts";
import type { El } from "./css_size.ts";
import { ownCss } from "./page_css.ts";

const VIEWER = new URL("../loom/library/file-viewer/src/index.html", import.meta.url);

/**
 * THE READING BODY, as the page's own CSS names it: view mode's rendered markdown container. It is a div
 * with id `view` carrying class `md` -- the page draws `#view.md a[data-href]` for its links, and app.js
 * renders the markdown into it. While editing, `body.cm #view` is display:none and the editor takes over,
 * which is exactly why the browser measurement has to be taken in view mode.
 */
const BODY_TEXT: El = { tag: "div", id: "view", classes: ["md"] };
const PAGE_BODY: El = { tag: "body", id: "", classes: [] };

Deno.test("the viewer's reading body is the theme's --type-body, and spends the name rather than a number", async () => {
  const { vars, clashes } = themeSizes();
  assertEquals(
    clashes,
    [],
    "the theme's size names must each be defined once: a page spending one gets whichever copy it read",
  );
  assertEquals(
    vars["type-body"],
    16,
    "--type-body is the tier the shell's conversation text is already on (shared/sheet_text.ts) and the " +
      "one the iOS rule needs. The value lives in shared/theme.ts; a page spends the NAME",
  );
  const own = await ownCss(VIEWER);
  const page = own.html;
  assertStringIncludes(
    page,
    'href="/assets/theme.css"',
    "the viewer must link the sheet its size name comes from",
  );
  const sheet = own.sheet;
  const lineAt = (at: number) => own.where(at);

  // The page's own base, which is what an `em` or an `inherit` would resolve against -- NOT what the
  // answer is expected to be: the reading body has to name its own tier.
  const baseDecls = sizeDeclarations(sheet, PAGE_BODY);
  const bd = baseDecls[baseDecls.length - 1];
  const basePx = bd === undefined
    ? null
    : bd.prop === "font-size"
    ? px(bd.value, null, vars)
    : fontShorthandPx(bd.value, null, vars);

  const r = effectiveSize(sheet, BODY_TEXT, basePx, vars);
  const where = "file-viewer page/index.html:" + lineAt(r.at) +
    " -- div#view.md [the reading body, in view mode] " +
    (r.px === null ? "CANNOT BE RESOLVED" : r.px + "px") +
    " (" + r.why + "): " + r.sel + " { " + r.said + " }";

  assert(r.px !== null, "the reading body's size cannot be resolved: " + where);
  assertEquals(
    r.px,
    vars["type-body"],
    "the viewer's reading body is not the shell's own size for the text you read. " + where,
  );
  assert(
    r.said.includes("var(--type-body)"),
    "the reading body's size is written in the page instead of spent from the theme: it must be " +
      "var(--type-body), so the value keeps living in shared/theme.ts. " + where,
  );
});
