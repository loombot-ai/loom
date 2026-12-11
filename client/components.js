// THE COMPONENTS A PAGE THAT IS NOT THE PANEL IMPORTS - one entry, so a page's script says what it uses and
// nothing about where each piece lives.
//
// WHY THIS EXISTS (owner, 2026-11-29: `面板的组件用到其他页面上`). The panel's builders were lifted into
// `client/block.js`, `client/sheet.js` and `client/card.js`, and the words a span is said in into
// `client/words.js`. Each is a plain ES module with no build of its own, and a page's script imports this one
// file through the same bundler the panel already goes through (`tools/client_build.ts` `clientBundle`), which
// is how `loom-hq`'s relay build has always reached the client (`import { remoteClient } from
// "loom/tools/client_build.ts"`).
//
// NOTHING HERE DRAWS ANYTHING: the exports are the builders themselves, and a caller supplies the state.

export { Block, List, Title } from "./block.js";
export { Card } from "./card_box.js";
export { Button } from "./button.js";
export { Field, Form } from "./form.js";
export { Facts, Said } from "./text.js";
export { sheet } from "./sheet.js";
export { card } from "./card.js";
// THE MENUS AND THE ESCAPE STACK (2026-12-05): one open at a time, a press outside shuts it, and Escape
// takes the topmost layer. A page that draws a menu registers it here rather than growing its own closer.
export { escLayer, escTop, menuLayer, openMenuLayer, shutMenu } from "./menu.js";
export { began, counted, instantAt, since, spanWords, ymd } from "./words.js";
export { keepFocus } from "./focus.js";
