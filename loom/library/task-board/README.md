---
name: task-board
description: Read when work has to outlive the sentence that asked for it — putting a task on disk, claiming one before starting it so two agents cannot start the same one, or handing a task to a sub-agent as a brief. Six verbs over one file per task, and a read-only page over the same records.
as_of: "2026-11-08"
---

# A task board that is a folder

**Load `tasks.ts` with `loadTools` (below) and use its six verbs — `create` to put a task on disk, a claim before you start one so two agents cannot start the same task, and the rest as "The six verbs" lists.** How records are stored (format, one folder per state, renames, where they go, the read-only tree) is in [records.md](records.md); claiming, unreadable files and refusals in [claiming-and-refusals.md](claiming-and-refusals.md). To put a PAGE in front of a board, start with [page.md](page.md) (`board_mcp.ts` and what the page remembers), then [page-rereads.md](page-rereads.md) (no socket, re-reads, clicks across pages) and [page-requests-and-links.md](page-requests-and-links.md) (the three requests, links in a record, pointing the page at one task, handing a card over as a URL, the app's lifetime).

Work that begins as a sentence ends up nowhere: nobody can see what is open, two agents start the same
thing, and a task handed to a sub-agent gets retyped instead of quoted. This entry is the smallest
thing that fixes that — a folder of markdown files, one folder per state, and six verbs over it.
Nothing in loom changes and nothing is installed: the module lives in this library, and the records
live in your working directory.

    await loadTools("board", "<the library root the prompt names>/task-board/tasks.ts")
    await tools.board.create({
      title: "The claim test fails one run in eight",
      why: "Two agents started the same task on 2026-10-05 because nothing owned it.",
      acceptance: ["the test fails before the fix and passes after it"],
      tags: ["reliability", "release:one"],
      source: { who: "the person who asked", words: "put it on the board" },
    })

In a loom checkout the path is `loom/library/task-board/tasks.ts`. That call writes one file,
`<dir>/open/<id>-<slug>.md`, and `ls <dir>/open` is then the list of what nobody has taken.

## The six verbs — and there is no seventh

Every verb takes the same optional `dir`, so one module serves a repo board and a machine-local one:

- `create({title, why, acceptance, source?, links?, tags?, owner?, worktree?, dir?})` — write one new
  task into `<dir>/open/`, making the folder if it is not there, and return the record it wrote, its
  `id` and `path` included. `why` and a non-empty `acceptance` are required, because the body is the
  brief. `acceptance`, `links` and `tags` are each ONE PARAGRAPH or an array of paragraphs: a single
  sentence is passed as it stands, and the record stores a list either way. `update` takes the same
  shapes, and it REPLACES a list rather than adding to it.
- `list({state?, owner?, dir?})` — the board as summaries (id, title, state, owner, worktree, created,
  updated, tags, path), oldest first, reading one state folder at a time. A board nobody wrote to is
  empty, not an error, and so is a state nobody has used yet. **The answer is `{ broken, records }`**,
  `broken` first — see "One unreadable file does not fail the board" in [claiming-and-refusals.md](claiming-and-refusals.md).
- `show(id, {dir?})` — one full record, from whichever state folder holds it, its WHY and acceptance
  criteria included: the brief, ready to quote into a sub-agent's task.
- `claim(id, {owner, worktree?, dir?})` — take an open task **atomically**: the record is renamed into
  `claimed/` with `owner` and `worktree` set, and a second claimer is refused with `ALREADY_CLAIMED`,
  whose sentence names `release` as the way out.
- `release(id, {owner, dir?})` — give a claim up, which is the ONLY exit a claim has: the record is
  renamed back into `open/`, `owner` and `worktree` are CLEARED (an open card that still names an owner
  lies about who is on it), and the notes gain ONE bullet saying who released it, in the order they had.
  `owner` is REQUIRED and must be the name the record holds, or the call is refused with `NOT_OWNER`:
  one agent must not be able to free another's card and have the same work started twice. A card nobody
  claimed is refused with `NOT_CLAIMED` rather than answered `ok`, because `open` is already the state a
  release asks for, and an `ok` to a call that changed nothing is the silence this module refuses
  everywhere.
- `update(id, {state?, title?, why?, acceptance?, links?, tags?, source?, owner?, worktree?, note?,
  dir?})` —
  change what has changed, and append a `note` (`{who, text}`, and nothing else: a `tag` or an `author`
  in it is refused, and tags are the card's own `tags`) to the record's history. A new `state`
  renames the record into that state's folder, which is the only way a state changes.

The same functions are the module's exports, so a test or a script can

    import { claim, create, list, release, show, update } from ".../task-board/tasks.ts";

**One export belongs to the page and is not a verb**: `readBoard(dir)` returns every READABLE record,
full, read SYNCHRONOUSLY. A rule module cannot await `list`/`show` — `app_mcp.ts` calls `rules.event(...)`
with no await, so a promise it returns is neither a decision nor an answer — and an app whose rules
read a board must not grow a second parser to do it. `readBoard` is the same parser; only the
syscalls differ. `spec` does not document it, because nothing about it writes or decides anything.

Its argument is a DIRECTORY AND A STRING — `readBoard("./board")` — and that is the one export that
takes a bare string where the verbs take a bag, so a wrong shape is refused at BOTH edges rather than
read:
`readBoard({ dir })`, the shape `create`/`list`/`update` take, throws `INVALID` naming the string it
wants. `String({dir})` is `"[object Object]"`, which is a directory NAME the filesystem answers
NotFound about, so the bag used to come back as an empty board — measured 2026-10-09 on this repo's
board: 142 records for `readBoard(dir)` and 0 for `readBoard({ dir })` (t20261009-203105-2327).
`help(tools.board)` may not print this one at all (the module report is capped, and `readBoard` is the
export that falls off the end), so ask for it: `help(tools.board.readBoard)` prints
`board.readBoard(dir)`, which is the call.

THE MIRROR IS REFUSED TOO. A verb takes exactly the arguments its printed line names, so a positional
where the bag goes — `list(dir)`, `create(dir)` — and a bag where the `id` goes — `show({dir})`,
`update({id, title})`, `claim({dir}, {...})` — throw `INVALID` naming the shape they got and the call
they take. They used to be ANSWERED instead: `list(dir)` ignored the path and read the default `./tasks`
(a different board, with no error at all), `create(dir)` came back as `create does not take 0, 1, 2, ...`
(the string's own indices), and the id mistakes as `NOT_FOUND: no task [object Object] in ./tasks`
(t20261009-212755-a15a). `dir` must be a string in the bag too: `list({ dir: {} })` is refused rather
than read as a folder literally named `[object Object]`.
