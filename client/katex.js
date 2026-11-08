// THE VENDORED LIBRARY, READ ONCE, IN THE ONE PLACE THAT NAMES IT.
//
// KaTeX is a FILE OF ITS OWN, loaded by the session page's DOCUMENT ahead of its script
// (`loombot/page_assets.ts` `BEFORE`, `loombot/web_katex_js.ts`): a classic `<script src>`, so it has always
// run by the time this module is evaluated, and a module is run only after the document is parsed.
// That is why this is not an import of the library, and why it must not become one -- an import is a
// request on the boot path, where one failure leaves a page that looks perfect and says nothing.
//
// THE NAME IS LEFT FREE ON PURPOSE. `katex` is declared by that file and by nothing else, so a module
// that names it is a real dependency the bundler keeps visible and `loombot/page_script_names.ts` can
// still report: it resolves the name to the file the document loads first, and taking that file off
// the page is a fault the gate names. `typeof` rather than a bare read, because the rigs run this code
// with no document around them at all and 'no library' is a state the renderer already handles.
export const katexLib = typeof katex === "undefined" ? null : katex;
