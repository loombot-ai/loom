# file-viewer: the protocol between the page and the server

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The protocol between the page and the server

    page -> server   ready {}                        a fresh page: the current file, a text file fresh from disk
                     reload {}                       "Reload from disk" after a conflict: the same, fresh
                     save {path, text, base, force?, done?}   base = the hash served; done = the Save button
                     close {}                        the Close button: the viewer ends, for every page
                     open {href}                     a CLICK on a markdown link: the href as it was drawn, `#fragment`
                                                     included
                     open_path {path}                a row clicked in the listing, its `..`, or a segment of the
                                                     file view's crumb: ONE event, the same path a `show` takes, driven
                                                     by the page — looked up in what the server rendered, never
                                                     resolved from a string it sent
                     (every frame also carries `page`, the page's own id, minted once per load)
    server -> page   show {kind, path, display, text, hash, html?, editable, noEdit, line, version, crumbs}
                                                     `kind: "listing"` is a FOLDER on show: entries (name, path,
                                                     dir, bytes, mtime) and `more`/`moreNote` past the cap.
                                                     `kind: "download"` with `downloadable: true` is a file this
                                                     viewer CANNOT RENDER: `note` is the sentence the page prints,
                                                     `noEdit` the reason, `download {token, name, bytes,
                                                     chunk}` what the page asks the bytes with (see below).
                                                     EVERY kind carries `crumbs` — the chain from the app's root,
                                                     `{name, path}`, root first. A file's ends at the folder it
                                                     sits in; a LISTING's ends at ITSELF.
                     saved {hash, bytes, lines, html?} | save_refused {conflict, reason} | goto {line} | error
                     goto_anchor {anchor, path}      scroll the rendering to that heading id — the ONE frame that goes
                                                     to the page that asked, not to every page (`openLink`)
                     ack                             the app took the event and has nothing to say
                     player_left {app, reason}       the app ended — the answer to THIS page's own Close; a 404 to
                                                     anything else says the same thing (`unreachable`)

(The `close_refused {path, reason}` frame was deleted on 2026-10-20 with the refusal it carried — see
"What it refuses": a page's state never gates another page's action, so there is no question to ask.)

**Close** is shown in VIEW mode only, after Edit, and closes at once (`ch.close`). **A CLOSE ENDS THE
VIEWER** (2026-10-27, card t20261027-025619-fb7e): the ask is a real request, the agent is told
(`notifications/app/closed`, by "user"), the page gets its farewell, the tab leaves the strip, and the next
`show` starts it again — the same path `stopWorker` takes. THE PAGE'S BUFFER GATES NOTHING (the page
contract, rule 6): a page with unsaved text is asked nothing and flushed nothing, and what it typed is
still its own browser's draft. **The escape hatches are gone with the state**: `discard`, `unsaved`,
`close_refused`, and (from 2026-10-20 to 2026-10-27) the `detached` answer to a Close are all deleted —
grep the source before reintroducing one.

**THE SERVER HOLDS NO DIRTY STATE AT ALL** (2026-10-27, card 1325): no `dirty`/`gone` event, no per-page
flag, no `*` in the tab title, no "who is holding something" sentence on a `show` result. That ceremony
bought the agent one fact and cost every page a request per word, and the page was always the holder that
mattered: the human's text, the `●` in the header, the draft in localStorage, and the wait until the human
is done are all inside `src/app.js` (the page contract, rule 6). What is left to tidy up: nothing — a page
that crashed has no stale flag anywhere.

Every request carries an `id` and every answer echoes it, because loombot broadcasts a player's frame to every
browser on the app: a second tab must not take another tab's `saved` as its own — and a tab with unsaved
edits ignores another tab's `show`.
