// THE RELAY PROTOCOL, AND NOTHING ELSE: what a frame is on the wire, what either end may do with one, and
// what a client does when the connection under it goes away.
//
// THE SHAPE, because every rule below is a consequence of it (`loom-hq/docs/relay.md`, `loom-hq/docs/remote-access.md` 7.10):
// a loombot dials OUT to a relay and holds that one connection open; a phone reaches the same relay; the relay
// pairs the two by device id and forwards frames between them. It is a pipe WE operate, and it terminates the
// outer TLS - so it can see that two ends are talking, and how much they say, and it must be unable to read a
// byte of what they say. Content is end-to-end encrypted above these frames; the frame layer is the part the
// relay is allowed to see, and this file is where that sentence is made true rather than promised.
//
// WHAT THIS FILE OWNS, and it is exactly four things:
//
//   1. THE WIRE FORMAT. A frame is one WebSocket message: a 14-byte header (version, type, streamId,
//      counter, length) and its payload. `open`, `data`, `close`, `reset` are the card's four types and the
//      relay routes on none of them - but it does need frames it can forward without parsing, and the two
//      ends need to tell a truncated frame from a short one, so the header carries a length the receiver
//      CHECKS rather than trusts.
//
//   2. THE TWO STATE MACHINES. `Link` owns the streams on one connection (who may open which id, what may
//      follow what, and what is left of a stream after each frame). `Reconnect` owns the connection itself
//      (dial, live, waiting, and the delay before the next dial), plus the 30-second heartbeat.
//
//   3. THE NONCE DISCIPLINE. This is the security of the whole design and it is four lines of arithmetic:
//      a frame's counter is its index in THIS DIRECTION, and the ChaCha20-Poly1305 nonce for a sealed frame
//      is a function of THAT COUNTER AND THIS END. The counters THIS end sends under are the ones it
//      allocated itself, in order - no value off the wire ever becomes a nonce we send with, and a counter
//      that arrives is only ever COMPARED against the one expected. So a relay that replays, reorders or
//      steers frames can only ever cause a REFUSAL; it cannot make either end use a nonce twice. `loom-hq/docs/remote-access.md` 7.10 is
//      the requirement ("the re-handshake nonce must be given by loombot at the INNER layer, not sent by the
//      relay") and the handshake half of it is `NonceWindow` below.
//
//   4. THE HAND-SHAKE'S SHAPE, not its cryptography. The device (the long-lived side) makes the nonce and
//      says it first; the peer (the phone) refuses anything but the pinned device key and refuses a nonce
//      it has already accepted. The DH and the AEAD are INJECTED (`Aead`, `deriveKey`) because this file
//      must not become a second, unaudited implementation of either - the runtime supplies them.
//
// WHY BINARY AND NOT JSON WITH BASE64, which the card left open and asked to be justified:
//   - A TRUNCATED FRAME MUST NAME ITS STREAM. With `{"streamId":3,...}` the id is inside the syntax, so a
//     frame cut in half is unparseable and the best a reader can say is "some frame, somewhere". A fixed
//     header is readable from the first six bytes, so the refusal names the stream even when the message
//     was cut mid-header - which is the failure this protocol is mostly about.
//   - BYTES ARE BYTES. Base64 costs 33% on every payload and forces an encode/decode pair on the hot path,
//     and the relay's bandwidth is billed per device (`loom-hq/docs/relay.md` 9). It also makes invalid UTF-8 a
//     special case to think about; here it is simply bytes, because the payload is never a string.
//   - THE RELAY NEVER PARSES IT ANYWAY: it forwards opaque frames. So JSON buys the relay nothing, and the
//     thing it is actually good at - a human reading a log - is what `debugFrame` is for.
//
// WHAT IS NOT HERE, said plainly rather than discovered later:
//   - No networking of any kind. No socket, no timer, no clock, no RNG: `now` and `random` are injected and
//     the heartbeat RETURNS a decision instead of sending anything, so every rule below is tested without
//     sleeping and this module runs wherever the relay runtime does.
//   - No relay address, and there never will be one here. Where the relay is, is not a protocol fact: the
//     device's address is its configured `relay.url` (`loom-hq/docs/relay.md` 2), and this module has no default
//     host, no URL constant and no flag.
//   - No device ALIAS, and no device id inside any frame. The only identity that crosses this wire is the
//     device KEY, in the hello. The name a person sees is DISPLAY and never a route (the card's own
//     decision), so there is no field here for one to be mistaken for a key.
//   - No persistence. Who is connected right now is the relay's in-memory business, and nothing in this
//     file keeps a routing table, a peer list or a file.
//   - No HTTP. What goes INSIDE a stream (a request head, a response body, a WebSocket upgrade) is the
//     layer above; a stream is bytes with a beginning, an end and a reset.
//
// A refusal is never a string to match on: every one is a `RelayProtocolError` carrying a CODE, the STREAM
// it is about when there is one, and a SCOPE saying what the caller has to do about it - reset that stream,
// or take the link down. The named failure is the point: this module exists mostly for what happens when
// something arrives that should not have.

/** The version of the frame format. A different format is a different NUMBER, never a reinterpretation. */
export const PROTOCOL_VERSION = 1;

/** The four frames, and the only four: the card names them and the relay understands nothing beyond them. */
export type FrameType = "open" | "data" | "close" | "reset";

const TYPE_CODE: Record<FrameType, number> = { open: 1, data: 2, close: 3, reset: 4 };
const CODE_TYPE: Record<number, FrameType> = { 1: "open", 2: "data", 3: "close", 4: "reset" };

/**
 * version:1 | type:1 | streamId:4 | counter:4 | length:4 | payload - big-endian after the first two bytes.
 *
 * THE ORDER IS THE POINT: the identifiers a refusal has to name come before the length, so a frame that was
 * cut anywhere after the sixth byte can still say WHICH STREAM it was about.
 */
export const HEADER_BYTES = 14;

/**
 * The largest payload one frame may carry: 1 MiB, and it is OUR cap, not the transport's.
 *
 * A payload is a CHUNK, not a message - a response body crosses as many frames - so a caller that hands
 * over more than this forgot to chunk, and finding out at the encoder is finding out before a relay we pay
 * for carries it. On the way IN the cap is what makes a length field safe at all: a claimed length is
 * refused BEFORE anything is sliced or allocated, so a header claiming 4 GiB costs the receiver nothing.
 */
export const MAX_PAYLOAD_BYTES = 1 << 20;

/** 30 seconds, the design's heartbeat (`loom-hq/docs/relay.md` 4): a ping over an otherwise idle link. */
export const HEARTBEAT_MS = 30_000;

/**
 * When silence means the link is dead: three heartbeats.
 *
 * A socket whose peer has vanished (sleeping laptop, a dropped NAT mapping) stays open forever and no
 * error is ever raised on it, so liveness has to be concluded from traffic. One missed pong is a lost
 * packet or a peer that was busy; three is a peer that is gone, and reconnecting costs less than waiting.
 */
export const IDLE_TIMEOUT_MS = 90_000;

/**
 * HOW OFTEN A LINK ASKS WHETHER ITS SOCKET IS STILL THERE, WHEN NOBODY IS LOOKING (2026-11-06).
 *
 * THIS IS NOT `HEARTBEAT_MS` AND MUST NOT BECOME IT. The beat is the PRESENCE question: it is asked while a
 * browser is attached, the relay's OBJECT answers it, and each one is a wake-up. This probe is the socket's own:
 * the edge's RUNTIME answers it for free (`LINK_ALIVE`/`LINK_ALIVE_ACK`, `setWebSocketAutoResponse`), so it can
 * be asked on a clock with nobody watching - which is the only thing that ever notices a tunnel whose far end
 * was replaced. Measured before this existed: a frozen peer and a machine with no browser attached, 160 s of
 * silence, not one frame sent and no redial, with both sockets still ESTABLISHED.
 *
 * 15 s is the number because the answer is free at the edge and a person waiting on a deploy wants the tunnel
 * back while they are still looking at it.
 */
export const ALIVE_MS = 15_000;

/**
 * WHEN NO ANSWER TO THOSE PROBES MEANS THE SOCKET IS A CORPSE: three of them, the same idiom as `IDLE_TIMEOUT_MS`.
 *
 * A socket whose peer is gone raises no error, so silence is the only evidence there is - and one lost answer is
 * a busy runtime, not a dead tunnel. 45 s is under a minute of a person's patience and three intervals of proof.
 */
export const ALIVE_TIMEOUT_MS = 45_000;

/**
 * HOW LONG A GAP BETWEEN TWO OF THE CALLER'S TICKS MAY BE BEFORE IT IS EVIDENCE THAT THE MACHINE ITSELF STOPPED
 * (2026-11-07). FOUR PROBE INTERVALS - a minute at `ALIVE_MS` - and it is not a timeout.
 *
 * WHILE A LAPTOP SLEEPS ITS TIMERS DO NOT RUN, and on the way back each interval fires ONCE, having missed its
 * whole span. So the link's own clock shows a jump it deliberately folds into one capped step (`relay/clock.ts`:
 * a wall clock is not evidence about a socket, and a wake must not read as three missed beats) - which means
 * `Reconnect.liveness()` sees a silence THAT NEVER HAPPENED, and the socket it goes on asking may have been
 * reaped by the relay, dropped by the edge, or never delivered for a minute. The truth for that minute is that
 * NO CODE OF THIS PROCESS RAN, and the one piece of evidence for it is the gap between two of its own ticks.
 *
 * FOUR AND NOT ONE: a tick can legitimately stretch - a loaded machine, a GC pause, a rebuilt tree, a browser tab
 * the platform throttled - and the consequence of being wrong is not small. A redial REPLACES this machine's
 * socket at the relay, which retires every browser session on it (`DEVICE_GONE_CLOSE`, so every phone re-joins),
 * so a threshold that fired on a hiccup would cost a person their panel for a pause. A minute cannot be a pause:
 * it is longer than the whole `ALIVE_TIMEOUT_MS` budget, so waiting out that budget after it could never be right.
 *
 * AND IT IS NOT A REASON TO SHORTEN `ALIVE_MS`. The probe grid is what a busy machine pays for an idle tunnel it
 * does not need to notice; this is a different event, with its own evidence, and its own test.
 */
export const WAKE_GAP_MS = ALIVE_MS * 4;

/**
 * HOW LONG ONE DIAL MAY STAY OUT WITH NO ANSWER BEFORE IT IS A FAILED DIAL (measured 2026-11-17).
 *
 * A DIAL IS THE ONE ATTEMPT NOTHING EVER GAVE UP ON. `open` and `closed` are the only two events that end it,
 * so a socket that reaches the edge and whose UPGRADE is never answered leaves the link in `dialing` for ever:
 * `liveness()` answers nothing in that state (`stateName !== "live"`), the retry branch belongs to `waiting`, and
 * the caller's tick has no third thing to do. Measured on real sockets against a frozen peer: the corpse was
 * concluded at 45 s, the socket taken down, the first rung waited 442 ms, the redial went out - and the link then
 * sat in `dialing` for the rest of the run (104 s, not one frame, not one line) while the peer's kernel ACKed the
 * handshake and nothing answered it. `/apis/server` reads that state as "reconnecting" with a `since` that never
 * moves again, which is a machine only a restart brings back.
 *
 * 30 s IS TWO PROBE INTERVALS, and deliberately not `WAKE_GAP_MS`: a handshake that has not finished in two of
 * the intervals this link already runs is not a slow link, it is a peer that is not answering. The cost of being
 * wrong is one dial the backoff counts (the first rung is sub-second), not a session anybody loses.
 *
 * AND THE LATE ONE IS ALREADY COVERED: a dial this end gave up on that finishes afterwards is closed on arrival
 * by the per-dial generation guard (`dial_out.ts` `open`), and its close is logged as stale.
 */
export const DIAL_TIMEOUT_MS = 30_000;

/** The device's handshake nonce: 32 bytes, fresh per connection, made by the DEVICE and by nothing else. */
export const HANDSHAKE_NONCE_BYTES = 32;

/** The hello record's own version byte, separate from the frame version: they version different things. */
export const HELLO_VERSION = 2;

/** How many handshake nonces a peer remembers. A relay replaying an old hello is what this window is for. */
export const NONCE_WINDOW = 64;

/** One frame. `bytes` is the payload as it goes on the wire: empty for `close`/`reset`. */
export interface Frame {
  readonly type: FrameType;
  readonly streamId: number;
  /** This frame's index in the direction it travels. The nonce of a sealed frame comes from it. */
  readonly counter: number;
  readonly bytes: Uint8Array;
}

const EMPTY = new Uint8Array(0);

/** Every refusal this module makes. A caller branches on the code, never on the prose. */
export type RefusalCode =
  // The frame itself did not decode. The SCOPE is the link: a frame nobody can read is a disagreement
  // about the format, not a fact about a stream.
  | "FRAME_SHORT"
  | "FRAME_VERSION"
  | "FRAME_TYPE"
  | "FRAME_STREAM_ID"
  | "FRAME_COUNTER"
  | "FRAME_TOO_LARGE"
  | "FRAME_TRUNCATED"
  | "FRAME_TRAILING"
  // Decoded, but not the frame that came next in this direction: a gap, a duplicate or a replay.
  | "FRAME_OUT_OF_ORDER"
  // Stream lifecycle. UNKNOWN/EXISTS/OWNER are link-scoped (a stream that was never allocated, or an id
  // allocated twice, says the far end is confused or the relay is inventing); CLOSED/RESET/NOT_OPEN are
  // stream-scoped, because that stream is what is wrong.
  | "STREAM_UNKNOWN"
  | "STREAM_EXISTS"
  | "STREAM_OWNER"
  | "STREAM_CLOSED"
  | "STREAM_RESET"
  | "STREAM_NOT_OPEN"
  // The handshake.
  | "HANDSHAKE_VERSION"
  | "HANDSHAKE_MALFORMED"
  | "HANDSHAKE_UNPINNED"
  | "HANDSHAKE_NONCE_REPLAY"
  // The end-to-end channel.
  | "SESSION_UNAUTHENTICATED"
  | "SESSION_ROLE"
  | "SESSION_NONCE_REUSE"
  | "SESSION_TAG"
  // The relay's own envelope on the device's connection: a message that cannot name its browser.
  | "PEER_TAG_SHORT"
  | "PEER_TAG_ZERO"
  // The relay's own envelope on a BROWSER's connection: a message that cannot say which message it is.
  | "MSG_ID_SHORT"
  | "MSG_ID_ZERO"
  // The connection machine, used wrongly by its caller. Not a fact about the wire at all.
  | "RECONNECT_STATE";

