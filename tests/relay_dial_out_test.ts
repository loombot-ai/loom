/**
 * THE DIAL-OUT'S OWN TESTS, and none of them sleeps or opens a socket.
 *
 * The client is driven the way `Reconnect` is: a clock the test moves by hand, a scripted transport the
 * test opens and drops, and one `tick()` per second of pretend time. So the three failures this slice is
 * required to survive - a relay that restarts, a TCP connection that half-opens, and a clock that jumps -
 * are three SEQUENCES rather than three wishes, and each is asserted on what the client did.
 *
 * THE RELAY'S END IS A SCRIPT (`FakeRelay`), NOT THE RELAY. What these tests hold the device to is the
 * wire contract of `loom-hq/docs/relay-multiplex.md`: one connection, a session per browser that joined, a tag in
 * front of every binary message, and `join` / `leave` for a browser - the whole vocabulary, and a device has no
 * word of its own (2026-11-03: `drop` is deleted). They do not run the relay's own code, so
 * they say nothing about it and cannot be broken by a change to it.
 *
 * THE LAST TEST IS THE ONE ABOUT THE LOG. A device id, a key, a nonce and a payload are fed through every
 * path that could be tempted to print what it saw, and the log is asserted to hold none of them.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { admissionProtocols, deviceIdOfKey } from "../relay/admission.ts";
import { DialOut, SESSION_CACHE_BOUND } from "../relay/dial_out.ts";
import {
  ALIVE_MS,
  decodeFrame,
  DEVICE_REPLACED_CLOSE,
  HELLO_VERSION,
  LINK_ALIVE,
  LINK_ALIVE_ACK,
  LINK_GREETING,
  LINK_GREETING_ACK,
  LINK_PING,
  LINK_PONG,
  RELAY_SUBPROTOCOL,
  untagMessage,
  WAKE_GAP_MS,
} from "../relay/protocol.ts";
import { deviceSessions } from "../relay/device.ts";
import type { SessionHandler, StreamSender } from "../relay/stream.ts";
import {
  admissionFor,
  countingBytes,
  FakeRelay,
  FakeTransport,
  hex,
  RecordingAead,
  RIG_PORT,
  transcriptKey,
} from "./fixtures/relay_fakes.ts";

/**
 * THE LIVENESS CLOCK, IN THE RIG'S OWN NUMBERS RATHER THAN THE WIRE'S. The rig's second is a tick and its
 * heartbeat is 1000 ms; these are the same ratio as `ALIVE_MS`/`ALIVE_TIMEOUT_MS` (three probes) so a test can
 * reach the conclusion in eight ticks instead of 45 seconds of a suite's patience.
 */
const ALIVE = 2000;
const ALIVE_TIMEOUT = 6000;

/** The address carries two secrets on purpose: a real one may carry a query a relay put there. */
const URL = "wss://relay.invalid/device?device=SECRET-DEVICE-ID&key=SECRET-KEY-VALUE";

const DEVICE_KEY = new Uint8Array(32).fill(7);

/** What the key makes: the protocols every dial must offer, and the id and token that must stay out of logs. */
const PORT = RIG_PORT;
const ADMISSION = await admissionFor(DEVICE_KEY, PORT);

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** What one session's handler was asked to do, and what it was asked to stop. */
class RecordingHandler implements SessionHandler {
  readonly senders = new Map<number, StreamSender>();
  readonly chunks: string[] = [];
  readonly closes: number[] = [];
  readonly resets: number[] = [];
  cancelled = 0;
  opened(id: number, sender: StreamSender): void {
    this.senders.set(id, sender);
  }
  data(_id: number, bytes: Uint8Array): void {
    this.chunks.push(dec(bytes));
  }
  closed(id: number): void {
    this.closes.push(id);
  }
  reset(id: number): void {
    this.resets.push(id);
  }
  cancelAll(): void {
    this.cancelled++;
  }
}

interface Rig {
  readonly client: DialOut;
  readonly transport: FakeTransport;
  readonly relay: FakeRelay;
  readonly aead: RecordingAead;
  /** The handler each browser's session was given, by id, in the order they were made. */
  readonly handlers: Map<number, RecordingHandler>;
  readonly logs: string[];
  readonly now: { at: number };
  /** Pretend time passes, one tick per second, which is the granularity the link is driven at. */
  tick(ms: number): void;
  /**
   * THE MACHINE WAS NOT RUNNING, which is the one thing a ticked clock cannot say by ticking: `ms` of the wall
   * clock goes by with NOT ONE call of the caller's ticker, and then the waking tick is made. A laptop's lid
   * closing for a minute is exactly this - the interval does not fire late, it fires ONCE on the way back,
   * having missed its whole span.
   */
  wake(ms: number): void;
}

/**
 * ONE RIG PER SERVER, dialling ONE address. `url` is a parameter because a test may need two servers on one
 * key and two ports (2026-11-10): what they dial is the only thing that tells them apart.
 */
function rig(
  random: (n: number) => Uint8Array = countingBytes(),
  url: string = URL,
  extra: { dialTimeoutMs?: number } = {},
): Rig {
  const transport = new FakeTransport();
  const aead = new RecordingAead();
  const handlers = new Map<number, RecordingHandler>();
  const logs: string[] = [];
  const now = { at: 0 };
  const client = new DialOut({
    url,
    transport,
    protocols: ADMISSION.protocols,
    session: deviceSessions({
      aead,
      deriveKey: transcriptKey,
      deviceKey: DEVICE_KEY,
      port: PORT,
      random,
    }),
    handler: (peerId) => {
      const handler = new RecordingHandler();
      handlers.set(peerId, handler);
      return handler;
    },
    log: (line) => logs.push(line),
    now: () => now.at,
    random: () => 0.5,
    baseMs: 500,
    maxMs: 4000,
    stableMs: 2000,
    heartbeatMs: 1000,
    aliveMs: ALIVE,
    aliveTimeoutMs: ALIVE_TIMEOUT,
    ...(extra.dialTimeoutMs === undefined ? {} : { dialTimeoutMs: extra.dialTimeoutMs }),
  });

  return {
    client,
    transport,
    relay: new FakeRelay(transport, DEVICE_KEY),
    aead,
    handlers,
    logs,
    now,
    tick(ms) {
      for (let done = 0; done < ms; done += 1000) {
        now.at += 1000;
        client.tick();
      }
    },
    wake(ms) {
      now.at += ms;
      client.tick();
    },
  };
}

/** A rig with a live connection and nothing else. */
function live(
  random?: (n: number) => Uint8Array,
): Rig & { readonly conn: FakeTransport["conns"][0] } {
  const r = rig(random);
  r.client.connect();
  const conn = r.transport.open();
  return Object.assign(r, { conn });
}

/** The counters of the frames the device sent to one browser, hello excluded. */
function counters(conn: { bytes: Uint8Array[] }, id: number): number[] {
  const out: number[] = [];
  let first = true;
  for (const message of conn.bytes) {
    const { peerId, body } = untagMessage(message);
    if (peerId !== id) continue;
    if (first) {
      first = false;
      continue;
    }
    out.push(decodeFrame(body).counter);
  }
  return out;
}

Deno.test("client: it dials out offering the relay's subprotocol and its token, and ignores text it does not know", () => {
  const r = rig();
  r.client.connect();
  assertEquals(r.transport.dials, [URL]);
  assertEquals(r.transport.protocols, [admissionProtocols(ADMISSION.token)]);
  assertEquals(r.transport.protocols[0][0], RELAY_SUBPROTOCOL);
  assertEquals(r.client.state, "dialing");
  const conn = r.transport.open();
  assertEquals(r.client.state, "live");
  // NO HELLO ON OPENING: a hello belongs to a browser, and nobody has joined. THE ONE FRAME A DIAL DOES SEND IS
  // THE ANSWER TO THE GREETING (2026-11-17, `open`): it is not a hello and it carries nothing about a browser.
  assertEquals(conn.sent, [LINK_GREETING_ACK]);
  // TEXT THIS END WAS NOT TOLD TO EXPECT IS LEFT ALONE: a relay may say more than this loombot knows, and a
  // loombot must neither act on it nor lose its link over it. A name is such a text - the relay sends none.
  const logged = r.logs.length;
  r.transport.deliver(JSON.stringify({ name: "relay.loombot.dev" }));
  assertEquals(r.client.state, "live");
  assertEquals(r.client.peers, 0);
  assertEquals(r.logs.length, logged, "text it does not know is not even logged");
  // Every redial offers exactly the same list, and a connection that dies twice is dialled twice more.
  r.transport.drop();
  r.tick(1000);
  r.transport.open();
  r.transport.drop();
  r.tick(4000);
  assertEquals(r.transport.protocols, [
    ADMISSION.protocols,
    ADMISSION.protocols,
    ADMISSION.protocols,
  ]);
});

