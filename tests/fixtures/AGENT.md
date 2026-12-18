---
name: fixtures
description: Read before adding, editing or deleting a file under tests/fixtures - most of these modules are SPAWNED rather than imported (twelve of the twenty-six have no importer at all), and every trap here fails far from its subject (a fake missing a field a real object has, a window lock that is per-file instead of per-process, an awaited side effect that lands after its siblings, a teardown that outruns its child).
as_of: 2026-10-19
---

# `tests/fixtures/` — the harness the suite spawns

35 files: 32 `.ts` modules, one data fixture (`notices-stale-20260926.jsonl`, read by
`tests/loombot_notices_test.ts`), one `.js` stub and this file (counted 2026-11-08). `tests/AGENT.md`
carries the map line for this directory; THIS file is the part the map cannot say — who actually uses each
file, and which traps have already cost a night.

## A fixture here is usually SPAWNED, not imported

TWELVE of the twenty-six `.ts` files have **no importer anywhere in the repo** (measured 2026-10-19,
`git grep -n <basename>` over the whole tree with the extension AND without it). They are children of a
test, so no `import` edge exists and the test that uses one names it as a PATH:

| fixture                                          | the spawn site                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `aws_window_probe_a.ts`, `aws_window_probe_b.ts` | `tests/env_isolation_test.ts:204` spawns `deno test -A --no-check --parallel` over the pair     |
| `mini_mcp_server.ts`                             | `tests/mcp_test.ts:13`, `tests/run_layout_test.ts:251`                                          |
| `half_mcp_server.ts`                             | `tests/mcp_test.ts:594`                                                                         |
| `deaf_mcp_server.ts`                             | `tests/mcp_test.ts:513`                                                                         |
| `progress_mcp_server.ts`                         | `tests/mcp_test.ts:2299`                                                                        |
| `pushing_mcp_server.ts`                          | `tests/mcp_notify_test.ts:6`                                                                    |
| `who_mcp_server.ts`                              | `tests/mcp_owner_test.ts:25`                                                                    |
| `fake_slack_mcp.ts`                              | `tests/channel_mcp_test.ts:34`                                                                  |
| `git_leak_probe.ts`                              | `tests/git_fixture_test.ts:37`                                                                  |
| `shutdown_closed_stdout.ts`                      | `tests/shutdown_cascade_test.ts:255`                                                            |
| `trace_crash_run.ts`                             | `tests/run_layout_test.ts:635`                                                                  |
| `repl_close_linger.ts`                           | `tests/hang_backstop_test.ts:1666`                                                              |
| `pty_watch.ts`                                   | `tests/fixtures/tui_pty.ts` `spawnWatch` — a FIXTURE spawning a fixture, on purpose             |
| `pty_subject.ts`                                 | `tests/pty_reap_test.ts` `runSubject`: a whole test process, so SIGKILL can be the subject      |
| `respawn_dev.ts`                                 | `tests/devserver_stop_test.ts` — a fake `wrangler dev`: a supervisor that respawns its listener |

**FIND A FIXTURE'S USERS BY GREPPING THE BASENAME, NOT THE PATH.** `tests/hang_backstop_test.ts:1666`
spawns `repl_close_linger.ts` as `join(REPO, "tests", "fixtures", "repl_close_linger.ts")`, so a grep for
the path `tests/fixtures/repl_close_linger.ts` finds **nothing** and the file reads as dead. The other
fourteen are imported by name (`./fixtures/<file>.ts`); several are named by the test that guards them and
by nothing else, so `git grep -l <basename>` is the measurement and any sentence about "who uses this
fixture" is not.

## What the gate does and does not see

`deno task check` is `fmt --check && lint && check_tree && test` (`deno.json:11`), and
`tools/check_tree.ts` hands **every** `.ts` in the tree to `deno check` as a ROOT — so a spawned fixture
that nothing imports IS type-checked by the full gate. That is the hole card 592b closed on 2026-10-19:
before it, `deno check` was handed ONE entry point (`relay/peer/main.ts`) and **12 of these files were
reached by neither** it nor `deno test` (which loads a fixture only through its importer), and a fixture
could name a path that exists in no tree and red nothing. What no gate sees is a fixture's REACHABILITY:
nothing reds when a fixture's last caller is deleted. The tell is a second copy in the repo the subject
moved to; the check is `deno check <the file itself>`.

## The traps, each one's own measurement

- **An awaited side effect in a fixture lands AFTER its siblings.** `board_page_board.ts:36,41` makes its
  temp dir with `makeTempDirSync` and pushes `--board` on `Deno.args` at module load, because
  `loom/library/task-board/rules.ts` reads argv WHEN IT LOADS and a module body runs only up to its first
  `await`. An awaited push loses that race silently: the rules fall back to a `board/` that is not there
  and the frame comes back EMPTY and errorless. `board_mcp.ts:65` buys the same ordering with
  `await import(...)`.
