// THE REMOTE CLIENT'S HOLDER, DRIVEN WITHOUT A BROWSER -- the half a rig cannot reach.
//
// WHY THIS FILE EXISTS. The browser judge (`relay/worker/edge_check.ts --keep`, then a real Safari) can give
// the page exactly one thing: A CREDENTIAL IT ALREADY HOLDS, because there is no account service on this
// machine (`apps/loom-account` is another repository) and this rig is not one. So the two halves a browser
// cannot exercise are here:
//
//   - WHICH DEVICE a page is about, and where its socket is: both are read off the page's own address,
//     which is the one fact the edge's worker trusts a window for (`relay/worker/assets/d/sw.js`);
//   - THE THREE WAYS A CREDENTIAL ARRIVES (`client/remote.js` `remoteCredential`): a ticket in the address,
//     a credential this browser holds, and the account asked directly with the browser's own cookie.
//
// WHAT IT DOES NOT COVER, said rather than implied: the tunnel itself. `PeerClient`/`PeerHttp` are the
// phone's own objects, unchanged, and what this client does with them is measured by a browser rig -- for
// the same reason `relay/peer/dev_check.ts` measures the phone's half with a real relay and a real loomd.
import { assert, assertEquals } from "@std/assert";
import { renderNoble } from "../relay/peer/build.ts";
import {
  deviceForPage,
  deviceInPath,
  deviceStore,
  lastDevice,
  rememberDevice,
  remoteCredential,
  tunnelUrl,
} from "../client/remote.js";
import {
  type Credential,
  CREDENTIAL_KEY,
  ticketFromSearch,
  writeCredential,
} from "../relay/peer/credential.ts";
import { signClientLease } from "../relay/lease_issue.ts";

/**
 * WHAT `remoteCredential` ANSWERS. Stated here because the client's half is `.js`: the compiler widens its
 * two outcomes into one shape (`ok: boolean`) and nothing can narrow that, so the contract a caller relies
 * on is written down where the caller is.
 */
type Outcome =
  | { ok: true; credential: Credential; spentTicket: boolean }
  | { ok: false; why: string };

/** `remoteCredential`, with that contract on it. */
function ask(args: Parameters<typeof remoteCredential>[0]): Promise<Outcome> {
  return remoteCredential(args) as unknown as Promise<Outcome>;
}

const DEVICE = "0123456789abcdef0123456789abcdef";
const OTHER = "fedcba9876543210fedcba9876543210";
const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

/**
 * A REAL LEASE, SIGNED HERE, for the reason `credential.ts` gives where it reads one back: the account's
 * answer is only a credential if its `lease` is the account's own wire (`loom-client.…`), so a fixture that
 * passes a made-up string would test a path the account can never produce.
 */
const KEY = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
]) as CryptoKeyPair;
const JWK = await crypto.subtle.exportKey("jwk", KEY.privateKey);

async function lease(
  over: { deviceId?: string; clientId?: string; exp?: number } = {},
): Promise<string> {
  return await signClientLease(JWK, {
    account: "rig",
    deviceId: over.deviceId ?? DEVICE,
    exp: over.exp ?? NOW + 10 * MINUTE,
    clientId: over.clientId ?? "cl_test",
  });
}

/** A `localStorage`-shaped store: a `Map`, which is what a `CredentialStore` is anywhere but a browser. */
function local(seed?: { key: string; value: string }) {
  const held = new Map<string, string>();
  if (seed !== undefined) held.set(seed.key, seed.value);
  return {
    held,
    getItem: (name: string) => held.get(name) ?? null,
    setItem: (name: string, value: string) => {
      held.set(name, value);
    },
    removeItem: (name: string) => {
      held.delete(name);
    },
  };
}

/** A credential as the account signs one: a lease with minutes to live, and the device it is FOR. */
function credential(over: { deviceId?: string; lease: string; exp: number }): Credential {
  return {
    deviceId: over.deviceId ?? DEVICE,
    clientId: "cl_test",
    lease: over.lease,
    exp: over.exp,
  };
}

