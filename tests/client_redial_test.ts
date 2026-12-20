// WHAT A REFUSED DIAL OWES THE ACCOUNT, AND WHAT IT NO LONGER OWES THE PAGE (cards t20261024-185833-2804,
// t20261024-050844-59c9, and t20261029-022715-5649).
//
// THE WINDOW THIS FILE WAS NAMED AFTER IS GONE. It drove `redialStep`/`boundedRedial`: three fresh dials over
// six seconds, then "this page did not finish connecting; reload to try again". Card t20261029-022715-5649
// deleted all of it, and its subject with it: a page that decides a dial failed has decided something only the
// relay knows, and the sentence the decision ended in is the owner's report word for word ("只有刷新能救" - only
// a refresh helps). So six of the seven tests that stood here are gone WITH their subject, named in that card's
// report, and what remains is the half of this file that was never about a clock:
//
//   a retry on the renewal's path   -> `renewalAnswer` is "again" ONLY for an answer that says nothing was
//                                      renewed; a credential past its time answers "refusal", and the real
//                                      `renew()` is asked below with both credentials in the store.
//   ONE ask per credential          -> a credential past its time is asked for once, and a credential that is
//                                      fine asks the account nothing at all.
//
// WHERE THE DELETED SUBJECT'S COVERAGE WENT: `tests/client_resume_redial_test.ts` now drives the page's state
// machine for the three events that decide a link (a close while hidden, a visibilitychange, a 4003) and
// `test/browser-test/lib/tab_comes_back.ts` records the real page's sockets around a real absence.
//
// WHY THIS IS A TEST OF FUNCTIONS AND NOT OF THE PAGE. `client/platform.relay.js` is only ever run by a
// browser, so nothing in it is reachable from `deno test` unless a decision is a function of its own - the
// conclusion the two-bug hunt of 2026-10-18 reached about this file, and the reason `renewalGuard`, `upNow`
// and `openingMove` are shaped the way they are. The module is imported DYNAMICALLY, after the names a build
// replaces are put on `globalThis`: a static import is hoisted above them, and the page reads them as it loads.

import { assert, assertEquals } from "@std/assert";
import { type Credential, writeCredential } from "../relay/peer/credential.ts";

/**
 * THIS FILE'S OWN MACHINE, NEVER ANOTHER FILE'S: `deno test --parallel` runs every test FILE in ONE
 * process over Deno's one `localStorage` (the store under `globalThis` here is this file's own Map, but a
 * key leaving this file would still be in that shared one), and the key is `loom.client.lease:<device>`
 * (`client/platform.relay.js` `leaseKeyFor`), so a device id another file also names is a key two files
 * write over each other.
 */
const DEVICE = "c4a8e2f16b9d3a5c7e0f2b4d6a8c1e35";
/** The key the page keeps a lease under, PER DEVICE - the store's, not this test's invention. */
const LEASE_KEY = "loom.client.lease";

type Renewal =
  | { ok: true }
  | { ok: false; why: string; status?: number };

interface Page {
  renewalAnswer(answer: unknown): "again" | "refusal";
  renew(): Promise<Renewal>;
}

/** The page's own module, loaded the way a build delivers it - the document's line set before the import. */
async function page(): Promise<Page> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_DEVICES = false;
  return await import("../client/platform.relay.js") as unknown as Page;
}

/** A `localStorage` the test owns: the page's credential store since 2026-10-31, and where it reads one. */
function store() {
  const held = new Map<string, string>();
  const shim = {
    getItem: (key: string) => (held.has(key) ? held.get(key) as string : null),
    setItem: (key: string, value: string) => {
      held.set(key, String(value));
    },
    removeItem: (key: string) => {
      held.delete(key);
    },
    clear: () => held.clear(),
  };
  // A PLAIN ASSIGNMENT DOES NOT TAKE on this Deno's storage globals (measured: the page then read the real,
  // empty one and answered "this browser is not bound to that machine any more"), so the shim is DEFINED.
  Object.defineProperty(globalThis, "localStorage", {
    value: shim,
    configurable: true,
    writable: true,
  });
  return shim;
}

/** The account, stubbed: the page calls `globalThis.fetch` and this is what it gets. */
function account(answer: { status: number; body: unknown }) {
  const calls: unknown[] = [];
  const stub = (url: string, init: unknown) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  (globalThis as unknown as Record<string, unknown>).fetch = stub;
  return calls;
}

const CREDENTIAL: Credential = {
  deviceId: DEVICE,
  clientId: "cl_0123456789abcdef",
  lease: "loom-client.v1.a-lease.sig",
  exp: Date.now() + 10 * 60 * 1000,
};

