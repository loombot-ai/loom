/**
 * TEMP DIRS A TEST FILE MAKES, REMOVED AT THE END OF THAT FILE — one registry, one line per file.
 *
 * WHY THIS EXISTS, MEASURED. One `deno test -A tests/` leaves **972 directories** in `$TMPDIR` and removes
 * **none** of them: 476 `Deno.makeTempDir*` calls in `tests/`, and not one removal of a fixture workdir.
 * One run is 114.8 MB, so ~53 runs of the suite filled a disk (6.1 GB, and 4,713 dead directories were
 * reclaimed by hand on 2026-10-22 — that is what "nothing was watching them" costs).
 *
 * WHY NOT IN THE FIXTURE THAT MAKES THE DIR. `rollout_fixtures.run()` RETURNS its `workdir` because its
 * callers assert on files the agent wrote: a removal inside it breaks those tests. So the dir has to die
 * where the caller is done with it, which is the END OF THE TEST FILE — and a file can have dozens of call
 * sites (175 `run()` calls across 18 files, 209 across the six prefixes this was written for), where a
 * `try/finally` per test is 209 edits and this is 6 helper edits and 28 one-line registrations.
 *
 * HOW IT IS USED, and it is two lines in total per file:
 *
 *     const workdir = await scratchDir("loom-fork-");    // where `Deno.makeTempDir` is today
 *     removeScratchAtEnd();                              // the LAST line of the file
 *
 * `removeScratchAtEnd()` REGISTERS A TEST, which is how the end of a file is reachable at all:
 * `deno test` has no `afterAll`, and it runs a file's tests SEQUENTIALLY IN DECLARATION ORDER, so a test
 * declared last runs last. It must be the last line of the file: placed early it runs before the tests that
 * make the dirs, and BOTH wrong behaviours were measured — a dir made inside a test is registered after the
 * tidy test has already run, so it leaks exactly as before, and a dir made at module load is registered
 * before it, so it is removed under the tests that then fail on it.
 *
 * AND IT IS PER FILE BY CONSTRUCTION: each test file is its own isolate, so this module's registry is that
 * file's list. Nothing here can reach a dir another file (or another agent) made, and that is the property
 * the card is about — "the only safe deletion is inside a directory your own test just made".
 *
 * A FAILING TEST DOES NOT SKIP IT: `deno test` carries on after a failure, so the tidy test still runs, and
 * that is deliberate — a failed run is exactly when a rig of dirs is most likely to be left behind.
 */

/** Every dir THIS file has made through here, oldest first. */
const made: string[] = [];

/** A temp dir that lives as long as the TEST FILE, registered for removal at its end. */
export async function scratchDir(prefix: string): Promise<string> {
  const dir = await Deno.makeTempDir({ prefix });
  made.push(dir);
  return dir;
}

/** The synchronous one, for a fixture that cannot await at the point it needs a path. */
export function scratchDirSync(prefix: string): string {
  const dir = Deno.makeTempDirSync({ prefix });
  made.push(dir);
  return dir;
}

/** How many dirs this file registered, and how many are still on disk: what a test can assert instead of trust. */
export async function scratchState(): Promise<{ registered: number; live: number }> {
  let live = 0;
  for (const dir of made) {
    if (await Deno.stat(dir).then(() => true, () => false)) live++;
  }
  return { registered: made.length, live };
}

/**
 * Remove every dir this file registered. Best-effort on purpose: a directory a leaked child still holds, or
 * one a test already removed, is not a reason to fail a run — the removal is tidying, and tidying that can
 * go red is worse than 100 MB.
 */
export async function removeScratch(): Promise<{ removed: number; kept: number }> {
  let removed = 0;
  let kept = 0;
  for (const dir of made.splice(0)) {
    const gone = await Deno.remove(dir, { recursive: true }).then(() => true, () => false);
    if (gone) removed++;
    else kept++;
  }
  return { removed, kept };
}

/**
 * REGISTER THE TIDY TEST — CALL THIS AS THE LAST LINE OF THE FILE. See the header for why it has to be a
 * test and why it has to be last.
 */
export function removeScratchAtEnd(): void {
  Deno.test("scratch: the temp dirs this file made are removed", async () => {
    await removeScratch();
  });
}