/** The account, as far as these tests need it: an answer per URL fragment, and what it was asked. */
function account(answers: Record<string, { status?: number; body?: unknown }>) {
  const seen: string[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const cookies = init?.credentials === "include" ? " (cookie)" : "";
    seen.push((init?.method ?? "GET") + " " + url + cookies);
    for (const [needle, answer] of Object.entries(answers)) {
      if (!url.includes(needle)) continue;
      return Promise.resolve(
        new Response(JSON.stringify(answer.body ?? {}), {
          status: answer.status ?? 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.reject(new Error("this rig has no answer for " + url));
  };
  return { fetch, seen };
}

/** What an account that grants this browser a credential answers, leases and all. */
async function granted(over: { clientId?: string; exp?: number; deviceId?: string } = {}) {
  const clientId = over.clientId ?? "cl_granted";
  const exp = over.exp ?? NOW + 5 * MINUTE;
  // **THE DEVICE IS OPTIONAL HERE AND IT IS NOT OPTIONAL IN THE ACCOUNT** (`answerWithLease` answers
  // `{lease, deviceId, clientId, exp}`): a page that only has a ticket has no device of its own, so the
  // answer is the ONLY place one can come from -- and a test that left it out exercises the refusal instead.
  // The default stays out on purpose: the tests below that DO pass a device read it off the answer, and the
  // ones that predate this ask `remoteCredential` for a device they already know.
  return {
    body: {
      lease: await lease({ clientId, exp }),
      clientId,
      exp,
      ...(over.deviceId === undefined ? {} : { deviceId: over.deviceId }),
    },
  };
}

Deno.test("the page knows which device it is about, and only where a device is named", () => {
  assertEquals(deviceInPath("/d/" + DEVICE + "/"), DEVICE);
  assertEquals(
    deviceInPath("/d/" + DEVICE),
    DEVICE,
    "the id is the first segment below the prefix",
  );
  assertEquals(deviceInPath("/d/" + DEVICE + "/a/s1"), DEVICE);
  assertEquals(
    deviceInPath("/d/" + DEVICE.toUpperCase() + "/a/s1"),
    DEVICE,
    "the relay lowercases it",
  );
  // AND NOT ONE OF THESE IS A DEVICE: the client's own files, the account's pages and the root are served by
  // the SAME origin, and a page that names no device has no tunnel to hold.
  for (const path of ["/", "/account", "/d/", "/devices", "/settings", "/d/%2e%2e/"]) {
    assertEquals(deviceInPath(path), null, path + " is not a device");
  }
});

Deno.test("the socket is this origin's own peer path for that device, ws or wss by scheme", () => {
  assertEquals(
    tunnelUrl("http://127.0.0.1:8831", DEVICE),
    "ws://127.0.0.1:8831/d/" + DEVICE + "/panel",
  );
  assertEquals(
    tunnelUrl("https://relay.loombot.ai", DEVICE),
    "wss://relay.loombot.ai/d/" + DEVICE + "/panel",
    "the page is served over https on the deployment, so its socket is wss",
  );
});

Deno.test("a ticket in the address is SPENT, and what is kept is the LEASE, under the device's own key", async () => {
  const store = deviceStore(local(), DEVICE);
  const rig = account({ "/client/ticket": await granted({ clientId: "cl_ticket" }) });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "?ticket=tkt_abc",
    now: NOW,
  });
  assertEquals(got.ok, true, got.ok ? "" : got.why);
  if (!got.ok) return;
  assertEquals(got.credential.clientId, "cl_ticket");
  assertEquals(got.credential.deviceId, DEVICE, "the device is the one the page's path names");
  assertEquals(got.spentTicket, true, "the address carried a ticket, and it is spent");
  assertEquals(
    JSON.parse(store!.getItem(CREDENTIAL_KEY) ?? "{}").lease.startsWith("loom-client."),
    true,
    "what is kept is the LEASE, never the ticket",
  );
  assertEquals(rig.seen.length, 1, "a ticket needs no second call");
  assertEquals(rig.seen[0].includes("/client/ticket"), true);
});

Deno.test("a credential this browser holds is used as it is, without asking anybody", async () => {
  const held = credential({ lease: await lease(), exp: NOW + 10 * MINUTE });
  const store = deviceStore(
    local({ key: CREDENTIAL_KEY + ":" + DEVICE, value: JSON.stringify(held) }),
    DEVICE,
  );
  const rig = account({});
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, true, got.ok ? "" : got.why);
  if (!got.ok) return;
  assertEquals(got.credential, held);
  assertEquals(rig.seen, [], "nothing was asked of the account");
});

Deno.test("one that is close to running out is RENEWED, and the renewal is what is kept", async () => {
  const held = credential({ lease: await lease({ exp: NOW + MINUTE }), exp: NOW + MINUTE });
  const store = deviceStore(
    local({ key: CREDENTIAL_KEY + ":" + DEVICE, value: JSON.stringify(held) }),
    DEVICE,
  );
  const rig = account({
    "/client/lease": await granted({ clientId: "cl_test", exp: NOW + 20 * MINUTE }),
  });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, true, got.ok ? "" : got.why);
  if (!got.ok) return;
  assertEquals(got.credential.exp, NOW + 20 * MINUTE);
  assertEquals(rig.seen.length, 1);
  assertEquals(rig.seen[0].includes("/client/lease"), true);
  assertEquals(
    rig.seen[0].includes("(cookie)"),
    true,
    "a renewal is on behalf of a signed-in browser",
  );
  assertEquals(
    JSON.parse(store!.getItem(CREDENTIAL_KEY) ?? "{}").exp,
    NOW + 20 * MINUTE,
    "the renewal is what is left behind",
  );
});

