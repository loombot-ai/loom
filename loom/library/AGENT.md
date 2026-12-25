---
name: library
description: Read before adding, editing or deleting anything under loom/library/ - the root README.md that every agent's prompt pastes in whole, the two entry file names (README.md for using an entry, AGENT.md for changing the thing beside it) and the rule that a folder is an entry, the front-matter trap that eats the key after a description while fmt still says Checked, how the prompt and search LIST this tree, the programs beside the entries (the task board, the file viewer, the two browser helpers), and what to run before calling a change here done.
as_of: 2026-10-21
---

# `loom/library/` — the system library, and the contract it is read through

**Before changing anything under `loom/library/`: lead every entry file with what to do and keep it under the repl's output cap (the next section), edit entries HERE because the public library repo is a mirror, and run the checks in "What to run" below before calling it done.** The rest of the contract is in files beside this one, by what you are touching: how each reader sees this tree, `_removed/`, and what makes a file an entry — [AGENT-readers.md](AGENT-readers.md); which folders live here, the root `README.md`'s pinned sentence, and writing an entry (`keywords`, CJK, deletion) — [AGENT-editing.md](AGENT-editing.md); the programs in this tree and the task board — [AGENT-programs.md](AGENT-programs.md); what was refuted and where it went — [AGENT-refuted.md](AGENT-refuted.md); the 2026-10-21 audit — [AGENT-audit.md](AGENT-audit.md) and its verdicts, [AGENT-audit-verdicts.md](AGENT-audit-verdicts.md).

**This directory is not documentation beside the code. It IS the code**: the tree every agent's system prompt is
built from, and the tree an agent starts programs out of. The map of the harness around it is `loom/README.md`
and `loom/AGENT.md`; what is here is what a change INSIDE this tree has to know.

Two readers, two different rules, and they are not the same code — get them straight before adding anything:

| reader                                         | what it sees here                                                                                                              | today                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| the PROMPT and `read(<folder>)` (`subEntries`) | depth 1, DIRECTORIES only, ONE ROW PER ENTRY FOLDER (`path · name · description · as_of`); the root's `README.md` pasted whole | 22 rows, re-measured 2026-11-08 |
| the DOCTOR (`loadEntries`)                     | depth 1, DIRECTORIES only, counted per root into `report.json`                                                                 | 22 entries                      |
| `search` (`entryOf`)                           | any file named README.md or AGENT.md that OPENS WITH FRONT MATTER, at any depth                                                | 23 files                        |

What each reader does with `_removed/`, a new folder versus a bare file, the standing cost of descriptions, where `AGENT.md` sits, and why two rows are named `library`: [AGENT-readers.md](AGENT-readers.md).

## An entry file is read in ONE `read()`: what to do first, under the output cap, details in files beside it

**The first paragraph says what to do and names the sub-entries or files to read next. Keep every `README.md`
and `AGENT.md` at or under the repl's output cap (`DEFAULT_MAX_INLINE_BYTES`, `loom/worker/output.ts`)
so one `read()` returns it whole, and move details into separate files linked from the README.** Past the cap
a reader gets a head+tail preview, and the middle of the file is a log path most readers never open. Measured
in one agent run: three of three agents read only the first 80 lines of a 125-line, 9.3 KB entry README and
never saw the pointer to its two sub-entries on line 124. Aim below the cap, not at it: `read()` adds a line
number to every line, and the cap counts those bytes too.

- **Order:** what to do and what to read next, then the procedure, then the evidence and history. A pointer to
  a sub-entry or a file at the BOTTOM is a pointer nobody follows.
- **Split, do not trim the reason away:** the measurement behind a rule moves to a file beside the README
  (`evidence.md`, `<topic>.md`), linked by name from the paragraph it backs.
- **Pinned by `tests/library_entry_size_test.ts`**, which fails on any markdown file here — an entry file or a detail file it links — whose NUMBERED `read()` is over the cap (the root `README.md` aside: the prompt pastes it whole). Its exempt list is empty; a file that cannot be split yet goes there WITH its reason, and a stale exemption fails. Detail files sit beside the README (for this file, the `AGENT-*.md` files beside it: a folder at this tree's top must be an entry).

## What to run before calling a change here done

- `deno fmt <the file>` BEFORE `git add`. The pre-commit hook runs fmt on STAGED markdown, and hand-aligned
  tables are not what it produces — a commit that skips this is either refused or rewritten under you.
- `deno fmt --check` and `deno lint` over the tree.
- **The named tests**, by what you touched: loader, listing and front matter —
  `deno test -A tests/library_test.ts tests/front_matter_read_test.ts tests/library_read_test.ts tests/doctor_library_test.ts`;
  the board — `deno test -A tests/task_board_test.ts tests/board_page_test.ts`; the two browser helpers —
  `deno test -A tests/check_tree_test.ts`; any entry file's size — `deno test -A tests/library_entry_size_test.ts`.
- **The read-back**: `search({ in: "loom/library", depth: 1 })` returns the changed file as an ENTRY with a name
  and a description.
- **A scratch script run from `$TMPDIR` against these modules dies `Import "@std/path" not a dependency`** —
  measured 2026-10-19 while writing this file. Deno resolves the config from the ENTRY FILE's own directory, not
  the CWD (the same rule `deno-fmt-and-markdown-facts` states for `fmt`), so run it as
  `deno run -A --config <repo>/deno.json <script>`, or keep the script inside the tree.
