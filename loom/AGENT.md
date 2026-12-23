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

## No polling

**No polling.** React to the event where the change happens: the append, the exit, the message, the close. A
timer that re-checks state needs a comment, at the timer, saying why no event exists (an external process
that sends no notification, a protocol that is itself polling). A single timeout, a heartbeat that IS the
protocol, and a clock a person reads are not polls. A fixed sleep that stands in for an event (a page "settling")
is one.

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
- **NOTHING DELETES ANOTHER RUN ON ITS OWN, AND NOTHING ASKS WHETHER A PROCESS IS ALIVE (2026-12-18).** A
  run removes its OWN `<run>/tmp` at a clean exit (`Rollout.close`); its final files are gzipped by their
  writers (`run_gzip.ts`: archives after their compaction, every agent stream at `Worker.release`); its
  close SEALS it (`run.json` `sealedAt`, `prune_runs.ts` `sealRun`). Old runs and a killed run's scratch are
  REPORTED by `loom --doctor` (`doctor_runs.ts`) and removed only on its prompt, default no. The pid / `ps`
  start-time liveness rule is gone - do not bring one back to "help" a sweep: a sealed run is over by its
  writer's word, and an unsealed one is never a candidate.
- **The keep rules are `KEEP_NEWEST` 10, `KEEP_DAYS` 14, the root's last compaction archive, and SEALED**;
  a pruned run is a folder holding only its `root/trace/history-*.jsonl` and `quarantined-*.jsonl`, plain or
  `.gz`. loombot's DELETE of a session is the one prune loom runs itself (a person asked for it).
- **A run file may be `<name>.gz`**, and every reader opens `<name>` as either form (`run_gzip.ts`
  `readRunFile`; `read()`, `search`, the file viewer, `segments.ts`, `acp/`). A new reader of run files
  that calls `Deno.readFile` directly reads a finished run as missing - use `readRunFile`. With BOTH forms on
  disk, an append stream (`usage.jsonl`, `stdout`, `stderr`) is the `.gz` THEN the plain file, and a whole
  file is the plain one. `compressFinal` streams (never a whole file in memory), fsyncs the temp file and the
  directory before it deletes the plain file, keeps an unreadable older `.gz` as `<name>.corrupt-<stamp>.gz`,
  and stops at a budget (`COMPRESS_BUDGET_MS`), leaving the rest plain for `loom --doctor` to offer.
- **A run folder is CLAIMED, not just named** (`sessions.ts` `runDir`: a non-recursive `mkdir`, a suffix if
  taken). Two runs sharing one folder means one's release compresses the other's live trace and one's seal
  marks the other prunable.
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
checkout. An absolute path does not follow it, and it fails silently: `sh("cd ~/Workspace/loom &&
deno fmt <file>")` formats the MAIN checkout's copy and prints `Checked 1 file` exactly as success would, and
a suite run that way reports the OLD test names. The tell is a suite whose names are not the ones you just
wrote - measured 2026-10-05, three failures of that one shape in a single session, and it is why `~/loom`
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
or `REPL_WAIT_MS` (**5 s**) (`repl.ts`), but **two execs in ONE turn** promotes the slow one once the
grace is over, because the fast one's answer settles `#answered`. `tests/answered_run_exit_test.ts` is that test.

## The exit code of a SIGNALLED run is the signal's, never `main()`'s

