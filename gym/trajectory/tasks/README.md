# Trajectory gym tasks

Three tasks for behavioural gaps found by auditing 44 real traces (2,508 tool calls). Gap 3 of the
original four (repl-name discipline) is deliberately absent — see the bottom.

## What these can and cannot test

Read this before adding one, because it constrains the design.

Loom deleted its own gym; evaluation is Harbor's job (`loom-hq/docs/.md` §C), and the hermetic
mechanism is `--provider scripted:PATH`. But a **scripted provider replays fixed tool calls**, so it
cannot test a judgement: the trajectory is the fixture. A scripted task can only check that the
harness _permits and rewards_ the good shape — that two repls really do run concurrently, that a
promoted exec really does continue. That is worth having and is what `harness/` holds.

Measuring whether an AGENT chooses the good shape needs a real provider, and the score comes from
the trace it writes. That is what `scorer.md` describes and `../score.ts` implements. Both halves
are needed and they answer different questions; conflating them produces a task that always passes.

## The tasks

| Task                       | Gap | Measures                                                            |
| -------------------------- | --- | ------------------------------------------------------------------- |
| `verification_granularity` | 1   | full-suite runs where a targeted run would do; back-to-back repeats |
| `overlap_slow_work`        | 2   | whether two independent slow things were started together           |
| `mutation_before_belief`   | 4   | whether a test was falsified before being trusted                   |

Each holds `task.md` (the prompt given to the agent), `fixture/` (a small repo it works in) and
`verify.ts` (scores the trace with `../score.ts`).

## Calibration is the part that matters

A behavioural task is worthless unless it separates a good trajectory from a bad one. Each
`verify.ts` therefore states the threshold AND the measured basis for it, taken from the audit:

- single-call-turn share: audited agent **0.99**; the task asks for < 0.85
- full-suite share of exec time: audited agent **0.80**; the task asks for < 0.40
- mutants run before claiming a fix works: audited agent did this only when told to

The scorer is itself tested against the real traces (`../score_test.ts`): it must re-find the known
gaps, or it is not measuring anything. That test skips rather than passes when no traces are present.

## Why there is no task for gap 3 (repl-name discipline)

It was 13 of 21 observed failures, the most common single error, and it is still **not** worth a task.
All 14 instances were "addressed a repl after a run boundary killed it", and the repo owner's
judgement is that this is an artefact of restarting loom constantly while building loom — it should
decay on its own as the harness stabilises. A gym task would then be measuring the development
environment, not the agent. Recorded here so the omission is a decision rather than an oversight.

Worth noting what the data said about the obvious "fix": every one of the 14 had `create` absent and
reported an EMPTY live set, so none was a forgotten flag. Removing the `create` argument would turn
14 loud errors into silent fresh repls with no variables, failing one call later and further from the
cause. The flag is doing its job.
