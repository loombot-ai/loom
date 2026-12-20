---
name: briefing-a-subagent
description: "Read before handing work to a sub-agent - what a brief must contain to come back verified rather than plausible, the BUDGET a brief must carry (an unbounded 'read the diff' brief spun for 1,261 turns on a 500k-token context and never answered), how to check a sub-agent's status instead of waiting on it, and when delegating costs more than doing it yourself."
as_of: 2026-12-18
---

# Briefing a sub-agent

**Write the brief with the six things below — and always a BUDGET — then check the child's `status()` instead of waiting on it, and verify its report before you relay it ([judgement.md](judgement.md), "Verify the report" and "Verify its verdict").** Whether to delegate at all, and how to hand work over as a card, are in [when-and-how-to-hand-over.md](when-and-how-to-hand-over.md) (handing over, when it costs more than doing it, delegating unasked, reusing a sub-agent). The judgement calls around a brief — not delegating your thinking, resolving ambiguity first, leaving an answer open on purpose, a stalled child, verifying what comes back — are in [judgement.md](judgement.md).

The prompt already tells you the **mechanics**: `await startWorker.agent(name, dir, task)`, that it reports on
its own, that `stdin` redirects it without losing what it learned, that it costs process budget — and
that **every worker the child STARTS costs a slot too**, so a brief that tells it to start a channel
server and also run code has to leave it room (`DEFAULT_SUB_BUDGET`, or `procBudget` if you set one). None of
that is the hard part. The hard part is that a sub-agent is the only tool you have whose output you
cannot inspect — you get prose, and prose is exactly what a language model produces when it has not
done the work. **A brief is the only lever you have on that.**

Measured across four sub-agents in one session, all four returned work that passed a gate I then
re-ran myself. Two of them corrected me on something I had asserted. What follows is what those briefs
had in common.

## Six things a brief needs

**1. What you already measured, so it is not re-derived.** This is the highest-value paragraph and the
one most often left out. Every number you hand over is a probe the sub-agent does not have to run, and
more importantly it is a claim it can _falsify_ — which is how you find out you were wrong. State them
as measurements with their method, not as conclusions. When what you measured is a PICTURE — the mockup,
the broken render — hand it over rather than describing it: a task is a list,
`startWorker.agent(name, dir, [brief, await read("shot.png")])`, and the child sees it in its first request.

**2. The traps you already hit.** Verbatim, with the symptom. Mine, from one session: `deno task test`
writes its summary to **stderr**, so `| grep` on stdout returns nothing silently — I lost four runs to
that before writing it down. `btoa` is Latin1-only, so an em-dash in a probe throws. `/tmp` is not
writable but `$TMPDIR` is. macOS has no `timeout` binary. Each of those costs a sub-agent a cycle to
rediscover, and a cycle is minutes plus a chance of a wrong conclusion.

**3. What "done" means, as a command with an expected output.** Not "make sure tests pass" — the exact
invocation, the baseline number, and the instruction to **read the exit code rather than parse text**.
Give the count: "baseline is 482 passed / 0 failed / 4 ignored; do not change that number unless you
are adding a test, and say so if you do."

**4. Where the boundary is.** Which files and directories are yours, which belong to other agents, and
that it must not touch them. With more than one writer this is not politeness — a sub-agent that edits
a file another one is mid-refactor on destroys both efforts. Name the paths.

The LIBRARY boundary is set at spawn, not in the brief: a child's workdir library is
`<loomDir>/library`, and `loomDir` defaults to YOUR loom folder — so a child in a worktree already
reads and writes your project's entries, and needs no absolute path to `working-in-this-repo` pasted
in. Pass `startWorker.agent(name, dir, task, { loomDir: "/abs/.loom" })` only to give it a different
one; a relative `loomDir` is refused.

**5. Permission to disagree, and it has to be explicit.** "Tell me if you conclude I am wrong; I would
rather be corrected than agreed with." Two of four came back correcting me — one showed my proposed
deadline was **below** a floor that made it actively wrong, the other showed a guard I called redundant
was the only enforced one. Neither would have said so unquestioned: the default posture of a sub-agent
is to deliver what was asked for.

**6. The standard of evidence.** "Numbers, not adjectives." And for anything touching a guard: **break
it, confirm the mutant COMPILES, run the test, restore it** — a mutant that does not build is not
evidence, and a surviving mutant means the guard is untested. Ask for the survivors by name; they are
the most useful thing in the report.

## The brief has four parts, and a missing one is the failure

1. **THE JOB, as a judgement rather than a task.** "Judge whether X is a hack or over-design" comes back as a
   verdict you can act on; "look at X" comes back as a summary.
2. **THE BUDGET.** How many files, how many lines, how many tool calls, and what to do when it runs out. **This is
   the part people leave out, and it is the one that costs a session.**
3. **WHAT NOT TO DO.** The actions that are never its call: run the suite, merge, push, comment on a PR.
4. **THE ANSWER'S SHAPE.** Three lines per item, a verdict first. A brief that does not say what an answer looks
   like gets an essay.

## The budget is not politeness - measured, 2026-12-18

A brief said "read `gh pr diff` for three PRs and judge them". The diffs were 1,200+ lines together. The sub-agent
ran **1,261 turns**, its context reached **509,033 tokens**, and it emitted **135 tokens per turn** - it was
re-reading what it had already read, and it never answered. Stopped by hand.

The same brief with `gh pr diff <n> | head -400`, "at most 12 tool calls", and "when the budget is spent, answer
with what you have" produced a verdict.

**So: a brief that names a SOURCE without a LIMIT is a brief that can run forever.** Say the source and the limit
in the same sentence.

## Check the status; do not wait on it

A sub-agent reports on its own when it finishes - so polling is wasted. But "not reported yet" is not "working":
`workers.<name>.status()` says `thinking`, and its log folder says whether the thinking is going anywhere:

    tail -c 3000 <log folder>/log/handoff.log

**A healthy run's `context` grows and its `out` is substantial. A spinning one shows `out 135` turn after turn
and a context that climbs by a few hundred tokens each time** - that is the signature measured above. Kill it and
re-brief rather than waiting longer.