Deno.test("with nothing in hand the ACCOUNT is asked, and its ticket is spent the same way", async () => {
  const store = deviceStore(local(), DEVICE);
  const rig = account({
    ["/devices/" + DEVICE + "/use"]: { body: { clientId: "cl_use", ticket: "tkt_use" } },
    "/client/ticket": await granted({ clientId: "cl_use" }),
  });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, true, got.ok ? "" : got.why);
  if (!got.ok) return;
  assertEquals(got.credential.clientId, "cl_use");
  assertEquals(
    got.spentTicket,
    false,
    "no ticket was in the address; the account's was spent in hand",
  );
  assertEquals(rig.seen.length, 2);
  assertEquals(rig.seen[0].includes("/devices/" + DEVICE + "/use"), true);
  assertEquals(rig.seen[1].includes("/client/ticket"), true);
});

Deno.test("a browser nobody has signed in gets a SENTENCE, and no credential is invented", async () => {
  const store = deviceStore(local(), DEVICE);
  const rig = account({ "/devices/": { status: 401, body: { error: "no_session" } } });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, false);
  if (got.ok) return;
  assert(got.why.includes("Sign in"), "the sentence has to say what a person can do: " + got.why);
  assertEquals(store!.getItem(CREDENTIAL_KEY), null);
});

Deno.test("another device's credential is not this device's, and is not destroyed either", async () => {
  const theirs = credential({
    deviceId: OTHER,
    lease: await lease({ deviceId: OTHER }),
    exp: NOW + 10 * MINUTE,
  });
  const store = deviceStore(
    local({ key: CREDENTIAL_KEY + ":" + DEVICE, value: JSON.stringify(theirs) }),
    DEVICE,
  );
  const rig = account({ "/devices/": { status: 401 } });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, false, "a credential for another machine is not this page's");
  assertEquals(
    JSON.parse(store!.getItem(CREDENTIAL_KEY) ?? "{}").deviceId,
    OTHER,
    "the other device's credential is left where it was",
  );
});

Deno.test("a KICK clears the credential and is not retried", async () => {
  const held = credential({ lease: await lease({ exp: NOW + MINUTE }), exp: NOW + MINUTE });
  const store = deviceStore(
    local({ key: CREDENTIAL_KEY + ":" + DEVICE, value: JSON.stringify(held) }),
    DEVICE,
  );
  const rig = account({ "/client/lease": { status: 403, body: { error: "revoked" } } });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, false);
  assertEquals(
    store!.getItem(CREDENTIAL_KEY),
    null,
    "a revoked credential is worthless and is dropped",
  );
  assertEquals(rig.seen.length, 1, "a kick is not asked about twice");
});

Deno.test("a browser that keeps nothing still works for this page's life", async () => {
  const rig = account({ "/client/ticket": await granted({ clientId: "cl_nostore" }) });
  const got = await ask({
    deviceId: DEVICE,
    fetch: rig.fetch as unknown as typeof fetch,
    store: null,
    search: "?ticket=tkt",
    now: NOW,
  });
  assertEquals(got.ok, true, got.ok ? "" : got.why);
  if (!got.ok) return;
  assertEquals(got.credential.clientId, "cl_nostore");
});

/**
 * THE BROWSER’S OWN STORE, WHICH THIS PROCESS ALREADY HAS ONE OF: Deno has a working `localStorage`, so a
 * test that did not replace it would read and write the MACHINE’s, and a pointer one test wrote would be
 * found by the next (`tests/relay_peer_page_test.ts` replaces it for the same reason). `lastDevice` and
 * `rememberDevice` reach it through `globalThis`, which is the seam a browser is not.
 */
