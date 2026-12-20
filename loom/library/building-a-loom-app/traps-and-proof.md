# building-a-loom-app: traps already paid for, and where the proof is

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Traps already paid for

- **STDOUT IS THE PROTOCOL.** The stdio spec: a server MUST NOT write anything to stdout that is not an
  MCP message. `app_mcp.ts` rebinds `console` to its log file before it imports your `rules.ts`, so a
  debug print in app code cannot kill the channel. Your log is `$TMPDIR/loom-app-mcp-<name>.log`, and it
  is the first place to look, because a mounted server's stderr may be discarded.
- **A refused socket handshake looks exactly like a slow one** — the socket simply never opens. A wrong or
  missing `?player` is a plain 401, and an unbounded wait for `open` hangs for minutes (`tests/authed.ts`
  records the four minutes this cost). Every wait for an open socket is bounded, here and in tests.
- **The credential is never yours to handle.** The player token is minted by loombot, handed back to the
  server that registered, and written nowhere — so there is nothing to leak and nothing to cache, and
  revoking it is stopping the server. (It was a `.player` file at 0600 in the app directory until
  2026-09-24, which meant anything that could read the workspace could play the app.)
  Never pass the loombot master token to anything: it would hand over every workspace.
- **loom never opens a browser WINDOW.** Starting the app shows it in the panel of a page the human already
  has open (above), and that is all; put the link in your reply for anyone who has no page open. An agent
  that opens browser windows while someone is working is hostile.
- **An ACTION is never replayed.** A push reaches the pages that are open at that instant as one "look
  again", and the panel shows ONE app at a time — so a "show this task", a "raise the limit", a "point at
  this file" pushed while the human is looking at another app is GONE from the page they are on, not queued,
  and the app looks broken from your side because `send` answers "sent" the moment the fold is done. Four
  `select`s in one afternoon
  opened a task on nobody's screen (2026-10-09, the task board). **What a page can be given LATER is
  STATE**: put the fact in your `rules` state, fold the page's own answer into it (`event(name, data,
  state)`), and answer the page's FIRST frame (`ready`) with it — then a page that connects late, reloads
  or is swapped back into the panel lands where the app thinks it is, and `state()` is what YOU read.

## Where the proof is

**`tests/app_e2e_test.ts` is the one that says the halves MEET** — real loombot (`serveRegistry`, a real
token, a real workspace, the real `?player` verification, the real broadcast), the real agent verb
`startWorker.mcp` inside a real turn, and a Deno socket carrying the session cookie as the browser. It
walks the seven steps of `loom-hq/docs/tracking/features/merged/loom-apps-as-mcp.md` and adds the delegation case: a
sub-agent starts the channel and the CHILD is the one woken.

**`tests/app_ttt_test.ts` is the BOARD example's own test**, and it is unit-level on purpose: the mechanics
are pure functions of a position, so a socket would add a process and two timeouts per assertion and prove
nothing more. It asserts the split as a FACT — across a whole game, `opponent` is the only event that ever
returns `null` — which is the one assertion worth copying into your own app's test.

`tests/app_mcp_test.ts` stays, against its fake route, and is not redundant: it localises a fault to the
server, and it is the only place that can assert the player socket's CLOSE CODE AND REASON
(`{code: 1000, reason: "player unmounted"}`) — the distinction between a clean shutdown and a process
that vanished, which loombot exposes to no client at all.

### What USING it found, which every green suite missed

Two bugs shipped through three green suites and were found by a human USING the app. They are the reason
two of the rules above are spelled the way they are:

- **The channel STAYS UP when the last browser leaves** (and dials back in if loombot closed it), because a
  server that went dead on that signal left a page that looked alive and answered nothing. **Nobody is told
  about it** — the `app/idle` notice that used to be the point of this close was deleted on 2026-10-20,
  because no shipped app ever asked for one. What you ask instead is `workers.<name>.state()`, which answers
  `watching`; and `stopWorker` is the answer when you do not expect the tab back. The test that was missing
  is the one that matters: a browser leaves, A SECOND ONE CONNECTS, and the app still works.
- **`channel-state.json` under `TMPDIR`, never `state.json` beside your files** — `loombot/apps.ts`
  owned that name while it refereed a board,
  and two writers on it corrupted each other with no warning from either side. The second writer is gone
  now (that board is `example-ttt/`), so this is history rather than a live hazard — kept because the
  SHAPE recurs: an app directory has several writers, and a filename is a claim on one of them.

### What the end-to-end test found, which two green suites did not

Three defects, each one a half that could not reach the other half. Worth knowing because each is the
shape of bug that only a whole-path test can see:

- **loombot relayed nothing.** `GET /a/<id>/app/<name>/ws` was the built-in board referee and only that:
  the page's `{event:"hello"}` came back as `{action:"reject", reason:"unknown event hello"}`, and the
  agent's `send` was rejected to the agent. It now relays — a player's frame to every browser, a browser's
  event to the player, and NOTHING is reserved: `move` was the referee's name until the referee moved out
  (2026-09-22), and a browser event with no player connected is refused at once rather than left waiting.
- **The notification arrived empty.** loom rendered any `params.data` with `String()`, which is right for
  a log record and deletes everything else: an app event reached the agent as `[object Object]` — no
  event name, no state, not even the tool to answer with.
- **A sub-agent's server belonged to the root.** Its log folder and its pushes both went to the root, so
  a parent that delegated an app was woken for every decision its child was given the app to make. A
  server now belongs to the worker that mounted it.
