# building-a-loom-app: failure is the only way a page learns its app is over; the old contract

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

### FAILURE IS THE ONLY WAY A PAGE LEARNS ITS APP IS OVER

`channel.ts` `unmount` writes `player_left` **while it is answering the request that caused it** — any frame
written inside a handler carries `reply`, which is what makes it that request's answer. So the farewell
reaches a page ONLY as the answer to its own Close/Quit. **`stopWorker`, a crash and the session ending leave
no frame at all**: the registration is gone, and the page's next `POST __event` is answered
`404 no such app: <name>` (`loombot/routes.ts`). A `503` is the third case and a DIFFERENT fact: the app is
still registered and nobody answered the event.

**A KILLED PROCESS IS THE ONE ENDING THAT TELLS NOBODY**, and it is why loombot reaps on its own: the app's
own socket closing is evidence a server died, and a registration that outlives it by `APP_REAP_MS`
(`loombot/routes.ts`) is dropped. A page sees the same `404` — it just arrives a few seconds later.

So a page has FOUR states and no more, and the difference between the last two is the status code:

    answering      a request was answered. Say NOTHING about the channel — that silence is the healthy
                   case's signature, and it is what keeps a page that never read from looking like one.
    thinking       the app answered `ack` (a decision it put to the agent), or a change is on its way. Draw
                   the wait from that `ack`; never hold the request open for a model.
    not answering  a 503, or the fetch threw. RETRYABLE: say it, and say when it tries again.
    over           a 404. TERMINAL: the app is not slow, it is gone. No retry, and one move offered.

**A 404 IS THE APP BEING OVER. A 503 IS NOT.** Draw them alike and a stopped app is reported as a temporary
fault: the file viewer said "Saving is not possible until it is back" and re-read every 15s for an app that
was gone until somebody started it again, and the task board said "the board below is the last read and stays
readable" about a channel that would never answer. That is the whole reason `ask` keeps `res.status`.

**WHAT THE PAGE DOES NEXT IS ONE MOVE, because there is only one**: the app has to be started again, and then
the page reloaded. Say that, and do not offer a retry that cannot land. **AND A BUFFER OUTLIVES THE APP**: a
page holding unsaved edits keeps them and says they were NOT saved, telling the person to copy them before
reloading — throwing a half-written file away because a _request_ failed is a different act, and the one this
contract forbids.

`example-ttt/app.js` `unreachable`/`ended` is the shortest copy of it. **EACH of the four shipped pages has
a test per status**, asserting the sentence a person reads AND whether a retry is scheduled:
`tests/app_ttt_page_test.ts`, `tests/app_viewer_edit_test.ts`, `tests/board_page_test.ts`,
`tests/app_tally_page_test.ts`.

### The old contract is GONE, and both apps have moved

**Nothing opens a socket any more.** `task-board` moved first (card `t20261024-022904-fb60`, commit
`c9f4e20`), `file-viewer` followed in the same card, and with the viewer's page the last of it went: the
page token, the redial, the frame decoder and the page's half of the socket route are DELETED from
`loombot` rather than left serving nobody. `loom/library/file-viewer/src/app.js` is the fullest example of
the shape — it is the page with a dirty buffer, a save in flight, and a change that has to wait for a
person — and `example/app.js` beside this file is the one to copy for anything simpler.

If you are reading an app written before that, the conversion is four mechanical steps, and the tests are
what say whether it held: the data layer becomes `ask()` (one `POST`, one frame back), the old `onMessage`
becomes the answer's `switch`, `onopen`'s `hello` becomes one `send("hello")` at the end of the file, and
the `onclose`/`player_left` dead state becomes the `catch` on a failed request — **which must read the
status**: a 404 there is the app being OVER and a 503 is a channel to retry (see "FAILURE IS THE ONLY WAY A
PAGE LEARNS ITS APP IS OVER"). A `catch` that treats every failure alike is the bug that whole section is
about, and it shipped twice.
