# Dev vs release, and the machine vs the relay

**Census, 2026-10-29.** Read-only: no behaviour was changed, no deploy, no tag. Every row cites
`file:line` at **`ac6adae`** (main, `deno.json` version `0.3.2`). Numbers marked _(measured)_ were
re-measured for this document on this machine; §7 says how, so any of them can be re-run.

The question, from the owner, after a shipped 0.3.2 still drew the **TERMINATE LOOMBOT** button:

> 不只是这个 button，整个代码里面的 dev only 的都应该相应处理。统计一下，现在 loom dev 和 prod 都有什么差别？

## 0. Short answer

There are **two axes**, they are decided in **different layers**, and the code's prose mixes them
constantly. On axis 1 the build is right and the **serve-time decision is wrong**: the release half of the
page artifact is built correctly and then not chosen, because "is this a release" defaults to _no_.

- **Axis 1 (dev vs release)** is decided **at build time** by `LOOM_DEV_ONLY` (`tools/page_build.ts:170`,
  read at exactly one place, `client/panel.js:3426`), and **again at serve time** by `closeable`
  (`loombot/routes.ts:763`), which chooses _which of the two built files the document names_
  (`loombot/page_assets.ts:357`). The second decision is the one that reached 0.3.2.
- **Axis 2 (local page vs relay client)** is decided **at build time** by `LOOM_CAPS_*`
  (`tools/client_build.ts:48-61` vs `tools/page_build.ts:168-183`) and **at document-render time** by
  `settingsView({ machine })` (`shared/settings_view.ts:412-419`). Of the three `LOOM_CAPS_*` names, **one
  is live (`DEVICES`), one reaches only a dead export (`ACCOUNT`), and one is read nowhere (`PAIRING`)**.

A reader who cannot tell those apart concludes, as five comments in this tree do, that cutting the dev
control is `stripDevOnly`'s job. `stripDevOnly` was deleted (`loombot/page_boot.ts:16-20`), the comments
were not, and the thing that actually decides is `LOOM_PROD` — an environment variable **nothing in the
shipped path sets**.

## 1. The two axes, stated so they cannot be confused again

|                         | **Axis 1: dev vs release**                                                           | **Axis 2: local page vs relay client**                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| the question            | is this daemon a developer's checkout or a shipped release?                          | is this page served by _the machine_, or by loombot.ai to a phone?                                                |
| decided by              | `LOOM_PROD` → `agent.prod` → `closeable`, plus the `LOOM_DEV_ONLY` define            | `LOOM_CAPS_*` defines, `settingsView({machine})`, the platform seam, and `viaRelay`/`onRelay` per request         |
| strength                | **runtime**, per process, one variable, default = dev                                | **build time** (bytes differ) + **render time** (markup differs) + **request time** (`onRelay`)                   |
| what it can cut         | a control, a route                                                                   | a whole section's markup, and (for `DEVICES` only) the code itself                                                |
| who sees it             | anyone running the shipped binary                                                    | a phone, always; a desktop browser, never                                                                         |
| can one hide the other? | **yes — this is the bug.** A release that serves the dev half looks like a checkout. | no: the relay client's bytes are built by a different entry, and the edge cannot serve loombot's asset map at all |

A control that belongs to axis 1 (`LOOM_DEV_ONLY`) and a control that belongs to axis 2
(`LOOM_CAPS_DEVICES`) both live inside the same sheet, are both filled by the same script, and are both
described as "cut out" in prose. They are cut by **different mechanisms at different times**, and only one
of the two is cut correctly in a release.

## 2. The table

27 rows. "intended?" is **yes**, **no**, or **unproven** (§5 names the experiment for each unproven row).

