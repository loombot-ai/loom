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
  CLIENT_PREFIX,
  clientLeaseOffered,
  LEASE_PREFIX,
  leaseOffered,
  parseClientLease,
  parseLease,
  usableClientLease,
  usableLease,
  verifyClientLease,
  verifyLease,
} from "../relay/lease.ts";
import { signClientLease, signLease } from "../relay/lease_issue.ts";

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

// --- THE PHONE'S LEASE: the same key, the same shape, a second prefix and one more field ---------------

/**
 * THE SAME KEY SIGNS BOTH KINDS, so the second vector is what holds the second FORMAT: `clientId` is inside
 * the signed bytes (change it and the wire changes), the prefix is the only thing that says which kind this
 * is, and the relay and the account have to agree on both down to the byte. The account carries its own copy
 * of the writer and pins ITSELF to these two strings (`apps/loom-account/tests/lease_vector_test.ts`), which
 * is what makes a drift between the two repositories a failing test rather than a refused phone.
 */
const CLIENT_ID = "cl-7f3a91";
const CLIENT = { account: "acct-A", deviceId: DEVICE, exp: EXP, clientId: CLIENT_ID };
const CLIENT_WIRE: string =
  "loom-client.v1.eyJ2IjoidjEiLCJhY2NvdW50IjoiYWNjdC1BIiwiZGV2aWNlSWQiOiIwZmY2NjhkMGMwOTQ2MjU2YzQyODJmYzZjYTdhZjNjZCIsImV4cCI6MTgwMDAwMDAwMDAwMCwiY2xpZW50SWQiOiJjbC03ZjNhOTEifQ.rNIlQoLefYNUk8yiiV3y9tqm781foamSb_9tU-kKZoAicGDNdJXlC8b7Zzj6AFvn68am_bv2XhTkVXHqscShBg";
const CLIENT_WIRE_OTHER_CLIENT: string =
  "loom-client.v1.eyJ2IjoidjEiLCJhY2NvdW50IjoiYWNjdC1BIiwiZGV2aWNlSWQiOiIwZmY2NjhkMGMwOTQ2MjU2YzQyODJmYzZjYTdhZjNjZCIsImV4cCI6MTgwMDAwMDAwMDAwMCwiY2xpZW50SWQiOiJjbC04ZTAxYjIifQ.rmrD6CtcAqp8HhSlIhRZ6rCGhzFAl4L4h8zBzQ2r9IOmKj2woLK3G2STeR1TbRjg2deNcMoFxV6ErQJQTK2wAQ";

Deno.test("client lease: the wire for one key is this exact string, forever", async () => {
  assertEquals(await signClientLease(JWK, CLIENT), CLIENT_WIRE);
  assertEquals(CLIENT_WIRE.startsWith(CLIENT_PREFIX), true);
  assertEquals(CLIENT_WIRE.startsWith(LEASE_PREFIX), false, "and it is not a machine lease");
  // THE ONE FIELD THE MACHINE'S FORMAT DOES NOT HAVE IS SIGNED, not merely carried: a phone's id that a
  // holder could swap would be a phone nobody could revoke.
  assert(CLIENT_WIRE_OTHER_CLIENT !== CLIENT_WIRE);
  assertEquals(
    await signClientLease(JWK, { ...CLIENT, clientId: "cl-8e01b2" }),
    CLIENT_WIRE_OTHER_CLIENT,
  );
});

Deno.test("client lease: the signature is the SAME KEY's, checked offline, and it says what it says", async () => {
  assertEquals(await verifyClientLease(PUBLIC_KEY, CLIENT_WIRE, DEVICE, EXP - 1), CLIENT);
  assertEquals(parseClientLease(CLIENT_WIRE)?.fields, CLIENT);
});

Deno.test("client lease: AN EXPIRED ONE IS NO LEASE, and the boundary is exact", async () => {
  assertEquals(await verifyClientLease(PUBLIC_KEY, CLIENT_WIRE, DEVICE, EXP - 1), CLIENT);
  assertEquals(
    await verifyClientLease(PUBLIC_KEY, CLIENT_WIRE, DEVICE, EXP),
    null,
    "at the instant it dies",
  );
  assertEquals(await verifyClientLease(PUBLIC_KEY, CLIENT_WIRE, DEVICE, EXP + 1), null);
  assertEquals(
    usableClientLease(CLIENT_WIRE, DEVICE, EXP),
    null,
    "and a client does not offer it either",
  );
});

