# FRESH-CLONE.md — the runbook a fresh clone must satisfy

Written by the pre-open-source pass (card `t20261025-224608-2c23`, 2026-10-25). THE ACCEPTANCE: a fresh
clone of this repository, pointed at a NEUTRAL HOME — an empty directory, no `~/.loom`, no provider keys,
no machine leftovers — passes `deno task test:all` (the WHOLE suite: on a clone with no changes,
`deno task test` would select nothing to run and prove nothing), and the self-contained browser rigs run from
the clone.
Everything below was run as written, on a fresh clone, with `HOME` set to a directory that did not exist
an hour earlier. One open item was found and is stated where it belongs: a rig whose process HOME is a
never-before-used directory hangs before its first output (The browser rigs, below) — `deno task test:all`
in the same neutral HOME is unaffected.

## What you need

- **deno** (2.9.7 measured; 2.x current)
- **Google Chrome** at `/Applications/Google Chrome.app` — the browser rigs launch it headless over CDP
- **network** — dependencies resolve from npm/jsr on the first run, into the new HOME's own cache
- **~4 GiB free on the volume** — `deno task test:all` starts with a disk gate that REFUSES below 4.0 GiB,
  because a full disk turns into ~154 tests failing `No space left on device`, and the run is then spent
  on a bug that is not there. On a nearly-full volume the gate's own message offers `LOOM_TEST_MIN_FREE_MB`
  (the acceptance run below used `3500` after other work on the machine ate the margin; the first fresh
  run cleared the 4.0 GiB floor as-is).

## The suite, in a neutral HOME

```sh
git clone <this repository> fresh && cd fresh
NEUTRAL=$(mktemp -d)
env HOME="$NEUTRAL" PATH="<deno's dir>:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
  deno task test
```

**There is nothing to fetch first** (2026-12-11, card 212f): the system library's 18 entry folders are
TRACKED here now - `loom/library/` is the library, all of it - so a fresh clone has them and the four tests
that read a system entry (`web-research`, `software-engineering`, ...) pass with no network and no setup step.
The `library:sync` this file used to run first, and the pin it fetched, are deleted: `loombot-ai/library` is a
mirror WRITTEN from this tree by `deno task library:mirror`, never read back.

`deno task test` is `deno task disk` (the disk gate) then `tools/run_tests.ts` — a door over `deno test`
that turns a runner CRASH (measured: `deno test` died SIGSEGV 3 times in 6 runs; card `t20261024-074409-7785`)
into a named failure instead of a green-looking silence. The suite's provider tests run against CANNED
servers — the `anthropic (HTTP 529 …)` lines in its output are the retry ladder being tested, not real calls —
so no provider key is needed anywhere.

Measured on the acceptance clone (2026-10-25): `deno task test:all` — **2594 passed, 0 failed, 7 ignored
(4m03s)**, with `HOME` pointed at a directory that had never held anything. The disk gate needs its
floor: on this nearly-full volume the run used `LOOM_TEST_MIN_FREE_MB=3500` scoped to the disk step
only (`LOOM_TEST_MIN_FREE_MB=3500 deno task disk && env -u LOOM_TEST_MIN_FREE_MB deno run -A
tools/run_tests.ts`), because the var set suite-wide breaks `tests/disk_gate_test.ts`, which pins the
4096 default. The first fresh run cleared the default 4.0 GiB floor as-is.

Two environment notes, both hit for real during the acceptance run:

- `/usr/sbin` must be on PATH — `tests/worker_core_test.ts` runs `lsof`, which lives there on macOS. A PATH
  without it fails exactly one test with `Failed to spawn 'lsof'`, and that failure is the environment's,
  not the repo's.
- `deno` itself may live anywhere; the run needs only its directory on PATH.

## The gates

```sh
deno fmt --check
deno lint
deno task typecheck      # tools/check_tree.ts over the whole tree
deno test -A             # every Deno.test in the tree, ~13 min
```

Measured on the acceptance clone: fmt --check clean, lint clean, typecheck exit 0. `deno test -A` on
the worktree the pass was made on: 2596 passed, 0 failed, 5 ignored (12m42s).

## The secrets scan

