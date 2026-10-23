/**
 * `edit`: read-match-write, and a write that must never report success for work that did not happen.
 *
 * WHAT THIS FILE EXISTS FOR, measured 2026-10-19 while building the trace store — TWICE in one day, and
 * both times `edit()` reported success, with line numbers, for a change that was not in the file:
 *
 *   `readonly TRACES?: R2Bucket` vanished  ->  TS2339, a type error about a property that WAS there
 *   `...traceRoutes`             vanished  ->  17 tests PASSING 0, every one a 404 for a route plainly
 *                                              present in the source
 *
 * The trigger both times: two `edit()` calls on the SAME file inside one `Promise.all`. Both read the
 * file, each computes its replacement, and each writes the WHOLE file back — so the later write wins
 * ENTIRELY and the earlier call's change is gone, while both calls return the line numbers of an edit
 * that appears to have landed. JS is single-threaded, so two calls can interleave only at an `await`,
 * and the two awaits are the read and the write.
 *
 * WHERE IT IS. `loom/repl/js/fileverbs.ts` — NOT `js_repl.ts`, which only BINDS the verb (`g.edit = edit`,
 * js_repl.ts:516). The window is `const before = await textOf(path, "edit")` through
 * `await Deno.writeTextFile(...)`.
 *
 * HOW THE INTERLEAVING IS FORCED RATHER THAN HOPED FOR. A test that fires two edits in a `Promise.all`
 * and waits for the race is a coin toss that passes in review and fails in somebody else's run. The seam
 * the mechanism itself gives us is the async read: `Deno.readFile`/`Deno.readTextFile` are replaced with
 * functions that CAPTURE the bytes at call time and only then park for `PARK_MS`. Every caller that
 * awaits the file's contents therefore takes its snapshot before any write can have happened — a FACT,
 * not a scheduling accident, and exactly the state the bug needs. With the window closed (the fix makes
 * `edit`'s body await nothing at all) these are never called, and what is asserted is the OUTCOME this
 * card says to prefer: BOTH edits LAND. A fix built as a per-path lock passes here too, since a lock
 * serialises the calls and both still apply; a fix built as a re-read-and-refuse fails, because it
 * rejects the second call instead — a shape that is honest and that this test deliberately does not buy.
 *
 * AND IT IS SHOWN TO BE WORTH SOMETHING: putting `await` back between the read and the write turns it
 * red (see the commit message). A test that stays green with the fix removed proves nothing.
 *
 * WHAT THE FIX DOES NOT COVER, said here because a lost update is silent and the boundary is worth
 * knowing before it is deduced from one:
 *   - a SECOND PROCESS — two repls, or a repl and the harness — writing the same path. Synchronous I/O
 *     is atomic inside one turn of one thread of one process, and nowhere else.
 *   - a HUMAN in an editor, or the file viewer's own save, landing in the window.
 *   - a formatter, a build step or `git checkout` rewriting the path between this read and this write.
 *   - agent code that writes the file itself (`Deno.writeTextFile`, `sh`, a worker): no verb can see it.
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
