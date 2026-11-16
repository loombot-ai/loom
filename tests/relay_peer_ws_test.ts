/**
 * THE TUNNEL WEBSOCKET, from the framing up and then through a real door.
 *
 * The first half of this file drives the socket with a scripted server: the test is the far end of the
 * response body, writes RFC 6455 frames into it however it likes (whole, split, one byte at a time, broken
 * on purpose), and reads what the socket pushed into its request body with a client-frame decoder that is
 * written here and shares nothing with the implementation. The last test is the one a scripted server
 * cannot be: the socket, a `PeerHttp`, a real relay link, `StreamDoor` and `loopbackDoor`, dialling a real
 * `Deno.serve` WebSocket echo server, with a message past the 64 KiB tunnel chunk.
 */
import { assert, assertEquals } from "@std/assert";
import { loopbackDoor, StreamDoor } from "../relay/door.ts";
import { PeerHttp, type TunnelRequest } from "../relay/peer_http.ts";
import {
  MAX_MESSAGE_BYTES,
  type TunnelWebSocket,
  tunnelWebSocket,
  type TunnelWsDeps,
  type TunnelWsEvent,
} from "../relay/peer_ws.ts";
import { peerRig } from "./fixtures/relay_peer_fakes.ts";
import { until } from "./poll.ts";

const enc = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

async function acceptOf(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-1", enc(key + GUID));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** A SERVER FRAME, unmasked unless the test is being a bad server. */
function frame(
  opcode: number,
  payload: Uint8Array | string,
  o: { fin?: boolean; rsv?: number; masked?: boolean } = {},
): Uint8Array {
  const body = typeof payload === "string" ? enc(payload) : payload;
  const n = body.length;
  const ext = n < 126 ? 0 : n <= 0xffff ? 2 : 8;
  const mask = o.masked === true ? 4 : 0;
  const out = new Uint8Array(2 + ext + mask + n);
  const view = new DataView(out.buffer);
  out[0] = (o.fin === false ? 0 : 0x80) | ((o.rsv ?? 0) << 4) | opcode;
  out[1] = (o.masked === true ? 0x80 : 0) | (ext === 0 ? n : ext === 2 ? 126 : 127);
  if (ext === 2) view.setUint16(2, n);
  if (ext === 8) view.setBigUint64(2, BigInt(n));
  out.set(body, 2 + ext + mask);
  return out;
}

const closeFrame = (code: number, reason = ""): Uint8Array => {
  const r = enc(reason);
  const payload = new Uint8Array(2 + r.length);
  payload[0] = code >> 8;
  payload[1] = code & 0xff;
  payload.set(r, 2);
  return frame(0x8, payload);
};

interface ClientFrame {
  fin: boolean;
  opcode: number;
  masked: boolean;
  mask: Uint8Array;
  /** The length field's form: 7, 16 or 64 bits. */
  form: 7 | 16 | 64;
  payload: Uint8Array;
}

/** An independent client-frame decoder: what the socket wrote, as a server would read it. */
function clientFrames(bytes: Uint8Array): ClientFrame[] {
  const out: ClientFrame[] = [];
  let at = 0;
  while (at < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    const b0 = bytes[at];
    const b1 = bytes[at + 1];
    let len = b1 & 0x7f;
    let form: 7 | 16 | 64 = 7;
    at += 2;
    if (len === 126) {
      len = view.getUint16(at);
      form = 16;
      at += 2;
    } else if (len === 127) {
      len = Number(view.getBigUint64(at));
      form = 64;
      at += 8;
    }
    const masked = (b1 & 0x80) !== 0;
    const mask = masked ? bytes.slice(at, at + 4) : new Uint8Array(4);
    if (masked) at += 4;
    const payload = bytes.slice(at, at + len);
    if (masked) { for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3]; }
    at += len;
    out.push({ fin: (b0 & 0x80) !== 0, opcode: b0 & 0xf, masked, mask, form, payload });
  }
  return out;
}

