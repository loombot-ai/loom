---
name: software-engineering
description: "Read when handed a bug, error or failing test, or before changing code: fixes that hold, red gates, worktrees."
as_of: "2026-12-23"
---

# Changing code you did not write

**Fix the class of bug, re-run what already passed, read every check you run, and report what you verified — the short sections below.** Before the first edit, decide whether you are the only writer (usually not: take a git worktree) and check the branch — [branches-and-writers.md](branches-and-writers.md). Proving a guard by breaking it, and why a type is not a guard at a JSON boundary: [guards.md](guards.md). Test workarounds, hangs, failures that never throw, mutation runs and test seams: [tests.md](tests.md). Disagreements about a number, and baselines you were handed: [measuring.md](measuring.md).

The entries in this folder, each with when to read it:

- [a-red-gate-is-a-question](a-red-gate-is-a-question/README.md) — Read when a gate (tests, type check, lint) goes red and the first instinct is to run it again another way.
- [a-raised-timeout-is-a-postponed-failure](a-raised-timeout-is-a-postponed-failure/README.md) — Read before raising a timeout on a flaky test, or when a suite fails a DIFFERENT test each run under load.
- [a-module-imported-by-url-is-cached](a-module-imported-by-url-is-cached/README.md) — Read before measuring an edited file in a process that already imported it: Deno serves the old module.
- [parallel-agents-one-repo](parallel-agents-one-repo/README.md) — Read before editing a repo you are not the only writer of: the default is your own git worktree.

A problem report about code you can change — an issue, an error, a failing test — is a request to fix it here: find the cause, change the code, and run the check that shows it fixed. Answer with an explanation or a question instead only when the person asked for one, or when the fix needs a decision only they can make.

Every lesson here came from a change that looked finished and was not, and each one cost the work twice. None of them are about being careful in general; they are the specific places the illusion of being done comes from.

## Fix the class of bug, not the example

A report shows you one case. The defect is a mechanism, and the case is one thing the mechanism does.

Measured: a fix for subscript splitting of `ω0` handled exactly that spelling, ran the existing test file, saw it pass, and reported "Fixed." The same mechanism was broken for non-ASCII _digits_ (`w𝟙`, `ω𝟙2^3α`), which nobody had written a case for yet.

So after you have a fix, ask what else reaches the code you changed. Different alphabets, empty input, malformed input, more than one occurrence, the boundary at zero and at one. Write your own cases for those before you believe the fix — a passing run of the tests that already existed only tells you the old cases still work.

## Your fix can break something that already passed

This is the failure that costs most, because everything looks right.

Measured: a change to `modify_sys_path()` was correct — the reported bug was genuinely gone — and it broke one unrelated test, `test_jobs_score`. 121 of 122 existing tests passed. Seventeen turns of correct work had to be redone because of a test that was never run.

So before you say you are done:

- Run the whole test **file** covering what you changed, not just the case from the report.
- Notice when your diff touches something reached from many places — `sys.path`, a config default, a base class, an `__init__`, a shared helper. That is where a local fix has non-local consequences.
- If you can name a second caller of what you changed, run its tests too.

The check is cheap next to re-doing the work.

## A check you did not read is not a check

Measured: `deno lint 2>&1 | tail -1` printed `Checked 59 files` and the command exited on that line — while three `no-unused-vars` errors scrolled past above it. The change was committed as verified. The pipe that was meant to keep the output short is what hid the failure.

So when you reduce a check's output, reduce it in a way that cannot hide a failure: read the exit code, grep for the failure marker, or print the tail AND the count. `| tail -1` answers "did it finish", never "did it pass".

## Do not make the test agree with you

When a test fails after your change, the test is evidence. Editing it, loosening its assertion or skipping it converts a real failure into a hidden one, and the next person pays.

Change the test only when the behaviour it asserts is the thing you were asked to change — and say so plainly when you report, because that is a decision someone may want to reverse.

## Say what you verified, not that you verified

"Fixed" is not a report. What holds up is: the change, what you ran, and what you did not check.

> Fixed `split_super_sub` to handle non-ASCII digits. Ran `sympy/printing/tests/test_conventions.py`
> (34 pass) and the pretty-printer file (142 pass). I did not run the full `printing/` suite —
> `latex` imports this path and I have not checked it.

That last sentence is worth more than the rest. It tells the reader exactly where to look if the fix turns out to be incomplete, and it stops a confident summary from standing in for evidence.
