# file-viewer: Back, the download, and the crumb

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Back, the download, and the crumb: one rule each (card t20261028-002834-882a)

Three changes that simplify each other, and the ways they are ONE thing rather than three:

**BACK IS THE BROWSER'S HISTORY, AND THE STACK IS THE PAGE'S MODEL OF IT** (cards t20261105-225359-8b14 and
t20261108-081151-a766). Every move (an agent `show`, a row, a crumb segment, a link) stamps a history entry
with `{loomView: <realpath>}` and pushes the view it came from onto `past`; a Back presses `history.back()`
and lets `popstate` send the same `open_path` a row sends, so the menu's Back and the browser's cannot be two
opinions. The item is DISABLED when `past` is empty (inside a closed menu the absence of a row cannot be the
sentence — theme.ts, `.loom-menu-panel`), the SAME path drawn again is not a move (a change on disk drawn
again, an agent showing one file twice), and THE LANDING REPLACES — it never pushes its own return.

**AND THE TWO MUST AGREE, OR A BACK IS SILENT.** Measured 2026-11-08, in the panel's frame: a document that
boots with a KEPT READ paints the file BEFORE any fetch, so `cur` is already that file when the app's own
frame lands with the same path; the landing was recorded by nothing, the entry the document ARRIVED on stayed
unnamed, and the crumb press after it counted as the document's FIRST view — a REPLACE. `past` then held a
view the browser did not, `history.back()` answered with silence (no popstate, no draw), and `#status` read
"going back…" for ever while nothing moved. Two rules came out of it: the arrival entry is STAMPED with
whatever is on screen even when the draw is memory (`landingMarked` in `src/app.js`), and a Back only
presses the browser when the browser HAS an entry of this document's behind it (`walkable`) — otherwise it
asks the server, which is the walk `past` is. **A press that cannot move must not claim it is going**: every
`popstate` that resolves to no move CLEARS `#status` instead of leaving the sentence standing.

**AND THAT STILL WAS NOT ENOUGH, BECAUSE THE GUARD COUNTS THE PAGE'S PUSHES AND NOT THE BROWSER'S ENTRIES**
(card t20261109-233720-26f0: the owner photographed `going back…` standing in a panel frame while nothing
happened — his SECOND report of it). CHROME STOPS TAKING `pushState` AT FIFTY ENTRIES IN ONE DOCUMENT AND
SAYS NOTHING: pushes 51..60 threw no error and left the count at 50 (measured 2026-11-09 through CDP, and
pinned by the rig's `4k`), so `walkable` can count entries that are not there and `history.back()` then
answers with silence. So the bound is now on the EFFECT: `goBack` says "going back…" and arms `BACK_MS`
(1200ms); a draw, a walk, a refusal and the channel's own failure each SETTLE it (`backSettled`), and a
press whose effect does not land ends in a line that is TRUE about the stack — `nothing to go back to` when
`past` is empty, "nothing went back — the viewer's server is not answering" when it is not. A browser that
was asked and did not walk is not the end of the press either: the page stops trusting its own count
(`historyWorks` false, `walkable` 0) and takes `fallBack()` — the walk `past` is — so an OVER-COUNT costs a
wait and not the press. Two more things fell out of the same rule: a REFUSED `open_path` is said through
`sayAfterDraw`, so its reason survives the refresh read's own draw (that draw is the one writer of `#status`,
and the reason used to be on screen for one frame); and a press with the channel DOWN is answered at once,
with the stack kept, instead of sending `open_path` to a server nobody answers.
`test/browser-test/folder_check.ts` 4g-4k are the claims, and `test/browser-test/evidence-viewer-back/` is
the before and after, photographed in a real panel frame over a listing an agent opened.

**AND THE WALK IS THE APP LIFE'S, NOT THE DOCUMENT'S — A RELOAD KEEPS IT** (owner, 2026-11-12: "back
按钮有问题，经常是灰色的。是不是浏览历史管理有问题"). AUDITED FIRST, in the page's own terms: the row is ONE
line — `el("back").disabled = past.length === 0` (`paintMenu`) — so it is grey exactly when THIS DOCUMENT has no
move behind it, and `past` is emptied only by a walk that lands. Every ordinary move fills it (a row, a crumb, a
link, an agent `show`: one `open_path` each), so the grey the owner hit is the document that REPLACED one at the
same address — a frame reload, a re-registration, an eviction and re-open, a panel reload (`client/conversation.js`
does all of these with `pointFrame`). The browser keeps its entries across that; the page did not, so it started
with an empty stack OVER a real walk — and the browser's own Back then landed on an entry it could not name, said
nothing, and RENAMED it to the view on screen (measured: entries [a.md, b.md] became [b.md, b.md], the picture did
not move, twice — the entries walked one press at a time). SO THE NAMES ARE KEPT WHERE THE READ IS KEPT
(`app:<ws>:<app>:walk`, written by `rememberWalk` from `paintMenu`, the one place every walk change ends) and
ADOPTED by a document that arrives on an entry a VIEWER document already named — `history.state.loomView`, read
BEFORE the landing renames it (`adoptWalk`, gated on the record's own `here` agreeing with what is on screen). A
FRESH OPEN is a frame NAVIGATION, whose entry has no state, so it inherits nothing and stays grey — the state the
owner asked for on 2026-11-11. AND THE CAP IS NOT THIS: at Chrome's 50 pushes the count in `walkable` runs ahead of
the browser's entries (`past` 60, trail 50 in the fake-DOM run) but the row is ENABLED, so a wrong press costs a
wait and `fallBack` — never a grey; and an app FRAME's `pushState` is one JOINT history entry with loombot's own
page (`client/conversation.js` measures exactly that, 6176), which is why the row is never the way out of a session.
`deno task viewer-back-reload-rig` is the eight claims (real Chrome, a real `location.reload()` in a real frame,
the page's own `loomViewer.history()`), and `tests/app_viewer_edit_test.ts` "a reload keeps the walk" is the
same claim against the fake DOM, with the fresh-open negative control beside it.

Every `history` write, audited against the browser's own entry list: [history-audit.md](history-audit.md).

Everything opens, the four-way draw, the download over the app's channel, and saving: [opens-and-download.md](opens-and-download.md).

The crumb: [crumb.md](crumb.md).