/** What the caller has to do about a refusal: reset one stream, or take the link down. */
export type RefusalScope = "stream" | "link";

/** One refusal, with the three things a caller needs: which stream, what kind, and what to tear down. */
export class RelayProtocolError extends Error {
  readonly code: RefusalCode;
  /** The stream this is about, or `null` when the frame did not decode far enough to name one. */
  readonly streamId: number | null;
  readonly scope: RefusalScope;
  /** The numbers behind the refusal (claimed vs actual, expected vs received), for a log or a test. */
  readonly detail: Record<string, number | string>;

  constructor(
    code: RefusalCode,
    message: string,
    opts: {
      streamId?: number | null;
      scope?: RefusalScope;
      detail?: Record<string, number | string>;
    } = {},
  ) {
    super(message);
    this.name = "RelayProtocolError";
    this.code = code;
    this.streamId = opts.streamId ?? null;
    this.scope = opts.scope ?? "link";
    this.detail = opts.detail ?? {};
  }
}

/** "stream=3", or "no stream known" - every refusal message says which, because the code alone cannot. */
function where(streamId: number | null): string {
  return streamId === null ? "no stream known" : "stream=" + streamId;
}

function readU32(bytes: Uint8Array, at: number): number {
  return (((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0);
}

function writeU32(out: Uint8Array, at: number, value: number): void {
  out[at] = (value >>> 24) & 0xff;
  out[at + 1] = (value >>> 16) & 0xff;
  out[at + 2] = (value >>> 8) & 0xff;
  out[at + 3] = value & 0xff;
}

function checkStreamId(streamId: number, what: string): void {
  if (!Number.isInteger(streamId) || streamId < 1 || streamId > 0xffffffff) {
    throw new RelayProtocolError(
      "FRAME_STREAM_ID",
      what + ": " + String(streamId) + " is not a stream id",
      {
        detail: { streamId: String(streamId) },
      },
    );
  }
}

function checkCounter(counter: number, what: string): void {
  if (!Number.isInteger(counter) || counter < 0 || counter > 0xffffffff) {
    throw new RelayProtocolError(
      "FRAME_COUNTER",
      what + ": " + String(counter) + " is not a counter",
      {
        detail: { counter: String(counter) },
      },
    );
  }
}

/**
 * A frame to the bytes that carry it. The header is written here and nowhere else, so the two ends cannot
 * drift about a field's position or its width.
 */
export function encodeFrame(frame: Frame): Uint8Array {
  const type = TYPE_CODE[frame.type];
  if (type === undefined) {
    throw new RelayProtocolError("FRAME_TYPE", "not a frame type: " + String(frame.type), {
      streamId: Number.isInteger(frame.streamId) ? frame.streamId : null,
    });
  }
  checkStreamId(frame.streamId, "encoding");
  checkCounter(frame.counter, "encoding");
  if (frame.bytes.length > MAX_PAYLOAD_BYTES) {
    throw new RelayProtocolError(
      "FRAME_TOO_LARGE",
      where(frame.streamId) + ": a payload of " + frame.bytes.length + " bytes is over the " +
        MAX_PAYLOAD_BYTES + "-byte cap; a payload is a chunk, so chunk it",
      { streamId: frame.streamId, detail: { length: frame.bytes.length, cap: MAX_PAYLOAD_BYTES } },
    );
  }
  const out = new Uint8Array(HEADER_BYTES + frame.bytes.length);
  out[0] = PROTOCOL_VERSION;
  out[1] = type;
  writeU32(out, 2, frame.streamId);
  writeU32(out, 6, frame.counter);
  writeU32(out, 10, frame.bytes.length);
  out.set(frame.bytes, HEADER_BYTES);
  return out;
}

/**
 * The bytes of one WebSocket message as one frame - or a named refusal, never a guess.
 *
 * The order of the checks is deliberate: the length is judged BEFORE the payload is touched, so a header
 * claiming four gigabytes costs nothing to refuse, and a frame that was cut short is reported as WHAT IT
 * CLAIMED against WHAT ARRIVED rather than silently delivered as a shorter payload.
 *
 * The payload comes back as a COPY. A view into the message buffer would keep the whole transport buffer
 * alive for as long as the caller holds the chunk, and a later write to that buffer (a reused read buffer)
 * would rewrite a frame that was already decoded.
 */
export function decodeFrame(message: Uint8Array): Frame {
  // As much of the id as arrived: a frame cut before its sixth byte cannot name a stream, and one cut
  // after it can - which is why the header carries the id before the length.
  const named = message.length >= 6 ? readU32(message, 2) : null;
  if (message.length < HEADER_BYTES) {
    throw new RelayProtocolError(
      "FRAME_SHORT",
      where(named) + ": " + message.length + " bytes is less than a " + HEADER_BYTES +
        "-byte header",
      { streamId: named, detail: { arrived: message.length, header: HEADER_BYTES } },
    );
  }
  // Past the length check the id is readable, and a message that got that far always has one.
  const streamId = readU32(message, 2);
  if (message[0] !== PROTOCOL_VERSION) {
    throw new RelayProtocolError(
      "FRAME_VERSION",
      where(streamId) + ": frame version " + message[0] + ", and this end speaks " +
        PROTOCOL_VERSION,
      { streamId, detail: { version: message[0], speaks: PROTOCOL_VERSION } },
    );
  }
  const type = CODE_TYPE[message[1]];
  if (type === undefined) {
    throw new RelayProtocolError(
      "FRAME_TYPE",
      where(streamId) + ": frame type " + message[1] + " is not one of the four",
      {
        streamId,
        detail: { type: message[1] },
      },
    );
  }
  if (streamId === 0) {
    throw new RelayProtocolError("FRAME_STREAM_ID", where(streamId) + ": 0 is not a stream id", {
      streamId,
      detail: { streamId: 0 },
    });
  }
  const counter = readU32(message, 6);
  const claimed = readU32(message, 10);
  const arrived = message.length - HEADER_BYTES;
  if (claimed > MAX_PAYLOAD_BYTES) {
    throw new RelayProtocolError(
      "FRAME_TOO_LARGE",
      where(streamId) + ": the header claims " + claimed + " bytes, over the " + MAX_PAYLOAD_BYTES +
        "-byte cap",
      { streamId, detail: { claimed, cap: MAX_PAYLOAD_BYTES } },
    );
  }
  if (claimed > arrived) {
    throw new RelayProtocolError(
      "FRAME_TRUNCATED",
      where(streamId) + ": the header claims " + claimed + " bytes and " + arrived + " arrived",
      { streamId, detail: { claimed, arrived } },
    );
  }
  if (claimed < arrived) {
    throw new RelayProtocolError(
      "FRAME_TRAILING",
      where(streamId) + ": the header claims " + claimed + " bytes and " + arrived +
        " arrived after it",
      { streamId, detail: { claimed, arrived } },
    );
  }
  return { type, streamId, counter, bytes: message.slice(HEADER_BYTES) };
}

/** How much of a payload `debugFrame` shows before it says how much it did not. */
const DEBUG_PREVIEW_BYTES = 32;

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** The payload as text, or `null` when ANY of it is not printable ASCII - a half-escaped preview lies. */
function printable(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  let out = "";
  for (const b of bytes) {
    if (b < 0x20 || b > 0x7e) return null;
    out += String.fromCharCode(b);
  }
  return out;
}

/**
 * ONE LINE ABOUT A FRAME, for the log of whoever is watching the relay - and it NEVER throws, because a
 * debug decoder that cannot print the frame you most need printed is not one.
 *
 * Handed bytes it decodes them itself and, when they do not decode, prints the refusal in the same shape -
 * so a truncated frame appears in a log as `!FRAME_TRUNCATED stream=3 ...` rather than as an exception in
 * the middle of the crash you were reading.
 *
 * THE PAYLOAD IS PRINTED AS HEX, never by assuming it is text: after the handshake it is ciphertext, and
 * before it, it is whatever the caller sealed there. A UTF-8 decode of ciphertext is exactly the kind of
 * help that costs an afternoon.
 */
export function debugFrame(input: Uint8Array | Frame, opts: { preview?: number } = {}): string {
  const preview = opts.preview ?? DEBUG_PREVIEW_BYTES;
  let frame: Frame;
  if (input instanceof Uint8Array) {
    try {
      frame = decodeFrame(input);
    } catch (err) {
      if (!(err instanceof RelayProtocolError)) throw err;
      return "!" + err.code + " " + where(err.streamId) + " " + err.message;
    }
  } else {
    frame = input;
  }
  const shown = frame.bytes.subarray(0, preview);
  const rest = frame.bytes.length - shown.length;
  let line = frame.type + " " + where(frame.streamId) + " counter=" + frame.counter + " bytes=" +
    frame.bytes.length + " hex=" + (hex(shown) || "-");
  const text = printable(shown);
  if (text !== null) line += " text=" + JSON.stringify(text);
  if (rest > 0) line += " ...(+" + rest + ")";
  return line;
}

/** Which end of the link this is. The device is the long-lived side (a loombot); the peer is a phone or page. */
export type Role = "device" | "peer";

/** One half of a stream: still sending, ended by a close, or abandoned by a reset. */
export type Direction = "open" | "closed" | "reset";

/** Which END of a link opened a stream: the side that sent the opening frame. */
export type Side = "local" | "remote";

/** A stream as a whole. `half-closed` is a request whose body ended while its response streams back. */
export type StreamStatus = "open" | "half-closed" | "closed" | "reset";

/**
 * ONE STREAM, from one end's point of view.
 *
 * The frames a caller sends are BUILT here and sealed by the caller: `data()` and `open()` return a frame
 * with an EMPTY payload, the caller seals what it wants to put there with `Session.seal` and spreads the
 * sealed bytes in. That order is not an accident - the counter is part of what gets sealed, so the frame
 * has to exist before its payload does.
 *
 * The states are per DIRECTION, because that is what the protocol needs: a peer closes its request while the
 * response is still arriving, and a stream that died on the first of those two closes would make the shape
 * this whole thing exists for - a request and its streaming response - impossible.
 */
export class Stream {
  readonly id: number;
  readonly openedBy: Side;
  private readonly link: Link;
  private sentOpen = false;
  private sendState: Direction = "open";
  private recvState: Direction = "open";

  /** Internal: a stream is made by its link, which is also what allocates its frames. */
  constructor(link: Link, id: number, openedBy: Side) {
    this.link = link;
    this.id = id;
    this.openedBy = openedBy;
  }

  /** What this end may still send. */
  get send(): Direction {
    return this.sendState;
  }

  /** What the other end may still send. */
  get recv(): Direction {
    return this.recvState;
  }

  get status(): StreamStatus {
    if (this.sendState === "reset" || this.recvState === "reset") return "reset";
    if (this.sendState === "closed" && this.recvState === "closed") return "closed";
    if (this.sendState === "closed" || this.recvState === "closed") return "half-closed";
    return "open";
  }

  /** Both halves are done, so nothing more can legally name this id. */
  get over(): boolean {
    return this.sendState !== "open" && this.recvState !== "open";
  }

  /**
   * The frame that starts this stream, once. Only the end that allocated the id may send it: an id the
   * other end chose is the other end's to open, and a frame that opened it twice would merge two streams.
   */
  open(): Frame {
    if (this.openedBy !== "local") {
      throw new RelayProtocolError(
        "STREAM_NOT_OPEN",
        where(this.id) + ": this end did not allocate that id, so it is not this end's to open",
        { streamId: this.id, scope: "stream" },
      );
    }
    if (this.sentOpen) {
      throw new RelayProtocolError(
        "STREAM_EXISTS",
        where(this.id) + ": this stream has already been opened",
        {
          streamId: this.id,
          scope: "stream",
        },
      );
    }
    this.sentOpen = true;
    return this.link.nextFrame(this, "open");
  }

  /** One chunk. `bytes` is empty until the caller seals something into it. */
  data(): Frame {
    this.requireSending("data");
    return this.link.nextFrame(this, "data");
  }

  /**
   * This end is done sending: no more `data` from here, and the other end may still be mid-response.
   *
   * A SECOND close is refused rather than sent, on both ends of the wire. A close is a claim about the end
   * of a body, so two of them mean the sender has lost track of the stream - and a stream whose end is
   * claimed twice is exactly how a response gets mistaken for a complete one.
   */
  close(): Frame {
    this.requireSending("close");
    this.sendState = "closed";
    const frame = this.link.nextFrame(this, "close");
    this.link.forgetIfOver(this);
    return frame;
  }

  /**
   * Abandon the stream, both halves at once - or `null` when there is nothing left to abandon.
   *
   * A close is a claim; a reset is giving up, and giving up twice is the same giving up. So this is the one
   * frame that is legal in EVERY live state: the two ends can cross a close and a reset, and refusing the
   * loser of that crossing would tear down a link over a benign race. The local case returns `null` rather
   * than throwing for the same reason the receive side tolerates the crossing - the cleanup path that
   * abandons a stream it may or may not still hold is a normal caller, not a bug. What is NOT tolerated is a
   * reset naming a stream that is already finished: there is nothing there to abandon.
   */
  reset(): Frame | null {
    if (this.over) return null;
    this.sendState = "reset";
    this.recvState = "reset";
    const frame = this.link.nextFrame(this, "reset");
    this.link.forgetIfOver(this);
    return frame;
  }

  /** Internal: the peer closed its half. */
  closeRemote(): void {
    this.recvState = "closed";
  }

  /** Internal: the peer abandoned the stream, which ends both halves - there is nothing to answer with. */
  abandon(): void {
    this.sendState = "reset";
    this.recvState = "reset";
  }

  private requireSending(what: string): void {
    if (this.sendState === "reset") {
      throw new RelayProtocolError(
        "STREAM_RESET",
        where(this.id) + ": this stream was reset, so " + what + " is too late",
        {
          streamId: this.id,
          scope: "stream",
        },
      );
    }
    if (this.sendState === "closed") {
      throw new RelayProtocolError(
        "STREAM_CLOSED",
        where(this.id) + ": this end already closed the stream, so " + what + " is too late",
        { streamId: this.id, scope: "stream" },
      );
    }
  }
}

/**
 * THE STREAMS ON ONE CONNECTION, and the two rules that decide whether a frame may exist at all.
 *
 * 1. WHO MAY ALLOCATE AN ID. Both ends open streams (a request opens one; a WebSocket upgrade opens one),
 *    and neither asks the other first - a round trip before every request would be absurd. So the space is
 *    split by parity: the PEER takes the odd ids and the DEVICE the even ones, agreed once by position and
 *    never negotiated. Without that bit, two ends allocating 1 and 1 would silently merge two streams.
 *
 * 2. THE COUNTER IS THE ORDER. Every frame in one direction carries its index in that direction, and the
 *    receiver accepts only the next one. A gap, a duplicate and a replay are the same refusal, and it is
 *    the ONLY place reordering is caught - which is what makes it worth the four bytes: the relay forwards
 *    frames it never parsed, and nothing below this layer would notice if it reordered or repeated one.
 *    That counter is also the AEAD nonce (`Session`), which is why it is not merely a nicety.
 *
 * Ids are allocated in INCREASING order by each end, so "this id is finished" is one comparison against a
 * high-water mark and the table holds only live streams - which matters because a device's link lives for
 * days and a phone opens a stream per request.
 */
export class Link {
  readonly role: Role;
  private readonly byId = new Map<number, Stream>();
  private nextLocalId: number;
  private localHigh = 0;
  private remoteHigh = 0;
  private sendCounter = 0;
  private expectCounter = 0;

  constructor(role: Role) {
    this.role = role;
    this.nextLocalId = role === "peer" ? 1 : 2;
  }

  /** How many frames this end has sent. The next one is this value. */
  get sent(): number {
    return this.sendCounter;
  }

  /** The counter this end expects next from the peer. Unmoved by a refusal, which is asserted. */
  get expected(): number {
    return this.expectCounter;
  }

  /** A new stream this end owns: its id is taken from this role's parity, increasing, never reused. */
  open(): Stream {
    const id = this.nextLocalId;
    this.nextLocalId += 2;
    this.localHigh = id;
    const stream = new Stream(this, id, "local");
    this.byId.set(id, stream);
    return stream;
  }

  /** The live stream with that id, or `null` - a stream that is over is not in the table any more. */
  stream(id: number): Stream | null {
    return this.byId.get(id) ?? null;
  }

  /** Every live stream, oldest id first. */
  streams(): Stream[] {
    return [...this.byId.values()].sort((a, b) => a.id - b.id);
  }

  /**
   * One frame from the peer, or a named refusal. The stream it returns is the one the frame is about.
   *
   * THE COUNTER IS JUDGED FIRST, before anything about the stream: whether a frame is the one that came
   * next is a fact about the direction, and reporting a stream-level complaint about a frame that was not
   * even next would name the wrong problem.
   */
  accept(frame: Frame): Stream {
    if (frame.counter !== this.expectCounter) {
      throw new RelayProtocolError(
        "FRAME_OUT_OF_ORDER",
        where(frame.streamId) + ": expected counter " + this.expectCounter +
          " in this direction and " +
          frame.counter + " arrived",
        {
          streamId: frame.streamId,
          detail: { expected: this.expectCounter, received: frame.counter },
        },
      );
    }
    const live = this.byId.get(frame.streamId) ?? null;
    if (live === null) return this.acceptOnFreshId(frame);
    if (frame.type === "open") {
      throw new RelayProtocolError(
        "STREAM_EXISTS",
        where(frame.streamId) + ": that id is already open",
        {
          streamId: frame.streamId,
        },
      );
    }
    if (frame.type === "reset") {
      live.abandon();
    } else {
      if (live.recv === "reset") {
        throw new RelayProtocolError(
          "STREAM_RESET",
          where(frame.streamId) + ": that stream was reset, so " + frame.type +
            " belongs to no one",
          { streamId: frame.streamId, scope: "stream" },
        );
      }
      if (live.recv === "closed") {
        throw new RelayProtocolError(
          "STREAM_CLOSED",
          where(frame.streamId) + ": the peer already closed that stream, so a second " +
            frame.type,
          { streamId: frame.streamId, scope: "stream" },
        );
      }
      if (frame.type === "close") live.closeRemote();
    }
    this.expectCounter += 1;
    this.forgetIfOver(live);
    return live;
  }

  /** A frame for an id the table does not hold: a new stream, or one that is finished, or nonsense. */
  private acceptOnFreshId(frame: Frame): Stream {
    if (this.allocates(frame.streamId)) {
      // Our parity. We either allocated it and it is over, or nobody ever did - and the peer may not.
      if (frame.streamId <= this.localHigh) {
        throw new RelayProtocolError(
          "STREAM_CLOSED",
          where(frame.streamId) + ": that stream is over (this end allocated it, and it ended)",
          { streamId: frame.streamId, scope: "stream" },
        );
      }
      throw new RelayProtocolError(
        "STREAM_OWNER",
        where(frame.streamId) + ": ids of this parity are this end's to allocate, and it never did",
        { streamId: frame.streamId },
      );
    }
    if (frame.streamId <= this.remoteHigh) {
      throw new RelayProtocolError(
        "STREAM_CLOSED",
        where(frame.streamId) + ": that stream is over (the peer allocated it, and it ended)",
        { streamId: frame.streamId, scope: "stream" },
      );
    }
    if (frame.type !== "open") {
      throw new RelayProtocolError(
        "STREAM_UNKNOWN",
        where(frame.streamId) + ": no stream was ever opened there, and " + frame.type +
          " cannot open one",
        { streamId: frame.streamId },
      );
    }
    const fresh = new Stream(this, frame.streamId, "remote");
    this.byId.set(frame.streamId, fresh);
    this.remoteHigh = frame.streamId;
    this.expectCounter += 1;
    return fresh;
  }

  /** Internal: the id space this role allocates from. The peer takes odd, the device even. */
  private allocates(id: number): boolean {
    return id % 2 === (this.role === "peer" ? 1 : 0);
  }

  /** Internal: the next frame this end sends, with the counter this end is up to. */
  nextFrame(stream: Stream, type: FrameType): Frame {
    const frame: Frame = { type, streamId: stream.id, counter: this.sendCounter, bytes: EMPTY };
    this.sendCounter += 1;
    return frame;
  }

  /** Internal: a stream with both halves done is dropped; its id is remembered by the high-water mark. */
  forgetIfOver(stream: Stream): void {
    if (stream.over) this.byId.delete(stream.id);
  }
}

/**
 * THE AEAD, INJECTED. `seal` returns ciphertext with its tag appended; `open` returns the plaintext or
 * THROWS.
 *
 * It is an interface and not an implementation because the primitive is ChaCha20-Poly1305
 * (`loom-hq/docs/relay.md` 12) and it must come from the runtime the two ends already have: a hand-rolled copy in
 * this file would be a second, unaudited implementation of the one piece of this design that cannot be
 * checked by reading it. What this file owns is the NONCE and the AAD - which is where the security
 * actually goes wrong.
 */
export interface Aead {
  seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Uint8Array;
  open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Uint8Array;
}

/** The ChaCha20-Poly1305 nonce is 96 bits: 4 of direction and the counter's 8. */
export const NONCE_BYTES = 12;

const DIRECTION: Record<Role, number> = { peer: 1, device: 2 };

function other(role: Role): Role {
  return role === "peer" ? "device" : "peer";
}

/**
 * THE NONCE FOR A SEALED FRAME, and the whole of the nonce discipline: it is built from WHO IS SENDING and
 * WHICH FRAME THIS IS, and from nothing else. There is no path by which a value off the wire can become a
 * nonce on the way OUT - the signature has no parameter for one.
 *
 * The direction word is not decoration. Two ends sharing one key with counters that both start at 0 would
 * use the same nonce for their first frame in each direction, which is the one mistake in this whole area
 * that hands over the plaintext, and it is invisible in every test that only exercises one direction.
 */
export function frameNonce(sender: Role, counter: number): Uint8Array {
  const nonce = new Uint8Array(NONCE_BYTES);
  writeU32(nonce, 0, DIRECTION[sender]);
  writeU32(nonce, 4, Math.floor(counter / 0x100000000));
  writeU32(nonce, 8, counter >>> 0);
  return nonce;
}

/**
 * WHAT A SEALED FRAME IS BOUND TO: its version, its type and its stream - never its counter, which the
 * nonce already carries AND which the receiver compares against the one value it expects, so a relay that
 * changes it can only turn an accepted frame into a refused one.
 *
 * Without this, the relay could take a sealed chunk out of stream 3 and deliver it on stream 7, and stream
 * 7's own reader would decrypt it happily: the bytes are authentic, they are just not THAT stream's. The
 * type is in here for the same reason - a chunk from a `data` frame is not an `open` frame's body.
 */
export function frameAad(frame: Frame): Uint8Array {
  const type = TYPE_CODE[frame.type];
  if (type === undefined) {
    throw new RelayProtocolError("FRAME_TYPE", "not a frame type: " + String(frame.type), {
      streamId: Number.isInteger(frame.streamId) ? frame.streamId : null,
    });
  }
  const out = new Uint8Array(6);
  out[0] = PROTOCOL_VERSION;
  out[1] = type;
  writeU32(out, 2, frame.streamId);
  return out;
}

/** What the device says first on a fresh connection. The peer refuses anything but its pinned key. */
export interface DeviceHello {
  /** 32 bytes, made by the DEVICE, fresh for this connection. The relay never sees it in the clear. */
  nonce: Uint8Array;
  deviceKey: Uint8Array;
  /**
   * THE PORT THIS SERVER SERVES ON (2026-11-10, card t20261110-214539-c416). The device's ID is a function of
   * `(key, port)`, so a peer that pins an id and verifies the key it is greeted with needs the port to derive
   * the same id - and the port is the DEVICE's fact, so the device says it rather than the peer having to know
   * it. It is not a secret and it is not trusted: the check is that the derivation over this pair equals the id
   * the peer pinned, and a forger cannot pick a port that makes a chosen id without a preimage search.
   */
  port: number;
  ephemeral: Uint8Array;
}

/**
 * version:2 | nonce:32 | keyLen:1 | key | port:2 | ephemeralLen:1 | ephemeral.
 *
 * The two lengths are here for the same reason the frame carries one: a record the receiver cannot compare
 * against its own length is a record a cut in half gets misread as a shorter one.
 *
 * VERSION 2 IS THE PORT (2026-11-10): version 1 had no port, because a key named one machine and nothing on it.
 * A peer that speaks 1 refuses a hello that speaks 2 with `HANDSHAKE_VERSION` and its own number in the
 * sentence, which is the one refusal a handshake change can honestly make: there is no negotiation here and
 * nothing to guess.
 */
export function encodeHello(hello: DeviceHello): Uint8Array {
  if (hello.nonce.length !== HANDSHAKE_NONCE_BYTES) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "the handshake nonce must be " + HANDSHAKE_NONCE_BYTES + " bytes and this one is " +
        hello.nonce.length,
      { detail: { nonce: hello.nonce.length } },
    );
  }
  if (
    hello.deviceKey.length < 1 || hello.deviceKey.length > 255 || hello.ephemeral.length < 1 ||
    hello.ephemeral.length > 255
  ) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "a key or ephemeral length outside 1..255 cannot be encoded",
      {
        detail: { key: hello.deviceKey.length, ephemeral: hello.ephemeral.length },
      },
    );
  }
  if (!Number.isInteger(hello.port) || hello.port < 1 || hello.port > 65535) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "a hello names the port its server serves on, and " + JSON.stringify(hello.port) +
        " is not one",
      { detail: { port: hello.port } },
    );
  }
  const out = new Uint8Array(
    1 + HANDSHAKE_NONCE_BYTES + 2 + hello.deviceKey.length + 2 + hello.ephemeral.length,
  );
  out[0] = HELLO_VERSION;
  out.set(hello.nonce, 1);
  out[1 + HANDSHAKE_NONCE_BYTES] = hello.deviceKey.length;
  out.set(hello.deviceKey, 2 + HANDSHAKE_NONCE_BYTES);
  const portAt = 2 + HANDSHAKE_NONCE_BYTES + hello.deviceKey.length;
  out[portAt] = hello.port >> 8;
  out[portAt + 1] = hello.port & 0xff;
  const at = portAt + 2;
  out[at] = hello.ephemeral.length;
  out.set(hello.ephemeral, at + 1);
  return out;
}

