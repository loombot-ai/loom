/**
 * THE SEAM'S TESTS, and the two that matter most are about what the RELAY cannot do.
 *
 * `protocol.ts` proves that a counter off the wire never becomes a nonce this end seals under, and that a
 * keystream never sees one (key, nonce) twice. Slice one proved it inside the module; these tests prove the
 * CLIENT's frame layer did not lose it: the AEAD here records every seal, a hostile peer replays and
 * reorders frames, and the assertion is that the ledger of sealed nonces has no repeats.
 *
 * The rest is the loombot side of the stream protocol, exercised end to end without a socket: a peer opens a
 * stream, its bytes are a request head and a body, the door answers, and the answer streams back in order.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  encodeFrame,
  type Frame,
  frameAad,
  frameNonce,
  RelayProtocolError,
} from "../relay/protocol.ts";
import { RelayStreams, type StreamHandler, type StreamSender } from "../relay/stream.ts";
import { type Door, loopbackDoor, StreamDoor } from "../relay/door.ts";
import {
  decodeRequestHead,
  decodeResponseHead,
  encodeRequestHead,
  encodeResponseHead,
  HeadError,
} from "../relay/http.ts";
import { type Heard, Peer, RecordingAead, roleSeal } from "./fixtures/relay_fakes.ts";

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

interface Wired {
  readonly device: RelayStreams;
  readonly peer: Peer;
  readonly aead: RecordingAead;
  readonly failures: RelayProtocolError[];
}

/** Both ends of one link, wired straight into each other: no socket, no relay, and the protocol's own rules. */
function wire(handler: StreamHandler): Wired {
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
  return { device, peer, aead, failures };
}

Deno.test("http: one stream's head survives a round trip, and a forged one is refused", () => {
  const decoded = decodeRequestHead(
    encodeRequestHead({
      method: "post",
      target: "/session/x?y=1",
      headers: { "Content-Type": "text/plain" },
    }),
  );
  assertEquals(decoded.method, "POST");
  assertEquals(decoded.target, "/session/x?y=1");
  assertEquals(decoded.headers, { "content-type": "text/plain" });
  // A response head is not a request head, and a version this end does not speak is not either.
  assertThrows(
    () => decodeRequestHead(encodeResponseHead({ status: 200, headers: {} })),
    HeadError,
  );
  assertThrows(
    () =>
      decodeRequestHead(
        enc(JSON.stringify({ v: 9, kind: "request", method: "GET", target: "/", headers: {} })),
      ),
    HeadError,
  );
  // The three things a head must not be able to say.
  assertThrows(
    () => encodeRequestHead({ method: "GET", target: "/", headers: { "x-a": "a\nb" } }),
    HeadError,
  );
  assertThrows(
    () => encodeRequestHead({ method: "GET", target: "http://elsewhere/", headers: {} }),
    HeadError,
  );
  assertThrows(
    () => encodeRequestHead({ method: "GET", target: "/a b", headers: {} }),
    HeadError,
  );
  assertThrows(
    () => encodeRequestHead({ method: "GE T", target: "/", headers: {} }),
    HeadError,
  );
  assertThrows(() => encodeResponseHead({ status: 99, headers: {} }), HeadError);
});

Deno.test("streams: a request becomes frames, and a streamed answer comes back in order", () => {
  const opened: { id: number; sender: StreamSender }[] = [];
  const chunks: Uint8Array[] = [];
  const closed: number[] = [];
  const handler: StreamHandler = {
    opened(id, sender) {
      opened.push({ id, sender });
    },
    data(_id, bytes) {
      chunks.push(bytes);
    },
    closed(id) {
      closed.push(id);
    },
    reset() {},
  };
  const { device, peer } = wire(handler);
  const stream = peer.open();
  assertEquals(opened.length, 1);
  assertEquals(opened[0].id, stream.id);
  stream.write(enc("the request body"));
  stream.end();
  assertEquals(chunks.map(dec), ["the request body"]);
  // HALF-CLOSE: the peer's half is over and this end's is still open - which is what a streaming answer needs.
  assertEquals(closed, [stream.id]);
  const sender = opened[0].sender;
  sender.write(enc("first "));
  sender.write(enc("second"));
  sender.end();
  const answer: Heard[] = peer.heard.filter((h) => h.streamId === stream.id);
  assertEquals(answer.map((h) => h.type), ["data", "data", "close"]);
  assertEquals(answer.map((h) => dec(h.plaintext)).slice(0, 2), ["first ", "second"]);
  assertEquals(device.expected, 3, "open, data and close were the peer's three frames");
});

