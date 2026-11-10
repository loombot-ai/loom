/**
 * THE HEARTBEAT IS GONE FROM BOTH ENDS, AND THIS IS THE PROOF THAT IS NOT A COMMENT (card t20261028-041748-2963).
 *
 * Xiaohu, 2026-10-28: 'suppressing messages is the service worker's job, not a heartbeat's. Delete every heartbeat,
 * front and back. Only the session that is on the open page is suppressed. If that cannot be done, I would rather not
 * suppress the current session's messages at all.' The deletion is the change, and a deletion is the one kind of
 * change a behaviour test cannot see: nothing fails when a timer comes back, because a timer that reports to a
 * machine which reads nothing is silent by construction. So this file READS THE SOURCES and fails on the names.
 *
 * WHAT IT IS NOT: a grep for 'setInterval'. The page legitimately repeats work (the panel's own poll), and a scan
 * that forbade a timer would either be wrong or be weakened until it proved nothing. What is forbidden are the
 * NAMES THE HEARTBEAT WAS MADE OF, on both sides, and what is required is the ONE mechanism that replaced it.
 */
import { assert, assertEquals } from "@std/assert";
import * as states from "../loombot/state.ts";

const read = (path: string) => Deno.readTextFile(new URL("../" + path, import.meta.url));

/**
 * THE CODE WITHOUT ITS COMMENTS, because a deletion deserves a tombstone and a tombstone names what it buried. The
 * rule this file enforces is about what RUNS: `loombot/state.ts` may say `QUIET_TTL_MS` in a sentence explaining why
 * it is gone, and must not have it in a line that executes.
 *
 * A block comment is one from its opener to its closer, and a line comment runs to the end of its
 * line. A URL in a string would be read as a comment by this rule, and that is harmless here: what is checked
 * for below is that the CODE contains the names, and a name inside a string literal is not one of these.
 */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/([^:])\/\/.*$/gm, "$1");
}

/** Everything a page or a daemon runs, and nothing a test or a doc says about it: the scan is about CODE. */
const PAGE_SOURCES = [
  "client/conversation.js",
  "client/panel.js",
  "client/platform.js",
  "client/platform.relay.js",
];
const DAEMON_SOURCES = [
  "loombot/state.ts",
  "loombot/routes.ts",
  "loombot/serve.ts",
];

Deno.test("the quiet rule and its heartbeat are gone from the machine", async () => {
  // THE THREE NAMES IT WAS MADE OF. `QUIET_TTL_MS` is the export a caller could still import; `visibleUntil` is the
  // per-socket timestamp map; `watched` is the observation field and the function that filled it. Any one of them
  // back is a heartbeat back, because the only thing that can fill them is a page reporting on a timer.
  for (const path of DAEMON_SOURCES) {
    const source = code(await read(path));
    for (const gone of ["QUIET_TTL_MS", "visibleUntil", "watched"]) {
      assert(
        !source.includes(gone),
        path + " still carries " + gone + ": the machine must not read a page's visibility at all",
      );
    }
  }
  // AND NOT THROUGH THE MODULE EITHER: a name a caller can import is a name that can come back.
  assert(!("QUIET_TTL_MS" in states), "state.ts still exports a quiet TTL");
  assertEquals(
    Object.keys(states).filter((name) => /quiet|watch/i.test(name)),
    [],
    "state.ts exports something about watching",
  );
});

Deno.test("no page reports its visibility on a timer, over any channel", async () => {
  for (const path of PAGE_SOURCES) {
    const source = code(await read(path));
    for (const gone of ["NOTIFY_BEAT_MS", "visibleBeat", "reportVisibility", 'type: "visible"']) {
      assert(
        !source.includes(gone),
        path + " still carries " + gone + ": the visibility heartbeat must be deleted, not paused",
      );
    }
    // AND NOT BY ANOTHER NAME: a page may not report visibility to the machine at all any more. The frame type it
    // used is a socket message, so the one thing to be sure about is that no socket send carries a `visible` field.
    assert(
      !/\bvisible\s*:/.test(source.replace(/visibilityState/g, "")),
      path + " sends a visibility field somewhere: the machine takes no report",
    );
  }
});
Deno.test("the page tells nobody which session it shows, and posts to no worker", async () => {
  const page = code(await read("client/conversation.js"));
  // THE DELETION THIS TEST EXISTS FOR (2026-11-10, card t20261110-051705-1fd2): the page used to say which session
  // was on its screen so the relay's acknowledgement of one message could name it, and one acknowledgement per
  // message per visible page is one relay round trip per message - about fifty a turn - for a question that only
  // matters once per state transition. Nobody is told now, so the names cannot come back.
  for (const gone of ["reportShowing", "platform.showing", "controller.postMessage"]) {
    assert(
      !page.includes(gone),
      "client/conversation.js still carries " + gone +
        ": no reader wants the session on screen, and no worker reads a report",
    );
  }
  // AND THE TRANSPORT THAT TOOK IT IS AS GONE AS THE CALL: `showing` set the session an acknowledgement named, and
  // `acknowledgeShown` sent one. Both are deleted with the frame they spoke.
  const relay = code(await read("client/platform.relay.js"));
  for (const gone of ["acknowledgeShown", "shownSession", 'peer: "shown"']) {
    assert(
      !relay.includes(gone),
      "client/platform.relay.js still carries " + gone +
        ": the acknowledgement is deleted, not paused",
    );
  }
  // AND NO WORKER GREW A LISTENER FOR A REPORT EITHER: the relay's worker is asserted where it is written
  // (`relay/peer/sw_source.ts` is a string) and the account's is another repository's.
  const worker = await read("relay/peer/sw_source.ts");
  for (const gone of ["showingThis", '"showing"', "data.loom"]) {
    assert(
      !worker.includes(gone),
      "relay/peer/sw_source.ts still carries " + gone +
        ": a worker that suppresses again is a worker reading a report nobody sends",
    );
  }
});
