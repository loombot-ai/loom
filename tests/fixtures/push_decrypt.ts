/**
 * RFC 8291, THE RECEIVING END, WRITTEN FROM THE SPEC - the independent implementation the push
 * tests judge with (card t20261025-042734-8733). It shares NOTHING with `loomd/push_web.ts`: the
 * header is parsed by hand, the ECDH runs the other way, the two chained HKDFs are spelled in the
 * other direction, and the padding delimiter is checked rather than assumed. If this opens a body,
 * a browser can too - and if `push_web.ts` and this file ever agree on a fault, the byte-equivalence
 * test against `http_ece` (`tests/loomd_push_test.ts`) is the judge that does not share a hand with
 * either.
 */
import { assertEquals } from "@std/assert";
import { b64urlToBytes, bytesToB64url } from "../../loomd/push_web.ts";

/** A view over a real ArrayBuffer: WebCrypto's BufferSource refuses one that might be shared. */
export type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

export function joinBytes(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** ONE SUBSCRIBING BROWSER, as far as a server can see: its key pair, and the two halves it hands over. */
export async function aBrowser() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  ) as CryptoKeyPair;
  const p256dh = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    pair,
    auth,
    keys: { p256dh: bytesToB64url(p256dh), auth: bytesToB64url(auth) },
  };
}

/** A VAPID key pair, made per test: a key in this repository would be a key in a repository. */
export async function aVapidKey() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  ) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    verifier: pair.publicKey,
    jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } as JsonWebKey,
  };
}

export interface Browser {
  pair: CryptoKeyPair;
  auth: Uint8Array<ArrayBuffer>;
  keys: { p256dh: string; auth: string };
}

/**
 * Open one aes128gcm record with the SUBSCRIPTION's own private key, and assert the three things
 * every record must be while doing it: the 0x02 delimiter last, a 4096 record size, and a 65-byte
 * uncompressed P-256 sender key.
 */
export async function decrypt(body: Uint8Array, browser: Browser): Promise<Bytes> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0, false);
  const idLength = body[20];
  const asPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  const uaPublic = b64urlToBytes(browser.keys.p256dh);
  const asKey = await crypto.subtle.importKey(
    "raw",
    asPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey }, browser.pair.privateKey, 256),
  );
  const ikm = await hkdf(
    browser.auth,
    shared,
    joinBytes(encoder.encode("WebPush: info"), new Uint8Array([0]), uaPublic, asPublic),
    32,
  );
  // THE NUL IS PART OF THE SPEC, not house style: RFC 8291 section 3.4 spells
  // `cek_info = "Content-Encoding: aes128gcm" || 0x00`. The spike's first decryptor left it off
  // exactly as the encryptor it was judging did, which is how a broken body passed a round trip.
  const cek = await hkdf(
    salt,
    ikm,
    joinBytes(encoder.encode("Content-Encoding: aes128gcm"), new Uint8Array([0])),
    16,
  );
  const nonce = await hkdf(
    salt,
    ikm,
    joinBytes(encoder.encode("Content-Encoding: nonce"), new Uint8Array([0])),
    12,
  );
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, key, ciphertext),
  );
  assertEquals(plain[plain.length - 1], 2, "the record does not end with the 0x02 delimiter");
  assertEquals(recordSize, 4096);
  assertEquals(
    asPublic.length,
    65,
    "the sender's ephemeral key is not an uncompressed P-256 point",
  );
  return plain.slice(0, -1);
}