export function decodeHello(bytes: Uint8Array): DeviceHello {
  const fixed = 2 + HANDSHAKE_NONCE_BYTES;
  if (bytes.length < fixed) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "a hello is at least " + fixed + " bytes and " + bytes.length + " arrived",
      { detail: { arrived: bytes.length } },
    );
  }
  if (bytes[0] !== HELLO_VERSION) {
    throw new RelayProtocolError(
      "HANDSHAKE_VERSION",
      "hello version " + bytes[0] + ", and this end speaks " + HELLO_VERSION,
      {
        detail: { version: bytes[0] },
      },
    );
  }
  const keyLen = bytes[1 + HANDSHAKE_NONCE_BYTES];
  const keyAt = fixed;
  const portAt = keyAt + keyLen;
  if (keyLen < 1 || portAt + 3 > bytes.length) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "the hello's key length runs past its own end",
      {
        detail: { keyLen, arrived: bytes.length },
      },
    );
  }
  const port = (bytes[portAt] << 8) | bytes[portAt + 1];
  const ephLenAt = portAt + 2;
  const ephLen = bytes[ephLenAt];
  const ephAt = ephLenAt + 1;
  if (ephLen < 1 || ephAt + ephLen !== bytes.length) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "the hello's ephemeral length does not end the record: " + ephLen + " claimed, " +
        (bytes.length - ephAt) + " there",
      { detail: { ephLen, arrived: bytes.length - ephAt } },
    );
  }
  if (port < 1) {
    throw new RelayProtocolError(
      "HANDSHAKE_MALFORMED",
      "a hello names the port its server serves on, and this one names 0",
      { detail: { port } },
    );
  }
  return {
    nonce: bytes.slice(1, 1 + HANDSHAKE_NONCE_BYTES),
    deviceKey: bytes.slice(keyAt, portAt),
    port,
    ephemeral: bytes.slice(ephAt),
  };
}

/**
 * THE HANDSHAKE NONCES THIS END HAS ALREADY ACCEPTED, and it is the load-bearing part of the handshake.
 *
 * WHY IT HAS TO EXIST. The device makes a fresh nonce per connection and the key is derived from it, so a
 * relay that REPLAYS an old hello verbatim hands both ends the same key and the same counter space a second
 * time - and two sessions under one nonce space is nonce reuse, which is the failure this whole layer is
 * built to make impossible. There is nothing in the transcript that a replay changes, so the only defence
 * is memory: this window.
 *
 * Bounded on purpose (the newest 64, oldest evicted), because a device's link lives for days and an
 * unbounded set of 32-byte nonces is a leak. What that costs, said rather than discovered: a replay of a
 * hello older than the window's worth of connections is accepted again - and by then the counter spaces
 * have long diverged, so the two sessions cannot collide on a nonce.
 */