```sh
gitleaks detect --no-git --source .            # tracked files
gitleaks detect --source . --log-opts="--all"  # every ref's history
```

Both come back clean. `.gitleaks.toml` holds the judgment for every hit the unconfigured scan found:
the RFC 6455 sample nonce, the admission golden vector derived from a fixed test key, a sequential-hex
dummy, and dead tokens that a rig's own loombot minted on 127.0.0.1. gitleaks 8.30 measured; install with
`brew install gitleaks`.

## The browser rigs

Two tiers, and the difference is what a rig is FOR.

**Self-contained** — canned model, own HOME, own port, nothing bound. These are the rigs the acceptance
runs:

```sh
deno run -A test/browser-test/picker_local.ts
deno run -A test/browser-test/upload_local.ts
deno run -A test/browser-test/panel_patch_cost.ts
```

Measured on the acceptance clone: `picker_local.ts` from the clone with the operator's established
HOME runs the whole flow — pairing, paste, session start, upload, `EVIDENCE …/report.json` written
(2026-10-25). **WITH A BRAND-NEW EMPTY $HOME the same rig hangs before its first output**: loombot serves
`/pairing` (200), Chrome shows the page, and the pairing code never reaches the rig — reproduced 4/4,
on the main tree's code as well as the clone's, so it predates this pass (the rig's import graph is
`cdp.ts` alone, which this pass did not touch; `deno task test:all` in the same neutral HOME is
unaffected). The rigs' first run in a never-before-used HOME waits silently where it should fail
loudly — open item, and the one line between this repository and the full no-personal-state claim.

**Production rigs** — they prove the DEPLOYED relay and account, so they need real inputs by design.
What each needs; every one of these is an env var or a flag now, none a path written in the repository:

| rig                                                                                                        | needs                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/browser-test/rig.ts` (the seven steps)                                                               | `$HOME/.loom/config.json` with providers; `$HOME/.loom.dev.vars` (key `DEV_LOGIN`); Chrome; network to loombot.ai                            |
| `test/browser-test/frame_cost.ts`                                                                          | the same two; `--board-src` / `LOOM_BOARD_SRC` optional — without one it seeds a 164-card fixture board with the library's task-board module |
| `test/browser-test/relay_redirect.ts`                                                                      | `LOOM_HQ` — a checkout of loom-hq                                                                                                            |
| `test/browser-test/page_switch_cost.ts`, `lease_renewal_probe.ts`, `settings_relay.ts`, `storage_probe.ts` | production inputs as `rig.ts`                                                                                                                |
| `relay/peer/dev_check.ts`                                                                                  | `LOOM_RELAY_APP` — a checkout of loom-hq's `apps/loom-relay`                                                                                 |
| `tools/account_e2e.ts`                                                                                     | `--account` or `LOOM_ACCOUNT_APP`; `wrangler` on PATH (`$WRANGLER` to name it)                                                               |
| `tests/live/*`                                                                                             | `LOOM_DEVICE_ID` or `LOOM_CONFIG`                                                                                                            |

## Where the personal state used to be

The pass that wrote this file removed every personal absolute path (`/Users/<name>`) from tracked
files — 33 files, 116 occurrences. What replaced them: env indirections at the six code sites, a fixture
board for the frame-cost rig, and `~` in prose and evidence records. `git grep "/Users/"` finds no
one's real home here, and it is a check worth re-running after any edit that quotes a machine.

## Deliberately not in the repository

- **wrangler.toml** — the Worker moved to loom-hq (`apps/loom-relay`) at commit `40e65a4`. The last copy
  ever committed here (`relay/worker/wrangler.toml`, deleted with the Worker) carried no account id, no
  zone id and no token: a name, a main, a compatibility date, a custom-domain route, a DO binding.
- **the Cloudflare token** — `~/.loom/secrets/cloudflare.token`, outside the repository; gitleaks over
  full history confirms nothing Cloudflare-shaped was ever committed.
- **the evidence folders' fate is a recorded proposal, not a decision** (card `t20261025-224608-2c23`):
  `test/browser-test/evidence/` moves OUT of the public repo (real session screenshots and ids); the
  other evidence folders sanitize in place or move; the card holds the per-folder list.
