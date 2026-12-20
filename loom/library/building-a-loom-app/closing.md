# building-a-loom-app: letting the person close it

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Letting the person close it: the app draws its own control

loombot's top row is LAYOUT only (the apps menu, with – hide inside it); it never draws a close, because
only an app knows what closing costs (`loom-hq/docs/tracking/features/open/closing-an-app.md`). To loom an
app is just an MCP server it starts and stops, so an app that may be closed by its person draws the control
itself and ends itself. The
convention, so apps feel alike without loombot enforcing it:

**FIRST, WHOSE CLOSE ENDS WHAT (card t20261025-061114-f6b7).** A page's Close is an event, and what
answers it is the app — two semantics, and the registration carries the choice (`RegisterOptions.durable`
in `channel.ts`; `--durable` for an `app_mcp` app):

- **Not durable (the default; a game, a one-off tally)** — the tab IS the app. A page's Close ends it:
  the shape below, exit and all, and starting it again is the agent's verb.
- **Durable (`--durable`; the board, the file viewer)** — the app is a FIXTURE backed by records that
  outlive it. A page's Close DETACHES THAT PAGE: the page is answered `detached {reason}` and says so
  ("this page is detached; the app stays running"), while the server stays registered, the tab stays in
  the strip, and the next open of the tab needs nobody. Nothing is notified — a page going away is
  nothing at all. THE AGENT'S OWN CLOSE IS THE SAME UNDER BOTH: a rule answering a `send`, and
  `stopWorker`, end any app. Whether a durable app should even OFFER a close is a question for the tab,
  not the panel.

- **Where:** at the end of the app's own header or button row — the viewer puts **Close** after Edit/Save/
  Cancel, the tic-tac-toe example puts **Quit** after its game buttons.
- **What it is called:** **Close** for a tool that shows something (a viewer, an editor), **Quit** for a game
  or a session, **Done** for a task. An app that must not be closed by its person draws NOTHING.
- **Confirm only when something is lost — and on a durable app, nothing is.** The viewer asked (inline —
  the panel frame has no dialogs) only with unsaved edits; the board asks never, because its state is on
  disk. On a durable app a Close ends nothing, so it asks never; on a session app a close from one page
  ends the app for every page — but the check belongs WHERE THE STATE IS KNOWN, which is the page
  holding it and never another one: a close is not refused because some other tab is mid-edit (page
  contract rule 6), and the text there is not lost anyway, because the browser keeps it as a draft.
- **Notify BEFORE exiting, with one shape:** `notifications/app/closed {app, by, reason, text, ...your
  fields}` — `by: "user"`, `reason` your own words ("the Quit button"), `text` the sentence the agent reads.
  Before, because a notice still queued when the process exits is lost; the notice says WHY, and that the
  process went is loom's to report, not yours.

How, in the two kinds of app:

    rules.ts (app_mcp)      return { close: "the Quit button" }     from event: by "user"; from action: by "agent"
                            state is saved and actions sent FIRST, then the close; a send is answered first
    your own server         await ch.close("the Close button", { data: { file }, text?, by?, flush? })

`ch.close` (`channel.ts`) is a convenience, not contract: notify (and wait for it to be on stdout), then
`player_left` + socket 1000, then the `POST /app/unregister` that takes the tab out of the strip, then your
`flush`, then `exit(0)`. The example's Quit is ONE line of `example-ttt/rules.ts` and no server code.

**THE UNREGISTER IS EVERY ENDING'S, NOT THE CLOSE BUTTON'S** (card t20261026-194612-b639). It lives in
`unmount`, bounded at 2s, so a SIGTERM, a stdin close and a rule's close all tell loombot the app is gone
BEFORE the process ends — the order is the whole point, because the process that would have corrected the
registry is the one going away, and a registration left behind refuses the app's own name to every server
started after it ("it is already registered by MCP server ...") until loombot restarts. If you write an app
that does NOT come through `channel.ts`, end it the same way: announce, close, `POST /app/unregister`,
exit. loombot reaps what a killed process leaves (ten seconds after its socket closes), and a fresh server
of the same owner takes a dead one's registration over at once — but neither is a reason to skip the POST.
