/**
 * THE RELAY'S OWN TESTS: the Worker's five decisions and the object's four properties, none of which needs a
 * port, a Worker, or a sleep.
 *
 * The object is driven exactly as workerd drives it - a socket pair whose halves are connected to each other,
 * and a state object that hands arriving messages to `webSocketMessage` - so a frame "crossing the relay" is
 * a real message arriving at the other end of a socket rather than a method that was called. What that buys
 * is in the two tests that matter most here:
 *
 *   - WAKING THE OBJECT IS A NEW INSTANCE OVER THE SAME SOCKETS. Hibernation resets in-memory state, so this
 *     file builds a SECOND RelayDevice over the same host and asserts every browser keeps its id and
 *     traffic still routes. A version that held a socket or an id in a field passes every other test in
 *     this file and fails that one.
 *   - THE LOG IS CAPTURED AT `console`, not at an injected sink, because `say.ts` calls the global and the
 *     global is what Cloudflare keeps. So the claim "a key, a nonce, a payload and a cookie never reach a
 *     log" is asserted about the thing that would really be read.
 *
 * TWO KINDS OF TEST HERE ARE CROSS-MODULE ON PURPOSE: the ping/pong strings and the frame format
 * are contracts with `relay/client.ts` and `relay/protocol.ts`, and a relay that answered a string
 * loomd never sends would work perfectly in every test written only against the relay.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { RelayClient } from "../relay/client.ts";
import { deviceSessions } from "../relay/device.ts";
import {
  decodeFrame,
  decodePeerControl,
  DEVICE_GONE_CLOSE,
  encodeFrame,
  encodePeerControl,
  type Frame,
  MAX_JOINS_PER_MINUTE,
  MAX_PEER_MESSAGES_PER_SECOND,
  MAX_PEERS_PER_DEVICE,
  PEER_ID_BYTES,
  RELAY_SUBPROTOCOL,
  RelayProtocolError,
  tagMessage,
} from "../relay/protocol.ts";
import type { SessionHandler } from "../relay/stream.ts";
import { RELAY_PING, RELAY_PONG, RelayDevice } from "../relay/worker/object.ts";
import worker from "../relay/worker/index.ts";
import { CLIENT_SOCKET_PATH } from "../relay/worker/routing.ts";
import type { RelayEnv } from "../relay/worker/workerd.ts";
import { countingBytes, FakeTransport, RecordingAead } from "./fixtures/relay_fakes.ts";
import {
  bytesOf,
  catchingConsole,
  FakeHost,
  FakeNamespace,
  FakeRuntime,
  FakeSocket,
  handshake,
  hexOf,
  holderOf,
} from "./fixtures/relay_worker_fakes.ts";

// The relay's one host: every device is reached through it, with its id in the path.
const HOST = "relay.loombot.ai";
const DEVICE_KEY = new Uint8Array(32).fill(7);
import { signClientLease, signLease } from "../relay/lease_issue.ts";

// ENTITLEMENT IS PART OF THE WIRE NOW, so a dial that means to REACH an object must carry a lease exactly as a
// real loomd does - and the tests that offer something deliberately wrong still offer exactly that. One lease
// appended to the holder protocol string covers every dial in this file; `env()` below carries the public half,
// and a test that wants the unentitled answer drops the lease (see the lease suite for the refusals themselves).
const LEASE_JWK = JSON.parse(
  '{"kty":"OKP","crv":"Ed25519","d":"IdV4j1GAjNK4tRKBEjkidD6L2W2rGkwSa1-TFRgYW10","x":"O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY","key_ops":["sign"],"ext":true}',
) as JsonWebKey;
const LEASE_PUBLIC_KEY = "O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY";

// The device these tests are about, and a stranger who holds a key of their own. `holderOf(7)` is
// `DEVICE_KEY`'s holder, so the id below is the one that key makes.
const HOLDER = await holderOf(7);
const STRANGER = await holderOf(8);
const ID = HOLDER.id;
const KEY = new Uint8Array(32).fill(9);
/** Long enough that this suite never sees it expire, and signed by the key `env()` carries. */
const HOLDER_LEASE = await signLease(LEASE_JWK, {
  account: "test",
  deviceId: ID,
  exp: Date.now() + 86_400_000,
});
const OFFERED = HOLDER.offered + ", " + HOLDER_LEASE;

// THE PHONE'S OWN CREDENTIAL, signed by the same key under the other prefix - THE SAME BYTES a machine's
// lease is (`tests/relay_lease_test.ts` pins that), with only the prefix saying which door it opens.
const CLIENT_LEASE = await signClientLease(LEASE_JWK, {
  account: "test",
  deviceId: ID,
  exp: Date.now() + 86_400_000,
});
const CLIENT_OFFERED = RELAY_SUBPROTOCOL + ", " + CLIENT_LEASE;

const HANDLER: SessionHandler = { opened() {}, data() {}, closed() {}, reset() {}, cancelAll() {} };

function env(): RelayEnv {
  return {
    RELAY_DEVICE: new FakeNamespace({ fetch: () => new Response("stub") }),
    LEASE_PUBLIC_KEY,
  };
}

interface Rig {
  readonly object: RelayDevice;
  readonly host: FakeHost;
  readonly rt: FakeRuntime;
  /** Hand a request to the object and give back the end the test acts as. A refusal has no end. */
  connect(url: string, extra?: Record<string, string>): { res: Response; end: FakeSocket };
  /** The device's dial-out, offering the subprotocol a current loomd offers. */
  device(id?: string): { res: Response; end: FakeSocket };
  /** A browser's dial-in, offering what a paired phone offers. */
  browser(id?: string): { res: Response; end: FakeSocket };
  /** Hand a request to the object and give back only the answer - for the refusals. */
  ask(url: string, extra?: Record<string, string>): Response;
  /** A second object over the same host: what a wake looks like from the outside. */
  wake(): Rig;
}

function rig(): Rig {
  const host = new FakeHost();
  const rt = new FakeRuntime();
  const object = new RelayDevice(host, env(), rt);
  host.owner = object;
  return rigOver(object, host, rt);
}

/** The helpers a test acts through, every one of them going to THIS object and not to an earlier one. */
function rigOver(object: RelayDevice, host: FakeHost, rt: FakeRuntime): Rig {
  const self: Rig = {
    object,
    host,
    rt,
    connect(url, extra) {
      const pair = rt.pairs.length;
      const res = object.fetch(handshake(url, extra));
      if (rt.pairs.length === pair) {
        throw new Error("the relay refused " + url + " with " + res.status);
      }
      return { res, end: rt.pairs[rt.pairs.length - 1].client };
    },
    device(id) {
      return self.connect(deviceUrl(id), { "sec-websocket-protocol": OFFERED });
    },
    browser(id) {
      return self.connect(peerUrl(id), { "sec-websocket-protocol": OFFERED });
    },
    ask(url, extra) {
      return object.fetch(handshake(url, extra));
    },
    wake() {
      const next = new RelayDevice(host, env(), rt);
      host.owner = next;
      return rigOver(next, host, rt);
    },
  };
  return self;
}

/** The device's connection URL, in the one shape the relay has: the id is the first path segment. */
function deviceUrl(id = ID): string {
  return "https://" + HOST + "/d/" + id + "/device";
}

/** A peer's connection: the same origin and id, any path below it that is not the device's own. */
function peerUrl(id = ID, path = "/panel"): string {
  return "https://" + HOST + "/d/" + id + path;
}

/** One frame, as `protocol.ts` writes it - used where a test is about the wire and not about the pipe. */
function frame(streamId: number, counter: number, payload: string): Uint8Array {
  const bytes = new TextEncoder().encode(payload);
  return encodeFrame({ type: "data", streamId, counter, bytes } satisfies Frame);
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first, 0);
  out.set(second, first.length);
  return out;
}

/** A message with a browser's tag in front, as the device writes it. */
function tagged(peerId: number, message: Uint8Array): Uint8Array {
  return tagMessage(peerId, message);
}

/** The peer controls a socket received, in order: the relay's text about browsers and nothing else. */
function controlsOf(end: FakeSocket): { peer: string; id: number }[] {
  const out: { peer: string; id: number }[] = [];
  for (const message of end.received) {
    if (typeof message !== "string") continue;
    const control = decodePeerControl(message);
    if (control !== null) out.push(control);
  }
  return out;
}

/** The binary messages a socket received, as hex. */
function binariesOf(end: FakeSocket): string[] {
  return end.received.filter((m) => typeof m !== "string").map((m) => hexOf(m));
}

/** The id the relay gave the most recent browser, as the device was told it. */
function lastJoin(device: FakeSocket): number {
  const joins = controlsOf(device).filter((c) => c.peer === "join");
  return joins[joins.length - 1].id;
}

Deno.test("worker: the object registers the ping/pong pair at construction, before any socket exists", () => {
  const host = new FakeHost();
  const rt = new FakeRuntime();
  new RelayDevice(host, env(), rt);
  // ONCE, and it is the whole of property 2. A registration made inside `fetch` would pass every
  // behavioural test in this file and leave an idle object paying for its own heartbeat.
  assertEquals(rt.autoResponses, [{ request: RELAY_PING, response: RELAY_PONG }]);
  assertEquals(host.autoResponse, rt.autoResponses[0]);
});

