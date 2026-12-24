/**
 * `edit`: read-match-write, and a write that must never report success for work that did not happen.
 *
 * Two `edit()` calls on the SAME file inside one `Promise.all` must both land. If the read and the write
 * were both awaited, each call would read the file, compute its replacement and write the WHOLE file
 * back, so the later write would erase the earlier change while both returned line numbers. JS is
 * single-threaded, so two calls can interleave only at an `await`; the window would be
 * `const before = await textOf(path, "edit")` through `await Deno.writeTextFile(...)` in
 * `loom/repl/js/fileverbs.ts` (`js_repl.ts` only binds the verb).
 *
 * THE INTERLEAVING IS FORCED, not hoped for: `Deno.readFile`/`Deno.readTextFile` are replaced with
 * functions that CAPTURE the bytes at call time and only then park for `PARK_MS`, so every caller that
 * awaits the contents takes its snapshot before any write can happen. `edit`'s body awaits nothing, so
 * these are never called, and the OUTCOME is asserted: BOTH edits LAND. A per-path lock would pass too;
 * a re-read-and-refuse would fail, because it rejects the second call. Putting an `await` back between
 * the read and the write turns this red.
 *
 * NOT COVERED, because synchronous I/O is atomic only inside one turn of one thread of one process:
 *   - a SECOND PROCESS -- two repls, or a repl and the harness -- writing the same path;
 *   - a HUMAN in an editor, or the file viewer's own save, landing in the window;
 *   - a formatter, a build step or `git checkout` rewriting the path between this read and this write;
 *   - agent code that writes the file itself (`Deno.writeTextFile`, `sh`, a worker).
 * What it DOES hold: within one repl, two edits in one body both apply, or a call that did not apply is
 * not reported as one that did.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { edit } from "../loom/repl/js/fileverbs.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** How long a parked read waits, in ms. Long enough that every concurrent caller is sitting at its read
 * (bytes already in hand) before the first write can land; short enough not to be felt in the suite. */
const PARK_MS = 50;

/**
 * Run `body` with the ASYNC file reads parked, and report how many of them were parked.
 *
 * THE SNAPSHOT IS TAKEN BEFORE THE PARK, and that is the whole trick: a read that resolves late carrying
 * bytes captured early is indistinguishable, to its caller, from a read that simply took a while — and it
 * makes "both callers read the OLD file" a fact rather than a coin toss. Both async forms are patched,
 * so an implementation that changes which one it uses is still forced through the same seam.
 */
async function withParkedReads<T>(body: () => Promise<T>): Promise<{ value: T; parked: number }> {
  const readFile = Deno.readFile;
  const readTextFile = Deno.readTextFile;
  let parked = 0;
  const later = <V>(bytes: V) =>
    new Promise<V>((resolve) => setTimeout(() => resolve(bytes), PARK_MS));
  Deno.readFile = (async (...args: Parameters<typeof readFile>) => {
    const bytes = await readFile(...args);
    parked++;
    return await later(bytes);
  }) as typeof readFile;
  Deno.readTextFile = (async (...args: Parameters<typeof readTextFile>) => {
    const text = await readTextFile(...args);
    parked++;
    return await later(text);
  }) as typeof readTextFile;
  try {
    return { value: await body(), parked };
  } finally {
    Deno.readFile = readFile;
    Deno.readTextFile = readTextFile;
  }
}

Deno.test("edit: two edits to one file in one Promise.all both land, and both reports are true", async () => {
  const dir = await scratchDir("loom-edit-race-");
  const path = join(dir, "f.txt");
  await Deno.writeTextFile(path, "AAA\nBBB\nCCC\n");
  try {
    const { value: reported, parked } = await withParkedReads(() =>
      Promise.all([
        edit(path, "AAA", "AAA1"),
        edit(path, "CCC", "CCC1"),
      ])
    );
    const after = await Deno.readTextFile(path);
    assertEquals(
      after,
      "AAA1\nBBB\nCCC1\n",
      `one edit was SILENTLY LOST (${parked} read(s) were parked at the time)`,
    );
    // AND THE REPORT IS TRUE — the half that made both failures expensive. A returned line range is a
    // claim about the file, and it has to hold: the old code answered `[1]` for a line that still said
    // `AAA`. Without this, an edit that WAS lost leaves the same evidence as one that landed.
    const lines = after.split("\n");
    const claims: [number[], string][] = [[reported[0], "AAA1"], [reported[1], "CCC1"]];
    for (const [at, text] of claims) {
      const where = lines.indexOf(text) + 1;
      assert(
        at.includes(where),
        `edit reported ${JSON.stringify(at)}, but its replacement is on line ${where}`,
      );
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
