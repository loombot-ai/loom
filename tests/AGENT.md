---
name: tests
description: Read before trusting, fixing or adding a test under tests/ - the suite runs every FILE in ONE process, which is the fact behind nearly every flake in this directory, and this carries the gate's real shape (fast is gone, DENO_JOBS is gone), the waiting rules, the six shapes a load-red actually takes, the rigs and the ones the client split broke, and what to run before calling a change here done.
as_of: 2026-11-24
---

# `tests/` - what a change here has to know

**The map is `README.md`, in this directory** - how a selection is made, and the history of the split. This
file carries the other thing: which red is real, which number is a guess, and what to run.

## The one fact behind nearly every entry here: ONE process, N isolates

`deno test --parallel` (what `deno task test:all` runs) gives each test FILE its own **isolate** and runs them all
in **one process**. So shared, and read by every sibling file: the environment, the process cwd, the pid, the
filesystem, ports, the process table. Not shared: `globalThis` and module state. Consequences that have each
cost a night here:

- **Two files that save and restore an env var in a `finally` are not synchronised** - two windows are not a
  lock, and the red names another file's value. `tests/fixtures/env_window.ts` is the lock (a fs lock named
  for the pid and the resource, with a heartbeat so a dead holder is detected). `ANTHROPIC_API_KEY` and
  `AWS_*` are written through it; `tests/env_isolation_test.ts` is the source scan that keeps it that way.
- **A repo path spelled from `Deno.cwd()` is a claim about whichever file moved the cwd last.** Spell it from
  `import.meta.url`. Measured 2026-10-19: **no test file calls `Deno.chdir` any more** - `search_test.ts` was
  the last reader and now hands the directory to `makeSearch(dateNow, () => d)`, and
  `loombot_loom_args_test.ts` takes a `cwd` argument (`parseLoombotArgv(argv, cwd)`).
- **An assertion about an absolute machine number measures the neighbours.** A process table, a free port, a
  resource count, a wall-clock bound - say whether the number is the criterion or a hang detector.
- **A page rig that does not stub `localStorage` is using DENO'S REAL ONE, and it persists across runs.**
  Deno ships a working global `localStorage` (backed on disk), so an app page run without a stub WRITES its
  keep/drafts into the machine's store and the NEXT run reads a record a previous test left there - a test
  then paints yesterday's file instead of the frame it is about (measured 2026-10-25:
  `app_viewer_test.ts`'s PDF rig drew a markdown file a page-rig run before it had kept). Every page rig
  passes a fresh stub as a parameter, the way `runPage` does in `app_viewer_edit_test.ts`,
  `board_page_test.ts` and `app_tally_page_test.ts`; the stub is part of the rig, not a courtesy.
- **AND THAT REAL STORE IS SHARED AND PERSISTED, SO A FILE THAT WRITES IT OWNS ITS KEYS.** `globalThis` is
  per isolate, so a Map defined on it in one file cannot reach another; Deno's real `localStorage` is not a
  global at all but the PROCESS's one store, backed on disk and kept BETWEEN RUNS. So under
  `deno test --parallel` every client file's page reads and writes the same keys at the same moment, and a
  key can also be a PREVIOUS RUN's leftover. Give the file its OWN device id and clear only its own
  `:<device>` keys (`loom.client.lease:<device>`, `loom-relay-credential:<device>`) - never sweep every
  `loom*` key, and never reuse a device id another file names, because `leaseKeyFor` puts the device IN the
  key: two files naming one device are two files writing over each other's lease. Measured 2026-12-19:
  `tests/client_panel_address_test.ts` read back `loom-client.v1.dead.sig`, a lease written under the shared
  id `0ff668d0...`, and reported it as "the second machine overwrote the first one's lease".

