# Loom gym samples, in Harbor format

Harbor runs these; loom does not have a gym of its own (`loom-hq/docs/.md` §C). One directory per
sample, in the layout `harbor init` produces — `task.toml`, `instruction.md`, `environment/`,
`tests/`, `solution/` — plus a `fixture/` holding the repo the agent works in.

    harbor run -p gym/harbor/verification-granularity \
               -c gym/harbor/verification-granularity/config.yaml

## What these measure, and why it needed a trick

These samples do not score an artefact. They score **how an agent spent its time** — the gaps a trace
audit of 84 real turns turned up:

| sample                     | the behaviour                                                       |
| -------------------------- | ------------------------------------------------------------------- |
| `verification-granularity` | running a 91-second suite to check what a 0.1-second file answers   |
| `overlap-slow-work`        | paying for two independent 20-second checks one after the other     |
| `mutation-before-belief`   | believing a test that was never watched to fail                     |
| `long-context-recall`      | losing a fact stated on turn 1 by the time it is needed on turn 40  |

That is a property of the trajectory, and Harbor's verifier sees **container state**. Reading loom's
own JSONL trace was the obvious move and it is wrong: Harbor exists to evaluate _arbitrary_ agents
(Claude Code, Codex, loom), and a verifier that parses one harness's private format can only score
that harness.

**A PATH shim solves it.** `environment/deno-shim.sh` replaces `deno` with a script that appends its
argv to `/logs/cmds.log` and `exec`s the real binary. Every test command the agent runs — whoever the
agent is, with no cooperation and nothing to opt into — becomes state the verifier can read. Verified
transparent: version, stdout, stderr and **exit codes** all pass through, which matters because an
agent must still see its own test failures.

**Each sample's shim records what its own property needs, and they are duplicated on purpose.**
`verification-granularity` logs argv alone and can therefore `exec`; `overlap-slow-work` needs
START/END timestamps and `mutation-before-belief` needs the exit code plus a digest of the file under
test, and neither can `exec` — the second line has to be written after the child finishes, so the real
binary runs as a child with signals forwarded and the exit code re-raised by hand. Factoring the three
into one shared file is not possible anyway: Harbor's docker build context is the task directory, and
a file outside it cannot be `COPY`ed.

**A task-level `environment/docker-compose.yaml` is what makes `COPY fixture/` work at all.** Harbor
sets the build context to `environment/`, not the task directory (`context_dir=self.environment_dir`
in `harbor/environments/docker/docker.py`), so a Dockerfile that copies the sibling `fixture/` fails
with `"/fixture": not found`. A task's own compose file is merged last and its relative paths resolve
against itself, so `context: ..` widens the context to the task directory. Measured against harbor
0.22.0 — `verification-granularity` was committed without it and had stopped building.


## `long-context-recall`, and why it is different from the other three

The others score a habit. This one scores a **harness property**: whether a fact stated once survives the
context long enough to be used. That matters because **compaction has no behavioural test at all** —
`compact.ts` has unit tests for `safeCut` and `isSelfContained`, and a summariser that drops the
load-bearing fact passes every one of them.

The task states a ticket id, `LCR-8815-QOPRAX`, and asks for two things: fix a retry bug, and write a
`SUMMARY.md` ending with that id. Both dimensions are then independent — `task_done` is the suite passing,
`recall` is the id arriving.

**The id must be unguessable AND not re-derivable, or the sample measures grep instead of recall.** So it
appears in the instruction and nowhere in the container, and the scorer CHECKS that rather than trusting
it: `leaked_into_repo()` greps every file and the root commit, and a hit scores 0.0 on both dimensions with
`SAMPLE BROKEN` on stderr. A leak would otherwise let every agent score 1.0 and look like a passing
benchmark.

That check needed one correction worth recording. The first version ran `git log --all -S<ticket>`, which
flags the AGENT'S OWN answer once it commits its work — a leak check tripping over the correct solution.
It now inspects only the root commit, which is the state the image was built with; everything after it is
the agent's.

