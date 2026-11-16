/**
 * THE RELAY PAGE'S OWN RIG, IN ONE PLACE: A FAKE BROWSER, A REAL DEVICE, AND A PAGE THAT HAS JOINED.
 *
 * IT LIVES HERE BECAUSE A TEST ASKS THE PAGE ABOUT A LINK IT CANNOT SEE THROUGH (`tests/client_resume_redial_test.ts`).
 * IT USED TO BE TWO FILES: the other was `tests/client_shown_ack_test.ts`, which asked what the page says when a
 * message arrives - and that acknowledgement is deleted (2026-11-10, card t20261110-051705-1fd2), so the page now
 * says nothing. What still needs the same four things: a fake `document` (the page reads `visibilityState` and
 * registers listeners on it), a fake `WebSocket` global whose far half is the REAL device
 * (`deviceSessions` + `RelayStreams`, so every join is the protocol's own handshake), a lease the page can dial
 * with, and a join that has actually happened.
 *
 * THE ONE THING THIS RIG DOES THAT THE RELAY DOES IS COUNT: `FakeWebSocket.fromDevice` puts the relay's own
 * message number in front of every frame it hands the page (`relay/protocol.ts` `numberMessage`, card
 * t20261101-172149-c04c). A rig that delivered a bare frame would not be a relay the page can talk to.
 */

import { hkdfKey, runtimeAead } from "../../relay/crypto.ts";
import { deviceSessions } from "../../relay/device.ts";
import { newLeaseKey, signClientLease } from "../../relay/lease_issue.ts";
import { numberMessage } from "../../relay/protocol.ts";
import { browserDeviceIdOfKey } from "../../relay/peer_crypto.ts";
import { RIG_PORT } from "./relay_fakes.ts";
import { RelayStreams, type StreamHandler } from "../../relay/stream.ts";
import { countingBytes } from "./relay_fakes.ts";
import { DEVICE_KEY as RIG_DEVICE_KEY } from "./relay_peer_fakes.ts";

/** The relay's own name, which is also where this page is served from. */
export const ORIGIN = "https://relay.test";
export const LEASE_KEY = "loom.client.lease";
/** Where one machine's lease lives: `localStorage`, one key per device (card t20261031-194335-9947). */
export const leaseKeyFor = (device: string) => LEASE_KEY + ":" + device;

/** The page's own module, as much of it as the RIG needs: how long it waits for a link, and its join signal. */
export interface PageModule {
  LINK_PING_MS: number;
  onSaid(fn: (what: { ok?: unknown } | null) => void): void;
}

