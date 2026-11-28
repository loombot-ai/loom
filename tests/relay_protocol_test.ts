/**
 * THE RELAY PROTOCOL'S OWN TESTS, and almost all of them are about what arrives when it should not have.
 *
 * The module is a wire format and two state machines, so most of its behaviour is a REFUSAL - a frame that
 * was cut in half, a frame that is not the next one, a close for a stream that is already over, a handshake
 * nonce the relay is replaying. Every refusal below is asserted by its CODE, the STREAM it names, and the
 * SCOPE that says what the caller has to tear down, because those three are what the loombot side and the
 * Cloudflare side have to branch on; the prose is for whoever reads the log afterwards.
 *
 * THE TWO THAT ARE NOT ABOUT REFUSALS ARE THE POINT OF THE WHOLE FILE:
 *   - `session: a relay that owns the wire cannot make either end reuse a nonce` - the property that makes
 *     the end-to-end promise a property rather than a promise. It is not asserted by inspection; a
 *     keystream cipher that RECORDS the (key, nonce) pairs it is asked for is the AEAD here, because the
 *     only failure that matters in this layer is asking it for the same pair twice.
 *   - `frame: a round trip is byte-exact at the boundaries` - the payload is bytes, and a chunk of a
 *     screenshot or a ciphertext that happens not to be UTF-8 has to come back exactly as it went.
 *
 * WHAT THIS FILE CANNOT SEE, said rather than discovered: the amputations. There is no editor control flow
 * here, so a case like a connection that (a) must `prepareAmputation` before it can feel anything has no
 * analogue - the state machines are driven directly, in the order a hostile relay or a careless caller
 * would drive them. Nothing here starts a socket, sleeps, or reads a clock: the injected `now` and `random`
 * are the whole of the time in this file, which is why the backoff and the heartbeat are asserted in
 * microseconds instead of by waiting.
 */
import { assert, assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import {
  type Aead,
  ALIVE_MS,
  ALIVE_TIMEOUT_MS,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  BACKOFF_STABLE_MS,
  CLOSE_CODES,
  debugFrame,
  decodeFrame,
  decodePeerAck,
  decodePeerControl,
  decodeStateFrame,
  DISCONNECTED_CLOSE,
  encodeFrame,
  encodeHello,
  encodePeerAck,
  encodePeerControl,
  encodeStateFrame,
  type Frame,
  frameAad,
  frameNonce,
  type FrameType,
  HEADER_BYTES,
  HEARTBEAT_MS,
  IDLE_TIMEOUT_MS,
  isStateFrame,
  Link,
  LINK_PING,
  MAX_MSG_ID,
  MAX_PAYLOAD_BYTES,
  MAX_PEER_ID,
  MAX_SESSION_ID,
  MAX_STATE_FRAME,
  MAX_STATE_NOTIFY_BODY,
  MAX_STATE_NOTIFY_TITLE,
  MSG_ID_BYTES,
  NonceWindow,
  numberMessage,
  PEER_ID_BYTES,
  PROTOCOL_VERSION,
  Reconnect,
  RelayProtocolError,
  Session,
  SESSION_STATES,
  STATE_KIND,
  tagMessage,
  TEXT_NOT_CONTROL,
  textIsControl,
  unnumberMessage,
  untagMessage,
} from "../relay/protocol.ts";
// THE MACHINE'S OWN LIST, imported so the two are held together rather than by eye: the relay's vocabulary IS
// loombot's now (card t20261104-060017-0253), and a word added on one side alone is a word the edge refuses.
import { SESSION_STATES as MACHINE_STATES } from "../loombot/state.ts";
import { RIG_PORT } from "./fixtures/relay_fakes.ts";

const EMPTY = new Uint8Array(0);

/** A refusal, with the class checked so the narrowing below is a fact and not a hope. */
function refusal(fn: () => unknown): RelayProtocolError {
  const err = assertThrows(fn);
  assert(err instanceof RelayProtocolError, "expected a RelayProtocolError and got " + String(err));
  return err;
}

/** A frame as a caller builds one, with no payload - the tests that care attach one. */
function frameAt(streamId: number, counter: number, type: FrameType = "data"): Frame {
  return { type, streamId, counter, bytes: EMPTY };
}

/** A value the test knows is there; a null here is a bug in the test, not a case under test. */
function must<T>(value: T | null): T {
  assert(value !== null, "expected a value here");
  return value;
}

function bytes(seed: number, length = 32): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (seed * 31 + i * 7) & 0xff;
  return out;
}

const hexOf = (b: Uint8Array): string =>
  [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * THE AEAD THIS FILE USES, and it is a keystream cipher on purpose.
 *
 * ChaCha20-Poly1305's one property that anything here depends on is that a nonce used twice under one key
 * is a catastrophe: the keystream repeats and the plaintext falls out of the difference of two
 * ciphertexts. So this one is exactly that - a byte stream seeded by (key, nonce, aad) - which makes the
 * failure DETECTABLE rather than merely argued: it records every (key, nonce) it is asked to SEAL with, and
 * the test asserts that list has no repeats.
 *
 * `open` is not recorded: the receiver recomputing the same keystream is the normal case, not a reuse.
 */
class Keystream implements Aead {
  private readonly sealed = new Set<string>();
  private readonly repeats: string[] = [];

  seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    const id = hexOf(key) + ":" + hexOf(nonce);
    if (this.sealed.has(id)) this.repeats.push(id);
    this.sealed.add(id);
    const stream = keystream(key, nonce, aad, plaintext.length + 16);
    const out = new Uint8Array(plaintext.length + 16);
    for (let i = 0; i < plaintext.length; i++) out[i] = plaintext[i] ^ stream[i];
    out.set(stream.subarray(plaintext.length), plaintext.length);
    return out;
  }

  open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array {
    const stream = keystream(key, nonce, aad, sealed.length);
    const plain = new Uint8Array(sealed.length - 16);
    for (let i = 0; i < plain.length; i++) plain[i] = sealed[i] ^ stream[i];
    for (let i = 0; i < 16; i++) {
      if (sealed[plain.length + i] !== stream[plain.length + i]) throw new Error("tag");
    }
    return plain;
  }

  /** The (key, nonce) pairs that were sealed TWICE. Empty is the only acceptable answer. */
  reused(): string[] {
    return [...this.repeats];
  }

  sealedNonces(): string[] {
    return [...this.sealed.keys()];
  }
}

function keystream(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, n: number): Uint8Array {
  let h = 2166136261 >>> 0;
  for (const group of [key, nonce, aad]) {
    for (const b of group) h = Math.imul(h ^ b, 16777619) >>> 0;
  }
  let x = h || 1;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    x ^= (x << 13) >>> 0;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= (x << 5) >>> 0;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

/** The key both ends derive. A CONSTANT, deliberately: see the handshake-replay test. */
const KEY = bytes(0x5a, 32);
const deriveKey = (_transcript: Uint8Array): Uint8Array => KEY.slice();
const DEVICE_KEY = bytes(0x11, 32);

/** A peer and a device that have finished the handshake, sharing one AEAD and one nonce window. */
function paired(): { peer: Session; device: Session; aead: Keystream; window: NonceWindow } {
  const aead = new Keystream();
  const window = new NonceWindow();
  const device = new Session({ role: "device", aead, deriveKey, window: new NonceWindow() });
  const hello = device.hello({
    nonce: bytes(0x99),
    deviceKey: DEVICE_KEY,
    port: RIG_PORT,
    ephemeral: bytes(0x77),
  });
  const peer = new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY, window });
  peer.acceptHello(hello);
  return { peer, device, aead, window };
}

/** A clock the test moves by hand. Nothing in this file sleeps. */
function clockFrom(start = 0): { now: () => number; tick: (ms: number) => void } {
  let at = start;
  return { now: () => at, tick: (ms: number) => (at += ms) };
}

function be32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The wire format
// ---------------------------------------------------------------------------------------------------

