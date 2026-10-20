---
name: library
description: Read before adding, editing or deleting anything under loom/library/ - the root SKILL.md that every agent's prompt pastes in whole, the three entry file names and the rule that a folder is an entry, the front-matter trap that eats the key after a description while fmt still says Checked, how the prompt and search LIST this tree, the programs beside the entries (the task board, the file viewer, the two browser helpers), and what to run before calling a change here done.
as_of: 2026-10-19
---

# `loom/library/` — the system library, and the contract it is read through

**This directory is not documentation beside the code. It IS the code**: the tree every agent's system prompt is
built from, and the tree an agent starts programs out of. The map of the harness around it is `loom/README.md`
and `loom/AGENT.md`; what is here is what a change INSIDE this tree has to know.

Two readers, two different rules, and they are not the same code — get them straight before adding anything:

| reader                     | what it sees here                                                                      | today                                                         |
| -------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| the PROMPT (`listEntries`) | depth 1, DIRECTORIES only, one line per entry file; the root's `SKILL.md` pasted whole | 22 lines, 5,251 description chars, 18,083 B of prompt section |
| the DOCTOR (`loadEntries`) | depth 1, DIRECTORIES only, counted per root into `report.json`                         | 21 entries                                                    |
| `search` (`entryOf`)       | any file named SKILL/MEMORY/AGENT.md that OPENS WITH FRONT MATTER, at any depth        | 22 files                                                      |

- **`_removed/` IS RETIRED, AND SINCE 2026-10-20 NO READER OF THIS TREE READS IT** (card
  `t20261020-033011-31c4`, closed by the cleanup pass `t20261020-035954-7bd3`). The listing always missed that
  folder, but only BY DEPTH: `listEntries` prints the entry file of each depth-1 folder, and a folder of
  RETIRED entries holds none at its top. `search` did not agree - `entryOf` recognises an entry file at ANY
  depth, so measured 2026-10-19 `search(["quoting inside repl code"], { in: loom.libraries })` returned
  `_removed/quoting-inside-repl-code/MEMORY.md` as a RANKED ENTRY. An entry is read BEFORE acting, so that is
  a retired instruction handed to an agent with no way to know it was retired: worse than no entry. The walk
  in `loom/search.ts` now skips a directory named `_removed` WHOLE, so the listing, `search`, the inventory and
  the doctor cannot disagree again, and `loom/repl/verbspecs.ts` says so in the description the model is told.
  **The way back in is a PATH** - `read()` and a shell - which is what the `REMOVED <date>` tombstone in a
  retired entry's own `description` is for. Pinned by `tests/search_test.ts` ("a retired entry under
  `_removed/` is neither an entry nor a hit line").
- **A new FOLDER here is advertised in EVERY request, forever** (`listEntries`, `loom/library.ts:215`); **a bare
  FILE here is not** — this file, `loom/library/AGENT.md`, appears in no prompt listing, and neither does the
  root `SKILL.md` twice. That is why the listing is capped at depth 1: it grows with categories, not with the
  total number of entries.
- **The standing cost is the DESCRIPTIONS**, not the entries. The 2026-09-22 review measured the tree at 9
  entries / 998 lines / 59.5 kB / about 1,850 tokens a run; today it is 21 entry folders / 22 entry files / 54
  files / 1,554,315 B with 5,251 characters of description. **Re-measure, do not quote the old number.**
- **`AGENT.md` sits beside the code it is about** (`loom/entry_files.ts:10`, with SKILL.md and MEMORY.md): it is
  found by `search` and never appears in a library root's listing (`loom/library.ts:101`).
- **This file's own name is `library` and so is the root `SKILL.md`'s**, so `search({ in: "loom/library",
  depth: 1 })` returns two rows whose `lib.name` is `library`. Not a bug, and not an accident of this file: read the path. The
  `SKILL.md` is the always-inlined guidance; this file is the contract for changing the tree.

## Editing the root `SKILL.md`

