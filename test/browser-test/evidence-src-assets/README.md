# evidence: the viewer's page, BUILT, in a real browser

Written by `test/browser-test/viewer_src_assets.ts` (card t20261109-165034-4f8a) on 2026-11-09. Eight PNGs,
one per state and width, of the page loombot would SERVE — `loom/library/file-viewer/assets/`, minified by
`deno task build`:

    markdown-390x844.png  markdown-1280x800.png    a file's markdown, rendered into #view
    code-390x844.png      code-1280x800.png        the REAL CodeMirror, the built code.js + 735 KB bundle
    pdf-390x844.png       pdf-1280x800.png         #pdf, the <iframe>
    image-390x844.png     image-1280x800.png       #img

**THE RIG ALSO COMPARES THE BUILT PAGE WITH THE SAME PAGE FROM SOURCE** (`src/` + `vendor/codemirror.js`),
same browser, same frames, same widths: 61 claims, of which 8 are "every box the built page draws is the
source page's", per state and width. That is the claim these PNGs are the evidence FOR, and the file has the
reasoning.

WHAT THESE PICTURES SHOW, and one thing they do not: markdown, code and the image are drawn by the page and
are visibly right (the code state is the real editor with syntax colours and line numbers). The PDF's
`<iframe>` fills the body as it should, and the area inside it is Chrome's own PDF surface — GREY in this
headless Chrome, which paints the plugin's background and not the page. That is the browser's half of the
PDF, not this page's (and inside loombot's panel a sandboxed frame refuses plugins entirely — the reason
`#pdf` is an `<iframe>` at all, and what `#hint` says). Nothing here claims the PDF renders.
