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
import { admissionProtocols } from "../relay/admission.ts";
import { DialOut, SESSION_CACHE_BOUND } from "../relay/dial_out.ts";
import {
  ALIVE_MS,
  decodeFrame,
  DEVICE_REPLACED_CLOSE,
  LINK_ALIVE,
  LINK_ALIVE_ACK,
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
const ADMISSION = await admissionFor(DEVICE_KEY);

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

function rig(random: (n: number) => Uint8Array = countingBytes()): Rig {
  const transport = new FakeTransport();
  const aead = new RecordingAead();
  const handlers = new Map<number, RecordingHandler>();
  const logs: string[] = [];
  const now = { at: 0 };
  const client = new DialOut({
    url: URL,
    transport,
    protocols: ADMISSION.protocols,
    session: deviceSessions({ aead, deriveKey: transcriptKey, deviceKey: DEVICE_KEY, random }),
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
    idleTimeoutMs: 3000,
    aliveMs: ALIVE,
    aliveTimeoutMs: ALIVE_TIMEOUT,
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
  // NO HELLO ON OPENING: a hello belongs to a browser, and nobody has joined.
  assertEquals(conn.sent.length, 0);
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
  // version, 32-byte nonce, key, ephemeral
  assertEquals(body[0], 1);
  assertEquals(body.length, 1 + 32 + 1 + 32 + 1 + 32);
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
    second.sent.length,
    0,
    "a reconnect has no sessions until the relay says who is there",
  );
  // A late answer from a session of the old connection goes nowhere, not onto the new one.
  senderA.write(enc("stale"));
  assertEquals(second.sent.length, 0);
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

Deno.test("client: a socket that goes quiet is declared dead after three heartbeats, and not before", () => {
  const r = live();
  r.relay.join(11).live.open();
  r.tick(2000);
  assertEquals(r.client.state, "live");
  assert(r.conn.texts.includes("ping"), "a quiet link is pinged before it is given up on");
  assertEquals(r.client.peers, 1);
  // The third heartbeat of silence is what ends it, and the NEXT tick is the retry the backoff allows.
  r.tick(1000);
  assertEquals(r.client.state, "waiting");
  assert(r.conn.closed, "the socket this end gave up on is closed");
  assertEquals(r.client.peers, 0, "and every session on it went with it");
  assertEquals(r.handlers.get(11)!.cancelled, 1);
});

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

Deno.test("client: 4004 about the socket this end HOLDS is still a park, and nothing dials after it", () => {
  // THE OTHER HALF, AND IT IS NOT WEAKENED: the guard is about WHICH SOCKET the close is about, not about the code.
  // Two loombots on one device key must still stop fighting (`relay/protocol.ts` DEVICE_REPLACED_CLOSE), so a 4004 on
  // the socket this end is on remains terminal, and no amount of ticking dials again.
  const r = live();
  r.transport.drop(DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
  assertEquals(r.client.state, "stopped");
  assert(
    r.logs.some((line) => line.includes("another loombot has taken this machine's identity")),
    "the park happened without saying why: " + JSON.stringify(r.logs),
  );
  const dials = r.transport.dials.length;
  r.tick(30_000);
  r.wake(120_000);
  assertEquals(r.transport.dials.length, dials, "a parked link dialled again");
  assertEquals(r.client.state, "stopped");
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
  assertEquals(r.conn.texts, [LINK_ALIVE], "the machine said something other than its own probe");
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
  assertEquals(r.conn.texts, [LINK_PONG], "the question went unanswered");
  assertEquals(r.client.state, "live");
});

Deno.test("client: while a browser IS looking the link is kept honest, and the beat stops when it leaves", () => {
  // THE HALF THAT IS NOT DELETED. A browser attached to this machine is somebody looking: the link is worth
  // keeping honest, so the ping goes out on HEARTBEAT_MS and silence still ends it (the test above).
  const r = live();
  r.relay.join(11).live.open();
  r.tick(1000);
  assert(r.conn.texts.includes(LINK_PING), "a browser was attached and the link was never pinged");
  r.relay.leave(11);
  const after = r.conn.texts.length;
  r.tick(10_000);
  // THE BEAT STOPS AND THE PROBE DOES NOT (2026-11-06): what a machine with nobody looking may still say is one
  // free question about its own socket, and nothing else.
  const said = r.conn.texts.slice(after);
  assertEquals(
    said.filter((t) => t === LINK_PING),
    [],
    "the presence beat went on after the last browser left",
  );
  assertEquals(
    new Set(said),
    new Set([LINK_ALIVE]),
    "a machine nobody watched said " + JSON.stringify(said),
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

Deno.test("client: a close for a newer connection PARKS the link and says so in one line", () => {
  // THE ONE FAILURE THE PORT CANNOT PREVENT (card t20261028-232753-abce): two loombots on DIFFERENT ports in
  // ONE workdir share one device key, a relay holds ONE slot per device, and every dial takes the slot from
  // the other one. The close IS the notification the newer loombot owes the older one - so the one thing the
  // older one must not do is dial again.
  //
  // WOULD BREAK: redialling on this close (the two processes evict each other for ever, a backoff apart), a
  // `waiting ...ms` line promising a retry that will not happen, more than one line, or parking on ANY
  // other close - a relay that restarts or a network that drops still has to come back.
  const r = live();
  r.relay.join(11).live.open();
  r.transport.drop(DEVICE_REPLACED_CLOSE.code, DEVICE_REPLACED_CLOSE.reason);
  assertEquals(r.client.state, "stopped", "the dial is parked, not waiting: " + r.logs.join("\n"));
  const said = r.logs.filter((line) => line.includes("identity"));
  assertEquals(said.length, 1, "ONE line: " + r.logs.join("\n"));
  assert(
    said[0].includes("another loombot has taken this machine's identity"),
    "and it says what happened, in words: " + said[0],
  );
  assert(
    !r.logs.some((line) => line.startsWith("waiting ")),
    "no backoff line for a dial that is not coming: " + r.logs.join("\n"),
  );
  assertEquals(r.handlers.get(11)!.cancelled, 1, "the browsers of the dead socket are let go");
  // NOTHING DIALS AFTER IT: not on the tick that follows, and not a minute of them.
  r.tick(60_000);
  assertEquals(r.transport.dials.length, 1, "it did not redial: " + r.transport.dials.join(", "));

  // AND IT IS THIS CLOSE ALONE. An ordinary close still waits its backoff and dials again.
  const q = live();
  q.transport.drop(1006, "");
  assertEquals(q.client.state, "waiting", "a socket that just went away is still waited out");
  q.tick(1000);
  assertEquals(q.transport.dials.length, 2, "and dialled again");
});

Deno.test("client: the park is the CODE and no sentence can move it (2026-10-29)", () => {
  // THE TRAP THIS CLOSES. The park used to be decided by comparing the relay's English sentence character for
  // character, so one edited word in prose nobody had thought of as an interface was an infinite mutual
  // eviction between two machines on one key. MEASURED through this rig before the change, two dials on one
  // key: with the sentence exactly as the relay sends it, one dial each and the older one parked; with the
  // sentence ending in a full stop instead of nothing, SEVEN DIALS EACH IN SIXTY SECONDS and neither parked.
  //
  // SO THE REASON IS FOR PEOPLE AND THIS END DOES NOT READ IT. Every reason below parks, including none at all
  // and one that is not English: what is matched is the number.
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
      "stopped",
      "code " + DEVICE_REPLACED_CLOSE.code + " with reason " + JSON.stringify(reason) +
        " did not park: " + r.logs.join("\n"),
    );
    r.tick(60_000);
    assertEquals(
      r.transport.dials.length,
      1,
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
