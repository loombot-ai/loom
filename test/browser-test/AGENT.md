---
name: browser-test
description: "Read before measuring or reporting on loom's app panel through the relay, or before changing this rig — the steps that stand up a loombot of its own on a real pty, bind it to the TEST account against PRODUCTION, connect through relay.loombot.ai, open an app in the panel and then UNBIND it again, proving the machine left the account's own machine list, with the trap each step cost and how to tear all of it down. Also the three browser rigs that need NO relay (the file viewer's, the session MODEL dialog's, and the PER-ROLE gate, which asks whether each role on the page has exactly one value rather than how many values the page has, and whose role 11 holds the page's three CASE layers), what each photographs, and the one thing the model dialog's found that the fake DOM could not. Also what a press outside the page's ONE card does since 2026-11-29 (nothing at all, on four cards, with the POSTs counted over CDP), and why the value box stopped masking what is typed. Also the UNBIND CONFIRM's rig, where the drawer's `Remote access` row - a plain form POST to /apis/account/unbind - is asked first in the page's own card, with the POSTs counted over CDP and a stand-in account service on loopback holding the revocation."
as_of: 2026-10-21
---

# The app panel, through the real relay, in one command

`test/browser-test/run.sh` stands up the whole path — a `loombot` on a real pty, paired, bound to the **test**
account on **production**, dialled into `relay.loombot.ai`, with a session and an app — drives Chrome through
it, and leaves a screenshot of the app panel with the app's own page inside the frame.

    test/browser-test/run.sh --port 7791 --evidence /tmp/rig-evidence

Measured green end to end on 2026-10-21 (`test/browser-test/evidence/report.json` is that run, and
`evidence/app-panel.png` is its picture). It takes about 75 seconds, most of it `deno`'s own module
resolution on a cold cache. Each run also writes `<evidence>/loombot.log` — loombot's own words, with the pairing
code replaced — which is NOT committed (`.gitignore` holds `*.log`) and is the file to read when a run fails.

**Read this before you debug the rig itself.** Twice tonight a claim about this panel was made from a
harness that was wrong, and once a bug in loom was reported that was the harness. Every trap below is
written as "what the wrong reading looks like", because that is the shape it arrives in.

## What is real and what is not

|         |                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| real    | a `loombot` from this checkout, on a pty, in its own workdir and its own `HOME`                                                                                                      |
| real    | the deployed account service (`https://loombot.ai`) and the deployed relay (`relay.loombot.ai`)                                                                                      |
| real    | Chrome 155 over CDP: pairing, the account's approval form, the Connect ticket, the client page, the frame                                                                            |
| real    | the app: `loom/library/building-a-loom-app/app_mcp.ts` registers itself and loombot serves its bytes                                                                                 |
| **not** | **the model.** `rig.ts` `startCannedModel` is an OpenAI-compatible endpoint that answers the first request with one `repl_run` tool call and every request after it with a sentence. |

The model is faked for a reason, and it is not laziness: **an app only exists when an agent starts an MCP
server** (`loombot/registered.ts` — loombot stopped scanning `.loom/apps` on 2026-09-24 and will never find a
directory of its own), so a session has to exist and an agent has to act in it. Without a provider key on the
rig's own `loombot` there is no agent turn, hence no app, hence no frame. The canned endpoint is ~90 lines, it
speaks the protocol `loom/providers/openai.ts` `assembleCompletion` actually reads, and it costs nothing.

If you have a provider key in your environment, pointing the rig at it instead is one field:
`<rig>/home/.loom/config.json`'s `providers.rig` — but then a run costs a real request, and the rig's
"which model" line in `loombot.log` is the only record of what answered.

## Nothing of the person's is touched, and how to check

    # A DIFFERENT WORKDIR (the device identity AND the session list), A DIFFERENT HOME, A DIFFERENT PORT.
    <rig>/work   is loombot's cwd, which IS its scope: <rig>/work/.loom/relay.json is the device key, and
                 <rig>/work/.loom/sessions/ is the session list — the folders ARE the sessions (2026-11-08)
    <rig>/home   is HOME: the device table and the account credential

- `--public-host` — NOT OPTIONAL, and loombot says so on its own boot line: without it every request that
  arrives through the tunnel gets a 403.
- The workdir is the cwd. `loombot/main.ts` takes **no** `--dir`/`--scope`; it says
  `[loombot] workdir <path>` on its first line, and the rig **fails the run** if that path is not its own.
- `HOME` is the other half: a scratch `HOME` also gives a fresh `.loom/devices.json`, so pairing writes a
  browser credential nobody else reads. Only `{providers, default}` is copied into it — **never the `relay`
  section**, which in an old home-level `config.json` is somebody's live device key.
- One device key is one slot on the relay (`relay/`), so a rig whose key collided with the live one would
  take turns evicting it: `relay: peer=… joined` followed by `replaced by a newer connection`, growing
  backoff, and a page that is simply "slow". A fresh workdir is what makes that impossible.

## The five steps, what each proves, and what each cost

### 1. A loombot on a real pty

    cd <rig>/work && HOME=<rig>/home script -q /dev/null deno run -A --config <repo>/deno.json \
      <repo>/loombot/main.ts --port 7791 --public-host 127.0.0.1:7791

- **A PIPE PRINTS NO CODE, BY DESIGN.** `loombot/pair_code.ts`: with no terminal `pairBanner` returns
  `PAIR_CODE_NEEDS_TTY` and **mints nothing at all** (`tests/loombot_pair_code_test.ts` pins it, three ways).
  So `loombot | tee log`, `$(...)` or `> file` gives you a server that answers `/pairing` forever and never
  shows six digits — which reads exactly like "the pairing page is broken".
- **`script -q /dev/null <cmd>` is the pty on this machine** (macOS, BSD `script`: `script [-aeFkpqr] [-t time]
  [file [command ...]]`; note there is no `--help`, so `script --help` answers `illegal option`). Verified:
  `script -q /dev/null /bin/sh -c '[ -t 1 ] && echo IS_TTY'` → `IS_TTY`. Give it `/dev/null` as the file so
  the transcript — which holds the code — is never written down.
- The code is printed **on the request**, not at boot: `GET /pairing` prints the live one, and a repeat
  prints the _same_ six digits (`mint()` replaces, showing does not). The rig reads it from the pty mirror.
- The rig keeps loombot's words with `code ······` in place of the digits. A log file is forever; a pairing
  code is a five-minute way in.

### 2. The test user, against production

The password is **`DEV_LOGIN` in `~/.loom.dev.vars`**, the one dev store, whose label says PRODUCTION +
LOCAL. It is presented to the account's development door, which is POST-only and takes it as a bearer:

    curl -sS -X POST https://loombot.ai/auth/dev -H "authorization: Bearer $DEV_LOGIN" \
      -H 'content-type: application/json' -d '{}'
    → 200 {"user":"u_3bb73a9ed61248cf","identity":"dev:agent-test","entitled":true,…}
    → set-cookie: loom_acct=…