Deno.test("streams: a counter that came off the wire never becomes one this end seals under", () => {
  const { device, aead, failures } = wire({
    opened() {},
    data() {},
    closed() {},
    reset() {},
  });
  const key = new Uint8Array(32).fill(3);
  const empty = new Uint8Array(0);
  const head: Frame = { type: "open", streamId: 1, counter: 500, bytes: empty };
  const sealed = aead.seal(key, frameNonce("peer", head.counter), frameAad(head), empty);
  device.frame(
    encodeFrame({ type: head.type, streamId: head.streamId, counter: head.counter, bytes: sealed }),
  );
  assertEquals(failures.map((e) => e.code), ["FRAME_OUT_OF_ORDER"]);
  assertEquals(failures[0].scope, "link", "a frame that is not next is a fact about the link");
  assertEquals(device.sent, 0, "nothing is sent under a counter the wire chose");
  assertEquals(aead.repeats, []);
});

Deno.test("streams: a relay that owns the wire cannot make this end seal two frames under one nonce", () => {
  const { device, peer, aead } = wire({
    opened(_id, sender) {
      sender.write(enc("answer one"));
      sender.write(enc("answer two"));
      sender.end();
    },
    data() {},
    closed() {},
    reset() {},
  });
  const stream = peer.open();
  const openFrame = peer.sent[0];
  stream.write(enc("body"));
  stream.end();
  // THE RELAY REPLAYS: the same frame, byte for byte, in the direction it already travelled.
  device.frame(openFrame);
  device.frame(openFrame);
  assert(aead.repeats.length === 0, "a nonce was sealed twice: " + aead.repeats.join(", "));
  // And the honest traffic still got through, so the replay did not merely break everything.
  assertEquals(peer.heard.filter((h) => h.type === "close").length, 1);
});

Deno.test("door: one stream is one HTTP exchange, and the answer streams back", async () => {
  const seen: { method: string; target: string; body: string }[] = [];
  const door: Door = (request) => {
    seen.push({
      method: request.head.method,
      target: request.head.target,
      body: dec(request.body),
    });
    return Promise.resolve({
      head: { status: 200, headers: { "content-type": "text/plain" } },
      body: (async function* () {
        yield enc("one ");
        yield enc("two");
      })(),
    });
  };
  const handler = new StreamDoor({ door });
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.write(encodeRequestHead({ method: "POST", target: "/session/x", headers: {} }));
  stream.write(enc("hello"));
  stream.end();
  await handler.idle();
  assertEquals(seen, [{ method: "POST", target: "/session/x", body: "hello" }]);
  const answer = peer.heard.filter((h) => h.streamId === stream.id);
  assertEquals(answer[0].type, "data");
  assertEquals(decodeResponseHead(answer[0].plaintext).status, 200);
  assertEquals(answer.slice(1).map((h) => dec(h.plaintext)), ["one ", "two", ""]);
  assertEquals(answer[answer.length - 1].type, "close");
});

Deno.test("door: a request over the cap is reset, and the link stays up for the next one", async () => {
  const seen: string[] = [];
  const door: Door = (request) => {
    seen.push(request.head.target);
    return Promise.resolve({ head: { status: 204, headers: {} }, body: new Uint8Array(0) });
  };
  const handler = new StreamDoor({ door, maxRequestBytes: 8 });
  const { peer } = wire(handler);
  const big = peer.open();
  big.write(encodeRequestHead({ method: "POST", target: "/big", headers: {} }));
  // The over-cap chunk is refused as it arrives, so the stream is already reset by the time the peer
  // would close its half - and a close after a reset is exactly what `protocol.ts` refuses.
  big.write(enc("0123456789"));
  await handler.idle();
  assertEquals(seen, [], "an over-cap request never reaches the door");
  assertEquals(peer.heard.filter((h) => h.type === "reset").length, 1);
  // THE LINK IS STILL GOOD: one bad request is not a reason to drop a phone holding a working connection.
  const next = peer.open();
  next.write(encodeRequestHead({ method: "GET", target: "/next", headers: {} }));
  next.end();
  await handler.idle();
  assertEquals(seen, ["/next"]);
  assertEquals(decodeResponseHead(peer.heard[peer.heard.length - 2].plaintext).status, 204);
});

Deno.test("door: a peer that closes without a head is reset rather than answered", async () => {
  const handler = new StreamDoor({
    door: () => Promise.reject(new Error("the door must not be reached")),
  });
  const { peer } = wire(handler);
  const stream = peer.open();
  stream.end();
  await handler.idle();
  assertEquals(peer.heard.filter((h) => h.type === "reset").length, 1);
});

Deno.test("door: a relayed request goes to loombot's own door over loopback, without hop-by-hop headers", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Promise.resolve(
      new Response("ok", {
        status: 201,
        headers: {
          "content-type": "text/plain",
          "content-length": "2",
          "connection": "keep-alive",
        },
      }),
    );
  }) as typeof fetch;
  const door = loopbackDoor(7777, { fetch: fakeFetch });
  const answer = await door({
    head: {
      method: "GET",
      target: "/session/x?y=1",
      headers: { cookie: "c", "content-length": "9", connection: "close" },
    },
    body: new Uint8Array(0),
  });
  assertEquals(calls[0].url, "http://127.0.0.1:7777/session/x?y=1");
  const sent = calls[0].init.headers as Record<string, string>;
  assertEquals(sent.cookie, "c");
  assert(
    !("content-length" in sent) && !("connection" in sent),
    "hop-by-hop headers were forwarded",
  );
  assertEquals(answer.head.status, 201);
  assert(
    !("content-length" in answer.head.headers),
    "the frame layer delimits the body, not a length",
  );
  assert(!("connection" in answer.head.headers));
});