interface Rig {
  readonly Socket: ReturnType<typeof tunnelWebSocket>;
  readonly requests: TunnelRequest[];
  /** Every byte the socket has pushed toward the server, concatenated. */
  sent(): Uint8Array;
  /** Wait until the socket has pushed at least `count` frames toward the server, and decode them. */
  frames(count: number): Promise<ClientFrame[]>;
  /** The request body ended: this end half-closed. */
  bodyEnded(): boolean;
  /** Bytes from the server, as the response body. */
  serve(...chunks: Uint8Array[]): void;
  /** The response body ends with no close frame. */
  hangUp(): void;
  /** The masks the socket asked for, in order. */
  readonly masks: Uint8Array[];
  /** Answer the upgrade: with the accept the key calls for, or a scripted deviation. */
  answer(o?: { status?: number; headers?: Record<string, string>; accept?: string }): Promise<void>;
  cancelled(): boolean;
}

function rig(o: { cookie?: string; auto?: boolean } = {}): Rig {
  const requests: TunnelRequest[] = [];
  const chunks: Uint8Array[] = [];
  const masks: Uint8Array[] = [];
  let ended = false;
  let cancelled = false;
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => {
      controller = c;
    },
    cancel: () => {
      cancelled = true;
    },
  });
  let release: (r: { status: number; headers: Record<string, string> }) => void = () => {};
  const head = new Promise<{ status: number; headers: Record<string, string> }>((resolve) => {
    release = resolve;
  });
  let counter = 0;
  const deps: TunnelWsDeps = {
    cookie: () => o.cookie ?? "",
    origin: "https://phone.example",
    random: (n) => {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (++counter * 37 + i * 11 + 1) & 0xff);
      if (n === 4) masks.push(bytes);
      return bytes;
    },
    request: (req) => {
      requests.push(req);
      void (async () => {
        for await (const chunk of req.body as AsyncIterable<Uint8Array>) chunks.push(chunk);
        ended = true;
      })();
      return head.then((h) => ({ ...h, body }));
    },
  };
  const r: Rig = {
    Socket: tunnelWebSocket(deps),
    requests,
    masks,
    sent: () => {
      const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    },
    frames: async (count) => {
      await until("the socket's frames", () => clientFrames(r.sent()).length >= count);
      return clientFrames(r.sent());
    },
    bodyEnded: () => ended,
    serve: (...parts) => parts.forEach((p) => controller.enqueue(p)),
    hangUp: () => controller.close(),
    cancelled: () => cancelled,
    answer: async (a = {}) => {
      await until("the upgrade request", () => requests.length > 0);
      const key = requests[0].headers!["sec-websocket-key"];
      release({
        status: a.status ?? 101,
        headers: a.headers ?? { "sec-websocket-accept": a.accept ?? await acceptOf(key) },
      });
    },
  };
  return r;
}

