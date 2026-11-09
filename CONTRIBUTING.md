# Contributing

**Issues are the way in.** Say what you were trying to do, and what stopped you. That is the most useful
thing anyone can send, and it gets fixed: this project is maintained by one person working with agents,
which is fast for code and useless for knowing what breaks on a machine that is not this one.

**This project is open for READING, BUILDING, FORKING and AUDITING - not for building a body of
contributors.** Apache-2.0 gives you every one of those rights and none of them needs our permission.

**Every change that lands is read by the maintainer first. There is one merge button and it is ours.**
A patch nobody read is a patch nobody can vouch for, so a PR is a proposal: it is reviewed, and it may
be merged as written, merged with edits, or replaced by an equivalent fix written here. Nothing is
rejected for being small - but nothing lands unread either.

## A pull request

A PR is considered **only for a reproducible bug fix**, and it must carry **one test that fails without
it**. A feature offered unsolicited will be closed, with the reason - not because it is bad, but because
a small harness stays small by refusing things, and the answer to most features is "not this".

**Expect the fix rather than the patch.** The maintainer works through agents, so a bug you report may
be fixed by an equivalent change written here instead of your exact diff being merged line by line. That
is said up front because it is the one thing that stings to discover afterwards.

## The one condition, when a change does land

**If your change is merged, it stands under this sentence:**

> By submitting this change you grant the project a perpetual, irrevocable, worldwide, royalty-free
> licence to use your contribution under any licence, including a proprietary one.

It exists for one reason: so that two lines from a stranger can never lock this project out of its own
licence later. There is no agreement to sign and no CLA process to go through - replying that you accept
it is the whole of it, and it is asked once, in the PR, and only when a change is actually going in.

## Before you send anything

- **Run what your change can affect.** `deno task test` runs the changed-only suite; `deno task check` is
  what a push runs.
- **Do not add a dependency** without saying so first: the harness is deliberately dependency-light, and
  the bundler and the edge both pay for every one.

The name `loombot` and its mark are not covered by the licence - a fork may do everything the licence
allows except call itself loombot (see `README.md` § Licence).
