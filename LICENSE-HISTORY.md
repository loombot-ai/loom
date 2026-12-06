# Licence history

loom is licensed under **AGPL-3.0-only**. The licence text is in `LICENSE`.

## Why this file exists

`git log -- LICENSE` shows two licences, and a reader is right to ask which one applies.

**The repository was PRIVATE from its first commit until its first public release.** Nothing in it was
ever distributed under a licence other than the one at the commit a reader is looking at, because there
was no reader until now.

## The two

| commits                                            | licence       |
| -------------------------------------------------- | ------------- |
| `8ed51c1` (2026-10-10) .. `301264e~1` (2026-11-27) | Apache-2.0    |
| `301264e` (2026-11-27) .. now                      | AGPL-3.0-only |

`301264e` is `licence: AGPL-3.0-only, with a commercial licence, a contribution rule`. Its message is the
reason for the change, and it is left in the history rather than rewritten: a repository that says it was
always AGPL when it was not is a repository whose `git log` cannot be trusted about anything else.

## The artifacts

A release tarball is built from one commit and carries that commit's `LICENSE`:

- **`v0.1.0` .. `v0.3.10`** were built from Apache-2.0 commits. They were published to
  `downloads.loombot.dev` and **downloaded only by their author, while testing the release pipeline** -
  no one else ever received them. They have been withdrawn.
- **`v0.3.11` and later** are AGPL-3.0-only, and the tarball carries `LICENSE` and `NOTICE` beside the
  programs it distributes.

## If you are reading this

You have the AGPL-3.0-only grant, from the commit you checked out. There is no earlier grant to reconcile
with, and no one holds one.

---

Copyright 2026 Xiaohu Xie <woods.xie@gmail.com>
