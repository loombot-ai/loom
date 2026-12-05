// The web renderer: one `Session`, one page, a WebSocket.
//
// **Why this exists, and what it proves.** `Session`'s surface — `open`, `start`, `send`, `busy`,
// `interrupt`, `end` — is the whole seam a driver needs, and the TUI is ONE renderer of it rather than a
// privileged one: it calls `session.send()` and draws from `transcript.ts`'s `project()`. This is a
// second renderer of exactly those two things, which is the claim `loom-hq/docs/loom-bot-design.md` rests on.
//
// **The one capability the terminal does not have: images.** `attach(path)` already produces a real image
// content block — the harness reads and base64s the file, and image bytes never cross the bridge — but
// `transcript.ts`'s `textOf` renders that block as the literal string `"(image)"`. The terminal is the
// lossy renderer, not loom. So this file's `projectRich` is `project` with the blocks KEPT, and that is
// the entire difference in the data path.
//
// **What this file left to later steps, and where each one landed.** It shipped with no auth (loopback
// only), no second session and no generated UI, deliberately, so that this step could fail cleanly on its
// own. All three arrived: auth is `loombot/auth.ts` (a required token and a login page, so loopback is no
// longer the only barrier), the second session is `loombot/registry.ts` (one agent per WORKSPACE, this page
// served at `/session/<id>`), and a generated UI is `loombot/registered.ts`. Process supervision is the one still
// absent,
// and by decision rather than by backlog: an agent is a revived conversation, not a resident process, and
// nothing is collected behind your back (`registry.ts`).
//
// **WHERE THE PIECES ARE.** This file is the page as a DOCUMENT — the markup, and which fragment goes
// where — plus the public surface the rest of the repo imports. Everything else moved, one seam per file:
//   `web_items.ts`       the server side: projectRich, welcomeItem, WebBlock, WebItem (re-exported here)
//   `shared/web_shell_css.ts`   PANEL_CSS, the workspace panel's shell
//   `client/panel.js`    the workspace panel's script AND the chrome every page needs (the list control,
//                        the drawer, the scrim, Esc) -- so a page can load it alone: `/` does
//   `client/conversation.js`  the conversation page's script: tabs, socket, render loop, composer
//   `client/markdown.js`      the markdown DOM output and highlighter, and the REAL import of the shared
//                        parser (`loom/markdown/parse.js`) that `tools/page_build.ts` bundles into the
//                        page, so the page carries its parser instead of fetching one: the route that
//                        served it is gone, and that request was the only thing on the boot path that
//                        could fail (tracking:page-dies-silently-when-a-request-fails)
// SHELL_CSS and `panelHtml` are the other two pieces of the surface that belongs to no single page: ONE
// stylesheet, and ONE panel, interpolated by both of them (see the note on SHELL_CSS).
// PAGE is still assembled here and is still ONE string, the page AS AUTHORED: what the browser receives is
// that document with its script and style replaced by the minified files built from it (`page_assets.ts`).
// And each of those files holds ONE template literal as its LAST statement, which
// is what keeps the hazard the note below describes inside the file that has the typo.

// **THE BILL THIS FILE HANDS TO WHOEVER TAKES ONLY A TYPE FROM IT.** One door carries two kinds of thing:
// the page's VALUES (`PAGE`, `PANEL_JS`, `PANEL_CSS`, `SHELL_CSS`, `panelHtml`, `projectRich`,
// `welcomeItem`) and the TYPES the server side wants (`WebItem`, `WebBlock`). So a caller that needs only
// the type can write `import type { WebItem } from "./web.ts"`, and that statement LOADS nothing - a
// type-only import is erased at run time - while being an EDGE, from the caller to this page's whole script
// graph, to anything that reads the import graph. `tools/test_changed.ts` is one such reader, and its
// header records what that cost: a one-byte change to a page script selected tests that never load it,
// because a caller had joined this graph to name a type. A caller that wants only the type should name
// `web_items.ts`, where both are DECLARED and no page script is behind them.
//
// SPLITTING THE TWO APART IS DEFERRED, WITH CONDITIONS - not decided against. 13 files import this module
// (measured 2026-10-10) and every one of them imports a VALUE, so the trap has cost one bug so far; the
// split touches all 13 plus the docs that describe this surface, which is a refactor and not a rename. It
// is worth doing as soon as any one of these is true:
//   1. the set of files taking ONLY TYPES from here stops being empty - `tests/loombot_web_barrel_test.ts`
//      holds that line, and a red there is the moment to split, not to add a name to its list;
//   2. a second person is bitten by it (the first is that test, and the story in `test_changed.ts`);
//   3. a tool that works on the IMPORT GRAPH needs the types and the page scripts apart - a bundler, a
//      cache, a selector sharper than the one we have.
// Card 6057 is the split; until it lands, this note and that test are the whole of the defence.

// The surface is unchanged: every name web.ts exported before the split it still exports.
export { PANEL_CSS } from "../shared/web_shell_css.ts";
export { PRODUCT_CSS as SHELL_CSS } from "../shared/web_shell_css.ts";
export { PAGE, panelHtml } from "../shared/web_page_html.ts";
export { projectRich, welcomeItem } from "./web_items.ts";
export type { WebBlock, WebItem } from "./web_items.ts";
