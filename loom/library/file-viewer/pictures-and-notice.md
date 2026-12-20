# file-viewer: pictures in a document, and the notice that was deleted

Part of the `file-viewer` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## A picture in a document is read by the SERVER, through the link's own gate

`![alt](shot.png)` used to draw a broken image: `render.ts` emitted `<img src="shot.png">`, the page is
served by LOOMBOT, so the browser asked loombot for `/a/<ws>/app/<viewer>/shot.png` — and the picture is a file
in the WORKSPACE, which is not an app asset and not a route. The page cannot fetch it either: it holds no
path and has no route of its own. What the page IS handed is the html, so that is where the bytes go now
(t20261009-201706-c56d): the renderer draws a workspace-relative picture as `<img data-src="shot.png">`, a
url nothing follows, and the SERVER replaces it with `<img src="data:image/png;base64,…">` before the frame
is sent (`inlineImages` in `files.ts`).

- **the same gate as a link**: the path is resolved against the file the picture is named in and passed
  through `resolveInWorkspace`, so a `..`, a symlink out, or an absolute path outside the workspace reads
  nothing — a document cannot become a file browser for the disk either.
- **what cannot be filled in keeps NO `src`**: not there, outside the workspace, not a regular file, not a
  kind an `<img>` draws (png, jpg, gif, webp, svg), or past the caps — 2 MiB for one picture, 8 MiB for one
  document's worth — so the browser draws the alt text where the picture would be, and the reason is in the
  tag's `title`. Nothing is silent and nothing is invented.
- **an absolute url is left alone** (`https://…`), because that is the browser's own to fetch, and a url the
  allowlist refused keeps the empty `src` it always had.

The cost is the frame: base64 is 4/3 of the bytes, and they travel over the app channel with the file (a
text file is not in the registration). A document whose pictures are past the caps shows the reason instead
— the fix for the common case, which is the diagram beside the prose.

## It does NOT tell you when nobody is looking — the notice is deleted, and no shipped app had asked for it

`notifications/app/idle` was opt-in per app — `export const notifyWhenIdle = true` in a rules module, a
constant here — and **it was deleted on 2026-10-20, because the measurement was that NO shipped app ever
asked for one.** This app never did: `NOTIFY_WHEN_IDLE = false` was a constant in `viewer_mcp.ts` (there is no
rules module here — this server IS the app), it said yes for one day, and Xiaohu killed it himself on
2026-09-24.

**It asked for that one day, and the day is why the reasons are kept here.** The argument was that a viewer's
cost IS a held process, so "nobody is looking" is exactly when its owner should stop it. Xiaohu, 2026-09-24:
"or the fileview still notifies the agent when no-one is viewing? If so, why do we want the file viewer to
notify?" The argument fails three ways:

- **the signal cannot be interpreted.** A tab switch, a folded panel, a reload and walking away are all zero
  browsers. loombot names the one departure it causes itself; nothing else announces anything.
- **the cost it protects is trivial** — one process of tens of MB, in a session that lasts hours, and every
  app dies with the session anyway.
- **each notice costs you a TURN** whose most obvious action is to stop something the human is still reading.
  That was watched happening.

So: **when you want to know whether anybody has been there, ask.** `state()` answers `watching`, which is
`true` once a page has spoken to the app and `null` before that — there is no `false`, and `/a/<id>/apps`
no longer reports `viewers` at all (card t20261024-022904-fb60: a page has no socket for it to count). Read
it as "somebody has been here", never as "somebody is reading this now". `stopWorker("viewer")` is yours to
call when YOU are done with the file — not something to be prompted into.

**A `show` result says that one thing in its last sentence, and the sentence is `channel.watching()`'s** —
the same two answers `state()` reports, asked once and in one place (t20261009-193432-d5f1). With nothing
having spoken AT ALL it ends ". No page has spoken to this app yet: it will show this file as soon as one
connects."; once a page has, the sentence is silent, because there is then nothing the app can honestly add
— `undefined` is not "nobody", it is UNKNOWN, and the two are worth telling apart in a result you read.

**AND IT USED TO HAVE A THIRD ANSWER, ". No page is open: it will show this file as soon as one is."** It
went with the page's socket (card t20261024-022904-fb60): it was printed when loombot closed the player
cleanly because the last browser's socket had closed, and with pages as requests loombot counts none, so no
state can produce it. Until 2026-10-09 the sentence was built from `toBrowsers`'s return value, which
answers whether there was a SOCKET to push on: the channel redials, so that was silent exactly when it had
something to say.

What you ARE still told is `notifications/app/closed` — the channel could not be re-established at all after
three redials, so nothing this app shows can reach a browser. That one is unambiguous, and it names the verb
that reclaims the process.
