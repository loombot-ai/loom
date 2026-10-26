/**
 * THE MACHINE'S PUSH, AS TESTS (card t20261025-042734-8733). The crypto is the spike's, ported
 * (`loomd/push_web.ts`), and the shape is the spike's test suite - because the spike's verdict was
 * earned exactly the way this file judges:
 *
 *   1. the body the machine sends opens under an INDEPENDENT implementation of RFC 8291 - the
 *      decryptor below is written from the specification, not from `push_web.ts`;
 *   2. the bytes are BYTE-FOR-BYTE what the reference implementation sends, both sides pinned to the
 *      same randomness - because the spike's first round trip passed WITH a fault in it: the
 *      decryptor and the encryptor were the same hand, and shared it. Three judgments, none of them
 *      ours alone: the bytes are equal; the reference's bytes open under the from-the-spec
 *      decryptor; our bytes open under the reference's own decryptor;
 *   3. the VAPID token verifies against the public key the page subscribes with, and names the
 *      endpoint's ORIGIN as `aud` (a mismatch there is a 403, not a dropped message);
 *   4. a 404 or 410 prunes and anything else does not, because a subscription pruned on a 500 is a
 *      phone that silently stops being pushed to;
 *   5. the config the machine keeps: a subscription handed over lands in
 *      `<scope>/.loom/push.json`, a subscription made for another key is refused with a sentence,
 *      and the pruned one is gone from the file;
 *   6. the key the machine MINTS (`ensureKey`, card t20261026-050929-85ce): the first ask generates
 *      the pair and serves the public half (the file 0600), a second ask lands on the SAME key -
 *      nothing is regenerated, and a held subscription survives - and the served half verifies the
 *      signing key, the crypto acceptance from the card above, reused.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
// THE REFERENCE, OR RATHER ITS CRYPTO CORE: `web-push`'s own `encrypt` mints its salt and ephemeral
// key internally and offers no way to pin them, so the byte-level comparison pins those two itself
// and calls the function web-push calls - `encryption-helper.js` in that package wraps exactly this
// `ece.encrypt` with a random salt and a random sender key.
import { decrypt as eceDecrypt, encrypt as eceEncrypt } from "http_ece";
import { Buffer } from "node:buffer";
import { createECDH } from "node:crypto";
import {
  PushConfigError,
  pushPathOf,
  PushStore,
  pushTo,
  type StoredSubscription,
} from "../loomd/push.ts";
import {
  b64urlToBytes,
  bytesToB64url,
  encrypt,
  vapidAuthorization,
  vapidPublicKey,
} from "../loomd/push_web.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { aBrowser, aVapidKey, decrypt } from "./fixtures/push_decrypt.ts";

const encoder = new TextEncoder();
// (the LAST line of this file registers the sweep, per the fixture's own rule)

Deno.test("the push body opens with an independent RFC 8291 implementation", async () => {
  const browser = await aBrowser();
  const payload = { title: "loom", body: "a-session - a turn finished" };
  const body = await encrypt(payload, browser.keys);
  const opened = await decrypt(body, browser);
  assertEquals(JSON.parse(new TextDecoder().decode(opened)), payload);
  // AND THE PAYLOAD IS NOT IN THERE IN THE CLEAR: a body that still says "a turn finished" is not
  // encrypted at all - the failure the spike existed to rule out, because the push service answers
  // a plain JSON body with a 201 and the browser drops it in silence.
  assert(
    !new TextDecoder().decode(body).includes("a turn finished"),
    "the payload is readable in the body: this is not encrypted",
  );
});

Deno.test("the payload's decided shape survives the encryption whole", async () => {
  // THE FORMAT (card 8733): title, subtitle, body, tag. The encryption does not know the shape - it
  // is JSON in, JSON out - so this pins that nothing in the port trims it.
  const browser = await aBrowser();
  const payload = {
    title: "loom",
    subtitle: "MacBook Air",
    body: "my-session - a decision is waiting",
    tag: "my-session",
  };
  const opened = await decrypt(await encrypt(payload, browser.keys), browser);
  assertEquals(JSON.parse(new TextDecoder().decode(opened)), payload);
});

Deno.test("an EMPTY push is legal: the same record, with nothing in it", async () => {
  const browser = await aBrowser();
  const body = await encrypt(null, browser.keys);
  assertEquals((await decrypt(body, browser)).length, 0);
});

/**
 * THE BYTE-EQUIVALENCE JUDGE. The same payload, the same subscription keys, and the SAME pinned salt
 * and sender key, which is what makes byte equality possible at all (each side's randomness is the
 * only degree of freedom left).
 */
