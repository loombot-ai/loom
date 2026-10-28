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
import * as notify from "../loomd/notify.ts";

const read = (path: string) => Deno.readTextFile(new URL("../" + path, import.meta.url));

/**
 * THE CODE WITHOUT ITS COMMENTS, because a deletion deserves a tombstone and a tombstone names what it buried. The
 * rule this file enforces is about what RUNS: `loomd/notify.ts` may say `QUIET_TTL_MS` in a sentence explaining why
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
  "loomd/notify.ts",
  "loomd/routes.ts",
  "loomd/serve.ts",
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
  assert(!("QUIET_TTL_MS" in notify), "notify.ts still exports a quiet TTL");
  assertEquals(
    Object.keys(notify).filter((name) => /quiet|watch/i.test(name)),
    [],
    "notify.ts exports something about watching",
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

Deno.test("the page's report is event-driven, and NO worker reads it any more", async () => {
  const page = code(await read("client/conversation.js"));
  // THE THREE MOMENTS THE ANSWER CAN CHANGE (the card's own list), and the function that says so.
  assert(page.includes("function reportShowing()"), "the page has no report to give");
  assert(
    page.includes('document.addEventListener("visibilitychange", reportShowing)'),
    "a tab that goes to the background must stop suppressing, and only an event tells the page",
  );
  assert(page.includes("reportShowing();"), "the page never reports on load");
  // AND IT IS NOT ON A TIMER: nothing in the page schedules it.
  assert(
    !/set(Interval|Timeout)\(\s*reportShowing/.test(page),
    "the report is on a timer, which is the heartbeat this card deleted",
  );
  // THE MESSAGE ITSELF IS TWO FIELDS, and the session may be the empty string - "showing nothing".
  assert(
    page.includes('controller.postMessage({ loom: "showing", session: session })'),
    "the page's report is not the one shape the worker reads",
  );
  // AND NOTHING IN THE WORKER READS IT ANY MORE (step A, card t20261028-164342-9c9b). The check that consumed this
  // report - a visible client that had said it was showing this session - and the map it was read out of are DELETED,
  // so a notification fires whether a page is open or not. The page keeps reporting because step B puts that one
  // suppression back and the report is its input; what must stay gone is the worker's half, and these are its names.
  const worker = await read("relay/peer/sw_source.ts"); // the SW SOURCE IS A STRING, so it is not stripped
  for (const gone of ["showingThis", "visibilityState", '"showing"', "data.loom"]) {
    assert(
      !worker.includes(gone),
      "relay/peer/sw_source.ts still carries " + gone +
        ": the worker suppresses again, which step A deleted",
    );
  }
});
