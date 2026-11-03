/**
 * A COMMENT THAT DESCRIBES A DELETED MECHANISM IS WORSE THAN NO COMMENT, and the deletion of the stored
 * `visible` bit (card t20261101-172149-c04c) left two sentences behind in the machine's notification path that
 * named it as though it were still running. This file is the guard: prose is not checked by any compiler, so
 * the only thing that can stop a claim about a deleted design coming back is a test that reads the words.
 *
 * WHAT IT IS NOT: a spelling checker. Three phrases, each one a fact that was true on 2026-10-31 and is not
 * true now, and each one names the mechanism that replaced it so the next writer knows where to look.
 */
import { assert, assertEquals } from "@std/assert";
import { GRACE_MS } from "../loomd/notify.ts";

const read = (path: string) => Deno.readTextFile(new URL("../" + path, import.meta.url));

/** The files a notification passes through on THIS machine: the decision, the tick, and the frame it goes out on. */
const NOTIFY_PATH = [
  "loomd/notify.ts",
  "loomd/routes.ts",
  "relay/dial_out.ts",
];

Deno.test("nothing in the notify path claims the relay reads a visibility bit", async () => {
  // WHAT IT SAID, AND WHAT IS TRUE: `loomd/routes.ts` described the relay's question as "is a browser socket
  // attached, and does it say it is visible" - the frame the page sent and the object stored, both deleted the
  // same day. The relay's question is about ONE MESSAGE: did the page acknowledge the number on the tail of this
  // turn (`apps/loom-relay/notify_gate.ts`). A sentence naming the deleted claim teaches the next reader that a
  // stored flag is still there to reason about, which is how it comes back.
  for (const path of NOTIFY_PATH) {
    const source = await read(path);
    for (
      const gone of ["say it is visible", "saying it is visible", "six and a half seconds ago"]
    ) {
      assert(
        !source.includes(gone),
        path + ' still says "' + gone +
          '": the stored visibility claim and the 6.5s window are both deleted, ' +
          "and the relay's gate compares two message ids instead",
      );
    }
  }
});

Deno.test("the one number the machine's own prose may state is the constant's", () => {
  // THE SENTENCE THAT SURVIVES SAYS "a second ago" (`loomd/routes.ts` `notifyRelay`, `relay/dial_out.ts`
  // `notify`), and it is the person-visible delay between a turn ending and their phone ringing. It is not a
  // second by taste: it is `GRACE_MS`, whose only job is absorbing a 300ms follow-up. So the two are pinned
  // together here - a constant that moves without its sentence is the same class of lie as the sentence above,
  // and it is the one this test can catch mechanically.
  assertEquals(GRACE_MS, 1000, "the prose says the delay is a second");
});