Deno.test("client: the caller's ARRAY is copied, so mutating it afterwards changes no dial - only offer() does", () => {
  // THE COPY IS WHAT MAKES `offer` THE ONLY WAY (2026-10-19): a caller that kept the array it passed and
  // emptied it here must not be able to change a dial by accident, and a link that MEANS to change the
  // offer says so in one call.
  const offered = [...ADMISSION.protocols];
  const transport = new FakeTransport();
  const client = new DialOut({
    url: URL,
    transport,
    protocols: offered,
    session: deviceSessions({
      aead: new RecordingAead(),
      deriveKey: transcriptKey,
      deviceKey: DEVICE_KEY,
      port: PORT,
      random: countingBytes(),
    }),
    handler: () => new RecordingHandler(),
  });
  offered.length = 0;
  client.connect();
  assertEquals(transport.protocols, [ADMISSION.protocols]);
});

Deno.test("client: a notice that hands this end a nonce is refused whole", () => {
  const r = live();
  r.transport.deliver(
    JSON.stringify({ nonce: "00112233445566778899aabbccddeeff" }),
  );
  assert(
    r.logs.some((line) => line.includes("RELAY_NOTICE_NONCE")),
    "the refusal must be named: " + r.logs.join(" | "),
  );
});

Deno.test("client: a browser that joins is sent a hello, tagged for it and first", () => {
  const r = live();
  r.transport.deliver(JSON.stringify({ peer: "join", id: 41 }));
  assertEquals(r.conn.bytes.length, 1);
  const { peerId, body } = untagMessage(r.conn.bytes[0]);
  assertEquals(peerId, 41);
  // version, 32-byte nonce, keyLen, key, port, ephemeralLen, ephemeral
  assertEquals(body[0], HELLO_VERSION);
  assertEquals(HELLO_VERSION, 2, "version 2 is the one that carries the port");
  assertEquals(body.length, 1 + 32 + 1 + 32 + 2 + 1 + 32);
  // AND THE PORT IS THE ONE THIS SERVER SERVES ON, which is what a phone pins its id against (2026-11-10).
  assertEquals((body[1 + 32 + 1 + 32] << 8) | body[1 + 32 + 1 + 32 + 1], PORT);
  assertEquals(r.client.peers, 1);
  assertEquals(r.client.state, "live");
});

Deno.test("client: two browsers each get a hello of their own, with a different nonce and counters from zero", () => {
  const r = live();
  const a = r.relay.join(11);
  const b = r.relay.join(22);
  assertEquals(a.hellos.length, 1);
  assertEquals(b.hellos.length, 1);
  assertNotEquals(hex(a.hellos[0].slice(1, 33)), hex(b.hellos[0].slice(1, 33)));
  // Both ask for something, and each answer is the first frame of ITS session.
  const sa = a.live.open();
  sa.write(enc("a-request"));
  const sb = b.live.open();
  sb.write(enc("b-request"));
  r.handlers.get(11)!.senders.get(sa.id)!.write(enc("a-answer"));
  r.handlers.get(22)!.senders.get(sb.id)!.write(enc("b-answer"));
  r.relay.pump();
  assertEquals(counters(r.conn, 11), [0]);
  assertEquals(counters(r.conn, 22), [0]);
  assertEquals(dec(a.live.heard[0].plaintext), "a-answer");
  assertEquals(dec(b.live.heard[0].plaintext), "b-answer");
  assertEquals(r.aead.repeats, [], "no (key, nonce) pair was sealed twice across the two sessions");
  assertEquals(r.client.peers, 2);
});

Deno.test("client: a frame for one browser never reaches another's handler", () => {
  const r = live();
  const a = r.relay.join(11);
  const b = r.relay.join(22);
  const sa = a.live.open();
  sa.write(enc("for-a-only"));
  sa.end();
  assertEquals(r.handlers.get(11)!.chunks, ["for-a-only"]);
  assertEquals(r.handlers.get(11)!.closes, [sa.id]);
  assertEquals(r.handlers.get(22)!.chunks, []);
  assertEquals(r.handlers.get(22)!.senders.size, 0);
  // And the same stream id in the other session is a different stream.
  const sb = b.live.open();
  sb.write(enc("for-b-only"));
  assertEquals(sb.id, sa.id, "both sessions number their streams from the start");
  assertEquals(r.handlers.get(22)!.chunks, ["for-b-only"]);
  assertEquals(r.handlers.get(11)!.chunks, ["for-a-only"]);
});

Deno.test("client: a browser leaving ends its session and its door work, and the other keeps serving", () => {
  const r = live();
  const a = r.relay.join(11);
  const b = r.relay.join(22);
  const sa = a.live.open();
  const sb = b.live.open();
  const senderA = r.handlers.get(11)!.senders.get(sa.id)!;
  r.relay.leave(11);
  assertEquals(r.handlers.get(11)!.cancelled, 1, "the leaver's in-flight work was cancelled");
  assertEquals(r.handlers.get(22)!.cancelled, 0, "and nobody else's");
  assertEquals(r.client.peers, 1);
  assertEquals(r.client.state, "live");
  assert(!r.conn.closed, "a browser leaving does not touch the connection");
  // A late answer for the browser that left is written nowhere.
  const before = r.conn.sent.length;
  senderA.write(enc("too late"));
  senderA.end();
  assertEquals(r.conn.sent.length, before);
  // The one that stayed is served as before.
  sb.write(enc("still here"));
  r.handlers.get(22)!.senders.get(sb.id)!.write(enc("still answered"));
  r.relay.pump();
  assertEquals(r.handlers.get(22)!.chunks, ["still here"]);
  assertEquals(dec(b.live.heard[0].plaintext), "still answered");
  // Frames the relay still had in flight for the one that left are named and ignored.
  r.transport.deliver(a.live.sent[0]);
  assert(r.logs.some((line) => line.includes("PEER_UNKNOWN")));
  // A second leave for the same id is nothing.
  r.relay.leave(11);
  assertEquals(r.client.peers, 1);
});

Deno.test("client: a refused frame ends that one session and leaves the connection up", () => {
  const r = live();
  const a = r.relay.join(11);
  const b = r.relay.join(22);
  const sa = a.live.open();
  const sb = b.live.open();
  // The relay replays a's open frame: its counter is not the next one, which is a refusal of the SESSION.
  // AND THE REFUSAL IS THIS END'S ALONE (2026-11-03): nothing is sent to the relay about it, because a device has
  // no word for "close that browser" any more - the session stops, and the relay learns nothing.
  const sentBefore = r.conn.sent.length;
  r.relay.fromBrowser(11, a.live.sent[0]);
  assertEquals(r.relay.controls, [], "no browser is ever refused to the relay");
  assertEquals(r.conn.sent.length, sentBefore, "and nothing was sent in answer");
  assertEquals(r.client.state, "live");
  assert(!r.conn.closed, "the connection stayed up");
  assertEquals(r.client.failures, 0);
  assertEquals(r.client.peers, 1);
  assertEquals(r.handlers.get(11)!.cancelled, 1);
  assert(
    r.logs.some((line) => line.includes("peer=11 refused FRAME_OUT_OF_ORDER")),
    r.logs.join("\n"),
  );
  // The other browser did not notice.
  sb.write(enc("unaffected"));
  assertEquals(r.handlers.get(22)!.chunks, ["unaffected"]);
  assertEquals(r.relay.controls, []);
  assert(sa.id > 0);
});

Deno.test("client: a message tagged for nobody, or not tagged at all, is named and ignored", () => {
  const r = live();
  const a = r.relay.join(11);
  const sent = r.conn.sent.length;
  // Unknown id.
  const stranger = new Uint8Array(4 + 20);
  new DataView(stranger.buffer).setUint32(0, 99);
  r.transport.deliver(stranger);
  // Shorter than a tag.
  r.transport.deliver(new Uint8Array([0, 0, 1]));
  // Tagged for browser 0, which is no browser.
  r.transport.deliver(new Uint8Array(12));
  // A control message that is not one of ours, one that is out of range, and the word this protocol used to
  // have: `drop` is not a control frame any more, so it is text this end does not know (2026-11-03).
  r.transport.deliver(JSON.stringify({ peer: "join", id: 0 }));
  r.transport.deliver(JSON.stringify({ peer: "dance", id: 5 }));
  r.transport.deliver(JSON.stringify({ peer: "drop", id: 11 }));
  assertEquals(r.client.state, "live");
  assertEquals(r.client.peers, 1);
  assertEquals(r.conn.sent.length, sent, "nothing was sent in answer");
  for (const code of ["PEER_UNKNOWN", "PEER_TAG_SHORT", "PEER_TAG_ZERO"]) {
    assert(r.logs.some((line) => line.includes(code)), code + " not named: " + r.logs.join(" | "));
  }
  // The browser that was there is still served.
  a.live.open();
  assertEquals(r.handlers.get(11)!.senders.size, 1);
});

