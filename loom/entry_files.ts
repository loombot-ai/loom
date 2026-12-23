// THE NAMES THAT MAKE A FILE A LIBRARY ENTRY, IN ONE PLACE.
//
// They were written out four times (`search`'s gate, the listing's list, the doctor's list, and a
// hand-written union type beside it) and the fourth went stale the moment a third name was added - the
// failure surfaced in a test's type-check, not at the change (2026-10-18). A list that answers the same
// question for three callers belongs in one file.
//
// TWO NAMES, AND THE LIBRARY HAS ONE OF THEM (card `t20261108-193153-57a1`, owner 2026-11-08). An
// entry's own file is `README.md` - what it is and how to USE it - read by a person and by an agent, since
// an agent using an entry is using it. `AGENT.md` sits beside the code it is about and is the file to read
// before CHANGING it. Both are entries to the same search, the same listing and the same doctor.
//
// NEITHER NAME ASSERTS A TYPE: a procedure accretes the facts it was run against, so a type in a file
// name is sometimes a FALSE one. `description` says WHEN TO READ the entry.
export const ENTRY_FILES = ["README.md", "AGENT.md"] as const;

/** The name of ONE entry file. Derived from the list, never written out beside it. */
export type EntryFileName = (typeof ENTRY_FILES)[number];

/**
 * ONE name, asked for BY NAME, for the callers that want a particular one.
 *
 * A positional index into a list whose meaning IS the name is the bug this file exists to end: appending a
 * third name leaves the index correct, which is what makes it dangerous - nothing in `ENTRY_FILES[1]` says
 * it wants `AGENT.md`, and no reader could tell if it wanted a different one. The literal is written twice
 * on purpose, and the type is what makes that safe: a name that leaves the list stops COMPILING here, where
 * reordering the list would have silently changed what the index meant.
 */
const oneOf = <N extends EntryFileName>(name: N): N => name;

/** `README.md`: the entry's own file — what it is, and how to use it. */
export const README_FILE = oneOf("README.md");
/** `AGENT.md`: the file beside code, to read before CHANGING it. */
export const AGENT_FILE = oneOf("AGENT.md");

/** The same two as a set, for the callers that ask `is this file an entry?` rather than iterate. */
export const ENTRY_FILE_SET: ReadonlySet<string> = new Set(ENTRY_FILES);
