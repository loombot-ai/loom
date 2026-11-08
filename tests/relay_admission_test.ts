// ADMISSION: THE CREDENTIAL IS A CONTRACT BETWEEN THREE PROGRAMS (loombot computes it, a phone computes it, the
// relay checks it), so the first test pins its VALUES for one key. A derivation that changed quietly on one
// side would pass every test written against that side alone and refuse every honest client in production.
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import {
  ADMISSION_PREFIX,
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
const TOKEN = "9O5Hf4EH6DC955pppyGDSROmy5Ij8An1Xi1Apos3dF4";
const ID = "0ff668d0c0946256c4282fc6ca7af3cd";

Deno.test("admission: the token and the id for one key are these exact values, forever", async () => {
  assertEquals(await admissionToken(KEY), TOKEN);
  assertEquals(await deviceIdOfToken(TOKEN), ID);
  assertEquals(await deviceIdOfKey(KEY), ID);
  assertEquals(ID.length, DEVICE_ID_HEX_DIGITS);
});

Deno.test("admission: another key is another token and another id, and the id says nothing about the key", async () => {
  const other = new Uint8Array(32).fill(8);
  assertNotEquals(await admissionToken(other), TOKEN);
  assertNotEquals(await deviceIdOfKey(other), ID);
  // The id is a hash of the token, so the token is not a substring of it in any encoding.
  assert(!ID.includes(TOKEN.slice(0, 8).toLowerCase()));
});

Deno.test("admission: what is not a token is null, not an exception - the relay feeds this a stranger's bytes", async () => {
  for (
    const junk of ["", "x", TOKEN.slice(1), TOKEN + "A", "!".repeat(43), TOKEN.replace("9", "+")]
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
  const theirs = admissionProtocols(await admissionToken(new Uint8Array(32).fill(9))).join(", ");
  assert(!await admits(ID, theirs));
});