- **Its search sentence is pinned VERBATIM.** `tests/library_test.ts:417` holds it as the `ARM_LS` constant and
  the test at `:419` asserts the prompt line EQUALS it, with no `{{ROOTS}}`-style placeholder, no `grep -rils`
  and no `readLib`. **Rewording it is a new measurement, not an edit.** To add a trigger, change the sentence
  ABOVE it (the `Consult it before …` line), which is not measured — that is how the 2026-10-11 trigger was
  added (+41 bytes, `tests/library_test.ts` green). It was reworded once, deliberately, on 2026-10-19 (card
  `t20261019-055831-dbf5`), because the sentence has to name what `search` can be pointed at AND its boundary.
- **The measurement behind it is `library-grep-measurement`** (personal library, 2026-09-27): a four-arm study,
  read-target 25/30 (arm a, no instruction) against 30/30 (b2, the grep sentence, and c, a `readLib({search})`
  prototype), pass 27/27 against 24/27, $0.254 against $0.173 a trial. Its DECISION — ship the grep sentence and
  build no search verb — is superseded: the tree ships `await search([...], { in: loom.libraries })` now, and
  the test above asserts the grep command is gone. Every address its evidence names is dead in this checkout:
  no branch matches `exp/libmeasure`, `git ls-tree eb3c560` answers `Not a valid object name`, and neither
  `tools/libmeasure/` nor `docs/tracking/findings/library-grep-measurement.md` exists. **The numbers stand as the
  record; the rig cannot be re-run from here.**

## What makes a file an entry, and the trap that has cost the most

- **Front matter is what makes a file an entry to `search`**: `entryOf` (`loom/search.ts:411`) returns undefined
  without a block, so a `SKILL.md` with no `---` is an ordinary markdown file and will never be found.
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
- **A folder holding both `SKILL.md` and `MEMORY.md` is legitimate** and BOTH are read and listed (one line
  each, same `name`). The folder stays the unit of naming.

## Writing an entry, and where it goes

- The name is usually the folder's; **the description is the line that gets listed** and has to read as _when to
  read this_, not as a title; `as_of: YYYY-MM-DD` belongs on a fact about the world.
- **A run writes into the PERSONAL root (`~/.loom/library`), not into this tree.** This one is edited with the
  code, and a change here ships to every agent. The full statement of the two kinds and the layout rule is
  `loom/library/SKILL.md` itself — read it before re-writing it.
- **When the thing a lesson was about has been fixed, the entry is DELETED**; a refutation belongs in the
  `AGENT.md` for the code it was about, with the dated evidence left where it is. That is what the tail of this
  file is for.

## The programs in this tree (they are not entries)

`file-viewer/` (`viewer_mcp.ts`, `render.ts`, `files.ts`, `page/`, `vendor/`), `task-board/` (`tasks.ts`,
`rules.ts`, `board_mcp.ts`, `page/`), `building-a-loom-app/` (`app_mcp.ts`, `channel.ts`, `example/`,
`example-ttt/`), `browser-for-online-tasks/` (`safari.ts`, `chrome.ts`),
`writing-a-tool-module/example.ts`, `writing-payloads-in-repl-code/payload.ts`.

- **They are launched by agents**, from these paths: `viewer_mcp.ts` (the file viewer), the task board's and the
  app server's MCP processes the same way. That is why the path matters more than the prose around it.
- **On a COMPILED artifact this tree is MIRRORED** to `<home>/.loom/state/system/<version>/` before anything is
  told where it is (`loom/system_library.ts`): a path inside Deno's embedded filesystem is readable by the
  artifact's own Deno and by nothing it SPAWNS, so a child `deno run` of `viewer_mcp.ts` died `Module not found`
  on brew and on the 0.2.4 release. The copy is keyed by a DIGEST of the tree, not by the version string.
- **`browser-for-online-tasks/{safari,chrome}.ts` are excluded BY NAME from `deno check`** (plain JavaScript in a
  `.ts` file, which `loadTools` imports dynamically). `tests/check_tree_test.ts` asserts each exclusion still
  exists and still fails `check`; the typecheck that makes every other file a root is `tools/AGENT.md`'s half.
