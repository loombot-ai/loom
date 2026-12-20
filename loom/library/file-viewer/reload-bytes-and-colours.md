# file-viewer: the last read across a reload, where the bytes travel, and the colours

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The last read survives a reload, and the bytes have a measured ceiling

The panel reloads an open frame when the app's version moves, and an MCP restart re-registers — so the
reload lands while somebody is reading. The page keeps its last read in **localStorage under
`app:<workspace>:viewer@<agent>:read`** and paints it before the first fetch, so a reload comes back as the
file somebody was reading: the file, the screen they were on, and how far down they were (card
t20261025-061113-3784; the rule is `building-a-loom-app/README.md` rule 8, which this page is the second
worked example of). A failed read never empties the screen — the failure is said in `#status` beside the
file, which is what makes the channel sentence ("the file on screen is the last one read") true. The key
keeps the `@agent` suffix although the draft key strips it: a draft has the base hash to check itself
against, a kept read has nothing, so two agents' viewers of one name must not share.

**The read is BYTES, so the keep has a ceiling and the ceiling is measured, not guessed** — `localStorage`
is about 5 MB of characters for the whole origin, and the drafts live in it too. `KEPT_MAX` is 2 MiB of
JSON characters, measured with the real `files.ts`/`render.ts` against the records themselves: a source
file at the server's own 2 MiB ceiling keeps to a 2,098,213-character record, a 457 KB markdown document to
1,532,672 with its rendering, one level of a directory tree to 2,772. A read past the ceiling is not
dropped: the record degrades to the path, the CRUMB and a `stale` note, and the page paints the header and
says the bytes were too big to keep while it re-reads — the chain is kept with it, because a screen that
kept no bytes must still be one click from where it is — which costs, measured, markdown past ~600 KB of
source and a source file within ~3 KB of the ceiling. The reload the keep exists for re-reads the whole
frame (10.5 ms of server work for the 2 MiB file, 238 ms for the markdown document — the rendering is the
cost — plus the frame on the wire); without the keep the screen was blank for all of it.

## Where the bytes travel, and the budget

The page is `index.html`, `app.js`, `code.js` and the vendored CodeMirror bundle. **A text file travels
over the app channel** (`show` to the page as a change it re-reads, `save` back as one `POST __event`), so
it never competes with the bundle for loombot's
16 MiB `MAX_APP_BYTES`, and showing another text file re-registers only as a RENAME (the tab title): the
panel is relabelled, not reloaded. **A PDF or an image is an asset** (the browser loads it from a URL), and
its registration LEAVES OUT the bundle, so the file gets the whole cap bar a 64 KB page (15.94 MiB).
**A picture INSIDE a markdown file is neither**: it rides the channel with the file, inlined into the html
as a data: URL, because a `src` would be a request to loombot for a file it has never heard of — see "A
picture in a document is read by the SERVER" in [pictures-and-notice.md](pictures-and-notice.md).

**CodeMirror loads only for text.** `app.js` has no static import; the first text file it is shown calls
`import("./code.js")`, whose one static import is `./codemirror.js`. A PDF or an image never loads it — and
could not, since its registration does not carry it. Measured 2026-10-09: the page is 817,829 bytes with the
bundle (5% of the cap), 65,436 without it.

## Its colours are LOOMBOT'S, and that is the whole of the theming

    <link rel="stylesheet" href="/theme.css">     <!-- shared/theme.ts, served above the cookie gate -->

That one line is the opt-in, and this page holds **no palette, no hex code and no media query asking the
browser which theme it is in**. It held all three until 2026-09-24, defaulting light while loombot defaults
dark, and Xiaohu's first file came up DARK inside a light panel. Both surfaces "followed the system" — but
a framed document does not see the system: **Firefox gives a nested document the embedder's used colour
scheme as its preference**, and loombot's panel was declaring itself dark-only in a stray line under its own
`color-scheme: dark light`. Chromium propagates nothing, so the mismatch was invisible in one browser and
instant in the other. Measured both ways with the real bytes.

So an app does not guess: it links loombot's variables and spends them. The token classes map onto the four
loombot publishes for its own code blocks — `--str`, `--kw`, `--num`, `--fn` — plus `--dim` for a comment,
with `--line` for every rule and `--panel` for the gutter and code backgrounds. `tests/app_viewer_test.ts`
fails if a palette comes back here, if the link goes, or if loombot renames a variable this page uses.