Deno.test("worker: the ping the relay answers is the ping loomd really sends", () => {
  const transport = new FakeTransport();
  const now = { at: 0 };
  const client = new RelayClient({
    url: "wss://relay.loombot.dev/device",
    transport,
    session: deviceSessions({
      aead: new RecordingAead(),
      deriveKey: () => KEY,
      deviceKey: DEVICE_KEY,
      random: countingBytes(),
    }),
    handler: () => HANDLER,
    protocols: [RELAY_SUBPROTOCOL],
    log: () => {},
    now: () => now.at,
    random: () => 0.5,
    heartbeatMs: 1000,
    idleTimeoutMs: 3000,
  });
  client.connect();
  const conn = transport.open();
  for (let at = 1; at <= 2; at++) {
    now.at += 1000;
    client.tick();
  }
  // TWO CONTRACTS IN ONE ASSERTION: the probe loomd puts on the wire, and the string the runtime is told to
  // answer. Either side drifting makes the heartbeat a wake-up instead of a free answer.
  assert(
    conn.texts.includes(RELAY_PING),
    "loomd sent " + JSON.stringify(conn.texts) + " and the relay answers " +
      JSON.stringify(RELAY_PING),
  );
});

Deno.test("worker: a device is sent nothing until a browser joins, and then only the join", () => {
  // THE RELAY SENDS A DEVICE NO NAME. A device's address is the URL it dialled, with its id in the path, and
  // the relay has no other name to give, so the first text a device sees is about a browser.
  const r = rig();
  const device = r.device();
  assertEquals(device.end.received, []);
  r.browser();
  assertEquals(device.end.received.length, 1);
  // Read by loomd's own decoder, because the shape of every text on this channel is a contract with it.
  const control = decodePeerControl(String(device.end.received[0]));
  assertEquals(control?.peer, "join");
});

Deno.test("worker: a browser's message reaches the device with its tag in front, byte for byte", () => {
  const r = rig();
  const device = r.device();
  assertEquals(device.res.status, 101);
  const browser = r.browser();
  assertEquals(browser.res.status, 101);

  // THE JOIN, as exact text: this string is the contract with the device.
  const peerId = lastJoin(device.end);
  assertEquals(device.end.received[0], encodePeerControl({ peer: "join", id: peerId }));
  assertEquals(device.end.received[0], '{"peer":"join","id":' + peerId + "}");
  assert(peerId >= 1 && peerId <= 0xffffffff);

  const up = frame(1, 0, "upstream");
  browser.end.send(up);
  const got = bytesOf(device.end.received[1]);
  // EXACTLY PEER_ID_BYTES LONGER, the id big-endian, then the browser's own bytes untouched.
  assertEquals(got.length, up.length + PEER_ID_BYTES);
  assertEquals(hexOf(got.slice(0, PEER_ID_BYTES)), peerId.toString(16).padStart(8, "0"));
  assertEquals(hexOf(got.slice(PEER_ID_BYTES)), hexOf(up));
  assertEquals(hexOf(got), hexOf(tagged(peerId, up)));
});

Deno.test("worker: a device's message reaches only the browser it is tagged for, with the tag taken off", () => {
  const r = rig();
  const device = r.device();
  const browser = r.browser();
  const peerId = lastJoin(device.end);

  const hello = frame(2, 0, "hello");
  device.end.send(tagged(peerId, hello));
  // THE BROWSER'S WIRE IS UNCHANGED: what it receives is what the device meant, with no tag.
  assertEquals(browser.end.received.length, 1);
  assertEquals(hexOf(browser.end.received[0]), hexOf(hello));
  // AND THE TEXT THE DEVICE SENDS IS NOT FORWARDED as if it were a frame.
  device.end.send("not a peer control");
  assertEquals(browser.end.received.length, 1);
});

Deno.test("worker: message COUNT is preserved in both directions and each message is forwarded once", () => {
  const r = rig();
  const device = r.device();
  const browser = r.browser();
  const peerId = lastJoin(device.end);
  const before = { toDevice: device.end.received.length, toBrowser: browser.end.received.length };

  for (let n = 0; n < 50; n++) device.end.send(tagged(peerId, frame(2, n, "down-" + n)));
  for (let n = 0; n < 30; n++) browser.end.send(frame(1, n, "up-" + n));

  // 50 in, 50 out: the count is what the relay is billed for. 30 in, 30 out, and nothing else.
  assertEquals(browser.end.received.length - before.toBrowser, 50);
  assertEquals(device.end.received.length - before.toDevice, 30);
  for (let n = 0; n < 50; n++) {
    assertEquals(
      hexOf(browser.end.received[before.toBrowser + n]),
      hexOf(frame(2, n, "down-" + n)),
    );
  }
  for (let n = 0; n < 30; n++) {
    assertEquals(
      hexOf(device.end.received[before.toDevice + n]),
      hexOf(tagged(peerId, frame(1, n, "up-" + n))),
    );
  }
  // The relay's own words to the device: one join. It thought of nothing else.
  assertEquals(device.end.received.filter((m) => typeof m === "string").length, 1);
});

Deno.test("worker: one message stays one message, so a batch a sender made arrives whole", () => {
  const r = rig();
  const device = r.device();
  const browser = r.browser();
  const peerId = lastJoin(device.end);
  // A SENDER THAT BATCHED THREE FRAMES INTO ONE MESSAGE. The relay does not parse, so it forwards the
  // message ONCE - the batch survives the relay because the relay never looked at it.
  const batch = concat(concat(frame(2, 1, "a"), frame(2, 2, "b")), frame(2, 3, "c"));
  device.end.send(tagged(peerId, batch));
  assertEquals(browser.end.received.length, 1);
  assertEquals(hexOf(browser.end.received[0]), hexOf(batch));
  browser.end.send(batch);
  assertEquals(binariesOf(device.end).length, 1);
  assertEquals(binariesOf(device.end)[0], hexOf(tagged(peerId, batch)));
});

Deno.test("worker: two browsers at once each get their own id, and traffic never crosses", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const idA = lastJoin(device.end);
  const b = r.browser();
  const idB = lastJoin(device.end);
  assert(idA !== idB, "two live browsers share an id");
  assertEquals(controlsOf(device.end), [
    { peer: "join", id: idA },
    { peer: "join", id: idB },
  ]);

  a.end.send(frame(1, 0, "from-a"));
  b.end.send(frame(1, 0, "from-b"));
  assertEquals(binariesOf(device.end), [
    hexOf(tagged(idA, frame(1, 0, "from-a"))),
    hexOf(tagged(idB, frame(1, 0, "from-b"))),
  ]);

  device.end.send(tagged(idB, frame(2, 0, "to-b")));
  device.end.send(tagged(idA, frame(2, 0, "to-a")));
  assertEquals(binariesOf(a.end), [hexOf(frame(2, 0, "to-a"))]);
  assertEquals(binariesOf(b.end), [hexOf(frame(2, 0, "to-b"))]);
  // THE DEVICE'S SOCKET IS UNDISTURBED by a second browser arriving.
  assertEquals(device.end.closed, null);
  assertEquals(a.end.closed, null);
});

Deno.test("worker: a browser leaving tells the device once and touches nobody else", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const idA = lastJoin(device.end);
  const b = r.browser();
  const idB = lastJoin(device.end);
  const aReceived = a.end.received.length;

  b.end.close(1000, "the tab went away");
  assertEquals(controlsOf(device.end).slice(2), [{ peer: "leave", id: idB }]);
  assertEquals(device.end.closed, null);
  assertEquals(a.end.closed, null);
  assertEquals(a.end.received.length, aReceived);

  // A still works, both ways.
  a.end.send(frame(1, 1, "still-here"));
  assertEquals(binariesOf(device.end).pop(), hexOf(tagged(idA, frame(1, 1, "still-here"))));
  device.end.send(tagged(idA, frame(2, 1, "still-here-too")));
  assertEquals(binariesOf(a.end).pop(), hexOf(frame(2, 1, "still-here-too")));
});

Deno.test("worker: a browser arriving before the device is held, and is introduced when the device comes", () => {
  const r = rig();
  // NOT REFUSED: with no device the socket is accepted and kept, so a browser told "the device went away"
  // can redial at once without racing the device's own redial.
  const first = r.browser();
  const second = r.browser();
  assertEquals(first.res.status, 101);
  assertEquals(r.host.sockets.length, 2);
  assertEquals(first.end.closed, null);
  // A message it sends meanwhile has nowhere to go and is dropped; nothing is queued for later.
  first.end.send(frame(1, 0, "too-early"));

  const device = r.device();
  assertEquals(device.res.status, 101);
  const joins = controlsOf(device.end);
  assertEquals(joins.length, 2);
  assert(joins.every((c) => c.peer === "join"));
  assertEquals(joins[0].id !== joins[1].id, true);
  // The joins and nothing else; the early message was not delivered.
  assertEquals(device.end.received.length, 2);
  assertEquals(binariesOf(device.end), []);

  // And the held browsers now work like any other.
  device.end.send(tagged(joins[1].id, frame(2, 0, "hello")));
  assertEquals(binariesOf(second.end), [hexOf(frame(2, 0, "hello"))]);
  assertEquals(binariesOf(first.end), []);
  first.end.send(frame(1, 0, "now"));
  assertEquals(binariesOf(device.end), [hexOf(tagged(joins[0].id, frame(1, 0, "now")))]);

  // A browser arriving while the device is connected is introduced at once.
  r.browser();
  assertEquals(controlsOf(device.end).length, 3);
});

