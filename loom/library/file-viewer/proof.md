# file-viewer: proof

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Proof

**THE PAGE IS BUILT, SO THERE IS ONE MORE RIG AND IT IS THE ONE THIS CARD ASKED FOR** (2026-11-09):
`test/browser-test/viewer_src_assets.ts` serves the page loombot would register (`assets/`) AND the same page
assembled from source (`src/` for the three hand-written files, `vendor/codemirror.js` for the bundle), in
one Chrome, with one set of frames, at 390x844 and 1280x800 — and asserts that every box the built page draws
is the source page's, to the pixel, in each of the four states: 61 claims, 8 of them that comparison, and a
PNG per state and width in `test/browser-test/evidence-src-assets/`. It also asserts the thing that makes the
comparison mean anything: `editTimer` and `whereOf` are in `src/app.js` and NOT in the bytes a browser is
served. `deno run -A test/browser-test/viewer_src_assets.ts`; it needs Chrome and is not part of `deno test`.

`tests/app_viewer_test.ts` (the app mounted on a real loombot: rendering, escaping, the rename, the PDF with
no bundle, the refusals that ARE refusals, the DOWNLOAD frame AND its route fetched byte for byte, the
palette, and — against a fake DOM — the crumb in both views and Back's stack),
`tests/app_viewer_edit_test.ts` (files.ts as functions —
including the pictures a document names and the two voices of a refusal; the server against a fake bridge —
an edit written at its version and a stale one re-synced, readonly, the disk watch, `getView`, a
`#fragment` click; the page's modes against a fake DOM — including
the scroll a `goto_anchor` makes, and that only the page that asked moves),
and a real-Chrome session: `~/.loom/library/loombot-page-in-real-chrome/viewer_header_rig.ts` — a loombot
stand-in (it takes the registration, keeps the page bytes handed over, splices `appPageSnippet()` in and
relays both sockets) with the REAL viewer server spawned against it and `show` driven over MCP on its
stdio, and Chrome driven over CDP; it writes one JSON object per cell and a PNG each, and the header's
32-cell before/after tables are kept beside it. **The `viewerhdr2_probe.js` and `viewer_probe.js` this
file used to name are GONE** — the directory had been deleted by 2026-10-15 and both paths were dead. The
rig's README carries the traps: a `beforeunload` dialog stalls `Page.navigate`, every CDP call needs a
deadline, and a page that connects AFTER a `show` draws a different header (`by: "ready"`, no status line).

**AND THE SAME KIND OF RIG FOR THE CLICK-THROUGH, which is the one thing a compiled page cannot show**
(the chain tests in `tests/app_viewer_edit_test.ts` prove the frames, the DOM and the whole wire — page
fetch → loombot route → real viewer subprocess → player socket — end to end; only a browser proves that a
CLICK lands on what a person sees). The 2026-10-21 tree rig measured the two screens this design replaced
(a 14rem column left the file 172px of a 420px panel, which is WHY the tree became a screen; the redesign
replaced both with one full-width view at a time). Its click-per-step recipe
(`Input.dispatchMouseEvent` at the element's centre, after `elementFromPoint` says the pointer is over
it) is what to reuse when the next layout question needs a browser: `show` a file three folders down →
the file view, crumb on → click the crumb → **the listing, 420px, headed `docs/deep/sub`, `../` first**
→ click `deepest.md` → **`docs/deep/sub/deepest.md` on screen, by the page, with no turn** → click the
crumb → the listing again → click `../` → **the listing of `docs/deep`**. Every step's JSON and PNG
written beside the rig; the numbers above are from the 2026-10-21 run, one object per step.

**IT IS `test/browser-test/folder_check.ts` NOW, AND IT CARRIES THE CARD'S TWO NEW CELLS** (2026-10-28):
4b-4f press Back in a real browser (a listing → the file that was on show → the listings it came from, and
a DISABLED Back at the end because the landing never pushes its own return), and 7e-7i press a download
frame's Download row for real — `Browser.setDownloadBehavior` plus `Browser.downloadWillBegin`, which is
the only evidence that a press SAVED rather than drew, and then the nine megabytes in Chrome's download
folder are read back and compared (7h2). Its harness carries NO sandbox any more (the panel dropped the
attribute on 2026-11-06), for the reason the section "Back, the download, and the crumb" states. **RUN IT
WITH `deno task viewer-rig`** (45-90 seconds, one PNG per state into `/tmp/loom-folder-check/; a real
Chrome, no port of its own): on 2026-11-09 seven of its 41 claims were red and had been for a week — four
reading`#facts`, a row commit`6c2b334`removed, one asserting the ".." row`da97e2c`removed, one
holding a band height the crumb lost in`6c2b334`, and the download pair above. Run it whenever the page
moves; a stale claim is REWRITTEN with the commit that made it stale, never deleted.
