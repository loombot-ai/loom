/**
 * ONE STREAM IS ONE HTTP EXCHANGE, FROM THE PHONE'S SIDE - against a REAL door on the other end.
 *
 * The device here is not a fixture's idea of the protocol: it is `deviceSessions` + `RelayStreams` +
 * `StreamDoor`, which is exactly what loombot runs (`loombot/relay.ts` wires those three together), with the
 * loopback `fetch` replaced by a scripted `Door`. So a test that passes here is a test about the two ends
 * agreeing, and the three that matter most are the three ways a phone's request fails:
 *
 *   - the link DROPS with an answer half-read (the body must ERROR, not hang);
 *   - the request was never answered at all (retryable, because asking again is sane);
 *   - the answer arrives in chunks (a streamed answer must stream, and every frame must fit the cap).
 *
 * The last test is the measurement the brief asks for rather than an assumption: what one synchronous
 * ChaCha20-Poly1305 run costs on this machine is PRINTED, and the bound beside it is a hang detector.
 */
import { assert, assertEquals, assertInstanceOf, assertStringIncludes } from "@std/assert";
import { CHUNK_BYTES, PeerHttp, PeerTunnelError, toResponse } from "../relay/peer_http.ts";
import { type Door, StreamDoor } from "../relay/door.ts";
import { encodeRequestHead, encodeResponseHead } from "../relay/http.ts";
import {
  decodeFrame,
  type Frame,
  frameAad,
  frameNonce,
  MAX_PAYLOAD_BYTES,
} from "../relay/protocol.ts";
import { runtimeAead } from "../relay/crypto.ts";
import { browserAead } from "../relay/peer_crypto.ts";
import type { StreamHandler, StreamSender } from "../relay/stream.ts";
import { type PeerRig, peerRig } from "./fixtures/relay_peer_fakes.ts";

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** What the device's door was asked for, and what went wrong with the link, as the test wants to see it. */
interface Rigged {
  readonly r: PeerRig;
  readonly tunnel: PeerHttp;
  readonly seen: {
    method: string;
    target: string;
    bytes: Uint8Array;
    body: string;
    headers: Record<string, string>;
  }[];
  readonly losses: { why: string; inFlight: number }[];
  /** The peer's socket opens and the device says hello: a link with a tunnel on it. */
  live(): void;
}

function rigged(door: Door, opts: { chunkBytes?: number } = {}): Rigged {
  const seen: Rigged["seen"] = [];
  const losses: Rigged["losses"] = [];
  const tunnel = new PeerHttp({
    open: (claim) => r.client.openStream(claim),
    chunkBytes: opts.chunkBytes,
    onLost: (why, inFlight) => losses.push({ why, inFlight }),
  });
  const r = peerRig({ handler: tunnel, onLinkLost: (why) => tunnel.lost(why) });
  const handler = new StreamDoor({
    door: (request) => {
      seen.push({
        method: request.head.method,
        target: request.head.target,
        bytes: request.body.slice(),
        body: dec(request.body),
        headers: { ...request.head.headers },
      });
      return door(request);
    },
  });
  return {
    r,
    tunnel,
    seen,
    losses,
    live: () => {
      r.client.connect();
      r.pipe.open();
      r.device(handler).attach();
    },
  };
}

/** A door that answers everything the same way, so a test can be about the wire rather than about a route. */
function answering(body: Uint8Array[], status = 200): Door {
  return () =>
    Promise.resolve({
      head: { status, headers: { "content-type": "text/plain; charset=utf-8" } },
      body: (async function* () {
        for (const chunk of body) yield chunk;
      })(),
    });
}

Deno.test("tunnel: one stream is one HTTP exchange, and a streamed answer arrives in order", async () => {
  const g = rigged(answering([enc("one "), enc("two "), enc("three")]));
  g.live();
  const answer = await g.tunnel.request({
    method: "GET",
    target: "/apis/sessions",
    headers: { origin: "https://relay.loombot.dev" },
  });
  assertEquals(answer.status, 200);
  assertEquals(answer.headers["content-type"], "text/plain; charset=utf-8");
  assertEquals(
    await new Response(answer.body).text(),
    "one two three",
    "in the order the device wrote them",
  );
  assertEquals(g.seen.length, 1);
  assertEquals(g.seen[0].method, "GET");
  assertEquals(g.seen[0].target, "/apis/sessions");
  assertEquals(g.seen[0].headers["origin"], "https://relay.loombot.dev");
  assertEquals(g.tunnel.inFlight, 0, "a finished exchange leaves nothing pending");
});

