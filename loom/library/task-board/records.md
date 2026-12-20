# task-board: the record format and where records live

Part of the `task-board` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## One record format, one folder per state

One file per task, at `<dir>/<state>/<id>-<slug>.md` with `<state>` one of `open`, `claimed`, `done`,
`deferred`, `dropped`: the library's own front matter convention, then the body a brief is made from. The lock a
claim takes lives in `.claim/`, beside the state folders and never inside one.

    board/
      open/
        t20261005-041253-baa3-docs-tracking.md
      claimed/
        t20261005-040310-98f6-agent-stopped.md
      .claim/
        t20261005-040310-98f6.lock          only while a claim is in flight

    ---
    id: t20261005-014121-b7c2
    title: "The claim test fails one run in eight"
    owner: ""
    worktree: ""
    created: 2026-10-05T01:41:21.000Z
    updated: 2026-10-05T01:41:21.000Z
    source:
      who: the person who asked
      words: "put it on the board"
    links: []
    tags:
      - reliability
      - "release:one"
    ---

    ## Why

    Two agents started the same task because nothing owned it.

    ## Acceptance criteria

    - the test fails before the fix and passes after it

    ## Notes

    - 2026-10-05T02:10:00.000Z (agent-a): claimed in the worktree at /w/task-board

The state is the FOLDER and is not written in the file at all, so the two cannot disagree. A record
carrying a `state` field is refused at read time as `CORRUPT` rather than ignored: a second source for
one fact is a record that can lie about where it lies. `## Notes` appears only once someone has added
one. The id is the handle everywhere; the slug is for the reader, and `update` moves the file when a
title changes.

**`tags` is the one optional field, and it is a LIST of scalars written the way `links` is** — a block
list, quoted like every other scalar, so a tag holding a colon (`release:one`) round-trips and a
hand-edited file stays readable. A record with no `tags` line READS AS AN EMPTY LIST rather than
failing, which is why records written before the field existed needed no migration; `create` and
`update` accept one paragraph or an array, and the writer emits `tags: []` for a record nobody tagged.

### One line of the body is structure, and everything else is content

A body line that begins at column 0 with `##`, a space and text is a SECTION — and that is the whole
of the body's structure. So the two ways a criterion can carry text that looks like one are the two
markdown itself has, and the writer emits both:

- A criterion's further lines sit INDENTED under its bullet, line break and all. A criterion holding
  an embedded `## SEQUENCING` line therefore keeps it — the indentation is what makes it content, to
  this module, to `deno fmt`, and to any markdown reader — and a criterion that is itself a list (a
  migrated doc bullet, or a numbered item) is written under the entry's bullet rather than after it,
  so the file never carries `- - **...`.
- A heading-looking line in the `## Why` PROSE has no bullet to sit under, so it is escaped:
  `\## SEQUENCING` is the text `## SEQUENCING`, and it is also what it renders as.

An earlier version lost the whole tail of a record this way — 32 of one record's 44 criteria — and
raised nothing. Records now come out `deno fmt`-clean as well, because this repo's pre-commit hook
refuses a file it would rewrite, and a board whose records cannot be committed is not a board.

## State changes are renames

The questions worth asking are answered by `ls`, without opening anything:

    ls <dir>/open/        what nobody has taken
    ls <dir>/claimed/     who is on what
    ls <dir>/done/        what landed

A state change is a rename — `update(id, {state: "done"})` here, `git mv` by hand — and git sees a
rename on its own. Nothing has to be kept in step, and nothing can be left behind: a record found in
`done/` IS done.

## Where the records go — the one trade-off

The default is `./tasks`, relative to the working directory: it travels with the repo, which is what
makes a board visible to two writers in the same checkout. `.loom/tasks` does not travel, and is right
for work that is machine-local. One format and one tool either way — the location is the caller's
choice, passed as `dir` on each call, and the five state folders are made inside it as they are needed.
The records are never written into the library.

Check the name before you trust the default. `tasks/` is an obvious word for other things — a benchmark
rig keeps its evaluation tasks under exactly that name — and two meanings in one folder read as one
broken board. The loom repo keeps its own records in `board/` for that reason. Pass `dir` on every call
once you have chosen, so nobody has to remember the default.

And every `.md` under a state folder is a record: a stray README beside them is REPORTED at read time as
a file with no front matter block, one entry in `broken`, and the rest of the board reads normally (it
used to stop the whole board — card t20260710-000000-0720). Write the explanation somewhere else anyway:
a board whose answer opens with a broken file is a board nobody trusts.

## This tree is read-only

The system library is read where it lies, and this module never writes beside itself: the records go
where the caller names. To change the module, copy this folder into your personal library — by default
under your home directory at the `.loom` library path, or wherever a `--library` flag points — and edit
that copy; the system tree itself is replaced when loom is updated.