Deno.test("frame: a round trip is byte-exact at the boundaries", () => {
  const cap = new Uint8Array(MAX_PAYLOAD_BYTES);
  for (let i = 0; i < cap.length; i++) cap[i] = i % 251;
  const cases: Record<string, Uint8Array> = {
    "an empty payload": EMPTY,
    "one byte": Uint8Array.of(0x41),
    // Not text and never will be: a chunk of a screenshot, or ciphertext that happens to be invalid UTF-8.
    // If any layer ever decodes a payload as a string, this is the case that notices.
    "bytes that are not utf-8": Uint8Array.of(0xff, 0xfe, 0x80, 0xc0, 0x00, 0x41),
    "the whole cap": cap,
  };
  for (const [name, payload] of Object.entries(cases)) {
    const wire = encodeFrame({ type: "data", streamId: 9, counter: 3, bytes: payload });
    assertEquals(
      wire.length,
      HEADER_BYTES + payload.length,
      name + ": the header is " + HEADER_BYTES + " bytes",
    );
    const back = decodeFrame(wire);
    assertEquals(back.type, "data", name);
    assertEquals(back.streamId, 9, name);
    assertEquals(back.counter, 3, name);
    assertEquals(back.bytes, payload, name + ": the payload must come back exactly");
  }
});

Deno.test("frame: the payload is a copy, not a window into the message", () => {
  const wire = encodeFrame({
    type: "data",
    streamId: 1,
    counter: 0,
    bytes: Uint8Array.of(1, 2, 3),
  });
  const first = decodeFrame(wire);
  const second = decodeFrame(wire);
  // The transport reuses its read buffer, which is what a view into it would follow.
  wire.fill(0x77);
  assertEquals(
    first.bytes,
    Uint8Array.of(1, 2, 3),
    "a decoded payload must not follow the buffer it came from",
  );
  first.bytes[0] = 0x63;
  assertEquals(second.bytes[0], 1, "two decodes of one message must not share a payload");
});

Deno.test("frame: a payload over the cap is refused before it is ever on the wire", () => {
  const err = refusal(() =>
    encodeFrame({
      type: "data",
      streamId: 5,
      counter: 0,
      bytes: new Uint8Array(MAX_PAYLOAD_BYTES + 1),
    })
  );
  assertEquals(err.code, "FRAME_TOO_LARGE");
  assertEquals(err.streamId, 5);
  assertEquals(err.detail.cap, MAX_PAYLOAD_BYTES);
});

Deno.test("frame: a length field cannot make the receiver allocate", () => {
  const header = new Uint8Array(HEADER_BYTES);
  header[0] = PROTOCOL_VERSION;
  header[1] = 2;
  header.set(be32(3), 2);
  header.set(be32(0), 6);
  header.set(be32(0xfffffff0), 10);
  // The refusal has to happen BEFORE anything is sliced or allocated: an implementation that trusted the
  // length first would answer with a RangeError (or an OOM) instead of this named refusal.
  const err = refusal(() => decodeFrame(header));
  assertEquals(err.code, "FRAME_TOO_LARGE");
  assertEquals(err.streamId, 3);
  assertEquals(err.detail.claimed, 0xfffffff0);
  assertEquals(
    header.length,
    HEADER_BYTES,
    "and nothing was written to the message to find that out",
  );
});

Deno.test("frame: a truncated frame is refused, and the refusal names the stream", () => {
  const wire = encodeFrame({
    type: "data",
    streamId: 0x11223344,
    counter: 7,
    bytes: new Uint8Array(40).fill(1),
  });
  const id = String(0x11223344);

  const cut = refusal(() => decodeFrame(wire.subarray(0, wire.length - 5)));
  assertEquals(cut.code, "FRAME_TRUNCATED");
  assertEquals(cut.streamId, 0x11223344, "the id is readable even though the payload is not");
  assertEquals(cut.detail.claimed, 40);
  assertEquals(cut.detail.arrived, 35);
  assert(
    String(cut.message).includes("stream=" + id),
    "the refusal names the stream: " + cut.message,
  );

  // Cut INSIDE the header, past the sixth byte: the id is still readable, and that is why it comes first.
  const short = refusal(() => decodeFrame(wire.subarray(0, 10)));
  assertEquals(short.code, "FRAME_SHORT");
  assertEquals(short.streamId, 0x11223344);
  assert(String(short.message).includes("stream=" + id));

  // Cut before the id is complete: the honest answer is that no stream can be named.
  const nameless = refusal(() => decodeFrame(wire.subarray(0, 3)));
  assertEquals(nameless.code, "FRAME_SHORT");
  assertEquals(nameless.streamId, null);
  assert(String(nameless.message).includes("no stream known"));
});

Deno.test("frame: bytes after the payload are refused, not read as a longer frame", () => {
  const wire = encodeFrame({ type: "data", streamId: 6, counter: 1, bytes: new Uint8Array(4) });
  const longer = new Uint8Array(wire.length + 5);
  longer.set(wire);
  const err = refusal(() => decodeFrame(longer));
  assertEquals(err.code, "FRAME_TRAILING");
  assertEquals(err.streamId, 6);
  assertEquals(err.detail.claimed, 4);
  assertEquals(err.detail.arrived, 9);
});

Deno.test("frame: a stranger's version or type is refused rather than guessed at", () => {
  const wire = encodeFrame({ type: "close", streamId: 2, counter: 0, bytes: EMPTY });

  const version = wire.slice();
  version[0] = PROTOCOL_VERSION + 1;
  const v = refusal(() => decodeFrame(version));
  assertEquals(v.code, "FRAME_VERSION");
  assertEquals(v.streamId, 2, "an unknown version is refused, never reinterpreted as this one");

  const type = wire.slice();
  type[1] = 9;
  assertEquals(refusal(() => decodeFrame(type)).code, "FRAME_TYPE");

  const zero = wire.slice();
  zero.set(be32(0), 2);
  assertEquals(refusal(() => decodeFrame(zero)).code, "FRAME_STREAM_ID");
});

Deno.test("frame: the debug decoder reads a frame and never throws on one that does not decode", () => {
  const line = debugFrame({
    type: "open",
    streamId: 3,
    counter: 1,
    bytes: new TextEncoder().encode("GET / HTTP/1.1"),
  });
  assert(line.includes("open"), line);
  assert(line.includes("stream=3"), line);
  assert(line.includes("counter=1"), line);
  assert(line.includes('text="GET / HTTP/1.1"'), line);

  // A payload that is not text is shown as hex and NOT decoded as a string: this is the whole reason the
  // relay's operator can read a log without either end's plaintext ever being produced here.
  const opaque = debugFrame({
    type: "data",
    streamId: 4,
    counter: 2,
    bytes: Uint8Array.of(0xff, 0x00, 0x80),
  });
  assert(!opaque.includes("text="), opaque);
  assert(opaque.includes("hex=ff0080"), opaque);

  // A frame that does not decode is still printed, in the same shape: a debug decoder that throws on the
  // frame you most need printed is not one.
  const broken = debugFrame(Uint8Array.of(1, 2, 3));
  assert(broken.startsWith("!FRAME_SHORT"), broken);
  assert(broken.includes("no stream known"), broken);

  const cut = encodeFrame({ type: "data", streamId: 11, counter: 0, bytes: new Uint8Array(9) });
  const printed = debugFrame(cut.subarray(0, cut.length - 2));
  assert(printed.startsWith("!FRAME_TRUNCATED stream=11"), printed);
});

// ---------------------------------------------------------------------------------------------------
// The stream state machine
// ---------------------------------------------------------------------------------------------------

Deno.test("link: open, data, close, and the state after each", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const stream = peer.open();
  assertEquals(stream.id, 1);
  assertEquals(stream.status, "open");
  assertEquals(stream.openedBy, "local");

  const opened = stream.open();
  assertEquals(opened.type, "open");
  assertEquals(opened.counter, 0, "the counter is this frame's index in this direction");
  assertEquals(peer.sent, 1);

  const remote = device.accept(opened);
  assertEquals(remote.id, 1);
  assertEquals(remote.openedBy, "remote");
  assertEquals(remote.status, "open");
  assertEquals(device.expected, 1, "the receiver counts what it accepted");

  const chunk = stream.data();
  assertEquals(chunk.counter, 1);
  assertEquals(device.accept({ ...chunk, bytes: Uint8Array.of(1, 2) }).status, "open");
  assertEquals(stream.status, "open");

  const closed = stream.close();
  assertEquals(closed.counter, 2);
  assertEquals(stream.send, "closed");
  assertEquals(stream.recv, "open");
  assertEquals(
    stream.status,
    "half-closed",
    "this end is done sending; the peer's half is untouched",
  );
  assertEquals(device.accept(closed).status, "half-closed");
  assertEquals(peer.stream(1)?.status, "half-closed", "a half-closed stream is still in the table");
});

