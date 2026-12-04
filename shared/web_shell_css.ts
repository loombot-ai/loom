// **THE ONE SHEET** (owner, 2026-12-03): every page loombot serves loads shared/loom.css and nothing else.
//
// WHY ONE FILE: a rule that moves between two sheets changes which one wins, and the cascade is the whole of
// how a page is drawn. The order inside loom.css is the cascade: palette, page sizes, row shapes, the session
// page chrome, the panel. A page with something of its own puts it in its own <style>, AFTER this.
import SHELL_CSS from "./loom.css" with { type: "text" };
export { SHELL_CSS };
