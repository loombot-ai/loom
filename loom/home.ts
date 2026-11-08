/**
 * THE USER'S HOME, or `undefined` when there is none — and there is no fallback.
 *
 * "No HOME means no ~" (Xiaohu, 2026-09-25). Four lookups used to guess, each differently: the library
 * and the spawn records took `""`, loombot's picker took `"."` (so `~` meant loombot's cwd) and its registry
 * took `"/"` (so registering `~` registered the ROOT of the machine). A guessed home is not harmless
 * here: it decides which directories an agent is told it may read and write. So each caller is handed
 * the absence and decides what it means for itself — loom runs with the personal library off and says so
 * once (`main.ts`); loombot, a per-user server, refuses to start (`loombot/serve.ts`).
 *
 * `USERPROFILE` is Windows's spelling of the same fact, not a guess. An EMPTY value is treated as unset:
 * `HOME=` names nothing, and `join("", ".loom")` would be a path relative to wherever the process is.
 */
export function homeDir(
  env: (key: string) => string | undefined = (key) => Deno.env.get(key),
): string | undefined {
  return env("HOME") || env("USERPROFILE") || undefined;
}

/**
 * A home a CALLER may hand in: a path, `null` for "there is none", or omitted for this process's
 * `homeDir()`. Every function and option that reads home takes one (the library's roots, a Rollout's
 * grants, loombot's registry and routes), so a test says which home it means instead of moving the
 * process-wide HOME — `deno test --parallel` runs every file in ONE process, and a HOME one file moved
 * was the HOME a sibling file's prompt was built from (tracking:a-test-leaks-its-temporary-home).
 * `null` rather than `undefined` for "none", because an omitted argument IS `undefined`.
 */
export type HomeArg = string | null | undefined;

/** The home a `HomeArg` names: omitted is `homeDir()`, `null` (or empty) is none. */
export function homeOf(home: HomeArg): string | undefined {
  return home === undefined ? homeDir() : home || undefined;
}
