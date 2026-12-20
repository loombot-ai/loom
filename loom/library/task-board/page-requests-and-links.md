# task-board: the page's three requests, links, one task in front of a person, and the app's lifetime

Part of the `task-board` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THREE REQUESTS, BECAUSE THE LIST MUST NOT CARRY THE CORPUS** (card t20261024-052218-0bb3). Measured on
Xiaohu's own board on 2026-10-24 — 164 cards, 1.5 MB of text, of which the FRONT MATTER is 4.6% — every
re-read sent every card's body, and a click did not ask for a row: `showing` folded the state and the page
drew the detail out of the frame it already had. So a re-read cost 1,977,123 bytes on a 259-card board and
93.8% of it was text nobody had opened. The three reads now:

    board    `ready`/`reload`/`refresh`   a ROW per record: id, title, state, tags, owner, worktree,
                                          updated. No `why`, no `acceptance`, no HTML, no `path`.
    card     the page opens one            THAT card, whole — rendered beside its own text (`rendered`).
    search   the page types                the IDS that match the query, from `matches` over the record
                                          read off disk: the filter still reaches the BODY, which is on
                                          this side of the wire.

WHAT THAT COSTS, stated because it is not free: one request per card opened and one per narrowing keystroke,
and each of them a synchronous `readBoard` — measured at 19-31 ms for 259 cards (81-126 ms with the machine
at load average 34), against the old frame's 247-289 ms, which also RENDERED every one of the 259 bodies. So
the list's frame is now 34x smaller AND about 8x cheaper to build. A cache keyed on mtime and size would make
the re-reads cheap as well and it is deliberately NOT here: the server still re-reads every file per re-read,
it is independent of the bytes on the wire, and two changes in one commit cannot be measured apart. The page keeps what a row draws, plus the one card it opened and the ids
of its current query — never a corpus nobody asked for.

**A LINK IN A RECORD IS TEXT, AND A CLICK THAT NAVIGATES HAS NO WAY BACK.** The board is served into
loombot's app panel — a sandboxed frame — and a link there is not an ordinary link. Measured in headless
Chrome on 2026-10-09, against a frame with that exact `sandbox` attribute: a RELATIVE href pressed inside
the frame navigates the FRAME ITSELF, and so does an ABSOLUTE `http(s)` URL (an absolute URL is not the
safe half of this); `target="_blank"` opens nothing at all, because the sandbox has no `allow-popups`; and
loombot's tab strip does not reload a frame it already has, so the panel offers no way back. So the page
draws every link value as TEXT a reader can copy, and the ONE value it makes clickable is a value that
names a task on the board: that opens the task's detail in the page, through the same path
`action: "select"` takes, and touches no location. Nothing on the page follows a URL: the panel's **↗**
item, which loaded the app in its own browser tab, was deleted on 2026-10-24 (card t20261024-open-in-tab)
and nothing replaced it, so the value stays text, to read and to copy.

**To put the person in front of one task**, point the page at it:
`await workers.board.select({ id: "<the task id>" })`. The detail opens as a click on the row would — the
fold is the same `remember` the click takes — and the call replies `showing <id> — <title>`: the app
REMEMBERS it, so a page that is not connected right now opens the same task when it arrives. An id the
board does not hold is the call's ERROR, naming the ids the last read held, and nothing moves: read the
ids, pick again, call once more in the same turn.

**The same card can be HANDED OVER as a URL**, which is the only move for a person who is not looking at the
panel: the page's own address takes `?id=<task id>` (`#<task id>` is read too), so
`page + "?id=" + id` opens the app AT that card — its group expanded and its detail showing. `page` is what
`(await workers.board.publish({})).data.page` hands back — the only call that returns it — and it is worth
taking ONCE and keeping: a publish re-registers the app (the warning above), the URL is the app's name and
survives every publish, so a second hand-over needs no second publish. That address is a VIEW of the same
selection the paragraph above sets, not a second
one: `select` wins over it, every change of the selection is written back (`pushState` for a card a human
picked, `replaceState` for one that arrived), and Back and Forward move between cards. What writing an
address inside the panel's frame is allowed to be — and the assignment to `location` that is not an address
write but a document load — is measured in `src/app.js`.
**The app lives exactly as long as its server, and nothing restarts it for you.** After
`stopWorker("board")`, the page's own Close, or the session ending, start it again with the
`startWorker.mcp` call in [page.md](page.md) — or ask, and the agent does.