/** An opened socket and everything it said, as the test reads it. */
async function opened(
  o: { cookie?: string; protocols?: string[]; binaryType?: "arraybuffer" } = {},
): Promise<{ r: Rig; ws: TunnelWebSocket; events: string[]; messages: unknown[] }> {
  const r = rig(o);
  const ws = new r.Socket("ws://127.0.0.1:9/ws?x=1", o.protocols);
  if (o.binaryType !== undefined) ws.binaryType = o.binaryType;
  const events: string[] = [];
  const messages: unknown[] = [];
  for (const type of ["open", "error", "close"] as const) {
    ws.addEventListener(type, (e: TunnelWsEvent) => {
      events.push(type === "close" ? "close:" + e.code + ":" + e.wasClean : type);
    });
  }
  ws.addEventListener("message", (e: TunnelWsEvent) => messages.push(e.data));
  await r.answer();
  await until("open", () => ws.readyState === ws.OPEN);
  return { r, ws, events, messages };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

Deno.test("ws: the handshake is one upgrade request carrying the key, the cookie and the origin", async () => {
  const r = rig({ cookie: "sid=abc" });
  const ws = new r.Socket("wss://relay.example/session/x/ws?token=1", ["loom.v1", "loom.v2"]);
  assertEquals(ws.readyState, ws.CONNECTING);
  assertEquals(r.Socket.CONNECTING, 0);
  assertEquals(r.Socket.CLOSED, 3);
  await until("the request", () => r.requests.length === 1);
  const req = r.requests[0];
  assertEquals(req.method, "GET");
  assertEquals(
    req.target,
    "/session/x/ws?token=1",
    "the tunnel knows the host: only path and query ride",
  );
  const h = req.headers!;
  assertEquals(h.connection, "Upgrade");
  assertEquals(h.upgrade, "websocket");
  assertEquals(h["sec-websocket-version"], "13");
  assertEquals(h["sec-websocket-protocol"], "loom.v1, loom.v2");
  assertEquals(h.cookie, "sid=abc");
  assertEquals(h.origin, "https://phone.example");
  assertEquals(atob(h["sec-websocket-key"]).length, 16);
  const opens: string[] = [];
  ws.onopen = () => opens.push("open");
  await r.answer({
    headers: {
      "Sec-WebSocket-Accept": await acceptOf(h["sec-websocket-key"]),
      "sec-websocket-protocol": "loom.v2",
    },
  });
  await until("open", () => ws.readyState === ws.OPEN);
  assertEquals(opens, ["open"]);
  assertEquals(ws.protocol, "loom.v2");
  assertEquals(ws.extensions, "");
  assertEquals(ws.bufferedAmount, 0);
  assertEquals(ws.url, "wss://relay.example/session/x/ws?token=1");
});

Deno.test("ws: a device-scoped URL crosses the tunnel WITHOUT the prefix, exactly as a fetch does", async () => {
  // loombot has NO handling of `/server/<id>` (measured: not one mention of the prefix in loombot/), so the
  // service worker takes it off before a FETCH crosses the tunnel (`pathBelowDevice`). A socket does not
  // pass through the service worker at all, so nothing takes it off and the request arrives at loombot
  // carrying a prefix it does not know. Same URL, same page, two answers - which is the asymmetry.
  const r = rig();
  const ws = new r.Socket("wss://relay.example/server/dev1/session/x/ws?token=1");
  assertEquals(ws.readyState, ws.CONNECTING);
  await until("the request", () => r.requests.length === 1);
  assertEquals(
    r.requests[0].target,
    "/session/x/ws?token=1",
    "a device-scoped socket must reach loombot in the same shape a device-scoped fetch does",
  );
});

Deno.test("ws: no cookie and no protocols leave those headers out", async () => {
  const r = rig();
  new r.Socket("ws://h/ws");
  await until("the request", () => r.requests.length === 1);
  assertEquals("cookie" in r.requests[0].headers!, false);
  assertEquals("sec-websocket-protocol" in r.requests[0].headers!, false);
});

Deno.test("ws: a URL that is not ws: or wss: is a SyntaxError", () => {
  const r = rig();
  let name = "";
  try {
    new r.Socket("http://h/ws");
  } catch (e) {
    name = (e as Error).name;
  }
  assertEquals(name, "SyntaxError");
  assertEquals(r.requests.length, 0);
});

Deno.test("ws: a wrong accept, or any answer but 101, fails the socket with error then close 1006", async () => {
  for (
    const answer of <Parameters<Rig["answer"]>[0][]> [
      { accept: "AAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
      { status: 403, headers: {} },
      { headers: {} },
      { status: 101, headers: { "sec-websocket-accept": "x", "sec-websocket-extensions": "foo" } },
    ]
  ) {
    const r = rig();
    const ws = new r.Socket("ws://h/ws");
    const events: string[] = [];
    ws.onerror = () => events.push("error");
    ws.onclose = (e) => events.push("close:" + e.code + ":" + e.wasClean);
    await r.answer(answer);
    await until("close", () => ws.readyState === ws.CLOSED);
    assertEquals(events, ["error", "close:1006:false"], JSON.stringify(answer));
    await until("the half-close", () => r.bodyEnded());
    await until("the refused body to be cancelled", () => r.cancelled());
  }
});

Deno.test("ws: a subprotocol that was never offered fails the handshake", async () => {
  const r = rig();
  const ws = new r.Socket("ws://h/ws", "a");
  await until("the request", () => r.requests.length === 1);
  const key = r.requests[0].headers!["sec-websocket-key"];
  await r.answer({
    headers: { "sec-websocket-accept": await acceptOf(key), "sec-websocket-protocol": "b" },
  });
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(ws.protocol, "");
});

Deno.test("ws: a request the tunnel refuses fails the socket the same way", async () => {
  const Socket = tunnelWebSocket({
    cookie: () => "",
    origin: "",
    random: (n) => new Uint8Array(n),
    request: () => Promise.reject(new Error("no link")),
  });
  const ws = new Socket("ws://h/ws");
  const events: string[] = [];
  ws.onerror = () => events.push("error");
  ws.onclose = (e) => events.push("close:" + e.code + ":" + e.wasClean);
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["error", "close:1006:false"]);
});

Deno.test("ws: send before OPEN throws InvalidStateError", () => {
  const r = rig();
  const ws = new r.Socket("ws://h/ws");
  let name = "";
  try {
    ws.send("too soon");
  } catch (e) {
    name = (e as Error).name;
  }
  assertEquals(name, "InvalidStateError");
});

Deno.test("ws: client frames are masked with four bytes from deps.random", async () => {
  const { r, ws } = await opened();
  r.masks.length = 0;
  ws.send("hello");
  ws.send(new Uint8Array([1, 2, 3]));
  const frames = await r.frames(2);
  assertEquals(frames.length, 2);
  assertEquals(frames[0].opcode, 0x1);
  assertEquals(frames[0].masked, true);
  assertEquals(frames[0].mask, r.masks[0], "the mask is the one random handed out");
  assert(frames[0].mask.some((b) => b !== 0));
  assertEquals(dec(frames[0].payload), "hello");
  assertEquals(frames[1].opcode, 0x2);
  assertEquals(frames[1].mask, r.masks[1], "a fresh mask for every frame");
  assertEquals([...frames[1].payload], [1, 2, 3]);
  assertEquals(frames.every((f) => f.fin), true);
});

Deno.test("ws: payload lengths use the 7, 16 and 64-bit forms at their boundaries, both ways", async () => {
  const sizes: [number, 7 | 16 | 64][] = [[0, 7], [125, 7], [126, 16], [65535, 16], [65536, 64]];
  const { r, ws, messages } = await opened({ binaryType: "arraybuffer" });
  for (const [size] of sizes) ws.send(new Uint8Array(size).fill(size & 0xff));
  const frames = await r.frames(sizes.length);
  assertEquals(frames.map((f) => [f.payload.length, f.form]), sizes);
  for (const [i, [size]] of sizes.entries()) {
    assert(frames[i].payload.every((b) => b === (size & 0xff)), "payload " + size);
  }
  for (const [size] of sizes) r.serve(frame(0x2, new Uint8Array(size).fill(7)));
  await until("every message", () => messages.length === sizes.length);
  assertEquals(
    messages.map((m) => (m as ArrayBuffer).byteLength),
    sizes.map(([size]) => size),
  );
});

Deno.test("ws: a message split across fragments, with a ping between, is one message and a pong", async () => {
  const { r, messages } = await opened();
  // "a€😀" - the euro sign is E2 82 AC and the emoji F0 9F 98 80: the cuts fall INSIDE both.
  const bytes = enc("a€😀b");
  const cut = (from: number, to: number) => bytes.subarray(from, to);
  r.serve(
    frame(0x1, cut(0, 2), { fin: false }),
    frame(0x9, "mid"),
    frame(0x0, cut(2, 5), { fin: false }),
    frame(0x0, cut(5, 7), { fin: false }),
    frame(0xa, "ignored pong"),
    frame(0x0, cut(7, bytes.length)),
  );
  await until("the message", () => messages.length === 1);
  assertEquals(messages, ["a€😀b"]);
  const pongs = (await r.frames(1)).filter((f) => f.opcode === 0xa);
  assertEquals(pongs.map((f) => dec(f.payload)), ["mid"]);
});

Deno.test("ws: a frame split at every byte boundary still parses, one byte at a time", async () => {
  const { r, ws, messages } = await opened({ binaryType: "arraybuffer" });
  const big = new Uint8Array(70_000).map((_, i) => i % 251);
  const wire = [
    frame(0x1, "héllo"),
    frame(0x2, new Uint8Array(300).fill(9)),
    frame(0x9, "p"),
    frame(0x1, "tail", { fin: false }),
    frame(0x0, "+end"),
    frame(0x2, big),
    closeFrame(1000, "bye"),
  ];
  const closed: number[] = [];
  ws.onclose = (e) => closed.push(e.code!);
  const joined = new Uint8Array(wire.reduce((n, w) => n + w.length, 0));
  let at = 0;
  for (const w of wire) {
    joined.set(w, at);
    at += w.length;
  }
  for (const b of joined) r.serve(Uint8Array.of(b));
  await until("close", () => closed.length === 1, null, 30_000);
  assertEquals(closed, [1000]);
  assertEquals(messages.length, 4);
  assertEquals(messages[0], "héllo");
  assertEquals((messages[1] as ArrayBuffer).byteLength, 300);
  assertEquals(messages[2], "tail+end");
  assertEquals(new Uint8Array(messages[3] as ArrayBuffer), big);
  assertEquals((await r.frames(1)).filter((f) => f.opcode === 0xa).map((f) => dec(f.payload)), [
    "p",
  ]);
});

Deno.test("ws: a ping is answered with a pong carrying the same payload", async () => {
  const { r } = await opened();
  const payload = Uint8Array.from({ length: 125 }, (_, i) => i);
  r.serve(frame(0x9, payload));
  await until("the pong", () => clientFrames(r.sent()).length === 1);
  const [pong] = clientFrames(r.sent());
  assertEquals(pong.opcode, 0xa);
  assertEquals(pong.masked, true);
  assertEquals(pong.payload, payload);
});

Deno.test("ws: the server closes first - this end replies with the same code and the page hears it", async () => {
  const { r, ws, events } = await opened();
  r.serve(closeFrame(4001, "going away"));
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "close:4001:true"]);
  const [reply] = await r.frames(1);
  assertEquals(reply.opcode, 0x8);
  assertEquals([reply.payload[0] << 8 | reply.payload[1], dec(reply.payload.subarray(2))], [
    4001,
    "going away",
  ]);
  await until("the half-close", () => r.bodyEnded());
});

