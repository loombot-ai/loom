# building-a-loom-app: the page contract, rule 8 — the viewer is the second copy

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THE VIEWER IS THE SECOND COPY OF THE RULE, and what differs is the SIZE** (card t20261025-061113-3784;
`file-viewer/src/app.js`, the section "the last read, kept across a reload"). Its read is BYTES — a whole
file, and for markdown its rendering besides — so the same shape carries a CEILING the board never needed,
and the ceiling is MEASURED, not guessed: `localStorage` is about 5 MB of characters for the whole origin
(`unsent-bytes-do-not-fit-in-sessionstorage`), and the records themselves were measured with the app's real
`files.ts` and `render.ts` — a source file at the server's own 2 MiB ceiling keeps to a record of 2,098,213
characters, a 457 KB markdown document to 1,532,672 with its rendering (the HTML is 2.2× its source), one
level of a directory tree to 2,772. The ceiling is `KEPT_MAX`, 2 MiB of characters — a record no bigger
than the biggest file the server shows whole, ~40% of the origin — and a read past it is not dropped
silently: the record DEGRADES to the path, the facts line and a `stale` note, and the page paints the
header and says the bytes were too big to keep while it re-reads. What that costs, measured: markdown past
~600 KB of source, and a source file within ~3 KB of the ceiling (the frame's own wrapper is the
difference). The same measurement is what the keep is FOR: the reload re-reads the whole frame — 10.5 ms of
server work for the 2 MiB source file, 238 ms for the markdown document (the rendering is the cost), plus
the frame itself on the wire — and the screen was blank for all of it, and stayed blank when the read
failed. Three more things differ, and none of them is the rule:

    key         the read key keeps the `@agent` suffix the page's DRAFT key strips (`app:<session>:<app>:read`):
                a draft carries the base hash it was made against and checks itself; a kept read has nothing
                to check itself against, so two agents' apps of one name must not share one.
    newer       the comparison is the app's `rev`, not a timestamp — the frame has no `at`. Captured at the
                ANSWER (`answered`), before the draw that keeps it, or the draw labels its frame with a
                rev an answer that landed mid-draw carried.
    paint       the paint goes through the page's own `draw`, which is ASYNC (the editor bundle imports on
                first text) — so "painted before the first fetch" is "STARTED before the first fetch": the
                header and the listing are synchronous, the text fills when the bundle lands, and the
                connecting line is said AGAIN after the draw, because the draw's own lines would have
                cleared it. And the paint runs at the file's END, beside the ask: a synchronous call from
                higher up reaches the page's own later declarations (`view`, `list` among them) in their
                temporal dead zone, which is the same throw the rule about `fresh` being last warns about,
                in page-contract-8.md.
    view        WHICH VIEW is up is the kept frame's own `kind` — a listing repaints as a listing, a file
                as a file, and the record holds no separate screen field to disagree with it (card
                t20261026-023551-35ae) — and the scroll is
                AIMED at after every draw of the same file — the board aims after each answer; the viewer
                aims after each draw, because a re-read of the file the reader is reading is the common
                case, and the editor fills async. A scroll write is DEBOUNCED TRAILING (one stringify of
                the whole record per pause — 2.5 ms at 2 MiB, measured), not once per 300 ms of a burst:
                at the board's 90 KB that distinction is nothing; at 2 MiB it is a hitch every 300 ms.

    notifications/app/event    a DECISION: the event, its data, and the state to decide with
    notifications/app/closed   the app is OVER — `by` says who: "user" (its own Close/Quit, on an app
                               that is not durable), "agent" (a rule answering your send), "channel"
                               (loombot is gone — a restart takes the registration and the tab with it,
                               and the app closes with it; starting it again once loombot is back is
                               the verb)

Answer the first through the tool the notification names — the app's own verb when it declares one
(`workers.tally.verdict({outcome, limit})`, `workers.board.move({square})`; an illegal answer is that
tool's error), or `workers.<name>.send(...)` when it declares none. Either way the page is waiting and
its own rules could not decide it.
