// THE PAGE THAT COMES BACK TO A PERSON'S SCREEN, AND EVERY EVENT THAT DECIDES ITS LINK
// (cards t20261026-052016-e2b7, t20261028-042133-a642, and t20261029-022715-5649).
//
// THE MECHANISM, AND WHY THE FIX IS THE CLIENT'S: iOS suspends the page, its socket dies without a close event,
// and the resumed page holds a transport that says `ready` and carries nothing - while a page that RELOADS joins
// at once, which is the proof the server path is fine. So the gate is the page's (`resumeStep`), the acts are
// the page's own (`resumeOnVisible`, `readAgain`), and the server half - a new dial replacing the twin the relay
// still holds - is ALREADY the object's law (`loom-hq/apps/loom-relay` `object.ts` `browserArrives`); the test
// that bites it is `relay_worker_test.ts` "a redial under its own tag retires the vanished twin and takes the
// place".
//
// NO CLOCK IS ASKED ANYTHING (card t20261029-022715-5649). The gate used to take the absence, measure it against
// a ten-second wall, and do NOTHING when it was shorter - and a page that never hid had no absence to measure at
// all. Both were measured red on the real page against the production relay on 2026-10-29. What the gate takes
// now is the link's state, read at the instant the browser reports the return.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL, named so a reviewer can check them one at a time:
//
//   a third input on the gate      -> "the gate asks the link two questions" (length 2), and a wall or a clock
//                                     put back is "the absence wall and the handshake clock are gone, by name".
//   a gate that always holds       -> the 11s silent-socket case never dials, and the 400ms one never does either.
//   a blind teardown               -> the pong case: a link that ANSWERS the ping is kept, untouched.
//   a 4003 that ends the page      -> "the relay says there is no machine": the sentence is said ONCE and the
//                                     window keeps asking, so a machine that comes back is found with no reload.
//   a teardown that never was      -> the page closed the old socket BEFORE the new dial went out, on the same
//                                     path, under the same tag.
//   a link it never held           -> nothing to distrust, nothing dialled.
//
// WHY THE RIG IS NOT THE DECISION-ONLY SHAPE THE OTHER CLIENT FILES USE: the card's test is a SEQUENCE -
// hide, drop the socket under the page, come back - and a sequence needs something on the far end of the
// socket. So the rig sets a fake `document` (the listener is registered on it), a fake `sessionStorage`
// (the lease lives in it), and a fake `WebSocket` global whose far half is the REAL device
// (`deviceSessions` + `RelayStreams`, the same fixture `tests/relay_peer_test.ts` drives), so every join is
// the protocol's own handshake and none of this is a fixture's idea of it. `resumeOnVisible` TAKES THE CLOCK
// as a parameter for exactly this: "gone eleven seconds" is not eleven slept seconds. AND THE JOIN IS READ
// OFF THE PAGE'S OWN `onSaid`, not off `globalThis.__peer`: the probe is one shared global and every page
// instance in this file ticks into it, so a phase read there can be another instance's word - while a
// hearer is the module state of the one instance that joined.
import { assert, assertEquals } from "@std/assert";
import { newLeaseKey, signClientLease } from "../relay/lease_issue.ts";
import { DEVICE_GONE_CLOSE, encodePeerAck, NO_DEVICE_CLOSE } from "../relay/protocol.ts";
import { browserDeviceIdOfKey } from "../relay/peer_crypto.ts";
import {
  attachDevice,
  attachDeviceLater,
  FakeDocument,
  FakeStore,
  FakeWebSocket,
  joinedPage,
  leaseKeyFor,
  onceOk,
  ORIGIN,
  until,
} from "./fixtures/relay_page_rig.ts";
import { DEVICE_KEY as RIG_DEVICE_KEY, RIG_PORT } from "./fixtures/relay_peer_fakes.ts";
import { LoomClient } from "../relay/peer/client.ts";
/** The page's own module, loaded the way a build delivers it - one FRESH instance per rig (see below). */
interface ResumePage {
  /** How long the link has to answer one ping (card a642). The probe's deadline, owned by the page. */
  LINK_PING_MS: number;
  /** How often the page asks again once it has said "there is no machine" (this card). */
  ABSENT_RETRY_MS: number;
  /** How many asks the page makes at that cadence before it stops and says it failed (this card). */
  ABSENT_GIVE_UP_ASKS: number;
  /** How many reads the absent window makes before its sentence - one. */
  ABSENT_REREADS: number;
  /** The gap before that read. */
  ABSENT_GAP_MS: number;
  /** The words a person reads once that read was answered the same way (card t20261123-212727-7052). */
  UNREACHABLE_SENTENCE: string;
  /**
   * THE GATE: TWO QUESTIONS AND NO CLOCK. `up` is a handshaken link, `dialing` is one in flight NOW - and
   * `dialing` is asked of the CLIENT (`dialingNow`), so a phase that outlived its dial cannot be remembered
   * into this call.
   */
  resumeStep(up: boolean, dialing: boolean): { act: string };
  resumeOnVisible(): { act: string };
  /** One question to the link, `then(alive)` exactly once. */
  probeLink(then: (alive: boolean) => void): void;
  /** The absent window, driven by hand here so the 4003 sequence costs no wall clock. */
  /** The window's own ledger: the count of asks, and whether the page has stopped asking (this card). */
  absentStep(
    grace: Grace,
    status: { phase: string; why: string | null } | null,
    now: number,
  ): { act: string; gap?: number; grace: Grace };
  absentGrace(): Grace;
  /** The sentence, the door, and - once the budget is spent - the one press that asks again. */
  absentAct(
    status: { phase: string; why: string | null } | null,
    where: { device: string; accountOrigin: string; failed?: boolean },
  ): { say: { ok: boolean; why: string; repair: Door | null; retry: Press | null } };
  /** A person's press, or a returning tab: the window starts over and the page dials (this card). */
  askAgain(): boolean;
  /** The word `#status` is owed - `""`, `not connected`, or `failed to connect` once the page has stopped. */
  linkSaid(): string;
  heldStatus(phase: string, why: string | null): { phase: string; why: string | null };
  startRemote(): void;
  onSaid(fn: (what: { ok: boolean }) => void): void;
  /**
   * THE LINK COMING UP, AS AN EVENT (card t20261101-013054-4075): every time a connection is joined, for the life
   * of the page, with the NUMBER of that connection. A hearer that arrives after the link is answered at once.
   */
  onLinkUp(fn: (gen: number) => void): void;
  /** The conversation's socket, over the tunnel — and the connection its exchange went down. */
  openConversationSocket(path: string): { carriedOn(): number | null; close(): void };
  /** Is that socket riding the connection that is up now. The one question the page's rebuild turns on. */
  ridingLiveLink(socket: { carriedOn(): number | null }): boolean;
  /**
   * IS THIS PAGE'S LINK DEAD, by the one predicate its own acts use (`linkIsDead`): `true` when nothing is
   * handshaken and no dial is in flight. It reads THIS instance's client, never the `__peer` probe global.
   */
  linkIsDead(gone: boolean): boolean;
  /** Put a link back, now — the repair a send's retry and the resume path both ask for. */
  relinkNow(): boolean;
}

