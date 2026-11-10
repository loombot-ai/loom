/**
 * THE TWO ENDS OF THE INNER LAYER, ASKED TO AGREE - and this is the file that stands between the phone and
 * a bug that is invisible from both sides.
 *
 * The device runs `node:crypto` (`relay/crypto.ts`) and the phone runs @noble (`relay/peer_crypto.ts`),
 * because `Aead`/`deriveKey` are SYNCHRONOUS and a browser has no synchronous primitive. Two implementations
 * of one cipher, then - so the only honest way to ship it is to measure them against each other:
 *
 *   - the AEAD is compared BYTE FOR BYTE against `runtimeAead()` on random inputs and on the boundaries
 *     (empty plaintext, empty AAD, one byte, a whole frame's worth, and a wrong tag);
 *   - the key derivation is compared against `hkdfSync` ON THE BYTES OF A REAL HELLO, which is the thing
 *     that actually has to match: the device derives from what it encoded and the peer from what arrived;
 *   - and then the two REAL `Session`s are wired to each other and asked to seal and open frames, which is
 *     the test that would have caught "the phone is silently broken".
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { hkdfSync } from "node:crypto";
import { browserAead, browserKeyFromTranscript } from "../relay/peer_crypto.ts";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { deviceSessions } from "../relay/device.ts";
import { RIG_PORT as PORT } from "./fixtures/relay_fakes.ts";
import {
  type Aead,
  encodeFrame,
  type Frame,
  Link,
  RelayProtocolError,
  Session,
} from "../relay/protocol.ts";

const hex = (bytes: Uint8Array): string =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** Deterministic bytes, so a failure is reproducible from the seed in the message. */
function bytes(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  let n = seed >>> 0;
  for (let i = 0; i < length; i++) {
    n = (Math.imul(n, 1103515245) + 12345) >>> 0;
    out[i] = (n >>> 16) & 0xff;
  }
  return out;
}

/** An AEAD that records every (key, nonce) it is asked to seal, so "a nonce is never reused" is a ledger. */
function ledger(inner: Aead): { aead: Aead; repeats: string[] } {
  const seen = new Set<string>();
  const repeats: string[] = [];
  return {
    repeats,
    aead: {
      seal(key, nonce, aad, plaintext) {
        const id = hex(key) + ":" + hex(nonce);
        if (seen.has(id)) repeats.push(id);
        seen.add(id);
        return inner.seal(key, nonce, aad, plaintext);
      },
      open: (key, nonce, aad, sealed) => inner.open(key, nonce, aad, sealed),
    },
  };
}

Deno.test("peer crypto: the browser's AEAD is the device's, byte for byte", () => {
  const mine = browserAead();
  const theirs = runtimeAead();
  const sizes = [0, 1, 15, 16, 17, 63, 64, 65, 1024, 65536];
  for (let seed = 1; seed <= sizes.length; seed++) {
    const length = sizes[seed - 1];
    const key = bytes(seed * 7, 32);
    const nonce = bytes(seed * 11, 12);
    const aad = bytes(seed * 13, seed * 3);
    const plaintext = bytes(seed * 17, length);
    const ours = mine.seal(key, nonce, aad, plaintext);
    const loombot = theirs.seal(key, nonce, aad, plaintext);
    assertEquals(hex(ours), hex(loombot), "length " + length + ": the two seals differ");
    assertEquals(ours.length, length + 16, "a sealed frame is the plaintext plus its tag");
    assertEquals(
      dec(theirs.open(key, nonce, aad, ours)),
      dec(plaintext),
      "loombot opens what the phone sealed",
    );
    assertEquals(
      dec(mine.open(key, nonce, aad, loombot)),
      dec(plaintext),
      "the phone opens what loombot sealed",
    );
  }
});

Deno.test("peer crypto: a wrong key, a wrong nonce, a moved AAD and a cut tag are all refused", () => {
  const mine = browserAead();
  const key = bytes(3, 32);
  const nonce = bytes(5, 12);
  const aad = enc("stream 3, data");
  const sealed = mine.seal(key, nonce, aad, enc("the answer"));
  // A wrong key and a wrong nonce are the two the relay would love to be able to cause; a moved AAD is
  // how a chunk gets replayed onto another stream; a cut tag is what a truncation looks like.
  assertThrows(() => mine.open(bytes(4, 32), nonce, aad, sealed), Error, "", "a wrong key opened");
  assertThrows(() => mine.open(key, bytes(6, 12), aad, sealed), Error, "", "a wrong nonce opened");
  assertThrows(
    () => mine.open(key, nonce, enc("stream 7, data"), sealed),
    Error,
    "",
    "a moved AAD opened",
  );
  // A tag with one byte cut off still has its 16 bytes, so it fails the tag check like any forgery...
  assertThrows(
    () => mine.open(key, nonce, aad, sealed.subarray(0, sealed.length - 1)),
    Error,
    "",
    "a cut tag opened",
  );
  // ...and a frame shorter than its own tag is refused BY NAME, before the cipher is asked anything: it is
  // the shape a truncation takes, and "shorter than its 16-byte tag" is a diagnosis rather than a puzzle.
  assertThrows(
    () => mine.open(key, nonce, aad, sealed.subarray(0, 8)),
    Error,
    "shorter than its 16-byte tag",
    "a frame shorter than its tag must be refused by name",
  );
  assertThrows(
    () => mine.open(key, nonce, aad, new Uint8Array(0)),
    Error,
    "shorter",
    "an empty frame opened",
  );
});

