# loom/library/AGENT.md: how each reader sees this tree, and what makes a file an entry

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

## The readers, and what each one does with this tree

- **`_removed/` IS RETIRED, AND SINCE 2026-10-20 NO READER OF THIS TREE READS IT** (closed by the
  2026-10-20 cleanup pass). The listing always missed that
  folder, but only BY DEPTH: `subEntries` lists the depth-1 FOLDERS, and a folder of RETIRED entries holds no
  entry file at its own top. `search` did not agree - `entryOf` recognises an entry file at ANY
  depth, so measured 2026-10-19 `search(["quoting inside repl code"], { in: loom.libraries })` returned
  `_removed/quoting-inside-repl-code/README.md` as a RANKED ENTRY. An entry is read BEFORE acting, so that is
  a retired instruction handed to an agent with no way to know it was retired: worse than no entry. The walk
  in `loom/search.ts` now skips a directory named `_removed` WHOLE, so the listing, `search`, the inventory and
  the doctor cannot disagree again, and `loom/repl/verbspecs.ts` says so in the description the model is told.
  **The way back in is a PATH** - `read()` and a shell - which is what the `REMOVED <date>` tombstone in a
  retired entry's own `description` is for. Pinned by `tests/search_test.ts` ("a retired entry under
  `_removed/` is neither an entry nor a hit line").
- **A new FOLDER here is advertised in EVERY request, forever** (`subEntries`, `loom/library.ts:530`); **a bare
  FILE here is not** — this file, `loom/library/AGENT.md`, appears in no prompt listing, and neither does the
  root `README.md` twice. That is why the listing is capped at depth 1: it grows with categories, not with the
  total number of entries.
- **The standing cost is the DESCRIPTIONS**, not the entries. The 2026-09-22 review measured the tree at 9
  entries / 998 lines / 59.5 kB / about 1,850 tokens a run; today (2026-10-21) it is 21 entry folders / 22
  entry files / 55 files, with 5,402 characters of description. **Re-measure, do not quote the old number.**
- **`AGENT.md` sits beside the code it is about** (`loom/entry_files.ts:10`, with README.md and README.md): it is
  found by `search` and never appears in a library root's listing (`loom/library.ts:101`).
- **`AGENT.md`'s own name is `library` and so is the root `README.md`'s**, so `search({ in: "loom/library",
  depth: 1 })` returns two rows whose `lib.name` is `library`. Not a bug, and not an accident of `AGENT.md`: read the path. The
  `README.md` is the always-inlined guidance; `AGENT.md` is the contract for changing the tree.

## What makes a file an entry, and the trap that has cost the most

- **Front matter is what makes a file an entry to `search`**: `entryOf` (`loom/search.ts:411`) returns undefined
  without a block, so a `README.md` with no `---` is an ordinary markdown file and will never be found.
- **ONE reader for every caller**: `loom/front_matter.ts` (`@std/yaml`, `schema: "core"`). It replaced three
  hand-rolled readers that had drifted — two of them answering a quoted description differently. The task board
  keeps its own `parseFrontMatter` (it must run where the dependency is not), and its two known divergences are
  pinned in `tests/front_matter_read_test.ts`.
- **THE TRAP: a colon-space inside a `description` value.** Measured 2026-10-19, step by step: `deno fmt --check`
  FAILS on the bytes as written (`Found 1 not formatted file`), `deno fmt` then INDENTS the following keys under
  the description, and from there the same check prints `Checked 1 file`. Parse the formatted file with the one
  reader and `as_of` and every key after it are GONE — `frontMatter()` returns `name` and `description` alone,
  with no error anywhere in the pipeline. Keep the sequence out of the value, or quote the whole value.
- **was, until 2026-10-19, the only automatic proof the block parsed is the read-back**:
  `search({ in: "loom/library", depth: 1 })` must return a ROW for the file whose `lib` carries its `name`, its
  `description` and its `as_of` as `asOf` (`lib` is `null` on a file that is not an entry). Nothing else notices.
- **A folder holding both `README.md` and `README.md` is legitimate** and BOTH are read and listed (one line
  each, same `name`). The folder stays the unit of naming.