Deno.test("worker: the device leaving closes every browser with 4002, and the next one is held rather than refused", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const b = r.browser();
  device.end.close(1000, "the machine went away");
  for (const browser of [a, b]) {
    assertEquals(browser.end.closed, {
      code: DEVICE_GONE_CLOSE.code,
      reason: DEVICE_GONE_CLOSE.reason,
    });
  }
  assertEquals(DEVICE_GONE_CLOSE, { code: 4002, reason: "the device went away; dial again" });

  // THE REDIAL THAT RACES THE DEVICE'S OWN: accepted and held, and introduced when the device returns.
  const again = r.browser();
  assertEquals(again.res.status, 101);
  assertEquals(again.end.closed, null);
  const back = r.device();
  assertEquals(controlsOf(back.end).length, 1);
  assertEquals(controlsOf(back.end)[0].peer, "join");
});

Deno.test("worker: a second device replaces the first with 1000, and the held browsers are told 4002 and redial", () => {
  const r = rig();
  const first = r.device();
  const held = r.browser();
  const second = r.device();
  assertEquals(second.res.status, 101);
  assertEquals(first.end.closed?.code, 1000);
  assertEquals(held.end.closed?.code, DEVICE_GONE_CLOSE.code);
  // THE NEW DEVICE IS INTACT, was told of NO browser: the ones that were on the old
  // device are gone, and a leave for them would name sessions this device never had.
  assertEquals(second.end.readyState, 1);
  assertEquals(second.end.received.length, 0);

  // The browser redials and is joined to the new device.
  const redialled = r.browser();
  const peerId = lastJoin(second.end);
  // THE OLD DEVICE'S CLOSE EVENT, arriving late: a newer device is connected, so it is about nobody here.
  r.object.webSocketClose(r.rt.pairs[0].server, 1000);
  assertEquals(redialled.end.closed, null);
  second.end.send(tagged(peerId, frame(2, 0, "hello-again")));
  assertEquals(binariesOf(redialled.end), [hexOf(frame(2, 0, "hello-again"))]);
  // Nothing the old device says still routes.
  first.end.send(tagged(peerId, frame(2, 1, "from-the-dead")));
  assertEquals(binariesOf(redialled.end).length, 1);
});

Deno.test("worker: the client's socket arrives as a browser, on one of the same eight places", () => {
  const r = rig();
  // A DEVICE HAS TO BE THERE for a browser to be introduced to, exactly as for a phone's tunnel.
  const device = r.device();
  const client = r.connect("https://" + HOST + CLIENT_SOCKET_PATH, {
    "sec-websocket-protocol": CLIENT_OFFERED,
  });
  assertEquals(client.res.status, 101);
  // THE DEVICE IS TOLD A BROWSER JOINED, the same `join` a phone's panel tunnel produces - and there is no
  // difference to have: this path named no device at all, and the edge had already picked this object.
  assertEquals(controlsOf(device.end).filter((c) => c.peer === "join").length, 1);
  // AND IT SPENDS ONE OF THE SAME EIGHT PLACES (owner, 2026-10-17; the measurement is in `object.ts`
  // `browserArrives`): fill the device with the client's own sockets and the ninth is the ninth's 503.
  for (let n = 1; n < MAX_PEERS_PER_DEVICE; n++) {
    r.connect("https://" + HOST + CLIENT_SOCKET_PATH, { "sec-websocket-protocol": CLIENT_OFFERED });
  }
  assertEquals(
    r.ask("https://" + HOST + CLIENT_SOCKET_PATH, { "sec-websocket-protocol": CLIENT_OFFERED })
      .status,
    503,
  );
});

Deno.test("worker: the ninth browser is refused with 503 and a place frees when one leaves", () => {
  const r = rig();
  r.device();
  const browsers = [];
  for (let n = 0; n < MAX_PEERS_PER_DEVICE; n++) browsers.push(r.browser());
  const refused = r.ask(peerUrl(), { "sec-websocket-protocol": OFFERED });
  assertEquals(refused.status, 503);
  assertEquals(r.host.sockets.length, 1 + MAX_PEERS_PER_DEVICE);
  browsers[3].end.close(1000, "gone");
  assertEquals(r.ask(peerUrl(), { "sec-websocket-protocol": OFFERED }).status, 101);
});

Deno.test("worker: a device must offer the wire's subprotocol, and every 101 echoes it and only it", async () => {
  const r = rig();
  // A holder of the key that offers only its token speaks no wire this relay carries.
  const tokenOnly = "loom-admit." + HOLDER.token;
  const old = r.ask(deviceUrl(), { "sec-websocket-protocol": tokenOnly });
  assertEquals(old.status, 426);
  assert((await old.text()).includes("update loomd and restart it"), "the body names the problem");
  assertEquals(r.host.sockets.length, 0);
  assertEquals(r.rt.pairs.length, 0);
  // A different wire is not this one.
  const older = "loom-relay.1, " + tokenOnly;
  assertEquals(r.ask(deviceUrl(), { "sec-websocket-protocol": older }).status, 426);

  // Offered among others, the way a client may list several.
  const ok = r.connect(deviceUrl(), {
    "sec-websocket-protocol": "other, " + OFFERED,
  });
  assertEquals(ok.res.status, 101);
  assertEquals(ok.res.headers.get("sec-websocket-protocol"), RELAY_SUBPROTOCOL);
  assertEquals(r.rt.upgrade?.subprotocol, RELAY_SUBPROTOCOL);
  // A browser offers the same two and is echoed the same one: a client that offers subprotocols fails the
  // handshake when the server names none, and the token is never sent back to anyone.
  const browser = r.browser();
  assertEquals(browser.res.headers.get("sec-websocket-protocol"), RELAY_SUBPROTOCOL);
  assertEquals(r.rt.upgrade?.subprotocol, RELAY_SUBPROTOCOL);
  for (const answer of [ok.res, browser.res]) {
    const echoed = [...answer.headers.values()].join("\n");
    assert(!echoed.includes(HOLDER.token), "the token came back in a response header");
  }
});

Deno.test("worker: a device message that names no live browser is dropped, and nothing breaks", () => {
  const r = rig();
  const device = r.device();
  const browser = r.browser();
  const peerId = lastJoin(device.end);
  const sockets = r.host.sockets.length;

  device.end.send(tagged(peerId + 1, frame(2, 0, "unknown-id")));
  device.end.send(new Uint8Array([1, 2]));
  device.end.send(new Uint8Array(PEER_ID_BYTES + 3));
  device.end.send(encodePeerControl({ peer: "drop", id: peerId + 1 }));
  device.end.send(encodePeerControl({ peer: "join", id: peerId }));
  assertEquals(browser.end.received.length, 0);
  assertEquals(browser.end.closed, null);
  assertEquals(r.host.sockets.length, sockets);

  // AND AN ID THAT WAS LIVE AND HAS GONE.
  browser.end.close(1000, "gone");
  device.end.send(tagged(peerId, frame(2, 1, "late")));
  assertEquals(browser.end.received.length, 0);
  assertEquals(device.end.closed, null);
});

Deno.test("worker: a drop closes that one browser, and the device is not told it left", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const idA = lastJoin(device.end);
  const b = r.browser();
  device.end.send(encodePeerControl({ peer: "drop", id: idA }));
  assertEquals(a.end.closed?.code, 1008);
  assertEquals(b.end.closed, null);
  assertEquals(device.end.closed, null);
  // THE DEVICE ENDED IT, so the close event of that socket is not a leave to announce.
  assertEquals(controlsOf(device.end).filter((c) => c.peer === "leave"), []);
  // And nothing that browser says afterwards is forwarded.
  const sent = device.end.received.length;
  a.end.send(frame(1, 0, "after-the-drop"));
  assertEquals(device.end.received.length, sent);
});

Deno.test("worker: a browser cannot speak as the relay - its text is not forwarded", () => {
  const r = rig();
  const device = r.device();
  const browser = r.browser();
  const before = device.end.received.length;
  browser.end.send(encodePeerControl({ peer: "drop", id: lastJoin(device.end) }));
  browser.end.send("anything");
  assertEquals(device.end.received.length, before);
});

