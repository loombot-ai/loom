/**
 * THE UPGRADE OVER A RELAY STREAM, and why the tests are shaped around the four things that bite.
 *
 * Slice two handed a relayed REQUEST back to loombot's own server with `fetch`, and a fetch cannot upgrade -
 * no `RequestInit` field hands you the socket - so the panel's live WebSocket, the half of the product that
 * has to work on a phone, was the one thing the bridge did not carry. This file is the door's raw path: the
 * handshake forwarded over a real socket to the same loopback port, then bytes both ways.
 *
 * EACH TEST BELOW IS ONE OF THE FOUR FAILURES, not a happy path:
 *
 *   1. a 101 that does NOT arrive (the loopback server refuses) must be a normal refusal, not a hung
 *      stream - so the peer never closes its half and the assertion is that the stream still ends;
 *   2. one side dying mid-stream must CLOSE the other, promptly, and the relay must not hold the door
 *      open - asserted from both directions;
 *   3. the half-close rules must NOT be applied to an upgraded stream as a request/response body - the
 *      peer's close is a FIN toward loombot and not the end of an answer, and the head dials immediately;
 *   4. backpressure: the door's ONE queue (toward loombot) is bounded and a byte is not dropped before it,
 *      while the other direction has no queue at all. Measured with a socket the test blocks on, never by
 *      sleeping.
 *
 * The socket underneath is a FAKE here on purpose: `tests/loombot_relay_upgrade_test.ts` is the end-to-end
 * one, against a real loombot on a real port with a real WebSocket client. Neither alone would show it.
 */
import { assert, assertEquals } from "@std/assert";
import { type Door, loopbackDoor, StreamDoor, type UpgradeConn } from "../relay/door.ts";
import { decodeResponseHead, encodeRequestHead, type RequestHead } from "../relay/http.ts";
import { RelayProtocolError } from "../relay/protocol.ts";
import { RelayStreams, type StreamHandler } from "../relay/stream.ts";
import { type Heard, Peer, RecordingAead, roleSeal } from "./fixtures/relay_fakes.ts";
import { until } from "./poll.ts";

const ENC = new TextEncoder();
const DEC = new TextDecoder();

const ACCEPT = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
const OK_101 = "HTTP/1.1 101 Switching Protocols\r\n" +
  "connection: Upgrade\r\nupgrade: websocket\r\n" +
  "sec-websocket-accept: " + ACCEPT + "\r\n\r\n";

/** A panel socket's handshake, as a peer writes it into a stream. */
const UPGRADE_HEAD: RequestHead = {
  method: "GET",
  target: "/session/x/ws",
  headers: {
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    "sec-websocket-version": "13",
  },
};

/**
 * THE LOOPBACK SERVER, AS A SOCKET THE TEST DRIVES. `gate` is what makes backpressure measurable: set it
 * and every write to the socket waits, so the door's queue grows exactly as far as the test lets it.
 */
class FakeUpstream implements UpgradeConn {
  /** Every write to the socket, in order: the FIRST is the upgrade request, the rest are tunnel bytes. */
  readonly writes: Uint8Array[] = [];
  fin = false;
  closed = false;
  gate: Promise<void> | null = null;
  private live = true;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  constructor() {
    this.readable = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    this.writable = new WritableStream<Uint8Array>({
      write: async (chunk) => {
        this.writes.push(chunk.slice());
        if (this.gate !== null) await this.gate;
      },
    });
  }

  /** The upgrade request line and headers this socket was handed. */
  get request(): string {
    return DEC.decode(this.writes[0] ?? new Uint8Array(0));
  }

  /** How many writes have crossed it, the request included. */
  get count(): number {
    return this.writes.length;
  }

  /**
   * THE TUNNEL BYTES THIS SOCKET WAS HANDED, the request excluded. A dropped byte is missing here, which
   * is the whole point: the backpressure claim is that nothing is lost BEFORE the bound.
   */
  get sent(): string {
    return this.writes.slice(1).map((b) => DEC.decode(b)).join("");
  }

  /** What the loopback server answers. Buffered until the door reads it, however early it is enqueued. */
  answer(text: string): void {
    if (this.live) this.controller.enqueue(ENC.encode(text));
  }

  /** The server's socket ends, cleanly. */
  eof(): void {
    if (!this.live) return;
    this.live = false;
    try {
      this.controller.close();
    } catch { /* already closed */ }
  }

  /** The server's socket DIES mid-stream. */
  fail(why = "reset by peer"): void {
    if (!this.live) return;
    this.live = false;
    try {
      this.controller.error(new Error(why));
    } catch { /* already closed */ }
  }

