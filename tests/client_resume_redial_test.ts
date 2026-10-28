// THE RESUME REDIAL: A PAGE THAT COMES BACK FROM A LONG ABSENCE DISTRUSTS THE SOCKET IT LEFT BEHIND
// (card t20261026-052016-e2b7).
//
// THE MECHANISM THE CARD NAMES, AND WHY THE FIX IS THE CLIENT'S: iOS suspends the page, its socket dies
// without a close event, and the resumed page holds a transport that says `ready` and carries nothing - while
// a page that RELOADS joins at once, which is the proof the server path is fine. So the gate is the page's
// (`resumeStep`), the act is the page's own teardown-and-dial (`resumeOnVisible`), and the server half - a new
// dial replacing the twin the relay still holds - is ALREADY the object's law (`loom-hq/apps/loom-relay`
// `object.ts` `browserArrives`, "THE REDIAL'S OWN TWIN, RETIRED BEFORE ANYTHING IS COUNTED"); the test that
// bites it is `relay_worker_test.ts` "a redial under its own tag retires the vanished twin and takes the
// place", and this card's server work was to read that admit path and not break it.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL, named so a reviewer can check them one at a time:
//
//   a gate that fires too early   -> a 2s absence holds, and so does the wall itself (an absence exactly
//                                   RESUME_REDIAL_MS long is still trust).
//   a gate that never fires       -> an 11s absence with a silent socket closes the old socket, dials again,
//                                   and joins - and the probe says so.
//   a close the page saw          -> the resume path stands down; the peer's own reconnect dials and joins.
//   a teardown that never was     -> the page closed the old socket BEFORE the new dial went out, on the
//                                   same path, under the same tag.
//   a link it never held          -> nothing to distrust, nothing dialled.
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
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { deviceSessions } from "../relay/device.ts";
import { newLeaseKey, signClientLease } from "../relay/lease_issue.ts";
import { DEVICE_GONE_CLOSE } from "../relay/protocol.ts";
import { browserDeviceIdOfKey } from "../relay/peer_crypto.ts";
import { RelayStreams, type StreamHandler } from "../relay/stream.ts";
import { countingBytes } from "./fixtures/relay_fakes.ts";
import { DEVICE_KEY as RIG_DEVICE_KEY } from "./fixtures/relay_peer_fakes.ts";

const ORIGIN = "https://relay.test";
const LEASE_KEY = "loom.client.lease";

/** The page's own module, loaded the way a build delivers it - one FRESH instance per rig (see below). */
interface ResumePage {
  RESUME_REDIAL_MS: number;
  /** How long the link has to answer one ping (card a642). The probe's deadline, owned by the page. */
  LINK_PING_MS: number;
  /**
   * THE GATE, AND THE FIFTH ARGUMENT IS CARD a642's: `dialing` is true only while a dial is really in
   * flight NOW. Without it the gate cannot tell a dial that is being made from one that died while the page
   * was suspended, which is the hole the card is about.
   */
  resumeStep(
    hiddenAt: number | null,
    sawClose: boolean,
    up: boolean,
    now: number,
    dialing?: boolean,
  ): { act: string; hiddenFor: number | null };
  resumeOnVisible(now: number): { act: string; hiddenFor: number | null };
  startRemote(): void;
  onSaid(fn: (what: { ok: boolean }) => void): void;
}

interface Dial {
  resume?: { hiddenFor: number | null; redialed: number; probed?: number; missed?: number };
  probe?: { asked: number; alive: boolean; at: number } | null;
}

function probe(): Dial {
  return (globalThis as unknown as { __dial?: Dial }).__dial ?? {};
}

function phase(): string {
  const held = (globalThis as unknown as { __peer?: { phase?: string } }).__peer;
  return held === undefined || held.phase === undefined ? "" : String(held.phase);
}