Deno.test("worker: waking the object is a new instance over the same sockets, and every browser keeps its id", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const idA = lastJoin(device.end);
  const b = r.browser();
  const idB = lastJoin(device.end);
  // WHAT IS ATTACHED: a browser's id and nothing else; the device's socket needs nothing.
  const attached = r.host.sockets.map((s) => s.deserializeAttachment());
  assertEquals(attached, [null, { id: idA }, { id: idB }]);

  // HIBERNATION, as far as a test can be it: the runtime throws the object away and builds a new one over
  // the state the sockets live in. Anything this object kept in a FIELD is gone here; getWebSockets() and
  // the attachments are not, which is why every handler asks them.
  const woken = r.wake();
  a.end.send(frame(1, 0, "after-the-sleep"));
  device.end.send(tagged(idB, frame(2, 0, "down-after-the-sleep")));
  assertEquals(binariesOf(device.end).pop(), hexOf(tagged(idA, frame(1, 0, "after-the-sleep"))));
  assertEquals(binariesOf(b.end), [hexOf(frame(2, 0, "down-after-the-sleep"))]);
  b.end.close(1000, "gone");
  assertEquals(controlsOf(device.end).pop(), { peer: "leave", id: idB });
  // A browser that arrives after the wake cannot be given an id a live one holds.
  woken.browser();
  assertEquals(woken.host.sockets.length, 3);
  assert(![idA, idB].includes(lastJoin(device.end)));
});

Deno.test("worker: the frames this relay forwards cannot be batched by it, and here is the measurement", () => {
  // PROPERTY 4's honest half. `protocol.ts` says one WebSocket message is one frame, and the receiver
  // CHECKS: a message carrying a second frame is refused `FRAME_TRAILING` rather than misparsed. So a
  // relay that fused two frames into one message would break both ends, and the batching decision belongs
  // to the sender. Measured here rather than asserted in prose.
  const two = concat(frame(2, 0, "one"), frame(2, 1, "two"));
  const refused = assertThrows(() => decodeFrame(two), RelayProtocolError);
  assertEquals(refused.code, "FRAME_TRAILING");
  // The relay's own copy of that message is untouched, which is the property it CAN keep.
  const one = frame(2, 0, "one");
  assertEquals(hexOf(decodeFrame(one).bytes), hexOf(new TextEncoder().encode("one")));
});

Deno.test("worker: the one path shape routes the same on the relay's host and on 127.0.0.1", () => {
  const r = rig();
  // `wrangler dev` serves everything from 127.0.0.1, and the deployed relay is one host with every device's
  // id in the path. Both are `/d/<id>/...`, so the host a request arrived on decides nothing - and this test
  // is what makes the local rig evidence about the DEPLOYED relay rather than about a shape only the rig uses.
  //
  // IT EXISTS BECAUSE THE RIG CAUGHT IT: a version that read the role off the WHOLE path saw "/d/<id>/device"
  // and took the device for a browser, which no in-process test that handed over only "/device" could see.
  const offered = { "sec-websocket-protocol": OFFERED };
  const device = r.connect("http://127.0.0.1:8787/d/" + ID + "/device", offered);
  const peer = r.connect("http://127.0.0.1:8787/d/" + ID + "/panel", offered);
  device.end.send(tagged(lastJoin(device.end), frame(2, 0, "hello")));
  assertEquals(peer.end.received.length, 1);

  // THE DEPLOYED HOST, the same two roles over the same object.
  const deployed = rig();
  const dDevice = deployed.device();
  const dPeer = deployed.browser();
  dDevice.end.send(tagged(lastJoin(dDevice.end), frame(2, 0, "hello")));
  assertEquals(dPeer.end.received.length, 1);
});

/** The Worker's environment around a namespace that records every question it is asked. */
function siteOf(namespace: FakeNamespace): RelayEnv {
  return { RELAY_DEVICE: namespace, LEASE_PUBLIC_KEY };
}

const OFFER = { "sec-websocket-protocol": OFFERED };

Deno.test("worker: an ordinary request is refused at the edge and never reaches an object", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const site = siteOf(namespace);
  // EVERY PATH BELOW A DEVICE IS THE TUNNEL'S AND NOTHING ELSE (card t20261015-152157-drop, second move):
  // the client's documents moved to the ROOT of a host of their own, so a non-upgrade at `/d/<id>/...` is
  // the 426 it has always been, however the path is spelled.
  for (const path of ["/d/" + ID + "/panel", "/d/" + ID + "/", "/d/" + ID + "/a/s1"]) {
    const plain = await worker.fetch(new Request("https://" + HOST + path), site);
    assertEquals(plain.status, 426, path + " is the tunnel's, so a non-upgrade there is a 426");
  }
  // THE BARE FORM NAMES A DEVICE AND NO PATH BELOW IT, which is not a shape the router reads
  // (`routing.ts` `routeOf` wants a fourth segment): a 404, and no longer the client's address either.
  assertEquals((await worker.fetch(new Request("https://" + HOST + "/d/" + ID), site)).status, 404);
  // AND THE ARTIFACT'S DOCUMENTS ARE NOT THE EDGE'S ANY MORE, NOR IS THE WORKER THEY NEEDED. `/a/<id>` and
  // `/settings` were `clientAnswer` rendering `remote_assets.json` until the OLD PATH WAS RETIRED
  // (2026-10-17): the page they carried held a tunnel and registered the service worker this edge served, so
  // the page and the worker were one retirement. What answers these paths now is the URL rule at the end of
  // this test -- this relay routes by device id, and none of them names a device -- and the page that
  // replaced them is at `/client/`, which reads the asset binding this fake environment does not have
  // (`tests/relay_migration_test.ts` drives that route with a binding that answers one file).
  for (const path of ["/a/s1", "/settings", "/__loom/sw.js"]) {
    const gone = await worker.fetch(new Request("https://" + HOST + path), site);
    assertEquals(gone.status, 404, path + ": " + await gone.text());
  }
  // AND THE ROOT IS NOT ONE OF THOSE ANY MORE, because it is the address the ACCOUNT hands out:
  // `apps/loom-account/src/clients.ts` `phoneLink` is `RELAY_ORIGIN + "/?ticket=" + ticket`, so THE ONE
  // LINK A PERSON FOLLOWS lands here. It is a WAY IN and not a document - a redirect to `/client/` with the
  // query string kept - and that it reads NO FILE is the point: this environment has no asset layer at all,
  // so the way in is answerable where the page's bytes are not.
  const wayIn = await worker.fetch(new Request("https://" + HOST + "/?ticket=one"), site);
  assertEquals(
    wayIn.status,
    307,
    "the account's own link is not the way in: " + await wayIn.text(),
  );
  assertEquals(wayIn.headers.get("location"), "https://" + HOST + "/client/?ticket=one");
  assertEquals(namespace.asked, [], "a page must not wake an object");
  assertEquals(namespace.asked, []);
  assertEquals(namespace.got, []);
});

Deno.test("worker: the device id in the URL picks the object, and a URL with no device is a 404", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const site = siteOf(namespace);
  const routed = await worker.fetch(handshake(deviceUrl(), OFFER), site);
  assertEquals(routed.status, 200);
  assertEquals(namespace.asked, [ID]);
  assertEquals(namespace.got, [ID]);

  // THE ID IS IN THE PATH AND NOWHERE ELSE. A host that carries it names no device - `<id>.relay.loombot.ai`
  // has neither a DNS record nor a certificate - and the id rule refuses `%2e%2e` and a 64-byte segment
  // here rather than at `idFromName`. A path that names no device at all names nothing either -- UNLESS it
  // is one of the client's OWN, which the test above asserts: the client's documents are the ROOT paths
  // now (`/`, `/a/<id>`, `/settings`), and nothing below `/d/` is a document any more.
  for (
    const url of [
      "https://" + ID + "." + HOST + "/device",
      "https://" + HOST + "/d/%2e%2e/device",
      "https://" + HOST + "/d/" + "a".repeat(64) + "/device",
      "https://" + HOST + "/x/" + ID + "/device",
      "https://" + HOST + "/device",
    ]
  ) {
    assertEquals((await worker.fetch(handshake(url, OFFER), site)).status, 404, url);
  }
  assertEquals(namespace.asked, [ID]);

  // THE HOST IS NOT READ: the same key written on another host is the same device, which is what lets
  // `wrangler dev` on 127.0.0.1 stand in for the deployed relay.
  const local = await worker.fetch(
    handshake("http://127.0.0.1:8787/d/" + ID + "/device", OFFER),
    site,
  );
  assertEquals(local.status, 200);
  assertEquals(namespace.asked, [ID, ID]);
});

