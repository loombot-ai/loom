# Where a library entry lives

A decision, partly taken. The MECHANISM is in (see 'What changed' below); the MOVE is not - no entry has
left the personal library, and the inventory that has to precede it does not exist yet.

## The problem

The personal library holds 353 entries, flat, in one directory. A quarter of them - about ninety by name -
are about loom's own code: the order the loomd panel draws in, what the test lanes are, how a session is
handed over, why the source scan is shaped the way it is.

They are correct and they are expensive to have learned. The trouble is where they sit: someone editing
`loomd/panel.js` does not have them, and will not go looking, because there is no reason to suspect that a
directory 353 entries wide has anything to say about the file in front of them. Knowledge that does not
appear at the moment of use is knowledge paid for twice.

## Three homes, not two

The obvious split - general goes to the system library, everything else stays personal - does not cover
what is actually in there. There are three kinds:

**What loom does.** The panel's paint order, the test lanes, the session handover. These belong beside the
code they describe: `loomd/AGENT.md`, `relay/AGENT.md`, `client/AGENT.md`, `tools/AGENT.md`. Whoever is in
that directory is the reader, and they are already there.

**What this machine and this deployment are.** The disk filled once, the release clobbered stale assets,
the account's dev door reaches one account. These stay in the personal library, which is the only place
that can hold them - they are not about loom, they are about here.

**What a tool does.** Deno's formatter rewrites markdown; git's hooks export `GIT_DIR`; `dig` resolves where
`curl` cannot. This is the awkward one. It is not about loom, so it does not belong beside loom's code; it
is not about this machine, so the personal library misfiles it; and it is not general in the system
library's sense, because a person using loom to write a letter never needs it. No decision yet - see
'Open' below.

`deno-fmt-markdown-rewrites` is settled: it goes in the tree, because it is something the person editing
loom's markdown has to know before they run the formatter.

## What changed, 2026-10-18

**`AGENT.md` is a third entry name, and it works.** `loom/entry_files.ts` now holds the one list;
`search`, the listing in `loom/library.ts` and the doctor all derive from it, and `ROOT` is
`ENTRY_FILES[0]` rather than a second copy of the string. `search("...", { in: "loomd" })` finds an
`AGENT.md` there and returns it as an entry - measured, not assumed.

The list had been written **four** times, and the fourth was a hand-written union type beside the doctor's
copy. Adding the third name made three of them agree and the fourth fail - not at the change, but in a
test's type-check. A list that answers one question for three callers belongs in one file; this one did
not, and the cost was a round of debugging for a change of one word.

**`search` is not a library tool with a code mode.** Its own spec says 'Search code or library entries'
and its `files` option is a glob over any tree, `in` any path. An entry is a file it RECOGNISES, not a
file it is limited to. This matters for the plan: knowledge beside the code needs no new search, only a
file name the search already accepts.

**`AGENT.md` carries front matter** (`name:`, `description:`), because being an entry and being a
readable note are different things - the front matter is what makes it appear in a listing with its
one-line trigger.

## The mechanism, as it is

Two facts from `loom/search.ts`, because the design depends on them:

An entry is a file NAMED `SKILL.md` or `MEMORY.md` that opens with front matter (`ENTRY_FILES`, line 351).
The name is the contract, so a third name is a one-word addition - and an `AGENT.md` that wants to be an
entry has to carry `name:` and `description:` like the others. That is a feature: knowledge beside the code
and knowledge in the library end up the same shape, and the same search finds both.

Searching is not shallow. `opts.depth ?? Infinity` (line 589) - a nested entry is found. What is one level
is the LISTING (`search({ in, depth: 1 })` with no query), and that is deliberate: an entry's subdirectories
are its evidence and its scripts, and listing them is noise. Two different verbs; the depth rule belongs to
one of them.

## The name

`AGENT.md`, not `NOTES.md`. The name should say who reads it, not what it is. `NOTES.md` invites anything;
`AGENT.md` says: you, the agent working in this directory, before you change it.

## The cost nobody has paid yet

An entry that moves into the tree becomes a tracked file, and `deno fmt` rewrites markdown. Every entry
that lands in `loom/` is then subject to the formatter, which means the diff of a formatting run touches
them, and a reformatting of a file about a bug can look like a change to the bug's record.

The system library already lives in the tree and already lives with this. The personal library does not,
and moving ninety entries across that line is a real change of regime, not a folder move.

## Open

**The third bucket.** Where does `dig` versus `curl` go? Three answers are defensible: the system library
with a note that its readers are developers; a `docs/` file in the tree that is not an entry; or the
personal library, accepting that it is misfiled there. This is the one decision that changes the shape of
the answer, and it should be made before any entry moves.

**The inventory.** Ninety entries by name is not ninety entries classified. Before moving anything, list
each one against its home and let the list be argued about. A wrong move is worse than the flat directory,
because a mislaid entry is one nobody finds AND nobody knows to look for.

**What a module's `AGENT.md` is for.** Two plausible rules: everything the reader of that directory must
know, in which case it grows long and duplicates the library; or only what would surprise them, in which
case it stays short and needs an editor's judgement about what is surprising. The second is better and
harder, and it is the rule that keeps these files from becoming a second library nobody reads.