Deno.test("link: half-close is the shape a streaming response needs", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const request = peer.open();
  device.accept(request.open());
  device.accept(request.close());

  // The peer closed its half - the request body is over - and the response now streams the other way.
  const answer = must(device.stream(1));
  assertEquals(answer.status, "half-closed");
  assert(answer.recv === "closed" && answer.send === "open", "the device may still send on it");
  peer.accept(answer.data());
  const end = answer.close();
  peer.accept(end);

  assertEquals(answer.status, "closed", "both halves closed, so the stream is over");
  assertEquals(request.status, "closed");
  assertEquals(peer.stream(1), null, "and a stream that is over leaves the table");
  assertEquals(device.stream(1), null);
});

Deno.test("link: the id space is split, so two ends cannot allocate the same stream", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  assertEquals([peer.open().id, peer.open().id, peer.open().id], [1, 3, 5]);
  assertEquals([device.open().id, device.open().id], [2, 4]);

  // The device has allocated 2 and 4. An `open` for 6 would be the peer's to give only in the peer's own
  // parity, and the peer has no business in the device's - a collision there would merge two streams.
  const err = refusal(() => device.accept(frameAt(6, 0, "open")));
  assertEquals(err.code, "STREAM_OWNER");
  assertEquals(err.streamId, 6);
  assertEquals(err.scope, "link", "the peer is not confused about a stream; it is inventing ids");
});

Deno.test("link: a data frame for a stream nobody opened is refused, and the refusal names it", () => {
  const device = new Link("device");
  const err = refusal(() => device.accept(frameAt(3, 0)));
  assertEquals(err.code, "STREAM_UNKNOWN");
  assertEquals(err.streamId, 3);
  assertEquals(err.scope, "link");
  assert(String(err.message).includes("stream=3"));
  assertEquals(device.expected, 0, "a refused frame must not advance the direction's counter");
  assertEquals(device.streams().length, 0);

  // And an `open` that the same end then abandons by sending data on a DIFFERENT id is still refused.
  device.accept(frameAt(1, 0, "open"));
  assertEquals(device.stream(1)?.status, "open");
  assertEquals(device.expected, 1);
});

Deno.test("link: a close for an already-closed stream is refused, and the stream stays closed", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const stream = peer.open();
  device.accept(stream.open());
  device.accept(stream.close());

  const err = refusal(() => device.accept(frameAt(1, 2, "close")));
  assertEquals(err.code, "STREAM_CLOSED");
  assertEquals(err.streamId, 1);
  assertEquals(err.scope, "stream", "one stream is wrong here, not the link");
  assertEquals(device.stream(1)?.recv, "closed", "the refusal left the stream exactly as it was");
  assertEquals(device.expected, 2, "and it did not consume the counter");

  // A local second close is the same mistake and gets the same answer.
  const local = refusal(() => stream.close());
  assertEquals(local.code, "STREAM_CLOSED");
  assertEquals(local.scope, "stream");
});

Deno.test("link: a reset mid-stream ends both halves, and a reset is legal wherever a stream is live", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const stream = peer.open();
  device.accept(stream.open());
  device.accept(stream.data());

  const abandoning = must(stream.reset());
  assertEquals(abandoning.type, "reset");
  assertEquals(stream.send, "reset");
  assertEquals(stream.recv, "reset");
  assertEquals(stream.status, "reset");
  assertEquals(refusal(() => stream.data()).code, "STREAM_RESET");
  assertEquals(
    stream.reset(),
    null,
    "giving up twice is the same giving up, so there is nothing to send",
  );

  const remote = device.accept(abandoning);
  assertEquals(remote.status, "reset");
  assertEquals(device.stream(1), null);

  // The crossing this rule exists for: one end closes while the other resets. The reset must not be
  // refused, or the loser of a benign race would tear down the whole link.
  const other = new Link("peer");
  const far = new Link("device");
  const s = other.open();
  far.accept(s.open());
  far.accept(s.close());
  assertEquals(far.stream(1)?.status, "half-closed");
  assertEquals(far.accept(frameAt(1, 2, "reset")).status, "reset");

  // A reset for an id nobody ever opened is still nonsense, and still refused.
  assertEquals(refusal(() => far.accept(frameAt(9, 3, "reset"))).code, "STREAM_UNKNOWN");
});

Deno.test("link: a frame that is not the next one in its direction is refused, and the counter does not move", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const stream = peer.open();
  device.accept(stream.open());

  const gap = refusal(() => device.accept(frameAt(1, 2)));
  assertEquals(gap.code, "FRAME_OUT_OF_ORDER");
  assertEquals(gap.streamId, 1);
  assertEquals(gap.scope, "link");
  assertEquals(gap.detail.expected, 1);
  assertEquals(gap.detail.received, 2);
  assertEquals(device.expected, 1, "the frame that WAS next is still next");

  device.accept(frameAt(1, 1));
  assertEquals(device.expected, 2);

  const replayed = refusal(() => device.accept(frameAt(1, 1)));
  assertEquals(replayed.code, "FRAME_OUT_OF_ORDER");
  assertEquals(replayed.detail.expected, 2);
  assertEquals(device.expected, 2, "a replay does not move it either");
});

Deno.test("link: an id is never reused on one connection", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const stream = peer.open();
  device.accept(stream.open());

  // Live: the same id cannot be opened again.
  assertEquals(refusal(() => device.accept(frameAt(1, 1, "open"))).code, "STREAM_EXISTS");

  // And once it is over, a late frame for it is refused by name - the id is remembered by the high-water
  // mark even though the stream left the table, which is what keeps a late chunk from opening a new one.
  device.accept(stream.close());
  const answer = must(device.stream(1));
  peer.accept(answer.close());
  assertEquals(device.stream(1), null);
  // The next frame in this direction is counter 2 - a refusal does not consume one - and whatever it is,
  // the id it names is over.
  const late = refusal(() => device.accept(frameAt(1, 2)));
  assertEquals(late.code, "STREAM_CLOSED");
  assertEquals(late.streamId, 1);
  assertEquals(late.scope, "stream");
  assertEquals(refusal(() => device.accept(frameAt(1, 2, "open"))).code, "STREAM_CLOSED");
  assertEquals(device.expected, 2, "and neither refusal consumed the counter");
});

Deno.test("link: misuse by the caller is refused by name rather than half-done", () => {
  const peer = new Link("peer");
  const device = new Link("device");
  const mine = peer.open();
  mine.open();
  assertEquals(refusal(() => mine.open()).code, "STREAM_EXISTS");

  const theirs = device.accept(frameAt(1, 0, "open"));
  assertEquals(theirs.openedBy, "remote");
  assertEquals(refusal(() => theirs.open()).code, "STREAM_NOT_OPEN");

  mine.close();
  assertEquals(refusal(() => mine.data()).code, "STREAM_CLOSED");
  assertEquals(refusal(() => mine.data()).scope, "stream");
});

// ---------------------------------------------------------------------------------------------------
// The handshake and the end-to-end channel
// ---------------------------------------------------------------------------------------------------

Deno.test("handshake: a device key that is not the pinned one is refused", () => {
  const aead = new Keystream();
  const stranger = encodeHello({
    nonce: bytes(0x21),
    deviceKey: bytes(0x22),
    port: RIG_PORT,
    ephemeral: bytes(0x23),
  });
  const peer = new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY });
  const err = refusal(() => peer.acceptHello(stranger));
  assertEquals(err.code, "HANDSHAKE_UNPINNED");
  assertEquals(peer.established, false, "nothing is derived from a hello that was refused");

  // And a peer with nothing pinned cannot be built at all: that peer accepts whoever calls, which is what
  // the whole pinning is for.
  assertEquals(
    refusal(() => new Session({ role: "peer", aead, deriveKey })).code,
    "HANDSHAKE_UNPINNED",
  );
});