/** A DECISION THAT ARRIVES, OR THE WORD FOR WHY IT DID NOT - the rig's only clock is patience. */
async function until(what: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("the rig waited " + ms + "ms and it never came");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** THE PAGE'S OWN JOIN SIGNAL, for the one instance that registers the hearer. */
function onceOk(page: ResumePage): Promise<void> {
  return new Promise((ok) => {
    page.onSaid((what) => {
      if (what && what.ok === true) ok();
    });
  });
}

/** A handler for the rig's device that does not care what arrives. */
const SILENT: StreamHandler = { opened() {}, data() {}, closed() {}, reset() {} };

/**
 * THE REAL DEVICE, behind the fake socket: a real session and a real seam, saying hello FIRST (which is what
 * makes a device a device), and reading the peer's frames through the protocol's own counter. ONE random
 * stream for the machine, shared by every connection it makes - a device that reused a handshake nonce on
 * its second dial would be a device this end rightly refuses, and a rig that handed each attach a fresh
 * stream would fail for exactly that wrong reason.
 */
const rigRandom = countingBytes();

function attachDevice(ws: FakeWebSocket): void {
  const session = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey: RIG_DEVICE_KEY,
    random: rigRandom,
  })();
  const streams = new RelayStreams({
    role: "device",
    seal: session,
    handler: SILENT,
    send: (message) => ws.fromDevice(message),
    fail: () => {},
  });
  ws.bind((bytes) => streams.frame(bytes));
  ws.fromDevice(session.hello);
}

/**
 * THE DOCUMENT, WHICH IS A LISTENER LIST AND ONE STRING: `visibilitychange` is the only event this card
 * registers, and `visibilityState` is the only thing the handler reads off it.
 */
class FakeDocument {
  visibilityState = "visible";
  listeners: [string, () => void][] = [];
  addEventListener(type: string, fn: () => void): void {
    this.listeners.push([type, fn]);
  }
  fire(): void {
    for (const [, fn] of this.listeners) fn();
  }
}

/** THE SESSION STORE, as far as this page reaches into it. */
class FakeStore {
  private held = new Map<string, string>();
  getItem(key: string): string | null {
    return this.held.has(key) ? (this.held.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.held.set(key, String(value));
  }
  removeItem(key: string): void {
    this.held.delete(key);
  }
}

/**
 * THE SOCKET THE PAGE DIALS THROUGH, WITH THE RELAY'S HANDS ON THE OTHER END. The browser transport
 * (`relay/peer.ts` `webSocketTransport`) reads `WebSocket` off the global at dial time, so this class stands
 * in for the browser's own: it opens on a microtask (the handlers are assigned the line after the
 * constructor, exactly as they are in a browser), and its far half is whatever `bind` last gave it.
 */
class FakeWebSocket {
  static made: FakeWebSocket[] = [];
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: Uint8Array | string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  /** Set only by `close` - the page's own teardown - never by `serverClose`, which is the relay's act. */
  closeCalled = false;
  private intoDevice: ((bytes: Uint8Array) => void) | null = null;
  constructor(readonly url: string, readonly protocols: string[]) {
    FakeWebSocket.made.push(this);
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    });
  }
  /**
   * EVERY TEXT MESSAGE THIS SOCKET WAS HANDED, in order. The wire's only text is the relay's own channel - a
   * `ping` out and a `pong` back (`relay/peer.ts`, `loom-hq` `object.ts` property 2) - so this list is the
   * liveness conversation, and a claim about it ("one ping, and only when asked") needs to read it.
   */
  texts: string[] = [];
  send(data: Uint8Array | string): void {
    if (typeof data === "string") {
      this.texts.push(data);
      return;
    }
    if (this.intoDevice !== null) this.intoDevice(new Uint8Array(data));
  }
  /**
   * THE RELAY SAYING SOMETHING, which is what its edge does the instant it sees a `ping`: it answers `pong`
   * in its own runtime, without asking the machine anything. Delivered here as the browser would deliver it -
   * a message event whose data is a string.
   */
  relaySays(text: string): void {
    this.onmessage?.({ data: text });
  }
  close(code?: number, _reason?: string): void {
    if (this.readyState >= FakeWebSocket.CLOSING) return;
    this.closeCalled = true;
    this.readyState = FakeWebSocket.CLOSING;
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code: code ?? 1000, reason: "" });
    });
  }
  /** The relay accepted and the DEVICE is behind it: its bytes are messages here. */
  bind(intoDevice: (bytes: Uint8Array) => void): void {
    this.intoDevice = intoDevice;
  }
  /** One message from the device, carried the way the relay would carry it. */
  fromDevice(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes });
  }
  /**
   * THE SERVER-DROPPED SOCKET OF THE CARD, AS THE PAGE MEETS IT: the far end went away and said nothing -
   * no close frame reaches this socket, which stays OPEN and silent. To the page this is
   * indistinguishable from an iOS suspension that killed the socket under it, which is the whole point.
   */
  serverDrop(): void {
    this.intoDevice = null;
  }
  /** THE SERVER'S OWN CLOSE, delivered as a real close pair would be: the page SAW this one. */
  serverClose(code: number, reason: string): void {
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.({ code, reason });
    });
  }
}