**A temp dir is made through `tests/fixtures/scratch.ts`, and the file ENDS with `removeScratchAtEnd()`.**
The registry is per FILE because an isolate is per file, so a fixture's dir is registered by whichever test
file reached it — which is why the line goes in the TEST file and not in the fixture. `scratchDir(prefix)`
replaces `Deno.makeTempDir({ prefix })` one for one (`scratchDirSync` the synchronous one), and
`tests/scratch_registration_test.ts` fails if any file under `tests/` calls `Deno.makeTempDir*` by hand, or
reaches a `scratchDir` call without that last line, and prints the files and lines to fix. Measured
2026-10-23: one `deno test -A tests/` left 616 fixture directories / 10.5 MB before this and 0 after.

## The gate, and the three things that are gone

    deno task check     =  deno fmt --check && deno lint && deno run -A tools/check_tree.ts && the library gates && deno task test:changed
    deno task test:changed (= deno task test)  =  deno run -A tools/test_changed.ts   (the tests the change can reach; see its header)
    deno task test:all  =  deno task disk && deno run -A tools/run_tests.ts   (the WHOLE suite, what CI runs; the flag lives there, and so does the sentence a SIGSEGV death is answered with)

- **THE TYPE STEP IS THE WHOLE TREE (2026-10-19, card t20261019-101809-592b), and that replaced ONE entry
  point.** It was `deno check relay/peer/dev_check.ts`, with `deno test` loading what its test files
  import: measured that night, **54 of the tree's 440 `.ts`/`.tsx` files were reached by NEITHER** —
  `loombot/main.ts` (the daemon's binary), `loom/repl/js_repl.ts` (what every repl child runs), the twelve
  `tests/fixtures/*.ts` a test SPAWNS rather than imports, the MCP servers, the hand-run tools, and every
  module reached only through an `import type`. `deno check loombot/main.ts` was green that day, so nothing
  was broken; the hole was that nothing would have said so. `tools/check_tree.ts` now hands EVERY file to
  `deno check` as a ROOT, in one invocation (439 files, 10.9 s measured warm) — so a file cannot hide behind
  reachability, which is the shape that let `tests/fixtures/relay_worker_fakes.ts` sit there with a TS2307.
  Adding a `.ts` file needs nothing. Needing it to stay UNCHECKED needs a line and a reason in that file's
  `EXCLUDED` list, and `tests/check_tree_test.ts` reds if such a file has become checkable, if its reason is
  a word rather than a measurement, or if the walk skips a tracked file nobody named. `deno task typecheck`
  is the same check by hand, `--explain` prints the exclusions and `--list` the files.

- **`deno task fast` WAS DELETED (2026-10-19, 9814a04).** There is one gate. `tests/test_changed_test.ts:237`
  now fails on any doc that still tells a reader to run it.
- **`DENO_JOBS` IS NOT SET anywhere** (removed 2026-10-18): at 2 the gate failed the same 12 tests in 12m23s,
  at the default parallelism the SAME 12 in 4m21s. `tools/test_changed.ts:750` still says `DENO_JOBS=2 since
  2026-10-17` in its comment - stale, and the runner it spawns (`deno task test:all`) is right regardless.
- **A deleted test file no longer breaks the selection.** `tools/test_changed.ts` keeps the path in the import
  closure (its dependents must still be selected) and drops it from `deno check` ("deleted, so not
  type-checked"); it used to fail the whole run with `TS2307`.

`deno task test:changed` selects STATICALLY, from the import graph - so it makes no promise, and the file that
pins the contract you changed may not be in the diff. Pick the batch by the CONTRACT, then say which files ran.

## A test pins a FACT - and the rule is one at a time, not a sweep

**A test pins a FACT, never a sentence, a CSS value, a pixel, or a whitespace count.** `border:1px solid`,
`letter-spacing:0.02em`, six spaces between two columns of output and "click Save to continue" are all
IMPLEMENTATION DETAIL: they go red on a redesign that changed nothing a person can observe, and they stay green
through a bug that did. Pin what the thing DOES - the 404, the exit code, the row that disappears, the bytes
that are the same bytes - and if the drawing itself is the contract (a shared theme, one geometry defined in one
place), pin it ONCE, in the file that owns it, not in every page that happens to use it.

**A test waits on an EVENT, never on a sleep.** A fixed sleep pays the full delay when the thing arrived in 20ms,
and when it did not arrive it hands the failure to an assertion that cannot say what it was waiting for.
`tests/poll.ts` `until()` is the shape (ceiling, not delay: it returns the moment `pred` is true); the one case a
sleep is right for is a claim that something does NOT happen inside a window - there the waiting IS the
assertion, and the comment must name the window it rests on. The same rule for a `Promise.race` timeout: it is a
HANG DETECTOR, and its number is a guess unless the test says it is the criterion.

**WHEN ONE IS FOUND, IT IS DELETED AS PART OF WHATEVER CHANGE SURFACED IT - one at a time, never as a sweep.**
Xiaohu, 2026-11-24: "发现一个删一个" (find one, delete one). A sweep costs a night, re-litigates hundreds of
tests nobody has in their head, and the ones it gets wrong take a real edge with them. The one you are looking
at while you change the code is the one you understand. Four things make it a deletion and not a taste:

    RESTATEMENT       another test already asserts this fact        -> delete the weaker one, NEVER both
    IMPLEMENTATION    a CSS value, a pixel, an exact sentence, a
      DETAIL           class name where a behaviour would do        -> replace with the fact, or delete it
                        if that fact is covered
    WAITING           it sleeps or retries to reach a state         -> fix it to the event; if it cannot be,
                        and the state is covered elsewhere, delete it
    DEAD SUBJECT      the feature is gone (a route deleted, a
                        sheet removed) and the test survives as
                        three assertions of its absence            -> one assertion, in the file that owns
                        the absence

**"IT LOOKS REDUNDANT" IS NOT ONE OF THE FOUR.** Coverage of an edge that has bitten us stays at any speed.

**AND THE NUMBERS SAY WHERE TO LOOK.** `deno task test:all` now ends with a per-file table ordered by cost
(`tools/run_tests.ts` reads `deno test`'s JUnit report, which is the only place per-file times exist, and leaves
`.loom/test-timings/latest.json`). Measured 2026-11-24 on this box: 264 files, 3083 tests, 1829s of test time
against a 4m21s run - so parallelism is already ~6.9x and the suite's cost is 575 tests over 1s holding 90% of
it. Almost all of those spawn a real repl, daemon, MCP server or pty: that cost is a DECISION, and the file whose
time is COMPUTE INSTEAD - no subprocess, no socket - is the one to read first. Two files were 111s of that
1829s and both were pure compute: `markdown_parse_test.ts` built 20,000-deep sources four times to assert a
property that holds at 6,000 (the size that actually threw), and `page_script_names_test.ts` typechecked every
page's modules three times for one report. Cutting them removed ~95s of test time and no coverage.

## Waiting is what goes red, and it is never the machine

`tests/poll.ts` is the suite's one waiting primitive (`until`, default **60s**, a HANG DETECTOR - 29 files
import it). The question for any number is **"is this part of what the test asserts?"** - **halve it and run
the test**: still green means the number is a guess and the test is asserting something else; red means it is
the criterion and the comment must say why (`rollout_e2e_repl_test.ts` keeps 15s against 6s because a mutant
that awaits stdout EOF cannot settle inside the ceiling, whatever the load).

The eleven shapes this suite's "red only under load" actually took, all fixed, all recurring:

1. **A poll ceiling over a COLD START** - three process starts in a chain (5.4-6.3s idle, 22-24.1s with the
   gate beside it, against a 20s ceiling, and the run was not hung). The fix is an EVENT the run itself makes:
   `hang_backstop_test.ts` opens a loopback listener and the fixture's last turn CONNECTS and never ends, so
   `accept()` IS that turn arriving. Measured today, the same test: **3s**, no clock to exceed.
2. **`Promise.race([reader.read(), timeout(n)])` DISCARDS THE CHUNK.** The loser is a `read()` still pending,
   and the child's bytes are delivered to a promise nobody awaits. One pump, and a watchdog that consumes no
   read. The tell is `Expected actual: "" to contain: ...` - raising the deadline changes nothing.
3. **A DOM row found by its INDEX into a list that has redrawn.** `Registry.list()` is ordered running-first,
   so a stop trades two rows in the list before the panel redraws and the index names the other session.
   Find the row by the identity the page puts on it - `data-focus="<id> dots"` (`client/panel.js`).
4. **An assertion MESSAGE with an `await` in it is evaluated EAGERLY**, pass or fail -
   `new Response(child.stderr).text()` settles at EOF, so the test parks forever with an idle event loop.
   Drain the pipes into a rolling buffer and let the message read it synchronously.
5. **A fixed sleep after a press whose promise is dropped** - `onclick` cannot be awaited (the panel calls
   `runPanelVerb` without `return`), so an 80ms timer measures the machine (26/35/104ms measured). Wait for
   the EFFECT the page writes.
6. **An INDEX into a page's frame list taken while a frame is still in flight.** The `show` a PREVIOUS tool
   call pushed crosses two hops inside the test process (player socket -> the rig's relay -> the browser
   socket) while that call's JSON-RPC answer comes off a pipe, so the answer is READ first and the index
   then counts the older frame against the NEXT call - which pushes its own frame after it, so the red names
   a show that call never sent (`app_viewer_edit_test.ts`, t20261020-205456-a1d9). Measured with 6 CPU
   burners beside the file alone: that frame still in flight at the index **5 of 30** runs and the assertion
   red **2 of 40**, both printing the PREVIOUS call's `readonly: true` frame; with the wait moved onto that
   frame, **0 of 40** at the same load. An index into `page.got` is a claim that every earlier frame has
   landed - wait for the one your own previous call pushed, not for a duration.
7. **A WALL-CLOCK BOUND AROUND A `setTimeout` MEASURES THE EVENT LOOP.** `start_sweep_test.ts` asserted
   `held <= START_SWEEP_BUDGET_MS + 100`, and under the full suite it read "the start held 421 ms for a
   300 ms budget" (`tests/start_sweep_test.ts`, 2026-12-19): what was late was the TIMER CALLBACK, which a
   loaded loop fires when it comes back to it, not the code that armed it. Ask instead what the events say:
   the start returned BEFORE the sweep it left running (`finished === false`), which no unbounded wait can
   do. The same for a floor/ceiling on a duration the test did not itself produce.
8. **A TOLERANCE AROUND A NUMBER THE PAGE COMPUTED FROM ITS OWN CLOCK READ** measures the CALL, not the
   timer: `Math.abs(armedMs - (exp - RENEW_BEFORE_MS - Date.now())) <= 50` compares what the page computed
   from `Date.now()` INSIDE the call with a `Date.now()` read AFTER it returned, so the difference is the
   duration of the call itself (three disk-backed `localStorage` reads under load: 51 ms, 2026-12-19,
   `client_renewal_timer_test.ts`). Bracket the reads - `before = Date.now(); call(); after = Date.now()` -
   and assert the value lies between the two, which is exact at any speed.
9. **A `wait({seconds: N})` TURN IS NOT A SLEEP.** The `wait` tool is a ceiling that ANY queued message
   ends (`loom/worker/agent.ts` `wait()`), and a shell worker's stdout line is a message - so a scripted
   `{tool: "wait", args: {seconds: 5}}` before a `status()` read returned in 8 ms (`{"waited_ms":8,
   "woke_for":"a message"}`, `rollout_batch_shell_test.ts`, 2026-12-19) and the status was still `running`.
   Poll for the state you are waiting for (`until`, or a loop on `status() === "exited"`); never put a
   `wait` turn in the middle of a test as though it were a delay.
10. **A DEBOUNCE IS THE CONSUMING PROCESS'S CLOCK, NOT THE WRITER'S — SO SET IT.** `app_mcp_build_test.ts`
    writes a spaced burst to outlive the quiet period, and at the shipped `DEBOUNCE_MS` (300 ms) that burst
    came back as TWO republishes in **7 of 10** runs at load 20+ (worst gap the test itself measured: 45 ms):
    the watcher's event loop stalled, and when it came back it ran BOTH the timer it had armed and the fs
    events it had queued — two bursts by the watcher's own definition, from a correct watcher (measured
    2026-12-20). Re-running the burst does not fix that: 3 attempts at 7/10 is still ~34% red, and the failed
    attempt's registrations stay in `app.bridge.regs`, which forces the reveal claim to be weakened to cover
    them. The fix is the KNOB — `app_mcp.ts` reads `LOOM_APP_DEBOUNCE_MS`, and the burst test sets it to 2 s
    and spans it with 40 ms gaps (50x under the period): one attempt, the exact `[true, false]` assertion
    back, 10/10 green at load 2, and reverting `poke()` to a fixed timer still turns it red.

