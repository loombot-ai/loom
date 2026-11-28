# Contributing

Loom is a research harness. A change is welcome when it makes the harness **more honest or more useful to someone
reading it**, and it costs what it costs: a feature is not free because it is small, and a test is not free because it
is green.

## Before you send anything

Read `AGENTS.md` (if present) and the library entry for the area you are touching. A change that arrives without the
fact it was measured against is a change nobody can check.

## The one thing that must be in your first pull request

**A statement that you assign the copyright of your contribution to the project owner**, or that you are willing to
license it to them under terms that allow the project to be relicensed. Without it the project cannot offer a
commercial licence, and a contribution that blocks the business model is not a contribution.

Put this line in the pull request description, with your real name:

    I assign the copyright in this contribution to Xiaohu Xie, and I confirm I have the right to do so.

That is the whole ceremony. There is no form to sign and no CLA service.

## What a change has to come with

- **The measurement.** If it fixes something, the number before and after. If it adds a claim to a gate, the run in
  which that claim went red before the fix.
- **The focused test run**, not the whole suite: `deno task test` runs the tests for the files you changed. The full
  gate is the maintainer's job, once, before a merge.
- **A sentence in the commit message saying what would have caught this**, when the change is a fix.

## What will be refused

- A feature nobody asked for.
- A claim that asserts a named thing is absent (a tombstone: it costs a run and proves nothing).
- A test that pins an implementation (a CSS class, a string, an exact pixel) where a property would do.
- Anything that makes the harness say something untrue about itself.
