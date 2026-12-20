# building-a-loom-app: the page contract, rules 1-6

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## The page contract: what a page must not get wrong

**This is what makes your page work when it is served from somewhere else** — which is what publishing an
app means, and it is why these rules exist now rather than later. **Both examples beside this file obey all
of them**, and the `catch` in each one reads the STATUS: a 404 is said as an app that is OVER and a 503 as
a channel that is not up yet, which is the difference between a page a person reloads and a page that
retries itself. Copy the board's `app.js` when the page holds anything worth keeping, and the tally's for
anything simpler.

**1. Build the address from `location.pathname`, NEVER from `location.origin`.**

    const ENDPOINT = location.pathname.replace(/\/+$/, "") + "/__event";

`location.origin` is the ONE fact a frame with an OPAQUE origin cannot give you: it reads `"null"`, and a
URL built from it THROWS before anything is sent (measured, headless Chrome, 2026-09-23). `pathname` is a
fact of the page's own URL and it survives that. It is also the seam publishing moves along: while loombot
serves your page, the page IS at loombot, so `pathname` reaches the app — and a publisher serves these same
bytes from somewhere else and supplies the page's address, which is why NO host and NO port may be spelled
in your code.

The same lesson is why a _scheme_ is never spelled either: `location.protocol` decides `https`/`wss` for
you, and a page that hard-codes one breaks behind a TLS proxy, a tunnel, or `tailscale serve`.

**2. Your credential is the SESSION COOKIE, and you do nothing to present it.** The browser sends it for
you because the page was served from the address it is asking. Nothing is spliced into your bytes, so there
is no token to read, store, hand on, or forget — and a page you navigate TO is an ordinary request that
carries the cookie like any other. (The app's OWN SERVER still presents `?player=<credential>` on the
player socket; that half is `channel.ts`'s business and nothing on a page touches it.)

**3. Never reach into `parent`, or into loombot's document.** `parent.document` is readable while your page is
same-origin and is `null` the day it is published, so anything built on it breaks on a configuration change
rather than on an edit. The two things that genuinely need the parent are done FOR you by the injected
line: a pointer down inside your page makes it post `{type:"loom/panel-dismiss"}` (it reports the press and
nothing else — it prevents nothing and swallows nothing, so your click handlers still run), and a change the
app has is posted in as `{type:"loom/app-changed"}`, which `routes.ts` turns into a DOCUMENT EVENT so your
page listens with `document.addEventListener("loom/app-changed", reRead)`.

**4. No placeholders, no build step.** The line is added as loombot serves the page, so the file in your
folder and the page in the browser are the same bytes plus that one line — there is no template to fill in
and no commit step to forget. (One exception, and it is about YOUR markup rather than loombot's: the injected
line is an inline `<script>`, so a page that ships a `Content-Security-Policy` meta with a restrictive
`script-src` must allow it — no shipped app does, so this has never bitten, but it is the one way the line
can be refused.)

**5. Say when your channel is down, because that is where the person is.** A request that cannot be
answered is the page's whole knowledge that something is wrong, and both examples say it the same way: the
`catch` on `ask` puts a `dead` class on `<body>`, dims the page and says what is wrong AND what it does
about it — the reload is the move for a 404, a counted retry is the move for a 503; any answer takes the
class off again, so a page that comes back is alive without a reload.
**AND SAY WHICH OF THE TWO IT IS**: a 404 is the app being OVER — `no such app`, so nothing is listening and
the reload is the only move — while a 503 or a failed connection is a channel that is not answering yet, and
only that one is retried. Four states, two of them faults, and the status code is the difference.
**Why it is not optional:** the strip that leads here draws ONE dot with two states — the app's channel is
up, or it is not, orange when it is not (`client/conversation.js`) — and it stops there. The person who
followed that dot arrives at YOUR page, and a page that keeps rendering a live-looking UI whose buttons
answer nobody is the same defect as a page re-reading a 401 for ever. Say it, dim it, and stop pretending
to be interactive.

**6. A page's state never gates another page's action, and never the agent's.** What is open, typed,
selected or half-done in one page is a fact about THAT page. So a change pushed to the app — the agent's
`show` in the file viewer, any action that reaches every browser — is NEVER refused because a page is
holding something. **The page that has unsaved work keeps it, SAYS that a change is waiting, and applies it
at the human's pace:** the viewer's page keeps its buffer, names the file the agent showed in its status
line, keeps the frame, and draws it when the person presses **Save** or discards the edit — which is the
whole of what the page has to build for it (a `pending` variable, one notice, one call where the buffer is
resolved).

**Why this is a rule and not a taste.** Measured in the file viewer on 2026-10-20, before this: with several
pages open, ONE tab's unsaved buffer refused the agent's `show` for every one of them, and a Close from a
clean page was refused on a dirty page's behalf — and a page that had CRASHED without saying `gone` refused
the agent for ever, in a sentence telling it to ask somebody who was not there. And the refusal was never
protecting anything: the person's text is ALSO a draft in `localStorage`, offered back on the next show, so
there was a copy the whole time.

The same rule, said from the other side: **do not make one page's undo someone else's brake.** An app that
wants a decision from the person asks the page holding the state, which is the only page that can answer.

Rule 7, a change names the parts it changed and carries one number: [page-contract-7.md](page-contract-7.md).

Rule 8, the last read outlives the document: [page-contract-8.md](page-contract-8.md), and the viewer as its second copy: [page-contract-8-viewer.md](page-contract-8-viewer.md).

There is no notice that nobody is looking, and what to do instead: [page-contract-nobody.md](page-contract-nobody.md).
