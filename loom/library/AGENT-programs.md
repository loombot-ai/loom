# loom/library/AGENT.md: the programs in this tree, and the task board

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

## The programs in this tree (they are not entries)

`file-viewer/` (`viewer_mcp.ts`, `render.ts`, `files.ts`, `src/`, `assets/`, `vendor/`), `task-board/` (`tasks.ts`,
`rules.ts`, `board_mcp.ts`, `src/`, `assets/`), `building-a-loom-app/` (`app_mcp.ts`, `channel.ts`, `example/`,
`example-ttt/`), `browser-for-online-tasks/` (`safari.ts`, `chrome.ts`),
`writing-a-tool-module/example.ts`, `writing-payloads-in-repl-code/payload.ts`, `mcp/`
(`library_mcp.ts`, `wire.ts`, `share.ts` — the public library's `list`/`get`/`sync`).

- **They are launched by agents**, from these paths: `viewer_mcp.ts` (the file viewer), the task board's and the
  app server's MCP processes the same way. That is why the path matters more than the prose around it.
- **The trees are read IN PLACE, on every layout**: a checkout, `deno install` and the shipped bundle's
  tarball all carry `loom/library/` as real files, beside the rest of `loom/` that these programs import
  from. That on-disk-ness is load-bearing: an agent starts `viewer_mcp.ts` with `deno run`, and a child
  process can only open real paths - a path inside a `deno compile`d artifact's embedded filesystem is
  readable by the artifact's own Deno and by nothing it SPAWNS, which cost the viewer and both servers a
  `Module not found` on a release before that flavour was deleted (`docs/release.md`). **The programs
  themselves are never embedded**: every layout carries `loom/library/` as real files, and `tools/package.ts`
  `RUNTIME_FILES` is the list of what ships. The ENTRY folders are the one part a build copies — from the
  pinned commit into the stage, at build time — and they hold no code, so nothing has to run them.

- **A NEW PROGRAM IN THIS TREE IS THREE GATES, AND ONE RUN FINDS ALL THREE** (measured 2026-11-08, adding
  `mcp/library_mcp.ts`): (1) `tests/system_programs_test.ts` walks the program's real VALUE-import graph and
  reds on any `loom/` file `tools/package.ts` `RUNTIME_FILES` does not carry — a bundled release answers
  `Module not found` for it, so the choice is "add the file" or "do not import it", and importing a big module
  for one three-line helper is the wrong side of that trade; (2) `tests/rollout_surface_test.ts` requires the
  entry folder's own `README.md` to be listed in the prompt, and the listing's bullet is the front matter's
  `name` — so a NEW entry's `name:` must EQUAL its folder name (`name: mcp` for `mcp/`), or the prompt holds a
  bullet the test cannot find; (3) the entry file needs `name`, a `description` that OPENS with "Read when"
  and an `as_of`. The gates are named rather than the fix, because the same run will find whichever of the
  three a new program happens to miss.

- **`browser-for-online-tasks/safari.ts` is excluded BY NAME from `deno check`** (plain JavaScript in a
  `.ts` file, which `loadTools` imports dynamically). `tests/check_tree_test.ts` asserts each exclusion still
  exists and still fails `check`; the typecheck that makes every other file a root is `tools/AGENT.md`'s half.
  `chrome.ts` beside it was excluded the same way until 2026-11-23, when its annotations made it checkable;
  typed, it needs no exclusion — and `web-search/search.ts` imports it, so the gate had been checking it
  as a DEPENDENCY all along, which is how 21 implicit-`any` errors got past a by-name exclusion.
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
- **A CARD OPENS IN THE BOARD APP; A FILE OPENS IN THE VIEWER.** `workers.board.select({id})` to the board
  worker is the agent's own action — the app's DECLARED tool (`rules.ts` `tools`); it is folded into the
  app's state, so calling it BEFORE a page is connected still works — `ready` hands the selection back. An
  id the board does not hold is the call's ERROR, naming the ids the last read held. Use the FULL id from
  `readBoard(dir).records`, never a remembered prefix. A viewer can see a record's markdown and nothing
  else: not its `state`, not its `links`, and editing one there bypasses the board's tools and the fmt judge.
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