/**
 * A PAGE THAT HAS BOOTED AND JOINED, and the globals it is standing on. Every rig test is its OWN page -
 * module state (`hiddenAt`, the ticker chain, the client) is per-instance, the way two tabs would be - and
 * the globals go back the way they were found, so a hijack cannot outlive the test that made it.
 */
async function joinedPage(fresh: string) {
  const doc = new FakeDocument();
  const store = new FakeStore();
  const g = globalThis as unknown as Record<string, unknown>;
  // `sessionStorage` IS AN ACCESSOR ON THE GLOBAL, and a plain assignment to it is a NO-OP (measured in this
  // run: the page went on reading Deno's own, empty, and took the no-lease branch) - so the hijack is a
  // descriptor replacement, and `putBack` puts the original descriptor back.
  const storeDescriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const saved = {
    document: g.document,
    location: g.location,
    WebSocket: g.WebSocket,
  };
  const putBack = () => {
    if (storeDescriptor !== undefined) {
      Object.defineProperty(globalThis, "sessionStorage", storeDescriptor);
    }
    for (const key of Object.keys(saved)) {
      if (saved[key as keyof typeof saved] === undefined) delete g[key];
      else g[key] = saved[key as keyof typeof saved];
    }
  };
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  g.document = doc;
  Object.defineProperty(globalThis, "sessionStorage", {
    value: store,
    writable: true,
    configurable: true,
  });
  g.location = { origin: ORIGIN, search: "", pathname: "/" };
  g.WebSocket = FakeWebSocket;
  FakeWebSocket.made = [];
  // THE LEASE THE PAGE HOLDS, signed here and naming the key the rig's device presents - the two must
  // agree, which is what makes the handshake's pinning a fact the rig exercises rather than skips.
  const { jwk } = await newLeaseKey();
  const deviceId = browserDeviceIdOfKey(RIG_DEVICE_KEY) ?? "";
  store.setItem(
    LEASE_KEY,
    await signClientLease(jwk, {
      account: "rig",
      deviceId,
      exp: Date.now() + 3_600_000,
    }),
  );
  const page = await import("../client/platform.relay.js?page=" + fresh) as unknown as ResumePage;
  page.startRemote();
  await until(() => FakeWebSocket.made.length >= 1);
  const first = FakeWebSocket.made[0];
  await until(() => first.readyState === FakeWebSocket.OPEN);
  attachDevice(first);
  await onceOk(page);
  return { page, doc, first, putBack };
}

Deno.test("client: the resume gate is a wall, not a hair-trigger - and every other state holds", async () => {
  // THE DOCUMENT'S OWN LINE, AND THE CAPS A BUILD FOLDS OUT - set before the import, exactly as every
  // reader of this page does; the page reads them as bare globals, so they must EXIST as globals.
  const caps = globalThis as unknown as Record<string, unknown>;
  caps.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  caps.LOOM_CAPS_ACCOUNT = false;
  caps.LOOM_CAPS_DEVICES = false;
  caps.LOOM_CAPS_PAIRING = false;
  const page = await import(
    "../client/platform.relay.js?page=resume-decisions"
  ) as unknown as ResumePage;
  const T0 = 1_800_000_000_000;
  const wall = page.RESUME_REDIAL_MS;
  assertEquals(typeof wall, "number");
  // A PAGE THAT WAS NEVER HIDDEN HAS NOTHING TO JUDGE.
  assertEquals(page.resumeStep(null, false, true, T0), { act: "hold", hiddenFor: null });
  // THE SHORT ABSENCE: a tab switch must not cost a dial.
  assertEquals(page.resumeStep(T0, false, true, T0 + 2_000), { act: "hold", hiddenFor: 2_000 });
  // THE WALL IS THE WALL ITSELF: an absence exactly as long as trust allows is still trust.
  assertEquals(page.resumeStep(T0, false, true, T0 + wall), { act: "hold", hiddenFor: wall });
  // THE ZOMBIE, EXACTLY: gone longer than trust allows, no close seen, and a link that says ready. IT IS NOT
  // DIALLED AT ANY MORE (2026-10-28, card t20261028-042133-a642): a link that claims `ready` is ASKED, because
  // a blind teardown spends a handshake on a socket that may well be alive and a ping spends one message on a
  // socket that is not. `probeStep` below is what the answer means, and `resumeOnVisible` is where the act is
  // carried out - including the redial a silence ends in.
  assertEquals(page.resumeStep(T0, false, true, T0 + wall + 1), {
    act: "probe",
    hiddenFor: wall + 1,
  });
  // A CLOSE THE PAGE SAW, AND NOTHING DIALLING: THE PAGE DIALS (card a642, case (a), and the line this test
  // used to pin the other way). The old reason was "the peer's own reconnect is already handling it" - and
  // that is FALSE for a suspended page, which runs no ticker: the peer's reconnect ran and gave up inside the
  // suspension, which is the report both cards come from.
  assertEquals(page.resumeStep(T0, true, true, T0 + wall + 1), {
    act: "redial",
    hiddenFor: wall + 1,
  });
  // NOTHING HELD AND NOTHING DIALLING IS A DEAD LINK (card a642, case (b)) - the state a page that gave up
  // is in, and the one the old gate answered "hold" to because it read `up !== true` as a dial in flight.
  assertEquals(page.resumeStep(T0, false, false, T0 + wall + 1), {
    act: "redial",
    hiddenFor: wall + 1,
  });
  // AND THE ONE STATE THAT IS STILL A HOLD: A DIAL IN FLIGHT NOW. Its own deadline judges it
  // (`handshakeStep`), and tearing it down would spend the joins the relay counts.
  assertEquals(page.resumeStep(T0, false, false, T0 + wall + 1, true), {
    act: "hold",
    hiddenFor: wall + 1,
  });
});