Deno.test("client lease: A PHONE'S LEASE NAMES ONE DEVICE, and is useless on another", async () => {
  assertEquals(await verifyClientLease(PUBLIC_KEY, CLIENT_WIRE, OTHER_DEVICE, EXP - 1), null);
  assertEquals(usableClientLease(CLIENT_WIRE, OTHER_DEVICE, EXP - 1), null);
  assertEquals(usableClientLease(CLIENT_WIRE, DEVICE, EXP - 1), CLIENT_WIRE);
});

Deno.test("client lease: THE WRONG PREFIX IS REFUSED BOTH WAYS, and that is the whole split", async () => {
  // A machine lease is not a way into a phone's path, and a phone's lease is not a way into /device. Both
  // are signed by the same key and both are perfectly valid statements - the PREFIX is what says which door
  // each one opens, so neither verifier may accept the other's wire.
  assertEquals(
    await verifyClientLease(PUBLIC_KEY, WIRE, DEVICE, EXP - 1),
    null,
    "a machine lease as a client",
  );
  assertEquals(
    await verifyLease(PUBLIC_KEY, CLIENT_WIRE, DEVICE, EXP - 1),
    null,
    "a client lease as a machine",
  );
  assertEquals(parseClientLease(WIRE), null);
  assertEquals(parseLease(CLIENT_WIRE), null);
  assertEquals(clientLeaseOffered("loom-relay.2, " + CLIENT_WIRE), CLIENT_WIRE);
  assertEquals(
    leaseOffered("loom-relay.2, " + CLIENT_WIRE),
    null,
    "the machine reader picks its own prefix only",
  );
  assertEquals(
    clientLeaseOffered("loom-relay.2, " + WIRE),
    null,
    "and the client reader picks its own only",
  );
  assertEquals(leaseOffered("loom-relay.2"), null);
  assertEquals(clientLeaseOffered(null), null);
  // One of each in one handshake: each path gets its own, and neither is the other.
  const both = "loom-relay.2, " + CLIENT_WIRE + ", " + WIRE;
  assertEquals(clientLeaseOffered(both), CLIENT_WIRE);
  assertEquals(leaseOffered(both), WIRE);
});

Deno.test("client lease: junk is null, and a lease with NO clientId is refused at the reader", async () => {
  const junk = [
    "",
    CLIENT_PREFIX,
    CLIENT_PREFIX + "v1",
    CLIENT_PREFIX + "v1.a",
    CLIENT_PREFIX + "v1.a.b",
    CLIENT_PREFIX + "v2.a.b",
    CLIENT_PREFIX + "v1.!!!.!!!",
    CLIENT_WIRE.slice(0, -1),
    CLIENT_WIRE + "A",
    CLIENT_PREFIX + CLIENT_WIRE,
    CLIENT_WIRE.replace("v1", "v2"),
  ];
  for (const j of junk) {
    assertEquals(
      await verifyClientLease(PUBLIC_KEY, j, DEVICE, 0),
      null,
      JSON.stringify(j.slice(0, 46)),
    );
    assertEquals(parseClientLease(j), null, JSON.stringify(j.slice(0, 46)));
  }
  // `clientId` IS WHAT A PHONE IS REVOKED BY, so one that is empty is a phone with no off switch. The
  // issuer never makes one - and the READER refuses it rather than trusting that.
  const empty = await signClientLease(JWK, { ...CLIENT, clientId: "" });
  assertEquals(parseClientLease(empty), null);
  assertEquals(await verifyClientLease(PUBLIC_KEY, empty, DEVICE, 0), null);
  // A CLIENT LEASE FROM ANOTHER KEY IS NOT A CLIENT LEASE EITHER.
  const other = await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const foreign = await signClientLease(
    await crypto.subtle.exportKey("jwk", other.privateKey),
    CLIENT,
  );
  assertEquals(await verifyClientLease(PUBLIC_KEY, foreign, DEVICE, 0), null);
  assertEquals(
    await verifyClientLease(undefined, CLIENT_WIRE, DEVICE, 0),
    null,
    "no configured key, no leases",
  );
});