- **A signal listener SUPPRESSES the default action**, so the only thing that ends a signalled process is
  `flushOnSignal`'s re-raise — and that can only happen AFTER `await close()` has written the transcripts.
  `main()` returns its exit code in the same breath, so `Deno.exit(await main())` WINS that race: a SIGINTed
  run reported SUCCESS (`#64`'s CI, ~298ms, `a signalled loom must not report success`). A flush made 1s long
  (`tests/hang_backstop_test.ts`, the mutant that found it) turns it red every time.
- So `main.ts`'s top level asks `signalled()` (`flush_on_signal.ts`) and, after a signal, PARKS: it never
  reaches `Deno.exit`, whatever code it got. **Deleting that check is the race coming back, not a tidy-up.**
  The flag is set the INSTANT the signal lands, not when the flush ends — an answer that arrived with the
  flush would arrive too late to stop the exit — and a child test pins that ordering.
- One `Deno.exit` is left in that block, after the check: a throw already sets a non-zero `code` (2 usage,
  1 everything else), so the only code a signal could ever have reported is the success path's 0.

## WHICH DENO RUNS A CHILD, AND WHERE THE TREE'S PROGRAMS LIVE

- **`Deno.execPath()` is the interpreter for every child that is itself a Deno program**, and it is right
  on BOTH layouts because both are `deno run`: `<checkout>/loom/main.ts` from a checkout, and the shipped
  bundle that `packaging/loom.sh` execs as `deno run <root>/loom.js` with the Deno this release was
  verified against. **One decision, in one file**: `loom/deno_cli.ts` `denoCommand()`. Nothing resolves an
  interpreter at STARTUP, and nothing looks at PATH - "no deno on this machine" is `packaging/loom.sh`'s
  sentence, said before this process exists, and it names the supported RANGE.
- **The shape that made that a decision rather than a reflex**: a `deno compile`d artifact, where
  `execPath()` is the ARTIFACT - it answers `unknown option --quiet` AND EXITS 0, so a repl child died
  with nothing written and nothing said. No compiled artifact ships any more (`docs/release.md`), and
  `tests/deno_cli_test.ts` is where the rule is stated so nobody reintroduces it. Never trust an
  interpreter's exit code for a subcommand it does not own: `child_snapshot.ts` (`deno info`) and
  `worker/docspec.ts` (`deno doc`) are the other two callers, and all three ask `denoCommand()`.
- **The repl child is copied before it is spawned**: the child is its own bundle,
  `loom/repl/js_repl.js` (`tools/package.ts` `CHILD_BUNDLE`), staged beside the harness, and
  `child_snapshot.ts` `snapshotBundled` copies that one file into the run dir - so a merge reaches only
  the NEXT process (`repl.ts` `replChild`).
- **The failure is loud and fatal, never a tool result**: a child that died BEFORE connecting throws
  `ReplUnavailableError` (`worker/agent.ts` rethrows it from `Repl.neverCameUp`) and the CLI exits 1 with
  the child's own stderr quoted. A child that came up and then exited keeps the old `repl died` tool
  result - three tests hold that difference.
- **The tree's PROGRAMS need real files on disk, and every layout has them**: `loom/library/` holds MCP
  servers an agent starts with `deno run`, and they import ACROSS the tree (`file-viewer/render.ts` ->
  `../../markdown/parse.js`), so a copy of `loom/library` alone is not a copy of what they need. A
  bundle's tarball carries all of it (`--doctor` counts 21 of 21 entries from the unpacked tree),
  `tools/package.ts` `RUNTIME_FILES` is the list, `tests/system_programs_test.ts` walks every `*_mcp.ts`'s
  VALUE graph (`deno info --json`'s `code` vs `type` edge) against it, and `deno task package` RUNS every
  shipped `*_mcp.ts` from the path that build's own `--doctor` names.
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
  `history-<n>.jsonl`.
- **The upload**: `trace_sink.ts` `AccountTraceSink` + `traceSinkFor(workdir)`, wired in
  `worker/rollout.ts` `#traceSink()` and handed to the root, every sub-agent and every fork. Consent first
  (no record = OFF, an unparseable record = OFF, and the function never throws); the credential is
  `<workdir>/.loom/account.json`, read with ITS `origin`, owner = `account` else `deviceId`.
- **CONSENT IS THE RUN'S FOLDER, not the agent's.** `Rollout` hands every agent `traceWorkdir: opts.workdir`
  and `AgentWorker.#upload` asks THAT for consent; asked of a sub-agent's own `dir` — a lane checkout, a
  worktree, `loom-hq` — the answer is `no-consent`, which is the ONE outcome `#upload` writes no line for.
  Measured 2026-11-08 (`t20261109-004755-88af`): a run with 18 sub-agents answered ONE key in the store and
  not one of the 18 logs held a `trace upload` line, while the root of the same run (whose `dir` IS the
  workdir) uploaded normally. A lane is a _working_ directory; it is not a scope for the person's consent.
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

## The library loader, and the two names that make a file an entry

- `loom/entry_files.ts` is the ONE list: `ENTRY_FILES = ["README.md", "AGENT.md"]`. `README.md` is an entry's
  OWN file — what it is and how to use it — in a folder of its own under a library root; `AGENT.md` sits
  BESIDE the code it is about (`loombot/AGENT.md`) and is the file to read before CHANGING it. A file that is
  an entry to `search` is one to the listing and to the doctor. IT WAS THREE (the two entries of the library
  plus `AGENT.md`) until 2026-11-08 (card `t20261108-193153-57a1`): one file name replaced the pair, because
  the type the pair asserted was sometimes a false one, and `description` is what a reader selects on.
- **`subEntries(dir)` is the ONE walker** (`library.ts:530`): a folder IS an entry exactly when it holds an
  entry file, and it is ONE ROW however many entry files it holds - the shape the prompt's shipped-entries
  section, `read(<folder>)` and the public library page's `In this entry` all render, from one function (card
  `t20261108-222122-10d2`). It reads ONE level: an entry nested inside a folder of its own is invisible in
  every prompt and readable only by somebody who already knew its path - entry folders go directly in the root.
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
  table - its count for an area is a RESIDUE count. The folder's own count wins (measured for `loombot/`).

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
  adding prose to a spec, and let the module's `README.md` name `help(tools.<ns>.<export>)` for the rest.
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
  library cannot be written. There is still no kill FLAG (`--json`, `--kill`, `--library` and `--days` are
  gone), and `sweep()` is now the kill of TWO callers: `sweepDeadRuns`, which loom runs at startup, and the
  question `doctorCommand` asks at the end of a report.
- **ON A TERMINAL, AND ONLY THERE, THE REPORT OFFERS TO CLEAR THE ORPHANED ROW** (2026-11-08, the owner:
  `如果检查到孤儿进程，询问要不要杀掉？回答y的话就杀`). `orphanOffer` decides it and returns null without
  a terminal, so a piped run - the release gate's own call - prints the bytes it always printed, asks
  nothing and kills nothing. Only ORPHANED is offered: PARKED has a live owner, UNKNOWN has no marker, and
  LIVE is somebody's session. `y` sweeps and prints per finding its pid, the name its argv gives, and the
  ports it held that now refuse a connection; any other answer leaves them and says so.
- **THE COMMAND BESIDE AN ORPHAN IS `kill -9` ON THE PIDS THE REPORT READ**, never `pkill <name>`: the
  owner tried that on these processes and it matched NOTHING, because they are named `script`, `node` and
  `deno`. `tests/doctor_test.ts` runs the printed line and watches the finding die.
- `.loom/doctor/report.json` is written on EVERY run - the writer mkdirs the folder itself, so a machine with
  no `deno` still gets a report (with `runtime.ok:false`). `RUNTIME` is one real repl exec, and the EVIDENCE
  (`.loom/doctor/repl-ran.txt`, written by the CHILD) is what `tools/package.ts` stats, so the artifact
  cannot grade itself.
- **THE EXIT CODE IS THE RUNTIME ROW'S ALONE** - 1 when the repl cannot run here, 0 otherwise, leaks
  included. That is what lets a release build run it on a build machine that has leaks.
- `doctor.ts` is imported TWICE on the way to a run - by `loom/main.ts` for `doctorCommand` (dispatched before
  `parseFlags`, like `--version`), and dynamically by `start_notes.ts` `sweepAtStart` for `sweepDeadRuns`, the
  start sweep the CLI and `loom acp` (`acp/backend.ts`, per session cwd) share. Do not "tidy" the second import.

## Providers: the cache, the attachments, the keys

- **What leaves for a model is MASKED in ONE place** (`../pii.ts`, `worker/agent.ts` `#loop`): every form
  of a value registered in `~/.loom/pii.json` (0600) becomes `[[masked <name>]]` in the array
  `provider.generate` is handed, and every adapter builds its own wire shape from THAT array — so a
  provider added later is covered by construction. It is a COPY: the transcript keeps the real values,
  because it is this machine's record. Do not add a second `generate` call without `piiMask`.
- **Cache placement and TTLs are measured** (`providers/cache_points.ts`, applied by `bedrock.ts` and
  `anthropic.ts`): points on the last message, on the message before the newest assistant turn, and one fixed
  point every 8 messages; the SYSTEM prompt's point and the stride point carry `ttl: "1h"`, the tail and the
  previous request's tail 5m, so the only 1-hour write ever BILLED is the system prompt's, once per agent.
  Only two lifetimes exist (5 min, 1 hour - probed: `10m`/`2h`/`24h` are refused). `acceptsTtl` gates the
  field: any other model's request stays byte-identical, and a test pins that. The bill this came from:
  $2,530 of prompt, of which $386 was root TTL expiry and $296 was the newest point lagging the tail.
- **A `document` block is Bedrock/Anthropic-native.** md/txt are sent as TEXT for every provider
  (`repl/sendable.ts` `PLAIN_TEXT_FORMATS` + `blockKind` is the one home for that rule), and a document
  joining an OpenAI-compatible request is STATED in the message text, not sent. `refused_turn.ts` repairs a
  history that already holds a bad block - a backstop, never a licence.
- **A sub-agent's provider is `name:MODEL`, never the config name alone** - the bare name is refused with
  `bad provider: <name> — no model after '<name>:'`, because `factory.ts` `registryEntry` reads the
  PROCESS-WIDE registry that `--provider` fills from `~/.loom/config.json`. A run's own `handoff.log` line
  `on <name>:<model>@<url>` is how you see which provider it actually got. Pass it EXPLICITLY: what a child
  inherits is the PARENT's provider, which may not be the one you meant.
- **A refused request is never LOCATED, it is rewritten.** A 400/413/422 makes the agent rewrite what the
  refused request ADDED (the last assistant turn onward) as text, send again at once, widen to the whole
  history once if that did not help, and then fail with the provider's words (`worker/agent.ts` `#repair`,
  `refused_turn.ts`); "too long" compacts instead, at most `MAX_COMPACTIONS` in a row, counted APART from
  the two rewrites so a compaction never uses one up (`isTooLong` must know every provider's length
  sentence: a missed one is rewritten for nothing and fails). Reading a block index out of the provider's sentence was
  what failed: Converse's `messages.N.member.content.M` is 1-based, its `messages.N.content.M` 0-based, and
  the WebArena runs looped 5,347 times on the difference. Do not add a per-shape locator back.
