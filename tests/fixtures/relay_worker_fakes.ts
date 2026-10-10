// THE FAKE WORKERS RUNTIME: two sockets that are really connected to each other, and a state object whose
// `storage` is a named failure.
//
// The point of these fakes is that they are NOT mocks of the relay. `FakePair` wires a client half to a
// server half, `FakeHost.acceptWebSocket` hands arriving messages to the object's own `webSocketMessage`
// exactly as the runtime does, and `close()` delivers the close event SYNCHRONOUSLY - which is the harder
// of the two orders and the one that catches a replacement bug (the object closes sockets from inside
// `fetch`, and the new device's browsers must survive the old socket's close event).
//
// WHAT IS NOT FAKED, because it does not need to be: the frames, the counter arithmetic and the AEAD. The
// object under test is a pipe and these fakes feed it bytes, so a frame here is whatever the test says it
// is. `tests/relay_worker_test.ts` borrows `relay/protocol.ts`'s real `encodeFrame`/`decodeFrame` when a
// test is about the wire format rather than about the pipe.
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../../relay/admission.ts";
import type {
  DeviceNamespace,
  RelaySocket,
  Runtime,
  SocketHost,
} from "../../relay/worker/workerd.ts";

/** One end of a socket pair. `sent` is what this end said; `received` is what arrived at it. */
export class FakeSocket implements RelaySocket {
  readyState = 1;
  readonly sent: (string | ArrayBuffer)[] = [];
  readonly received: (string | ArrayBuffer)[] = [];
  closed: { code: number; reason: string } | null = null;
  /** What the runtime does with a message arriving at THIS end. Set on the accepted half only. */
  sink: ((ws: FakeSocket, message: string | ArrayBuffer) => void) | null = null;
  /** What the runtime does when THIS end closes. */
  onClosed: ((closed: { code: number; reason: string }) => void) | null = null;
  private far: FakeSocket | null = null;
  private attachment: unknown = null;

  /** Connect the two halves. Only the fake pair does this. */
  wire(far: FakeSocket): void {
    this.far = far;
  }

  send(message: string | ArrayBuffer | Uint8Array): void {
    // A COPY, so that a later write into a reused buffer cannot rewrite what was already sent - which is
    // the trap `protocol.ts` names when it explains why `decodeFrame` copies its payload.
    const wire = typeof message === "string" ? message : copyOf(message);
    this.sent.push(wire);
    this.far?.arrive(wire);
  }

  /**
   * CLOSING ONE END CLOSES THE CONNECTION, so the far end sees it too - which is what a WebSocket pair IS,
   * and the reason a test can assert that the runtime's close reached the other end of the relay.
   */
  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
    const far = this.far;
    if (far !== null) far.close(code, reason);
    this.onClosed?.(this.closed);
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }

  private arrive(message: string | ArrayBuffer): void {
    this.received.push(message);
    this.sink?.(this, message);
  }
}

function copyOf(message: ArrayBuffer | Uint8Array): ArrayBuffer {
  const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
  return bytes.slice().buffer;
}

/** A connected pair: what the caller sends on `client` arrives at `server`, and back. */
export class FakePair {
  readonly client = new FakeSocket();
  readonly server = new FakeSocket();

  constructor() {
    this.client.wire(this.server);
    this.server.wire(this.client);
  }
}

/** The object's handler surface, as the runtime calls it. Set as `owner` after the object is built. */
export interface Owner {
  webSocketMessage(ws: RelaySocket, message: string | ArrayBuffer): void;
  webSocketClose(ws: RelaySocket, code: number): void;
  webSocketError(ws: RelaySocket): void;
}

/** `DurableObjectState`, as this slice uses it - plus one getter that fails by name. */
export class FakeHost implements SocketHost {
  readonly sockets: FakeSocket[] = [];
  readonly acceptedTags: string[][] = [];
  autoResponse: unknown = null;
  /** Set by the test once the object exists, exactly as the runtime has the object when it delivers. */
  owner: Owner | null = null;
  /** A socket the runtime closed is gone from the list, as it is in workerd once the event is delivered. */
  readonly closedOrder: { role: string; code: number }[] = [];
  private readonly tags = new Map<FakeSocket, string[]>();

  acceptWebSocket(socket: FakeSocket, tags?: string[]): void {
    this.sockets.push(socket);
    this.tags.set(socket, tags ?? []);
    this.acceptedTags.push(tags ?? []);
    socket.sink = (ws, message) => this.owner?.webSocketMessage(ws, message);
    socket.onClosed = (closed) => {
      this.forget(socket);
      this.closedOrder.push({ role: this.tags.get(socket)?.[0] ?? "?", code: closed.code });
      this.owner?.webSocketClose(socket, closed.code);
    };
  }

