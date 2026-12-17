---
name: tools
description: Read before adding, moving or deleting a file under tools/ - what deno.json actually runs and what is hand-run by design, the rigs a reachability census calls dead, the new typecheck that makes every file a root, the two hooks, what the release tools cost the disk, and the four rigs nothing in the tree names.
as_of: 2026-10-19
---

# tools/ - the repository's own instruments

When writing a path here: say WHICH TREE it is in (`loom-hq/apps/loom-relay/tools/dev_stack.ts`) - a bare
`apps/` or `relay/worker/…` fails `ls` here, and the relay's Worker tools moved to the sibling repo.

## What is here, and what actually runs it (measured 2026-10-19)

23 `.ts` at the top level, `tools/hooks/` (two POSIX `sh` files, no extension - `deno fmt`/`deno lint` never
touch them), `tools/agent-ab/` (9 `.ts`, one of them the rig's own test, + fixtures + its own README) and `tools/sessreview/` (5 `.ts` +
README). 45 files in all, and **only a task or a README turns most of them into a door somebody walks
through**.

`deno.json` runs these, and the task name IS the documented door:

    check          deno fmt --check && deno lint && deno run -A tools/check_tree.ts && deno task test:all
    typecheck      deno run -A tools/check_tree.ts          [--explain | --list]
    test           tools/test_changed.ts        (the DEFAULT: only the tests a change can affect)
    test:all       disk_gate.ts && run_tests.ts (the whole suite, and what `check` runs)
    test:changed   tools/test_changed.ts        audit:lists   tools/list_audit.ts
    test:range     tools/deno_range.ts           (the newest published 2.x: sections above, `--help`)
    paths:prose    tools/prose_paths.ts         disk          tools/disk_gate.ts
    library:plan|tree|inventory                 traces:audit|segments|upload   tools/trace_*.ts
    census:repl-payloads  census:state-lines     build   tools/page_build.ts
    package        tools/package.ts             release:r2    tools/release_r2.ts
    smoke, latency (tools/turn_latency.ts), hooks:install

