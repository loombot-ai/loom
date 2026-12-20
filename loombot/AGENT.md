---
name: loombot
description: Read before changing anything under loombot/ - the daemon's pages and the 2026-10-15 split that moved their sources into client/ and shared/, the committed page_assets.json, the status row and the panel notices, its doors and page tokens, pairing, accounts and the workdir-scoped credential, the model and provider surface, its argv, and what to run before calling a change here done.
as_of: 2026-10-19
---

# `loombot/` - what a change here has to know

`loombot/main.ts` is the binary and `serve.ts` is everything else: one process, one **scope** (the directory
loombot was started in, realpathed once), one session registry, one relay link - and four faces a person
meets. The panel, the pages that panel and every loom app are served from, the doors a caller is admitted
through, and the account this workdir is bound to. This file is the part that would surprise somebody
already standing here; the file map is the code, and the long form of each fact is the library entry named
at the bottom.

## The page sources left this directory on 2026-10-15, and the built bytes stayed

The single most disorienting fact about this directory: the modules most prose names here are gone, and
what remains is the barrel, the build's own list, the artifact and the gate.

| prose (and older comments) may name it as                       | where it is                                                                                                                           | 2026-10-19   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `loombot/web_page_html.ts`                                      | `shared/web_page_html.ts` - `PAGE` (`String.raw`) and `panelHtml`                                                                     | moved        |
| `loombot/web_panel_css.ts`, `web_shell_css.ts`                  | `shared/` - `PANEL_CSS`, `SHELL_CSS`                                                                                                  | moved        |
| `loombot/theme.ts`                                              | `shared/theme.ts` - `THEME_CSS`, `themeResponse`                                                                                      | moved        |
| `loombot/web_page_js.ts`, `web_panel_js.ts`, `web_parser_js.ts` | `client/conversation.js`, `client/panel.js`, `client/markdown.js`                                                                     | deleted here |
| `loombot/page_assets.json`                                      | still here, **committed** - the page scripts as BYTES                                                                                 | 722 KB       |
| `loombot/web.ts`                                                | still here - the BARREL everything else imports                                                                                       |              |
| `loombot/page_assets.ts`                                        | still here - `ENTRIES` names `client/pages/session.js` (ONE document since 2026-10-23), and the served URLs are hashed from the bytes |              |

- **`loombot/web.ts` is one door with two kinds of thing in it**, and the comment in the file is the whole
  argument. A caller that needs only a TYPE can write `import type { WebItem } from "./web.ts"` and load
  nothing - while joining the page-script graph, which is what `tools/test_changed.ts` reads.
  `tests/loombot_web_barrel_test.ts` holds the line that says when to split it (card 6057).
- **After ANY edit that reaches a page, run `deno task build`** and commit `loombot/page_assets.json`.
  `tests/loombot_page_assets_test.ts` compares the committed bytes against a fresh build; the pre-push gate
  is what usually notices, eleven minutes in. Never hand-edit that JSON. (The relay's own copy of the
  client is a SECOND artifact, built in this repo into the edge's - see `client/AGENT.md`; the old
  `relay/worker/remote_assets.json` is gone with `relay/worker/`.)
- **`loombot/page_script_names.ts` is the gate on a page's client code**, and it survives the split because a
  bundler resolves imports and says nothing about a FREE name. It walks every module the page's entry
  point reaches and reports a name no module declares. A page can also load a module another page does not
  - that is the second thing it checks.
- **What is STILL a template literal, and what that costs**: `PAGE` in `shared/web_page_html.ts` is
  `String.raw` (a backslash reaches the browser verbatim) and it is the page at `/`, at `/a/<id>` and at the
  relay client's `/client/`, and at `/settings` — one document since 2026-10-22, when `loombot/home_page.ts` was
  deleted, and the only one since 2026-10-23, when `loombot/settings_page.ts` went the same way;
  `serve.ts`'s `USAGE` is a literal too. A backtick or a `${` inside any of them - **in a comment as much as in code** - ends the
  string. And `deno check loombot/main.ts` does NOT see them: `page_assets.ts` ships the built bytes, so the
  sources are outside the daemon's module graph. `deno fmt <file>` fails loudly, a test does too; the type
  checker does not. A check OVER one of these reads the served string and never a rendered grep line - the
  repl's own transport eats an escape level, so read the bytes back programmatically.

