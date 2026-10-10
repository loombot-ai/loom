// THE SEAM UNDER THE STREAM PROTOCOL, ON EITHER END: frames in, stream bytes out, and back.
//
// It was the DEVICE's half only, until slice four (the phone). The peer is the side that OPENS streams and
// the device is the side that serves them, so what this file needed to become is not a direction but a
// SYMMETRY: `open()` allocates a stream here, `StreamHandler` serves one that arrived, and every frame in
// either case is built by the same `frameFor`.
//
// `protocol.ts` owns the two state machines and the nonce discipline. This file is the SEAM the relay
// slice had to add around them, and the seam is where the security of the whole thing is either kept or
// lost: every frame this end sends is built by `Link.nextFrame`, so the counter it seals under was
// allocated here and can never have come off the wire. That is not a check, it is the absence of an API
// for the other thing - and the test named for it drives a relay that owns the wire and asserts that no
// (key, nonce) pair is ever sealed twice.
//
// A REFUSAL HAS A SCOPE, AND THIS IS WHERE IT IS HONOURED. A stream-scoped refusal (a close for a stream
// that is over, a chunk for one nobody opened) ends THAT stream and is reported to the handler; a
// link-scoped one (a frame that does not decode, a counter that is not the next one) means the connection
// itself cannot be trusted, and `fail` is how the caller is told to take it down. A caller that ignored the
// scope would either keep a broken link or drop a working one.
//
/** A stream this end OWNS: the id it was allocated, and the sender for its own half. */
export interface OpenedStream extends StreamSender {
  readonly id: number;
}

// WHAT IS NOT HERE: the handshake and the sealing. `Seal` is `Session` by shape, and this file never builds
// a nonce, never touches a key and never sees one. It hands a frame to the seal and the sealed bytes to the
// sender, in that order, because the counter is part of what gets sealed and the frame has to exist first.
import {
  decodeFrame,
  encodeFrame,
  type Frame,
  type FrameType,
  Link,
  RelayProtocolError,
  type Role,
  type Stream,
} from "./protocol.ts";

const EMPTY = new Uint8Array(0);

/**
 * THE SEALING THIS FILE USES, which is `Session`'s own two methods and nothing more.
 *
 * It is spelled as its own interface so that the two ends of a test can be a keystream that RECORDS the
 * nonces it is asked for - the AEAD slice one's tests use, and the only way the nonce property is a
 * measurement rather than an argument.
 */
export interface Seal {
  seal(frame: Frame, plaintext?: Uint8Array): Uint8Array;
  open(frame: Frame, sealed: Uint8Array): Uint8Array;
}

/** This end's half of one stream, as whoever serves it uses it. */
export interface StreamSender {
  /** One chunk of this end's half. */
  write(bytes: Uint8Array): void;
  /** This end is done sending; the peer may still be sending. */
  end(): void;
  /** Give the whole stream up: both halves, at once. */
  reset(): void;
}

/**
 * WHAT HAPPENS TO A STREAM, in the four things that can happen to one.
 *
 * `opened` is called once, before any `data`, and it is where the sender comes from. `closed` is the
 * PEER's half ending - a request body that ended - and this end's half is still its own to send, which is
 * the half-close `protocol.ts` exists for and the shape a streaming answer needs.
 */
export interface StreamHandler {
  opened(streamId: number, sender: StreamSender): void;
  data(streamId: number, bytes: Uint8Array): void;
  closed(streamId: number): void;
  reset(streamId: number): void;
}

/**
 * A HANDLER THAT BELONGS TO ONE SESSION, which is what the device builds for each browser that joins.
 *
 * `cancelAll` is the one thing a plain handler has no way to be asked: the session is over (the browser
 * left, or its frames were refused), so everything still being served for it stops and nothing more is
 * written - there is nobody to write it to.
 */
export interface SessionHandler extends StreamHandler {
  cancelAll(): void;
}

export interface RelayStreamsOptions {
  /** This end of the link. `device` is the long-lived side, and it allocates even ids. */
  role?: Role;
  seal: Seal;
  handler: StreamHandler;
  /** One message to the relay. The bytes are a whole frame; nothing wraps them again. */
  send: (message: Uint8Array) => void;
  /**
   * A refusal whose scope is the link - this session's key and counters can no longer be trusted. What the
   * caller ends is the SESSION; when several sessions share one connection, the others are not its to end.
   */
  fail?: (err: RelayProtocolError) => void;
  log?: (line: string) => void;
  /** The link this end is holding, if the caller already made one. A fresh one otherwise. */
  link?: Link;
}

export class RelayStreams {
  private readonly link: Link;
  private readonly seal: Seal;
  private readonly handler: StreamHandler;
  private readonly send: (message: Uint8Array) => void;
  private readonly fail: (err: RelayProtocolError) => void;
  private readonly log: (line: string) => void;

  constructor(opts: RelayStreamsOptions) {
    this.link = opts.link ?? new Link(opts.role ?? "device");
    this.seal = opts.seal;
    this.handler = opts.handler;
    this.send = opts.send;
    this.fail = opts.fail ?? (() => {});
    this.log = opts.log ?? (() => {});
  }

  /** How many frames this end has sent. The next one carries this counter. */
  get sent(): number {
    return this.link.sent;
  }

  /** The counter this end expects next from the peer. Unmoved by a refusal, which is asserted. */
  get expected(): number {
    return this.link.expected;
  }

