// THE PHONE'S CREDENTIAL, WITHOUT A BROWSER: the store, the ticket, the renewal and the kick.
//
// This is the module the CLIENT boots with - it was `relay/peer/main.ts`, the superseded phone shell, until
// that was deleted on 2026-10-19, and it is `client/platform.relay.js` now - and every part of it takes its
// storage, its fetch and its clock as arguments precisely so that this file can drive it with a Map and a
// scripted fetcher. What it pins:
// a ticket is spent ONCE and only ever exchanged once; what is KEPT is the credential and never the ticket; a
// lease close to expiry is renewed BEFORE it runs out; and a refusal that says the phone was kicked CLEARS the
// credential rather than retrying it.

import { assert, assertEquals } from "@std/assert";
import {
  claimTicket,
  clearCredential,
  type Credential,
  CREDENTIAL_KEY,
  type CredentialStore,
  deviceIdInPath,
  isExpired,
  needsRenewal,
  readCredential,
  readPointer,
  renewCredential,
  ticketFromSearch,
  writeCredential,
} from "../relay/peer/credential.ts";

const DEVICE = "0ff668d0c0946256c4282fc6ca7af3cd";
const NOW = 1_800_000_000_000;
/**
 * WHICH ACCOUNT THESE CALLS TALK TO, AND WHY THE TEST NAMES ONE: the address is an ARGUMENT now and not
 * a constant of the module (2026-10-19) - the document a page was served says which account it stands
 * beside (`relay/peer/account_origin.ts`), so a caller that does not know does not get to guess. A test
 * is a caller, and it names its own so that the URL it asserts is the URL the page would reach.
 */
const ACCOUNT = "https://account.test";

/** A store that is a Map, and that can be made to refuse a write the way a locked-down browser does. */
function store(
  options: { readonly refuse?: boolean } = {},
): CredentialStore & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (options.refuse) throw new Error("this browser will not store anything");
      map.set(key, value);
    },
    removeItem: (key: string) => void map.delete(key),
  };
}

const CREDENTIAL: Credential = {
  deviceId: DEVICE,
  clientId: "cl_0123456789abcdef",
  lease: "loom-client.v1.payload.signature",
  exp: NOW + 15 * 60 * 1000,
};