11. **A REQUEST THAT ARMS A SUBSCRIPTION IS NOT ARMED WHEN IT IS SENT — ITS OWN ANSWER IS THE EVENT.**
    `loombot_client_socket_test.ts` sent `{type:"watch"}` and created the next session in the same breath.
    `watch` is a MESSAGE the server handles later (`routes.ts` `pushClients`): it joins the nudge set and TAKES
    the snapshot later nudges are a diff against, so handled after the created row has stopped moving the diff
    is empty and NOTHING IS EVER SENT (`no  event arrived within 5000ms` — a message that reads like a slow
    tick). A `watch` is answered with the same `peer:"state"` frame a connect is: wait for the SECOND one, and
    collect a socket's frames from its CONSTRUCTOR, since the connect's can land before `open` resolves.

And the log-reading rule, because it cost hours: **`deno test` puts the failure text at the END of the run**
(`/ FAILURES /`), not beside the `... FAILED` line, so `grep -A` at the test name finds nothing.

## Reading a red

1. **Run the failing FILE alone, by name.** `--filter` answers "is this mine" in a second; the whole file is
   what exposes a race INSIDE it. A red that only arrives in the suite is reporting a non-deterministic
   condition - and the diff's exact text is the evidence (`undefined` and `[]` are different facts).
