# agent-ab — A/B an agent's behaviour

Does a change to loom — a sentence in the library, a note beside a verb, a code change — make agents behave
better on the tasks it is meant for? agent-ab runs the same tasks under two (or more) **arms**, every trial
isolated, and reports per-arm measures read from each trial's own trace. It is the harness behind
`loom-hq/docs/tracking/findings/library-grep-measurement.md`, `loom-hq/docs/tracking/findings/search-verb-measurement.md`, the
`sh` `\|` hint and the `read()` note (`loom-hq/docs/tracking/bugs/deferred/writing-a-payload-in-repl-code-is-a-trap.md`),
made general: **a new question is a new spec file, never an edit to the harness.**

    S=tools/agent-ab/examples/read-note/spec.json; OUT=$TMPDIR/rn      # OUT outside the repo
    deno run -A tools/agent-ab/run.ts setup     $S $OUT     # arms, global-library snapshot, before-hashes
    deno run -A tools/agent-ab/run.ts check     $S $OUT 2   # grades: entry text passes, closed book, fixtures fail
    deno run -A tools/agent-ab/run.ts batch     $S $OUT --models haiku --tasks sort,concat --n 2 --budget 0.5
    deno run -A tools/agent-ab/run.ts summarize $S $OUT     # OUT/analysis.jsonl + OUT/summary.md
    deno run -A tools/agent-ab/run.ts verify    $OUT        # real library roots unchanged, no worktree left

`batch` flags override the spec: `--models --arms --tasks` (comma lists), `--n --parallel --budget`. It is
RESUMABLE — a trial whose result.json says exit 0 is kept — so re-running after a crash only runs what is missing.
`trial SPEC OUT TASK ARM N MODEL` runs one.

## What it measures

Per trial (`analysis.jsonl`), from the trial's own `trace.jsonl`, `meta.json` and recorded system prompt:

- **pass** — library: every `grade.all` regex matches the answer (`gradeRevised` if present; `passPre` is the
  pre-registered one). code: the answer names the target file WITH a line in `ranges` and matches `grade.all`.
  file: every `grade.files` check holds on the final workdir.
