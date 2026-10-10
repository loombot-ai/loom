// THE PARSER, INSIDE THE PAGE'S SCRIPT -- so the page has no request left to die on.
//
// loom/markdown/parse.js is the ONE parser: the CLI (loom/cli/markdown.ts) and the file viewer
// (loom/library/file-viewer/render.ts) import it directly. Until 2026-09-30 loomd's page imported it as a
// module too, and that is the bug this file closes. The page's script IS a module, so the browser fetched
// /markdown/parse.js before a line of the page ran -- and ONE failed request (a restored iOS tab, a flaky
// mobile network, a proxy) killed the whole page in silence: the markup was already in the document and
// looked perfect. Xiaohu saw exactly that, as the session status line missing over a composer that worked.
// The record is tracking:page-dies-silently-when-a-request-fails; the parser now arrives WITH the page.
//
// **STRIPPED, NOT REWRITTEN.** Nothing here forks the parser, and nothing here edits its text. Two things
// are done to its source, and both are ASSERTED rather than hoped for, because a half-applied transform
// ships a page that half-works:
//
//   the export keywords   "export function parseInline" becomes "function parseInline", and not one other
//                         byte changes. What the parser exports is PARSER_EXPORTS below: a parser that
//                         gains, loses or renames an export FAILS AT BUILD TIME (a throw on import) rather
//                         than in a browser, where the same edit would take out one feature of the page.
//   a scope of its own    the parser declares BT and MARK at its top level, and the markdown DOM fragment
//                         inlined after it declares BT too (var BT = String.fromCharCode(96)). Two
//                         top-level declarations of one name in one script is a SyntaxError, so the copy is
//                         wrapped in an IIFE that hands back exactly the parser's exports. No name is
//                         renamed, and inside the wrapper the parser's bytes are its own.

import { rootUrl } from "../loom/root.ts";

/** The parser, where the CLI and the file viewer import it from. */
const PARSER_FILE = rootUrl("loom/markdown/parse.js");

/** The parser's source, as it is on disk. */
export const PARSER_SOURCE = Deno.readTextFileSync(PARSER_FILE);

/**
 * Every name the parser exports -- the whole of what the strip has to remove and re-expose.
 *
 * WRITTEN OUT rather than derived from the source, and that is the point: this is what the source is
 * checked AGAINST. A list read off the source would agree with whatever the source happened to say, which
 * is precisely the edit (a fourth export) this guard exists to catch.
 */
export const PARSER_EXPORTS: readonly string[] = ["parse", "parseInline", "plainText"];

/**
 * The names src exports, by its own export statements.
 *
 * Every declaration form counts, so an export this file does not know how to strip cannot hide behind a
 * spelling it did not expect: the surface check fires, and if it somehow did not, the strip-totality check
 * below would.
 */
export function exportedNames(src: string): string[] {
  const found: string[] = [];
  const re =
    /^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;
  for (const m of src.matchAll(re)) {
    const name = m[1];
    if (name) found.push(name);
  }
  return found.sort();
}

/**
 * The parser's own source with its export keywords removed -- and nothing else changed.
 *
 * THREE WAYS THIS THROWS, each of them a future edit to the parser rather than a bug here, and each loud at
 * BUILD time instead of quiet in a browser:
 *   the exports are not exactly PARSER_EXPORTS   a new export would be missing from the page's scope
 *   the strip removed a different number of them  a spelling the regex reads but the strip does not
 *   an import or export statement survives       the page's script would not parse as a module-less script
 */
export function stripExports(src: string): string {
  const found = exportedNames(src);
  const want = [...PARSER_EXPORTS].sort();
  if (found.join(", ") !== want.join(", ")) {
    throw new Error(
      "loom/markdown/parse.js exports [" + found.join(", ") + "] and the page's inliner knows [" +
        want.join(", ") +
        "]: a new, renamed or removed export needs PARSER_EXPORTS updated, or the page will be missing it",
    );
  }
  const out = src.replace(/^export /gm, "");
  const stripped = (src.match(/^export /gm) ?? []).length;
  if (stripped !== found.length || /^[\t ]*(?:import|export)\b/m.test(out)) {
    throw new Error(
      "the export strip did not remove every export from loom/markdown/parse.js: a page's script carrying " +
        "an import or export statement does not parse at all",
    );
  }
  return out;
}

/** The parser as the page carries it: its own source, in a scope of its own, re-exposing its exports. */
export function inlineParser(src: string): string {
  const names = [...PARSER_EXPORTS];
  return [
    "// ---- the shared markdown parser, inlined ------------------------------------------------------------",
    "//",
    "// loom/markdown/parse.js, VERBATIM BUT FOR ITS EXPORT KEYWORDS, put here at assembly time by",
    "// loomd/web_parser_js.ts. It was a module this page imported, which put one request on the boot path",
    "// where a single failure left a page that looked perfect and said nothing",
    "// (tracking:page-dies-silently-when-a-request-fails). The CLI and the file viewer still import the file",
    "// itself; the copy below is its text, and what it exports is checked against PARSER_EXPORTS on the way",
    "// in.",
    "//",
    "// The page's script is a MODULE still, with nothing left to import: what a module buys here is strict",
    "// mode and a scope of its own, and web_test.ts fails the build if a second script ever appears.",
    "//",
    "// THE WRAPPER IS NOT TIDINESS: the parser declares BT and MARK, and the markdown fragment inlined",
    "// below declares BT too -- two top-level declarations of one name in one script is a SyntaxError.",
    "// No name inside is renamed, and nothing is added to the parser's own text.",
    "const { " + names.join(", ") + " } = (function () {",
    stripExports(src),
    "return { " + names.map((n) => n + ": " + n).join(", ") + " };",
    "})();",
    "",
  ].join("\n");
}

/** The parser as the page carries it, built once at import from the file the CLI and the file viewer use. */
export const PARSER_JS = inlineParser(PARSER_SOURCE);

/**
 * A page fragment with its module import lines dropped, or a throw if anything left in it cannot be fetched.
 *
 * The markdown fragment (web_markdown_js.ts) states what it needs with a real import line -- the one the
 * page's module script used to run, and the honest statement of the dependency to this day. In the page it
 * is gone, because the parser is already in scope above it. THE THROW is the guard: a fragment that grows a
 * second import, or an export, fails here rather than in a browser, where a script that is not a module
 * does not parse at all.
 */
export function withoutImportLines(src: string): string {
  const out = src.replace(/^import [^;\n]*;$/gm, "");
  if (/^[\t ]*(?:import|export)\b/m.test(out)) {
    throw new Error(
      "the page's script would carry an import or export statement: the page has to arrive complete, with " +
        "nothing left to fetch",
    );
  }
  return out;
}
