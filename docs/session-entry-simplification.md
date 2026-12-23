# Session entry: one way in, one state out

Status: DESIGN NOTE for review, kept on this branch only. `/docs/` is gitignored for local notes
(`.gitignore:46`), so this file was force-added and is not meant to merge. No code changes until it is agreed.

Citations are `file:line` on `origin/main` at 52272498 unless marked `acp-client` (PR #110 at 0e246c5a) or
`interface-lines` (at 9b847d2f). Each claim is labelled READ (read in the code), RAN (executed), or NOT VERIFIED.

## 1. Problem

One conversation history can be entered in many ways, and each feature works out for itself which way it came in:

- **new**: a new session file;
- **`--resume`** (TUI/web): `Session.open` reads the file and `trim`s it (`loom/session.ts:312,320`);
- **`--task-file x.jsonl` seed**: a fixture history that is "exactly a resume, from a file that is not this run's
  conversation" (`session.ts:102-110`; `loom/sessions.ts:891`; `loom/main.ts:179-185`);
- **ACP `session/load`**: `trim(readSession)` (`sessions.ts:843-844`), replayed, then resumed at the first prompt
  (`acp-client loom/acp/backend.ts:152-192`);
- and then, inside any of them: **crash-trim** adds a synthetic `NO_RESULT` reply to every unanswered call
  (`sessions.ts:1015-1044`), **compaction** replaces messages with a summary (`loom/compact.ts:201`), and the
  harness inserts its own messages. Those are the opening (`loom/worker/agent.ts:2089-2117`), refused-turn
  (`agent.ts:2771`, `refused_turn.ts:87`), front-end (`session.ts:118-132`) and save-failed (`session.ts:147-168`).

So the question "what kind of open was this?" gets answered in many separate places (READ). `opts.seed` is checked at
`session.ts:315, 320, 326, 369, 572, 1451`. Whether to run an opening was decided by `onDisk?.length`
(`session.ts:515`), and on `acp-client` by `opts.seed ? [] : resume` (`acp-client session.ts:523`). On top of that,
a run's *mode* is a guess: a time limit is read as "this is a task" (`acp/backend.ts:200-201`, `main.ts:239-241`).

**History: what this cost in #107/#110.** Items marked † are code that the revised #110 deletes (the opening on load
becomes mounts only, and the read-dedupe goes). They are kept here only as evidence for the decisions below. NOT
VERIFIED against the revised branch: `origin/acp-client` at 0e246c5a still contains them.

1. **A seed was treated as a resume.** Seeding went through `session/load` (`promptSeeded`, 4f31b1cc, deleted in
   af4a1b67), and `session.ts` special-cases the seed again (`acp-client session.ts:523`) (READ).
2. **A load mounted no servers.** #107 moved client MCP mounts into the opening, and `Session.open` skipped the opening
   for any history on disk (`session.ts:515`). Fixed in f7ce9496 (READ).
3. † **A read cut off by a crash counted as made.** The comment says the trimmed history makes the read again
   (`acp-client session.ts:522`). RAN: a trimmed cut-off opening gives `taskEntryRead(…).length === 0`, so the read
   is not made again. `trim` answers the call with `NO_RESULT` and the dedupe only checks that the call is present
   (`acp-client loom/library.ts:180-183`).
4. † **The replay comment does not match the code.** It says `from: "loom"` messages are not replayed
   (`acp-client loom/acp/protocol.ts:272`). In fact only `role: "user"` messages are filtered, and `project` never
   checks `from` (`protocol.ts:211-265`), so the opening's calls are replayed (READ).
5. † **library.ts parses another module's tool-call JSON** to deduplicate the read (`acp-client library.ts:180-187`).

The common shape is that each feature re-derives state that the open already knew. Also READ: the synthetic
`NO_RESULT` reply is stamped `from: "tool"` (`sessions.ts:1032-1038`), so nothing can tell it apart from a real result.

## 2. Decisions agreed with Xiaohu

**D1. Delete CLI task mode and `--task-file`.** A resume plus an instruction replaces a seed (`main.ts:174-198`).
*Rejected:* keeping the seed as a "fixture" open kind, which is still a third way in.