Deno.test("handshake: a hello that does not decode is refused, and the refusal says what is wrong", () => {
  const aead = new Keystream();
  const peer = () => new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY });
  const good: Uint8Array = encodeHello({
    nonce: bytes(0x31),
    deviceKey: DEVICE_KEY,
    port: RIG_PORT,
    ephemeral: bytes(0x32),
  });

  assertEquals(refusal(() => peer().acceptHello(good.subarray(0, 20))).code, "HANDSHAKE_MALFORMED");

  const version = good.slice();
  version[0] = 99;
  assertEquals(refusal(() => peer().acceptHello(version)).code, "HANDSHAKE_VERSION");

  const trailing = new Uint8Array(good.length + 3);
  trailing.set(good);
  assertEquals(refusal(() => peer().acceptHello(trailing)).code, "HANDSHAKE_MALFORMED");

  const zeroKey = good.slice();
  zeroKey[1 + 32] = 0;
  assertEquals(refusal(() => peer().acceptHello(zeroKey)).code, "HANDSHAKE_MALFORMED");

  const honest = peer();
  honest.acceptHello(good);
  assertEquals(honest.established, true);
});

Deno.test("session: nothing may be sealed or opened before the handshake", () => {
  const aead = new Keystream();
  const peer = new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY });
  assertEquals(peer.established, false);
  assertEquals(
    refusal(() => peer.seal(frameAt(1, 0), bytes(0x01))).code,
    "SESSION_UNAUTHENTICATED",
  );
  assertEquals(
    refusal(() => peer.open(frameAt(1, 0), bytes(0x01))).code,
    "SESSION_UNAUTHENTICATED",
  );

  // The device makes the nonce; the peer accepts it. Neither end does the other's job.
  assertEquals(
    refusal(() =>
      peer.hello({
        nonce: bytes(0x41),
        deviceKey: DEVICE_KEY,
        port: RIG_PORT,
        ephemeral: bytes(0x42),
      })
    )
      .code,
    "SESSION_ROLE",
  );
  const device = new Session({ role: "device", aead, deriveKey });
  assertEquals(
    refusal(() =>
      device.acceptHello(
        encodeHello({
          nonce: bytes(0x43),
          deviceKey: DEVICE_KEY,
          port: RIG_PORT,
          ephemeral: bytes(0x44),
        }),
      )
    ).code,
    "SESSION_ROLE",
  );
  assertEquals(
    refusal(() =>
      device.hello({
        nonce: bytes(0x45, 8),
        deviceKey: DEVICE_KEY,
        port: RIG_PORT,
        ephemeral: bytes(0x46),
      })
    ).code,
    "HANDSHAKE_MALFORMED",
    "the device's nonce is 32 bytes, and a short one is refused rather than stretched",
  );
});

Deno.test("session: a chunk sealed for one stream cannot be opened on another", () => {
  const { peer, device } = paired();
  const sealed = peer.seal(frameAt(3, 0), bytes(0x01));

  // The binding is those six bytes and nothing else: the version, the type and the stream - never the
  // counter, which the nonce already carries.
  assertEquals(frameAad(frameAt(3, 0)).length, 6);
  assertNotEquals(hexOf(frameAad(frameAt(3, 0))), hexOf(frameAad(frameAt(5, 0))));
  assertNotEquals(hexOf(frameAad(frameAt(3, 0))), hexOf(frameAad(frameAt(3, 0, "open"))));

  const moved = refusal(() => device.open(frameAt(5, 0), sealed));
  assertEquals(moved.code, "SESSION_TAG");
  assertEquals(moved.streamId, 5, "the refusal names the stream the chunk was moved to");

  // The forgery did not consume the counter: the frame this chunk really belongs to still opens.
  assertEquals(device.open(frameAt(3, 0), sealed), bytes(0x01));

  // The type is bound as well - the same chunk is not an `open` frame's body.
  assertEquals(refusal(() => device.open(frameAt(3, 1, "open"), sealed)).code, "SESSION_TAG");
});

Deno.test("session: the two directions never use the same nonce", () => {
  const { peer, device, aead } = paired();
  assertNotEquals(hexOf(frameNonce("peer", 0)), hexOf(frameNonce("device", 0)));

  const up = peer.seal(frameAt(1, 0), bytes(0x01));
  assertEquals(device.open(frameAt(1, 0), up), bytes(0x01));
  const down = device.seal(frameAt(1, 0), bytes(0x01));
  assertEquals(peer.open(frameAt(1, 0), down), bytes(0x01));

  assertNotEquals(
    hexOf(up),
    hexOf(down),
    "one key, one counter, both directions: the direction word is the only thing stopping two ends " +
      "sharing a nonce, which is the one failure in this layer that hands over the plaintext",
  );
  assertEquals(aead.reused(), []);
});

Deno.test("session: a relay that owns the wire cannot make either end reuse a nonce", () => {
  const aead = new Keystream();
  const window = new NonceWindow();
  const device = new Session({ role: "device", aead, deriveKey, window: new NonceWindow() });
  const hello = device.hello({
    nonce: bytes(0x99),
    deviceKey: DEVICE_KEY,
    port: RIG_PORT,
    ephemeral: bytes(0x77),
  });
  const peer = new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY, window });
  peer.acceptHello(hello);

  // What this end seals is a function of its own counters and nothing else, so this list is the whole of
  // what it will ever offer - whatever arrives from the relay in the meantime.
  const one = peer.seal(frameAt(1, 0), bytes(0x01));
  const two = peer.seal(frameAt(1, 1), bytes(0x02));

  // 1. A frame the far end has already opened, delivered a second time.
  assertEquals(device.open(frameAt(1, 0), one), bytes(0x01));
  const replay = refusal(() => device.open(frameAt(1, 0), one));
  assertEquals(replay.code, "SESSION_NONCE_REUSE");
  assertEquals(replay.streamId, 1);

  // 2. A frame from the future. The relay holds no key, so it cannot make one that authenticates - and the
  //    forgery does not move the counter, or one forged frame would lock out the honest one behind it.
  assertEquals(refusal(() => device.open(frameAt(1, 9), two)).code, "SESSION_TAG");
  assertEquals(device.open(frameAt(1, 1), two), bytes(0x02));

  // 3. THE ONE THAT MATTERS: the relay replays the whole hello, hoping for a second session under the same
  //    key and the same counters. A client that took the nonce off the wire would derive the same key and
  //    start sealing at counter 0 again - the same nonce, so the same keystream, and the plaintext is then
  //    the difference of the two ciphertexts. This key derivation is deliberately transcript-blind, so the
  //    freshness window is the ONLY thing standing between the relay and that.
  const again = new Session({ role: "peer", aead, deriveKey, pinnedDeviceKey: DEVICE_KEY, window });
  let accepted = false;
  try {
    again.acceptHello(hello);
    accepted = true;
  } catch (err) {
    assert(err instanceof RelayProtocolError);
    assertEquals(err.code, "HANDSHAKE_NONCE_REPLAY");
  }
  if (accepted) again.seal(frameAt(1, 0), bytes(0x03));

  assertEquals(aead.reused(), [], "one key and one nonce must never carry two frames");
  assertEquals(accepted, false, "a handshake nonce that arrived twice must not be taken on trust");

  // 4. And through all of it the next nonce this end uses is its own next counter - the wire never gets a
  //    vote about what this end sends with.
  peer.seal(frameAt(1, 2), bytes(0x04));
  peer.seal(frameAt(7, 3), bytes(0x05));
  assertEquals(
    aead.sealedNonces().map((id) => id.split(":")[1]),
    [0, 1, 2, 3].map((counter) => hexOf(frameNonce("peer", counter))),
    "the nonces used are this end's counters in order, whatever the relay did with the wire",
  );

  // The window is bounded: the newest are remembered, and the oldest fall out rather than growing forever.
  const small = new NonceWindow(2);
  small.remember(bytes(0x01));
  small.remember(bytes(0x02));
  small.remember(bytes(0x03));
  assertEquals(small.has(bytes(0x01)), false);
  assertEquals(small.has(bytes(0x03)), true);
});

