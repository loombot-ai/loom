# file-viewer: the files here, and a PDF in the panel

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The files here

    viewer_mcp.ts          the server: registration, the `show` and `getView` tools, the page's events, the
                           write-through, the disk watch (`watchShown`), and the ONE place a frame's kind
                           is decided (`readCurrent`)
    download.ts            the download's BYTES: the token, the chunking (`CHUNK_BYTES`, `chunk()`), the one
                           slot an offer replaces, and the frame fields a file that cannot be rendered
                           carries (`view`). It listens on NOTHING — the page asks `__event`.
    files.ts               the workspace check, read-for-show (and whether it may be edited), the atomic
                           write, and the pictures a document names (`inlineImages`). Pure of MCP and of
                           sockets — it reads files, nothing else
    render.ts              markdown to HTML, each heading carrying the id that makes it an anchor
                           (`renderDoc` returns the html and the ids from one walk). Pure; its one import
                           is the shared parser
    build.ts               `deno task build`: src/ + vendor/ -> assets/, esbuild and minified, the size
                           table and the assertion that says the artifact really was minified
    deno.json              the app's own `build` task. It borrows the REPOSITORY's config (`--config
                           ../../../deno.json`) rather than pinning esbuild a second time
    src/index.html         the shell, one <link> to loombot's palette, and the CSS that spends its variables
    src/app.js             one POST __event and its answers, the modes, the debounced `edit`,
                           PDF/image
    src/code.js            CodeMirror: languages, loombot's colours, the one editor, fence highlighting
    vendor/codemirror.js   CodeMirror 6, VENDORED: one ESM bundle, ~735 KB, versions pinned in its header
                           (written by `vendor/build.sh`, never edited here)
    vendor/codemirror.LICENSE.txt   the MIT licence of every bundled package
    vendor/                package.json + lock (exact versions), entry.js, build.sh
    assets/                THE PAGE, and exactly what `deno task build` writes: index.html, app.js,
                           code.js (minified), plus the two vendored files copied. This is what
                           `viewer_mcp.ts` registers (`PAGE_DIR`), so nothing may be added to it by hand

**Why vendored, not a CDN:** an app page is served from loombot's own origin, so a CDN script would run with
loombot's origin (and its cookie), and a CDN does not work offline. **To bump it:** edit the versions in
`vendor/package.json`, `npm install --package-lock-only` there, then
`sh loom/library/file-viewer/vendor/build.sh`.

## A PDF in the panel: what renders where, measured

The header and the bytes are right — `contentType` in `loombot/apps.ts` has had a `pdf` entry since
2026-09-24, so the asset arrives as `application/pdf` and the element loads the asset URL directly. What
is left is the SANDBOX. loombot frames an app with

    <iframe id="appframe" title="app" sandbox="allow-scripts allow-forms allow-same-origin">

and a sandboxed browsing context has the **sandboxed plugins flag** set. There is no token in the HTML
spec that unsets it, and Chrome's PDF viewer is a plugin (PDFium via MimeHandlerView). Measured
2026-09-24 with a real loombot, a real registration and a real PDF, in Chrome 153 and Firefox 152:

| element    | Chrome, in the panel                  | Firefox, in the panel     | either, standalone tab |
| ---------- | ------------------------------------- | ------------------------- | ---------------------- |
| `<embed>`  | **empty box**, only a console message | **empty box**, no message | renders                |
| `<iframe>` | broken-document icon                  | **renders** (pdf.js)      | renders                |

Chrome's console says `Failed to load '...' as a plugin, because the frame into which the plugin is
loading is sandboxed`, and the bytes are never even requested. Nothing is visible on the page, which is
why the report that started this read "file viewer does not work for pdf files" with no error quoted.

So the page uses an `<iframe>` — the only element that renders in the panel at all — and when it is
FRAMED it shows one dim line saying a PDF may not render here, with this page's own URL to open in a tab.
That line is **text and not a link**: the same sandbox grants no `allow-popups`, so a `target=_blank`
click from inside the frame is blocked (measured with a real trusted click; Chrome logs the refusal and
opens nothing). The URL is the one `show` already hands back to the agent, and it is drawn as SELECTABLE
TEXT there. There is no longer any control that opens it: the panel's ↗ item went on 2026-10-24 (card
t20261024-open-in-tab), so copying the URL and opening it by hand is what a reader has.

Relaxing the sandbox for app frames, or giving an app a capability that relaxes its own frame, would make
Chrome render it in the panel. Both are policy decisions about every app and neither is this app's to
take.
