# building-a-loom-app: two pages on one app

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Two pages on one app: what an action reaches, and what a page keeps to itself

loombot delivers each page's event TO YOUR APP. What a rule writes back goes one of two ways, and which one
is decided by whether a request is open: a frame written while a page's request is being answered carries
that request's `reply` and reaches ONLY the page that asked; a frame written when nobody is waiting is a
PUSH, which loombot turns into "this app changed", and every open page answers it with a re-read. `send` is
the push shape — the agent's act folds into state and every open page re-reads, even when only one page is
looking.
When the event is a page's OWN act (a click, a scroll, a search box), that has three consequences worth
deciding out loud rather than discovering:

- **state is what a page syncs to.** Keep the selection in the app's state and hand it out with the frame
  a page connects with, so a late page, a reload or a swapped-back tab opens where the app remembers the
  person was. This half is not optional: an action is never replayed (that is the bug the board's
  `showing` was invented for).
- **a page's own act is usually NOT for the other pages.** Moving another page's screen under its reader
  is an interruption nothing takes back — the panel keeps no history — while the disagreement it leaves is
  bounded and heals: the state says what the app remembers without claiming to know what every page is
  drawing, and any page that reloads or refreshes comes back in step. The board chose this; the reasoning
  is in `task-board/README.md` (2026-10-09).
- **the exception is what the app IS.** If one value is the whole of what the app shows and its identity —
  the file viewer's file, whose name is the tab's label — then that value IS a thing to broadcast, and a
  page with something to lose says so instead of being redrawn (the viewer's dirty page keeps its buffer and
  says a change is waiting; it never REFUSES the push — the page contract's rule 6). Know which of the two
  your app has. And a per-page act needs no extra mechanism in a rules app either: the answer half above is
  already the reply to the page that asked — return the action and fold nothing into state. The viewer's
  `goto_anchor` is that from its own server — a scroll stays one page's while the file is state every page
  reads.