interface Dial {
  resume?: { redialed: number; probed?: number; missed?: number };
  probe?: { asked: number; alive: boolean; at: number } | null;
}

/** A control the page draws: an address it sends a person to, or a press that acts here (`retry`). */
type Door = { href: string; label: string };

/** The press that is NOT a door: nowhere to go, and it asks the relay again (this card). */
type Press = { label: string; press: () => void };

/** The window's ledger, as `client/platform.relay.js` keeps it. */
type Grace = {
  rereads: number;
  since: number | null;
  said: boolean;
  asks?: number;
  stopped?: boolean;
};

function probe(): Dial {
  return (globalThis as unknown as { __dial?: Dial }).__dial ?? {};
}

function phase(): string {
  const held = (globalThis as unknown as { __peer?: { phase?: string } }).__peer;
  return held === undefined || held.phase === undefined ? "" : String(held.phase);
}

Deno.test("client: the resume gate asks the link two questions, and neither of them is a clock", async () => {
  // THE DOCUMENT'S OWN LINE - set before the import, exactly as every reader of this page does; the page reads
  // it as a bare global, so it must EXIST as a global.
  const caps = globalThis as unknown as Record<string, unknown>;
  caps.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  caps.LOOM_CAPS_DEVICES = false;
  const page = await import(
    "../client/platform.relay.js?page=resume-decisions"
  ) as unknown as ResumePage;
  // TWO INPUTS: is a link handshaken, and is a dial in flight NOW. There is no third, and the absence the page
  // came back from is NOT one of them (card t20261029-022715-5649 deleted the wall that measured it).
  //
  // MUTANT: a THIRD PARAMETER - an absence, a moment, a deadline - put back on this signature. A gate that can
  // be asked "how long were you away" has a clock in it again, which is the thing this card is about.
  assertEquals(page.resumeStep.length, 2, "the gate is not two questions about the link");
  // A DIAL IN FLIGHT NOW IS THE ONE HOLD, and it is asked of the client (`dialingNow`), never remembered.
  assertEquals(page.resumeStep(false, true), { act: "hold" });
  // NOTHING HELD AND NOTHING DIALLING IS A DEAD LINK (`linkDead`), and the page dials.
  assertEquals(page.resumeStep(false, false), { act: "redial" });
  // A LINK THAT CLAIMS `ready` IS ASKED, because a page may not trust a socket it cannot see through: one
  // ping, and `LINK_PING_MS` of patience (card a642, and the relay's own runtime is what answers it).
  assertEquals(page.resumeStep(true, false), { act: "probe" });
});

Deno.test("client: the absence wall and the handshake clock are gone, by name", async () => {
  const page = await import(
    "../client/platform.relay.js?page=resume-decisions-gone"
  ) as unknown as Record<string, unknown>;
  // THE FOUR NAMES THIS CARD DELETED, PINNED AS ABSENT. The first two are the two clocks (how long an absence
  // had to be before the page believed it, how long a dial had to take before the page gave up on it); the
  // second two are what the clock spent and what it ended in.
  assertEquals(page.RESUME_REDIAL_MS, undefined, "the absence wall is back");
  assertEquals(page.HANDSHAKE_DEADLINE_MS, undefined, "the page's handshake clock is back");
  assertEquals(page.REDIAL_ATTEMPTS, undefined, "the refused-dial budget is back");
  const source = await Deno.readTextFile(new URL("../client/platform.relay.js", import.meta.url));
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
  for (const name of ["handshakeStep", "handshakeExpired", "boundedRedial", "redialRefused"]) {
    assertEquals(
      code.includes(name),
      false,
      name + " is back: the page is concluding that a dial failed again",
    );
  }
  assertEquals(
    code.includes("this page did not finish connecting"),
    false,
    "the reload sentence is back: a page is telling a person to refresh again",
  );
  // AND THE FOUR FACTS HAVE ONE OWNER EACH, written where a reader of this page meets them: the card's own
  // sentence, beside the doc it comes from (`docs/relay-design.md` section 3).
  assert(
    source.includes("ONE CLOCK, AND IT IS THE RELAY'S"),
    "the page no longer says whose clock decides whether a link is dead",
  );
});

