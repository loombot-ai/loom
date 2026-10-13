/**
 * THE WHOLE PIPE, WITH NOTHING BUT THE SOCKETS FAKED: a real `RelayDevice` object, a real device client
 * (`RelayClient`), real browser clients (`PeerClient` + `PeerHttp`) and a real `StreamDoor` per session.
 *
 * Each package has its own tests against a scripted far end; this file is the one that puts them against each
 * OTHER, because the multiplexing is a contract spread over three of them (the relay tags, the device
 * routes by tag, the browser knows nothing of either) and a tag the relay writes one way and the device
 * reads another passes every test written against a scripted end. What it asserts is the point of the design:
 * the device's connection is never closed by a browser, two browsers are served at once, and a device that
 * goes away is redialled by every browser at once without a failure being counted.
 */
import { assert, assertEquals } from "@std/assert";
import { RelayClient } from "../relay/client.ts";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { deviceSessions } from "../relay/device.ts";
import { StreamDoor } from "../relay/door.ts";
import { PeerClient, peerSessions, type PeerSocketEvents } from "../relay/peer.ts";
import { browserAead, browserKeyFromTranscript } from "../relay/peer_crypto.ts";
import { PeerHttp } from "../relay/peer_http.ts";
import { ADMISSION_PREFIX, admissionToken } from "../relay/admission.ts";
import { signClientLease, signLease } from "../relay/lease_issue.ts";
import { DEVICE_GONE_CLOSE, RELAY_SUBPROTOCOL } from "../relay/protocol.ts";
import worker from "../relay/worker/index.ts";
import { RelayDevice } from "../relay/worker/object.ts";
import type { RelayEnv } from "../relay/worker/workerd.ts";
import { admissionFor, countingBytes } from "./fixtures/relay_fakes.ts";
import {
  FakeHost,
  FakeNamespace,
  FakeRuntime,
  FakeSocket,
  handshake,
} from "./fixtures/relay_worker_fakes.ts";

const HOST = "relay.loombot.dev";
const DEVICE_KEY = new Uint8Array(32).fill(7);
// The clients under test offer the admission token their key makes. The object does not check it - the
// Worker does, before the object is woken - so nothing here depends on it being accepted; what is
// asserted is that every dial, the device's and each browser's, offered it.
const ADMISSION = await admissionFor(DEVICE_KEY);

/** The signing key these tests use; the public half is what `env` hands the Worker. */
const LEASE_JWK = JSON.parse(
  '{"kty":"OKP","crv":"Ed25519","d":"IdV4j1GAjNK4tRKBEjkidD6L2W2rGkwSa1-TFRgYW10","x":"O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY","key_ops":["sign"],"ext":true}',
) as JsonWebKey;

// EVERY DIAL BY A HOLDER CARRIES THE CREDENTIAL ITS PATH WANTS, because the edge checks entitlement before it
// wakes an object - and WHICH credential is not a detail any more: `/device` wants a MACHINE lease (proved on
// top of the device key) and every other path a CLIENT lease. It hangs on the header builder rather than on
// any one dial, so a dial added later is entitled by default, and the STRANGER dials pass `false` for the same
// reason a stranger has nothing: they offer only a token of their own key. The id is read out of the fixture
// own URL rather than off a field, so it cannot drift from the id those dials actually use.
const FIXTURE_ID = new URL(ADMISSION.url("device")).pathname.split("/")[2];
const LEASE_FOR_THE_FIXTURE = await signLease(LEASE_JWK, {
  account: "test",
  deviceId: FIXTURE_ID,
  exp: Date.now() + 86_400_000,
});
// THE PHONE'S OWN CREDENTIAL, for the same fixture: a browser reaches the object with a client lease and no
// claim on the device key at all, which is the whole of what changed.
const CLIENT_LEASE_FOR_THE_FIXTURE = await signClientLease(LEASE_JWK, {
  account: "test",
  deviceId: FIXTURE_ID,
  exp: Date.now() + 86_400_000,
  clientId: "cl_mux_fixture",
});

