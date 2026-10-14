// KATEX, A SCRIPT OF ITS OWN AHEAD OF THE SESSION PAGE'S SCRIPT -- and the one library whose OUTPUT is
// allowed into the DOM.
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
// A SCRIPT OF ITS OWN RATHER THAN INLINED (2026-10-14), and the argument was bytes. It used to be
// interpolated into the page's ONE script, which made that script 340,957 bytes of which 262 KB were this
// file -- so the URL the browser fetches again whenever a line of the page changes contained KaTeX, and
// every edit to the page, however small, cost a phone all of it again. As a file of its own it has a URL of
// its own, hashed from its own bytes and cached for a year: an edit to the page does not touch it, and a
// new KaTeX does not touch the page. `tools/page_build.ts` builds it into the artifact and
// `loomd/page_assets.ts` says which pages load it and where the tag goes in the document.
//
// THE ORDER IS LOAD-BEARING, and it is why this is a `<script src>` rather than an import: this file
// defines the global `katex`, and the page's script is a MODULE, which the browser runs after the document
// is parsed -- so a classic script written first in the document has always run first.
//
// AND NOTHING IS LOST WHEN IT DOES NOT ARRIVE: the math path draws the LaTeX source instead. Unit tested
// (`tests/web_markdown_test.ts`, `tests/fixtures/loomd_page.ts` `noKatex`) and measured in a real browser
// with this one request cut out (`~/.loom/library/writing-math-in-loom` -- the rig that did it).
import { rootUrl } from "../loom/root.ts";

/** The vendored KaTeX's path in the repo, where `loomd/vendor/build.sh` writes it. */
export const KATEX_PATH = "loomd/vendor/katex.min.js";

/** The same file, through the one root every runtime file lookup derives from. */
export const KATEX_FILE = rootUrl(KATEX_PATH);

/**
 * Source that can go into a DOCUMENT, or a throw.
 *
 * The two ways a file breaks the document it is written into are both silent in a browser: a script
 * terminator ENDS the element and takes what follows with it, and a comment opener makes a CLASSIC script
 * swallow what follows (a module does not tolerate one at all). Neither can bite today -- this file is
 * served as a script of its own, and `tests/loomd_page_assets_test.ts` checks the same thing of every file
 * in the artifact -- and the bytes are the ones a page might be handed again, so the check stays where the
 * bytes are read: one line, at build time, instead of a page that half-works.
 *
 * @param {string} src
 */
export function inlinable(src: string): string {
  for (const bad of ["</script", "<!--"]) {
    if (src.includes(bad)) {
      throw new Error("the KaTeX source contains " + bad + ", which cannot go into a document");
    }
  }
  return src;
}

/**
 * WHAT THE SERVED FILE PUTS AROUND THE VENDORED BYTES, and the wrapper is not decoration.
 *
 * A UMD bundle chooses its own branch by interrogating the environment: module.exports if there is a
 * CommonJS module, define if there is an AMD loader, and otherwise the global it was handed. In a browser
 * the last of those is what happens, but "otherwise" is a question this file cannot afford to leave open --
 * an AMD loader installed by an extension or by another script takes the bundle down its AMD branch, which
 * defines NOTHING this page can use. In a module those three names are declared in the module's own scope
 * and shadow whatever the page has; a classic script has no scope of its own, so the bundle is wrapped in a
 * function that takes them as PARAMETERS -- undefined in the bundle's scope -- and the answer is always the
 * same one: set `katex` on the global it was handed.
 *
 * AND `self` IS HANDED IN FOR THE SAME REASON: the bundle takes the object it defines its library ON from
 * `self`, and passing one in is what keeps two loads from sharing each other's. A browser passes its own
 * window, as it does for any classic script; the rig in `tests/fixtures/loomd_page.ts` passes a fresh
 * object per load, and the measured reason it has to is recorded there.
 *
 * THE LAST LINE IS THE NAME THE PAGE READS. The bundle hands the library back through the global it was
 * given, which is a property assignment and not a declaration anything can see, and `katex` is a name the
 * page's script uses: without this line `loomd/page_script_names.ts` reports that use as a name no script
 * declares. With it the name is what it should be -- declared by a script AHEAD of the one that uses it --
 * and the day this file stops being loaded the gate names `katex` instead of the page failing in a browser.
 */
const OPEN = [
  "// KaTeX, the browser build, as a script of its own ahead of the session page's script.",
  "// Wrapped by loomd/web_katex_js.ts, which says what it is here for; the vendored file below is",
  "// generated by loomd/vendor/build.sh from the version pinned in loomd/vendor/package.json. DO NOT EDIT.",
  "(function (self, define, module, exports) {",
].join("\n");

const CLOSE = [
  "})(self);",
  "// The name the page's script reads: see the wrapper's note in loomd/web_katex_js.ts.",
  "var katex = self.katex;",
].join("\n");

/**
 * KaTeX, checked and wrapped: the bytes loomd serves at the URL `page_assets.ts` writes into the session
 * page's document ahead of its own script.
 *
 * NOT MINIFIED, and that is a decision (2026-10-14). It is already minified upstream, and esbuild over it
 * measured 273,144 bytes down to 272,9xx while stripping the version line the file is identified by -- 0.2%
 * of a file a browser keeps for a year. Carrying it verbatim also means the artifact, the page-script gate,
 * the fake-DOM rig and the browser all read the SAME bytes, which is a property worth more than the bytes.
 */
export const KATEX_JS = [
  OPEN,
  inlinable(Deno.readTextFileSync(KATEX_FILE).trimEnd()),
  CLOSE,
].join("\n") + "\n";