Deno.test("ws: a close frame with no code is 1005, and is answered with an empty close", async () => {
  const { r, ws, events } = await opened();
  r.serve(frame(0x8, new Uint8Array(0)));
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "close:1005:true"]);
  assertEquals((await r.frames(1))[0].payload.length, 0);
});

Deno.test("ws: close() sends a close frame, sits in CLOSING, and finishes when the server's close arrives", async () => {
  const { r, ws, events, messages } = await opened();
  ws.close(1000, "done");
  assertEquals(ws.readyState, ws.CLOSING);
  const [mine] = await r.frames(1);
  assertEquals(mine.opcode, 0x8);
  assertEquals([mine.payload[0] << 8 | mine.payload[1], dec(mine.payload.subarray(2))], [
    1000,
    "done",
  ]);
  ws.send("dropped while closing");
  await settle();
  assertEquals(clientFrames(r.sent()).length, 1);
  r.serve(frame(0x1, "late"));
  await settle();
  assertEquals(ws.readyState, ws.CLOSING, "no close from the server yet");
  assertEquals(messages, [], "a message after close() is not delivered");
  r.serve(closeFrame(1000, "done"));
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "close:1000:true"]);
  await settle();
  assertEquals(clientFrames(r.sent()).length, 1, "the reply to our close is not answered again");
  await until("the half-close", () => r.bodyEnded());
});