export class NonceWindow {
  readonly capacity: number;
  private readonly live = new Set<string>();
  private readonly order: string[] = [];

  constructor(capacity: number = NONCE_WINDOW) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RelayProtocolError(
        "HANDSHAKE_MALFORMED",
        "a nonce window holds at least one nonce",
        {
          detail: { capacity },
        },
      );
    }
    this.capacity = capacity;
  }

  has(nonce: Uint8Array): boolean {
    return this.live.has(hex(nonce));
  }

  remember(nonce: Uint8Array): void {
    const key = hex(nonce);
    if (this.live.has(key)) return;
    this.live.add(key);
    this.order.push(key);
    while (this.order.length > this.capacity) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.live.delete(oldest);
    }
  }
}

export interface SessionOptions {
  role: Role;
  aead: Aead;
  /** HKDF over the handshake's DH outputs, in the real thing. Injected: see `Aead` for why. */
  deriveKey: (transcript: Uint8Array) => Uint8Array;
  /**
   * ONE OF THE TWO PINS, AND A PEER NEEDS EXACTLY ONE. `pinnedDeviceKey` is the key itself, for a holder that
   * has it - a phone handed the machine's line. `pinnedDeviceId` is the ID that key makes, for a holder that
   * does NOT have it: a phone holding only a client lease, which names a device and never a key. Pinning by id
   * is as strong as pinning by key (an id is a hash of one, so a different device cannot present a key whose id
   * is this one without finding a preimage), and it is what lets the phone work without the device key at all.
   *
   * `deviceIdOf` IS INJECTED because the derivation is ASYNCHRONOUS in WebCrypto (`admission.ts`) and this file
   * has no host primitives on purpose - `acceptHello` compares on the frame path and cannot await. The phone
   * passes the synchronous implementation in `peer_crypto.ts`, and a test pins the two to each other.
   */
  pinnedDeviceKey?: Uint8Array;
  pinnedDeviceId?: string;
  /** `(deviceKey, port)` - the port comes from the hello itself (`DeviceHello.port`). */
  deviceIdOf?: (deviceKey: Uint8Array, port: number) => string | null;
  /** Shared with the other sessions of one peer, so a replay is remembered across connections. */
  window?: NonceWindow;
}

/**
 * THE END-TO-END CHANNEL: the handshake's shape and the nonce space, with the cryptography handed in.
 *
 * The two rules a caller cannot get wrong because there is no API for them:
 *   - `seal` takes NO nonce. It builds one from this end's role and the frame's counter, so the relay
 *     cannot choose what this end uses next, and neither can a caller who has just read something alarming
 *     off the wire.
 *   - a frame whose counter is not past the highest this end has SEALED (on the way out) or OPENED (on the
 *     way in) is refused as a reuse, not sealed. The link already refuses out-of-order frames, so this is
 *     insurance against a caller that reuses a frame object - the one way a correct link can still be
 *     driven into two frames with one counter.
 *
 * WHAT A FRAME'S BYTES ARE. Every frame after the handshake carries `seal(...)` as its bytes, including
 * `close` and `reset`, whose plaintext is empty: a close the relay could forge is a truncated response
 * reported as a complete one, and sixteen bytes of tag is a cheap way not to have that argument.
 */
export class Session {
  readonly role: Role;
  private readonly aead: Aead;
  private readonly derive: (transcript: Uint8Array) => Uint8Array;
  private readonly pinned: Uint8Array | null;
  private readonly pinnedId: string | null;
  private readonly deviceIdOf: ((deviceKey: Uint8Array, port: number) => string | null) | null;
  private readonly window: NonceWindow;
  private key: Uint8Array | null = null;
  private sealedHigh = -1;
  private openedHigh = -1;

  constructor(opts: SessionOptions) {
    this.role = opts.role;
    this.aead = opts.aead;
    this.derive = opts.deriveKey;
    this.pinned = opts.pinnedDeviceKey ? opts.pinnedDeviceKey.slice() : null;
    this.pinnedId = opts.pinnedDeviceId ?? null;
    this.deviceIdOf = opts.deviceIdOf ?? null;
    this.window = opts.window ?? new NonceWindow();
    if (
      this.role === "peer" && this.pinned === null &&
      (this.pinnedId === null || this.deviceIdOf === null)
    ) {
      throw new RelayProtocolError(
        "HANDSHAKE_UNPINNED",
        "a peer with nothing pinned would accept any device that reached it, which is the whole attack",
      );
    }
  }

  /** True once the handshake has given this end a key. Nothing may be sealed before that. */
  get established(): boolean {
    return this.key !== null;
  }

  /**
   * The device side: the hello that goes first, and the nonce in it is the DEVICE's - never the relay's.
   *
   * A nonce this end has already used is refused rather than sent again. That is what catches the failure
   * a random number generator cannot be trusted to stay out of on its own: a constant, a zero, or a seed
   * that did not move, which would otherwise hand every connection the same key and the same counter space.
   */
  hello(parts: DeviceHello): Uint8Array {
    if (this.role !== "device") {
      throw new RelayProtocolError(
        "SESSION_ROLE",
        "only the device side makes the handshake nonce",
        {
          detail: { role: this.role },
        },
      );
    }
    if (this.window.has(parts.nonce)) {
      throw new RelayProtocolError(
        "HANDSHAKE_NONCE_REPLAY",
        "this end has used that handshake nonce before; a fresh one is what makes the counter space fresh",
      );
    }
    const bytes = encodeHello(parts);
    this.window.remember(parts.nonce);
    this.establish(bytes);
    return bytes;
  }

  /**
   * The peer side: take the device's hello, or refuse it - and there are exactly three ways to refuse.
   *
   * The transcript the key is derived from is THE BYTES AS THEY ARRIVED, not a re-encoding of the record:
   * a relay that changed a length byte and nothing else would otherwise change the key on one side only.
   */
  acceptHello(bytes: Uint8Array): void {
    if (this.role !== "peer") {
      throw new RelayProtocolError("SESSION_ROLE", "only the peer side accepts a device hello", {
        detail: { role: this.role },
      });
    }
    const hello = decodeHello(bytes);
    if (!this.helloIsThePinnedDevice(hello)) {
      throw new RelayProtocolError(
        "HANDSHAKE_UNPINNED",
        "that is not the device this end pinned; a relay, an account or anyone else in the middle is exactly who this refuses",
      );
    }
    if (this.window.has(hello.nonce)) {
      throw new RelayProtocolError(
        "HANDSHAKE_NONCE_REPLAY",
        "that handshake nonce has been accepted before, so it is a replay: the same key and the same counters " +
          "a second time is nonce reuse",
      );
    }
    this.window.remember(hello.nonce);
    this.establish(bytes.slice());
  }

  /**
   * WHETHER THIS HELLO IS THE PINNED DEVICE'S, by the key or by the id that key makes - and exactly one of the
   * two is set (the constructor refuses a peer with neither).
   *
   * THE ID IS NOT A WEAKER PIN: `deviceIdOf` is the id derivation `admission.ts` uses to name a device at all,
   * so a device can only pass this by presenting a key whose hash is the id - which is the real device's key,
   * because finding another one is a preimage search.
   */
  private helloIsThePinnedDevice(hello: DeviceHello): boolean {
    if (this.pinned !== null) return hex(this.pinned) === hex(hello.deviceKey);
    if (this.pinnedId === null || this.deviceIdOf === null) return false;
    // THE PORT THE DEVICE SAYS IT SERVES ON, and it is this device's own fact: the pinned id is the id
    // that `(key, port)` makes, so a forger would have to choose a port under which its key hashes to an
    // id it did not choose - a preimage search, exactly as before the port existed (2026-11-10).
    return this.deviceIdOf(hello.deviceKey, hello.port) === this.pinnedId;
  }

  /**
   * A sealed frame's bytes. The nonce comes from `frame.counter` and this end's role - and a counter this
   * end has already sealed is refused, because sealing it would use one nonce twice.
   */
  seal(frame: Frame, plaintext: Uint8Array = EMPTY): Uint8Array {
    const key = this.requireKey();
    if (frame.counter <= this.sealedHigh) {
      throw new RelayProtocolError(
        "SESSION_NONCE_REUSE",
        where(frame.streamId) + ": counter " + frame.counter +
          " is not past the last one this end sealed (" + this.sealedHigh +
          "), and sealing it again would use one nonce twice",
        { streamId: frame.streamId, detail: { counter: frame.counter, sealed: this.sealedHigh } },
      );
    }
    const sealed = this.aead.seal(
      key,
      frameNonce(this.role, frame.counter),
      frameAad(frame),
      plaintext,
    );
    this.sealedHigh = frame.counter;
    return sealed;
  }

  /**
   * The plaintext of a sealed frame, or a refusal that says which stream and why.
   *
   * The counter only moves on SUCCESS: a frame that failed its tag (a forgery, a chunk moved between
   * streams, a key that is not the same at both ends) must not be able to advance this end's expectation,
   * or one forged frame would lock out the honest one behind it.
   */
  open(frame: Frame, sealed: Uint8Array): Uint8Array {
    const key = this.requireKey();
    if (frame.counter <= this.openedHigh) {
      throw new RelayProtocolError(
        "SESSION_NONCE_REUSE",
        where(frame.streamId) + ": counter " + frame.counter +
          " is not past the last one opened (" +
          this.openedHigh + "), so this frame is one this end has already seen",
        { streamId: frame.streamId, detail: { counter: frame.counter, opened: this.openedHigh } },
      );
    }
    try {
      const plain = this.aead.open(
        key,
        frameNonce(other(this.role), frame.counter),
        frameAad(frame),
        sealed,
      );
      this.openedHigh = frame.counter;
      return plain;
    } catch (err) {
      throw new RelayProtocolError(
        "SESSION_TAG",
        where(frame.streamId) + ": the frame did not authenticate" +
          (err instanceof Error ? " (" + err.message + ")" : ""),
        { streamId: frame.streamId, detail: { counter: frame.counter } },
      );
    }
  }

  private establish(transcript: Uint8Array): void {
    this.key = this.derive(transcript);
  }

  private requireKey(): Uint8Array {
    const key = this.key;
    if (key === null) {
      throw new RelayProtocolError(
        "SESSION_UNAUTHENTICATED",
        "there is no key yet: the handshake has not completed on this end",
      );
    }
    return key;
  }
}

/** The first delay's ceiling. Half of it at least, so a reconnect is never a spin. */
export const BACKOFF_BASE_MS = 500;

/** The ceiling the delay never passes, however long the relay stays down. */
export const BACKOFF_MAX_MS = 30_000;

/**
 * THE DEVICE'S ONE CONNECTION CARRIES EVERY BROWSER, and these are the only two things the relay adds to it.
 *
 * A device holds one socket to the relay for as long as it runs; each browser that is looking at it has a
 * session of its own on that socket (its own hello, its own key, its own counters from zero - sharing a
 * hello would put two browsers under one key with both counting from 0, which is nonce reuse). What tells
 * them apart is a number the RELAY chose when the browser arrived:
 *
 *   binary message  =  | peer: u32, big-endian | the whole message the device and that browser exchange |
 *
 * The relay puts the tag on in front of what a browser sends and takes it off what the device sends back;
 * everything after the tag is the browser's own bytes, untouched and unparsed, so one message is still one
 * message and the count the relay is billed for does not change. Zero is not an id (an all-zero tag is what
 * a truncated or uninitialised buffer looks like), and the ids are random and not a counter because a
 * Durable Object that hibernates forgets a counter and would hand out one a device still holds.
 *
 * The events that are not bytes go on the TEXT channel as JSON, the channel the relay already uses to talk to a
 * device (its name, the liveness probe): `join` and `leave`, BOTH FROM THE RELAY, are the whole of what is said
 * about a browser. THERE IS NO THIRD WORD (2026-11-03, card t20261103-162746-54c1): the `drop` a device used to
 * send - "end that browser, its frames are not mine" - is deleted, because the only browsers this end has ever
 * met are the ones the relay introduced, and an introduction is proof that the peer is live (`relay/dial_out.ts`).
 *
 * AND ONE FRAME COMES BACK THE OTHER WAY, because a browser has no vocabulary of its own: `encodePeerAck`, the
 * relay telling a page that its join was answered (2026-10-29, its own note below). It is the only text a
 * browser ever receives on purpose, it is generated by the relay rather than parsed out of a payload, and it is
 * what makes TEXT the control channel on BOTH sockets - which is stated as an invariant, with what refuses a
 * frame that breaks it, under `textIsControl`.
 */
export const PEER_ID_BYTES = 4;

/**
 * THE ADDRESS OF THE CLIENT'S OWN SOCKET, and it lives HERE rather than in the Worker's routing (moved
 * 2026-10-17): `relay/peer/client.ts` - the transport a CLIENT dials - needs it, and a client may not
 * import the edge Worker's routing. It is part of the wire's shape, so `relay/protocol.ts` is its home,
 * and `loom-hq/apps/loom-relay/routing.ts` re-exports it for the code that already names it that way.
 */
export const CLIENT_SOCKET_PATH = "/client/ws";

/** What a device dials with. A device that does not offer it does not speak the tagged wire, and is refused by name. */
export const RELAY_SUBPROTOCOL = "loom-relay.2";