Deno.test("our encrypted push is byte-for-byte what the reference implementation sends", async () => {
  const browser = await aBrowser();
  const sender = createECDH("prime256v1");
  sender.generateKeys();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const payload = { title: "loom", body: "a-session - a turn finished" };
  const json = JSON.stringify(payload);

  const reference = eceEncrypt(Buffer.from(json), {
    version: "aes128gcm",
    dh: browser.keys.p256dh,
    privateKey: sender,
    authSecret: browser.keys.auth,
    salt: bytesToB64url(salt),
  });
  const ours = await encrypt(payload, browser.keys, {
    salt,
    senderPrivate: ecdhToPrivateJwk(sender),
  });

  assertEquals(
    Buffer.from(reference).toString("hex"),
    Buffer.from(ours).toString("hex"),
    "the two implementations disagree on the bytes: header layout, key derivation or padding",
  );

  // NEITHER SIDE JUDGES ITSELF. The reference's output opens under OUR from-the-spec decryptor, and
  // OUR output opens under the reference's own decryptor - fed the subscription's private key, which
  // WebCrypto exported as a JWK and node rebuilt from `d`.
  assertEquals(
    new TextDecoder().decode(await decrypt(new Uint8Array(reference), browser)),
    json,
  );
  const ua = createECDH("prime256v1");
  const privateJwk = await crypto.subtle.exportKey("jwk", browser.pair.privateKey);
  ua.setPrivateKey(Buffer.from(b64urlToBytes(privateJwk.d as string)));
  assertEquals(
    eceDecrypt(Buffer.from(ours), {
      version: "aes128gcm",
      privateKey: ua,
      authSecret: browser.keys.auth,
    }).toString(),
    json,
  );
});

/** The subscription-side ephemeral key as a JWK both crypto stacks read: node mints it, WebCrypto imports it. */
function ecdhToPrivateJwk(sender: ReturnType<typeof createECDH>): JsonWebKey {
  const pub = new Uint8Array(sender.getPublicKey());
  return {
    kty: "EC",
    crv: "P-256",
    x: bytesToB64url(pub.slice(1, 33)),
    y: bytesToB64url(pub.slice(33, 65)),
    d: bytesToB64url(new Uint8Array(sender.getPrivateKey())),
  };
}

Deno.test("the VAPID token verifies, and names the endpoint's origin as aud", async () => {
  const vapid = await aVapidKey();
  const now = Date.UTC(2026, 9, 24, 12, 0, 0);
  const endpoint = "https://web.push.apple.com/QGVsbG8";
  const authorization = await vapidAuthorization(endpoint, {
    jwk: vapid.jwk,
    subject: "mailto:spike@loombot.ai",
  }, now);
  assertStringIncludes(authorization, "vapid t=");
  const [token, k] = authorization.slice("vapid ".length).split(", ");
  assertEquals(k.slice(2), vapidPublicKey(vapid.jwk));
  const [header, claims, signature] = token.slice(2).split(".");
  assertEquals(JSON.parse(new TextDecoder().decode(b64urlToBytes(header))), {
    typ: "JWT",
    alg: "ES256",
  });
  const parsed = JSON.parse(new TextDecoder().decode(b64urlToBytes(claims)));
  assertEquals(parsed.aud, "https://web.push.apple.com");
  assertEquals(parsed.sub, "mailto:spike@loombot.ai");
  // TWELVE HOURS, NOT A MINUTE AND NOT A DAY: RFC 8292 caps it at 24.
  assertEquals(parsed.exp - Math.floor(now / 1000), 12 * 60 * 60);
  const verified = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    vapid.verifier,
    b64urlToBytes(signature),
    encoder.encode(header + "." + claims),
  );
  assert(verified, "the signature does not verify against the public key the page subscribes with");
});