/** A scripted fetcher: what was asked, and what to answer, and it never touches a network. */
function fetcher(answers: readonly { readonly status: number; readonly body: unknown }[]) {
  const seen: { readonly url: string; readonly body: unknown; readonly credentials?: string }[] =
    [];
  const scripted = answers.slice();
  const call = ((url: string | URL, init?: RequestInit) => {
    seen.push({
      url: String(url),
      body: init?.body === undefined ? null : JSON.parse(String(init.body)),
      credentials: init?.credentials,
    });
    const next = scripted.shift() ?? { status: 500, body: {} };
    return Promise.resolve(
      new Response(JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return { call, seen };
}

Deno.test("credential: the ticket is read from the link and NEVER kept", async () => {
  assertEquals(ticketFromSearch("?ticket=abc123"), "abc123");
  assertEquals(ticketFromSearch("?ticket="), null);
  assertEquals(ticketFromSearch(""), null);
  assertEquals(ticketFromSearch("?other=1"), null);
  assertEquals(deviceIdInPath("/" + DEVICE), DEVICE);
  assertEquals(deviceIdInPath("/" + DEVICE + "/panel"), null, "the page's own path, and only that");
  assertEquals(deviceIdInPath("/"), null);
  const kept = store();
  const fetcher1 = fetcher([{
    status: 200,
    body: {
      lease: CREDENTIAL.lease,
      deviceId: DEVICE,
      clientId: CREDENTIAL.clientId,
      exp: CREDENTIAL.exp,
    },
  }]);
  const claimed = await claimTicket({
    ticket: "SECRET-TICKET",
    deviceId: DEVICE,
    accountOrigin: ACCOUNT,
    fetch: fetcher1.call,
  });
  assert(claimed.ok, "the exchange was refused");
  assertEquals(claimed.credential.lease, CREDENTIAL.lease);
  assertEquals(fetcher1.seen[0].url, ACCOUNT + "/client/ticket");
  // AND THE BODY CARRIES AN EMPTY `clientId`, WHICH IS A CLAIM AND NOT AN OMISSION: this tab held no credential
  // for that machine, so it has nothing to replace - and saying so is the whole wire (Xiaohu's option 2,
  // 2026-10-20, card t20261020-071636-ed90).
  assertEquals(fetcher1.seen[0].body, { ticket: "SECRET-TICKET", clientId: "" });
  writeCredential(kept, claimed.credential);
  // WHAT IS IN THE STORE IS THE CREDENTIAL AND NOT THE TICKET: the ticket is a live secret for a few minutes
  // and it is spent, so keeping it would be keeping something with no use and one risk.
  const text = kept.map.get(CREDENTIAL_KEY) ?? "";
  assert(!text.includes("SECRET-TICKET"), "the ticket was kept: " + text);
  assertEquals(readCredential(kept), claimed.credential);
});

/**
 * THE OTHER HALF OF THE WIRE, AND THE WHOLE OF XIAOHU'S OPTION 2 (2026-10-20, card t20261020-071636-ed90): a
 * tab that already holds a credential FOR THIS MACHINE sends its `clientId` along with the ticket, so the
 * account revokes that row as it issues the new one and ONE TAB HOLDS ONE SLOT however many times its Connect
 * is pressed. What finds that credential is the page's own read of `sessionStorage` before it claims
 * (`client/platform.relay.js` `claim`); what this pins is that the id it hands over is the id that goes on the
 * wire, and that a caller with nothing to hand over still says so rather than staying silent.
 */
Deno.test("credential: the exchange NAMES the credential it replaces, and says so when it has none", async () => {
  const answers = [{
    status: 200,
    body: {
      lease: CREDENTIAL.lease,
      deviceId: DEVICE,
      clientId: "cl_ffffffffffffffff",
      exp: CREDENTIAL.exp,
    },
  }];
  // A CREDENTIAL NAMED IS SENT AS ITSELF.
  const named = fetcher(answers);
  await claimTicket({
    ticket: "SECRET-TICKET",
    deviceId: DEVICE,
    clientId: CREDENTIAL.clientId,
    accountOrigin: ACCOUNT,
    fetch: named.call,
  });
  assertEquals(named.seen[0].body, {
    ticket: "SECRET-TICKET",
    clientId: CREDENTIAL.clientId,
  });
  // AND A CALLER THAT NAMES NONE - the argument left out entirely - STILL SENDS THE FIELD, as "". A first
  // Connect is an empty string and not a missing key, which is what the account's `field(body, "clientId")`
  // reads as "nothing to replace".
  const none = fetcher(answers);
  await claimTicket({
    ticket: "SECRET-TICKET",
    deviceId: DEVICE,
    accountOrigin: ACCOUNT,
    fetch: none.call,
  });
  assertEquals(none.seen[0].body, { ticket: "SECRET-TICKET", clientId: "" });
});

Deno.test("credential: junk in the store is null, and a browser that will not write says so", () => {
  const kept = store();
  assertEquals(readCredential(kept), null);
  kept.map.set(CREDENTIAL_KEY, "not json");
  assertEquals(readCredential(kept), null);
  kept.map.set(CREDENTIAL_KEY, JSON.stringify({ ...CREDENTIAL, lease: "loom-lease.v1.a.b" }));
  assertEquals(readCredential(kept), null, "a MACHINE's lease is not a phone's credential");
  kept.map.set(CREDENTIAL_KEY, JSON.stringify({ ...CREDENTIAL, clientId: "" }));
  assertEquals(
    readCredential(kept),
    null,
    "no client id is no credential: that is what a kick names",
  );
  // AND A STORE THAT REFUSES IS A FALSE, NOT A THROW: the page can say so and still work in this tab.
  assertEquals(writeCredential(store({ refuse: true }), CREDENTIAL), false);
  const throwing = store();
  throwing.map.set(CREDENTIAL_KEY, "x");
  clearCredential({
    ...throwing,
    removeItem: () => {
      throw new Error("no");
    },
  });
});

Deno.test("credential: the renewal is asked for BEFORE the lease runs out, and with the account's cookie", async () => {
  assert(!needsRenewal(CREDENTIAL, NOW), "a fresh lease is not renewed");
  assert(needsRenewal(CREDENTIAL, CREDENTIAL.exp - 60_000), "a lease about to die is renewed");
  assert(!isExpired(CREDENTIAL, NOW));
  assert(
    isExpired(CREDENTIAL, CREDENTIAL.exp),
    "at the instant it dies it is dead, exactly as the relay says",
  );
  const next = { ...CREDENTIAL, exp: CREDENTIAL.exp + 15 * 60 * 1000 };
  const scripted = fetcher([{
    status: 200,
    body: { lease: next.lease, deviceId: DEVICE, clientId: next.clientId, exp: next.exp },
  }]);
  const renewed = await renewCredential({
    credential: CREDENTIAL,
    accountOrigin: ACCOUNT,
    fetch: scripted.call,
  });
  assert(renewed.ok);
  assertEquals(renewed.credential.exp, next.exp);
  assertEquals(scripted.seen[0].url, ACCOUNT + "/client/lease");
  assertEquals(scripted.seen[0].body, { clientId: CREDENTIAL.clientId });
  assertEquals(
    scripted.seen[0].credentials,
    "include",
    "a renewal is a request by a signed-in person",
  );
});

Deno.test("credential: a kicked phone is TOLD so, and the refusal is not something to retry", async () => {
  const scripted = fetcher([{
    status: 403,
    body: { message: "this phone was kicked from the account" },
  }]);
  const renewed = await renewCredential({
    credential: CREDENTIAL,
    accountOrigin: ACCOUNT,
    fetch: scripted.call,
  });
  assert(!renewed.ok);
  assertEquals(renewed.failure.revoked, true);
  // AND THE CREDENTIAL IS DROPPED, so the next boot does not dial with a statement the relay will refuse.
  const kept = store();
  writeCredential(kept, CREDENTIAL);
  clearCredential(kept);
  assertEquals(readCredential(kept), null);
  // A SPENT TICKET IS REFUSED THE SAME WAY, and a network that never answered is not a revocation: the page
  // retries one and not the other.
  const spent = fetcher([{ status: 403, body: { message: "that ticket has already been used" } }]);
  const claimed = await claimTicket({
    ticket: "used",
    deviceId: DEVICE,
    accountOrigin: ACCOUNT,
    fetch: spent.call,
  });
  assert(!claimed.ok);
  const unreachable = await renewCredential({
    credential: CREDENTIAL,
    accountOrigin: ACCOUNT,
    fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
  });
  assert(!unreachable.ok);
  assertEquals(unreachable.failure.revoked, false);
});

Deno.test("credential: TWO MACHINES IN ONE BROWSER, and neither one overwrites the other", () => {
  // THE DEFECT THIS PINS (measured 2026-10-16, on the owner's own laptop): the credential lived under ONE
  // key. Two tabs on two machines shared it, so the second machine a person opened REPLACED the first one's
  // credential - and the first tab, on its next reload, silently became the second machine. The owner's words:
  // "device 有几个 ID … relay tab 怎么不串台". A device is part of the KEY now; the pointer is an id, not a
  // credential; and which device a TAB is about is `sessionStorage`, whose whole point is that no other tab
  // shares it.
  const kept = store();
  const one = { ...CREDENTIAL, deviceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const two = { ...CREDENTIAL, deviceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };
  assertEquals(writeCredential(kept, one), true);
  assertEquals(writeCredential(kept, two), true);
  // BOTH ARE STILL THERE, EACH UNDER ITS OWN DEVICE - which is the whole of the fix.
  assertEquals(
    readCredential(kept, one.deviceId),
    one,
    "the first machine's credential survived the second",
  );
  assertEquals(readCredential(kept, two.deviceId), two);
  // AND THE POINTER IS AN ID, NOT A CREDENTIAL: reading with no device names the last one claimed.
  assertEquals(readPointer(kept), two.deviceId);
  assertEquals(readCredential(kept), two, "no device named means the last one claimed");
  // FORGETTING ONE LEAVES THE OTHER, and does not move the pointer onto a device it never named.
  clearCredential(kept, one.deviceId);
  assertEquals(readCredential(kept, one.deviceId), null);
  assertEquals(readCredential(kept, two.deviceId), two, "forgetting one machine forgot the other");
  clearCredential(kept);
  assertEquals(readCredential(kept), null);
  assertEquals(readPointer(kept), null);
});

Deno.test("credential: a phone that held one under the OLD key keeps working", () => {
  // THE MIGRATION, and it is READ-ONLY on purpose: the plain key is where every phone that paired before
  // 2026-10-16 keeps its credential, and nothing rewrites it. The next write lands under the device-scoped
  // key, and after that the plain one is never consulted again.
  const kept = store();
  kept.map.set(CREDENTIAL_KEY, JSON.stringify(CREDENTIAL));
  assertEquals(
    readCredential(kept),
    CREDENTIAL,
    "an already-paired phone was logged out by the change",
  );
  assertEquals(readCredential(kept, CREDENTIAL.deviceId), CREDENTIAL);
});