| #  | what differs                                         | axis                  | mechanism                                                                                                                                                                                                                        | what a person sees                                                           | intended?                                           | where decided                                                                                                              |
| -- | ---------------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1  | **Terminate loombot** button + its note              | dev/release           | `LOOM_DEV_ONLY` fills the `#provdaemon` container                                                                                                                                                                                | a red button in Settings, and a paragraph on what dies                       | dev-only: yes. In 0.3.2: **no**                     | `tools/page_build.ts:170`; `client/panel.js:3426`, `1084-1112`, `1139-1152`; `shared/settings_view.ts:157`                 |
| 2  | **Which script file the document names**             | dev/release           | `closeable ? "dev" : "release"`                                                                                                                                                                                                  | nothing itself — it decides row 1                                            | the rule yes, the default no                        | `loombot/page_assets.ts:357`                                                                                               |
| 3  | **`closeable`** — one boolean for route _and_ page   | dev/release           | `opts.prod !== true && opts.close !== undefined`                                                                                                                                                                                 | a dev control on a release, or a 404 where a button was                      | yes as a rule, no as a default                      | `loombot/routes.ts:763` (`:745-762`)                                                                                       |
| 4  | **`LOOM_PROD`**                                      | dev/release           | only the string `"1"`; absent is `undefined`, and `serve.ts` passes `=== true`                                                                                                                                                   | —                                                                            | **unproven** (`loom/flags.ts:133-135`)              | `loom/flags.ts:137-139`, `:307`; `loombot/serve.ts:901`                                                                    |
| 5  | `POST /apis/close` registered                        | dev/release           | `if (closeable && path === "/apis/close")`; else the 404                                                                                                                                                                         | pressing the button really stops the daemon                                  | yes, dev-only                                       | `loombot/routes.ts:2080`                                                                                                   |
| 6  | **Both script halves shipped, both served**          | dev/release           | the `FILES` map takes `[dev, release]`; no gate on the lookup                                                                                                                                                                    | a release answers `/assets/session.<devhash>.js` with dev bytes _(measured)_ | **unproven**                                        | `loombot/page_assets.ts:166-173`, `:236-246`; `loombot/routes.ts:3068`                                                     |
| 7  | The **document** is identical in dev and release     | dev/release           | one `pages.session` skeleton; `skeleton()` refuses a dev-only region in markup                                                                                                                                                   | the machine sections' empty containers are in every local document           | yes — and it is why row 1 cannot be fixed in markup | `loombot/page_assets.ts:99`; `tools/page_build.ts:125-136`, `:386`, `:393-396`                                             |
| 8  | dev script size and hashes                           | dev/release           | _(measured)_ 116,501 B vs 114,862 B; `5427e1ae…` / `4686a5f6…`                                                                                                                                                                   | nothing; the artifact churns when a client file moves                        | yes                                                 | `loombot/page_assets.json`; `tools/page_build.ts:168-183`                                                                  |
| 9  | Device list + revoke are drawn                       | local/relay           | `if (LOOM_CAPS_DEVICES) { … }`, a build-time constant                                                                                                                                                                            | a phone's sheet has no "paired with this machine" table                      | yes                                                 | `tools/page_build.ts:176` / `tools/client_build.ts:51`; `client/panel.js:3678`                                             |
| 10 | Devices **markup** present                           | local/relay           | `settingsView({ machine })` appends `DEVICE_SECTION`                                                                                                                                                                             | a phone cannot reach the section, not even its sentences                     | yes                                                 | `shared/settings_view.ts:181`, `:412-419`, `:451-454`; `tools/page_build.ts:386` / `tools/client_build.ts:300-302`         |
| 11 | Daemon pair's **container** present                  | both                  | `DAEMON_SECTION` under `machine`; its contents under `LOOM_DEV_ONLY`                                                                                                                                                             | a phone: nothing. A release serving the dev half: **the button**             | container yes; the pair in a release **no**         | `shared/settings_view.ts:157-160`, `:418`                                                                                  |
| 12 | The **notifications** row                            | local/relay           | machine-gated markup only — **no cap on the code**                                                                                                                                                                               | a phone has no row, but its code is still in the relay bytes _(measured)_    | markup yes; bytes **unproven**                      | `shared/settings_view.ts:439-448`, `:418`; `client/panel.js:4169-4173`                                                     |
| 13 | `LOOM_CAPS_ACCOUNT`                                  | local/relay           | defined false for the relay; its only reader builds a dead export                                                                                                                                                                | **nothing at all**                                                           | **no — dead flag**                                  | `tools/page_build.ts:175` / `tools/client_build.ts:50`; `client/platform.relay.js:654`; `client/platform.js:75`            |
| 14 | `LOOM_CAPS_PAIRING`                                  | local/relay           | defined in both builds, read nowhere                                                                                                                                                                                             | nothing                                                                      | **no — dead flag**                                  | `tools/page_build.ts:177`; `tools/client_build.ts:52`                                                                      |
| 15 | The `capabilities` object                            | local/relay           | three sources for one answer; two literals + one define; no consumer                                                                                                                                                             | nothing today; a trap for the next reader                                    | **unproven**                                        | `client/platform.js:75`; `client/platform.relay.js:653-657`                                                                |
| 16 | The **pairing door**                                 | local/relay           | loombot serves it in every build; the relay's `doorUrl()` is `null`                                                                                                                                                              | a phone is told why it cannot sign in; a browser is handed the door          | yes — and it is **not** prod-gated                  | `loombot/auth.ts:388`; `loombot/routes.ts:1637`, `:1662`, `:1691`; `client/platform.js:66`; `client/platform.relay.js:642` |
| 17 | `/apis/devices*`                                     | local/relay           | behind the guard on loombot; a relay caller holds no keypair                                                                                                                                                                     | a phone cannot revoke the phone it is read on                                | yes                                                 | `loombot/routes.ts:2113-2114`; `loombot/devices_api.ts:260`                                                                |
| 18 | `/apis/account/bind`, `/unbind`                      | local/relay           | routes exist; the **markup** drops them for a relay request                                                                                                                                                                      | a phone reads "bind to enable remote access", no Unbind form                 | yes                                                 | `loombot/routes.ts:2163`, `:2218`, `:3128`; `shared/account_line.ts:105-121`                                               |
| 19 | Account line filled per request or built in          | local/relay           | `ACCOUNT_SLOT` filled by `servedPage`; the edge builds it bound                                                                                                                                                                  | the machine can say "signed out"; the relay's document always says bound     | yes                                                 | `loombot/page_assets.ts:359-376`; `tools/client_build.ts:272-273`                                                          |
| 20 | `/settings`, `/settings/models`, `/settings/devices` | local/relay           | loombot answers all three with `/`'s bytes; the edge's URL rule 404s                                                                                                                                                             | the same sheet, reachable as a place on the machine                          | yes                                                 | `loombot/routes.ts:3208`, `:3118-3142`                                                                                     |
| 21 | The sheet's open state in the bytes                  | local/relay           | `VIEW_STATE_SLOT` from `provider.state()` vs `viewState(false)`                                                                                                                                                                  | a fresh machine's sheet is open and says "No model is configured yet"        | yes                                                 | `loombot/page_assets.ts:372-373`; `tools/client_build.ts:302`                                                              |
| 22 | `/assets/` URLs and their cache                      | dev/release           | one URL per hash, `immutable`, a year                                                                                                                                                                                            | a browser keeps the dev file it once fetched; no URL mixes them              | yes                                                 | `loombot/page_assets.ts:156-157`, `:242`                                                                                   |
| 23 | The **agent's system prompt**                        | dev/release           | **ANSWERED 2026-10-29 (Xiaohu: 不要透露你是怎么被构建的，我觉得也可以删，以后反正打算开源): NO** — the paragraph and `Caps.prod` are deleted, so a checkout and a bundle build the SAME prompt (`tests/rollout_surface_test.ts`) | nothing: `prod` no longer reaches the prompt                                 | **answered, and resolved in code**                  | `loom/worker/system_prompt.ts` `Caps`; `loom/worker/rollout.ts` caps blocks                                                |
| 24 | What `deno task package` ships                       | dev/release           | two `deno bundle` files, the launcher, `DENO_VERSION`, `RUNTIME_FILES`; the artifact is inside `loombot.js`                                                                                                                      | a 2,379,292-byte `loombot.js` holding **both** halves _(measured)_           | yes — and that is what makes row 3 possible         | `tools/package.ts:78-81`, `:287`, `:491`, `:277-278`                                                                       |
| 25 | **Release verification**                             | dev/release           | boots the packaged `bin/loombot` with `env: { PATH }`, asserts `GET /` is 401, drops the body                                                                                                                                    | nothing: a release serving the dev half passes                               | **no — a gap**                                      | `tools/package.ts:757-782`, `:910`                                                                                         |
| 26 | The committed artifact's **freshness**               | dev/release           | a test guards it; `deno task package` never rebuilds it and never runs the test                                                                                                                                                  | a release could ship a stale client                                          | **unproven today** — (measured: in step, 574,184 B) | `tests/loombot_page_assets_test.ts:33`; no `page_build` reference in `tools/package.ts`                                    |
| 27 | `LOOM_SETTINGS_VIEW`                                 | neither — **retired** | a hand-run rig still sets it; no product code defines or reads it                                                                                                                                                                | nothing                                                                      | **no — stale rig**                                  | `rename-probe/probe.ts:64`; retired at `tools/page_build.ts:178-181`, `client/panel.js:3454`                               |

