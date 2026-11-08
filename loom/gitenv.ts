/**
 * THE ENVIRONMENT A GIT COMMAND MUST RUN WITH when a DIRECTORY decides which repository it touches.
 *
 * MEASURED, 2026-10-15, git 2.52.0. git EXPORTS `GIT_DIR` into the hooks it runs, and `deno task check` is
 * run by `tools/hooks/pre-push`. In a LINKED WORKTREE (`git worktree add ...`, which is how all of loom's own
 * work is done) that export is `GIT_DIR=<abs>/.git/worktrees/<name>`; a commit made in the main worktree
 * exports `GIT_INDEX_FILE=.git/index` instead. Every child of the gate inherits it, and **`-C <dir>` does
 * NOT beat `GIT_DIR`**: the variable wins, so the directory argument is silently ignored.
 *
 * WHAT THAT DID, in the two tests that build git fixtures with `git -C <tmpdir> init/add/commit`
 * (`tests/doctor_library_test.ts`, `tools/agent-ab/agent_ab_test.ts`): under a push they acted on the
 * WORKTREE and not on the fixture. `git add -A` REPLACED the worktree's index with the fixture's file list —
 * so the whole real tree read as untracked, plus `M loom/library/README.md` and `D loom/verbs.ts` — and
 * `git commit` put the fixture's own commits (`first`, `change a`, `drop gone`, `more`, `refs`, `x`) on its
 * branch. The gate then read the wrong history, and `stale entries: a cited file changed after as_of is
 * reported with its commit` (`tests/doctor_library_test.ts:94`) went red: the one failing case a full run
 * showed, about one run in four.
 *
 * THE RULE. A git command whose target is decided by a directory — a `cwd`, or `-C` — is spawned with
 * `clearEnv: true` and `env: gitEnv({...})`. `gitEnv()` is the inherited environment MINUS the variables
 * that relocate the repository, the index or the object store, leaving the directory as the only thing that
 * can decide; `extra` is the caller's own additions and wins over what was inherited.
 */

/**
 * The inherited variables that decide WHICH repository, index or object store a git command uses. Each one
 * overrides `-C`/`cwd`, which is what makes inheriting one into a fixture so dangerous: the command looks
 * like it names its target and does not.
 */
export const GIT_REPO_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_SHALLOW_FILE",
  "GIT_NAMESPACE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
];

/** The environment to spawn git with: the inherited one without `GIT_REPO_ENV`, plus `extra`. */
export function gitEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { ...Deno.env.toObject() };
  for (const k of GIT_REPO_ENV) delete env[k];
  return { ...env, ...extra };
}
