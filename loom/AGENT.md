---
name: loom
description: Read before changing anything under loom/ - where a run keeps its files and which shapes upload, the park a task run ends at, the trace account, search's contract, the library loader, the repl's verb surface, the doctor, the providers' cache and attachment rules, and the source scans an edit here can turn red.
as_of: 2026-10-19
---

# `loom/` - what a change here has to know

**The map is `README.md`, in this directory** - the file table and the reading order (`worker/` first, then
`repl/`, `mcp.ts`, `providers/`, `session.ts`, `main.ts` + `cli/`). This file carries the other thing: the
facts that are not visible from the file in front of you, and what to run before calling a change here done.

`session.ts` is SINGULAR - one session and its rollout. `sessions.ts` is PLURAL - where a session, its
conversation file and its run folders live on disk. A change aimed at the wrong one is the first trap here.

## Where a run keeps its files, and which shapes a transport can name

`runDir(sessionFile, workdir)` (`sessions.ts`) returns one of THREE places, and the shape decides whether the
run's traces can be uploaded at all:

| shape                                      | key `keyOf` folds to          |
| ------------------------------------------ | ----------------------------- |
| `<workdir>/.loom/sessions/<s>/run-<stamp>` | `sessions/<s>/run-<stamp>/…`  |
| `<workdir>/.loom/runs/run-<stamp>`         | `run-<stamp>/…` (`-` session) |
| anywhere outside `.loom`                   | the run folder's own name     |

- **`run.json` is what makes a folder a run**, and `session.ts` now writes it for EVERY run, not only when
  there is a conversation file (`writeRunStart`, called at `session.ts:377`). `segments.ts` `runFolderOf`
  walks UP to the nearest ancestor holding one, so anything under a run's `tmp/` answers with that run.
- **A repl's `TMPDIR` is `<its own run>/tmp`**, so a file under `Deno.makeTempDir()` inside a repl - and
  inside a `deno test` an agent runs - is normally inside a run. "There is no `run.json` above this" is
  false there; give a fixture its own `run.json` (nearest ancestor wins), or don't assert the absence.
- **A run's scratch has two doors and a different lifetime from its records**: `Session.close` prunes
  `<run>/tmp` (`SCRATCH_STOP_BUDGET_MS` 1000) and `Session.open` sweeps it (`SCRATCH_START_BUDGET_MS` 300),
  neither under the keep rules - those are for RECORDS. Measured on this machine: a run's scratch was
  1.02 GB / 13,016 files against 9.5 MB / 26 record files.
- **The keep rules are `KEEP_NEWEST` 10, `KEEP_DAYS` 14, the root's last compaction archive, and a live pid
  in `run.json`**; a pruned run is a folder holding only its `root/trace/compacted-*.jsonl`. A run whose
  `run.json` cannot be read is NEVER touched - "a live run is not moved a byte" outranks reclaiming.
- **`loom/tmpdir.ts` is a different scratch**: a bare `Rollout` (every test) and the repl child's module
  snapshot (`child_snapshot.ts`) live under the OS temp root as `loom-run-*`, `TMP_REMOVE_MS` 1000 at quit
  — DERIVED from `TMP_REMOVE_ENTRIES` / `REMOVE_ENTRIES_PER_S`, the measured 2,164-2,678 entries/s for the
  tiny files a run's scratch is made of (2026-10-21; the old "34,000 files/s" was 13x optimistic and left
  778 MB on disk) — and what the budget cannot finish is handed to a background `rm -rf`
  (`handOffRemoval`), not named for a later pass that would die the same way. Stale ones are swept at the
  next start. **A live worker HOLDS the path to its child's snapshot**, so deleting
  one breaks every NEW repl in that process (`Error reading config file …/repl-child/deno.json`) until it is
  restarted. Never clean `loom-run-*` by age.
- The module header of `tmpdir.ts` was corrected on 2026-10-11 to say that a SESSION no longer uses it - if
  an older note says the run's scratch is under the OS temp root, that note is history.
- **A full disk takes the run down, not one write.** `loom/append.ts` `appendWhole` is the ONE rule for
  the two append-only JSONL files (`sessions.ts`'s conversation, `traces.ts`'s trace): remember the size,
  truncate back on failure, and RETHROW - a reader never sees half a line. `Session.#close` rethrows a
  trace failure AFTER the teardown, so a run left on a full disk still exits 1, for that reason and not
  the conversation save. Deno 2 has NO `Deno.errors.NotEnoughSpace`: a real ENOSPC arrives as a plain
  `Error` with `No space left on device (os error 28)`.

**And the one path to build on is `loom.workdir`.** A run's relative `read`, `edit`, `search` and every
`sh` command resolve there; when a run is given a git worktree, that workdir IS the worktree, not the main
checkout. An absolute path does not follow it, and it fails silently: `sh("cd /Users/xxie/Workspace/loom &&
deno fmt <file>")` formats the MAIN checkout's copy and prints `Checked 1 file` exactly as success would, and
a suite run that way reports the OLD test names. The tell is a suite whose names are not the ones you just
wrote - measured 2026-10-05, three failures of that one shape in a single session, and it is why `/Users/xxie/loom`
(a symlink to the canonical checkout) must never be mistaken for the tree you are editing.