## 3. FINDINGS, ranked by what they cost a person

**F1 — A shipped release serves the dev half of its own page, so 0.3.2 has a working Terminate loombot
button.** The decision is made in **two files that never meet**: the build writes two files
(`tools/page_build.ts:393-396`) and the server picks one by `closeable` (`loombot/page_assets.ts:357`), which
is `opts.prod !== true && opts.close !== undefined` (`loombot/routes.ts:763`) — and `prod` is
`resolveProd(Deno.env.get("LOOM_PROD"))` (`loom/flags.ts:307`), which is `undefined` unless someone exports
exactly `1`. `loombot/serve.ts:898-902` always passes `close: shutdown`, so on every daemon that was not
given that variable `closeable` is **true**. Nothing in the shipped path sets it: not `install.sh`
(its variables are `LOOM_VERSION`, `LOOM_BASE_URL`, `LOOM_INSTALL_DIR`, `LOOM_BUNDLE_DIR`, `LOOM_DENO_DIR`,
`LOOM_DENO` — `install.sh:49-60`), not `packaging/loom.sh` (it sets no `LOOM_*` but `LOOM_DENO`), not
`deno task install`, not `tools/package.ts:910`, not `.github/workflows/release.yml:74`. (measured: the
0.3.2 bundle's own process on this machine — `ps -Eww -p 13560`, `loombot.js --port 7911` — has `HOME`,
`PWD`, `TMPDIR` and no `LOOM_PROD`.) What it costs: anybody who installed a release can kill their daemon
from a phone, and the button's own confirmation says so.