Deno.test(
  {
    name:
      "client: gone eleven seconds with a silent socket - the page asks, gets nothing, and joins on a fresh dial",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage<ResumePage>("resume-redial-long");
      try {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        // THE SERVER-DROPPED SOCKET: the device half is gone and NO close reaches the page - the zombie, held.
        rig.first.serverDrop();
        assertEquals(phase(), "ready", "the page still believes the link it came back to");
        assertEquals(FakeWebSocket.made.length, 1);
        // COMING BACK. THE PAGE ASKS FIRST (2026-10-28, card a642): a link that claims `ready` is neither
        // trusted nor torn down - it is asked, with ONE ping, and the answer decides. There is no duration to
        // hand it any more: the return itself is the whole of what the page knows (this card).
        const step = rig.page.resumeOnVisible();
        assertEquals(
          step.act,
          "probe",
          "a link that says ready is asked, not dialled at on a guess",
        );
        assertEquals(FakeWebSocket.made.length, 1, "and nothing is dialled while it asks");
        // AND ONE PING IS THE WHOLE OF WHAT THIS PAGE SAYS ON ITS OWN BEHALF. It used to say two more things here
        // - `{"peer":"visible"}` when the link came up and again when the person looked away - and both are
        // deleted. The acknowledgement that replaced them is deleted too (2026-11-10, card t20261110-051705-1fd2),
        // so a page says NOTHING about what it has seen: the liveness conversation is one ping and nothing else,
        // which is also the claim that the deleted frames did not quietly come back.
        assertEquals(
          rig.first.texts,
          ["loom-alive"],
          "one question, on the socket the page came back to - and the word is the one a BROWSER socket is answered for",
        );
        assertEquals(rig.first.closeCalled, false, "and the socket is still kept while it asks");
        // NOBODY ANSWERS - which is what a suspended phone's socket does, and the whole report: the page was
        // holding a transport that said `ready` and carried nothing. `LINK_PING_MS` is the fact arriving.
        await until(() => rig.first.closeCalled === true, rig.page.LINK_PING_MS + 2_000);
        assertEquals(
          probe().probe?.alive,
          false,
          "the probe records the question and the answer, or a person on the live page cannot read it",
        );
        // THE TEARDOWN, ON THE OLD SOCKET: the page's own close, before anything else dials.
        // THE REDIAL: a second dial, same path, same tag - the twin the relay's object retires.
        assertEquals(FakeWebSocket.made.length, 2, "the resume redial dialled once, not twice");
        assertEquals(FakeWebSocket.made[1].url, rig.first.url);
        assertEquals(
          FakeWebSocket.made[1].protocols,
          rig.first.protocols,
          "the fresh dial lost the tab's tag",
        );
        // AND THE JOIN: the protocol's own handshake, on the fresh socket.
        // THE HELLO CANNOT ARRIVE BEFORE THE HANDSHAKE HAS: a relay sends nothing on a socket it has not
        // accepted, so the rig waits for the socket the page dialled to be OPEN before the device speaks -
        // a hello delivered into a dialing socket is dropped by the peer, as well it should be.
        await until(() => FakeWebSocket.made[1].readyState === FakeWebSocket.OPEN);
        attachDevice(FakeWebSocket.made[1]);
        await onceOk(rig.page);
        assertEquals(
          probe().resume?.redialed,
          1,
          "the probe counts what the page did, or a person on the live page cannot read it",
        );
        assertEquals(
          (probe().resume as Record<string, unknown> | undefined)?.hiddenFor,
          undefined,
          "the probe still measures an absence: the page has no business knowing how long it was away",
        );
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name: "client: a SHORT absence is a return too - a switch with a dead socket still dials",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE CARD'S OWN CASE, AND THIS FILE'S SHARPEST REVERSAL. This test used to pin the opposite ("a 2s
      // absence does not redial - a tab switch costs nothing"). That wall was measured red on the real page
      // against the production relay on 2026-10-29: the relay reported the machine's departure (the close it
      // sent was `4002 "the device went away; dial again"`) INSIDE a short switch, and the page held because
      // the absence was under ten seconds. A tab switch is not a different kind of return - it is a return.
      const rig = await joinedPage<ResumePage>("resume-redial-short");
      try {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        // THE CLOSE THE RELAY SENDS WHEN THE MACHINE LEAVES, delivered while the page is hidden - which is what
        // a person's short switch actually contains.
        rig.first.serverClose(DEVICE_GONE_CLOSE.code, DEVICE_GONE_CLOSE.reason);
        await until(() => phase() === "waiting", 2000);
        const step = rig.page.resumeOnVisible();
        assertEquals(
          step.act,
          "redial",
          "a short absence held a link the relay had already closed",
        );
        assertEquals(probe().resume?.redialed, 1, "and the page dialled, once");
        // THE FRESH DIAL JOINS: the proof that the page ends up with a working link.
        await until(() => FakeWebSocket.made.length >= 2);
        const fresh = FakeWebSocket.made[FakeWebSocket.made.length - 1];
        await until(() => fresh.readyState === FakeWebSocket.OPEN);
        attachDevice(fresh);
        await onceOk(rig.page);
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name:
      "client: a close the page saw, with nothing dialling, gets a dial - a suspended page's reconnect gave up",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage<ResumePage>("resume-redial-close");
      try {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        // THE RELAY SAID THE DEVICE WENT AWAY, AND THE PAGE SAW IT: the close lands as a status the moment the
        // socket's close event does, with the page still hidden - which is exactly what the saw-close mark
        // catches.
        rig.first.serverClose(DEVICE_GONE_CLOSE.code, DEVICE_GONE_CLOSE.reason);
        await until(() => phase() === "waiting", 2000);
        // THE PEER IS WAITING - a redial in its backoff - AND WITH THE PAGE SUSPENDED NOTHING RUNS THAT
        // BACKOFF. "Waiting" is therefore NOT a dial in flight (`dialingNow` is false for it), the ONE
        // predicate says the link is dead, and the page dials.
        //
        // THIS ASSERTION USED TO READ "hold" (card t20261028-042133-a642, case (a), and the line this test
        // pinned the other way). The old reason was "the peer's own reconnect is already handling it" - and
        // that is FALSE for a suspended page, which is the report both cards come from: the reconnect ran and
        // gave up inside the suspension, and the page sat with nothing dialling.
        const step = rig.page.resumeOnVisible();
        assertEquals(
          step.act,
          "redial",
          "a link with nothing dialling is dead, whatever a close said",
        );
        assertEquals(
          probe().resume?.redialed,
          1,
          "the resume path dialled once - the probe counts what the page did",
        );
        // AND THE FRESH DIAL JOINS: the proof that the page ends up with a working link, which is the whole
        // promise of the card.
        await until(() => FakeWebSocket.made.length >= 2);
        const fresh = FakeWebSocket.made[FakeWebSocket.made.length - 1];
        await until(() => fresh.readyState === FakeWebSocket.OPEN);
        attachDevice(fresh);
        await onceOk(rig.page);
      } finally {
        rig.putBack();
      }
    },
  },
);

// ============ THE LOOP A PHONE RAN AND THE SUITE COULD NOT SEE (2026-11-08) ============
//
// THE REPORT: a relay-client page open on a phone showed, in loombot's log, "a new peer id every round, each
// attaching ONE session and leaving immediately, forever" - with the tunnel healthy and nobody touching the page.
// A new peer id is a NEW RELAY SOCKET, so the page was dialling; and the page dials on a return to the screen
// (`resumeOnVisible` -> `probeLink` -> dead -> `redialNow`).
//
// WHY IT WAS ALWAYS "DEAD": the page asked with `ping`, and the edge answers `ping` on the MACHINE'S socket
// only - on a browser socket the word is dropped (see `relay/peer.ts` `alive`). So every return to the tab was
// four seconds of silence and a torn-down link, on a tunnel that was working.
//
// THIS TEST IS THE COUNT THE OWNER ASKED FOR: an idle page that comes back to the screen three times performs
// ONE exchange open, and no close at all. MUTANT: make `probeLink` ask with `ping` again (one word, in
// `client/platform.relay.js`) and it reds at the first round with `FakeWebSocket.made` 2 and a closed socket.
Deno.test({
  name:
    "client: an idle page that comes back to the screen three times opens ONE exchange and closes none",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const rig = await joinedPage<ResumePage>("resume-idle-three-returns");
    try {
      assertEquals(phase(), "ready", "the page is on a handshaken link to start with");
      for (let round = 1; round <= 3; round++) {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        const step = rig.page.resumeOnVisible();
        assertEquals(
          step.act,
          "probe",
          "round " + round + ": a link that says ready is asked, not dialled at",
        );
        assertEquals(
          rig.first.texts.at(-1),
          "loom-alive",
          "round " + round +
            ": the question is the word the edge's runtime answers - a `ping` is answered on the " +
            "MACHINE's socket only, so asking with it is four seconds of silence and a redial on a live link",
        );
        // THE EDGE'S RUNTIME ANSWERS, which is the only answer a BROWSER socket ever gets.
        rig.first.relaySays("loom-alive-ack");
        await until(() => probe().resume?.probed === round, 2000);
        assertEquals(probe().resume?.missed, 0, "round " + round + ": the question was answered");
        assertEquals(
          FakeWebSocket.made.length,
          1,
          "round " + round + ": nobody dialled - one exchange, still",
        );
        assertEquals(
          rig.first.closeCalled,
          false,
          "round " + round + ": and the socket was never closed",
        );
      }
      assertEquals(probe().resume?.redialed, 0, "three returns, and not one redial");
      assertEquals(
        rig.first.texts,
        ["loom-alive", "loom-alive", "loom-alive"],
        "the page asked the one word, three times, and said nothing else on its own behalf",
      );
    } finally {
      rig.putBack();
    }
  },
});

Deno.test(
  {
    name:
      "client: a link that ANSWERS the resume question is kept - nothing is dialled and nothing is torn down",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE OTHER HALF OF THE QUESTION (card a642's second lever, 2026-10-28). A page that comes back from a
      // suspension cannot tell a live socket from a zombie - but the RELAY can, and it answers a ping in its
      // own runtime. So the page asks, and an answer means the socket it left behind is a socket: it keeps it,
      // which costs one message, where the old blind redial cost a handshake.
      //
      // MUTANT THAT MUST FAIL HERE: a probe whose answer is ignored - i.e. one that dials whatever comes back.
      const rig = await joinedPage<ResumePage>("resume-probe-pong");
      try {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        rig.first.serverDrop();
        const step = rig.page.resumeOnVisible();
        assertEquals(step.act, "probe");
        assertEquals(
          rig.first.texts,
          ["loom-alive"],
          "the page asked, once, with the word the edge's runtime answers - and said nothing about a screen",
        );
        // THE RELAY ANSWERS, the way its edge does: the runtime's own `loom-alive-ack`, saying nothing about the
        // machine and everything about the link. MUTANT: answer `pong` instead (what a MACHINE's socket gets) -
        // the page then re-dials over a link that is perfect, which is the loop this test now pins.
        rig.first.relaySays("loom-alive-ack");
        // HEARD AS IT ARRIVES (2026-12-20): the answer is the event, so the probe has settled by the time the
        // delivery returns - no timer runs between them. It used to be re-read on a 100 ms interval.
        assertEquals(
          probe().probe?.alive,
          true,
          "the answer settled the probe the moment it arrived",
        );
        assertEquals(probe().resume?.probed, 1, "one question was asked");
        assertEquals(probe().resume?.missed, 0, "and it was answered");
        // NOTHING IS DIALLED AND NOTHING IS TORN DOWN.
        assertEquals(
          FakeWebSocket.made.length,
          1,
          "the link that answered is the link the page keeps",
        );
        assertEquals(rig.first.closeCalled, false, "and its socket was never closed");
        assertEquals(probe().resume?.redialed, 0, "and the page never dialled");
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name: "client: nothing held, nothing dialled - the gate does not start a page that has no link",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const g = globalThis as unknown as Record<string, unknown>;
      const storeDescriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
      const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      const saved = {
        document: g.document,
        location: g.location,
        WebSocket: g.WebSocket,
      };
      try {
        // A PAGE THAT HAS NEVER BOOTED - the way a tab that just loaded would be: no client, no socket, and
        // nothing for the gate to distrust. It still holds a lease, so what this pins is the `up` gate and not
        // the no-lease branch.
        const store = new FakeStore();
        const doc = new FakeDocument();
        g.document = doc;
        // THE BROWSER'S STORE, AND THE MACHINE IN THE ADDRESS (card t20261031-194335-9947): the lease is in
        // `localStorage` under the device's own key, and the page reads the device off `location.pathname`.
        // `sessionStorage` is installed as a SEPARATE, EMPTY store so a page that still looked there would find
        // nothing and take the no-lease branch - which is what this rig would then be testing.
        Object.defineProperty(globalThis, "localStorage", {
          value: store,
          writable: true,
          configurable: true,
        });
        Object.defineProperty(globalThis, "sessionStorage", {
          value: new FakeStore(),
          writable: true,
          configurable: true,
        });
        g.WebSocket = FakeWebSocket;
        const { jwk } = await newLeaseKey();
        const deviceId = browserDeviceIdOfKey(RIG_DEVICE_KEY, RIG_PORT) ?? "";
        // AND THE TWO FIELDS `openConversationSocket` BUILDS ITS URL FROM (card t20261101-013054-4075): the relay page
        // reads `location.protocol` and `location.host` for the same reason `platform.js` does, and a rig without them
        // would make the socket's URL the string "ws://undefined/..." rather than the address the page would build.
        g.location = {
          origin: ORIGIN,
          protocol: "https:",
          host: "relay.test",
          search: "",
          pathname: "/server/" + deviceId + "/",
        };
        store.setItem(
          leaseKeyFor(deviceId),
          await signClientLease(jwk, { account: "rig", deviceId, exp: Date.now() + 3_600_000 }),
        );
        const page = await import(
          "../client/platform.relay.js?page=resume-redial-noclient"
        ) as unknown as ResumePage;
        FakeWebSocket.made = [];
        doc.visibilityState = "hidden";
        doc.fire();
        const step = page.resumeOnVisible();
        // AND IT DIALS (card t20261028-042133-a642, case (b); this assertion used to read "hold"). A page that
        // holds a lease, no link and nothing dialling is the state a page that GAVE UP is in - and the whole
        // promise of the card is that such a page ends up with a working link instead of a person's refresh.
        assertEquals(step.act, "redial", "nothing held and nothing dialling is a dead link");
        assertEquals(FakeWebSocket.made.length, 1, "so the page asks for one");
      } finally {
        // THE SAME DESCRIPTOR RULE AS `putBack`: a plain assignment to this accessor is a no-op, so the
        // original goes back the way it was found or the hijack outlives the test.
        if (storeDescriptor !== undefined) {
          Object.defineProperty(globalThis, "sessionStorage", storeDescriptor);
        }
        if (localDescriptor !== undefined) {
          Object.defineProperty(globalThis, "localStorage", localDescriptor);
        }
        g.document = saved.document;
        g.location = saved.location;
        g.WebSocket = saved.WebSocket;
      }
    },
  },
);

Deno.test(
  {
    name: "client: the relay says there is no machine - the sentence once, and the asking goes on",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE THIRD EVENT OF THE CARD, AND THE ONE THE OWNER'S TAB WAS STUCK ON. `NO_DEVICE_CLOSE` (4003) is the
      // relay saying "there is no machine behind this credential". `relay/peer.ts` STOPS the peer there on
      // purpose (a page dialling a machine nobody runs was card 74eb's complaint), so every later question has to
      // come from the page. It used to come from nowhere: the absent window spent its one read and then answered
      // `nothing` forever. Measured on the real page on 2026-10-29: machine back six seconds after the tab's
      // return, page still "not connected" forty seconds later, no dial - only a reload asked again.
      const rig = await joinedPage<ResumePage>("resume-no-device");
      const heard: Array<{ ok: boolean; why?: string }> = [];
      rig.page.onSaid((what) => heard.push(what as { ok: boolean; why?: string }));
      try {
        rig.first.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        await until(() => phase() === "stopped", 3000);
        // ONE FRESH DIAL, MADE BY THE WINDOW'S OWN TIMER AND NOTHING ELSE - `readAgain` at `ABSENT_GAP_MS`.
        await until(
          () => FakeWebSocket.made.length >= 2,
          rig.page.ABSENT_GAP_MS + 3000,
        );
        // THE SAME ANSWER AGAIN, on the socket that dial made: the window is now spent, so the sentence is owed.
        const second = FakeWebSocket.made[FakeWebSocket.made.length - 1];
        await until(() => second.readyState === FakeWebSocket.OPEN);
        second.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        await until(() => heard.some((w) => w.ok === false), 5000);
        const sentences = heard.filter((w) => w.ok === false);
        assertEquals(
          sentences.length,
          1,
          "the page said its sentence " + sentences.length + " times",
        );
        assertEquals(
          sentences[0].why,
          rig.page.UNREACHABLE_SENTENCE,
          "the sentence is not the one this page owns after its own retry: " +
            String(sentences[0].why ?? ""),
        );
        // AND THE WINDOW IS NOT CLOSED BY IT: the page's own rule answers every later answer with `wait`, which
        // is what leaves the asking running. (`client_redirect_test.ts` drives the whole sequence; here it is the
        // consequence that matters - there is no `nothing` for the page to sit in.)
        const waiting = rig.page.absentStep(
          { rereads: rig.page.ABSENT_REREADS, since: Date.now() - 20_000, said: true },
          rig.page.heldStatus("stopped", NO_DEVICE_CLOSE.reason),
          Date.now(),
        );
        assertEquals(waiting.act, "wait", "the sentence closed the window again");
        // AND THE NEXT ASK IS ARMED AT THE SLOW CADENCE, in the one place that says the sentence - so a person
        // does not wait ten seconds of a unit test to prove it, and a mutant that drops the line is caught here.
        const source = await Deno.readTextFile(
          new URL("../client/platform.relay.js", import.meta.url),
        );
        assert(
          /function sayAbsent\([\s\S]*?readAgain\(ABSENT_RETRY_MS\);[\s\S]*?\n}/.test(source),
          "sayAbsent no longer arms the next ask: the sentence is the end of the page's asking again",
        );
        // AND THE END OF THE ASKING IS THE SAME PLACE (Xiaohu, 2026-10-29). `sayAbsent` is the ONLY caller of
        // `absentAct`, so the sentence a person reads and the press that ends it cannot be built twice and drift;
        // and it reads the window rather than taking a flag from its two callers, so "which of my two moments is
        // this" is answered where the window is written. MUTANT: a second producer of the absent sentence (the
        // count goes to 3), or a `sayAbsent` that says the sentence without stopping the asking behind it - a page
        // that tells a person it has failed and goes on dialling.
        assertEquals(
          (source.match(/absentAct\(/g) || []).length,
          2,
          "a second producer of the absent sentence is in client/platform.relay.js",
        );
        // THE TWO BRANCHES AS ONE BLOCK, and bounded on purpose: a loose pattern here reaches the NEXT function in
        // the file and passes over a mutation that deleted the very line it was looking for (measured - the
        // mutant "sayAbsent never stops the asking" was green until this became the pair).
        assert(
          /if \(stopped\) stopAsking\(\);\s*else readAgain\(ABSENT_RETRY_MS\);\s*return plan;\s*\n}/
            .test(source),
          "the place that says the sentence no longer stops the asking: `failed to connect` has no end to it",
        );
        // AND A TAB THAT COMES BACK AFTER THE STOP IS A PERSON ASKING AGAIN - the card's whole promise, in the one
        // branch a stopped page has left. MUTANT: `onVisibility` falling through to `resumeOnVisible` for a
        // stopped window, which dials WITHOUT the budget and so climbs back to asking forever one tab-switch at a
        // time.
        // BOUNDED TO ITS OWN BODY for the same reason: `repairTheLink` clears the same timer, so an unbounded
        // pattern passes over a `stopAsking` whose body was emptied.
        assert(
          /function stopAsking\(\) \{\s*if \(graceTimer !== null\) \{\s*clearTimeout\(graceTimer\);\s*graceTimer = null;/
            .test(
              source,
            ),
          "the stop leaves the window's timer armed: the page would go on dialling behind its own failure",
        );
        assert(
          /if \(grace\.stopped === true\) \{\s*askAgain\(\);\s*return;\s*\}/.test(source),
          "a stopped page is not asked again by a returning tab: its only exit is the button",
        );
        // AND THE COUNT IS MOVED WHERE THE DIAL HAPPENS, ONCE - the one line this file cannot drive at unit speed,
        // because ten real answers are a hundred seconds of wall clock. The DECISION above is driven; this is its
        // operand: a dial that does not count leaves the page asking forever, and a status that counts spends ten
        // of a person's asks in ten seconds (the defect the dev stack found on 2026-10-25).
        assert(
          /if \(grace\.said\) \{\s*grace = \{\s*rereads: grace\.rereads,\s*since: grace\.since,\s*said: true,\s*asks: \(grace\.asks \|\| 0\) \+ 1,/
            .test(source),
          "the budget's count is not moved where the dial happens: the page asks forever, or a status spends it",
        );
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name: "client: the budget is spent - the same sentence, one press, and the press asks again",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE OWNER'S SECOND HALF (Xiaohu, 2026-10-29): "加错误显示（connecting -> failed to connect）" - and a
      // failure whose only exit is a reload is the bug this page has already fixed once. So a stopped page is owed
      // the SAME sentence it was owed before (the relay's own, plus the page's word for what it knows) and ONE
      // press, and that press has to reach the code a returning tab reaches - one act, two occasions.
      const rig = await joinedPage<ResumePage>("budget-retry");
      const heard: Array<{ ok: boolean; clear?: boolean }> = [];
      rig.page.onSaid((what) => heard.push(what as { ok: boolean; clear?: boolean }));
      try {
        // THE STATE THE PRESS MUST END, MADE BY THE PAGE'S OWN PATH RATHER THAN BY A FIXTURE: the relay's no-machine
        // answer, the one read the window owes, and the same answer again.
        //
        // WHY EVERY SOCKET AND NOT "THE ONE THE PAGE JUST MADE": `FakeWebSocket.made` is a static shared by every
        // page instance in this file, and the tests above leave instances with a `readAgain` timer still armed - so
        // the last socket made is not necessarily THIS page's, and answering another instance's socket is how this
        // test was red for ten minutes with `made=3` and an empty `heard`. So every socket that opens from here is
        // answered with the relay's own no-machine close until this page says its sentence: each answer either
        // advances this page or belongs to an instance that does not matter, and both are progress.
        rig.first.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        let next = FakeWebSocket.made.length;
        const end = Date.now() + 6000;
        while (!heard.some((w) => w.ok === false) && Date.now() < end) {
          const sock = FakeWebSocket.made[next];
          if (sock !== undefined && sock.readyState === FakeWebSocket.OPEN) {
            sock.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
            next += 1;
          }
          await new Promise((r) => setTimeout(r, 50));
        }
        assert(
          heard.some((w) => w.ok === false),
          "the page never said its sentence: heard " + JSON.stringify(heard),
        );
        // WHILE THE WINDOW IS STILL ASKING the word is `not connected` - the page has said why it has no link and
        // has not stopped trying (pinned by `tests/client_sentences_test.ts`, and read here because the press is
        // about to change it).
        assertEquals(
          rig.page.linkSaid(),
          "not connected",
          "a page that said its sentence still lets the status line claim it is connecting",
        );
        // AND THE BUDGET'S OWN PLAN: the relay's sentence, the account door, and - because the window has STOPPED in
        // this plan - the press. It is the same `absentAct` `sayAbsent` calls; `failed` is the one difference, and
        // it is set from the window by the one caller.
        const plan = rig.page.absentAct(
          { phase: "stopped", why: NO_DEVICE_CLOSE.reason },
          {
            device: browserDeviceIdOfKey(RIG_DEVICE_KEY, RIG_PORT) ?? "",
            accountOrigin: "https://account.test",
            failed: true,
          },
        );
        assertEquals(plan.say.ok, false);
        assertEquals(
          plan.say.why,
          rig.page.UNREACHABLE_SENTENCE,
          "the stopped page's sentence is not the one this page owns: " + plan.say.why,
        );
        assert(plan.say.retry !== null, "a stopped page was given no way to ask again");
        // A PRESS AND NOT A DOOR: nowhere to go, one act on this page, and the label a person is told to look for.
        assertEquals(plan.say.retry!.label, "retry");
        assertEquals(typeof plan.say.retry!.press, "function");
        // AND PRESSING IT DIALS - the page's own module, the rig's real socket at the far end, and nothing but the
        // press asking for it. MUTANT: a press that only re-draws the button, or one that lands a person on the
        // account page instead of asking the relay again.
        const made = FakeWebSocket.made.length;
        plan.say.retry!.press();
        await until(() => FakeWebSocket.made.length > made, 3000);
        // AND THE STATE GOES BACK TO NOT-KNOWING: the sentence is taken down (`ok`+`clear`, the panel's own rule)
        // and the word is the empty one again, which is what `connecting…` means.
        assertEquals(rig.page.linkSaid(), "", "the pressed page is still saying it failed");
        assert(
          heard.some((w) => w.ok === true && w.clear === true),
          "the press left the sentence on the screen: " + JSON.stringify(heard),
        );
      } finally {
        rig.putBack();
      }
    },
  },
);

/**
 * A LINK COMING UP IS AN EVENT, AND EVERY PATH THAT BRINGS ONE UP FIRES IT (card t20261101-013054-4075).
 *
 * THE CARD'S ARGUMENT, IN ONE TEST. A page has two ways of being given a link: a LOAD (`startRemote`) and a
 * RECONNECT - a repair (`relinkNow`), a return (`resumeOnVisible`), a redial - which puts a new connection under
 * the SAME page. The conversation socket was only ever built by the first of them, so it rode a connection that
 * could be replaced under it and nothing looked. What makes that unfixable-by-imitation is the SECOND path: a
 * repair that constructs would have to be written, and the next path that brings a link up would have to
 * remember to construct as well. So the platform announces the event (`onLinkUp`) from the ONE place that already
 * decides a connection has joined (`linkUpStep` -> the status handler), and a thing that rides a link subscribes.
 *
 * WHAT THIS FILE CAN SAY ABOUT IT, AND WHAT IT CANNOT. The two paths are here, with a REAL relay device under
 * them: a repair, a return, and the load the page started with - so "every path fires it" is measured on the
 * paths that exist. The SUBSCRIPTION itself is `client/conversation.js`'s, and it is measured in
 * `tests/client_conversation_rebuild_test.ts`, where the page's own script runs against the stub platform.
 * The one thing this test reads about the socket is `carriedOn` - WHICH CONNECTION ITS EXCHANGE WENT DOWN -
 * because that is the fact the whole rebuild turns on: a socket that went down connection 2 is not riding
 * connection 3, whatever else is true of it.
 *
 * MUTANTS THAT RED THIS TEST:
 *   - fire the event on every `up` phase instead of on `changed` -> the count becomes 2 per join (a `joined` and
 *     then a `ready`), and every assertion of "one event per link-up" fails;
 *   - forget to bump `linkGen` on the transition -> a socket that went down the dead connection still reports
 *     itself as riding the live one, and `ridingLiveLink` stays true across a repair;
 *   - fire it BEFORE `announce` -> a socket built before the tunnel existed goes down the new connection inside
 *     that drain and would be rebuilt for nothing (the one-socket-at-load clause of the page test);
 *   - answer a late subscriber only from the next event -> the first `ups.length` assertion fails: a page that
 *     asks after it has joined is told.
 */
Deno.test(
  {
    name: "client: a link coming up is an event, fired by a load, a repair and a return alike",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage<ResumePage>("link-up-event");
      try {
        // A LINK THAT HAS `joined` IS NOT YET `ready`, AND BOTH SAY `up` (see `linkUpStep`): the count below is
        // only a claim about the EVENT if the connection is past both phases when it is read.
        await until(() => phase() === "ready", 3000);
        await quiet();
        const ups: number[] = [];
        rig.page.onLinkUp((gen) => ups.push(gen));
        // THE LOAD'S OWN JOIN, ANSWERED AT ONCE: a subscriber that arrives after the link did is not made to wait
        // for the next one (the page builds its socket at load, and a load may join first).
        assertEquals(ups.length, 1, "the load's join was not announced to a late subscriber");
        const first = ups[0];
        // AND THE SOCKET BUILT NOW GOES DOWN THAT CONNECTION - which is what makes the first link-up of a page's
        // life rebuild nothing.
        const socket = rig.page.openConversationSocket("/session/link-up-event/ws");
        assertEquals(
          socket.carriedOn(),
          first,
          "a socket built while the link is up did not go down the connection that is up",
        );
        assertEquals(rig.page.ridingLiveLink(socket), true, "and it is riding the live connection");

        // PATH ONE: A REPAIR (`relinkNow` - the act a send's retry and the resume path both ask for).
        const fromRepair = FakeWebSocket.made.length;
        rig.page.relinkNow();
        await settleTheJoin(rig.page, fromRepair);
        await until(() => phase() === "ready", 3000);
        await quiet();
        assertEquals(
          ups.length,
          2,
          "the repair brought a link up and did not say so: " + JSON.stringify(ups),
        );
        assert(ups[1] > first, "the repaired connection is not a new one: " + JSON.stringify(ups));
        // THE OLD SOCKET IS NOW RIDING A CONNECTION THAT IS GONE, and it says so - which is the question the
        // page's subscription asks, and the whole reason it rebuilds.
        assertEquals(
          socket.carriedOn(),
          first,
          "a socket's record of its connection must not move when the page reconnects",
        );
        assertEquals(
          rig.page.ridingLiveLink(socket),
          false,
          "the page thinks a socket on the dead connection is on the live one",
        );
        const fresh = rig.page.openConversationSocket("/session/link-up-event/ws");
        assertEquals(
          rig.page.ridingLiveLink(fresh),
          true,
          "and a socket built now is on the live one",
        );

        // PATH TWO: A RETURN (`resumeOnVisible` - a tab that comes back to a person's screen). The close is the
        // relay's own, delivered while the page is hidden, which is what a short switch actually contains.
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        FakeWebSocket.made[FakeWebSocket.made.length - 1].serverClose(
          DEVICE_GONE_CLOSE.code,
          DEVICE_GONE_CLOSE.reason,
        );
        // THE PAGE'S OWN ANSWER, NOT THE PROBE GLOBAL (2026-11-09). This waited for `phase() === "waiting"`,
        // and `phase()` reads `globalThis.__peer` - which EVERY page instance this file has loaded writes, so
        // the value observed is the last writer's, not this page's (the note on `quiet()` below says what
        // that costs). `linkIsDead` is asked of this page's own client and answers the same fact: `waiting`
        // is exactly 'nothing handshaken and no dial in flight', which is the predicate `resumeStep` uses one
        // line later to choose `redial`. MUTANT: a page that never notices the close keeps its link up, and
        // this wait is what fails.
        await until(() => rig.page.linkIsDead(false), 2000);
        const fromReturn = FakeWebSocket.made.length;
        const step = rig.page.resumeOnVisible();
        assertEquals(step.act, "redial", "a link the relay closed is dead, whatever a close said");
        await settleTheJoin(rig.page, fromReturn);
        await until(() => phase() === "ready", 3000);
        await quiet();
        assertEquals(
          ups.length,
          3,
          "the return brought a link up and did not say so: " + JSON.stringify(ups),
        );
        assert(ups[2] > ups[1], "the returned connection is not a new one: " + JSON.stringify(ups));
        assertEquals(
          rig.page.ridingLiveLink(fresh),
          false,
          "the socket built for the repaired connection is not riding the returned one",
        );
      } finally {
        rig.putBack();
      }
    },
  },
);

/**
 * BRING A DIAL UP TO A JOIN, ON THE PAGE'S OWN ANNOUNCEMENT.
 *
 * The device has to be attached to the new socket, and `onceOk` (this file's) is the page saying the join is
 * done. They are driven together because a dial can make more than one socket: `FakeWebSocket.made` is a STATIC
 * shared by every page instance this file has loaded, so "the last socket" is not necessarily this page's (the
 * note in the press test above says what that cost once). Every socket made since `from` is attached, and the
 * page's own ok is what ends the wait - bounded, so a page that never joins fails as one red line.
 */
/**
 * THE STATUS STREAM IS QUIET, as far as this rig can say: the peer's own phase record (`__peer`) can move to
 * `ready` a moment BEFORE the status callback that carries it, so a count of announcements read the instant
 * `phase()` says ready can miss one. 100ms is not a measurement of anything: it is longer than the one message
 * between a join and a ready on this rig, and every claim still has a bounded wait behind it (`until`, `onceOk`).
 */
async function quiet(): Promise<void> {
  await new Promise((r) => setTimeout(r, 100));
}

async function settleTheJoin(page: ResumePage, from: number): Promise<void> {
  const awake = new Set<FakeWebSocket>();
  let said = false;
  const ok = onceOk(page).then(() => {
    said = true;
  });
  const end = Date.now() + 6000;
  while (!said && Date.now() < end) {
    for (const sock of FakeWebSocket.made.slice(from)) {
      if (sock.readyState !== FakeWebSocket.OPEN || awake.has(sock)) continue;
      awake.add(sock);
      attachDevice(sock);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  await ok;
}

/**
 * ============ ONE UP-TRANSITION DOES NOT KILL THE EXCHANGE IT BUILT (2026-11-07, the owner's loop) ============
 *
 * THE REPORT, from loombot's own log: a page connecting and disconnecting by itself, a NEW browser id every round,
 * with nobody touching it - and, from the same night, a message that was delivered while the page said "no answer
 * from the machine". The audit that led here is `client/conversation.js`'s subscription beside
 * `client/platform.relay.js` `ridingLiveLink`: a link-up the page's exchange is not riding replaces it.
 *
 * THE WINDOW IS ONE MESSAGE WIDE, AND THAT IS WHY NOTHING COULD SEE IT. The relay's ack (`joined`) and the
 * machine's hello (`ready`) are two messages, and the announcement fires on the first. An exchange built inside it
 * asked `client.request` on a link that is not handshaken yet - `relay/peer_http.ts` refuses that BY CODE ("there
 * is no handshaken link to ask on") - so the new socket answered `error` and `close 1006` in the millisecond it
 * was born, while `ridingLiveLink` said TRUE about it, because its `rode.gen` had already recorded the new
 * connection. So the announcement could never rebuild the exchange it had just killed: only `retry` could, one
 * doubled backoff later, and a frame written in that second has no ack to receive. ONE UP-TRANSITION, ONE DEAD
 * EXCHANGE, EVERY ROUND.
 *
 * WHAT IS ASSERTED, in order, because the fix is one wait:
 *   1. an up-transition is announced ONCE (a `joined` and then a `ready` announced as two is the mutant the entry
 *      above this one already holds);
 *   2. it replaces the exchange AT MOST ONCE - not once per socket, and not again when the handshake lands;
 *   3. the socket it built is NOT refused: no `error`, no `close`, before or after the handshake;
 *   4. and it records the connection it was forked from, so `ridingLiveLink` answers true about a socket that can
 *      in fact carry a frame.
 *
 * THE RIG'S ORDER IS THE RELAY'S, WHICH IS THE WHOLE POINT: `attachDeviceLater` withholds the machine's hello and
 * `relaySays(encodePeerAck())` is the relay's own ack - the two messages, in the order the edge writes them. A rig
 * whose device answers in the same call (`attachDevice`) makes `joined` and `ready` one instant, and could not see
 * this at all: that is why tonight's suite was green over a loop a phone was running.
 *
 * MUTANT: drop the `whenHandshaken` wait in `openConversationSocket` - the rule as it stood before this fix, which
 * records the number and asks at once - and assertion 3 reds, with `["error","close:1006"]` in its message.
 */
Deno.test({
  name:
    "client: one up-transition replaces the conversation socket once, and does not kill the socket it builds",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const rig = await joinedPage<ResumePage>("link-up-survives");
    const p = rig.page;
    type Exchange = {
      carriedOn(): number | null;
      close(): void;
      onerror: (() => void) | null;
      onclose: ((e: { code: number }) => void) | null;
      onopen: (() => void) | null;
    };
    try {
      await until(() => phase() === "ready", 3000);
      await quiet();
      // THE PAGE'S OWN SUBSCRIPTION, exactly as `client/conversation.js` writes it.
      const ups: number[] = [];
      const builds: { gen: number; at: string; rode: number | null; events: string[] }[] = [];
      let held: Exchange | null = null;
      p.onLinkUp((gen) => {
        ups.push(gen);
        if (p.ridingLiveLink(held as { carriedOn(): number | null })) return;
        const s = p.openConversationSocket("/session/link-up-survives/ws") as unknown as Exchange;
        held = s;
        const rec = { gen, at: phase(), rode: s.carriedOn(), events: [] as string[] };
        s.onerror = () => rec.events.push("error");
        s.onclose = (e) => rec.events.push("close:" + e.code);
        s.onopen = () => rec.events.push("open");
        builds.push(rec);
      });
      await quiet();
      assertEquals(
        ups.length,
        1,
        "a subscriber that arrives after the link did is answered at once",
      );
      assertEquals(
        builds.length,
        1,
        "and it builds exactly one exchange, on the connection that is up",
      );
      assertEquals(builds[0].rode, ups[0], "which records the connection its exchange went down");

      // ONE UP-TRANSITION, IN THE RELAY'S OWN ORDER: the ack now, the machine's hello a message later.
      const from = FakeWebSocket.made.length;
      p.relinkNow();
      await until(() => FakeWebSocket.made.length > from, 4000);
      const fresh = FakeWebSocket.made[FakeWebSocket.made.length - 1];
      await until(() => fresh.readyState === FakeWebSocket.OPEN, 4000);
      const hello = attachDeviceLater(fresh);
      fresh.relaySays(encodePeerAck());
      await until(() => builds.length === 2, 4000);
      assertEquals(
        // THE PHASE AT THE INSTANT OF THE ANNOUNCEMENT, which is the only reading that is this page's:
        // `builds[1].at` is recorded inside the hearer, in the same synchronous turn as this instance's own
        // `__peer` write (`platform.relay.js` 2537 -> 2625), so no sibling instance can have overwritten it.
        builds[1].at,
        "joined",
        "the announcement fires at `joined`: the link has ANSWERED and is not handshaken",
      );
      assertEquals(ups.length, 2, "one up-transition, one announcement: " + JSON.stringify(ups));
      assertEquals(
        builds.length,
        2,
        "and one replacement, counted once: " + JSON.stringify(builds),
      );
      assert(builds[1].gen > builds[0].gen, "the connection that came up is a new one");
      assertEquals(
        builds[1].rode,
        builds[1].gen,
        "the exchange records the connection it was forked from",
      );
      assertEquals(
        p.ridingLiveLink(held as unknown as { carriedOn(): number | null }),
        true,
        "so the page is told it rides the live link, and is not asked again",
      );
      assertEquals(
        builds[1].events,
        [],
        "the socket the announcement built was refused by a link that cannot carry it: " +
          JSON.stringify(builds[1].events),
      );

      // AND THE HANDSHAKE IS NOT A SECOND EVENT: one up-transition, one replacement, before and after it.
      hello();
      await until(() => phase() === "ready", 4000);
      await quiet();
      assertEquals(ups.length, 2, "the handshake is the same connection, not a second one");
      assertEquals(
        builds.length,
        2,
        "and the socket this link-up built was not replaced by the link-up it came from: " +
          JSON.stringify(builds.map((b) => b.gen)),
      );
      assertEquals(
        builds[1].events,
        [],
        "and the exchange that link-up built is still the exchange",
      );
    } finally {
      rig.putBack();
    }
  },
});

// REVIEW OF #114, ITEM 5: `probeLink` promises `then` exactly once. A client whose `onRelayText` or `alive`
// THROWS used to throw out of `probeLink` with `then` never called - where the old deadline timer answered
// `then(false)` at four seconds. The throw is made on the client class the page's own module uses.
for (const method of ["onRelayText", "alive"] as const) {
  Deno.test({
    name: "client: a probe whose client throws from " + method + " answers then(false), once",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage<ResumePage>("probe-throws-" + method);
      const proto = LoomClient.prototype as unknown as Record<string, unknown>;
      const real = proto[method];
      proto[method] = () => {
        throw new Error(method + " is broken");
      };
      try {
        const answers: boolean[] = [];
        rig.page.probeLink((alive) => answers.push(alive));
        assertEquals(answers, [false], "the caller heard one answer, and it was false");
      } finally {
        proto[method] = real;
        rig.putBack();
      }
    },
  });
}
