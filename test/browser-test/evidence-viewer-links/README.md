# The file viewer's markdown links — before and after 2026-11-02

Both defects the owner reported, measured in a real browser against the real page, and the same run again
after the fix. The rig is `test/browser-test/viewer_links_repro.ts`; it stands up `serveRegistry` (loombot's
own HTTP surface and routes), a session whose bridge carries loombot's app layer, the real
`loom/library/file-viewer/viewer_mcp.ts` registering itself the way an agent starts it, the app's own
`index.html`/`app.js` bytes, loombot's panel page with the app in the panel's own sandbox
(`allow-scripts allow-forms allow-same-origin allow-downloads`), and Chrome over CDP with a REAL mouse press
per link. Only the provider is canned (`scripted:`: mount, then show).

    deno run -A test/browser-test/viewer_links_repro.ts --expect before --evidence <dir>
    deno run -A test/browser-test/viewer_links_repro.ts --expect after  --evidence <dir>

The file on show carries one link of each kind: `[other](./other.md)`, `[example](https://example.com/)`, and
`[click me](javascript:alert(1))` — the url the renderer's allowlist refuses, which had to stay refused.

| picture                              | what it is                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `before-00-apps-menu.png`            | the panel with the app registered: the strip is the Apps menu                                             |
| `before-01-links-on-screen.png`      | BEFORE: all three links the same as the prose — anchor and body `rgb(26, 29, 36)`, no underline           |
| `before-02-after-external-press.png` | BEFORE: the server's refusal, printed on the page, and the frame still on links.md                        |
| `before-03-after-internal-press.png` | BEFORE: `./other.md` opened on the page (the behaviour that had to keep working)                          |
| `before-report.json`                 | BEFORE: every anchor's markup and computed style, the status line, and Chrome's page targets              |
| `after-01-links-on-screen.png`       | AFTER: both real links blue (`rgb(28, 95, 168)` = `--you`) and underlined; the refused one dim            |
| `after-02-after-external-press.png`  | AFTER: "opened https://example.com/ in a new tab", the frame still on links.md                            |
| `after-03-the-new-tab.png`           | AFTER: THE TAB ITSELF — example.com, photographed over its own CDP socket                                 |
| `after-04-after-internal-press.png`  | AFTER: `./other.md` still opens on the page                                                               |
| `after-report.json`                  | AFTER: the same measurements, plus `target="_blank"`, `rel="noopener noreferrer"` and the new page target |