**F2 — The release verification boots exactly the configuration that serves the dev half and does not look
at the page.** `verifyLoombotBoot` (`tools/package.ts:738-790`) spawns the packaged launcher with
`env: { PATH }`, fetches `/`, asserts `401` and cancels the body. That is the only place a release is ever
run, and the dev half passes it. This is why 0.3.2 shipped and CI stayed green: the check is a status code
where the question is a byte.

**F3 — "Is this a release" is one variable doing three unrelated jobs, and its default is _dev_.** `prod`
decides (a) the page's dev control, (b) whether `/apis/close` is registered, (c) whether the agent's system
prompt carries the "do not disclose how you are built" paragraph (`loom/worker/system_prompt.ts:146`).
A release install therefore also runs the dev **prompt**. Any fix that flips the default has to be a
decision about all three, which is why this is the expensive half of F1.

**F3 IS TWO JOBS NOW (2026-10-29).** The owner answered row 23 — "不要透露你是怎么被构建的，我觉得也可以删，
以后反正打算开源" — so the third job was deleted rather than decided: the paragraph, the line that placed it,
and `Caps.prod` itself all went (`loom/worker/system_prompt.ts`), and the two "prod: this.opts.prod" lines in
`loom/worker/rollout.ts`'s caps blocks went with them. What is left is (a) the page's dev control and (b)
`/apis/close`, both from the one `SessionOptions.prod` that `resolveProd` writes. A checkout and a bundle now
build a byte-identical system prompt, pinned on the builder in `tests/rollout_surface_test.ts` — so the fix
this section asked for ("a decision about all three") is a decision about two, and F1's expensive half is
cheaper than it was.

**F4 — Two of the three `LOOM_CAPS_*` flags are dead, and the third is enforced twice in two styles.** Of
`LOOM_CAPS_ACCOUNT` (row 13) and `LOOM_CAPS_PAIRING` (row 14) neither has any effect: `ACCOUNT`'s only
reader builds `capabilities`, an export with **no consumer anywhere in `client/`**, and `PAIRING` has no
reader at all. So prose like "what still differs is capability" (`client/AGENT.md:169`) describes one live
flag and two that were never wired.