  closeWrite(): void {
    this.fin = true;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.eof();
  }
}

interface Rig {
  readonly device: RelayStreams;
  readonly peer: Peer;
}

/** Both ends of one link, wired straight into each other: no socket, no relay, and the protocol's rules. */
function wire(handler: StreamHandler): Rig {
  const aead = new RecordingAead();
  const key = new Uint8Array(32).fill(3);
  const failures: RelayProtocolError[] = [];
  const peer = new Peer(roleSeal(aead, key, "peer"));
  const device = new RelayStreams({
    role: "device",
    seal: roleSeal(aead, key, "device"),
    handler,
    send: (message) => peer.frame(message),
    fail: (err) => failures.push(err),
  });
  peer.connect((message) => device.frame(message));
  return { device, peer };
}

interface Upstream {
  readonly up: FakeUpstream;
  readonly door: Door;
  /** How many times the door dialled: a second serving of an upgrade would be a second dial. */
  dials(): number;
  handler(log?: (line: string) => void): StreamDoor;
}

/** A door whose one socket is this test's, so every byte crossing it is observable. */
function upstream(opts: { maxTunnelBytes?: number } = {}): Upstream {
  const up = new FakeUpstream();
  let dials = 0;
  const door = loopbackDoor(1, {
    connect: () => {
      dials++;
      return Promise.resolve(up);
    },
    maxTunnelBytes: opts.maxTunnelBytes,
  });
  return {
    up,
    door,
    dials: () => dials,
    handler: (log) => new StreamDoor({ door, log, maxTunnelBytes: opts.maxTunnelBytes }),
  };
}

/** The response heads this end received on one stream - the 101, or a refusal. */
function responseHeads(
  peer: Peer,
  streamId: number,
): { status: number; headers: Record<string, string> }[] {
  const out: { status: number; headers: Record<string, string> }[] = [];
  for (const h of peer.heard) {
    if (h.streamId !== streamId || h.type !== "data") continue;
    try {
      out.push(decodeResponseHead(h.plaintext));
    } catch {
      // a raw tunnel byte, not a head
    }
  }
  return out;
}

/** The tunnel bytes the peer received: every data frame on that stream that is not a response head. */
function tunnelBytes(peer: Peer, streamId: number): string {
  let out = "";
  for (const h of peer.heard) {
    if (h.streamId !== streamId || h.type !== "data") continue;
    try {
      decodeResponseHead(h.plaintext);
      continue;
    } catch {
      out += DEC.decode(h.plaintext);
    }
  }
  return out;
}

function closedOn(peer: Peer, streamId: number): boolean {
  return peer.heard.some((h: Heard) => h.streamId === streamId && h.type === "close");
}

Deno.test("upgrade: the handshake crosses the door and a frame flows in both directions", async () => {
  const u = upstream();
  u.up.answer(OK_101);
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();

  // THE REQUEST WENT OUT VERBATIM: an upgrade's `connection`/`upgrade` ARE the request, so the raw path
  // must not run the hop-by-hop filter that the fetch path runs.
  const request = u.up.request;
  assert(request.startsWith("GET /session/x/ws HTTP/1.1\r\n"), request.slice(0, 60));
  assert(request.toLowerCase().includes("upgrade: websocket"), "the upgrade header was dropped");
  assert(request.toLowerCase().includes("sec-websocket-key: "), "the handshake key was dropped");
  assertEquals(u.dials(), 1, "the door dialled the loopback port once, at the head");

  // THE 101 CAME BACK, and with the accept the peer's own key asked for.
  const heads = responseHeads(peer, stream.id);
  assertEquals(heads.length, 1);
  assertEquals(heads[0].status, 101);
  assertEquals(heads[0].headers["sec-websocket-accept"], ACCEPT);

  // PHONE -> LOOMBOT: a data frame after the head is a BYTE, not a request body.
  stream.write(ENC.encode("from-the-phone"));
  await until(
    "the phone's bytes to reach the loopback socket",
    () => u.up.sent === "from-the-phone",
  );
  assertEquals(u.dials(), 1, "a data frame on an upgraded stream must not dial again");

  // LOOMBOT -> PHONE.
  u.up.answer("from-loombot");
  await until(
    "loombot's bytes to reach the phone",
    () => tunnelBytes(peer, stream.id) === "from-loombot",
  );

  // AND THE SERVER'S SOCKET ENDING CLOSES THE PHONE'S STREAM.
  u.up.eof();
  await until("the stream to close when the socket ends", () => closedOn(peer, stream.id));
});

