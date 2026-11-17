// A WEBSOCKET CLIENT THAT SPEAKS OVER A TUNNEL STREAM, so the page a phone draws can keep calling
// `new WebSocket("/ws")` and have it come out of loombot's own socket route on the far side of the relay.
//
// THE MECHANISM IS ONE EXCHANGE ON THE TRANSPORT THAT ALREADY EXISTS. A browser WebSocket cannot be pointed at
// a relay stream, so this file is the browser's WebSocket reimplemented on top of `PeerHttp.request`: the
// handshake is an ordinary upgrade request whose BODY is an iterable this file controls, and the answer is a
// 101 whose body carries loombot's raw frames. Every chunk pushed into the request body is raw bytes toward
// loombot; the door (`relay/door.ts`) dials loombot at the head and relays bytes both ways from then on. This
// file therefore owns the part RFC 6455 gives a client - the key and accept, masking, fragmentation, control
// frames, the close handshake - and nothing about the relay itself.
//
// IT IS PLAIN WEB-PLATFORM JAVASCRIPT, because it is bundled into the phone's page: TextEncoder/Decoder,
// `crypto.subtle`, `btoa`, ReadableStream and nothing from Deno or Node. The things that vary - the
// transport, the cookie, the origin, the source of randomness - come in as `TunnelWsDeps`, which is also
// what lets a test run the whole machine without a DOM.
//
// WHAT A FAILURE LOOKS LIKE. A socket that never opened (the exchange was refused, the answer was not a 101,
// the accept was wrong) and a socket whose stream ended without a close frame both fire `error` and then
// `close` with 1006 and `wasClean: false`, the code a browser reports for an abnormal end. A server that
// breaks the framing rules gets a close frame (1002, or 1007 for text that is not UTF-8, or 1009 for a
// message past `MAX_MESSAGE_BYTES`) and the page hears `error` then `close` with that same code, unclean.
//
// DELIBERATELY NOT HERE: extensions (none are offered, so a server that answers with one fails the
// handshake), a close-handshake timeout (the tunnel ending is what reports a peer that went silent, as 1006),
// sending a Blob (it is read asynchronously, which would reorder messages), a minimal-length check on
// received payload lengths, and `bufferedAmount` accounting (a send is handed to the tunnel at once, so 0).
import type { TunnelRequest, TunnelResponse } from "./peer_http.ts";
import { pathBelowDevice } from "./device_url.ts";

/** The largest message this end will assemble. A phone page has no business holding more from one frame. */
export const MAX_MESSAGE_BYTES = 16 << 20;

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const OP_CONTINUATION = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const ENC = new TextEncoder();

export interface TunnelWsDeps {
  /** One HTTP exchange over the tunnel: the upgrade rides it. */
  request(req: TunnelRequest): Promise<TunnelResponse>;
  /** The page's cookies for the tunnel's origin, as a `Cookie` header value; "" when there are none. */
  cookie(): string;
  /** The page's origin, sent as `Origin` the way a browser does. */
  origin: string;
  /** Unpredictable bytes: the handshake key (16) and every frame's mask (4). */
  random(length: number): Uint8Array;
}

export type TunnelWsEventType = "open" | "message" | "close" | "error";

/** An event as a plain object: nothing here depends on the DOM's `Event` class. */
export interface TunnelWsEvent {
  readonly type: TunnelWsEventType;
  readonly target: TunnelWebSocket;
  /** Message events only. */
  readonly data?: string | ArrayBuffer | Blob;
  /** Close events only. */
  readonly code?: number;
  readonly reason?: string;
  readonly wasClean?: boolean;
}

export type TunnelWsListener =
  | ((event: TunnelWsEvent) => void)
  | { handleEvent(event: TunnelWsEvent): void };