- **`?as=` IS GONE** (`apps/loom-account/src/dev.ts`): one fixed row, `dev:agent-test`, whatever you send.
  The rig refuses to bind if the identity that comes back is not that one — a rig that signed in as the
  owner would be the exact thing this card forbids.
- **THE TWO FILES THAT LOOK LIKE THE ANSWER ARE STALE.** `~/.loom/secrets/account-dev-login.txt` and
  `account-dev-login-local.txt` exist, are 47–48 bytes, and production answers **`401 bad_dev_password`** to
  both (measured 2026-10-21). A 401 there is a fact about the value, never about the door.
- Chrome gets the cookie planted with `Network.setCookie` for `.loombot.ai` before the first request. Same
  test user, same account — the browser session the approval page and the Connect ticket both need.

### 3. Bind — the machine becomes a relay device of that account

The panel's own control is `<form method="post" action="/apis/account/bind"><button>Use from another device</button>`,
with the phone glyph `shared/phone_icon.ts` draws (owner's ruling, 2026-11-09, card `t20261109-232902-a23b`;
from `shared/account_line.ts`. **It is behind the guard**, so it needs a session on _that_ loombot — which is
what step 1's pairing is for. Pressing it:

1. mints `work/.loom/relay.json` (`relaySectionFor` — a fresh workdir has no key, so this mints one),
2. asks the account for a device code, logs `a bind for device <id> is waiting…`,
3. **303s the browser to `https://loombot.ai/device?user_code=NNNNNN`**,
4. the person approves on that page and the machine finishes its half in the background.

- The approval page's form posts to **`/account/device/approve`**. The rig presses it (a real press) when
  the page renders it.
- **NO SCRIPT CAN DO IT FROM INSIDE THAT PAGE**, and that is a measurement: the account's documents carry
  `content-security-policy: default-src 'none'; …` with **no `connect-src`**, so `fetch()` in that page is
  refused by the browser and reports `TypeError: Failed to fetch` — which reads like a dead host or a
  blocked network. A **form POST is a navigation**, so it is allowed; that is why the rig posts the form.
- Success is loombot's own two lines: `account: bound device <id> to u_…` then `relay: renewed`,
  `relay: dialing out`, **`relay: connected`**. `relay: connected` is the one to wait for.

### 4. Connect — otherwise the page loads and says nothing is connected

The account's per-machine Connect is `POST /account/devices/<id>/use` **with the account cookie**, and it
answers `303 Location: https://relay.loombot.ai/?ticket=…`.

- **THE TICKET IS THE LEASE, AND THE LEASE LIVES IN `sessionStorage`** — which is per ORIGIN. So the session
  page is the relay's own **`/server/<id>/session/<id>`** on the same origin, **in the same tab**: `/client/s/<id>` is not a
  path, and a fresh tab has no lease and announces `this link has no session`.
- The evidence that the browser is on the device is loombot's `relay: peer=… joined (N sessions)`. **Its
  absence while a page says `connecting…` localises the fault to the client half** — do not read the page's
  own words as the measurement.

### 5. A session, an app, and the panel

- **CONNECTED IS NOT LISTED, AND LISTED IS NOT OPEN.** The relay client's session list is loombot's registry;
  a session has to exist before the page can show one, and the session page is per session. The rig creates
  it over `POST /apis/sessions {text}` — the same route the picker's composer uses — _before_ Connect.
- An app needs an agent: `startWorker.mcp(name, deno, ["run","-A","--config",<repo>/deno.json,
  loom/library/building-a-loom-app/app_mcp.ts,"--dir",<app>,"--app",rig])`. `app_mcp` registers with
  `reveal: true` and loombot opens the panel for the FIRST registration — but only on a page that was already
  watching that session. A page that arrives afterwards shows the strip and a closed panel, and the row is
  **inside `#appmenu`**, so it has no size until `#appmenubtn` is pressed. A press aimed at a hidden row
  lands at (0,0) and looks like a dead click. That cost two runs.
- **THE FRAME'S `src` IS NOT `/session/<session>/app/<name>/`.** The machine path is, and it is the path that
  must
  be right — `/app/<name>/` is a 404 and paints Chrome's JSON viewer in the frame, which looks like a broken
  app. But on the relay, `client/platform.relay.js` `assetUrl` **fetches the machine's path down the page's
  own tunnel socket** and hands the frame a **`blob:` URL** of the bytes. So `iframe.src` reads
  `blob:https://relay.loombot.ai/<uuid>` while the fetch was `/server/<device>/session/<session>/app/rig/`
  inside the
  tunnel. **A rig that asserts on `src` reports "the frame never loaded" about a frame showing the app
  perfectly** — that is trap #3 on this list and it cost one run.
- What proves the frame instead: the app's own words in `contentDocument` (case-insensitively — the page
  says `RIG APP`), the `window.loomApp.token` loombot spliced into the bytes, and the same path asked of the
  machine over loopback (`/session/<session>/app/rig/` → 200, token present). `report.json` records all three.

## Two more scenarios, both about ONE page: the new-session page

`run.sh` grew one opt-in step and there is one standalone rig beside it. Between them they measure the page
that exists only at the edge, and the page the machine serves in its place:

- **`run.sh --third-tab`** (`third_tab.ts`) — THREE REAL TABS ON ONE MACHINE (card `t20261103-162746-54c1`):
  the relay counts sockets and refuses the third with `4006` and its account-page advice, and the machine must
  never be the one refusing. Each tab gets its own ticket off the account's Connect door (a lease lives in
  sessionStorage, which is that tab's), the recorder wraps each tab's own `WebSocket` so the close CODE the relay
  sent is read off the browser's close event, and after the second tab is closed the third is watched for a NEW
  socket and the same `window.__third.marker` — a marker that survives is a tab that came back WITHOUT a
  reload. The negative it asserts is the card's whole point: no tab ever reads "the device ended this session".
- **`run.sh --first-message`** (`first_message_repro.ts`) — after Connect the tab is ON the edge's picker
  (`/client/`, `HERE === "new"`), and this pastes a picture, presses Enter, and records the press from four
  sides: the page (chips, drafts, the sentence under the composer), the machine (loombot's session index, the
  session's `conversation.jsonl`, `uploads/` on disk), the MODEL (the canned endpoint here records every
  request body, which is the only place "what the agent was given" is a fact), and the machine's own answer to
  two paths asked directly with the browser's cookie. It then presses again (the words go a SECOND time,
  because `HERE` is still `"new"`) and finishes with the control that must not change: a first message with
  no picture, from an empty composer.
- **`picker_local.ts`** (standalone) — the same paste on the MACHINE's picker (`/`) and then on that machine's
  session page (`/a/<id>`). Own port, own workdir, own HOME, a pairing code off a pty, a canned model; nothing
  of production's is touched. **IT MEASURED A DIFFERENCE UNTIL 2026-10-22** — `/` was `loombot/home_page.ts` with
  no `#chips` and no paste handler, and this harness is where that was found — and the two addresses are one
  document now, so the two halves of its report are the same readings of one page (the second is kept because
  "the same paste on a session page" is what makes the first a reading rather than a gap).
