// THE BOARD THE PAGE RULES FOLD AGAINST, AS A FIXTURE — not a repository's own records.
//
// `rules.ts` reads `--board` off THIS process's argv at module load: a rule is handed no flag by
// app_mcp, so the server's argv is the only place a board's location lives (the same private convention
// `board_mcp.ts` uses). What `event()` reads therefore cannot be argued about by a test — it is whatever
// the process was pointed at, and `board_page_test.ts` used to lean on that: the default is `board/` under
// the CWD, and the records of THIS REPO'S OWN `board/` stood in for a fixture.
//
// THAT STOPPED WORKING ON 2026-10-10, when the board moved to its own repository (it lives with the
// docs): the default now reads a directory that is not here. A test for "does the frame carry what the
// app remembers" should not depend on WHOSE board it is, let alone on a second repository — so the
// fixture is ours, built HERE, before `rules.ts` is evaluated: one throwaway board with one record on it,
// put on the process's argv.
//
// THE ORDER IS THE WHOLE TRICK, AND SO IS WHERE THE FIRST `await` SITS. An import is hoisted, so a push
// written in the test file's own body would land after `rules.ts` has read argv; the imports of a module
// are evaluated in the order they are LISTED, so `board_page_test.ts` imports THIS module first and its
// side effect lands before `rules.ts` loads. (board_mcp.ts needs the same ordering and gets it with a
// dynamic import, because its push has to sit in the module that also loads the server.)
//
// AN AWAITED PUSH IS TOO LATE. A module body runs up to its first `await` before its SIBLINGS are
// evaluated; a module still awaiting resumes AFTER them — so the push would sit behind `rules.ts`'s read
// of argv. Measured here on 2026-10-10, and it failed the way that is hardest to read: the rules fell to
// their default `board/`, which is not there, and the frame came back EMPTY and errorless. So the
// directory is made SYNCHRONOUSLY and put on argv at once; only the RECORD is written asynchronously,
// which is safe because the rules read the board's PATH at load and the DIRECTORY much later, at the
// first event, by which time the record is there.
//
// THE RECORD IS BUILT BY `create()`, the writer this repo ships: a checked-in record would be a second
// copy of the format, free to rot the first time the format moves. THE DIRECTORY IS REGISTERED, not left:
// a fixture built at module scope has no `finally` to be removed in, so it is made through `scratchDirSync`
// and dies with the `removeScratchAtEnd()` at the end of whichever test file imported this one — the
// registry belongs to the ISOLATE, which is exactly why a module-scope dir can be removed at all.
import { create } from "../../loom/library/task-board/tasks.ts";
import { scratchDirSync } from "./scratch.ts";

/** The board the rules in this process read: ours, with one record on it. SYNCHRONOUS — see above. */
export const BOARD = scratchDirSync("board-page-fixture-");

// THE SIDE EFFECT ALL OF THE ABOVE IS FOR: `rules.ts` reads `--board` off this argv at ITS module load,
// and takes the FIRST one it finds — so an explicit `--board` on the command line still wins, exactly as
// app_mcp.ts's own `flag()` documents.
Deno.args.push("--board", BOARD);

/** The one card on it — the record a frame has to carry, and the id a selection has to name. */
export const CARD = await create({
  dir: BOARD,
  title: "A card the rules fold against",
  why: "the page rules read a board, and a test must not read a repository's records to have one",
  acceptance: ["the frame carries this record, and the id the app remembers"],
});