## The documents: one funnel, two boot lines, one slot per request fact

- **`servedPage` (`page_assets.ts`) is the ONE funnel for every document a browser can get** - `/`,
  `/a/<id>` and the three settings addresses, which are the SAME document since 2026-10-23 - so a page added
  later cannot forget the dev-only cut or the minified script. It takes no kind: there is one.
  `compress.ts` decides gzip by the request's `accept-encoding` and the answer's own bytes.
- **The server writes the first paint INTO the document as a classic script**: `var PANEL_BOOT = [...]`
  and `var PROVIDER_BOOT = {...}` (`page_boot.ts`), and the page draws from them before any fetch. The
  ordering is observable on `/a/<id>` and NOT on `/`, where the read's answer beats a WebDriver round trip.
- **A request fact cannot live in the built markup - only a SLOT can.** `tools/page_build.ts` renders each
  page ONCE, and `servedPage` substitutes `WORKDIR_SLOT` and `ACCOUNT_SLOT`. The rejected alternative,
  both states in the markup plus a boot line to choose, states something untrue until the script runs.
- **`onRelay` is what makes a reader a PHONE**: `servedPage` passes `viaRelay(req, relay.tunnelMark)`,
  which reaches `accountBlock` (`shared/account_line.ts`). The SENTENCE is the same in both branches; only
  the Bind/Unbind form differs, and only a local reader gets it. Read `/` and `GET /apis/server` - the
  phone's path is the document route, over the tunnel, and the words are `bound to loom: <account> ·
  remote access is on|off` (`account_line.ts`).
- **The app panel is a frame, and the composer lives in `client/panel.js`** because `/` inlines the panel
  and NOT the conversation's script. The rule that keeps it safe: nothing in `panel.js` may read a name
  `conversation.js` declares. `page_script_names.ts` is what enforces the direction now.

## The status row, the agent card, and what a panel notice may say

- The row above the composer is `#status` · `#agents[hidden]` · `#ctx`, and an EMPTY row collapses itself
  with one `:has()` rule in `shared/web_shell_css.ts` - three `:empty` clauses that have to agree with the
  parts that actually exist. `#refusals` was a fourth part and is NOT one now; `tests/web_test.ts` asserts
  its absence, so **a half-removal is visible** rather than leaving a selector that matches nothing.
- **A part of the row is FOUR places, not one**: the markup (`shared/web_page_html.ts`), the sheet
  (`shared/web_shell_css.ts`), the script (`client/conversation.js`), and the fake DOM
  (`tests/fixtures/loombot_page.ts`). Add `routes.ts`'s `pushFrame` field to that count when the part is
  carried from the server, and the two files that pin the row (`tests/web_test.ts` markup and order,
  `tests/web_status_test.ts` behaviour).
- **`tests/web_test.ts` counts `syncBarSpace();` call sites over the WHOLE inlined script** (both modules),
  so a grep of one source file gives a smaller number than the assertion expects. Do not "fix" it from the
  grep.
- **The agent card is `drawAgents` (`client/conversation.js`), and only the PAGE ever duplicated the
  state.** An ended agent is the CSS class `ended` (`shared/web_shell_css.ts`) on the name AND the status
  cell, and the `ended (stopped)` pair the page used to draw is gone - the file's own comment records why.
  The CLI draws the bare `WorkerStatus` (`loom/cli/commands.ts` `walk()`, `loom/cli/status.ts`
  `formatStatus`), so a wording change here is ONE renderer, not two.
- **Every space in these sheets is a step of a scale**: `--sp-1..5` and four primitives (`.fieldrow`,
  `.fieldcol`, `.actrow`, `.btn`) are declared in `shared/web_shell_css.ts`, and `tests/web_test.ts`
  ("every space in the page sheets is a step of the scale, or says why it is not") holds a SMALL allowlist
  with `sp-keep` as the escape. Numbers that must agree (a fill's negative margin against its parent's
  padding) are DERIVED with `calc()` rather than written out twice. The same guard counts the type tiers.