2. **`EXIT=139` (SIGSEGV) and a partial log with `0 FAILED` are RUNNER findings, not test findings.** Count
   `ok` lines and compare against the previous full run's last line; the suite IS the load (200-odd files,
   hundreds of processes). `sh(cmd, {killAfterSec})` gives **137** plus `timedOut`; 139 is real.
3. **A flake is fixed IN THE TEST** (Xiaohu's rule, 2026-10-15): never `ignore: true` unless he says so,
   never `--no-verify`, never a loosened assertion, never a raised ceiling. A red gate is a QUESTION - the
   code, the gate, or the SHAPE of the run - and a gate that demands the bug makes the bug permanent.
4. **A behaviour change carries its undo-red** - delete the behaviour and the test must go red (the library's
   `mutate.ts` does that loop with the bookkeeping attached).

## The rigs, and the ones the client split broke

- **`tests/page_script.ts` is THE page rig**, and the files named here drive it: `SESSION_JS`/`PANEL_JS` are
  built by the builder that writes the served bytes (`tools/page_build.ts`), `minify: false` so a NAME
  survives (`new Function("document", "innerWidth", PANEL_JS + "; return { drawPanel };")`), `devOnly: true`
  is the superset, and `SESSION_SRC` is the modules concatenated for a test that reads a name rather than runs
  it. THERE WERE THREE (`HOME_JS`/`HOME_SRC`) until 2026-10-22: `/` is the session document with no session in
  it, so a test that drove the picker drives `SESSION_JS` at `path: "/"` (`tests/fixtures/loombot_page.ts`).
- **The page scripts are real modules under `client/` and `shared/` now** (`client/panel.js`,
  `client/pages/session.js`, `shared/theme.ts`, `shared/web_page_html.ts`, `shared/web_shell_css.ts`,
  `shared/brand_icon.ts`). `loombot/web_panel_js.ts`, `loombot/web_page_html.ts`, `loombot/web_shell_css.ts`,
  `loombot/web_panel_css.ts`, `loombot/theme.ts` and `loombot/brand_icon.ts` were DELETED (1263ef1, 5655738).
  **The personal library's browser probes that import those paths are broken as written** (`panel-probe.ts`,
  `probe.ts`, `hiddenprobe.ts` - checked 2026-10-19). `tests/loombot_page_assets_test.ts` compares the committed
  `loombot/page_assets.json` byte for byte against a fresh build, so a page edit without `deno task build`
  fails the suite.