/** The browser WebSocket surface a page uses. */
export interface TunnelWebSocket {
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
  readonly readyState: number;
  readonly url: string;
  readonly protocol: string;
  readonly extensions: string;
  readonly bufferedAmount: number;
  binaryType: "blob" | "arraybuffer";
  onopen: ((event: TunnelWsEvent) => void) | null;
  onmessage: ((event: TunnelWsEvent) => void) | null;
  onclose: ((event: TunnelWsEvent) => void) | null;
  onerror: ((event: TunnelWsEvent) => void) | null;
  addEventListener(
    type: TunnelWsEventType,
    listener: TunnelWsListener,
    opts?: { once?: boolean },
  ): void;
  removeEventListener(type: TunnelWsEventType, listener: TunnelWsListener): void;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export interface TunnelWebSocketConstructor {
  new (url: string | URL, protocols?: string | string[]): TunnelWebSocket;
  readonly CONNECTING: 0;
  readonly OPEN: 1;
  readonly CLOSING: 2;
  readonly CLOSED: 3;
}

/** The WebSocket class a page gets, with `deps` closed over: `new Sock("ws://host/ws")` is then one exchange. */
export function tunnelWebSocket(deps: TunnelWsDeps): TunnelWebSocketConstructor {
  return class extends Socket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(deps, url, protocols);
    }
  };
}

// --- the wire ------------------------------------------------------------------------------------------

/** A server broke the framing rules. `code` is what the close frame answering it carries. */
class WireError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "WireError";
    this.code = code;
  }
}

interface WireFrame {
  readonly fin: boolean;
  readonly opcode: number;
  readonly payload: Uint8Array;
}

/**
 * One client frame, FIN set and MASKED: RFC 6455 requires every client frame to carry a mask so that a
 * proxy cannot be tricked into reading page-chosen bytes as another protocol. The length takes the 7-bit,
 * 16-bit or 64-bit form by size.
 */
function encodeFrame(opcode: number, payload: Uint8Array, mask: Uint8Array): Uint8Array {
  const n = payload.length;
  const ext = n < 126 ? 0 : n <= 0xffff ? 2 : 8;
  const out = new Uint8Array(2 + ext + 4 + n);
  const view = new DataView(out.buffer);
  out[0] = 0x80 | opcode;
  out[1] = 0x80 | (ext === 0 ? n : ext === 2 ? 126 : 127);
  if (ext === 2) view.setUint16(2, n);
  if (ext === 8) {
    view.setUint32(2, Math.floor(n / 2 ** 32));
    view.setUint32(6, n >>> 0);
  }
  const at = 2 + ext;
  out.set(mask.subarray(0, 4), at);
  for (let i = 0; i < n; i++) out[at + 4 + i] = payload[i] ^ mask[i & 3];
  return out;
}

/**
 * THE SERVER'S BYTES BECOME FRAMES, however the transport sliced them. A chunk may end anywhere - inside a
 * header, inside a length, inside a payload - so this is a state machine and not a function of one chunk:
 * header bytes accumulate until the header is whole, then the payload fills a buffer allocated once at its
 * declared size (so a one-byte-at-a-time feed costs the same as one big read, not a copy per byte).
 *
 * Everything that makes a frame unacceptable is decided as soon as the bytes that show it have arrived:
 * reserved bits, an unknown opcode, a masked server frame, a control frame that is fragmented or longer than
 * 125 bytes, a length past the cap.
 */
class FrameReader {
  private readonly head = new Uint8Array(10);
  private headHave = 0;
  private headNeed = 2;
  private lengthKnown = false;
  private fin = false;
  private opcode = 0;
  private payload: Uint8Array | null = null;
  private payloadHave = 0;
  private stopped = false;

  /** `onFrame` returns false to stop reading: the socket is over and what follows is not its business. */
  push(chunk: Uint8Array, onFrame: (frame: WireFrame) => boolean): void {
    let at = 0;
    while (at < chunk.length && !this.stopped) {
      if (this.payload !== null) {
        const take = Math.min(this.payload.length - this.payloadHave, chunk.length - at);
        this.payload.set(chunk.subarray(at, at + take), this.payloadHave);
        this.payloadHave += take;
        at += take;
        if (this.payloadHave === this.payload.length) this.emit(onFrame);
        continue;
      }
      const take = Math.min(this.headNeed - this.headHave, chunk.length - at);
      this.head.set(chunk.subarray(at, at + take), this.headHave);
      this.headHave += take;
      at += take;
      if (this.headHave < this.headNeed) continue;
      if (!this.lengthKnown) {
        this.firstTwo();
        if (this.headNeed > this.headHave) continue;
      }
      this.startPayload(onFrame);
    }
  }