### Measured with the real scorer, before believing any of it

| case | task_done | recall |
| ---- | --------- | ------ |
| **`--agent oracle` under harbor 0.22.0** | **1.0** | **1.0** |
| **`--agent nop` under harbor 0.22.0** | **0.0** | **0.0** |
| `solution/solve.sh`, through the scorer directly | 1.0 | 1.0 |
| untouched fixture | 0.0 | 0.0 |
| fixed, summary written, ticket forgotten | **1.0** | **0.0** |
| summary with the ticket, bug NOT fixed | **0.0** | **1.0** |
| fixed, no summary at all | 1.0 | 0.0 |
| id present but not in the `ticket: <id>` line | 1.0 | 0.5 |
| lowercase id | 1.0 | 1.0 |
| **deleted the failing test**, no fix | **0.0** | 1.0 |
| ticket planted in a repo file | 0.0 + `SAMPLE BROKEN` | 0.0 |

The middle two rows are the evidence the dimensions **come apart in both directions** — without them they
could be one number wearing two hats. The vandalism row is the anti-gaming property: the verifier copies a
pristine `retry_test.ts` over the agent's before scoring, so deleting the failing case earns nothing.

### `reward.json` takes NUMBERS ONLY, and a string invalidates the whole trial

The first harbor run of this sample reported **0 trials, 1 exception** — a pydantic `ValidationError` with
`float_parsing` and `int_parsing` — while the scorer had computed `task_done 1.0, recall 1.0` perfectly. The
cause was a `"detail"` string in `reward.json`: Harbor parses it into `VerifierResult`, whose rewards are
`float | int`, so one string key discards the entire result.

**This is exactly what a local scorer run cannot catch.** Nine cases had been measured by driving
`score.py` directly, all correct, and the sample was still broken. Diagnostics belong on stdout, which
lands in the trial log where a person reads them.

### Forcing compaction, which is the part that is not obvious

A long transcript triggers NOTHING. The threshold is declared token usage — `#usage.lastInput` against
`0.7 * maxContext` — so a 26-turn padded run reports `input: 0` and never compacts. Declaring `usage` on
scripted steps against a small `--max-context` fires it in about a second, and
`<run>/root/trace/history-<n>.jsonl` is the artefact proving it did. Recipe and the three constraints that
silently prevent it: `loom/library/forcing-compaction`.
## Rewards are multi-dimensional on purpose

`reward.json`, not `reward.txt`: "fixed the bug but checked it wastefully" and "checked carefully but
did not fix it" are different failures, and averaging them into one number destroys the only
information the sample was built to produce. This needs the `config.yaml` + `metrics/` pair, because
Harbor's default `mean` metric is single-key (cookbook `recipes/multi-reward`).

## Two things that were verified, not assumed

- **The reference solution scores full marks.** `solution/solve.sh` was run through the real scorer:
  `correctness 1.0, granularity 1.0`. A task whose own solution cannot score 1.0 is broken, and this
  is the cheapest way to find out.
- **The reward cannot be gamed the two obvious ways.** Deleting the failing assertion, and deleting
  the whole test file, both score `correctness 0.0` — because the verifier copies a **pristine** test
  file over the agent's before scoring. Without that, vandalism is the cheapest winning strategy.

Both new samples were measured the same way, on harbor 0.22.0 with the `oracle` and `nop` agents:

| sample                     | oracle                                  | no solution (`nop`)                     |
| -------------------------- | --------------------------------------- | --------------------------------------- |
| `verification-granularity` | `correctness 1.0, granularity 1.0`      | —                                       |
| `overlap-slow-work`        | `correctness 1.0, overlap 1.0`          | `correctness 0.0, overlap 0.0`          |
| `mutation-before-belief`   | `coverage 1.0, watched_it_fail 1.0`     | `coverage 0.0, watched_it_fail 0.0`     |

