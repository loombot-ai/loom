/**
 * TEMP DIRS A TEST MAKES, NAMED FOR THE TEST FILE THAT MADE THEM.
 *
 * One `deno test -A tests/` makes about a thousand directories (one run was 114.8 MB), and a test that needs
 * the files an agent wrote cannot remove its own workdir. So nothing here removes anything: the runner
 * (`tools/run_tests.ts`) points `TMPDIR` at a directory of its own for the run, removes it when the run ends,
 * and names each test file that left dirs in it. The file's name is the first part of each dir's name, which
 * is how the runner can say whose they were; only a `*_test` file is named, and anything else is counted as
 * made by no named file.
 */

/** This test file's name without its extension: `deno test` runs each file as the main module of its isolate. */
const FILE = (Deno.mainModule.split("/").pop() ?? "unknown").replace(/\.[^.]*$/, "");

/** The prefix the runner reads a dir's file back from: `<file>-<prefix>`. */
function named(prefix: string): string {
  return FILE + "-" + prefix;
}

/** A temp dir for this test file. */
export function scratchDir(prefix: string): Promise<string> {
  return Deno.makeTempDir({ prefix: named(prefix) });
}

/** The synchronous one, for a fixture that cannot await at the point it needs a path. */
export function scratchDirSync(prefix: string): string {
  return Deno.makeTempDirSync({ prefix: named(prefix) });
}
