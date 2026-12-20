---
name: parallel-agents-one-repo
description: Read before editing a repo you are not the only writer of — the DEFAULT is your own git worktree, the one exception, and what sharing the tree measurably costs
as_of: 2026-12-05
---

# One repo, writers you did not start

**Default: take your own `git worktree` (never a clone to a temp dir) before editing a repo — decide first whether the work touches tracked files only (below) — and share the tree only in the one case "When you must share the tree" names.** What a worktree does not protect, establishing your own identity, why not to enumerate the other writers, and what isolation measurably fixes are in [worktree-limits.md](worktree-limits.md). The measured failure of sharing, handing out work yourself, running a suite over a tree being written, and why `git add <a directory>` is not "this change" are in [sharing-and-staging.md](sharing-and-staging.md).

The dangerous other writer is not one you spawned. It is one that **already existed**, that nobody
told you about, and that you have no way to list. So the default assumption is: **you are probably
not the only writer, and you cannot enumerate the others.**

Measured in one repo on 2026-09-16, while doing nothing but ordinary work in it — **four concurrent
agents on one workdir**, three of them invisible to the fourth:

| pid   | up              | cwd              | reaches this repo             |
| ----- | --------------- | ---------------- | ----------------------------- |
| 89282 | 21m             | this repo        | the agent doing the measuring |
| 70204 | 1h34m           | this repo        | yes — the one that had hung   |
| 91279 | 14m             | a DIFFERENT repo | via `--add-dir`               |
| 18237 | >24h, suspended | a THIRD repo     | via `--add-dir`               |

**Two of the four were editing this repo from a cwd in a completely different repo.** In the same
session **HEAD moved three times** underneath the measuring agent — `8bf0dad` → `27c0923` → `aaf3813`
— and a fourth commit swept its uncommitted edits into someone else's commit.

Isolation is what makes that assumption safe rather than frightening. A worktree silently omits every
UNTRACKED file, so it is not free of conditions — but that is a reason to name the exception, not a
reason to make sharing the tree the default. **Take a worktree by default.** The check below is what
tells you when you are the exception.

## Decide first: does the work touch tracked files only?

```sh
git check-ignore -v <a path you will edit>   # exit 0 means a worktree WILL NOT have it
```

- **Tracked only** (source, tests, docs) → **use a worktree. This is the default, and it is nearly
  always what you want.**
- **Touches gitignored paths** (a workdir's `.loom/library`, session data, logs, local scratch) →
  **share the tree. This is the exception, and it is the only one.**

Measured in one repo: `.loom/` is ignored via `.gitignore:14`, and a fresh worktree contains no
`.loom` at all. An agent sent to audit `.loom/library/*/README.md` from a worktree finds an empty
directory, and then either invents a parallel copy that never merges back or concludes the entry does
not exist. Both are worse than the interference isolation was meant to prevent. `$HOME/.loom/library`
is an absolute path outside the repo, so a **personal** library entry stays reachable and writable
from a worktree; only the WORKDIR `.loom/` is missing. The workdir LIBRARY is the exception, for a
sub-agent: its parent TELLS it which loom folder it belongs to. `startWorker.agent(name, dir, task)`
gives the child YOUR loom folder by default, so a child in a worktree reads and writes your
project's `.loom/library` — named in its prompt by absolute path, and granted. Pass
`{ loomDir: "/abs/path/.loom" }` for a different one (absolute, inside your workdir or an
`--add-dir`). Nothing searches upward: `loom` run BY HAND from inside a worktree uses that worktree's
own `.loom/`, so start a human run from the project root.

## The mechanism is `git worktree`, never `clone` to a temp dir

```sh
git worktree add --detach "$TMPDIR/w-<id>" HEAD    # measured: 118 ms, 2.0 MB — shares the object store
# ... work, test, and commit onto a branch in the SAME repo
git worktree remove --force "$TMPDIR/w-<id>"
git worktree list                                  # CHECK: leaks are invisible otherwise
```

- `/tmp` is not writable in a loom run; `$TMPDIR` is, and is cleaned up per run.
- A `clone` cannot push to a non-bare checkout's current branch, so "push back" needs a remote dance
  a worktree does not. A worktree commits straight onto a branch in the same repo.
- **A worktree pins HEAD, and that is the point** — the baseline cannot move underneath you. If you
  brief someone else into one, say so, or it will "helpfully" pull and undo the isolation.
- Leave a worktree in place if someone else must integrate the branch: removing it makes the commit
  hard to find.

## When you must share the tree

- Expect that others are editing, and **report** unexpected dirt rather than reconciling or
  reformatting it. This is the behaviour that makes sharing survivable.
- **Scope the repo-wide gates.** A formatter or linter run over the whole tree turns someone else's
  work into your failure. Check the file list, and only own the paths in your brief.
- Baselines must be **relative** — "the same count as the HEAD I started from, measured per file" —
  never absolute. An absolute number is a claim about a moving tree.
- **Re-check HEAD before you commit.** If it moved, say so, and do not assume a gate result from
  before the move still describes your change.
- **Commit each finished piece promptly.** The damage measured here came from edits sitting
  uncommitted across turns, not from sharing the tree: your working-tree edits can be swept into
  somebody else's `git add -A`, and nothing warns you. A commit cannot be swept up.

## The trigger, stated without delegation in it

You are about to edit tracked files in a repo someone else may also be writing, and your edits will
sit uncommitted across more than one turn. That is enough — no second writer needs to be known about,
let alone spawned by you. Apply the `git check-ignore` test, and if the paths are tracked, take a
worktree for your OWN edits.

```sh
git worktree add --detach "$TMPDIR/w-self" HEAD   # 133 ms, measured again in the same repo
cd "$TMPDIR/w-self" && <your build or typecheck>  # clean: dependencies resolve, no extra setup
```

### The honest cost, so this is a judgement and not a rule

The person you are working for may be WATCHING the main tree. Work in a worktree and your in-progress
edits are invisible there — they cannot read the diff, and a file they open is the old one. For a long
change that is worth it; for a two-line fix they are waiting on, the collision costs less than the
confusion. What is never right is multi-turn uncommitted edits in a tree others are committing in,
having considered none of this.