Deno.test("ws: close() with no code sends an empty close frame, and the server's code-less answer is 1005", async () => {
  const { r, ws, events } = await opened();
  ws.close();
  assertEquals((await r.frames(1))[0].payload.length, 0);
  r.serve(frame(0x8, new Uint8Array(0)));
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "close:1005:true"]);
});

Deno.test("ws: close() refuses a bad code or a long reason, and is a no-op once closing", async () => {
  const { r, ws } = await opened();
  const name = (f: () => void): string => {
    try {
      f();
    } catch (e) {
      return (e as Error).name;
    }
    return "";
  };
  assertEquals(name(() => ws.close(1005)), "InvalidAccessError");
  assertEquals(name(() => ws.close(2999)), "InvalidAccessError");
  assertEquals(name(() => ws.close(1000, "x".repeat(124))), "SyntaxError");
  assertEquals(ws.readyState, ws.OPEN);
  ws.close(3000);
  ws.close(3001);
  await settle();
  assertEquals(clientFrames(r.sent()).length, 1);
});

Deno.test("ws: close() while still connecting fails the socket asynchronously, and the late answer is dropped", async () => {
  const r = rig();
  const ws = new r.Socket("ws://h/ws");
  const events: string[] = [];
  ws.onerror = () => events.push("error");
  ws.onclose = (e) => events.push("close:" + e.code + ":" + e.wasClean);
  await until("the request", () => r.requests.length === 1);
  ws.close();
  assertEquals(ws.readyState, ws.CLOSING);
  assertEquals(events, [], "never inside the call that caused them");
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["error", "close:1006:false"]);
  await r.answer();
  await until("the late body to be cancelled", () => r.cancelled());
  await until("the half-close", () => r.bodyEnded());
  assertEquals(events.length, 2);
});

