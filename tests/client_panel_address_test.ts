// THE PANEL'S ADDRESS NAMES ITS DEVICE, AND THE LEASE IS THE BROWSER'S (card t20261031-194335-9947).
//
// THE MORNING THIS COMES FROM (the owner's, 2026-10-30): a tab the browser had discarded said
//
//     this page has no session to dial with: no lease in this tab and no ticket on its address
//     (why=no-credential)
//
// over an address that had been working for hours. Both the lease and the device id lived in
// `sessionStorage`, so the discard took BOTH - and the page could not even ask for a new lease, because it no
// longer knew which machine it was for. The design: `relay.loombot.ai/server/<id>/` is the panel, the server is
// in NO store, the lease is `localStorage` (the browser's, bounded by its own `exp`) and the ticket arrives as
// `?t=` and is stripped at once.
//
// WHAT THIS FILE HOLDS, each with the mutant that has to turn it red:
//
//   ① THE DEVICE COMES FROM THE PATH AND FROM NOWHERE ELSE. MUTANT: `deviceHeld` reading a store again - a
//      page whose store holds another machine's id then reports that machine, which is the bug.
//   ② THE LEASE IS THE BROWSER'S: `localStorage`, ONE KEY PER MACHINE. MUTANT: `localStorage` back to
//      `sessionStorage` (the browser that was just handed a lease answers ""), or one key for every machine
//      (two machines in two tabs read each other's, which is what the device-scoped key was for).
//   ③ A LEASE PAST ITS `exp` IS ABSENT, and one this page cannot parse is still dialled with. MUTANT: the `exp`
//      comparison deleted - the page dials with a dead credential and the relay refuses it with bytes that
//      name neither half.
//   ④ THE GUARD'S `renewedFor` IS A (machine, lease) PAIR. MUTANT: the lease alone - one tab's ask answers for
//      another machine's credential, and that machine is left on a dead lease for ever.
//   ⑤ A PAGE HOLDING NOTHING BUT ITS ADDRESS MINTS FROM THE COOKIE - no Connect press, no account page. MUTANT:
//      `openingMove` answering NO_CREDENTIAL for a page that names a machine (the defect itself).
//   ⑥ THE TICKET LEAVES THE ADDRESS IN THE SAME TURN IT IS READ. MUTANT: `stripTicket()` not called.
//
// THE MODULE IS IMPORTED DYNAMICALLY after the document's globals are put in place, exactly as
// `tests/client_redial_test.ts` does it: a static import is hoisted above them and the page reads them as it
// loads. Deno's OWN `localStorage` is the store, for the reason that file measured (a `globalThis` shim is
// ignored), and what this file writes there is its OWN TWO MACHINES' - `loom.client.lease:<device>` and the
// credential beside it - taken back out again. IT IS NOT EVERY `loom*` KEY: `deno test --parallel` runs every
// test FILE in one process over that one store, so a device id another file also names is a key two files
// fight over (measured 2026-12-19: a lease `client_renewal_timer_test.ts` had just written came back here as
// "the second machine overwrote the first one's lease"), and a sweep of every `loom*` key deletes another
// file's lease mid-test.

import { assert, assertEquals } from "@std/assert";
import type { Credential } from "../relay/peer/credential.ts";
import { LEASE_VERSION } from "../relay/lease.ts";
import { until } from "./poll.ts";

/** THE TWO MACHINES THIS FILE OWNS: no other test file names either of them (see the note above). */
const A = "3d1f0a91c4e2b7a5486f9c0d2e4b6a81";
const B = "11111111111111111111111111111111";
/** The legacy key the page must NOT believe, which this file writes and takes back out. */
const LEGACY_DEVICE_KEY = "loom.client.device";
const NOW = Date.now();

interface Page {
  deviceHeld(): string;
  leaseHeld(): string;
  renewalGuard(
    read: () => string,
    device: () => string,
  ): {
    due(seen: { lease: string; held: Credential | null; now: number }): boolean;
    asked(lease: string): void;
    renewed(): void;
    askedFor(): string;
  };
  startRemote(): void;
}