**D2. `loom "x"` opens the TUI with `x` as the first message.** A pipe or `--task-file` exits 2 (`UsageError`,
`main.ts:742`), and the message names `loom acp`. *Rejected:* pipe-as-task, where stdin means two things
(`main.ts:160-161`).

**D3. Two entries only: open-new and open-existing.** TUI/web `--resume` and ACP `session/load` call one function.
Two things stay with the caller: the lookup (`sessionPath` vs `storedFile`, `acp-client backend.ts:140`) and what a
missing id means (`--resume` starts it, `load` refuses it). *Rejected:* a separate ACP load path, which is where
item 2 came from.

**D4. No task/interactive distinction, and the time limit is not a mode signal.** If a run is unattended, its own
instruction says so, as data from the task author, for example: *"This task is unattended; finish it with your best
effort."* loom has no mode for it. Consequences:

- **The opening's `unattended-task` read is deleted**: `taskEntryRead` and `TASK_ENTRY` (`library.ts:159-162`), its
  callers (`acp/backend.ts:200-201`, `main.ts:239-241`), and the tests that expect it
  (`tests/acp_mcp_owned_test.ts:33,275,317`, `tests/main_exit_codes_test.ts:397`).
- **The entry itself:** *recommended*, keep it as an ordinary searchable entry, but move it out of `loom/library/`
  (which holds entries loom has to *run*) into the public library repo, and give it `keywords: unattended`. A task
  whose instruction says "unattended" then finds it by search, like any other lesson. *Rejected:* deleting it. Its
  ~600 words ("a reply with no action ends the run; leave the state, not a plan") are a real lesson, and only the
  forced read was wrong.
- **The `interface-lines` task line goes.** `FrontEnd` becomes one value per interface: `web`, `terminal`, `client`.
  `loom acp` always passes `client`, and the `"task"` value and its prompt line are dropped
  (`interface-lines loom/worker/system_prompt.ts`). After D1 the CLI is `terminal` only.
- **Benchmarks:** the sentence goes into the benchmark's rendered task instruction. That is a change to the data mix,
  so it ships as a new version of the benchmark card, and scores are not compared across the two versions.

*Rejected:* (i) an explicit client flag (`_meta` or an env var) for "unattended". That is still a loom mode, just
renamed, and a harness that only sets environment per task would get it silently wrong. (ii) keeping the limit as a
signal, a name that says one thing and does another.

## 3. Decisions proposed

**D5. One open function, with an explicit state.** `openConversation(file | new)` returns
`{ history, state: "fresh" | "resumed" | "trimmed", trimmedCalls }`. The front-end notice (`session.ts:369`), the
rewrite decision (`session.ts:326`) and the trajectory read that state instead of re-checking `onDisk`/`seed`/lengths.
*Rejected:* a boolean `resumed`, which cannot say "resumed after a crash".

**D6. One API for harness-inserted messages.** One constructor, `harnessMessage(about, role, content)`, replaces the
nine hand-built sites (`agent.ts:638-639, 2096, 2099, 2771`, `compact.ts:201`, `refused_turn.ts:87`,
`session.ts:127, 162`). `about.kind` is the one type field, using the existing union in `loom/provenance.ts:40-51`.
`trim`'s reply becomes `from: "loom", about: { kind: "no-result" }`. Replay, `project`, ATIF usage
(`acp/atif.ts:289-298`) and compaction all decide with one shared predicate, `isHarness(m)` (today `isLoom`,
`provenance.ts:81`). *Rejected:* one predicate per consumer, which is how item 4 drifted.

**D7. One helper `callResult(history, id)` owns the `NO_RESULT` meaning.** It returns
`answered | no-result | absent` and is the only code that knows the text from `providers/rejection.ts`.
*Rejected:* comparing content strings at each use.

**D8. The opening is the client's mounts and nothing else, in every process.** It is `mountCalls(servers)`
(`acp/protocol.ts:74`) and never depends on history. With D4 there is nothing left to deduplicate. *Rejected:* an
opening computed from history, which is what items 3 and 5 came from.