**And the run's scratch is not the agent's.** `loom.tmpdir` is shared by every agent of a run: a scratch file
named for the task rather than for the agent gets overwritten by somebody else's step. Measured 2026-10-19 -
`$TMPDIR/commitmsg2.txt` already existed from another agent, and a commit landed carrying a FOREIGN message over
content that was otherwise correct.

## A task run ends at the PARK, not at `--task-ttl`

`Worker.read()` ends an `endOnIdle` worker (a task-mode root, and only ever a root) the moment it parks, and
`AgentWorker.hasLiveWork` is true while any repl is MID-EXEC - deliberately, so a promoted exec's value can
wake the run. The three endings, and only the first is a success:

1. **the park** - the run exits 0 with its answer. `QUIESCE_GRACE_DEFAULT_MS` is **120 s** (`worker.ts`),
   overridable by `Rollout` option `quiesceGraceMs` or `LOOM_QUIESCE_GRACE_MS` (the only door a SPAWNED loom
   has). Measured: answer at 121.6 s, exit 0 at 241.5 s. **THE GRACE COVERS A LIVE CHILD AS WELL AS AN EXEC
   OF THE ROOT'S OWN** - a shell worker or sub-agent spawned from a repl has no clock of its own, so a run
   whose last turn is answered waits the same 120 s for it and then ends, naming what it left (`worker:bg
   (shell, alive 300.1 s)` beside the `repl:<name> (mid-exec ...)` form). Measured for the child case: answer
   at 1.8 s, and before this bound, exit 1 at 21.4 s on `--task-ttl 20` with the answer thrown away. The
   grace bounds the WAIT and not the waker: a child that speaks inside the window still wakes the run for
   one more turn.
2. **`Rollout.run()`'s race against `rolloutTtlSec`** - this is `--task-ttl`, and it is a HARNESS FAULT:
   `timed_out`, exit 1, and the answer it had already printed is thrown away. **`--task-ttl` is a timeout,
   not a completion** - do not use a small one as a hang workaround, and do not score a run by exit code
   alone. `--task-ttl 0` is REFUSED (`flags.ts`), not honoured as "no limit".
3. **`Session.close()`** - the teardown in `main.ts`'s `finally`, unreachable until (1) or (2) resolves.
   That is why a wedged run shows a live repl child in `ps` rather than a stuck teardown.

**And the strings that DESCRIBE this bound are part of it**, which is the whole of t20261019-112542-0602: the
`startWorker.shell` and `startWorker.agent` descriptions and `stdinReport` (`repl/js_repl.ts`) and the prompt's
`startWorker.shell` bullet (`worker/system_prompt.ts`) all said "keeps the run alive until it exits" for three
days after the grace shipped, so `tests/rollout_surface_test.ts` now asserts the phrase in all four AND that the
two minutes they name is `QUIESCE_GRACE_DEFAULT_MS`.

- **A slow Ctrl-D is not the tree coming down.** A real 3-hour session tears down in milliseconds (repls,
  workers 4-35 ms each, an MCP server 2-3 ms). What a person meets is the DECLINE path - `cli/tui.tsx`
  refuses Ctrl-D while a turn is in flight and says so (`finishing this turn — Ctrl-D again to quit now,
  or Ctrl-C to interrupt it`), and a second one quits anyway - plus `QUIT_GRACE_MS` (5 s, `session.ts`,
  door `LOOM_QUIT_GRACE_MS`).

Reproduce a hung end in ~7 s rather than 126: at the CLI nothing shortens `REPL_MAX_WAIT_MS` (**120 s**)
or `REPL_WAIT_MS` (**5 s**) (`repl.ts`), but **two execs in ONE turn** promotes the slow one at the first
look, because the fast one's answer sets `#answeredThisTurn`. `tests/answered_run_exit_test.ts` is that test.

## A compiled loom runs its repl by re-execing ITSELF

- `Deno.execPath()` is the RIGHT interpreter from a checkout and the WRONG one inside a `deno compile`d
  artifact (it IS the artifact). **One decision, in one file**: `loom/deno_cli.ts` `replChildStart` - from
  a checkout `deno run <scoped flags> <entry>`, from an artifact `<this binary> __repl-child <entry>`
  (`--version`, `--help` and every command that spawns no repl never resolve anything at STARTUP, and a
  compiled release has needed no `deno` at all since 2026-10-21 - `PATH` emptied, `--doctor` exit 0).
- **`__repl-child` is the whole mechanism**: `main.ts` answers that first word before `--version`, and
  `repl/child_host.ts` narrows the grant and then `import()`s the child bundle. A compiled artifact CAN
  `import()` a real file (measured, deno 2.9.7); `import.meta.main` is FALSE for an imported module, which
  is why `js_repl.ts` exports `start()` and calls it only when it IS the program.
- **The child then NEVER RETURNS**: `start()` connects and comes back, while `main.ts` is
  `Deno.exit(await main())`. Measured the first time it ran: the child handshook, exited 0 20 ms later and
  `--doctor` said `repl died`. The child now awaits a promise that never resolves, exactly the life it has
  as a program.