/**
 * THE FOUR CASES OF CARD t20261028-042133-a642, WRITTEN AS FOUR CLAIMS BEFORE THE CODE WAS TOUCHED.
 *
 * THE REPORT THEY COME FROM (Xiaohu, 2026-10-28): lock the phone, come back to the open relay client, and
 * nothing arrives and nothing sends until the page is refreshed. The hole was here - `if (sawClose) return
 * hold` and `if (up !== true) return hold` - where BOTH inputs described a life that was already over. A
 * suspended page does not tick, so the peer's own reconnect can run and give up INSIDE the suspension: a
 * dial that died while the page was gone is not a dial in flight.
 *
 * (a) AND (b) ARE RED AGAINST THE CODE BEFORE THE FIX (both answered `hold`, where a page that must end up
 * with a working link has to dial). (c) and (d) pin what must NOT change: a dial that IS in flight is not
 * torn down, and a tab switch costs nothing.
 *
 * `dialing` IS THE FIFTH INPUT AND IT IS THE WHOLE DISTINCTION: true only while a dial is really being made
 * now (`dialingNow` in the page - a dial whose deadline ran out while the page was suspended is a dial that
 * DIED). The old signature had no way to say it, which is why `up !== true` was read as "a dial is in
 * flight" and every dead one looked like a live one.
 */
Deno.test("client: the four resume cases of card a642 - a close and a dead dial both dial, an in-flight one does not", async () => {
  const caps = globalThis as unknown as Record<string, unknown>;
  caps.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  caps.LOOM_CAPS_ACCOUNT = false;
  caps.LOOM_CAPS_DEVICES = false;
  caps.LOOM_CAPS_PAIRING = false;
  const page = await import(
    "../client/platform.relay.js?page=resume-a642"
  ) as unknown as ResumePage;
  const T0 = 1_800_000_000_000;
  const gone = 11_000;
  // (a) GONE LONGER THAN TRUST ALLOWS, A CLOSE SEEN, NOTHING DIALLING NOW: the page dials.
  assertEquals(page.resumeStep(T0, true, true, T0 + gone, false), {
    act: "redial",
    hiddenFor: gone,
  });
  // (b) NOTHING HELD AND NOTHING DIALLING: the link is dead by the predicate, and the page dials.
  assertEquals(page.resumeStep(T0, false, false, T0 + gone, false), {
    act: "redial",
    hiddenFor: gone,
  });
  // (c) A DIAL IN FLIGHT NOW: the existing reason to hold, and it stays - nothing is torn down.
  assertEquals(page.resumeStep(T0, true, false, T0 + gone, true), {
    act: "hold",
    hiddenFor: gone,
  });
  // (d) A GLANCE: a tab switch is not a suspension.
  assertEquals(page.resumeStep(T0, false, true, T0 + 2_000, false), {
    act: "hold",
    hiddenFor: 2_000,
  });
});

