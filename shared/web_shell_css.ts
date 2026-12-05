// **THE TWO FILES THE PANEL NAMES, AND THE HASH THE BUILD PUTS IN EACH NAME** (2026-12-05).
//
// `product.css` is the vocabulary every page draws its rows with; `panel.css` is the shell the panel sits in.
// The page LINKS them rather than inlining them, so each is cached on its own and a change to one does not
// invalidate the other. `tools/page_build.ts` writes both into /asset/ under these names.
import PRODUCT from "./product.css" with { type: "text" };
import PANEL from "./panel.css" with { type: "text" };

export { PRODUCT as PRODUCT_CSS };
export { PANEL as PANEL_CSS };
export const PRODUCT_HREF = "/asset/product.css";
export const PANEL_HREF = "/asset/panel.css";
