# file-viewer: every `history` write, audited against the browser's entry list

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**EVERY `history` WRITE, AUDITED AGAINST THE BROWSER'S OWN ENTRY LIST** (owner, 2026-11-18: "back 灰色那个问题
我是担心 history 有没有被正确更新。你审过 history 的更新逻辑吗？"). The rows below are MEASURED, not argued — one
row per event, written into `tests/app_viewer_edit_test.ts` ("THE HISTORY TABLE", whose fake browser reports
every entry's name, which a real one only lets you read by walking it) and into
`test/browser-test/viewer_back_reload.ts` (the browser's own count, over CDP):

    event                                   call                     entries after
    the KEPT read on a new document         nothing                  unchanged — memory is on no entry
    the LANDING (the app's first frame)     replaceState             the arrival entry, renamed; length +0
    the same view drawn twice               nothing                  +0 (a save, a refresh, a re-render)
    a MOVE (row, crumb, link, agent show)   pushState                +1, exactly
    the browser's Back / the menu's         back(), never a push     +0 — the walk writes nothing
    a reload, walk adopted                  replaceState (no-op)     +0, the entry keeps its name
    a frame navigation (eviction, switch)   nothing (the panel's)    takes the NEXT joint entry (measured
                                                                     count 3 -> 3, index 1 -> 2: the entry
                                                                     ahead of the document is discarded)
    a popstate onto an entry this document  **NOTHING** (it used     unchanged; the entry keeps the view it
    cannot name                             to replaceState here)    stood for

THE LAST ROW WAS A WRITE UNTIL THIS AUDIT, AND IT WAS THE ONLY WRONG ONE. `walked` used to `replaceState` the
view on screen into an entry it had landed on and refused to ask for, "so the browser agrees with the screen".
Measured: a walk whose record no longer matched the view on it (the app moved while the frame was away, so
`adoptWalk` refused the record — correctly) left the entries `["/w/a.md", "/w/c.md"]`, and that press turned
them into `["/w/c.md", "/w/c.md"]` while `here`, the title and the row did not move at all: two adjacent
entries naming ONE view (a Back and a Forward between them that can never show anything), and the only record
that the first one stood for a.md destroyed — a file this app life had drawn, and would have drawn again if
anything had asked. It also BOUGHT nothing: the press AFTER one of those lands on the entry behind, renamed or
not, in exactly the same one step. What a refusal needs is the guard (`named`), and a guard is not a reason to
write.

TWO FACTS FOR WHOEVER MEASURES THIS NEXT. **`history.length` IS NOT THE BROWSER'S COUNT IN A SUBFRAME — IT
LAGS**: after a `pushState` inside the frame it still read the number from before it (2 while the joint list
was 3) and only caught up on the next navigation, which is why `walkable` is a page-side count and why any
claim about entries has to come from CDP (`Page.getNavigationHistory`) or from the fake DOM. And an app
FRAME's navigation is a JOINT entry in loombot's own history, so an eviction or a switch is not free: it takes
the entry after where the document stood and throws away whatever was ahead of it.