// ---------------------------------------------------------------------------------------------------
// The connection state machine
// ---------------------------------------------------------------------------------------------------

Deno.test("reconnect: the delay is bounded, jittered, and never a spin", () => {
  const low = new Reconnect({ random: () => 0 });
  const high = new Reconnect({ random: () => 1 });
  assertEquals(
    low.delayFor(1),
    BACKOFF_BASE_MS / 2,
    "the first retry is half the base at the least",
  );
  assertEquals(high.delayFor(1), BACKOFF_BASE_MS);
  assertEquals(low.delayFor(2), BACKOFF_BASE_MS);
  assertEquals(low.delayFor(3), BACKOFF_BASE_MS * 2);
  assertEquals(low.delayFor(50), BACKOFF_MAX_MS / 2, "capped, however long the relay stays down");
  assertEquals(high.delayFor(50), BACKOFF_MAX_MS);
  assert(high.delayFor(50) <= BACKOFF_MAX_MS);

  // The cap holds for a random() that is not one: it is clamped, not trusted.
  assertEquals(new Reconnect({ random: () => 9 }).delayFor(50), BACKOFF_MAX_MS);
  assertEquals(new Reconnect({ random: () => -9 }).delayFor(1), BACKOFF_BASE_MS / 2);

  // Jittered: two clients drawing differently do not reconnect in lockstep.
  assertNotEquals(
    new Reconnect({ random: () => 0.3 }).delayFor(4),
    new Reconnect({ random: () => 0.7 }).delayFor(4),
  );
  // And never zero, whatever the draw: a zero delay is a spin with a random excuse.
  for (const draw of [0, 0.001, 0.5, 1]) {
    assert(new Reconnect({ random: () => draw }).delayFor(1) > 0, "draw " + draw);
  }
});

Deno.test("reconnect: a connection that stays up resets the backoff, and a flap does not", () => {
  const clock = clockFrom(1_000_000);
  const link = new Reconnect({ now: clock.now, random: () => 0 });

  link.dial();
  assertEquals(link.state, "dialing");
  link.connected();
  assertEquals(link.state, "live");
  clock.tick(BACKOFF_STABLE_MS);
  const stable = link.disconnected();
  assertEquals(link.state, "waiting");
  assertEquals(stable.failures, 0, "a connection that stayed up is not a failure");
  assertEquals(
    stable.delayMs,
    BACKOFF_BASE_MS / 2,
    "so the next dial waits the shortest delay again",
  );
  assertEquals(link.delayMs, stable.delayMs);

  // A connection that connects and drops at once is a flap, and the whole point of not resetting on the
  // mere fact of connecting: a relay in a restart loop would otherwise be hit by everyone at full rate.
  link.dial();
  link.connected();
  const flap = link.disconnected();
  assertEquals(flap.failures, 1);
  assertEquals(flap.delayMs, BACKOFF_BASE_MS / 2);
  link.dial();
  link.connected();
  const flap2 = link.disconnected();
  assertEquals(flap2.failures, 2);
  assertEquals(
    flap2.delayMs,
    BACKOFF_BASE_MS,
    "and it grows: the third failure waits twice as long",
  );
  assertEquals(link.failures, 2);

  // A dial that never connects is a failure too - there is nobody to have stayed up.
  link.dial();
  assertEquals(link.disconnected().failures, 3);
});

Deno.test("reconnect: a dial out of turn is refused rather than guessed at", () => {
  const clock = clockFrom();
  const link = new Reconnect({ now: clock.now });
  assertEquals(link.state, "idle");
  assertEquals(refusal(() => link.connected()).code, "RECONNECT_STATE");
  assertEquals(refusal(() => link.disconnected()).code, "RECONNECT_STATE");

  link.dial();
  assertEquals(
    refusal(() => link.dial()).code,
    "RECONNECT_STATE",
    "two dials at once is not a state",
  );
  link.connected();
  assertEquals(refusal(() => link.connected()).code, "RECONNECT_STATE");

  link.disconnected();
  link.dial();
  link.stop();
  assertEquals(link.state, "stopped");
  assertEquals(
    refusal(() => link.dial()).code,
    "RECONNECT_STATE",
    "stopped is terminal: nothing dials again",
  );
  assertEquals(refusal(() => link.disconnected()).code, "RECONNECT_STATE");
});

Deno.test("heartbeat: silence is only death after three heartbeats, and a ping every one", () => {
  const clock = clockFrom();
  const link = new Reconnect({ now: clock.now });
  link.dial();
  link.connected();

  assertEquals(link.keepalive(), null, "a connection that has just come up has nothing to say");
  clock.tick(HEARTBEAT_MS - 1);
  assertEquals(link.keepalive(), null);
  clock.tick(1);
  assertEquals(link.keepalive(), "ping", "30 seconds of silence out is a ping");
  link.sent();

  clock.tick(HEARTBEAT_MS - 1);
  assertEquals(link.keepalive(), null);
  clock.tick(1);
  assertEquals(link.keepalive(), "ping");

  // A pong, and now the link is alive again: silence is what kills it, not the passage of time.
  link.sent();
  link.received();
  clock.tick(IDLE_TIMEOUT_MS - 1);
  assertNotEquals(
    link.keepalive(),
    "dead",
    "one missed heartbeat is a lost packet, not a dead peer",
  );
  clock.tick(1);
  assertEquals(link.keepalive(), "dead", "a socket whose peer is gone raises no error of its own");

  // Once it is not live there is no advice at all: the answer is to dial again, not to ping.
  link.disconnected();
  assertEquals(link.keepalive(), null);
  assertEquals(link.state, "waiting");
});

Deno.test("liveness: the socket's own clock, which runs with nobody attached and is not the beat", () => {
  // THE NUMBER THE OWNER'S OUTAGE TURNED ON (2026-11-06). `keepalive()` asks a question only a page's presence
  // needs; a machine with nobody looking had NO clock at all, so a socket whose peer had been replaced was never
  // noticed. This is that clock, and the two rules it must not break: it may only speak while live, and any
  // inbound frame - a session's traffic, a pong, an ack - restarts it.
  const clock = clockFrom();
  const link = new Reconnect({ now: clock.now });
  assertEquals(link.liveness(), null, "an idle link has no socket to ask about");
  link.dial();
  assertEquals(link.liveness(), null, "a dial is not a socket yet");
  link.connected();
  assertEquals(link.liveness(), null, "a socket that has just opened is not owed a probe");

  clock.tick(ALIVE_MS - 1);
  assertEquals(link.liveness(), null);
  clock.tick(1);
  assertEquals(link.liveness(), "probe", "nothing has come in for one interval, so ask");
  link.probed();

  // ASKED AGAIN, ONCE PER INTERVAL, AND NOT TWICE: the probe has its own stamp, so a tick that is told to probe
  // and does not send one (a socket closing under it) is told again rather than silently losing its clock.
  clock.tick(ALIVE_MS - 1);
  assertEquals(link.liveness(), null);
  clock.tick(1);
  assertEquals(link.liveness(), "probe");

  // THE ANSWER ARRIVES: a liveness ack - or a session's frame, or a pong - is traffic, and traffic is the proof.
  clock.tick(ALIVE_MS);
  link.received();
  clock.tick(ALIVE_MS - 1);
  assertEquals(link.liveness(), null, "an answered socket is not asked again");
  clock.tick(1);
  assertEquals(link.liveness(), "probe");

  // AND THREE INTERVALS OF SILENCE IS A CORPSE - under a minute, which is what makes a deploy survivable.
  clock.tick(ALIVE_TIMEOUT_MS - 1);
  assertEquals(link.liveness(), "silent", "the bound is inclusive and nothing arrived inside it");
  assert(
    ALIVE_TIMEOUT_MS < 60_000,
    "a tunnel that needs a minute to notice is a tunnel a person restarts",
  );

  // NOT LIVE, NO ADVICE: the answer to a waiting link is to dial, not to ask.
  link.disconnected();
  assertEquals(link.liveness(), null);
  assertEquals(link.state, "waiting");
});