interface Ends {
  open(conn: { send(data: never): void; close(): void }): void;
  message(data: Uint8Array | string): void;
  closed(code?: number, reason?: string): void;
}

/** Make a fake socket half behave like a WebSocket the client under test dialled. */
function bridge(end: FakeSocket, events: Ends): void {
  events.open({ send: (data) => end.send(data as never), close: () => end.close() });
  end.sink = (_ws, message) => {
    events.message(typeof message === "string" ? message : new Uint8Array(message));
  };
  end.onClosed = (closed) => events.closed(closed.code, closed.reason);
  // What the object said the instant it accepted the socket arrived before anyone was listening.
  for (const early of [...end.received]) {
    events.message(typeof early === "string" ? early : new Uint8Array(early));
  }
}

interface Browser {
  readonly client: PeerClient;
  readonly tunnel: PeerHttp;
  readonly sockets: FakeSocket[];
  readonly lost: string[];
}

/**
 * `viaWorker` puts the Worker's admission check in front of the object, as it is in production: every
 * dial then goes to `worker.fetch` on the path form of the URL, and a refusal is a real 403 that never
 * reaches the object. Without it the dials go straight to the object, which does not check.
 */
function world(opts: { viaWorker?: boolean } = {}) {
  const host = new FakeHost();
  const rt = new FakeRuntime();
  const slot: { object: RelayDevice | null } = { object: null };
  const namespace = new FakeNamespace({ fetch: (request) => slot.object!.fetch(request) });
  /** The public half whose lease `OFFERED` carries: the entitlement check is part of the edge now. */
  const LEASE_PUBLIC_KEY = "O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY";
  const env: RelayEnv = { RELAY_DEVICE: namespace, LEASE_PUBLIC_KEY };
  const object = new RelayDevice(host, env, rt);
  slot.object = object;
  host.owner = object;
  /** One handshake, however this world routes it. */
  function reach(
    role: "device" | "panel",
    protocols: readonly string[],
    entitled = true,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (protocols.length > 0) {
      // THE PATH DECIDES WHICH CREDENTIAL, and a caller that is not the holder carries none at all.
      const lease = entitled
        ? (role === "device" ? LEASE_FOR_THE_FIXTURE : CLIENT_LEASE_FOR_THE_FIXTURE)
        : null;
      headers["sec-websocket-protocol"] = protocols.join(", ") +
        (lease === null ? "" : ", " + lease);
    }
    if (opts.viaWorker) {
      return Promise.resolve(
        worker.fetch(handshake(ADMISSION.url(role).replace(/^wss:/, "https:"), headers), env),
      );
    }
    return Promise.resolve(object.fetch(handshake("https://" + HOST + "/d/x/" + role, headers)));
  }
  /** A stranger's attempt: what the answer was, and whether a socket pair was ever made for it. */
  async function stranger(role: "device" | "panel", protocols: readonly string[]) {
    const before = rt.pairs.length;
    const res = await reach(role, protocols, false);
    return { status: res.status, accepted: rt.pairs.length !== before };
  }
  const now = { at: 0 };
  const logs: string[] = [];
  const doors: StreamDoor[] = [];
  const answered: string[] = [];
  const deviceSockets: FakeSocket[] = [];
  const deviceRandom = countingBytes();
  /** What every dial offered, device and browsers alike, in the order they were made. */
  const offered: (readonly string[])[] = [];

  const device = new RelayClient({
    url: ADMISSION.url("device"),
    protocols: ADMISSION.protocols,
    transport: {
      dial(_url, protocols, events) {
        offered.push(protocols);
        void reach("device", protocols).then((res) => {
          if (res.status !== 101) {
            events.closed();
            return;
          }
          // The socket THIS handshake got is on its own 101: the last pair made is whoever dialled last.
          const end = (res as unknown as { webSocket: FakeSocket }).webSocket;
          deviceSockets.push(end);
          bridge(end, events);
        });
      },
    },
    session: deviceSessions({
      aead: runtimeAead(),
      deriveKey: hkdfKey,
      deviceKey: DEVICE_KEY,
      random: deviceRandom,
    }),
    handler: (peerId) => {
      const door = new StreamDoor({
        door: (request) =>
          Promise.resolve({
            head: { status: 200, headers: { "content-type": "text/plain" } },
            body: (async function* () {
              const line = "peer " + peerId + " asked " + request.head.target;
              answered.push(line);
              yield new TextEncoder().encode(line);
            })(),
          } as never),
      });
      doors.push(door);
      return door;
    },
    log: (line) => logs.push(line),
    now: () => now.at,
    random: () => 0.5,
    baseMs: 500,
    maxMs: 4000,
    stableMs: 2000,
    heartbeatMs: 1000,
    idleTimeoutMs: 3000,
  });

  const browsers: Browser[] = [];
  function browser(): Browser {
    const sockets: FakeSocket[] = [];
    const lost: string[] = [];
    const tunnel = new PeerHttp({ open: (claim) => client.openStream(claim) });
    const client: PeerClient = new PeerClient({
      url: ADMISSION.url("panel"),
      protocols: ADMISSION.protocols,
      transport: {
        dial(_url, protocols, events: PeerSocketEvents) {
          offered.push(protocols);
          void reach("panel", protocols).then((res) => {
            if (res.status !== 101) {
              events.closed();
              return;
            }
            // The socket THIS handshake got is on its own 101: the last pair made is whoever dialled last.
            const end = (res as unknown as { webSocket: FakeSocket }).webSocket;
            sockets.push(end);
            bridge(end, events);
          });
        },
      },
      session: peerSessions({
        aead: browserAead(),
        deriveKey: browserKeyFromTranscript,
        pinnedDeviceKey: DEVICE_KEY,
      }),
      handler: tunnel,
      onLinkLost: (why) => {
        lost.push(why);
        tunnel.lost(why);
      },
      log: () => {},
      now: () => now.at,
      random: () => 0.5,
      baseMs: 500,
      maxMs: 4000,
      stableMs: 2000,
      heartbeatMs: 1000,
      idleTimeoutMs: 3000,
    });
    const one = { client, tunnel, sockets, lost };
    browsers.push(one);
    return one;
  }

  async function get(one: Browser, target: string): Promise<string> {
    const answer = await one.tunnel.request({ method: "GET", target });
    return await new Response(answer.body).text();
  }

  function tick(ms: number): void {
    for (let done = 0; done < ms; done += 1000) {
      now.at += 1000;
      device.tick();
      for (const one of browsers) one.client.tick();
    }
  }

  return {
    object,
    device,
    browser,
    get,
    tick,
    deviceSockets,
    answered,
    logs,
    doors,
    rt,
    offered,
    namespace,
    stranger,
  };
}