Deno.test("a dead subscription is pruned and a broken push service is not", async () => {
  const browser = await aBrowser();
  const vapid = await aVapidKey();
  const subscription: StoredSubscription = {
    endpoint: "https://web.push.apple.com/QGVsbG8",
    keys: browser.keys,
    at: 0,
  };
  const real = globalThis.fetch;
  const seen: { headers: Headers; body: Uint8Array | null }[] = [];
  try {
    for (
      const [status, pruned] of [[201, false], [410, true], [404, true], [500, false]] as const
    ) {
      globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
        seen.push({
          headers: new Headers(init?.headers),
          body: init?.body === undefined ? null : new Uint8Array(init.body as ArrayBuffer),
        });
        return Promise.resolve(new Response(null, { status }));
      }) as typeof fetch;
      const answer = await pushTo(subscription, { title: "loom", body: "s - a turn finished" }, {
        jwk: vapid.jwk,
        subject: "mailto:spike@loombot.ai",
      });
      assertEquals(answer.status, status);
      assertEquals(
        answer.pruned,
        pruned,
        "a " + status + " answered " + (pruned ? "kept" : "pruned"),
      );
    }
  } finally {
    globalThis.fetch = real;
  }
  const headers = seen[0].headers;
  assertEquals(headers.get("content-encoding"), "aes128gcm");
  assertEquals(headers.get("content-type"), "application/octet-stream");
  assertEquals(headers.get("ttl"), "86400");
  assert((headers.get("authorization") ?? "").startsWith("vapid t="));
  // THE BODY CROSSED AS THE ENCRYPTED RECORD, not as JSON, which is the failure this spike exists to avoid.
  assert(seen[0].body !== null && seen[0].body.length > 100);
});

/** A scratch workdir per test, so the config file is read back the way the machine reads it. */
async function withStore(what: (store: PushStore, scope: string) => Promise<void>): Promise<void> {
  const scope = await scratchDir("push_store_");
  await what(PushStore.load(scope), scope);
}

/** A store whose key is ALREADY ON FILE - the shape a machine that has toggled once loads with:
 * the key is in push.json, and nothing mints a new one over it. (The paste route that used to put
 * a key there is gone; the file is what the machine would have loaded either way.) */
