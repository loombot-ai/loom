// THE SIGNATURE CONTRACT, tested from the outside: what a page would do, and what must be refused.
//
// These generate REAL P-256 keys with WebCrypto rather than faking bytes, because the thing that can go
// wrong here is a mismatch between two WebCrypto implementations (the raw r||s signature form, the hash,
// the curve) and a hand-made fixture would hide exactly that.

import { assertEquals } from "@std/assert";
import { b64urlDecode, b64urlEncode } from "../loombot/b64.ts";
import {
  DEVICE_SIG_PREFIX,
  signedBytes,
  signedMessage,
  verifyDeviceSignature,
} from "../loombot/device_auth.ts";

const ID = "3f9a2c1e";

async function keypair(curve = "P-256", hash = "SHA-256", extractable = true) {
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: curve }, extractable, [
    "sign",
    "verify",
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey));
  return {
    privateKey: kp.privateKey,
    pub: b64urlEncode(spki),
    sign: async (msg: string) =>
      b64urlEncode(
        new Uint8Array(
          await crypto.subtle.sign(
            { name: "ECDSA", hash },
            kp.privateKey,
            new TextEncoder().encode(msg),
          ),
        ),
      ),
  };
}

Deno.test("a device signature: the exact bytes are the contract, so they are pinned here", () => {
  assertEquals(DEVICE_SIG_PREFIX, "loombot-device-v1");
  assertEquals(signedMessage("3f9a2c1e", "abc-_"), "loombot-device-v1:3f9a2c1e:abc-_");
  const bytes = signedBytes("3f9a2c1e", "abc-_");
  assertEquals(
    bytes,
    new TextEncoder().encode("loombot-device-v1:3f9a2c1e:abc-_"),
    "UTF-8 of the message, nothing else",
  );
  for (const b of bytes) {
    assertEquals(
      [0x20, 0x0a, 0x09, 0x0d].includes(b),
      false,
      "no whitespace anywhere in what is signed",
    );
  }
});

Deno.test("a device signature: the right signature over the right nonce is accepted", async () => {
  const dev = await keypair();
  const sig = await dev.sign(signedMessage(ID, "n1"));
  assertEquals(await verifyDeviceSignature({ pub: dev.pub, deviceId: ID, nonce: "n1", sig }), true);
  assertEquals(b64urlDecode(sig).length, 64, "and it really is the raw r||s form WebCrypto uses");
});

Deno.test("a device signature: anything else is refused, and nothing throws", async () => {
  const dev = await keypair();
  const other = await keypair();
  const sig = await dev.sign(signedMessage(ID, "n1"));
  const bad = {
    "the signature of another device": { pub: other.pub, deviceId: ID, nonce: "n1", sig },
    "another nonce": { pub: dev.pub, deviceId: ID, nonce: "n2", sig },
    "another device id": { pub: dev.pub, deviceId: "deadbeef", nonce: "n1", sig },
    "a signature over the wrong string": {
      pub: dev.pub,
      deviceId: ID,
      nonce: "n1",
      sig: await dev.sign("something else"),
    },
    "a flipped byte in the signature": {
      pub: dev.pub,
      deviceId: ID,
      nonce: "n1",
      sig: (() => {
        const raw = b64urlDecode(sig);
        raw[0] = raw[0] ^ 0x01;
        return b64urlEncode(raw);
      })(),
    },
    "a signature truncated by one byte": {
      pub: dev.pub,
      deviceId: ID,
      nonce: "n1",
      sig: b64urlEncode(b64urlDecode(sig).slice(0, 63)),
    },
    "an empty signature": { pub: dev.pub, deviceId: ID, nonce: "n1", sig: "" },
    "a signature that is not base64url": {
      pub: dev.pub,
      deviceId: ID,
      nonce: "n1",
      sig: "not base64!!!",
    },
    "an empty nonce": { pub: dev.pub, deviceId: ID, nonce: "", sig },
    "a nonce that is not base64url": { pub: dev.pub, deviceId: ID, nonce: "a b", sig },
    "a public key that is garbage": { pub: "!!!", deviceId: ID, nonce: "n1", sig },
    "an empty public key": { pub: "", deviceId: ID, nonce: "n1", sig },
  };
  for (const [why, opts] of Object.entries(bad)) {
    assertEquals(await verifyDeviceSignature(opts), false, "refused: " + why);
  }
});

Deno.test("a device signature: a key of another curve or hash verifies nothing, however valid it is", async () => {
  const p384 = await keypair("P-384");
  const sig384 = await p384.sign(signedMessage(ID, "n1"));
  assertEquals(
    await verifyDeviceSignature({ pub: p384.pub, deviceId: ID, nonce: "n1", sig: sig384 }),
    false,
    "not a P-256 device",
  );
  const sha384 = await keypair("P-256", "SHA-384");
  const sigSha384 = await sha384.sign(signedMessage(ID, "n1"));
  assertEquals(
    await verifyDeviceSignature({ pub: sha384.pub, deviceId: ID, nonce: "n1", sig: sigSha384 }),
    false,
    "the hash is pinned to SHA-256",
  );
  // A private key handed in where a public one belongs: not a mistake worth a special case, just false.
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const pkcs8 = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey)));
  assertEquals(
    await verifyDeviceSignature({ pub: pkcs8, deviceId: ID, nonce: "n1", sig: sig384 }),
    false,
    "a private blob is not a public key",
  );
});

Deno.test("a device signature: a NON-EXTRACTABLE key, which is what a page actually makes, works", async () => {
  // The page generates the key with extractable: false, so the raw private bytes cannot be read out even
  // by the script that made it. That is the property the design rests on, so the verifier is tested
  // against a key of exactly that kind (its public half is exportable, the private half is not).
  const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const pub = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey)));
  const sig = b64urlEncode(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        kp.privateKey,
        signedBytes(ID, "n1"),
      ),
    ),
  );
  assertEquals(await verifyDeviceSignature({ pub, deviceId: ID, nonce: "n1", sig }), true);
  await crypto.subtle.exportKey("pkcs8", kp.privateKey).then(
    () => {
      throw new Error("a non-extractable key must not be exportable");
    },
    () => {},
  );
});
