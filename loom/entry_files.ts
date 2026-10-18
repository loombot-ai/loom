// THE THREE NAMES THAT MAKE A FILE A LIBRARY ENTRY, IN ONE PLACE.
//
// They were written out four times (`search`'s gate, the listing's list, the doctor's list, and a
// hand-written union type beside it) and the fourth went stale the moment a third name was added - the
// failure surfaced in a test's type-check, not at the change (2026-10-18). A list that answers the same
// question for three callers belongs in one file.
//
// SKILL.md and MEMORY.md sit in a folder of their own under a library root; AGENT.md sits beside the code
// it is about. All three are entries to the same search, the same listing and the same doctor.
export const ENTRY_FILES = ["SKILL.md", "MEMORY.md", "AGENT.md"] as const;

/** The name of ONE entry file. Derived from the list, never written out beside it. */
export type EntryFileName = (typeof ENTRY_FILES)[number];

/**
 * ONE name, asked for BY NAME, for the callers that want a particular one.
 *
 * `ENTRY_FILES[0]` and `ENTRY_FILES[1]` were how the prompt named the two it describes, and a positional
 * index into a list whose meaning IS the name is the bug this file exists to end: appending a fourth name
 * leaves the index correct, which is what makes it dangerous - nothing in `ENTRY_FILES[1]` says it wants
 * MEMORY.md, and no reader could tell if it wanted a different one. The literal is written twice on
 * purpose, and the type is what makes that safe: a name that leaves the list stops COMPILING here, where
 * reordering the list would have silently changed what the index meant.
 */
const oneOf = <N extends EntryFileName>(name: N): N => name;

/** `SKILL.md`: how to do something. */
export const SKILL_FILE = oneOf("SKILL.md");
/** `MEMORY.md`: something learned that a later run should know. */
export const MEMORY_FILE = oneOf("MEMORY.md");

/** The same three as a set, for the callers that ask `is this file an entry?` rather than iterate. */
export const ENTRY_FILE_SET: ReadonlySet<string> = new Set(ENTRY_FILES);
