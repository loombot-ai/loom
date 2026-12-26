# parallel-agents-one-repo: sharing the tree, handing out work, and staging only your change

Part of the `parallel-agents-one-repo` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

### The failure mode of sharing, measured 2026-12-05: a silent overwrite, not a conflict

The rules above say what to DO when sharing. This is what sharing COSTS, so the default is
not chosen for nothing.

Two writers edited `client/panel.js` in ONE working tree. One split a function in two
(`runPanelVerb` -> `askDelete` + `doPanelVerb`); the other was rewriting the same file at the
same time. The second write landed after the first, and the result was:

- `git diff` **empty** - the change was gone, and git reported nothing to commit.
- `grep -n askDelete client/panel.js` **found nothing**.
- `main` still had the old shape, so the next commit would have shipped the defect that had
  just been fixed.

**No conflict marker. No error. No warning.** Git conflicts are a MERGE-time event: two
branches, one merge, one marker. Two writers in one tree are not merging - they are both
writing the same bytes, and the last write wins. There is nothing for git to detect.

The same session produced the second half, from the other side: the second writer ran
`git checkout -- client/panel.js` to undo its own rewrite. That restores the last COMMIT, so
it reverted a fix committed minutes earlier. It caught this only because it happened to
re-read the file.

**So: after any edit you believe landed, before you measure or commit:**

```sh
git diff --stat <file>              # empty means your edit is not there
grep -n '<the name you added>' <file>
```

An empty diff after an edit is not "nothing to commit" - it is "someone overwrote you".

**And never `git checkout -- <file>` in a tree another writer may be in.** It restores the
last commit, not the last good state. Copy the file aside first, or ask.
## When YOU are the one handing out the work (added 2026-10-18)

Everything above is written for the agent about to edit a file. The same question has a second
audience, and it asks it EARLIER: **the one starting two sub-agents.**

Two sub-agents are two writers. Giving them one tree reproduces exactly what this entry is about, with
one extra cost - the failures they see are now about each other, and telling those apart from real
failures costs a turn each time. Measured the same night:

    sub-agent A removed a constant from a client page (all of ITS checks green)
    sub-agent B's suite then failed 15 tests, all `No matching export ... for import "base"`
    neither was wrong; the shared tree was

So: **one worktree per sub-agent, from the start.** The thing worth sharing between them is CONTEXT -
which files the other one touched, which card it holds - and context lives in an agent, not on disk.
Sharing a working directory is not sharing context; it is only sharing collisions. A group of agents
that must agree on a file should be ONE agent, because that is the only arrangement where the
agreement is free.

The trap is that the two feels like one decision. They are not: the second agent's brief should say
which paths are ITS and which it must not touch, and `git worktree add` is a line in that brief.

## Do not run a suite over a tree that is being written

A full test run is a MEASUREMENT, so it needs the same precondition as any other: the thing measured
must hold still. Two agents editing one tree means it is never still, and the result is not a weaker
signal - it is not a signal at all.

Measured 2026-10-18: a suite went 0 failed (tree quiet) -> 98 failed (two sub-agents mid-edit) -> green
again (they finished). Three runs, three numbers, and only the first and last describe the code.

    git status --short        THE READING. Before a full run: is anything modified that is not mine?
                              If yes, the run will report on work in progress.

```sh
git status --short | grep -v '^$' && echo 'someone else is mid-edit - do not read a full run as a verdict'
```

The cost is not only a wrong number: that run took **16 minutes**. A run whose result cannot be acted
on is the most expensive kind, because it looks like work.

## `git add <a directory>` is not "this change" (measured 2026-10-18, twice in one hour)

A change has a shape that a directory does not. Both halves of this happened while committing another
agent's finished, verified work:

    9aa7960  git add client/            left tests/web_test.ts behind - three assertions in it pinned
                                        the very contract the change replaced, and the file is not
                                        under client/. main then held a new shape and an old
                                        assertion, and the next full run read 98 failures that were
                                        nobody's in-progress work: they were the gap.
    bb40a59  git add client/            left relay/peer/client.ts behind - it carries the mechanism
                                        of a reading that had just been verified, and it lives under
                                        relay/. A sub-agent had to point it out.

The second one is the instructive one: the reaction was to ADD THE MISSING FILE, which fixes the commit
and teaches nothing. The question worth asking is why the file was invisible, and the answer is that the
directory was being used as the boundary of the change. It is not a boundary; it is a place.

    git status --short        before committing: are there modified files this change means?
    git log -1 --stat         after: does the stat look like the change you described in the message?

**And state the change's boundary in the commit message.** "a session switch is a navigation" names a
behaviour; the files that implement it are in client/, and the files that ASSERT it are in tests/. A
message that names the behaviour is checkable against the stat; a message that names a directory is not.

Two hazards in the same area, so they are written together:

- **A shared index is shared state.** `git commit` commits what is STAGED, and another agent's staged
  files are in there too. `git commit --only <your paths>` is the way (a sub-agent used it; unstaging
  first also works). A hook may then complain about files that are not yours - that is this trap.
- **Do not read a suite's verdict on a tree being written.** See the section above; the two are one
  habit: make the tree consistent, then make the reading believable.
