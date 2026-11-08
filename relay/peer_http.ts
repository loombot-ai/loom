// ONE STREAM IS ONE HTTP EXCHANGE, FROM THE PHONE'S SIDE - the mirror of what `relay/door.ts` does with the
// other end of the same stream.
//
// The grammar is `relay/http.ts`'s and it is SHARED, not re-derived: the first data frame this end writes is
// a REQUEST head (`{v:1,kind:"request",method,target,headers}`), the body follows as ordinary data frames, and
// this end's half-close is where the body ends. The device answers in the same shape: a RESPONSE head, then
// the body, then its own close. So the bytes are the ones the door already knows how to read, and the page
// that comes out the far end is loombot's own door answering.
//
// WHY THE BODY IS CHUNKED AND THE CHUNK IS SMALL. `MAX_PAYLOAD_BYTES` is 1 MiB and `encodeFrame` refuses a
// longer payload rather than splitting it, so SOMEBODY has to split - and this is the only place that knows
// both the frame cap and the fact that it is running on a phone's main thread. ChaCha20-Poly1305 here is
// synchronous JavaScript (`relay/peer_crypto.ts`), so a 1 MiB frame is one uninterrupted run of it in the
// thread that draws the page. CHUNK_BYTES is what bounds that run: measured in
// `tests/relay_peer_http_test.ts`, a chunk costs well under a frame at 60 Hz, and the page never stalls for
// longer than one chunk no matter how big the answer is.
//
// WHAT A DROP MEANS FOR A REQUEST. A stream dies with the link under it, and this file is careful about the
// difference between "the question never got there" and "the answer stopped halfway":
//
//   - no response head yet  -> the exchange FAILS and is RETRYABLE (a GET may simply be asked again);
//   - a head and part of a body -> the exchange FAILS and is NOT retryable, because the caller has already
//     been handed a prefix and replaying it would be inventing bytes the device never sent.
//
// Either way the caller is TOLD, and `lost()` is how the client says the link went away - the alternative,
// leaving a promise pending forever, is how a page ends up spinning with nothing to say.
import { decodeResponseHead, encodeRequestHead, HeadError, type ResponseHead } from "./http.ts";
import { type OpenedStream, type StreamHandler } from "./stream.ts";

/** The largest body frame this end writes. See the header: it bounds one synchronous run of the cipher. */
export const CHUNK_BYTES = 64 << 10;

/** One thing this file can fail with, and whether asking again is a sane thing for a caller to do. */
export class PeerTunnelError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = "PeerTunnelError";
    this.retryable = retryable;
  }
}

/** The link this exchange was on is gone. The request may be asked again on the next one. */
export function linkGone(why: string): PeerTunnelError {
  return new PeerTunnelError(why, true);
}

/** The far end or this end refused the exchange itself: asking again would refuse identically. */
export function tunnelRefused(why: string): PeerTunnelError {
  return new PeerTunnelError(why, false);
}

export interface TunnelRequest {
  method: string;
  /** Origin-form: a path, never an absolute URL. The door's own rule, and it is checked by `http.ts`. */
  target: string;
  headers?: Readonly<Record<string, string>>;
  /** A whole body, or a sequence of chunks for one that streams. Absent for a GET. */
  body?: Uint8Array | AsyncIterable<Uint8Array> | null;
}

export interface TunnelResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  /** The answer as it arrives: a streamed answer is streamed here too, not held whole. */
  readonly body: ReadableStream<Uint8Array>;
}

export interface PeerHttpOptions {
  /** A stream on the live, handshaken link - or null when there is none. */
  open: (claim?: (stream: OpenedStream) => void) => OpenedStream | null;
  /** The link went away with exchanges on it. Reported once, so a page can say what happened. */
  onLost?: (why: string, inFlight: number) => void;
  chunkBytes?: number;
}

interface Pending {
  readonly stream: OpenedStream;
  /** The answer's head, once it has arrived. Before that the exchange is unanswered. */
  head: ResponseHead | null;
  /** The body the caller is reading. */
  readonly body: ReadableStream<Uint8Array>;
  readonly controller: ReadableStreamDefaultController<Uint8Array> | null;
  readonly resolve: (answer: Answer) => void;
  readonly reject: (err: unknown) => void;
  /** The head's arrival, settled by `resolve`/`reject` above. Made before the open frame goes out. */
  readonly answer: Promise<Answer>;
  settled: boolean;
}

