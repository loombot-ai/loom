// WHAT A STREAM IS FOR, on loombot's side: one HTTP exchange, served by loombot's own door.
//
// THE AUTHORISATION RULES DO NOT CHANGE, and that is the shape of this file rather than a promise about
// it. A relayed request is not answered by a second implementation of the routes; it is handed to the SAME
// server, over loopback, exactly as a request from a phone on a tunnel is. So the cookie guard, the device
// check, the pairing door and every route behave identically, and the only new thing is how the bytes got
// here. `loom-hq/docs/remote-access.md` 7.10 calls the relay "another door with a proxy marker on it"; the marker
// in this slice is the relay's own host, which loombot declares to itself from its configured `relay.url`
// (`serve.ts`) - because `auth.ts` already accepts a DECLARED name in an Origin.
//
// A REQUEST IS BUFFERED AND A RESPONSE IS NOT. The peer closes its half when its body ends, so the request
// is complete at a known moment and one bounded buffer is honest; the response streams, because a streamed
// answer is the shape this whole design exists for and buffering it would turn it back into a wait.
//
// AN UPGRADE IS A THIRD SHAPE, AND `fetch` CANNOT CARRY ONE. There is no `RequestInit` field for "hand me
// the socket", so an upgrade request is dialled over a RAW TCP connection to the same loopback port, its
// handshake is forwarded byte for byte, and from the 101 on the two ends are a byte pipe in BOTH
// directions. Nothing new is needed on the wire: `protocol.ts` already gave a stream a byte pipe with a
// half-close per direction - the question was only whether the door would treat an upgraded connection as a
// stream that never ends and PUMP it. What it must not do is apply the request/response rules to that
// stream: an upgrade has no body, so there is no half-close to wait for before dialling, and a close on it
// is a half-close toward loombot rather than the end of an answer. This is the half of the product that has
// to work on a phone.
import {
  decodeRequestHead,
  encodeResponseHead,
  isUpgrade,
  type RequestHead,
  type ResponseHead,
} from "./http.ts";
import type { SessionHandler, StreamSender } from "./stream.ts";

const EMPTY = new Uint8Array(0);
const ENC = new TextEncoder();
const DEC = new TextDecoder();

/** Above this, a request body is refused rather than held: a relay carries one chunk at a time by design. */
export const MAX_REQUEST_BYTES = 8 << 20;

/**
 * HOW MUCH A TUNNEL MAY HOLD TOWARD LOOMBOT WHILE LOOMBOT IS NOT READING.
 *
 * `DoorTunnel.write` is called from the stream's synchronous frame handler, so a peer that floods while the
 * loopback server is slow grows a queue with nothing to stop it. Past this the tunnel refuses, and the
 * caller RESETS the stream rather than holding the bytes - a bounded refusal is the only honest answer to a
 * reader that is not reading. The other direction has no queue at all (see `pump`).
 */
export const MAX_TUNNEL_QUEUE_BYTES = 4 << 20;

/** A refusal's body is read whole and small; anything longer is a server that is not refusing. */
const MAX_ANSWER_BYTES = 1 << 20;

/** A response head that does not end by here is not a head. */
const MAX_ANSWER_HEAD_BYTES = 64 << 10;

export interface DoorRequest {
  readonly head: RequestHead;
  readonly body: Uint8Array;
  /**
   * Aborted when nobody is waiting for the answer any more: the peer reset the stream, or its whole session
   * ended. Without it a request loombot is still answering (a streamed reply that is idle between chunks)
   * would hold its loopback connection open for as long as loombot cared to keep it.
   */
  readonly signal?: AbortSignal;
}

/**
 * THE TWO DIRECTIONS OF AN UPGRADED CONNECTION, as the door's caller uses it.
 *
 * `write` returns FALSE rather than throwing when the tunnel has given up - the peer has outrun the
 * loopback server past `MAX_TUNNEL_QUEUE_BYTES`, or the socket failed - because the caller's move is to
 * reset the stream, and a boolean is a decision rather than an exception to interpret.
 */
export interface DoorTunnel {
  /** Bytes from loombot's own server, until it ends. Never queues: one chunk is in flight at a time. */
  readonly incoming: AsyncIterable<Uint8Array>;
  /** One chunk toward loombot's own server. `false` means the tunnel is dead and the stream must be reset. */
  write(bytes: Uint8Array): boolean;
  /** This half is done: no more bytes from the peer, and loombot may still be answering. */
  end(): void;
  /** Give the whole connection up, both directions, at once. */
  reset(): void;
}