/** What `joinedPage` hands back: the page instance, and the three things a test drives it through. */
export interface JoinedPage<T> {
  readonly page: T & PageModule;
  readonly doc: FakeDocument;
  readonly first: FakeWebSocket;
  readonly putBack: () => void;
}
/** A DECISION THAT ARRIVES, OR THE WORD FOR WHY IT DID NOT - the rig's only clock is patience. */
export async function until(what: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("the rig waited " + ms + "ms and it never came");
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * THE PAGE'S OWN JOIN SIGNAL, for the one instance that registers the hearer.
 *
 * BOUNDED, AND NOT AS THE FIX FOR ANYTHING (card t20261031-202512-08e8). This promise used to have no patience
 * at all, so on the day the page stopped announcing the join it had just made, the test did not fail - it
 * waited, and `deno task check` never returned, which is how the repository came to be pushed with
 * `--no-verify`. THE BUG IS FIXED IN THE PAGE (`client/platform.relay.js` `dropRefusedClient`), and this is
 * only what makes a regression of it one red line in a log instead of a gate nobody can run.
 *
 * AND THE NUMBER IS THE PAGE'S OWN, not this rig's guess - the library's `a-wait-must-answer-for-its-budget`
 * asks every ceiling to answer for itself: `LINK_PING_MS` is the patience the page already declares for a link
 * to answer, and `+2_000` is the margin its neighbours in this file give the same class of event. The join it
 * waits for needs one handshake and at most one tick (`TICK_MS`, 1000), so a working page answers well inside
 * it, and a page that never announces cannot settle inside it at any load.
 */
export function onceOk(page: PageModule, ms = page.LINK_PING_MS + 2_000): Promise<void> {
  return new Promise((ok, fail) => {
    const backstop = setTimeout(
      () => fail(new Error("the page never said its join was ok, in " + ms + "ms")),
      ms,
    );
    page.onSaid((what) => {
      if (what && what.ok === true) {
        clearTimeout(backstop);
        ok();
      }
    });
  });
}

/**
 * THE MACHINE SAYS ONE THING: a real stream, opened by the device, with one chunk in it.
 *
 * IT IS A REAL FRAME RATHER THAN A FIXTURE'S IDEA OF ONE, which is the whole reason this helper exists: the page
 * cuts the relay's number off the frame and then hands the rest to the protocol's own reader, so a test that fed
 * it an invented body would be testing the refusal path instead of the acknowledgement. This goes through the
 * device's real session, seals under the real key, and arrives as exactly what loombot would have written.
 */
export function deviceSays(ws: FakeWebSocket, text: string): void {
  const streams = ws.streams;
  if (streams === null) throw new Error("that socket has no machine on it");
  const stream = streams.open();
  stream.write(new TextEncoder().encode(text));
}
/** A handler for the rig's device that does not care what arrives. */
export const SILENT: StreamHandler = { opened() {}, data() {}, closed() {}, reset() {} };

/**
 * THE REAL DEVICE, behind the fake socket: a real session and a real seam, saying hello FIRST (which is what
 * makes a device a device), and reading the peer's frames through the protocol's own counter. ONE random
 * stream for the machine, shared by every connection it makes - a device that reused a handshake nonce on
 * its second dial would be a device this end rightly refuses, and a rig that handed each attach a fresh
 * stream would fail for exactly that wrong reason.
 */
const rigRandom = countingBytes();

/**
 * ============ THE SAME DEVICE, WITH ITS HELLO WITHHELD (2026-11-07) ============
 *
 * `attachDevice` answers in the same call, which makes `joined` and `ready` one instant - and on the real relay
 * they are TWO MESSAGES: the relay's own ack (`{"peer":"joined"}`, delivered here with `relaySays`), then the
 * machine's hello, which is the handshake. Everything the page decides on the first of them cannot be measured
 * through a device that has already said the second, so this half returns the press that says it.
 *
 *     const hello = attachDeviceLater(ws);
 *     ws.relaySays(encodePeerAck());     // the page is at `joined` now, for as long as a test wants
 *     hello();                           // and now it is handshaken
 */
export function attachDeviceLater(ws: FakeWebSocket): () => void {
  const session = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey: RIG_DEVICE_KEY,
    port: RIG_PORT,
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
  ws.streams = streams;
  return () => ws.fromDevice(session.hello);
}

export function attachDevice(ws: FakeWebSocket): void {
  const session = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey: RIG_DEVICE_KEY,
    port: RIG_PORT,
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
  ws.streams = streams;
  ws.fromDevice(session.hello);
}

/**
 * THE DOCUMENT, WHICH IS A LISTENER LIST AND ONE STRING: `visibilitychange` is the only event this card
 * registers, and `visibilityState` is the only thing the handler reads off it.
 */
export class FakeDocument {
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
export class FakeStore {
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
export class FakeWebSocket {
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
  /** THE MACHINE ON THE OTHER END, when there is one: what `deviceSays` writes through. */
  streams: RelayStreams | null = null;
  /** How many messages the RELAY has handed this page, which is the count every acknowledgement names. */
  delivered = 0;

  bind(intoDevice: (bytes: Uint8Array) => void): void {
    this.intoDevice = intoDevice;
  }
  /**
   * ONE MESSAGE FROM THE DEVICE, CARRIED THE WAY THE RELAY CARRIES IT: with the relay's own number in front of it
   * (`relay/protocol.ts` `numberMessage`, card t20261101-172149-c04c). The page cuts those four bytes off to
   * acknowledge THAT message by id, so a rig that delivered the frame bare would be a relay the page cannot read.
   *
   * THE COUNT IS PER SOCKET AND STARTS AT 1, exactly as the object's own counter does (`object.ts`), because a
   * number means nothing across two connections: a page that reconnected is handed 1 again.
   */
  fromDevice(bytes: Uint8Array): void {
    this.deviceSeq += 1;
    this.delivered += 1;
    this.onmessage?.({ data: numberMessage(this.deviceSeq, bytes) });
  }
  /** The next number this socket will hand the page. */
  private deviceSeq = 0;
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
export async function joinedPage<T = PageModule>(fresh: string): Promise<JoinedPage<T>> {
  const doc = new FakeDocument();
  const store = new FakeStore();
  const g = globalThis as unknown as Record<string, unknown>;
  // `sessionStorage` IS AN ACCESSOR ON THE GLOBAL, and a plain assignment to it is a NO-OP (measured in this
  // run: the page went on reading Deno's own, empty, and took the no-lease branch) - so the hijack is a
  // descriptor replacement, and `putBack` puts the original descriptor back.
  const storeDescriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const localDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const saved = {
    document: g.document,
    location: g.location,
    WebSocket: g.WebSocket,
  };
  const putBack = () => {
    if (storeDescriptor !== undefined) {
      Object.defineProperty(globalThis, "sessionStorage", storeDescriptor);
    }
    if (localDescriptor !== undefined) {
      Object.defineProperty(globalThis, "localStorage", localDescriptor);
    }
    for (const key of Object.keys(saved)) {
      if (saved[key as keyof typeof saved] === undefined) delete g[key];
      else g[key] = saved[key as keyof typeof saved];
    }
  };
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_DEVICES = false;
  g.document = doc;
  // THE STORE IS THE BROWSER'S NOW, and it is `localStorage` (card t20261031-194335-9947): a lease is an
  // authorisation for the browser, shared by every tab, and the device it is for is in the ADDRESS.
  Object.defineProperty(globalThis, "localStorage", {
    value: store,
    writable: true,
    configurable: true,
  });
  g.WebSocket = FakeWebSocket;
  FakeWebSocket.made = [];
  // THE LEASE THE PAGE HOLDS, signed here and naming the key the rig's device presents - the two must
  // agree, which is what makes the handshake's pinning a fact the rig exercises rather than skips.
  const { jwk } = await newLeaseKey();
  const deviceId = browserDeviceIdOfKey(RIG_DEVICE_KEY, RIG_PORT) ?? "";
  const lease = await signClientLease(jwk, {
    account: "rig",
    deviceId,
    exp: Date.now() + 3_600_000,
  });
  // THE MACHINE IN THE ADDRESS, AND THE LEASE UNDER ITS OWN KEY. A rig that wrote the device into a store
  // would drive a page that no longer exists: the device is in NO store at all now.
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
  store.setItem(leaseKeyFor(deviceId), lease);
  // THE PAGE'S OWN MODULE, ONE FRESH INSTANCE PER RIG - and the specifier is built from THIS FILE's URL, because
  // a relative one would resolve against `tests/fixtures/` rather than against the page.
  const page = await import(
    new URL("../../client/platform.relay.js?page=" + fresh, import.meta.url).href
  ) as unknown as T & PageModule;
  // THE PAGE BOOTS THE WAY IT DOES IN A BROWSER: one call, and everything else rides it.
  (page as unknown as { startRemote(): void }).startRemote();
  await until(() => FakeWebSocket.made.length >= 1);
  const first = FakeWebSocket.made[0];
  await until(() => first.readyState === FakeWebSocket.OPEN);
  attachDevice(first);
  await onceOk(page);
  return { page, doc, first, putBack };
}
