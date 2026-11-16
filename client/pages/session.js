// THE SESSION PAGE'S SCRIPT (the document `shared/web_page_html.ts` serves at /session/<id>).
//
// IT IS ONE IMPORT, and that is the whole file: the page's script is the conversation, and the
// conversation imports what it is made of -- the panel and its chrome, the markdown renderer, the shared
// parser and the vendored library. The graph is the bundler's to walk (`tools/page_build.ts`), and adding
// a module to this page means importing it from the module that uses it -- never pasting its text in.
import "../conversation.js";