export interface DoorResponse {
  readonly head: ResponseHead;
  readonly body: AsyncIterable<Uint8Array> | Uint8Array;
  /**
   * Present when the request was UPGRADED and loombot's own server answered 101. `body` is then empty and
   * the two directions are the tunnel's.
   */
  readonly tunnel?: DoorTunnel;
}

/** What loombot's own door looks like from here: a request in, a streaming answer out. */
export type Door = (request: DoorRequest) => Promise<DoorResponse>;

/** The loopback socket an upgrade becomes. `Deno.Conn` satisfies it; a test hands its own. */
export interface UpgradeConn {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  /** Half-close: this side has no more to send, and the server may still answer. */
  closeWrite(): void | Promise<void>;
  /** Give the socket up, both directions, at once. */
  close(): void;
}

export interface StreamDoorOptions {
  door: Door;
  maxRequestBytes?: number;
  /** The tunnel's own bound; `MAX_TUNNEL_QUEUE_BYTES` otherwise. */
  maxTunnelBytes?: number;
  log?: (line: string) => void;
}

interface Pending {
  readonly sender: StreamSender;
  head: RequestHead | null;
  readonly chunks: Uint8Array[];
  size: number;
  cancelled: boolean;
  /** Aborted with `cancelled`, so the door's own work stops and not just this end's interest in it. */
  readonly abort: AbortController;
  /**
   * CLOSES THE RESPONSE BODY THIS END IS STILL READING: `relayBody` sets it and `cancel` calls it.
   *
   * THE SIGNAL ABOVE IS NOT ENOUGH ON ITS OWN (measured 2026-11-11, below in `relayBody`): an abort does not
   * always interrupt a read that is already pending on the body, and nothing else would ever close that body.
   */
  stop?: () => void;
  /** The head asked for an upgrade: no body follows and no close will come, so the door is dialled AT it. */
  upgrading: boolean;
  /** Set once the loopback server answered 101. `null` until then. */
  tunnel: DoorTunnel | null;
  /** The peer's half ended before the 101: remember it so the tunnel gets its FIN the moment it exists. */
  peerClosed: boolean;
  /** Bytes the peer sent between the head and the 101, held until the tunnel can take them. */
  readonly early: Uint8Array[];
  earlySize: number;
}