async function withKeyedStore(
  what: (
    store: PushStore,
    scope: string,
    vapid: Awaited<ReturnType<typeof aVapidKey>>,
  ) => Promise<void>,
): Promise<void> {
  const scope = await scratchDir("push_store_");
  const vapid = await aVapidKey();
  await Deno.mkdir(join(scope, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    pushPathOf(scope),
    JSON.stringify({ vapid: { ...vapid.jwk, sub: "mailto:loom@example.com" }, subscriptions: [] }) +
      "\n",
  );
  await what(PushStore.load(scope), scope, vapid);
}

function aSubscriptionJson(keys: { p256dh: string; auth: string }, applicationServerKey: string) {
  return {
    endpoint: "https://web.push.apple.com/QGVsbG8",
    expirationTime: null,
    keys,
    applicationServerKey,
  };
}

Deno.test("a subscription handed over lands in the machine's config, and stays there", async () => {
  await withKeyedStore(async (store, scope, vapid) => {
    const browser = await aBrowser();
    const jwkWithSub = { ...vapid.jwk, sub: "mailto:loom@example.com" };
    // Refused before the key: a subscription is only good for the key it was made with, and "not-
    // the-key" is not the half the machine serves.
    try {
      store.addSubscription(aSubscriptionJson(browser.keys, "not-the-key"), Date.now());
      throw new Error("a subscription was accepted with no key in the config");
    } catch (e) {
      assert(e instanceof PushConfigError, "the refusal was not a sentence: " + String(e));
    }
    const accepted = store.addSubscription(
      aSubscriptionJson(browser.keys, vapidPublicKey(jwkWithSub)),
      1234,
    );
    assertEquals(accepted.endpoint, "https://web.push.apple.com/QGVsbG8");
    assertEquals(store.enabled, true);
    // ON DISK, not only in memory - the machine may be restarted before the first push.
    const file = JSON.parse(await Deno.readTextFile(pushPathOf(scope)));
    assertEquals(file.subscriptions.length, 1);
    assertEquals(file.subscriptions[0].endpoint, accepted.endpoint);
    assertEquals(file.vapid.d, vapid.jwk.d);
    assertEquals(file.vapid.sub, "mailto:loom@example.com");
    // AND IT LOADS BACK the same, which is what a restarted loomd reads.
    const again = PushStore.load(scope);
    assertEquals(again.enabled, true);
    assertEquals(again.subscriptions.length, 1);
    assertEquals(again.publicKeyOf(), vapidPublicKey(jwkWithSub));
  });
});

Deno.test("a subscription made for another key is refused with a sentence", async () => {
  await withKeyedStore(async (store) => {
    const browser = await aBrowser();
    try {
      store.addSubscription(aSubscriptionJson(browser.keys, bytesToB64url(new Uint8Array(65))), 0);
      throw new Error("a mismatched subscription was accepted");
    } catch (e) {
      assert(e instanceof PushConfigError, "the refusal was not a PushConfigError: " + String(e));
      // THE SENTENCE NAMES THE MISMATCH, so the row can show the next step rather than a code.
      assert(
        e.message.includes("different VAPID key"),
        "the refusal does not say what was wrong: " + e.message,
      );
    }
    assertEquals(store.subscriptions.length, 0);
  });
});

Deno.test("OFF drops the subscriptions and keeps the key", async () => {
  await withKeyedStore(async (store, _scope, vapid) => {
    const browser = await aBrowser();
    store.addSubscription(aSubscriptionJson(browser.keys, vapidPublicKey(vapid.jwk)), 1);
    assertEquals(store.subscriptions.length, 1);
    // OFF drops the subscriptions and KEEPS the key: it is this machine's identity as a pusher, not
    // a switch, and re-enabling is one subscription away.
    store.clear();
    assertEquals(store.enabled, false);
    assertEquals(store.publicKeyOf(), vapidPublicKey(vapid.jwk));
  });
});

Deno.test("a pruned subscription is gone from the config", async () => {
  await withKeyedStore(async (store, scope, vapid) => {
    const browser = await aBrowser();
    store.addSubscription(aSubscriptionJson(browser.keys, vapidPublicKey(vapid.jwk)), 3);
    const other = await aBrowser();
    store.addSubscription(
      {
        ...aSubscriptionJson(other.keys, vapidPublicKey(vapid.jwk)),
        endpoint: "https://web.push.apple.com/OTHER",
      },
      4,
    );
    assertEquals(store.subscriptions.length, 2);
    store.prune("https://web.push.apple.com/OTHER");
    assertEquals(store.subscriptions.length, 1);
    // AND THE FILE AGREES: the prune is a write, not a memory edit the next restart undoes.
    const file = JSON.parse(await Deno.readTextFile(pushPathOf(scope)));
    assertEquals(file.subscriptions.length, 1);
    // Pruning an endpoint that is not there changes nothing and writes nothing it would regret.
    store.prune("https://web.push.apple.com/ABSENT");
    assertEquals(store.subscriptions.length, 1);
    assertEquals(store.subscriptions[0].endpoint, "https://web.push.apple.com/QGVsbG8");
  });
});

Deno.test("a subscription is stored once, whatever the phone does", async () => {
  await withKeyedStore(async (store, _scope, vapid) => {
    const browser = await aBrowser();
    const sub = aSubscriptionJson(browser.keys, vapidPublicKey(vapid.jwk));
    for (let i = 0; i < 3; i++) store.addSubscription(sub, i);
    // One phone that subscribed three times is ONE subscription - the same endpoint replaced its
    // row, the way the spike's store deduped.
    assertEquals(store.subscriptions.length, 1);
    assertEquals(store.subscriptions[0].at, 2, "a re-subscribe did not refresh the row");
  });
});

Deno.test("a malformed subscription is refused by name, and nothing is stored", async () => {
  await withKeyedStore(async (store, scope) => {
    const before = await Deno.readTextFile(pushPathOf(scope));
    for (
      const bad of [null, "x", 42, { endpoint: "http://insecure.example/x" }, {
        endpoint: "https://ok.example",
      }]
    ) {
      try {
        store.addSubscription(bad, 0);
        throw new Error("accepted " + JSON.stringify(bad));
      } catch (e) {
        assert(e instanceof PushConfigError, "not a sentence: " + String(e));
      }
    }
    assertEquals(await Deno.readTextFile(pushPathOf(scope)), before, "a refusal wrote to the file");
    assertEquals(join(scope, ".loom", "push.json"), pushPathOf(scope));
  });
});

Deno.test("a key that cannot sign is refused when the config is READ, not when a push needs it", async () => {
  const scope = await scratchDir("push_store_");
  await Deno.mkdir(join(scope, ".loom"), { recursive: true });
  await Deno.writeTextFile(
    pushPathOf(scope),
    JSON.stringify({ vapid: { kty: "RSA" }, subscriptions: [] }) + "\n",
  );
  try {
    PushStore.load(scope);
    throw new Error("accepted an RSA key");
  } catch (e) {
    assert(e instanceof PushConfigError);
    assert(e.message.includes("P-256"), "the refusal does not name the shape: " + e.message);
  }
});

// THE MINTED KEY (card t20261026-050929-85ce): the machine generates its own pair the first time
// something needs one, and nobody pastes anything. Three judgements: the first ask generates and
// serves; a second ask lands on the same key; and the served half verifies the signing key.

Deno.test("the first toggle mints the machine's key, serves its public half, and the file is 0600", async () => {
  await withStore(async (store, scope) => {
    assertEquals(store.publicKeyOf(), undefined, "a machine that has never toggled has no key");
    const served = await store.ensureKey();
    // THE RAW HALF: an uncompressed P-256 point - 65 bytes, 87 base64url characters.
    assertEquals(served.length, 87);
    assertEquals(store.publicKeyOf(), served);
    assertEquals(store.enabled, false, "a key with no subscription is not pushing yet");
    // ON DISK, 0600: the private half is in the file, and it is this machine's secret. The shape is
    // the five fields the signer reads, and the subject is the module's own default - the mint asked
    // nobody, so the constant is what signs.
    const mode = Deno.statSync(pushPathOf(scope)).mode ?? 0;
    assertEquals(mode & 0o777, 0o600);
    const file = JSON.parse(await Deno.readTextFile(pushPathOf(scope)));
    assertEquals(file.vapid.kty, "EC");
    assertEquals(file.vapid.crv, "P-256");
    assert(typeof file.vapid.x === "string" && file.vapid.x.length > 0);
    assert(typeof file.vapid.y === "string" && file.vapid.y.length > 0);
    assert(typeof file.vapid.d === "string" && file.vapid.d.length > 0);
    assertEquals(file.vapid.sub, "mailto:spike@loombot.ai");
    assertEquals(file.subscriptions, []);
    // AND IT LOADS BACK the same: a restarted loomd serves the same half, not a new key.
    assertEquals(PushStore.load(scope).publicKeyOf(), served);
  });
});

Deno.test("a second toggle lands on the SAME key: nothing is regenerated, a held subscription survives", async () => {
  await withStore(async (store, scope) => {
    const first = await store.ensureKey();
    const browser = await aBrowser();
    // A subscription made with the first toggle's half, the way the flow hands it over.
    store.addSubscription(aSubscriptionJson(browser.keys, first), 1);
    assertEquals(store.enabled, true);
    const fileAfterFirst = await Deno.readTextFile(pushPathOf(scope));
    // THE SECOND TOGGLE - a second device's press, or this machine's own second one: the same half.
    // This is the mutant the card names: a toggle that regenerates an existing key breaks the held
    // subscription, because a subscription is bound to the key it was made with.
    assertEquals(await store.ensureKey(), first, "an existing key was regenerated");
    assertEquals(store.enabled, true, "the held subscription did not survive the second toggle");
    assertEquals(store.subscriptions.length, 1);
    assertEquals(
      await Deno.readTextFile(pushPathOf(scope)),
      fileAfterFirst,
      "the second toggle rewrote the config",
    );
    // AND A RESTART lands on it too: the key on file is the key, not a prompt to mint another.
    assertEquals(await PushStore.load(scope).ensureKey(), first);
  });
});

Deno.test("the served public half verifies the signing key (the crypto acceptance, reused)", async () => {
  await withStore(async (store, scope) => {
    const served = await store.ensureKey();
    // THE KEY ON FILE signs - through the machine's own signing path, `vapidAuthorization` - and the
    // token it signs is VERIFIED against the half the machine SERVES, imported from the raw bytes a
    // browser would hold. A served half that is not the signing key's public half fails here, on
    // the machine, rather than as a 403 on a phone.
    const file = JSON.parse(await Deno.readTextFile(pushPathOf(scope)));
    const authorization = await vapidAuthorization(
      "https://web.push.apple.com/QGVsbG8",
      {
        jwk: {
          kty: file.vapid.kty,
          crv: file.vapid.crv,
          x: file.vapid.x,
          y: file.vapid.y,
          d: file.vapid.d,
        },
        subject: file.vapid.sub,
      },
    );
    assertStringIncludes(authorization, "vapid t=");
    const [token, k] = authorization.slice("vapid ".length).split(", ");
    assertEquals(k.slice(2), served, "the token does not name the served half");
    const verifying = await crypto.subtle.importKey(
      "raw",
      b64urlToBytes(served),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const [header, claims, signature] = token.slice(2).split(".");
    const verified = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifying,
      b64urlToBytes(signature),
      encoder.encode(header + "." + claims),
    );
    assert(verified, "the signature does not verify against the served public half");
  });
});

// THE SWEEP, as the fixture asks: this file's scratch dirs are removed when the suite is.
removeScratchAtEnd();