- `tests/fixtures/` (27 modules) is the shared harness: `authed.ts` (`AUTH`, `sessionCookie`,
  `enrollDeviceAt(scope)`, `signIn`), `spawned.ts` (`childEnv`), `poll.ts`, `page_script.ts`, `env_window.ts`,
  `scratch.ts` (`scratchDir` + the `removeScratchAtEnd()` line every file that makes temp dirs ends with —
  one suite run left 972 of them behind),
  `git_fixture.ts`, `loombot_page.ts` + `loombot_registry.ts` (the fake DOM and the registry fixture),
  `css_size.ts` (the type scale), `pair_code_guard.ts`, `fake_clock.ts` (`onFakeClock`: run the SHIPPED retry
  ladder and deadlines on `FakeTime`, stderr captured, instead of handing a provider a shorter budget or a
  fake sleep - the providers take no such option).
- **A `_test.ts` imported by another test file REGISTERS that file's tests in the importing run.** A shared
  helper belongs in a plain module beside them, never inside a `_test.ts`.

## Git inside a test

A linked worktree's `pre-push` exports `GIT_DIR` into EVERY child of `deno task check`, and `-C` does NOT
beat it: two fixture tests once committed into the real worktree and replaced its index. Spawn git through
`gitEnv()` (`loom/gitenv.ts`) or `gitIn()` (`tests/fixtures/git_fixture.ts`); `tests/git_fixture_test.ts` is
the regression test (green today, 706ms).