**F5 — A release serves the dev script at its hash URL.** Both variants go into the served `FILES` map
(`loombot/page_assets.ts:166-173`) and `assetResponse` has no gate (`:236-246`, route `loombot/routes.ts:3068`).
The prod route is not registered, so the button cannot work there — but 116 KB of developer-facing code is
fetchable from a production daemon (measured: `assetResponse("/assets/session.5427e1ae182caa3d.js")` returns
the dev bytes with `cache-control: immutable`, and they contain `Terminate loombot`). The "cut" that F1 relies
on is a _selection_ at render time, not an exclusion at build time.

**F6 — Two machine-only sections are treated differently, and a phone gets one of them as bytes.** The
device list is folded out of the relay client (`client/panel.js:3678`; measured: `/apis/devices` and
`drawDevices` absent from the relay script); the notifications section is machine-gated **markup only**,
with no cap on the code (measured: `notifybox` present in the relay script). The inconsistent one is the
newer one.

**F7 — Five comments describe `stripDevOnly`, a mechanism deleted on 2026-10-15.** A reader who trusts any
of them concludes a release is safe:
`loombot/routes.ts:754` — _"the control is CUT out of the page before it is served (`stripDevOnly`)"_;
`loombot/routes.ts:3111` — _"the dev-only regions cut out BEFORE the bytes leave"_;
`client/panel.js:1068` — _"cut out of the page a server without the route serves (stripDevOnly, in
page_boot.ts)"_; `client/panel.js:1137` — _"cut from a release's bytes with the rest of this region"_;
`shared/settings_view.ts:147` — _"so a release ships an invisible empty pair (stripDevOnly)"_.
`loombot/page_boot.ts:16-20` says the opposite, in the file all five name.

**F8 — The one document that answers this question omits the axis that broke.** `client/AGENT.md:156-186`
lists "the seam's live differences" as: the settings sheet, KaTeX, the relay page, capability
(`LOOM_CAPS_DEVICES`), the platform seam. It never mentions `LOOM_DEV_ONLY` and never mentions
`settingsView({ machine })` — the two mechanisms behind the button. Its static-`capabilities` claim
(`client/AGENT.md:30`, `client/README.md:44`) also describes an export nothing reads.

**F9 — Markup cannot be dev-only, and that is not written down as a rule someone can find.** `skeleton()`
refuses the marker (`tools/page_build.ts:125-136`) and its comment explains the _why_ in one sentence. The
consequence — every dev/release difference on a page must live in the script, so every container for a dev
control ships in a release — is exactly the shape of F1, and it is nowhere in `client/AGENT.md`.

**F10 — A stale artifact can be packaged, and only a test would say so.** `deno task package` does not run
`tools/page_build.ts` and does not run the freshness test; `deno task check` does, and CI runs neither
before `package` (`.github/workflows/release.yml:73-74`). (measured: in step at `ac6adae`.)

## 4. The three I would fix first

**1. Make "release" the default the shipped launcher states, not something it hopes for.** One line in
`packaging/loom.sh` (`LOOM_PROD=1; export LOOM_PROD`) next to where it already exports `LOOM_DENO`, plus
the same in the `~/.local/bin` launcher `install.sh` writes. **Cheap** in code (one file, one line, no
branch to thread), **expensive** in blast radius, and the expense is a decision, not work: `LOOM_PROD`
no longer switches the agent's system prompt (the PROD paragraph is deleted, F3) and takes `/apis/close` away from
anyone running a release who wanted it. The question to answer first — _does "our release" mean the agent
must not describe loom?_ — is the owner's, and it should be answered before the line is written. If the
answer is no, the honest fix is to **split the variable**: a `LOOM_PAGE_DEV`-style flag for the page, and
`prod` left for the page and the close route. **As of 2026-10-29 there is no prompt half left to leave it
for** (F3): the split's remaining job is page-versus-route, not page-versus-prompt.

**2. Make the release check look at the page it just shipped.** `verifyLoombotBoot` already fetches `/`;
it throws the body away because the answer is 401. **Cheap** — no pairing needed if the assertion runs
against `servedPage()` at the artifact level rather than over HTTP: build the document twice, `closeable:
true` and `false`, and assert that only one of them contains `Terminate loombot`; or assert the packaged
`bin/loombot` file contains the export that makes `prod` true. **Expensive** only if it is done over
HTTP, which needs a device cookie the packaged boot does not have.

