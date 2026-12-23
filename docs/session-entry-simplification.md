# Session entry: one way in, one state out

Status: DESIGN NOTE for review. No code changes until it is agreed.
Citations are `file:line` on `origin/main` at 52272498 unless marked `acp-client` (PR #110, at 0e246c5a) or
`interface-lines` (at 9b847d2f). Each claim is labelled READ (read in the code), RAN (executed), or NOT VERIFIED.

## 1. Problem

One conversation history can be entered in many ways, and each feature works out for itself which way it came in:

- **new**: a new session file;
- **`--resume`** (TUI/web): `Session.open` reads the file and `trim`s it (`loom/session.ts:312,320`);
- **`--task-file x.jsonl` seed**: a fixture history that is "exactly a resume, from a file that is not this run's
  conversation" (`loom/session.ts:102-110`; `loom/sessions.ts:891`; `loom/main.ts:179-185`);
- **ACP `session/load`**: `trim(readSession)` (`loom/sessions.ts:843-844`), replayed, then resumed at the first prompt
  (`acp-client loom/acp/backend.ts:152-192`);
- and then, inside any of them: **crash-trim** adds a synthetic `NO_RESULT` reply to every unanswered call
  (`loom/sessions.ts:1015-1044`), **compaction** replaces messages with a summary (`loom/compact.ts:201`), and the
  harness inserts its own messages: the opening (`loom/worker/agent.ts:2089-2117`), refused-turn
  (`agent.ts:2771`, `refused_turn.ts:87`), front-end (`session.ts:118-132`), save-failed (`session.ts:147-168`).

So the question "what kind of open was this?" gets answered in many separate places (READ): `opts.seed` is checked
at `session.ts:315, 320, 326, 369, 572, 1451`; whether to run an opening was `onDisk?.length` (`session.ts:515`), and
on `acp-client` it is `opts.seed ? [] : resume` (`acp-client session.ts:523`). Every new feature adds another
check. Bugs this caused in #107/#110:

1. **A seed was treated as a resume.** Seeding went through `session/load` (`promptSeeded`, 4f31b1cc, deleted
   in af4a1b67), and `session.ts` has to special-case the seed again (`acp-client session.ts:523`) (READ).
2. **A load mounted no servers.** #107 moved client MCP mounts into the opening, and `Session.open` skipped the
   opening for any history on disk (`session.ts:515`), so `session/load` mounted nothing. Fixed in f7ce9496 (READ).
3. **A read cut off by a crash counted as made.** c45b23e0 passes the *trimmed* history "so a read cut off before
   its result by a crash is made again" (`acp-client session.ts:522-523`). But `trim` keeps the call and answers it
   with `NO_RESULT`, and `taskEntryRead` only checks whether the call is present (`acp-client loom/library.ts:180-183`).
   RAN on `acp-client`: an opening cut after its call, then trimmed, gives `taskEntryRead(…, trimmed).length === 0`.
   So the read is not made again. No test covers this (`tests/acp_load_test.ts` has none, READ).
4. **The replay comment does not match the code.** `replay` says a harness message (`from: "loom"`) "is not
   replayed" (`acp-client loom/acp/protocol.ts:272`), but it only filters `role: "user"`. The opening's assistant
   message and its results (`from: "loom"`, `agent.ts:2097-2108`) go through `project`, which never checks `from`
   (`protocol.ts:211-265`), so they are replayed as tool calls (READ; NOT VERIFIED by a test).
5. **library.ts parses another module's tool-call JSON.** `taskEntryRead` does `JSON.parse(c.function.arguments)`
   on stored assistant messages to tell whether the read already ran (`acp-client library.ts:180-187`). The
   library module ends up knowing the agent's wire shape and treating the code string as an identity.

Also READ: the synthetic `NO_RESULT` reply is stamped `from: "tool"` (`sessions.ts:1032-1038`), so nothing
downstream can tell it apart from a real result.

## 2. Decisions agreed

**D1. Delete CLI task mode and `--task-file`.** A resume plus an instruction replaces a seed. Today
`resolveTask` decides the mode from a positional, a pipe, or a file (`main.ts:174-198`), and the seed accounts for most
of the special cases above. *Rejected:* keeping the seed and turning it into a "fixture" open kind. That still
leaves a third way in, and every feature would still have to handle it.

**D2. `loom "x"` opens the TUI with `x` as the first message.** A pipe or `--task-file` exits 2 (`UsageError`,
`main.ts:742`) with a message pointing to `loom acp`. *Rejected:* keeping pipe-as-task. It is the one place where
stdin can mean two things (`main.ts:160-161`), and programs already have ACP.

**D3. Two entries only: open-new and open-existing.** TUI/web `--resume` and ACP `session/load` call the same
function. Only their lookup differs (`sessionPath` vs `storedFile`, `acp-client backend.ts:140`), and so does
the response to a missing id: `--resume` starts it, `load` refuses it. That decision stays in the caller.
*Rejected:* a separate load path in the ACP backend. Bug 2 came from exactly that split.

## 3. Decisions proposed

**D4. One open function, with an explicit state.** `openConversation(file | new)` returns
`{ history, state: "fresh" | "resumed" | "trimmed", trimmedCalls: string[] }`. `trimmed` means a resume where `trim`
had to answer calls. Features receive this state instead of re-checking `onDisk`, `seed` or lengths. The
front-end notice (`session.ts:369`) and the opening (D7) read it, and so does the rewrite decision
(`session.ts:326`). *Rejected:* a boolean `resumed`. Bug 3 shows that "resumed after a crash" needs its own value.

**D5. One API for harness-inserted messages.** There is a single constructor, `harnessMessage(about, role, content)`,
and `about.kind` is the one type field (the `About` union in `loom/provenance.ts:40-51` already exists). It replaces
the nine hand-built sites listed in §1 (`agent.ts:638-639, 2096, 2099, 2771`, `compact.ts:201`, `refused_turn.ts:87`,
`session.ts:127, 162`). `trim`'s `NO_RESULT` reply becomes `from: "loom", about: { kind: "no-result" }`.
Replay, `project`, ATIF usage (`loom/acp/atif.ts:289-298`, which already skips `from: "loom"`) and compaction all
decide with one shared predicate, `isHarness(m)` (today `isLoom`, `provenance.ts:81`). *Rejected:* one predicate per
consumer. That is how replay and its comment drifted apart (bug 4).

**D6. One helper `callResult(history, id)` owns the `NO_RESULT` meaning.** It returns
`{ status: "answered" | "no-result" | "absent", message? }` and is the only code that knows the `NO_RESULT` text
(`providers/rejection.ts`). *Rejected:* comparing against the content string wherever it is needed. That repeats
bug 3.

**D7. The opening is a pure function `opening(frontEndFacts, openState) -> string[]`.** Front-end facts are the
client's servers and whether the session is a task (see §4). Mounts depend only on the process, so they are always
included. The entry read is included unless `callResult(history, ENTRY_READ_ID)` is `answered`. The read gets a
fixed call id rather than being matched by its code string, which removes bug 5. The function lives with the
opening (`worker/agent.ts`), not in `library.ts`. It is unit-tested without a session.

## 4. Open question for Xiaohu: the task time limit (`--task-ttl` / `LOOM_TASK_TTL`)

Xiaohu leans to deleting it as well. What it does today (READ):

**(a) It closes the session before the client gives up.** Harbor sends no `session/cancel` and no signal; it tears
the container down (`loom/acp/backend.ts:7-9`). The limit is counted from process start (`acp/mod.ts:54,80`). A
prompt past it is refused (`backend.ts:226-232`). A turn that reaches it is interrupted and closed, with a notice
(`acp/live.ts:432-439`), and CLI task mode exits 1 (`worker/rollout.ts:294`, default 3600 s, `rollout.ts:471`).
Without the limit, this is what is still on disk: the conversation is saved every turn (`session.ts:530-534`),
each agent's trace is persisted whenever its transcript grows (`live.ts:209-212`), and the ATIF trajectory is
rewritten at most every 2 s, at once on a new tool call (`live.ts:23,288-301`), and after every prompt
(`backend.ts:245`). SIGTERM/SIGHUP/SIGINT run a full close (`flush_on_signal.ts:1`, `acp/mod.ts:121`). **A hard
kill loses:** up to ~2 s of trajectory, the turn in flight from the conversation, the close records (`sealedAt`,
`meta.json`, gzip of final files), and the final usage of that turn. NOT VERIFIED by a kill experiment. Whether
the trace directory survives a torn-down container depends on the harness's mount.

**(b) It is today's only "this is a task, nobody is present" signal.** It decides the opening's entry read
(`backend.ts:200-201`; `main.ts:239-241`) and, on `interface-lines`, the front-end line `"task"` vs `"client"`
(`interface-lines loom/worker/system_prompt.ts`, `main.ts`).

Options, all of which delete the limit as a clock:

- **(i) Drop the task/interactive distinction.** No entry read, no task line. *Cost:* the cheapest code. *Risk:*
  an agent running unattended asks questions nobody answers, and benchmark runs lose the guidance #107 added.
- **(ii) Replace it with something explicit the client sets**, e.g. `_meta.loom.unattended: true` on `session/new`,
  or an env var `LOOM_UNATTENDED=1`. *Cost:* one field. *Risk:* benchmark harnesses only set **environment per
  task** and send no cancel on timeout, so a `_meta` field never arrives from them. It has to be the env var (or
  both), and the signal is lost silently for a harness that does not set it.
- **(iii) Keep the variable only as a signal** (its value ignored or advisory). *Cost:* none for harnesses
  already configured. *Risk:* a name that says "time limit" but sets no limit misleads both readers and setters.

**Recommendation: (ii) with an env var plus `_meta`**, and `LOOM_TASK_TTL` accepted for one release as an alias
that sets only the signal and prints a deprecation line. It keeps existing benchmark configs working. If the
early close in (a) turns out to matter, a kill experiment will show it, and that should settle the question rather
than the current clock. **This is Xiaohu's call.**

## 5. Tests

- Every entry-path test drives `loom acp` through the shared client (`loom/acp/client.ts`, #110).
- An **entry-path matrix** helper: for each state {fresh, resumed, trimmed-mid-opening, trimmed-mid-turn,
  compacted} × front end {TUI, ACP new, ACP load}, it builds the history on disk and asserts opening calls,
  replayed updates, ATIF usage rows and the rewritten file. Bugs 2–4 above each become one cell.
- Rules: **no wall-clock asserts** (use a fake clock or ordering). **Every behaviour a comment claims has a
  test**, and review asks for the test that pins it.

## 6. Order of PRs (rough size)

1. `callResult` + `harnessMessage`/`isHarness`, NO_RESULT becomes `from: "loom"`; consumers switch (≈300 lines,
   mostly mechanical; includes a converter for stored files with the old `from: "tool"` stub).
2. Entry-path matrix helper + the cells for today's behaviour, bug cells marked expected-fail (≈300).
3. `openConversation` with explicit state; `Session.open` and ACP load both call it (≈250, removes ≈100).
4. `opening(facts, state)` as a pure function; `taskEntryRead`'s JSON parse removed (≈150).
5. Delete CLI task mode, `--task-file`, the seed; `loom "x"` opens the TUI; pipe exits 2 (≈−600 net, plus
   moving remaining task-mode tests to ACP).
6. The time-limit decision from §4 (≈100 either way).

#110 should land first, without its opening/seed parts, or rebase onto 1–4.
