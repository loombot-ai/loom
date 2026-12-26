# parallel-agents-one-repo: what a worktree does not protect, and what isolation fixes

Part of the `parallel-agents-one-repo` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## What a worktree does not protect

Two things survive it, both measured on 2026-10-05 in this repo while another session worked in the
main tree:

- **The merge.** A worktree isolates your EDITS, not the trunk. When the other writer has uncommitted
  changes to a file your branch also touches, git refuses your merge outright ("Please commit your
  changes or stash them before you merge") - and stashing their work is not yours to do. Rebase once
  their file is committed, or wait; do not force it.
- **Test selection run from the main tree.** `tools/test_changed.ts` selects what `git status
  --porcelain` reports, so run in the main tree it pulls the OTHER writer's half-finished files into
  your test set. Run it inside the worktree.

And the first trap in a worktree is mundane: `cd` into it. A stray `cd` to the main checkout runs the
other lane's tree, where old test names pass against the module you did not change - three writers in
one day proved nothing that way.

## Establish your OWN identity before reasoning about "other" processes

Do this first, because every later count depends on it. **Do not assume the pid you were handed, or
the pid of the thing you are debugging, is you.** Walk the ancestry from your own process up through
its parents to the run that owns you.

Measured, as a mistake actually made: an agent debugging a hung process assumed it WAS that process
(70204). Walking the chain — repl ← repl host ← the run's main ← shell — showed it was 89282. A whole
session went on attributing another agent's hang to itself, and the arithmetic built on top was wrong
too: it reported "three runs name this workdir, none spawned by me" when the count included itself.

A parent and its children share a cwd, so **anything counting processes by cwd counts your own
workers as strangers.**

## Do NOT try to enumerate the other writers

A process scan looks like the obvious move. It was tried and produced a confident wrong answer twice,
which is worth more than the command would have been:

- Scanning by CWD flagged **seven pids** as "other writers". **Five were the scanning agent's own
  children** — repls and workers, sharing its cwd.
- Two genuinely independent runs had their cwd in **other repos entirely**, while editing this one via
  `--add-dir`. So cwd does not even identify which repo a run edits: the scan missed the real other
  writers while reporting five false ones. Cwd-based detection is not merely unreliable, it is
  actively misleading.

What is cheap and exact is **the repository's own state**, sampled before you start and again before
you commit:

```sh
git rev-parse --short HEAD   # before you start, and again before you commit
git status --porcelain       # dirt you did not create is proof of another writer
```

A HEAD that moved, or dirt you did not create, is proof of another writer without naming it. Prefer
evidence you can trust over an inventory you cannot.

Two things follow, and they are what most advice on this subject gets wrong:

- **"Ask the other writer" and "coordinate with it" are not available.** There is nobody to address.
  Every defence has to work without contact.
- Isolation is not a courtesy for delegation you control. It is the **default for any tracked-file
  work that spans more than one turn.**

## A process already running cannot receive your fix

Measured: the hung run (70204) started at 12:13; the fix for its hang was committed at 13:36. It was
still frozen at zero CPU afterwards and **could not benefit** — a running process does not reload an
edited source file.

So when several agents share a workdir, "I fixed it" means **"newly started runs are fixed"**. The
ones already up need a restart. Never report a source fix as if it repaired a process that is already
running; say which of the two you mean.

### Costs measured, so the trade is explicit

From one repo (a Deno codebase, ~480 tests); the shape generalises, the seconds do not.

|                                           |                                                              |
| ----------------------------------------- | ------------------------------------------------------------ |
| `worktree add`                            | 118 ms, 2.0 MB (133 ms on a second measurement)              |
| Full suite in a fresh worktree            | 66.5 s — same result, no dependency re-fetch, no extra setup |
| Two suites CONCURRENTLY (main + worktree) | 66.5 s total — parallelism is free                           |
| Do tests dirty the tree they run in?      | No — `git status` clean after                                |

Concurrent test runs costing nothing over one run is what makes this worth doing at all. In an
ecosystem whose dependencies live **inside** the checkout rather than in a shared cache
(`node_modules`, a `.venv`, `target/`), a fresh worktree pays an install and a cold build instead —
measure it once before assuming the table above transfers.

## What isolation actually fixes (counted, one session)

Four interference events in ~4 hours. None lost work; **all four were confusion about whose change
was whose**, and each cost turns:

1. A brief's absolute test count (394) went stale mid-flight because another writer committed 3
   tests. ~10 turns went on proving the agent's own change innocent. → a worktree fixes this; so does
   a relative baseline.
2. Work landed on top of someone's half-finished refactor in two files it had to read. → worktree
   fixes.
3. A whole-tree format check failed on **another writer's** in-flight hunk, polluting the verification
   gate. → worktree fixes.
4. Another writer's edits got reported as "not mine". Correct behaviour, still a cost. → a worktree
   would fix it, but that task required the workdir's gitignored `.loom/`, so it could not have one.

What isolation does **not** fix: a change broken inside its own change set (a deleted field two
importers still used, breaking `--help`). Isolation is not review.

Two writers editing the SAME file never happened — because the briefs named disjoint paths. Naming
paths is the cheap half of the fix and belongs in every brief regardless.