Deno.test("worker: the DEVICE'S door is unchanged - its own key, its own lease", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const site = siteOf(namespace);
  const forged = "A".repeat(43);
  const cases: { what: string; url: string; header: string | null; admitted: boolean }[] = [
    { what: "no header at all", url: deviceUrl(), header: null, admitted: false },
    { what: "the wire and no token", url: deviceUrl(), header: RELAY_SUBPROTOCOL, admitted: false },
    {
      what: "a token that is not one",
      url: deviceUrl(),
      header: RELAY_SUBPROTOCOL + ", loom-admit.not-a-token",
      admitted: false,
    },
    {
      what: "a token of the right shape that hashes to some other id",
      url: deviceUrl(),
      header: RELAY_SUBPROTOCOL + ", loom-admit." + forged,
      admitted: false,
    },
    {
      what: "the stranger's own token, on this device",
      url: deviceUrl(),
      header: STRANGER.offered,
      admitted: false,
    },
    {
      what: "two tokens, one of them the right one",
      url: deviceUrl(),
      header: OFFERED + ", loom-admit." + STRANGER.token,
      admitted: false,
    },
    {
      what: "this device's token used on another device's id",
      url: deviceUrl(STRANGER.id),
      header: OFFERED,
      admitted: false,
    },
    {
      // THE SPLIT, FROM THE DEVICE'S SIDE: a phone's lease is a perfectly good statement signed by the same
      // key, and it is NOT a way onto /device - the prefix is the door.
      what: "a CLIENT lease on the device's own path",
      url: deviceUrl(),
      header: RELAY_SUBPROTOCOL + ", " + CLIENT_LEASE,
      admitted: false,
    },
    { what: "the holder's token on /device", url: deviceUrl(), header: OFFERED, admitted: true },
    {
      what: "the holder's token, local shape, device",
      url: "http://127.0.0.1:8787/d/" + ID + "/device",
      header: OFFERED,
      admitted: true,
    },
  ];
  const refusedBodies = new Set<string>();
  let admitted = 0;
  for (const one of cases) {
    const asked = namespace.asked.length;
    const res = await worker.fetch(
      handshake(one.url, one.header === null ? {} : { "sec-websocket-protocol": one.header }),
      site,
    );
    if (one.admitted) {
      admitted += 1;
      assertEquals(res.status, 200, one.what);
      assertEquals(namespace.asked.length, asked + 1, one.what);
      continue;
    }
    assertEquals(res.status, 403, one.what);
    // THE OBJECT WAS NEVER ASKED FOR: not woken, not even named. That is the whole point of checking here.
    assertEquals(namespace.asked.length, asked, one.what + " reached idFromName");
    const body = await res.text();
    refusedBodies.add(body);
    assertEquals(res.headers.get("sec-websocket-protocol"), null, one.what);
    // Nothing the client sent is in what it is told, so a refusal is not an oracle for any of it.
    for (
      const echoed of [
        ID,
        STRANGER.id,
        HOLDER.token,
        STRANGER.token,
        forged,
        "not-a-token",
        "loom-admit",
        RELAY_SUBPROTOCOL,
        CLIENT_LEASE.slice(0, 40),
      ]
    ) {
      assert(!body.includes(echoed), one.what + ": the refusal quoted " + echoed + ": " + body);
    }
  }
  assert(admitted === 2, "the matrix lost its admitted cases");
  assertEquals(namespace.got.length, admitted);
  assertEquals(namespace.asked.length, admitted);
  // ONE ANSWER for every reason, byte for byte, and it names the rule.
  assertEquals(refusedBodies.size, 1);
  assert([...refusedBodies][0].includes("admits only holders of the device's key"));
});

/**
 * THE OTHER DOOR, AND THE WHOLE POINT OF THE SECOND PREFIX: what is not `/device` is the client's, and it
 * wants a CLIENT lease. A phone that offers exactly what a paired phone used to offer - the device's own
 * admission token and the device's lease - is refused, because the device key is not a credential here any
 * more. The relay holds nothing and looks nothing up: a lease is refused for the four ways it can be wrong
 * (missing, mis-signed, for another device, expired) and accepted for the one way it can be right.
 *
 * AND THE CLASS IS THE OTHER HALF OF THE SAME DOOR (owner, 2026-10-17): a lease admits a NAMED CLASS of paths
 * - `relay/worker/routing.ts`'s `isClientPath`, the panel tunnel and a session's socket - so a path below the
 * device that is outside it is refused with the SAME bytes and no signature check. This matrix used to admit
 * `/v1/chat` with a live lease; that is the reading the owner narrowed, and the case below is now a refusal.
 */
/**
 * THE CLIENT'S OWN SOCKET: the ONE path at this edge that DERIVES a device instead of reading one out of the
 * URL (`relay/worker/index.ts` `clientSocket`).
 *
 * The design's client is a page served from the relay's own name, and it dials its socket at that same name
 * (`routing.ts` `CLIENT_SOCKET_PATH`), so the URL carries no id for the edge to route by. The signed lease is
 * what names the machine, and the signature is what makes that name a fact rather than a claim.
 *
 * EVERYTHING THE OTHER CLIENT PATHS PIN IS PINNED HERE TOO, with one case replaced: a lease for ANOTHER device
 * is not a case here, because there is no id in the URL for it to disagree with. What takes its place is a
 * lease naming something this relay does not route by - the id arrives in a payload rather than as a URL
 * segment, so the rule `routeOf` applies to a segment has to be applied by hand.
 */
Deno.test("worker: the client's socket names no device, so the LEASE names one - and only a lease does", async () => {
  const url = "https://" + HOST + CLIENT_SOCKET_PATH;
  // THE UPGRADE COMES FIRST, as it does on every path: a plain GET here learns exactly what a plain GET at
  // the panel learns, and no object is woken for either.
  const plain = new FakeNamespace({ fetch: () => new Response("stub") });
  assertEquals((await worker.fetch(new Request(url), siteOf(plain))).status, 426);
  assertEquals(plain.asked, []);
  assertEquals(plain.got, []);
  // A LIVE CLIENT LEASE ON A URL THAT NAMES NO MACHINE: admitted, and the object it picks is the one the LEASE
  // named - which is the whole of what this path does differently.
  const welcome = new FakeNamespace({ fetch: () => new Response("stub") });
  assertEquals(
    (await worker.fetch(
      handshake(url, { "sec-websocket-protocol": CLIENT_OFFERED }),
      siteOf(welcome),
    ))
      .status,
    200,
  );
  assertEquals(welcome.asked, [ID]);
  assertEquals(welcome.got, [ID]);
  // AND A HOLDER OF BOTH LEASES IS NOT CONFUSED BY ITS OWN MACHINE LEASE: each path reads only its own prefix
  // (`relay/lease.ts` `offeredValue`), so a list may carry both and only the client's matters here.
  const both = new FakeNamespace({ fetch: () => new Response("stub") });
  assertEquals(
    (await worker.fetch(
      handshake(url, {
        "sec-websocket-protocol": RELAY_SUBPROTOCOL + ", " + HOLDER_LEASE + ", " + CLIENT_LEASE,
      }),
      siteOf(both),
    )).status,
    200,
  );
  assertEquals(both.asked, [ID]);
  // EVERY WAY OF HAVING NO LEASE IS ONE ANSWER, and the reference is the SAME refusal on the panel path: the
  // bytes are the property, because a prober must not be able to ask which path or which half was wrong.
  const other = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const foreignKey = await crypto.subtle.exportKey("jwk", other.privateKey);
  const forged = await signClientLease(foreignKey, {
    account: "test",
    deviceId: ID,
    exp: Date.now() + 86_400_000,
  });
  const expired = await signClientLease(LEASE_JWK, {
    account: "test",
    deviceId: ID,
    exp: Date.now() - 1,
  });
  const notAnId = await signClientLease(LEASE_JWK, {
    account: "test",
    deviceId: "not-a-device-id",
    exp: Date.now() + 86_400_000,
  });
  const cases: { what: string; header: string | null }[] = [
    { what: "no header at all", header: null },
    { what: "the wire and no credential", header: RELAY_SUBPROTOCOL },
    {
      what: "a MACHINE lease under the other prefix",
      header: RELAY_SUBPROTOCOL + ", " + HOLDER_LEASE,
    },
    { what: "a client lease nobody signed", header: RELAY_SUBPROTOCOL + ", " + forged },
    { what: "a client lease that has run out", header: RELAY_SUBPROTOCOL + ", " + expired },
    {
      // REFUSED BY THE READER RATHER THAN BY THIS BRANCH (`relay/lease.ts` `commonFields`: a device id is
      // `/^[0-9a-f]{32}$/` before anything can route by it), which is why this edge has no second copy of that
      // rule. The case is here because this is the id that reaches `idFromName`, and what may reach it is a
      // property of this door.
      what: "a signed lease naming something that is not a device id",
      header: RELAY_SUBPROTOCOL + ", " + notAnId,
    },
  ];
  const reference = await (await worker.fetch(
    handshake(peerUrl(), {}),
    siteOf(new FakeNamespace({ fetch: () => new Response("stub") })),
  )).text();
  for (const one of cases) {
    const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
    const asked = handshake(
      url,
      one.header === null ? {} : { "sec-websocket-protocol": one.header },
    );
    const res = await worker.fetch(asked, siteOf(namespace));
    assertEquals(res.status, 403, one.what);
    assertEquals(
      await res.text(),
      reference,
      one.what + ": the refusal must be the panel's own bytes",
    );
    assertEquals(namespace.asked, [], one.what + ": a refusal must wake nothing");
  }
});

