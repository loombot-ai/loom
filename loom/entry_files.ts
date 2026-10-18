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

/** The same three as a set, for the callers that ask `is this file an entry?` rather than iterate. */
export const ENTRY_FILE_SET: ReadonlySet<string> = new Set(ENTRY_FILES);