Deno.test("door: cancelAll aborts what is in flight, writes nothing back", async () => {
  const signals: AbortSignal[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => release = resolve);
  const door: Door = async ({ head, signal }) => {
    if (signal) signals.push(signal);
    if (head.target === "/slow") await held;
    return { head: { status: 200, headers: {} }, body: enc("answer") };
  };
  const handler = new StreamDoor({ door });
  const { peer } = wire(handler);
  const slow = peer.open();
  slow.write(encodeRequestHead({ method: "GET", target: "/slow", headers: {} }));
  slow.end();
  assertEquals(signals.length, 1);
  assert(!signals[0].aborted);
  handler.cancelAll();
  assert(signals[0].aborted, "the door was told nobody is waiting for the answer");
  // The door finishing afterwards must not write to a session that is over.
  release();
  await handler.idle();
  assertEquals(peer.heard.length, 0, "nothing was written for a cancelled request");
  // Cancelling twice, or with nothing in flight, is nothing.
  handler.cancelAll();
});

Deno.test("door: cancelAll CLOSES the body it was still reading, not just the signal", async () => {
  // MEASURED 2026-11-11 (`relay/door.ts` `relayBody`): the abort alone does not close a response body whose
  // read is already pending - in 8 rounds of 60 a real loopback request stayed ESTABLISHED ten seconds after
  // the browser left - and a body nobody closes is a request still being served with nobody to answer it.
  // Two things are asserted here and neither is true of a bare `for await`: the body is closed by name, and
  // the door's own work ENDS rather than awaiting a read that will never settle.
  let closed = 0;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => c.enqueue(enc("first")),
    cancel: () => {
      closed++;
    },
  });
  const door: Door = () => Promise.resolve({ head: { status: 200, headers: {} }, body });
  const handler = new StreamDoor({ door });
  const { peer } = wire(handler);
  const slow = peer.open();
  slow.write(encodeRequestHead({ method: "GET", target: "/slow", headers: {} }));
  slow.end();
  // THE FIRST CHUNK IS WHAT SAYS THE LOOP IS AWAITING THE NEXT ONE - not a sleep, and not a guess.
  for (
    let i = 0;
    i < 400 && !peer.heard.some((h) => h.type === "data" && dec(h.plaintext) === "first");
    i++
  ) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert(
    peer.heard.some((h) => h.type === "data" && dec(h.plaintext) === "first"),
    "the first chunk arrived",
  );
  assertEquals(closed, 0);
  handler.cancelAll();
  // A BOUNDED WAIT FOR THE CLOSE TO REACH THE STREAM - a microtask's worth of turns, not a sleep about the
  // subject: the cancel is handed over synchronously and the stream's own callback lands a turn later.
  for (let i = 0; i < 400 && closed === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert(closed > 0, "the body was closed for a session that is over");
  // AND THE DOOR'S OWN WORK ENDS, rather than awaiting a read the abort did not interrupt. One second is a
  // hang detector over an in-process drain that takes microtasks (measured 2026-11-11: `idle()` returned on
  // the first turn in every round of 120).
  const drained = await Promise.race([
    handler.idle().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
  ]);
  assert(drained, "the door's own work ended");
});

Deno.test("door: cancelAll resets a live tunnel and gives up one still being dialled", async () => {
  let tunnelResets = 0;
  let lateResets = 0;
  let dials = 0;
  let finishDial: () => void = () => {};
  const door: Door = async ({ head }) => {
    dials++;
    const tunnel = (onReset: () => void) => ({
      incoming: {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<Uint8Array>>(() => {}),
        }),
      },
      write: () => true,
      end() {},
      reset: onReset,
    });
    const upgraded = { status: 101, headers: { upgrade: "websocket", connection: "Upgrade" } };
    if (head.target === "/late") {
      await new Promise<void>((resolve) => finishDial = resolve);
      return { head: upgraded, body: new Uint8Array(0), tunnel: tunnel(() => lateResets++) };
    }
    return { head: upgraded, body: new Uint8Array(0), tunnel: tunnel(() => tunnelResets++) };
  };
  const handler = new StreamDoor({ door });
  const { peer } = wire(handler);
  const upgrade = { upgrade: "websocket", connection: "Upgrade" };
  peer.open().write(encodeRequestHead({ method: "GET", target: "/live", headers: upgrade }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  peer.open().write(encodeRequestHead({ method: "GET", target: "/late", headers: upgrade }));
  assertEquals(dials, 2);
  handler.cancelAll();
  assertEquals(tunnelResets, 1, "the live tunnel was reset");
  finishDial();
  await handler.idle();
  assertEquals(lateResets, 1, "a tunnel that arrived after the cancel is given up on arrival");
});