Deno.test(
  {
    name:
      "client: gone eleven seconds with a silent socket - the page asks, gets nothing, and joins on a fresh dial",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage("resume-redial-long");
      try {
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        // THE CLOCK IS READ AFTER THE PAGE RECORDED ITS OWN (2026-10-28). It used to be read BEFORE the fire, and
        // the page's `onVisibility` reads `Date.now()` again inside it, so `hiddenFor` was
        // `11_000 - (hiddenAt - at)` and the `>= 11_000` below held only when the two calls landed in the same
        // millisecond. Measured on this machine while another lane was running: 2 red runs in 3, at 10_999. The
        // number being pinned here is the absence, not the scheduler.
        const at = Date.now();
        // THE SERVER-DROPPED SOCKET: the device half is gone and NO close reaches the page - the zombie, held.
        rig.first.serverDrop();
        assertEquals(phase(), "ready", "the page still believes the link it came back to");
        assertEquals(FakeWebSocket.made.length, 1);
        // COMING BACK, eleven seconds later by the clock the test hands it. THE PAGE ASKS FIRST (2026-10-28,
        // card a642): a link that claims `ready` is neither trusted nor torn down - it is asked, with ONE
        // ping, and the answer decides.
        const step = rig.page.resumeOnVisible(at + 11_000);
        assertEquals(
          step.act,
          "probe",
          "a link that says ready is asked, not dialled at on a guess",
        );
        assertEquals(FakeWebSocket.made.length, 1, "and nothing is dialled while it asks");
        assertEquals(rig.first.texts, ["ping"], "one ping, on the socket the page came back to");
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
        assert(
          (probe().resume?.hiddenFor ?? 0) >= 11_000,
          "the probe names the absence it answered",
        );
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name: "client: a 2s absence does not redial - a tab switch costs nothing",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage("resume-redial-short");
      try {
        const at = Date.now();
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        rig.first.serverDrop();
        const step = rig.page.resumeOnVisible(at + 2_000);
        assertEquals(step.act, "hold");
        assertEquals(
          rig.first.closeCalled,
          false,
          "a short absence must not close a working socket",
        );
        assertEquals(FakeWebSocket.made.length, 1, "a short absence must not dial");
        assertEquals(probe().resume?.redialed, 0);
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
      const rig = await joinedPage("resume-redial-close");
      try {
        const at = Date.now();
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
        const step = rig.page.resumeOnVisible(at + 11_000);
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

Deno.test(
  {
    name:
      "client: a link that ANSWERS the resume ping is kept - nothing is dialled and nothing is torn down",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE OTHER HALF OF THE QUESTION (card a642's second lever, 2026-10-28). A page that comes back from a
      // suspension cannot tell a live socket from a zombie - but the RELAY can, and it answers a ping in its
      // own runtime. So the page asks, and an answer means the socket it left behind is a socket: it keeps it,
      // which costs one message, where the old blind redial cost a handshake.
      //
      // MUTANT THAT MUST FAIL HERE: a probe whose answer is ignored - i.e. one that dials whatever comes back.
      const rig = await joinedPage("resume-probe-pong");
      try {
        const at = Date.now();
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        rig.first.serverDrop();
        const step = rig.page.resumeOnVisible(at + 11_000);
        assertEquals(step.act, "probe");
        assertEquals(rig.first.texts, ["ping"], "the page asked, once, with one ping");
        // THE RELAY ANSWERS, the way its edge does: `pong`, in its own runtime, saying nothing about the
        // machine and everything about the link.
        rig.first.relaySays("pong");
        await until(() => probe().probe?.alive === true, 2000);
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
        Object.defineProperty(globalThis, "sessionStorage", {
          value: store,
          writable: true,
          configurable: true,
        });
        g.location = { origin: ORIGIN, search: "", pathname: "/" };
        g.WebSocket = FakeWebSocket;
        const { jwk } = await newLeaseKey();
        const deviceId = browserDeviceIdOfKey(RIG_DEVICE_KEY) ?? "";
        store.setItem(
          LEASE_KEY,
          await signClientLease(jwk, { account: "rig", deviceId, exp: Date.now() + 3_600_000 }),
        );
        const page = await import(
          "../client/platform.relay.js?page=resume-redial-noclient"
        ) as unknown as ResumePage;
        FakeWebSocket.made = [];
        doc.visibilityState = "hidden";
        doc.fire();
        const step = page.resumeOnVisible(Date.now() + 11_000);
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
        g.document = saved.document;
        g.location = saved.location;
        g.WebSocket = saved.WebSocket;
      }
    },
  },
);
