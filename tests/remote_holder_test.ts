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
import { deviceInPath, deviceStore, remoteCredential, tunnelUrl } from "../client/remote.js";
import { type Credential, CREDENTIAL_KEY } from "../relay/peer/credential.ts";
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
async function granted(over: { clientId?: string; exp?: number } = {}) {
  const clientId = over.clientId ?? "cl_granted";
  const exp = over.exp ?? NOW + 5 * MINUTE;
  return { body: { lease: await lease({ clientId, exp }), clientId, exp } };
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