Deno.test("worker: every other path wants a CLIENT lease, and a device key is not one", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const site = siteOf(namespace);
  const other = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const foreignKey = await crypto.subtle.exportKey("jwk", other.privateKey);
  const foreign = await signClientLease(foreignKey, {
    account: "test",
    deviceId: ID,
    exp: Date.now() + 86_400_000,
  });
  const expired = await signClientLease(LEASE_JWK, {
    account: "test",
    deviceId: ID,
    exp: Date.now() - 1,
  });
  const elsewhere = await signClientLease(LEASE_JWK, {
    account: "test",
    deviceId: STRANGER.id,
    exp: Date.now() + 86_400_000,
  });
  const cases: { what: string; url: string; header: string | null; admitted: boolean }[] = [
    { what: "no header at all", url: peerUrl(), header: null, admitted: false },
    {
      what: "the wire and no credential",
      url: peerUrl(),
      header: RELAY_SUBPROTOCOL,
      admitted: false,
    },
    {
      what: "EXACTLY WHAT A PAIRED PHONE USED TO OFFER: the device's token and the device's lease",
      url: peerUrl(),
      header: OFFERED,
      admitted: false,
    },
    { what: "the device's token alone", url: peerUrl(), header: HOLDER.offered, admitted: false },
    {
      what: "a MACHINE lease under the other prefix",
      url: peerUrl(),
      header: RELAY_SUBPROTOCOL + ", " + HOLDER_LEASE,
      admitted: false,
    },
    {
      what: "a client lease nobody signed",
      url: peerUrl(),
      header: RELAY_SUBPROTOCOL + ", " + foreign,
      admitted: false,
    },
    {
      what: "a client lease that has run out",
      url: peerUrl(),
      header: RELAY_SUBPROTOCOL + ", " + expired,
      admitted: false,
    },
    {
      what: "a client lease for ANOTHER device",
      url: peerUrl(),
      header: RELAY_SUBPROTOCOL + ", " + elsewhere,
      admitted: false,
    },
    {
      what: "a client lease used on the other device's id",
      url: peerUrl(STRANGER.id),
      header: CLIENT_OFFERED,
      admitted: false,
    },
    {
      what: "a client lease for this device",
      url: peerUrl(),
      header: CLIENT_OFFERED,
      admitted: true,
    },
    {
      what: "a client lease on the local shape, where wrangler dev serves",
      url: "http://127.0.0.1:8787/d/" + ID + "/panel",
      header: CLIENT_OFFERED,
      admitted: true,
    },
    {
      what:
        "a client lease on a LOOMD path OUTSIDE the class - /v1/chat is not the client's to dial",
      url: peerUrl(ID, "/v1/chat"),
      header: CLIENT_OFFERED,
      admitted: false,
    },
  ];
  const refusedBodies = new Set<string>();
  let admitted = 0;
  for (const one of cases) {
    const asked = namespace.asked.length;
    const res = await worker.fetch(
      handshake(one.url, one.header === null ? {} : { "sec-websocket-protocol": one.header }),
      site,
    );
    if (one.admitted) {
      admitted += 1;
      assertEquals(res.status, 200, one.what);
      assertEquals(namespace.asked.length, asked + 1, one.what);
      continue;
    }
    assertEquals(res.status, 403, one.what);
    assertEquals(namespace.asked.length, asked, one.what + " reached idFromName");
    const body = await res.text();
    refusedBodies.add(body);
    for (
      const echoed of [
        ID,
        STRANGER.id,
        HOLDER.token,
        CLIENT_LEASE.slice(0, 40),
      ]
    ) {
      assert(!body.includes(echoed), one.what + ": the refusal quoted " + echoed + ": " + body);
    }
  }
  assert(admitted === 2, "the matrix lost its admitted cases");
  assertEquals(refusedBodies.size, 1, "every refusal is the same bytes");
  assert([...refusedBodies][0].includes("no client lease for this device"));
});

/**
 * THE SECOND READING: A LEASE WHOSE SENTENCE ALSO MEANS "MAY OPEN A SOCKET ON THIS DEVICE".
 *
 * The owner decided there is NO NEW CREDENTIAL - one signature, one expiry, one statement,
 * two entitlements - so nothing about the edge's check changed to receive the second reading. That is
 * exactly why it needs a test of its own: nothing about the check CHANGED to receive the second reading, so
 * what admits a socket is a rule rather than a coincidence only when a test says so. The design said as much
 * itself (§5 Phase 1 of docs/pairing-account-binding-and-the-client-channel.md: "nothing in this document
 * should be read as saying the second reading already works"), and the two rigs that pinned the check before
 * today - this file's own panel-path matrix, and `relay/peer/dev_check.ts` against real workerd - dial the PANEL path only.
 *
 * THE PATH HALF IS NOW A DECISION AND NOT A READING (owner, 2026-10-17). MEASURED, the edge was admitting
 * EVERY path below a device on a client lease - `/stop` included - because it read a credential and no path.
 * The owner narrowed a lease to a NAMED CLASS (`relay/worker/routing.ts` `isClientPath`: the panel tunnel and
 * a session's socket), refused at the edge with the same bytes an unentitled caller gets. So these arms pin a
 * BOUNDARY, which is why there are three of them rather than two.
 *
 * TWO ARMS, AND THEY ARE NAMED SO THAT NOBODY HAS TO GUESS WHICH IS WHICH.
 *
 *   ARM ONE, POSITIVE: a live client lease dialled at a SOCKET path is admitted - the same status, and the
 *   same one wake, as the panel path it already held.
 *
 *   ARM TWO, NEGATIVE: the same socket path with every credential that must NOT admit a socket - none, run
 *   out, forged, another device's, the machine's own - is refused 403, and nothing is woken on the way to
 *   the refusal.
 *
 *   ARM THREE, THE RULING: a path BELOW the device but OUTSIDE the class - `/stop`, `/v1/chat`, `/upload/x1`,
 *   an app socket, `/a/<s>/ws/extra`, `/panel/` - is refused 403 EVEN WITH A LIVE LEASE. This is the arm that
 *   could not have failed before 2026-10-17 (the paths were admitted), and it is what the narrowing is for.
 *
 * AND THE PROPERTY THAT MAKES IT ONE DECISION RATHER THAN TWO DOORS: the panel path and the socket path are
 * given the SAME seven credentials, and they must agree on all seven. A lease earns a socket the way it earns
 * a tunnel - a signature, THIS device's id, an instant that has not passed - and any other rule about the
 * socket would show up here as the two columns differing.
 *
 * AND ONE HALF THESE ARMS DO NOT DECIDE, because the owner decided it in the same ruling: HOW MANY sockets
 * one lease may open. Nothing counts them, and a socket takes one of the SAME eight browser slots a phone's
 * tunnel takes (`relay/worker/object.ts` says so where the measurement is) - which the second test below
 * pins, so a later change to it is a decision somebody has to make rather than a rediscovery.
 */
