# One predicate, one clock, one budget, one place that decides

Card `t20261028-195314-9682` (findings R5, R6, R7, R8, R12 of `docs/relay-review-2026-10-28.md`), 2026-10-28.
Branch `one-predicate`, based on `a84d04a`.

This document is the card's two counts, before and after, and the mapping from every number this branch removed
to the rule that replaced it. The prose that argues each rule lives beside the code it governs.

## 1. The counts

**The counting rule, so the two columns are comparable and reproducible.** Comments are stripped, then a SITE is
a CODE LINE in shipped code (`client/`, `relay/`; not tests) that matches one of six patterns, one per question

- `Q1 ready?`, `Q2 dead / put a link back`, `Q3 is a dial in flight`, `Q4 did the wire answer`, `Q5 what the
status says`, `Q6 how long may the wire be silent`. The script is 40 lines and was run against both trees; the
  per-question lines are below. A NUMBER is a constant that governs a re-dial decision - a gap, a deadline, an
  attempt count, a patience.

| What                                               | Before `a84d04a`       | After                       | Where it went                                     |
| -------------------------------------------------- | ---------------------- | --------------------------- | ------------------------------------------------- |
| Sites answering "is this link alive" (6 questions) | **100**                | **97**                      | Q1 only                                           |
| - Q1 "is it ready?"                                | 13                     | **10**                      | R6                                                |
| - Q2 "is it dead / put one back"                   | 37                     | 37                          | the act behind them merged, not the triggers (R5) |
| - Q3 "is a dial in flight"                         | 3                      | 3                           | unchanged                                         |
| - Q4 "did the wire answer"                         | 13                     | 13                          | unchanged                                         |
| - Q5 "what does the status say"                    | 10                     | 10                          | unchanged                                         |
| - Q6 "how long may it be silent"                   | 24                     | 24                          | unchanged (R7 changed a VALUE, not a site)        |
| **The link-operand spellings of `ready === true`** | **4** + 1 in prose     | **1**                       | R6                                                |
| Places that stop a client and dial a new one       | **4**, in 3 spellings  | **1** (`redialNow`)         | R5                                                |
| Writers of `client = null`                         | **3**                  | **1** (`dropRefusedClient`) | R5                                                |
| Spellings of "a window is already spending dials"  | **3**                  | **1** (`redialRunning`)     | R5                                                |
| Callers of the bounded redial budget               | **2**                  | **1** (`handshakeExpired`)  | R12                                               |
| Idle timeouts governing one wire                   | **2** (75 000, 90 000) | **1** + a grid point        | R7                                                |
| Numbers the redial spends                          | **18**                 | **16** (+1 derived)         | R8 (1), R7 (1)                                    |
| Answers `renewalAnswer` may give                   | **3**                  | **2**                       | R12                                               |