- **A notice states WHAT CHANGED, in one line**, plus at most one short sentence about the way back; a
  WARNING belongs BEFORE the act. The archive path and the pruned run folders are `deleteWarning`'s
  business and repeating any of it afterwards is the defect the rule exists for. `panelMsg` writes the one
  line; `provNote` writes the model and device sections; a notice that must OUTLIVE a navigation travels in
  `?panelmsg=` and is read from `#panelmsg`, never from `location.href`.
- Notices are pinned by EQUALITY (`assertEquals`), and the archive is asserted ON DISK
  (`archivedBeside`, `tests/loombot_panel_test.ts`) - not through the notice.

## Doors, tokens and sockets - the paths are `/apis/...` now

- **`/apis/version`, `/apis/server`, `/apis/sessions`, `/apis/devices*`, `/apis/provider*`,
  `/apis/account/bind|unbind`, `/apis/close`.** `GET /slots` and `/markdown/parse.js` were deleted (with
  the page that asked for the first, and when the parser was bundled into the page for the second), and
  `/connect` and `/login` are not aliases of `/pairing` - they are gone.
- **The name check is computed once per request and spent at ONE `if`** (`originAndHostRefusal`, spent in
  `routes.ts`). Everything BELOW it is guarded, including the app-socket branches and
  `/a/<id>/ws`; the routes deliberately ABOVE it are the pairing page and its three exchanges,
  `/apis/version`, `/apis/server`, `/theme.css` and `/favicon.ico`. `serve.ts` declares the relay's own
  host out of `relay.url` into `publicHosts`, which is what lets a phone's requests through the relay be
  admitted while a cross-site `Origin` is refused with 403 before any credential is compared.
- **An app PAGE has no socket, and the token that admitted one is deleted** (card `t20261024-022904-fb60`).
  A page's data is `POST /a/<id>/app/<name>/__event`, admitted by the same session cookie as every other
  request from a browser, answered by the frame the page draws; `routes.ts` `appPageSnippet` no longer
  splices a credential into the page it serves, and `registered.ts` mints one credential — the PLAYER's,
  presented as `?player`, which is still a handshake with no cookie that must not be admitted on one.
  `loombot/admissions.ts` is the tally, and `explain()` is its sentence; `page-token` is gone from it.
- **loombot HOLDS AN APP'S PAGE BYTES** - the files travel INSIDE the registration, and loombot never reads
  the app's own files. So editing an app's page needs a RE-registration (the app process re-publishes),
  never a loombot restart, and curling the app's URL without the session cookie returns a 401 stub that
  greps exactly like a failed fix.
- **AN APP PAGE HAS NO CHANNEL AND NOTHING TO REDIAL** (card `t20261024-022904-fb60`): `appPageSnippet`
  used to rewrite `window.WebSocket` before any app script ran, so an app published before the fix got one
  anyway — that rewrite is DELETED with the page's socket. What it splices now is the panel dismiss and the
  `loom/app-changed` document event, and it splices them into the bytes loombot serves, so an app published
  long before either gets them too. Do not also do it in an app.
- **`/theme.css` is loombot's published palette for pages it does not render** (`themeResponse`,
  `shared/theme.ts`, `no-store`) - and ONE URL IS SERVED BY TWO SERVERS: the landing deploy serves its own
  copy, and the links live in the app pages of this repo and of `loom-hq`. Moving it is ~20 files and a
  redeploy, not the three edits the design counted. `/favicon.ico` stays at the root - loombot answers its
  own with a 204.
- **A long-running loombot serves a MIX of two versions**: it loads its modules once at start and serves
  asset URLs hashed from the bytes on disk NOW. One-off "Importing a module script failed" that goes away
  after a switch is this, not a regression - the fix is a restart, at a moment when nothing long is in
  flight.