/** base64url, the one encoding the lease wire is written in (`relay/lease.ts`). */
function b64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A lease as the page receives it: the real wire, with the payload the page reads its own deadline out of. */
function leaseWire(deviceId: string, exp: number): string {
  const payload = new TextEncoder().encode(
    JSON.stringify({ v: LEASE_VERSION, account: "acc_test", deviceId, exp }),
  );
  return "loom-client." + LEASE_VERSION + "." + b64url(payload) + "." + b64url(new Uint8Array(64));
}

/** Where the page is standing, and what a navigation did: both are the address, which is this card's subject. */
function standingAt(pathname: string, search = ""): { replaced: string[]; states: string[] } {
  const replaced: string[] = [];
  const states: string[] = [];
  Object.defineProperty(globalThis, "location", {
    value: {
      pathname,
      search,
      hash: "",
      origin: "https://relay.test",
      host: "relay.test",
      href: "https://relay.test" + pathname + search,
      replace: (to: string) => replaced.push(to),
      assign: (to: string) => replaced.push(to),
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "history", {
    value: {
      replaceState: (_state: unknown, _title: string, url: string) => states.push(url),
      pushState: () => {},
    },
    configurable: true,
  });
  return { replaced, states };
}

/**
 * THE KEYS THIS FILE WROTE, taken back out - and only those: one test cannot lend another its credential.
 *
 * SCOPED TO THIS FILE'S TWO MACHINES (`:<device>`), where it used to be every `loom*` key. The store is
 * Deno's ONE process-wide `localStorage` and `--parallel` runs every test FILE against it at once, so a
 * sweep of `loom*` is a delete of whatever another file's test had just written.
 */
function clearLooms(): void {
  const store = globalThis.localStorage;
  const mine = [A, B].map((device) => ":" + device);
  const doomed: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (
      key !== null && (key === LEGACY_DEVICE_KEY || mine.some((suffix) => key.endsWith(suffix)))
    ) {
      doomed.push(key);
    }
  }
  for (const key of doomed) store.removeItem(key);
  // THE SESSION-SCOPED TWIN of the legacy key is written by this file too, and was never taken back out.
  globalThis.sessionStorage.removeItem(LEGACY_DEVICE_KEY);
}

async function page(): Promise<Page> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_DEVICES = false;
  return await import("../client/platform.relay.js") as unknown as Page;
}

Deno.test("client: the device comes from the PATH, and a store that says otherwise is ignored", async () => {
  clearLooms();
  standingAt("/server/" + A + "/");
  const client = await page();
  assertEquals(client.deviceHeld(), A, "the address names the machine");
  assertEquals(
    client.deviceHeld(),
    A,
    "and again, from the address, with no store consulted between",
  );
  // ① THE MUTANT: a store that still holds a device, and a page that would rather believe it. Every spelling
  // the old design used is written, and none of them may win over the address.
  globalThis.localStorage.setItem(LEGACY_DEVICE_KEY, B);
  globalThis.sessionStorage.setItem(LEGACY_DEVICE_KEY, B);
  assertEquals(client.deviceHeld(), A, "a store answered for the address");
  // AND AN ADDRESS THAT NAMES NO MACHINE ANSWERS SO - the page must never guess one.
  standingAt("/client/");
  assertEquals(client.deviceHeld(), "", "an address with no machine in it named one anyway");
  standingAt("/server/" + B + "/session/some-session");
  assertEquals(client.deviceHeld(), B, "a session address under the device still names the device");
  clearLooms();
});

Deno.test("client: the lease is the BROWSER's, one key per machine, in localStorage", async () => {
  clearLooms();
  standingAt("/server/" + A + "/");
  const client = await page();
  const leaseA = leaseWire(A, NOW + 10 * 60 * 1000);
  globalThis.localStorage.setItem("loom.client.lease:" + A, leaseA);
  assertEquals(
    client.leaseHeld(),
    leaseA,
    "the lease this browser holds for the machine in the address",
  );
  // ② THE MUTANT, FIRST HALF: `sessionStorage`. A browser that has just been handed a lease holds it in the
  // store every tab shares - so a page whose `sessionStorage` is EMPTY still holds it.
  assertEquals(globalThis.sessionStorage.getItem("loom.client.lease:" + A), null);
  // ② THE MUTANT, SECOND HALF: one key for every machine. B is a different machine in a different tab, and it
  // must not read A's lease - with the device in the path and the device in the key, the two cannot meet.
  standingAt("/server/" + B + "/");
  assertEquals(client.leaseHeld(), "", "one machine's lease answered for another");
  const leaseB = leaseWire(B, NOW + 10 * 60 * 1000);
  globalThis.localStorage.setItem("loom.client.lease:" + B, leaseB);
  assertEquals(client.leaseHeld(), leaseB);
  // AND THE FIRST MACHINE'S IS UNTOUCHED - which is "two tabs on two machines at once".
  standingAt("/server/" + A + "/");
  assertEquals(client.leaseHeld(), leaseA, "the second machine overwrote the first one's lease");
  clearLooms();
});