Deno.test("liveness: the state's own instant, so a panel can say since when", () => {
  const clock = clockFrom();
  const link = new Reconnect({ now: clock.now });
  assertEquals(link.since, 0);
  link.dial();
  const dialledAt = link.since;
  clock.tick(500);
  link.connected();
  assert(link.since > dialledAt, "connected is a new state and carries its own instant");
  const liveAt = link.since;
  clock.tick(1000);
  const { delayMs } = link.disconnected();
  assert(link.since >= liveAt + 1000, "waiting is a new state: the panel says since when it began");
  assert(delayMs > 0);
  clock.tick(250);
  link.stop();
  assert(link.since >= liveAt + 1250, "a stopped link records when a person stopped it");
});

Deno.test("peer tag: a message is tagged for a browser and untagged back, byte for byte", () => {
  const body = new Uint8Array([9, 8, 7, 0, 1]);
  const tagged = tagMessage(0x01020304, body);
  assertEquals(tagged.length, PEER_ID_BYTES + body.length);
  assertEquals(
    [...tagged.slice(0, 4)],
    [1, 2, 3, 4],
    "big-endian, so the id reads the same everywhere",
  );
  const back = untagMessage(tagged);
  assertEquals(back.peerId, 0x01020304);
  assertEquals([...back.body], [...body]);
  // A COPY: reusing the buffer the message arrived in must not rewrite what was already read out of it.
  tagged.fill(0xff);
  assertEquals([...back.body], [...body]);
  // The largest id survives the unsigned read.
  assertEquals(untagMessage(tagMessage(MAX_PEER_ID, body)).peerId, MAX_PEER_ID);
  // An empty message is a tag and nothing else.
  assertEquals(untagMessage(tagMessage(7, new Uint8Array(0))).body.length, 0);
});

Deno.test("peer tag: a message that cannot name its browser is refused by name, and zero is no browser", () => {
  for (const short of [0, 1, 3]) {
    const err = assertThrows(() => untagMessage(new Uint8Array(short)), RelayProtocolError);
    assertEquals(err.code, "PEER_TAG_SHORT");
  }
  assertEquals(
    assertThrows(() => untagMessage(new Uint8Array(8)), RelayProtocolError).code,
    "PEER_TAG_ZERO",
  );
  for (const bad of [0, -1, 1.5, MAX_PEER_ID + 1, NaN]) {
    assertEquals(
      assertThrows(() => tagMessage(bad, new Uint8Array(1)), RelayProtocolError).code,
      "PEER_TAG_ZERO",
    );
  }
});

Deno.test("the state frame names the session, the state and when it began - and the shape is the BYTES", () => {
  // WHAT REPLACED THE INTENT FRAME (card t20261104-060017-0253), and what came back to it on 2026-11-04: a turn's end
  // says ONE thing, once - the session, the state, when it began, and, WHEN SOMEBODY SHOULD BE TOLD, the banner's two
  // strings. The words are loombot's and not the session's: the machine decides both halves and the relay may not care
  // which is which (contract rule `notify-path-reads-no-state-words`).
  assertEquals(encodeStateFrame.length, 1, "one argument: the state, and there is no second");
  const at = {
    session: "20261028T040757-3a1c",
    state: "parked",
    since: 1762300000000,
    notify: { title: "the auth bug", body: "it is waiting for you" },
  } as const;
  const frame = encodeStateFrame(at);
  // BYTE FOR BYTE, INCLUDING THE BANNER'S TWO NAMED STRINGS: the body is the sentence for `parked` and not the one
  // for `idle`, which is the whole of the bug this shape was given to fix (a parked machine said "A turn finished").
  assertEquals(
    frame,
    '{"peer":"state","session":"20261028T040757-3a1c","state":"parked","since":1762300000000,' +
      '"notify":{"title":"the auth bug","body":"it is waiting for you"}}',
  );
  assertEquals(JSON.parse(frame).peer, STATE_KIND);
  // FIVE KEYS AND NO MORE, IN THIS ORDER - and the ones that are NOT here are the change: no row, no preview, no
  // conversation text. `notify` is the ONE place a person's words can reach this channel, and since 2026-11-12 it is
  // two NAMED strings rather than one opaque one, which is why the contract rule names its single destination instead
  // of forbidding the field.
  assertEquals(Object.keys(JSON.parse(frame)), ["peer", "session", "state", "since", "notify"]);
  assertEquals(Object.keys(JSON.parse(frame).notify), ["title", "body"]);
  assertEquals(decodeStateFrame(frame), at, "and both strings round-trip byte for byte");
  assertEquals(isStateFrame(frame), true);
  // EACH WORD ROUND-TRIPS, AND NO BANNER IS FOUR KEYS: `closed` is one of them (a session nobody started is a state
  // the panel draws), and a transition that needs nobody simply has no `notify`.
  // THE ROOT WORKER'S OWN WORDS AND NO PROJECTION (the owner, 2026-11-28): `thinking` and `running` are two answers,
  // and a wire that folded them is what made a thinking session say `running` on every page.
  assertEquals([...SESSION_STATES], ["idle", "parked", "thinking", "running", "waiting", "closed"]);
  assertEquals(
    [...SESSION_STATES],
    [...MACHINE_STATES],
    "the relay's words are loombot's, in its order",
  );
  for (const state of SESSION_STATES) {
    const quiet = { session: "s-1", state, since: 7 } as const;
    assertEquals(decodeStateFrame(encodeStateFrame(quiet)), quiet);
    assertEquals(
      Object.keys(JSON.parse(encodeStateFrame(quiet))),
      ["peer", "session", "state", "since"],
      "absent is how nothing is said",
    );
  }
});

Deno.test("a banner's two strings are CUT at their bounds, and no other shape is a banner", () => {
  // THE OWNER'S RULE (2026-11-04): cut it where the machine always cut it. A title a few characters too long is a
  // notification a person should still get, so the MACHINE cuts (`loombot/state.ts` `bannerWords`) and the WIRE refuses
  // anything past the bound - a hard cap no writer can exceed. `MAX_NOTIFY_NAME` was this number and this reason before
  // the notify frame was deleted; both are kept, and 2026-11-12 gave the BODY the same number and the same reason.
  assertEquals(
    MAX_STATE_NOTIFY_TITLE,
    160,
    "the bound the notify frame used, kept with its reason",
  );
  assertEquals(
    MAX_STATE_NOTIFY_BODY,
    160,
    "and the body's own, so neither half rides on the other's cap",
  );
  const longTitle = "x".repeat(MAX_STATE_NOTIFY_TITLE + 40);
  const longBody = "y".repeat(MAX_STATE_NOTIFY_BODY + 40);
  const cut = decodeStateFrame(
    encodeStateFrame({
      session: "s-1",
      state: "idle",
      since: 7,
      notify: { title: longTitle, body: longBody },
    }),
  );
  assertEquals(
    cut?.notify?.title.length,
    MAX_STATE_NOTIFY_TITLE,
    "cut, not refused: the banner still has words",
  );
  assertEquals(cut?.notify?.title, "x".repeat(MAX_STATE_NOTIFY_TITLE));
  assertEquals(cut?.notify?.body, "y".repeat(MAX_STATE_NOTIFY_BODY));
  // AND A HAND-WRITTEN FRAME PAST EITHER BOUND IS NOT THIS FRAME, because no writer of this file could have made it.
  const handWritten = (title: string, body: string) =>
    '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":{"title":"' + title +
    '","body":"' + body + '"}}';
  assertEquals(decodeStateFrame(handWritten(longTitle, "a turn finished")), null);
  assertEquals(decodeStateFrame(handWritten("the auth bug", longBody)), null);
  // AN EMPTY STRING IS NOT "NO BANNER": absent is, and a frame that says otherwise is refused - both in the old shape
  // (one bare string) and inside either of the two strings.
  assertEquals(
    decodeStateFrame('{"peer":"state","session":"s-1","state":"idle","since":7,"notify":""}'),
    null,
  );
  assertEquals(decodeStateFrame(handWritten("", "a turn finished")), null);
  assertEquals(decodeStateFrame(handWritten("the auth bug", "")), null);
  // AND THE WHOLE FRAME HAS A BOUND DERIVED FROM THOSE TWO, not guessed: the widest frame any writer of this file can
  // produce fits it EXACTLY, and it is 512's replacement - a banner is two strings now, so 512 would refuse a frame
  // `encodeStateFrame` correctly wrote, and the banner would silently become an unknown text frame.
  const worst = encodeStateFrame({
    session: "x".repeat(MAX_SESSION_ID),
    state: "parked",
    since: Number.MAX_SAFE_INTEGER,
    notify: {
      title: "\u0000".repeat(MAX_STATE_NOTIFY_TITLE),
      body: "\u0000".repeat(MAX_STATE_NOTIFY_BODY),
    },
  });
  assertEquals(
    worst.length,
    MAX_STATE_FRAME,
    "the worst case IS the bound: 2087 bytes of escaped frame",
  );
  assertEquals(MAX_STATE_FRAME, 2087, "512 before the banner became two strings: raised by 1575");
  assertEquals(isStateFrame(worst), true, "and a frame of exactly the worst case is still a frame");
});

