# briefing-a-subagent: the judgement calls around a brief, and verifying what comes back

Part of the `briefing-a-subagent` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Do not delegate to save yourself thinking

Delegate for **wall-clock parallelism** or for **context you do not want to spend**. Not to avoid
understanding the problem: you cannot write a brief for a problem you have not framed, and a vague
brief comes back as a vague answer that you then have to redo. The four that worked were all framed
first — I had reproduced the bug, or measured the failure, or named the exact files, before writing a
word of the task.

**The cheapest test: if you cannot say what evidence would prove it done, you are not ready to
delegate it.**

## Resolve the ambiguity first, then hand it over

Xiaohu, 2026-10-02: "You should delegate sub tasks to subagents once you resolved the ambiguity."

The framing test above ("can you say what evidence would prove it done?") is necessary and not sufficient:
what makes a brief delegable is that **the decisions are already made**. A brief that carries an open design
question hands over the thinking, and the child answers it — plausibly, and without the context that made it
a question in the first place. So the parent resolves and the child implements:

- **The design settled, in the brief's own words.** Measured 2026-10-02: the `loom` object is documented as
  "facts, never verbs" and is frozen, so `loom.processes` had to be a GETTER reading `ps`, not a verb — a
  decision the child could not have made well, and once made, three lines of brief instead of a debate.
- **The measurements already taken**, as measurements with their method, so the child falsifies them
  instead of re-deriving them.
- **The traps it would otherwise pay for**: the module cache that serves pre-edit bytes; a test file that
  pins the same string the change edits; which lane failure is a known flake, and the line it fails on.
- **Boundaries by path** — and with several children running at once, ONE WRITER PER FILE, because the
  second writer to a hunk destroys the first one's work.
- **What you will check yourself**, so the report is shaped like the verification: the exact test files,
  whose exit codes the parent re-runs rather than reads.

What the child gets in exchange is a task with no open question to resolve badly — which is also why the
brief can be short about everything else. Across four briefs written this way in one afternoon, every result
passed the parent's own re-run, and two came back correcting the parent: one found a test that named a
label the change had renamed and would have failed the lane, the other found that the parent's own new
tracking doc broke `deno fmt --check` and was blocking it. Neither correction was in the brief; both were
possible because the brief said what "done" meant.

## Deliberately leave the answer open where it is not yours to fix

If you are unsure of a value, **do not supply it**. Ask for the measurement first and the decision
second, and say that "no evidence yet, so leave it unchanged" is an acceptable answer. I asked for a
timeout to be lowered from 600s to 180-240s; the brief said to record per-turn latency first and _then_
choose. It came back with 600s unchanged and the arithmetic showing my range was below the layer
beneath it — the right answer, and a brief that had specified the number would have got the wrong one
implemented cleanly.

## Verify the report before you relay it

A sub-agent's report is a **claim**, and relaying it as fact is how a plausible-sounding number reaches
whoever asked you. Every time: re-run the gate yourself, in its tree. Today one reported three clean
suite runs and my own run of the same tree failed twice — the difference was real (a load-dependent
flake) and worth knowing about before I repeated the claim.

Two specific checks worth doing every time:

- **Re-run the gate in its worktree**, reading exit codes.
- **Merge dry-run before merging** (`git merge --no-commit --no-ff`), then look for the _interaction_
  rather than the conflict. Two changes that both touch an abort path can auto-merge cleanly and still
  defeat each other; git will not tell you.

## When a sub-agent stalls

It reports on its own, so **do not poll it**. If it has genuinely wedged — check `workers.<name>.status()` for
status and quiet time, and read its worktree for progress before deciding — send it a message. Killing
and re-spawning throws away everything it has learned. One of mine lost a turn to a provider wedge with
68 lines of uncommitted work in its tree; a two-sentence message resumed it, and it finished. **Tell it
to commit as it goes**, so a wedge costs a turn rather than the work.

## Verify its verdict before you pass it on - twice it was wrong

**A sub-agent reads fast and can confuse a VALUE with the place that uses it.** Two measured cases, one night:

- **"Round two starts under what is left of round one's 120 s."** Wrong: `ms` is a DURATION computed once, and
  `setTimeout(fire, ms)` runs inside each round - so every round gets its full bound. The owner read the code and
  said so.
- **"The 20 s wait on `ps` is the remaining flakiness."** Wrong: the wait replaces a FALSE PASS (an unreadable
  table read as "the process is gone") with an honest failure, and returns immediately when `ps` answers. The
  owner's argument was better than the review's.

**So: before you repeat a finding to the owner, open the file and check the claim.** A sub-agent's verdict is a
lead, not evidence. What it is good at is **comparison** - "is the thing I flagged last time still there?" - and
that is the question to give it.
