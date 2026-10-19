// THE SESSION PAGE'S SCRIPT (the document `shared/web_page_html.ts` serves at /a/<id>).
//
// IT IS ONE IMPORT, and that is the whole file: the page's script is the conversation, and the
// conversation imports what it is made of -- the panel and its chrome, the markdown renderer, the shared
// parser and the vendored library. Where the page used to be `PARSER_JS + PANEL_JS + PAGE_JS` pasted
// together by a template literal, the graph is now the bundler's to walk (`tools/page_build.ts`), and
// adding a module to this page means importing it from the module that uses it.
import "../conversation.js";