- **Registrations and both app credentials are memory-only** (`registered.ts` has no filesystem write),
  and a fresh loombot adopts every session closed - which is why a restart is not recoverable by any retry
  and "reload when loom is back" is the honest sentence.
- **A registration is dropped by TWO doors, and the socket is the one loombot can see for itself** (card
  `t20261026-194612-b639`). The ordinary one is the harness: `Session` calls `serverGone` when it stops a
  server, keyed by the pair (owner, server). The other is the app's OWN socket - `routes.ts` arms
  `APP_REAP_MS` (10s) when the last player socket for an app closes and drops what is still registered if
  nothing reconnects, because a registration must never outlive its server (`serverGone` is somebody
  else's bookkeeping, and the ghost that cost a loombot restart was exactly the two disagreeing). So: never
  cache a registration's liveness in a second place, and anything that closes a player socket terminates
  search for that app. A fresh server of the same owner REPLACES a corpse at once (`corpse`), which is a
  replacement and not a first registration - version, etag and the player credential carry forward.
- **Measuring what loombot sends means a real loombot, a real `curl`, and three endpoints that moved**:
  readiness is `GET /apis/server` (above the guard), the lists are `/apis/sessions` and `/apis/devices`,
  and a test rig must build the device table with `DeviceRepo.open(devicesPath(scope))` - the argument is
  the SCOPE, not the home. `curl -w '%{size_download}'` with no `--compressed` is the pre-encoding number.

## Pairing, accounts and credentials

- **The credential is a DEVICE, not a token.** A browser generates a P-256 keypair (`extractable: false`)
  and hands loombot the public half; what it carries afterwards is an opaque session id whose `sha256` is all
  the process keeps (`sessions.ts`), in memory only. `--token`, `LOOMBOT_TOKEN`, `master.key` and
  `loom_token` are GONE and refused fail-closed. The cookie is `loom_session_<8 hex>` - an FNV hash of the
  SCOPE, because browsers do not scope cookies by port - `HttpOnly; SameSite=Lax; Path=/; Max-Age=900`,
  `Secure` only over https.
- **The six-digit code is minted only while loombot's stdout IS A TERMINAL** (`pair_code.ts`; `isTerminal` is
  injected, which is how the test runs both ways). Under a service manager, a pipe or `> file` there is NO
  code anywhere - it is not a code that went somewhere you cannot see. A request for `/pairing` SHOWS the
  live code and never replaces it, and it may make loombot print on this machine's terminal and never into the
  response. Two requests can show one: `GET /pairing` for a person at the door, and `POST /pairing/code` for
  a browser whose own sign-in failed.
- **AND NOTHING PRINTS ONE FOR A BROWSER THAT CAN SIGN ITSELF IN** (2026-10-21, card
  t20261021-003315-7b45, and its 2026-11-08 correction). A restart and an idle fifteen minutes are the SAME
  arrival: the session table is memory only and each entry is fifteen ABSOLUTE minutes (`SESSION_TTL_MS`;
  `verify` refuses rather than extends) while the cookie's `Max-Age` is that same 900 - so every lapsed
  browser comes back to the door looking like a stranger. Its DEVICE KEY is still in its own IndexedDB,
  though, which is why the page can sign it back in with no input (`client/device.js` `signIn`).
  `pair_code.ts` `pairDoor` is the rule, and it asks about THE REQUEST rather than the table: a request
  with NO `next` is a person at the door and gets its code; one that carries a `next` - only the guard's
  `toPairing` and the panel's `leaveForDoor` write it - gets none AND NOTHING MINTED, because the door
  cannot tell a browser holding a key from one whose site data was wiped, and the page is the only side that
  knows after trying. So a failed sign-in sends `POST /pairing/code` (`auth.ts` `codeRoute`), and the six
  digits appear then - which is how the cleared-storage person still gets in. Both are tests:
  `tests/loombot_pairing_when_paired_test.ts` and `tests/pairing_page_script_test.ts`.
