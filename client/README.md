# `client/` — the browser's code as real modules

This is the JavaScript loomd serves, written as ordinary modules. It used to be template-literal strings
inside `loomd/*.ts` (`web_panel_js.ts`, `web_page_js.ts`, `web_parser_js.ts`, `device_session_js.ts`,
`web_markdown_js.ts` — all deleted), where a backtick in a comment ended the string and `deno fmt` could not
see inside it at all. Written here instead:

- a name a page uses but does not import is a **build** failure, not a `ReferenceError` in a browser;
- `deno fmt`, `deno lint` and `deno check` read the code itself, and so does the page-script gate
  (`loomd/page_script_names.ts`), over these files;
- the parser is a real import of `loom/markdown/parse.js`, so there is no hand-kept list of its exports to
  keep in step (it was `loomd/web_parser_js.ts`'s whole job, and the reason that file is gone).

**The served bytes are built, and the artifact is committed.** Nothing here is served directly.

```sh
deno task pages:build      # tools/page_build.ts -> loomd/page_assets.json (COMMITTED)
```

`tests/loomd_page_assets_test.ts` asserts the committed artifact is the bytes a fresh build produces, so an
edit here that is not followed by a build fails the suite with "the artifact is stale".

## The files

| file                               | what it is                                                                                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device.ts`                        | the door's own half: the keypair, the signed message, the signed request. The panel imports it; `/pairing` carries the same bytes INLINE (see below). |
| `panel.ts`                         | the chrome every page has — the session rows, the drawer, the scrim, the Esc stack, the poll, the model section — and the first paint.                |
| `conversation.ts`                  | the conversation page: the composer, the transcript renderer, the socket.                                                                             |
| `markdown.ts`                      | the markdown renderer, over `loom/markdown/parse.js`.                                                                                                 |
| `boot.ts`                          | reads `PANEL_BOOT` / `PROVIDER_BOOT`, the two values the SERVER writes into the document ahead of this script.                                        |
| `katex.ts`                         | reads the vendored KaTeX, which the document loads as its own file ahead of the page.                                                                 |
| `pages/{session,home,settings}.ts` | the ENTRY POINTS: one per page, named by `ENTRIES` in `loomd/page_assets.ts`, which the builder and the gate both read.                               |

## What is deliberately NOT here

- **The CSS.** `loomd/web_shell_css.ts`, `web_panel_css.ts` and `theme.ts` stay string modules: an `@import`
  cannot sit in the middle of a file (esbuild warns and leaves it external, which is a silent reorder of the
  cascade), and `THEME_CSS` is also served at `/theme.css` and parses its own variables at runtime. Moving
  the sheet is its own change, with its own evidence.
- **KaTeX.** It is vendored and minified upstream, carried into the artifact byte for byte and served as its
  own file. `katex.ts` reads the free global rather than importing it, and that is on purpose: the name stays
  FREE, so the page-script gate can still see the dependency and name the vendor file whose absence breaks
  the page.

## Why the lint pragmas

Every file carries `// deno-lint-ignore-file no-var no-inner-declarations` (and `no-control-regex` in
`conversation.ts`, for regexes that match control characters). **They are a record of debt, not a decision
about style.** The code was lifted out of the strings mechanically and changed by hand only where module
semantics forced it (imports and exports; `panelTimer`/`panelTurn` became setters, because an imported
binding cannot be assigned to). `var` is function-scoped and hoisted where it stands, and some of this code
depends on that; retyping 190 declarations as `let`/`const` is a change with real risk and no part in moving
the code. Count them as a to-do list, not as a rule this directory follows.

## The two seams a reader should know about

1. **`PANEL_BOOT` / `PROVIDER_BOOT`** are read here, never declared: the server writes the lines into the
   document AHEAD of the script (`loomd/page_boot.ts`, `page_assets.ts` `servedPage`), and a module that
   declared them would overwrite what the page wrote. `boot.ts` is the one reader.
2. **`/pairing` carries `device.ts` inline.** That page is answered before a session exists, and everything
   under `/assets/` is behind the same door as the pages — so a `<script src>` there would be a 401 on the
   one page that opens the door. The bytes are the build's output for `device.ts`
   (`tools/page_build.ts` `inlineDevice`, into `loomd/page_assets.json` as `INLINE.device`), written into
   that page's own module script by `loomd/auth.ts`.

## How to run the code in a test

`tests/page_script.ts` exports the rig: `SESSION_JS` (the session page's whole script) and `PANEL_JS` (the
panel alone, which is what `/` and `/settings` load), both built by the same bundler with `minify: false`
and `devOnly: true`. Unminified is the point — the served bytes are minified, and a rig wants code it can
read and a `drawPanel` it can call by name, which is why the build does not let esbuild mangle a page's
top-level names.