/**
 * The browser as a page that has just loaded finds it: THE MACHINE IN THE ADDRESS, and one lease for it in the
 * store every tab shares. Both halves are card t20261031-194335-9947: the device used to be `sessionStorage`
 * beside the lease, so a tab the browser discarded lost the pair and could not ask for a new lease at all.
 */
function storeHolding(credential: Credential) {
  const shim = store();
  Object.defineProperty(globalThis, "location", {
    value: {
      pathname: "/server/" + credential.deviceId + "/",
      search: "",
      origin: "https://relay.test",
      host: "relay.test",
    },
    configurable: true,
  });
  writeCredential(shim, credential);
  shim.setItem(LEASE_KEY + ":" + credential.deviceId, credential.lease);
  return shim;
}

Deno.test("client: a renewal's answer has TWO meanings, and nothing else is a dialect", async () => {
  const client = await page();
  assertEquals(client.renewalAnswer({ ok: true }), "again");
  assertEquals(
    client.renewalAnswer({ ok: true, why: "a sentence a caller must ignore" }),
    "again",
    "an ok answer is dialed again with, whatever else is on it",
  );
  // MUTANT: THE THIRD ANSWER THAT CAME BACK (finding R12). `nothingToRenew` used to route an answer that said
  // nothing was renewed to a bounded retry, and a flag on a failure object was the only way to tell it from a
  // refusal. The branch is gone: an answer that says the credential is good IS the dial-again answer, so a flag
  // left on such an object changes nothing and a flag on a REFUSAL cannot smuggle one past this function.
  assertEquals(
    client.renewalAnswer({
      ok: false,
      why: "the account does not know this browser",
      status: 401,
      nothingToRenew: true,
    } as unknown),
    "refusal",
    "a refusal carrying the deleted flag was read as a reason to redial",
  );
  // MUTANT: A RETRY ON THE RENEWAL'S PATH. Every answer the account can give is a refusal rather than a
  // retry - the 403s, the 401, the browser that holds nothing, and a network that never answered.
  for (
    const answer of [
      { ok: false, why: "this client was kicked from the account", status: 403 },
      { ok: false, why: "the account does not know this browser", status: 401 },
      { ok: false, why: "the account could not be reached: offline" },
      { ok: false, why: "this browser is not bound to that machine any more" },
      { why: "no ok field at all" },
      null,
      undefined,
      "a string",
    ]
  ) {
    assertEquals(
      client.renewalAnswer(answer),
      "refusal",
      JSON.stringify(answer) + " was read as a reason to redial",
    );
  }
});

Deno.test("client: a credential past its time is one ask to the account, never a retry", async () => {
  const client = await page();
  // THE CREDENTIAL THIS PAGE ACTUALLY READS, in the store the page actually reads it from.
  storeHolding({ ...CREDENTIAL, exp: Date.now() - 60_000, lease: "loom-client.v1.expired.sig" });
  const calls = account({
    status: 403,
    body: { message: "this client was kicked from the account" },
  });
  const expired = await client.renew();
  assertEquals(calls.length, 1, "a credential past its time did not ask the account exactly once");
  assertEquals(client.renewalAnswer(expired), "refusal");
  assertEquals(expired.ok, false);
});

Deno.test("client: a credential that is FINE asks the account nothing, and its answer is the retry's", async () => {
  const client = await page();
  storeHolding({ ...CREDENTIAL, exp: Date.now() + 10 * 60 * 1000 });
  const calls = account({ status: 200, body: {} });
  const fine = await client.renew();
  assertEquals(calls.length, 0, "a credential with time left spent an ask on the account");
  // THE ANSWER IS "DIAL AGAIN", NOT A FAILURE WITH A FLAG ON IT (finding R12). It used to be
  // `{ ok: false, why: <a sentence>, nothingToRenew: true }` and `renewalAnswer` read the flag to route it to a
  // private six-second window.
  assertEquals(client.renewalAnswer(fine), "again");
  assertEquals(
    fine.ok,
    true,
    "a credential that needed nothing is not a failure: " + JSON.stringify(fine),
  );
  // AND THERE IS NO SENTENCE ON THIS PATH AT ALL, WHICH IS THE R10 GUARANTEE MADE STRONGER (card
  // t20261028-195314-6256). The old answer carried "this page could not open a link to the relay..." on an
  // object meaning refused, and only the flag stopped a caller saying it. The page cannot know the RELAY refused
  // anything here - the credential in its hand is FINE, and a refused handshake carries no reason - so nothing
  // is claimed, and no caller can claim it on this path's behalf.
  assertEquals(
    "why" in fine,
    false,
    "the dial-again answer carries a sentence: " + JSON.stringify(fine),
  );
  assert(
    !/refused/i.test(JSON.stringify(fine)),
    "the answer claims a refusal the page cannot know: " + JSON.stringify(fine),
  );
});