function join(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

async function* once(bytes: Uint8Array): AsyncIterable<Uint8Array> {
  if (bytes.length > 0) yield bytes;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function closeQuietly(conn: UpgradeConn): void {
  try {
    conn.close();
  } catch {
    // Already gone: a socket that has been reset twice is the same socket.
  }
}

/**
 * THE HANDLER A RELAY LINK GIVES TO `RelayStreams`. It buffers each request until the peer closes its
 * half, hands it to the door, and writes the answer back as frames - the head first, then the body, then
 * this end's close. Every failure ends the STREAM (a reset), never the link: one bad request is not a
 * reason to drop a phone that is holding a working connection.
 *
 * AN UPGRADE IS DIALED AT ITS HEAD, not at a close. The peer will never close its half - a live WebSocket
 * has no "end of request" - so waiting for one would be waiting forever; the head IS the request and the
 * first data frame is where the request ends. From the 101 on, `data` is RAW BYTES toward loombot and the
 * pump is raw bytes back, and a close is a half-close rather than the end of a body.
 */
export class StreamDoor implements SessionHandler {
  private readonly door: Door;
  private readonly maxRequestBytes: number;
  private readonly maxTunnelBytes: number;
  private readonly log: (line: string) => void;
  private readonly pending = new Map<number, Pending>();
  private readonly inFlight = new Set<Promise<void>>();

  constructor(opts: StreamDoorOptions) {
    this.door = opts.door;
    this.maxRequestBytes = opts.maxRequestBytes ?? MAX_REQUEST_BYTES;
    this.maxTunnelBytes = opts.maxTunnelBytes ?? MAX_TUNNEL_QUEUE_BYTES;
    this.log = opts.log ?? (() => {});
  }

  opened(streamId: number, sender: StreamSender): void {
    this.pending.set(streamId, {
      sender,
      head: null,
      chunks: [],
      size: 0,
      cancelled: false,
      abort: new AbortController(),
      upgrading: false,
      tunnel: null,
      peerClosed: false,
      early: [],
      earlySize: 0,
    });
  }

  data(streamId: number, bytes: Uint8Array): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    if (entry.tunnel !== null) {
      if (!entry.tunnel.write(bytes)) {
        this.refuse(streamId, entry, "the loopback side is not reading and the tunnel is full");
      }
      return;
    }
    if (entry.head === null) {
      try {
        entry.head = decodeRequestHead(bytes);
      } catch (err) {
        this.refuse(streamId, entry, "request head: " + messageOf(err));
        return;
      }
      // THE HEAD IS THE WHOLE REQUEST for an upgrade: dial now rather than wait for a half-close that a
      // live socket never sends.
      if (isUpgrade(entry.head.headers)) {
        entry.upgrading = true;
        this.track(this.serveUpgrade(streamId, entry));
      }
      return;
    }
    if (entry.upgrading) {
      // Bytes that raced the handshake, held - not dropped - under the tunnel's own bound.
      if (entry.earlySize + bytes.length > this.maxTunnelBytes) {
        this.refuse(
          streamId,
          entry,
          "the peer is sending before the upgrade and the buffer is full",
        );
        return;
      }
      entry.early.push(bytes.slice());
      entry.earlySize += bytes.length;
      return;
    }
    if (entry.size + bytes.length > this.maxRequestBytes) {
      this.refuse(
        streamId,
        entry,
        "request body over " + this.maxRequestBytes +
          " bytes; a relay carries chunks, not whole files",
      );
      return;
    }
    entry.chunks.push(bytes.slice());
    entry.size += bytes.length;
  }

  closed(streamId: number): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    if (entry.upgrading) {
      // A CLOSE ON AN UPGRADED STREAM IS A HALF-CLOSE, never "the body ended": there is no body to serve
      // again, and the peer may still be reading what loombot sends back.
      entry.peerClosed = true;
      if (entry.tunnel !== null) entry.tunnel.end();
      return;
    }
    if (entry.head === null) {
      this.refuse(streamId, entry, "the peer closed without a request head");
      return;
    }
    this.track(this.serve(streamId, entry));
  }

  /**
   * WAIT UNTIL NOTHING IS BEING SERVED. A server never asks; a test does, because a relayed answer is
   * written from a promise and there is otherwise no moment to assert on it that is not a sleep.
   *
   * A LIVE TUNNEL IS NOT "BEING SERVED" - it is a socket, and waiting for it would be waiting for a
   * WebSocket to close. The handshake IS awaited; the pump is not.
   */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.all([...this.inFlight]);
  }

  reset(streamId: number): void {
    const entry = this.pending.get(streamId);
    if (entry === undefined) return;
    this.cancel(streamId, entry);
  }

  /**
   * EVERYTHING THIS HANDLER IS SERVING ENDS, because the session it served is over. One StreamDoor belongs
   * to one browser's session (stream ids start again in every session, so two sessions cannot share one),
   * which makes this the cancel for that browser alone: a request in flight stops being awaited and its
   * loopback call is aborted, a tunnel is reset, and nothing is written back for any of them - the session
   * they would be written to no longer exists. It sends nothing, which is the difference from `refuse`.
   */
  cancelAll(): void {
    for (const [streamId, entry] of [...this.pending]) this.cancel(streamId, entry);
  }

  private cancel(streamId: number, entry: Pending): void {
    entry.cancelled = true;
    entry.abort.abort();
    // AND THE BODY ITSELF: the abort above is not reliably what closes it, and a body left open is a
    // loopback request still being served with nobody to answer it (`relayBody` has the measurement).
    entry.stop?.();
    this.pending.delete(streamId);
    entry.tunnel?.reset();
  }

  /**
   * THE DIAL AND THE HANDSHAKE. If loombot declines the upgrade, the answer is a NORMAL response - head,
   * body, this end's close - and not a stream left live against a socket that never switched protocols.
   */
  private async serveUpgrade(streamId: number, entry: Pending): Promise<void> {
    const head = entry.head;
    if (head === null) return;
    try {
      const answer = await this.door({ head, body: EMPTY });
      if (entry.cancelled) {
        // THE PEER GAVE UP WHILE THE DIAL WAS IN FLIGHT: the socket `reset` could not reach is this one,
        // so it is given up here rather than left open with nothing that will ever read it.
        answer.tunnel?.reset();
        return;
      }
      entry.sender.write(encodeResponseHead(answer.head));
      if (answer.tunnel === undefined) {
        const body = answer.body instanceof Uint8Array ? once(answer.body) : answer.body;
        await this.relayBody(streamId, entry, body);
        return;
      }
      entry.tunnel = answer.tunnel;
      for (const chunk of entry.early) {
        if (entry.cancelled) return;
        if (chunk.length > 0 && !answer.tunnel.write(chunk)) {
          this.refuse(streamId, entry, "the loopback side is not reading and the tunnel is full");
          return;
        }
      }
      entry.early.length = 0;
      entry.earlySize = 0;
      if (entry.peerClosed) answer.tunnel.end();
      this.pump(streamId, entry, answer.tunnel);
    } catch (err) {
      if (!entry.cancelled) this.refuse(streamId, entry, "the door failed: " + messageOf(err));
    }
  }

  /**
   * LOOMBOT TO THE PEER, once the upgrade is live.
   *
   * ONE CHUNK IS READ AT A TIME AND THE READ IS AWAITED, so this direction holds NO queue of its own: the
   * socket's own window is the backpressure, and a peer that reads slowly cannot make this process buffer
   * what loombot has already sent. When the socket ends - loombot closed it, or the far side of the WebSocket
   * did - this end's half closes with it, promptly, instead of leaving a live stream pointed at a socket
   * that is gone.
   */
  private pump(streamId: number, entry: Pending, tunnel: DoorTunnel): void {
    const run = async (): Promise<void> => {
      try {
        for await (const chunk of tunnel.incoming) {
          if (entry.cancelled) return;
          if (chunk.length > 0) entry.sender.write(chunk);
        }
      } catch (err) {
        if (!entry.cancelled) this.refuse(streamId, entry, "the tunnel broke: " + messageOf(err));
        return;
      }
      if (entry.cancelled) return;
      entry.sender.end();
      this.pending.delete(streamId);
    };
    // NOT tracked by `idle`: a tunnel is a socket, and awaiting it would await the WebSocket closing.
    run().catch((err) => this.log("refused a tunnel task: " + messageOf(err)));
  }

  private async serve(streamId: number, entry: Pending): Promise<void> {
    const head = entry.head;
    if (head === null) return;
    try {
      const answer = await this.door({
        head,
        body: join(entry.chunks, entry.size),
        signal: entry.abort.signal,
      });
      if (entry.cancelled) return;
      entry.sender.write(encodeResponseHead(answer.head));
      const body = answer.body instanceof Uint8Array ? once(answer.body) : answer.body;
      await this.relayBody(streamId, entry, body);
    } catch (err) {
      if (!entry.cancelled) this.refuse(streamId, entry, "the door failed: " + messageOf(err));
    }
  }

  /**
   * ONE RESPONSE BODY, WRITTEN BACK TO THE PEER CHUNK BY CHUNK - AND **CLOSED** WHEN THE PEER LEAVES.
   *
   * MEASURED 2026-11-11 (this Mac, Deno 2.9.7, a real loopback HTTP/1.1 server, 300 rounds): `entry.abort`
   * does NOT always interrupt a read that is already pending on the body. In 8 rounds of 60 the AbortSignal
   * fired 1 ms after the leave and the pending read never settled - no chunk, no error - so this loop stayed
   * awaiting for ever: `lsof` showed the loopback connection still ESTABLISHED ten seconds later, and the
   * request went on being served with nobody to answer it. A run that leaves a browser mid-request therefore
   * leaks that request permanently, which is what the test at `tests/loombot_relay_test.ts` was seeing when it
   * said "the request was not aborted" - it was not LATE, it never arrived.
   *
   * So three things here, and each has a job. `stop` is what `cancel` calls to close the body, and it is a
   * READER's `cancel` rather than the iterator's `return` - the one thing `for await` cannot do at all, and the
   * iterator cannot do either: its `return()` never settled while a read was pending, so it closed nothing.
   * `gone` turns the signal into a rejection this loop can be WOKEN by, so a read the abort did not interrupt
   * cannot hold the door open. And `read.catch` is because a read the race abandoned may still reject later,
   * and an unhandled rejection ends the process rather than a loop.
   */
  private async relayBody(
    streamId: number,
    entry: Pending,
    body: AsyncIterable<Uint8Array>,
  ): Promise<void> {
    // A READABLE STREAM IS READ THROUGH A READER, AND THAT IS NOT A STYLE CHOICE: the stream's own async
    // iterator - what `for await` uses - CANNOT cancel a stream that has a read pending. `iterator.return()`
    // hung for the whole 300 ms it was given, never reached the source's `cancel`, and left the read
    // unsettled; `reader.cancel()` closed the stream and settled that read on the same turn (both measured
    // 2026-11-11). So the stream case gets a reader, and an arbitrary AsyncIterable keeps its iterator.
    const stream = body instanceof ReadableStream ? body as ReadableStream<Uint8Array> : null;
    const reader = stream === null ? null : stream.getReader();
    const iterator = stream === null ? body[Symbol.asyncIterator]() : null;
    entry.stop = () => {
      if (reader !== null) {
        void reader.cancel().catch(() => {});
        return;
      }
      // An arbitrary AsyncIterable offers only `return`, which may not settle while a read is pending -
      // so it is asked and NOT waited for, because waiting is what the leak was.
      void Promise.resolve(iterator!.return?.()).catch(() => {});
    };
    const gone = new Promise<never>((_, reject) => {
      const onAbort = () => reject(new Error("the peer left"));
      if (entry.abort.signal.aborted) onAbort();
      else entry.abort.signal.addEventListener("abort", onAbort, { once: true });
    });
    gone.catch(() => {});
    try {
      while (true) {
        const read: Promise<IteratorResult<Uint8Array>> = reader === null
          ? iterator!.next()
          : reader.read() as Promise<IteratorResult<Uint8Array>>;
        read.catch(() => {});
        const step = await Promise.race([read, gone]);
        if (step.done) break;
        if (entry.cancelled) return;
        if (step.value.length > 0) entry.sender.write(step.value);
      }
    } finally {
      entry.stop = undefined;
    }
    if (entry.cancelled) return;
    entry.sender.end();
    this.pending.delete(streamId);
  }

  /** ONE SERVING, tracked so `idle()` can wait for it and a failure cannot escape as an unhandled rejection. */
  private track(work: Promise<void>): void {
    const done = work.catch((err) => this.log("refused a door task: " + messageOf(err)));
    this.inFlight.add(done);
    done.finally(() => this.inFlight.delete(done));
  }

  private refuse(streamId: number, entry: Pending, why: string): void {
    this.log("refused stream=" + streamId + " " + why);
    this.cancel(streamId, entry);
    entry.sender.reset();
  }
}