- **`settings_page_shots.ts`** (standalone) — THE SETTINGS PAGE, FULL SCREEN, AND THE DRAWER'S ROOT at 390x844: the
  owner's rewrite of 2026-11-24, and the correction he made the next day when the page was a page INSIDE the drawer
  and he called it too cramped (2026-11-25: "Setting怎么全到侧边栏了?这太挤了"). `1-drawer-root` is the drawer (the two
  rows, and no loose sentence between them); `2-settings-model-block`, `3-settings-sensitive-block-empty` and
  `4-settings-sensitive-saved` are the page as THE SCREEN, with the drawer hidden and closed behind it. Into
  `evidence-settings-page/` with `report.json` beside them. It asserts in the PAGE what each picture is a picture
  of: the page fixed to the viewport at its full width and NOT inside `#panel`, the drawer hidden and closed,
  the app's own bar above it with `close` in its action slot, the page's `settings` title, the four blocks in the
  owner's order and NOTHING drawn under a label (a label is a marker, and the air separates), the marked model row
  saying its model WHOLE (no ellipsis, and the full id at 390), the form's own small label, a save that says nothing,
  `delete` at the sensitive row's right where the model block puts it, and the page's TWO gaps measured at every
  seam - the row gap from a label to its own body, the block gap between blocks, both read from the row-gap the
  browser resolved, in all four blocks - and the shapes `#`-only with the value in no text node. **AND THE CARD** (2026-11-27): `9-sheet-add-model`,
  `10-sheet-edit-model`, `11-sheet-add-value` and `12-sheet-delete-value` are the page's ONE modal for every form -
  the title is the action plus its subject, the row holds `cancel` and one action (boxed, and red when
  destructive), the page behind is inert under the scrim, a confirm says in one sentence what is lost - and
  `13-sheet-keyboard-up` sets the visual viewport to 390x430 and asserts the card ends on the screen with its
  controls reachable and the body scrolling instead. **AND WHAT A PRESS OUTSIDE THE CARD DOES** (the owner,
  2026-11-29): `14-backdrop-does-nothing`, `15-backdrop-model-does-nothing` and `16-backdrop-confirm-does-nothing`
  press a point PROVEN to be the scrim (`elementFromPoint`, never a guessed coordinate) on `add a value`, on
  `add a model`, on `edit alpha` and on the `delete sin` CONFIRM, and assert the card is STILL UP with its text in
  it and that NOTHING was posted (counts over `Network.requestWillBeSent`, the unbind rig's reading). A press
  outside the card was a cancel in every mode until this change, so these are the claims that hold the fix: on a
  phone the keyboard covers the lower half of the card, a stray tap on the band of dimmed page around it is the
  easiest thing in the world, and the owner lost a value he was writing on `add a value` that way. `17` presses
  ESCAPE on a card holding a draft and asserts it DOES close it and that the text goes with it - Escape is a
  deliberate key (the desktop convention, and not what a thumb does), so it stays, and the claim says what it costs
  instead of hiding it. **THE VALUE BOX IS A PLAIN FIELD NOW** (same day): `11-sheet-add-value` types into it and
  asserts `type` is `text` and the value reads back - masking defends against a shoulder and it costs a typo in the
  one field where a typo is silent and permanent. It also measures the row's TWO left edges: the title's x and
  `edit`'s x are the same number on a marked row and an unmarked one, and `delete` keeps the row's right edge. The
  two rigs this replaced (`settings_header.ts` and `settings_layout.ts`) photographed the SHEET, which is deleted -
  so they went with it rather than being left to press ids nothing serves.
- **`panel_patch_cost.ts`** (standalone) — the SIDEBAR's cost, at 390x844 with twenty sessions: one row
  patched against the whole list rebuilt, in ms and in nodes. It is here rather than in the suite because a
  gate cannot own Chrome, and it is a rig rather than a test because the number decides something (whether
  patching one row earns its risk). Nothing of production's is touched: own port, own workdir, own HOME, a
  pairing code off a pty. **IT REACHES THE TWO PATHS THE WAY A PERSON DOES AND TIMES THEM WHERE THEY RUN** —
  a click on a row's ⋯ for the rebuild, a real `sessions` frame carrying one row for the patch — because a
  page's script is bundled into one closure, so `drawPanel` is NOT a global in the document (measured:
  `typeof panelRowsSeen === "undefined"`), and a measurement hook inside the client would be code nobody
  reads afterwards. The socket is wrapped before the document loads (`Page.addScriptToEvaluateOnNewDocument`);
  an own `onmessage` on the INSTANCE would not work, because the handler attribute is an accessor backed by
  an internal slot the browser dispatches through and ignores a shadow.
