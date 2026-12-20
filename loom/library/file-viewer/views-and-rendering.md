# file-viewer: the two view kinds, one highlighter, long lines

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The two view kinds: a file, or a folder (card t20261026-023551-35ae)

`show` takes a FILE **or a FOLDER**, and the page draws ONE of two views at a time — decided by the
frame's own `kind`, with no screen stack and no tree screen (the tree, the `expand`/`children` protocol
and the screen machinery went with this card, and the redesign DELETED more than it added):

    show a FILE              the file view as always, plus a BREADCRUMB: the chain from the app's root
                             down, one click per folder on the way (the "where am I" the tree screen used
                             to say, said from where the reader already is)
    show a FOLDER            the LISTING view: every entry with name, kind, size and date, FOLDERS FIRST
                             and sorted, capped at `LIST_ENTRIES` (200) with a sentence that states the
                             cap and the count left out — a huge directory degrades, it does not refuse
    click a row              a file shows it; a folder opens its own listing — all ONE event
                             (`open_path`), routed by the server's lookup
    the crumb is the way up  NO `..` ROW (card t20261108-084109): the chain above a listing is the one
                             control for going up, and every segment but the one you are in is a click
    a listing says its path ONCE  the TITLE names the folder, the crumb says where it sits, and there is
                             nothing under the divider restating either (`#listdir` is GONE — Xiaohu
                             photographed "loom/cli" beneath a crumb reading "loom / loom / cli")
    Refresh / Edit / Close   act on what is on show; a folder re-lists on Refresh and offers no Edit
    Back / Download          Back is the BROWSER'S OWN HISTORY (see "Back is the browser's history" in [back.md](back.md)),
                             disabled when nothing is behind this view; Download is offered only by a frame
                             that is `downloadable` — see [opens-and-download.md](opens-and-download.md)

**A FILE OPENED FROM THE PAGE REPLACES THE ONE THE AGENT SHOWED**, and it is not a turn: nobody is told, and
the save notice for a file opened this way is the ordinary one — it went through the same `showAbs`, so it
is in the `served` bookkeeping a save is checked against. A RULE 8 READ INCLUDES LISTINGS: the last listing
is kept like a read (it IS one), so a reload repaints the folder the reader was in.

**A CLICK IS NOT A NEW CAPABILITY.** The page sends a path it was GIVEN, and the server LOOKS IT UP in what
it rendered for the view in front of the person (`files.ts` `renderedNode`, rebuilt with every view by
`renderRendered`) — no string a page sends is ever resolved into a path, exactly as with a save. So a page
can name only what the app already put in front of it, and a path outside `--root` is never rendered at
all: the root is the security boundary at draw time and again at lookup time.

## One highlighter, both modes

Source in VIEW mode is CodeMirror, read-only, so pressing Edit does not change a colour — it only makes
the same editor editable. Fenced code in rendered markdown is coloured by the same grammars and style
(`highlightCode` in `code.js`); the server sends a fence as escaped text in `<pre class="fence" data-lang>`.
The viewer's own ~200-line regex highlighter is gone. Markdown RENDERING stays on the server (`render.ts`,
the shared parser `loom/markdown/parse.js`), so the page is handed finished, escaped HTML.

Lezer grammars: TypeScript/JavaScript/TSX/JSX, JSON, Python, Markdown, CSS, HTML, YAML, Rust, Go.
CodeMirror's legacy stream modes: shell (`.sh .bash .zsh`, `.bashrc` …), TOML, **LaTeX** (`.tex .sty .cls
.ltx`) — there is no maintained MIT Lezer grammar for those three (`codemirror-lang-latex` is AGPL-3.0,
which cannot be vendored into loom). Anything else shows as plain text, still editable.

## Long lines: prose wraps, code scrolls

Plain text (anything without a grammar above: `.txt`, `.log`, a bare `LICENSE`) and markdown SOFT-wrap at
the panel's edge; every file with a grammar keeps one screen line per line and scrolls sideways, because
indentation and column alignment are how code is read (Xiaohu, 2026-09-29: "when using the file viewer to
edit a text or md file, long lines should wrap"). It is CodeMirror's `EditorView.lineWrapping` — a class on
the content, `white-space: break-spaces` — so it is visual only: the document, the cursor, undo and the
saved bytes are exactly what was typed. It follows the FILE, not the mode (`wraps(path)` in `code.js`), so a
`.txt` looks the same in view and edit; rendered markdown in view is not the editor and is unchanged.
Measured in Chrome at 1280×800 and 390×844: a 400-character markdown line wraps with `scrollWidth ==
clientWidth`, a click mid-line and typing splices into it, Cmd-Z restores it exactly, and the saved file is
byte-identical to the editor with the same newline count; the same line in a `.ts` stays one row and
scrolls. That run's probe, `viewer_wrap_probe.js`, is GONE with the directory it lived in (see Proof),
and `viewer_header_rig.ts` measures the HEADER, not soft wrap — these are still 2026-10-09's numbers.
