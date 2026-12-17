# `tests/` — the suite

`deno task check` runs the lot (`fmt --check`, `lint`, then `deno test -A`). Everything here is
hermetic: no test calls a real provider, and the ones that spawn a process spawn `deno` from a fixture —
plus `bash` under a pty, and one gym case suite whose scorer is python by design (it reports its skip when
`python3` is missing). `no_python_test.ts` is the guard that holds that line.

## Selecting the tests to run

**`deno task test:changed` while you work, `deno task check` before you commit.** It runs the tests a change
can REACH, selected STATICALLY: the files `git status --porcelain` reports (so uncommitted and untracked
ones count — a module you just wrote is in the set) plus the diff against `origin/main`, and then every
test file that TRANSITIVELY imports one of them. A changed test file selects itself, and everything that
imports it. `tools/test_changed.ts` is the whole of it, and it prints the set and its size before it runs
anything.

**It makes no promise, which is the point.** The selection optimizes the inner loop only: impact is
approximate, since a test can break through a subprocess, a CLI invocation or a data fixture it never
imports, and `deno.json` is not an import edge at all. `deno task test:all` — the full suite — is the gate,
and it is what `deno task check` runs (`deno task test` is the selection itself, and prints what it chose). A set that comes out large is run EXACTLY as it is, and said out
loud.

**Adding a test file costs nothing now.** There is no table to add a row to, no duration to measure and no
lane to pick: a new file is in the graph the day it exists, and the old design's tax — time the file on an
idle machine, paste the number in, or a guard test fails — went with `tools/lanes.ts`. What makes a test
SLOW is a CLOCK, not compilation: sleeping, spawning, retrying. That is why nothing here records a
duration, and why `tests/test_changed_test.ts` can assert the selection instead of a timing.

## The 2026-10-10 split of `loombot_disk_history_and_push_test.ts`

That file is gone, and the sentence in its header — `Separate causes, one report, so they are pinned
together` — is retired with it. It had grown to 4736 lines and 80 `Deno.test` in two worlds that shared
nothing but a preamble: its first 1052 lines (13 tests) were the disk half of the 2026-09-21 report
(registry projection, the push loop, panel order, the page route, against a real loombot), and the rest
was the fake-DOM page suite — markdown, images, tabs, the composer — which the name (`_and_push`)
described 6 of. It is now five test files over two fixtures, 80 tests unchanged:
`loombot_disk_history_test.ts` (13), `web_conversation_test.ts` (16), `web_markdown_test.ts` (19),
`web_app_test.ts` (19), `web_status_test.ts` (13), with `fixtures/loombot_page.ts` (the fake DOM and the
13 helpers that were scattered among the web tests) and `fixtures/loombot_registry.ts` (`fixture`,
`withServer`, `SCOPE`, the CLI-written conversations).

**The file itself is gone now (2026-10-10).** The split COPIED rather than moved, so it stayed on with 80
of its 81 tests byte-identical to a copy in one of the five — and a change to one page file went on
selecting all 81 of them. Those 80 came off it first (commit `ffddc7b`), which left the one test no other
file had: `web top row: open-in-a-new-tab is one real link to the app on screen, hide beside it, and no tab
carries an arrow` — page markup, needing no disk fixture. It moved into `web_app_test.ts` (now 20 tests),
the file is deleted, and no test name was lost: the set of names the suite registers is unchanged. (That
one name has since changed with the thing it tested: the panel's ↗ item was deleted on 2026-10-24 (card
t20261024-open-in-tab), so the test is now `web top row: the apps menu is the apps and Hide, no tab carries
an arrow, and nothing there opens a tab`.)

**Why `pinned together` stopped being a reason, measured.** This checkout is 143 commits ahead of
`origin/main`, so `deno task test:changed` selects 114 of 159 test files whatever changes and cannot
show the reach of anything; the probe below was run in a CLONE whose `origin/main` IS its own HEAD, with
exactly one file changed. A page-only change (`client/panel.js`) selected 10 test files and 226
tests, the whole 80-test file among them; after the split the same probe selects 13 files and 213 tests —
the nine page tests, the four `web_*_test.ts`, and NOT `loombot_disk_history_test.ts`. A registry-only
change selects 380 tests before and 342 after.