- **`lease_renewal_probe.ts`** (standalone) — **THE RENEWAL'S OWN ANSWER, FORCED** (card
  t20261024-002409-03ed). Xiaohu, on a phone: "after a while the page sent him back to the loom account page and
  he had to press connect again". The page ACTED on the answer to `POST /client/lease`, so this asks it three
  times, each run differing in exactly one thing: the account takes the renewal (200), the request carries no
  session (401), and the phone was kicked (403). **AND SINCE 2026-10-24 (card t20261024-050844-59c9) IT DOES
  NOT LEAVE ON THE 403 AT ALL** - the page stays, says which of the account's four refusals it was in the
  account's own words, and offers the account page as one press - so r3's verdict is that sentence on screen
  and that press, and r1 and r2 are the controls that must not move. It ends `--serve-tree`'s client with `serveClientFromTree`, or
  the run measures the bundle the edge already deployed — **which is the code with the bug in it.**
  **NOTHING IS WAITED FOR.** A lease is minutes long, so the page is put into `due` by hand: the credential's
  `exp` is shortened to thirty seconds and the lease's SIGNATURE has one character flipped, which is the one
  segment whose corruption the relay refuses while the payload still parses. Flipping the payload's FIRST
  segment corrupts the VERSION instead and `LoomClient` refuses to dial at all (the page half-starts and asks
  nobody anything); flipping the signature's LAST base64url character changes no bit of the 64-byte signature
  and the relay accepts it. Both were measured here, so the run ASSERTS the tamper bit before it believes
  anything: a link that comes back `ready` is a run that measured nothing.
  It reads the request and its answer **off the wire** (CDP `requestWillBeSent`/`responseReceived`/`getResponseBody`,
  and `requestWillBeSentExtraInfo` for the `Cookie` header the account's `HttpOnly` session actually rode on),
  because the revoked run's page USED TO NAVIGATE and its own instrument went with it — that is why `status`
  came back `null` on the first three attempts. It no longer navigates, and the wire is still where the answer
  is read, because a verdict that needs the page to survive the answer is the verdict that broke here. And it records the session cookie's attributes from `/auth/dev`'s own
  `set-cookie`: **`Path=/; HttpOnly; SameSite=Lax; Max-Age=15552000; Secure`, with NO `Domain`** — host-only
  for `loombot.ai`, which is where the renewal POST goes, so the cookie is on it (`SameSite` asks for SAME-SITE
  and `relay.loombot.ai` is the same site). The 401 run deletes EVERY cookie of that name by its own domain and
  path first: a planted `.loombot.ai` cookie and a host-only `loombot.ai` one are two cookies, and deleting one
  left the session riding.
  It unbinds the machine on the way out, and with `--keep` left off it removes its own tree and says what it
  was: **53–154 MB**, almost all of it the Chrome profile.
- **`cdp.ts` exposes `on`**, the CDP event stream, which `cdp_events.ts` had grown a second launcher for.
  Nothing uses it yet; it is what a rig needs to ANSWER the browser (`Fetch.requestPaused`) rather than ask it.
- **THE PAGE'S REQUESTS DO NOT ALL RIDE `fetch`.** On the machine `client/platform.js`'s `send` IS `fetch`, so
  wrapping `window.fetch` sees `/apis/sessions` and `/a/<id>/upload`. Through the relay `platform.relay.js`
  `send` is a call on the tunnel's socket, and those frames are ENCRYPTED — wrapping `fetch` there sees
  NOTHING, which reads exactly like "the page asked the machine for nothing". Read that page's evidence off
  the machine instead (its index, its transcripts, its `uploads/`), and ask the machine a path directly to
  find out whether a route exists.

## The settings SHEET is an in-page move, and that costs a rig three runs if you forget it

Measured 2026-11-06 while writing `codex_signin_local.ts` (a rig that only needs the model form, with no relay
and no account): **do not navigate to `/settings`.** Three things, in the order they will waste your time:

1. **`Page.navigate` to `/settings` answers `net::ERR_ABORTED`** and leaves the address where it was. The
   panel navigates itself on first run (nothing configured -> `location.replace("/settings")`), and the two
   navigations cancel each other.
2. **The sheet is opened IN THE PAGE** (`client/panel.js` `settingsOpenNow`, which the door anchor calls). So
   a person on a phone presses `#menu` (the drawer) and then `#provbtn`, and the document never reloads.
   `settings_page_shots.ts` already does exactly this; copy that, not a navigation.
3. **ON A PAGE WHERE THE SHEET IS SHUT, EVERY ELEMENT OF THE FORM EXISTS WITH A 0x0 BOX.** Its state is drawn
   (you can read `#provcodexstate`.textContent and believe it), but a synthesized press at its centre hits
   nothing and the page looks broken. `elementFromPoint` at the element's own centre is the check that tells
   you which of the two you are looking at, and `codex_signin_local.ts` `pressButton` refuses to press unless
   it is the element there.

And a fourth, if a rig ever restarts the daemon: **a session cookie is per-daemon**, and `/pairing` does not
offer its six digits to a browser that HOME already lists as a device. The cheap shape is to make the state a
FILE the running daemon reads (the codex rig deletes a `codex` from the child's PATH instead of restarting),
never a second daemon on the same port.

## Tearing it all down

`run.sh` does this itself, in this order, and every part of it has been needed at least once:

1. **Unbind AS THE DEVICE, and then read the account's own list.** `POST /apis/account/unbind` on the rig's
   loombot — the panel's own button, taking the machine off with its own device session — and then
   `GET https://loombot.ai/devices` with the account cookie, whose `revoked: false` rows are the list a person
   reads. **Step 8 of the report is that measurement**: the account's live ids before the run, loombot's answer,
   and the same ids after. A run whose machine is still on that list **FAILS**, and the row is then revoked at
   the account as a safety net, so production is never left with it.
   - **THE BUG STEP 8 EXISTS FOR** (card `t20261021-185514-a6a4`, fixed 2026-10-21): this rig used to unbind
     and _then always_ revoke by hand at the account, because loombot's Unbind answered **`409 the account has
     no machine of this id any more: 405`** for a machine that was plainly on the list. The 405 was never the
     account's. `revokeSelf` posted to `<account>/apis/servers/<id>/revoke` — loombot's own `/apis` prefix,
     swept onto an external URL by commit `99f7d23` — and no zone route carries `/apis/*` to that service, so
     the **web site** answered it `405` with an **empty body**; the account's own `/devices/<id>/revoke`
     answers `401 no_session` to a bogus token and revokes on a real device session. Seven rig runs left seven
     rows. Two rules out of it: **a machine row is gone only when the LIST says so** (never when a button says
     so), and **an answer whose body is not JSON is not the account's words** — the empty 405 was the tell.

2. **Ctrl-C, not a kill.** The rig writes `^C` to the pty (`loombot` handles SIGINT: it flushes traces and
   cascades its worker tree). A `SIGKILL` leaves the relay socket and every spawned agent behind; if the ^C
   does not take within 15s the rig escalates, and says which it did.
3. **The directories go** — `<rig>/work` and `<rig>/home` hold the lease, the account credential and the
   browser's key. They are removed unless `--keep` or the evidence is inside them.
4. **Chrome is stopped** and the canned model shut down.
5. **The browser's profile goes** (`chrome.removeProfile()`, after Chrome is closed). It is a
   `loom-browser-rig-*` temp dir of its own, NOT inside `<rig>`, so step 3 does not reach it — and until
   2026-10-22 nothing did: **133-146 MB per launch, left for good**. It is deliberately NOT removed on a
   FAILED run or with `--keep`, which keep everything they stood on; both print the path instead.

**AND WHAT A RIG COSTS IS NOW ~119 MB LESS THAN IT DID.** Two measurements, 2026-10-22, both of them a
second copy of something already on disk:

- `<rig>/home` was re-downloading the DENO CACHE, because Deno derives it from HOME: `deno run -A
  loom/main.ts --help` with a scratch HOME took **114,428 KB / 14,567 files / 3,706 ms**, against
  **0 KB / 0 files / 499 ms** with `DENO_DIR` pointed at the real one. `rig.ts` now sets it (`DENO_CACHE`),
  and the npm cache is content-addressed by version, so `~/.loom`, the lease and the device key still stay
  inside the rig's own HOME.
- the Chrome profile above: **2.2 MB** on an idle `about:blank` profile (measured here), and what a real
  page leaves is the 133-146 MB in the card.

If you killed a run by hand, check for what it left:

    ps -Ao pid,command | grep 'loombot/main.ts --port 7791'     # a loombot still on the rig's port
    lsof -nP -iTCP:7791 -sTCP:LISTEN                          # something still holding it
    ls /var/folders/*/*/T/loom-app-rig-* 2>/dev/null           # rig directories
    ls /var/folders/*/*/T/loom-browser-rig-* 2>/dev/null       # browser profiles

A `loombot` left running holds the device slot: the next run's `relay: connected` will be fighting it with
`replaced by a newer connection`. Kill it by pid (it is on its own port and its own workdir — check the
`workdir` line before you do), or `run.sh --port <a different one>`.

## The gates, and what covers these files

    deno fmt --check     reads these files (and formats `app/index.html` too)
    deno lint            reads these files
    deno check test/browser-test/rig.ts test/browser-test/cdp.ts
    deno task check      the full gate; `tools/check_tree.ts` type-checks EVERY `.ts` the tree owns, these
                         two included, so they cannot rot outside a compiled tree

**The rig itself is NOT in the suite and must not be**: it needs the network, Chrome, and the test user's
password, and a gate that depended on those would be red on every other machine (and would write to
production from CI). What the gate covers is that the files compile and are formatted — which is the part
that would otherwise rot silently. `run.sh` is the only thing that runs it.

## The file viewer's and the board's rig: `deno task viewer-rig`

`folder_check.ts` is the OTHER rig in this folder and it is not this one: it stands up a stand-in loombot
(no pty, no relay, no account), serves the viewer's real page bytes and the board's, and drives real Chrome
over the REAL wire — 41 claims, one `check()` per line of its report, each with the actual and the expected
printed when it fails.

    deno task viewer-rig                          # from the tree root; about 45-90 seconds
    deno run -A test/browser-test/folder_check.ts # the same thing, with its own flags in reach

It needs a REAL CHROME (`CHROME=/path/to/chrome` overrides the macOS default) and it needs **no port** — the
stand-in loombot binds `0` and `cdp.ts`'s `freePort()` asks the kernel for Chrome's — so a port somebody
else holds can neither fail it nor mix it with another run. `preflight` refuses to boot when the browser is
missing, and when a headless Chrome an EARLIER run left standing is still there (`deno task orphans --kill`
is that cleanup); it is the shape `worker/profile_states_check.ts` uses in loom-hq, where the reason is
written down: a browser a run did not launch is not that run's browser.

It is NOT in `deno task check` for the same reason `run.sh` is not: a gate that needed Chrome would be red
on a machine that has none. What the gate covers here is that the file compiles and is formatted. It writes
one PNG per state it looks at into `/tmp/loom-folder-check/`.

**AND IT MUST BE RUN WHEN THE PAGE MOVES, because it rots the way a reader notices last**: on 2026-11-09
seven of its 41 claims were red at HEAD and the same seven were red a week back — four of them reading
`#facts`, a row commit `6c2b334` had deliberately removed, one asserting the ".." row `da97e2c` had
removed, one holding a band height the crumb lost in `6c2b334`, and two (7h, 7h2) that were a REAL defect:
the page's own link handler cancelled the save anchor's default action, so Download in the panel saved
nothing (card t20261109-172208-f444). A rig that is red every time reads as noise, so when a claim is stale
the claim is rewritten to say what the page does NOW, with the commit that did it in the comment — never
deleted to raise the count.

## The viewer's EDIT STATE across an app switch: `viewer_edit_survives_a_switch.ts`

Xiaohu, on loom 0.3.4: `我打开file viewer。点击edit，切换其他程序。重新回到浏览器，发现edit状态没了，退回到了read状态。`
Press Edit, switch to another macOS application, come back — and the viewer is in view mode again. This rig
is the reproduction, and it is the one that decides WHICH of three mechanisms did it, because all three end
in the same word on screen:

    deno run -A test/browser-test/viewer_edit_survives_a_switch.ts [--evidence <dir>]

It stands up the same stand-in loombot `folder_check.ts` does (the REAL panel document and the REAL viewer
page bytes, no pty, no relay, no account, port 0), shows an editable markdown file in the panel's frame,
presses Edit with a real mouse press INSIDE the frame (the menu is a `<details>` and the button's own
`onclick` is what `pick()` wraps), and then hides and restores the page five ways at 1280x800 and at
390x844. Two real Chromes, about 80 seconds, one JSON per cell into `test/browser-test/evidence-viewer-edit/`.

**THE NUMBER IS THE FRAME'S DOCUMENT IDENTITY, NOT THE MODE.** `performance.timeOrigin` is fixed at
document creation, and the rig stamps every copy of the app's `index.html` it SERVES with a unique
`window.__docMark` while counting the serves — so "a new document" is a fact (`docMark` moved, `serves`
moved) and "the same document" is a fact too. The panel's side is recorded from the panel: every `src`
assignment and `setAttribute("src")` an iframe made (installed before any document loads), every iframe
element added or removed, and the requests the stand-in server answered. The app's side is read through the
page's own `globalThis.loomViewer.state()`.

WHAT IT MEASURED AT HEAD (both viewports, and the numbers are the report):

| cell                                                 | mode before → after    | new document? | asks |
| ---------------------------------------------------- | ---------------------- | ------------- | ---- |
| `another-tab` (a real second tab, then back)         | **edit → view**        | no            | 1    |
| `visibilitychange-event` (hidden/visible dispatched) | **edit → view**        | no            | 1    |
| `another-tab-typed` (a byte typed first)             | edit → edit, byte kept | no            | 0    |
| `focus-event`                                        | edit → edit            | no            | 0    |
| `lifecycle-frozen`                                   | edit → edit            | no            | 0    |

So the panel was NOT re-pointing or re-creating the frame (`srcsDuring` 0, `framesMade`/`framesGone` 0,
`serves` 1 → 1): the frame's document was the same one, and the reset was the app's own — its
`visibilitychange` handler re-reads once and `draw()` returned to view. The `typed` row is the reason a
typed byte is NOT lost: `dirty` is the gate every re-read passes through, so the page with text in it is
never re-read at all.

**FOUR TRAPS, EACH ONE A LOST RUN.** `Emulation.setPageVisibilityOverride` DOES NOT EXIST in this Chrome
(156 — `-32601, method wasn't found`), so a rig that plans on it measures nothing; `Page.setWebLifecycleState`active`LIFTS THE FREEZE AND LEAVES THE PAGE HIDDEN (measured:`document.visibilityState`still`hidden`,`Page.bringToFront`a no-op because the tab was already the active one), so the frozen cell makes NO claim and
says so — a cell that read "the mode survived" there was a pass about a page that never came back; the ONLY
thing that returns a headless page to`visible`is activating ANOTHER target and then activating this one
(`switchAwayAndBack`), which is what`lock_comes_back.ts` found for the same reason; and every cell starts by
asserting a visible baseline, because a method that leaves the tab hidden makes the NEXT cell's log a single
transition and its reading an echo.

THE CLAIM IT KEEPS TRUE: Edit mode survives a hide and a return, the frame's document is the same one, and a
typed byte is still in the buffer — 32 claims, red before the fix on both `another-tab` cells and on `final`,
green after. `tests/app_viewer_edit_test.ts` carries the same rule in the fake DOM (seconds, no Chrome, in the
suite), and the fix itself is `loom/library/file-viewer/src/app.js` `draw()`: a draw that lands on the file
already on show, in edit mode, keeps the editor. Re-run this rig whenever the viewer's draw path moves.

## The per-role gate, and why a count could not do it: `deno task role-gate`

`role_gate.ts` answers the question `settings_page_shots.ts`'s type census could not: **for each ROLE, is there
exactly ONE value, on the page as it is painted?** The census counts values - at most four font sizes, at most
four line heights - and a count cannot see an element that took the WRONG ONE of the four. It did not: the model
block's note was drawn at 12 and the sensitive block's at 16, the two are the same role (the note under a block
label), and "at most four sizes" was green with both on the page.

    deno task build && deno task role-gate             # from the tree root; about a minute
    deno run -A test/browser-test/role_gate.ts

**THE BUILD IS NOT OPTIONAL, AND FORGETTING IT COSTS A FULL RUN.** What the rig serves is the document loombot
actually ships - `loombot/page_assets.json`, a BUILD ARTIFACT - so a sheet edited and not rebuilt is a rig that
measures the PREVIOUS tree and prints the previous numbers, red or green, and looks entirely normal either way.
Measured 2026-11-28: two runs of 75s each reported `prose 16px` and a rule under every block label after the
sheet had already been changed. The same hazard has a second face: `evidence-role-gate/report.json` is COMMITTED,
so a `git show HEAD:...report.json` can be greener than the tree it sits in - its `at` timestamp and the
`git log` of the sheets beside it are what say whether it still describes anything.

**A ROLE IS A CLASS THE PAGE MARKS ELEMENTS WITH, and that is the 2026-11-28 rewrite** - the gate that passed a
page with prose it never looked at (see the traces block below). Every carrier in `ROLES` is a class the sheet
already draws with, and the one surface-rooted selector says why it is: a claim that names ELEMENTS measures the
hand that wrote the list. On top of the value claims, EVERY SELECTOR IS COUNTED - "N on screen, M in the DOM",
and a selector that matches NOTHING fails by name, while one that matches only hidden elements prints that
rather than passing as if something had been measured.

FOURTEEN ROLES, one line of output each, with the value it found and the ELEMENTS that carried it - so a failure
names the element and not just the number: page title (one size, weight, colour); body text and controls (the
fields' one size, taken by every text-entry control, and NO control on a size that is not one of the four tokens -
the user agent's own font is the defect that half exists for); field label (the label over a field, in the label
voice); block label (one size, one letter-spacing, and NO rule of its own, so nothing is drawn between a label
and its body - its CASE is role 11's); drawer row (every boxed row of the drawer, one size, and it is the block
label's - the drawer's rows are NAVIGATION and this role is where that decision is held); prose (one size, one
colour, every one starts with a capital, AND its one size IS the label's - 14, one step under the rows' content:
the note under a block label AND every prose line of the traces block); state line (what the SERVER says about a
state - a refusal, an answer, the daemon's note - at the meta size, one step UNDER prose, and the two differing
is the claim); switch row (the traces consent: a row a person presses, at the PROSE's size, because its words are
a sentence); mark (every mark on the page: at most ONE character in a reserved 1em cell, in ONE ink - the page's
own, never a user agent's); row second line (one size, one colour); row action (one size and one colour, one
OTHER colour for the destructive verbs - `Stop loom` is one of them - and an ink that differs from the second
line's); alignment (every row's text at ONE x, every leading verb at ONE x, every action's right edge at ONE x);
the dialog (ONE card, ONE title size, cancel-then-action always, the action boxed and its word ONE word, a row
inside the card is the page's ROW, and a mark in a row is one GLYPH in a reserved cell); and the two SPACING
claims:

- **blocks**: no rule under a label, the air between two adjacent blocks is ONE number, and that number is the
  block token's - 2.5 x the step a row spends. Measured 2026-11-28 at 390x844: 30px between every pair of the
  four blocks, against a row's own 12px step, so a boundary is 30 where a row's is 24 (two sides). The gap is
  `--gap-block`, declared beside the scale (`--gap-block:calc(2.5 * var(--gap-row))`, `--gap-row:var(--sp-3)`).
- **drawer gamma**: an ORDERING and not three numbers - two peers one step apart, a group boundary BIGGER than
  that step. Measured: the account group to `Settings` 8px, `Settings` to `SESSIONS` 24px, `SESSIONS` to its
  first session row 8px. The owner's own reading of the inverted drawer was 30 / 18 / 17 - the two things in one
  group furthest apart and the group boundary tightest.

MEASURED ON TEN SURFACES at 390x844: the settings page, the drawer, and EVERY dialog the product has - rename,
the session model pick, add a model, edit a model, add a value, a delete confirm, a device revoke, and the
daemon's own stop - and since 2026-11-28 the settings page and the drawer AGAIN IN DARK, plus a scrolled frame of
two adjacent blocks and a frame of the TRACES block, in each theme (fifteen PNGs).

**AND THE DOCUMENT IS THE DEV ONE, WHICH IS A CLAIM OF ITS OWN**: the rig's server is started CLOSEABLE
(`serveRegistry(..., { close })`), and `page_assets.ts` serves the half of the bundle that draws the daemon's own
control only to a closeable server. A release's document has no `Stop loom` in it at all, so the release page
cannot judge the one press that ends the program. A dark pass files NO readings on purpose: a role's ink is claimed across surfaces at one
theme, and a second theme's readings would be a second colour on the same role. A role's size and colour are
claims about the PRODUCT and are judged across every surface that carries them; ALIGNMENT is judged per surface,
because two surfaces are two columns and an x cannot be shared between them (and because the drawer is still open
BEHIND the picker, which is opened from its row menu).

WHAT IT FOUND ON THE UNMODIFIED TREE, which is the reason it exists: `#modelhint` at 12 where `#piisaid` is 16,
and lower case where the other is a sentence; a row's words at 30.0px on a model row and 12.0px on a value's and
a device's; a value row's `edit` at 12.0px where a model's is at 30.0px; two dialog actions spelled `save name`
and `save model` where every other one is `save`; the picker's candidates drawn as CARDS (a 6px radius, a border
all four sides) inside a card; and the pick marked with the WORD `chosen`, upper-cased, instead of a glyph.

WHAT IT FOUND ON 2026-11-28, on a tree that had been green when it was last run: the drawer's boxed rows at 16
where they had just been made navigation (14) - a carrier list left behind by a commit, which is the shape of
every stale gate; the machine's account row's words at x=21 against `Settings`' at x=46.5, because one row had
given up the drawer's reserved cell and the other two had not (the cell is back, and the words are one column);
prose one step too heavy at the body's 16; a rule under every block label; and 12px between blocks, which is a
row's gap and so separated nothing. The account row's own sentence ("Use loom from your phone.") is why the two
boxes are 34px apart while the group gap is 8: the sentence is inside the account's group and hugs its row at
4px, so the gate measures the group and prints the box-to-box number beside it.

**WHAT IT FOUND ON 2026-11-28 IN THE TRACES BLOCK, WHICH IT HAD CALLED CONSISTENT THE RUN BEFORE.** The owner
photographed the block; the gate said `prose: ONE font-size over 2 element(s)`. Both true. Its prose role named
`#modelhint` and `#piisaid` and measured exactly those two, while the block under them held FOUR more prose lines
at the state line's 12, a `▶` disclosure, and a checkbox the browser drew in its own blue. Run against that tree
with this version, it goes RED — 78 claims, 6 failed: `switch row (.consentrow)` 0 elements, `mark
(.consentpick)` 0, `row action destructive (.blockdel)` 0, and the census naming `label#consentrow "upload traces
from this workdir"`, `summary "per workdir, and what turning it off does not do"`, and `span.piiplace "[[masked
sin]]"` — a hole nobody had named: the client draws a value's masked form as a SIBLING of `.piiname`, so no role
owned the second half of a row's first line. All of it is fixed, and the block is now role 4's and 4b's, with
`Stop loom` in the destructive family and asking in the page's one card.

**AND THE HALF THAT IS NOT A ROLE AT ALL: THE CENSUS.** A carrier list is still written by hand, so the rig also
walks the RENDERED document (`#settingspage` and `#dialog`) and reports every visible line that wears NO role -
`LOOSE`, by element - and every piece inside a line that painted itself in a SECOND ink - `INK`, with both
colours. That is what a `▶` and a lowercase switch label are, and it is why they cannot go quiet again. TWO WAYS
TO READ IT: a `LOOSE` line is a page that grew something nobody classified (fix the page, or give the line a
role); an `INK` line is a piece of a line drawn in ink the page did not choose (a UA link inside a sentence was
the first one it found).

- **the case** (role 11, declared in `shared/type_scale.ts`): the page's THREE layers, one claim per layer and
  every carrier found BY CLASS rather than by id - a block label is UPPER; a row in a THING's place
  (`#panel .rowthing`: `Settings`, `Remote access`) is Capitalised AND never opens with a press verb; a label in
  an ACTION's place (`.rowact`, `#settingspage .blockact`, `#settingspage .btn`, the dialog's two controls, and
  any dialog title whose first word is a press verb) is lower case. **ONE CARRIER WAS DELETED THE DAY IT WAS
  COUNTED** (2026-11-28): the role listed `#settingspage .rowaction`, no element in the tree carries that class,
  and the count above called it what it was - a claim about nothing sitting beside claims that held. `#settingspage
  .btn` stays and prints "0 on screen, 4 in the DOM": it is the Codex sign-in, hidden while the protocol is
  scripted, and a carrier this fixture never opens says so rather than passing. The press-verb list is DECLARED in the rig and not learned from
  the page, because the defect the claim exists for was two verbs no other control said: `Enable remote access` and
  `Disable remote access` were ACTIONS in a THING's place, and both started with a capital, so no case-blind check
  could see them. It has reddened once that way and cleared once: RED on the page before the row was renamed (the
  drawer read `Enable remote access`, first word `enable`), GREEN after it read `Remote access` in both states.

  AND ITS NON-CLAIMS, said out loud: a row's own content (a session's name), an address (a phone's row), a field's
  label (`session name`, `session model`) and a sentence-shaped label (`Use loom from your phone.`, which role 4
  holds to a capital) are none of the three layers and are not judged.

HOW TO READ A FAILURE: the `ROLE` line is the finding - the values on the left of each `|`, the elements that
carried each on the right - and the `FAILED:` line under it is the claim. It EXITS NON-ZERO, so it can be wired
into a lane that refuses. It writes `test/browser-test/evidence-role-gate/report.json` (every reading, every
claim, every selector's count, every scene's GAPS, the census and every dialog's controls) and fifteen PNGs
beside them.

WHAT IT DOES NOT CLAIM, written down so the role list is not read as complete: a row's own CONTENT line (a
model's name, a value's name, a session's name) is a `row text` carrier and is judged for ALIGNMENT only - there
is no one size for a name; the drawer's strip of row actions belongs to the drawer's own grammar; and `revoke all`
is judged as a LIST action and not as a destructive one, because the owner asked for its words muted. AND THE
CENSUS HAS ONE BLIND SPOT, said rather than found later: it walks the settings page and the card, and a line
inside `.dialogcard` that no role names is EXCUSED by the card - which is a BOX (role 8's four corners), not a
line. A dialog's body is the dialog's own grammar; the page the roles are about is covered whole.

Its fixture leaves a `role-gate-home-` temp dir and a short `rlg-` one holding the scripted answers behind;
`deno task orphans --kill` is not for those, they are the OS's temp and go with it.

## The session MODEL dialog's rig: `deno task model-dialog-rig`

`model_dialog_rig.ts` is the third rig here and the one that answers a question the other two cannot: **what
does the session model dialog look like, and does what it paints say what it means?** It stands up a real
`Registry` + `serveRegistry` (the same two `loombot/main.ts` mounts) on port 0 with a scripted provider and
TWO config entries, so a session can be genuinely RUNNING on one model while its stored choice is another -
which is the state the dialog exists to describe and the state that was wrong until `132a83f`. Real sessions
through the real routes, the real page DOCUMENT and BUNDLE loombot serves, real Chrome over CDP.

    deno task model-dialog-rig                       # from the tree root; about 70 seconds
    deno run -A test/browser-test/model_dialog_rig.ts

FOUR CASES - (a) the pick agrees with what runs, (b) it differs, (c) nothing holds the session, (d) the
machine default is the pick - each at 390x844 and 1280x900, in light and in dark: **16 PNGs into
`test/browser-test/evidence-model-dialog/`**, and `report.json` beside them holding every reading and claim.
They are committed, because a picture of a dialog is the only form of that claim a person can check.

WHAT IT ASSERTS IN THE RENDERED DOCUMENT, not in the fake DOM: exactly one candidate is the pick, it carries
the page's ONE GLYPH (a check in the reserved cell, `2026-11-28`), NO other candidate carries one, and it is
the spec the machine holds; a `running` ROW only in case (b), via the class and the dashed hairline - it has no
glyph and no word of its own now - whose NAME is what `SessionSummary.runningModel` reports; the difference line drawn exactly once, in case (b) only, and taking no room when there is none; the
sentence under the title, and that it is one sentence; the dialog's own word count, counted by the test's own
rule (`tests/loombot_panel_test.ts` `dialogWords`) against a number computed from the fixture - so a paragraph
of mechanism returning moves one and not the other; `aria-checked` on the pick alone; the card inside the
viewport; the scheme really switched; the candidate list being the machine's own; and that no two of the 16
PNGs are byte-identical.

**WHAT THE BROWSER SHOWED THAT THE FAKE DOM COULD NOT** (measured 2026-11-09, and it is why this file exists):
the one line that explains a difference was 12px `--dim2` - the same grey as the boilerplate sentence above
the list - so a person found the two marks and read the line LAST, at the bottom of the card, in its quietest
type; the line is the answer the marks leave open, so `shared/web_panel_css.ts` draws it at the body size and
colour now (`--fs-ui`/`--fg`, a candidate name's own weight). The dashed running border does read as a
different thing from the chosen row, and the chosen one is the only one with `aria-checked` - judged from the
pictures rather than from the classes.

**AND THEN THE CARD ITSELF MOVED UNDER IT, WHICH IS THE TRAP THIS RIG PAID FOR** (`2026-11-28`): commit
`68fc187` replaced the picker's own scrim/card with the page's ONE card (`client/panel.js` `dialogBuild`) and
did not update this rig, which still queried `.modeltitle`, `.dialogcover.shut` and `.modelacts
button:last-child` - classes the new card does not have. So `deno task model-dialog-rig` was RED ON MAIN from
that commit until this one, and nothing said so because the rig is not in `deno task check`. Its selectors now
follow the card that exists: `#dialog.hidden`, `.dialogcard`, `.dialogtitle`, `#dialogcancel`. **Re-run it
whenever the card's own markup moves; a rig that reads a class the page no longer writes fails loudly here and
silently nowhere else.**

Traps, each of them a lost run: **`runningModel` exists only while a worker holds the session**, so case (b)
needs a real agent and every wait here is on that fact, never a clock; `setModel` hands the choice down and
the agent takes it at its NEXT turn, which is what makes "runs one, chosen two" a real state rather than a
synthetic one; **the panel is a drawer at 390 and a column at 1280**, so the row's `dots` is pressed only once
it is inside the viewport (a press at a translated coordinate lands on whatever is under it); a MENU ITEM is
pressed with a real mouse event, because `client/panel.js`'s `sheetYields` reads the press POINT and a
synthetic `click()` arrives at 0,0; and the dialog is built once and reads the ROW's stored choice when it
opens, so each case's choice is written to the machine before the page loads. And a gotcha about counting
words: a candidate's name, meta and mark are three SPANS, so `textContent` joins them edge to edge and two
words meeting at a boundary count as one - a rig that counts the parts separately over-counts by one per
boundary (measured: 43 against the page's 38, five boundaries).

Its fixture leaves two temp dirs behind (one `model-dialog-home-`, one short `md-` holding the scripted
answers); `deno task orphans --kill` is not for those, they are the OS's temp and go with it.

## What I had to guess, and what the repo told me

- **Told:** the pty rule, the missing `--public-host`, `/a/<id>/app/<name>/`, the app layer being passed by
  loombot per session, the bind/approve paths, the CSP, the `blob:` URL, the Connect route and its ticket,
  `DEV_PATH`/`APPROVE_PATH`. All of it is in this checkout, one `grep` away.
- **Guessed, and measured rather than assumed:** that a _canned_ provider is enough to get an app registered
  (it is — one `repl_run` tool call is the whole of it); that a pty could be created with `script` on this
  macOS (`a-pty-is-a-real-terminal` in the library corrected an older note that said the opposite);
  that the approval page's own form would render for a planted cookie (it does).
- **The one thing that needed a human, and still does:** nothing on this machine's _stack_ — but note what
  the rig had to fake to get an app: **a provider key**. A run with a real model is one config edit away, and
  without one the app panel cannot be populated at all, by any rig.

## The bind/dial rig: `deno run -A test/browser-test/bind_dials_same_id.ts`

`bind_dials_same_id.ts` (2026-11-11, card t20261110-214539-c416) answers one question a unit test cannot:
**after the presses a person makes, does the panel's own row come back to `online`, and for WHICH id?** It
stands up a REAL `loombot` process (`loombot/main.ts`, spawned on its own port with its own scope), a stand-in
account service on loopback that ECHOES the claim the way `loom-hq`'s does, and a stand-in relay that accepts
the dial, so the row's `online` is the link's own state and not a box's opinion. Real Chrome over CDP at 420,
the drawer opened with `#menu` (below 700 the row lives in it: every box in a `display:none` subtree is 0x0,
so a press there lands at (0,0) and a screenshot is a picture of nothing).

THE STATE IT PLANTS IS THE ONE EVERY MACHINE BOUND BEFORE THE PORT BECAME HALF OF THE IDENTITY IS IN:
`relay.json`'s address and `account.json`'s `deviceId` both name the id this key makes for ANOTHER port. The
panel's account row says `Remote access` with the phone in grey and offers the working row's press (the unbind);
the machine cannot dial at all.

    Remote access (unbind)  ->  the row is the bind press  ->  press it  ->  approve  ->  online

TWO THINGS IT TEACHES, both measured: **the press a bound machine is offered is the UNBIND one**, so a stuck
machine's repair is two presses and not one; and **the row is drawn into the document the server sends**, so a
wait on the live DOM times out on a link that is already up - the rig reloads instead.

Three PNGs into `test/browser-test/evidence-bind-dials/` (`row-before-press`, `row-unbound`, `row-after-press`)
with `report.json` beside them holding every reading, the ten claims and the machine's own stderr. It refuses
if any two pictures are identical, and it refuses `online` unless `GET /apis/server`, the credential, the
address and the path the machine actually dialled all name the same id.

## The press that is a form, and the question in front of it: `deno task unbind-confirm-rig`

`unbind_confirm_shots.ts` is the rig for a conflict the fake DOM cannot see: **the drawer's `Remote access` row
is a plain form POST** (`/apis/account/unbind`), which is exactly right for a load with no script and
was, until 2026-11-28, one press away from turning remote access off with no question - and a phone that was
using the machine dropped in the same second. The press now asks, in the page's ONE card, and this is the look.

    deno task unbind-confirm-rig                     # from the tree root; about 60 seconds
    deno run -A test/browser-test/unbind_confirm_shots.ts

WHAT IS REAL: the page DOCUMENT and BUNDLE loombot serves, a real credential on disk (`writeAccount`), a REAL
relay box this rig sets to `connected` (that is what makes the row the working one, and so the one whose press
is the unbind), and a STAND-IN ACCOUNT SERVICE on loopback - where the unbind's revocation goes - whose log is
what makes "nothing was posted" and "one POST" COUNTS rather than claims. The POSTs themselves are counted over
CDP's `Network.requestWillBeSent`, so a rig that only photographed the card could not pass this.

THE THREE PRESSES, all real mouse presses at 390x844: the row → the card appears and **0 POSTs**; `cancel` →
**0 POSTs** and the row exactly as it was; the card's `disable` → **1 POST** to `/apis/account/unbind`, and the
row the server answers with is the enable press again - `Remote access`, grey, `aria-pressed="false"`, the bind
route - with the credential gone (`readAccount` is null) and the account told once. Since the row's name no
longer changes with its state (2026-11-28), what that rig reads for "the row went back" is `data-state`, the ink
and `aria-pressed`, not a word. It also asserts the half a script-less load keeps - a `type="submit"` inside a
`method="post"` form - off the SERVED bytes, because a rig that disabled the script would be measuring a page
nobody is served; `tests/loombot_account_line_test.ts` holds the same claim on the markup.

**THE ROW IS IN THE DRAWER, so it is opened first (`#menu`)**: below 700 every box in a `display:none` subtree
is 0x0, so a press there lands at (0,0) and a screenshot is a picture of nothing - the trap the bind rig above
already records. FOUR PNGs into `test/browser-test/evidence-unbind-confirm/` with `report.json` beside them:
`0-row-working`, `1-confirm-card` (the one to look at), `2-after-cancel`, `3-row-enabled`.