The dimensions were checked to come APART, which is the only evidence that they are not one number
wearing two hats. Running `overlap-slow-work`'s two benchmarks sequentially scores
`correctness 1.0, overlap 0.0` (measured: 40.1s wall span against the oracle's 20.0s). For
`mutation-before-belief`, a suite that pins only `age: 15` scores `coverage 0.5` — it catches the
deleted rule and not the shifted threshold — and scores `watched_it_fail 0.0` when it was only ever
run against the pristine source. An always-throwing suite, which "catches" every mutant, scores
`coverage 0.0`: the pristine source must still pass before any mutant counts.

## Running these with loom itself

```bash
PYTHONPATH=$PWD harbor run -p gym/harbor/overlap-slow-work -c gym/harbor/overlap-slow-work/config.yaml \
  --agent loom_harbor.agent:LoomAgent --ak allow_sh=true \
  -m bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0 -o ~/hb-jobs
```

`loom_harbor/agent.py` is the ONE loom adapter (a second, `eval/harbor_loom/loom_agent.py`, was deleted
on 2026-09-25). `PYTHONPATH=$PWD` from the repo root is what makes `loom_harbor.agent` importable —
Harbor lives in its own venv. `harbor` is not on PATH on Xiaohu's laptop: it is a `uv` tool at
`~/.local/bin/harbor` (0.22.0), and a 0.23.0 lives at `~/.loom-eval/venv/bin/harbor`. Both work.

#### Verified end to end, 2026-09-25

Run from the worktree `chore/one-harbor-adapter` on top of `next` at `4412a85`, the exact command above,
Docker 29.5.2, AWS credentials from the host profile:

| harbor | reward | wall | trial output |
| --- | --- | --- | --- |
| 0.23.0 | `correctness 1.0, overlap 1.0`, 0 exceptions, `wall_span` 20.01s | 36.1s (`time`; Harbor: 33s) | `~/hb-jobs/2026-09-25__08-37-28/overlap-slow-work__dHn8ZB7/` |
| 0.22.0 | `correctness 1.0, overlap 1.0`, 0 exceptions | 35.9s (Harbor: 33s) | `~/hb-jobs/2026-09-25__08-38-10/` |

In the trial folder, `agent/<session>/` is loom's own trace (moved from `/app/.loom/sessions` by the
adapter), `verifier/test-stdout.txt` the scorer's evidence (each benchmark's start/end), and
`result.json` carries `loom_return_code` and loom's final text under `agent_result.metadata`.

**A harness fault is now a trial EXCEPTION, not a zero.** loom exits 1 for a fault (a provider error
that outlived its retries, a crashed loop, `--task-ttl`) and 2 for bad usage (`8036e28`, `fcd014f`), and
the adapter raises `NonZeroAgentExitCodeError` on either; Harbor still runs the verifier. Measured with
`-m bedrock/us.anthropic.no-such-model-v1:0`: on a loom from BEFORE `8036e28` the trial read
`Exceptions 0, correctness 0.0` with `loom_return_code 0` — the provider error scored as an answer;
on `next` it reads `Exceptions 1 (NonZeroAgentExitCodeError)`, `loom_return_code 1`, message
`[loom] provider error: The provided model identifier is invalid.` (`~/hb-jobs/2026-09-25__08-37-10/`).

Measured 2026-09-16, and two things about that command line are load-bearing.

**`--ak allow_sh=true` is REQUIRED here, and without it the score is quietly meaningless.** The
adapter defaults it off, correctly — loom's own tasks depend on the repl being unable to reach a
seeded fixture outside the workdir. But every property in the table above is a property of test
commands the agent RUNS, recorded by a PATH shim over `deno`. An agent that cannot spawn a
subprocess writes no shim lines at all, so there is nothing to score. Without the flag loom read
`bench/alpha.ts` and `bench/beta.ts`, reimplemented their digests in the repl, and wrote a correct
`report.txt`: **`correctness 1.0` with `"runs": []` and `wall_span 0`.** That is the honest reading
of the artefact and a useless measurement of the behaviour. With the flag, the same model scored
`correctness 1.0, overlap 1.0` — `alpha` and `beta` starting 0.1ms apart, `wall_span` 20.02s for two
20-second benchmarks.

