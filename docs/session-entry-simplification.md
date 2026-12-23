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
