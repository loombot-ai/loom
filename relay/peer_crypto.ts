// THE BROWSER'S HALF OF THE TWO PRIMITIVES, and the reason it exists is one sentence in `crypto.ts`.
//
// `Aead.seal`/`open` are SYNCHRONOUS and so is `deriveKey`, because `Session` calls them from inside
// `seal`/`acceptHello` - and the whole of the nonce discipline (which counter this end is up to, which
// handshake nonces it has seen) is state that a synchronous method updates. WebCrypto has ChaCha20-Poly1305
// and SHA-256, but it is ASYNC ONLY, so `crypto.subtle` cannot satisfy the interface the protocol injects.
// On loombot's side `node:crypto` can and `crypto.ts` uses it; a browser has no synchronous primitive at all.
//
// SO THE CHOICE IS: an audited JavaScript implementation, or ASYNC FRAMES. Async would mean the peer's frame
// path could not use `Session` - the one place that owns "a counter off the wire never becomes a nonce this
// end seals under" - and would have to reimplement it. That is the thing `protocol.ts` is written to make
// impossible, so the peer keeps the synchronous path and takes the primitives from @noble, which is audited,
// pure JavaScript FOR EXACTLY THIS REASON (WebCrypto's asynchrony), and byte-for-byte the same primitive:
// `tests/relay_peer_crypto_test.ts` compares it against `node:crypto` - the implementation loombot itself
// runs - on RFC 8439's vectors AND on random inputs, and drives a real `Session` at each end.
//
// A HANDSHAKE TRANSCRIPT IS IN HERE, so the two derivations must agree exactly: the device derives the key
// from the hello it encoded, the peer from the bytes as they arrived (`Session.acceptHello`), and a
// different HKDF would make every frame fail its tag with no way to tell why.
import { ADMISSION_TOKEN_BYTES, admissionInfoFor, DEVICE_ID_HEX_DIGITS } from "./admission.ts";
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import type { Aead } from "./protocol.ts";

/** The tag ChaCha20-Poly1305 appends. The same 16 bytes `crypto.ts` names, for the same reason. */
export const BROWSER_TAG_BYTES = 16;

/** A 32-byte key. The same width `crypto.ts` derives. */
export const BROWSER_KEY_BYTES = 32;

/** The domain separator, SPELT THE SAME BYTES as `crypto.ts`'s `KEY_INFO`: a different one is a different key. */
const KEY_INFO = new TextEncoder().encode("loom-relay-frame-key-v1");

/**
 * THE AEAD, as `crypto.ts`'s `runtimeAead()` is: ciphertext with the tag appended, and `open` THROWS on
 * anything that does not authenticate (a wrong key, a moved chunk, a cut frame).
 *
 * A frame shorter than its own tag is refused by name here rather than left to the library: it is the shape
 * a truncation takes, `Session.open` turns the throw into SESSION_TAG naming the stream, and a message that
 * says "shorter than 16 bytes" is the difference between a diagnosis and a puzzle.
 */
export function browserAead(): Aead {
  return {
    seal(key, nonce, aad, plaintext) {
      return chacha20poly1305(key, nonce, aad).encrypt(plaintext);
    },
    open(key, nonce, aad, sealed) {
      if (sealed.length < BROWSER_TAG_BYTES) {
        throw new Error("a sealed frame is shorter than its " + BROWSER_TAG_BYTES + "-byte tag");
      }
      return chacha20poly1305(key, nonce, aad).decrypt(sealed);
    },
  };
}

/**
 * THE KEY, FROM THE HANDSHAKE'S TRANSCRIPT - the peer's mirror of `hkdfKey`.
 *
 * The peer is the side that derives from the bytes AS THEY ARRIVED, so this is the function that decides
 * whether the phone and the laptop are speaking the same language. It is deliberately the same five
 * arguments in the same order as `hkdfSync("sha256", transcript, salt, info, length)` in `crypto.ts`.
 */
export function browserKeyFromTranscript(transcript: Uint8Array): Uint8Array {
  return hkdf(sha256, transcript, new Uint8Array(0), KEY_INFO, BROWSER_KEY_BYTES);
}

/**
 * THE DEVICE ID A KEY MAKES, SYNCHRONOUSLY - and it is here, beside the other synchronous primitive, for the
 * same reason: `admission.ts` derives the same value through `crypto.subtle`, which is ASYNC ONLY, and the
 * peer's hello is compared on the frame path (`Session.acceptHello`), where nothing can be awaited.
 *
 * SO THE PHONE CAN PIN BY ID RATHER THAN BY KEY, which is what lets it work without holding the device key at
 * all: its relay credential (a client lease) names one device, and this is how it checks that the device which
 * greeted it really is that one. A different device cannot pass - it would have to present a key whose hash is
 * this id.
 *
 * AND IT TAKES THE PORT (2026-11-10, card t20261110-214539-c416), because the id it mirrors is a SERVER's:
 * the hello carries the port the device serves on (`protocol.ts` `DeviceHello`, hello version 2), so the phone
 * is told it by the device it is checking rather than having to know it. A forger gains nothing from choosing
 * the port: the check is still `H(HKDF(key, info(port)))` equals an id it did not choose.
 *
 * THE TWO IMPLEMENTATIONS ARE PINNED TO EACH OTHER BY A TEST (`tests/relay_peer_crypto_test.ts`), on random
 * keys and on RFC 5869's, exactly as this file's HKDF is pinned to node's. The info string and both lengths
 * come from `admission.ts` so that only the PRIMITIVE can differ, never the rule.
 */
export function browserDeviceIdOfKey(deviceKey: Uint8Array, port: number): string | null {
  if (deviceKey.length !== 32) return null;
  const token = hkdf(
    sha256,
    deviceKey,
    new Uint8Array(0),
    admissionInfoFor(port),
    ADMISSION_TOKEN_BYTES,
  );
  let out = "";
  for (const byte of sha256(token)) out += byte.toString(16).padStart(2, "0");
  return out.slice(0, DEVICE_ID_HEX_DIGITS);
}