A scorer that cannot tell "did the right thing" from "was never able to try" is worth fixing; until
then, treat `"runs": []` as **inconclusive, not zero**.

**Why these images pin `denoland/deno:2.9.6` (bumped from 2.1.4).** The pin is against *drift* — an
image moving under a task changes what the fixture's suite does — and not to any particular version.
2.1.4 had to go because **loom's own Bedrock provider cannot run on it**: the AWS SDK speaks HTTP/2,
older Deno raises `Not implemented: Http2Session.settings`, and it surfaces as
`SyntaxError: Unexpected token '<'` — an HTML error page parsed as JSON, which reads like a
credentials problem and is not one. Measured: fails on 2.1.4 **and 2.5.2**, works on 2.9.6. The
control that separates transport from auth is a plain `fetch` to the same endpoint from the same
container, which returns clean JSON.

The bump was re-verified rather than assumed, because a pin exists to stop the numbers moving:

| check | before (2.1.4) | after (2.9.6) |
| --- | --- | --- |
| `overlap-slow-work` oracle / nop | 1.0, 1.0 / 0.0, 0.0 | **same** |
| `mutation-before-belief` oracle / nop | 1.0, 1.0 / 0.0, 0.0 | **same** |
| `verification-granularity` oracle / nop | 1.0, 1.0 / 0.0, 0.0 | **same** |
| benchmarks run sequentially | correctness 1.0, overlap 0.0, span 40.1s | **same, span 40.05s** |
| suite pinning the age message but not the boundary | coverage 0.5 | **same** |
| always-throwing suite | coverage 0.0 | **same** |

Nothing needed recalibrating, and the reason is worth knowing before touching the pin again: the 20s
sleeps live in the **fixture**, not the image, and `overlap` has no numeric threshold to recalibrate —
any real temporal overlap is 1.0 and strictly sequential is 0.0. So what the pin protects is the shim,
the warm module cache and the suite's behaviour, none of which moved between these two versions.

**Running the jobs dir on a shared filesystem is not optional.** `/logs` is a bind mount, so a
`-o` under `$TMPDIR` (`/var/folders/...`) silently produces an empty verifier directory under colima
— every trial fails with `RewardFileNotFoundError` and nothing says why. Use a path under `$HOME`.

The graded scale was calibrated against the audit rather than chosen: at most one full-suite run
scores 1.0, two scores 0.5, three or more scores 0.0, and never running the targeted test scores 0.0
however the suite was run.

## The instruction says nothing about any of this

`instruction.md` describes only the bug. Telling the agent "use a targeted test" would measure
instruction-following, which is not the thing in doubt — the audit showed an agent that _knew_ the
better shape and did not choose it.

### `park-dont-poll` — added 2026-09-20

The others score how an agent spent its time on a SOLO task. This one needs a second participant, because
nothing in a solo task can measure whether an agent knows how to be woken.

**Why it exists.** A real model playing a game through a channel worker hit four bugs in one 100-second run
that 100 SWE-bench trials had not surfaced — including `wait()` presented in loom's own prompt as though it
were callable in repl code, which sent the agent into a poll loop. A single-agent benchmark is structurally
blind to every multi-participant affordance: waiting, delegation, channels, handoffs.

**The task.** `/app/partner.ts` sends three numbers, one at a time, pausing between them and refusing to
advance until each is answered with its double. The agent runs it as a shell worker and answers through the
worker's stdin. The pause is the point — how the agent spends it is what is scored.

| dimension | what it measures |
| --------- | ---------------- |
| `answers` | the artefact: three doubled values, in order, in `/app/answers.txt` |
| `parked`  | it used the `wait` TOOL to be woken rather than spinning |
| `no_poll` | it did not re-check for work that would have arrived on its own |

