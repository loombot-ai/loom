// KATEX, INSIDE THE PAGE'S SCRIPT -- the one library whose OUTPUT is allowed into the DOM.
//
// The page's markdown renderer (`web_markdown_js.ts`) draws model output with textContent and
// createTextNode and never with innerHTML, because what it draws is text a model wrote. Typesetting is the
// one thing that cannot be done that way: turning LaTeX into MathML is a library's job. So there is exactly
// ONE door, and only the library's own product walks it -- KaTeX's MathML for a span OUR PARSER delimited
// (`loom/markdown/parse.js`), parsed by DOMParser into an INERT document. Model text never becomes markup.
//
// A FILE READ AND NOT AN IMPORT, and this module is BUILD-TIME ONLY: like `web_parser_js.ts` beside it, it
// is reached by `tools/page_build.ts` and by the tests and never by the daemon. loomd carries the built
// bytes in `loomd/page_assets.json`, so the vendored file is not a runtime file of the shipped artifact
// (`tools/package.ts` RUNTIME_FILES says which ones are). What the file itself is, and how to rebuild it:
// `loomd/vendor/build.sh`.
//
// WHY INLINED RATHER THAN A SECOND SCRIPT SRC: a page is ONE sheet and ONE script (`page_assets.ts`), and
// the parser was inlined into that script for the same reason -- a second request is a second way for a page
// to arrive half-formed. KaTeX's browser build mentions one global (`katex`) and nothing else, so inlining
// it ahead of the markdown fragment is the whole of the wiring.
import { rootUrl } from "../loom/root.ts";

/** The vendored KaTeX, where `loomd/vendor/build.sh` writes it. */
export const KATEX_FILE = rootUrl("loomd/vendor/katex.min.js");

/**
 * Source that is INLINABLE, or a throw.
 *
 * The two ways an inlined file breaks the script it lands in are both silent in a browser: a script
 * terminator ENDS the element and takes the page's own script with it, and a comment opener makes a classic
 * script swallow what follows. Checked here, at build time, where either is one line of output instead of a
 * page that half-works -- the same shape `tools/page_build.ts` checks the minified scripts with.
 *
 * @param {string} src
 */
export function inlinable(src: string): string {
  for (const bad of ["</script", "<!--"]) {
    if (src.includes(bad)) {
      throw new Error(
        "the inlined source contains " + bad + ", which cannot go into a page script",
      );
    }
  }
  return src;
}

/**
 * WHAT THE PAGE PUTS AROUND THE VENDORED BYTES -- and the first line of it is not bookkeeping.
 *
 * A UMD bundle chooses its own branch by interrogating the environment: module.exports if there is a
 * CommonJS module, define if there is an AMD loader, and otherwise the global it was handed. In a browser
 * the last of those is what happens, but "otherwise" is a question this page cannot afford to leave open:
 * an AMD loader installed by an extension or by another script takes the bundle down its AMD branch, which
 * defines NOTHING this page can use. Declared here and left undefined -- hoisted above the bundle, in the
 * same scope, and so shadowing any global of that name -- the answer is always the same one: set katex.
 *
 * THE SECOND LINE IS THE NAME THE PAGE READS. The wrapper hands the library back through the global it was
 * given, which is not a declaration anything can see, and `katex` is a name the page uses: without this
 * line loomd/page_script_names.ts reports the fragment's use of it as a name no string declares. With it,
 * the name is what it should be -- provided by the string above the one that uses it -- and the day the
 * inlining goes away, the gate says so by name instead of the page failing in a browser.
 */
const WRAPPER_BEFORE = [
  "// ---- KaTeX, inlined ---------------------------------------------------------------------------------",
  "// The vendored browser build (loomd/vendor/build.sh), put here at assembly time by loomd/web_katex_js.ts,",
  "// which is where the reason lives: one door for markup, MathML, an inert document, and no second request",
  "// on the boot path. The line below and the last line are that file's, not the bundle's.",
  "var define, module, exports;",
].join("\n");

const WRAPPER_AFTER = [
  "",
  "// The name this script reads, declared: see the note above.",
  "var katex = self.katex;",
].join("\n");

/**
 * KaTeX, checked and wrapped, for interpolation into the session page's document (web_page_html.ts).
 *
 * In the page the three wrapper lines are FUNCTIONALLY one scope with the bundle between them, which is
 * what makes the declaration of `katex` true for the fragment that uses it further down the same script.
 */
export const KATEX_SOURCE = [
  WRAPPER_BEFORE,
  inlinable(Deno.readTextFileSync(KATEX_FILE)),
  WRAPPER_AFTER,
].join("\n") + "\n";