Deno.test("ws: the body ending with no close frame is 1006, unclean", async () => {
  const { r, ws, events } = await opened();
  r.serve(frame(0x1, "last words"));
  r.hangUp();
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "error", "close:1006:false"]);
  await until("the half-close", () => r.bodyEnded());
});

Deno.test("ws: the body ending while CLOSING is also 1006", async () => {
  const { r, ws, events } = await opened();
  ws.close(1000);
  r.hangUp();
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(events, ["open", "error", "close:1006:false"]);
});

Deno.test("ws: a server that breaks the framing gets a 1002 close frame, and the page hears close 1002", async () => {
  const cases: [string, Uint8Array][] = [
    ["masked", frame(0x1, "x", { masked: true })],
    ["reserved bits", frame(0x1, "x", { rsv: 4 })],
    ["invalid opcode", frame(0x3, "x")],
    ["fragmented control", frame(0x9, "x", { fin: false })],
    ["oversize control", frame(0x9, new Uint8Array(126))],
    ["orphan continuation", frame(0x0, "x")],
    [
      "new message mid-fragment",
      Uint8Array.from([...frame(0x1, "a", { fin: false }), ...frame(0x1, "b")]),
    ],
    ["one-byte close", frame(0x8, new Uint8Array(1))],
    ["close code 1005 on the wire", closeFrame(1005)],
  ];
  for (const [name, bytes] of cases) {
    const { r, ws, events } = await opened();
    r.serve(bytes);
    await until("close", () => ws.readyState === ws.CLOSED, () => name);
    assertEquals(events, ["open", "error", "close:1002:false"], name);
    const closes = (await r.frames(1)).filter((f) => f.opcode === 0x8);
    assertEquals(closes.length, 1, name);
    assertEquals(closes[0].payload[0] << 8 | closes[0].payload[1], 1002, name);
    await until("the half-close", () => r.bodyEnded());
  }
});

Deno.test("ws: text that is not UTF-8 is a 1007, and a message past the cap is a 1009", async () => {
  {
    const { r, ws, events } = await opened();
    r.serve(frame(0x1, Uint8Array.of(0xff, 0xfe)));
    await until("close", () => ws.readyState === ws.CLOSED);
    assertEquals(events, ["open", "error", "close:1007:false"]);
  }
  {
    const { r, ws, events } = await opened();
    // Only the header of a frame that declares more than the cap: nothing is allocated for it.
    const head = new Uint8Array(10);
    head[0] = 0x82;
    head[1] = 127;
    new DataView(head.buffer).setBigUint64(2, BigInt(MAX_MESSAGE_BYTES + 1));
    r.serve(head);
    await until("close", () => ws.readyState === ws.CLOSED);
    assertEquals(events, ["open", "error", "close:1009:false"]);
    assertEquals((await r.frames(1))[0].payload[1], 1009 & 0xff);
  }
});

Deno.test("ws: messages arrive in order, and never inside the call that produced them", async () => {
  const { r, ws } = await opened();
  const got: string[] = [];
  ws.onmessage = (e) => got.push(String(e.data));
  r.serve(frame(0x1, "one"), frame(0x1, "two"));
  ws.send("question");
  r.serve(frame(0x1, "three"));
  assertEquals(got, [], "send() and the arrival of bytes deliver nothing synchronously");
  await until("three messages", () => got.length === 3);
  assertEquals(got, ["one", "two", "three"]);
});

