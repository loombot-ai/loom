# A first message with a picture, on BOTH clients (card t20261022-043219-09eb)

Two runs, two clients, one browser each, 2026-10-22. Neither client can carry a picture with the first message
of a session — and they fail for DIFFERENT reasons, which is the finding.

## The edge (the relay client, `relay.loombot.ai`, deployed `session.df439dfc2b21d349.js`)

    ./test/browser-test/run.sh --port 7792 --first-message \
      --rig /tmp/rig-fm --evidence /tmp/rig-fm/evidence --keep

`edge-report.json` is that run; `edge-01-picker-pasted.png` is the picker with the chip in it,
`edge-02-after-enter.png` is what the press left on screen, `edge-03-no-picture.png` is the control.

The press, in order:

1. `/client/`, a PNG pasted: one chip, and the draft holds `{"kind":"image","key":"…"}` — a KEY, so no bytes
   have left the browser (no request at all, which is what card `c6a3` shipped).
2. Enter → 412 ms → the page says, still at `/client/`:

       the session started, but the pictures did not go: the machine would not take
       rig-first-message.png -- remove them to start another, or send them in this one

3. The machine created session `20261022T193823` and its transcript holds ONE user message, the words only
   (`(a string)`, 0 images). The canned model confirms: the turn it was sent carrying the probe had no image
   part.
4. `<session>/run-*/uploads/` on the machine: EMPTY. Nothing was staged, so nothing was handed over.
5. The two paths asked of the machine directly, with the browser's own cookie:
   `/client/upload` → **404 `not found`** (the path the picker builds from its own mount); `/a/<new>/upload`
   → **415** with a JSON refusal about the bytes (the route exists).
6. A SECOND Enter on the same page — `HERE` is still `"new"` — made a SECOND session
   (`20261022T193826`) with the same words, and failed the same way. The words were delivered twice.
7. The control, a first message with no picture and a clean composer: one press, 217 ms, lands on `/s/<id>`,
   one text message, no upload.

## The machine (the local client, a loomd of this checkout)

    deno run -A test/browser-test/picker_local.ts --checkout . \
      --rig /tmp/rig-local --evidence /tmp/rig-local/evidence

`local-report.json` is that run; `local-01-picker-pasted.png` is `/` after a paste,
`local-02-session-sent.png` is the same machine's `/a/<id>` after the same paste was sent.

- `/` loads `home.84a255fca58d8b72.js` and **has no `#chips` element at all**: a pasted PNG is DROPPED —
  no chip, no draft entry, no request. There is nothing on that page that could carry a picture.
- Its first message still works: one press, 413 ms, `/a/<id>`, one text message, no upload.
- `/a/<id>` loads `session.6d1c0433bbff9e80.js` (a DIFFERENT script), has `#chips`, and the same paste is
  uploaded (`POST /a/<id>/upload → 200`) and sent as ONE message: blocks `["text","image"]` in the transcript,
  `["text","image_url"]` at the model, and `uploads/` empty afterwards because the message consumed it.

So the machine's SESSION page does exactly what the card asks for; its PICKER is a different page that cannot
ask. The edge's picker is the session page's own module (`HERE === "new"`) with a first-message upload that
names a path the machine does not have.

## After the fix — the same rig, the tree's own bundle (2026-10-22)

    ./test/browser-test/run.sh --port 7799 --first-message --first-message-tree \
      --rig /tmp/rig-fm --evidence /tmp/rig-fm/evidence --keep

`after-report.json` is that run; the four pictures are its picker, the session the press landed on, the
no-picture control, and the page after a three-press retry.

- **THE BROWSER TOOK THIS TREE'S SCRIPT 7 TIMES** (`servedClient.substituted: 7`, `session.a20b3972b285dfe2.js`
  while the edge's document names `session.df439dfc2b21d349.js`): the document, the lease, the relay link and
  loomd are the edge's and this machine's, and only the bundle's bytes are the tree's. That is also the
  deployment gap, stated as two names in one report.
- a picture pasted and Enter: **418 ms → `/s/20261022T202429`**. ONE session. The transcript's first message is
  ONE message of `["text","image"]` (13,456 chars), and the model was sent `["text","image_url"]`, 1 image
  (13,194 chars) — the words and the picture in one turn, with no second message to follow.
- `<session>/run-*/uploads/` afterwards: **empty** — the staged file was consumed by the message that named it.
- the no-picture control: **216 ms**, one session, one text message, no upload (before the fix it was 217 ms:
  no round trip was added).
- **the retry**: a `.txt` (which only the MACHINE can refuse) is pasted and pressed — "not sent yet: … press
  again", one row `20261022T202440`; pressed AGAIN — still that one row; the file removed and pressed a third
  time — the same row, and the words go through the ordinary send. Three presses, ONE session (the deployed
  client made two, with the words delivered twice).

## After unification — `/` is the session document, measured in a real browser (2026-10-22, step 3)

    deno run -A test/browser-test/picker_local.ts \
      --checkout /Users/xxie/Workspace/loom-wt-first-message \
      --rig /tmp/rig-picker --evidence /tmp/rig-picker/evidence

`unified-report.json` is that run; `unified-01-picker-pasted.png` is `/` with the chip in it, and
`unified-02-session-sent.png` is the session that press made.

- `/` loads `session.5a44007e76592279.js` **and the katex file ahead of it** — the same three files `/a/<id>`
  loads, because it is the same document. `home.84a255fca58d8b72.js` is gone with the page it built.
- **IT HAS `#chips`: true.** The paste says `pasted local-first-message.png (10842 bytes)`, the page holds one
  chip drawn from `blob:http://127.0.0.1:…/01f4d62f-…` at its natural 420×300, and **not one request names
  `/upload`** — the same reading the session page has always given, on the page that used to drop the picture.
  The report's `before.reqs` for `/` are two `GET /apis/sessions` and nothing else: the picker no longer asks
  `/a/new/apps` either, which was a 404 on every load.
- The press: one session (`20261022T210537`), one turn.
- `/a/20261022T210537` loads the SAME script and the same paste asks `POST /a/<id>/upload → 200`.

So the two clients' pickers are one page now, and the difference this README opened with — a picker that
cannot attach — no longer exists on either of them. The edge's half still has its own work to do (the tunnel,
the device mount), which is what the `after-report.json` above measures.
