// **THE PANEL IS PART OF THE ONE SHEET NOW** (owner, 2026-12-03): its rules are inside shared/loom.css, in the
// order the cascade needs. This module stays for the tests and tools that ask what the panel draws, and it
// answers with the whole sheet - the panel is drawn by all of it, not by a subset.
import SHELL_CSS from "./loom.css" with { type: "text" };
export const PANEL_CSS = SHELL_CSS;