Deno.test("tunnel: a POST body larger than one chunk arrives whole, and no frame exceeds the cap", async () => {
  const body = new Uint8Array(200_000);
  for (let i = 0; i < body.length; i++) body[i] = (i * 7) & 0xff;
  const g = rigged(answering([enc("ok")]), { chunkBytes: 16 << 10 });
  g.live();
  const answer = await g.tunnel.request({ method: "POST", target: "/upload", body });
  assertEquals(answer.status, 200);
  await new Response(answer.body).text();
  // BYTES, not a text decode: this body is every byte value, and a UTF-8 round trip through a string would
  // silently mangle the ones that are not valid on their own - which is the same reason the payload on the
  // wire is bytes and a head is text.
  assertEquals(g.seen[0].bytes.length, body.length, "the device saw every byte of the body");
  assertEquals(
    [...g.seen[0].bytes.subarray(0, 256)],
    [...body.subarray(0, 256)],
    "and in the same order",
  );
  assertEquals([...g.seen[0].bytes.subarray(body.length - 256)], [
    ...body.subarray(body.length - 256),
  ]);

  // EVERY FRAME THIS END PUT ON THE WIRE, decoded: the head, the chunks, the close. The cap is the
  // protocol's, and this is where "the sender splits" is checked rather than promised.
  const frames: Frame[] = g.r.pipe.fromPeer
    .filter((m): m is Uint8Array => typeof m !== "string")
    .map((m) => decodeFrame(m));
  const oversize = frames.filter((f) => f.bytes.length > MAX_PAYLOAD_BYTES + 16);
  assertEquals(oversize.length, 0, "a frame over the cap would be refused by the far end");
  // 200_000 bytes at 16 KiB a frame is thirteen data frames, plus the head and the close - which is the
  // chunking itself, measured rather than described.
  const data = frames.filter((f) => f.type === "data");
  assertEquals(data.length, 1 + Math.ceil(body.length / (16 << 10)));
});

Deno.test("tunnel: a drop with an answer half-read ERRORS the body rather than hanging", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => {
    release = ok;
  });
  const door: Door = () =>
    Promise.resolve({
      head: { status: 200, headers: { "content-type": "text/plain" } },
      body: (async function* () {
        yield enc("first ");
        await gate;
        yield enc("second");
      })(),
    });
  const g = rigged(door);
  g.live();
  const answer = await g.tunnel.request({ method: "GET", target: "/slow" });
  const reader = answer.body.getReader();
  const first = await reader.read();
  assertEquals(dec(first.value ?? new Uint8Array(0)), "first ");
  assertEquals(g.tunnel.inFlight, 1, "the exchange is still in flight when the phone sleeps");

  g.r.pipe.drop();
  release();
  let failure: unknown = null;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
    }
  } catch (err) {
    failure = err;
  }
  assert(failure !== null, "the body of a dead exchange must fail, not end silently");
  assertInstanceOf(failure, PeerTunnelError);
  assertStringIncludes(
    (failure as PeerTunnelError).message,
    "the answer had already started",
    "a prefix already reached the caller, so replaying it would invent bytes",
  );
  assertEquals((failure as PeerTunnelError).retryable, false);
  assertEquals(g.tunnel.inFlight, 0, "nothing is left pending on a link that is gone");
  assertEquals(
    g.losses.length,
    1,
    "the link's death is reported once, with the count it took down",
  );
  assertEquals(g.losses[0].inFlight, 1);
});

