# task-board: claiming, unreadable files, and refusals

Part of the `task-board` entry: [README.md](README.md) says what to do and which file holds what. Moved here verbatim from it.

## One unreadable file does not fail the board

**A record the reader cannot parse is REPORTED, never fatal** (card t20260710-000000-0720). The reader
answers a `Board` — `{ broken, records }` — for `readBoard(dir)` and for `list({ dir })`, and `broken`
comes FIRST because a rendered answer should open with what could not be read:

    { broken: [ { path: "board/open/t20260710-000000-0720-a-note.md",
                  state: "open",
                  reason: "no front matter block — a record opens with --- and closes it" } ],
      records: [ /* the cards that DID read, full, oldest first */ ] }

One entry per bad file, `reason` naming the field so the fix is opening that one file: `no front matter
block`, `no id field in the front matter`, `no title field in the front matter`, `carries a state field;
the folder is the state`, `front matter line is not key: value: <the line>`, `cannot be read: <the error>`.
`list` prints the `broken` entries at the top of its answer; a page is sent them in the `board` frame and
says them in its note line; and `claim`, `create`, `show` and `update` keep working, because they read the
one record they were asked for.

**INCOMPLETE IS NOT BROKEN.** A card with no `tags`, no `links`, no `source`, no `owner`, no `worktree` and
no timestamps is still a card — those fields read as EMPTY, which is what a hand-written or migrated record
is. Only a file that cannot be a record at all goes to `broken`: no front matter block, an `id` or `title`
that is missing or not a string, a `state` field, or bytes nothing can read.

The CALL that names a bad record still refuses loudly (`show(id)` is `CORRUPT`, and its sentence carries
the reason), because a caller who asked for one card is owed that card: the blast radius of a wrong file is
that file, never the board.

## Claiming is atomic, and its lock is not beside the record

`claim` takes an exclusive kernel lock (`flock`, `Deno.FsFile.lock`) on `<dir>/.claim/<id>.lock`, so
the kernel decides the race: of two or twenty concurrent claimers exactly one holds it, and the others
wait in the kernel's queue and then meet the state the winner wrote. The loser is told `ALREADY_CLAIMED` — a code,
with the current owner in the message — rather than being left to guess from prose. The lock is keyed by
the ID, in its own directory and never beside the record: the winner RENAMES the record into `claimed/`
while holding it, so a lock beside the record would be left behind in the folder the record just left,
which is a board nobody can claim from again. There is deliberately **no shared index file**: an index is
the one thing that would corrupt, and one file per task is the whole reason this can be atomic. The lock
dies with the process holding it, so a crash leaves nothing to time out; the lock FILE stays, because a
waiter is queued on the file it opened and removing it would let a newcomer lock a second one — so
`.claim/` keeps one empty file per id ever claimed, and nothing prunes it. A waiter waits as long as the
holder lives: there is no `BUSY` and no timeout, so a holder wedged inside the lock (its `deno fmt`, or
a stopped process) holds every claimer of that id with it.

And a claim has an EXIT, which is what `release` is for. The LOCK ends with its holder, but a claim in
a folder does not: a card claimed by an agent that died, was stopped or never started would say it is
being worked on for ever, and the workaround — move it to another state and back — reorders the notes.
`release` renames the record back into `open/`; the notes are the history and keep their order.

## When it refuses

Every refusal carries a code, so a caller branches instead of parsing prose: `INVALID` (a required
argument is missing, a state outside the five, or an `acceptance`/`links`/`tags` value that is neither
a paragraph nor an array of paragraphs), `NOT_FOUND`, `ALREADY_CLAIMED`, `NOT_CLAIMED` (a `release` of a
card nobody claimed) and `NOT_OWNER` (a `release` by a name the record does not hold), `CORRUPT` (a file
that is not a record, two records carrying one id, or a record carrying a `state` field), `EXISTS` (no free file name — not expected).
