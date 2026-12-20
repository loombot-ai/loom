# software-engineering: other writers, and the branch you are on

Part of the `software-engineering` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## Are you the only writer of this repo?

You are probably not, and you cannot list the others. Measured in one repo: four concurrent agents on one
workdir, three of them invisible to the fourth, two editing it from a cwd in a different repo, HEAD moving
three times underneath the one doing the measuring, and a commit that swept somebody's uncommitted edits
into itself.

The trigger is not "I know of another writer". It is: **you are about to edit TRACKED files, and your
edits will sit uncommitted across more than one turn.** That is enough to decide on, and it needs no
second writer to be known about.

```sh
git check-ignore -v <a path you will edit>       # exit 0: a worktree WILL NOT have that path
git worktree add --detach "$TMPDIR/w-self" HEAD  # tracked files only = isolate your edits
```

- **Tracked files only** — source, tests, docs — take a worktree. A fresh worktree contains no gitignored
  path at all, which is why the check comes first: anywhere this project keeps session data, logs or a
  library under an ignored `.loom/`, a worktree has no copy of it, so a task that touches those must
  SHARE the tree instead.
- **When you do share it**: report unexpected dirt rather than reconciling or reformatting it; scope
  repo-wide gates (a formatter, a linter, a whole-suite run) to your own paths; state baselines as "the
  same count as the HEAD I started from", never as an absolute number; re-check HEAD before you commit;
  and commit each finished piece promptly, because uncommitted work across turns is exactly what gets
  swept up.
- **The honest cost of isolating**: the person you work for may be reading the MAIN tree, where your
  worktree edits are invisible — they cannot see the diff, and the file they open is the old one. Worth it
  for a long change; for a two-line fix somebody is waiting on, the confusion costs more than the
  collision. What is never right is multi-turn uncommitted edits in a tree others are committing in,
  having considered none of it.

The measurements behind this, and the traps in taking a worktree in this project, are in the sibling
entry `parallel-agents-one-repo` — read it before your first worktree rather than after.

## Check what branch you are on, before the first edit and before you report

**A session inherits whatever branch the last one left.** Nothing tells you; `git status` is not in your
face, and the work proceeds perfectly well on a branch that has nothing to do with the task. Measured
2026-09-17: a feature branch called `flags-mcp-and-provider-spec` accumulated **96 commits and 213 files
(+18,772 / −5,833)** across several sessions, covering an HTTP server, a Slack channel, gym samples and
library edits — none of which had anything to do with flags, MCP, or provider specs. `main` had not moved
in four days. Every session did clean work and none of them asked the question.

Two checks, and the second is the one that gets skipped:

- **Before the first edit**: `git branch --show-current`. If the name does not describe the task you were
  just given, say so and ask — do not silently continue. A branch named for last week's feature is a
  statement about what the diff contains, and it will be wrong.
- **Before you report done**: if the work is finished and reviewable, it belongs on the mainline. Ending a
  session on a branch nobody asked for leaves the next session to inherit it, which is how 96 commits
  accumulate one reasonable step at a time.

**The failure is not merge conflict.** A fast-forward merge of that branch was clean. The cost is that a
diff of 213 files stops being reviewable, so decisions made on day one get re-litigated on day four because
nobody has seen them — and any of that work that was wrong stayed wrong for four days longer than it had
to.

When you do land it, gate the merge and gate again afterwards: `git merge --ff-only` so an unexpected
divergence FAILS rather than quietly creating a merge commit, then run the suite **on the mainline**. A
merge that printed no conflict is not evidence the merged tree works.