/**
 * WHAT THIS DOOR PUTS ON EVERY REQUEST IT CARRIES, and the one thing that tells loombot's own server which
 * door a request came in by.
 *
 * THE TWO DOORS ARE THE SAME SOCKET. A browser on this machine connects to loombot's port directly; a phone's
 * request arrives down the relay link and this module dials loopback and speaks HTTP to the SAME port, from
 * the SAME peer address, with the same headers. Nothing in the request says which of the two it was - and
 * the relay adds no proxy header, because a relayed request never touches a proxy: it is a client of this
 * server. Yet the relay's edge has ALREADY decided something about it (`loom-hq/apps/loom-relay/index.ts`): its own
 * path is the machine and EVERY other path is a phone's, admitted only with an account-signed client lease
 * for this device.
 *
 * SO THE DOOR STAMPS IT, from a value loombot minted at boot and wrote nowhere (`loombot/serve.ts`): any header
 * of this name that ARRIVED is dropped first, so a peer cannot carry one in, and the guard COMPARES the
 * value (`auth.ts` `viaRelay`, `sameSecret`) instead of reading it. A local process cannot guess it, a
 * phone cannot send it, and a request without it is exactly what every request has always been.
 *
 * IT IS NOT A PROXY HEADER, and `loom-hq/docs/remote-access.md` 7.5's rule is about the other direction: a header a
 * PROXY adds off the wire may only take power away. This one is put on after the relay's edge has decided,
 * by the process that also answers the request.
 */