## Gates that depend on THIS machine

`channel_mcp_test.ts` is gated on a PERSONAL library file (`LOOM_CHANNEL_MCP` overrides the path), and its
census test names the arithmetic and prints which side of the gate this machine is on. **An ignored test IS
counted in the total** - measured today, `running 5 tests` / `ok | 1 passed | 0 failed | 4 ignored` - so a
machine-dependent gate moves the pass/ignore split and never the count. Also machine-dependent: `package_test`
(`LOOM_PACKAGE_FULL`), `gym_samples_test` (python3), the pty tests (bash), `tests/live/*` (secrets; excluded
by name). A guard whose subject is missing FAILS LOUDLY - never a silent skip, which reads exactly like a pass.

## Three rules this directory learned from its own bugs

- **A wait is for the event the ASSERTION is about - the owner's own event.** A route accepting a socket and a
  client's channel being up are two events a loopback round trip apart, and a test that reads the client fact
  when the server fact was noticed passes on the poll cadence and reds when the tick lands in the gap. Prove it
  without load: make the poll FASTER and the failure rate must go UP (measured on `tests/channel_test.ts`,
  false in 1 of 64 rig calls at `everyMs: 10` and 13 of 32 at `everyMs: 1`). The `rig()` there now waits for
  `ch.live()` after the route's socket.