- **A compiled child starts with the BUILD's grant and can only lose it.** `deno compile` bakes
  `--allow-all` in (`tools/package.ts` PERMISSIONS), so its first act is `Deno.permissions.revoke`: `ffi`,
  `sys` and remote `import` always, and `run` when the run denies `sh` — all of them boolean grants, where a
  revoke is real (state `prompt`, and the operation is refused). What it CANNOT do is narrow the SCOPE of
  read/write/net: `revoke({path})` on a globally granted permission is a silent no-op (it purges granted
  descriptors and never touches `granted_global`), and the ratchet is one-way - `request({path})` after a
  global revoke answers `denied` with no tty, and a child's stdin is the wire. So a compiled repl child can
  read and write the WHOLE MACHINE, `bakedGrantNote()` says so once per process at the first spawn, and
  `tools/package.ts` FAILS the build if a release stops saying it. `tests/deno_cli_test.ts` pins the same
  measurement in a subprocess; if a future Deno narrows a global grant, that test fails and the child can be
  scoped properly.
- **The failure is loud and fatal, never a tool result**: `ReplUnavailableError` - a revoke that did not
  take, a child bundle that will not load, a missing `start()` - is printed as one line and exits 1, and
  `worker/agent.ts` rethrows a child that died BEFORE connecting (`Repl.neverCameUp`). A child that came up
  and then exited keeps the old `repl died` tool result - three tests hold that difference.
- **`deno info` and `deno doc` are the one thing that still needs a real Deno CLI**:
  `child_snapshot.ts` (`deno info`, a checkout only) and `worker/docspec.ts` (`deno doc`, and a mount
  without types is not a reason to refuse the mount) still go through `denoCommand()`, which asks PATH and
  otherwise throws naming the requirement. A `deno` subcommand run through the artifact is parsed as a TASK
  or refused, and the artifact may exit 0 - never trust its exit code for a subcommand it does not own.
- **The repl child's source is not on disk in an artifact**: it is in Deno's embedded filesystem, readable
  only by the artifact's own Deno. So the build `--include loom/` and the harness unpacks it onto real disk
  before anything imports it (`child_snapshot.ts` `snapshotBundled`) - one file, no config, nothing to
  resolve. Unpacking costs ~60 ms once per start.