- **`/pairing` is the only name it has.** An unauthenticated BROWSER gets `303 /pairing?next=%2F`; curl, a
  script and a WebSocket upgrade get a plain `401` whose body says where the code is.
- **ACCOUNT_ORIGIN decides the stack** (default `https://loombot.ai`, read once per server and handed on).
  A credential, a lease and the relay section belong to the WORKDIR:
  `<scope>/.loom/account.json`, `<scope>/.loom/lease.json`, `<scope>/.loom/relay.json` - **the
  machine-level slots (`~/.loom/accounts/<stack>.json`, `config.relay.lease` - refused as an unknown field
  now, 2026-11-04) are no longer read at all**,
  which is the cut that makes one workdir one device. The device id is derived from that workdir's device
  key (`deviceIdOfKey`), so a `login` run from the wrong directory pairs the wrong device.
- **The paired-browser table is `<scope>/.loom/devices.json`** (`devices.ts` `devicesPath(scope)`), not
  `~/.loom/devices.json`: two workdirs on one machine have two tables, and revoking in one leaves the
  other alone. The table's write order matters - `DeviceRepo.#write` writes the file FIRST and updates
  memory only on success, which is what makes `revoke` answer whether it was recorded, and what separates
  a 404 ("not live") from a 500 ("the table could not be written").
- **The session LIST IS THE DISK** (2026-11-08, card t20261108-160047-11f1): the folders under
  `<workdir>/.loom/sessions/` that hold a `conversation.jsonl` are the sessions, read by `sessionFolders`
  and by nothing else. There is no index to lose, so a rename under `~/.loom` or a missing file cannot
  empty the panel - which is what the machine-level `~/.loom/loombot/sessions.json` did when the daemon's
  directory was renamed. `create` makes the folder (with an empty conversation, which is what the scan
  asks for); `delete` archives that conversation, so the folder stops being a session.
- **A session folder also holds the LIST ROW** (card t20261109-144538-1c13): `row.json` beside the
  conversation, carrying the name and its source, `turns`, `last`, the unconverted marker and the
  conversation's own size+mtime stamp. It is a CACHE and `loom/sessions.ts` owns it — `appendSession`,
  `writeSession`, `archiveSession` and `renameSession` update it, `listSessions` prefers it and falls back to
  parsing when it is absent or stale. **Nothing in loombot may format a row or write one**: a scan that
  writes it, or a rename path that forgets it, is how the panel and the conversation would come to disagree.
  (Note that this is `loom/sessions.ts`, the conversations; `loombot/sessions.ts` is the COOKIE table, and
  the two are not related.) The row has ONE generator (`rowOf` in `loom/sessions.ts`), and
  `tests/session_row_test.ts` asserts the list drawn from rows equals the list drawn by parsing — so a field
  is added in one place and the test says the two readings still agree.
- **The one file that stays is the RETIRED ids**: `<workdir>/.loom/sessions/retired.json`, holding
  `{"retired":["<id>", ...]}` - an id is issued once and never reused because a browser tab holds one.
  It is inside the workdir, so moving or removing a workspace takes its retired ids with it. It has ONE
  spelling, and the read REFUSES by name: a bare array, the old index's shape, a file that is not JSON, and
  a row whose `path` is not this workdir (nothing can write one - `create` refuses a directory that is not
  the workdir). A file in any of those shapes stops the boot, which is louder than the panel that used to
  come up quietly empty.
- **`loombot/account.ts login` needs a real pty** (`if (!Deno.stdout.isTerminal()) throw ...`) - the six
  digits must not reach a log. `script -q /dev/null <cmd>` works; so does `pty.fork()`. The verb is
  `Deno.args[0]` and an unknown first word is refused BY NAME (fixed 2026-10-19).

## The model and the provider surface