Deno.test("tunnel: an unanswered request is retryable, and the NEXT link carries it", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => {
    release = ok;
  });
  const held = rigged(() =>
    gate.then(() => ({
      head: { status: 200, headers: {} },
      body: new Uint8Array(0),
    }))
  );
  held.live();
  const pending = held.tunnel.request({ method: "GET", target: "/never" });
  held.r.pipe.drop();
  release();
  let failure: unknown = null;
  await pending.catch((err) => {
    failure = err;
  });
  assertInstanceOf(failure, PeerTunnelError);
  assertEquals(
    (failure as PeerTunnelError).retryable,
    true,
    "nothing was answered, so asking again is sane",
  );

  // RECOVERED: the backoff elapses, the phone dials again, and the same request goes through.
  held.r.tick(1000);
  held.r.pipe.open();
  held.r.device(new StreamDoor({ door: answering([enc("at last")]) })).attach();
  await held.r.client.whenReady();
  const again = await held.tunnel.request({ method: "GET", target: "/never" });
  assertEquals(again.status, 200);
  assertEquals(await new Response(again.body).text(), "at last");
});

Deno.test("tunnel: with no link at all, asking fails as retryable rather than throwing something else", async () => {
  const g = rigged(answering([enc("x")]));
  let failure: unknown = null;
  await g.tunnel.request({ method: "GET", target: "/" }).catch((err) => {
    failure = err;
  });
  assertInstanceOf(failure, PeerTunnelError);
  assertEquals((failure as PeerTunnelError).retryable, true);
  assertStringIncludes((failure as PeerTunnelError).message, "no handshaken link");
  // ...and the honest way to use it is to WAIT for the next link, which is what the page does.
  const waiting = g.r.client.whenReady();
  g.live();
  await waiting;
  assertEquals((await g.tunnel.request({ method: "GET", target: "/" })).status, 200);
});

Deno.test("tunnel: a device that answers in the wrong grammar loses the stream, not the link", async () => {
  // A DEVICE THAT WRITES A REQUEST HEAD WHERE A RESPONSE HEAD BELONGS. It is the one disagreement the two
  // ends can have about the bytes inside a stream, and the answer must be "that stream is over" rather
  // than "the phone's link is suspect".
  let streams = 0;
  const wrong: StreamHandler = {
    opened(_id: number, sender: StreamSender) {
      streams += 1;
      if (streams === 1) {
        sender.write(encodeRequestHead({ method: "GET", target: "/", headers: {} }));
      } else {
        sender.write(
          encodeResponseHead({ status: 200, headers: { "content-type": "text/plain" } }),
        );
        sender.write(enc("the second answer is fine"));
      }
      sender.end();
    },
    data() {},
    closed() {},
    reset() {},
  };
  const tunnel = new PeerHttp({ open: (claim) => r.client.openStream(claim) });
  const r = peerRig({ handler: tunnel, onLinkLost: (why) => tunnel.lost(why) });
  r.client.connect();
  r.pipe.open();
  r.device(wrong).attach();

  let failure: unknown = null;
  await tunnel.request({ method: "GET", target: "/first" }).catch((err) => {
    failure = err;
  });
  assertInstanceOf(failure, PeerTunnelError);
  assertStringIncludes((failure as PeerTunnelError).message, "not one this end can read");
  assertEquals(r.client.ready, true, "one unreadable stream is not a broken link");
  const answer = await tunnel.request({ method: "GET", target: "/second" });
  assertEquals(await new Response(answer.body).text(), "the second answer is fine");
});

Deno.test("tunnel: a status that cannot carry a body becomes a Response with none", async () => {
  const g = rigged(answering([], 204));
  g.live();
  const answer = await g.tunnel.request({ method: "GET", target: "/nothing" });
  const response = toResponse(answer);
  assertEquals(response.status, 204);
  assertEquals(
    await response.text(),
    "",
    "a 204 has no body, and new Response(stream,{status:204}) throws",
  );
});