async function settle(): Promise<void> {
  // The Worker's admission check is a WebCrypto digest, which finishes on the event loop and not in a
  // microtask, so a few short real waits are what "everything has landed" means here.
  for (let i = 0; i < 20; i++) await Promise.resolve();
  for (let i = 0; i < 3; i++) await new Promise((ok) => setTimeout(ok, 3));
}

Deno.test("mux: two browsers are served at once, each by its own session, over ONE device socket", async () => {
  const w = world();
  w.device.connect();
  const a = w.browser();
  const b = w.browser();
  a.client.connect();
  b.client.connect();
  await settle();
  assertEquals(a.client.phase, "ready");
  assertEquals(b.client.phase, "ready");
  assertEquals(w.device.peers, 2, "the device holds one session per browser");

  const [fromA, fromB] = await Promise.all([w.get(a, "/one"), w.get(b, "/two")]);
  assertEquals(fromA.endsWith("asked /one"), true, fromA);
  assertEquals(fromB.endsWith("asked /two"), true, fromB);
  assertEquals(fromA === fromB, false, "different browsers, different sessions");
  assertEquals(w.deviceSockets.length, 1, "the device dialled ONCE");
  assertEquals(w.deviceSockets[0].readyState, 1, "and its socket is still open");
});

Deno.test("mux: the device and every browser offer the admission protocols, on every dial", async () => {
  const w = world();
  w.device.connect();
  const a = w.browser();
  a.client.connect();
  await settle();
  w.deviceSockets[0].close(1001, "going away");
  w.tick(1000);
  await settle();
  const b = w.browser();
  b.client.connect();
  await settle();
  assert(w.offered.length >= 4, "two device dials and two browser dials, at least");
  for (const offered of w.offered) assertEquals(offered, ADMISSION.protocols);
});