- **A module-level lock is a lock PER FILE.** `deno test --parallel` gives each test FILE its own isolate
  but ONE environment, so a promise chain declared in a module excludes nothing between two files. There is
  ONE implementation here: `env_window.ts:66` `takeEnvWindow(resource, label)` — a `mkdirSync` in TMPDIR
  named for `Deno.pid` AND the resource, with a heartbeat and `STALE_MS` 60s (`env_window.ts:36`).
  `fake_rejecting_providers.ts:348` calls `takeEnvWindow("aws", "withFakeAws")` inside its own promise
  chain. Do not write your own in a fixture's module scope: that is the bug, not the cure.
- **A fake that DISCARDS a field a real object has fails inside the page.** `loombot_page.ts:652-661`
  (`FakeWS.url`) exists because `client/conversation.js` reads `new URL(ws.url).pathname`; the failure it
  caused named a socket's URL in a test about deleted sessions.
- **The fake DOM dispatches NOTHING when a document is written.** `document.open()`/`write()`/`close()`
  resets the scroll position and a browser reports that as a scroll event — the fake DOM does not, so the
  rig fires it by hand (`second.body.scrollHeight = …; second.scrollY(0); second.win("scroll")`). There are
  TWO fake DOMs: `loombot_page.ts` and the inline one in `tests/web_app_test.ts` / `tests/loombot_panel_test.ts`.
- **A teardown must wait for the CHILD, not its wrapper.** `tui_pty.ts` allocates the pty with macOS
  `script -q …`, so the process the test holds is `script` while the child is loom: `close()` returned in
  1-2 ms with the child still running, and the caller's next statement — `Deno.remove(dir, {recursive:true})`
  — became a 1-in-2000 `Directory not empty (os error 66)`. The fix (`3e04dde`) captures the pids on the pty
  DEVICE before the kill and waits for them to exit (`tui_pty.ts:545,632`, with the SIGCONT at half the grace
  for a child stopped on purpose).
- **…and `tests/spawned.ts:55` `killTree` still does NOT wait for the DESCENDANTS to disappear.** It
  collects them before the kill, SIGKILLs them and reaps the child it holds — a caller that removes a
  directory right after can still race an in-flight write. Known, reported, not repaired.
- **The screen is at `viewportY`, not at 0.** `tui_pty.ts:350` (`const top = buffer.viewportY`): a headless
  xterm's `getLine(y)` indexes the whole BUFFER including scrollback, so reading from 0 reports a window one
  scroll behind. pyte's `display` WAS the visible screen, which is why a port gets this silently wrong and
  only after something scrolls.
- **A pty fixture wants to be an imported MODULE, not a JSON-over-stdout subprocess**, and its tests need
  `sanitizeResources: false` — a pty holds fds the resource sanitiser counts as leaks.
- **No python.** `tests/no_python_test.ts` walks `tests/` and fails on a `.py` file OR on any test or
  fixture naming python as a command (comments stripped first; the gym scorers are allowed by name). A new
  fixture is a Deno program, spawned as `deno run -A <file>`.

## The relay fakes exist TWICE, in two repos

`loom-hq/apps/loom-relay/tests/fixtures/` holds `relay_fakes.ts`, `relay_peer_fakes.ts` and
`relay_worker_fakes.ts`. loom's own `relay_fakes.ts` and `relay_peer_fakes.ts` are LIVE here (six loom test
files import `relay_fakes.ts`, three import `relay_peer_fakes.ts`), so neither is a relic — but they ARE copies, and the third one's fate is the rule:
**loom's `relay_worker_fakes.ts` was DELETED on 2026-10-19 (`9a46327`)** because only loom-hq's copy had
importers. Ask which copy has a CALLER before touching either, and never write into loom-hq from here.

## Before you call a change here done

- **`deno task typecheck`** (`tools/check_tree.ts`) — the only thing that sees a fixture nothing imports.
- **The spawning test file, whole**: `deno test -A tests/<file>`. A fixture is exercised only through its
  spawn site, and a `--filter` hides races inside the file.
- **`deno test -A tests/no_python_test.ts`** after adding a fixture, and
  **`deno test -A tests/env_isolation_test.ts`** after touching anything that writes `Deno.env` (it spawns
  the `aws_window_probe` pair).
- **If the fixture drives the SERVED page** (that is, you changed something under `client/`):
  `deno task build` and commit `loombot/page_assets.json` — `tests/loombot_page_assets_test.ts` rebuilds
  and compares it byte for byte.
- `deno fmt --check tests/fixtures && deno lint tests/fixtures`.

## Refuted or drifted on 2026-10-19

Each was checked against the tree, not against another entry.

- **`porting-python-fixtures-to-deno` — REFUTED for this directory.** The six `*_mcp_server.py` it ported
  are GONE (`find tests -name "*.py"` is empty) and `tests/no_python_test.ts` now fails any new one. Its
  only `path` evidence is the glob `tests/fixtures/*_mcp_server.py`, which the inventory accepts because the
  DIRECTORY exists — **an entry standing in this area by a path that does not exist** (the
  glob-checked-by-its-directory class, third sighting). What survives has no code here: Python's spaced JSON
  (still asserted literally by `tests/mcp_test.ts:150`), code-point vs code-unit escaping, and Deno's
  ~200 ms slower child startup moving a delta assertion. LEFT, as a technique.
