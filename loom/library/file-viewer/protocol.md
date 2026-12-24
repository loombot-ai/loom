# file-viewer: the protocol between the page and the server

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what.

## The protocol between the page and the server

    page -> server   ready {}                        a fresh page: what is on show, as the server holds it
                     edit {path, version, text}      the WHOLE text, debounced (~250 ms) and sent at once when the
                                                     page leaves the editor (View, Back, Close); one at a time
                     close {}                        the Close button: the viewer ends, for every page
                     open {href}                     a CLICK on a markdown link: the href as it was drawn, `#fragment`
                                                     included
                     open_path {path}                a row clicked in the listing, its `..`, or a segment of the
                                                     file view's crumb: ONE event, the same path a `show` takes, driven
                                                     by the page — looked up in what the server rendered, never
                                                     resolved from a string it sent
                     download {token, offset}        the next chunk of a file's bytes (opens-and-download.md)
                     (every frame also carries `page`, the page's own id, minted once per load)
    server -> page   show {kind, path, display, text, hash, html?, src?, editable, noEdit, line, version,
                           crumbs}
                                                     `version` is the version of what is on show: 1 at `show`, one
                                                     more for every edit written, every change of the disk and
                                                     every show of the same file — it never goes back, so a page
                                                     ignores a `text`/`show` older than the one it holds.
                                                     `src` is a PDF's or an image's URL.
                                                     `kind: "listing"` is a FOLDER on show: entries (name, path,
                                                     dir, bytes, mtime) and `more`/`moreNote` past the cap.
                                                     `kind: "download"` with `downloadable: true` is a file this
                                                     viewer CANNOT RENDER: `note` is the sentence the page prints,
                                                     `noEdit` the reason, `download {token, name, bytes,
                                                     chunk}` what the page asks the bytes with (see below).
                                                     EVERY kind carries `crumbs` — the chain from the app's root,
                                                     `{name, path}`, root first. A file's ends at the folder it
                                                     sits in; a LISTING's ends at ITSELF.
                     text {path, version, text, hash, bytes, lines, html?, by?}
                                                     the text on show changed: the answer to an `edit` (its echo,
                                                     `by: "page"`, or — for a stale version — the current text,
                                                     which the page re-syncs to), or the disk changing it
                                                     (`by: "disk"`)
                     goto {line} | error {reason}
                     goto_anchor {anchor, path}      scroll the rendering to that heading id — the ONE frame that goes
                                                     to the page that asked, not to every page (`openLink`)
                     bytes {offset, length, b64, done}   one chunk of a download
                     ack                             the app took the event and has nothing to say
                     player_left {app, reason}       the app ended — the answer to THIS page's own Close; a 404 to
                                                     anything else says the same thing (`unreachable`)

**THE FILE ON DISK IS THE ONE COPY.** An `edit` is written (atomically: temp + rename) only to the file on
show, shown editable, and only when its `version` is the one on show. Then the version moves and every page
is told: the page that typed by the answer (`text`), every other page by a push (`ch.push`), which reaches
it as "this app changed" and makes it read — so it gets the new text in its `show`. An `edit` at any other
version is NOT written: the page that sent it is answered with the current `text`, and its keystroke is
dropped. One writer — the server — and the last write wins.

**THE DISK IS WATCHED** (`watchShown` in `viewer_mcp.ts`): the shown path's DIRECTORY, not the file, because
a watch on a file follows its inode and an atomic replace (loom's own `edit` does one) swaps the inode. Events
for the shown path (for a folder: anything directly in it) are debounced ~100 ms, the path is read again, and a
hash that is not the one the server last read or wrote moves the version and is pushed — a text file as
`text` with `by: "disk"`, a folder, a PDF or an image as its `show` frame (a PDF or an image is registered
again first: its bytes are the registration). The server's own write reads back with the hash it wrote, so it
moves nothing twice. The watcher is replaced by every show and ends with the process.

**THE PAGE**: its own echo (the text it sent) moves only its `version`. Any other `text` — or a `show` of the
file it is editing — REPLACES the editor's text as a NEW undo history (`code.js` `replace`), so Ctrl-Z undoes
what this page typed and never somebody else's write.

**Close** is in the menu in both modes and closes at once (`ch.close`). **A CLOSE ENDS THE VIEWER** (2026-10-27,
card t20261027-025619-fb7e): the ask is a real request, the agent is told (`notifications/app/closed`, by
"user"), the page gets its farewell, the tab leaves the strip, and the next `show` starts it again — the same
path `stopWorker` takes. The menu sends what is still waiting to be typed BEFORE the close, so it is in the
file.

**THE SERVER HOLDS NO PAGE STATE** (2026-10-27, card 1325): nothing per page, nothing in the tab title, no
"who is holding something" sentence on a `show` result. What a page typed is in the file.