- **It is a FULL-SCREEN PAGE of the one document (the owner, 2026-11-25; a page inside the drawer for a day
  before that, and a sheet before that), and there are no presets.** The page takes the viewport's width and
  hides the drawer while it is up; the app bar's action slot holds `close`, which returns to the session view. The form is `#provform` in the `model` block of `#settingspage`, opened by a row's `edit` or
  by `add a model`, and the page is reachable as a PLACE at `/settings`, `/settings/models` and
  `/settings/devices` - three addresses that answer with `/`'s bytes. The vocabulary is the CONFIG FILE's:
  `protocol` (never `kind`, and the endpoint is `baseUrl` and never `url`: a file still spelling either is
  REFUSED by name at the read - the reading and rewriting pass that understood them is deleted, 2026-11-04),
  `keyEntry`. `PROTOCOL_SERVICES` in `loom/providers/config.ts` is the one table of services; the field
  order is the coupling's (endpoint before key variable) and the markup is `shared/settings_view.ts` while
  the script is `client/panel.js`.
- **The routes are `/apis/provider`, `/apis/provider/delete`, `/apis/provider/default`,
  `/apis/provider/verify`** - the list in `routes.ts` is spelled out, so a route added in `provider_api.ts`
  is DEAD until it is named there (measured once already). `POST /apis/provider/key` was deleted
  2026-10-17 for having no caller.
- The key is WRITE-ONLY (`publicEntry` names every field one by one - never spread a config entry), a key
  is REFUSED when the bind is not loopback (a `keyEntry` NAME is still accepted there), and every write ends
  in a MINIMAL live call answering `verified` or `unverified`. A `POST` body sets only the fields it
  mentions.
- The panel tests assert the EXACT set of requests a page makes: a new `fetch` at load turns them red. Ask
  on the press that needs the answer.

## loombot's own command line

`--port`, `--public-host`, `--add-dir`, `--max-processes`, `--max-inline-imgs`, `--max-tokens`,
`--no-repl-sh` (plus `--help`/`--version`) - and the ones that stay do so because they are
grants or capabilities (a page cannot grant itself a directory). `--scope` is gone (the scope IS the
directory), the `--` separator is gone (loombot does not start loom), and everything else is refused BY NAME
with WHERE THAT THING WENT (`ELSEWHERE`) rather than "unknown option". `parseLoombotArgv` refuses in three
passes; loombot builds the object `parseFlags` returns rather than calling it. And `parseArgs` gives a
declared boolean `false` when its flag is ABSENT - without `default: { "repl-sh": true }` in the spec every
agent loses its shell, a capability denied by omission.

## What is OPEN here, carried from the entries as open rather than as fact

- **One workspace's app can drive every other workspace's agent.** Apps are served from loombot's OWN
  origin and the session cookie is `Path=/`, and the app panel's frame carries NO sandbox since
  2026-11-06 — the attribute it had was escapable (`allow-scripts` beside `allow-same-origin`: measured, the
  frame read `parent.document` and removed its own sandbox), so it is gone rather than left as a promise. An
  app's own URL opened outside that frame is not sandboxed either — the panel's ↗ item that used to open it
  is gone (2026-10-24), but the URL is one loombot serves and typing it is the whole of what a tab needs -
  so a model-written app in workspace A can dial `/a/<B>/ws` with the owner's cookie. The fix is a separate
  origin with a per-workspace scoped token, or at minimum a per-workspace cookie path; the review of
  2026-09-25 called it the largest gap in the design and it was still open then.
- **The push loop polls, and it is one loop for every workspace.** `routes.ts` rebuilds and re-serialises
  each socket's frame on a 250 ms `setInterval` whether or not anything changed, and `registry.list()`
  reads the disk on the same tick; the panel re-reads when loombot nudges it, not on a clock, per tab. Nothing
  is shared between
  two tabs of one workspace. A 10 MB transcript is the case where this is measured, not the case that
  never happens.
- **One process holds every workspace's fate** - one torn conversation file or one pathological regex in
  the markdown parser took the daemon down for everybody (both were fixed; the shape remains).

## Before you call a change here done

- **`deno task build`** if anything you touched reaches a page, then
  `deno test -A tests/loombot_page_assets_test.ts` (the committed artifact is the bytes the sources make).