Deno.test("a state frame carrying anything else is refused, and the pin is the BYTES", () => {
  const good = encodeStateFrame({ session: "s-1", state: "idle", since: 7 });
  assertEquals(good, '{"peer":"state","session":"s-1","state":"idle","since":7}');
  for (
    const loaded of [
      "",
      "ping",
      "pong",
      "null",
      "[]",
      // BANNER WORDS THAT ARE NOT BANNERS: a number, a null, a bare string (the shape this field had before
      // 2026-11-12), an object with neither or only one of the two strings, an object with a third key, an array. The
      // one person-written field on this wire is checked rather than trusted.
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":7}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":null}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":""}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":"the auth bug"}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":{"a":1}}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":["t","b"]}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":{"title":"the auth bug"}}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,"notify":{"body":"a turn finished"}}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,' +
      '"notify":{"title":"the auth bug","body":"a turn finished","extra":1}}',
      // A FIFTH KEY AT THE TOP LEVEL, which is how a title or a row would come back - refused with a banner on the
      // frame and without one.
      '{"peer":"state","session":"s-1","state":"idle","since":7,"title":"the transcript"}',
      '{"peer":"state","session":"s-1","state":"idle","since":7,' +
      '"notify":{"title":"the auth bug","body":"a turn finished"},"rows":[]}',
      // A FOURTH WORD, AND THE WORDS THE DELETED FRAME USED.
      '{"peer":"state","session":"s-1","state":"finished","since":7}',
      '{"peer":"state","session":"s-1","state":"done","since":7}',
      // AN ID THAT IS NOT ONE: text, punctuation, empty, over the cap.
      '{"peer":"state","session":"a b","state":"idle","since":7}',
      '{"peer":"state","session":"","state":"idle","since":7}',
      '{"peer":"state","session":"' + "x".repeat(MAX_SESSION_ID + 1) +
      '","state":"idle","since":7}',
      // `since` IS AN INSTANT: a string, a float, a negative, a zero, an exponent, past the safe range.
      '{"peer":"state","session":"s-1","state":"idle","since":"7"}',
      '{"peer":"state","session":"s-1","state":"idle","since":7.5}',
      '{"peer":"state","session":"s-1","state":"idle","since":-7}',
      '{"peer":"state","session":"s-1","state":"idle","since":0}',
      '{"peer":"state","session":"s-1","state":"idle","since":1e3}',
      '{"peer":"state","session":"s-1","state":"idle","since":9007199254740993}',
      // REORDERED, SPACED, ESCAPED: the same values, not the same bytes.
      '{"peer":"state","since":7,"session":"s-1","state":"idle"}',
      '{"peer": "state", "session": "s-1", "state": "idle", "since": 7}',
      '{"peer":"state","session":"s\\u002d1","state":"idle","since":7}',
      good + "\n",
      " " + good,
      // A MISSING FIELD, A NULL, AN ARRAY, AND THE FRAME THIS ONE REPLACED - not tolerated in either direction: a
      // reader that took both would be a reader with two formats to keep true.
      '{"peer":"state","session":"s-1","state":"idle"}',
      '{"peer":"state","session":"s-1","since":7}',
      '{"peer":"notify","session":"s-1","state":"idle","since":7}',
      '{"peer":"notify","session":"s-1","state":"finished","name":""}',
      '{"loom":"state","session":"s-1","state":"idle","since":7}',
      // AND SOMEONE ELSE'S LANGUAGE ON THIS CHANNEL (`drop` was deleted 2026-11-03: a machine cannot end a session).
      '{"peer":"leave","id":7}',
      '{"peer":"drop","id":7}',
    ]
  ) {
    assertEquals(decodeStateFrame(loaded), null, loaded);
    assertEquals(isStateFrame(loaded), false, loaded);
  }
  // AND IT IS NOT A PEER CONTROL EITHER: the two languages on this channel stay apart, which is what lets the edge
  // tell the machine's state from the machine's answer about a browser.
  for (const state of SESSION_STATES) {
    assertEquals(decodePeerControl(encodeStateFrame({ session: "s-1", state, since: 7 })), null);
  }
  assertEquals(STATE_KIND, "state");
});

Deno.test("the relay numbers what it hands a browser: four bytes in front, and the body is not looked at", () => {
  // IT IS STAMPED LIKE A BROWSER'S TAG IS: four bytes in front of the same payload, so the tunnel's bytes are
  // untouched and the relay reads nothing of them - `numberMessage` prepends, `unnumberMessage` cuts, and the body
  // comes back byte for byte. NOBODY COMPARES THE NUMBER ANY MORE (the acknowledgement that named it is deleted,
  // card t20261110-051705-1fd2), and the prefix stays because the two ends of this wire ship on two clocks.
  const body = new Uint8Array([1, 2, 3, 0, 255]);
  const numbered = numberMessage(7, body);
  assertEquals(numbered.length, MSG_ID_BYTES + body.length);
  assertEquals([...numbered.slice(0, MSG_ID_BYTES)], [0, 0, 0, 7]);
  assertEquals([...numberMessage(MAX_MSG_ID, body).slice(0, MSG_ID_BYTES)], [255, 255, 255, 255]);
  const back = unnumberMessage(numbered);
  assertEquals(back.msg, 7);
  assertEquals([...back.body], [...body]);
  // A COPY, not a window on the frame it came in: the caller reuses its buffer (`untagMessage`'s rule).
  numbered[MSG_ID_BYTES] = 99;
  assertEquals([...back.body], [...body]);
  // AND A NUMBER THAT IS NO NUMBER IS REFUSED BY CODE, both ways round: 0 is "the relay has sent nothing" and is
  // never a message, and a frame too short to hold a number is not one this end can read at all.
  for (const bad of [0, -1, 1.5, MAX_MSG_ID + 1, Number.NaN]) {
    assertThrows(() => numberMessage(bad, body), RelayProtocolError);
  }
  assertThrows(() => unnumberMessage(new Uint8Array([0, 0, 0])), RelayProtocolError);
  assertThrows(() => unnumberMessage(new Uint8Array([0, 0, 0, 0, 9])), RelayProtocolError);
  // THE TWO HEADERS ARE DIFFERENT READERS AND DO NOT COLLIDE: a device's message begins with the browser it is for
  // (`tagMessage`), a browser's begins with the message number - and the same four bytes read by the wrong one is
  // exactly the mistake this pair of functions exists to make impossible to write by hand.
  assertEquals([...tagMessage(7, body).slice(0, PEER_ID_BYTES)], [0, 0, 0, 7]);
  assertEquals(untagMessage(tagMessage(7, body)).peerId, 7);
  assertEquals(unnumberMessage(numberMessage(7, body)).msg, 7);
});