Deno.test("ws: listeners - on* handlers, addEventListener, once, removeEventListener, handleEvent", async () => {
  const r = rig();
  const ws = new r.Socket("ws://h/ws");
  const seen: string[] = [];
  const kept = (e: TunnelWsEvent) => seen.push("kept:" + e.type + ":" + (e.target === ws));
  const dropped = () => seen.push("dropped");
  ws.addEventListener("message", kept);
  ws.addEventListener("message", kept);
  ws.addEventListener("message", dropped);
  ws.removeEventListener("message", dropped);
  ws.addEventListener("open", () => seen.push("once"), { once: true });
  ws.addEventListener("close", { handleEvent: (e) => seen.push("obj:" + e.type) });
  ws.onopen = () => seen.push("onopen");
  await r.answer();
  await until("open", () => ws.readyState === ws.OPEN);
  r.serve(frame(0x1, "m"), closeFrame(1000));
  await until("close", () => ws.readyState === ws.CLOSED);
  assertEquals(seen, ["onopen", "once", "kept:message:true", "obj:close"]);
});

Deno.test("ws: binaryType picks ArrayBuffer or Blob for binary messages; text is always a string", async () => {
  const a = await opened({ binaryType: "arraybuffer" });
  a.r.serve(frame(0x2, Uint8Array.of(1, 2)), frame(0x1, "t"));
  await until("two", () => a.messages.length === 2);
  assertEquals(a.messages[0] instanceof ArrayBuffer, true);
  assertEquals(a.messages[1], "t");
  const b = await opened();
  assertEquals(b.ws.binaryType, "blob");
  b.r.serve(frame(0x2, Uint8Array.of(1, 2, 3)));
  await until("one", () => b.messages.length === 1);
  assertEquals(b.messages[0] instanceof Blob, true);
  assertEquals((b.messages[0] as Blob).size, 3);
});

Deno.test("ws: send takes an ArrayBuffer and a view onto part of one", async () => {
  const { r, ws } = await opened();
  const buf = Uint8Array.of(9, 8, 7, 6, 5).buffer;
  ws.send(buf);
  ws.send(new Uint8Array(buf, 1, 3));
  ws.send(new DataView(buf, 2, 2));
  assertEquals((await r.frames(3)).map((f) => [...f.payload]), [[9, 8, 7, 6, 5], [8, 7, 6], [
    7,
    6,
  ]]);
});

Deno.test("ws: a REAL echo round trip through the door to a Deno.serve WebSocket server", async () => {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req) => {
    if (req.headers.get("upgrade") !== "websocket") return new Response("no", { status: 400 });
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onmessage = (e) => socket.send(e.data);
    return response;
  });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    // THE PHONE: a PeerHttp on a relay link, the device a StreamDoor over a door pointed at the echo server.
    const tunnel = new PeerHttp({ open: (claim) => r.client.openStream(claim) });
    const r = peerRig({ handler: tunnel, onLinkLost: (why) => tunnel.lost(why) });
    r.client.connect();
    r.pipe.open();
    r.device(new StreamDoor({ door: loopbackDoor(port) })).attach();

    const Socket = tunnelWebSocket({
      request: (req) => tunnel.request(req),
      cookie: () => "",
      origin: "http://127.0.0.1:" + port,
      random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    });
    const ws = new Socket("ws://ignored.example/echo?room=1");
    ws.binaryType = "arraybuffer";
    const got: (string | ArrayBuffer)[] = [];
    const closed: TunnelWsEvent[] = [];
    ws.onmessage = (e) => got.push(e.data as string | ArrayBuffer);
    ws.onclose = (e) => closed.push(e);
    await until("open", () => ws.readyState === ws.OPEN, () => "state " + ws.readyState, 10_000);

    const text = "héllo through the relay";
    const bigText = "x".repeat(70_000) + "é";
    const binary = new Uint8Array(200_000).map((_, i) => (i * 31 + (i >> 8)) & 0xff);
    ws.send(text);
    ws.send(bigText);
    ws.send(binary);
    ws.send("");
    await until("four echoes", () => got.length === 4, () => String(got.length), 20_000);
    assertEquals(got[0], text);
    assertEquals(got[1], bigText);
    assertEquals(new Uint8Array(got[2] as ArrayBuffer), binary);
    assertEquals(got[3], "");

    ws.close(1000, "thanks");
    await until("close", () => closed.length === 1, () => "state " + ws.readyState, 10_000);
    assertEquals(closed[0].wasClean, true);
    assertEquals(ws.readyState, ws.CLOSED);
  } finally {
    await server.shutdown();
  }
});
