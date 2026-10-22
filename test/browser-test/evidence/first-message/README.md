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