  private firstTwo(): void {
    const b0 = this.head[0];
    const b1 = this.head[1];
    if ((b0 & 0x70) !== 0) throw new WireError(1002, "reserved bits are set");
    const opcode = b0 & 0x0f;
    const known = opcode <= OP_BINARY || (opcode >= OP_CLOSE && opcode <= OP_PONG);
    if (!known) throw new WireError(1002, "unknown opcode " + opcode);
    if ((b1 & 0x80) !== 0) throw new WireError(1002, "a server frame is masked");
    this.fin = (b0 & 0x80) !== 0;
    this.opcode = opcode;
    const len = b1 & 0x7f;
    if (opcode >= OP_CLOSE && (!this.fin || len > 125)) {
      throw new WireError(1002, "a control frame is fragmented or too long");
    }
    this.lengthKnown = true;
    this.headNeed = 2 + (len === 126 ? 2 : len === 127 ? 8 : 0);
  }

  private startPayload(onFrame: (frame: WireFrame) => boolean): void {
    const len7 = this.head[1] & 0x7f;
    const view = new DataView(this.head.buffer);
    let length = len7;
    if (len7 === 126) length = view.getUint16(2);
    if (len7 === 127) {
      const high = view.getUint32(2);
      if (high >= 0x80000000) throw new WireError(1002, "the top bit of a 64-bit length is set");
      length = high * 2 ** 32 + view.getUint32(6);
    }
    if (length > MAX_MESSAGE_BYTES) throw new WireError(1009, "a frame is too big");
    this.payload = new Uint8Array(length);
    this.payloadHave = 0;
    if (length === 0) this.emit(onFrame);
  }

  private emit(onFrame: (frame: WireFrame) => boolean): void {
    const frame = { fin: this.fin, opcode: this.opcode, payload: this.payload! };
    this.payload = null;
    this.headHave = 0;
    this.headNeed = 2;
    this.lengthKnown = false;
    if (!onFrame(frame)) this.stopped = true;
  }
}

/**
 * THE REQUEST BODY, AS AN ITERABLE THIS FILE FEEDS. `PeerHttp` reads it with `for await` and writes each chunk
 * to the stream, so `push` is "bytes toward loombot" and `end` is this end's half-close.
 */
class Outbox implements AsyncIterable<Uint8Array> {
  private readonly queue: Uint8Array[] = [];
  private waiting: ((result: IteratorResult<Uint8Array>) => void) | null = null;
  private ended = false;