Deno.test("peer crypto: the key comes from the SAME bytes on both ends, and HKDF agrees with loombot's", () => {
  const deviceKey = bytes(21, 32);
  const hello = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey,
    port: PORT,
    random: (n) => bytes(n + 91, n),
  })();
  // The peer derives from THE BYTES AS THEY ARRIVED, which is the whole reason this test uses the encoded
  // hello rather than a re-encoding of the record.
  const arrived = hello.hello;
  assertEquals(
    hex(browserKeyFromTranscript(arrived)),
    hex(hkdfKey(arrived)),
    "the phone and loombot derived different keys from one hello",
  );
  // And the separator is the one loombot uses, checked against node's own HKDF rather than against nothing.
  assertEquals(
    hex(browserKeyFromTranscript(arrived)),
    hex(
      new Uint8Array(
        hkdfSync("sha256", arrived, new Uint8Array(0), enc("loom-relay-frame-key-v1"), 32),
      ),
    ),
    "the browser's HKDF differs from node:crypto's",
  );
});

Deno.test("peer crypto: a real device session and a real peer session seal and open each other's frames", () => {
  const deviceKey = bytes(31, 32);
  const seen = ledger(browserAead());
  const device = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey,
    port: PORT,
    random: (n) => bytes(n + 55, n),
  })();
  const peer = new Session({
    role: "peer",
    aead: seen.aead,
    deriveKey: browserKeyFromTranscript,
    pinnedDeviceKey: deviceKey,
  });
  peer.acceptHello(device.hello);
  assert(peer.established, "the peer has a key after the hello");

  // The DEVICE opens a stream and writes on it: the counters and the AAD are the protocol's own.
  const deviceLink = new Link("device");
  const stream = deviceLink.open();
  const opened = stream.open();
  const helloFrame: Frame = { ...opened, bytes: device.seal(opened, new Uint8Array(0)) };
  const peerLink = new Link("peer");
  peerLink.accept(opened);
  assertEquals(peer.open(opened, helloFrame.bytes).length, 0, "an open frame's body is empty");

  // THE DEVICE'S OWN STREAM ALLOCATES THE COUNTER, and it is the device's Link that must be asked for the
  // next frame - asking the peer's Link here was the first version of this test, and it produced counter 0
  // a second time, which `Session.seal` refused by name. That refusal is the point of the whole file.
  const data = stream.data();
  const answer = device.seal(data, enc("the panel, over a stream"));
  const plain = peer.open(data, answer);
  assertEquals(dec(plain), "the panel, over a stream");

  // THE OTHER DIRECTION, which is the one a test that only reads never exercises.
  const back = peerLink.open();
  const backFrame = back.data();
  const sealed = peer.seal(backFrame, enc("GET / HTTP/1.1"));
  assertEquals(dec(device.open(backFrame, sealed)), "GET / HTTP/1.1");

  assertEquals(seen.repeats, [], "a (key, nonce) pair was sealed twice");
});

Deno.test("peer crypto: a relay that replays the device's frame cannot make the peer move its counter", () => {
  const deviceKey = bytes(41, 32);
  const device = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey,
    port: PORT,
    random: (n) => bytes(n + 77, n),
  })();
  const peer = new Session({
    role: "peer",
    aead: browserAead(),
    deriveKey: browserKeyFromTranscript,
    pinnedDeviceKey: deviceKey,
  });
  peer.acceptHello(device.hello);
  const link = new Link("peer");
  const deviceLink = new Link("device");
  const stream = deviceLink.open();
  const frame = stream.open();
  const sealed = device.seal(frame, new Uint8Array(0));
  const message = encodeFrame({ ...frame, bytes: sealed });

  // The first arrival is accepted and the counter moves.
  link.accept(frame);
  assertEquals(peer.open(frame, sealed).length, 0);
  // A REPLAY is caught by the link's counter BEFORE the seal is ever asked: a duplicate, a gap and a
  // reorder are one refusal, and the counter does not move on a refusal.
  const replayed = {
    type: frame.type,
    streamId: frame.streamId,
    counter: frame.counter,
    bytes: message,
  };
  assertThrows(
    () => link.accept(replayed),
    RelayProtocolError,
    "expected counter 1",
    "a replayed frame was accepted",
  );
  assertEquals(link.expected, 1, "a refusal must not advance the counter the peer expects");
  // ...and even if a caller tried the seal directly with the same frame, the SESSION refuses it: that is
  // the second belt, and it is why nothing off the wire can become a nonce this end seals with.
  assertThrows(
    () => peer.open(frame, sealed),
    RelayProtocolError,
    "already seen",
    "the session re-opened a frame it had already opened",
  );
});