function browserStore(seed?: { key: string; value: string }) {
  const store = local(seed);
  const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  return {
    store,
    restore: () => {
      if (saved === undefined) Reflect.deleteProperty(globalThis, "localStorage");
      else Object.defineProperty(globalThis, "localStorage", saved);
    },
  };
}

Deno.test("a page is about the device its ADDRESS, its POINTER or its TICKET names -- IN THAT ORDER", () => {
  // THE ADDRESS, which is what a rig and an old bookmark have.
  assertEquals(
    deviceForPage({ pathname: "/d/" + DEVICE + "/a/s1", ticket: null, remembered: null }),
    { deviceId: DEVICE, known: true },
  );
  // THE POINTER, which is all a RETURNING browser has: the client is served at the ROOT of its own host, so
  // the device left the address and `lastDevice` is what the last successful claim wrote down.
  assertEquals(
    deviceForPage({ pathname: "/", ticket: null, remembered: OTHER }),
    { deviceId: OTHER, known: true },
  );
  // **AND THE TICKET, WHICH NAMES ONE WITHOUT NAMING IT -- THE CASE THAT WAS BROKEN.** It is the only thing a
  // browser that has never been to this host is handed (`apps/loom-account/src/clients.ts` `phoneLink`), so
  // `known: false` is not a nicety: it is the difference between a first visit that can be claimed and one
  // that can never be (the account is the only party that knows which device it was minted for).
  assertEquals(
    deviceForPage({ pathname: "/", ticket: "tkt_first", remembered: null }),
    { deviceId: null, known: false },
    "a ticket gives the page the RIGHT TO ASK, not an id",
  );
  // THE ORDER MATTERS, so that a ticket left in a history entry cannot move a browser off the machine it is
  // already on: the address wins, then the pointer, and only then the ticket.
  assertEquals(
    deviceForPage({ pathname: "/d/" + DEVICE, ticket: "tkt_other", remembered: OTHER }),
    { deviceId: DEVICE, known: true },
  );
  assertEquals(
    deviceForPage({ pathname: "/", ticket: "tkt_other", remembered: OTHER }),
    { deviceId: OTHER, known: true },
  );
  // NOTHING AT ALL IS NOT A DEVICE: no address, no pointer, no ticket is a page with nobody to ask.
  assertEquals(deviceForPage({ pathname: "/", ticket: null, remembered: null }), null);
  assertEquals(deviceForPage({ pathname: "/settings", ticket: null, remembered: null }), null);
});

Deno.test("THE FIRST VISIT: a ticket at the root is claimed, and the visit AFTER it is held by the pointer", async () => {
  const browser = browserStore();
  try {
    // NO ADDRESS AND NO POINTER: a browser that has never been here, which is every phone the first time.
    const first = deviceForPage({
      pathname: "/",
      ticket: ticketFromSearch("?ticket=tkt_first"),
      remembered: lastDevice(),
    });
    assertEquals(first, { deviceId: null, known: false });
    if (first === null) return;
    // THE CLAIM, with the store `hold` passes for a device it does not know yet: `null`, because an item
    // named by no device is one nothing can ever find again (`deviceStore` names the item by device).
    const rig = account({
      "/client/ticket": await granted({
        clientId: "cl_first",
        exp: NOW + 10 * MINUTE,
        deviceId: DEVICE,
      }),
    });
    const claimed = await ask({
      deviceId: first.deviceId,
      fetch: rig.fetch as unknown as typeof fetch,
      store: null,
      search: "?ticket=tkt_first",
      now: NOW,
    });
    assertEquals(claimed.ok, true, claimed.ok ? "" : claimed.why);
    if (!claimed.ok) return;
    assertEquals(
      claimed.credential.deviceId,
      DEVICE,
      "the device comes out of the ACCOUNT’S answer: it is the only party that knows which one the ticket named",
    );
    // AND THIS IS THE LINE `hold` RUNS WITH IT (client/remote.js): kept under THAT device’s key, and
    // remembered, so the next visit has something to read before it has anything to ask.
    assertEquals(writeCredential(deviceStore(browser.store, DEVICE)!, claimed.credential), true);
    rememberDevice(claimed.credential.deviceId);
    assertEquals(lastDevice(), DEVICE, "the pointer is what the next visit has");
    // THE VISIT AFTER IT: no ticket in the address (it is spent and `history.replaceState` took it off the
    // bar) and no device in the path -- the pointer and the credential it names are the whole of it. A fix
    // that claimed the ticket but kept it under no device would die HERE, which is the point of this test.
    const second = deviceForPage({ pathname: "/", ticket: null, remembered: lastDevice() });
    assertEquals(second, { deviceId: DEVICE, known: true });
    const held = await ask({
      deviceId: second!.deviceId,
      fetch: rig.fetch as unknown as typeof fetch,
      store: deviceStore(browser.store, second!.deviceId),
      search: "",
      now: NOW,
    });
    assertEquals(held.ok, true, held.ok ? "" : held.why);
    if (!held.ok) return;
    assertEquals(
      held.credential.clientId,
      "cl_first",
      "the credential this browser kept is what it holds",
    );
    assertEquals(rig.seen.length, 1, "and the second visit asks the account NOTHING");
  } finally {
    browser.restore();
  }
});