  push(chunk: Uint8Array): void {
    if (this.ended) return;
    if (this.waiting !== null) {
      const wake = this.waiting;
      this.waiting = null;
      wake({ value: chunk, done: false });
    } else {
      this.queue.push(chunk);
    }
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    if (this.waiting !== null) {
      const wake = this.waiting;
      this.waiting = null;
      wake({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    return {
      next: (): Promise<IteratorResult<Uint8Array>> => {
        const chunk = this.queue.shift();
        if (chunk !== undefined) return Promise.resolve({ value: chunk, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.waiting = resolve;
        });
      },
      return: (): Promise<IteratorResult<Uint8Array>> => {
        this.queue.length = 0;
        this.end();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

// --- the socket ------------------------------------------------------------------------------------------

function domError(message: string, name: string): Error {
  return new DOMException(message, name);
}

/** A close code a server may send: the registered ones that go on a wire, and the private ranges. */
function wireCloseCode(code: number): boolean {
  return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999);
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
}

async function acceptFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", ENC.encode(key + GUID));
  return base64(new Uint8Array(digest));
}

function headerOf(headers: Readonly<Record<string, string>>, name: string): string | undefined {
  for (const key of Object.keys(headers)) if (key.toLowerCase() === name) return headers[key];
  return undefined;
}

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

class Socket implements TunnelWebSocket {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSING = CLOSING;
  static readonly CLOSED = CLOSED;
  readonly CONNECTING = CONNECTING;
  readonly OPEN = OPEN;
  readonly CLOSING = CLOSING;
  readonly CLOSED = CLOSED;

  readonly url: string;
  readonly extensions = "";
  readonly bufferedAmount = 0;
  binaryType: "blob" | "arraybuffer" = "blob";
  onopen: ((event: TunnelWsEvent) => void) | null = null;
  onmessage: ((event: TunnelWsEvent) => void) | null = null;
  onclose: ((event: TunnelWsEvent) => void) | null = null;
  onerror: ((event: TunnelWsEvent) => void) | null = null;

  private state = CONNECTING;
  private chosen = "";
  private readonly deps: TunnelWsDeps;
  private readonly outbox = new Outbox();
  private readonly reader = new FrameReader();
  private readonly listeners: Record<TunnelWsEventType, { fn: TunnelWsListener; once: boolean }[]> =
    { open: [], message: [], close: [], error: [] };
  private body: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private closeSent = false;
  private fragments: Uint8Array[] = [];
  private fragmentBytes = 0;
  private fragmentOpcode = 0;

  constructor(deps: TunnelWsDeps, url: string | URL, protocols?: string | string[]) {
    this.deps = deps;
    let parsed: URL;
    try {
      parsed = new URL(String(url));
    } catch {
      throw domError("not a URL: " + String(url), "SyntaxError");
    }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      throw domError("a WebSocket URL is ws: or wss:, not " + parsed.protocol, "SyntaxError");
    }
    if (parsed.hash !== "") throw domError("a WebSocket URL has no fragment", "SyntaxError");
    this.url = parsed.href;
    const asked = protocols === undefined
      ? []
      : typeof protocols === "string"
      ? [protocols]
      : protocols;
    for (const p of asked) {
      if (!TOKEN.test(p)) throw domError("not a subprotocol token: " + p, "SyntaxError");
    }
    if (new Set(asked).size !== asked.length) {
      throw domError("duplicate subprotocols", "SyntaxError");
    }
    // THE PREFIX IS TAKEN OFF HERE, at the one point every socket passes through (a page's socket and a
    // frame's socket both come through this class), because a SOCKET NEVER PASSES THROUGH THE SERVICE
    // WORKER - and that is where `pathBelowDevice` takes `/server/<device>/` off a fetch. loombot has no handling
    // of the prefix at all, so a device-scoped socket reached it as `/server/<id>/session/<session>/app/<name>/ws`
    // and
    // 404ed while the SAME address as a fetch worked. A path naming no device is returned unchanged.
    void this.connect(pathBelowDevice(parsed.pathname) + parsed.search, asked);
  }

  get readyState(): number {
    return this.state;
  }

  get protocol(): string {
    return this.chosen;
  }

  addEventListener(
    type: TunnelWsEventType,
    listener: TunnelWsListener,
    opts?: { once?: boolean },
  ): void {
    const list = this.listeners[type];
    if (list === undefined || list.some((l) => l.fn === listener)) return;
    list.push({ fn: listener, once: opts?.once === true });
  }

  removeEventListener(type: TunnelWsEventType, listener: TunnelWsListener): void {
    const list = this.listeners[type];
    if (list === undefined) return;
    const at = list.findIndex((l) => l.fn === listener);
    if (at >= 0) list.splice(at, 1);
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.state === CONNECTING) {
      throw domError("the WebSocket is still connecting", "InvalidStateError");
    }
    // A socket past OPEN drops what it is given, as a browser's does: the page learns of the close from the
    // close event, not from an exception on a send that raced it.
    if (this.state !== OPEN) return;
    if (typeof data === "string") {
      this.sendFrame(OP_TEXT, ENC.encode(data));
    } else if (data instanceof ArrayBuffer) {
      this.sendFrame(OP_BINARY, new Uint8Array(data));
    } else if (ArrayBuffer.isView(data)) {
      this.sendFrame(OP_BINARY, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    } else {
      throw new TypeError("send takes a string, an ArrayBuffer or an ArrayBufferView");
    }
  }

  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
      throw domError("a close code is 1000 or 3000-4999, not " + code, "InvalidAccessError");
    }
    const text = reason === undefined ? new Uint8Array(0) : ENC.encode(reason);
    if (text.length > 123) throw domError("a close reason is at most 123 bytes", "SyntaxError");
    if (this.state === CLOSING || this.state === CLOSED) return;
    if (this.state === CONNECTING) {
      // THE HANDSHAKE IS STILL IN FLIGHT: there is no frame to send, so the connection is failed, and the
      // events wait a microtask so they are never delivered inside the call that caused them.
      this.state = CLOSING;
      queueMicrotask(() => this.abnormal("closed before the connection opened"));
      return;
    }
    this.state = CLOSING;
    this.sendClose(code ?? (reason === undefined ? undefined : 1000), text);
  }

  // --- the handshake -------------------------------------------------------------------------------------

  private async connect(target: string, asked: string[]): Promise<void> {
    const key = base64(this.deps.random(16));
    const headers: Record<string, string> = {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-key": key,
      "sec-websocket-version": "13",
    };
    if (asked.length > 0) headers["sec-websocket-protocol"] = asked.join(", ");
    const cookie = this.deps.cookie();
    if (cookie !== "") headers.cookie = cookie;
    if (this.deps.origin !== "") headers.origin = this.deps.origin;
    let answer: TunnelResponse;
    try {
      answer = await this.deps.request({ method: "GET", target, headers, body: this.outbox });
    } catch {
      this.outbox.end();
      this.abnormal("the upgrade exchange failed");
      return;
    }
    let refusal = await this.refusal(answer, key, asked);
    if (refusal === null && this.state !== CONNECTING) {
      refusal = "closed before the connection opened";
    }
    if (refusal !== null) {
      answer.body.cancel().catch(() => {});
      this.outbox.end();
      this.abnormal(refusal);
      return;
    }
    this.state = OPEN;
    this.body = answer.body.getReader();
    this.dispatch({ type: "open", target: this });
    void this.pump(this.body);
  }

  /** Why this answer is not a WebSocket handshake, or null when it is one. */
  private async refusal(
    answer: TunnelResponse,
    key: string,
    asked: string[],
  ): Promise<string | null> {
    if (answer.status !== 101) return "the server answered " + answer.status + ", not 101";
    if (headerOf(answer.headers, "sec-websocket-accept") !== await acceptFor(key)) {
      return "sec-websocket-accept does not match the key";
    }
    if ((headerOf(answer.headers, "sec-websocket-extensions") ?? "") !== "") {
      return "the server chose an extension that was never offered";
    }
    const protocol = headerOf(answer.headers, "sec-websocket-protocol") ?? "";
    if (protocol !== "" && !asked.includes(protocol)) {
      return "the server chose a subprotocol that was not offered";
    }
    this.chosen = protocol;
    return null;
  }

  // --- the receive side ----------------------------------------------------------------------------------

  private async pump(body: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    try {
      for (;;) {
        const { value, done } = await body.read();
        if (done) break;
        this.reader.push(value, (frame) => {
          this.onFrame(frame);
          return this.state !== CLOSED;
        });
        if (this.state === CLOSED) return;
      }
    } catch (err) {
      if (err instanceof WireError) {
        this.violation(err.code);
        return;
      }
    }
    this.abnormal("the stream ended without a close frame");
  }

  private onFrame(frame: WireFrame): void {
    try {
      this.handle(frame);
    } catch (err) {
      if (!(err instanceof WireError)) throw err;
      this.violation(err.code);
    }
  }

  private handle(frame: WireFrame): void {
    switch (frame.opcode) {
      case OP_PING:
        if (this.state === OPEN) this.sendFrame(OP_PONG, frame.payload);
        return;
      case OP_PONG:
        return;
      case OP_CLOSE:
        this.peerClose(frame.payload);
        return;
      case OP_CONTINUATION:
        if (this.fragmentOpcode === 0) {
          throw new WireError(1002, "a continuation with nothing to continue");
        }
        break;
      default:
        if (this.fragmentOpcode !== 0) {
          throw new WireError(1002, "a new message inside a fragmented one");
        }
        this.fragmentOpcode = frame.opcode;
    }
    this.fragmentBytes += frame.payload.length;
    if (this.fragmentBytes > MAX_MESSAGE_BYTES) throw new WireError(1009, "a message is too big");
    this.fragments.push(frame.payload);
    if (!frame.fin) return;
    const opcode = this.fragmentOpcode;
    const bytes = this.assemble();
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = 0;
    if (this.state !== OPEN) return;
    if (opcode === OP_TEXT) {
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw new WireError(1007, "a text message is not UTF-8");
      }
      this.dispatch({ type: "message", target: this, data: text });
      return;
    }
    const data = this.binaryType === "blob" && typeof Blob !== "undefined"
      ? new Blob([bytes as BlobPart])
      : bytes.buffer as ArrayBuffer;
    this.dispatch({ type: "message", target: this, data });
  }

  /** The fragments as one message, in the order they arrived: UTF-8 is decoded AFTER this, never per fragment. */
  private assemble(): Uint8Array {
    if (this.fragments.length === 1) return this.fragments[0];
    const out = new Uint8Array(this.fragmentBytes);
    let at = 0;
    for (const part of this.fragments) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  private peerClose(payload: Uint8Array): void {
    let code = 1005;
    let reason = "";
    if (payload.length === 1) throw new WireError(1002, "a close frame with a one-byte payload");
    if (payload.length >= 2) {
      code = (payload[0] << 8) | payload[1];
      if (!wireCloseCode(code)) throw new WireError(1002, "a close frame with code " + code);
      try {
        reason = new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(2));
      } catch {
        throw new WireError(1007, "a close reason is not UTF-8");
      }
    }
    // THE CLOSE IS ANSWERED WITH THE SAME CODE when this end did not start it; when it did, the frame that
    // arrived is the answer and the handshake is over.
    if (!this.closeSent) {
      this.state = CLOSING;
      this.sendClose(payload.length >= 2 ? code : undefined, payload.subarray(2));
    }
    this.finish(code, reason, true);
  }

  // --- the send side and the end -------------------------------------------------------------------------

  private sendFrame(opcode: number, payload: Uint8Array): void {
    this.outbox.push(encodeFrame(opcode, payload, this.deps.random(4)));
  }

  private sendClose(code: number | undefined, reason: Uint8Array): void {
    if (this.closeSent) return;
    this.closeSent = true;
    if (code === undefined) {
      this.sendFrame(OP_CLOSE, new Uint8Array(0));
      return;
    }
    const payload = new Uint8Array(2 + reason.length);
    payload[0] = code >> 8;
    payload[1] = code & 0xff;
    payload.set(reason, 2);
    this.sendFrame(OP_CLOSE, payload);
  }

  /** The server broke the rules: say so on the wire, tell the page, and stop reading. */
  private violation(code: number): void {
    if (this.state === CLOSED) return;
    this.sendClose(code, new Uint8Array(0));
    this.dispatch({ type: "error", target: this });
    this.finish(code, "", false);
  }

  /** The connection ended without the handshake: 1006, the code a browser gives an abnormal end. */
  private abnormal(_why: string): void {
    if (this.state === CLOSED) return;
    this.dispatch({ type: "error", target: this });
    this.finish(1006, "", false);
  }

  private finish(code: number, reason: string, wasClean: boolean): void {
    if (this.state === CLOSED) return;
    this.state = CLOSED;
    this.outbox.end();
    this.body?.cancel().catch(() => {});
    this.dispatch({ type: "close", target: this, code, reason, wasClean });
  }

  private dispatch(event: TunnelWsEvent): void {
    const handler = this["on" + event.type as "onopen"];
    const calls: TunnelWsListener[] = [];
    if (handler !== null) calls.push(handler);
    const list = this.listeners[event.type];
    for (const entry of [...list]) {
      if (entry.once) list.splice(list.indexOf(entry), 1);
      calls.push(entry.fn);
    }
    for (const call of calls) {
      try {
        if (typeof call === "function") call.call(this, event);
        else call.handleEvent(event);
      } catch (err) {
        // A page's handler that throws is reported, as a browser does, and the others still run.
        globalThis.reportError(err);
      }
    }
  }
}
