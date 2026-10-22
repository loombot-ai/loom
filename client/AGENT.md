---
name: client
description: Read before changing anything under client/ - loom's browser code, ONE source built TWICE (the LOCAL CLIENT loomd serves, the RELAY CLIENT the relay serves), and the seam between them is where every client bug of 2026-10-14..19 was found. Carries the four facts that have each cost a bug - a switch is a DOCUMENT NAVIGATION, the empty sidebar after one is loomd's boot line, the model control's settings view DIFFERS by home (a page locally, the client's own view on the relay, gated by LOOM_SETTINGS_VIEW), and katex travels as a hashed file the edge serves - and what to run before calling a change here done.
as_of: 2026-10-19
---

# `client/` - what a change here has to know

**The file map is `README.md`, in this directory** - every module, the `.js` extension's argument, the
build commands, the lint pragmas' debt. This file carries the other thing: the SEAM, and the four places
it has already bitten. Read this before you change a page's path, its socket, its boot, or its assets, and
before you report that the RELAY CLIENT does what the LOCAL CLIENT does.

## Two builds of ONE source, and the build decides which

`client/pages/session.js` is the entry for BOTH (`tools/client_build.ts` `ENTRY`), and the only file that
differs is the platform: `tools/client_build.ts` `PLATFORM_SEAM` answers `./platform.js` with
`./platform.relay.js` through an `onResolve` plugin (esbuild's `alias` matches package names, not relative
paths). Nothing in `panel.js` asks which build it got, and that is the design (`docs/client-split.md` §14).

- **the LOCAL CLIENT** - `tools/page_build.ts`, committed to `loomd/page_assets.json`, served by loomd at
  `/`, `/a/<id>`, `/settings` and `/pairing`. It reaches no relay.
- **the RELAY CLIENT** - `tools/client_build.ts`, built into `loom-hq/apps/loom-relay/assets/client/index.html`,
  served by the edge. It reaches the machine through the relay on a client lease.

`platform.relay.js` IS THE ONLY FILE IN THE TREE THAT MAY REACH `relay/` (`tools/page_build.ts:212`), and
`client/platform.js` must reach none of it: the seam is an entry substitution rather than a `define`
because MEASURED 2026-10-14, with the branch cut by a define, the transport and `@noble` still landed in
the local build - **81,503 -> 143,800 bytes**. Both platform files export the same **13** names
(`account`, `assetUrl`, `capabilities`, `doorUrl`, `machineFetch`, `machineName`, `openConversationSocket`,
`renew`, `renewing`, `send`, `sessionAddress`, `startRemote`, `whenCarried`) - counted 2026-10-19; the
"two things plus four" in the older prose is a 2026-10-17 count and it has grown twice since.

## A session switch is a DOCUMENT NAVIGATION, and that is a decision (9aa7960, 2026-10-18)

`7675fbe` gave a session an address and switched IN PLACE - `pushState`, a `loom:session` event,
`conversation.js` `showSession`. `9aa7960` removed it the same day. Verified 2026-10-19: **no `pushState`
and no `loom:session` anywhere under `client/`**; a session row is a real `<a href>` built by
`platform.sessionAddress` (`panel.js:1077`), and `HERE`, the socket's path and the mount are read ONCE,
at module load (`panel.js` bottom, `conversation.js:635`).

So a switch costs a whole document, every time: measured in a real browser, 2026-10-19, **~90 KB
transferred and 262,049 bytes decoded per navigation**, `cache-control: no-cache` with NO ETag and no
`Last-Modified` - which is what card **d344** (queued) is about, not a measurement already met. And an
in-place switch is not a small change to ask for: it needs `HERE` to become page state plus a re-init path
in `conversation.js`, whose per-session setup is top-level code today.

## The empty sidebar after a switch is the seam's oldest difference

Locally, loomd writes the rows into the document as it serves it - `var PANEL_BOOT = [...]`
(`loomd/page_boot.ts` `panelBootLine` from `registry.list()`, called at `loomd/page_assets.ts:309`), and
`panelFirstPaint` draws them before anything is fetched. The relay's document is ONE asset built AHEAD of
time, so it carries no `PANEL_BOOT`: `boot.js` reads `undefined` -> `null`, `panelFirstPaint` returns
without drawing (`panel.js:1421`), and the rows arrive with the first read - measured 2.6 s after a load
and 3.6 s after a switch, with the sidebar's own chrome (`sessions`, `add model`, `new session...`) painted
throughout. Do not read that as "the read is slow": the first read is the first paint on this build.