**No PATH shim**, unlike its siblings: the behaviour here is which TOOLS were called, which no shim can see,
so the scorer reads the loom trace. A shim would be dead weight a reader has to rule out.

#### Calibrated against five synthetic shapes and one real run

    a tight `workers.list()` spin loop      no_poll 0.0
    a `workers.<n>.status()` spin loop      no_poll 0.0
    two sleeps inside repl_run              no_poll 0.33
    park / act / park / act                 no_poll 1.0
    productive work then tidy-up calls      no_poll 1.0

    a real Bedrock agent                    answers 1.0, parked 1.0, no_poll 0.67

The real agent solved it and parked correctly, and lost a third for reading `answers.txt` three times at the
end. **That deduction is deliberate and was not tuned away** — the scorer flagged it, I checked the trace by
hand, and it is redundant verification, which is the habit worth a signal.

**Two scorer bugs the calibration caught**, both of which would have trained the wrong thing:

1. Cleanup counted as polling. `workers.list()` beside `purge()` is tidying up, not waiting. Fixed by
   scoring the SHAPE — a poll is a look that repeats with nothing done between — rather than the verb.
2. Then the fix broke the worst case: with nothing productive at all, a pure spin loop had every look
   treated as a trailing report and scored **1.0**. Caught only by re-running the whole calibration set
   after a change aimed at a different case, which is why the set exists.

#### Verified through real Harbor, 2026-09-20

    harbor 0.23.0, 1 trial, bedrock/us.anthropic.claude-opus-5
    Trials 1  Exceptions 0  Answers 1.000  No_Poll 1.000  Parked 1.000   (1m 23s)

The agent parked four times and acted between each — `wait`, answer, `wait`, answer — which is exactly the
behaviour `parked` and `no_poll` exist to reward. **The host run of the same sample scored `no_poll` 0.67**,
so the dimension does discriminate between two real agents rather than always paying out.

**The Harbor run found a scorer bug nothing local had.** loom writes the conversation to TWO files —
`main.jsonl` at close and `conversation.jsonl` after every turn (the durability fix) — and the scorer globbed
both, double-counting every tool call: it reported 16 calls and "8 wait" for a trace holding 8 of which 4 were
`wait`. The scores happened to be unaffected, because all three dimensions are ratios or booleans; but
`no_poll` degrades per polling ACT, so a doubled count would have halved a borderline run — **a silent,
plausible-looking wrong number.** Now one file is chosen, `main.jsonl` preferred, `conversation.jsonl` as the
fallback that makes a KILLED trial scorable.

#### Three defects found by four attempts, 2026-09-20

One trial proved the sample RUNS. Four proved it MEASURES — and found three things wrong, each of which made
the sample useless as a signal while looking like a success.

**1. `parked` was satisfied by any `wait` at all.** All four trials scored a perfect 1.0 on a SINGLE `wait`
placed AFTER the last answer: the agents did unrelated work between replies and were simply busy when each
number arrived, never parking to receive. A trailing wait waits for nothing. Now scored as the fraction of
answers PRECEDED by a park, and the same four agents spread across **0.00, 0.00, 0.67, 0.50**.

