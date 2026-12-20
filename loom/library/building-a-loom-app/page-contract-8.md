# building-a-loom-app: the page contract, rule 8 — the last read outlives the document

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**8. THE LAST READ OUTLIVES THE DOCUMENT** (card t20261025-051703-9964, reported from a phone). Your page is
reloaded by something that is not a person finishing with it: the panel reloads an open frame when the app's
version moves (`client/conversation.js` `drawTabs`), and a restart of your MCP re-registers — so the reload
lands while somebody is reading. A page whose only copy of its data is a variable draws an EMPTY screen and
then asks a server to fill it, and when that request fails the report is "the app is not answering — retrying
in 8s" over nothing, which is exactly what a page that read an empty list looks like.

So keep the last read, and **PAINT IT BEFORE THE FIRST FETCH**:

    const MINE = /\/a\/([^/]+)\/app\/([^/]+)/.exec(location.pathname);  // the session and the app
    const KEEP = MINE ? "app:" + MINE[1] + ":" + MINE[2] + ":read" : null;

    function keep(data) {   // a successful read, and only one
      try { localStorage.setItem(KEEP, JSON.stringify({ v: 1, records: data.records })); } catch { /* full */ }
    }
    function remembered() { /* read it back, CHECK THE SHAPE, and null for anything that is not a read */ }

    remembered() && paintIt();   // first paint, from storage
    fresh();                     // and then the ask

Three rules make it safe, and `task-board/src/app.js` is the copy of it (the section "the last read, kept
across a reload"):

- **ONE KEY PER APP AND SESSION, from the ADDRESS** — `/a/<session>/app/<name>/` on the machine and
  `/d/<device>/a/<session>/app/<name>/` at the edge. A key that did not name the session would paint one
  session's data into another's page; a key that took the WHOLE URL would lose the read on every version
  bump, because the bump IS a new `?v=` on the same path.
- **WRITTEN ON A SUCCESSFUL READ AND NEVER OTHERWISE** — not by a failure, not by an empty answer — and
  replaced only by a newer one (the frame's `at`, if it keeps one), so two tabs of one app cannot make it
  go backwards.
- **A FAILED READ NEVER EMPTIES THE SCREEN.** The failure is said BESIDE the last read — the board's
  sentence is "the app is not answering (…) — retrying in 1s. The board below is the last read and stays
  readable." — and the rows stay. The same holds for a read the app answered and then failed: `rules.ts`
  sends `records: []` WITH its `error`, and a page that assigns that frame like any other has thrown away
  the one thing its reader could still see.

**AND KEEP THE VIEW WITH THE ROWS, because the reload is not only a version bump.** The panel re-points the
frame at the app's ENTRY page whenever the frame has walked away — and a fold and re-open goes through the
same `openApp` — so a page somebody was reading comes back as a NEW document by design ("the tab means show
me this app", `client/conversation.js` `openApp`). That reload is not a defect to fight; what must not
survive it is a page that forgot where it was. So the record carries, beside the rows:

    showing    which card is open — the app's own fact, restored only when the painted rows still hold it,
               and the card's BODY is still a request: what the detail draws until it answers is the row's
               own facts, which is exactly the state a click leaves the page in.
    expanded   which groups the human had open, so a restored list is the list they were reading.
    scroll     how far down — AIMED at on the first paint, and applied again after each answer until it
               lands, because a painted detail is the row's facts and is SHORTER than the card the read
               brings back. It stops the moment it is reached or the reader moves: a page that yanks the
               scroll out from under a person is the defect this rule exists against.

The board's page is the copy of all of it (the section "the last read, kept across a reload", and the
browser rig `test/browser-test/board_keeps_its_read.ts` measures a fold and a re-open end to end: the same
card, the same place, no answer needed for the first paint).