Deno.test("client: a lease past its exp is ABSENT, and one the page cannot parse is still dialled with", async () => {
  clearLooms();
  standingAt("/server/" + A + "/");
  const client = await page();
  // ③ THE PAST: a lease the account issued minutes ago and this browser slept through. It is not a credential
  // any more, and the relay would refuse it with bytes that name neither the lease nor the path.
  globalThis.localStorage.setItem("loom.client.lease:" + A, leaseWire(A, NOW - 60_000));
  assertEquals(client.leaseHeld(), "", "an expired lease was held as if it could dial");
  // THE PRESENT: one good for ten minutes.
  globalThis.localStorage.setItem("loom.client.lease:" + A, leaseWire(A, NOW + 10 * 60 * 1000));
  assert(client.leaseHeld() !== "", "a lease with ten minutes left was thrown away");
  // AND A TOKEN THIS PAGE CANNOT READ IS NOT ITS TO JUDGE: verifying a signature is the relay's
  // (`relay/lease.ts` `verifyClientLease`), so a page that dropped one would be inventing a weaker second rule
  // and answering "may I dial" with it.
  globalThis.localStorage.setItem("loom.client.lease:" + A, "loom-client.v1.a-lease.sig");
  assertEquals(client.leaseHeld(), "loom-client.v1.a-lease.sig");
  // AND NOTHING ELSE IN THE STORE IS A LEASE, whatever it is called.
  globalThis.localStorage.removeItem("loom.client.lease:" + A);
  globalThis.localStorage.setItem("loom.client.lease:" + A, "not-a-lease");
  assertEquals(client.leaseHeld(), "");
  clearLooms();
});

Deno.test("client: the guard's renewedFor is a (machine, lease) PAIR, not a lease", async () => {
  const client = await page();
  const lease = "loom-client.v1.one-lease.sig";
  let device = A;
  const held = lease;
  const guard = client.renewalGuard(() => held, () => device);
  const stale = { lease, held: { exp: NOW + 1000, deviceId: A } as Credential, now: NOW };
  assert(guard.due(stale), "a stale credential is due");
  guard.asked(lease);
  assert(!guard.due(stale), "and it is asked for once");
  // ④ THE MUTANT: the SAME lease string, now presented for ANOTHER machine. A guard keyed on the lease alone
  // says "already asked" and that machine is never renewed - which, with the store shared by every tab, is a
  // state the page can actually reach.
  device = B;
  assert(guard.due(stale), "one tab's ask answered for another machine's credential");
  assertEquals(guard.askedFor(), "", "and it reported that machine's ask as its own");
  guard.asked(lease);
  assert(!guard.due(stale), "the second machine asked for it, and it is not asked twice");
  // AND THE SLOT IS THE LAST ASK, WHICH IS THE SAFE DIRECTION: one page is ever about one machine (a change of
  // address is a NAVIGATION), so the only reachable state is "asked for this one". Forgetting the other
  // machine's ask costs one extra ask; never forgetting it would suppress a renewal, which is the dead lease ④
  // is about.
  device = A;
  assert(guard.due(stale), "a forgotten ask is asked again rather than suppressing it");
});