export interface TunnelStamp {
  readonly name: string;
  readonly value: string;
}

/** The head with any header of the stamp's name REMOVED, and the stamp's own value in its place. */
function stamped(head: RequestHead, stamp: TunnelStamp | undefined): RequestHead {
  if (stamp === undefined || stamp.value === "") return head;
  const name = stamp.name.toLowerCase();
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(head.headers)) {
    if (key.toLowerCase() !== name) headers[key] = value;
  }
  headers[name] = stamp.value;
  return { method: head.method, target: head.target, headers };
}

/**
 * LOOMBOT'S OWN DOOR, AS SEEN FROM A STREAM: the request goes back over loopback into the server that is
 * already running, so the answer is the one this loombot would have given a tunnel.
 *
 * HOP-BY-HOP HEADERS ARE DROPPED IN BOTH DIRECTIONS, for an ordinary request: this end delimits a body
 * with the half-close, not with a length, so a carried `content-length` or `transfer-encoding` would
 * describe a body that is not there any more - and `fetch` refuses some of them outright. What survives is
 * the part a route reads: cookies, the origin, the device signature, the content type.
 *
 * AN UPGRADE IS THE EXCEPTION, and the exception is the point: `connection` and `upgrade` ARE the request,
 * so that path forwards the head VERBATIM over a raw socket rather than through `forwardable`.
 */