**3. Delete the two dead flags and the dead export.** `LOOM_CAPS_PAIRING` (two defines, no reader),
`LOOM_CAPS_ACCOUNT` (its only reader is `capabilities`) and `capabilities` itself (three spellings, no
consumer). **Cheap** — a handful of lines, no behaviour to argue about, and it removes the exact prose that
made axis 2 look covered while it was not. **Expensive** only in the one place it is not free: if
`capabilities` was meant to be the seam's declared contract (`docs/client-split.md` §13 argues for
capability _names_), then the fix is to **wire it up**, and _that_ is a real design job — which is why the
cheap version should be taken now and the design question asked separately.

## 5. Unproven, and the experiment that settles each

| row | what is unproven                                                                                                                                            | the experiment                                                                                                                                                                                                                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4   | Whether anything _outside this repo_ sets `LOOM_PROD=1` for a release (an image, a service file, a launchd plist, the download page's install instructions) | install the 0.3.2 tarball into a clean `HOME`, start it, pair one browser, open Settings: the note above the button reads "This page is served by loombot…" if the variable is unset. Also: `ps -Eww` the launcher's process for `LOOM_PROD`.                                                                    |
| 6   | Whether serving the dev file at its hash URL on a release is acceptable                                                                                     | ask; or grep the tree for any statement about it. Today none exists — `loombot/page_assets.ts:229-235` argues only that an unknown hash must 404.                                                                                                                                                                |
| 12  | Whether the notifications code in the relay's bytes is worth cutting                                                                                        | put `client/panel.js:4169-4173` and its block behind a `LOOM_CAPS_NOTIFY` define and measure the relay script's byte delta with `deno run -A tools/client_build.ts`. Under a few KB, leave it and say so in the comment.                                                                                         |
| 15  | Whether `capabilities` is meant to be the seam's contract or is leftover                                                                                    | `git log -S capabilities -- client/platform.js client/platform.relay.js`; if it was never read, it is leftover.                                                                                                                                                                                                  |
| 23  | Whether a release is _meant_ to carry the PROD prompt                                                                                                       | **ANSWERED 2026-10-29: NO** (Xiaohu — 不要透露你是怎么被构建的，我觉得也可以删，以后反正打算开源). Not by flipping a default: the paragraph and `Caps.prod` are deleted (F3), so there is nothing left to decide. `prod` is two flags wearing one name now, and both are loombot's — the page and `/apis/close`. |
| 26  | Whether a release has ever shipped a stale artifact                                                                                                         | `git log --oneline -- loombot/page_assets.json` for hand-written "rebuilt after the merge" commits, then compare each release tag's artifact against `renderAssets()` at that tag.                                                                                                                               |

## 6. What already claims an answer here, quoted, and where it contradicts the code

Quoted so this document does not repeat them, and so the contradictions are visible in one place.

- `loom/flags.ts:133-135` — _"AND NO THIRD RULE. A `deno compile`d artifact used to default to PROD
  (`Deno.build.standalone`), so a release needed no variable set. No artifact of that shape ships
  (`docs/release.md`), the bit is false on every path this repo runs, and a default nothing can reach is a
  rule only a test could exercise."_ **Contradiction:** the rule was removed and nothing took its place, so
  a release _does_ need a variable set — and no shipped path sets it. `docs/release.md` is not in this
  repo (`docs/` holds four files, none of them about releasing), so this is a citation to another tree.
- `loom/AGENT.md:302-305` — _"`--prod` / `--no-prod` were DELETED (2026-10-02). `resolveProd(env)`:
  `"1"` -> true, present-but-not-`"1"` -> false, absent -> `undefined` (not false, which keeps the default
  prompt byte-identical). There is NO compiled-artifact default any more… `docs/runner.md` still documents
  the flag."_ Same contradiction, and the last clause is a known-wrong doc in another tree.
  **CORRECTED 2026-10-29, with the paragraph itself:** `loom/AGENT.md` now says `resolveProd` decides the
  release's dev control and `/apis/close` (`loombot/serve.ts`) and "NOTHING about the prompt". The quoted
  parenthetical — the prompt kept byte-identical — was the last doc claim that a bundle and a checkout
  differ in what the agent is told, and it went with the section it described.
- `loombot/routes.ts:749-757` — _"PROD IS THE GATE, and it is not re-derived here… NOT MERELY DISABLED: NOT
  REGISTERED. In prod the route falls through to the 404… and the control is CUT out of the page before it
  is served (`stripDevOnly`)."_ **Contradiction:** `stripDevOnly` does not exist (`loombot/page_boot.ts:16`).
  The routing half is true; the page half is not, and the release it describes is only true when
  `LOOM_PROD=1`.
- `loombot/page_boot.ts:16-20` — _"`stripDevOnly` … the dev-only region used to be cut out of the text per
  request, and the daemon had to hold both halves to do it. It is a BUILD-TIME constant now … the release's
  bytes never contain the region, so no server can hand it out."_ **The most nearly right statement in the
  tree**, and still wrong in one word: the artifact contains both, and the server _can_ hand the dev half
  out — it does, whenever `closeable` is true (F1, F5).
- `client/panel.js:1067-1069`, `:1136-1137` — the region's own comment claims `stripDevOnly` cuts it and
  that _"a release shows an empty, invisible pair"_. True only when the release half is chosen.
- `shared/settings_view.ts:13-16` — _"WHAT THE SECTIONS COST … on the machine only - the daemon pair and the
  DEVICES, which a phone cannot act on (`LOOM_CAPS_DEVICES` folds that code out of the relay client's
  bundle…)"_. True for DEVICES, false for the daemon pair (its markup is chosen by `machine`, its contents
  by `LOOM_DEV_ONLY`) — and the sentence is why a reader does not look for a second mechanism.