Deno.test("mux: a browser leaving, reloading or navigating never touches the device socket or the other browser", async () => {
  // THE WHOLE POINT. Before this, every browser change closed the device's connection and the machine
  // counted it as a failure: a few page loads walked its backoff to half a minute.
  const w = world();
  w.device.connect();
  const a = w.browser();
  const b = w.browser();
  a.client.connect();
  b.client.connect();
  await settle();
  await w.get(a, "/warm");

  for (let load = 0; load < 5; load++) {
    // A browser goes away (a page navigated) and the new page dials in.
    a.sockets[a.sockets.length - 1].close(1001, "going away");
    a.client.stop();
    await settle();
    assertEquals(w.device.peers, 1, "only the leaver's session is gone");
    const next = w.browser();
    next.client.connect();
    await settle();
    assertEquals(next.client.phase, "ready", "the new page is served at once");
    assertEquals(
      await w.get(next, "/load" + load),
      "peer " + peerOf(w, "/load" + load) + " asked /load" + load,
    );
    next.client.stop();
    next.sockets[next.sockets.length - 1].close(1001, "going away");
    await settle();
    // The other browser has been served the whole time.
    assertEquals(b.client.phase, "ready");
  }
  assertEquals(await w.get(b, "/still"), "peer " + peerOf(w, "/still") + " asked /still");
  assertEquals(w.deviceSockets.length, 1, "the device dialled once and was never closed");
  assertEquals(w.deviceSockets[0].readyState, 1);
  assertEquals(w.device.failures, 0);
});

function peerOf(w: ReturnType<typeof world>, target: string): string {
  const line = w.answered.find((one) => one.endsWith("asked " + target)) ?? "";
  return line.split(" ")[1];
}

Deno.test("mux: a browser that arrives before its device is HELD, and served the moment the device dials", async () => {
  const w = world();
  const a = w.browser();
  a.client.connect();
  await settle();
  assert(a.client.phase !== "ready", "no device, so no session yet - and no refusal either");
  assertEquals(a.client.failures, 0, "being held is not a failure");
  w.device.connect();
  await settle();
  assertEquals(a.client.phase, "ready");
  assertEquals((await w.get(a, "/late")).endsWith("asked /late"), true);
});

Deno.test("mux: when the device's connection goes, every browser redials AT ONCE with nothing counted, and is served again", async () => {
  const w = world();
  w.device.connect();
  const a = w.browser();
  const b = w.browser();
  a.client.connect();
  b.client.connect();
  await settle();
  assertEquals(a.client.phase, "ready");

  // The machine's connection dies (the relay sees it as an abnormal close).
  w.deviceSockets[0].close(1006, "");
  await settle();
  for (const one of [a, b]) {
    const last = one.sockets[one.sockets.length - 1];
    assertEquals(
      last.closed?.code,
      DEVICE_GONE_CLOSE.code,
      "every browser is told the device went",
    );
    assertEquals(one.client.failures, 0, "and that is not a failure of theirs");
  }
  // One second of pretend time: the machine and both browsers redial, in any order.
  w.tick(1000);
  await settle();
  w.tick(1000);
  await settle();
  assertEquals(a.client.phase, "ready");
  assertEquals(b.client.phase, "ready");
  assertEquals((await w.get(a, "/again")).endsWith("asked /again"), true);
  assertEquals((await w.get(b, "/again2")).endsWith("asked /again2"), true);
  assertEquals(a.client.failures, 0);
});