/** The answer's first two parts. The body is the caller's to read, so `request` attaches it. */
interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

export class PeerHttp implements StreamHandler {
  private readonly open: (claim?: (stream: OpenedStream) => void) => OpenedStream | null;
  private readonly onLost: (why: string, inFlight: number) => void;
  private readonly chunkBytes: number;
  private readonly pending = new Map<number, Pending>();

  constructor(opts: PeerHttpOptions) {
    this.open = opts.open;
    this.onLost = opts.onLost ?? (() => {});
    this.chunkBytes = opts.chunkBytes ?? CHUNK_BYTES;
  }

  /** How many exchanges are in flight. What a drop is measured against. */
  get inFlight(): number {
    return this.pending.size;
  }

  /**
   * ASK THE DEVICE FOR SOMETHING. Resolves as soon as the RESPONSE HEAD arrives - the body may still be
   * arriving - and rejects with a `PeerTunnelError` whose `retryable` says whether asking again is sane.
   *
   * THE EXCHANGE IS REGISTERED BEFORE THE QUESTION IS ON THE WIRE. `open(claim)` calls back with the stream
   * and the entry goes into the table there, because the device is allowed to answer during the very call
   * that opens the stream: a synchronous far end (and any far end whose socket is a direct call rather than
   * a network) really does. Registering after `open()` returned dropped those frames on the floor - the
   * answer arrived for a stream nobody was listening on, and the request never settled.
   */
  async request(req: TunnelRequest): Promise<TunnelResponse> {
    let entry: Pending | null = null;
    let claimed = false;
    const stream = this.open((claimedStream) => {
      claimed = true;
      // EVERYTHING THE ANSWER NEEDS EXISTS BEFORE THE OPEN FRAME GOES OUT, and the promise is made HERE
      // rather than after `open` returns for the same reason the entry is: the device is allowed to answer
      // inside this call, and a frame that arrives before the promise has a resolver is a frame into a void.
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      const body = new ReadableStream<Uint8Array>({
        start: (c) => {
          controller = c;
        },
      });
      let resolve: (answer: Answer) => void = () => {};
      let reject: (err: unknown) => void = () => {};
      const answer = new Promise<Answer>((ok, no) => {
        resolve = ok;
        reject = no;
      });
      entry = {
        stream: claimedStream,
        head: null,
        body,
        controller,
        resolve,
        reject,
        answer,
        settled: false,
      };
      this.pending.set(claimedStream.id, entry);
    });
    // THE CLAIM IS CHECKED BEFORE THE ENTRY IS, because an opener that forwarded nothing is the more useful
    // complaint: `entry === null` would be reported as "no handshaken link" and send a reader looking at the
    // relay. It is the same check the other way round from the guard below, and both exist for the trap this
    // file was written around - a stream opened with nobody registered to receive its answer is a HANG, and a
    // hang is the one failure a page cannot report.
    if (stream === null) throw linkGone("there is no handshaken link to ask on");
    if (!claimed) {
      stream.reset();
      throw tunnelRefused("the opener did not claim the stream before opening it");
    }
    if (entry === null) throw linkGone("there is no handshaken link to ask on");
    const held: Pending = entry;
    try {
      // THE HEAD IS THE FIRST DATA FRAME, and `http.ts` refuses a head that is not one - a target that is
      // not origin-form, a method that is not a token, a header value that could forge a line.
      stream.write(
        encodeRequestHead({ method: req.method, target: req.target, headers: req.headers ?? {} }),
      );
    } catch (err) {
      this.pending.delete(stream.id);
      stream.reset();
      throw tunnelRefused("that request is not one a stream can carry: " + messageOf(err));
    }
    this.pump(stream, req.body ?? null);
    const head = await held.answer;
    return { status: head.status, headers: head.headers, body: held.body };
  }

  /**
   * THE LINK WENT AWAY: every exchange on it is over, and each one is told in the way that fits where it got
   * to. Called by the client when the socket closed, before the next dial.
   */
  lost(why: string): void {
    const count = this.pending.size;
    for (const [id, entry] of [...this.pending]) {
      this.pending.delete(id);
      const err = entry.head === null ? linkGone(why) : tunnelRefused(
        why + " (the answer had already started; asking again would replay a prefix)",
      );
      this.fail(entry, err);
    }
    if (count > 0) this.onLost(why, count);
  }

  // --- StreamHandler, for the frames the DEVICE sends ------------------------------------------------