export interface LoopbackDoorOptions {
  hostname?: string;
  fetch?: typeof fetch;
  /** How the upgrade path reaches loombot's own port; `Deno.connect` otherwise. A test hands its own. */
  connect?: (hostname: string, port: number) => Promise<UpgradeConn>;
  /** How much a tunnel may hold toward loombot while loombot is not reading. */
  maxTunnelBytes?: number;
  /**
   * The header this door puts on every request it carries, from this process's own boot secret - the
   * whole reason is `TunnelStamp` below. ABSENT, the head is forwarded exactly as it arrived, which is
   * what a test that is not about the guard wants.
   */
  stamp?: TunnelStamp;
}

export function loopbackDoor(port: number, opts: LoopbackDoorOptions = {}): Door {
  const call = opts.fetch ?? fetch;
  const host = opts.hostname ?? "127.0.0.1";
  const connect = opts.connect ??
    ((hostname: string, p: number) => Deno.connect({ hostname, port: p }));
  const maxTunnelBytes = opts.maxTunnelBytes ?? MAX_TUNNEL_QUEUE_BYTES;
  return async ({ head: arrived, body, signal }) => {
    // THE STAMP GOES ON FIRST, so BOTH paths below carry it - the fetch and the raw upgrade socket - and so
    // a header of the same name that arrived on the wire is already gone before anything reads the head.
    const head = stamped(arrived, opts.stamp);
    if (isUpgrade(head.headers)) {
      return await dialUpgrade({ connect, host, port, maxTunnelBytes }, head);
    }
    // REDIRECTS ARE THE BROWSER'S TO FOLLOW. A followed one answers the phone with the page the redirect led to
    // and says nothing about where it is: `/session/<id>/app/viewer` came back as the viewer's HTML at the address
    // without the trailing slash, so every relative URL in it (`app.js`) resolved one directory too high, and a
    // `Set-Cookie` riding on a 303 never left the machine.
    // THIS HOP ASKS FOR NOTHING ENCODED, AND IT IS NOT AN OPTIMISATION (measured, Deno 2.9.7). A 'fetch' sends
    // 'accept-encoding: gzip, br' of its own accord, and it hands back the body ALREADY DECODED while KEEPING
    // the 'content-encoding' header: a 77-byte gzip answer arrived as its 4,800 plain bytes, still labelled
    // 'gzip'. Forwarded, that is a body the phone's browser would try to inflate and fail on - the whole page
    // gone, over a header that was true on some other wire. So loombot is asked for identity: what the tunnel
    // carries is exactly what this end's half-close delimits, which is the same argument that drops the
    // hop-by-hop content-length beside it.
    const init: RequestInit = {
      method: head.method,
      headers: { ...forwardable(head.headers), "accept-encoding": "identity" },
      redirect: "manual",
      signal,
    };
    if (body.length > 0) init.body = body.slice();
    const res = await call("http://" + host + ":" + port + head.target, init);
    return {
      head: { status: res.status, headers: forwardable(Object.fromEntries(res.headers)) },
      body: res.body ?? EMPTY,
    };
  };
}

interface DialUpgradeOptions {
  connect: (hostname: string, port: number) => Promise<UpgradeConn>;
  host: string;
  port: number;
  maxTunnelBytes: number;
}

/**
 * THE UPGRADE, OVER A RAW SOCKET. The request head goes out VERBATIM (it is an upgrade: `connection`,
 * `upgrade` and the `sec-websocket-*` handshake are what it IS), the answer head is read back, and only a
 * 101 becomes a tunnel. Anything else is a refusal and is read as an ordinary response body, because a
 * server that declines the upgrade is answering a request and the stream must end like one.
 */
