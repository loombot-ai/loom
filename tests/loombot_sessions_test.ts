// THE SESSION TABLE AND THE NONCES, pinned where they can actually be wrong.
//
// Two of these assertions are the whole design (`loom-hq/docs/remote-access.md` section 3.3):
//
//  * THE ID IS NOWHERE IN THE TABLE. A session id is looked up by its sha256, so the table holds no
//    usable value - which is why dropping the signed-cookie proposal did not weaken anything.
//  * AN EXPIRED ID IS DELETED AS IT IS REFUSED, and revoking a device takes its live sessions with it in
//    the same process. "Runs out in fifteen minutes" and "gone the moment it is revoked" are the two
//    claims a session table is bought for; both are asserted here rather than assumed.

import { assertEquals, assertNotEquals } from "@std/assert";
import {
  newNonce,
  newSessionId,
  NONCE_TTL_MS,
  NonceTable,
  SESSION_TTL_MS,
  sessionKey,
  SessionTable,
} from "../loombot/sessions.ts";

function clock(start = 1000) {
  let at = start;
  return {
    now: () => at,
    set: (v: number) => {
      at = v;
    },
    advance: (ms: number) => {
      at += ms;
    },
  };
}

Deno.test("sessions: an id is stored as its sha256, and the id itself is nowhere in the table", async () => {
  const table = new SessionTable();
  const { id } = await table.mint("dev1");
  assertEquals(table.size, 1);
  assertEquals(table.storedKeys(), [await sessionKey(id)], "the stored key IS sha256 of the id");
  assertNotEquals(table.storedKeys()[0], id, "and it is not the id");
  assertEquals((await table.verify(id))?.deviceId, "dev1", "the id finds its device");
  assertEquals(await table.verify(id + "x"), null, "a different id finds nothing");
  assertEquals(await table.verify(""), null, "and neither does an empty one");
});

Deno.test("sessions: an id expires, and the refusal is also the deletion", async () => {
  const c = clock();
  const table = new SessionTable({ now: c.now });
  const { id, expiresAt } = await table.mint("dev1");
  assertEquals(expiresAt, c.now() + SESSION_TTL_MS, "the lifetime is the documented one");
  c.set(expiresAt - 1);
  assertEquals((await table.verify(id))?.deviceId, "dev1", "still good one millisecond before");
  c.set(expiresAt);
  assertEquals(await table.verify(id), null, "dead AT the instant it expires, not a moment later");
  assertEquals(table.size, 0, "and refusing it deleted it: nothing accumulates");
});

Deno.test("sessions: revoking a device takes its live sessions with it, at once", async () => {
  const table = new SessionTable();
  const phone = (await table.mint("dev1")).id;
  const otherTab = (await table.mint("dev1")).id;
  const tablet = (await table.mint("dev2")).id;
  assertEquals(table.size, 3, "a device may hold more than one session: two tabs are two sockets");
  assertEquals(table.revokeDevice("dev1"), 2, "both of the phone own sessions go");
  assertEquals(await table.verify(phone), null);
  assertEquals(await table.verify(otherTab), null);
  assertEquals(
    (await table.verify(tablet))?.deviceId,
    "dev2",
    "and nobody else session is touched",
  );
  assertEquals(
    table.revokeDevice("nosuchdevice"),
    0,
    "revoking something that is not there kills nothing",
  );
  assertEquals(table.revokeAll(), 1, "the last exit: revoke everything");
  assertEquals(table.size, 0);
});

Deno.test("sessions: sweep drops what has expired and keeps what has not", async () => {
  const c = clock();
  const table = new SessionTable({ now: c.now, ttlMs: 1000 });
  await table.mint("dev1");
  c.advance(500);
  await table.mint("dev2");
  c.advance(600);
  assertEquals(table.sweep(), 1, "the first one is past its time");
  assertEquals(table.size, 1, "and the second is not");
});

Deno.test("nonces: one use, one minute, one device", () => {
  const c = clock();
  const nonces = new NonceTable({ now: c.now });
  const { nonce } = nonces.issue("dev1");
  assertEquals(nonces.redeem("dev1", nonce), true, "the first signature counts");
  assertEquals(nonces.redeem("dev1", nonce), false, "the second is a replay, and is refused");
  assertEquals(
    nonces.size,
    0,
    "and the nonce is gone either way: it was consumed by the first use",
  );
  const two = nonces.issue("dev1").nonce;
  assertEquals(
    nonces.redeem("dev2", two),
    false,
    "a nonce issued to one device is not accepted from another",
  );
  assertEquals(
    nonces.redeem("dev1", two),
    false,
    "AND THAT REFUSAL CONSUMED IT: a stolen nonce cannot be tried twice",
  );
  const three = nonces.issue("dev1").nonce;
  c.advance(NONCE_TTL_MS);
  assertEquals(nonces.redeem("dev1", three), false, "a stale nonce is refused");
  assertEquals(nonces.redeem("dev1", "never-issued"), false, "and one we never issued is refused");
});

Deno.test("sessions: ids are unguessable, distinct, and safe to put in a cookie and a URL", () => {
  const ids = new Set<string>();
  for (let i = 0; i < 50; i++) ids.add(newSessionId());
  assertEquals(ids.size, 50, "fifty ids, fifty values");
  const one = [...ids][0];
  assertEquals(one.length, 43, "32 random bytes in base64url is 43 characters");
  assertEquals(
    /^[A-Za-z0-9_-]+$/.test(one),
    true,
    "base64url: nothing that needs quoting or escaping",
  );
  assertEquals(newNonce().length, 22, "a nonce is 16 random bytes");
  assertEquals(newNonce() === newNonce(), false, "and never the same twice");
});
