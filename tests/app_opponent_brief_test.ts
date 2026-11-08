// THE OPPONENT'S BRIEF — `loom/library/building-a-loom-app/example-ttt/OPPONENT.md` — against what the
// mechanism actually does (card t20261024-055432-1aeb).
//
// The brief is the artifact that was lying: it told the player that an illegal square "comes back as an
// `illegal` action with the reason and the UNCHANGED position: read it and answer again". The agent's move
// went out through `workers.<app>.send`, so the refusal was a frame written while NO request was being
// answered — loombot turned it into "this app changed" and delivered it to nobody, and the tool result said
// only that the action had been sent. A player following that brief waits for a frame that never comes.
//
// The move is now the app's own TOOL, and an illegal move is THE TOOL'S ERROR — a return value of the call
// the agent made. These assertions are about what the brief says that means, because the brief is the
// sub-agent's whole picture of the mechanism: if it drifts, the child pays for the drift in turn boundaries
// and the parent pays for the child.
import { assert, assertStringIncludes } from "@std/assert";
import { fromFileUrl } from "@std/path";

const BRIEF = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/example-ttt/OPPONENT.md", import.meta.url),
);

Deno.test("the brief plays the app's own tool, and names the one thing it takes", async () => {
  const text = await Deno.readTextFile(BRIEF);
  assertStringIncludes(
    text,
    "workers.board.move({ square:",
    "the tool, spelled as the agent will call it",
  );
  assertStringIncludes(text, 'square: "B2"', "with a square, so the shape is unambiguous");
  assert(
    !text.includes(".send("),
    "the generic send is not the player's door — it answers nothing about legality",
  );
});

Deno.test("the brief says an illegal move is the tool's error, answered in the same call", async () => {
  const text = await Deno.readTextFile(BRIEF);
  assertStringIncludes(text, "ILLEGAL MOVE IS THE TOOL'S ERROR");
  assertStringIncludes(text, "MCP error");
  assertStringIncludes(
    text,
    "IN THE SAME TURN",
    "the correction is the same turn's work, not a new one",
  );
  assertStringIncludes(
    text,
    "nothing else is coming",
    "the error is a return value: no frame, no notification, no changed board",
  );
  // THE OLD LIE, verbatim — if any of it is back, the player is waiting on a frame again.
  assert(!text.includes("illegal` action"), "the `illegal` action does not exist any more");
  assert(!text.includes("read it and answer again"), "that sentence promised a frame; it is gone");
});

Deno.test("the brief parks the sub-agent instead of handing off, and bounds the retry", async () => {
  const text = await Deno.readTextFile(BRIEF);
  assertStringIncludes(
    text,
    "call `wait()`",
    "a move accepted is followed by a wait, not a turn end",
  );
  assertStringIncludes(text, "Two errors in a row", "and the parent hears about a misread board");
  assertStringIncludes(
    text,
    "the game is over",
    "an error that ends the game is not a retry, and the brief must say so",
  );
});
