---
name: client
description: Read before changing anything under client/ - loom's browser code, ONE source built TWICE (the LOCAL CLIENT loombot serves, the RELAY CLIENT the relay serves), and the seam between them is where every client bug of 2026-10-14..19 was found. Carries the five facts that have each cost a bug - a switch is a DOCUMENT NAVIGATION, the empty sidebar after one is loombot's boot line, the settings page is the DRAWER'S SECOND PAGE on both homes (a sheet until 2026-11-24), katex travels as a hashed file the edge serves, and a relay STATUS is a moment rather than a fact (only a press may navigate) - and what to run before calling a change here done.
as_of: 2026-10-28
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

- **the LOCAL CLIENT** - `tools/page_build.ts`, committed to `loombot/page_assets.json`, served by loombot at
  `/`, `/a/<id>`, `/settings` and `/pairing`. It reaches no relay.
- **the RELAY CLIENT** - `tools/client_build.ts`, built into `loom-hq/apps/loom-relay/assets/client/index.html`,
  served by the edge. It reaches the machine through the relay on a client lease.

`platform.relay.js` IS THE ONLY FILE IN THE TREE THAT MAY REACH `relay/` (`tools/page_build.ts:212`), and
`client/platform.js` must reach none of it: the seam is an entry substitution rather than a `define`
because MEASURED 2026-10-14, with the branch cut by a define, the transport and `@noble` still landed in
the local build - **81,503 -> 143,800 bytes**. Both platform files export the same **21** names
(`account`, `appAddress`, `assetUrl`, `doorUrl`, `linkIsDead`, `linkSaid`, `machineFetch`, `machineName`,
`onLinkUp`, `onSaid`, `openConversationSocket`, `probeLink`, `relinkNow`, `renew`, `renewing`,
`ridingLiveLink`, `send`, `sessionAddress`, `showing`, `startRemote`, `whenCarried`) - counted 2026-11-08 by
grep over both files, and it is the number `tests/client_send_retry_test.ts`'s SEAM list is a sample of. The
"two things plus four" in the older prose is a 2026-10-17 count and it has grown six times since; **the
2026-11-01 count said 18 and was already three short** (`appAddress`, `linkSaid`, `showing`).

