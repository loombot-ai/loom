// ADMISSION: THE CREDENTIAL IS A CONTRACT BETWEEN THREE PROGRAMS (loombot computes it, a phone computes it, the
// relay checks it), so the first test pins its VALUES for one key. A derivation that changed quietly on one
// side would pass every test written against that side alone and refuse every honest client in production.
import { assert, assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import {
  ADMISSION_PREFIX,
  admissionInfoFor,
  admissionProtocols,
  admissionToken,
  admits,
  DEVICE_ID_HEX_DIGITS,
  deviceIdOfKey,
  deviceIdOfToken,
  tokenOffered,
} from "../relay/admission.ts";
import { RELAY_SUBPROTOCOL } from "../relay/protocol.ts";

const KEY = new Uint8Array(32).fill(7);
/**
 * THE PORT THIS FILE'S SERVER SERVES ON, and every value below is derived for it. Since 2026-11-10 a
 * server's identity is the machine key PLUS the port (`relay/admission.ts` `deviceIdOfKey`), so the pinned
 * values are a pair - a key and a port - and another port is another server with another token and id.
 */
const PORT = 7788;
/** And the DEFAULT port, pinned too: the one number the card says must not be special is asserted like any
 * other, because a carve-out is what it would do if the derivation honoured it.
 */
const DEFAULT_PORT = 7777;
const TOKEN = "zGZnFBQ40ZJFc4rSNPNSZ3-7NsxkGxj_lA-CA-_y5oA";
const ID = "58f5a49a351bd99d17561dc26cc108c2";
const DEFAULT_TOKEN = "Qw6bFxptcQKp00AUzJYZpgJlAA5cJo_l2y1xFJVvMT0";
const DEFAULT_ID = "32f0991411605254adf8c5fc2da00211";

Deno.test("admission: the token and the id for one key AND ONE PORT are these exact values, forever", async () => {
  assertEquals(await admissionToken(KEY, PORT), TOKEN);
  assertEquals(await deviceIdOfToken(TOKEN), ID);
  assertEquals(await deviceIdOfKey(KEY, PORT), ID);
  assertEquals(ID.length, DEVICE_ID_HEX_DIGITS);
});

Deno.test("admission: the same key on another port is another SERVER - another token, another id (2026-11-10)", async () => {
  // **THE OWNER'S RULING, PINNED AS VALUES**: `既然我们说loombot是server`, so the id names a server and a
  // server is a key plus the port it serves on. Two loombots on one machine derive two ids and therefore
  // two relay slots - which is the whole reason neither can take the other's place.
  assertEquals(await admissionToken(KEY, DEFAULT_PORT), DEFAULT_TOKEN);
  assertEquals(await deviceIdOfKey(KEY, DEFAULT_PORT), DEFAULT_ID);
  assertNotEquals(await admissionToken(KEY, DEFAULT_PORT), TOKEN);
  assertNotEquals(await deviceIdOfKey(KEY, DEFAULT_PORT), ID);
  // AND THE RELAY'S OWN CHECK SAYS IT: a token made for one port does not admit the other's path, so a
  // server cannot be admitted into a slot that is not its own even if it sends the other one's path id.
  assert(await admits(ID, ADMISSION_PREFIX + TOKEN), "its own pair admits it");
  assert(
    !await admits(DEFAULT_ID, ADMISSION_PREFIX + TOKEN),
    "a token derived for one port admits the id derived for another: the port is not part of the identity",
  );
  assert(!await admits(ID, ADMISSION_PREFIX + DEFAULT_TOKEN));
});

Deno.test("admission: a port that is not one is refused by name, not defaulted", () => {
  // A DEFAULT HERE WOULD MINT ANOTHER SERVER'S IDENTITY IN SILENCE, which is the defect the card is about,
  // one level down. `NaN` is what `Number(undefined)` gives, and it has to be loud.
  for (const bad of [0, -1, 65536, 1.5, Number.NaN]) {
    assertThrows(
      () => admissionInfoFor(bad),
      TypeError,
      JSON.stringify(bad),
    );
  }
});

Deno.test("admission: another key is another token and another id, and the id says nothing about the key", async () => {
  const other = new Uint8Array(32).fill(8);
  assertNotEquals(await admissionToken(other, PORT), TOKEN);
  assertNotEquals(await deviceIdOfKey(other, PORT), ID);
  // The id is a hash of the token, so the token is not a substring of it in any encoding.
  assert(!ID.includes(TOKEN.slice(0, 8).toLowerCase()));
});

Deno.test("admission: what is not a token is null, not an exception - the relay feeds this a stranger's bytes", async () => {
  for (
    const junk of [
      // THE LAST ONE IS A WELL-FORMED 43 CHARACTERS WITH ONE CHARACTER OUTSIDE THE ALPHABET, spelled
      // from THIS token: it used to be `TOKEN.replace("9", "+")`, and the day the pinned token held no `9`
      // that mutation became the token itself and the case silently stopped testing anything (2026-11-10).
      "",
      "x",
      TOKEN.slice(1),
      TOKEN + "A",
      "!".repeat(43),
      TOKEN.slice(0, 42) + "+",
    ]
  ) {
    assertEquals(await deviceIdOfToken(junk), null, JSON.stringify(junk));
  }
});

Deno.test("admission: the offer is the wire, the token and at most the lease - and no capability token at all (2026-10-30)", () => {
  const offered = admissionProtocols(TOKEN);
  // TWO, THREE WITH A LEASE, AND NOTHING ELSE. A fourth token rode here from 2026-10-29 to 2026-10-30
  // (`loom-close-code.1`): the machine's statement that it parks on a close CODE and never on a sentence, which
  // the relay read to decide WHICH close a replaced device got. With one machine, restarted on request, the relay
  // always sends 4004 and no dial can predate it, so there is nothing to state and nothing to negotiate - and the
  // count is asserted on the wire because a capability re-added quietly would still work and still be dead code.
  assertEquals(offered, [RELAY_SUBPROTOCOL, ADMISSION_PREFIX + TOKEN]);
  assertEquals(
    offered.some((protocol) => protocol.startsWith("loom-close-code")),
    false,
    "the close-code capability is offered again: " + offered.join(", "),
  );
  // THE LEASE RIDES IN THE SAME LIST, and a device with none offers nothing extra - which is what makes a
  // machine with no subscription indistinguishable, at this layer, from one that never had a lease.
  assertEquals(admissionProtocols(TOKEN, "loom-lease.v1.a.b"), [
    RELAY_SUBPROTOCOL,
    ADMISSION_PREFIX + TOKEN,
    "loom-lease.v1.a.b",
  ]);
  assertEquals(
    admissionProtocols(TOKEN, "loom-lease.v1.a.b").length,
    offered.length + 1,
    "a lease adds exactly one token and nothing comes after it",
  );
  assertEquals(admissionProtocols(TOKEN, null), offered);
  assertEquals(admissionProtocols(TOKEN, ""), offered);
  const header = offered.join(", ");
  assertEquals(tokenOffered(header), TOKEN);
  assertEquals(tokenOffered(offered.slice().reverse().join(",")), TOKEN);
  assertEquals(tokenOffered(RELAY_SUBPROTOCOL), null, "no token offered");
  assertEquals(tokenOffered(null), null);
  assertEquals(
    tokenOffered(header + ", " + ADMISSION_PREFIX + TOKEN),
    null,
    "two tokens is not a thing an honest client sends, and choosing one would be a guess",
  );
});

Deno.test("admission: a handshake is admitted to exactly the id its token hashes to", async () => {
  const header = admissionProtocols(TOKEN).join(", ");
  assert(await admits(ID, header));
  assert(!await admits(ID.replace("0", "1"), header), "one digit off is another device");
  assert(
    !await admits(ID.toUpperCase(), header),
    "the id is lowercase hex and so is the comparison",
  );
  assert(!await admits("abc", header), "a short id never matches");
  assert(!await admits(ID, RELAY_SUBPROTOCOL), "no token, no admission");
  assert(!await admits(ID, null));
  assert(!await admits(ID, ADMISSION_PREFIX + "short"), "a malformed token admits nobody");
  // The thing a stranger can do: take a well-formed token of THEIR OWN. It hashes to their id, not this one.
  const theirs = admissionProtocols(await admissionToken(new Uint8Array(32).fill(9), PORT)).join(
    ", ",
  );
  assert(!await admits(ID, theirs));
});
