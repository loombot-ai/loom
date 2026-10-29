// THE PHONE'S RENEWAL GUARD, DRIVEN BY HAND: one ask per credential, and a SUCCESS does not open the gate.
//
// Finding 2 of the review card t20261020-0844, whose mechanism was invisible in the file that had it: the guard
// was `renewedFor !== lease` with `renewedFor` set to the lease the renewal was REPLACING - while a successful
// renewal re-enters `startRemote`, which reads a DIFFERENT lease string out of the same store. So the success
// cleared the guard it was answering, and with a clock ahead of the account's the page asked the account for a
// new lease once a second until the account's own limit refused it.
//
// WHY THIS IS A TEST OF A FUNCTION AND NOT OF THE PAGE. `client/platform.relay.js` is only ever run by a
// browser, so nothing in it is reachable from `deno test` unless the decision is a function of its own - which
// is what `renewalGuard` is, and what the two-bug hunt on 2026-10-18 concluded about this page. The module is
// imported DYNAMICALLY, after the names a build replaces are put on `globalThis`: a static import is hoisted
// above them, and the page reads them as it loads (`LOOM_CAPS_ACCOUNT` in the caps object, and the document's
// account line at the top of the file).

import { assert, assertEquals } from "@std/assert";
import { type Credential, needsRenewal } from "../relay/peer/credential.ts";

const NOW = 1_800_000_000_000;
const DEVICE = "0ff668d0c0946256c4282fc6ca7af3cd";
const DEAD = "loom-client.v1.dead.sig";
const FRESH = "loom-client.v1.fresh.sig";
/** The key the page writes a renewal's lease under and reads it back from (`client/platform.relay.js`). */
const LEASE_KEY = "loom.client.lease";

interface Guard {
  due(seen: { phase: string; lease: string; held: Credential | null; now: number }): boolean;
  asked(lease: string): void;
  renewed(): void;
  askedFor(): string;
}

/** The page's own guard, over a store this test owns - and the module loaded the way a build would deliver it. */
async function guardFor(read: () => string): Promise<Guard> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  const { renewalGuard } = await import("../client/platform.relay.js") as unknown as {
    renewalGuard: (read: () => string) => Guard;
  };
  return renewalGuard(read);
}

const DEAD_CREDENTIAL: Credential = {
  deviceId: DEVICE,
  clientId: "cl_0123456789abcdef",
  lease: DEAD,
  exp: NOW - 60_000,
};
/**
 * A CREDENTIAL THE ACCOUNT HAS JUST ISSUED, JUDGED BY A PAGE WHOSE CLOCK IS AHEAD OF THE ACCOUNT'S - which is
 * the state the finding was measured in: `needsRenewal` is true for it on the very next callback, so nothing
 * below can pass by the fresh credential merely looking healthy.
 */
const FRESH_CREDENTIAL: Credential = { ...DEAD_CREDENTIAL, lease: FRESH, exp: NOW - 30_000 };

const seen = (credential: Credential) => ({
  phase: "dialing",
  lease: credential.lease,
  held: credential,
  now: NOW,
});

Deno.test("client: a renewal that WORKED spends its own credential, so the gate it opened is closed", async () => {
  // THE STORE, as `sessionStorage` is to the page: a Map, and the guard reads it exactly where `renew()` wrote.
  const store = new Map<string, string>([[LEASE_KEY, DEAD]]);
  const guard = await guardFor(() => store.get(LEASE_KEY) ?? "");
  assert(
    needsRenewal(DEAD_CREDENTIAL, NOW) && needsRenewal(FRESH_CREDENTIAL, NOW),
    "the fixture is the state this test is about: both credentials are past this page's time",
  );

  // 1. A CREDENTIAL PAST ITS TIME, ON A LINK THAT IS NOT UP, IS WORTH ONE ASK.
  assert(guard.due(seen(DEAD_CREDENTIAL)), "the first callback asks");
  guard.asked(DEAD);
  // 2. AND NOT A SECOND ONE FOR THE SAME CREDENTIAL, however many callbacks arrive: this half held before the
  //    fix too, and it is here so that the fix cannot buy the rate by never asking at all.
  assertEquals(
    guard.due(seen(DEAD_CREDENTIAL)),
    false,
    "the same credential is not asked for twice",
  );

  // 3. THE ACCOUNT ISSUES ONE - and this is the line the finding is about. `renew()` wrote the new lease to the
  //    store before it answered ok, the `startRemote()` below re-enters and reads THAT string, so the guard has
  //    to know it is spent; the bug was that it kept the dead one and the gate opened again.
  store.set(LEASE_KEY, FRESH);
  guard.renewed();
  assertEquals(
    guard.askedFor(),
    FRESH,
    "the guard follows the credential the renewal WROTE, not the dead one",
  );
  assertEquals(
    guard.due(seen(FRESH_CREDENTIAL)),
    false,
    "a renewal that WORKED does not open the gate again, however many callbacks call the new lease past its time",
  );

  // 4. AND A PAGE THAT RELOADED ASKS ONCE MORE, for the credential it now holds: the memory is per page, and one
  //    ask per credential is the rate - the account issues a credential at most once per ask.
  const reloaded = await guardFor(() => store.get(LEASE_KEY) ?? "");
  assert(
    reloaded.due(seen(FRESH_CREDENTIAL)),
    "a fresh page holding a credential past its time asks once",
  );
});

Deno.test("client: the four states this gate stays silent in, and the one it acts on", async () => {
  const guard = await guardFor(() => DEAD);
  const at = (over: Partial<{ phase: string; lease: string; held: Credential | null }>) => ({
    ...seen(DEAD_CREDENTIAL),
    ...over,
  });
  // AND THE FIRST OF THESE IS NO LONGER SILENT (card t20261029-044226-1af0): a link that is UP says nothing about
  // the credential's expiry, and a page that stayed connected was the one page that never asked - it held an
  // expired lease until a reload. `due` read `seen.phase !== "ready"` and does not any more.
  assertEquals(
    guard.due(at({ phase: "ready" })),
    true,
    "a link that is up still has a credential that runs out",
  );
  assertEquals(
    guard.due(at({ held: null })),
    false,
    "no credential for this machine renews nothing - the ticket is what that tab needs",
  );
  assertEquals(
    guard.due(at({ lease: "" })),
    false,
    "and a tab holding no lease is the same answer",
  );
  assertEquals(
    guard.due(at({ held: { ...DEAD_CREDENTIAL, exp: NOW + 10 * 60 * 1000 } })),
    false,
    "a credential with minutes left is left alone until it is close enough to run out",
  );
  assert(
    guard.due(at({ phase: "dialing" })),
    "and the state it always acted on: past its time, with a dial that will be refused for it",
  );
});
