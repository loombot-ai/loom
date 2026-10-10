// THE RUNTIME'S OWN CHACHA20-POLY1305 AND HKDF, behind the interfaces `protocol.ts` injects.
//
// Slice one refused to hand-roll either primitive and said why: the one piece of this design that cannot
// be checked by reading it is the cipher, and a second implementation of it is the thing that must not
// exist. It also said where they come from - "ChaCha20-Poly1305 arrives from the runtime" - and this is
// that: `node:crypto`, which Deno ships and which `loom/shown.ts` already uses for a hash. Nothing here is
// an algorithm; it is the plumbing an algorithm needs, and the nonce and the AAD - the parts that actually
// go wrong - are still built by `protocol.ts` and passed in.
//
// WHY SYNCHRONOUS MATTERS. `Aead.seal`/`open` are synchronous, so `crypto.subtle` (which is async, and which
// Deno supports ChaCha20-Poly1305 in) cannot satisfy them. `node:crypto`'s `createCipheriv` can, and it is
// the same primitive from the same runtime rather than a copy of it.
import { createCipheriv, createDecipheriv, hkdfSync } from "node:crypto";
import type { Aead } from "./protocol.ts";

/** The tag ChaCha20-Poly1305 appends, and the length `Aead.open` must find at the end of a sealed frame. */
export const TAG_BYTES = 16;

/** A 32-byte key and a 12-byte nonce, which is what the primitive takes and what `frameNonce` makes. */
export const KEY_BYTES = 32;

/** What the key is derived FOR: a domain separator, so this key is not the key of some other use of HKDF. */
const KEY_INFO = new TextEncoder().encode("loom-relay-frame-key-v1");

function bytes(view: Uint8Array): Uint8Array {
  // A copy on the way in and out: `node:crypto` may hand back a Buffer view over shared memory, and a
  // caller that keeps this end's ciphertext must not be holding a window that a later call can rewrite.
  return new Uint8Array(view);
}

/** One sealed frame's bytes: the ciphertext with its 16-byte tag appended, which is what `Aead` promises. */
export function runtimeAead(): Aead {
  return {
    seal(key, nonce, aad, plaintext) {
      const cipher = createCipheriv("chacha20-poly1305", key, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(aad, { plaintextLength: plaintext.length });
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return bytes(Buffer.concat([body, cipher.getAuthTag()]));
    },
    open(key, nonce, aad, sealed) {
      if (sealed.length < TAG_BYTES) {
        // A named refusal rather than a slice of a negative length: a frame shorter than its own tag is
        // the shape a truncation takes, and `Session.open` turns this into SESSION_TAG with the stream named.
        throw new Error("a sealed frame is shorter than its " + TAG_BYTES + "-byte tag");
      }
      const body = sealed.subarray(0, sealed.length - TAG_BYTES);
      const tag = sealed.subarray(sealed.length - TAG_BYTES);
      const decipher = createDecipheriv("chacha20-poly1305", key, nonce, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(aad, { plaintextLength: body.length });
      decipher.setAuthTag(tag);
      // `final()` is where a wrong tag, a moved chunk or a foreign key is refused, and it THROWS: the
      // caller (`Session.open`) is the one that turns it into a SESSION_TAG refusal with a stream id.
      return bytes(Buffer.concat([decipher.update(body), decipher.final()]));
    },
  };
}

/**
 * THE KEY, FROM THE HANDSHAKE'S TRANSCRIPT.
 *
 * Both ends derive it from the hello's own bytes - the device from the encoding it made, the peer from the
 * bytes as they arrived - so a relay that changed one byte of the hello changes the key on both ends at
 * once and every frame fails its tag. That is the whole of what a key derivation can do until the DH lands;
 * it is a separation, not yet a secret shared, and `protocol.ts` says the same thing where it injects this.
 */
export function hkdfKey(transcript: Uint8Array): Uint8Array {
  return new Uint8Array(hkdfSync("sha256", transcript, new Uint8Array(0), KEY_INFO, KEY_BYTES));
}
