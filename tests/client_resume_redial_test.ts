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
  resumeStep(
    hiddenAt: number | null,
    sawClose: boolean,
    up: boolean,
    now: number,
  ): { act: string; hiddenFor: number | null };
  resumeOnVisible(now: number): { act: string; hiddenFor: number | null };
  startRemote(): void;
  onSaid(fn: (what: { ok: boolean }) => void): void;
}

interface Dial {
  resume?: { hiddenFor: number | null; redialed: number };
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
  send(data: Uint8Array | string): void {
    if (typeof data === "string") return; // the wire's only text is the heartbeat, and this rig's minutes are short
    if (this.intoDevice !== null) this.intoDevice(new Uint8Array(data));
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
  // THE ZOMBIE, EXACTLY: gone longer than trust allows, no close seen, and a link that says ready.
  assertEquals(page.resumeStep(T0, false, true, T0 + wall + 1), {
    act: "redial",
    hiddenFor: wall + 1,
  });
  // A CLOSE THE PAGE SAW: the peer's own reconnect - or an answer the absent window owns - is already
  // handling it, and a second teardown racing that would only spend the joins the relay counts.
  assertEquals(page.resumeStep(T0, true, true, T0 + wall + 1), {
    act: "hold",
    hiddenFor: wall + 1,
  });
  // NO HELD LINK TO DISTRUST: a dial in flight is the handshake deadline's case, a stopped link is the
  // absent window's, and no client at all is nothing.
  assertEquals(page.resumeStep(T0, false, false, T0 + wall + 1), {
    act: "hold",
    hiddenFor: wall + 1,
  });
});

Deno.test(
  {
    name:
      "client: gone eleven seconds with a silent socket - the page closes it, dials again, and joins",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage("resume-redial-long");
      try {
        const at = Date.now();
        rig.doc.visibilityState = "hidden";
        rig.doc.fire();
        // THE SERVER-DROPPED SOCKET: the device half is gone and NO close reaches the page - the zombie, held.
        rig.first.serverDrop();
        assertEquals(phase(), "ready", "the page still believes the link it came back to");
        assertEquals(FakeWebSocket.made.length, 1);
        // COMING BACK, eleven seconds later by the clock the test hands it.
        const step = rig.page.resumeOnVisible(at + 11_000);
        assertEquals(step.act, "redial");
        // THE TEARDOWN, ON THE OLD SOCKET: the page's own close, before anything else dials.
        assertEquals(
          rig.first.closeCalled,
          true,
          "the socket the page left behind was never closed",
        );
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
    name: "client: a close the page SAW during the absence stands the resume redial down",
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
        // exists to catch.
        rig.first.serverClose(DEVICE_GONE_CLOSE.code, DEVICE_GONE_CLOSE.reason);
        await until(() => phase() === "waiting", 2000);
        const step = rig.page.resumeOnVisible(at + 11_000);
        assertEquals(
          step.act,
          "hold",
          "a close the page saw is the peer's own reconnect to finish",
        );
        assertEquals(
          probe().resume?.redialed,
          0,
          "the resume path must not double-dial a recovering peer",
        );
        // AND THE PEER'S OWN RECONNECT DOES THE WORK: a second dial, inside its backoff, and the join.
        await until(() => FakeWebSocket.made.length >= 2);
        await until(() => FakeWebSocket.made[1].readyState === FakeWebSocket.OPEN);
        attachDevice(FakeWebSocket.made[1]);
        await onceOk(rig.page);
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
        assertEquals(step.act, "hold", "there is no held link to distrust");
        assertEquals(FakeWebSocket.made.length, 0, "and nothing dialled");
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