/**
 * HOW MANY CLIENT SOCKETS ONE DEVICE SERVES AT ONCE: THREE, AND THE OWNER SET IT IN TWO STEPS (2026-10-31, card
 * t20261031-233723-823b, at two; 2026-11-08, card t20261108-223136-1d7c, at three).
 *
 * HIS WORDS FOR THE CEILING, and only the number has moved since he said them: "我们不应该限制lease的数量，而是DO和
 * 每个DO可以连的socket的数量... 如果socket数量满了，新的tab会连不上，会报错，提示跳回account页面。" What he was
 * describing then was a device object with two places, beside an account of four machines.
 *
 * ONE TAB HOLDS ONE SOCKET and the conversation rides it, so this counts the TABS a person has open on one
 * machine - not credentials, not phones, and not peers. What stood here before it was `MAX_PEERS_PER_DEVICE = 4`,
 * which counted exactly the same sockets under a name that made them sound like other people.
 *
 * WHAT A PERSON ACTUALLY HAS OPEN, and this is the whole argument for three: a phone in a pocket they come back to,
 * the panel on the laptop in front of them, and one more window on either of those two. That last one is not
 * indulgence - it is the tab opened to watch a second conversation while the first is still running, or the
 * machine's own panel beside a client page on the same machine, which is how a person compares the two. Two counted
 * the phone and the laptop and turned away the window they were actually working in.
 *
 * THREE READERS AND ONE NUMBER. The edge's object refuses the fourth socket with `TOO_MANY_SOCKETS_CLOSE` below,
 * and its list of live sockets answers this same constant as its `limit`, so the account page prints "1 of 3" from
 * the relay's own number instead of computing a second one. `relay/dial_out.ts` - the device's OWN door, for a
 * browser dialling a machine with no relay in the way - caps its sessions by this same count.
 *
 * AND IT IS SAFE BECAUSE OF THE TAG BELOW, not because of a big number. The place that used to be lost to a vanished
 * socket is retired by the redial's own tag (a page's socket dies with no close frame, the page comes back with the
 * same tag, the object hangs the twin up before it counts places) - so three places are three LIVE tabs, not three
 * minus however many corpses.
 *
 * WHY THREE AND NOT FOUR: three is the working set above, and the FOURTH tab is not a fourth conversation - it is a
 * tab somebody forgot, on a page they stopped reading an hour ago, holding a place on a machine they are not
 * looking at. It is refused in words a person can act on (close one on the account page) instead of silently
 * evicting one of the three that were working, which is what the old ceiling did all evening (card
 * t20261031-221416-98f3 is the same evening from the page's side). And the shape of that argument does not change
 * with the count: wherever the line is drawn, the socket past it is the one nobody is watching, which is why the
 * sentence names the ceiling and the door rather than choosing a tab to kill.
 */
export const MAX_CLIENT_SOCKETS_PER_DEVICE = 3;

/**
 * WHAT PRECEDES A REDIAL'S OWN IDENTITY in the subprotocol list, and why a redial carries one at all.
 *
 * A browser socket whose end VANISHED - a phone that slept, a train that went into a tunnel - raises no
 * close event: there was no close frame and no FIN, so the runtime reports the socket OPEN until it has a
 * reason to write to it. Measured on workerd, 2026-10-24: eight such vanished sockets held all eight
 * places, and every redial was refused for the whole six minutes the probe ran; the eighth sleep-wake of
 * ONE client was enough to brick the device for that client and every other one. The socket's own close
 * path (`webSocketClose`) is fine and reaps a FIN or a reset at once; it is the SILENT socket that never
 * reaches it, and no sweep exists to reap it - there is no sweep to re-time.
 *
 * So the redial names itself. A page generates one tag per tab and offers it beside its lease on every
 * dial, and the object retires the socket holding the SAME tag on the SAME path before it counts places -
 * a redial is positive evidence its twin is gone. The tag is not a credential (the lease is, and the edge
 * checks it first) and not a secret: its whole power is to name the socket this same page opened, and a
 * stranger who offered one would first have to hold the lease. Absent, nothing changes: a dial with no tag
 * is admitted or refused exactly as before.
 */
export const PEER_TAG_PREFIX = "loom-peer.";

/**
 * HOW MUCH ONE ADMITTED DEVICE MAY ASK OF THE RELAY, and these are the relay's limits, not the device's.
 *
 * A device cannot declare them: the relay sees only counted messages, and what a device would declare (open
 * streams, say) is inside frames the relay cannot read. What it CAN count is how often a browser joins and
 * how many messages one browser sends, and those bound the cost of a client that holds the key and is
 * broken, which is the only client left once admission has refused everyone else.
 *
 * The joins are per MINUTE and generous because a page navigation is a leave and a join, a page with an app
 * in a frame is two joins, and a person moving quickly through a panel does that many times a minute. The
 * messages are per SECOND and generous because an upload is cut into 64 KiB chunks, one message each: a phone
 * sending a large image on a fast link legitimately sends hundreds a second.
 */
export const MAX_JOINS_PER_MINUTE = 120;
export const MAX_PEER_MESSAGES_PER_SECOND = 2000;

/** The largest id. Zero is reserved for "no browser". */
export const MAX_PEER_ID = 0xffffffff;

/** `message` with the browser's tag in front of it. */
export function tagMessage(peerId: number, message: Uint8Array): Uint8Array {
  if (!Number.isInteger(peerId) || peerId < 1 || peerId > MAX_PEER_ID) {
    throw new RelayProtocolError("PEER_TAG_ZERO", "a browser id is 1.." + MAX_PEER_ID, {
      detail: { peerId: String(peerId) },
    });
  }
  const out = new Uint8Array(PEER_ID_BYTES + message.length);
  writeU32(out, 0, peerId);
  out.set(message, PEER_ID_BYTES);
  return out;
}

/** The browser a message belongs to, and the message itself - a COPY, so the buffer it came in can be reused. */
export function untagMessage(message: Uint8Array): { peerId: number; body: Uint8Array } {
  if (message.length < PEER_ID_BYTES) {
    throw new RelayProtocolError(
      "PEER_TAG_SHORT",
      "a device message of " + message.length + " bytes cannot hold a " + PEER_ID_BYTES +
        "-byte browser tag",
      { detail: { length: message.length } },
    );
  }
  const peerId = readU32(message, 0);
  if (peerId === 0) {
    throw new RelayProtocolError(
      "PEER_TAG_ZERO",
      "a message tagged for browser 0, which is no browser",
      {
        detail: { length: message.length },
      },
    );
  }
  return { peerId, body: message.slice(PEER_ID_BYTES) };
}

/**
 * ============ THE RELAY'S NUMBER ON EVERY MESSAGE IT HANDS A BROWSER (card t20261101-172149-c04c) ============
 *
 * THE NUMBER IS THE RELAY'S, and it is stamped the way a browser's tag is: four bytes in front of the same payload,
 * written by the party that owns the header and cut off by the far end. So the tunnel's bytes are untouched and this
 * file still reads nothing of them - `numberMessage` prepends and `unnumberMessage` cuts, and neither looks at one
 * byte of the body.
 *
 * IT NO LONGER HAS A READER, AND IT STAYS (2026-11-10, card t20261110-051705-1fd2). It was minted so a page could
 * acknowledge one message by identity (`{"peer":"shown",...}`), and that acknowledgement is deleted with the gate
 * that compared it: nothing on either end asks what number a message carried. What keeps the prefix is the DEPLOY, not
 * a design: the client that strips it and the relay that writes it ship from two repositories on two clocks, so
 * deleting four bytes from every message on this wire is a coordinated change and not this card's.
 *
 * A COUNTER PER BROWSER SOCKET, counting from 1. It is not a clock and not a session id: it says "the nth message
 * this socket was handed". `MAX_MSG_ID` keeps it inside four bytes, and a socket that somehow reached it wraps to 1.
 */
export const MSG_ID_BYTES = 4;

/** The largest number one socket hands out. Zero is not an id: it says "the relay has sent nothing". */
export const MAX_MSG_ID = 0xffffffff;

/** `body` with the relay's own message number in front of it. */
export function numberMessage(msg: number, body: Uint8Array): Uint8Array {
  if (!Number.isInteger(msg) || msg < 1 || msg > MAX_MSG_ID) {
    throw new RelayProtocolError("MSG_ID_ZERO", "a message number is 1.." + MAX_MSG_ID, {
      detail: { msg: String(msg) },
    });
  }
  const out = new Uint8Array(MSG_ID_BYTES + body.length);
  writeU32(out, 0, msg);
  out.set(body, MSG_ID_BYTES);
  return out;
}

/** Which message this is, and the bytes it carried - a COPY, for `untagMessage`'s reason. */
export function unnumberMessage(frame: Uint8Array): { msg: number; body: Uint8Array } {
  if (frame.length < MSG_ID_BYTES) {
    throw new RelayProtocolError(
      "MSG_ID_SHORT",
      "a browser message of " + frame.length + " bytes cannot hold a " + MSG_ID_BYTES +
        "-byte message number",
      { detail: { length: frame.length } },
    );
  }
  const msg = readU32(frame, 0);
  if (msg === 0) {
    throw new RelayProtocolError("MSG_ID_ZERO", "a message numbered 0, which is no message", {
      detail: { length: frame.length },
    });
  }
  return { msg, body: frame.slice(MSG_ID_BYTES) };
}

/**
 * ============ THE ONE FRAME A MACHINE SAYS ABOUT A SESSION'S STATE: `state` ============
 *
 * WHAT IT REPLACED, AND WHY THERE IS ONE OF IT (owner's decision, card t20261104-060017-0253; his words:
 * "会话帧是binary的，可是会话状态帧当作控制帧。这样notify和会话状态帧可以合并简化很多逻辑"). Until 2026-11-04 one fact was
 * said TWICE at a turn's end: the panel's binary diff frame carried the new status, and a separate
 * `{"peer":"notify",...}` intent told the relay whether a person should be interrupted - a second spelling
 * of one transition, with a one-second grace in front of it to guess whether the state would hold. THE STATE
 * IS THE CONTROL FRAME NOW: this one, sent once per transition, read by the two parties that need it. The
 * PANEL draws the status dot from it, and the RELAY decides from it whether to look at whether anyone is
 * watching. The notify intent frame is deleted with it, and so is the grace: a frame that is sent when the
 * state ends needs no debounce to say the state ended.
 *
 * WHAT CROSSES IS A SESSION ID, ONE OF THE STATE WORDS, THE INSTANT THE STATE BEGAN AND - WHEN SOMEBODY SHOULD BE
 * TOLD - A BANNER'S TWO STRINGS. No row, no preview, no conversation text: those are the panel's CONTENT and they
 * ride the binary frame the tunnel already carries (`loombot/routes.ts` `frameTail`). That is why a status change no
 * longer re-sends a content frame - and why this frame is bounded at `MAX_STATE_FRAME` instead of being whatever a
 * caller handed over.
 *
 * THE WORDS ARE THE PANEL'S, AND THAT IS WHAT THE STRICTNESS IS FOR. `idle` (a turn ended and nothing is in flight:
 * somebody can give the next instruction), `parked` (the last turn failed and will not retry itself), `thinking` (a
 * provider call is in flight), `running` (a tool executing), `waiting` (the root is in a `wait()` of its own) and
 * `closed` (no agent). They are `loombot/state.ts` `SESSION_STATES`, in its order, and
 * `tests/relay_protocol_test.ts` holds the two lists together: the relay's vocabulary IS the machine's now,
 * so a fourth word is not something to tolerate, it is the drift this file exists to make impossible.
 *
 * `since` IS SENT ONCE PER TRANSITION AND IS THE PANEL'S OWN CLOCK. A page that draws "waiting for 3m" reads
 * the elapsed time from this number and re-renders it locally: the passage of time is not a state change and
 * must not cost a frame. It is a positive safe integer (a millisecond epoch), never a duration and never a
 * string.
 *
 * THE SHAPE IS STRICT, AND ONE COMPARISON IS THE WHOLE OF IT: `decodeStateFrame` accepts a frame only when
 * re-encoding what it parsed gives BACK THE SAME BYTES, so a key nobody asked for - a FIFTH one at the top level,
 * or a third one inside the banner - a reordered key, a space, a newline, a unicode-escaped id or a `since` written
 * as `1e3` is not a state frame at all: it is an unknown text frame, refused by name. The charset, the closed state
 * set, the integer bound and both banner bounds are checked too, because a byte comparison alone would carry any
 * blob at all into a panel.
 *
 * AND THE RELAY READS THE ID AND THE WORDS AND FORWARDS THE REST UNTOUCHED (`apps/loom-relay/contract.ts`, rule
 * `notify-path-reads-no-state-words`): the session id, to route the frame and to compare with the ack a page sends
 * back; and `notify.title` and `notify.body`, WHEN PRESENT, as two opaque strings it hands to the account and
 * NOWHERE else - never stored, never logged, never compared, never rendered as anything but a banner. The state word
 * and `since` are the PANEL's, and the relay does not read them at all: whether an interruption is worth it, and
 * WHAT IT SAYS, are the machine's decisions, taken by including `notify` or leaving it out (`loombot/state.ts`). The
 * old rule's teeth were that the relay never RECEIVED user text; the teeth of this one are that the words have
 * exactly one destination and no other use.
 */
export const STATE_KIND = "state";

/** The states a session can be in, as `loombot/state.ts` `SESSION_STATES` writes them. A CLOSED SET rather than a
 * free field, because a free field is a place to put text. `closed` is one of them (2026-11-04): a session nobody
 * started has a state like any other, and it is the one the panel's row draws without a frame ever having moved.
 *
 * **THESE ARE THE ROOT WORKER'S OWN WORDS, AND `busy` IS NOT ONE OF THEM** (the owner, 2026-11-28: "show the
 * server's word, delete both foldings"). `thinking` and `running` are two answers `loom/worker/worker.ts` derives -
 * a provider call in flight versus a tool executing - and folding them into one word here is what made a thinking
 * session say `running` on every page. A reader that needs a boolean ("is a turn in flight") derives it at that
 * reader. */
export const SESSION_STATES = [
  "idle",
  "parked",
  "thinking",
  "running",
  "waiting",
  "closed",
] as const;

/** One of them. Spelled here as well as in `loombot/state.ts` for this file's own reason: it is the wire's
 * vocabulary, and the relay layer does not import the daemon. */
export type SessionState = (typeof SESSION_STATES)[number];

/** The longest opaque id these frames may carry. loombot's ids are a compact stamp plus four hex
 * (`20261028T040757-3a1c`, 20 characters); the cap is a bound on untrusted input, not a prediction. */
export const MAX_SESSION_ID = 64;

/** What an opaque id may be made of - letters, digits, hyphen, underscore. No space, no punctuation, no text:
 * this is the test that a person's words cannot pass. */
export const SESSION_ID_CHARS = /^[A-Za-z0-9_-]+$/;

/**
 * THE MOST OF A BANNER'S TITLE THAT RIDES THE FRAME - `MAX_NOTIFY_NAME`'s number and `MAX_NOTIFY_NAME`'s reason.
 *
 * A title is cut to where a person still recognises it, and a frame refused for being long would be a notification
 * LOST for the sake of the tail of a title. So the MACHINE cuts (`loombot/state.ts` `bannerWords`, at the one place
 * a string is chosen) and the WIRE refuses anything past the bound: a hard cap that no writer can exceed, with the
 * cut on the side that decides the words. 160 is more than a lock screen prints and less than a paragraph.
 */
export const MAX_STATE_NOTIFY_TITLE = 160;

