// A LEASE IS A CONTRACT BETWEEN TWO PROGRAMS THAT NEVER MEET (the issuer signs it where the private key is, the
// relay Worker verifies it with a public key compiled into itself), so this file pins its VALUES - the exact wire
// string one key produces for one statement. A format that changed quietly on one side would pass every test
// written against that side alone and refuse every honest device in production.
//
// THE NEGATIVE VECTOR IS THE POINT OF THE SECOND CONSTANT: `WIRE_OTHER_ACCOUNT` carries the SAME signature over a
// payload with one character of the account changed, so a verifier that forgot to check the signature, or checked
// the wrong bytes, would accept a lease nobody signed.
//
// WHERE THE WORKER HALF IS PROVEN: `relay/worker/dev_check.ts`, the rig that runs the real runtime, because Deno
// WebCrypto and workerd WebCrypto are not the same implementation (library:
// `proving-a-webcrypto-primitive-in-workerd`, whose probe measured both halves of this format).
import { assert, assertEquals } from "@std/assert";
import {
  LEASE_PREFIX,
  leaseOffered,
  parseLease,
  usableLease,
  verifyLease,
} from "../relay/lease.ts";
import { signLease } from "../relay/lease_issue.ts";

/** A fixed key, so the wire string below is a value and not a shape. */
const JWK = JSON.parse(
  '{"kty":"OKP","crv":"Ed25519","d":"IdV4j1GAjNK4tRKBEjkidD6L2W2rGkwSa1-TFRgYW10","x":"O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY","key_ops":["sign"],"ext":true}',
) as JsonWebKey;
const PUBLIC_KEY = "O94iMfeTCyPdP5tT7dsvVYUIbUCH8t9B4TxPJG-00lY";
const DEVICE = "0ff668d0c0946256c4282fc6ca7af3cd";
const OTHER_DEVICE = "ffffffffffffffffffffffffffffffff";
const EXP = 1800000000000;
const LEASE = { account: "acct-A", deviceId: DEVICE, exp: EXP };
const WIRE =
  "loom-lease.v1.eyJ2IjoidjEiLCJhY2NvdW50IjoiYWNjdC1BIiwiZGV2aWNlSWQiOiIwZmY2NjhkMGMwOTQ2MjU2YzQyODJmYzZjYTdhZjNjZCIsImV4cCI6MTgwMDAwMDAwMDAwMH0.RJ2fQKjSWx3wsrdUGeHOsQ_9GeXzfE4FVRcbfbQL9UUT4wjSfDptKVKURkLfmOdNpGvoqiyFPON2WayeneiTBA";
const WIRE_OTHER_ACCOUNT =
  "loom-lease.v1.eyJ2IjoidjEiLCJhY2NvdW50IjoiYWNjdC1CIiwiZGV2aWNlSWQiOiIwZmY2NjhkMGMwOTQ2MjU2YzQyODJmYzZjYTdhZjNjZCIsImV4cCI6MTgwMDAwMDAwMDAwMH0.RJ2fQKjSWx3wsrdUGeHOsQ_9GeXzfE4FVRcbfbQL9UUT4wjSfDptKVKURkLfmOdNpGvoqiyFPON2WayeneiTBA";

Deno.test("lease: the wire for one key is this exact string, forever", async () => {
  assertEquals(await signLease(JWK, LEASE), WIRE);
  assertEquals(WIRE.startsWith(LEASE_PREFIX), true);
});

Deno.test("lease: it verifies offline with the public key alone, and says what it says", async () => {
  const seen = await verifyLease(PUBLIC_KEY, WIRE, DEVICE, EXP - 1);
  assertEquals(seen, LEASE);
  assertEquals(parseLease(WIRE)?.fields, LEASE);
});

Deno.test("lease: A TAMPERED PAYLOAD FAILS, signature or not", async () => {
  assertEquals(await verifyLease(PUBLIC_KEY, WIRE_OTHER_ACCOUNT, DEVICE, EXP - 1), null);
  assertEquals(
    await verifyLease(PUBLIC_KEY, WIRE_OTHER_ACCOUNT, DEVICE, 0),
    null,
    "and not by accident of expiry",
  );
});

