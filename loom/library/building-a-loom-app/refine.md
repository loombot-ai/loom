# building-a-loom-app: refining it, and an app with nothing to decide

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

### Refining it: edit, `publish`, look

    await Deno.writeTextFile(dir + "/app.js", better)
    await workers.tally.publish({})     // loombot swaps the bytes, bumps the version, tells open pages

Both halves of the loop work (Xiaohu: "do both restart and push new assets"). `publish` keeps the channel
and the state and is what you want mid-conversation; restarting the server re-registers from scratch and
costs both. Either way an open page is TOLD, and the telling is the PANEL's act: it reloads the frame when
the version moves. **AND THE VERSION MOVES ONLY WHEN THE BYTES DO** (2026-10-25, card t20261025-051703-9964):
a `publish` that changed no file, and a restart that re-registered the same files, move nothing and reload
nothing — a version is the number of your app's assets, not of its registrations
(`loombot/registered.ts` `register`). A page is never sent anything about a publish — there is nothing to push
at one, and `app_replaced` (a frame on a page's socket) is deleted with the socket.

The start REPORTS what it added — both signatures, every argument with its own line — so what `send`
takes arrives with the call that started the channel rather than from a follow-up `help`.

You get the three GENERIC tools, plus whatever the app's own `rules.ts` declares:

    await workers.tally.verdict({ outcome: "granted", limit: 25 })   // the app's OWN decision tool
    (await workers.tally.state()).data                               // what the rules hold now
    await workers.tally.publish({})                                  // re-register the assets
    await workers.tally.publish({ reveal: true })                    // ...and open the panel

The notification that asks a decision NAMES the tool that answers it, and the reply comes back in the
same call: the tally example declares `verdict` (its one decision), the board example `move`. An
illegal answer is that tool's ERROR, so you correct yourself in the turn you are already in — no frame
follows it and the page is told nothing:

    await workers.board.move({ square: "B2" })   // the app's own tool; an illegal call is ITS error

An app that declares NO tools is answered through the generic `send`, and its `rules.action` folds the
answer into state (both in [rules.md](rules.md), "Writing `rules.ts`"):

    await workers.<app>.send({ action: "granted", data: { limit: 25 } })

Every MCP tool returns `{ text, files, data? }` — `data` is a JSON object result, parsed. Parenthesise
before reading a field: `(await workers.tally.state()).data`; `await workers.tally.state().data` reads
`.data` off the PROMISE.

**`state()` is also the only place "has anyone looked?" is answered.** `live` says the channel to loombot is
up, and it IS up while nobody is on the page, because the channel dials straight back in after a page stops
asking. `watching` says whether a BROWSER has spoken to your app: `true` once a page has, and `null` when
none has — UNKNOWN, which is not the same word as NO. **It no longer says FALSE, and nothing can make it**
(card t20261024-022904-fb60): the `false` came from loombot seeing the last browser's socket close, and pages
have no socket, so loombot sees nothing at all. Read it as "a person has been here", never as "somebody is
looking now"; the cost of a wrong guess is a turn spent on nothing.

Every tool a channel adds lives in your repl for as long as the app does. Anything an app needs beyond
these belongs in `rules.ts`, where it costs no context and answers instantly.

### An app with nothing to decide, a build step, and a page that follows your edits

The first real app ported to loom (a spelling-bee trainer: 5 Jinja2 pages, 14 ES modules, 107 JSON word
files) has NO agent decisions in it — timer, letter diff and spaced repetition are arithmetic in the page —
and its HTML is rendered by python3 into a build directory. Three flags cover that shape:

    await startWorker.mcp("bee", "deno", [
      "run", "-A", "<loom>/loom/library/building-a-loom-app/app_mcp.ts",
      "--dir", "build", "--build", "python3 render.py --out build", "--watch", "templates", "--watch", "static",
    ]);

- **No `rules.ts` and no `--rules`: STATIC.** Every browser event gets `{action: "reject", data: {event,
  reason}}` from the server and NO notification; `state()` says `static: true`. Do not write a stub
  rules module whose only job is to exist.
- **`--build` is all-or-nothing.** A failing build at start fails the start; on `publish` the result
  carries the last 40 lines of its output and the PREVIOUS version keeps serving. The full output is in
  the app log. A process the build starts in the background (a dev server, a watcher) dies when the build
  exits, so start a long-lived server as its own app or worker, not from `--build`. The build is killed by
  the app's own shutdown (its stdin closing, or SIGTERM); if the app server itself crashes or is SIGKILLed
  mid-build, the build runs to completion on its own — builds are finite, so nothing else tracks it.
- **`--watch` makes the dev loop cost you no tool call**: the human asks in chat, you edit the source, the
  panel reloads. Debounced 300ms, coalesced, serialised with `publish` (never two builds at once; a change
  during a build is exactly one more). It NEVER notifies you — a failed cycle is a log line and
  `state().lastPublish`, and the old version keeps serving. So after an edit, check `lastPublish` (or the
  log) before telling the human it is live.
- **Build INTO `--dir`, and nowhere else in a watched tree.** Changes under `--dir` are ignored when there
  is a build, as are the state directory and the log, so `--watch .` does not trigger itself; a watched
  path inside `--dir` is refused at start. A build that writes a lock, a cache or a temp file elsewhere
  under a watched path WILL loop — found writing this feature's own test, whose lock sat in the root.
  (Python's `__pycache__` beside an imported module is one spurious cycle, then quiet.)
- **Rules are resolved at start, BEFORE the first build**, so `rules.ts` cannot be a build product; keep it
  in `--dir` by hand or pass `--rules`.