/**
 * THE SAME NUMBER AND THE SAME ARGUMENT FOR THE BODY, and it is its own constant rather than a second use of one:
 * the two strings are two facts (what to CALL the session, what HAPPENED), a banner that overran on one of them is a
 * different defect from one that overran on the other, and a wire with one bound could not say which it had refused.
 * The four sentences this build can send (`loombot/state.ts` `SENTENCES`) are all under thirty characters.
 */
export const MAX_STATE_NOTIFY_BODY = 160;

/**
 * ONE BANNER: A TITLE AND A BODY, and never one without the other.
 *
 * THE TITLE SAYS WHERE THE NEWS IS FROM (the session's own name, or its id when it has none); THE BODY SAYS WHAT
 * HAPPENED (`loombot/state.ts` `SENTENCES`, one sentence per state). Until 2026-11-12 this field was ONE string
 * carrying only the title, and the ACCOUNT held its own copy of the sentence and printed that - so a `parked` frame,
 * which is the machine stopped until somebody answers, reached a lock screen saying "A turn finished" (the owner,
 * 2026-11-12: `notify 里装的是什么？不是应该是notify的内容吗？`). The edge may NOT read the state word to choose the
 * sentence (contract rule `notify-path-reads-no-state-words`, and an attempt to read `state` there went red), so the
 * machine sends the words and the edge prints what it was given.
 *
 * TWO FIELDS AND NOT ONE STRING WITH A SEPARATOR: a delimiter would have to be escaped, a title containing it would
 * split the banner in the wrong place, and "which half is the sentence" would be a rule both ends re-derive. Each
 * half has its own bound above.
 */
export interface NotifyWords {
  readonly title: string;
  readonly body: string;
}

/**
 * THE WHOLE OF A STATE FRAME: the session it is about, the state that held, when it began, and - WHEN SOMEBODY
 * SHOULD BE TOLD - the banner's two strings.
 *
 * `notify` IS OPTIONAL AND ITS ABSENCE IS THE MESSAGE: absent means no banner, present means push with those words.
 * It is loombot's copy and not the session's name: the machine decides who to name and what to say, and the relay
 * neither knows nor may care which is which. That is what took the question "is `parked` worth waking someone for"
 * out of the relay: the machine answers it by including the field or not (`loombot/state.ts`).
 */
export interface StateFrame {
  readonly session: string;
  readonly state: SessionState;
  readonly since: number;
  readonly notify?: NotifyWords;
}

/** The bytes of a frame carrying no banner, with an id at `MAX_SESSION_ID` and the widest safe-integer `since` -
 * measured: `{"peer":"state","session":"<64 chars>","state":"parked","since":9007199254740991}`. The id's charset is
 * `SESSION_ID_CHARS`, which JSON never escapes, so this part cannot grow. */
const STATE_FRAME_WITHOUT_BANNER = 135;

/** The banner object's own bytes - `,"notify":{"title":"","body":""}`, both strings empty - measured as the
 * difference between a frame of that shape and one without the field. */
const BANNER_KEY_BYTES = 32;

/** HOW FAR ONE CHARACTER OF A BANNER CAN STRETCH: JSON writes a control character as `\u0000`, six characters, and
 * that is the widest either string can become. Named rather than spelled as a bare 6 in the sum below, because the
 * sum is a bound and a bound with an unexplained factor is a guess. */
const BANNER_CHAR_BYTES = 6;

/**
 * THE LARGEST STATE FRAME, DERIVED FROM THE TWO BOUNDS RATHER THAN GUESSED AT.
 *
 * IT WAS 512 while a banner was one 160-character string. A banner is two of them now, and the worst case any writer
 * of this file can produce is 6 x (160 + 160) = 1920 for the two strings, 32 for the banner's own keys and quotes,
 * and 135 for the frame without it: **2087**, so the bound is raised by 1575. Staying at 512 would make a frame that
 * `encodeStateFrame` correctly wrote be REFUSED by `decodeStateFrame` - a banner silently becoming an unknown text
 * frame. `tests/relay_protocol_test.ts` measures a frame of exactly that worst case against this number, and a title
 * at its bound is still CUT by the machine rather than refused by the wire.
 */
export const MAX_STATE_FRAME = STATE_FRAME_WITHOUT_BANNER + BANNER_KEY_BYTES +
  BANNER_CHAR_BYTES * (MAX_STATE_NOTIFY_TITLE + MAX_STATE_NOTIFY_BODY);

/** The text. One spelling, and this function is the only writer of it. */
export function encodeStateFrame(state: StateFrame): string {
  // THE KEY IS ABSENT WHEN THERE IS NOTHING TO SAY, and that absence is the whole of the "no banner" case: a frame
  // with `"notify":""`, or with either of the two strings empty, says two things at once and the decoder refuses it.
  const out: Record<string, unknown> = {
    peer: STATE_KIND,
    session: state.session,
    state: state.state,
    since: state.since,
  };
  if (state.notify !== undefined) {
    out.notify = {
      title: state.notify.title.slice(0, MAX_STATE_NOTIFY_TITLE),
      body: state.notify.body.slice(0, MAX_STATE_NOTIFY_BODY),
    };
  }
  return JSON.stringify(out);
}

/**
 * IS THIS TEXT THE MACHINE'S STATE FRAME? The relay's whole question, and it is answered by the SAME reader a
 * decoder uses - so a frame the relay acts on is exactly a frame a panel can be given, and a malformed one is
 * dropped by the relay as an unknown text frame rather than half-read.
 */
export function isStateFrame(text: string): boolean {
  return decodeStateFrame(text) !== null;
}

/**
 * WHETHER A TEXT FRAME FROM A DEVICE IS THAT STATE, and what it says - `null` for every frame that is not one.
 *
 * NOT A FIELD READER, for `decodePeerControl`'s reason read the other way round: a decoder that parsed JSON and
 * looked at `frame.peer` would accept `{"peer":"state","title":"the transcript"}`, and the guarantee would be
 * about a caller's discipline rather than about the format. What it does instead is COMPARE THE BYTES - a
 * parsed frame is re-encoded and must equal what arrived - so the only accepted spellings are the ones this
 * file writes.
 */
export function decodeStateFrame(text: string): StateFrame | null {
  if (text.length > MAX_STATE_FRAME) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const frame = asStateFrame(parsed);
  return frame !== null && encodeStateFrame(frame) === text ? frame : null;
}

/**
 * The one place a parsed object becomes a `StateFrame`, or does not: the kind, then the three fixed fields, then the
 * optional banner - each against its own bound. The byte comparison above is what refuses a FIFTH key (at the top
 * level, or inside the banner); this refuses a VALUE that has no business being one, before it reaches a panel's dot
 * or a banner.
 */
function asStateFrame(value: unknown): StateFrame | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const frame = value as Record<string, unknown>;
  if (frame.peer !== STATE_KIND) return null;
  const session = frame.session;
  if (typeof session !== "string" || session === "" || session.length > MAX_SESSION_ID) return null;
  if (!SESSION_ID_CHARS.test(session)) return null;
  const state = frame.state;
  if (typeof state !== "string" || !(SESSION_STATES as readonly string[]).includes(state)) {
    return null;
  }
  // THE ONE NUMBER THE WIRE CARRIES, bounded as a NUMBER: a positive safe integer. A float, a string, a
  // negative or a NaN is not an instant, and a frame that said one is not this frame.
  const since = frame.since;
  if (typeof since !== "number" || !Number.isSafeInteger(since) || since <= 0) return null;
  // THE BANNER IS OPTIONAL, AND WHEN PRESENT IT IS TWO BOUNDED STRINGS. A bare string (the shape this field had
  // before 2026-11-12), a number, a null, an array, an empty title, an empty body, an absent body or one character
  // over either bound is not this frame. It is the ONE place on this wire a person's words can reach, so it is
  // checked rather than trusted - and `""` is refused because ABSENT is how nothing is said. A THIRD KEY INSIDE IT
  // never survives: this function builds the two fields it read, so the byte comparison in `decodeStateFrame` sees
  // the extra one missing and refuses the frame.
  const notify = frame.notify;
  if (notify === undefined) return { session, state: state as SessionState, since };
  if (notify === null || typeof notify !== "object" || Array.isArray(notify)) return null;
  const words = notify as Record<string, unknown>;
  const title = words.title;
  const body = words.body;
  if (typeof title !== "string" || title === "" || title.length > MAX_STATE_NOTIFY_TITLE) {
    return null;
  }
  if (typeof body !== "string" || body === "" || body.length > MAX_STATE_NOTIFY_BODY) return null;
  return { session, state: state as SessionState, since, notify: { title, body } };
}

export type PeerControl = { readonly peer: "join" | "leave"; readonly id: number };

/** The text the relay and a device exchange about one browser. */
export function encodePeerControl(control: PeerControl): string {
  return JSON.stringify({ peer: control.peer, id: control.id });
}

/**
 * A control message, or `null` for text that is not one - the channel also carries the liveness probe and
 * whatever else a relay says, and a message that is not about a browser is somebody else's. A message that
 * IS about a browser but names an impossible one is also `null`: it is not acted on, and nothing is guessed.
 */
export function decodePeerControl(text: string): PeerControl | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.peer !== "join" && o.peer !== "leave") return null;
  const id = o.id;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > MAX_PEER_ID) return null;
  return { peer: o.peer, id };
}
/**
 * ============ TEXT IS CONTROL, AND BINARY IS A TAGGED FRAME (an invariant, 2026-10-29) ============
 *
 * On both of the sockets the relay joins - the device's and the browser's - the transport's own two types mean
 * two different things, and nothing may be either:
 *
 *   TEXT    the relay's own channel. `ping` and `pong` (the liveness every end sends, which the edge's runtime
 *           answers without waking the object), the peer controls about ONE browser (`encodePeerControl`, whose
 *           only two words are the relay's, `join` and `leave`), and the one frame the relay sends a browser to
 *           say that its join was answered (`encodePeerAck`).
 *   BINARY  a payload: a browser's four-byte tag in front of bytes on a device socket (`tagMessage`), and a
 *           browser's own bytes on a browser socket. This file is where the tag lives, and the relay reads the
 *           tag and nothing after it.
 *
 * WHY IT IS AN INVARIANT AND NOT A CONVENTION. It is the whole reason the relay can forward a frame without
 * parsing it. A text frame is a frame the relay is allowed to READ, so the day a payload arrives as text there
 * are only two things the relay can do with it, and both are wrong: parse something it promised never to parse,
 * or forward this channel's own vocabulary to the far end as if the other side had said it. The second is the
 * dangerous one - a page that could write text could write `{"peer":"leave"}` and speak to the machine as the
 * relay - and the code that stopped it was a `return` in the middle of `object.ts` `webSocketMessage`, which is
 * a rule that nothing checks. WHAT CHECKS IT NOW: `apps/loom-relay/object.ts` refuses the frame on both sockets
 * and says one line about it, by code, naming the socket it came from and never a byte of what arrived.
 *
 * WHAT IT COSTS. One log line per refused frame, and nothing else - the relay has already been woken by the
 * message, so the frame is refused with a line rather than in the silence that made the `PEER_TAG_*` refusals
 * unfindable for a week. No rate of its own is added for it: a browser is already bounded by
 * `MAX_PEER_MESSAGES_PER_SECOND`, and a device by the key it had to present to be here at all.
 */
export const TEXT_NOT_CONTROL = "TEXT_NOT_CONTROL";

/**
 * THE ONE TEXT FRAME THAT IS NOT ABOUT A BROWSER, stated here because it is the other half of the invariant:
 * either end may send it and either end answers it (`setWebSocketAutoResponse` on the edge, `keepalive` below on
 * the wire). `apps/loom-relay/object.ts` names the same two bytes as `RELAY_PING` and `RELAY_PONG`; they read
 * these, so there is one spelling.
 */
export const LINK_PING = "ping";
export const LINK_PONG = "pong";

/**
 * THE LIVENESS PAIR, AND IT IS A THIRD AND FOURTH WORD ON PURPOSE (2026-11-06, card t20261106-…
 * "the tunnel did not come back after a deploy").
 *
 * `LINK_PING`/`LINK_PONG` IS THE PRESENCE BEAT and it stays exactly what it was: the machine speaks it while a
 * browser is looking, the RELAY'S OBJECT answers it through `webSocketMessage`, and that answer is what resolves
 * a waiting presence ask (`apps/loom-relay/object.ts` `presence()`). A machine nobody watches sends it never.
 *
 * THE SOCKET'S OWN EXISTENCE IS A DIFFERENT QUESTION with a different cheapest answer: the edge's RUNTIME
 * answers `LINK_ALIVE` with `LINK_ALIVE_ACK` (`setWebSocketAutoResponse`), WITHOUT waking the object and
 * without a billable request. So a machine may ask on a clock even when nobody is looking - which is the only
 * way a tunnel whose far end vanished can be noticed at all, because a socket whose peer is gone raises no
 * error, ever.
 *
 * WHY THE TWO PAIRS CANNOT COLLIDE. A presence `pong` is only useful if it arrives through `webSocketMessage`
 * (it is what `answered` and the askers read), and a runtime answer never does; a liveness ack is only useful if
 * it arrives without waking the object. One word pair cannot be both, so the pair that predates the other keeps
 * its spelling and this one takes two words of its own. Nothing parses: both ends compare whole strings.
 */
export const LINK_ALIVE = "loom-alive";
export const LINK_ALIVE_ACK = "loom-alive-ack";

/**
 * IS THIS TEXT ONE OF THE FRAMES ITS SOCKET MAY SEND? The two halves of the invariant, as one question, because
 * the relay's refusal and its peer-control handling must agree about what a control frame is.
 *
 * A CLIENT'S ANSWER IS `ping` AND THE LIVENESS PROBE, AND NOTHING ELSE (2026-11-10, card t20261110-051705-1fd2).
 * The peer controls are the relay's and the device's; a page that could send one would be speaking as the relay,
 * which is the sentence that used to be a comment - and a page that could send the machine's intent would be
 * speaking as the machine, which is why `notify` is not in this branch and never becomes one.
 *
 * THE ONE FRAME A PAGE USED TO SEND IS DELETED, WITH THE ACKNOWLEDGEMENT IT CARRIED. It named one message the relay
 * had just handed a page, and its whole purpose was to let the edge decide that a push would be redundant - one
 * round trip per message per visible page, and a websocket `send` that could never prove the message was rendered
 * anyway. A banner is suppressed today by the relay's OWN OBJECT, which drops the intent while this device's
 * object holds a browser socket (`loom-hq` `apps/loom-relay/object.ts` `machineSaidState`, card
 * t20261110-160449-671c) - and the account's worker still answers for a focused, visible tab of ITS origin when
 * one exists, which is now the whole of its job. Nothing at THIS edge has an opinion about what is on screen.
 *
 * A DEVICE MAY SEND EITHER OF THE TWO WORDS, and the relay acts on neither: `join` and `leave` are well-formed
 * control frames that mean nothing from a device, so they are dropped as meaningless rather than refused as
 * unknown - the difference is what a log line is allowed to say about a machine whose only fault is that it
 * echoed something. A third word is not a control frame at all (there are two, and `drop` is deleted).
 *
 * AND IT MAY SEND A SESSION'S STATE (`isStateFrame`), which is the second thing a machine says on this
 * channel - and since 2026-11-04 the only thing it needs to: the panel draws a status dot from that frame, and
 * the relay hands it to the account when the machine put `notify` on it. It is listed here because the
 * refusal is what would otherwise swallow it: a text frame that is not on this list is refused and named, and
 * the machine's own state frame is not a refusal waiting to happen.
 */