## The seam's live differences - each one is a bug waiting for its next reader

1. **THE MODEL CONTROL OPENS A SETTINGS VIEW THAT DIFFERS BY HOME - and that is the decision, not a bug.**
   It was ONE anchor to `/settings` for both builds, and on the relay's origin the root belongs to the
   relay: the press navigated the whole browser to a 404 whose body (`this relay routes by device id and
   this URL names none`) REPLACED the client - measured on production 2026-10-19, card c662. Xiaohu's
   decision the same day (那个 model 控件打开客户端自己的设置视图,由这些端点喂):
   - **LOCAL** - a PAGE loomd serves (`/settings`, `/settings/models`, `/settings/devices`), and the door
     is a plain `<a href="/settings">` to it. Unchanged, and still where DEVICES are managed.
   - **RELAY** - the CLIENT'S OWN VIEW: `#settingsview`, carried by the ONE document the edge serves
     (`shared/settings_view.ts`, inserted by `tools/client_build.ts`), opened by the same control as an
     in-page `#settings` fragment. Fed by the routes this client already calls in both builds (GET
     `/apis/provider`, `/apis/provider/default|delete|verify`), which ride the tunnel here. The model
     section's code binds by id and never asks which page it is on, so there is ONE copy of it.
     **`LOOM_SETTINGS_VIEW` is the gate** (a BUILD-TIME constant, like `LOOM_CAPS_DEVICES`): false is the
     local build, where the whole view - markup and code - is absent from the bytes, and true is the relay's.
     **THE RELAY CLIENT CANNOT KICK A PAIRED DEVICE**, and it is impossible rather than permitted: the view
     carries the model section only, `LOOM_CAPS_DEVICES` folds the device code out, and no `/apis/devices`
     call is in its document or its bundle (`tests/client_build_test.ts` pins both).
     **`/settings` ON THE EDGE IS STILL A 404**, deliberately: the URL rule routes by device id, and the
     client no longer needs a page there. `tests/relay_settings_view_test.ts` is the rig; the deployed
     measurement and screenshots are in `relay-client-settings-view` in the library.