- The file viewer's `vendor/` is the bulk of this tree (CodeMirror, vendored with its own LICENSE, lock and
  `build.sh`) — the model for "hand the format to the real library rather than hand-roll it".

## The task board, because six entries in this area are about it

- **The board IS the directory**: `DEFAULT_DIR = "./tasks"` (`task-board/tasks.ts:75`), passed as
  `--board <path>` to `task-board/board_mcp.ts` (the one flag worth passing). `board_mcp.ts`'s own header still
  says `board/` under the CWD — the records moved, the comment did not.
- **`claim()` is ATOMIC**, and its lock is `<dir>/.claim/<id>.lock` — keyed by ID and **NOT placed beside the
  record**, because the holder RENAMES the record into `claimed/` (`tasks.ts:11-14`).
- **HAND A CARD OVER AND CLAIM IT IN THE SAME BREATH.** The `claimed` group is the live picture of what is in
  flight; a board of untouched `open` cards while eight agents work is a lie the board tells by omission. It has
  failed twice, and the second time is why this is here: 2026-10-09 (nobody had ever claimed) and 2026-10-19
  (three cards left in `open/` while agents worked them — ef88, 1632, c662). Sweep BOTH directions before you
  stop: work in flight still under `open/`, and finished work still under `claimed/` (d4fc, d344, 1780).
- **A CARD OPENS IN THE BOARD APP; A FILE OPENS IN THE VIEWER.** `send({action: "select", data: {id}})` to the
  board worker is the agent's own action (`rules.ts:24`); it is folded into the app's state, so sending it
  BEFORE a page is connected still works — `ready` hands the selection back. Use the FULL id from
  `readBoard(dir)`, never a remembered prefix. A viewer can see a record's markdown and nothing else: not its
  `state`, not its `links`, and editing one there bypasses the board's tools and the fmt judge.
- **The writer resolves its own config.** `formatRecord` / `configArg` / `upward` (`tasks.ts:578/587/609`) hand
  the whole record to `deno fmt`, walking UP from the BOARD for the config and passing `--no-config` when that
  tree has none — because a FILE argument makes fmt resolve from the FILE's tree while STDIN makes it resolve
  from the CWD, so writer and gate were reading different configs. Pinned by `tests/task_board_test.ts:1178`.
- **The shape guards exist because the wrong shape answers "empty".** `readBoard(dir)` is the one export taking
  a PATH while the verbs take an options bag, and `String({ dir })` is a perfectly good directory NAME, so a
  misplaced bag answered 0 records with no error. `optsBag` / `taskId` / `dirOf` (`tasks.ts:855/872/891`) refuse
  by SHAPE and name the call they want. **The tests assert a DISJUNCTION** ("refused OR the same board"), so a
  guard that is simply GONE still passes them: RUN THE MUTATION (4 for 4 on 2026-10-09, one filtered
  `deno test` each, about a second).

## What to run before calling a change here done

- `deno fmt <the file>` BEFORE `git add`. The pre-commit hook runs fmt on STAGED markdown, and hand-aligned
  tables are not what it produces — a commit that skips this is either refused or rewritten under you.
- `deno fmt --check` and `deno lint` over the tree.
- **The named tests**, by what you touched: loader, listing and front matter —
  `deno test -A tests/library_test.ts tests/front_matter_read_test.ts tests/library_read_test.ts tests/system_library_test.ts tests/doctor_library_test.ts`;
  the board — `deno test -A tests/task_board_test.ts tests/board_page_test.ts`; the two browser helpers —
  `deno test -A tests/check_tree_test.ts`.
- **The read-back**: `search({ in: "loom/library", depth: 1 })` returns the changed file as an ENTRY with a name
  and a description.
- **A scratch script run from `$TMPDIR` against these modules dies `Import "@std/path" not a dependency`** —
  measured 2026-10-19 while writing this file. Deno resolves the config from the ENTRY FILE's own directory, not
  the CWD (the same rule `deno-fmt-and-markdown-facts` states for `fmt`), so run it as
  `deno run -A --config <repo>/deno.json <script>`, or keep the script inside the tree.