  /**
   * A STREAM THIS END ALLOCATES, which is the peer's half of the seam: the phone is the side that ASKS.
   *
   * `claim` is handed the stream BEFORE its open frame is emitted, for a caller that must be ready for the
   * answer before the question is on the wire (see where it is called).
   *
   * The frame that opens it, and every frame that follows, is built by `Link.nextFrame` through `frameFor`,
   * so the counter it seals under was allocated here and can no more have come off the wire than the
   * device's can. That is why the peer is allowed to open streams through THIS class rather than through a
   * second copy of the emit path: there is one place that knows how a frame becomes a message.
   */
  open(claim?: (stream: OpenedStream) => void): OpenedStream {
    const stream = this.link.open();
    const sender: OpenedStream = { id: stream.id, ...this.senderFor(stream) };
    // CLAIMED BEFORE THE FRAME GOES OUT, and the ordering is the whole reason the parameter exists: the
    // far end's answer is allowed to arrive by the time this returns. On a real socket it cannot - a
    // message is a macrotask away - but a caller that relied on that would be relying on the transport's
    // scheduling rather than on the protocol, and the synchronous rig that found this was right to.
    claim?.(sender);
    this.emit(stream, "open");
    return sender;
  }

  /**
   * ONE BINARY MESSAGE OFF THE WIRE, in the order the checks belong: the frame, then the stream, then the
   * seal. The stream is judged before the seal because WHICH STREAM a frame is about is a fact about the
   * frame, and an unauthenticated frame that named no stream could not be reported at all.
   */
  frame(message: Uint8Array): void {
    let frame: Frame;
    try {
      frame = decodeFrame(message);
    } catch (err) {
      this.report(err, null);
      return;
    }
    let stream: Stream;
    try {
      stream = this.link.accept(frame);
    } catch (err) {
      this.report(err, frame.streamId);
      return;
    }
    let plain: Uint8Array;
    try {
      plain = this.seal.open(frame, frame.bytes);
    } catch (err) {
      this.report(err, frame.streamId);
      return;
    }
    switch (frame.type) {
      case "open":
        this.handler.opened(frame.streamId, this.senderFor(stream));
        break;
      case "data":
        this.handler.data(frame.streamId, plain);
        break;
      case "close":
        this.handler.closed(frame.streamId);
        break;
      case "reset":
        this.handler.reset(frame.streamId);
        break;
    }
  }

  /** One frame this end sends, sealed under a counter this end allocated. */
  private emit(stream: Stream, type: FrameType): void {
    const frame = this.frameFor(stream, type);
    if (frame === null) return;
    const sealed = this.seal.seal(frame, EMPTY);
    this.send(
      encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed,
      }),
    );
  }

  /**
   * THE FRAME ONE OF THE FOUR KINDS IS, built by the stream that owns it.
   *
   * All four kinds are built here, `open` included: only the peer sends one, but a stream that was asked for
   * an `open` and answered with something else would be dead on arrival with nothing on the wire saying why.
   */
  private frameFor(stream: Stream, type: FrameType): Frame | null {
    switch (type) {
      case "open":
        return stream.open();
      case "data":
        return stream.data();
      case "close":
        return stream.close();
      case "reset":
        return stream.reset();
    }
  }

  /** A sender bound to one stream, which is the only way a handler can write on it. */
  private senderFor(stream: Stream): StreamSender {
    const id = stream.id;
    return {
      write: (bytes) => this.writeChunk(id, bytes),
      end: () => this.endStream(id),
      reset: () => this.resetStream(id),
    };
  }

  private writeChunk(id: number, bytes: Uint8Array): void {
    const stream = this.link.stream(id);
    if (stream === null || stream.send !== "open") return;
    const frame = stream.data();
    const sealed = this.seal.seal(frame, bytes.length === 0 ? EMPTY : bytes.slice());
    this.send(
      encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed,
      }),
    );
  }

  private endStream(id: number): void {
    const stream = this.link.stream(id);
    if (stream === null || stream.send !== "open") return;
    this.emit(stream, "close");
  }

  private resetStream(id: number): void {
    const stream = this.link.stream(id);
    if (stream === null) return;
    const frame = stream.reset();
    if (frame === null) return;
    const sealed = this.seal.seal(frame, EMPTY);
    this.send(
      encodeFrame({
        type: frame.type,
        streamId: frame.streamId,
        counter: frame.counter,
        bytes: sealed,
      }),
    );
  }

  /**
   * A REFUSAL, TURNED INTO WHAT THE CALLER HAS TO DO. Nothing about it is prose: a stream-scoped one tells
   * the handler that stream is gone and leaves the link alone; a link-scoped one is handed to `fail`, which
   * is the caller's instruction to stop using this connection.
   */
  private report(err: unknown, streamId: number | null): void {
    if (!(err instanceof RelayProtocolError)) throw err;
    const id = err.streamId ?? streamId;
    this.log(refusalLine(err, id));
    if (err.scope === "stream" && id !== null) this.handler.reset(id);
    else this.fail(err);
  }
}

/** ONE LINE ABOUT A REFUSAL, and it names the code, the stream and the scope - and never a byte. */
export function refusalLine(err: RelayProtocolError, streamId: number | null): string {
  const where = streamId === null ? "no stream" : "stream=" + streamId;
  return "refused " + err.code + " (" + err.scope + ", " + where + ")";
}