- **A guard refuses the VALUE, not the SHAPE** (any six-digit run, any `<svg`, any `<form>`). A shape check
  edits the source around it - a comment in a stylesheet, a colour literal - and the cost is paid in unrelated
  files. Name the value (`codeForms`/`noCodeIn` in `tests/pair_code_guard.ts`), say in the guard's own comment
  what the narrowing gives up, and mutate every branch.
- **A failure you cannot attribute makes every other number suspect.** `git stash` is the wrong tool in a
  shared worktree - copy the file aside, put HEAD's version in place, run the ONE focused test, put yours back,
  and print both hashes so the restore is a fact in the transcript.

## Before you call a change here done

- **`deno task test:changed --list`**, then run the files it names - PLUS the file that pins the contract you
  changed, whether or not it is in the diff.
- **The file you touched, whole** (`deno test -A tests/<file>`): a `--filter` hides races inside the file.
- **`deno fmt --check` and `deno lint`.** The pre-commit hook applies fmt to the files in your commit and
  lints them, so a green commit says nothing about the rest of the tree.
- **`deno task check` once, before merge, on a box with nothing else running** - a red under load is a
  question about the machine, and the reply is a new reading on a quiet box, not a re-run.

## In flight (cards, not facts)

- **dbf5** - `tests/search_test.ts` has an owner. Do not edit it from another lane.
- **ec81 (landed, e253e28)** deleted the phone-page layer, its bundle reader and its tests:
  `tests/relay_page_bundle_test.ts` and `tests/relay_peer_page_test.ts` are gone, as are
  `tests/relay_mux_test.ts`, `tests/relay_worker_test.ts` and `tests/relay_subresources_test.ts`.
- The page rigs and the panel's DOM contract are mid-move with the `client/` split - check
  `tests/page_script.ts` before trusting a rig name, and `loombot/page_boot.ts` for the server-side boot line.

## Where the long form is

The dated measurements live in the personal library, and these are the ones this file is made of:
`flakes-from-a-shared-process` (with `audit-2026-10-17.md` and `probes/`), `a-test-that-measures-the-machine`,
`a-wait-must-answer-for-its-budget`, `a-raised-timeout-is-a-postponed-failure`,
`a-red-gate-is-not-a-verdict`, `flaky-poll-over-a-cold-start` (+ `probe_arrival.ts`),
`a-setup-wait-below-a-process-boot`, `server-accept-is-not-client-open`, `git-hook-exports-git-dir`,
`importing-a-test-file-registers-its-tests`, `a-gate-whose-count-depends-on-the-machine`,
`test-flakes-get-fixed-in-the-test`, `one-process-cwd-breaks-tests-in-the-suite`, `suite-flakes-that-are-not-inter-file`.

**Refuted or drifted on 2026-10-19, and kept as evidence of its own** - each of these was checked against the
tree, not against another entry: `a-flaky-test-may-be-telling-the-truth` and `test-flakes-get-fixed-in-the-test`
(the test is green and renamed - "the meta says what will never arrive, and where to look instead"; the
`js_repl.ts` line numbers drifted by 1-15), `one-process-cwd-breaks-tests-in-the-suite` (its subject is FIXED -
`search_test.ts` no longer moves the cwd), `suite-flakes-that-are-not-inter-file` (both of its failures are
fixed - the TMPDIR one canonicalizes both sides, the key one is a window), `the-lease-test-vector-is-a-published-key`
(two of the three files it names are deleted), `loombot-panel-rig`, `probe-the-loombot-panel-in-chrome` and
`measuring-an-app-pages-layout-in-chrome` (their rigs import `loombot/` paths that no longer exist),
`loombot-page-icons-and-the-loombot-mark` (the mark is 1795 bytes in loom-hq now, not the 706 this tree's
`shared/brand_icon.ts:5` still records), and every entry that names `deno task fast` or `DENO_JOBS=2`.
