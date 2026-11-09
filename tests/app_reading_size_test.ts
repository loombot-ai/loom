/**
 * THE TEXT YOU READ IS --fs-body, THE SAME TIER AS THE SHELL'S OWN CONVERSATION TEXT (board card
 * t20261009-222533-ac85).
 *
 * The viewer's reading body -- view mode's rendered markdown, the `.md` block -- is what a person READS on
 * that page. The shell's own conversation text is the SAME ROLE, and shared/web_shell_css.ts sizes it with
 * `body { font-size: var(--fs-body) }`: 16px, shared/theme.ts, the audited tier for 'what you read and TYPE'.
 * The viewer's prose carried its own 15px instead, one pixel under the conversation it is read next to.
 * Measured in real Chrome, 1400x900 and 390x844, page and shell in ONE run, before and after -- the rig is
 * ~/.loom/library/measuring-an-app-pages-layout-in-chrome, whose fontprobe.js reads the VIEWER IN VIEW MODE.
 * (The rig beside it, hiddenprobe, puts this page in EDIT mode, where #view is display:none and the reading
 * body it is asked about does not exist.)
 *
 * WHAT THIS FILE HOLDS, in the shape tests/app_input_size_test.ts established and now sharing its machinery
 * (tests/css_size.ts): the rule comes from the page's own <style>, the value from THEME_CSS as the page
 * links it, and what is compared is the EFFECTIVE size -- never a string grep. Two assertions, and the
 * second is the one that bites: the size must EQUAL the theme's --fs-body, and it must be SPENT as
 * `var(--fs-body)` rather than written as a number, so the value keeps living in one place (the --icon-gap
 * lesson, one tier down). Mutation-checked 2026-10-09: the rule back to `font: 15px/1.6 ...` -> red at 15px;
 * `font-size: 16px` written out -> red though the size is right; the rule deleted -> red at the page's own
 * base, 14px.
 *
 * THE EXPRESSIVE SCALE IS DELIBERATELY NOT PINNED HERE: `.md h1` (1.7rem) and `.md h2` (1.35rem) are display
 * sizes that do not follow the body, and a fenced block is a fixed 13px -- the card says do not move them.
 * What the body going 15 -> 16px did move is only the RATIOS, and they are still a clear ladder: h1 1.813 ->
 * 1.70 of the body, h2 1.44 -> 1.35, inline code 13.5 -> 14.4px, and the fence stayed 13px, so it is now
 * 0.8125 of the body where it was 0.867.
 *
 * WHAT IT GIVES UP, said out loud: only the page loombot ships is read, and only a selector tests/css_size.ts
 * can model -- a size reached by a descendant or attribute selector on the reading body would be invisible
 * here, the same limit the file beside it names.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { effectiveSize, fontShorthandPx, px, sizeDeclarations, themeSizes } from "./css_size.ts";
import type { El } from "./css_size.ts";

const VIEWER = new URL("../loom/library/file-viewer/assets/index.html", import.meta.url);

/**
 * THE READING BODY, as the page's own CSS names it: view mode's rendered markdown container. It is a div
 * with id `view` carrying class `md` -- the page draws `#view.md a[data-href]` for its links, and app.js
 * renders the markdown into it. While editing, `body.cm #view` is display:none and the editor takes over,
 * which is exactly why the browser measurement has to be taken in view mode.
 */
const BODY_TEXT: El = { tag: "div", id: "view", classes: ["md"] };
const PAGE_BODY: El = { tag: "body", id: "", classes: [] };

Deno.test("the viewer's reading body is the theme's --fs-body, and spends the name rather than a number", async () => {
  const { vars, clashes } = themeSizes();
  assertEquals(
    clashes,
    [],
    "the theme's size names must each be defined once: a page spending one gets whichever copy it read",
  );
  assertEquals(
    vars["fs-body"],
    16,
    "--fs-body is the tier the shell's conversation text is already on (shared/web_shell_css.ts) and the " +
      "one the iOS rule needs. The value lives in shared/theme.ts; a page spends the NAME",
  );
  const page = await Deno.readTextFile(VIEWER);
  assertStringIncludes(
    page,
    'href="/theme.css"',
    "the viewer must link the sheet its size name comes from",
  );
  const styleAt = page.indexOf("<style>") + "<style>".length;
  const sheet = page.slice(styleAt, page.indexOf("</style>", styleAt));
  const lineAt = (at: number) => page.slice(0, styleAt + at).split("\n").length;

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
    vars["fs-body"],
    "the viewer's reading body is not the shell's own size for the text you read. " + where,
  );
  assert(
    r.said.includes("var(--fs-body)"),
    "the reading body's size is written in the page instead of spent from the theme: it must be " +
      "var(--fs-body), so the value keeps living in shared/theme.ts. " + where,
  );
});
