# building-a-loom-app: the page contract — no notice that nobody is looking, and remembering per page

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THERE IS NO NOTICE THAT NOBODY IS LOOKING, AND THE ONE THERE WAS IS DELETED (2026-10-20).** It was
`notifications/app/idle`, opt-in per app as `export const notifyWhenIdle = true`, and NO SHIPPED APP EVER
ASKED FOR IT — 2026-09-24, Xiaohu: "the mcp can decide whether or not notification is needed for each loom
app", and then "why do we want the file viewer to notify?" about the one app that had tried it. The reasons
apply to almost any app, so read them before you want one back:

- **zero browsers cannot be interpreted.** A tab switch, a folded panel, a reload and a person walking away
  are the same signal. loombot names the one case it causes itself and nothing else announces anything.
- **the cost is usually trivial** — a process of tens of MB in a session that lasts hours, and every app dies
  with its session anyway.
- **the notice costs a TURN**, and the most obvious action in that turn is to destroy something the human is
  still using. A viewer's owner did exactly that, off a tab switch.

**AND "IS ANYBODY THERE?" IS STILL A QUESTION YOU CAN ASK**, which is the part worth keeping: the server
stays connected whatever the pages do — a page is a request, and loombot closes nothing when one ends — so a
human who comes back finds the app they left, and `workers.<name>.state()` answers **`watching`** — true once a page has
spoken to this app, and null when nothing has. **THE `false` HALF IS GONE** (card t20261024-022904-fb60): it
came from loombot closing the page's socket when the last browser left, there are no browser sockets, so there
is no last one and nothing to see. A field that stays true for ever after the first page is still worth
asking — true means a person HAS been here — and it must not be read as "somebody is looking now". That is a
tool call, not a notification you wait for. **`stopWorker("<name>")` is the ONLY teardown**
(a global verb, not a member of `workers`): call it when you do not expect the tab back, and leave it running
when you do. Nothing behind an app may outlive interest in it — that is a rule about this PROCESS, and an
idle socket is not a process anyone waits on. The state is under `TMPDIR`, so a restarted SERVER resumes
rather than restarts within the same run.

**IF YOU REMEMBER ANYTHING PER PAGE, THERE IS NO CALL INTO YOUR APP AND NO PARAMETER LEFT TO TAKE ONE.**
`notifyWhenIdle` was that parameter, and it is DELETED (2026-10-20, with the `show` refusal it backed up):
nothing reads its answer, and `channel.ts` declares no such field. **AND ITS TRIGGER IS GONE TOO** (card
t20261024-022904-fb60): it fired when loombot closed the player socket because the last browser left, pages
have no socket, and loombot counts no browsers — so the departure it existed for cannot be observed at all.
A per-page fact therefore has to be re-stated by the page that owns it, on its next request, and nothing in
loombot can tell you that a person has gone. The file viewer needed it for one thing — a remembered "the page is dirty" left behind by a
page that vanished — and that fact is gone too: an unsaved buffer lives in the page's own `ask` cycle now
and dies with the page, so there is nothing to clear. Keep per-page state that a page can re-state, not
per-page state you must be told about.

`app/closed` with `by: "channel"` is the other one: the channel could not be re-established at all, so there
is nothing left to hold and `stopWorker` is the only sane answer. With `by: "user"` or `"agent"` the app
ended ITSELF — the tab is already gone and the process is exiting, so there is nothing to stop; start it again
if it is wanted.