- `client/AGENT.md:169-173` — _"WHAT STILL DIFFERS IS CAPABILITY, and each is chosen: `LOOM_CAPS_DEVICES` …
  and the platform seam…"_. **Incomplete:** `LOOM_DEV_ONLY` and `settingsView({machine})` are missing, and
  `LOOM_CAPS_ACCOUNT`/`PAIRING` are named nowhere as dead.
- `loombot/AGENT.md:110` — lists `/apis/close` among the doors with no note that it is the only one whose
  existence depends on how the daemon was started. `loombot/AGENT.md` says nothing about `LOOM_PROD`.
- `docs/` in this repo (four files: app-management, relay-design, relay-one-predicate, relay-review) has
  **no** statement about dev-vs-release. This document is the first.
- `rename-probe/evidence-2026-10-23/README.md:154` and `rename-probe/probe.ts:63-64` describe a rig that
  supplies `LOOM_DEV_ONLY`, `LOOM_CAPS_*` and `LOOM_SETTINGS_VIEW` by hand — the last of which is retired
  (row 27). It is a hand-run rig, not dead code, but its flag list has already drifted from the build's.

## 7. How this was measured (re-runnable)

All read-only; nothing written outside this run's scratch directory.

```sh
# the artifact's two halves, and what only one of them carries
deno eval 'const a=JSON.parse(Deno.readTextFileSync("loombot/page_assets.json"));const s=a.scripts.session;
  console.log(s.dev.text.length, s.release.text.length, s.dev.text.includes("Terminate loombot"),
  s.release.text.includes("Terminate loombot"), s.dev.hash, s.release.hash)'
# 116501 114862 true false 5427e1ae182caa3d 4686a5f6b6edb66d

# is the committed artifact in step, without writing it
# (a scratch script importing renderAssets/renderJson and comparing to Deno.readTextFile)
# -> 574184 bytes, identical

# what the relay client is made of, and what it is not
deno run -A tools/client_build.ts
# relay client: document 8844 bytes, files script 196880 bytes …
# probes on remoteClient().scripts.app: Terminate loombot false, /apis/close false, /apis/devices false,
# drawDevices false, notifybox true

# the 0.3.2 bundle on this machine, and the environment it runs in
grep -c 'Terminate loombot' .loom/sessions/<run>/tmp/rel/bundle/0.3.2/loombot.js   # 1
ps -Eww -p <the loombot.js pid> | tr ' ' '\n' | grep LOOM_PROD                  # nothing
```

**One caveat, stated rather than buried:** F1's chain is code-plus-environment, not a screenshot. The
definitive form is in §5 row 4 — pair a browser against a fresh install and read the sheet. Every link in
the chain is cited; the last one (`ps -Eww`) may truncate a long environment, which is why it is not the
only evidence given.