**AND THE SAME SURFACE IS NOT THE SAME LOGIC, WHICH IS THE ONE THING THIS SEAM CANNOT DO FOR ITSELF.**
NEITHER PLATFORM FILE MAY IMPORT THE OTHER: the build substitutes `./platform.js`, so that import would
resolve a file to itself, and the stub's no-ops are bytes the relay build must not carry. So a RULE the two
must answer alike has nowhere to live - until it lives once, in **`client/platform.shared.js`** (2026-11-08,
card t20261107-235135-2747). Two rules were being written twice and were moved there: a session id's refusal
(`sessionSegment`) and a conversation socket's address (`socketUrl`). What does NOT move is the two homes'
DIFFERENCES - where a request goes, what renews a session, whether a link can be dead - because a no-op
standing where the other home works is an honest answer, not duplication. `tests/client_platform_shared_test.ts`
holds both halves of that line, and the shared module may import nothing from `relay/` (it is in the LOCAL
build's graph too). **THE SEVENTEENTH WAS `capabilities`, AND IT IS
DELETED** (2026-10-29, census `docs/dev-vs-release-2026-10-29.md` F4): both platform files exported it, no
file in `client/` imported it, and all it carried was the `LOOM_CAPS_ACCOUNT` / `LOOM_CAPS_PAIRING` pair -
one flag whose only reader was that export, one read nowhere at all - so the flags went with it.
`LOOM_CAPS_DEVICES` stays, because `client/panel.js:3678` gates the device list on it. **WHY `onSaid` IS IN
THE SHARED SET**: a refusal must
be drawn on a page that has been working for hours, `whenCarried` is a one-shot spent on the first answer, and
a name only ONE build has is a name the panel cannot import. **WHY `onLinkUp` / `ridingLiveLink` ARE IN THE
SHARED SET** (2026-11-01, card t20261101-013054-4075): `conversation.js` subscribes to "a link came up" and asks
whether the socket it holds is riding that connection, so the rebuild happens on EVERY path that brings a link
up instead of as a step inside the repair path - a step is what the next path forgets, a subscription is not. On
the machine's own page the socket IS the link, so `onLinkUp` never calls back and `ridingLiveLink` answers true:
the two names exist because the page is one file built twice, not because that home has work to do.

**A NAME THE PAGE ASKS THE PLATFORM FOR MUST BE EXPORTED BY BOTH HOMES, AND NOTHING IN THE UNIT SUITE SEES
IT GO MISSING.** Measured while writing cards t20261028-042133-a642 / t20261028-032448-c1de: `probeLink` was
written as a PRIVATE function in `platform.relay.js` while `client/conversation.js` called
`platform.probeLink` - so the relay's page would have thrown at a send's first timeout, in the one moment a
person is waiting for a message. Neither `deno lint` nor the fake-DOM rig can see it (the rig's page runs
against a stub that HAS the name). Two things catch it, and both are cheap: `deno run -A tools/client_build.ts`
warns `Import "x" will always be undefined` for the RELAY build, and `tests/client_send_retry_test.ts` asserts
the names in its own `SEAM` list exist as exports in both files - five of them since 2026-11-01. Run the build
after touching either platform file.

## WE KEEP NO COMPATIBILITY FOR OUR OWN PREVIOUS VERSIONS (2026-11-08, card t20261108-045557-799a)

**THE PAGE, ITS BUNDLE AND THE DAEMON SHIP TOGETHER.** One source is built twice (`tools/client_build.ts`,
`tools/page_build.ts`) from the same commit and deployed in the same push, so there is no older client to fall
back to. A probe for one is a branch nothing can reach, and it does not look like a dead branch - it looks
exactly like a browser being asked a real question.

MEASURED, AND IT COST AN EVENING: `probeLink` asked the link with `alive`, with a fallback
`typeof client.ping === "function"` whose comment said "for a client built before `alive` existed - so a page
and a bundle out of step still behave as they did". Nothing deploys them out of step. The fallback could only
fire when the link was in a state `alive` does not answer, which is what sent the evening into a reconnect loop;
deleted 2026-11-08 in 33a16e1.

THE TWO KINDS ARE THE SAME NINE TOKENS IN SOURCE, and only one of them is a tombstone:

    typeof document.addEventListener === "function"     // the browser differing: fine, and it is the point
    typeof client.ping === "function"                   // our own older client: a branch no request reaches

SO THE RULE, when a capability check is what you are about to write:

- **A CAPABILITY OUR OWN SOURCE DECLARES UNCONDITIONALLY DOES NOT GET PROBED.** `client` is only ever a
  `LoomClient`, whose `stop()`, `status()` and `alive()` are unconditional - so `if (client !== null)
  client.stop();`, and let a TypeError be a bug report rather than a guess. `client/platform.relay.js` keeps the
  five notes where those guards were deleted; do not put them back.
- **A CAPABILITY THAT REALLY CAN BE ABSENT IS PROBED, AND THE ABSENCE IS SHOWN.** A door without a `press` (the
  401's, the four 403s), a `CredentialStore` whose `removeItem?` is optional in the interface, a
  `TunnelWsListener` that is either a function or a `{handleEvent}` object - all live questions, and the gate
  takes them because our own source says the thing can be missing.
- **A CHECK ON A BROWSER API IS NEVER A TOMBSTONE.** `document`, `window`, `navigator`, `visualViewport`, a DOM
  element, `crypto.subtle`: real browsers differ, and telling them apart is the seam's job.

THE GATES, which is why the rule is not just advice:

    deno task probes      FAILS on a tombstone: a `typeof X.y === "function"` probe on our own surface with no
                          evidence the capability can be absent (tools/probe_gate.ts). It prints every probe
                          with the file and line its verdict came from; `--explain` prints all of them.
    deno task coverage    the FULL suite with coverage, and every line it never executed, branch ARMS first,
                          with an arm under a `typeof` guard marked `probe-arm` (tools/coverage.ts). Full report:
                          .loom/coverage/dead-branches.md. It runs BY HAND only - never as the judge, and
                          never on a push: 1,591 arms among 6,561 lines is a report nobody reads.

`deno task probes` IS IN `deno task check`'s chain, so a tombstone cannot be pushed. `deno task coverage` is NOT
the judging run, and that is measured rather than cautious: `deno test --coverage` multiplies a synchronous
loop's cost by 5-6x (2026-11-08: a 64 KiB seal+open at 4.6-10.2 ms plain against 21-29 ms instrumented), and
three of this suite's assertions are wall-clock bounds that the instrumented full run failed at 53-121 ms
against a 50 ms bound while the plain run passed. The judge stays uninstrumented.

The audit that wrote these (2026-11-08) found FIVE tombstones in `client/platform.relay.js`, and the one the
card expected was not among them: three `typeof client.stop`, one `typeof client.status` (the mirrored
`!== "function"` spelling) and one `typeof socket.carriedOn` - all deleted. Six probes stayed, each with its
reason printed on every run.

## A relay status is a MOMENT; only a press may navigate (2026-10-25, card t20261025-022128-934f)

Xiaohu restarted loombot at about 2:25. The account page he was sent to said the machine was OFFLINE; a refresh a
moment later said ONLINE and connectable. The relay knows a machine by the socket it holds, so for those seconds
its answer was "there is no machine here" — and `client/platform.relay.js`'s status callback answered it with
`leave(NO_MACHINE)`, a `location.replace` over a machine that was reconnecting. The page was not wrong about what
it had been told; it was wrong to treat one report as a fact.

- **`leave()` IS REACHABLE ONLY FROM A PERSON'S PRESS.** Its one call site is inside `pressDoor`, the
  `{href, label, press}` a plan carries; `client/panel.js` `drawDoor` binds `press` to the anchor and KEEPS the
  href, so the address is still copyable and still opens in another tab. The four 403s joined this rule on
  2026-10-24 (`99439e3`) and the claim refusal with them. `tests/client_redirect_test.ts` counts the textual
  `leave(` sites (two: the declaration and the press) and presses a door twice to require ONE navigation.
- **A FAILURE'S DOOR IS THE RELAY'S FRONT PAGE, NOT THE ACCOUNT'S** (2026-11-12, the owner: "连不上的时候loombot还是提示
  跳到账户页 … relay主页是不是更合理"). He is right, and the sentence had gone STALE rather than wrong: 0.3.7 took the
  machine list off `/account` (profile, subscription, session backup, sign-out, one link to the servers), so a failure
  that sent a person there landed him where his server cannot be shown, Connected or refreshed. `pressDoor` and
  `repairDoor` now draw `doorAddress(location.origin)` - THE ORIGIN IS DERIVED, never a literal, so a local stack
  sends its own person to its own door - with the words "your servers" on it. `refusalDoor` (the account's four
  403s) still lands on the account page, because those sentences are the account's own and one of them names it.
  **No reason word rides a door any more**: `?why=` was the account's arrival card, the servers list reads no query,
  so the word lives on the SENTENCE (`(why=no-machine)`), which is the part a person pastes back to us.
- **An absent machine is READ AGAIN before it is believed** (`absentStep`): the answer, one fresh dial, and its
  answer, with nothing said, drawn or navigated while it runs. THE NUMBERS CHANGED ON 2026-10-28 (card
  t20261028-195314-6256) and the reason is a measurement, not taste: a read is a DIAL, and a dial that meets no
  device takes 2.0 s to come back (Chrome's own close event, live relay, device frozen), so "two re-reads 2.5 s
  apart" was fifteen seconds of a person's patience. It is one re-read 0.5 s later - ~5 s of wall clock, which is
  what a person may be asked to wait for a sentence. `ABSENT_DEADLINE_MS` still closes a window that no answer
  ever closes.
- **`ready` IS THE ONLY THING THAT GIVES THE WINDOW BACK, AND A HELD SOCKET `hold`S IT.** Both halves are
  measurements of the same mistake. `handshaking` used to give the whole window back, on the argument that the
  relay admits a page's socket only when a device is attached — true, and the admission happens BEFORE loombot's
  hello. But it is ALSO the phase of every dial before its answer: with no device at all the relay accepts, says
  `NO_DEVICE_CLOSE` and closes two seconds later, so every read the window made came back as `handshaking`, gave
  the count away, and started a new window on the close — three closes a second, `#composermsg` empty, no sentence
  at 105 s on the live gate. So `handshaking` now HOLDS the window (no count, no reset, and no read made over a
  socket the relay is holding), `ready` resets it, and an unanswered handshake belongs to `handshakeStep`'s own
  clock, which says the page's own words.
- **A READ IS A DIAL, NOT A STATUS.** The peer stops on `NO_DEVICE_CLOSE` and the page's own ticker repeats the
  same frozen answer once a second; counting statuses counted three reads in two seconds and said the sentence
  before the first re-dial. The count moves in `readAgain`, where a dial actually happens.
- **The one navigation that is not a LEAVE** is `claim`'s `location.replace(location.pathname)` after a ticket is
  spent: it reloads the same page to take a single-use ticket out of the address bar, goes nowhere, and must stay.
- **ONE PREDICATE ANSWERS "IS THERE A LINK?" AND NOTHING ELSE SPELLS IT** (2026-10-28, finding R6 of
  `docs/relay-review-2026-10-28.md`). `upNow(held)` - `held !== null && held !== undefined && held.ready ===
  true` - is the only place in `platform.relay.js` that may read `ready`; `send`, `linkIsDead` and
  `resumeOnVisible` all ask it (five callers until 2026-10-29, when the two that asked it about a dial the
  page had already given up on went with that clock). It used to be four spellings under two
  names (`tunnelUp`, `upNow`, and an inline copy in each of two functions), and `tunnelUp`'s
  `held !== undefined` was a case the other three did not answer. **NO UNIT TEST IN THIS TREE SEES A FIFTH
  SPELLING** - it is behaviourally identical until the day it is not - which is why
  `tests/client_one_rule_test.ts` reads the source instead of running it. Add a caller, ask the predicate.
- **ONE ACT PUTS A LINK BACK, AND ONE COUNTER COUNTS IT** (2026-10-28, finding R5). `redialNow()` is the only
  place that stops a client and dials a new one; `dropRefusedClient()` is the only place that writes
  `client = null`; and `relinks` (on `globalThis.__dial`) is the one number for how many times this page has
  re-dialled. FOUR places used to do it in three spellings, and two had each drifted a different way: `readAgain`
  stopped the client and then re-asked a guard it had just cleared, and the renewal's arm dropped the reference
  **without** stopping the peer, leaving a socket nothing would close. WHAT STAYS SEPARATE IS THE TRIGGER, because
  `absentStep` and `resumeStep` answer genuinely different questions - one is "what did the relay answer", the
  other "what does the link look like now" - and merging THEM would change when a page says something.
- **ONE CLOCK, AND IT IS THE RELAY'S** (2026-10-29, card t20261029-022715-5649). The page had a ten-second
  handshake deadline of its own (`HANDSHAKE_DEADLINE_MS`), a three-dial budget under it and a sentence that ended
  in "reload to try again", and a resume gate that measured the absence (`RESUME_REDIAL_MS`) and did nothing at
  all when it was shorter than ten seconds. BOTH ARE GONE, with `handshakeStep`, `handshakeExpired`,
  `handshakeFireAct`, `boundedRedial`, `redialStep`, `redialRefused` and `redialRunning`. What is left is the
  two jobs `docs/relay-design.md` section 3 gives the page: dial when the socket closes, and look again when it
  becomes visible (`resumeStep(up, dialing)` - two facts, no clock, and `dialing` asked of the CLIENT by
  `dialingNow` so a stale phase cannot be remembered into it). The four facts about WHY a link is not up belong to
  the relay: no device is `NO_DEVICE_CLOSE` (4003), a machine that left is `DEVICE_GONE_CLOSE`, an unanswered join
  is the relay's to report, and a socket of this page's own dying is the browser's close event - so a page that
  hears 4003 says the relay's words ONCE and keeps asking (`ABSENT_RETRY_MS`, 10 000) instead of stopping dead.
  **THE ASKING HAS A BUDGET NOW (2026-10-29, Xiaohu): `ABSENT_GIVE_UP_ASKS` = 10 asks, so about 1 m 48 s from the
  page opening, and then the page STOPS.** The state it stops in is the one thing that must not be a dead end:
  `#status` says `failed to connect` (the owner's own two words, `connecting -> failed to connect`), the relay's
  sentence stays on the glass, and it carries a `retry` BUTTON (`absentAct`'s `retry`, drawn by
  `panel.js` `drawPress` as a `<button>` because it is an act and not an address). One press, one
  `visibilitychange` on a returning tab, and the window starts over (`askAgain`). The three words are
  `statusWord`'s: "" -> `connecting…`, `not connected` while the page is still asking, `failed to connect` once
  it has stopped. The sentence and the button are built in ONE place (`sayAbsent` -> `absentAct`) because a
  failure state with no way out of it is the bug this card's predecessor fixed.
  MEASURED, and it is why the card exists: on the production relay a machine restarted six seconds after a hidden
  tab came back, and forty seconds later the page still read "not connected" and had not dialled once.

Proof: `test/browser-test/relay_redirect.ts` in Chrome against the dev stack — including the reproduction (the
machine's socket killed and restored inside the window says nothing, offers nothing and does not move) and its
control (killed and left dead: the sentence and the press arrive, and the page still has not moved).
**IT MEASURES 5 OF 7 AT COMMIT a84d04a AND ITS ROWS 3 AND 6 ARE THE TWO THAT ARE RED** (measured 2026-10-28,
twice, on that commit and on the branch after it, with the same sentences both times - so the rows are stale, not
the page). Row 3 requires the sentence to be LATE (`early.said === ""`) and its own header says "STAYS ~5s", but
`absentStep`'s window is now ONE re-read 0.5 s later (`ABSENT_REREADS`/`ABSENT_GAP_MS`), so the sentence lands
inside the rig's first sample. Row 6 demands `#composermsg` start with "no machine is connected to the relay",
and `absentSentence` now quotes the RELAY'S OWN close words (`relayWords`/`relaySentence`) - so a
`DEVICE_GONE_CLOSE` correctly reads "the device went away". Both rows want the pre-2026-10-28 behaviour; fix the
rows, not the page.
**Read `~/.loom/library/devstack-builds-the-page-from-the-loom-mapping/` before running that rig from a worktree**:
the stack builds the edge's client through loom-hq's `loom/` mapping, so an unadjusted run measures the MAIN
checkout's client — every row passes, and none of them is about your change.

## A session switch is a DOCUMENT NAVIGATION, and that is a decision (9aa7960, 2026-10-18)

**SUPERSEDED IN PART ON 2026-10-22 (card t20261021-041736-11b3) - READ THIS FIRST.** The in-page switch
came BACK: `conversation.js` `switchTo`, `pushState`, and the exchange reopened rather than the document
fetched, because the navigation measured **1,199-1,397 ms** from the press to the rows on a phone where a
switch is **72-77 ms**. `HERE` is page state again (`panel.js` `setHere`). The paragraphs below are
kept as the record of why the first attempt was reverted and of what a document switch genuinely bought.

**AND A SWITCH ASKS FOR THE SESSION IT ARRIVES AT** (2026-10-24, card t20261024-035214-0959): a press on a
row that says `closed` issues `POST /a/<id>/open` (`panel.js` `panelOpen`) and the row says `opening` until
the machine's own row comes back - because a switch loads no document, the start a document load performs
is not something the press can count on. The route is the same `registry.open()` a load reaches; it is
idempotent, and a press on a RUNNING row issues nothing, because its row must not move (Xiaohu,
2026-09-25).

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

**AND A SWITCH ONLY CLAIMS A DOOR ON THIS ORIGIN, PLUS THE DOORS THAT ARE NAMED** (2026-11-27). The switch's hook
is `closest(".ws, a.open")`, and `.open` is the DRAWER ROW'S SHAPE class - so every row of the sidebar is a
candidate, including one that leaves the page. The phone's account row is such a row
(`shared/account_line.ts` `phoneRow`, `href="/"`): its press was prevented, `sessionAt("/account")` read the path as
a session that is not there, and the drawer landed on `/` - the NEW-SESSION page, which the owner reported as
"pressing it opens a new session page, not the account page". Measured in a real browser on the relay drawer rig
(`test/browser-test/relay_drawer_shots.ts`): the link gained `.current`, the click's `defaultPrevented` was TRUE
(traced to this listener) and `location.href` never changed. **THE ORIGIN TEST IS NOT ENOUGH ANY MORE**: the row's
destination was the ACCOUNT's origin then, and it is now `/` - the servers page on this page's own origin (measured:
`https://relay.loombot.ai/` answers `<title>Your servers - loom</title>`), because that is the origin the installed
home-screen app must not leave. So the row joins `#provbtn` in the NAMED list above `sessionAt`, and the origin test
stays for every door that leaves: a browser is the only thing that can follow one, and a same-origin `.ws` row is
still ours.

## The empty sidebar after a switch is the seam's oldest difference

Locally, loombot writes the rows into the document as it serves it - `var PANEL_BOOT = [...]`
(`loombot/page_boot.ts` `panelBootLine` from `registry.list()`, called at `loombot/page_assets.ts:309`), and
`panelFirstPaint` draws them before anything is fetched. The relay's document is ONE asset built AHEAD of
time, so it carries no `PANEL_BOOT`: `boot.js` reads `undefined` -> `null`, `panelFirstPaint` returns
without drawing (`panel.js:1421`), and the rows arrive with the first read - measured 2.6 s after a load
and 3.6 s after a switch, with the sidebar's own chrome (`sessions`, `add model`, `new session...`) painted
throughout. Do not read that as "the read is slow": the first read is the first paint on this build.

## The seam's live differences - each one is a bug waiting for its next reader

1. **SETTINGS IS ONE PAGE, AND IT IS THE DRAWER'S SECOND PAGE, ON BOTH HOMES** (the owner, 2026-11-24; card
   t20261022-t20261023-024629-d583 made it one SHEET, and the sheet is deleted). It used to DIFFER by home - a page
   loombot served at `/settings` locally and a view on the relay - and that difference was nobody's decision. What
   is there now is `#settingspage`, a TOP-LEVEL view of the app (`shared/web_page_html.ts` puts the slot outside
   `#panel`, last in the body, and `shared/web_panel_css.ts` fixes it to the viewport): pressing
   `Settings ›` opens the page full screen, and the app bar's `close` returns to the session view. There is no
   header of the page's own, no scrim and no card, and
   no close control anywhere. So:
   - **THE MECHANISM is the same on both**: `#settingspage`, inserted into the one document by the build through
     `SETTINGS_PAGE_SLOT` (`shared/settings_view.ts`; `tools/page_build.ts` for loombot, `tools/client_build.ts` for
     the edge), shown by `client/panel.js` (`settingsShow`) when the fragment is `#settings` OR the path is a
     settings address (`settingsWanted`). A press is an in-page move on both homes, and Back, reload, a bookmark
     and cmd-click all keep working.
   - **WHAT STILL DIFFERS IS CAPABILITY, and each is chosen**: `LOOM_CAPS_DEVICES` (the edge's bytes carry no
     device code at all, so a phone cannot kick the phone it is read on) and the platform seam
     (`platform.js` / `platform.relay.js`), which is now also where the app's own address comes from
     (`appAddress` - `/` on the machine, `/client/` under the device on the edge) for the one move that leaves
     a settings ADDRESS.
   - **THE MACHINE'S DOCUMENT SERVES ALL FOUR ADDRESSES** (`/`, `/a/<id>`, and the three settings ones) with
     the same bytes. The page ships HIDDEN on every one of them; what the empty state has instead is the page's
     own model block - a sentence under the block's label, beside the form that fixes it - which is readable
     before the script runs and does not open a page nobody asked for. There is no loose sentence in the drawer
     (the removed `#provhint`), because a line with no label over it reads as debris.
   - **`/settings` ON THE EDGE IS STILL A 404**, deliberately: the URL rule routes by device id, and the
     client needs no page there. `tests/settings_page_test.ts` is the rig, and `test/browser-test/
     settings_page_shots.ts` is the looking.
2. **KATEX IS NAMED BESIDE THE RELAY'S DOCUMENT AND SERVED BY THE EDGE (ef88, fixed 2026-10-19).** It used
   to be in NEITHER the document nor the bundle: `client/katex.js` is
   `typeof katex === "undefined" ? null : katex`, the local document loads the vendored library as its own
   file (`loombot/web_katex_js.ts`, the artifact's `libs.katex`) and the relay's declared nothing - so every
   formula arrived as its own LaTeX source. The relay build now writes
   `katex.<hash of its bytes>.js` beside the document (`tools/client_build.ts` `remoteLib`) and the edge
   answers that path (`CLIENT_LIB_PATH`); the document stays `no-cache` and the hashed file is
   `immutable`. Both homes' bytes are the SAME bytes, through one hash function.
3. **THE SESSION PAGE IS SERVED AT EVERY ADDRESS, AND IT IS THE ONLY DOCUMENT.** `/` 307s to `/client/`,
   and `/client/`, `/s/<id>` and `/s/<id>/` are the SAME BYTES from the same function - measured against
   production 2026-10-19, after c662's deploy: **267,700 bytes, sha256
   `abdb81c57ca9982383b7708ed46787d5b83723812acedc6397eda247c12ec9ab`**, byte-identical to the committed
   `apps/loom-relay/assets/client/index.html`, and it now CARRIES the settings page as well as the panel.
   There is no picker page on the edge, which is why a session has to start from the composer there.
   **THE ADDRESSES IN THAT MEASUREMENT ARE HISTORY (2026-11-16):** the session segment is `/session/` now and the
   bare `/s/<id>` is DELETED rather than aliased (`relay/seam.ts` `SERVER_MOUNT`/`SERVER_SEGMENT`), so what a
   page wears today is `/server/<id>/session/<id>` - the 267,700 bytes and the sha are what those addresses
   answered on the day, not a claim about the ones there now.

## A pasted picture is BYTES IN THE BROWSER until the message is sent (2026-10-22, c6a3)

`client/draft.js` is the draft's half of an attachment, and it exists because the other half is in a browser
that no test can stand in for. What a change here has to keep:

- **NOTHING IS UPLOADED AT THE PASTE.** The old composer POSTed to `/a/<session>/upload` the moment a file was
  pasted and kept `{id, kind, name}` — a pointer — so an image nobody sent was a file on the machine that no
  message named, and a refresh restored a chip that could only re-GET a path (Xiaohu's report). The blob goes
  into IndexedDB under a key the page mints, the draft keeps that key beside the words, and the thumbnail is
  `URL.createObjectURL` of the bytes: no request at all.
- **THE SIZE AND TYPE REFUSALS ARE SAID AT THE SEND**, not at the paste, because at the paste there is no server
  to ask (`loombot/uploads.ts` states the same fact from its side). The count cap stays at the paste: it is this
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
  loombot that already delivered the text, and there the pictures still go to the composer.
- **THE UPLOAD ANSWERED A 401 BY SIGNING THE BROWSER IN AGAIN, AND IT DID NOT** (2026-10-27, card
  `t20261027-042210-28cd`). Every other request this page makes leaves through `panel.js` `authedFetch`,
  whose whole content is "a 401 is a session that has run out: renew and ask once more"; the upload goes out
  through `platform.machineFetch` and so was the ONE request that failed where the rest recovered. Measured
  against a loombot started for it: the same `POST /a/<id>/upload` answers `200` with a JSON chip against a
  live cookie and `401 text/plain` against a stale one, staging nothing — and the composer said "did not get
  a readable answer from the machine (why=upload-answer)" about bytes the machine never looked at. The state
  is ordinary: `SESSION_TTL_MS` is FIFTEEN MINUTES and absolute (`loombot/sessions.ts` `verify` never extends
  it), and the session table is in memory, so every loombot restart puts every open page in it. `uploadFetch`
  is the fix and its two halves are both the rule: renew once and re-ask, and when there is nothing to renew,
  say the machine's own words — the NOT-JSON answer is read as text now (`unreadableAnswer`), so a status and
  the first line of the body are what a person quotes back.
- **MEASURE IT IN A BROWSER, NOT IN THE RIG IN `tests/`**, for the readings that matter:
  `deno run -A test/browser-test/upload_local.ts --checkout <tree> --rig <dir>` runs a loombot of that tree in its
  own workdir and HOME and drives the real page over CDP — the paste, the draft, a refresh, the send and the two
  refusals, with the disk checked for an orphaned upload at each step.

## In flight tonight - cards, not facts (a fact written while it moves is a fact deleted tomorrow)

- **`5925a79` LANDED (merged, 2026-10-19).** The relay client's `HERE === "new"` composer POSTs
  `/apis/sessions` through `authedFetch` and moves to `platform.sessionAddress(id)`
  (`conversation.js` `startSession`), and the box is NOT cleared until the session exists. Every failure -
  a refusal, a 500, a chip that will not upload, a link that is not up - says so under the composer.
- **`ef88`** the mathematics and **`c662`** the model button are both LANDED and verified on production
  (above). **`d344`** hashed assets and the origin out of the bundle is the one left.

## One page, one link: whoever lets a link go closes the announce ledger (2026-10-31, card t20261031-202512-08e8)

`platform.relay.js` announces a link ONCE (`linkUp`, `linkUpStep`), because `announce` is not idempotent and
every listener would re-run on a second `ok`. `linkUp` is written from STATUSES - so it only comes back down
when some status says the link is not up. **An act can outrun the statuses**: a resume redial drops the old
client and dials again inside one call, and a fresh join that arrives within one `TICK_MS` (1000) leaves no
status in between. The next status is then the fresh link's own `ready`, `linkUpStep` says
`{up: true, changed: false}`, and the page NEVER announces the link it just made - the panel keeps its "not
connected" sentence over a working tunnel (the `clear` arm exists for exactly the opposite), and the rig
that waits for the announcement waits forever. MEASURED 2026-10-31: it hung `tests/client_resume_redial_test.ts`
past 60 s, alone, on main - `deno task check` could not finish and the repository was pushed with
`--no-verify` twice.

THE RULE: a page-side one-shot ledger must be closed BY THE ACT THAT CONSUMES IT, not inferred from a status
the act may have outrun. `dropRefusedClient` (`client/platform.relay.js`) is the one place a link is let go,
and it closes `linkUp` there. On the live page the same bug costs a sentence, not a hang: a redial that joins
inside a second - the ordinary case - is never announced.

## Before you call a change here done

- **THE DOCUMENT CANNOT SCROLL; THE TRANSCRIPT IS THE PAGE'S ONLY SCROLL CONTAINER** (2026-10-28, card
  t20261028-043441-1e6c). The shell is a grid — `html` 100dvh with `overflow:hidden`, `body {
  display:grid; grid-template-rows:auto 1fr auto }`, `#log` in row 2 with `min-height:0; overflow-y:auto`,
  `#bar` a STATIC row 3 — because a composer fixed to the layout viewport's bottom moves with every browser
  toolbar transition, and iOS only transitions a toolbar for a DOCUMENT that scrolls. Every reader reading in
  `panel.js` is therefore `#log`'s: `readerY`, `readerViewport`, `readerHeight`, `readerScrollTo` and the
  scroll listener. `tests/web_test.ts` (`the shell is a grid:`) pins the four CSS properties with three
  mutants, and `test/browser-test/composer_jump_rig.ts` measures the real page's bytes in headless Chrome —
  both tables, before and after, are in `test/browser-test/evidence-composer-jump/`. Run it before changing
  the layout, and read the library's `loombot/composer-cannot-move-in-a-grid-shell` for the traps.
- **`deno task build` after ANY edit under `client/`.** `tests/loombot_page_assets_test.ts` compares
  the committed `loombot/page_assets.json` byte for byte against a fresh build, so an edit that is not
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

## `#status` has ONE owner now, and it is a component (2026-12-18)

**Before:** `sayLink` wrote `#status.textContent`, `drawWord` wrote it again on every state frame,
`applyStatusTitle` wrote a `title` attribute, and the card that was supposed to explain the word was a **child** of
the element those assignments kept emptying. **Five deploys on one row**, each fix right and the row still wrong.

**Now:** `client/status_row.js` owns the word, the colour, the dotted hint and the card. `conversation.js` calls
`statusRow.set({ word, cls, detail })` and **never touches `#status` directly** - `tests/client_sentences_test.ts`
asserts `status.textContent =` appears zero times in that file.

**Two facts that cost the most to learn, and both are about the ELEMENT, not the CSS:**

- **The card is a SIBLING of the word, not a child.** `setWord` assigns `textContent`, and a `textContent`
  assignment removes every child node - a card inside was deleted on the first frame after it was drawn.
- **"Ready" is whether the link is UP NOW** (`platform.linkReady()` → `upNow(client)`), not what it last
  announced. A page that was ready, was hidden, and is dialling again still carries the old `ok` in `carried`, and
  that is exactly the `connecting…` with no card the owner reported.

**And the hint is conditional**: `#status:has(+ #statuscard[data-has-detail])` draws the dotted underline, and
`setDetail("")` removes that attribute - a ready page has nothing to explain, so it has neither the hint nor a box.

## `dialogFit` reads `els.cover`, and a wrong name there kills the whole function (2026-12-18)

`dialogFit` had `getComputedStyle(cover)` - a `var` that exists in `dialogBuild`, not in `dialogFit`, where the
element is `els.cover` on every other line. **In any browser with `visualViewport` that line threw before
`card.style.height = …`**, so the card's height was never applied and three CSS fixes in a row changed nothing.
`tests/page_script_names_test.ts` catches exactly this (file, line, undefined name) - run it before blaming the
stylesheet.

**And the card's sizing is `max-height`, not `height`** (PR #21): a short card keeps its natural height, and only a
long one is bounded. A fixed height made a one-sentence confirmation fill the screen.