**Three lines moved, and they are the three inline copies.** The base's Q1 lines include exactly four
link-operand spellings in `platform.relay.js` - `tunnelUp` at `:234`, `redialRefused`'s `up` at `:780`,
`upNow` at `:810`, and `handshakeExpired` at `:984` - and the branch has one, `upNow(held)` at `:243`. The
six `status.phase === "ready"` lines are unchanged and are NOT the same question (a report from `relay/peer.ts`
about the peer, not a link in the page's hand); neither is `workers.ready`, which is service-worker registration.

The review's "17 places over 6 questions" and this 100 are the same fact counted at two granularities: the
review counted distinct named decisions, this counts each LINE inside them, which is what a reader tracing one
close has to hold.

### The numbers, before and after

| Number                                 | Before                     | After                              | Home                                                                                  |
| -------------------------------------- | -------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `REDIAL_ATTEMPTS`                      | 3                          | 3                                  | unchanged                                                                             |
| `REDIAL_FIRST_GAP_MS`                  | 1500                       | 1500                               | unchanged                                                                             |
| `REDIAL_PATIENCE_MS`                   | 1500                       | **gone**                           | `REDIAL_FIRST_GAP_MS`; the window is folded from `redialStep` into `REDIAL_WINDOW_MS` |
| `REDIAL_WINDOW_MS`                     | (prose: "six seconds")     | **6 000, derived**                 | the fold - R8                                                                         |
| `ABSENT_REREADS`                       | 1                          | 1                                  | unchanged (moved by card 6256 tonight)                                                |
| `ABSENT_GAP_MS`                        | 500                        | 500                                | unchanged (moved by card 6256 tonight)                                                |
| `ABSENT_DEADLINE_MS`                   | 8 000                      | 8 000                              | unchanged                                                                             |
| `HANDSHAKE_DEADLINE_MS`                | 10 000                     | 10 000                             | unchanged                                                                             |
| `RESUME_REDIAL_MS`                     | 10 000                     | 10 000                             | unchanged                                                                             |
| `LINK_PING_MS`                         | 4 000                      | 4 000                              | unchanged                                                                             |
| `PROBE_TICK_MS`                        | 100                        | 100                                | unchanged                                                                             |
| `TICK_MS`                              | 1 000                      | 1 000                              | unchanged                                                                             |
| `HEARTBEAT_MS`                         | 30 000                     | 30 000                             | the wire's one heartbeat                                                              |
| `IDLE_TIMEOUT_MS`                      | 90 000                     | 90 000                             | the MACHINE's patience: three beats                                                   |
| `relay/peer/client.ts` `heartbeatMs`   | 30 000 (a second spelling) | **`?? HEARTBEAT_MS`**              | R7                                                                                    |
| `relay/peer/client.ts` `idleTimeoutMs` | 75 000                     | **`?? HEARTBEAT_MS * 2`** = 60 000 | R7 - a grid point, and a behaviour change                                             |
| `BACKOFF_BASE_MS` / `MAX` / `STABLE`   | 500 / 30 000 / 60 000      | unchanged                          | the peer's own re-dial, untouched                                                     |

Eighteen numbers to sixteen, and the two that left have homes: `REDIAL_PATIENCE_MS` is `REDIAL_FIRST_GAP_MS`
(it always was: two `1500`s six lines apart), and the page's `30 000` heartbeat was `HEARTBEAT_MS`.

## 2. Removed number -> home

- **`REDIAL_PATIENCE_MS` (1500) -> `REDIAL_FIRST_GAP_MS`.** Same value, so no behaviour change. The premise
  that died: it was separated when "how long the last dial is given" was thought to be a different question
  from "the gap between dials", and its own doc block then said it WAS the same number. The "six seconds" is
  now `REDIAL_WINDOW_MS`, folded from `redialStep`, so moving either input moves the window.
- **`relay/peer/client.ts`'s `30 000` heartbeat -> `HEARTBEAT_MS`.** Same value, no behaviour change; one
  spelling of the wire's heartbeat instead of two.
- **`relay/peer/client.ts`'s `75 000` -> `HEARTBEAT_MS * 2` (60 000).** A BEHAVIOUR CHANGE, below.
- **`nothingToRenew`, `renewalAnswer`'s "redial", and the renewal as a caller of the budget -> `renew()`'s
  `ok: true`.** A BEHAVIOUR CHANGE, below.

## 3. Behaviour changes, each separable in its own commit

1. **`4635ea4` (R7) - the page's idle patience, 75 000 -> 60 000 ms.** One wire, one grid: ping at one
   heartbeat, the page stops waiting at two, the machine at three. 75 000 was 2.5 beats and no comment, test or
   commit recorded a decision for it. **Effect: a page gives up on a silent relay 15 seconds sooner.** In
   practice this is a backstop the page rarely reaches - `probeLink` answers in 4 s and the handshake deadline
   in 10 s - which is exactly why the number had never been exercised.
2. **`d0cbf76` (R12) - the renewal's "nothing to renew" path.** **Effect: on that path the page makes 1 fresh
   dial at once instead of 3 over 6 s, and if the dial never completes the sentence arrives at about 16 s (the
   10 s clock plus the 6 s window) instead of about 6 s.** The path is a race (the store changing between
   `renewal.due`'s test and `renew()`'s), not a state. Four callers of `renew()` now see `ok: true` where they
   saw `ok: false`, and each one's answer is "try once more, then the same answer": the status handler (one
   fresh dial), `panel.js` `authedFetch` on a 401 with a fine lease (one extra request, then the same door),
   `conversation.js` `renewForFrame` (the frame retries instead of being told a false answer), and
   `conversation.js` `uploadFetch` (one extra request, then the machine's own 401 words). No recovery is
   removed at any of them.

No other commit changes a timeout, a retry count, or a sentence. `be66235` (R5), `075088f`/`c07673f` (R6) and
`db86a96` (R8) are behaviour-preserving by construction.

## 4. What was deliberately NOT changed

- **The four triggers stay four.** `absentStep` (a machine that is absent), `handshakeStep` (a handshake that
  hung), `resumeStep` (a page back from a suspension) and `boundedRedial` (a dial the relay refused) answer
  four different questions. What R5 unified is the ACT they all perform and the number that counts it.
  Collapsing the questions would change when a link is given up on - that is a behaviour change, not a merge.
- **`renewalGuard.due` and `absentStep` still read `phase !== "ready"` off a STATUS.** That is a report from
  `relay/peer.ts` about the peer, not a link in the page's hand, so it is not a fifth spelling of `upNow`.
  `renewalGuard.due`'s test is also redundant at its one call site (the handler has already excluded `ready`),
  but deleting it would change what that function promises a test, for no number.
- **`relay/protocol.ts`'s `keepalive` and `Reconnect`** are the wire's own machinery, shared with the machine.
  R7 took the page's figure onto the wire's grid rather than teaching the wire a second one.
- **The relay server, `settings_view.ts`, `client/conversation.js`'s send path, the notify code and the v4
  migration were not touched.** `conversation.js` reads two answers from `renew()` and both changes there are
  consequences of `renew()`'s single answer, described above; not a line of that file changed.

## 5. Unit tests, and the mutants that prove each new guard

Every new guard was mutated to red before it was trusted, one mutant at a time against one file (two mutants
run concurrently on one file race, and both read GREEN).

| Guard                                           | File                            | Mutant                                                               | Result             |
| ----------------------------------------------- | ------------------------------- | -------------------------------------------------------------------- | ------------------ |
| the window is derived, not asserted             | `client_redial_test.ts`         | last wait `* 2`                                                      | RED, 2 failed of 9 |
| the gap is the only input                       | `client_redial_test.ts`         | `REDIAL_FIRST_GAP_MS` 1500 -> 1000                                   | RED, 4 failed of 9 |
| the predicate is spelled once                   | `client_one_rule_test.ts`       | `ready === true` re-inlined in `handshakeExpired`                    | RED, 2 failed of 2 |
| nothing reaches around it                       | `client_one_rule_test.ts`       | `client.ready` read in `dialingNow`                                  | RED, 1 failed of 2 |
| the predicate is asked, not approximated        | `upload_across_refresh_test.ts` | `upNow` drops `held.ready`                                           | RED, 1 failed of 6 |
| one writer of `client = null`                   | `client_one_rule_test.ts`       | a second `client = null` in `redialNow`                              | RED, 1 failed of 3 |
| one place dials                                 | `client_one_rule_test.ts`       | `dropRefusedClient(); startRemote();` re-added in `handshakeExpired` | RED, 1 failed of 3 |
| the page's patience is two beats                | `relay_peer_client_test.ts`     | `idleTimeoutMs ?? 75_000`                                            | RED, 1 failed of 6 |
| ... and not the wire's three                    | `relay_peer_client_test.ts`     | `?? HEARTBEAT_MS * 3`                                                | RED, 1 failed of 6 |
| `renewalAnswer` has two answers                 | `client_redial_test.ts`         | the `nothingToRenew` arm restored                                    | RED, 1 failed of 9 |
| `renew()` says `ok` when the credential is fine | `client_redial_test.ts`         | the failure-with-a-flag restored                                     | RED, 1 failed of 9 |

Controls: a comment-only mutation stays GREEN (9 of 9), so the harness is not always-red.

## 6. The rig

`test/browser-test/relay_redirect.ts --local` through a loom-hq worktree whose `loom/` mapping points at the
tree under test, so the page is built from these bytes - a real Chrome, a real workerd edge, a local D1, a real
signed client lease.

|                       | this branch | base `a84d04a` |
| --------------------- | ----------- | -------------- |
| rows                  | **5 of 7**  | **5 of 7**     |
| rows 1, 2, 3b, 4, 5   | PASS        | PASS           |
| rows 3, 6             | FAIL        | FAIL           |
| the sentences printed | identical   | identical      |

**IDENTICAL BEFORE AND AFTER, sentence for sentence.** Both FAILs are in the base, and they are stale rows,
not a broken page: row 3 requires the sentence to be LATE (`early.said === ""`) and its own header still says
"STAYS ~5s", but `absentStep` is now one re-read 0.5 s later (tonight's card 6256), so the sentence is already
there at the first sample; row 6 demands `#composermsg` start with "no machine is connected to the relay" and
`absentSentence` now quotes the relay's own close words, so a `DEVICE_GONE_CLOSE` correctly reads "the device
went away". Both rows encode the pre-2026-10-28 behaviour. `client/AGENT.md` now records this.

**What this rig cannot reach, and what therefore remains unmeasured against these bytes.** The dev stack's
device socket is not a loombot, so the handshake past admission never completes and a present machine sits at
`handshaking` - never `ready`. The gate's three named rows (a fresh Chrome to `#wslist` rows and a `ready`
link; the frozen device's sentence at 75 s; the phone viewport's hide/show resume) are properties of the page
served by `relay.loombot.ai`, and this branch was neither pushed nor deployed, so those rows were NOT run
against it - measuring them would have measured the deployed bundle and reported a green row about the wrong
bytes. They are the residual risk, and the deploy that carries this branch is what closes them.

## 7. Gates

| Gate                                                                                                                                 | Result                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `deno task typecheck`                                                                                                                | exit 0                                                                                                                                       |
| `deno fmt --check`                                                                                                                   | 647 files clean                                                                                                                              |
| `deno lint`                                                                                                                          | 9 problems, all in `loom/library/task-board/page/app.js`, which this branch does not touch - **the same 9 on `main`**                        |
| `tests/client_*.ts` + `tests/relay_peer_client_test.ts` + `relay_peer_test.ts` + `relay_protocol_test.ts` + `relay_dial_out_test.ts` | **132 passed, 0 failed**                                                                                                                     |
| `deno task test` (everything)                                                                                                        | **2700 passed, 4 failed, 5 ignored** - and all four fail identically on `main` (below)                                                       |
| `deno task pages:build`                                                                                                              | run; `loombot/page_assets.json` is byte-identical (the LOCAL client builds from `platform.js`; this branch touches only `platform.relay.js`) |
| the relay client build (`tools/client_build.ts`)                                                                                     | builds; no "Import will always be undefined" warning, which is the check `client/AGENT.md` names for the two-platform seam                   |

**The four full-suite failures are not this branch's, and each was checked against `main` rather than assumed.**
`tests/list_audit_test.ts`: `deno run -A tools/list_audit.ts` prints a byte-identical report on main and here - 10
duplicated lists, 19 ledger rows, the same `FAILED`; the only diff is the checkout path and main's 533 vs 531 `.ts`
files, because another lane added two. `tests/loombot_provider_page_test.ts` twice: the same two tests and the same
`45 passed | 3 failed` when run on main at `5be30c4`. `tests/library_front_matter_guard_test.ts`: it names
`~/.loom/library/lost-ack-in-a-real-browser/README.md`, another lane's entry in the PERSONAL library, which every
worktree shares and so fails identically everywhere.

One test was found red and was not caused by this branch: `client_resume_redial_test.ts`'s "gone eleven
seconds" asserted `hiddenFor >= 11_000` while reading its clock BEFORE the fire handler read its own, so it held
only when both `Date.now()` calls landed in the same millisecond. Measured 2 red runs in 3 on a loaded machine
at 10 999. Fixed in `a51b17b` by reading the clock after the fire; the batch then ran 3 of 3 green.