Deno.test(
  "worker: a SOCKET path is admitted by the same client lease, and a lease that must not admit a socket still does not",
  async () => {
    // THE CREDENTIALS THAT MUST NOT ADMIT A SOCKET, signed the way the account signs them. The live one is
    // the module's `CLIENT_OFFERED`, so the positive arm and the panel path use one credential and not two.
    const foreign = await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ]) as CryptoKeyPair;
    const forged = await signClientLease(await crypto.subtle.exportKey("jwk", foreign.privateKey), {
      account: "test",
      deviceId: ID,
      exp: Date.now() + 86_400_000,
    });
    const expired = await signClientLease(LEASE_JWK, {
      account: "test",
      deviceId: ID,
      exp: Date.now() - 1,
    });
    const elsewhere = await signClientLease(LEASE_JWK, {
      account: "test",
      deviceId: STRANGER.id,
      exp: Date.now() + 86_400_000,
    });

    /** The edge's whole answer to one path and one credential: its status, and whether it woke an object. */
    const verdict = async (path: string, header: string | null): Promise<number> => {
      const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
      const res = await worker.fetch(
        handshake(
          peerUrl(ID, path),
          header === null ? {} : { "sec-websocket-protocol": header },
        ),
        siteOf(namespace),
      );
      // ONE wake for an admission and NONE for a refusal, on either path: the two refusals are the same
      // decision and a refusal that woke an object would cost what a customer costs.
      assertEquals(
        namespace.asked.length,
        res.status === 200 ? 1 : 0,
        path + " woke the wrong number",
      );
      return res.status;
    };

    // THE PANEL PATH IS THE FIRST COLUMN AND THE SOCKET IS THE SECOND. `/a/<session>/ws` is the shape loomd
    // answers a session's socket at (`loomd/routes.ts:1989`, "A socket for one agent") and the app socket's
    // is beside it; through the relay both are the same path below the device.
    const PANEL = "/panel";
    const SOCKET = "/a/session1/ws";
    const credentials: [string, string | null][] = [
      ["a live client lease", CLIENT_OFFERED],
      ["no credential at all", RELAY_SUBPROTOCOL],
      ["a client lease that has run out", RELAY_SUBPROTOCOL + ", " + expired],
      ["a client lease nobody signed", RELAY_SUBPROTOCOL + ", " + forged],
      ["a client lease for ANOTHER device", RELAY_SUBPROTOCOL + ", " + elsewhere],
      ["the MACHINE's lease under the other prefix", RELAY_SUBPROTOCOL + ", " + HOLDER_LEASE],
      ["the device's own admission token", HOLDER.offered],
    ];
    const answers = new Map<string, number>();
    for (const [what, header] of credentials) {
      const onPanel = await verdict(PANEL, header);
      const onSocket = await verdict(SOCKET, header);
      assertEquals(onSocket, onPanel, "the two paths disagreed about " + what);
      answers.set(what, onSocket);
    }

    // ARM ONE, POSITIVE: the live lease admits the socket, which is the whole point of the test.
    assertEquals(answers.get("a live client lease"), 200, "a socket path with a live lease");
    // ARM TWO, NEGATIVE: and nothing else does.
    for (
      const what of [
        "no credential at all",
        "a client lease that has run out",
        "a client lease nobody signed",
        "a client lease for ANOTHER device",
        "the MACHINE's lease under the other prefix",
        "the device's own admission token",
      ]
    ) {
      assertEquals(answers.get(what), 403, what + " on a socket path");
    }

    // ARM THREE, AND IT IS THE OWNER'S RULING: a path BELOW the device that is OUTSIDE the class is refused
    // EVEN WITH A LIVE LEASE. `/stop` is the shape that made the narrowing necessary - a remote lease could
    // put a stop command on the machine - and the rest are the shapes that were admitted until 2026-10-17: an
    // app socket (a different credential's business: it carries `?cred`), two ordinary loomd API paths, a
    // trailing segment on the socket's own shape, and `/panel/` with a trailing slash nobody builds.
    for (
      const outside of [
        "/stop",
        "/v1/chat",
        "/upload/x1",
        "/a/session1/app/demo/ws",
        "/a/session1/ws/extra",
        "/panel/",
      ]
    ) {
      assertEquals(await verdict(outside, CLIENT_OFFERED), 403, outside + " WITH A LIVE LEASE");
    }
    // AND THE CLASS IS THE PATH AND NOT THE ADDRESS: a search on the panel's own path is still the panel,
    // which is what keeps a query (loomd keeps `pathname + search` for a socket) from being read as a path.
    assertEquals(await verdict("/panel?panelmsg=hello", CLIENT_OFFERED), 200);
    // THE LOCAL SHAPE `wrangler dev` SERVES IS THE SAME PATH, so the host and port a rig dials change nothing.
    const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
    const local = await worker.fetch(
      handshake("http://127.0.0.1:8787/d/" + ID + SOCKET, {
        "sec-websocket-protocol": CLIENT_OFFERED,
      }),
      siteOf(namespace),
    );
    assertEquals(local.status, 200);
    assertEquals(namespace.asked, [ID]);
    const crossed = new FakeNamespace({ fetch: () => new Response("stub") });
    const otherDevice = await worker.fetch(
      handshake(peerUrl(STRANGER.id, SOCKET), { "sec-websocket-protocol": CLIENT_OFFERED }),
      siteOf(crossed),
    );
    assertEquals(otherDevice.status, 403);
    assertEquals(crossed.asked, []);

    // ONE REFUSAL, THE SAME BYTES, AND IT QUOTES NOTHING THE CLIENT SENT: a refused socket is told what a
    // refused tunnel is told, so the refusal is not a question anyone can probe about which half was wrong.
    const bodies = new Set<string>();
    for (const [what, header] of credentials) {
      if (what === "a live client lease") continue;
      const ns = new FakeNamespace({ fetch: () => new Response("stub") });
      const res = await worker.fetch(
        handshake(peerUrl(ID, SOCKET), { "sec-websocket-protocol": header as string }),
        siteOf(ns),
      );
      const body = await res.text();
      bodies.add(body);
      for (const echoed of [ID, STRANGER.id, HOLDER.token, "cl-socket-forged"]) {
        assert(!body.includes(echoed), "the socket refusal quoted " + echoed + ": " + body);
      }
    }
    assertEquals(bodies.size, 1, "every refusal on a socket path is the same bytes");
    assert([...bodies][0].includes("no client lease for this device"));
  },
);

/**
 * A CLIENT'S SOCKET TAKES ONE OF THE PHONE'S OWN EIGHT BROWSER SLOTS, AND THAT IS DECIDED (owner,
 * 2026-10-17) - not an oversight, and not a gap waiting to be filled.
 *
 * The edge counts nothing: it answers a credential and a path class, never how many connections. So a socket
 * dial reaches the object and takes one of the SAME eight places the phone's own panel tunnel takes
 * (`relay/worker/object.ts` `browserArrives` says so where the measurement is; `MAX_PEERS_PER_DEVICE` in
 * `relay/protocol.ts` is the number). Eight sockets come out of ONE allowance and not two - a tunnel beside
 * seven sockets is refused at the eighth, and the object's own words call them all browsers - and that is the
 * point rather than the cost: a client opening sockets is spending the same thing a phone on a tunnel is.
 *
 * THIS PIN IS THE DECISION, so a later change - an allowance of its own for sockets - has to delete this
 * assertion and say why, instead of arriving by accident.
 */
Deno.test(
  "worker: a socket takes one of the same eight browser slots a phone's tunnel does, by decision",
  () => {
    // EIGHT SOCKETS, and the ninth is refused by the object rather than by the admission.
    const sockets = rig();
    for (let n = 0; n < MAX_PEERS_PER_DEVICE; n++) {
      assertEquals(sockets.ask(peerUrl(ID, "/a/session" + n + "/ws")).status, 101, "socket " + n);
    }
    assertEquals(sockets.host.sockets.length, MAX_PEERS_PER_DEVICE);
    const ninth = sockets.ask(peerUrl(ID, "/a/session9/ws"));
    assertEquals(ninth.status, 503);
    assertEquals(sockets.host.sockets.length, MAX_PEERS_PER_DEVICE);

    // AND THE PHONE'S OWN TUNNEL COMES OUT OF THE SAME EIGHT: one panel and seven sockets fill the device,
    // so the eighth socket is refused while the panel is held - the decision, not an accident.
    const shared = rig();
    assertEquals(shared.ask(peerUrl()).status, 101);
    for (let n = 0; n < MAX_PEERS_PER_DEVICE - 1; n++) {
      assertEquals(shared.ask(peerUrl(ID, "/a/shared" + n + "/ws")).status, 101, "shared " + n);
    }
    assertEquals(shared.ask(peerUrl(ID, "/a/one-too-many/ws")).status, 503);
    assertEquals(shared.host.sockets.length, MAX_PEERS_PER_DEVICE);
  },
);
Deno.test("worker: admission is checked after the URL and the upgrade, so those refusals keep their own answers", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const site = siteOf(namespace);
  // No token and not an upgrade is a 426, not a 403: the relay says what is wrong with the request first.
  assertEquals((await worker.fetch(new Request(deviceUrl()), site)).status, 426);
  // No token, and a path that is neither the client's nor a device's, is a 404. (`/` ITSELF IS NOT: it is
  // the client's own picker on this host, which is the address a phone is linked to.)
  assertEquals(
    (await worker.fetch(handshake("https://nobody.example/sessions"), site)).status,
    404,
  );
  assertEquals(namespace.asked, []);
});

Deno.test("worker: an id that is not 32 digits long is refused, whoever offers a token for it", async () => {
  const namespace = new FakeNamespace({ fetch: () => new Response("stub") });
  const short = HOLDER.id.slice(0, 16);
  const res = await worker.fetch(handshake(deviceUrl(short), OFFER), siteOf(namespace));
  assertEquals(res.status, 403);
  assertEquals(namespace.asked, []);
});

Deno.test("worker: no key, nonce, payload, cookie, id or token ever reaches a log line", async () => {
  const caught = catchingConsole();
  const FORGED = "SECRET-FORGED-TOKEN";
  try {
    const r = rig();
    const site = siteOf(new FakeNamespace(r.object));
    const cookie = { cookie: "loom=SECRET-COOKIE" };
    // Through the Worker, because the admission decision is the line most likely to be written with the
    // thing that caused it: an admitted device and browser, and a stranger on each role.
    const deviceRes = await worker.fetch(
      handshake(deviceUrl() + "?key=SECRET-KEY&nonce=SECRET-NONCE", {
        ...cookie,
        "sec-websocket-protocol": OFFERED,
      }),
      site,
    );
    const pairs = r.rt.pairs.length;
    const peerRes = await worker.fetch(
      handshake(peerUrl(), { ...cookie, "sec-websocket-protocol": CLIENT_OFFERED }),
      site,
    );
    assertEquals([deviceRes.status, peerRes.status], [101, 101]);
    const device = r.rt.pairs[pairs - 1].client;
    const peer = r.rt.pairs[pairs].client;
    for (const url of [deviceUrl(), peerUrl()]) {
      const refused = await worker.fetch(
        handshake(url, {
          ...cookie,
          "sec-websocket-protocol": "loom-relay.2, loom-admit." + FORGED,
        }),
        site,
      );
      assertEquals(refused.status, 403);
    }
    assertEquals((await worker.fetch(handshake(peerUrl()), site)).status, 403);
    device.send(tagged(lastJoin(device), new TextEncoder().encode("SECRET-PAYLOAD")));
    peer.send(new TextEncoder().encode("SECRET-PAYLOAD"));
    // AND AS TEXT TOO, because a log line built by string concatenation would render bytes as numbers and
    // a marker that only ever travelled as bytes could not be seen in it.
    peer.send("SECRET-PAYLOAD-TEXT");
    device.close(1000, "SECRET-NONCE");
    // A refusal too, since a refusal is the line most likely to quote the thing that caused it.
    assert(r.ask("https://nobody.example/").status === 404, "a refusal for a URL naming no device");
    r.wake();
  } finally {
    caught.restore();
  }
  const joined = caught.lines.join("\n");
  assert(caught.lines.length > 0, "nothing was logged at all, so this test measured nothing");
  assert(
    joined.includes("NOT_ADMITTED"),
    "the admission refusal was not logged, so it was not measured",
  );
  for (
    const secret of [
      "SECRET-KEY",
      "SECRET-NONCE",
      "SECRET-PAYLOAD",
      "SECRET-PAYLOAD-TEXT",
      "SECRET-COOKIE",
      FORGED,
      ID,
      HOLDER.token,
      HOLDER.id.slice(0, 8),
      "loom-admit",
    ]
  ) {
    assert(!joined.includes(secret), "a log line carried " + secret + ":\n" + joined);
  }
});