Deno.test("client: a page holding nothing but its ADDRESS mints from the cookie, with nothing pressed", async () => {
  clearLooms();
  const { replaced } = standingAt("/server/" + A + "/");
  const client = await page();
  // THE BROWSER HOLDS NOTHING: no lease, no credential, no ticket - the morning after, or a cleared profile.
  const asked: Array<{ url: string; init: Record<string, unknown> }> = [];

  const lease = leaseWire(A, NOW + 15 * 60 * 1000);
  const g = globalThis as unknown as Record<string, unknown>;
  const realFetch = g.fetch;
  g.fetch = ((url: string, init: Record<string, unknown> = {}) => {
    asked.push({ url: String(url), init });
    if (String(url).endsWith("/apis/servers/" + A + "/use")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ clientId: "cl_new", ticket: "TICKET-1", deviceId: A, expires: NOW }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({ lease, deviceId: A, clientId: "cl_new", exp: NOW + 15 * 60 * 1000 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  }) as unknown as typeof globalThis.fetch;
  try {
    client.startRemote();
    // ONE WAIT FOR BOTH FACTS: the two asks have gone out AND the lease the second one mints is in the
    // store. `until` is the suite's poll - it returns the moment both hold, and its ceiling (the 60 s
    // default) is a hang detector rather than a delay. What stood here was a promise AND a poll: the asks
    // resolved a promise raced against a 10 s timer, and then a second wait watched the store, which
    // raised this test's wait from the ~1 s the old 200 x 5 ms poll cost to 10 s when either fact was late.
    await until(
      "the page's two asks and the lease the second one mints",
      () =>
        asked.length >= 2 &&
        globalThis.localStorage.getItem("loom.client.lease:" + A) === lease,
      () =>
        JSON.stringify({
          asked: asked.map((a) => a.url),
          lease: globalThis.localStorage.getItem("loom.client.lease:" + A),
        }),
    );
    // ⑤ THE MUTANT: `openingMove` answering NO_CREDENTIAL - which is the defect: nothing asked, nothing dialled,
    // a sentence instead of a machine that was online the whole time.
    assertEquals(asked.length, 2, "the page asked the account nothing");
    assertEquals(
      asked[0].url,
      "https://account.test/apis/servers/" + A + "/use",
      "the first ask is the account's own mint",
    );
    // CREDENTIALED, which is the whole of why it can work with nothing pressed: the account's session cookie is
    // the entitlement, and same-site is enough (`relay/peer/credential.ts` `mintTicket`).
    assertEquals(asked[0].init.credentials, "include");
    assertEquals(
      asked[1].url,
      "https://account.test/apis/client/ticket",
      "and the ticket it answered with is spent at the exchange",
    );
    // AND THE BROWSER NOW HOLDS A LEASE FOR THE MACHINE IN ITS ADDRESS - the same key every tab reads.
    assertEquals(globalThis.localStorage.getItem("loom.client.lease:" + A), lease);
    // AND THE MACHINE IS STILL IN THE ADDRESS: the claim's own reload goes back to the panel, which is where
    // the device comes from (`claim` ends with `location.replace(location.pathname)`).
    assertEquals(replaced, ["/server/" + A + "/"]);
  } finally {
    g.fetch = realFetch;
    clearLooms();
  }
});

Deno.test("client: the ticket leaves the ADDRESS in the same turn it is read", async () => {
  clearLooms();
  const { states } = standingAt("/server/" + A + "/", "?t=SECRET-TICKET&utm=1");
  const client = await page();
  const lease = leaseWire(A, NOW + 15 * 60 * 1000);
  const g = globalThis as unknown as Record<string, unknown>;
  const realFetch = g.fetch;
  g.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ lease, deviceId: A, clientId: "cl_new", exp: NOW + 15 * 60 * 1000 }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    )) as unknown as typeof globalThis.fetch;
  try {
    client.startRemote();
    for (let i = 0; i < 200 && states.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    // ⑥ THE MUTANT: `stripTicket()` not called - the one-time secret stays in the bar (and in the history
    // entry, and in whatever the browser syncs) for as long as the page lives.
    assertEquals(states.length, 1, "the ticket was left in the address");
    assertEquals(
      states[0],
      "/server/" + A + "/?utm=1",
      "only `t` comes out, and the rest of the query stays",
    );
    assert(!states[0].includes("SECRET"), "the ticket is still in the address: " + states[0]);
  } finally {
    g.fetch = realFetch;
    clearLooms();
  }
});
