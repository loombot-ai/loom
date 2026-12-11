# `client/` — the browser's code as real modules

This is the JavaScript loombot serves, written as ordinary modules. It used to be template-literal strings
inside `loombot/*.ts` (`web_panel_js.ts`, `web_page_js.ts`, `web_parser_js.ts`, `device_session_js.ts`,
`web_markdown_js.ts` — all deleted), where a backtick in a comment ended the string and `deno fmt` could not
see inside it at all. Written here instead:

- a name a page uses but does not import is a **build** failure, not a `ReferenceError` in a browser;
- `deno fmt` and `deno lint` read the code itself, and so does the page-script gate
  (`loombot/page_script_names.ts`) — see "Why these files are `.js`" for the ONE check that deliberately
  does not;
- the parser is a real import of `loom/markdown/parse.js`, so there is no hand-kept list of its exports to
  keep in step (it was `loombot/web_parser_js.ts`'s whole job, and the reason that file is gone).

**The served bytes are built, and the artifact is committed.** Nothing here is served directly.

```sh
deno task build      # tools/page_build.ts -> loombot/page_assets.json (COMMITTED)
```

`tests/loombot_page_assets_test.ts` asserts the committed artifact is the bytes a fresh build produces, so an
edit here that is not followed by a build fails the suite with "the artifact is stale".

## One page, two builds, and their names

Every module in this directory is ONE page. Exactly one file differs between the two ways it is served, and
a build picks which: `platform.js` or `platform.relay.js` (`tools/client_build.ts` `PLATFORM_SEAM`).

- the **LOCAL CLIENT** is the build `tools/page_build.ts` makes and loombot serves from its own door, at a
  machine that is already its own server. It talks to loombot directly and it reaches no relay.
- the **RELAY CLIENT** is the build `tools/client_build.ts` makes and the relay serves from loombot.ai. It
  reaches the machine through the relay on a client lease, and it is the only one of the two that carries
  the relay's transport.

2026-10-19 (Xiaohu): these are the two names. The same pair is called the **edge** client and the **remote**
client in older prose, and `docs/client-split.md` carries it in Chinese (本地客户端 / 远程客户端). Neither of
the two is `relay/dial_out.ts`, which is loombot's own DIAL-OUT to the relay, nor `relay/peer/`, which is the
browser end of the relay wire.

## The files

| file                 | what it is                                                                                                                                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform.js`        | the LOCAL CLIENT's half: `send`, `renew`, `doorUrl`, `startRemote`, `whenCarried`. loombot serves this build.                                                                                                                                                                                            |
| `platform.shared.js` | the rules BOTH platform files must answer the same way (`sessionSegment`, `socketUrl`), so a fix cannot reach one home and leave the other. Neither platform file imports the other, and this one imports neither.                                                                                       |
| `platform.relay.js`  | the RELAY CLIENT's half of the same five, over the relay's wire (`relay/peer/client.ts`, `relay/peer_ws.ts`). The relay serves this build.                                                                                                                                                               |
| `device.js`          | the door's own half: the keypair, the signed message, the signed request. The panel imports it; `/pairing` carries the same bytes INLINE (see below).                                                                                                                                                    |
| `panel.js`           | the chrome every page has — the session rows, the drawer, the scrim, the Esc stack, the redraw, the model section — and the first paint.                                                                                                                                                                 |
| `components.js`      | **THE ENTRY A PAGE THAT IS NOT THE PANEL IMPORTS** (2026-11-29): `row`, `sheet`, `card`, the words a span is said in and `keepFocus`, re-exported so a page says what it uses and nothing about where each piece lives. `loom-hq`'s traces page bundles it (`apps/loom-account/tools/traces_bundle.ts`). |
| `block.js`           | ONE SESSION AS A BLOCK, from a state object and nothing else: `row(state)` draws the name, the facts and the action strip and reads no module-level variable, so the panel and a page that is not the panel draw the same row. The contract is the file's own header.                                    |
| `sheet.js`           | THE ACTION MENU, from a list of verbs: `sheet({lead, items, onPress, yields})`. What a row OFFERS stays with the page that owns it.                                                                                                                                                                      |
| `card.js`            | THE PAGE'S ONE CARD, shape only: `card({onCancel, onAct})`. The state machine that fills it stays in `panel.js`.                                                                                                                                                                                         |
| `words.js`           | THE WORDS A SPAN IS SAID IN: `since`, `began`, `spanWords`, `instantAt`, `ymd`, `counted`. DOM-free.                                                                                                                                                                                                     |
| `focus.js`           | `keepFocus` - a control a pointer press must not take focus from.                                                                                                                                                                                                                                        |
| `conversation.js`    | the conversation page: the composer, the transcript renderer, the socket.                                                                                                                                                                                                                                |
| `markdown.js`        | the markdown renderer, over `loom/markdown/parse.js`.                                                                                                                                                                                                                                                    |
| `boot.js`            | reads `PANEL_BOOT` / `PROVIDER_BOOT`, the two values the SERVER writes into the document ahead of this script.                                                                                                                                                                                           |
| `katex.js`           | reads the vendored KaTeX, which the document loads as its own file ahead of the page.                                                                                                                                                                                                                    |
| `pages/session.js`   | THE ENTRY POINT - there is one document, so there is one (`ENTRIES` in `loombot/page_assets.ts`, which the builder and the gate both read). It was `{session,home,settings}`.                                                                                                                            |

## What is deliberately NOT here

- **The CSS.** `shared/web_shell_css.ts`, `shared/web_panel_css.ts` and `shared/theme.ts` stay string modules (all
  three were `loombot/` files until the 2026-10-15 split): an `@import`
  cannot sit in the middle of a file (esbuild warns and leaves it external, which is a silent reorder of the
  cascade), and `THEME_CSS` is also served at `/theme.css` and parses its own variables at runtime. Moving
  the sheet is its own change, with its own evidence.
- **KaTeX.** It is vendored and minified upstream, carried into the artifact byte for byte and served as its
  own file. `katex.js` reads the free global rather than importing it, and that is on purpose: the name stays
  FREE, so the page-script gate can still see the dependency and name the vendor file whose absence breaks
  the page.

## Why these files are `.js`, and which check that turns off

**They are browser JavaScript, and `.ts` was a claim about them that was not true.** Nothing here is typed:
the DOM globals are the browser's, the parameters and the ~190 `var`s have no annotations, and the code was
lifted out of strings rather than written under a checker.

That claim cost the merged tree a red gate. `deno check` reads a `.ts` file as TypeScript, and
`tools/test_changed.ts` type-checks every changed `.ts` file, so the client arrived in that bucket and
reported **663 errors**: 203 `Cannot find name 'document'` (there is no DOM lib in `deno.json`), 308
implicit-`any` parameters, variables and arrays, 80 "property does not exist on this element's type", 23
undeclared names (the two `*_BOOT` lines the server writes, and `katex`), plus duplicates and arity
mismatches.

**A config was measured, and it is not enough.** A nested `client/deno.json` is IGNORED until the root
declares it as a workspace member; with `"workspace": ["client"]` and `lib: ["dom", …]`, `strict: false`,
`noImplicitAny: false`, the count falls to **137** — and those 137 are real: each wants an annotation like
`/** @type {HTMLInputElement} */` at the access site. That is retyping lifted code at ~137 places, the same
risk (and the same reason) the `var`s above were left alone. Making this directory pass `deno check` is a
decision of its own, with its own evidence; it is not part of moving the code.

**So the extension says what the files are.** `deno check` reports nothing for a `.js` file — measured, and
by design rather than by accident: a scratch `.js` with `document.title` and an implicit-`any` parameter
passes silently, while the same text in a `.ts` fails. This is the one check not applied to this directory,
and it is written down here rather than left to a list of exemptions that nothing enforces. (The alternative
— keep `.ts` and exclude `client/` in `tools/test_changed.ts` — was rejected for that reason: it leaves a
`.ts` file that fails the moment somebody runs `deno check` on it by hand.)

**What DOES still read these files, and each one is on:**

| check                                  | how                                                                                                                                                                                                                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deno fmt --check`                     | every file here, like every other source file (`client/` is not in `deno.json`'s `fmt.exclude`)                                                                                                                                                                                          |
| `deno lint`                            | every file here, with the per-file pragmas below honoured                                                                                                                                                                                                                                |
| `loombot/page_script_names.ts`         | the check that actually describes browser code: each module's source is written into a temp file with `/// <reference lib="dom" />` and the build constants declared, and every name that does not resolve is a finding — 15 pieces, 356 declared names, 74 cross-references, 0 findings |
| `tests/page_script.ts` + the page rigs | the real bundles are EXECUTED against a fake DOM in the suite                                                                                                                                                                                                                            |

**AND THE `.js` PARSE IS STRICTER, WHICH FOUND A BUG.** `client/markdown.js` imported `parse` twice (once at
the top, once before the markdown section). TypeScript's parser tolerated it — it was two of the 663 above,
reported as `TS2300` — and esbuild's TypeScript loader accepted it and bundled the page anyway. As `.js` both
refuse it, and the duplicate is gone.

## Why the lint pragmas

Every file carries `// deno-lint-ignore-file no-var no-inner-declarations` (and `no-control-regex` in
`conversation.js`, for regexes that match control characters). **They are a record of debt, not a decision
about style.** The code was lifted out of the strings mechanically and changed by hand only where module
semantics forced it (imports and exports; `panelTimer`/`panelTurn` became setters, because an imported
binding cannot be assigned to). `var` is function-scoped and hoisted where it stands, and some of this code
depends on that; retyping 190 declarations as `let`/`const` is a change with real risk and no part in moving
the code. Count them as a to-do list, not as a rule this directory follows.

## The two seams a reader should know about

1. **`PANEL_BOOT` / `PROVIDER_BOOT`** are read here, never declared: the server writes the lines into the
   document AHEAD of the script (`loombot/page_boot.ts`, `page_assets.ts` `servedPage`), and a module that
   declared them would overwrite what the page wrote. `boot.js` is the one reader.
2. **`/pairing` carries `device.js` inline.** That page is answered before a session exists, and everything
   under `/assets/` is behind the same door as the pages — so a `<script src>` there would be a 401 on the
   one page that opens the door. The bytes are the build's output for `device.js`
   (`tools/page_build.ts` `inlineDevice`, into `loombot/page_assets.json` as `INLINE.device`), written into
   that page's own module script by `loombot/auth.ts`.

## How to run the code in a test

`tests/page_script.ts` exports the rig: `SESSION_JS` (the document's whole script) and `PANEL_JS` (the panel
alone, which is what the settings form inside that document binds to), both built by the same bundler with
`minify: false`
and `devOnly: true`. Unminified is the point — the served bytes are minified, and a rig wants code it can
read and a `drawPanel` it can call by name, which is why the build does not let esbuild mangle a page's
top-level names.