export function textIsControl(text: string, from: "device" | "client"): boolean {
  if (text === LINK_PING) return true;
  // THE LIVENESS PROBE, FROM EITHER END (2026-11-06, and BOTH ends since 2026-11-08). It is the runtime's to
  // answer and this edge's to never see; it is on this list so that a runtime that did NOT answer it (a rig, a
  // runtime change, a deploy older than the registration) produces a dropped word rather than a
  // `TEXT_NOT_CONTROL` refusal accusing a healthy peer of sending a payload.
  //
  // AND THE CLIENT HALF IS THE ONE THAT COST A NIGHT. A page asks this word when it has come back to a screen
  // (`client/platform.relay.js` `probeLink`), and every return to the tab used to conclude the link was dead
  // and re-dial: the page had been asking with `ping`, which no browser socket is answered for (measured
  // 2026-11-08: a new browser socket, a join and a leave per visibility flip, on a healthy tunnel). ONE WORD,
  // ANSWERED BY THE RUNTIME, IS THE WHOLE FIX.
  if (text === LINK_ALIVE) return true;
  if (from === "client") return false;
  if (isStateFrame(text)) return true;
  return decodePeerControl(text) !== null;
}

/**
 * ============ THE ONE FRAME THE RELAY SENDS A BROWSER: THE MACHINE ANSWERED YOUR JOIN ============
 *
 * THE FAILURE HALF LANDED FIRST (`apps/loom-relay/object.ts` `JOIN_ANSWER_MS`): a machine that never answers a
 * join costs that browser a `NO_DEVICE_CLOSE` ten seconds later. This is the POSITIVE half of the same fact, and
 * it exists because the page had no way to know it.
 *
 * WHAT THE PAGE COULD NOT TELL. Its only evidence that it was connected was the machine's first frame, which is a
 * PAYLOAD - something the page has to hand to a session that may refuse it. So until the machine spoke, a page
 * whose relay had already introduced it to a live machine and a page whose machine was not there were the same
 * state, and both drew as `connecting...`; and when the frame arrived and the session refused it (a machine that
 * re-paired, a nonce this page had already seen) the page concluded the LINK was bad when what had happened was
 * that the machine had answered and the answer was not one this page could use.
 *
 * THE TAPE STAYS OPAQUE. This frame is the relay's own: it is generated from the relay's bookkeeping (the join it
 * is still waiting for) and it is forwarded to nobody. The relay still reads a tag and not one byte after it, in
 * either direction, and nothing here gives it a reason to look.
 *
 * SHAPE AND NAME: `{"peer":"joined"}` - the same `peer` key, the same JSON text channel and the same vocabu-
 * lary as `PeerControl`, in the PAST tense. The tense is load-bearing rather than decorative: `decodePeerControl`
 * returns null for `joined`, so a `joined` that ever arrived on a DEVICE socket is refused as an unknown control
 * frame instead of being acted on as a `join`. Two directions, two words, and no spelling that means one thing to
 * one reader and another to the other.
 *
 * ORDER IS NOT PART OF IT, and the page is written that way. The ack and the machine's first frame are two
 * messages to the same browser; this relay writes the ack first because that is the order it learns them in, and a
 * page that required that order would be a page that breaks the day the relay states a fact a moment later. So a
 * page takes EITHER as its evidence that the join was answered, takes it ONCE, and does not let the second one
 * fire the same state change again (`relay/peer.ts` `markAnswered`).
 *
 * AND AN OLD RELAY SENDS NOTHING AT ALL, which is why nothing is negotiated for this and no capability was added:
 * a page's existing evidence - the machine's first frame - is already the fallback, and a machine's frame IS the
 * answer (that is what `JOIN_ANSWER_MS` stops waiting for). The two ended must be allowed to meet in either
 * combination, and the only way to keep that true is for the new frame to be an ACCELERATOR of a fact the old
 * path already delivers.
 */
export type PeerAck = { readonly peer: "joined" };

/** The text. One spelling, and this function is it. */
export function encodePeerAck(): string {
  return JSON.stringify({ peer: "joined" });
}

/**
 * BYTE-COMPARED AND NOT FIELD-READ, for `decodeStateFrame`'s reason: a decoder that parsed JSON and looked at
 * `frame.peer` would accept `{"peer":"joined","body":"the transcript"}`, and the guarantee would be about a
 * caller's discipline instead of about the format. `null` for every other text, `ping` and `pong` included.
 */
export function decodePeerAck(text: string): PeerAck | null {
  return text === encodePeerAck() ? { peer: "joined" } : null;
}

/**
 * THE CLOSE THE RELAY SENDS EVERY BROWSER WHEN ITS DEVICE'S CONNECTION WENT AWAY, and what it means is
 * "dial again at once - the relay is fine and the device will be back in a moment".
 *
 * A browser that waited out the ordinary backoff after this would sit on a screen saying "trying again in
 * 3s" for a machine that redialled in a third of a second; and the relay HOLDS a browser that arrives while
 * its device is away (it is not refused), so redialling immediately cannot lose a race with the device's own
 * redial. A private-use code (4000-4999): no standard code says this, and a client should not parse prose to decide
 * whether to count a failure.
 */
export const DEVICE_GONE_CLOSE = {
  code: 4002,
  reason: "the device went away; dial again",
} as const;

/**
 * THE CLOSE THE RELAY SENDS A CLIENT PAGE'S SOCKET WHEN THERE IS NO MACHINE TO PUT IT THROUGH, and it is a
 * DIFFERENT FACT from `DEVICE_GONE_CLOSE` even though both are about an absent device.
 *
 * `DEVICE_GONE_CLOSE` IS A DEVICE THAT WAS THERE AND WENT: the browser is held, the device is back in a
 * moment, and the right thing for it to do is dial again at once. THIS CODE IS A DEVICE THAT IS NOT THERE
 * WHEN THE BROWSER ARRIVES, and the relay's object can see that before it accepts anything
 * (`apps/loom-relay/object.ts` `clientArrives`): that browser is not held, it is TOLD. A client page that
 * dialled again would be a page sitting at `connecting...` over a machine nobody is running - which is
 * Xiaohu's complaint of 2026-10-22, card t20261022-032215-74eb - and the answer to it is not a retry but the
 * account, the one surface that can say which machines are online and which are not.
 *
 * AND IT HAS TO BE A CLOSE RATHER THAN A REFUSAL, which is the whole reason this constant exists. A browser
 * whose WebSocket handshake is refused is told NOTHING it can read: no status, no body, no reason, just a
 * socket that failed - so a relay that refused this would leave the page unable to tell it from a network
 * that dropped. Accepting and then saying this is the one shape a page can act on without a timer of its own.
 *
 * A private-use code (4000-4999) for the same reason `DEVICE_GONE_CLOSE` is one: no standard code says this,
 * and a client must not parse prose to decide what happened.
 */
export const NO_DEVICE_CLOSE = {
  code: 4003,
  reason: "no machine is connected to the relay for this credential",
} as const;

/**
 * THE CLOSE THE RELAY SENDS A BROWSER WHEN THE MACHINE IS CONNECTED AND DID NOT ANSWER ITS JOIN (2026-10-29).
 *
 * `NO_DEVICE_CLOSE` ABOVE SAYS "there is no machine here", AND THAT WAS A LIE FOR THIS STATE. A machine whose
 * transport is alive while its application is stuck - a process stopped, a work loop wedged, a socket the edge
 * accepts frames on and nothing behind it reading them - is a machine that IS there: measured on this relay's own
 * object, its beat had been stamped onto the socket a second before the browser was told there was no machine,
 * and the person reading "no machine is connected" was reading something he could check and find false.
 *
 * THE RELAY CAN TELL THE TWO APART NOW, WHICH IS WHY THIS CODE EXISTS. It asks the machine a question with a
 * deadline on it (`apps/loom-relay` `object.ts` `JOIN_ANSWER_MS`, ten seconds), so "no live socket" and "a live
 * socket that said nothing about this browser" are two separate answers instead of one. This is the second.
 *
 * AND IT IS NOT TERMINAL, WHICH IS THE PART A SENTENCE CANNOT CARRY: the machine is connected, so the next join
 * may be answered, and a page told this must keep asking rather than stop and wait for a person. What it must do
 * differently is the WORDS (there is a machine, and it is not answering) - never the asking.
 *
 * A private-use code (4000-4999) in the band this relay numbers its own answers in, and the next free number
 * after 4002 `DEVICE_GONE_CLOSE`, 4003 `NO_DEVICE_CLOSE` and 4004 `DEVICE_REPLACED_CLOSE`.
 */
export const DEVICE_UNANSWERED_CLOSE = {
  code: 4005,
  reason: "the machine is connected but did not answer",
} as const;

/**
 * THE CLOSE THE RELAY SENDS A DEVICE'S SOCKET WHEN A NEWER CONNECTION HAS TAKEN ITS SLOT.
 *
 * A relay holds ONE slot per device id. That id was the device KEY alone until 2026-11-10, so every loombot in
 * one workdir was the same device and they took each other's place; the older socket got exactly this close,
 * and `relay/dial_out.ts` PARKED on it rather than redialling, because a redial took the slot back and the two
 * evicted each other for ever, a backoff apart. THE PARK IS DELETED (card t20261110-214539-c416, the owner's
 * `767f就不需要了。没有互踢之后就没必要保留这个逻辑了`): an id is the key PLUS the port a server serves on
 * (`relay/admission.ts` `deviceIdOfKey`), so two servers on one machine are two ids and two slots that cannot
 * close each other. What is left of this close is a DUPLICATE of one server taking its own slot, and the
 * answer to that is the answer to every other close: wait the backoff out and dial again. The relay still
 * sends it and a machine still says so in one line - the notification survives; the burial does not.
 *
 * THE CODE ALONE IS THE MESSAGE, AND THE REASON IS FOR PEOPLE. Until 2026-10-29 this close was `1000` carrying
 * the sentence below, and the machine decided to park by COMPARING THE SENTENCE (`relay/dial_out.ts`), so one
 * edited word in a sentence nobody had thought of as an interface was an infinite mutual-eviction loop
 * (measured 2026-10-29: two dials on one key, seven dials each in sixty seconds once the sentence ended in a
 * full stop instead of nothing). `1000` also means "normal closure", which says nothing. 4004 is the next free
 * code in the private-use band this relay numbers its own answers in - 4002 `DEVICE_GONE_CLOSE`, 4003
 * `NO_DEVICE_CLOSE`, and now this one - and a code is data a machine can match without parsing prose.
 *
 * AND IT IS THE ONLY WAY A REPLACED MACHINE IS TOLD (2026-10-30). For one day this close had two spellings and
 * a capability to choose between them, because a relay and a machine cannot be updated at the same instant;
 * with ONE machine, restarted whenever its owner is asked, there is nothing left to be compatible with, so
 * the relay always sends this and every machine that dials knows it.
 */
export const DEVICE_REPLACED_CLOSE = {
  code: 4004,
  reason: "replaced by a newer connection",
} as const;

/**
 * THE CLOSE THE RELAY SENDS THE FOURTH CLIENT SOCKET FOR ONE DEVICE (2026-10-31, card t20261031-233723-823b).
 *
 * IT IS A CLOSE AND NOT A REFUSED HANDSHAKE, for the reason `NO_DEVICE_CLOSE` above is one: a WebSocket handshake
 * that is refused reaches a browser as a socket that failed, with no status, no body and no reason - so a page
 * cannot tell it from a network that dropped, and it cannot word it either. The edge accepted this socket and
 * then says this, which is the one shape a page can read.
 *
 * THE SENTENCE NAMES THE LIMIT AND THE DOOR, and the number in it IS `MAX_CLIENT_SOCKETS_PER_DEVICE` rather than a
 * second spelling of three. What it must not say is anything about the MACHINE: the machine is fine, its own
 * socket may be right there, and three tabs are talking through it while this one is turned away.
 *
 * NOT TERMINAL, WHICH THE PAGE'S WINDOW ALREADY KNOWS HOW TO DO: `client/platform.relay.js` `leavingFor` sends
 * this code to the same window an absent machine uses, so the page asks again on that window's slow cadence and a
 * person who closes a tab on the account page gets this one back without reloading it. The window's own give-up
 * budget still ends the asking, and the press that starts it again is `absentAct`'s.
 *
 * PRIVATE-USE (4000-4999), the band this relay numbers its own answers in: 4002 `DEVICE_GONE_CLOSE`, 4003
 * `NO_DEVICE_CLOSE`, 4004 `DEVICE_REPLACED_CLOSE`, 4005 `DEVICE_UNANSWERED_CLOSE`, now this.
 */
export const TOO_MANY_SOCKETS_CLOSE = {
  code: 4006,
  reason: "this machine already has " + MAX_CLIENT_SOCKETS_PER_DEVICE +
    " client sockets open; close one on your account page",
} as const;

/**
 * THE CLOSE THE RELAY SENDS A TAB THE ACCOUNT PAGE DISCONNECTED (2026-10-31, card t20261031-233723-823b).
 *
 * THE ACT IS `disconnect` AND NOT `revoke`, and this constant is where the difference is a CODE rather than a
 * wording. A revoke is a credential operation with a row behind it; there is no such row, and there never was -
 * what a person is stopping is a socket that is open NOW. The relay stops it the way it already retires a twin
 * under one peer tag (`apps/loom-relay/object.ts` `disconnectSocket` beside `browserArrives`), so the tab sees
 * the same kind of close as one that had been replaced, and can say so.
 *
 * TERMINAL ON PURPOSE, UNLIKE THE REFUSAL ABOVE: somebody pressed DISCONNECT. A page that redialled by itself
 * would undo that press one round trip later, so `relay/peer.ts` stops the reconnect on this code and
 * `client/platform.relay.js` `closeStep` says the relay's own sentence and offers the one press that dials
 * again - the tab is closed because it was asked to be, and opening it again is somebody's decision.
 */