Deno.test("upgrade: a 101 that does not arrive is a normal refusal, not a hung stream", async () => {
  const u = upstream();
  u.up.answer(
    "HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\ncontent-length: 5\r\n" +
      "connection: keep-alive\r\n\r\nnope!",
  );
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  // NOBODY EVER CLOSES THE PEER'S HALF. A WebSocket client has no "end of request" to send, so a door that
  // waited for one would hang here forever - which is exactly the failure this test exists to catch.
  await handler.idle();

  const heads = responseHeads(peer, stream.id);
  assertEquals(heads.length, 1);
  assertEquals(heads[0].status, 403);
  assert(
    !("connection" in heads[0].headers),
    "a refusal is an ordinary response: hop-by-hop headers are dropped",
  );
  assertEquals(tunnelBytes(peer, stream.id), "nope!", "the refusal's body is read and forwarded");
  // IT ENDED LIKE A RESPONSE: the head, the body, then this end's close.
  assert(closedOn(peer, stream.id), "a declined upgrade left the stream open");
  assertEquals(u.up.closed, true, "the socket is given up, not left dangling");
  assertEquals(u.dials(), 1);
});

Deno.test("upgrade: the peer's half-close is a half-close, and loombot's EOF closes the peer", async () => {
  const u = upstream();
  u.up.answer(OK_101);
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();

  // THE PHONE CLOSES ITS HALF. On an upgraded stream that is a FIN toward loombot - NOT "the request body
  // ended", which would make the door serve the same head a second time.
  stream.end();
  await until("the FIN to reach the loopback socket", () => u.up.fin);
  // LOOMBOT MAY STILL BE ANSWERING, and the answer still arrives on the same stream.
  u.up.answer("late-answer");
  await until(
    "the late answer to reach the phone",
    () => tunnelBytes(peer, stream.id) === "late-answer",
  );
  assertEquals(responseHeads(peer, stream.id).length, 1, "the upgraded stream was served twice");
  assertEquals(u.dials(), 1);

  // NOW THE SERVER'S SOCKET ENDS, which closes the other side promptly.
  u.up.eof();
  await until("the stream to close", () => closedOn(peer, stream.id));
});

Deno.test("upgrade: a peer that dies mid-stream gives the loopback socket up at once", async () => {
  const u = upstream();
  u.up.answer(OK_101);
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();
  u.up.answer("still-open");
  await until(
    "the tunnel to prove it is live",
    () => tunnelBytes(peer, stream.id) === "still-open",
  );

  // THE PHONE'S SOCKET DIES - a reset, not a close. The relay must not hold loombot's socket open.
  stream.reset();
  await until("the loopback socket to be given up", () => u.up.closed);
});

Deno.test("upgrade: a peer that gives up while the dial is in flight does not leak the socket", async () => {
  // THE WINDOW IS THE DIAL. A reset that lands here finds no tunnel to reset - it has not been built yet -
  // so the socket the door is about to open is the one nothing would ever close.
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const up = new FakeUpstream();
  up.answer(OK_101);
  const door: Door = (request) =>
    loopbackDoor(1, {
      connect: async () => {
        await held;
        return up;
      },
    })(request);
  const handler = new StreamDoor({ door });
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  stream.reset();
  release();
  await until("the socket opened after the reset to be given up", () => up.closed);
});

Deno.test("upgrade: a loopback socket that breaks mid-stream resets the phone's stream", async () => {
  const u = upstream();
  u.up.answer(OK_101);
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();

  // THE SERVER'S SOCKET DIES rather than ending cleanly: the peer must learn that as a RESET, because a
  // close would claim the WebSocket was over when it was cut.
  u.up.fail();
  await until(
    "the phone's stream to be reset",
    () => peer.heard.some((h) => h.streamId === stream.id && h.type === "reset"),
  );
});

Deno.test("upgrade: a byte sent before the 101 is held, not dropped", async () => {
  const u = upstream();
  // The socket does not answer until the test says so, which is the only window in which early bytes exist.
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  // A peer that does not wait for the 101 - legal on the wire, and the door must not lose these bytes.
  stream.write(ENC.encode("raced-the-handshake"));
  u.up.answer(OK_101);
  await until("the 101", () => responseHeads(peer, stream.id).length === 1);
  await until("the early bytes to reach the socket", () => u.up.sent === "raced-the-handshake");
});

