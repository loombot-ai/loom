/**
 * **THE SHEETS OWN BYTES** (2026-12-05): the only place that imports a `.css` file as text.
 *
 * The BUILD minifies them and writes them under `SHEET_HREF` with a hash in the name; the TESTS read them to
 * assert what a rule says. A page never imports this - it links `SHEET_HREF`, so a browser caches each file
 * on its own.
 */
import PRODUCT from "./product.css" with { type: "text" };
import PANEL from "./panel.css" with { type: "text" };
import type { SheetName } from "./sheets.ts";

export const SHEET_TEXT: Record<SheetName, string> = { product: PRODUCT, panel: PANEL };