- **Keys: `loom/providers/keyvars.ts` `PROVIDER_KEY_VARS` is the one list**, and
  `tests/provider_keys_test.ts` scans `loom/providers/*.ts` for `export const \w*KEY_VAR\w* = "…"` and
  requires every hit to be in it - an unlisted key is one a repl child inherits. The scrub of `LOOM_*` from
  every child an agent runs lives in `repl/proc.ts`; it does NOT break `LOOM_PROD`, because loombot resolves
  that in its own process and hands it on as a session option.
- `--prod` / `--no-prod` were DELETED (2026-10-02). `resolveProd(env, bundled = BUNDLED)`: `"1"` -> true,
  present-but-not-`"1"` -> false, absent -> `BUNDLED` (true in an installed bundle, `undefined` in a
  checkout). What it decides is the RELEASE's dev control and `/apis/close` (`loombot/serve.ts`), and
  NOTHING about the prompt: the "do not disclose how you are built" section was deleted 2026-10-29, so
  a checkout and a bundle build the same system prompt (pinned in `tests/rollout_surface_test.ts`). An
  artifact default keyed on
  `Deno.build.standalone` was deleted because no artifact of that shape ships — and restored on the shape
  that does, because the silence it left was read as "checkout": a published 0.3.2 with no `LOOM_PROD`
  served the DEV page, TERMINATE LOOMBOT and all (card t20261029-013212-1c76). `docs/runner.md` still
  documents the flag.
