---
name: client
description: Read before changing anything under client/ - loom's browser code, ONE source built TWICE (the LOCAL CLIENT loomd serves, the RELAY CLIENT the relay serves), and the seam between them is where every client bug of 2026-10-14..19 was found. Carries the four facts that have each cost a bug - a switch is a DOCUMENT NAVIGATION, the empty sidebar after one is loomd's boot line, /settings is root-absolute and the relay does not serve it, and katex is not in the relay bundle - and what to run before calling a change here done.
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
without drawing (`panel.js:1421`), and the rows arrive with the first poll - measured 2.6 s after a load
and 3.6 s after a switch, with the sidebar's own chrome (`sessions`, `add model`, `new session...`) painted
throughout. Do not read that as "the poll is slow": the poll is the first paint on this build.

## The seam's live differences - each one is a bug waiting for its next reader

1. **`/settings` IS ROOT-ABSOLUTE AND THE RELAY DOES NOT SERVE IT.** `shared/web_page_html.ts:87,90` draws
   `#provhere`/`#provbtn` as `<a href="/settings">`; on the relay's origin the root belongs to the relay,
   which routes by device id and answers `this relay routes by device id and this URL names none` (404,
   measured 2026-10-19). Session rows do NOT have this problem, because they go through
   `platform.sessionAddress` - one control left behind by the same change. **UNDECIDED - card c662.**
2. **KATEX IS NOT IN THE RELAY BUNDLE.** `client/katex.js` is `typeof katex === "undefined" ? null : katex`,
   and nothing in the relay's document declares it: the LOCAL document loads the vendored library as its own
   file (`loomd/web_katex_js.ts`, the `libs.katex` entry of the artifact) and the relay's loads nothing. So
   markdown renders and `$\frac{a}{b}$` prints as its own LaTeX. **IN FLIGHT - card ef88.**
3. **THE SESSION PAGE IS SERVED AT EVERY ADDRESS.** `/` 307s to `/client/`, and `/client/`, `/s/<id>` and
   `/s/<id>/` are the SAME BYTES from the same function - measured against production 2026-10-19:
   261,682 bytes, sha256 `de4dc75b54e938555e5a8ae0755e75e5ee9aee4245114571a5e00bc1f7189095`. There is no
   picker page on the edge, which is why a session has to start from the composer there.

## In flight tonight - cards, not facts (a fact written while it moves is a fact deleted tomorrow)

- **`5925a79` LANDED (merged, 2026-10-19).** The relay client's `HERE === "new"` composer POSTs
  `/apis/sessions` through `authedFetch` and moves to `platform.sessionAddress(id)`
  (`conversation.js` `startSession`), and the box is NOT cleared until the session exists. Every failure -
  a refusal, a 500, a chip that will not upload, a link that is not up - says so under the composer.
- **`ef88`** the mathematics (above). **`c662`** the model button (above). **`d344`** hashed assets and the
  origin out of the bundle (above).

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
