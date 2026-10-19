# The relay rewrite, phase by phase

This file is the work log for the rewrite described in
`loom-hq/docs/pairing-account-binding-and-the-client-channel.md`. The document is the DESIGN; this is what
happened when it was carried out. One row per phase: what was done, how it was verified, and what is left.

Started 2026-10-17 from `4eab061` (loom `main`, pushed, 2233 tests green).

## Phases

| Phase | What                                               | State                                                               | Verified by                                                                                                                                                                                                                                            |
| ----- | -------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | the lease covers a NAMED CLASS of paths            | **DONE** (`43c409e`, `89c23e7`, `7f736b3`, merged `8d53340`)        | `dev_check` 31/31, `edge_check` 26/26                                                                                                                                                                                                                  |
| 0     | two small holes                                    | **DONE -- no work needed**                                          | both verified at `4eab061`                                                                                                                                                                                                                             |
| 1b    | the page itself, replacing the served one          | **DONE** -- first cut `a3b7f6d`, and BUILT since the page swap      | verified by me: 11 green on the BUILT bytes; the hand-written asset back -> 12 red; `fast` EXIT=0; no `setInterval` anywhere                                                                                                                           |
| 2     | the actions and events vocabulary                  | **DONE** (`c490cfa`, `7b1ad2a`, `7c76499`, `d7adcca`)               | verified by me: `fast` 496 EXIT=0; build id `c0cbbf447106c35a` in all three artifacts; editing a RENDERED string with no rebuild -> 17 passed / 1 failed                                                                                               |
| 3     | where the client dials from                        | **DONE** -- same origin, ONE admission                              | measured: every socket layer refuses a cross-site Origin before any credential (`dd74f12`)                                                                                                                                                             |
| 4     | retire the service worker                          | **DONE, as the smaller job** (`d0919c5`)                            | verified by me: 15 green; the build's second copy back on disk -> 14 passed / 1 failed; fmt clean                                                                                                                                                      |
| 5     | migrate with both paths alive, and the retirements | **MID-WAY -- the seam is a test** (`tests/relay_migration_test.ts`) | 4 green (2 red with `/panel` out of the class); `POST /provider/key` -> 404, red-first `400 != 404`; the frame shim inline, red-first 7 passed / 2 failed; `edge_check` 27/27 and `phone_check` all passed AFTER the worker changed; `fast` 510 EXIT=0 |

## What counts as done in this file

A phase is DONE when its behaviour is covered by a test that fails without it, and `deno task test:changed` is
green on the phase's own tree. (`fast`, the task these rows once named, was deleted 2026-10-19: it was `check`
with one token swapped and selected two thirds of the suite.) The gate (`deno task check`) runs ONCE, at push, by the owner's ruling --
not after every phase, and not twice.

Every claim in this file is a measurement or a file:line, not a summary of one. Where something was read
rather than run, it says READ.

## Questions the phase raised, and their answers

Recorded because each one was a real gap in the design, found while implementing it -- not a bug.

1. **The socket's path.** No sentence named it. `CLIENT_SOCKET_PATH = "/client/ws"` in `routing.ts`, argued
   there: root-absolute under the client's own name, no device in it (the lease names the machine, and the
   signature makes that name a fact), exact like its two neighbours, and not the app channel's socket.
2. **Where an ordinary action's authority comes from.** `viaRelay` -- loomd admits a relayed client with no
   cookie because the edge already refused every browser with no account-signed lease. It is spent at ONE
   line (`routes.ts:1372`), and the four paths never reach the edge as URLs, so the entitlement is presented
   once, on the handshake. Principle 1 in code.
3. **Where the lease's currency lives.** Not in `/sessions` -- the page holds the entitlement, and 'whether
   it is still believed in' is answered by expiry (local) and revocation (met at the next handshake). No
   lookup, no third field. §1.6 forced this shape, and it is the first time that constraint did.
4. **How the page HEARS the two events.** The vocabulary was named without a word about how a page holding one
   sealed peer session receives it. The page opens loomd's own `/client/ws` THROUGH that session
   (`peer_ws.ts`, one upgrade exchange), so the path is one path at two layers and there is no second dial.
