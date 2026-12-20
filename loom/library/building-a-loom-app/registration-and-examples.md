# building-a-loom-app: what is registered, what you do not assemble, and the two examples

Part of the `building-a-loom-app` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

**THAT FOLDER IS THE PAGE'S CODE — AND THE FILES IN IT ARE TOO.** A registration is posted once and held in
memory for the app's life, which makes it the wrong place for anything large or perishable: the two library
examples are 7.7 KB and 10.9 KB, and the app that hit this limit hit it with 107 JSON WORD FILES, which is data
rather than code. *** DATA BELONGS IN THE APP'S OWN DIRECTORY, BEHIND THE CHANNEL: *** the page asks (an event)
and the server reads and answers, which is how `file-viewer` hands its page a file's bytes today. An app has no
HTTP surface of its own for a page to `fetch` from, so a page that wants data asks for it — and what HAS been
measured over the channel is a file up to 2 MiB. Nothing larger has ever been sent, so nothing larger should be
assumed.

**What you do NOT need to assemble:** loombot's port, the workspace id, a credential file, a URL. The
registration answers with the page URL, the socket and a credential minted for it, and the server uses
them itself; the one address an AGENT ever reads back arrives in a tool result that carries it
(`publish`'s `page`), never one you built. An app also lives exactly as long as its server: `stopWorker`
and the tab goes.

`.loom/apps/<name>/` is still a fine place to KEEP the files — point `--dir` at it — but it is now an
ordinary folder: loombot scanned it for apps until 2026-09-24 and does not any more, so a directory nobody is
running is not an app and gets no tab. There is no `--socket`, no `--token-file` and no `.player` file;
assembling `ws://127.0.0.1:<port>/a/<id>/app/<name>/ws` by hand was the rigidity this design removed, and
the flags that took it are deleted.

**Every file in there is YOURS.** loombot owned `<app>/state.json` while it refereed a built-in board — two
writers on one filename, corrupting each other in silence — and that board moved out to `example-ttt/` on
2026-09-22 (`loombot/game.ts`, deleted). It RESERVES no event name either (`move` used to be the referee's
and never reached a channel), and under registration it does not even read your folder: it holds a copy of
what it was handed. The state file is still called `channel-state.json` — the name says which process writes
it — and it no longer lives among your files at all: `$TMPDIR/<name>/channel-state.json`, with `--state` to
move it.

    GET /a/<id>/app/<name>        the page (browser: the signed session cookie, as everything else)
    GET /a/<id>/app/<name>/ws     the channel, and the OWNER's socket: `?player=<credential>`. That is the
                                  only end left — a page has no socket (see "An app is FETCH-FIRST").
    POST /a/<id>/app/<name>/__event   a page's DATA: `{event, data}`, answered by the frame it draws,
                                  ON THE SESSION COOKIE like any other request from a browser.

A SUB-AGENT's app is served at `/a/<id>/app/<name>@<agent>/` instead, so two agents may own an app of one
name and neither serves the other's bytes. You never build the URL: the one you can read back comes in a tool result that carries it (`publish`'s `page`), suffix included.

**Two working examples sit beside this file, and they are two halves of the same lesson.** Copy one,
rename the events, keep the comments:

    example/       a tally: a validated limit, enforced locally; RAISING it is the agent's judgement
    example-ttt/   a board: legality and win detection are arithmetic; the OPPONENT'S MOVE is the agent's

The tally is the smaller read. The board is the one that shows the interface under load — it was loombot's
own referee until 2026-09-22, and porting it out is what turned up the `null`-is-exclusive rule below.
