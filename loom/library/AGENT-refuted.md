# loom/library/AGENT.md: refuted, and where each one went

Part of the `library (loom/library/AGENT.md)` entry: [AGENT.md](AGENT.md) says what to do and which file holds what. Moved here verbatim from it.

## Refuted, and where each one went

Each of these is a library entry whose fact is no longer what it says. THE RULE CHANGED ON 2026-10-20: an entry whose SUBJECT is gone is now RETIRED - MOVED to `~/.loom/library/_removed/`
with a `REMOVED <date>` tombstone in its `description` that names where each still-true piece lives - and an
entry that is merely stale PROSE is CORRECTED here rather than there. It is a MOVE and not a delete because
`~/.loom/library` is not a git repo, so a delete there is unrecoverable; and the tombstone is safe to rely on
only because no reader reads `_removed/` any more ([AGENT-readers.md](AGENT-readers.md)).

- **`landing-freeze-root-refs` - RETIRED 2026-10-20.** The one entry in this list whose whole SUBJECT is gone
  rather than merely mis-cited: it is about `landing/build.ts`, deleted from this repo on 2026-10-17. NOTHING
  GENERAL WENT WITH IT - the shape underneath (a root-absolute audit is fail-closed, and it needs a SECOND set
  for the refs the ORIGIN answers rather than this script writes) is the paragraph below, and the dated
  evidence is under `_removed/`.

- **`landing-freeze-root-refs`** is about `landing/build.ts`, and **that file was deleted from this repo on
  2026-10-17** (`47fad72`, "landing, dev_stack and the edge are gone from here" — `landing/build.ts` 1045 lines,
  `landing/png.ts` 307, its `PROVENANCE.json` and `README.md` with it). `git ls-files landing` is empty here,
  the repo that depends on this one has no `landing/`, and only an untracked `landing/dist/` is left in the main checkout. Its whole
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
  formatter rewrites, the structure-line trap — is right and is carried in [AGENT-readers.md](AGENT-readers.md) and [AGENT-editing.md](AGENT-editing.md).
- **`library-grep-measurement`** carries the numbers behind the root sentence (MOVED to [AGENT-readers.md](AGENT-readers.md) / [AGENT-editing.md](AGENT-editing.md)) and a decision that
  the tree has since reversed, plus four addresses for its own evidence that no longer resolve. Quoted as the
  record, never as a rig.

Filed here by a citation, and about something else: **`workdir-is-a-worktree`** (the harness's workdir and
Deno's sandbox boundary — landed here because one example `cd`s to `loom/library/task-board/tasks.ts`),
**`hand-rolled-vs-the-real-thing`** (a repo-wide audit; its one library-relevant finding, that front matter had
three drifting readers, is the front-matter section in [AGENT-readers.md](AGENT-readers.md)), **`loom-vs-claude-code`** (a benchmark of the harness's own
scaffolding, landed here because one sentence credits `software-engineering/README.md`),
**`git-add-all-in-a-checkout-shared-with-agents`** (already carried by `parallel-agents-one-repo`,
which prices `git worktree add` and names `git add -A` as the thing that sweeps a peer's work in), and
**`sea-visitor-pass`** (a live portal and its rules — task knowledge, not this tree).