Deno.test("client: browsers coming and going never touch the connection or the backoff", () => {
  const r = live();
  for (let id = 1; id <= 6; id++) {
    const browser = r.relay.join(id);
    browser.live.open();
    r.relay.leave(id);
  }
  assertEquals(r.client.state, "live");
  assertEquals(r.client.failures, 0);
  assertEquals(r.transport.dials.length, 1, "one dial, however many browsers came");
  assertEquals(r.client.peers, 0);
});

Deno.test("client: losing the connection ends every session, and the redial follows the usual backoff", () => {
  const r = live();
  r.relay.join(11).live.open();
  r.relay.join(22).live.open();
  const senderA = [...r.handlers.get(11)!.senders.values()][0];
  const first = r.conn;
  r.transport.drop(1006, "");
  assertEquals(r.client.state, "waiting");
  assertEquals(r.client.failures, 1);
  assertEquals(r.client.peers, 0);
  assertEquals(r.handlers.get(11)!.cancelled, 1);
  assertEquals(r.handlers.get(22)!.cancelled, 1);
  // The first delay's ceiling is `baseMs`, and equal jitter keeps it in the top half of that.
  assert(r.client.delayMs >= 250 && r.client.delayMs <= 500, "delay " + r.client.delayMs);
  r.tick(1000);
  assertEquals(r.transport.dials.length, 2);
  const second = r.transport.open();
  assertEquals(r.client.state, "live");
  assertEquals(
    second.sent,
    [LINK_GREETING_ACK],
    "a reconnect has no sessions until the relay says who is there - and says nothing but its greeting answer",
  );
  // A late answer from a session of the old connection goes nowhere, not onto the new one.
  senderA.write(enc("stale"));
  assertEquals(second.sent, [LINK_GREETING_ACK], "a stale session wrote onto the new socket");
  assertEquals(first.sent.length > 0, true);
  // The browsers the relay still holds are told to join again, and each is a NEW session: a new hello.
  const again = r.relay.join(33);
  assertEquals(again.hellos.length, 1);
  assertEquals(r.client.peers, 1);
  assertNotEquals(
    hex(again.hellos[0].slice(1, 33)),
    hex(untagMessage(first.bytes[0]).body.slice(1, 33)),
  );
});

// DELETED 2026-11-12 (the owner's `删`): the test "a socket that goes quiet is declared dead after three
// heartbeats, and not before". It asserted the machine's presence ping on HEARTBEAT_MS and the idle-timeout
// death that followed it - both deleted with the beat (`relay/dial_out.ts` `tick`). WHAT COVERS WHAT NOW:
// death on silence, by the free probe verdict ("A SOCKET THAT DIED WHILE NOBODY WAS LOOKING IS NOTICED INSIDE
// THE BOUND AND REDIALLED"); every session ending with a link that dies, by that same test (`peers === 0`) and
// by "stop() ends every session and the connection" (handler cancelled); and the absence of a beat, by
// "NOTHING IS SENT ON A BEAT" just below, which is the new intended truth.