export const DISCONNECTED_CLOSE = {
  code: 4007,
  reason: "your account page disconnected this tab",
} as const;

/**
 * ============ EVERY CLOSE THIS PROTOCOL CAN SEND A BROWSER, AS ONE TABLE ============
 *
 * WHAT IT ANSWERS: "is any sentence here TERMINAL - does it tell a page to stop dialling for good?" That is the
 * one question nobody could ask of this file until 2026-11-03, and the answer used to be yes. `SESSION_ENDED`
 * (`apps/loom-relay/object.ts`) was {1008, "the device ended this session"}, producible from a frame the machine
 * sent - so a capacity fact about ONE tab arrived at the person wearing the sentence of a dead pairing
 * (`relay/dial_out.ts`, card t20261103-162746-54c1). Both the frame and the constant are deleted, and this list
 * is where the next answer of that shape would have to be added, which is what makes it findable:
 * `tests/relay_close_codes_test.ts` reads THIS list, and `tests/client_sentences_test.ts` drives the page's
 * `closeStep` over it.
 *
 * `terminal` IS THE PROPERTY AND NOT A WORD TO GREP FOR: it means DIALING AGAIN WOULD UNDO SOMETHING A PERSON DID,
 * so the page says the sentence and stops asking. Exactly one entry is true of it - `DISCONNECTED_CLOSE`, which
 * is somebody's press on the account page - and NO FAULT, NO LIMIT AND NO MACHINE'S DECISION is ever terminal:
 * every one of those is a state the browser comes back from.
 *
 * TWO CLOSES A BROWSER CAN ALSO SEE ARE NOT HERE, because they are the EDGE's and not this protocol's:
 * `TWIN_REPLACED` (1000, a page's own older socket retired by its own redial) and `TOO_FAST` (1008, a socket
 * that spoke faster than the relay carries) are defined in `apps/loom-relay/object.ts`. Neither is terminal, and
 * 1008 carries no sentence this page quotes any more, which is the other half of what deleting `SESSION_ENDED`
 * bought: the page's own table of codes it may SAY from is the private-use band, and nothing else.
 */
export const CLOSE_CODES: readonly {
  readonly code: number;
  readonly reason: string;
  readonly terminal: boolean;
}[] = [
  { ...DEVICE_GONE_CLOSE, terminal: false },
  { ...NO_DEVICE_CLOSE, terminal: false },
  { ...DEVICE_REPLACED_CLOSE, terminal: false },
  { ...DEVICE_UNANSWERED_CLOSE, terminal: false },
  { ...TOO_MANY_SOCKETS_CLOSE, terminal: false },
  { ...DISCONNECTED_CLOSE, terminal: true },
];

/**
 * How long a connection must STAY up before the backoff forgets the failures before it.
 *
 * Not "a connect resets it", which is the version with a bug: a relay that accepts every connection and
 * drops it a moment later (a restart loop, a proxy that half-opens) would reset the backoff every time and
 * every device in the world would hammer it in lockstep. Two heartbeats is a connection; less is a flap.
 */
export const BACKOFF_STABLE_MS = 60_000;

/** Where a client is between one connection and the next. `stopped` is terminal. */
export type ConnectionState = "idle" | "dialing" | "live" | "waiting" | "stopped";

/**
 * THE STATES A CONNECTION CAN BE ENDED FROM: the two in which there is something to end. `disconnected`
 * and `redialAtOnce` both require one and both said "live and dialing" for themselves - the same pair
 * tested twice and spelled twice, which is a third edit the day a state joins them.
 */
const ENDABLE: readonly ConnectionState[] = ["live", "dialing"];

export interface ReconnectOptions {
  /** The clock, injected: every rule below is tested without sleeping. */
  now?: () => number;
  /** Uniform in [0,1], injected for the same reason. Values outside are clamped, not trusted. */
  random?: () => number;
  baseMs?: number;
  maxMs?: number;
  stableMs?: number;
  heartbeatMs?: number;
  idleTimeoutMs?: number;
  /** How often an idle link asks whether its socket is still there (`ALIVE_MS`), and how long silence may run
   * before it is a corpse (`ALIVE_TIMEOUT_MS`). Separate from the heartbeat on purpose: one is a question for
   * the RELAY (a wake-up), the other for the EDGE'S RUNTIME (free), and one clock cannot be both. */
  aliveMs?: number;
  aliveTimeoutMs?: number;
}

/**
 * THE CLIENT'S OWN STATE MACHINE: it dials, it is live, it is told when the connection went away, and it
 * says how long to wait before dialing again.
 *
 * RECONNECTION IS THE CLIENT'S JOB AND NEVER THE RELAY'S (`loom-hq/docs/relay.md` 4). The relay holds no state on
 * disk and forgets a device the moment its socket closes, so there is nobody else who could retry: if this
 * end does not dial again, nothing does.
 *
 * IT DOES NOTHING WITH TIME. It is handed a clock, it computes a delay, and the caller waits - so the
 * jitter, the cap and the reset are all asserted in microseconds rather than by sleeping, and this file
 * keeps its promise of no timers and no networking.
 *
 * THE CEILING DOUBLES WITH EACH CONSECUTIVE FAILURE: the first retry waits `base/2 .. base`, the second
 * `base .. 2*base`, and so on until the cap. `delayFor(failures)` is the wait that follows `failures`
 * failures in a row, and it is the ONE place the sequence is written down.
 *
 * THE DELAY IS HALF THAT CEILING PLUS UP TO THE OTHER HALF (equal jitter, not full jitter): `random() *
 * cap` would let a relay that just went down be hit by every device at once with the only spread coming
 * from a random number that can come out 0. This shape is never below `base/2` and never above `max`, and
 * both ends of that band are asserted.
 */
export class Reconnect {
  private readonly now: () => number;
  private readonly random: () => number;
  readonly baseMs: number;
  readonly maxMs: number;
  readonly stableMs: number;
  readonly heartbeatMs: number;
  readonly idleTimeoutMs: number;
  readonly aliveMs: number;
  readonly aliveTimeoutMs: number;
  private stateName: ConnectionState = "idle";
  private consecutiveFailures = 0;
  private connectedAt = 0;
  private lastInbound = 0;
  private lastOutbound = 0;
  private lastProbe = 0;
  private lastDelay = 0;
  /** When the CURRENT state began (guarded milliseconds). What a panel prints as "since". */
  private beganAt = 0;

  constructor(opts: ReconnectOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.baseMs = opts.baseMs ?? BACKOFF_BASE_MS;
    this.maxMs = opts.maxMs ?? BACKOFF_MAX_MS;
    this.stableMs = opts.stableMs ?? BACKOFF_STABLE_MS;
    this.heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
    this.aliveMs = opts.aliveMs ?? ALIVE_MS;
    this.aliveTimeoutMs = opts.aliveTimeoutMs ?? ALIVE_TIMEOUT_MS;
  }

  get state(): ConnectionState {
    return this.stateName;
  }

  /** How many times in a row this has failed. Zero after a connection that stayed up. */
  get failures(): number {
    return this.consecutiveFailures;
  }

  /** The delay `disconnected()` decided on. What the caller is waiting out, if it is waiting. */
  get delayMs(): number {
    return this.lastDelay;
  }

  /**
   * WHEN THE CURRENT STATE BEGAN, in the same guarded milliseconds as everything else here.
   *
   * It exists for ONE reader: a panel that has to say "reconnecting since 12:04" rather than "reconnecting", so
   * that a person can tell a link that is trying from one that is stuck. It is set on every transition and
   * nothing reads it to decide anything - the state machine's behaviour is not this number's business.
   */
  get since(): number {
    return this.beganAt;
  }

  /** Start a dial. The caller then actually dials; this machine never touches a socket. */
  dial(): void {
    if (this.stateName !== "idle" && this.stateName !== "waiting") {
      throw this.refuse("dial", ["idle", "waiting"]);
    }
    this.stateName = "dialing";
    this.beganAt = this.now();
    this.lastOutbound = this.beganAt;
  }

  /** The dial worked. */
  connected(): void {
    if (this.stateName !== "dialing") throw this.refuse("connected", ["dialing"]);
    this.stateName = "live";
    this.connectedAt = this.now();
    this.beganAt = this.connectedAt;
    this.lastInbound = this.connectedAt;
    this.lastOutbound = this.connectedAt;
    // A NEW SOCKET IS NOT OWED A PROBE THE MOMENT IT OPENS: the first one is due after `aliveMs` of quiet.
    this.lastProbe = this.connectedAt;
  }

  /**
   * The connection is gone - a close, an error, or `keepalive()` having said dead. The caller waits for
   * `delayMs` and calls `dial()` again, or calls `stop()` instead.
   */
  disconnected(): { failures: number; delayMs: number } {
    if (!ENDABLE.includes(this.stateName)) {
      throw this.refuse("disconnected", [...ENDABLE]);
    }
    const stayed = this.stateName === "live" && this.now() - this.connectedAt >= this.stableMs;
    this.consecutiveFailures = stayed ? 0 : this.consecutiveFailures + 1;
    this.stateName = "waiting";
    this.beganAt = this.now();
    this.lastDelay = this.delayFor(this.consecutiveFailures);
    return { failures: this.consecutiveFailures, delayMs: this.lastDelay };
  }

  /**
   * The relay ended this connection on purpose and said to dial again (`DEVICE_GONE_CLOSE`). Not a failure,
   * so nothing is added to the count - a connection that stayed up long enough still forgets what was
   * there, as in `disconnected()` - and the wait is the first rung of the ladder: jittered and never zero, so
   * an end that is told this in a loop cannot spin.
   */
  redialAtOnce(): { failures: number; delayMs: number } {
    if (!ENDABLE.includes(this.stateName)) {
      throw this.refuse("redialAtOnce", [...ENDABLE]);
    }
    const stayed = this.stateName === "live" && this.now() - this.connectedAt >= this.stableMs;
    if (stayed) this.consecutiveFailures = 0;
    this.stateName = "waiting";
    this.beganAt = this.now();
    this.lastDelay = this.delayFor(1);
    return { failures: this.consecutiveFailures, delayMs: this.lastDelay };
  }

  /** Stop for good: a person turned the relay off, or this end gave up. Nothing dials after this. */
  stop(): void {
    this.stateName = "stopped";
    this.beganAt = this.now();
  }

  /** Something went out. Any frame counts, so an application that is talking does not also ping. */
  sent(): void {
    this.lastOutbound = this.now();
  }

  /** Something came in - a frame, or a pong. This is what keeps the link from being declared dead. */
  received(): void {
    this.lastInbound = this.now();
  }

  /**
   * What the caller should do about the link right now: `ping` it, declare it `dead`, or nothing.
   *
   * THE ONE CALLER IS THE PEER END (`relay/peer.ts` `tick`). Until 2026-11-12 the MACHINE called it too, on a
   * 30-second presence beat; that beat is deleted (the owner's `删` - `relay/dial_out.ts` `tick` records the
   * numbers behind it and the hole it leaves), so this method and `idleTimeoutMs` now serve the end that
   * attaches to a device, not the machine that serves one.
   *
   * A QUESTION, not a command: it changes nothing, so a caller that is told to ping and then fails to send
   * one is told again rather than losing its heartbeat. The caller marks `sent()` when it has sent, and the
   * answer to a link that has gone quiet is `dead` - a socket whose peer vanished raises no error, ever.
   */
  keepalive(): "ping" | "dead" | null {
    if (this.stateName !== "live") return null;
    const at = this.now();
    if (at - this.lastInbound >= this.idleTimeoutMs) return "dead";
    if (at - this.lastOutbound >= this.heartbeatMs) return "ping";
    return null;
  }

  /** A probe went out. Its own clock, so the presence beat's outbound stamp is not moved by it. */
  probed(): void {
    this.lastProbe = this.now();
  }

  /**
   * WHAT TO DO ABOUT THIS SOCKET'S OWN EXISTENCE RIGHT NOW, whoever is looking: `probe`, `silent` or nothing.
   *
   * THE QUESTION `keepalive()` CANNOT ASK. A presence beat is a question asked while somebody is looking, and
   * since 2026-11-12 the MACHINE asks none at all: its 30-second beat is deleted (`relay/dial_out.ts` `tick`
   * records why, and the hole it leaves), which leaves this probe as the only clock an idle tunnel has. That is
   * the hole it fills: a socket whose peer vanished raises no error, ever, so nothing concluded anything.
   * Measured 2026-11-06 on a loombot with a frozen peer: 160 s, not one frame sent, no redial, both sockets still
   * ESTABLISHED.
   *
   * `probe` IS DUE when nothing has come in for `aliveMs` and no probe went out inside that same window, and the
   * caller answers it with the word the edge's RUNTIME answers for free.
   *
   * `silent` IS THE CONCLUSION: nothing at all has arrived for `aliveTimeoutMs`, so the socket is a corpse and
   * the caller must take it down and dial again. ANY inbound frame counts - a session's own traffic, a presence
   * pong, an ack - so a link that is carrying something is never probed and never declared dead, and the rule
   * stays one rule (liveness is concluded from traffic, `relay/clock.ts` says why the clock is guarded).
   */
  liveness(): "probe" | "silent" | null {
    if (this.stateName !== "live") return null;
    const at = this.now();
    if (at - this.lastInbound >= this.aliveTimeoutMs) return "silent";
    if (at - this.lastInbound >= this.aliveMs && at - this.lastProbe >= this.aliveMs) {
      return "probe";
    }
    return null;
  }

  /** The next delay: half the ceiling at least, the ceiling at most, and never a spin at zero. */
  delayFor(failures: number): number {
    const ceiling = Math.min(this.maxMs, this.baseMs * Math.pow(2, Math.max(0, failures - 1)));
    const spread = Math.min(1, Math.max(0, this.random()));
    return Math.round(ceiling / 2 + (ceiling / 2) * spread);
  }

  private refuse(what: string, from: ConnectionState[]): RelayProtocolError {
    return new RelayProtocolError(
      "RECONNECT_STATE",
      "cannot " + what + " from " + this.stateName + "; that is only legal from " +
        from.join(" or "),
      { detail: { state: this.stateName } },
    );
  }
}