- **`deno fmt` the file you touched, whatever its extension.** The page sources are outside `deno check`.
- The lanes that read this directory (name the ones your change touches, never the whole suite):
  `tests/web_test.ts` + `web_status_test.ts` + `web_conversation_test.ts` + `web_app_test.ts` +
  `web_markdown_test.ts` (all over the fake DOM in `tests/fixtures/loombot_page.ts`); `loombot_panel_test.ts`;
  `loombot_routes_test.ts`; `loombot_slots_relay_test.ts` (the account line over the tunnel);
  `loombot_disk_history_test.ts`; `auth_test.ts`, `loombot_pair_code_test.ts`, `pairing_page_script_test.ts`;
  `loombot_account_test.ts`, `loombot_account_panel_test.ts`, `loombot_account_line_test.ts`;
  `loombot_provider_page_test.ts`; `loombot_web_barrel_test.ts`, `page_script_names_test.ts`;
  `loombot_scope_test.ts`, `loombot_loom_args_test.ts` (they SPAWN loombot).
- A change here is a change in TWO repositories when it touches what the RELAY serves - see
  `client/AGENT.md`. Two loombots on one machine fight over one relay device slot, so an edge reading is
  only reachable if the app registered with the loombot that holds the slot.

## Where the long form is, and what the move into this file decided

The 42 entries filed in `~/.loom/library/loombot/` are the dated evidence behind the facts above; the
category's own index is that folder's `README.md`, and its rule (deployment facts stay there, code facts
come here) is why several of them were LEFT. Verified against this tree on 2026-10-19. ONE FOLDER HOLDS
TWO ENTRIES: `loombot-panel-notices/` - its README.md is the notice rule (MOVED) and its README.md is the
Safari-rig procedure for pressing a panel verb (LEFT, a rig fact).

**AND A MOVED ENTRY'S FOLDER IS NOW RETIRED** (2026-10-24): `app-page-token`,
`loombot-app-socket-page-token-through-relay` and `loom-app-page-reconnect` are in the library's `_removed/`,
because the subject of all three was the APP PAGE's socket and its `?cred=` token, and both are gone. A name
in the list below is a record of where a fact came from — the fact is in this file, and the folder is no
longer somewhere to go and read.

**MOVED** (their substance is above): `loombot-door-name-check`, `app-page-token`,
`loombot-app-socket-page-token-through-relay`, `a-cross-origin-client-cannot-open-a-session-socket`,
`relay-phone-panel-door`, `loom-app-page-reconnect`, `loombot-pairing-code-is-tty-only`,
`loombot-phone-login-pair-code`, `loombot-credential-is-a-device-not-a-token`, `one-device-key-one-account`,
`loombot-account-login-needs-a-pty`, `panel-signin-account`, `loombot-model-sheet`,
`loombot-model-provider-surface`, `loombot-command-line`, `loombot-panel-order`, `loombot-panel-notices`,
`loombot-statusrow-phone-visibility`, `first-paint-ordering-in-the-loombot-panel`,
`proving-a-first-paint-is-not-the-poll`, `reader-place-refresh-vs-rewrite`,
`loombot-composer-is-shared-page-behaviour`, `loombot-composer-and-fold-scroll` (its no-send-button half; its fold half is refuted below), `loom-agent-status`, `loom-web-page-sources-and-twin-tests`,
`spacing-scale`, `theme-css-url-has-two-servers`, `the-page-assets-are-committed-artifacts`,
`panel-js-template-literal-escapes`, `seeing-inside-inline-page-scripts`,
`measuring-a-loombot-answer-on-the-wire`, `loom-release-one-pairing` (the device-table write),
`loombot-sessions-vs-account-clients` (the two meanings of "session"), `design-review-2026-09-25` (the open
items above), `app-page-registration-and-mobile-layout` (one fact - the page bytes at registration).

