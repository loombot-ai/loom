/**
 * A COMMENT THAT DESCRIBES A DELETED MECHANISM IS WORSE THAN NO COMMENT, and this file has now been through two
 * deletions of that kind: the stored `visible` bit (card t20261101-172149-c04c), and - on 2026-11-04 - the GRACE and
 * the notify intent frame (card t20261104-060017-0253). Prose is not checked by any compiler, so the only thing that
 * can stop a claim about a deleted design coming back is a test that reads the words.
 *
 * WHAT IT IS NOT: a spelling checker. Each phrase below was true once and is not true now, and each one names the
 * mechanism that replaced it so the next writer knows where to look.
 */
import { assert } from "@std/assert";

const read = (path: string) => Deno.readTextFile(new URL("../" + path, import.meta.url));

/** The files a session's STATE passes through on THIS machine: the decision, the tick, and the frame it goes out on. */
const STATE_PATH = [
  "loombot/state.ts",
  "loombot/routes.ts",
  "relay/dial_out.ts",
];

Deno.test("nothing on the state path claims the relay reads a visibility bit", async () => {
  // WHAT IT SAID, AND WHAT IS TRUE: `loombot/routes.ts` described the relay's question as "is a browser socket
  // attached, and does it say it is visible" - the frame the page sent and the object stored, both deleted. The
  // relay asks nothing at all now (2026-11-10, card t20261110-051705-1fd2): a state frame carrying `notify` is
  // delivered, and the SERVICE WORKER on the panel's origin decides whether a banner appears. A sentence naming
  // the deleted claim teaches the next reader that a stored flag is still there to reason about, which is how it
  // comes back.
  for (const path of STATE_PATH) {
    const source = await read(path);
    for (
      const gone of ["say it is visible", "saying it is visible", "six and a half seconds ago"]
    ) {
      assert(
        !source.includes(gone),
        path + ' still says "' + gone +
          '": the stored visibility claim and the 6.5s window are both deleted, ' +
          "and the relay now delivers every frame the machine put `notify` on",
      );
    }
  }
});

Deno.test("there is no grace and no intent frame: the state frame IS the transition", async () => {
  // THE SECOND DELETION ON THIS PATH, guarded the same way. `GRACE_MS` existed because the machine had to guess
  // whether a state would HOLD before announcing it; a frame that says "this session is now X, since T" needs no
  // guess, and a state that heals produces the next frame. So the constant is gone, the one-second sentence that
  // used to be pinned to it is gone, and the intent frame the edge used to forward is the state frame now.
  for (
    const path of [...STATE_PATH, "relay/protocol.ts", "client/panel.js", "client/conversation.js"]
  ) {
    const source = await read(path);
    for (const gone of ["GRACE_MS", "encodeNotifyFrame", "decodeNotifyFrame", "isNotifyFrame"]) {
      assert(
        !source.includes(gone),
        path + " still spells " + gone +
          ": the grace and the notify intent frame are deleted, and the state control frame replaced both",
      );
    }
  }
});
