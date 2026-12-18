/**
 * **THE TWO SHEETS A PAGE CAN NAME, AND WHERE EACH ONE LIVES** (2026-12-05).
 *
 * `product` is the vocabulary every page draws its rows with - the palette and the rules a component emits.
 * `panel` is the panel shell: `html`, `body`, the three-row grid, `#top`, `#panel`, `#log`.
 *
 * THE ORDER IS THE CASCADE: a page names the vocabulary first and the shell after it, so the shell own
 * rules win over the vocabulary ones. One declaration, so the type, the order and the URLs cannot disagree.
 *
 * THIS IS DATA AND NOTHING ELSE - it imports no CSS. The bytes are in `sheet_text.ts`, which only the build
 * and the tests read.
 */
export const SHEET_ORDER = ["product", "panel"] as const;
export type SheetName = typeof SHEET_ORDER[number];

/**
 * The URL a page names, which is where the build writes the file - and it is the DAEMON's prefix
 * (`loombot/page_assets.ts` `ASSET_PREFIX`), the one directory every page on every origin names. `/asset/` was a
 * second spelling of the same directory and it is gone (2026-12-18).
 */
export const SHEET_HREF: Record<SheetName, string> = {
  product: "/assets/product.css",
  panel: "/assets/panel.css",
};