/** A browser at `rt.at`, or the refusal it got. */
function arrive(r: Rig): Response {
  return r.ask(peerUrl(), OFFER);
}

Deno.test("worker: joins per minute - the next is a 429 and a place opens when the minute has passed", () => {
  const r = rig();
  const device = r.device();
  // Each browser leaves again, so the eight-at-once limit is not what is being measured.
  for (let n = 0; n < MAX_JOINS_PER_MINUTE; n++) {
    const joined = r.browser();
    joined.end.close(1000, "gone");
  }
  const sockets = r.host.sockets.length;
  const pairs = r.rt.pairs.length;
  const refused = arrive(r);
  assertEquals(refused.status, 429);
  // NOT ACCEPTED: nothing was paired, nothing was listed, and the device was told nothing about it.
  assertEquals(r.rt.pairs.length, pairs);
  assertEquals(r.host.sockets.length, sockets);
  assertEquals(device.end.closed, null);
  assertEquals(
    controlsOf(device.end).filter((c) => c.peer === "join").length,
    MAX_JOINS_PER_MINUTE,
  );

  // The window slides: the first join was at 0, so one millisecond before the minute is up it is still full,
  // and a refusal does not count as a join that would push the window out.
  r.rt.at = 59_999;
  assertEquals(arrive(r).status, 429);
  r.rt.at = 60_000;
  assertEquals(arrive(r).status, 101);
});

Deno.test("worker: joins are counted as they happen, not in a block - a steady trickle is never limited", () => {
  const r = rig();
  const device = r.device();
  // ONE A SECOND IS SIXTY JOINS IN ANY MINUTE - half of MAX_JOINS_PER_MINUTE - and 600 over the ten minutes,
  // five times the limit. So a count that is never forgotten, or one of the object's whole life rather than of
  // the last minute, refuses at join 121 and this loop never reaches its end.
  //
  // THAT REFUSAL FAILS THIS TEST BY THROWING, not by an assertion: rig().browser() goes through connect(),
  // which throws "the relay refused ... with 429" when no socket came back (line 105 below). That throw is the
  // guard this loop leans on - an assertEquals of the status could not fire, since a refusal never returns.
  for (let n = 0; n < 600; n++) {
    r.rt.at = n * 1000;
    r.browser().end.close(1000, "gone");
  }
  // The assertion this test was missing, and it is about something a refusal cannot take away: every one of
  // those joins was a join the object really made, so every one of them reached the device as one.
  assertEquals(
    controlsOf(device.end).filter((c) => c.peer === "join").length,
    600,
    "each join of a ten-minute trickle is told to the device as it happens",
  );
});

Deno.test("worker: the join count is a circuit breaker and resets when the object hibernates", () => {
  const r = rig();
  r.device();
  for (let n = 0; n < MAX_JOINS_PER_MINUTE; n++) r.browser().end.close(1000, "gone");
  assertEquals(arrive(r).status, 429);
  // A wake is a new instance over the same sockets and it remembers nothing: deliberately, because the
  // alternative is storage this object does not have.
  assertEquals(arrive(r.wake()).status, 101);
});

Deno.test("worker: a refusal for too many browsers is not a join, so it cannot use up the minute", () => {
  const r = rig();
  r.device();
  const held = [];
  for (let n = 0; n < MAX_PEERS_PER_DEVICE; n++) held.push(r.browser());
  for (let n = 0; n < 3 * MAX_JOINS_PER_MINUTE; n++) assertEquals(arrive(r).status, 503);
  held[0].end.close(1000, "gone");
  assertEquals(arrive(r).status, 101);
});

Deno.test("worker: messages per second - the browser over the limit is closed 1008 and the device is told it left", () => {
  const r = rig();
  const device = r.device();
  const noisy = r.browser();
  const noisyId = lastJoin(device.end);
  const quiet = r.browser();
  const quietId = lastJoin(device.end);
  for (let n = 0; n < MAX_PEER_MESSAGES_PER_SECOND; n++) noisy.end.send(frame(1, n, "x"));
  assertEquals(noisy.end.closed, null);
  assertEquals(binariesOf(device.end).length, MAX_PEER_MESSAGES_PER_SECOND);

  noisy.end.send(frame(1, MAX_PEER_MESSAGES_PER_SECOND, "one too many"));
  assertEquals(noisy.end.closed?.code, 1008);
  assert(
    noisy.end.closed?.reason.includes(String(MAX_PEER_MESSAGES_PER_SECOND)),
    "the reason names the limit: " + noisy.end.closed?.reason,
  );
  // THE MESSAGE THAT BROKE THE LIMIT IS NOT FORWARDED, and the device hears of the departure exactly once.
  assertEquals(binariesOf(device.end).length, MAX_PEER_MESSAGES_PER_SECOND);
  assertEquals(controlsOf(device.end).filter((c) => c.peer === "leave"), [
    { peer: "leave", id: noisyId },
  ]);
  // Nobody else is touched: the limit is per browser.
  assertEquals(quiet.end.closed, null);
  assertEquals(device.end.closed, null);
  quiet.end.send(frame(1, 0, "still fine"));
  assertEquals(binariesOf(device.end).pop(), hexOf(tagged(quietId, frame(1, 0, "still fine"))));
});

Deno.test("worker: the message count starts again every second, and text counts too", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  for (let second = 0; second < 3; second++) {
    r.rt.at = second * 1000 + 999;
    for (let n = 0; n < MAX_PEER_MESSAGES_PER_SECOND; n++) a.end.send(frame(1, n, "x"));
  }
  assertEquals(a.end.closed, null);
  assertEquals(binariesOf(device.end).length, 3 * MAX_PEER_MESSAGES_PER_SECOND);

  // Text is never forwarded, but each message is still a wake-up the relay is billed for.
  const b = r.browser();
  r.rt.at = 10_000;
  for (let n = 0; n <= MAX_PEER_MESSAGES_PER_SECOND; n++) b.end.send("chatter");
  assertEquals(b.end.closed?.code, 1008);
});

Deno.test("worker: the message count is kept per browser id, forgotten on a wake, and holds no socket", () => {
  const r = rig();
  const device = r.device();
  const a = r.browser();
  const b = r.browser();
  for (let n = 0; n < MAX_PEER_MESSAGES_PER_SECOND; n++) {
    a.end.send(frame(1, n, "x"));
    b.end.send(frame(1, n, "y"));
  }
  // Each browser has its own second's worth, so neither is closed by the other's traffic.
  assertEquals([a.end.closed, b.end.closed], [null, null]);
  assertEquals(binariesOf(device.end).length, 2 * MAX_PEER_MESSAGES_PER_SECOND);
  // A wake forgets the count - the sockets and their ids are the runtime's, the count is not - so within
  // the same second the browser has a whole new allowance.
  r.wake();
  for (let n = 0; n < MAX_PEER_MESSAGES_PER_SECOND; n++) a.end.send(frame(1, n, "again"));
  assertEquals(a.end.closed, null);
  // The object's fields hold numbers and ids only: not one of them is a socket, or a list of them.
  for (const value of Object.values(r.object)) {
    const held = Array.isArray(value) ? value : [value];
    assert(!held.some((one) => one instanceof FakeSocket), "a field holds a socket");
  }
});

Deno.test("worker: the state this object is given has no storage, and a session never looks for one", () => {
  const r = rig();
  const device = r.device();
  const peer = r.browser();
  device.end.send(tagged(lastJoin(device.end), frame(2, 0, "hello")));
  peer.end.send(frame(1, 0, "up"));
  device.end.send(tagged(lastJoin(device.end), frame(2, 1, "down")));
  // The host's `storage` getter THROWS by name, so this is the assertion: a whole session ran, in both
  // directions, without the object reaching for anything durable.
  assertEquals(r.host.sockets.length, 2);
  assertThrows(() => (r.host as unknown as { storage: unknown }).storage);
});