Deno.test("client: A MACHINE WITH NOBODY LOOKING ASKS ONE FREE QUESTION AND NOTHING ELSE", () => {
  // THE CARD THAT TOOK THE BEAT AWAY (t20261104-064308-d5a4) AND THE ONE THAT GAVE THE PROBE BACK (2026-11-06).
  // The beat was 5,760 frames a day - a ping every HEARTBEAT_MS, each one a wake-up and a billable request -
  // spent so that a green dot would already be fresh if somebody happened to look. That is still gone: no
  // presence ping, no session traffic, one minute of a rig's time and nothing on the wire but the probe.
  //
  // WHAT IS NOT GONE IS THE QUESTION EVERY IDLE TUNNEL HAS TO ASK: is my socket still there? The edge's runtime
  // answers it for free (`setWebSocketAutoResponse`), so it is the one thing a machine nobody watches may say.
  const r = live();
  let answered = 0;
  for (let at = 0; at < 60_000; at += 1000) {
    r.tick(1000);
    // THE EDGE'S RUNTIME ANSWERS EACH PROBE, once for once. This is `setWebSocketAutoResponse`: the object is
    // never scheduled, and the answer arrives as an ordinary frame on the machine's own socket.
    const probes = r.conn.texts.filter((t) => t === LINK_ALIVE).length;
    if (probes > answered) {
      answered = probes;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
    assertEquals(r.client.state, "live", "an answered link was declared dead at " + at + "ms");
  }
  assertEquals(
    r.conn.texts.filter((t) => t === LINK_PING).length,
    0,
    "the presence beat went out while nobody was looking",
  );
  assert(answered >= 25, "an idle socket was asked " + answered + " times in a minute");
  assertEquals(
    r.conn.sent.filter((m) => typeof m !== "string").length,
    0,
    "an idle socket carried binary",
  );
});

Deno.test("client: A SOCKET THAT DIED WHILE NOBODY WAS LOOKING IS NOTICED INSIDE THE BOUND AND REDIALLED", () => {
  // THE OWNER'S SYMPTOM, AS A SEQUENCE (2026-11-06): a relay deploy replaces the Durable Object, the peer is
  // gone, no close frame arrives, and no browser is attached. Before this test's behaviour existed the machine
  // sat on the corpse - measured on a real loombot against a frozen peer: 160 s, not one frame, no redial, both
  // sockets still ESTABLISHED. A socket whose peer vanished raises no error, ever, so SILENCE is the evidence
  // and it has to be asked for.
  const r = live();
  let noticed = -1;
  for (let at = 1000; at <= ALIVE + ALIVE_TIMEOUT + 5000; at += 1000) {
    const was = r.client.state;
    r.tick(1000);
    if (was === "live" && r.client.state === "waiting") {
      noticed = at;
      break;
    }
  }
  assert(noticed > 0, "a dead socket with nobody looking was never noticed");
  assert(
    noticed <= ALIVE + ALIVE_TIMEOUT,
    "noticed after " + noticed + "ms, and the bound is " + (ALIVE + ALIVE_TIMEOUT) + "ms",
  );
  assert(
    r.logs.some((line) => line.startsWith("dead: no answer to the liveness probe")),
    "the link was taken down without a line saying why: " + JSON.stringify(r.logs),
  );
  assert(r.conn.closed, "the socket this end gave up on is closed");
  assertEquals(r.client.peers, 0);
  // THE FIRST RUNG OF THE LADDER, in the same band as any other close: half the base to the base, and never
  // zero - so a peer that dies the moment it connects cannot be redialled in a spin.
  assert(
    r.client.delayMs >= 250 && r.client.delayMs <= 500,
    "the first wait after a silent death is " + r.client.delayMs + "ms",
  );
  // AND THE CALLER'S OWN TIMER IS THE REDIAL: one second later there is a second dial out.
  const before = r.transport.dials.length;
  r.tick(1000);
  assertEquals(r.transport.dials.length, before + 1, "the retry never went out");
});

Deno.test("client: it never gives up on a tunnel that keeps dying, and its state says so the whole time", () => {
  // NO GIVE-UP, AND NOTHING SILENT (2026-11-06). `stop()` is a PERSON's act (or a replaced identity); a socket
  // that dies ten times in a row is ten redials, with a capped ladder, and the state a panel reads never
  // becomes terminal without somebody having pressed something.
  const r = live();
  const readable = new Set(["connected", "reconnecting"]);
  for (let round = 0; round < 10; round++) {
    for (let at = 0; at < ALIVE + ALIVE_TIMEOUT + 1000 && r.client.state === "live"; at += 1000) {
      r.tick(1000);
    }
    assertEquals(r.client.state, "waiting", "round " + round + " never noticed its dead socket");
    assert(typeof r.client.since === "number", "the state carries no instant for a panel to print");
    for (let waited = 0; r.client.state === "waiting" && waited < 60_000; waited += 1000) {
      r.tick(1000);
    }
    assertEquals(r.client.state, "dialing", "round " + round + " never redialled");
    r.transport.open();
    assertEquals(r.client.state, "live");
    assert(readable.size === 2);
  }
  assertEquals(r.transport.dials.length, 11, "ten deaths, one dial out each and the first");
  assertEquals(r.client.state, "live");
  // THE LADDER IS CAPPED AND NEVER ABANDONED: the rig's cap is 4 s, and every wait inside it is positive.
  assert(
    r.client.delayMs > 0 && r.client.delayMs <= 4000,
    "the ladder ended at " + r.client.delayMs,
  );
});

/**
 * ============ THE LID CLOSED: A MACHINE THAT WAS NOT RUNNING IS NOT A MACHINE THAT IS BEHIND ============
 *
 * THE OWNER'S BUG (2026-11-07), and the mechanism is not a slow probe. A sleeping laptop runs no timer at all, and
 * on the way back each interval fires ONCE, having missed its whole span. So the link's own clock folds the jump in
 * one capped step - that is `GuardedClock` doing its job, because a wall clock is not evidence about a socket - and
 * the "silence" the probe reasons about is a silence that never happened. What the socket really WAS while no code
 * ran is unknown: the relay may have reaped it, the edge may have dropped it, and this end would go on asking a
 * corpse for the whole probe budget before concluding anything.
 *
 * SO THE EVIDENCE IS THE GAP BETWEEN TWO OF THE CALLER'S OWN TICKS, not the silence in between: a minute with no tick
 * means the PROCESS was not running, and no socket is a fact after that. This is not a shorter probe - the grid
 * stays exactly as it was and a busy machine keeps its one cheap question per interval (the test above) - it is a
 * different event with its own evidence.
 */
Deno.test("client: A MACHINE THAT SLEPT REDIALS ON THE FIRST TICK AFTER IT WAKES (2026-11-07)", () => {
  const r = live();
  r.relay.join(11).live.open();
  // HALF A MINUTE OF ORDINARY LIFE, with the edge answering every probe: the grid this change must not move.
  let answered = 0;
  for (let at = 0; at < 30_000; at += 1000) {
    r.tick(1000);
    const probes = r.conn.texts.filter((t) => t === LINK_ALIVE).length;
    if (probes > answered) {
      answered = probes;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
  }
  assertEquals(r.client.state, "live");
  assert(answered >= 14, "the probe grid changed: " + answered + " questions in thirty seconds");
  const dials = r.transport.dials.length;
  const logged = r.logs.length;

  // *** THE LID CLOSES FOR A MINUTE, AND NOT ONE TICK RUNS IN IT. ***
  r.wake(61_000);

  // ONE TICK IS ENOUGH. Without this rule the link needed the whole probe budget ON TOP of the sleep -
  // `ALIVE + ALIVE_TIMEOUT` of further pretend time - before it concluded anything, which on a real machine is
  // the minute the owner spent looking at a phone that said his machine was not connected to the relay.
  assertEquals(
    r.client.state,
    "waiting",
    "the first tick after a minute of no ticks trusted the socket",
  );
  assert(r.conn.closed, "the socket a waking machine cannot trust is still open");
  const woke = r.logs.slice(logged).find((line) => line.startsWith("woke:"));
  assert(woke !== undefined, "the wake was not logged: " + JSON.stringify(r.logs.slice(logged)));
  assert(woke.includes("61000ms"), "the line does not say how much time was skipped: " + woke);
  assertEquals(r.client.peers, 0, "a session survived on a socket this end had given up on");
  assertEquals(r.handlers.get(11)!.cancelled, 1);
  // THE FIRST RUNG OF THE SAME LADDER, because it is the same act: a close this end decided on.
  assert(r.client.delayMs >= 250 && r.client.delayMs <= 500, "delay " + r.client.delayMs);

  // AND THE CALLER'S OWN TIMER IS THE REDIAL, one second later - not a second round of the probe grid.
  r.tick(1000);
  assertEquals(r.transport.dials.length, dials + 1, "no redial went out after the wake");
  r.transport.open();
  assertEquals(r.client.state, "live");
  // A TUNNEL AGAIN, and the browser that is still there is introduced on the new socket with a fresh session - a
  // new nonce, so a new key.
  const again = r.relay.join(11);
  assertEquals(
    again.hellos.length,
    1,
    "a browser re-joined and got no hello: " + JSON.stringify(r.logs),
  );
  assertEquals(r.client.peers, 1);
});

/**
 * ============ THE FLAP: A CLOSE ABOUT A SOCKET THIS END GAVE UP ON IS NOT NEWS ABOUT THE LINK ============
 *
 * THE OWNER'S SECOND HALF (2026-11-07): after the lid came back the tunnel was up for a few seconds and then went
 * down again, and STAYED down - `tailscale` was fine throughout, so the network was never the subject.
 *
 * WHAT THE RELAY DOES, checked in its own code (`loom-hq/apps/loom-relay/object.ts` `deviceArrives`): it accepts the
 * NEW socket first and then hangs up every other OPEN device socket with `DEVICE_REPLACED_CLOSE` -
 * `for (const old of older) this.hangUp(old, DEVICE_REPLACED_CLOSE)`. The new socket is never the one closed, and
 * the relay answers the identity question on the close side too (`webSocketClose`: `if (this.devices().some((device)
 * => device !== ws)) return;` - a replaced socket's late close "means nothing").
 *
 * THIS END HAS NO SUCH LINE. One `DialOut` lives for the whole process and hands ITSELF as the event listener to
 * every dial it makes, so a socket it discarded a second ago reports its end into the listener of the socket it is
 * on NOW. With code 4004 that is `stop()` - the PARK that is right for a second loombot and wrong for a stale twin of
 * this one - and a parked link never dials again. That is the flap's shape exactly: up, down, and quietly dead.
 */
Deno.test("client: a close about the socket this end gave up on does not take the live one down", () => {
  const r = live();
  r.relay.join(11).live.open();
  const stale = r.conn;
  // THE LINK DIES ONCE AND IS DIALLED AGAIN - an ordinary close here (a relay deploy, a dropped socket, or the
  // wake rule's own act): the setup is one rule so the test is about only the one it names.
  r.transport.drop(1006, "");
  r.tick(1000);
  const fresh = r.transport.open();
  r.relay.join(11).live.open();
  assertEquals(r.client.state, "live");
  assertEquals(r.client.peers, 1);

  // AND NOW THE OLD SOCKET'S OWN CLOSE LANDS: the code the relay sends the machine's old socket the moment the new
  // one replaces it, arriving after the new one is live.
  r.transport.dropConn(stale, DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
  assertEquals(
    r.client.state,
    "live",
    "a close about a socket this end had given up on took the live link down",
  );
  assertEquals(r.client.peers, 1, "the browser's session went with it");
  assert(
    !r.logs.some((line) => line.includes("another loombot has taken this machine's identity")),
    "the machine parked on its own stale socket's close: nothing dials after stop()",
  );
  assert(r.logs.some((line) => line.startsWith("stale:")), "the stale close was not even logged");

  // AND THE LIVE LINK IS STILL A LINK: the probe grid runs on it, and its own answers still land.
  r.tick(ALIVE);
  assert(
    fresh.texts.includes(LINK_ALIVE),
    "the live socket was not asked whether it is still there",
  );
  r.transport.deliver(LINK_ALIVE_ACK);
  assertEquals(r.client.state, "live");
});

Deno.test("client: 4004 about the socket this end HOLDS now REDIALS - the park is deleted (2026-11-10)", () => {
  // **THE PARK IS GONE** (card t20261110-214539-c416, the owner's ruling: `767f就不需要了。没有互踢之后就没必要保留
  // 这个逻辑了`). It existed because a relay holds one slot per DEVICE and the id was the KEY, so two loombots
  // in one workdir took each other's place and a redial was an infinite mutual eviction. An id is now the key
  // PLUS the port, so two servers are two slots: what is left of this close is a DUPLICATE taking ONE
  // SERVER's own slot, and the answer to that is the answer to every other close - wait the backoff out and
  // dial again. `stop()` here was the one thing that made a transient duplicate permanent.
  const r = live();
  const dials = r.transport.dials.length;
  r.transport.drop(DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
  assertEquals(r.client.state, "waiting", "waited out like any other close: " + r.logs.join("\n"));
  // ONE LINE SAYING WHAT IT WAS, because a person reading a log should know why the link went away.
  const said = r.logs.filter((line) => line.includes("took this server's slot"));
  assertEquals(said.length, 1, "one line: " + r.logs.join("\n"));
  // AND THEN IT DIALS AGAIN, which is the whole of this test: no amount of time passes in which the link is
  // stuck. The backoff is the rig's own (base 500), so one tick past it is enough.
  r.tick(4_000);
  assertEquals(
    r.transport.dials.length,
    dials + 1,
    "it did not redial: " + r.transport.dials.join(", "),
  );
  assertNotEquals(r.client.state, "stopped", "the link stopped itself");
});

Deno.test("client: the gap bound is four probe intervals - a stretched tick is not a sleep", () => {
  // THE THRESHOLD, BOTH SIDES OF IT, and the RATIO is the rule rather than the number: a machine under load, a GC
  // pause or a throttled tab stretches a tick and must not cost every browser its session (a replacement is one
  // round of re-joins at the relay - see the wake test). A minute cannot be an ordinary pause.
  assertEquals(WAKE_GAP_MS, ALIVE_MS * 4, "the wake bound left the probe grid it is derived from");
  const r = live();
  r.wake(WAKE_GAP_MS);
  assertEquals(r.client.state, "live", "a stretched tick was read as a machine that stopped");
  r.wake(WAKE_GAP_MS + 1);
  assertEquals(r.client.state, "waiting", "a minute of skipped time was read as an ordinary tick");
});

Deno.test("client: the probe is the machine's own word, and the presence beat is not spent on it", () => {
  // TWO CLOCKS, TWO WORDS (2026-11-06). The probe must never be `LINK_PING`: a ping is answered by the relay's
  // OBJECT through `webSocketMessage`, which is a wake-up and a billable request, and it is the word a presence
  // ask reads. The ack is not `LINK_PONG` for the mirrored reason - a runtime-answered pong would resolve
  // nothing.
  assertNotEquals(LINK_ALIVE, LINK_PING);
  assertNotEquals(LINK_ALIVE_ACK, LINK_PONG);
  const r = live();
  r.tick(ALIVE);
  // THE DIAL'S OWN ANSWER COMES FIRST AND IS NOT A PROBE (2026-11-17): `open` sends LINK_GREETING_ACK once.
  assertEquals(
    r.conn.texts,
    [LINK_GREETING_ACK, LINK_ALIVE],
    "the machine said something other than its own probe",
  );
  // AND A LINK CARRYING A SESSION'S OWN TRAFFIC IS NEVER PROBED: something arrived, so there is nothing to ask.
  r.transport.deliver(LINK_ALIVE_ACK);
  const sent = r.conn.texts.length;
  r.tick(ALIVE - 1000);
  assertEquals(r.conn.texts.length, sent, "a quiet-but-answered link was probed anyway");
});

Deno.test("client: it answers the relay's own ping with a pong - the machine's half of the question", () => {
  // THE RELAY'S ASK (object.ts `presence()`): it writes `LINK_PING` on the device socket at the moment a page
  // needs to know, and the machine's answer is the wire's existing `LINK_PONG`. No new vocabulary: the two
  // bytes both ends already read, said in the direction that used to be refused.
  const r = live();
  r.transport.deliver(LINK_PING);
  assertEquals(r.conn.texts, [LINK_GREETING_ACK, LINK_PONG], "the question went unanswered");
  assertEquals(r.client.state, "live");
});

Deno.test("client: NOTHING IS SENT ON A BEAT - ten simulated minutes with a panel attached is one probe and no ping", () => {
  // THE OWNER'S `删` (2026-11-12) AS THE NEW TRUTH, and the numbers that decided it are in `relay/dial_out.ts`
  // `tick`: in one 38-hour daemon run the beat's own verdict fired NOT ONCE, while the free probe caught 5 dead
  // links and the dial deadline 6. A panel being attached used to be the reason to ping every HEARTBEAT_MS; it
  // is no longer a reason to send anything at all. A link with somebody watching behaves exactly like a link
  // with nobody watching: it asks the free question about its own socket, and says nothing else.
  const r = live();
  r.relay.join(11).live.open();
  assertEquals(r.client.peers, 1, "the rig attached no panel");
  let answered = 0;
  for (let at = 0; at < 600_000; at += 1000) {
    r.tick(1000);
    // THE EDGE'S RUNTIME ANSWERS EACH PROBE (setWebSocketAutoResponse), so this link is genuinely healthy.
    const probes = r.conn.texts.filter((t) => t === LINK_ALIVE).length;
    if (probes > answered) {
      answered = probes;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
    assertEquals(
      r.client.state,
      "live",
      "a healthy link with a panel on it was declared dead at " + at + "ms",
    );
  }
  assertEquals(
    r.conn.texts.filter((t) => t === LINK_PING),
    [],
    "a beat went out while a panel was attached",
  );
  assertEquals(
    r.conn.texts.filter((t) => t === LINK_PONG),
    [],
    "the machine answered a presence ask nobody made",
  );
  assertEquals(
    new Set(r.conn.texts),
    new Set([LINK_GREETING_ACK, LINK_ALIVE]),
    "a machine with a panel attached said " + JSON.stringify([...new Set(r.conn.texts)]),
  );
  assert(answered >= 25, "the probe grid stopped asking: " + answered);
  assertEquals(r.client.peers, 1, "the panel was ended by a link that concluded nothing");
  // AND THE PANEL LEAVING CHANGES NOTHING (2026-11-06, unchanged): the probe, and nothing else.
  r.relay.leave(11);
  const after = r.conn.texts.length;
  r.tick(10_000);
  assertEquals(
    new Set(r.conn.texts.slice(after)),
    new Set([LINK_ALIVE]),
    "a machine nobody watched said " + JSON.stringify(r.conn.texts.slice(after)),
  );
});

Deno.test("client: stop() ends every session and the connection", () => {
  const r = live();
  r.relay.join(11).live.open();
  r.client.stop();
  assertEquals(r.client.state, "stopped");
  assertEquals(r.client.peers, 0);
  assertEquals(r.handlers.get(11)!.cancelled, 1);
  assert(r.conn.closed);
});

Deno.test("client: a clock that jumps can neither kill a live link nor stall a dead one", () => {
  const r = live();
  // FORWARD: what a laptop waking from sleep looks like to a wall clock. It is not ninety seconds of
  // silence, and liveness is concluded from TRAFFIC, so the link stays up.
  r.now.at += 600_000;
  r.client.tick();
  assertEquals(r.client.state, "live");
  // BACKWARD: NTP steps the clock back. It must neither resurrect activity nor stop the count of real time.
  r.now.at -= 600_000;
  r.client.tick();
  assertEquals(r.client.state, "live");
  // Real time still counts, one tick at a time, and the wake was ONE tick of guarded time rather than ten
  // minutes: two real seconds later this link has been quiet for three, which is under the liveness bound
  // (`ALIVE_TIMEOUT`), so it is alive - and the probes it sent are the evidence it is still asking. The point of
  // the guard is that a WAKE cannot be mistaken for a peer that went away.
  r.tick(2000);
  assertEquals(r.client.state, "live", "a clock jump was read as a dead peer");
  assert(
    r.conn.texts.includes(LINK_ALIVE),
    "the guarded clock left the link with no probe to answer",
  );
});

Deno.test("client: a hello that cannot be made fresh leaves that browser without a session, and says nothing", () => {
  // An RNG stuck on one value. The window remembers the nonce, so the SECOND session is refused before its
  // hello is ever sent - the seam keeping the property `protocol.ts` proves. It is one browser's refusal:
  // the connection and the first browser's session are left alone. AND NOTHING IS SENT ABOUT IT (2026-11-03):
  // this arm used to answer `drop`, which the relay turned into a terminal close for a person to read; now no
  // hello goes out, so that browser's join is unanswered and the RELAY's own deadline (`DEVICE_UNANSWERED_CLOSE`
  // 4005, retryable words) closes it. The refusal is named in the log, which is this end's only channel for it.
  const r = live(() => new Uint8Array(32));
  const a = r.relay.join(11);
  assertEquals(a.hellos.length, 1);
  const sent = r.conn.sent.length;
  const refused = r.relay.join(22);
  assertEquals(refused.hellos.length, 0, "that browser got no hello");
  assertEquals(r.conn.bytes.length, 1, "no second hello went out");
  assertEquals(r.conn.sent.length, sent, "and nothing was sent to the relay about it");
  assertEquals(r.relay.controls, []);
  assert(
    r.logs.some((line) => line.includes("HANDSHAKE_NONCE_REPLAY")),
    "the refusal must be named: " + r.logs.join(" | "),
  );
  assert(
    r.logs.some((line) => line.includes("PEER_NO_NONCE")),
    "and named as this end's own, with no session built: " + r.logs.join(" | "),
  );
  assertEquals(r.client.state, "live");
  assertEquals(r.client.peers, 1);
});

Deno.test("client: no join is ever refused - a full map is emptied, never a browser turned away", () => {
  const r = live();
  // THE BOUND IS THE TEST'S OWN INPUT, because it is the thing under test: fill the map to the brim read from
  // the constant, then ask for TEN more browsers. The card's own numbers are in here - the fourth, the fifth,
  // the tenth - and the promise is the same for all of them: a join is a browser the RELAY introduced, so it is
  // live, and this end has no basis and no vocabulary for refusing one (`drop` is deleted, 2026-11-03).
  for (let id = 1; id <= SESSION_CACHE_BOUND; id++) r.relay.join(id);
  assertEquals(r.client.peers, SESSION_CACHE_BOUND);
  for (let n = 1; n <= 10; n++) {
    const arrival = r.relay.join(SESSION_CACHE_BOUND + n);
    assertEquals(arrival.hellos.length, 1, "join " + n + " past the bound was refused a session");
    assertEquals(r.relay.controls, [], "a browser was refused to the relay: " + r.logs.join(" | "));
  }
  assertEquals(r.client.peers, SESSION_CACHE_BOUND, "and the map is still bounded");
  assertEquals(
    r.logs.filter((line) => line.includes("PEER_CACHE_EVICT")).length,
    10,
    "one eviction per join past the bound: " + r.logs.join(" | "),
  );
});

Deno.test("client: at the bound the OLDEST route is evicted, named, and the newest peer still routes", () => {
  const r = live();
  for (let id = 1; id <= SESSION_CACHE_BOUND; id++) r.relay.join(id);
  const arrival = r.relay.join(1000);
  assertEquals(arrival.hellos.length, 1, "the browser that arrived is served");
  // OLDEST-FIRST, by the only evidence this end has: the entry that has been here longest is the one whose
  // browser has had the most time to vanish without its `leave`. The entry after it is untouched, which is what
  // makes this an eviction and not a clear.
  assertEquals(r.handlers.get(1)!.cancelled, 1, "the oldest session's work was cancelled");
  assertEquals(r.handlers.get(2)!.cancelled, 0, "and the one after it is left alone");
  assert(
    r.logs.some((line) => line.includes("PEER_CACHE_EVICT") && line.includes("peer=1,")),
    "the eviction is named: " + r.logs.join(" | "),
  );
  // AND IT ROUTES CORRECTLY, both ways: a frame for the browser that just arrived reaches ITS handler, and one
  // for the route that was evicted is named by code and reaches nobody.
  arrival.live.open();
  r.relay.fromBrowser(1000, arrival.live.sent[0]);
  assertEquals(
    r.handlers.get(1000)!.senders.size,
    1,
    "the newest peer's frame reached its own session",
  );
  const sent = r.conn.bytes.length;
  r.transport.deliver(
    new Uint8Array([0, 0, 0, 1, 9, 9, 9]),
  );
  assertEquals(r.conn.bytes.length, sent, "nothing was written for the evicted route");
  assert(
    r.logs.some((line) => line.includes("refused PEER_UNKNOWN") && line.includes("peer=1")),
    "and the evicted route is named: " + r.logs.join(" | "),
  );
});

Deno.test("client: a second join for a live id replaces its session rather than sharing it", () => {
  const r = live();
  r.relay.join(11);
  const old = r.handlers.get(11)!;
  const again = r.relay.join(11);
  assertEquals(old.cancelled, 1, "the old session's work was cancelled");
  assertEquals(r.client.peers, 1);
  assertEquals(again.hellos.length, 1);
  assert(r.logs.some((line) => line.includes("PEER_REJOIN")));
});

Deno.test("dial-out: the NEXT dial offers the newest list, and the dial already out kept the one it used", () => {
  const r = rig();
  r.client.connect();
  assertEquals(
    r.transport.protocols,
    [ADMISSION.protocols],
    "the first dial offered what it was built with",
  );
  // THE WIRE AGES AND THE CALLER HANDS OVER A NEWER ONE (the lease inside the list is a signed statement with
  // an `exp` in it, and `loombot/relay.ts` is what renews it - card t20261019-030658-bf89).
  const newer = [...ADMISSION.protocols, "loom-lease.v1.newer.wire"];
  r.client.offer(newer);
  // THE DIAL ALREADY OUT IS NOT TOUCHED: an offer only decides what the NEXT one is given, which is what
  // makes it safe to hand over at any moment, in any state.
  assertEquals(
    r.transport.protocols[0],
    ADMISSION.protocols,
    "the dial already out kept the list it offered",
  );
  r.transport.drop(1006);
  r.tick(2000);
  assertEquals(r.transport.protocols.length, 2, "the link redialled");
  assertEquals(r.transport.protocols[1], newer, "and the redial carried the newer list");
});

Deno.test("client: a device id, a key, a nonce and a payload cannot appear in any log line", () => {
  const r = live();
  r.transport.deliver(JSON.stringify({ name: "SECRET-DEVICE-ID", nonce: "SECRET-KEY-VALUE" }));
  r.transport.deliver(
    new TextEncoder().encode("SECRET-PAYLOAD: not a frame, and not printable either"),
  );
  r.transport.deliver(JSON.stringify({ name: "laptop" }));
  // A browser comes, sends a payload with a secret in it, has a frame refused, and another one leaves.
  const a = r.relay.join(11);
  const b = r.relay.join(22);
  const s = a.live.open();
  s.write(enc("SECRET-PAYLOAD from a browser"));
  r.relay.fromBrowser(11, a.live.sent[0]);
  const tail = new Uint8Array(4 + 30);
  new DataView(tail.buffer).setUint32(0, 77);
  tail.set(enc("SECRET-PAYLOAD for nobody"), 4);
  r.transport.deliver(tail);
  r.relay.leave(22);
  const secrets = [
    hex(DEVICE_KEY),
    ADMISSION.id,
    ADMISSION.token,
    hex(a.hellos[0].slice(1, 33)),
    hex(b.hellos[0].slice(1, 33)),
    hex(transcriptKey(a.hellos[0])),
    hex(transcriptKey(b.hellos[0])),
  ];
  const log = r.logs.join("\n") + "\n" + r.conn.texts.join("\n");
  assert(!log.includes("SECRET"), "a secret reached the log:\n" + log);
  for (const secret of secrets) {
    assert(!log.includes(secret), "key material reached the log:\n" + log);
  }
  assert(r.logs.length > 0, "the test measured nothing: the client logged nothing at all");
  assert(r.logs.some((line) => line.includes("refused")), "the refusal paths were not exercised");
});

Deno.test("client: a dial the transport throws on is logged by the error's name, never its message", () => {
  // A runtime's message can quote what it was asked to dial with, which is the token.
  const logs: string[] = [];
  const client = new DialOut({
    url: URL,
    transport: {
      dial(_url, protocols) {
        throw new Error("cannot dial with " + protocols.join(" and ") + " at " + URL);
      },
    },
    protocols: ADMISSION.protocols,
    session: deviceSessions({
      aead: new RecordingAead(),
      deriveKey: transcriptKey,
      deviceKey: DEVICE_KEY,
      port: PORT,
      random: countingBytes(),
    }),
    handler: () => new RecordingHandler(),
    log: (line) => logs.push(line),
  });
  client.connect();
  const log = logs.join("\n");
  assert(log.includes("dial failed"), "the failure was not logged:\n" + log);
  for (const secret of [ADMISSION.token, ADMISSION.id, "SECRET"]) {
    assert(!log.includes(secret), "a secret reached the log:\n" + log);
  }
});

/**
 * TWO SERVERS ON ONE MACHINE: TWO PORTS, TWO IDS, AND NO SLOT TO FIGHT OVER (2026-11-10).
 *
 * THE MEASUREMENT THE CARD ASKS FOR, scripted rather than wished: the only relay rule modelled here is the one
 * `loom-hq/apps/loom-relay/object.ts` `deviceArrives` implements - a newer socket on a device's path closes
 * every older socket on THAT path with `DEVICE_REPLACED_CLOSE` - and what decides which path a server lands on
 * is the id its `(key, port)` derives.
 *
 * SO: two servers on one key and two ports must never see the close, and two dials on ONE port must - and then
 * the displaced one must redial instead of stopping. That is what makes `DEVICE_REPLACED_CLOSE` a duplicate
 * rather than an eviction, and it is why the park is deletable at all.
 */
Deno.test("client: two servers on one key and different ports never take each other's slot; one port does (2026-11-10)", async () => {
  const idA = await deviceIdOfKey(DEVICE_KEY, 7777);
  const idB = await deviceIdOfKey(DEVICE_KEY, 7788);
  assertNotEquals(idA, idB, "one key and two ports are two ids: " + idA);
  const urlA = "wss://relay.invalid/server/" + idA + "/device";
  const urlB = "wss://relay.invalid/server/" + idB + "/device";
  // THE SLOT TABLE, and it is the relay's one rule: a path holds at most one live socket, newest wins.
  const slots = new Map<string, Rig>();
  /** One server dialling: the arrival closes whatever held that path before, as the relay does. */
  function dialAt(url: string): Rig {
    const holder = slots.get(url);
    const r = rig(countingBytes(), url);
    r.client.connect();
    r.transport.open();
    if (holder !== undefined) {
      holder.transport.drop(DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
    }
    slots.set(url, r);
    return r;
  }
  const a = dialAt(urlA);
  assertEquals(a.client.state, "live");
  const b = dialAt(urlB);
  assertEquals(b.client.state, "live");
  assertEquals(
    a.client.state,
    "live",
    "a server on ANOTHER port took this one's slot: " + a.logs.join("\n"),
  );
  assertEquals(a.logs.filter((line) => line.includes("took this server's slot")).length, 0);

  // AND THE SAME PORT TWICE IS THE OTHER HALF: the newcomer takes the slot, the older socket is told, and
  // the displaced server dials again rather than stopping.
  const a2 = dialAt(urlA);
  assertEquals(a2.client.state, "live");
  assertEquals(a.client.state, "waiting", "the displaced one waited: " + a.logs.join("\n"));
  assertEquals(a.logs.filter((line) => line.includes("took this server's slot")).length, 1);
  const dials = a.transport.dials.length;
  a.tick(4_000);
  assertEquals(
    a.transport.dials.length,
    dials + 1,
    "and it dialled again: " + a.transport.dials.join(", "),
  );
});

Deno.test("client: the close is the CODE and no sentence is read at all (2026-10-29, kept 2026-11-10)", () => {
  // THE TRAP THIS CLOSES. The park used to be decided by comparing the relay's English sentence character for
  // character, so one edited word in prose nobody had thought of as an interface was an infinite mutual
  // eviction between two machines on one key. MEASURED through this rig before the change, two dials on one
  // key: with the sentence exactly as the relay sends it, one dial each and the older one parked; with the
  // sentence ending in a full stop instead of nothing, SEVEN DIALS EACH IN SIXTY SECONDS and neither parked.
  //
  // THE PARK IS GONE AND THIS PROPERTY IS NOT: `DEVICE_REPLACED_CLOSE` is now an ordinary close, so what the
  // reasons below can move is the LINE this end prints - never whether it dials again. A reason that changed
  // the behaviour would be the same defect wearing the new code, which is why every one of them is walked.
  for (
    const reason of [
      "",
      "replaced by a newer connection",
      "replaced by a newer connection.",
      "REPLACED BY A NEWER CONNECTION",
      "别处接管了这台机器",
    ]
  ) {
    const r = live();
    r.transport.drop(DEVICE_REPLACED_CLOSE.code, reason);
    assertEquals(
      r.client.state,
      "waiting",
      "code " + DEVICE_REPLACED_CLOSE.code + " with reason " + JSON.stringify(reason) +
        " was not waited out like any other close: " + r.logs.join("\n"),
    );
    r.tick(4_000);
    assertEquals(
      r.transport.dials.length,
      2,
      "and it did not redial: " + r.transport.dials.join(", "),
    );
  }
});

Deno.test("client: the legacy pair NO LONGER parks, and no close reason is compared anywhere on this end (2026-10-30)", async () => {
  // THE ABSENT THING, ASSERTED. Until 2026-10-30 a replacement could be said two ways and this end parked on
  // both, so that a relay deployed before the code existed could still tell a machine it had been replaced
  // (`1000` + "replaced by a newer connection"). With ONE machine, restarted whenever its owner is asked, no
  // dial can come from a build that predates the code - so the arm is deleted, and this test says so by
  // closing the link with exactly the bytes that used to park it and watching it DIAL AGAIN.
  const older = live();
  older.transport.drop(1000, "replaced by a newer connection");
  assertEquals(
    older.client.state,
    "waiting",
    "the legacy pair is an ordinary close now: " + older.logs.join("\n"),
  );
  older.tick(1000);
  assertEquals(
    older.transport.dials.length,
    2,
    "and it dialled again: " + older.transport.dials.join(", "),
  );

  // AND NO REASON IS COMPARED BY ANY OTHER ARM EITHER: `1000` needs no words at all to be ordinary, and the
  // one close that parks does it on the number (the test above walks five different reasons through 4004).
  const ordinary = live();
  ordinary.transport.drop(1000, "");
  assertEquals(
    ordinary.client.state,
    "waiting",
    "1000 with no words is a normal closure, not an eviction",
  );

  // THE MECHANISM, NOT THE EXAMPLE: a `reason` that is ever COMPARED is the defect this deletion closes, so
  // the source is read and the only `reason` this file may have is the one it PRINTS. A mutant that adds
  // `&& reason === ...` back - with any wording - turns this red.
  const source = await Deno.readTextFile(
    new globalThis.URL("../relay/dial_out.ts", import.meta.url),
  );
  assertEquals(
    /reason\s*===|===\s*reason/.test(source),
    false,
    "relay/dial_out.ts compares a close reason again",
  );
  assertEquals(
    source.includes("LEGACY_DEVICE_REPLACED_CLOSE"),
    false,
    "the legacy close is referenced from relay/dial_out.ts again",
  );
});

/**
 * A DIAL THAT NEVER FINISHES IS A FAILED DIAL (2026-11-17, measured on real sockets against a frozen peer).
 *
 * `open` and `closed` are the only two events that end a dial, so an upgrade the far end never answers left the
 * link in `dialing` for ever: measured, the corpse was concluded at 45 s, the socket taken down, the first rung
 * waited 442 ms and the redial went out - and then 104 s in which not one frame was sent and not one line was
 * logged, while `/apis/server` read the link as "reconnecting" with a `since` that never moved again. That is a
 * machine only a restart brings back, and the deadline was the one thing missing from it.
 */
Deno.test("client: a dial that is never answered is given up on, and the next one is made", () => {
  const r = rig(undefined, undefined, { dialTimeoutMs: 3000 });
  r.client.connect();
  assertEquals(r.client.state, "dialing");
  assertEquals(r.transport.dials.length, 1);

  // THREE TICKS WITH NO ANSWER: the attempt is over, counted like any other failure, and the link waits.
  r.tick(3000);
  assert(
    r.logs.some((line) => line.includes("the dial had no answer in 3000ms")),
    "the deadline said nothing: " + r.logs.join(" | "),
  );
  assertEquals(r.client.state, "waiting");
  assertEquals(r.client.failures, 1);

  // AND THE NEXT DIAL COMES OFF THE SAME LADDER EVERY OTHER DEATH USES: the first rung is sub-second.
  r.tick(1000);
  assertEquals(r.client.state, "dialing");
  assertEquals(r.transport.dials.length, 2);

  // NOTHING WAS WRITTEN TO A SOCKET THAT NEVER OPENED: the deadline ends an attempt, it does not invent one.
  assertEquals(r.transport.conns.length, 0);
});

/**
 * ============ THE GREETING, FROM THE MACHINE'S SIDE (2026-11-17) ============
 *
 * The relay's object says LINK_GREETING once, at construction, on the machine's socket. These three tests are
 * the machine's half of that contract, and they are written against the WIRE'S OWN CONSTANT rather than a
 * string, because the other end of the contract is in another repository.
 */
Deno.test("client: a greeting from a NEW relay object takes the link down and redials, at once", () => {
  // THE OWNER'S SYMPTOM, AS ONE FRAME. After a deploy replaces the Durable Object, the edge's RUNTIME goes on
  // answering every LINK_ALIVE (it outlives the object), so the probe grid proves nothing and the machine sits
  // on a corpse - measured 2026-11-17: 145 s on real sockets, 41 probes, 41 acks, not one transition. The
  // greeting is the one frame that says the object is new, and this end must not need a second one.
  const r = live();
  // A browser is attached, so this is the case where a session exists to be told the link died.
  r.transport.deliver(JSON.stringify({ peer: "join", id: 1 }));
  assertEquals(r.client.peers, 1);
  const dials = r.transport.dials.length;
  const logged = r.logs.length;

  r.transport.deliver(LINK_GREETING);

  // AT ONCE: no tick, no probe budget, no second frame.
  assertEquals(r.client.state, "waiting", "a greeted link is still trusted");
  assert(r.conn.closed, "the socket a new object holds is still open");
  assertEquals(r.client.peers, 0, "a browser session outlived the link it was on");
  const line = r.logs.slice(logged).find((l) => l.startsWith("greeted:"));
  assert(line !== undefined, "the greeting was acted on without a line saying so");
  // AND THE LADDER IS THE ORDINARY ONE: the next tick dials, which is how this machine re-announces itself to
  // the object that just greeted it (the relay has no attachment for this machine until a socket arrives).
  r.tick(1000);
  assertEquals(r.transport.dials.length, dials + 1, "the greeted link did not redial");
});

Deno.test("client: a greeting is not the machine's own traffic, and the machine's own answer is not a greeting", () => {
  // TWO SEPARATE FACTS, AND BOTH ARE ABOUT WHAT THE GREETING MUST NOT DO.
  // (a) The greeting is the RELAY's frame and not this end's traffic, so it must never be counted as something
  //     sent: `sent()` belongs to real outbound frames, and the beat it used to keep in step is deleted (2026-11-12).
  // (b) The machine's answer, LINK_GREETING_ACK, is a word this end SENDS and never receives. A relay that
  //     echoed one back would be a relay with nothing to say, and it must not be mistaken for a greeting.
  const r = live();
  r.transport.deliver(LINK_GREETING_ACK);
  assertEquals(r.client.state, "live", "the machine's own answer was read as a greeting");
  assertEquals(r.conn.closed, false);
  assertEquals(r.logs.filter((l) => l.startsWith("greeted:")).length, 0);
});

Deno.test("client: the machine ANSWERS the greeting on every dial, once, and the answer is the wire's own word", () => {
  // WHY AN ANSWER EXISTS AT ALL: a greeting is not a question, so a machine that was already healthy has
  // nothing to do with it - and "nothing" has to be a fact the relay can see rather than a promise. The answer
  // is sent on EVERY dial, unconditionally, because the greeting that caused a dial arrives before the
  // connection is open to read it on (the relay says it inside the handshake, the 101 comes after).
  const r = rig();
  r.client.connect();
  const first = r.transport.open();
  assertEquals(
    first.texts,
    [LINK_GREETING_ACK],
    "the dial did not answer the greeting, or answered twice",
  );
  // AND ONCE PER DIAL, NOT ONCE PER TICK: a minute of ticks on a healthy link adds no second answer.
  for (let i = 0; i < 20; i++) {
    r.tick(1000);
    r.transport.deliver(LINK_ALIVE_ACK);
  }
  assertEquals(first.texts.filter((t) => t === LINK_GREETING_ACK).length, 1);
  // THE SECOND DIAL ANSWERS TOO - that is the dial a greeting may have caused.
  r.transport.drop();
  r.tick(1000);
  const second = r.transport.open();
  assertEquals(second.texts, [LINK_GREETING_ACK]);
  // THE WORDS ARE THE WIRE'S AND ARE NOT EACH OTHER: a greeting that shared a spelling with the liveness pair
  // would be answered by the runtime and the machine would never see it.
  assertEquals(LINK_GREETING, "loom-new");
  assertEquals(LINK_GREETING_ACK, "loom-new-ack");
  assertNotEquals(LINK_GREETING, LINK_ALIVE);
  assertNotEquals(LINK_GREETING, LINK_PING);
  assertNotEquals(LINK_GREETING_ACK, LINK_ALIVE_ACK);
});

/**
 * ============ THE LADDER DOES NOT STOP (2026-11-18, measured) ============
 *
 * THE OWNER'S PHONE SAID `no answer from it` FOR HOURS AND A RESTART OF LOOMBOT ENDED IT AT ONCE, so the one
 * candidate this file had not ruled out is that the REDIAL LADDER ITSELF gives up: a cap that stops counting, a
 * `stop()` on some path, a state with no exit. Driven here on a hand clock - six hours in about a second, no
 * socket and no sleep - against a peer that is described by one word.
 *
 * IT DOES NOT. Six hours of a peer that never answers leaves 600-odd attempts, a delay never above `maxMs`, and
 * a line for every one of them. What the ladder cannot do is leave `live`, and the second test here is that
 * fact: a link the edge keeps answering is never redialled, and a greeting is the whole exit from it.
 */
Deno.test("client: six hours of a peer that never answers, and the ladder is still dialling at the capped delay", () => {
  const r = rig();
  r.client.connect();
  // NOT ONE SOCKET EVER OPENS AND NOT ONE EVER CLOSES: the peer is not there at all, which is the shape a
  // blackholed route leaves, and `DIAL_TIMEOUT_MS` is the only thing that ends such a dial.
  r.tick(6 * 60 * 60 * 1000);

  const attempts = r.transport.dials.length;
  assert(attempts >= 300, "the ladder stopped dialling: " + attempts + " attempts in six hours");
  assertEquals(
    r.client.state === "stopped",
    false,
    "the link stopped itself, and nothing dials after that",
  );
  // THE DELAY IS CAPPED, so a machine that has failed a thousand times still dials once a minute at worst.
  assert(
    r.client.delayMs <= 4000,
    "the delay outgrew the cap it is supposed to be bounded by: " + r.client.delayMs,
  );
  assert(
    r.client.failures >= attempts - 1,
    "the failure count fell behind the attempts: " + r.client.failures,
  );

  // ONE LINE PER ATTEMPT, AND A COUNT IN IT: the next occurrence is readable rather than guessed. The one
  // attempt without a line is the dial still out when the six hours ran out, which is why it is counted here.
  const inFlight = r.client.state === "dialing" ? 1 : 0;
  const died = r.logs.filter((line) => line.startsWith("dead: the dial had no answer"));
  assertEquals(
    died.length,
    attempts - inFlight,
    "an attempt ended with no line: " + attempts + " dials, " + died.length + " dead lines",
  );
  const waits = r.logs.filter((line) => line.startsWith("waiting "));
  assertEquals(waits.length, attempts - inFlight, "an attempt waited with no line saying so");
  assert(
    waits[waits.length - 1].includes("after " + r.client.failures + " failures"),
    "the last line does not carry the count: " + waits[waits.length - 1],
  );

  // AND IT IS IN A STATE IT CAN LEAVE: wherever the six hours happened to stop it, the next rung is one tick
  // away rather than a state nobody comes back from.
  const before = r.transport.dials.length;
  r.tick(60_000);
  assert(
    r.transport.dials.length > before,
    "a " + r.client.state + " link dialled nothing for a minute",
  );
});

Deno.test("client: a link the edge's runtime keeps answering is never redialled, and a greeting is the whole exit", () => {
  // THE CORPSE, MEASURED AT THE SCALE THE OWNER SAW IT (2026-11-18): an hour of the edge answering every probe
  // and an object behind it that is gone. `ALIVE_TIMEOUT` never fires, because an ack IS inbound traffic, so
  // `liveness()` has nothing to conclude and `keepalive()` belongs to the presence beat, which a machine nobody
  // is looking at does not send. One dial, one line, no transition - the log of a healthy link and the log of a
  // dead one are the same log, which is why the failure was invisible.
  const r = live();
  let answered = 0;
  for (let at = 0; at < 60 * 60 * 1000; at += 1000) {
    r.tick(1000);
    // (the greeting's answer is the first thing on this socket; every later text is a probe)
    if (r.conn.texts.length > answered) {
      answered = r.conn.texts.length;
      r.transport.deliver(LINK_ALIVE_ACK);
    }
  }
  assertEquals(r.client.state, "live", "an hour of acked probes moved the link");
  assertEquals(r.transport.dials.length, 1, "the corpse was redialled");
  assertEquals(
    r.logs,
    ["connected"],
    "a link that concluded nothing said something: " + JSON.stringify(r.logs),
  );
  assert(answered >= 1700, "the probe grid stopped asking: " + answered);

  // THE ONE FRAME THAT ENDS IT: a newly constructed object says so on the socket it holds, and the machine
  // treats the link it is on as not the link it thought - one dial, one rung, no new timer.
  const dials = r.transport.dials.length;
  r.transport.deliver(LINK_GREETING);
  assertEquals(r.client.state, "waiting");
  r.tick(1000);
  assertEquals(r.transport.dials.length, dials + 1, "the greeted link did not redial");
});