**The rule that makes that hold.** `loombot/web.ts` is a BARREL: it re-exports `WebItem` and
`projectRich` (which live in `loombot/web_items.ts`) ALONGSIDE `PANEL_JS`, `PAGE` and the CSS. Importing a
TYPE through the barrel put a test file on the import graph of the page script — which is how the disk
tests were being selected by a page change at all — so the disk half and `fixtures/loombot_registry.ts`
take `WebItem` from `loombot/web_items.ts`. A shared fixture is placed by the same reasoning: a name the
disk tests need must not come from a module that reaches the page.

| File                                                                                                                                          | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rollout_surface_test.ts`                                                                                                                     | The big one — the agent loop end to end through a scripted provider: promotion, the value contract, `help(x)`, the library, budgets, compaction, prompt guards. Split from `rollout_test.ts`: the verb surface, the value contract, `help(x)`, budgets, compaction, prompt guards.                                                                                                                                                            |
| `rollout_e2e_agent_test.ts`                                                                                                                   | The agent loop end to end through a scripted provider: delegation, worker lifecycle, handoffs.                                                                                                                                                                                                                                                                                                                                                |
| `rollout_e2e_repl_test.ts`                                                                                                                    | The repl end to end: promotion, concurrent execs, the value contract under load.                                                                                                                                                                                                                                                                                                                                                              |
| `rollout_batch_shell_test.ts`                                                                                                                 | Batched execs and shell workers — promotion races and what a live worker does to `idle`.                                                                                                                                                                                                                                                                                                                                                      |
| `worker_core_test.ts`                                                                                                                         | `InputQueue` and `OutputBuffer` in isolation: lost wakes, drain semantics, spill, image caps.                                                                                                                                                                                                                                                                                                                                                 |
| `mcp_test.ts`                                                                                                                                 | The MCP client against a real stdio server (`fixtures/mini_mcp_server.ts`), plus mount cleanup on failure and a tool call's idle limit and ceiling (`fixtures/progress_mcp_server.ts`).                                                                                                                                                                                                                                                       |
| `docspec_test.ts`                                                                                                                             | `docSpecs` — JSDoc and TS types read out of a MOUNTED module's source, and the scope check on the path.                                                                                                                                                                                                                                                                                                                                       |
| `zod_test.ts`                                                                                                                                 | That the repl session's pinned zod version equals `deno.json`'s. It pins its own because no config reaches that process.                                                                                                                                                                                                                                                                                                                      |
| `bedrock_no_real_aws_test.ts`                                                                                                                 | Where a bedrock client built in a given condition WOULD send, with a handler that records the target and throws: the ambient endpoint is a dead loopback, `withFakeAws(null)` keeps it, a window still points at its own server — and an escaping request fails the assertion instead of reaching the service.                                                                                                                                |
| `disk_gate_test.ts`                                                                                                                           | The pre-run disk gate: `freeMb` reads `df -kP`, a threshold the volume cannot meet is REFUSED in ONE line naming the disk and `os error 28`, the worst path decides, and the threshold is `LOOM_TEST_MIN_FREE_MB`.                                                                                                                                                                                                                            |
| `bedrock_shape_test.ts`                                                                                                                       | The Converse mapping offline: cache points, grouped `toolResult`s, image bytes, empty turns.                                                                                                                                                                                                                                                                                                                                                  |
| `reasoning_only_turn_test.ts`                                                                                                                 | A turn whose reasoning ran into the output cap (`ReasoningOnlyTurn`): the three parsers name that case and no other, the agent re-sends it once and completes, and a model that does it every time fails after `REASONING_RETRIES + 1` attempts.                                                                                                                                                                                              |
| `openai_shape_test.ts`                                                                                                                        | `toMessages` as a function: block arrays → `image_url`, tool_calls passing through untouched, an image riding inside a `tool` message.                                                                                                                                                                                                                                                                                                        |
| `openai_wire_test.ts`                                                                                                                         | The same provider through a real socket (`Deno.serve`): the request body it sent, `tools`/`tool_choice`, the response parsed back, abort.                                                                                                                                                                                                                                                                                                     |
| `live/openai.ts`                                                                                                                              | The two shapes `providers/openai.ts` marks UNVERIFIED, asked of a REAL server: a text-only message as a one-element parts array, and an assistant tool-only turn with `content: ""`. **Skipped unless `LOOM_LIVE_OPENAI=MODEL@URL` is set** — no fake server can answer it, since a fake accepts whatever it is sent. Raw `fetch`, not the provider, because the provider does not send these shapes.                                         |
| `factory_test.ts`                                                                                                                             | The provider spec parse: `openai:MODEL@URL` split on the FIRST `@`, the env-var fallback, half a spec refused, and the (model, baseUrl) wiring end to end.                                                                                                                                                                                                                                                                                    |
| `aws_creds_test.ts`                                                                                                                           | Credentials and region resolving through the AWS SDK's chain — env, static profile keys, and a loud failure.                                                                                                                                                                                                                                                                                                                                  |
| `main_test.ts`                                                                                                                                | `--help` against the constants it quotes, and that no provider SDK is statically imported.                                                                                                                                                                                                                                                                                                                                                    |
| `sessions_test.ts`                                                                                                                            | Durable conversations: save, resume, prune.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `status_test.ts` / `status_tree_test.ts`                                                                                                      | The derived worker status, and the tree the driver renders from it.                                                                                                                                                                                                                                                                                                                                                                           |
| `compact_test.ts`                                                                                                                             | `safeCut` / `applyCompaction` arithmetic, including the guards from a measured run.                                                                                                                                                                                                                                                                                                                                                           |
| `library_test.ts`                                                                                                                             | The prompt's library section: depth-1 listing, roots named, nested entries NOT listed.                                                                                                                                                                                                                                                                                                                                                        |
| `library_entry_conservation_test.ts`                                                                                                          | THE RENAME'S SILENT FAILURE (card `t20261108-193153-57a1`): every folder holding a `README.md` must come back from `search` as an ENTRY, the count is printed per root, and no `.md` may open with front matter under a name no reader treats as one. A half-renamed library loses entries with no error anywhere, which is why this reads the tree from two directions.                                                                      |
| `search_long_query_test.ts`                                                                                                                   | `LONG_QUERY`: a long word query (a pasted chat transcript) ranks the entry whose front matter is about it first, not a long chatty body; a short query still finds a body-only word; a long query keeps only its first and last words.                                                                                                                                                                                                        |
| `entry_file_gate_test.ts`                                                                                                                     | The retired entry-file name, planted back and caught — as a FILE NAME (the half-renamed folder) and inside a LINE — plus the exclusions that make the green mean something, and `as_of` required of every entry file.                                                                                                                                                                                                                         |
| `description_gate_test.ts`                                                                                                                    | The rule that replaced a file name's selection job: a `description` must read as WHEN TO READ the entry. One case per shape (English trigger first, a Chinese opening, a Chinese clause ending in the verb), and a title, a status word and a summary refused.                                                                                                                                                                                |
| `global_update_test.ts`                                                                                                                       | `allowGlobalUpdate` through BOTH doors — the CLI as a subprocess and `new Rollout({...})` in process — asserting each gives the same write grant AND the same prompt sentence. The two defaulted opposite ways (CLI granted by omission, Rollout denied) and each half was pinned in a different file, so the split was invisible.                                                                                                            |
| `sandbox_test.ts`                                                                                                                             | The capability flag — what a repl can and cannot reach with `allowSh` off.                                                                                                                                                                                                                                                                                                                                                                    |
| `transcript_test.ts` / `tui_layout_test.ts` / `height_test.tsx` / `editor_test.ts` / `menu_test.ts` / `commands_test.ts` / `markdown_test.ts` | The terminal driver: projection, layout, the line editor, slash commands, markdown→ANSI.                                                                                                                                                                                                                                                                                                                                                      |
| `suspend_test.ts`                                                                                                                             | Ctrl-Z / `fg`: that the live region is erased BEFORE the stop. Simulates `log-update` + `eraseLines` and reads the order out of `tui.tsx`, so it goes red if the clear moves back to the resume path — the duplicated-frame bug.                                                                                                                                                                                                              |
| `tui_overlay_pty_test.ts`                                                                                                                     | The overlay on a REAL terminal: `/jobs` then `q` gives the conversation back row for row, the prompt does not move, and output that arrived while it was up reaches the log. Drives loom under a real pty (macOS `script(1)`, `stty` for the size) and reads the screen with `@xterm/headless`, whose alternate screen is real — pyte had none, which is how the regression shipped. No interpreter; skipped loudly without that pty dialect. |
| `ink.tsx`                                                                                                                                     | Not a test — the helper that renders an ink component and counts the rows it drew, without a terminal.                                                                                                                                                                                                                                                                                                                                        |
| `fixtures/`                                                                                                                                   | `mini_mcp_server.ts` — a real MCP server over stdio, no SDK; `http_mcp_server.ts` — one over Streamable HTTP; `tui_pty.ts` — loom under a real pty, screen read by xterm.                                                                                                                                                                                                                                                                     |

`retry_test.ts` was **deleted on 2026-09-14** along with `fetchWithRetry`: both SDKs retry now, and
`providers/retry.ts` holds only the policy numbers.

## Two gates that are not tests: the entry-file name, and the description

`deno task check` runs both before the suite, and each exits non-zero with a list rather than a count.

- **`tools/entry_file_gate.ts`** — the entry file's name is `README.md` (card `t20261108-193153-57a1`) and
  this REFUSES the two names it replaced anywhere in this tree or in `loom-hq` — as a file name and inside a
  line: every reader decides "is this folder an entry?" by that name, so a folder whose file was not renamed
  stops being found with no error at all. It also refuses an entry file with no `as_of`, which is required of
  every entry now. Its needle is assembled, the same way `tools/retired_name_gate.ts`'s is, so it needs no
  exemption for its own source — and the skip lists are that gate's, imported, so the two cannot drift.
- **`tools/description_gate.ts`** — the file name used to select `SKILL` versus `MEMORY` for a reader, and the
  rename gave that job to `description`. So a `description` must OPEN with a when-to-read trigger; a title, a
  status word or a summary of the contents selects nothing and is refused. `probes` and `_removed` are not
  judged, for the readers' own documented scopes.

## Dead branches: `deno task probes` and `deno task coverage`

**WE KEEP NO COMPATIBILITY FOR OUR OWN PREVIOUS VERSIONS** - the page, its bundle and the daemon ship together,
so a probe for an older one of ours is a branch nothing can reach (`client/AGENT.md` carries the rule and the
evening it cost). Two tools make that visible, and neither is `deno task test` (the changed-only selection -
most of the tree is not in that run):

- **`deno task probes`** (`tools/probe_gate.ts`, seconds) FAILS on a tombstone: a `typeof X.y === "function"` check
  on our own surface that no deployment can answer false. It greens a BROWSER API (`document`, `visualViewport`,
  `addEventListener`), an optional capability our own source declares (`removeItem?`, a door with no `press` - the
  proof is re-read every run), and a probe whose comment names the deployment AND whose operand a test mentions.
  `--explain` prints every probe in `client/`, `relay/`, `loombot/` with the file and line the verdict came from.
- **`deno task coverage`** (`tools/coverage.ts`, the whole suite) reports, per file, the lines the suite never
  executed, the BRANCH ARMS first - an arm lcov's `BRDA` says was taken zero times, or the body of an arm whose
  header ran - with error/refusal paths counted apart from them, and `probe-arm` on an arm whose header line is a
  `typeof` probe. That is the tombstone's signature: the guard runs, one arm never does. The full report goes to
  `.loom/coverage/dead-branches.md`. It runs BY HAND ONLY - not on a push, because a 6,561-line report has no
  reader (2026-11-08: the push-time workflow was deleted for that reason) - and NOT as the judge: `deno test --coverage` inflates a synchronous loop 5-6x (measured 2026-11-08), and
  three assertions here are wall-clock bounds the instrumented full run failed while the plain one passed.

**A test for either must red.** `tests/probe_gate_test.ts` puts the deleted `probeLink` fallback back and watches
the gate refuse it, and `tests/coverage_report_test.ts` pins the classification on synthetic lcov - a gate that is
only ever green has proved nothing.

## Conventions worth knowing before adding one

- **A test that cannot fail is worse than no test.** Several here exist because an earlier version
  passed while proving nothing: a `'\n'` inside a TS template literal became a real newline, the exec
  died on a SyntaxError, and the parse-error report echoed the submitted source — which contained the
  success sentinel. So a test whose body travels through a template literal uses
  `String.fromCharCode(10)`, and asserts the check **ran** (`!metaText(...).includes("error")`) before
  asserting what it found.
- **Falsify a new guard.** Break the thing on purpose, watch the test fail, put it back. Two guards in
  here were committed green against code that was already broken.
- **Assert on prompt prose with `flat()`.** The system prompt is wrapped Markdown, so a sentence
  contains newlines and a plain `includes` of it fails on text that says exactly that.
- **`agentSaw(transcript)`** is what the model was actually shown — use it rather than reaching into
  message shapes, since a value arrives as a tool result or as a `[loom] repl:` message depending only
  on timing.