async function dialUpgrade(o: DialUpgradeOptions, head: RequestHead): Promise<DoorResponse> {
  const conn = await o.connect(o.host, o.port);
  try {
    const writer = conn.writable.getWriter();
    await writer.write(upgradeRequest(head, o.host + ":" + o.port));
    const wire = new WireReader(conn.readable.getReader());
    const answer = await readAnswerHead(wire);
    if (answer.status !== 101) {
      const body = await readAnswerBody(wire, answer.headers);
      closeQuietly(conn);
      // A REFUSAL IS AN ORDINARY RESPONSE, so it gets the ordinary treatment: hop-by-hop headers dropped,
      // the body delimited by this end's half-close rather than by a length that is no longer true.
      return { head: { status: answer.status, headers: forwardable(answer.headers) }, body };
    }
    // THE 101 IS FORWARDED VERBATIM, `connection` and `upgrade` included: they are the switch itself, and
    // `sec-websocket-accept` is the peer's own key answered.
    return { head: answer, body: EMPTY, tunnel: tunnelFor(conn, wire, writer, o.maxTunnelBytes) };
  } catch (err) {
    closeQuietly(conn);
    throw err;
  }
}

/** The request line and EVERY header, in the order the peer sent them, CRLF-framed. */
function upgradeRequest(head: RequestHead, authority: string): Uint8Array {
  const lines = [head.method + " " + head.target + " HTTP/1.1"];
  // THE HOST IS THE SOCKET THE DOOR DIALLED, as it is on the `fetch` path: an HTTP/1.1 request has to have
  // one, and loombot's name check reads it - leaving it out only works while the peer's Origin happens to be a
  // declared name.
  if (!Object.keys(head.headers).some((name) => name.toLowerCase() === "host")) {
    lines.push("host: " + authority);
  }
  for (const name of Object.keys(head.headers)) lines.push(name + ": " + head.headers[name]);
  return ENC.encode(lines.join("\r\n") + "\r\n\r\n");
}

async function readAnswerHead(wire: WireReader): Promise<ResponseHead> {
  const status = await wire.readLine();
  if (status === null) throw new Error("the loopback server closed before it answered");
  let used = status.length + 2;
  const headers: Record<string, string> = {};
  for (;;) {
    const line = await wire.readLine();
    if (line === null) throw new Error("the loopback answer head ended without a blank line");
    used += line.length + 2;
    if (used > MAX_ANSWER_HEAD_BYTES) {
      throw new Error("the loopback answer head is over " + MAX_ANSWER_HEAD_BYTES + " bytes");
    }
    if (line === "") break;
    const at = line.indexOf(":");
    if (at < 0) continue;
    const name = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    headers[name] = headers[name] === undefined ? value : headers[name] + ", " + value;
  }
  const parsed = Number.parseInt(status.split(" ")[1] ?? "", 10);
  if (!Number.isInteger(parsed)) throw new Error("the loopback answer has no status");
  return { status: parsed, headers };
}

async function readAnswerBody(
  wire: WireReader,
  headers: Readonly<Record<string, string>>,
): Promise<Uint8Array> {
  const encoding = (headers["transfer-encoding"] ?? "").toLowerCase();
  if (encoding.split(",").some((token) => token.trim() === "chunked")) {
    return await wire.readChunked(MAX_ANSWER_BYTES);
  }
  const length = Number.parseInt(headers["content-length"] ?? "", 10);
  if (Number.isInteger(length) && length >= 0) {
    return await wire.readExact(Math.min(length, MAX_ANSWER_BYTES));
  }
  return await wire.readToEnd(MAX_ANSWER_BYTES);
}

/**
 * THE SOCKET, AS A BYTE SOURCE THAT KEEPS WHAT IT HAS READ BUT NOT CONSUMED.
 *
 * A WebSocket server may send frames in the same packet as its 101, and those bytes belong to the TUNNEL,
 * not to the head parser: keeping the leftovers here is what makes "the head ends at CRLF CRLF" and "the
 * pipe starts at the next byte" the same read.
 */
class WireReader {
  private buf: Uint8Array = new Uint8Array(0);
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  private async pull(): Promise<boolean> {
    const { value, done } = await this.reader.read();
    if (done) return false;
    if (value !== undefined && value.length > 0) {
      this.buf = join([this.buf, value], this.buf.length + value.length);
    }
    return true;
  }