- **The SYSTEM library's PROGRAMS needed the same treatment**: `loom/system_library.ts` mirrors the whole
  `loom/` tree onto real disk, because the library's programs import ACROSS it (`file-viewer/render.ts` ->
  `../../markdown/parse.js`). WHERE that copy goes is decided by where the binary IS: an installed one keeps it
  at `<prefix>/share/loom/<version>/` - the address `Deno.execPath()` names, written at INSTALL time by
  `install.sh` through `loom --install-system-library` - so a run READS it and writes nothing, which is what
  makes a read-only (or absent) HOME harmless. A machine where the prefix cannot be written falls back to
  `~/.loom/state/system/<version>/`, then to the run's temp dir. The mirror's unit is `loom/`, not
  `loom/library`, and the copy is content-digested, so a rebuilt binary never reads a stale one.
  `tools/package.ts` `RUNTIME_FILES` is the list, `tests/system_programs_test.ts` walks every `*_mcp.ts`'s
  VALUE graph (`deno info --json`'s `code` vs `type` edge) against it, and `deno task package` RUNS every
  shipped `*_mcp.ts` from the path that door's own `--doctor` names.
- **A CLI scripted turn can never end with a RUNNING viewer**: `worker/bridge.ts` answers `/app/register`
  with 409 `NO_APP_LAYER`, and `viewer_mcp.ts` `Deno.exit(2)`s on a failed registration. The CLI turn's
  success condition is "the server LOADED"; `Connection closed` there is not a regression.

## The trace account, and the two shapes it can name

`segments.ts` is the one place the rules live; `deno task traces:segments` prints the account;
`tests/segments_test.ts` is what goes red.

- **A file is a segment by the agent-folder grammar, not by its name or size**: `root`/`agents/<name>`/
  `compact/<k>`/`worker/<name>` … then `trace/<file>`. Measured: 48,812 trace-named files under the sessions
  root, of which **587 are the real tree** and 48,225 are test scratch under `<run>/tmp/`. A filter keyed on
  the filename ships 239 MB of scratch and counts the wrong population.
- **Walking the tree by folder NAME stops dead** - an agent's children are `<kind>/<name>` PAIRS. That walk
  reported 5 of 23 segments for a real run and looked plausible.
- **The ledger's byte range is `[start, end)`, not `[0, size)`**, plus the sha256 of exactly those bytes:
  that is what lets an account of a LIVE run stay valid as it grows (5 segments had grown on one audit and
  `--verify` still reported 587/587).
- **24% of the stored bytes are a byte-for-byte repeat of another segment** (a compaction fork's transcript
  begins with its parent's archive), so "delete removes the object" is true of the object and not of the
  content. Pair them by longest common prefix - the fork at `compact/<k>` is NOT numbered against
  `compacted-<n>.jsonl`.
- **The upload**: `trace_sink.ts` `AccountTraceSink` + `traceSinkFor(workdir)`, wired in
  `worker/rollout.ts` `#traceSink()` and handed to the root, every sub-agent and every fork. Consent first
  (no record = OFF, an unparseable record = OFF, and the function never throws); the credential is
  `<workdir>/.loom/account.json`, read with ITS `origin`, owner = `account` else `deviceId`.
- **A run can reach a real compaction and upload nothing**: `Rollout`'s default run root is
  `opts.logDir ?? <workdir>/.loom/logs`, so an e2e test's archive has no `run.json` above it and is
  `not-a-segment`. A test that wants the whole chain copies the three moves
  (`tests/trace_sink_test.ts`), and when mutating `rollout.ts` remember there are **three**
  `traceSink: this.#traceSink(),` lines - a first-match replacement hits the fork, and a fork never compacts,
  so the test stays green and proves nothing.

## `search` - the contract, and what its numbers mean

`loom/search.ts` `makeSearch(now, cwd)` - **the directory is an ARGUMENT, not a read of the process global**,
and it is a THUNK because `js_repl.ts` builds the verb once at module load while a caller may `Deno.chdir`
afterwards. No test file calls `Deno.chdir` any more.

- `search(query?, { in?, files?, depth?, limit?, context?, budgetMs? })`. `in` is PATHS ONLY - `"library"` is
  an alias for `loom.libraries`, not a corpus name - and it has no default, so "search everything" can never
  silently rank library entries against transcript lines. `DEFAULTS` = hits 200, listFiles 50, entries 5,
  budgetMs 10_000.
- **The scoring was measured, not assumed** (240 trials, `docs/tracking/findings/search-verb-measurement.md`
  in the sibling repo): on Haiku a ranked verb moved hit 39/60 -> 49/60 and cost -33%; on Opus it changed
  nothing but ~10% of tokens. The engine is pure JS by measurement: rg is 1.6-1.8x faster on a 437k-file
  tree and equally over any interactive budget, so leaving it out also removes a grants check before a
  subprocess.
- **A string query is a LITERAL** and `grepHint()` says so when it matches nothing (`|`, `.*`, `\d` in a
  string are the measured failure). Pass a `/RegExp/`, or pass the words as an ARRAY for the ranked
  multi-token query.
- **The walk and the match are STREAMED** - files are matched as the walk lists them, so a search that
  hits its time budget returns what it found so far and says `searching N of M files … (the walk was not
  finished)`. Measuring the prototype, which listed first and matched after, is what found this: on a
  whole 437k-file tree the 10 s budget ran out DURING THE WALK and the answer was `after 0 files`.

## The library loader, and the three names that make a file an entry

- `loom/entry_files.ts` is the ONE list: `ENTRY_FILES = ["SKILL.md", "MEMORY.md", "AGENT.md"]`. `AGENT.md`
  sits BESIDE the code it is about (`loomd/AGENT.md`); the other two sit in a folder of their own under a
  library root. A file that is an entry to `search` is one to the listing and to the doctor.
- **`listEntries(dir)` reads ONE level** (`library.ts:198`): a folder IS a skill exactly when it holds a
  `SKILL.md`. An entry nested inside a folder of its own is invisible in every prompt and readable only by
  somebody who already knew its path - entry folders go directly in the root.
- **Two roots and no third**: the SYSTEM ROOT (read-only) and the USER ROOT (`--library`, default
  `~/.loom/library`, the PERSONAL ROOT). The prompt line naming the system root - "THE SYSTEM LIBRARY: loom's own tree; its
  text is above and the entries below come from here. Read-only." - is **pinned by `tests/library_test.ts`**;
  reverting it to "THE SHIPPED LIBRARY" fails. `shipped` is still the right word for the BUNDLE, the tar.gz,
  `shippedPin` and history. **THE VOCABULARY, decided here so it is not re-litigated**: the SYSTEM ROOT
  is the library root `loom/library/` is read from, and the SYSTEM LIBRARY is the tree it holds (the
  prompt's own line, which `tests/library_test.ts` pins). The USER ROOT is the writable root `--library`
  names OR defaults to, and the PERSONAL ROOT is that root when it is the default (`~/.loom/library`, read
  in every workdir) - calling a NAMED `--library` path "the personal root" would be a false claim about
  reach (`library.ts`'s `named`). "Tree" is kept for the directory's files, where "root" would be wrong.
- **Whoever spawns a repl must GRANT the roots** (`readAlso` in `worker/rollout.ts`); the loader itself
  names them and stops - no index, no front-matter parsing here.
- **`loom/front_matter.ts` is the ONE reader** (`@std/yaml`, `schema: "core"` - the default schema turns
  `as_of: 2026-10-09` into a `Date` and the doctor's check wants a string). A `:` or a `#` in a front
  matter VALUE is not plain YAML: the first makes `parse` reject the whole block (15 of 158 entry files on
  this machine, which fall back to a line-wise read) and the second silently truncates an unquoted
  description. Fourteen readers became one; do not add a fifteenth.
- What a root answers is one level deep, so a filed area is invisible to `tools/library_inventory.ts`'s area
  table - its count for an area is a RESIDUE count. The folder's own count wins (measured for `loomd/`).

## The repl and its verb surface

- **`verbspecs.ts` `signature()` builds help's first line from `positional`** - each name positional (with
  `?` unless required), then `{ … }` holding every schema property NOT named there. The OPTIONS BAG is never
  listed: `positional: ["id", "opts"]` prints `show(id, opts?, { dir? })`, a bare token nobody can pass. A
  verb whose real function is `(id, patch)` with no `positional` prints a line that hands the whole patch to
  `id` - and the caller sees it one turn later. The test that catches it CALLS what the printed line says
  (`tests/task_board_test.ts`, "the signature help PRINTS for a verb is one you can call").
- **The PROMPT prints `help(verb)`, byte for byte** (`renderSpec`, `repl/verbspecs.ts`, rendered by
  `verbs.ts` `verbHelps`; the prompt used to carry a hand-written summary instead — t20261021-002200-79a8).
  So a fact stated in a spec reaches BOTH surfaces, and there is no `note` field any more: a `note` was a
  second wording for facts the signature could not carry, which the help now does. A test pinning such a
  fact asserts on `buildSystem(...)` and is, by construction, asserting on `help(verb)` too — assert the
  SENTENCE, not its punctuation, since the two only drift if someone re-adds a second formatter.
- **`edit(path, old, new)` takes two STRINGS.** A multi-line argument is BUILT (`lines.join('\n')`); an ARRAY
  as `old` coerces to a string for the `split` and then splices `old.length` = ONE character, WRITES the
  file and reports the range - silent corruption. `oneString()` (`repl/js/fileverbs.ts:385`) is the wall, and
  `help` is the side that is true: the prompt's "an ARRAY of lines joined" is about building a payload, not
  about this argument.
- **A throw in the middle of a repl body means the VALUE never left, not that nothing was WRITTEN.** The
  sentence the prompt gives (`worker/system_prompt.ts`) is about the return value; a second write in the
  same body can have landed before the error. So read the file - or `grep -c` a marker and assert the COUNT
  is 0 - before re-running a write: a guard written from memory (`s.includes('the other direction')`)
  misses the spelling that is actually in the file, and the passage goes in twice. Take anchors from the
  file, never by hand.
- **`loadTools`'s report is CAPPED** (`START_REPORT_MAX` 4000, `START_REPORT_TAIL` 700 held back): one
  verbose export pushes another off the tail, and which one cannot be read off the source. Count before
  adding prose to a spec, and let the module's `SKILL.md` name `help(tools.<ns>.<export>)` for the rest.
- **`deno doc` derives NOTHING for a module loaded from OUTSIDE the repo tree** - the same bytes render a
  derived `readBoard` at 179 chars instead of 2317, which CHANGES which exports get dropped. A measurement of
  derived help on a scratch copy is a measurement of a different surface.
- `repl.ts #spawn` runs the child as a SEPARATE `deno` process against the SNAPSHOT of its module graph,
  never the file on disk, with the copied config - so a grant, an env var or a config change reaches a NEW
  repl only, and a long-lived worker keeps serving the modules it loaded at start.

## The doctor

`loom --doctor` is the only door (the `loom-doctor` artifact and `loom/doctor_main.ts` are GONE, and
`--check-runtime` is RETIRED and asserted absent from the whole help page by `tests/runtime_check_test.ts`).

- It prints FIVE ROWS - RUNTIME, ORPHANED, PARKED, UNKNOWN, LIVE - and a sixth (LIBRARY) only when the user
  library cannot be written. `--json`, `--kill`, `--library` and `--days` are all gone; `sweep()` stays
  because `sweepDeadRuns` uses it, and that sweep is called at startup.
- `.loom/doctor/report.json` is written on EVERY run - the writer mkdirs the folder itself, so a machine with
  no `deno` still gets a report (with `runtime.ok:false`). `RUNTIME` is one real repl exec, and the EVIDENCE
  (`.loom/doctor/repl-ran.txt`, written by the CHILD) is what `tools/package.ts` stats, so the artifact
  cannot grade itself.
- **THE EXIT CODE IS THE RUNTIME ROW'S ALONE** - 1 when the repl cannot run here, 0 otherwise, leaks
  included. That is what lets a release build run it on a build machine that has leaks.
- `loom/main.ts` imports `doctor.ts` TWICE - `doctorCommand` for the flag (dispatched before `parseFlags`,
  like `--version`) and dynamically at startup for `sweepDeadRuns`. Do not "tidy" the second import.

## Providers: the cache, the attachments, the keys

- **Cache placement and TTLs are measured** (`providers/cache_points.ts`, applied by `bedrock.ts` and
  `anthropic.ts`): points on the last message, on the message before the newest assistant turn, and one fixed
  point every 8 messages; the SYSTEM prompt's point and the stride point carry `ttl: "1h"`, the tail and the
  previous request's tail 5m, so the only 1-hour write ever BILLED is the system prompt's, once per agent.
  Only two lifetimes exist (5 min, 1 hour - probed: `10m`/`2h`/`24h` are refused). `acceptsTtl` gates the
  field: any other model's request stays byte-identical, and a test pins that. The bill this came from:
  $2,530 of prompt, of which $386 was root TTL expiry and $296 was the newest point lagging the tail.
- **A `document` block is Bedrock/Anthropic-native.** md/txt are sent as TEXT for every provider
  (`repl/sendable.ts` `PLAIN_TEXT_FORMATS` + `blockKind` is the one home for that rule), and a document
  joining an OpenAI-compatible request is STATED in the message text, not sent. `quarantine.ts` repairs a
  block already in a history - a backstop, never a licence.
- **A sub-agent's provider is `name:MODEL`, never the config name alone** - the bare name is refused with
  `bad provider: <name> — no model after '<name>:'`, because `factory.ts` `registryEntry` reads the
  PROCESS-WIDE registry that `--provider` fills from `~/.loom/config.json`. A run's own `handoff.log` line
  `on <name>:<model>@<url>` is how you see which provider it actually got. Pass it EXPLICITLY: what a child
  inherits is the PARENT's provider, which may not be the one you meant.
- **A provider refusal that names no field is unlocatable** unless the adapter parses the part TYPES out of
  the sentence: `openai.ts` `openAIRejection` gained `unlistedPart` for SiliconFlow's "Only text and
  image_url are supported", which otherwise poisons a conversation unrecoverably (the block re-sends on
  every later request).
- **Keys: `loom/providers/keyvars.ts` `PROVIDER_KEY_VARS` is the one list**, and
  `tests/provider_keys_test.ts` scans `loom/providers/*.ts` for `export const \w*KEY_VAR\w* = "…"` and
  requires every hit to be in it - an unlisted key is one a repl child inherits. The scrub of `LOOM_*` from
  every child an agent runs lives in `repl/proc.ts`; it does NOT break `LOOM_PROD`, because loomd resolves
  that in its own process and hands it on as a session option.
- `--prod` / `--no-prod` were DELETED (2026-10-02). `resolveProd(env, standalone)`: `"1"` -> true,
  present-but-not-`"1"` -> false, absent + compiled -> true, absent + source -> `undefined` (not false, which
  keeps the default prompt byte-identical). `docs/runner.md` still documents the flag.
- **A message a person sees has a shape** (Xiaohu's rule): name the ACCEPTED form in one line, two or three
  real examples, STOP - no "used to be", no re-education, and a retired spelling only as the sentence's
  SUBJECT. `notATypeMessage`/`unknownNameMessage`/`noProviderMessage` live in `providers/config.ts`, the
  value refusals in `flags.ts`, `USAGE` in `main.ts`. Tests pin SUBSTRINGS of these, and `serve.ts`'s USAGE
  and `main.ts`'s USAGE are TEMPLATE LITERALS: a backtick in help PROSE ends the string and `deno check`
  then reports errors at the tail, a long way from the line you edited.

## Compaction

- The header is ONE template literal in `loom/compact.ts` `summaryMessage(text, archivePath)`:
  `[loom] Nothing was lost: the full text is in <archive> — read any of it with code …` then
  `Summary of what happened:`. **About ten assertions pin it** (`tests/compact_test.ts`,
  `rollout_e2e_agent_test.ts`, `run_layout_test.ts`, `loomd_notices_test.ts`), and the stable marker tests
  look for is `Summary of what happened:` - keep it.
- **The pointer must stay an ABSOLUTE path to `…/run-<n>/root/trace/compacted-<n>.jsonl`**: `prune_runs.ts`
  rule 3 finds the run to keep by regexing exactly that out of the message, and the archive chain (each
  archive's first line names the one before it) needs it too.
- The wrapper is described to the model in `worker/compactor.md` as well, so a rewording is two files.

## What an edit here can turn red without being wrong at run time

Several of this repo's tests assert on the TEXT or the MODULE GRAPH of a source file. Run the file, not the
suite, after a change of this kind:

- `tests/docs_cited_paths_test.ts` - code under `loom/` must cite a tracking doc as `tracking:<slug>`, never
  as a path (markdown cites it by path).
- `tests/env_isolation_test.ts` - a source scan over all of `tests/` for `Deno.env.set|delete("HOME"…)`.
  Take the home as a PARAMETER (`loom/home.ts` `HomeArg`) or spawn a child (`tests/spawned.ts` `childEnv`).
- `tests/provider_keys_test.ts` - the key-variable scan above.
- `tests/main_test.ts` - the MODULE GRAPH of `loom/main.ts`: nothing `main.ts` imports STATICALLY may reach a
  provider SDK (`import type` is free; a static value import is not).
- `tests/front_matter_read_test.ts` - the four readers on the SAME bytes, asserted against literals.
- `deno task disk` sits in front of `deno task test` (`tools/disk_gate.ts`, `LOOM_TEST_MIN_FREE_MB` default
  4096, judged by the worst of the paths checked) - a full disk otherwise fails 154 tests at once with one
  reason. `Deno.statfs` does not exist in Deno 2.9.7 and `timeout(1)` is not on macOS by default.

- **The verb surface a change reaches is only proved by a FRESH process.** A running loomd serves its
  agents with the modules IT loaded at start, so a session started through a daemon that was already up -
  including a sub-agent you spawn from your own repl - is measuring the code from before the edit. Where
  the surface is on disk: `<run>/prompt/system-*.md` and `<run>/prompt/tools-*.json`, which are NOT under
  `root/`, and the calls themselves are `tool_calls[].function` in `<run>/root/trace/trace.jsonl`.
- **`mcp.ts` has two adjacent stages with two different sentences**: the handshake (spawn + `initialize`)
  fails as `mcp server … did not respond within <n>ms` (loom's own), the `tools/list` step fails as the
  SDK's `MCP error -32001: Request timed out`. One 600 ms seam over both made the same fixture red in two
  different places under load and looked like a load flake.
- **'No socket was opened' needs a PAIR of tests.** `Deno.test`'s `permissions` REPLACES the permission
  set - `-A` does not save a `net: false` test unless read/write/env/sys/run are named - and `fetch` to a
  blocked port fails by Deno's PORT POLICY before any permission check, so a green `--deny-net` run built
  on it proves nothing. `Deno.connect` is the one that differs (`NotCapable` denied, `ConnectionRefused`
  allowed), and the second test - the same path with the condition REMOVED - is what makes the first mean
  anything.
- **A surviving mutant may never have applied.** `src.replace(a, b)` returns the source UNCHANGED when
  `a` is not there, so the all-green run then reads as evidence about the TEST; three such mutants on
  `prune_runs.ts` were no-ops. Assert `src.includes(a)` before writing the mutant, and `deno check` it - a
  mutant that does not compile is not evidence either.
- **The AWS lane is live**: `tests/fixtures/fake_rejecting_providers.ts` installs `AWS_WALL` =
  `http://127.0.0.1:1` as the suite's default bedrock endpoint. A module-level window lock is one per FILE
  under `--parallel`, and a spawned child COPIES its parent's env, so a Bedrock request really can leave
  for real AWS signed with the machine's own key. Give a provider its target as an ARGUMENT (`AwsTarget`).
- **A fork already HAS the library, read AND write** (`worker/rollout.ts`'s init); the containment check
  bounds its `workdir` and its `loomDir` (`<workdir>/.loom`, NOT `~/.loom`), so `--add-dir` is the wrong
  answer to a grant a fork already has.
- **`markdown/parse.js` is a deliberate SUBSET of CommonMark**, and `npm:commonmark@0.31.2` in the local
  cache is a real oracle - run it in a FRESH process (a module already imported is cached for the
  process's life) and `git checkout deno.lock` afterwards, because resolving it edits the lock.
- **A comment that cites a path which no longer resolves teaches a reader nothing** - name the COMMIT
  instead (`worker/worker.ts:214` is the idiom in this tree). Sweeping it on 2026-10-19 found 80 distinct
  absent paths across 1,755 cited sites, and most had MOVED into the sibling repo `loom-hq` - which is why
  a citation should say which tree it means (`loom-hq/apps/loom-relay/build.ts`).
  - **An assertion about an ORDER must be an EVENT, not a window.** `shutdown.ts` `PhaseOpts.announce`
    prints one line the moment a phase OPENS (`PHASE_FLOOR_MS` 50 decides whether a live phase is named at
    all), and the test then asserts a SEQUENCE: the boundary line, the record as it stood when that line was
    printed, and a probe timer armed by the line itself. The same file went from 3-of-8 red unloaded and
    20-of-20 red under four busy loops to 35/35 green at the same ~2 s a run. Look for the SECOND timing
    dependency in the same block - a final-line regex pinned an exact phase list and silently required a
    second phase to stay under the floor.
    **An agent's repl is ONE process with one environment** and `deno test --parallel` gives each test FILE its
    own isolate but not its own env, cwd, pid or filesystem - see `tests/AGENT.md` for that half and for the
    waiting rules. Two files that save and restore an env var in a `finally` are not synchronised.

## The person's half: `shown/`, an app's environment, and the viewer vs the board

- **`![alt](path)` in a reply is a SNAPSHOT into `shown/`** beside the conversation file (`loom/shown.ts`
  `snapshotReply`, wired at `session.ts` `shownFor`), and the reply text is never rewritten. **NO SPACE
  after `(`** - `markdown/parse.js` is stricter than CommonMark there, and the failure is SILENT (no node,
  nothing logged, and the page draws the source). Out of scope, not an image BY ITS BYTES, over 10 MiB, or
  over 16 images in one reply are each refused with a line in `shown.log`. `attach(path)` is the AGENT's
  channel, not this one.
- **An app's environment is assembled in ONE place** - `session.ts` `#mountServer`: `TMPDIR`
  (`<runDir>/tmp`) always, `LOOM_APP_DATA_DIR` only when the mount declared `data`,
  `LOOM_BRIDGE_URL`/`LOOM_BRIDGE_TOKEN` only for an owned mount, and `...s.env` LAST so an app that sets
  its own still wins. `LOOM_APP_STATE_DIR` is GONE - per-run state is temp by definition and `TMPDIR`
  already says where temp is. **Anything the harness must set before the child exists can only be
  declared at the MOUNT** (a registration arrives long after the process was spawned with the environment
  it reads), and the mount name IS the app name: `app_mcp.ts` may spell its own `--app`, and nothing checks
  the two agree.
- **A server-rendered field in an app page is ONE path**: the frame carries the raw text AND the rendering,
  the page injects in ONE place, and the renderer is the SHARED one (`loom/library/file-viewer/render.ts`
  over `loom/markdown/parse.js`) - never a copy. Its HTML is safe to inject because every text node is
  escaped and a link is drawn WITHOUT an `href`. A fake DOM with no `innerHTML` setter makes such a test
  PASS while the page draws nothing.
- **The viewer is for a FILE; the board is where a CARD lives**, and picking the wrong one is the mistake
  the library entry exists for. The viewer reads the file ONCE at `show` and does NOT watch the filesystem,
  so a file edited after a `show` needs another `show`. A tab label is capped at `MAX_APP_TITLE` = **64**
  (`loomd/apps.ts`) and loomd REFUSES rather than cuts; an app exists only while its MCP server runs, so a
  loomd restart takes the tab strip with it. The board's `DEFAULT_DIR` is **`./tasks`**
  (`loom/library/task-board/tasks.ts:75`), not `./board`, and any `--board` is relative to the CHILD's cwd.

## The two nets that reclaim a process a run spawned

- **The tree walk at the kill site** covers everything that gets to RUN an instruction: `Proc.kill()`
  (`repl/proc.ts`, from `Repl.close()`) collects `descendants(child.pid)` BEFORE its SIGKILL, and
  `ShellWorker.dispose()` does the same for a shell worker. A `repl_stop`, an evicted child and a clean
  quit are all covered there.
- **The spawn record** covers everything that runs NO code: a SIGKILL, a crash, a `kill -9` on the
  harness. `spawns.ts` `recordSpawn(pid, {workdir, marker})` appends to `~/.loom/state/spawns/<owner>.pids`,
  and the next loom start's `doctor.ts` `sweepDeadRuns` kills a finding whose owner is gone AND whose own
  command line still contains the marker. Neither net replaces the other.
- **The writer is the REPL CHILD**, so that directory is in its `--allow-write` list (only when `allowSh`
  is on), and `recordSpawn` swallows every error - a missing grant is invisible.
- **The marker must be a SUBSTRING of what `ps` shows.** For `sh -c <cmd>` that is a run of the command
  with NO newline, so `spawnMarker` (`repl/js_repl.ts:1005` - it lives there, NOT in `spawns.ts`) takes the
  first non-empty line, trimmed, at most 80 chars. An EMPTY marker matches every process and must never be
  recorded.
- Stale records are pruned by the WRITER on every spawn, and `pruneSpawnFile` does the same on the sweep's
  side. `loom/doctor.ts:199` re-exports the whole spawns surface, and the only production writer is
  `tests/spawned.ts` - the startup sweep is the half that earns its keep, so do not move the writer out of
  production without deciding whether loom's startup should sweep up after the test suite at all.

## Refuted, and where each one went

Each of these is a library entry whose fact is no longer what it says. THE RULE CHANGED ON 2026-10-20 (card
`t20261020-035954-7bd3`): an entry whose SUBJECT is gone is RETIRED - MOVED to `~/.loom/library/_removed/`
with a `REMOVED <date>` tombstone in its `description` - while an entry that is merely stale PROSE is
CORRECTED here. The entries below are all still in circulation; none of them has lost its subject.

- **`repl-write-and-the-payload-census` - RETIRED 2026-10-20.** Its subject was WHETHER loom should grow a
  write verb, and that question is closed twice over: `repl_write` became `file_write` on 2026-10-19 and
  `file_write` was deleted the same day (card `t20261019-151158-4da5`), with the payload moved into
  `repl_run`'s `literal` argument. Every still-true piece has a home that is not this entry: the census itself
  is `tools/repl_payload_census.ts` (`deno task census:repl-payloads`), whose own header carries the history
  and the counting rules, and the criterion and the numbers are in the shipped
  `loom/library/writing-payloads-in-repl-code/SKILL.md`. An entry explaining a verb that does not exist sends
  the next agent looking for it.
- **`loom-session-handover`** still names `deno task fast`. Corrected, not retired: its subject - what a
  session hands over - is live, and only the gate's NAME outlived its subject.

- **`loom-session-handover`** (2026-10-01) still says to iterate with `deno task fast`. **There is no `fast`
  task** - `deno.json` has `check`, `disk`, `test`, `test:changed`, `pages:build` and the rest, and
  `tests/test_changed_test.ts` now FAILS on any doc that still tells a reader to run it (`deno task fast` was
  deleted 2026-10-19 in 9814a04). Its branches, its `docs/` queue and its transcript paths are all gone with
  the single-commit republish of 2026-10-10.
- **`loom-run-scratch-is-taken-at-stop-and-start`** closes by saying `loom/tmpdir.ts`'s module header still
  puts a run's scratch under the OS temp root. **It was corrected on 2026-10-11** and now says in its own
  words that a session stopped using it on 2026-10-01. (The two doors and the budgets in that entry are
  right and are in this file.)
- **`modes-in-loom`** (a 2026-09-25 audit, still in `loom/library/`) has two live residues that are
  gone: (1) it says the agent-facing description of `startWorker.mcp` in `repl/js_repl.ts` still claims a
  fallback to SSE - grep finds no such sentence, and `mcp.ts:51` says the SSE transport "is not spoken"; (2)
  its mode 13 is `SessionOptions.traceDir`, and **no option named `traceDir` is declared anywhere under
  `loom/` today** - the only `traceDir*` is `traceDirOf` in `layout.ts`.
- **`writing-math-in-loom`** names `loomd/web_markdown_js.ts` as where math is typeset. **That file is
  GONE** (the 2026-10-15 split). The delimiters are still in `loom/markdown/parse.js` (`mathSpans`,
  `mathClose`), and the typesetting is now `client/markdown.js` + `client/katex.js`, with the library bytes
  vendored in `loomd/vendor/` and built by `loomd/web_katex_js.ts` into a SEPARATE hashed asset that the
  document loads BEFORE the page script. A library that fails to arrive degrades to the source text.
- **`loom-trace-store`** is filed in this area because its body names `loom/trace_sink.ts`, but its SUBJECT is
  `loom-hq`'s `apps/loom-account/src/traces.ts` - the object store behind the account service, in the other
  repo. Read it there; the loom half of that fact is the `trace_sink.ts` bullet above. (The inventory's
  `home` is the directory of an entry's FIRST path token, which is how this one landed here.)
- **`simplification-opportunities`** is a WORK LIST, not a record, and most of its ranked rows have landed
  since: both hand-rolled `json()` helpers are gone from `loom/`, `SweepOpts.markedMinAgeMs` /
  `unmarkedMinAgeMs` are gone, `Worker.#released` is gone (its removal is recorded in a comment where it
  was), `SessionOptions.traceDir` is gone, and `--max-inline-bytes` is gone from the CLI - while
  `worker/agent.ts:180` still hard-codes "about 8 KB survives as a head+tail preview" and
  `tests/main_test.ts:317` records the deletion beside it. Its `ChatMessage = Record<string, any>` note was
  partly answered by `loom/content.ts` `contentText`, the ONE flattener.