## Refuted, and where each one went

Each of these is a library entry whose fact is no longer what it says. THE RULE CHANGED ON 2026-10-20 (card
`t20261020-035954-7bd3`): an entry whose SUBJECT is gone is now RETIRED - MOVED to `~/.loom/library/_removed/`
with a `REMOVED <date>` tombstone in its `description` that names where each still-true piece lives - and an
entry that is merely stale PROSE is CORRECTED here rather than there. It is a MOVE and not a delete because
`~/.loom/library` is not a git repo, so a delete there is unrecoverable; and the tombstone is safe to rely on
only because no reader reads `_removed/` any more (the paragraph above).

- **`landing-freeze-root-refs` - RETIRED 2026-10-20.** The one entry in this list whose whole SUBJECT is gone
  rather than merely mis-cited: it is about `landing/build.ts`, deleted from this repo on 2026-10-17. NOTHING
  GENERAL WENT WITH IT - the shape underneath (a root-absolute audit is fail-closed, and it needs a SECOND set
  for the refs the ORIGIN answers rather than this script writes) is the paragraph below, and the dated
  evidence is under `_removed/`.

- **`landing-freeze-root-refs`** is about `landing/build.ts`, and **that file was deleted from this repo on
  2026-10-17** (`47fad72`, "landing, dev_stack and the edge are gone from here" — `landing/build.ts` 1045 lines,
  `landing/png.ts` 307, its `PROVENANCE.json` and `README.md` with it). `git ls-files landing` is empty here,
  `loom-hq` has no `landing/`, and only an untracked `landing/dist/` is left in the main checkout. Its whole
  subject is gone.
- **`long-lived-processes-run-old-code`** recommends "a new process, or a URL with a query string" as the cure
  for Deno's module cache. The second half of that is REFUTED by the entry that replaced it,
  `a-module-imported-by-url-is-cached` — "A query string does NOT fix it… the whole tree has to be somewhere
  new". Its surviving halves (restart the app worker after a merge that touched its rules; a stale CHECKOUT
  behind a fresh process) are the harness's subject, not this directory's, and `loom/AGENT.md` is where the
  runner/dial-out half belongs.
- **`a-gate-can-be-red-from-someone-elses-half-written-tree`** dates its evidence to a file that was untracked
  at the time (`loom/library/browser-for-online-tasks/safari.ts`, `??` in `git status` on 2026-10-12). **That
  file is tracked** — committed the same day in `2621943` — so the example reads as a mystery to anyone who
  checks it. The rule (a red gate is a claim about a shared tree; name what it refused) is still true and is the
  `a-red-gate-is-a-question`'s subject.
- **`deno-fmt-and-markdown-facts`** ends with "in the loom repo, `board/` records are guarded verbatim, 52
  records, 52/52". **`board/` is not in this repo**: `DEFAULT_DIR` is `./tasks` (`tasks.ts:75`) and the records
  live in `tasks/`. The rest of that entry — config resolved from EACH FILE's directory, what the markdown
  formatter rewrites, the structure-line trap — is right and is carried in the sections above.
- **`library-grep-measurement`** carries the numbers behind the root sentence (MOVED above) and a decision that
  the tree has since reversed, plus four addresses for its own evidence that no longer resolve. Quoted as the
  record, never as a rig.

Filed here by a citation, and about something else: **`workdir-is-a-worktree`** (the harness's workdir and
Deno's sandbox boundary — landed here because one example `cd`s to `loom/library/task-board/tasks.ts`),
**`hand-rolled-vs-the-real-thing`** (a repo-wide audit; its one library-relevant finding, that front matter had
three drifting readers, is the section above), **`loom-vs-claude-code`** (a benchmark of the harness's own
scaffolding, landed here because one sentence credits `software-engineering/SKILL.md`),
**`git-add-all-in-a-checkout-shared-with-agents`** (already carried by `parallel-agents-one-repo`,
which prices `git worktree add` and names `git add -A` as the thing that sweeps a peer's work in), and
**`sea-visitor-pass`** (a live portal and its rules — task knowledge, not this tree).