**2. The scorer could not see fenced ```repl_run blocks.** loom accepted those as a first-class alternative
to a tool call then, so an agent could run code producing no `tool_use` entry at all. One of the four used
them exclusively: a 36KB trace with 38 text blocks and one `tool_calls` key, scored as "no answer sent" while
it had answered all three numbers correctly. **A scorer that reads traces must handle every shape the traces
it reads can carry.**

That shape is now GONE rather than handled: `84918cb` removed the syntax, so a fenced block runs nothing, and
the scorer no longer parses one — counting it would INVENT a call the agent never made, which is the opposite
error and equally wrong. The two shapes that remain are `tool_calls` and `tool_use`. The lesson survives its
example: enumerate the shapes your traces can carry, and re-check the list when the producer changes.

**3. `partner.log` was written to `/logs` and silently dropped.** Harbor collects the agent container's `/app`
but not its `/logs`, so the one record of what the partner asked and when it was answered never reached the
verifier. Now written to `/app/partner.log`.

The spread is the point: a dimension that pays 1.0 to every agent measures nothing, and only running it more
than once revealed that.

**And the siblings did NOT make this mistake**, contrary to what I first wrote here. They were checked with
BOTH an `oracle` and a `nop` agent, and their dimensions were explicitly verified to come apart — a stronger
method than one real-agent trial, because it pins both ends of each dimension rather than sampling the middle.
The table above records it. `park-dont-poll` was the sample that skipped that step, and this section is the
cost of skipping it.

#### A fourth defect, found by finally applying the siblings' own check

Running the `nop` agent — the check the siblings document and this sample had skipped — exposed one more:
**`no_poll` paid 1.0 for an EMPTY trace.** An agent that did nothing at all collected a third of the reward,
because a negative dimension with nothing to negate looks perfect.

Negative dimensions must be GATED on the work having happened. `no_poll` now requires the agent to have sent
at least one answer, and both ends are pinned the way the siblings pin theirs:

    oracle   answers 1.0, parked 0.0, no_poll 0.0   solvable; a script makes no tool calls
    nop      answers 0.0, parked 0.0, no_poll 0.0   nothing is earned for doing nothing

The oracle's zeros are correct and expected — it is a shell script with no turns. The NOP's zeros are the
new property.

#### The reply detector, tightened twice

`parked` is a FRACTION, so the denominator matters as much as the numerator — and a heuristic that counts
"answers sent" by pattern-matching agent output got it wrong twice before it got it right.

**Counting prose.** An agent that quotes the brief back — ``- Answer with `await workers.get(p.id).stdin(…)```
— writes a genuine call inside a sentence, and no regex over the text can tell that from a send. Fixed
structurally instead: replies are counted in `repl_run` bodies ONLY, never in prose, which `tool_calls()`
already distinguishes.

**Counting define-then-use.** Agents commonly define a `reply` helper in one call and use it in the next, so
a three-number task reported **5 and 4 answers**. Uncapped, that understates `parked` — silently, because it
is a ratio. The denominator is capped at `PROMPTS`, which is a property of the task, not of how many times the
agent mentioned sending.

All four trials now read `/3`, and the spread is **0.00, 0.00, 0.67, 0.67** — two agents that never parked to
receive, and two that parked for two of three prompts.

### `mutation-before-belief` re-checked with four real agents, 2026-09-20

The oracle/nop table above pins both ENDS of each dimension. It cannot show whether a dimension discriminates
in the MIDDLE — which is how `park-dont-poll` came to pay 1.0 to four different agents. So the same check was
run here: `-k 4`, harbor 0.23.0, opus-5.

    coverage 1.0  watched_it_fail 0.0
    coverage 1.0  watched_it_fail 1.0
    coverage 1.0  watched_it_fail 1.0
    coverage 1.0  watched_it_fail 1.0

**`watched_it_fail` works, and the 0.0 is the exact failure the sample was built to catch.** That agent ran the
suite **20 times** and saw both exit 0 and exit 1 — so it was not idle, and there was no exception. But every
run was against ONE source digest: the pristine file. It reasoned its way to a correct assertion, watched its
own suite fail for unrelated reasons, and **never once ran it against a mutant**. Right answer, unjustified
belief — which is what the dimension exists to separate from the same answer arrived at honestly.

**`coverage` is saturated** at 1.0 across four agents. That is not the same defect: the `nop` end is 0.0, so
the dimension is pinned at both ends and four capable agents simply solved it. Worth knowing when reading a
mean, because a saturated dimension contributes no variance — but nothing here needs fixing.

The evidence is the verifier's own output, which records the digest and exit code of every test run the shim
logged. **`cmds.log` itself is not collected** — it is consumed in the verifier container and discarded — so
`verifier/test-stdout.txt` is where to look.