- **`rewrite-scroll-event-vs-atbottom` — REFUTED in address, one line salvaged.** Its addresses are all
  gone: `loombot/web_panel_js.ts` (DELETED; the guard lives in `client/panel.js:3486-3494`),
  `relay/peer/main.ts` (DELETED 2026-10-19, which takes the whole `document.open()`-rewrite half with it),
  `tests/loombot_disk_history_and_push_test.ts` (does not exist), and commit `0a03903` (not an object in this
  repo — the branch was never pushed). The surviving line is in the traps above.
- **`a-file-nothing-imports-passes-every-gate` and `relay-worker-decisions` LEFT THIS AREA TONIGHT, and that
  is the count.** Both had `tests/fixtures/relay_worker_fakes.ts` as their FIRST path token; `9a46327`
  deleted that file and the inventory dropped them to `basename`, so this area reads **8** today where it
  read **9** at `9a46327^`. The first entry says so itself: "`library:inventory` went 4 -> 5 unjudged the
  moment `relay_client_fakes.ts` went, and `relay-worker-decisions` fell from `path` to `basename` on the
  strength of a path that survived." Neither belongs here: one is a repo-wide property whose fix is
  `tools/check_tree.ts`, the other is loom-hq's relay Worker.
- **CONFIRMED, and the rule is now in the fixture's own comment**: `xterm-headless-screen-is-a-viewport`
  (`tui_pty.ts:341-350` states it), `teardown-must-wait-for-the-child` (`3e04dde` is in this history and the
  wait is there), and `an-awaited-module-body-lands-after-its-siblings` (`board_page_board.ts`'s header
  states the rule; `board_mcp.ts:65` is the other form).
- **`deno-parallel-test-isolates` — MOVED, with its address corrected**: the lock it describes as living in
  `fake_rejecting_providers.ts` (`takeWindow`/`release`) is now `env_window.ts`'s `takeEnvWindow`, which that
  file's own header says was extracted "so there is ONE implementation".
- **`loom-page-tests` — MOVED for its fixture half** (`loombot_page.ts`'s `runPage` and `FakeWS.url`). The
  three bundles it tabulates are `tests/page_script.ts`'s subject and are already in `tests/AGENT.md`.

## If you edit THIS file, or any other front matter in the tree

The block at the top of this file is YAML, and a `:` inside a `description` value is the trap that
eats the key after it. Measured on THIS file, 2026-10-19, in three stages:

1. The raw defect FAILS `deno fmt --check` (exit 1, wanting to indent the next line).
2. `deno fmt <file>` applies that indent - which is exactly what `tools/hooks/pre-commit` does to the
   files in a commit, and it re-stages them. From here `as_of` is no longer a field.
3. After that, `deno fmt --check` says Checked, `parseFrontMatter` (`loom/doctor_library.ts`) returns
   `name` and `description` only, and the `search` read-back still returns the entry - so the committed
   file looks perfect and the date is gone.

Keep `:` out of a description (or quote the value), and read the block back with `parseFrontMatter`
when in doubt. The read-back proves `name` and `description`, and nothing else.

## The pty fixture's supervisor, and why a `finally` was not enough

`Pty.close()` sits in every caller's `finally` and covers normal ends only. MEASURED 2026-11-08 with this
very fixture: SIGKILL the process that opened a pty on the real TUI and `/usr/bin/script -q

<dir>/typescript` is still there with `ppid 1` three seconds later, holding the pty and the loom session
inside it — five such entries, twelve processes, the oldest fourteen days old, were what `loom --doctor`
was reporting. So `Pty.open` now starts `pty_watch.ts`: a separate process whose stdin is a pipe with
exactly one writer (the test process) and which kills the wrapper's tree when that pipe ends. The end of a
pipe is the kernel closing a dead process's descriptors, so it covers SIGKILL, a timeout kill and a crash;
a process group alone would not do it: `detached: true` does give a child a group of its own (it was
believed impossible until 2026-12-18, see `loom/proctree.ts`), but a group still needs somebody ALIVE to
send the signal, and the case here is the sender being dead.
`tests/pty_reap_test.ts` holds it, and it finds the supervisor's pid by ARGV, never by name.

## Where the long form is

The dated measurements stay in the personal library, and these are the entries this file is made of:
`driving-a-pty-from-deno`, `teardown-must-wait-for-the-child`, `xterm-headless-screen-is-a-viewport`,
`deno-parallel-test-isolates`, `an-awaited-module-body-lands-after-its-siblings`, `loom-page-tests`,
`porting-python-fixtures-to-deno`, `rewrite-scroll-event-vs-atbottom` (with its `evidence.md` beside it),
and `a-file-nothing-imports-passes-every-gate` — which carries the census of what no gate reached.