  getWebSockets(tag?: string): FakeSocket[] {
    if (tag === undefined) return [...this.sockets];
    return this.sockets.filter((socket) => (this.tags.get(socket) ?? []).includes(tag));
  }

  setWebSocketAutoResponse(pair: unknown): void {
    this.autoResponse = pair;
  }

  /** THE TRAP: the routing table this design forbids, reachable only by mistake - and it says so. */
  get storage(): never {
    throw new Error(
      "state.storage was touched: this relay keeps nothing durable, and who is connected is getWebSockets()",
    );
  }

  /** What a socket's tags are, for a test that wants to assert the accept call rather than the behaviour. */
  roleOf(socket: FakeSocket): string {
    return (this.tags.get(socket) ?? [])[0] ?? "";
  }

  private forget(socket: FakeSocket): void {
    const at = this.sockets.indexOf(socket);
    if (at !== -1) this.sockets.splice(at, 1);
  }
}

/** The three runtime facts, faked. `autoResponses` is a LIST so a test can count how many times. */
export class FakeRuntime implements Runtime {
  readonly pairs: FakePair[] = [];
  readonly autoResponses: { request: string; response: string }[] = [];
  upgrade: { client: RelaySocket; status: number; subprotocol: string | null } | null = null;
  /** The runtime's clock, in milliseconds. A test moves time by assigning it. */
  at = 0;

  now(): number {
    return this.at;
  }

  pair(): { client: FakeSocket; server: FakeSocket } {
    const pair = new FakePair();
    this.pairs.push(pair);
    return { client: pair.client, server: pair.server };
  }

  autoResponse(request: string, response: string): unknown {
    const pair = { request, response };
    this.autoResponses.push(pair);
    return pair;
  }

  upgraded(client: RelaySocket, subprotocol?: string): Response {
    this.upgrade = { client, status: 101, subprotocol: subprotocol ?? null };
    const headers = new Headers();
    if (subprotocol !== undefined) headers.set("sec-websocket-protocol", subprotocol);
    return { status: 101, webSocket: client, headers } as unknown as Response;
  }
}

/** A Durable Object namespace that really hands the request to the object. */
export class FakeNamespace implements DeviceNamespace {
  readonly asked: string[] = [];
  readonly got: unknown[] = [];

  constructor(private readonly object: { fetch(request: Request): Response }) {}

  idFromName(name: string): unknown {
    this.asked.push(name);
    return name;
  }

  get(id: unknown): { fetch(request: Request): Promise<Response> } {
    this.got.push(id);
    return { fetch: (request: Request) => Promise.resolve(this.object.fetch(request)) };
  }
}

/**
 * Everything a holder of one device key can say to the relay, derived the way a device and its phones derive
 * it, so a test names WHO is knocking rather than pasting a string that happens to be admitted.
 */
export interface KeyHolder {
  readonly key: Uint8Array;
  /** What both the device and a paired phone offer after `loom-relay.2`. */
  readonly token: string;
  /** The 32 hex digits the key's token hashes to: the id the holder's URL must name. */
  readonly id: string;
  /** The `Sec-WebSocket-Protocol` value a holder sends, token included. */
  readonly offered: string;
}

/** The holder of a key made of one repeated byte, which is as much key as a test needs. */
export async function holderOf(byte: number): Promise<KeyHolder> {
  const key = new Uint8Array(32).fill(byte);
  const token = await admissionToken(key);
  return {
    key,
    token,
    id: await deviceIdOfKey(key),
    offered: admissionProtocols(token).join(", "),
  };
}

/** A handshake request, because a WebSocket handshake is a header and nothing else to this relay. */
export function handshake(url: string, extra: Record<string, string> = {}): Request {
  return new Request(url, { headers: { upgrade: "websocket", ...extra } });
}

/** The bytes of a message however it arrived, so a test can compare what it sent with what arrived. */
export function bytesOf(message: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof message === "string") return new TextEncoder().encode(message);
  return message instanceof Uint8Array ? message : new Uint8Array(message);
}

/** The bytes as hex, for an assertion that is readable when it fails. */
export function hexOf(message: string | ArrayBuffer | Uint8Array): string {
  return [...bytesOf(message)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * EVERY LINE THIS WORKER WRITES, CAUGHT AT THE SINK IT ACTUALLY USES.
 *
 * Not an injected logger: `say.ts` calls the global `console`, so replacing the global is the only way to
 * assert about what would really reach Cloudflare's log retention. Restore is the caller's job, in a
 * `finally`, because a test that leaves `console.log` replaced changes the suite it is in.
 */
export function catchingConsole(): { lines: string[]; restore(): void } {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  const catch_ = (...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  };
  console.log = catch_;
  console.error = catch_;
  console.warn = catch_;
  console.info = catch_;
  return {
    lines,
    restore() {
      console.log = saved.log;
      console.error = saved.error;
      console.warn = saved.warn;
      console.info = saved.info;
    },
  };
}