- **A message a person sees has a shape** (Xiaohu's rule): name the ACCEPTED form in one line, two or three
  real examples, STOP - no "used to be", no re-education, and a retired spelling only as the sentence's
  SUBJECT. `notATypeMessage`/`unknownNameMessage`/`noProviderMessage` live in `providers/config.ts`, the
  value refusals in `flags.ts`, `USAGE` in `main.ts`. Tests pin SUBSTRINGS of these, and `serve.ts`'s USAGE
  and `main.ts`'s USAGE are TEMPLATE LITERALS: a backtick in help PROSE ends the string and `deno check`
  then reports errors at the tail, a long way from the line you edited.

## Compaction

- The first message after a compaction is ONE template literal in `loom/compact.ts`
  `summaryMessage(text, archivePath)`, and its ORDER is part of it (Xiaohu, 2026-11-08, card
  t20261108-011917-9397): `[loom] Summary of what happened:` + the summary, and the pointer
  (`The full text is in <archive> — read any of it with code if you need a detail this summary omits
  (read() opens it by this name once it is kept gzipped, as .gz beside it).`)
  as the LAST line. The summary first because a reader reads what happened and only then wants the
  originals; the pointer last because that is the moment they may want it. There is NO `Nothing was
  lost:` - it reassured about a loss nobody feared. `tests/compact_test.ts` pins both halves (the order
  AND the absence), and the stable marker other tests look for is `Summary of what happened:` - keep it.
- **The pointer must stay an ABSOLUTE path to `…/run-<n>/root/trace/history-<n>.jsonl`**: `prune_runs.ts`
  rule 3 finds the run to keep by regexing exactly that out of the message (it accepts the pre-2026-11-08
  `compacted-<n>.jsonl` too), and the archive chain (each archive's message points at it) needs it too.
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

- **The verb surface a change reaches is only proved by a FRESH process.** A running loombot serves its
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
  `LOOM_BRIDGE_URL`/`LOOM_BRIDGE_TOKEN` always (every mount is owned), and `...s.env` LAST so an app that
  sets its own still wins. `LOOM_APP_STATE_DIR` is GONE - per-run state is temp by definition and `TMPDIR`
  already says where temp is. **Anything the harness must set before the child exists can only be
  declared at the MOUNT** (a registration arrives long after the process was spawned with the environment
  it reads), and the mount name IS the app name: `app_mcp.ts` may spell its own `--app`, and nothing checks
  the two agree.
- **Every MCP server has ONE owner agent, and it is charged one slot** (2026-12-19). `#mountServer` refuses a
  mount with no agent. An ACP client's `mcpServers` are the ROOT's own because the root STARTS them: the
  opening (`acp/backend.ts` `#opening`, `worker/agent.ts` `#opening`) is one harness turn before the first
  message whose `repl_run` calls run `startWorker.mcp` for every one AT ONCE, then answer each one's load report — counted against the root's
  budget, stoppable and restartable by it, and a refusal (the budget included) is that call's own error, never
  a failed session. Their `env`/`headers` reach `#mountServer` from `clientServers`, never through the code.
  A sub-agent does not see them; a child that needs one starts its own. A server's push or exit notice to a
  root that has no task and no user message yet stays in its queue until the first message: such a root's
  first `read` is `read(true)` (`firstReadAwaitsUser`, set by `Rollout.start`), so a push starts no turn of
  its own; what arrives during the opening joins the first message's turn. `UNOWNED` survives
  only for test fixtures that `bridge.mount` tools with no process. **A mount whose owner went terminal during
  the connect is closed, not registered** (the `who.terminal` check right before `#clients.set`): `closeAll`
  reads `#clients` only, so keep that check and the `set` in one synchronous step.
- **A server-rendered field in an app page is ONE path**: the frame carries the raw text AND the rendering,
  the page injects in ONE place, and the renderer is the SHARED one (`loom/library/file-viewer/render.ts`
  over `loom/markdown/parse.js`) - never a copy. Its HTML is safe to inject because every text node is
  escaped and a link is drawn WITHOUT an `href`. A fake DOM with no `innerHTML` setter makes such a test
  PASS while the page draws nothing.
- **The viewer is for a FILE; the board is where a CARD lives**, and picking the wrong one is the mistake
  the library entry exists for. The viewer reads the file ONCE at `show` and does NOT watch the filesystem,
  so a file edited after a `show` needs another `show`. A tab label is capped at `MAX_APP_TITLE` = **64**
  (`loombot/apps.ts`) and loombot REFUSES rather than cuts; an app exists only while its MCP server runs, so a
  loombot restart takes the tab strip with it. The board's `DEFAULT_DIR` is **`./tasks`**
  (`loom/library/task-board/tasks.ts:75`), not `./board`, and any `--board` is relative to the CHILD's cwd.

## The two nets that reclaim a process a run spawned

- **The process-group kill at the kill site** covers everything that gets to RUN an instruction: a repl
  (`repl/proc.ts`), a shell worker (`worker/shell.ts`) and an MCP server (`mcp_stdio.ts`) are spawned
  `detached` - the leader of a group (and session) of their own - and `Proc.kill()`, `ShellWorker.dispose()`
  and `McpConnection.close()` end that group through `OwnedGroup` (`proctree.ts`). No `ps`; a descendant
  already reparented to init is still in the group. **Never `killGroup` a child's pid from a stale handle**:
  once the leader is reaped and its group empty, the id can be reused by an unrelated group leader, so
  `OwnedGroup` sweeps the group at the leader's own exit and sends nothing to that id afterwards. A
  `repl_stop`, an evicted child and a clean quit are all covered there. **A plain `sh()` stays in its
  repl's group** and dies with it. **A BOUNDED command leads a group of its own while it runs** -
  `sh(cmd, {killAfterSec})` and an app's build (`library/building-a-loom-app/app_mcp.ts`) - and owns what it
  starts: the deadline is one `kill(-pgid)`, and whatever is left when the call ends is swept. **Such a group
  does not die with its parent's, so the parent LISTS it while it runs**: the repl appends it to ONE FILE
  (`cmdgroups.ts`) in the same synchronous step as the spawn - not a socket frame, which a repl stuck in sync
  code never sent - `Proc#watch` kills what it lists on every death of the repl, and the repl kills its own
  list when the socket closes (a SIGKILLed harness). An app build is listed by nobody: a crashed app server
  leaves it to finish. A descendant that LEAVES the group (`setsid`, a nested loom) is the next net's.
  Nothing loom spawned is walked with `ps`: the walk is the doctor's and `tools/orphans.ts`'s.

- **The spawn record** covers everything that runs NO code: a SIGKILL, a crash, a `kill -9` on the
  harness - and, since the group kill, an outside `kill -- -<loom's pgid>`, which no longer reaches the
  children. `spawns.ts` `recordSpawn(pid, {workdir, marker})` appends to `~/.loom/state/spawns/<owner>.pids`,
  and the next loom start's `doctor.ts` `sweepDeadRuns` kills a finding whose owner is gone AND whose own
  command line still contains the marker, and the group it leads (a bounded `sh()` shell's). Neither net
  replaces the other.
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
  `loom/library/writing-payloads-in-repl-code/README.md`. An entry explaining a verb that does not exist sends
  the next agent looking for it.
- **`loom-session-handover`** still names `deno task fast`. Corrected, not retired: its subject - what a
  session hands over - is live, and only the gate's NAME outlived its subject.

- **`loom-session-handover`** (2026-10-01) still says to iterate with `deno task fast`. **There is no `fast`
  task** - `deno.json` has `check`, `disk`, `test`, `test:changed`, `build` and the rest, and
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
- **`writing-math-in-loom`** names `loombot/web_markdown_js.ts` as where math is typeset. **That file is
  GONE** (the 2026-10-15 split). The delimiters are still in `loom/markdown/parse.js` (`mathSpans`,
  `mathClose`), and the typesetting is now `client/markdown.js` + `client/katex.js`, with the library bytes
  vendored in `loombot/vendor/` and built by `loombot/web_katex_js.ts` into a SEPARATE hashed asset that the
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