Deno.test("upgrade: the queue toward loombot is bounded, and a byte is not dropped before it", async () => {
  // LOOMBOT IS NOT READING: every write to the socket blocks on this gate, which the test opens by hand.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));

  const u = upstream({ maxTunnelBytes: 8 });
  u.up.answer(OK_101);
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();
  // LOOMBOT STOPS READING ONLY NOW: the handshake itself must get through, then the socket goes quiet.
  u.up.gate = gate;

  // THE FIRST CHUNK IS HANDED TO THE SOCKET, so it has left the queue and the socket holds it.
  stream.write(ENC.encode("12345678"));
  await until("the first chunk to be handed over", () => u.up.count === 2);
  // EIGHT MORE WAIT IN THE QUEUE, which is exactly the bound...
  stream.write(ENC.encode("12345678"));
  // ...AND ONE MORE IS PAST IT, so the door refuses rather than growing without limit.
  stream.write(ENC.encode("9"));
  await until(
    "the stream to be reset when the buffer is full",
    () => peer.heard.some((h) => h.streamId === stream.id && h.type === "reset"),
  );
  assertEquals(u.up.closed, true, "the loopback socket is given up with the stream");
  assertEquals(u.up.sent, "12345678", "the accepted chunk really was handed over, not dropped");

  // AND THE BOUND IS THE BOUND, which is the half that makes the number mean something: the SAME three
  // writes are accepted with room for them, and every byte is delivered once the socket reads again.
  const roomy = upstream({ maxTunnelBytes: 16 });
  roomy.up.answer(OK_101);
  const wider = roomy.handler();
  const { peer: peer2 } = wire(wider);
  const stream2 = peer2.open();
  stream2.write(encodeRequestHead(UPGRADE_HEAD));
  await wider.idle();
  roomy.up.gate = gate;
  stream2.write(ENC.encode("12345678"));
  await until("the first chunk to be handed over", () => roomy.up.count === 2);
  stream2.write(ENC.encode("12345678"));
  stream2.write(ENC.encode("9"));
  assertEquals(
    peer2.heard.some((h) => h.type === "reset"),
    false,
    "seventeen queued bytes must fit a sixteen-byte bound",
  );
  release();
  await until("every held byte to reach the socket", () => roomy.up.sent === "12345678123456789");
});

Deno.test("upgrade: loombot's bytes are written straight through, one frame per chunk, in order", async () => {
  const u = upstream();
  // THE FRAMES RIDE THE SAME PACKET AS THE 101: the leftover after the head is the tunnel's first chunk.
  u.up.answer(OK_101 + "first");
  const handler = u.handler();
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead(UPGRADE_HEAD));
  await handler.idle();
  await until(
    "the head's leftovers to reach the phone",
    () => tunnelBytes(peer, stream.id) === "first",
  );
  u.up.answer("second");
  await until(
    "the next chunk to reach the phone",
    () => tunnelBytes(peer, stream.id) === "firstsecond",
  );
  u.up.eof();
  await until("the stream to close", () => closedOn(peer, stream.id));
});

Deno.test("upgrade: a secret in an upgraded request cannot appear in a log line", async () => {
  // THE SLICE-TWO SCRUB, ON THE UPGRADED PATH. There the secrets rode a relayed request through the
  // client; here they ride an upgrade head, its frames, and a refusal - every place this path could be
  // tempted to print what it saw. A device id, a key, a nonce and a payload, all four.
  const logs: string[] = [];
  const u = upstream();
  u.up.answer(
    "HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n",
  );
  const handler = u.handler((line) => logs.push(line));
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead({
    method: "GET",
    target: "/session/x/ws?nonce=SECRET-NONCE",
    headers: {
      connection: "Upgrade",
      upgrade: "websocket",
      "sec-websocket-key": "SECRET-KEY-VALUE",
      cookie: "loom=SECRET-DEVICE-ID",
      "x-loom-payload": "SECRET-PAYLOAD",
    },
  }));
  stream.write(ENC.encode("SECRET-PAYLOAD-IN-A-FRAME"));
  u.up.answer("SECRET-PAYLOAD-FROM-LOOMBOT");
  // Await it, so the loombot-to-peer pump has RUN before the log is read: a leak there must be visible.
  await until(
    "loombot's payload to reach the phone",
    () => tunnelBytes(peer, stream.id) === "SECRET-PAYLOAD-FROM-LOOMBOT",
  );
  // AND A REFUSAL, so the log is exercised rather than merely empty: a head that is not a request head.
  const bad = peer.open();
  bad.write(ENC.encode('{"v":1,"kind":"response","status":200,"headers":{}}'));

  const log = logs.join("\n");
  assert(logs.length > 0, "the test measured nothing: the door logged nothing at all");
  assert(!log.includes("SECRET"), "a secret reached the log:\n" + log);
});