Deno.test("lease: one device lease is not another device lease", async () => {
  assertEquals(await verifyLease(PUBLIC_KEY, WIRE, OTHER_DEVICE, EXP - 1), null);
});

Deno.test("lease: an expired one is no lease at all, and the boundary is exact", async () => {
  assertEquals(
    await verifyLease(PUBLIC_KEY, WIRE, DEVICE, EXP - 1),
    LEASE,
    "one millisecond before it lives",
  );
  assertEquals(await verifyLease(PUBLIC_KEY, WIRE, DEVICE, EXP), null, "at the instant it dies");
  assertEquals(await verifyLease(PUBLIC_KEY, WIRE, DEVICE, EXP + 1), null);
});

Deno.test("lease: junk is null, not an exception - the relay feeds this a stranger bytes", async () => {
  const junk = [
    "",
    "loom-lease.",
    "loom-lease.v1",
    "loom-lease.v1.a",
    "loom-lease.v1.a.b",
    "loom-lease.v2.a.b",
    "loom-lease.v1.!!!.!!!",
    WIRE.slice(0, -1),
    WIRE + "A",
    LEASE_PREFIX + WIRE,
    WIRE.replace("v1", "v2"),
  ];
  for (const j of junk) {
    assertEquals(await verifyLease(PUBLIC_KEY, j, DEVICE, 0), null, JSON.stringify(j.slice(0, 40)));
  }
  assert(junk.every((j) => parseLease(j) === null));
});

Deno.test("lease: another key signature is refused, and no configured key refuses everybody", async () => {
  const other = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const otherJwk = await crypto.subtle.exportKey("jwk", other.privateKey);
  const foreign = await signLease(otherJwk, LEASE);
  assert(foreign !== WIRE);
  assertEquals(await verifyLease(PUBLIC_KEY, foreign, DEVICE, 0), null);
  assertEquals(
    await verifyLease(undefined, WIRE, DEVICE, 0),
    null,
    "a deployment that forgot its key admits nobody",
  );
  assertEquals(await verifyLease("not-a-key", WIRE, DEVICE, 0), null);
});

Deno.test("lease: it is found in a subprotocol list, and only it", () => {
  assertEquals(leaseOffered("loom-relay.2, loom-admit.abc, " + WIRE), WIRE);
  assertEquals(leaseOffered(WIRE + ",loom-relay.2"), WIRE);
  assertEquals(leaseOffered("loom-relay.2"), null);
  assertEquals(leaseOffered(null), null);
});

/**
 * WHICH LEASE A CLIENT MAY OFFER is a client-side sanity rule, and this test says where it stops: a lease
 * with a tampered payload PASSES it, because a client has no public key and the signature is the relay's
 * business. What it protects is the common case - a stale file, or a statement for a machine that is not this
 * one - so that neither the laptop nor the phone offers something it already knows will be refused.
 */
Deno.test("lease: what a client may offer is the device id and the clock, and NOT a signature check", () => {
  assertEquals(usableLease(WIRE, DEVICE, EXP - 1), WIRE);
  assertEquals(usableLease(WIRE, OTHER_DEVICE, EXP - 1), null, "a lease names one device");
  assertEquals(usableLease(WIRE, DEVICE, EXP), null, "the instant it dies, it is not offered");
  assertEquals(usableLease(null, DEVICE, 0), null);
  assertEquals(usableLease(undefined, DEVICE, 0), null);
  assertEquals(usableLease("", DEVICE, 0), null);
  assertEquals(usableLease("not a lease", DEVICE, 0), null);
  assertEquals(usableLease(LEASE_PREFIX, DEVICE, 0), null);
  assertEquals(
    usableLease(WIRE_OTHER_ACCOUNT, DEVICE, 0),
    WIRE_OTHER_ACCOUNT,
    "A TAMPERED PAYLOAD PASSES HERE ON PURPOSE: the relay is where the signature is checked",
  );
});
