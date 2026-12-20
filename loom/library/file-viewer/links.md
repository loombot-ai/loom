# file-viewer: markdown links, two kinds

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## A markdown link: TWO KINDS, and the renderer decides which

`render.ts` decides it from the one thing it already knows about a href (`workspacePath` / `externalUrl`),
and the two kinds are the whole of this section. It is ONE decision in ONE place — the renderer — and both
halves of the page read it.

- **a PATH IN THIS WORKSPACE** is `<a data-href="..." title="...">`, **no `href` at all**. That is the fix
  of 2026-10-09 (card t20261009-184950-2ba3), and its reason is the frame this page is served into: loombot's
  panel is an iframe with `sandbox="allow-scripts allow-forms allow-same-origin"`, and a press on an href
  inside that frame navigates the FRAME ITSELF — MEASURED in headless Chrome against exactly that sandbox, a
  relative href and an absolute one alike — after which nothing in the panel brings the page back (the tab
  strip does not reload a frame it already has). The measurements are in
  `loom/library/loom-app-frame-navigation/README.md`; the task board's page was fixed the same way one card
  earlier. So the url travels in `data-href`, where no browser will ever follow it, and a CLICK is a message
  to this server (`open`, above).
- **a URL** (`http:`, `https:`, `mailto:`) is a REAL `<a href="…" target="_blank" rel="noopener
  noreferrer">`, and it opens in a TAB of the real browser (2026-11-02 — before that both kinds were
  `data-href` and this server refused the url with a sentence: "a URL is not a file in this workspace",
  true and useless to the person who had just clicked it). Top-level, the page is an ordinary document and
  the browser's own `target` does it. INSIDE the panel it is the PANEL's act: the frame's sandbox withholds
  popups, so `open()` in there returns null (measured 2026-09-24), and the page posts `{type:
  "loom/open-url", url}` to its parent — the channel it already asks for a renewal on — where
  `client/conversation.js` opens the tab. The frame keeps its document, its scroll and its place.

And the style is part of the fix: `src/index.html` colours every `#view.md a` with `var(--you)` and
underlines it, because a browser colours `:link` ONLY and an anchor without an `href` is otherwise prose.
Measured before the fix, in Chrome, on the real page: anchor and body both `rgb(26, 29, 36)`,
`text-decoration-line: none` — the link was invisible as a link and pressable all the same.

The click itself, one message to the server (`open`, above) for a path:

- **a relative href** is resolved against THE FILE ON SHOW — its own directory, so `../loom/x.md` written in
  `docs/a.md` means `loom/x.md` — through the same realpath check `show` makes, and that file is then shown
  here. A link can never become a file browser for the disk.
- **a `#fragment`** is the document addressing ITSELF, and the one click that opens nothing: every markdown
  heading carries the id `render.ts` minted for it (`#why`, `#why-1` for a repeat), the SERVER checks the
  fragment against THOSE ids — it is where they were minted, exactly as it is where a link's path is
  resolved — and answers `goto_anchor`, which makes the page scroll to that heading. In place: no frame
  moves, no location is written, and the second tab of the same file keeps its own place, because the
  answer goes to the page that asked. A fragment naming no id is refused, and says so. (Until
  2026-10-09 this was the refusal: headings had no ids, so `[toc](#x)` reported "no anchors to jump to" —
  card t20261009-201706-c56d.)
- **a URL or a `mailto:` reaching the SERVER is still refused** (`openLink`), in one sentence — but it is a
  GUARD now and not the way a person meets a url: the page never sends one. A url arriving here means a page
  older than the 2026-11-02 rule, and it is answered "is a URL, not a file in this workspace — the page opens
  one in a new tab." The paragraph it replaced argued the point at length, to someone who had only clicked.
- the TITLE on each kind says which: "opens in a new tab" on a url, "opens that file on this page" on a path,
  "jumps to that heading in this file" on a `#fragment`. It used to say one sentence — the refusal — on both
  kinds, which on a path was simply false.
- **a url the allowlist refused** (`javascript:`, `data:`, `file:`, `vbscript:`) is drawn with an empty
  `data-href` and no underline: nothing is sent anywhere, and the page says so.
- **a picture** (`![](shot.png)`) is not a click at all: the server reads it out of the workspace and
  hands the bytes over inside the html, so it draws where it is named (see the section below).
- links INSIDE the rendered text are the only clickable thing in view mode; in edit mode the source is what
  is on screen and there is nothing to click.

A click costs NO TURN and wakes nobody: a human opening another file is a read. It IS refused, exactly as
`show` is, while any page holds unsaved changes — the page prints that reason too.