Deno.test("tunnel: the cipher cost of one frame, measured rather than assumed", () => {
  // THE MEASUREMENT THE BRIEF ASKS FOR. `relay/peer_crypto.ts` is synchronous JavaScript, so every frame is
  // an uninterrupted run of it on the thread that draws the page. What matters is not a throughput number -
  // it is whether ONE FRAME can stall a phone, and the answer is the cost of CHUNK_BYTES.
  //
  // The number is PRINTED and the bound is a hang detector, not a performance claim: a loaded machine must
  // not be able to fail its own product (`a-test-that-measures-the-machine`).
  const aead = browserAead();
  const key = new Uint8Array(32).fill(5);
  const aad = frameAad({ type: "data", streamId: 1, counter: 0, bytes: new Uint8Array(0) });
  const chunk = new Uint8Array(64 << 10);
  const whole = new Uint8Array(1 << 20);

  const time = (bytes: Uint8Array, times: number): number => {
    const started = performance.now();
    for (let i = 0; i < times; i++) {
      const sealed = aead.seal(key, frameNonce("peer", i), aad, bytes);
      aead.open(key, frameNonce("peer", i), aad, sealed);
    }
    return performance.now() - started;
  };
  const oneChunk = time(chunk, 16) / 16;
  const wholeFrame = time(whole, 1);
  console.log(
    "[peer] seal+open of one 64 KiB chunk: " + oneChunk.toFixed(2) +
      " ms; of one whole 1 MiB frame: " +
      wholeFrame.toFixed(2) + " ms; a 60 Hz frame is 16.7 ms",
  );
  assert(
    oneChunk < 50,
    "one 64 KiB chunk took " + oneChunk.toFixed(1) + " ms, which a phone would feel",
  );
  assert(wholeFrame < 5000, "one 1 MiB frame took " + wholeFrame.toFixed(0) + " ms");
  // And the frame on the wire is the SEALED one, so the cap has 16 bytes of headroom for the tag - which is
  // why the chunking above is bounded by CHUNK_BYTES and not by MAX_PAYLOAD_BYTES.
  assertEquals(runtimeAead().seal(key, new Uint8Array(12), aad, new Uint8Array(0)).length, 16);
});

Deno.test("tunnel: an opener that forgets the claim fails loudly instead of hanging forever", async () => {
  // THE TRAP THIS GUARDS, met for real while writing this file: `open(claim)` is handed the stream so the
  // exchange can be REGISTERED BEFORE THE OPEN FRAME GOES OUT. An opener that drops the claim on the floor is
  // a stream whose answer has nowhere to go - the frames arrive, no promise settles, and the page spins with
  // nothing to say. Here the claim is deliberately not forwarded, and the failure must be a named one.
  const tunnel = new PeerHttp({ open: () => r.client.openStream() });
  const r = peerRig({ handler: tunnel, onLinkLost: (why) => tunnel.lost(why) });
  r.client.connect();
  r.pipe.open();
  r.device(new StreamDoor({ door: answering([enc("too late")]) })).attach();
  await r.client.whenReady();
  const failure = await tunnel.request({ method: "GET", target: "/" }).catch((err: unknown) => err);
  assertInstanceOf(failure, PeerTunnelError);
  assertStringIncludes((failure as Error).message, "did not claim the stream");
  assertEquals(tunnel.inFlight, 0, "nothing is left in the table");
});

Deno.test("tunnel: the chunk the page actually uses is the value measured, and no frame exceeds it", async () => {
  // THE TEST ABOVE CHUNKS AT 16 KiB ON PURPOSE (to make several frames cheaply) AND CHECKS THE PROTOCOL's cap,
  // which is 1 MiB - so raising `CHUNK_BYTES` to 8 MiB left it green, and a mutation proved the DEFAULT was
  // pinned by nothing at all. This is the row that pins it: the default, and the frame size it produces. The
  // number matters because one 64 KiB seal plus open is ~1.2 ms on this machine while a whole 1 MiB frame is
  // ~17 ms, which is one dropped frame at 60 Hz - the measurement in the last test is what chose it.
  assertEquals(CHUNK_BYTES, 64 << 10, "the page's chunk, as measured rather than guessed");
  const body = new Uint8Array(200_000);
  const g = rigged(answering([enc("ok")]));
  g.live();
  const answer = await g.tunnel.request({ method: "POST", target: "/upload", body });
  await new Response(answer.body).text();
  const frames: Frame[] = g.r.pipe.fromPeer
    .filter((m): m is Uint8Array => typeof m !== "string")
    .map((m) => decodeFrame(m));
  const biggest = Math.max(...frames.map((f) => f.bytes.length));
  assertEquals(
    biggest <= CHUNK_BYTES + 16, // the frame's own header, the same +16 the cap check makes
    true,
    "one cipher run per frame, bounded by the chunk: " + biggest,
  );
  assertEquals(g.seen[0].bytes.length, body.length, "and the body still arrives whole");
});