**D9. No polling (Xiaohu's rule; the mechanics below are proposed).** Every transcript append goes through ONE
append point, which writes it to disk at once and emits an event; the front ends project from that event.
- *The append point exists already, but does not write or announce.* `#push` is "the one way into the transcript"
  (`loom/worker/agent.ts:758-762`, READ). Persistence happens later instead: after every turn and at every handoff
  (`agent.ts:733`), and from ACP's poll (`loom/acp/live.ts:210-213`). The trace is JSONL, and a save appends only
  the delta (`loom/traces.ts:202`, `appendWhole`). It is rewritten only after a compaction or reset
  (`traces.ts:197-198`), so one line per message is cheap. D9: `#push` appends its line and then emits
  `onAppend(worker, message)`. The three in-place resets (`agent.ts:1162, 1313, 2319`) rewrite the file and emit
  `onReset(worker)`.
- *Delete LiveSession's poll.* `TICK_MS = 250` (`live.ts:21`) and `#watch` (`live.ts:476-483`) re-read every
  agent's transcript four times a second while a turn runs, because "a sub-agent has no progress callback of its
  own" (`live.ts:20`). With `onAppend` it has one. `flush` becomes a handler that projects the one new message, and
  `seen` (the per-agent cursor) goes with it.
- *`loom-trajectory.json` becomes DERIVED.* It is generated once at close (`live.ts:509`) and on
  SIGTERM/SIGINT/`session/cancel`. It is no longer rewritten during the run, so the throttle goes:
  `ATIF_EVERY_MS = 2_000` (`live.ts:23`), `#maybeAtif`/`#trailing` (`live.ts:288-301`) and the
  `#dirty`/`#urgent` flags. The builder already reads only the run folder: `writeLoomTrajectory(runDir, …)` calls
  `buildLoomTrajectory(runDir, …)` (`loom/acp/atif.ts:514-520`, READ). So after a SIGKILL it can be regenerated
  from the saved traces by a `loom trajectory <run>` verb, or by the runner calling the same function.
  The verb is proposed; it does not exist yet.
- *What this removes:* two timers and their state (tick, throttle, trailing write, dirty/urgent), and a
  transcript diff that runs on every tick. The 250 ms push in loombot (section 7, row P5) comes off the same event.
- *What a hard kill then loses:* at most the message being written, i.e. the assistant message still streaming,
  which is not in the transcript until `#push`. Every message already pushed is on disk. The trajectory file is
  missing until it is regenerated, but nothing it is built from is lost. Today a SIGKILL can lose up to one tick
  of messages that were never persisted, plus up to 2 s of trajectory (NOT VERIFIED by a kill test).
- *Rejected:* a faster tick, or a debounced trajectory rewrite. Either one is still a poll, with the same cost.

## 4. Recommendation, Xiaohu's call: delete `--task-ttl` / `LOOM_TASK_TTL`

With D4 the limit's only remaining job would be a **deadline**: close gracefully before a harness that sends no
cancel or signal tears the container down (`acp/backend.ts:7-9`, counted from process start, `acp/mod.ts:54,80`).
CLI task mode's 3600 s default (`worker/rollout.ts:471`) goes with D1.

**What a hard kill loses without it** (READ; NOT VERIFIED by a kill experiment):

- Already on disk at the moment of the kill: the conversation, saved every turn (`session.ts:530-534`); every
  agent's trace, persisted whenever its transcript grows (`acp/live.ts:209-212`); `usage.jsonl`, one line per model
  call (`layout.ts:20,103`); and the ATIF trajectory, rewritten at least every 2 s, at once on a new tool call and
  after every prompt (`live.ts:23,288-301`; `backend.ts:245`).
- Lost: at most about 2 s of trajectory, the turn in flight, and the close-time summary that `writeTraces` writes
  (outcome, `timed_out`, totals: `session.ts:1432-1450`). The totals can be recomputed from `usage.jsonl`, and the
  harness records its own timeout as the outcome anyway.
- Whether any of this survives depends on the harness mounting the trace directory, which is equally true with the
  limit.

**Recommendation: delete it.** What it saves is a summary that can be rebuilt and about 2 s of trajectory. What it
costs is a second clock racing the harness's own, plus code paths and tests that depend on wall time. A harness
that wants a clean close sends `session/cancel` or SIGTERM, and SIGTERM/SIGHUP/SIGINT already run a full close
(`flush_on_signal.ts:1`, `acp/mod.ts:121`). Per the no-upgrade-code rule there is **no alias**: `--task-ttl`, or
`LOOM_TASK_TTL` set in the environment, is refused (exit 2) with a message naming the replacement ("the deadline is
the client's: send `session/cancel` or SIGTERM"), and CHANGELOG says the same.
*Alternative:* keep it purely as a deadline under an honest name. That is worth it only if a kill experiment shows
loss beyond the list above.

## 5. Tests

- Every entry-path test drives `loom acp` through the shared client (`loom/acp/client.ts`, #110).
- An **entry-path matrix** helper runs each state {fresh, resumed, trimmed-mid-opening, trimmed-mid-turn,
  compacted} through each front end {TUI, ACP new, ACP load}. Each cell asserts the opening (mounts only), the replayed
  updates, the ATIF usage rows and the rewritten file.
- Rules: **no wall-clock asserts. Every behaviour a comment claims has a test.**

## 6. Order of PRs (rough size)

1. #110 as revised: the opening on load is mounts only and the read-dedupe is deleted (its own size).
2. D4 + section 4: delete the entry read, the `task` front-end line and the time limit (with its refusal and a
   CHANGELOG entry); move the entry to the library repo (about −300 lines). The benchmark card version bump ships
   with it.
3. D6 + D7: `harnessMessage`/`isHarness`/`callResult`, with `NO_RESULT` as `from: "loom"` (about 300 lines; stored
   `from: "tool"` stubs are refused or read as written, with no converter, per the same rule).
4. The entry-path matrix (about 300 lines).
5. D5 `openConversation`; `Session.open` and ACP load both call it (about 250 added, 100 removed).
6. D1/D2: delete CLI task mode, `--task-file` and the seed; `loom "x"` opens the TUI; a pipe exits 2 (about −600 net,
   plus moving task-mode tests to ACP).
7. D9: the append event (`onAppend`/`onReset`) with write-on-append; delete `TICK_MS`/`#watch` and the ATIF
   throttle; trajectory at close and on signal/cancel; `loom trajectory <run>`. This is the first PR that removes a
   poll, so it carries the `loom/AGENT.md` rule (section 8). loombot's 250 ms push (P5) follows in its own PR,
   using the same event. The other "replace" rows in section 7 are one small PR each, in any order.

## 7. Polling inventory (loom/, loombot/, client/)

Method (RAN): `git ls-files` over the three trees, minus tests and vendored bundles, grepped for `setInterval(`,
`setTimeout(`, `sleep(`, `delay(`, `*_MS` cadence constants, `POLL`, `for (;;)`/`while (true)`, `ps` and
`Deno.stat`. I READ every timer hit in its surrounding lines; depth varied, as noted per row. Line numbers are on
52272498.

**Polling** means a check of state that repeats on a timer. **Not polling** means a single timer that fires
once: a timeout, a grace period, a debounce, a retry backoff after a failure event. A heartbeat or a clock a
person reads is also not polling, because there the timer is the point.

### 7a. Polls

| # | Where | Waits for | Event that exists / could | Verdict |
|---|---|---|---|---|
| P1 | `loom/acp/live.ts:21, 476-477` (`TICK_MS` 250 ms, `#watch`) | any agent's transcript growing | `#push` (`agent.ts:758-762`) is the one append point | **replace**: `onAppend` (D9) |
| P2 | `live.ts:23, 288-301` (`ATIF_EVERY_MS` 2 s throttle + trailing timer) | time to rewrite `loom-trajectory.json` | close / signal / cancel | **replace**: derived at close, regenerable (D9) |
| P3 | `live.ts:368-373` (`setInterval(interrupt, 100)` in `#drain`) | a cancelled turn starting another model call | the provider-call start in the agent loop | **replace**: a latched interrupt that refuses calls until the handoff; one `interrupt()` call |
| P4 | `loom/repl/repl.ts:1136-1149` (`look` re-armed every `waitMs`) | `wake()`: queued input or a sibling answered (`agent.ts:3025`) | `inputQueue.whenReady()` (`loom/worker/worker.ts:679-680`); `#answered.promise` (`agent.ts:3261`) | **replace**: race the exec against a wake promise; keep `maxWaitMs` as one timeout |
| P5 | `loombot/routes.ts:1588-1594` (250 ms: `push` 1400, `pushClients` 1321, `stateTick` 1258) | frame/strip/state changes; reads `registry.list()` from disk (1323, `loombot/registry.ts:527`) and `observationOf` (1262) | D9 `onAppend`; registry start/stop/rename; provider state change | **replace**: compute frames on the event and keep the keyed dedupe. This is the largest one, and it runs whenever a reader is attached |
| P6 | `loombot/relay.ts:455-456, 477-484` (`keepLease` on the 1 s tick) | a lease becoming unusable | the lease's own expiry time | **replace**: one timer armed at expiry, as `client/platform.relay.js:700-724` (`armRenewal`) already does; the heartbeat half stays (K2) |
| P7 | `client/platform.relay.js:1431, 2237-2242` (`PROBE_TICK_MS` 100 ms) | `client.relaySaid > heard` | the place in the relay client that increments `relaySaid` | **replace**: a per-frame callback; the probe's bound stays one timeout. NOT VERIFIED where it increments |
| P8 | `client/panel.js:4269, 4325-4346` (3 s re-read) | codex sign-in leaving `signing-in` | the panel socket already carries `provider.state()` (`routes.ts:1328`) | **replace**: push the sign-in state on change; the 5-minute bound becomes one timeout |
| P9 | `client/panel.js:5123-5185` (`acctComesUp`: pause, `fetch("/")`, parse `#acctbtn`) | the remote link coming up | the relay link's state, which the machine already knows | **replace**: push link state on the panel socket; one `ACCT_WAIT_MS` deadline |
| P10 | `loom/library/task-board/tasks.ts:105, 1221-1256` (5 ms retry + mtime staleness) | another process releasing a lock file | kernel advisory lock: `Deno.FsFile.lock()` blocks until released, and the lock dies with its holder | **replace**: `flock`; removes the stale-mtime guess. NOT VERIFIED on the shipped Deno |
| P11 | `loom/library/browser-for-online-tasks/chrome.ts:55-60` (80 x 250 ms `GET /json/version`) | Chrome's DevTools port up | Chrome prints `DevTools listening on ws://…` on stderr (stderr is `"null"` at :55) | **replace**: read that line. NOT VERIFIED on this Chrome |
| P12 | `chrome.ts:101-103` (`goto`: fixed `sleep(3000)`) | the page loading | CDP `Page.loadEventFired` / `Page.lifecycleEvent` | **replace**: await the event (a fixed sleep stands in for an event) |
| P13 | `loom/library/browser-for-online-tasks/safari.ts:59` (fixed 2.5 s after navigate) | the page loading | WebDriver `POST /url` returns after load (page-load strategy "normal") | **replace**: drop the sleep. NOT VERIFIED on safaridriver |
| P14 | `loom/devserver.ts:81-88` (`portFreeWithin`, 250 ms) | a port another process holds being freed | none: no OS notification for a port | **keep**, with the comment the rule asks for |
| P15 | `loom/devserver.ts:~120-188` (`ps` snapshots, 100-300 ms sleeps) | processes that are not our children exiting, and the port going quiet | none: Deno gives exit status only for its own children | **keep**, with a comment; where the target IS our child, use `child.status` |
| P16 | `safari.ts:31-35` (40 x 250 ms `GET /status`) | safaridriver ready | none known: it announces no readiness | **keep**, with a comment. NOT VERIFIED whether it prints anything |
| P17 | `loombot/account.ts:659-672` (`pollDeviceToken`) | the user approving a device login | none: in the device-authorization grant (RFC 8628 §3.4) the protocol IS polling, at the interval the server sets | **keep**: external service, protocol-mandated |

### 7b. Timers that are not polls, kept as they are

| # | Where | What | Why it stays |
|---|---|---|---|
| K1 | `loom/worker/agent.ts:30, 1686-1688` (`PROGRESS_TICK_MS` 1 s) | redraws the elapsed time while a provider call is open | a clock a person reads; it checks nothing |
| K2 | `loombot/relay.ts:45, 481, 496` (`client.tick()`), `client/platform.relay.js:95, 2596-2599, 2866, 2887` (`TICK_MS`) | transport heartbeat, idle timeout, reconnect | the heartbeat is the protocol |
| K3 | `loom/main.ts:767` | an empty interval holds the loop open while the signal handler flushes | a hold, not a check; commented at 763-765 |
| K4 | `loom/library/writing-a-tool-module/example.ts:15` | a timer that survives a reload | it is the lesson the entry teaches |
| K5 | `chrome.ts:135` (`wait(ms)`) | a delay the caller asked for | a verb, not a check |

**One-shot timeouts, graces, debounces and backoffs (50, READ in 3-5 lines of context each):**
- loom: `live.ts:352`, `providers/retry.ts:495, 504, 509, 862, 1002`, `shutdown.ts:654`, `tmpdir.ts:223, 445`,
  `repl/js_repl.ts:1046`, `repl/channel.ts:123`, `worker/worker.ts:682`, `worker/shell.ts:231, 295`,
  `worker/agent.ts:3267, 3361`, `worker/rollout.ts:1362, 1505`, `session.ts:1329`, `mcp_stdio.ts:153`,
  `providers/config.ts:1603`, `library/building-a-loom-app/app_mcp.ts:933, 1036` (the debounce on `Deno.watchFs`,
  1101: event-driven), `…/channel.ts:761, 848, 903`, `library/file-viewer/viewer_mcp.ts:775`, `chrome.ts:33`.
- loombot: `codex_signin.ts:526`, `app_channel.ts:131`, `routes.ts:1748, 2337`.
- client: `conversation.js:2209, 2614, 2620, 3013`, `panel.js:637`, `platform.relay.js:724, 2436, 3387`, the
  file-viewer app (`src/app.js:277, 740, 1789, 2164, 2496`), the task-board app (`src/app.js:342, 1533`), and
  the example apps (`example/src/app.js:289`, `example-ttt/src/app.js:506`).
- `retry.ts:495` is re-armed on every stream event, so it is a silence timeout driven by events, not a poll. The
  app `retryTimer`s back off after a failed read. NOT VERIFIED that none of them also re-reads on success.

**Loops with no timer inside** (stream readers, pagination, walking up directories): `repl/proc.ts:177`,
`app_mcp.ts:898`, `routes.ts:3075`, `trace_sink.ts:383`, `trace_upload.ts:436`, `main.ts:145, 532`. Also
`run_gzip.ts:556`, `segments.ts:505`, `pii.ts:668`, `worker/compactor.ts:312`, `providers/anthropic.ts:323`,
`providers/chatgpt.ts:524` and `search.ts:853`, which have no sleep in them (grep), but whose bodies I did NOT
read. About 70 `Deno.stat` sites and the `ps` readers (`proctree.ts:245`, `doctor.ts:160`, `js_repl.ts:448`,
`tmpdir.ts` sweep) are one-shot reads. The only exceptions are inside the loops above: `tasks.ts:1236` (P10) and
`devserver.ts:37` (P15). `registry.ts:527` is reached through P5.

**Counts:** 17 polls, of which 13 are replace (P1-P13) and 4 are keep (P14-P17: external processes, a port, a
protocol). 5 timers are kept because they are not polls (K1-K5), and 50 are one-shot. The replacements that
matter most are P5 (loombot's 250 ms push, which reads the disk four times a second while anyone watches), P1/P2
(D9), and P4 (the repl's look loop).

## 8. Proposed rule for `loom/AGENT.md` (lands with the first PR that removes a poll: PR 7)

> **No polling.** React to the event where the change happens: the append, the exit, the message, the close. A
> timer that re-checks state needs a comment, at the timer, saying why no event exists (an external process
> that sends no notification, a protocol that is itself polling). A single timeout, a heartbeat that IS the
> protocol, and a clock a person reads are not polls. A fixed sleep that stands in for an event (a page "settling")
> is one.

Not edited on main here; this is the text for that PR.