Deno.test("peer control: join and leave round-trip, and `drop` is nobody's word any more", () => {
  for (const peer of ["join", "leave"] as const) {
    assertEquals(decodePeerControl(encodePeerControl({ peer, id: 42 })), { peer, id: 42 });
  }
  // THE THIRD WORD IS GONE, AND IT IS ASSERTED AS GONE (2026-11-03, card t20261103-162746-54c1): a `drop` is now
  // text this end does not know, not a control it acts on - which is the one thing that keeps a machine from
  // being able to end a browser's session. `encodePeerControl` cannot even write it (the type has two members), so
  // the frame is written by hand, the way an older or stranger relay would send it.
  assertEquals(decodePeerControl('{"peer":"drop","id":7}'), null);
  // The channel also carries the liveness probe, and a relay may say more than this end knows (a name,
  // say); none of it is a control message.
  for (const other of ['{"name":"relay.loombot.dev"}', "ping", "pong", "[]", "null", "{", ""]) {
    assertEquals(decodePeerControl(other), null, other);
  }
  // About a browser but naming an impossible one: not acted on, not guessed at.
  for (
    const bad of [
      '{"peer":"join"}',
      '{"peer":"join","id":0}',
      '{"peer":"join","id":"7"}',
      '{"peer":"join","id":1.5}',
      '{"peer":"kick","id":7}',
      '{"peer":"join","id":4294967296}',
    ]
  ) {
    assertEquals(decodePeerControl(bad), null, bad);
  }
});

/**
 * ============ THE ONE FRAME THE RELAY SENDS A BROWSER (2026-10-29) ============
 *
 * It is in this file rather than only in the relay's because it is a WIRE format, and because the property that
 * matters most about it is NEGATIVE: it must not be readable as a peer control. `decodePeerControl` is what a
 * device reads its own text channel with, so a `joined` that decoded as a `join` would be a relay frame a
 * machine could act on as an instruction.
 */
Deno.test("peer: the joined ack is one spelling, and it is not a control the device would act on", () => {
  assertEquals(encodePeerAck(), '{"peer":"joined"}');
  assertEquals(decodePeerAck(encodePeerAck()), { peer: "joined" });
  // TWO DIRECTIONS, TWO WORDS: the device's channel is read by `decodePeerControl`, and it does not know this
  // one. That is the whole reason the ack is in the PAST tense rather than `{"peer":"join"}`.
  assertEquals(decodePeerControl(encodePeerAck()), null);
  // BYTE-COMPARED AND NOT FIELD-READ: no other spelling is the frame, so nothing can ride along inside it.
  for (
    const other of [
      '{"peer":"joined","body":"a payload"}',
      '{"peer":"joined"} ',
      '{"peer":"joined","id":7}',
      '{"peer":"join"}',
      "ping",
      "pong",
      "{}",
      "",
    ]
  ) {
    assertEquals(decodePeerAck(other), null, other);
  }
});

/**
 * ============ TEXT IS CONTROL, AND BINARY IS A TAGGED FRAME ============
 *
 * The invariant, as one function, because two call sites ask it (`object.ts` on each socket). What is asserted
 * here is which frames each socket may send: the vocabulary is the relay's and the device's, and a PAGE has
 * exactly one word of its own - the liveness ping - so a page can never speak as the relay.
 */

Deno.test("the close-code table: every code distinct, every reason a sentence, and ONE terminal entry", () => {
  // WHAT THIS TABLE IS FOR (2026-11-03, card t20261103-162746-54c1): the codes this protocol can send a browser
  // were six constants in declaration order and no place that held the set, so the question "is any of these
  // sentences TERMINAL - does it tell a page to stop dialling for good?" could only be answered by reading the
  // file. It has an answer now, and the answer is asserted here and driven through the page in
  // `tests/client_socket_limit_test.ts`.
  const codes = CLOSE_CODES.map((close) => close.code);
  assertEquals(new Set(codes).size, codes.length, "two closes share a code: " + codes.join(", "));
  for (const close of CLOSE_CODES) {
    assert(close.reason.trim() !== "", "close " + close.code + " says nothing");
    // A BROWSER IS TOLD THESE ON THE WIRE, so they are the private-use band the relay numbers its answers in -
    // an answer a page can act on without parsing prose (`NO_DEVICE_CLOSE`'s argument, generalised).
    assert(
      close.code >= 4000 && close.code <= 4999,
      "close " + close.code + " is outside the band",
    );
  }
  // EXACTLY ONE IS TERMINAL, and it is somebody's press: `DISCONNECTED_CLOSE`. Every other entry - a machine
  // gone, a machine absent, a machine unanswered, a slot taken, a third tab - is a state the browser comes back
  // from, and a page that stopped on one of them could never come back by itself.
  assertEquals(CLOSE_CODES.filter((close) => close.terminal).map((close) => close.code), [
    DISCONNECTED_CLOSE.code,
  ]);
  // AND THE DELETED SENTENCE IS NOT IN IT. `SESSION_ENDED` was {1008, "the device ended this session"}, produced
  // by a `drop` frame from the machine; both are gone, and this is the assertion a re-introduction trips.
  assert(
    !CLOSE_CODES.some((close) => /ended this session/i.test(close.reason)),
    "the deleted terminal sentence is back: " + JSON.stringify(CLOSE_CODES),
  );
});

Deno.test("peer: which text is a control frame, per socket - and a page has only the two liveness words", () => {
  // THE PING IS CONTROL ON EITHER SOCKET, and it is the wire's own constant rather than a spelling.
  assertEquals(LINK_PING, "ping");
  assertEquals(textIsControl(LINK_PING, "device"), true);
  assertEquals(textIsControl(LINK_PING, "client"), true);
  // A DEVICE MAY SEND EITHER OF THE TWO WORDS, and the relay acts on neither: `join` and `leave` are well-formed
  // and meaningless from a device, which is a different thing from unknown. THERE IS NO THIRD WORD - `drop` is
  // deleted (2026-11-03), and a frame carrying it is a payload written as text on BOTH sockets.
  for (const peer of ["join", "leave"] as const) {
    const text = encodePeerControl({ peer, id: 7 });
    assertEquals(textIsControl(text, "device"), true, text);
    // AND THE PAGE MAY NOT: a browser that could write one could speak to the machine as the relay, which is the
    // sentence `object.ts` used to keep as a comment in the middle of a function.
    assertEquals(textIsControl(text, "client"), false, text);
  }
  assertEquals(textIsControl('{"peer":"drop","id":7}', "device"), false);
  assertEquals(textIsControl('{"peer":"drop","id":7}', "client"), false);
  // EVERYTHING ELSE IS A PAYLOAD WRITTEN AS TEXT, on both sockets - including the relay's own ack, which no
  // socket may send and the relay generates.
  for (const text of [encodePeerAck(), "pong", "not a peer control", "{}", "", "["]) {
    assertEquals(textIsControl(text, "device"), false, text);
    assertEquals(textIsControl(text, "client"), false, text);
  }
  // THE NAME THE LOG LINE USES IS A FIXED TOKEN, not a sentence and not a byte of what arrived.
  assertEquals(TEXT_NOT_CONTROL, "TEXT_NOT_CONTROL");
});

Deno.test("peer: a device's `loom-new` is refused as any unknown text is, on both sockets", () => {
  // THE GREETING IS DELETED ON BOTH SIDES (2026-11-19): the edge's object stopped announcing itself
  // (`loom-hq` `bb333a0`, deployed), and this end stopped answering it and stopped redialling on it, so
  // `loom-new` / `loom-new-ack` are no longer words of this wire. What is left of them is a SPELLING, and a
  // spelling is a payload: a device that still sends one is refused and named by the edge exactly as a device
  // sending any other unknown text is, and this end has no vocabulary left to undo.
  for (const text of ["loom-new", "loom-new-ack"]) {
    assertEquals(textIsControl(text, "device"), false, text);
    assertEquals(textIsControl(text, "client"), false, text);
    // AND IT IS NOT A STATE FRAME, so a device's stale word is never read as a machine's own status.
    assertEquals(isStateFrame(text), false, text);
  }
});
