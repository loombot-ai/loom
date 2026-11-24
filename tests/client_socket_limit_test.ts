/**
 * A DEVICE SERVES THREE CLIENT SOCKETS, AND THE TWO THINGS THE PAGE IS TOLD ABOUT IT (2026-10-31, card
 * t20261031-233723-823b; the count is three since 2026-11-08, card t20261108-223136-1d7c).
 *
 * THE OWNER'S MODEL, in his words: "我们不应该限制lease的数量，而是DO和每个DO可以连的socket的数量... 每个DO两个
 * active sockets。把revoke lease没有意义。改成disconnect。也就是我们可以disconnect一个tab。如果socket数量满了，
 * 新的tab会连不上，会报错，提示跳回account页面。"
 *
 * WHAT SURVIVED THAT DECISION WHEN THE NUMBER MOVED TO THREE is its shape and not its count: a tab past the
 * ceiling is REFUSED IN WORDS a person can act on rather than a working tab being silently evicted, and the
 * socket past the line is the one nobody is watching (a tab somebody forgot) rather than a fourth conversation.
 *
 * THE TWO CLOSES ARE DIFFERENT FACTS AND THE PAGE MUST NOT TREAT THEM ALIKE, which is what this file pins:
 *
 *   THE FOURTH TAB (4006 `TOO_MANY_SOCKETS_CLOSE`) is a fact about THIS TAB while the machine is fine. It goes
 *   through the ABSENT WINDOW (`leavingFor` -> `no-room`), which asks again on a slow cadence - so the page comes
 *   back by itself when a socket is closed on the account page - and it earns the relay's sentence plus the
 *   account page as one press. It is deliberately NOT `closeStep`'s "say", because a sentence that stops the
 *   page is a tab that could never come back.
 *
 *   A TAB THE ACCOUNT DISCONNECTED (4007 `DISCONNECTED_CLOSE`) is somebody's PRESS. It IS `closeStep`'s "say": the
 *   relay's own sentence, and the one press that dials again - and it is NOT in the window, because a page that
 *   redialled on a cadence would undo the press it was just told about.
 *
 * THE MODULE IS IMPORTED DYNAMICALLY, after the names a build replaces are put on `globalThis`, for the reason
 * `tests/client_redirect_test.ts` states: a static import is hoisted above them and the page reads them as it
 * loads.
 */
import { assert, assertEquals } from "@std/assert";
import {
  CLOSE_CODES,
  DISCONNECTED_CLOSE,
  MAX_CLIENT_SOCKETS_PER_DEVICE,
  TOO_MANY_SOCKETS_CLOSE,
} from "../relay/protocol.ts";

/** A link status, as `relay/peer.ts` hands it up: the log's `why` and the far end's own close. */
type Status = {
  phase: string;
  why: string | null;
  closeCode?: number;
  closeReason?: string;
};

/** A door the page may draw: an address and the words on it. */
type Door = { href: string; label: string };

type Plan = {
  say: {
    ok: boolean;
    why: string;
    repair: Door | null;
    retry?: { label: string; press: () => void } | null;
  };
};

interface Platform {
  leavingFor(status: Status | null): string | null;
  absentSentence(status: Status | null): string;
  absentAct(
    status: Status | null,
    where: { device: string; accountOrigin: string; failed?: boolean },
  ): Plan;
  closeStep(status: Status | null): string;
  closeAct(status: Status | null): Plan;
  relayWords(status: Status | null): string | null;
}

async function platform(fresh = ""): Promise<Platform> {
  const g = globalThis as unknown as Record<string, unknown>;
  // THE DOCUMENT'S OWN LINE: set before the import, read as the module loads.
  g.LOOM_ACCOUNT_ORIGIN = "https://loombot.test";
  g.LOOM_CAPS_DEVICES = false;
  const spec = "../client/platform.relay.js" + (fresh === "" ? "" : "?page=" + fresh);
  return await import(spec) as unknown as Platform;
}

const WHERE = { device: "a".repeat(32), accountOrigin: "https://loombot.test" };

Deno.test("limit: ONE number, its name says client sockets, and the refusal's sentence reads it", () => {
  assertEquals(MAX_CLIENT_SOCKETS_PER_DEVICE, 3);
  assertEquals(TOO_MANY_SOCKETS_CLOSE.code, 4006);
  // THE NUMBER IN THE SENTENCE IS THE CONSTANT AND NOT A SECOND SPELLING OF THREE: change the one and the words
  // a person reads change with it - the equality below is the proof, because a hard-coded count in the reason
  // would stop matching the string built here from the constant.
  assertEquals(
    TOO_MANY_SOCKETS_CLOSE.reason,
    "this machine already has " + MAX_CLIENT_SOCKETS_PER_DEVICE +
      " client sockets open; close one on your account page",
  );
  // AND THE SENTENCE NAMES THE DOOR, because the thing to do about it is on the account page.
  assert(
    TOO_MANY_SOCKETS_CLOSE.reason.includes("account page"),
    "the refusal must offer the account page: " + TOO_MANY_SOCKETS_CLOSE.reason,
  );
  assertEquals(DISCONNECTED_CLOSE.code, 4007);
  // TWO CLOSES, TWO NUMBERS, and neither reuses a code the relay already answers with.
  assert(
    new Set([
      4002,
      4003,
      4004,
      TOO_MANY_SOCKETS_CLOSE.code,
      DISCONNECTED_CLOSE.code,
    ]).size === 5,
    "the relay's own close codes must stay distinct",
  );
});