  opened(streamId: number, _sender: unknown): void {
    // The device serves streams; it does not open them onto a peer. A stream this end did not allocate is
    // not one of ours, and the pending table is the only thing that decides what a frame is about.
    void streamId;
  }

  data(streamId: number, bytes: Uint8Array): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    if (entry.head === null) {
      try {
        entry.head = decodeResponseHead(bytes);
      } catch (err) {
        // A first frame that is not a response head names a disagreement about the grammar rather than a
        // fact about this exchange, so the stream is not worth keeping - but the LINK is: one unreadable
        // answer is not a reason to drop a phone that is holding a working connection.
        this.pending.delete(streamId);
        this.fail(
          entry,
          tunnelRefused("the answer is not one this end can read: " + messageOf(err)),
        );
        entry.stream.reset();
        return;
      }
      entry.settled = true;
      entry.resolve({ status: entry.head.status, headers: entry.head.headers });
      return;
    }
    // A READER THAT CANCELLED (a redirect's body nobody wants, a navigation away) has closed the controller, and
    // enqueueing into it throws - out of a frame handler, where a throw is read as the LINK misbehaving.
    try {
      entry.controller?.enqueue(bytes);
    } catch {
      // nobody is reading
    }
  }

  closed(streamId: number): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    this.pending.delete(streamId);
    if (!entry.settled) {
      // The device closed its half without ever answering. That is a refusal it did not write down, and
      // asking again is not obviously wrong - so it is retryable.
      this.fail(entry, linkGone("the device closed the stream without answering"));
      return;
    }
    try {
      entry.controller?.close();
    } catch {
      // the reader cancelled first
    }
  }

  reset(streamId: number): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    this.pending.delete(streamId);
    this.fail(
      entry,
      entry.head === null
        ? linkGone("the device reset the stream before answering")
        : tunnelRefused("the device reset the stream mid-answer"),
    );
  }

  // --- the two directions of one exchange -------------------------------------------------------------

  private pump(stream: OpenedStream, body: Uint8Array | AsyncIterable<Uint8Array> | null): void {
    const done = (): void => {
      if (this.pending.has(stream.id)) stream.end();
    };
    if (body === null) {
      done();
      return;
    }
    if (body instanceof Uint8Array) {
      this.write(stream, body);
      done();
      return;
    }
    // A STREAMED BODY: the request head is already on the wire and the chunks follow as they arrive, which
    // is the shape a long POST needs.
    void (async () => {
      try {
        for await (const chunk of body) {
          if (!this.pending.has(stream.id)) return;
          this.write(stream, chunk);
        }
        done();
      } catch (err) {
        if (!this.pending.has(stream.id)) return;
        const entry = this.pending.get(stream.id)!;
        this.pending.delete(stream.id);
        stream.reset();
        this.fail(entry, tunnelRefused("the request body failed: " + messageOf(err)));
      }
    })();
  }

  private write(stream: OpenedStream, bytes: Uint8Array): void {
    for (let at = 0; at < bytes.length; at += this.chunkBytes) {
      stream.write(bytes.subarray(at, Math.min(at + this.chunkBytes, bytes.length)));
    }
    // An empty body still needs ONE frame: a request whose head is the only thing written would be a head
    // with no body and no half-close, and the device waits for the half-close before it answers.
    if (bytes.length === 0) stream.write(new Uint8Array(0));
  }

  private fail(entry: Pending, err: unknown): void {
    entry.settled = true;
    if (entry.head === null) {
      entry.reject(err);
      return;
    }
    // The caller already has the head, so the only place the failure can go is the body it is reading.
    try {
      entry.controller?.error(err);
    } catch {
      // A controller whose stream has been cancelled refuses to be errored. That is the caller's own move
      // and there is nothing left to report.
    }
  }
}

function messageOf(err: unknown): string {
  if (err instanceof HeadError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * THE ANSWER, AS THE BROWSER WANTS IT. This is the "hand the result to the browser" line: the bytes came out
 * of a stream on a WebSocket the page opened itself, and they leave as an ordinary `Response`.
 *
 * A status that cannot carry a body is built with none: the fetch spec refuses `new Response(stream, {status:
 * 204})` with a TypeError, which would turn a perfectly good answer into an exception in the page.
 */
export function toResponse(answer: TunnelResponse): Response {
  const status = answer.status;
  if (status === 204 || status === 205 || status === 304) {
    return new Response(null, { status, headers: answer.headers });
  }
  return new Response(answer.body, { status, headers: answer.headers });
}