Deno.test("a page that cannot name a machine asks NOBODY: no id is invented and no request is made", async () => {
  // THIS IS THE LINE THAT WAS MISSING. Without it the page went on to `/devices/<id>/use` with no id in it --
  // a request about a machine the page cannot name, answered (at best) with a 404 the page then had to
  // explain. The rig has NO answers, so a request is an error rather than a quiet pass.
  const rig = account({});
  const got = await ask({
    deviceId: null,
    fetch: rig.fetch as unknown as typeof fetch,
    store: null,
    search: "",
    now: NOW,
  });
  assertEquals(got.ok, false);
  assertEquals(rig.seen, [], "nothing was asked");
});

Deno.test("a ticket that does not work, on a page that has nothing else, is the ACCOUNT’S sentence -- once", async () => {
  const rig = account({
    "/client/ticket": {
      status: 403,
      body: { error: "ticket_spent", message: "that ticket has already been used" },
    },
  });
  const got = await ask({
    deviceId: null,
    fetch: rig.fetch as unknown as typeof fetch,
    store: null,
    search: "?ticket=" + "tkt_gone",
    now: NOW,
  });
  assertEquals(got.ok, false);
  if (got.ok) return;
  assertEquals(
    got.why,
    "that ticket has already been used",
    "the account’s own words are the one thing a person holding a phone can act on",
  );
  assertEquals(
    rig.seen.length,
    1,
    "and there is no second call to make about a machine with no id",
  );
});

Deno.test("an answer that names no device is REFUSED, rather than a credential for a guessed device", async () => {
  // THE CONTRACT BETWEEN THE TWO REPOSITORIES, pinned here because the first-visit path rests on it: the
  // account owns the ticket, so the account is what says which machine it was for (`answerWithLease` answers
  // `{lease, deviceId, clientId, exp}`). An answer without one cannot become a credential -- there is no
  // device to pin the tunnel to (`pinnedDeviceId`) and no key to keep it under.
  const rig = account({ "/client/ticket": await granted({ clientId: "cl_nameless" }) });
  const got = await ask({
    deviceId: null,
    fetch: rig.fetch as unknown as typeof fetch,
    store: null,
    search: "?ticket=tkt_nameless",
    now: NOW,
  });
  assertEquals(got.ok, false);
  if (got.ok) return;
  assertEquals(got.why, "the account answered without a credential");
  assertEquals(rig.seen.length, 1);
});

Deno.test("the flattened crypto the client's build aliases is the bytes its sources make", async () => {
  // THE ARTIFACT RULE, on the third committed bundle: `relay/peer/noble.js` is what `tools/page_build.ts`
  // points `@noble/...` at for the remote client's build, and a stale one would be a client running a cipher
  // its sources no longer name. Built into a temporary directory and COMPARED, for the reason
  // `tests/relay_subresources_test.ts` gives: a test that rewrites the file it checks cannot fail.
  const scratch = await Deno.makeTempDir({ prefix: "loom-noble-" });
  try {
    const fresh = await renderNoble(scratch);
    const shipped = await Deno.readTextFile(new URL("../relay/peer/noble.js", import.meta.url));
    assertEquals(
      shipped,
      fresh,
      "relay/peer/noble.js is stale: run deno run -A relay/peer/build.ts",
    );
    assert(shipped.includes("export"), "the names have to survive for the client's bundler");
  } finally {
    await Deno.remove(scratch, { recursive: true });
  }
});