**LEFT**, with the reason: `a-long-running-loombot-serves-a-mix` (a restart discipline for THIS machine -
the code half is under Doors above); `two-loombots-fight-over-one-relay-device-slot` (which processes were
up on this machine that evening, and how to tell); `the-shell-frame-and-the-readers-place` (its own head
retracts the frame premise; the reader half moved as `reader-place-refresh-vs-rewrite`); the Safari,
WebDriver and CDP rig LIMITS inside `loombot-panel-notices`'s README.md, `first-paint-ordering-in-the-loombot-panel`
and `proving-a-first-paint-is-not-the-poll` (they are facts about the rig on this machine, and they live
with the rig entries in the library); the category's own `README.md` (the area's index and its rule).

**REFUTED**, kept and said so - every one of these is a claim that was true when written and is false in
this tree, each with the check that says so:

- **`inlining-a-module-into-a-loombot-page`** - the whole assembly it documents is gone:
  `loombot/web_parser_js.ts`, `loombot/web_markdown_js.ts` and `loombot/markdown_module.ts` do not exist, and
  `routes.ts` says the `/markdown/parse.js` route went with the inlining. The parser travels as
  `client/markdown.js` bundled by `tools/page_build.ts` now. Only its template-literal traps survive.
- **`adding-a-part-to-loombot-status-row`** - the part it was written for, `#refusals`, was deleted: nothing
  under `loombot/`, `shared/` or `client/` holds a `#refusals` element or rule, `shared/web_shell_css.ts`'s
  collapse rule has three clauses, and `tests/web_test.ts` asserts `!PAGE.includes("#refusals")`. And every
  file it names has moved.
- **`phone-account-line-comes-from-slots`** - `GET /slots` was deleted on 2026-10-17 with the page and
  artifact that asked for it, so the route it is entirely about no longer exists. What survives is the half
  that was always right - the DOCUMENT route and `onRelay` - and that is what
  `tests/loombot_slots_relay_test.ts` is now named for.
- **`loombot-account-stacks`** - the machine-level, per-stack storage it describes is not read at all:
  `readAccount` says the slot under `~/.loom/accounts/` is "not read, not moved and not mentioned", and
  `readLease` says the same of its own two carriers. The surviving rule (the stack is `ACCOUNT_ORIGIN`; a
  dev run must leave a prod credential byte-identical) is under Pairing above.
- **`loombot-sessions-vs-account-clients`** - its 2026-10-18 correction is wrong in this tree: the session
  index is NOT scope-aware, `serve.ts` builds it from `homeDir()` and says in words that the list is
  global. `devicesPath` also takes a SCOPE now and answers `<scope>/.loom/devices.json`, and the relay
  section is `<scope>/.loom/relay.json` - both away from the `$HOME` paths that entry names. (This is the
  reverse of the usual direction, and it matters: the entry warns a throwaway loombot will truncate the
  operator's session list, and THIS TREE says the warning is still good.)
- **`loombot-composer-and-fold-scroll`**, second half - a fold no longer scrolls a phone to the bottom.
  `client/conversation.js` `foldApp` guards on whether the panel was actually showing and restores the
  reader's own place (`hiddenAtBottom` / `hiddenY`), and the fix's own comment records the 2026-10-09
  report that killed the unconditional scroll. Its first half (no send button, Enter is the only send
  path) is TRUE and is asserted twice in `tests/web_test.ts`.
- **`the-page-assets-are-committed-artifacts`**, second half - `relay/worker/` does not exist in this
  tree, `relay/worker/remote_assets.json` is gone, and `tests/relay_remote_assets_test.ts` with it. The
  loombot half (`loombot/page_assets.json`, `deno task build`, the eleven-minute refused push) stands.
- **`a-cross-origin-client-cannot-open-a-session-socket`** and **`loombot-door-name-check`**, line numbers
  only - both name `routes.ts` line numbers read on other commits. The SHAPE they describe is what is still
  true and is written above; the numbers are not.
- Two tests several entries name are DELETED: `tests/loombot_disk_history_and_push_test.ts` (split on
  2026-10-10 into `web_status_test.ts`, `web_conversation_test.ts`, `web_markdown_test.ts`,
  `web_app_test.ts` and `tests/fixtures/loombot_page.ts`) and `tests/relay_peer_page_test.ts` (gone with the
  phone page on 2026-10-19). An entry that names them is naming history.