Deno.test("client: a fourth tab is refused in the relay's words, on the window that asks again", async () => {
  const page = await platform();
  const status: Status = {
    phase: "stopped",
    why: TOO_MANY_SOCKETS_CLOSE.reason,
    closeCode: TOO_MANY_SOCKETS_CLOSE.code,
    closeReason: TOO_MANY_SOCKETS_CLOSE.reason,
  };
  // THE WINDOW OWNS IT, and that is the whole of "not terminal": `absentStep` asks again on its slow cadence, so
  // a tab closed on the account page brings this one back without a reload.
  assertEquals(page.leavingFor(status), "no-room");
  // AND IT IS NOT THE CLOSE PATH, which says a sentence and STOPS.
  assertEquals(page.closeStep(status), "nothing");
  // THE RELAY'S OWN SENTENCE, WORD FOR WORD - and no reason word on it (owner, 2026-11-24): the code is the
  // account page's branch, and a token a customer cannot act on does not go on the line they read.
  assertEquals(
    page.absentSentence(status),
    TOO_MANY_SOCKETS_CLOSE.reason,
  );
  // THE BROWSER THIS TEST NEEDS: the origin the door is derived from, and nothing else on this path.
  (globalThis as unknown as Record<string, unknown>).location = {
    origin: "https://relay.test",
    replace: () => true,
    search: "",
  };
  const plan = page.absentAct(status, WHERE);
  assertEquals(plan.say.why, TOO_MANY_SOCKETS_CLOSE.reason);
  // AND THE DOOR IS THE RELAY'S FRONT PAGE (2026-11-12), where a person's servers are listed. The relay's own
  // sentence above says "close one of them on the account page", and that page stopped listing machines in 0.3.7 -
  // so the press is the door, and the reason word stays on the SENTENCE because the list reads no query.
  assertEquals(plan.say.repair?.href, "https://relay.test/");
});

Deno.test("client: a tab the account disconnected says so, and offers the press that dials again", async () => {
  const page = await platform();
  const status: Status = {
    phase: "stopped",
    why: DISCONNECTED_CLOSE.reason,
    closeCode: DISCONNECTED_CLOSE.code,
    closeReason: DISCONNECTED_CLOSE.reason,
  };
  // NOT THE WINDOW: a page that put this fact in `leavingFor` would redial on its own and undo the press it was
  // just told about, which is the difference between DISCONNECT and a machine that is merely away.
  assertEquals(page.leavingFor(status), null);
  assertEquals(page.closeStep(status), "say");
  const plan = page.closeAct(status);
  assertEquals(plan.say.why, DISCONNECTED_CLOSE.reason);
  // NOT A DOOR BACK TO THE ACCOUNT PAGE: the person was just there, and pressing DISCONNECT is what closed this
  // tab. What this tab owes is the one press that opens it again.
  assertEquals(plan.say.repair, null);
  assertEquals(plan.say.retry?.label, "retry");
  assertEquals(typeof plan.say.retry?.press, "function");
});
Deno.test("client: no close the protocol can send stops this page for good - except the one a person pressed", async () => {
  const page = await platform();
  // THE LIST IS `relay/protocol.ts` `CLOSE_CODES`, READ RATHER THAN WRITTEN HERE, and that is the whole point: a
  // close added there is a close this test reads, and one deleted there cannot be quietly kept alive by a stale
  // copy in a test. `SESSION_ENDED` - {1008, "the device ended this session"} - was the entry whose sentence was
  // TERMINAL, and it had one producer: a `drop` frame from the machine, sent when loombot's own session map was
  // full (card t20261103-162746-54c1). Frame, constant and page branch are deleted together, because a page that
  // stops on a FAULT can never come back by itself - which is what the owner saw on a third tab.
  for (const close of CLOSE_CODES) {
    const status: Status = {
      phase: "waiting",
      why: "socket closed: code=" + close.code,
      closeCode: close.code,
      closeReason: close.reason,
    };
    assertEquals(
      page.closeStep(status),
      close.terminal ? "say" : "nothing",
      "close " + close.code + " (" + close.reason + ")",
    );
  }
  // AND EXACTLY ONE ENTRY IS TERMINAL, because a second one is a second way for a page to stop for good. It is
  // the account page's own press and nothing else: no fault, no limit, no machine's decision.
  assertEquals(CLOSE_CODES.filter((close) => close.terminal).map((close) => close.code), [
    DISCONNECTED_CLOSE.code,
  ]);
  // THE DELETED SENTENCE IS IN NO ENTRY, which is a different assertion from the loop above: the table can be
  // honest about a terminal flag and still carry the words, and the words are what a person reads.
  assert(
    !CLOSE_CODES.some((close) => /ended this session/i.test(close.reason)),
    "the deleted terminal sentence is back in the protocol's table: " + JSON.stringify(CLOSE_CODES),
  );
  // AND 1008 - the code that sentence was sent with, still producible today for a socket that spoke too fast -
  // is nobody's sentence any more: not said, and not even quotable. It is a fact about a flood, which is what
  // the page's own list said it was all along.
  const tooFast: Status = {
    phase: "waiting",
    why: "socket closed: code=1008",
    closeCode: 1008,
    closeReason: "this connection sent more than 30 messages in one second",
  };
  assertEquals(
    page.closeStep(tooFast),
    "nothing",
    "a flood is being put in front of a person as a press",
  );
  assertEquals(
    page.relayWords(tooFast),
    null,
    "a 1008's words are being quoted as the relay's answer",
  );
});