5. **When the load's snapshot happens.** 1.6 says one snapshot on load; a snapshot is two streams down the
   tunnel, so it cannot precede the tunnel. The snapshot therefore belongs to THE LINK COMING UP (the
   session's `ready`), which is one on the load and one on every reconnect - the same rule, hung on the one
   event that can carry it.
6. **The clock, which this page did not have.** The transport is driven by its caller ("one tick per second is
   the contract", `client.ts`), so the built page holds exactly ONE timer and it is a chained `setTimeout`,
   never an interval. What the old rig proved as "no timer is pending" is proved here as "no interval is ever
   armed, and the one timer asks the far end NOTHING" - ten minutes of ticks, not one request.
7. **Two spellings of one origin.** The session dials `location.origin` (`https://...`), which a browser's
   WebSocket constructor converts to `ws`/`wss` itself - so that URL is the page's own address and not a
   second name for it. The nudge channel cannot do that: `peer_ws.ts`'s socket refuses anything but
   `ws:`/`wss:`, so the page converts in `eventsUrl()` and only there.
8. **`/close`.** The route means what it means here -- the machine's loomd goes away -- and it is in the
   inventory because the old page's close button posts it with no body. Recorded at the route so nobody
   re-derives it from a prose summary.

## The page swap (the fifth commit on this branch)

WHAT MOVED. `relay/peer/client_page.ts` is the page's whole program: the DOM half that was the inline script
of `relay/worker/assets/client/index.html`, now RUNNING ON THE TRANSPORT (`LoomClient` - the dial, the lease
on the handshake, the pin, the streams) instead of beside it. `relay/peer/client_shell.ts` is the document:
the markup, the style, and the bundle INLINED, which is the phone's shape (`peer_page.ts` + `shell.ts`).
`relay/peer/build.ts` bundles it as the family's THIRD entry and writes
`relay/worker/assets/client/index.html` - the same path, which now holds BUILT bytes rather than the
hand-written asset that used to be there. `shell.ts` is still the writer of the phone's document, and was
re-run with the rest: THE BUILD ID MOVED (`c0cbbf447106c35a`), and every artifact that carries it moved with
it - `page.js`, `assets/d/sw.js` and its `assets/__loom/sw.js` copy, `assets/index.html`, and the client's
page. `tests/relay_subresources_test.ts` compares all three by BYTE against a fresh build.

WHAT ARRIVED WITH IT, because the swap is where Phase 2's vocabulary lands in the page: THE TWO EVENTS.
loomd's `/client/ws` is opened THROUGH the peer session (`peer_ws.ts`, one upgrade exchange on the tunnel),
so one path is served at two layers, and a page that receives nothing is LATE rather than wrong.

THE RIG IS BUILT BYTES + FAKE DOM + A REAL FAR END now (`tests/relay_client_page_test.ts` and
`tests/fixtures/relay_client_fakes.ts`): the shipped document's own script, a real `deviceSessions()` session
behind `Pipe`, the machine's own door (`loopbackDoor` + `StreamDoor`, stamp included), and a stand-in loomd
answering loomd's own paths with a real `Deno.upgradeWebSocket` for the client's socket. The mock relay and
its fake fetch are gone.

TWO THINGS WERE DELETED RATHER THAN CARRIED, and both for the same reason - the swap removes the class of drift
it relocates:

- THE COMMENT ABOUT THE SOCKET'S PATH BEING PROVISIONAL, with the copy of the string it described. Phase 2
  named the path; the page IMPORTS it now (`routing.ts` `CLIENT_SOCKET_PATH`), and a comment describing a
  provisional string that is no longer provisional is the kind this repository calls worse than none.
- THE GUARD TEST (`tests/relay_client_page_test.ts`, "the page's copies of the relay's own names are the
  relay's own"). It existed because the page could import nothing and held three copies; those are imports
  now, so there is ONE thing rather than two that could disagree - and a guard asserting that two imports
  agree with themselves is noise.

MEASURED, six undo-to-red mutations, each under `deno test --no-check` so a mutation that merely fails to
compile cannot look like a caught assertion (the two test files, 18 tests):

| mutation                                   | result                     |
| ------------------------------------------ | -------------------------- |
| the page polls (the tick takes a snapshot) | 4 red (the no-poll claims) |
| an event draws what it carries             | 1 red (exactly that test)  |
| no snapshot on reconnect                   | 2 red                      |
| the nudge channel is never opened          | 9 red                      |
| the source moves and NOTHING rebuilds it   | 1 red (the byte-compare)   |
| the hand-written page comes back           | 12 red                     |

And one more fact a reader should not have to test: `deno check relay/peer/client_page.ts` was ADDED to the
`check` task (then `check`/`fast`; `fast` was deleted 2026-10-19), because the page's program is now a module that
nothing else imports - until that line,
a type error in it would have shipped. It caught one immediately (`LoomElement.value` was readonly and the
page clears the box), which is why `dom.ts` now widens two properties for the client's page: `value`
writable and `disabled` present.

## Phase 5 — the migration, its state, and the four retirements

**THE PHASE IS 'BOTH PATHS ALIVE', SO THE FIRST THING IT OWES IS WHAT BOTH OF THEM ARE.** They are not two
revisions of one page: they are two page families on the relay's own origin, and this is the state.

|                    | the OLD path                                                                                                                 | the NEW path                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| what a person sees | the edge's three documents (`/`, `/a/<id>`, `/settings`), rendered from the artifact's sketch                                | `relay/worker/assets/client/index.html`: ONE built document, markup + style + bundle inline                     |
| how it is served   | out of the artifact's hashed files under `/__loom/`, by `remote.ts` `clientAnswer`                                           | out of the worker's OWN asset directory, through `env.ASSETS`, by a ROUTE: `/client/` (`index.ts` `clientPage`) |
| its data calls     | the service worker at `SW_PATH`, registered at scope `/` by the page itself, which refuses to start without it (`no-worker`) | its ONE socket, `CLIENT_SOCKET_PATH` = `/client/ws`, same-origin, opened THROUGH its own peer session           |
| what pins it       | `relay/worker/edge_check.ts` and `relay/worker/phone_check.ts`, both still aimed at it on purpose                            | `tests/relay_client_page_test.ts`: the BUILT bytes, a fake DOM, and a REAL `deviceSessions()` far end           |

`tests/relay_migration_test.ts` is that table as four tests, and the fourth is the honest one: **the old
path is NOT removable yet**, and it says what would have to change.

1. **A REAL PERSON'S SESSION THROUGH THE NEW PAGE.** No rig does it: the page rig drives the BUILT bytes
   with a fake DOM against a real far end, and the phone rig drives the OLD page with a real browser against
   a real relay. A fake DOM is not a person. The missing measurement has Phase 4's shape - a browser, the
   edge, a lease and a machine - with the NEW page as the front door, and it needs a deployed relay and a
   paired machine, which is why it is not a `deno task` away.
2. **THE VOCABULARY.** The new client's inventory is four paths and one socket; the page it replaces dials
   far more (the triage below). 'The old path can go' is therefore also a statement about what the new page
   cannot do yet.
3. **NOTHING LEFT NAMING IT.** `client/remote.js` registers `SW_PATH` at scope `/` and refuses to start
   without it, so the page and the worker are ONE retirement - exactly what Phase 4 ruled, now asserted
   rather than remembered (`relay_migration_test.ts`, and the old documents' own scripts are read for
   `no-worker`).

#### AND BOTH RIGS WERE RE-RUN IN THIS SITTING, after the worker's bytes changed

The phase's own rule is that the two rigs aimed at the OLD path keep running - so they were run, not
remembered, and they were run AFTER `sw.ts` changed and the artifacts were rebuilt
(`a485993a129c774c`), because that is the change that could have broken the path they pin:

- `deno run -A relay/worker/edge_check.ts` — **all 27 checks passed** (8 seconds): the edge serves the
  client's documents and their hashed files; the WORKER it serves is this repository's file byte for byte
  (`bytes=7634`) with `service-worker-allowed: /`; the phone's own `PeerClient` + `PeerHttp` handshakes a
  REAL loomd and `/version` + `/sessions` come back through a REAL tunnel; and - the new path's half -
  `the client's OWN socket (a path naming no device) admits the lease and joins the same device`.
- `deno run -A relay/worker/phone_check.ts` — **all checks passed** (18 seconds): a real relay under
  `wrangler dev` serving the committed artifact, the REAL account service signing a lease, a REAL loomd on
  the other end and REAL HEADLESS CHROME at 390x844. The page holds its credential, registers THIS build's
  worker, carriers `/sessions` and `/provider` down the tunnel, survives a reload, renews its lease with the
  account (`900s left`), and the drawer opens over the scrim. The screenshot a person can look at is the
  rig's own `phone.png` in this run's temp directory.

**What that does and does not settle.** It settles that the OLD path still works after this phase's change,
which is what 'both paths alive' has to mean. It does NOT settle the NEW path's real-person evidence: the
browser in this rig loads `/` (the old page). The harness a new-page version needs is now proven to run on
this machine - relay, account, loomd and Chrome - and pointing it at `/client/index.html` is the next
measurement, not a new rig from nothing.

### The four retirements

#### 1. `/theme.css` -> `/dist/theme.css` — NOT LANDED, and the design's three edits are the reason

**The design counts three edits. There are about twenty, in two repositories, and one of them belongs to
another agent.** That is a measurement, not a preference:

- **The href is not the script's to write.** The design's second edit is 'the href that script writes into
  the page it freezes'. It no longer exists: `landing/build.ts` stopped inserting any line into the frozen
  page in `9eb9043`, `withAppleTouchIcon` returns `inserted: ""`, and the audit asserts the dist page is
  the app's bytes byte for byte. The href is the APP's (`loom-hq/apps/loombot-homepage/index.html:176`, and
  the same line in `zh.html`), and that page's content belongs to the homepage agent (`landing/README.md`).
  So the move is not local: it is a two-repo change plus a Pages redeploy, and `build.ts` is fail-closed in
  the meantime - a page naming a root-absolute ref the deploy does not provide throws before anything is
  written.
- **The daemon's route is the app-facing half of the same URL.** `/theme.css` is not only a file in the
  deploy: it is loomd's published way for an app page to look like loomd (`loomd/theme.ts`, and the
  `building-a-loom-app` skill tells app authors to link it). In THIS tree four pages link it
  (`loom/library/{task-board,file-viewer,building-a-loom-app/example,example-ttt}/page/index.html`) and
  eight test files assert it (`app_icon_test.ts:71`, `app_input_size_test.ts:72`,
  `app_reading_size_test.ts:64`, `app_viewer_edit_test.ts:313`, `app_viewer_test.ts:1002/1017/1025`,
  `loomd_compress_test.ts:205`, `loomd_pair_code_test.ts:570`, `hidden_attribute_pages_test.ts:162`,
  `web_test.ts:1492`); in loom-hq the app's page AND its rig (`apps/loombot-homepage/tools/shot.ts:24`,
  which fetches the daemon's `/theme.css`) link it.
- **The fetcher moves with the route**, which the design did get right: `landing/build.ts:80`
  (`THEME_URL_DEFAULT`) is the build-time consumer that makes the daemon route live, so it is one rename
  across two surfaces and not a deletion.

**Recorded, not worked around: the move needs the app's href edit in the same act, and that edit is the
homepage app agent's.** One line in each of two files in `loom-hq` plus its rig, then: this repo's four
pages, the daemon route, `landing/build.ts`'s fetcher and written path, ~8 test files, a regenerated
`landing/PROVENANCE.json` and a redeploy. **The second half of the design's item 1 IS done**: `/favicon.ico`
stays at the root and the rule with its exception is written where the icons are declared
(`landing/build.ts`: a GUESSED path is a protocol endpoint; a LINKED file moves with the page).

#### 2. `POST /provider/key` — DELETED

The ruling, and the tree agreed with it: nothing called it. Before the change the only mentions were
`loomd/routes.ts:1573`'s allow-list, `loomd/provider_api.ts`'s own header, handler, dispatch line, 405 list
and one comment - and `tests/relay_client_page_test.ts:364`, which lists it among the paths the NEW client
must never call.

Deleted: the allow-list clause, the header's route list (six -> five) with the reason written into it, the
handler and its doc comment, the dispatch line, the 405 list, and the two comments that described it as the
one door that takes key material. **The test that fails without it**: `tests/loomd_provider_page_test.ts`,
'the route that named a key variable is GONE, and its siblings are not' - `POST /provider/key` is a 404 and
`GET /provider/key` is a 404 too (NOT the 405 a path the module still knows answers), while `GET
/provider/delete` is still that 405 and `/provider` is still a 200. Measured red-first: the two files back
from `HEAD` -> `400 != 404`, FAILED at the first assertion.

#### 3. `/panel` — it rides with the page, and the class has THREE members today

The design says `/panel` retires with the old path and 'the lease's path class then has ONE shape'. The
SECOND half is true only after BOTH of the old page's dials go, and that is what is now written where the
class is (`relay/worker/routing.ts` `isClientPath`) and asserted in `tests/relay_migration_test.ts`:
`/panel` is the tunnel `client/remote.js` `tunnelUrl` dials, `/a/<id>/ws` is a session's socket
`client/conversation.js` opens, and `/client/ws` is the new page's one socket - the survivor. Two of three
ride with the page; the third is the phase's own path.

#### 4. `relay/worker/assets/__loom/frame.js` — the URL had no answer, so the shim is INLINE

**The measurement first.** `sw.ts`'s `withFrameShim` splices a tag into the FIRST CHUNK of every frame's
HTML document (a live path: `sw.ts:282-292`). It wrote `<script src="/__loom/frame.js">`. For that URL:
`isClientFile` is true (`remote.ts:137`) and `clientAnswer` returns null (`remote.ts:274`) because the edge's
file map holds the ARTIFACT's hashed names only (`remote.ts:115-129`); `isRelayPath` keeps `/__loom/` off the
tunnel (`sw.ts:132`), and `routeOf` finds no device in the path, so the edge answers
`404 this relay routes by device id and this URL names none` (`index.ts:183-187`). A frame's document
therefore carried a script that never ran, and a frame's own WebSocket stayed the browser's - dialled at the
relay's origin, where no device is behind it (the defect `relay_edge_document_test.ts:9` records one layer
up).

**So the answer is not deletion in the worker's name**: the shim's job is real (a worker cannot answer a
WebSocket handshake), and the bytes were being spliced into the document anyway. `FRAME_SHIM` is now the
script ITSELF, inline (`sw.ts`, `FRAME_SHIM_BODY`), the asset file is deleted with it, and both artifacts
were rebuilt (build `a485993a129c774c`). **The tests that fail without it**, in
`tests/relay_subresources_test.ts`: the served bytes name no `src="/__loom/frame.js"`, the shim is an inline
script that reaches for `loomTunnelWebSocket`, the URL is answered by nobody (`clientAnswer` null while
`isClientFile` is true) and the asset is gone. Red-first: the `src=` tag and the asset put back and the
build re-run -> 7 passed / 2 failed.

### The fourteen that ride with the old page: the triage, with the consumer named

The question the owner set is not 'does anything call it' but **who consumes this, and AT WHAT TIME**, and
every answer below is `file:line` in the tree. **Verdict for all of them: they stay, and for one reason -
the page that calls them is the page this phase is keeping alive.**

| the route (from the design's list)                          | who consumes it, at what time                                                                                                                        | verdict     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `GET /a/<id>/apps` (the app strip)                          | `client/conversation.js:245` - the old page's session view, live now; plus the app rigs (`app_register_test.ts`)                                     | STAYS       |
| `POST /a/<id>/stop`, `POST /a/<id>/delete`                  | `client/panel.js:238` - one line builds `/a/<id>/<verb>` for both, from the row menu that is the only way a person stops a turn or deletes a session | STAYS       |
| `POST /a/<id>/model` (the row's model)                      | `client/panel.js:723`                                                                                                                                | STAYS       |
| `POST /provider/default`                                    | `client/panel.js:1987` (the settings dialog/rows)                                                                                                    | STAYS       |
| `POST /provider/delete`                                     | `client/panel.js:2031`, `:2456`                                                                                                                      | STAYS       |
| `POST /provider/verify`                                     | `client/panel.js:2502` and ten tests in `loomd_provider_page_test.ts`                                                                                | STAYS       |
| `POST /provider/key`                                        | nobody - see the retirement above                                                                                                                    | **DELETED** |
| `GET /devices`, `POST /devices/revoke`, `-all`              | `client/panel.js:3002`, `:2939`, `:2967` - the settings page's device list                                                                           | STAYS       |
| `POST /a/<id>/app/<name>/leaving`                           | `client/conversation.js:350` - the courtesy a frame sends as its page goes                                                                           | STAYS       |
| the no-upgrade `GET /a/<id>/ws` probe                       | `client/conversation.js:1069` - how the page asks whether a session's socket exists                                                                  | STAYS       |
| the pairing pair (`/pairing/challenge`, `/pairing/session`) | `client/device.js:100-101`, which the door page (`/pairing`) carries INLINE - the 15-minute cookie's way back                                        | STAYS       |

**AND ONE THING THE DESIGN'S FRAMING MISSES, which is why the triage is worth doing at all.** These routes
are not the REMOTE page's: `client/` is the ONE page loomd serves, and the edge serves the same bytes. Eight
of the fourteen are `client/panel.js`'s, and `panel.js` is the chrome a browser AT the machine loads from
loomd itself - the door §3 C says does not change ('Nothing about it changes in this design'). So 'they die
with the page they serve' holds only if LOOMD'S OWN PAGE goes too, which no phase in this document retires.
Until somebody decides that, the honest sentence is the one above: they outlive the migration.

## The old path is RETIRED (2026-10-17, the commit after `be224da`)

THE MOMENT. `relay/worker/new_page_check.ts` — a real headless Chrome, a real relay under `wrangler dev`, the
REAL account service, a real loomd and a signed client lease — reported **67 checks, 1 FAILED** (the expected
cross-repo one: the account's own lease still carries `clientId`), and the negative control is in the
browser's own words: `controller === null`, `registrations === []`, `register` never called, and 9 seconds on
a settled page with 0 requests, 0 sockets, 0 frames sent. That is the measurement the design carried as
UNMEASURED (Phase 4) and as 'not removable yet' (Phase 5).

WHAT DIED, AND WHY EACH THING WAS DEAD — the design's §E list, plus what its own rule ('delete whatever
still needs it, then delete the worker') made of it. The evidence for every line is a grep of the tree and
the account checkout:

| item                                                                                         | who used it                                                                                                                                                  | verdict                                                                                                                                     |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `SW_PATH`, `SW_ASSET`, `Service-Worker-Allowed`, `EDGE_SCRIPTS`, the served `assets/d/sw.js` | `client/remote.js`'s registration (the RELAY's page) and `relay/peer/main.ts` (the SUPERSEDED shell, whose document no route serves). Nothing that survives. | **DELETED** with the page they were one retirement with                                                                                     |
| `client/remote.js` `hold`, `answerWindows`, `fillPageSlots` (the whole remote half)          | the remote build only; `loomd/page_assets.json` never reached it (measured: 0 occurrences of `chacha                                                         | poly1305                                                                                                                                    |
| `loomd/routes.ts` `/slots` and the `onRelay: viaRelay(...)` wiring it needed                 | `client/remote.js` `fillPageSlots`; the survivors are `pageSlots`/`accountBlock`/`servedPage` (`routes.ts:2273`, `page_assets.ts:295`)                       | **ROUTE DELETED**, the rest stays                                                                                                           |
| . `relay/worker/remote.ts` `UNKNOWN` and its marker replacement                              | `clientDocument`, i.e. the edge's rendering of the artifact                                                                                                  | **DELETED** with `clientAnswer`, the artifact and the file map                                                                              |
| `client/remote.local.js`                                                                     | `tools/page_build.ts:182`, the LOCAL pass, which builds the page loomd serves = a SURVIVOR                                                                   | **STAYS**, and `client/panel.js` now imports it by name (the design listed it as deletable; it was wrong)                                   |
| the fourteen 'ride with the old page' routes                                                 | eight are `client/panel.js`'s, the rest `conversation.js`/`device.js` — loomd's own page, which LIVES                                                        | **STAY** (`/provider/key` was already deleted in Phase 5)                                                                                   |
| the lease's class (`routing.ts` `isClientPath`) with `/panel` and `/a/<id>/ws`               | nothing dials them any more, but the class is an entitlement boundary                                                                                        | **STAYS**: narrowing it is its own change with its own measurement, and `tests/relay_migration_test.ts` now says which member has no dialer |

ALSO GONE, because they existed only for the remote page's build: `relay/worker/remote_assets.json` (1.1 MB),
the remote pass in `tools/page_build.ts`, the esbuild-side crypto seam (`relay/peer/noble.ts` + `noble.js` +
`NOBLE_ALIAS` — measured dead: the local artifact carries none of noble's bytes), and the third rig
`relay/worker/browser_check.ts`, which drove the artifact's documents with the worker registered.

THE RIGS. `edge_check.ts` and `phone_check.ts` were BOTH aimed at the old path and are retired with it;
`browser_check.ts` too. `new_page_check.ts` is the repointed rig — the same four real parts, the new page as
the front door — and it is what this commit was allowed by. What is LOST with them, said rather than implied:
a real browser's drawer/reload/renewal assertions, which the new page's rig does not make yet.

WHAT IS NOT DONE, and is one measurement each: a person GIVING the new page a credential (the account's
`POST /client/lease` door; nothing in this tree writes `loom.client.lease`), and `?ticket=` addressing.

## Where it stands, for the morning

Landed on main and pushed overnight (22 commits, a9101d0..4eab061): the flake work, the repository-wide
format, loom-hq's pre-commit hook, and the V8 flag. The gate ran ONCE, at push:
2233 passed, 0 failed, 6 ignored, 7m34s.

On relay-rewrite, committed and NOT pushed -- five commits:

a3b7f6d the page: one snapshot on load, one on reconnect, no interval anywhere
c490cfa the socket's path named, loomd's route, the vocabulary, the authority written down
7b1ad2a the entitlement is the credential; loomd's session socket; both rigs extended and RUN
7c76499 the transport: one peer session over the client's own path, one action as a stream
the page swap: the page is its sources, built, and it runs on that transport

Verified by me, not taken from an agent's report: the page test is 11 green and 10 of 11 red with the
page deleted; fast EXIT=0 at each step (438, 443, 446, 496); both rigs RUN (32/32, 27/27); the transport's
three tests green against a real deviceSessions() far end; clientLeaseProtocols imported from
admission.ts and CLIENT_SOCKET_PATH from one definition in routing.ts.

DONE since this file was last written: THE PAGE SWAP (above) - the DOM half moved onto the transport, the
third entry in the build, the artifact pinned to the family's build id, and the rig running the built bytes.
Its own numbers: the shipped page 11 green with a real far end; the hand-written page back -> 12 red; the
source edited without a rebuild -> 1 red; fast 496, EXIT=0; fmt/lint clean, and `deno check` on the page's
own module added to the gate.

NOT done, and each is one step:

1. THE `/theme.css` MOVE (item 1 of Phase 5's retirements). It is not a three-edit job: the href is the
   APP's, in another repo, and that is measured in Phase 5's own section above.
2. THE REAL-PERSON MEASUREMENT of the new path (Phase 5's question A) - **MEASURED 2026-10-17**, by a
   fourth rig: see 'The new page's front door' at the end of this file. It is what found the door missing,
   and the door is a route now. The old path still stays: what the rig could not establish (a browser
   being GIVEN a credential, and production's addressing) is recorded in that section too.

Eight design gaps found by implementing, each answered: the socket's path, where an action's authority
comes from, where the lease's currency lives, what /close means, and - from the page swap - how the page
hears the two events, when the load's snapshot happens, which clock the page holds, and the two spellings of
one origin. None was a bug; each was a sentence the design had not written.

## Phase 4's two findings, which are about the DESIGN and not the code

1. **The phase order is unsatisfiable as written.** Phase 4 retires the worker; Phase 5 removes the only
   client that still needs it. So Phase 4's deletion is blocked by Phase 5 -- and the outcome the design
   itself allows is the one taken: 'delete whatever still needs it, then delete the worker'. What still
   needs it is `client/`, which is Phase 5's, so the worker retires WITH that page.
2. **One design sentence is already stale.** It says the served `assets/d/sw.js` 'is a different file
   from the one the build writes'. `build.ts` was writing BOTH copies with the same bytes, so the
   'different file' had already collapsed in the writing direction; what remained was a duplicate, and
   Phase 4 collapsed it the rest of the way. The design should say one file.

## The new page's front door: it was missing, and a route serves it now (2026-10-17)

**THE FINDING, MEASURED IN A REAL BROWSER.** `relay/worker/new_page_check.ts` (a FOURTH rig, untracked at
the time of writing) drives headless Chrome at 390x844 against the committed artifact under `wrangler dev`,
the REAL account service and a REAL loomd. Its own numbers: **67 checks, 1 FAILED, EXIT=1** -- the one FAIL
being the account's client lease refused while the `clientId` transition is unshipped in `loom-hq` (the rig
prints the fallback it uses instead, so nothing about the page's measurement is pretended). **And the door
was missing.** `wrangler.toml` sets `run_worker_first = true`, so the Worker answers EVERY path and the asset
layer is reached only through `env.ASSETS` -- which `index.ts` used for exactly ONE file (the worker script,
`SW_ASSET`). So the built document was on disk, in the asset directory, and nothing served it:
`GET /client/index.html` was the relay's own 404, 'this relay routes by device id and this URL names none'.

**TWO PLACES SAID OTHERWISE, AND BOTH ARE CORRECTED RATHER THAN LEFT READING AS TRUE.**
`tests/relay_migration_test.ts` asserted 'this file is `/client/index.html` at the relay's name and no route
has to be added for it' -- asserted, never measured -- and `relay/peer/build.ts` said the document is 'served
at the relay's root' (three places). Under a configuration where the asset layer answers the PUBLIC path,
`/client/index.html` is a 307 to `/client/`, so even the URL those sentences named was not the one a browser
gets.

**WHAT SERVES IT NOW.** `index.ts` `clientPage` -- the same binding, the same indirection, no new mechanism:
`env.ASSETS.fetch(CLIENT_PAGE_ASSET)`, the answer passed through with `no-cache` -- at the DIRECTORY's URL,
`/client/` (`remote.ts` `CLIENT_PAGE_PATH`), which is the address a browser has for an asset layer's index
file. The route's own comment says why the directory and not the file name, and says the page is PUBLIC: it
is the document a browser fetches BEFORE it holds a lease, and it is the same bytes for every visitor, so no
admission check belongs on it. The file name stays outside the door, on purpose -- a second route would be a
second door to one document, and `new_page_check.ts` 2a measures both spellings.

**MEASURED ON THE TREE'S OWN CONFIGURATION, UNFLIPPED** (`wrangler dev`, `relay/worker/wrangler.toml`
untouched by the measurement): `GET /client/` -> **200** `text/html; charset=utf-8`, `cache-control:
no-cache`, **136590 bytes BYTE-IDENTICAL to `relay/worker/assets/client/index.html`**; `GET
/client/index.html` -> 404; `GET /client/ws` -> 426 (the socket's path, not a document); `GET /nope` -> 404.
So the flip the rig performs is no longer what makes the page reachable: the tree's own configuration serves
it, and the rig's second run still flips that line only because the rig derives its own config itself.

**THE TEST THAT FAILS WITHOUT IT.** `tests/relay_migration_test.ts` now drives the real Worker with a binding
that answers ONE file and asserts THE BYTES THE BUILD WROTE come back at `/client/` -- RED FIRST, and the red
is the finding with bytes: `asked == []` plus 'the route did not read the document the build writes', because
the request had fallen through to `routeOf` and the relay's own 404 (`refused NOT_A_DEVICE_URL` in the test's
own log). It also pins the two decisions a later hand could undo: this path is the directory and nothing else,
and `isClientPath('/client/')` is false -- a document bought by nobody must not be inside what a lease buys.
AFTER the change: `deno run -A relay/worker/new_page_check.ts` -> **67 checks, 1 FAILED**, the same single
FAIL and nothing else.

**AND ONE THING THE RIG STILL SAYS THAT IS NO LONGER TRUE, LEFT ALONE ON PURPOSE.** Its header and its 2a
note ('in the committed configuration the new page is unreachable at its own URL -- no document, no route,
nothing to load') describe the state this commit changes. What 2a ASSERTS is still true and still green --
`/client/index.html` is the relay's own 404, because the door is the directory -- so the rig passes
unmodified; its prose is the rig's to correct, and a rig adjusted to fit the implementation measures nothing.
One intermediate attempt reported **3 FAILED** instead of 1, and it is worth knowing why: a REAL loomd's
tunnel re-dialled mid-measurement (the page ended on 'the relay went away - reconnecting...', and the relay's
own log gained a second `device connected`), so the two NO POLL checks caught a reconnect that is a fact
about the tunnel and not about the door -- this route cannot be reached in that run's configuration at all
(`run_worker_first = false`, so the asset layer answers `/client/`). Repeated immediately: 67 checks, 1 FAILED.

## The real-person measurement of the new path, and what it found

`relay/worker/new_page_check.ts` (new, untracked at the time of writing): real headless Chrome at 390x844
over the committed relay under `wrangler dev`, the real account service, a real loomd. **67 checks.**

What was OBSERVED, not expected:

- With NOTHING in `sessionStorage`: the banner names what is missing, the action is disabled, and **0
  WebSockets are created** -- the page does not dial at all.
- With a credential the account did not sign: the page dials and the relay refuses (two `refused NOT_ENTITLED`
  in the relay's log), while the page still says 'connecting...' -- **a refused handshake tells script
  nothing** (no status, no reason). That is a real property of the platform, and the page's banner can only
  speak to its local half.
- With the credential: ONE socket, 101, the lease offered on the handshake. **No request for `/sessions` or
  `/provider` exists anywhere in the browser's network log** -- the two reads are streams over that one
  socket.
- The one action: loomd's store holds one session, and the DOM row's second cell reads `thinking` -- **a
  field only the list endpoint carries**, so the row came from the snapshot and not from the POST's answer.
- 9 s on a settled page: **0 requests, 0 sockets, 0 frames sent**, while the page's own clock ticked 9 times.
  `setInterval` was never called in any of the four documents.
- **Negative control, in the browser's words: `controller === null`, `getRegistrations()` is `[]`,
  `register` never called.** So the UNMEASURED item of Phase 4 is answered _nothing_, with a witness.

**And the finding: the page had no front door.** `run_worker_first = true` sends every path to the Worker,
and the Worker reaches the asset layer for exactly ONE asset -- so the built document was on disk and
nothing served it. Two places in the tree said otherwise (a test's assertion and three comments), which is
why nobody looked. Fixed in `391437a`: `/client/` is the route, the file name stays a 404 BY DESIGN (an
asset layer canonicalises a directory's index to the directory), and the test now drives the real Worker,
sends no credential, and asserts the bytes equal the build's output.

**The account's own lease is still refused by this tree, and the rig's ONE remaining FAIL is that.** It is
expected while the `clientId` transition is unshipped in the account's repository; the rig says so and falls
back to the tree's own writer with the same key pair rather than pretending.