const STRANGER_KEY = new Uint8Array(32).fill(9);

Deno.test("mux: through the Worker, an admitted device and browsers are served and a stranger is refused before the object is asked", async () => {
  const w = world({ viaWorker: true });
  w.device.connect();
  const a = w.browser();
  const b = w.browser();
  a.client.connect();
  b.client.connect();
  await settle();
  assertEquals(a.client.phase, "ready");
  assertEquals(b.client.phase, "ready");
  assert((await w.get(a, "/one")).endsWith("asked /one"));
  assert((await w.get(b, "/two")).endsWith("asked /two"));
  const objectAsked = w.namespace.got.length;
  assertEquals(
    objectAsked,
    3,
    "one object lookup per admitted connection: the device and two browsers",
  );

  // WHAT A STRANGER WHO KNOWS THE ID CAN OFFER: the public wire name, a token of their own key, junk, nothing.
  const theirs = (await admissionFor(STRANGER_KEY)).protocols;
  const attempts: ["device" | "panel", readonly string[]][] = [
    ["device", [RELAY_SUBPROTOCOL]],
    ["device", theirs],
    ["device", [RELAY_SUBPROTOCOL, ADMISSION_PREFIX + "junk"]],
    ["device", [
      RELAY_SUBPROTOCOL,
      ADMISSION_PREFIX + await admissionToken(STRANGER_KEY),
      ADMISSION_PREFIX + ADMISSION.token,
    ]],
    ["panel", []],
    ["panel", [RELAY_SUBPROTOCOL]],
    ["panel", theirs],
  ];
  for (const [role, protocols] of attempts) {
    const got = await w.stranger(role, protocols);
    assertEquals(got.status, 403, role + " " + JSON.stringify(protocols));
    assertEquals(got.accepted, false, "no socket was made for a stranger");
  }
  assertEquals(w.namespace.got.length, objectAsked, "no refusal woke or asked the object");

  // AND NOTHING THE STRANGER DID TOUCHED THE REAL PARTIES: the device was never replaced, and both
  // browsers are still served by it.
  assertEquals(w.deviceSockets.length, 1);
  assertEquals(w.deviceSockets[0].readyState, 1);
  assert((await w.get(a, "/after")).endsWith("asked /after"));
  assert((await w.get(b, "/after2")).endsWith("asked /after2"));
  assertEquals(w.logs.filter((line) => line.includes(ADMISSION.token)).length, 0);
});

Deno.test("mux: strangers cannot fill the browser slots, so a real browser still gets one", async () => {
  const w = world({ viaWorker: true });
  w.device.connect();
  await settle();
  for (let i = 0; i < 30; i++) {
    assertEquals((await w.stranger("panel", [RELAY_SUBPROTOCOL])).status, 403);
  }
  const real = w.browser();
  real.client.connect();
  await settle();
  assertEquals(real.client.phase, "ready");
  assert((await w.get(real, "/mine")).endsWith("asked /mine"));
});

Deno.test("mux: a browser that arrives before its device is HELD only if it is admitted", async () => {
  const w = world({ viaWorker: true });
  const outsider = await w.stranger("panel", [RELAY_SUBPROTOCOL]);
  assertEquals(outsider.status, 403, "an id nobody is on holds no socket for a stranger");
  assertEquals(outsider.accepted, false);
  const a = w.browser();
  a.client.connect();
  await settle();
  assert(a.client.phase !== "ready");
  w.device.connect();
  await settle();
  assertEquals(a.client.phase, "ready");
});