  /** One line WITHOUT its CRLF, or null at end of socket. */
  async readLine(): Promise<string | null> {
    for (;;) {
      const at = this.buf.indexOf(13);
      if (at >= 0 && this.buf[at + 1] === 10) {
        const line = DEC.decode(this.buf.subarray(0, at));
        this.buf = this.buf.subarray(at + 2);
        return line;
      }
      if (!(await this.pull())) return null;
    }
  }

  async readExact(want: number): Promise<Uint8Array> {
    const out: Uint8Array[] = [];
    let total = 0;
    while (total < want) {
      if (this.buf.length === 0 && !(await this.pull())) break;
      const take = Math.min(want - total, this.buf.length);
      out.push(this.buf.subarray(0, take));
      this.buf = this.buf.subarray(take);
      total += take;
    }
    return join(out, total);
  }

  async readToEnd(cap: number): Promise<Uint8Array> {
    return await this.readExact(cap);
  }

  /** RFC 9112 chunked: hex sizes until a zero chunk. The sizes are framing, and nothing here is logged. */
  async readChunked(cap: number): Promise<Uint8Array> {
    const out: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const line = await this.readLine();
      if (line === null) break;
      const size = Number.parseInt(line.split(";")[0].trim(), 16);
      if (!Number.isInteger(size) || size < 0) break;
      if (size === 0) break;
      const chunk = await this.readExact(Math.min(size, cap - total));
      out.push(chunk);
      total += chunk.length;
      if (chunk.length < size || total >= cap) break;
      await this.readLine();
    }
    return join(out, total);
  }

  /** THE TUNNEL'S SOURCE: whatever the head left behind, then the socket until it ends. */
  async *chunks(): AsyncIterable<Uint8Array> {
    if (this.buf.length > 0) {
      const first = this.buf;
      this.buf = new Uint8Array(0);
      yield first;
    }
    for (;;) {
      const { value, done } = await this.reader.read();
      if (done) return;
      if (value !== undefined && value.length > 0) yield value;
    }
  }
}

/**
 * A LIVE TUNNEL: the two directions, and the ONE queue in this file.
 *
 * TOWARD LOOMBOT is a queue, because `write` is synchronous and the socket is not: chunks are enqueued and a
 * single flush awaits the socket's own writer, which is where the real backpressure lives. The queue is
 * BOUNDED - past `maxTunnelBytes` `write` returns false and the caller resets the stream, so a slow reader
 * cannot make this process hold memory without limit and cannot silently lose a byte either.
 *
 * `end` is `closeWrite`, NOT closing the writable: closing the stream's writer on a `Deno.Conn` closes the
 * whole socket, and a half-close is exactly the thing an upgraded stream needs.
 */
function tunnelFor(
  conn: UpgradeConn,
  wire: WireReader,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  maxTunnelBytes: number,
): DoorTunnel {
  const queue: Uint8Array[] = [];
  let queued = 0;
  let flushing = false;
  let dead = false;

  const flush = async (): Promise<void> => {
    if (flushing) return;
    flushing = true;
    try {
      while (queue.length > 0 && !dead) {
        const chunk = queue.shift();
        if (chunk === undefined) break;
        queued -= chunk.length;
        await writer.write(chunk);
      }
    } catch {
      dead = true;
      queue.length = 0;
      closeQuietly(conn);
    } finally {
      flushing = false;
    }
  };

  return {
    incoming: wire.chunks(),
    write(bytes) {
      if (dead) return false;
      if (bytes.length === 0) return true;
      if (queued + bytes.length > maxTunnelBytes) return false;
      queue.push(bytes);
      queued += bytes.length;
      void flush();
      return true;
    },
    end() {
      if (dead) return;
      // `Deno.Conn.closeWrite` is ASYNC and rejects when loombot already closed the socket - which is what a
      // server does right after answering a WebSocket close - so the rejection is the same "already gone".
      try {
        Promise.resolve(conn.closeWrite()).catch(() => {
          dead = true;
        });
      } catch {
        dead = true;
      }
    },
    reset() {
      dead = true;
      queue.length = 0;
      closeQuietly(conn);
    },
  };
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "upgrade",
  "proxy-connection",
]);

function forwardable(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (!HOP_BY_HOP.has(lower)) out[lower] = value;
  }
  return out;
}