- **hit** (library: a call named the target entry's folder; code: file:line named), **reached**,
  **callsToTarget**, **targetBodySeen**, **otherEntries**, **usedSearch**, **searchErrors**, **usedGrep**.
- **clobbered** (file tasks) — some file holds a `read()`-numbered line (`12: text`) no fixture held.
- **toolCalls**, **tokensIn** (input + cache write + cache read), **tokensOut**, **wallS**, **costPerTrial**,
  **cost** — cost from token counts at the prices in `analyze.ts` (a spec's `prices` adds models).
- **call:NAME** — share of trials with a call whose arguments match the spec's `callCounts[NAME]` regex.
- **prompt:NAME** — share of trials whose system prompt matches `promptMatches[NAME]`. Use it to PROVE the arm
  reached the model (the read-note run: 4/4 in the note arm, 0/4 in the other).

The summary is a table by the spec's `groupBy` (default model x arm x kind) with the spec's `measures` as columns
(default: the Phase-3 set — pass, hit, calls to target, tool calls, tokens in/out, wall, $/trial, $), a per-task
pass table, and the total.

## Isolation (unchanged from tools/libmeasure)

Every trial gets its own HOME holding a COPY of the setup-time snapshot of `~/.loom/library`, its own workdir
(fixtures for a file task; a DETACHED worktree at the pinned commit for a code task, removed after, its diff kept
as `work.diff`), its own copy of the arm's system library passed as `--library` (which IS the trial's user
library - writable, and the only one it has, so `--no-global-update` is gone and the isolation it bought
survives as a replacement),
its `ttlSec` as the client's deadline (loom has no time limit of its own), and a cleared environment: PATH, HOME, TMPDIR, DENO_DIR (the real cache) and the AWS keys. Folder
names are opaque hashes, because the HOME path is printed in the prompt. `setup` hashes the real roots
(`~/.loom/library`, the main checkout's `.loom/library`, and any `realRoots`); `verify` re-hashes them — run it
after every batch and do not edit those libraries while one runs.

## Writing a spec

A JSON file (or a `.ts` module whose default export is the same object). Relative paths resolve against its
folder. `parseSpec` reports every problem at once.

    {
      "name": "...", "description": "...",
      "pin": "<sha>",                        // code tasks' worktree commit (a task may set its own "pin")
      "tasks": [...] | "tasks.json",
      "arms": [...],
      "models": { "haiku": "us.anthropic.claude-haiku-4-5-20251001-v1:0" },   // or "scripted:/path.json"
      "n": 3, "parallel": 6, "budgetUSD": 4, "ttlSec": 900,
      "groupBy": ["model", "arm"], "measures": ["pass", "clobbered", "call:numbersFalse", "cost"],
      "callCounts": { "numbersFalse": "numbers\\s*:\\s*false" },
      "promptMatches": { "note": "for text you will write back" },
      "checkModel": "haiku", "prices": {}, "realRoots": []
    }

**Tasks** — `{id, kind, task, grade}` plus, by kind:

- `library`: `target` (entry folder), `root` `system` (the arm's library) or `global` (the snapshot);
  `grade.all` regexes over the answer (case-insensitive, dot matches newline).
- `code`: `target` (file path), `ranges` `[[a, b]]`, `anchor` (a line of the target: a call whose result
  shows it REACHED the target), `grade.all`.
- `file`: `fixtures` `{path: text}` laid into an empty workdir, and `grade.files` `{path: check}` where a check
  is any of `equals` (exact bytes), `sameLines` (lines, one trailing newline dropped — a blank line added is a
  fail), `matches` / `notMatches` (regexes), `unchanged` (still its fixture bytes), `absent`.

**Arms** — `{name, ...}` with any of:

- nothing: this checkout's loom and its `loom/library` — the control.
- `library: {from?, edits?, patch?}` — a LIBRARY-TEXT change: `edits` are `{file, find, replace}` where `find`
  must occur exactly once (else setup fails — an arm cannot silently equal the control); `patch` a unified diff.
- `tree: "<rev>"` — a loom TREE: `git archive <rev>` of this repo into `OUT/arms/NAME/tree`, then `patch` and
  `edits` on it; the library defaults to that tree's.
- `command` — the loom argv that `acp` is appended to, `{tree}` substituted (default `deno run -A --config
  {tree}/deno.json {tree}/loom/main.ts`); `env` — extra environment. **A trial is one `loom acp` session** (the task
  is its one prompt; it was a task-mode run until 2026-12-20), so a `tree` arm must be a rev that has `loom acp`.
  `result.json`'s `code` is `loom/acp/client.ts` `exitCodeOf`'s (0 completed, 1 failed or timed out, 3 refused) and
  `stopReason` is the prompt's own; `answer.txt` is the reply's text.

Setup writes `OUT/arms/NAME.diff` against the first arm and lists the differing files: read it before a batch.

**Before spending on trials**: run `check` (the grade passes on the target's own text; closed book — the model
with no tools — should NOT pass; a file task's untouched fixtures must fail), and a free smoke with a
`scripted:` model (loom/providers/scripted.ts), which needs no credentials.

## Examples

- `examples/library-code/` — the 20 library + code tasks of the search-verb measurement; code tasks at the
  pinned `bda20d3` so answers do not drift. Library tasks target entries of `~/.loom/library` as it is at setup:
  if one is deleted, `check` shows the entry text failing. Arms: main vs the root sentence telling agents to search
  the library removed.
- `examples/read-note/` — the ten write-back tasks of the `read()`-note A/B, graded on final bytes; arms are the
  tree at `dadc8255` with and without the note. Measured 2026-09-29 (Haiku, sort + concat, 2 trials, $0.09):
  clobbered 0/4 with the note vs 4/4 without; sort's 0/2 with the note is the known trailing-`""` blank line.

## Cost

From past runs: Haiku 4.5 ~$0.01-0.03 per trial (file tasks ~$0.011, library/code ~$0.03); Opus ~$0.08-0.15.
120 Haiku library/code trials ~$3.5, 20 Opus ~$3, ~6 min at parallel 6. Set `budgetUSD` (or `--budget`):
batch stops LAUNCHING once finished trials cost that much (in-flight ones still finish). Pilot small first — one
model, two tasks, n=2 — and read the transcripts before a full batch. Closed book costs a few cents.

## Credentials

AWS keys come from `aws configure export-credentials` for **`AGENT_AB_AWS_PROFILE`**, default the ambient
`AWS_PROFILE` (region `AGENT_AB_AWS_REGION`, else `AWS_REGION`, else us-west-2), and are passed to each trial
in its environment — its `AWS_CONFIG_FILE` points into its empty HOME, so nothing reads `~/.aws`. **Never
print them**: not in a log, a result.json, or a report. No profile name is hard-coded — the old `bedrock`
profile's static key went invalid.

## Tests

`tools/agent-ab/agent_ab_test.ts` (spec parsing, graders incl. files, arm building from a tree, verify, analyze
on a canned trace). It is outside `tests/`, and that costs it nothing: `tools/test_changed.ts` walks the
whole root for `*_test.ts` (measured 2026-10-17: `testFiles()` includes it, and the planner selects it
whenever one of its own imports changes), so it is in the full gate AND in the fast lane. By hand:
`deno test -A tools/agent-ab/agent_ab_test.ts < /dev/null`.