Everything else here is hand-run on purpose, from its own header or its README: `account_e2e.ts`,
`bedrock_cache_probe.ts`, `codex_auth_shape.ts` (a sign-in probe: prints the SHAPE of Codex
CLI's `auth.json` — keys, JWT claims, `exp` — and never a token byte), `agent-ab/*` (`README.md:11-15`), `sessreview/*` (`README.md`), `fake_store.ts`
(imported by `trace_upload.ts`), `client_build.ts` (imported by `page_build.ts`), `entry_rank_eval.ts` (how often
`search(words)` ranks the entry a task needs first, with a pasted task as the query: the measurement behind
`LONG_QUERY` in `loom/search.ts`; usage in its header), and the four below.

## The four files nothing in the tree names

    tools/stream_live_check.ts   tools/trace_e2e.ts   tools/viewer_page_probe.ts
    tools/sessreview/trace_turn_cost.ts

`git grep -l` for each name (with and without the extension, everywhere including `docs/`) finds only the
file itself. They are the weakest of the hand-run set: deliberate only by location. The card that counted
them (t20261019-101809-592b, `19 hand-run tools rigs of the 54`) named these four as the ones with no
citation at all - and two of them USED to be cited in `docs/release.md`, which no longer mentions either.
If you keep one, put a usage line in its header; that is what makes it a rig and not a leftover.

**A census will call these dead, and it is right about reachability and wrong about purpose.** The rule,
paid for twice (2026-10-05 and again tonight): before deleting a candidate, ask WHO RUNS IT and whether it
produced anything still cited. Ten `.ts` here have neither an importer nor a `deno.json` task; the suite
still discovers `tools/agent-ab/agent_ab_test.ts`, so the rest of `agent-ab/` is reached through it.

## The gate changed on 2026-10-19 - `check_tree.ts`

`deno task check`'s type step was ONE entry point (`deno check relay/peer/dev_check.ts`) and `deno test`
loads only what its 189 test files import. Measured that night: **54 of the 440 `.ts`/`.tsx` this tree owns
were reached by neither** - `loombot/main.ts` (the daemon's own binary), `loom/repl/js_repl.ts` (the program
every repl child runs), the spawned fixtures, the MCP servers, the hand-run tools, the `loadTools`
payloads. `tools/check_tree.ts` (commit `23d4280`) replaced reachability with "every file is a ROOT of one
`deno check`": 437 roots, 9.6 s warm, ~1.5% of a 691 s gate.

- Two files are excluded BY NAME, each with its reason, and both are plain JavaScript in a `.ts` file that
  `loadTools` dynamically imports (`loom/library/browser-for-online-tasks/{chrome,safari}.ts`).
  `tests/check_tree_test.ts` asserts each exclusion still exists and still FAILS `deno check`, so one that
  becomes checkable turns the suite red instead of rotting.
- `deno.json`'s own `exclude` is the STRONGER hole: naming a file under an excluded directory as a `deno
  check` argument answers `Warning No matching files found` and EXITS 0. `gym/harbor` (19 `.ts`) is
  excluded on purpose; `deno task typecheck --explain` prints every skip with its size.
- What is still uncovered, said out loud: no `.js` is type-checked by anything (`client/*.js` is the built
  page), and `relay/peer/client.ts` has a reader in the OTHER repository's bundle and none here.

## The two hooks (`tools/hooks/`, `deno task hooks:install`)

- **`pre-commit`**: the same bytes in loom and in loom-hq (`cmp` says identical, 2026-10-19). It judges
  `git diff --cached` and nothing else, so one unformatted file elsewhere in the tree cannot latch it; it
  APPLIES `deno fmt` to the staged files and re-stages them (only `deno lint` can refuse a commit); it
  never reads a `deno.json`, deno resolves the config from the paths it is handed. Its known limit, stated
  in the file: `deno fmt` reads the WORKING TREE, so a file staged half-way (`git add -p`) is committed
  WHOLE.
- **`pre-push`**: gates only when `refs/heads/main` is among the refs, then runs the whole `deno task
  check` - the only place on this box that runs the full suite locally, and it must be the only one (two
  suites at once make the gate red on tests that are fine). A run that dies with exit 139 buys exactly ONE
  more attempt and then prints `THE GATE COULD NOT RUN` - no summary line is NOT a verdict. The two repos'
  `pre-push` files DIFFER (`diff` on line 2 today); only `pre-commit` is the shared one.
- Both hooks' own help text, and `deno.json`'s `hooks:install` description, still quote the gate WITHOUT
  the new `check_tree.ts` step. That is this directory's own small staleness, not a behaviour.

## The release and package tools are outside the gate, and they cost disk

- `deno task check` runs neither `tools/package.ts` nor `tools/release_r2.ts`: a removed CLI flag or a
  renamed artifact survives there for weeks (it did - four flags loombot had refused for two weeks). **When a
  flag is removed, grep the release path too.**
- Each release run leaves a ~718 MB `loom-release-<hex>` under the run scratch; eleven of them took this
  box to 99% full. `tools/disk_gate.ts` runs inside `deno task test:all` and REFUSES below 4 GiB free in ~1 s
  (`LOOM_TEST_MIN_FREE_MB`) - so a gate that came back suspiciously fast did not run the suite, and a red
  gate can be the disk rather than the code. Check `df -h /System/Volumes/Data` before hunting a bug.
- Verification is only worth what its SET is worth: `release_r2` shipped a release whose `SHA256SUMS` was
  never uploaded because the upload list and the verify list were the same filtered list, and Cloudflare
  caches a 404 - re-fetch with a cache-busting query. A re-cut tag replaces same-named assets and leaves
  the old ones; **timestamps are the only thing that tells the batches apart**.

## Adding a tool adds rows to the gate

`deno task audit:lists` (`tools/list_audit.ts`) fails on an unjudged duplicate list/union, and it must be
run **on the branch that adds the tool** - `tools/library_inventory.ts` was written, merged and shipped RED
in three rows of its own file (a copy of `ENTRY_FILES`, a copied extension set, a shadow-union) because the
gate belonged to the previous card. Derive the union from the list the report enumerates, and import the
shared constants.

`tools/prose_paths.ts` is deliberately a REPORT, not a gate: most of the ~33 absent paths it finds in
comments MUST stay absent (dated records, fixture names, `git show <sha>:<path>`). A report that names its
own examples must exclude them (`NAMES_THE_EXAMPLES` in `prose_paths.ts`, for the same reason). Three
readings of the same command on the same day differ (the tool's header says 1257 comment sites / 31
absent, the entry beside it says 1279 / 32, tonight's run says **1285 / 33**) - quote the reading, with the
command, and never the rounded memory of one.

## `tools/test_changed.ts` IS `deno task test`, and its failures are silent

`deno task test` (and its old name, `test:changed`) selects the tests a change can REACH (value edges decide
RUN, type edges decide CHECK); `--list` prints the set and spawns nothing, `--all` runs the whole suite, and a
named file runs that file. SINCE 2026-11-08 IT IS THE DEFAULT (card `t20261108-042014-c746`), because the old
default — the whole suite — was what three lanes kept running against instruction. So it prints, before it runs:
the changed files, the tests chosen, and **every changed source no test reaches**; and after the run, one line:
`N test files in the tree, M ran, K changed sources unreached`. It FALLS BACK to `test:all` and says why when
it cannot select (no git, no baseline, a path outside `loom/ tests/ tools/ client/ shared/ relay/ loombot/ cli/`,
or a change to `deno.json` / `run_tests.ts` / the tool itself). Over-selection is slow and under-selection is a
break nobody sees, so a change to the ruler is measured in a worktree with a pristine `git show main:…` copy and
an explicit `changed` set, and the before/after must be the same input. It under-selects by design (bare
specifiers, data files with no `SUPPORT_MAP` entry, `deno.json`), which is why `deno task test:all` is still the
gate before a push - and `deno task fast`, the old alias, is DELETED, not renamed.

## The sibling repo, from here

`relay/worker/**` and every rig that drove it live in `loom-hq/apps/loom-relay/` now
(`tools/dev_stack.ts` there, `DEV_STACK.md`, its own test suite). `grep -rn relay/worker tools/` returns
nothing today, and any entry that still sends you to `relay/worker/…` is sending you to the other repo.
`tools/page_build.ts` writes `loombot/page_assets.json` and nothing else (`ARTIFACT_PATH`); the
`relay/worker/remote_assets.json` an older entry names is not built here any more.
`tools/account_e2e.ts` is the one rig that drives the ACCOUNT app across the seam: `--account` (the sibling
checkout), `--origin` (a stack somebody else runs), `--port`/`--persist` (the server it starts itself),
`--workdir` (a throwaway scope - it never writes `~/.loom`). Its header says what it cannot prove; read it
before quoting a run as evidence.
Its `wrangler dev` teardown is `loom/devserver.ts`'s `stopDevServer`, and so is `relay/peer/dev_check.ts`'s:
`wrangler dev` is a node supervisor + esbuild + the workerd that binds, and killing the workerd alone lets
the supervisor start another on the same port (MEASURED 2026-11-08: 8787 still bound after two kills), so a
one-pid teardown reports success over a port that is still answering. The function walks the tree
PARENTS-FIRST (the opposite of `loom/proctree.ts`, and for that reason), escalates to SIGKILL, takes a
marker for a member that has been reparented, and only answers once the port refuses a connection.

## Before calling a change here done

1. `deno fmt <file>` BEFORE `git add` - the pre-commit hook applies fmt to staged files and re-stages, and a
   hand-aligned table in a staged `.md` is what that hook rewrites.
2. `deno task test` (never `test:all` from an agent), plus the tool's own test where it has one
   (`tests/check_tree_test.ts`, `tests/list_audit_test.ts`, `tests/test_changed_test.ts`, `tests/disk_gate_test.ts`,
   `tests/client_build_test.ts`, `tests/package_test.ts`, `tests/trace_upload_test.ts`, `tests/smoke_test.ts`).
3. For a hook, prove it with the stub-`deno`-on-PATH harness (four cases: non-main ref, main + 0, main +
   non-zero, empty stdin) - never with a real `git push`.
4. A new file under `tools/` is type-checked by `deno task check` whether or not anything imports it; it is
   RUN by nothing unless you give it a task or a README line.

## Verified stale tonight (kept as entries, corrected here)

- `hand-run-rigs-are-not-dead-code`'s evidence column: `stream_live_check.ts` "cited in docs" and
  `viewer_page_probe.ts` "cited in docs/release.md" - no file outside `tools/` names either, with or
  without the `.ts` (2026-10-19).
- `relay-phone-scroll-jump`: every module it names is gone - `loombot/web_page_js.ts`, `loombot/web_page_html.ts`,
  `loombot/web_shell_css.ts`, `loombot/web_panel_css.ts` - the scroll logic lives in `client/panel.js` and
  `shared/*.ts` now.
- `packaging-loom-artifacts`: the `TIMINGS` line it says a new test must add lived in `tools/lanes.ts`,
  deleted 2026-10-01 with `lane:time`; there is no lane table any more.
- `loom-test-lanes`, `loom-suite-slow-tail`, `agents-run-fast-not-the-gate` quote `deno task check` without
  the `check_tree.ts` step added 2026-10-19.
- `phone-page-on-the-account-origin`: `tools/page_build.ts` no longer builds `relay/worker/remote_assets.json`.

## `census:state-lines` - a state line against the folder it sits in (2026-10-20)

    deno task census:state-lines -- ~/Workspace/loombot-ai/loom-hq

A REPORT, not a gate, for the same measured reason as `paths:prose`: an entry under `merged/` KEEPS its
pre-merge record ("Was: open, small"), so most of what a guard would fail on must stay. Built for card
t20261020-033331-46a8, whose first deliverable was a NUMBER rather than a fix. Measured over loom-hq's
427 markdown files: **125 carry a state line** (98 heading-form, 27 plain-line, no overlap); of the 98
heading-form, 95 sit in a folder named `open`/`merged`/`deferred` and **THREE contradict it** -
`features/open/dev-only-remote-restart.md` (BUILT and shipped, "nothing outstanding") and
`bugs/merged/compaction-durable-half-eats-the-ttl.md` (OPEN, under a FIXED banner). Two more rows are
`findings/` files with a live OPEN - a folder `docs/tracking/README.md` never mentions - and one is
`features/open/team-libraries.md`, whose `NOT A PRODUCT` has no folder named for it. LOOM-HQ IS NOT IN
THIS REPO and nothing about it is committed here (a snapshot of a tree outside this repo is a fossil):
the numbers live in this paragraph and in the card, and
`~/.loom/library/loom-hq-tracking-state-vs-folder` carries what loom-hq's own guard already checks and
the three ways it is blind.