2. **KATEX IS NAMED BESIDE THE RELAY'S DOCUMENT AND SERVED BY THE EDGE (ef88, fixed 2026-10-19).** It used
   to be in NEITHER the document nor the bundle: `client/katex.js` is
   `typeof katex === "undefined" ? null : katex`, the local document loads the vendored library as its own
   file (`loomd/web_katex_js.ts`, the artifact's `libs.katex`) and the relay's declared nothing - so every
   formula arrived as its own LaTeX source. The relay build now writes
   `katex.<hash of its bytes>.js` beside the document (`tools/client_build.ts` `remoteLib`) and the edge
   answers that path (`CLIENT_LIB_PATH`); the document stays `no-cache` and the hashed file is
   `immutable`. Both homes' bytes are the SAME bytes, through one hash function.
3. **THE SESSION PAGE IS SERVED AT EVERY ADDRESS, AND IT IS THE ONLY DOCUMENT.** `/` 307s to `/client/`,
   and `/client/`, `/s/<id>` and `/s/<id>/` are the SAME BYTES from the same function - measured against
   production 2026-10-19, after c662's deploy: **267,700 bytes, sha256
   `abdb81c57ca9982383b7708ed46787d5b83723812acedc6397eda247c12ec9ab`**, byte-identical to the committed
   `apps/loom-relay/assets/client/index.html`, and it now CARRIES the settings view as well as the panel.
   There is no picker page on the edge, which is why a session has to start from the composer there.

## A pasted picture is BYTES IN THE BROWSER until the message is sent (2026-10-22, c6a3)

`client/draft.js` is the draft's half of an attachment, and it exists because the other half is in a browser
that no test can stand in for. What a change here has to keep:

- **NOTHING IS UPLOADED AT THE PASTE.** The old composer POSTed to `/a/<session>/upload` the moment a file was
  pasted and kept `{id, kind, name}` — a pointer — so an image nobody sent was a file on the machine that no
  message named, and a refresh restored a chip that could only re-GET a path (Xiaohu's report). The blob goes
  into IndexedDB under a key the page mints, the draft keeps that key beside the words, and the thumbnail is
  `URL.createObjectURL` of the bytes: no request at all.
- **THE SIZE AND TYPE REFUSALS ARE SAID AT THE SEND**, not at the paste, because at the paste there is no server
  to ask (`loomd/uploads.ts` states the same fact from its side). The count cap stays at the paste: it is this
  page's own arithmetic.
- **`sent` DELETES THE BYTES, `refused` KEEPS THEM.** A refusal means the person may press send again, and the
  ids stay on the chips, so pressing it twice does not put the same megabytes up twice.
- **A FIRST MESSAGE _CAN_ CARRY THEM NOW** (2026-10-22, card t20261022-043219-09eb). It could not before:
  `POST /apis/sessions` handed the words to the agent BEFORE it answered, and an upload needs the id that answer
  brings — so a picture pasted on the new-session page could never ride the message it was pasted for. Measured
  through the deployed client: the words went alone, the upload went to `/client/upload` (404 — a picker's own
  mount is not a session's address), the pictures stayed in the browser, and a second press made a SECOND
  session with the same words. The route now takes `hold: true` and does the ROW AND NAME ONLY; the page uploads
  under `platform.sessionAddress(id)`, writes the message down (`holdFirst`, sessionStorage — text and ids,
  never bytes), and the conversation page sends it as the ordinary frame when its socket opens (`sendHeld`). A
  press after a refusal REUSES the row this page made (`loom.creating`), which is why three presses in a row
  make one session. `handOver` survives for one case only: a machine that answers WITHOUT `held` is an older
  loomd that already delivered the text, and there the pictures still go to the composer.
- **MEASURE IT IN A BROWSER, NOT IN THE RIG IN `tests/`**, for the readings that matter:
  `deno run -A test/browser-test/upload_local.ts --checkout <tree> --rig <dir>` runs a loomd of that tree in its
  own workdir and HOME and drives the real page over CDP — the paste, the draft, a refresh, the send and the two
  refusals, with the disk checked for an orphaned upload at each step.

## In flight tonight - cards, not facts (a fact written while it moves is a fact deleted tomorrow)

- **`5925a79` LANDED (merged, 2026-10-19).** The relay client's `HERE === "new"` composer POSTs
  `/apis/sessions` through `authedFetch` and moves to `platform.sessionAddress(id)`
  (`conversation.js` `startSession`), and the box is NOT cleared until the session exists. Every failure -
  a refusal, a 500, a chip that will not upload, a link that is not up - says so under the composer.
- **`ef88`** the mathematics and **`c662`** the model button are both LANDED and verified on production
  (above). **`d344`** hashed assets and the origin out of the bundle is the one left.

## Before you call a change here done

- **`deno task pages:build` after ANY edit under `client/`.** `tests/loomd_page_assets_test.ts` compares
  the committed `loomd/page_assets.json` byte for byte against a fresh build, so an edit that is not
  followed by a build fails the suite. Never hand-edit that JSON, or the relay's document.
- **`deno fmt` the file you touched, whatever its extension.** The pre-commit hook covers `*.ts *.tsx
  *.md *.json` only, so a `.js` here commits clean and the pre-push then refuses the push on
  `deno task check` - minutes, for a formatting nit.
- **`tests/page_script.ts` is the rig**: `SESSION_JS` / `PANEL_JS` are the real bundles built
  `minify: false` (so a rig can call `drawPanel` by name), and `SRC` is the modules concatenated, for a
  test that reads a NAME rather than runs it. A test that reads a name wants `SRC`; one that runs the page
  wants the built script. The served bytes are minified, so grepping a shipped asset for a source
  identifier answers 0 and reads like "not there".
- **A change here is a change in TWO repositories.** The relay's document is generated from this directory
  into `loom-hq/apps/loom-relay/assets/client/index.html`, and that repo's gate compares it. Nothing in
  `loom` deploys it.
- **Verifying the RELAY CLIENT means a real browser on the deployed page**, not a rig: its document, its
  lease and its tunnel are the edge's. The measured state of that page, the ways to reach it, and the
  three bugs that came out of it are in this round's evidence (see below).

## Where the long form is

Facts above are verified against the code at the date on this file. The dated measurements, the rigs and
the evidence are in the personal library, and two of those entries are now mostly carried here:
`the-relay-client-at-relay-loombot-ai` (the deployed page, measured in a browser), and
`the-edge-client-has-no-page-driver` (the session page at every address, and the `/s/<id>` round).
`one-client-source-two-builds` is this seam's design argument. `loom-remote-client-edge` still names
`relay/worker/remote.ts`, `/d/sw.js` and `client/remote.js` - **all three are gone from the tree**
(checked 2026-10-19), and what it says about them is history.
