// THE DOOR'S THREE EXCHANGES, END TO END, WITH THE SERVER AS THE ONLY THING UNDER TEST (2026-10-05).
//
// Nothing here is a browser: a "device" is a P-256 keypair this file generates, signs with and keeps, which
// is exactly what the page does with WebCrypto - so these tests are about the CONTRACT the page must meet,
// and they keep holding if the page is rewritten.
//
// The four properties that are not obvious from the route table (`loom-hq/docs/remote-access.md` 7.4d):
//   - the cookie is an OPAQUE id and `Path=/`, because a cookie scoped to the door is not sent to `/` or `/ws`;
//   - a code is spent by the attempt that presents it, whatever happens next;
//   - a nonce is one use, and it is spent even by a signature that is WRONG;
//   - an unreadable table refuses every device and still lets the master key in (`loom-hq/docs/remote-access.md` 7.7).

import { assertEquals, assertMatch, assertNotMatch } from "@std/assert";
import { DeviceRepo, devicesPath } from "../loombot/devices.ts";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { NonceTable, SessionTable } from "../loombot/sessions.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { noCodeIn } from "./pair_code_guard.ts";
import { signedBytes } from "../loombot/device_auth.ts";
import { cookieName, noteLoginSuccess } from "../loombot/auth.ts";
import { PairCode } from "../loombot/pair_code.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A browser-shaped cookie name: `loom_session_` plus eight hex characters of the scope. */
const PLANTED = /^loom_session_[0-9a-f]{8}=[A-Za-z0-9_-]+/;

/** ONE DEVICE: a P-256 keypair generated the way the page generates it, and the public half as this wire wants it. */
async function device(): Promise<{ priv: CryptoKey; pub: string }> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return { priv: pair.privateKey, pub: b64urlEncode(spki) };
}

/** The signature the device sends, over the EXACT bytes the server verifies (`device_auth.ts`). */
async function sign(priv: CryptoKey, id: string, nonce: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    priv,
    signedBytes(id, nonce),
  );
  return b64urlEncode(new Uint8Array(sig));
}

async function req(base: string, path: string, init: RequestInit = {}) {
  const res = await fetch("http://" + base + path, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const post = (value: unknown, cookie?: string) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(cookie === undefined ? {} : { cookie }) },
  body: JSON.stringify(value),
});

type World = {
  base: string;
  codes: PairCode;
  devices: DeviceRepo;
  sessions: SessionTable;
  nonces: NonceTable;
  home: string;
};

/** A real server on a real port, with its own HOME, device table, sessions and code store. */
async function withServer(
  fn: (w: World) => Promise<void>,
  opts: { devices?: (path: string) => Promise<DeviceRepo> } = {},
): Promise<void> {
  const root = await scratchDir("loombot_enroll_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const codes = new PairCode({});
  const path = devicesPath(home);
  const devices = opts.devices === undefined
    ? await DeviceRepo.open(path)
    : await opts.devices(path);
  const sessions = new SessionTable();
  const nonces = new NonceTable();
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    scope: home,
    hostname: "127.0.0.1",
    pairCodes: codes,
    devices,
    sessions,
    nonces,
  });
  const port = (server.addr as Deno.NetAddr).port;
  noteLoginSuccess();
  try {
    await fn({ base: "127.0.0.1:" + port, codes, devices, sessions, nonces, home });
  } finally {
    noteLoginSuccess();
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** Enroll one device and hand back everything a client would keep: the id, the private key and the cookie. */
async function enroll(w: World, label = "test phone") {
  const key = await device();
  const live = w.codes.mint();
  const res = await req(w.base, "/pairing/enroll", post({ code: live.code, pub: key.pub, label }));
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const id = (JSON.parse(res.body) as { device?: { id?: string } }).device?.id ?? "";
  return { res, key, cookie, id, code: live.code };
}

Deno.test("enroll: a code and a public key create a device, and the cookie that comes back opens the app", async () => {
  await withServer(async (w) => {
    const { res, key, cookie, id } = await enroll(w);
    assertEquals(res.status, 201, "enrollment is a creation");
    assertEquals(cookie.startsWith("loom_session_"), true, "the instance cookie name");
    assertNotMatch(cookie, /=v1\./, "an OPAQUE id: nothing about it is signed any more");
    assertEquals(w.devices.list().length, 1, "one row");
    assertEquals(
      w.devices.list()[0].pub,
      key.pub,
      "and it holds the PUBLIC half, which is not a secret",
    );
    assertEquals(w.devices.list()[0].label, "test phone");
    // THE POINT OF THE WHOLE EXCHANGE: the cookie is a session, and a session opens a route that needs one.
    const opened = await req(w.base, "/", {
      headers: { cookie: cookie.split("=")[0] + "=" + cookie.split("=")[1] },
    });
    assertEquals(opened.status, 200, "the cookie authorises a real request");
    assertEquals(id.length > 0, true);
  });
});

Deno.test("enroll: the session cookie is Path=/ - a cookie scoped to the door never reaches / or /ws", async () => {
  await withServer(async (w) => {
    const { res } = await enroll(w);
    const raw = res.headers.get("set-cookie") ?? "";
    assertMatch(raw, PLANTED);
    assertMatch(
      raw,
      /; Path=\/(;|$)/,
      'PATH IS / AND NOT THE DOOR: the symptom of the other choice is "I logged in and nothing changed"',
    );
    assertMatch(raw, /; HttpOnly(;|$)/, "no script may read it");
    assertMatch(raw, /; SameSite=Lax(;|$)/, "Lax, because a paired device arrives BY NAVIGATION");
    assertNotMatch(raw, /; Secure/, "not over plain http: a Secure cookie would never come back");

    // AND `Secure` FOLLOWS THE REQUEST, rather than being hardcoded either way: always-on would break
    // loopback (a Secure cookie is not stored over http at all), and always-off would hand a session cookie to
    // anyone on the path of an https deployment. The signal is the proxy header loombot already trusts for
    // nothing else, so this asserts the mechanism and not a guess about it.
    const overTls = await req(w.base, "/pairing/enroll", {
      ...post({ code: w.codes.mint().code, pub: (await device()).pub }),
      headers: { "content-type": "application/json", "x-forwarded-proto": "https" },
    });
    assertMatch(
      overTls.headers.get("set-cookie") ?? "",
      /; Secure/,
      "and over https it IS set",
    );
  });
});

Deno.test("enroll: a wrong code is refused, plants nothing, and adds no row", async () => {
  await withServer(async (w) => {
    const key = await device();
    const res = await req(w.base, "/pairing/enroll", post({ code: "000000", pub: key.pub }));
    assertEquals(res.status, 401);
    assertEquals(res.headers.get("set-cookie"), null, "nothing planted");
    assertEquals(w.devices.list().length, 0, "and the table is untouched");
  });
});

Deno.test("enroll: the code is spent by the attempt - a second enrollment with it is refused", async () => {
  await withServer(async (w) => {
    const first = await enroll(w);
    const other = await device();
    const again = await req(w.base, "/pairing/enroll", post({ code: first.code, pub: other.pub }));
    assertEquals(again.status, 401, "one code, one device");
    assertEquals(w.devices.list().length, 1, "and one row, not two");
  });
});

Deno.test("enroll: an unusable public key is refused, and the code does not survive it", async () => {
  await withServer(async (w) => {
    const live = w.codes.mint();
    const jwk = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
    ]);
    const jwkText = JSON.stringify(await crypto.subtle.exportKey("jwk", jwk.publicKey));
    const bad = await req(w.base, "/pairing/enroll", post({ code: live.code, pub: jwkText }));
    assertEquals(bad.status, 500, "loombot will not record what it cannot use");
    assertEquals(bad.headers.get("set-cookie"), null, "and no session came of it");
    assertEquals(w.devices.list().length, 0);
    // THE CODE IS GONE ANYWAY, and that is the invariant rather than an oversight: presenting a code spends it,
    // so there is no state in which "does this code still work?" has a different answer than "was it used?".
    const retry = await req(
      w.base,
      "/pairing/enroll",
      post({ code: live.code, pub: (await device()).pub }),
    );
    assertEquals(retry.status, 401, "the code was spent by the failed attempt");
  });
});

Deno.test("session: a device signs a challenge and gets a NEW cookie, with nobody at the machine", async () => {
  await withServer(async (w) => {
    const { key, id } = await enroll(w);
    const asked = await req(w.base, "/pairing/challenge", post({ id }));
    assertEquals(asked.status, 200);
    const nonce = (JSON.parse(asked.body) as { nonce: string }).nonce;
    assertEquals(typeof nonce, "string");
    const sig = await sign(key.priv, id, nonce);
    const got = await req(w.base, "/pairing/session", post({ id, nonce, sig }));
    assertEquals(got.status, 200, "the signature is the whole credential");
    const cookie = (got.headers.get("set-cookie") ?? "").split(";")[0];
    assertMatch(cookie, PLANTED);
    const opened = await req(w.base, "/", { headers: { cookie } });
    assertEquals(opened.status, 200, "and it opens the app");
  });
});

Deno.test("the door: no answer of the three exchanges - enroll, challenge, session - carries the code", async () => {
  // THE HALF OF THE INVARIANT `loombot_pair_code_test.ts` CANNOT WALK: there the three exchanges answer 405 (that
  // server has enrolled nobody), so their ANSWERS are only reachable here, where they carry state - a device
  // id, a nonce, a session. Same claim, over the responses there is something in.
  //
  // AND THE SHARPEST OF THE THREE IS THE ENROLLMENT: its request CARRIED the six digits in its body, so an
  // answer that echoed them back - in a field, in a message, in a `data:` URL - would be the credential on the
  // wire a second time. The code is SPENT by that enrollment (`pair_code.ts` `redeem`), which is why the two
  // answers after it can only be about the bytes, and why nothing here can revive it.
  await withServer(async (w) => {
    const first = await enroll(w);
    assertEquals(first.res.status, 201, "the enrollment the code bought");
    const asked = await req(w.base, "/pairing/challenge", post({ id: first.id }));
    assertEquals(asked.status, 200);
    const nonce = (JSON.parse(asked.body) as { nonce: string }).nonce;
    const got = await req(
      w.base,
      "/pairing/session",
      post({ id: first.id, nonce, sig: await sign(first.key.priv, first.id, nonce) }),
    );
    assertEquals(got.status, 200, "and a session at the end of it");
    const answers: Array<[string, { body: string }]> = [
      ["the enrollment", first.res],
      ["the challenge", asked],
      ["the session", got],
    ];
    for (const [what, answer] of answers) {
      assertEquals(noCodeIn(answer.body, first.code), true, what + " carries no form of the code");
    }
    assertEquals(
      w.codes.live(),
      undefined,
      "and the code those answers were given around is spent",
    );
  });
});

Deno.test("session: a nonce is one use, and a WRONG signature spends it too", async () => {
  await withServer(async (w) => {
    const { key, id } = await enroll(w);
    const nonce = (JSON.parse((await req(w.base, "/pairing/challenge", post({ id }))).body) as {
      nonce: string;
    }).nonce;
    const wrong = await req(
      w.base,
      "/pairing/session",
      post({ id, nonce, sig: b64urlEncode(new Uint8Array(64)) }),
    );
    assertEquals(wrong.status, 401, "a signature of zeroes is not a signature");
    // SPENT BY THE ATTEMPT: otherwise a captured signature could be retried for the whole minute it is alive,
    // and the nonce would be a rate limit rather than a one-shot.
    const sig = await sign(key.priv, id, nonce);
    const now = await req(w.base, "/pairing/session", post({ id, nonce, sig }));
    assertEquals(now.status, 401, "the nonce was spent by the failure");
    // AND A FRESH ONE WORKS, so that is a spent nonce and not a broken device.
    const fresh = (JSON.parse((await req(w.base, "/pairing/challenge", post({ id }))).body) as {
      nonce: string;
    }).nonce;
    const good = await req(
      w.base,
      "/pairing/session",
      post({ id, nonce: fresh, sig: await sign(key.priv, id, fresh) }),
    );
    assertEquals(good.status, 200);
  });
});

Deno.test("session: a signature for ANOTHER device, or another nonce, is refused", async () => {
  await withServer(async (w) => {
    const mine = await enroll(w);
    const theirs = await enroll(w, "laptop");
    const nonce =
      (JSON.parse((await req(w.base, "/pairing/challenge", post({ id: mine.id }))).body) as {
        nonce: string;
      }).nonce;
    const forThem = await req(
      w.base,
      "/pairing/session",
      post({ id: theirs.id, nonce, sig: await sign(theirs.key.priv, theirs.id, nonce) }),
    );
    assertEquals(forThem.status, 401, "a nonce issued to one device does not authenticate another");
    const other = b64urlEncode(new Uint8Array(16).fill(7));
    const offNonce = await req(
      w.base,
      "/pairing/session",
      post({ id: mine.id, nonce: other, sig: await sign(mine.key.priv, mine.id, other) }),
    );
    assertEquals(offNonce.status, 401, "and a nonce nobody issued is not a nonce");
  });
});

Deno.test("challenge: an unknown device gets the same 401 as everything else, and no nonce", async () => {
  await withServer(async (w) => {
    const res = await req(w.base, "/pairing/challenge", post({ id: "nobody" }));
    assertEquals(res.status, 401);
    assertEquals(res.body.includes("nonce"), false, "nothing is handed to a caller we do not know");
    assertEquals(w.nonces.size, 0, "and nothing was issued");
  });
});

Deno.test("revocation: revoking a device kills its live session AND its ability to ask for another", async () => {
  await withServer(async (w) => {
    const { key, id, cookie } = await enroll(w);
    assertEquals(
      (await req(w.base, "/", { headers: { cookie } })).status,
      200,
      "it works to begin with",
    );
    assertEquals(await w.devices.revoke(id, Date.now()), true);
    assertEquals(
      (await req(w.base, "/", { headers: { cookie } })).status,
      401,
      "the session that was live is refused: the guard checks the device, not just the id",
    );
    assertEquals(
      (await req(w.base, "/pairing/challenge", post({ id }))).status,
      401,
      "and it cannot re-sign",
    );
    const nonce = "AAAAAAAAAAAAAAAAAAAAAA";
    assertEquals(
      (await req(
        w.base,
        "/pairing/session",
        post({ id, nonce, sig: await sign(key.priv, id, nonce) }),
      )).status,
      401,
      "nor sign its way back in",
    );
  });
});

Deno.test("a table that cannot be READ refuses every device — and nothing else gets in either", async () => {
  // loom-hq/docs/remote-access.md 7.7: the fail-closed direction. An unreadable table must not read as "no devices".
  await withServer(async (w) => {
    // A SESSION-SHAPED COOKIE FROM THIS SERVER'S OWN TABLE: the id is real, so the only thing that can
    // refuse it is the table that cannot be read.
    const cookie = cookieName(w.home) + "=" + (await w.sessions.mint("some-device")).id;
    // AN UNREADABLE TABLE REFUSES EVERYTHING, which is the whole point of the fail-closed direction: a session
    // cannot be checked without the table, so there is no second way in to be unaffected.
    assertEquals(
      (await req(w.base, "/", { headers: { cookie } })).status,
      401,
      "a well-formed session is refused, because the device behind it cannot be looked up",
    );
    assertEquals((await req(w.base, "/pairing/challenge", post({ id: "anybody" }))).status, 401);
    const res = await req(
      w.base,
      "/pairing/enroll",
      post({ code: w.codes.mint().code, pub: (await device()).pub }),
    );
    assertEquals(
      res.status,
      500,
      "and it refuses to enroll rather than write over the file it could not read",
    );
  }, {
    devices: async (path) => {
      await Deno.mkdir(join(path, ".."), { recursive: true });
      await Deno.writeTextFile(path, "this is not the table");
      return await DeviceRepo.open(path);
    },
  });
});

Deno.test("the door: everything under the prefix is handled there - 405 for a GET, 404 for a name that is not one", async () => {
  await withServer(async (w) => {
    for (const name of ["enroll", "challenge", "session"]) {
      const res = await req(w.base, "/pairing/" + name);
      assertEquals(res.status, 405, name + " takes a POST");
      assertEquals(res.headers.get("allow"), "POST");
    }
    const unknown = await req(w.base, "/pairing/nope", post({}));
    assertEquals(
      unknown.status,
      404,
      "an unknown name under the door is not a route, and not a fall-through",
    );
  });
});

/**
 * THE COOKIE IS NOT SELF-AUTHENTICATING, which is the other half of "a restart ends every session".
 *
 * A signature could be checked by anyone holding the key, and that is why a restart used to be invisible to a
 * cookie. A session id has to be FOUND in a table, so a table that minted nothing honours nothing — including
 * an id minted a moment ago by a different table. THE MUTANT THIS KILLS: signing the id (the device id plus a
 * MAC in the cookie) instead of looking it up, which needs a long-lived key able to mint a session for ANY
 * device — the one thing the keypair exists to get rid of.
 *
 * (That the table IS empty after a restart is `serve.ts`'s `new SessionTable()` per start; what survives a
 * restart is the DEVICE FILE, which is what lets the same key sign in again with nobody at the keyboard.)
 */
Deno.test("enroll: a session is only a credential in the table that minted it", async () => {
  await withServer(async (w) => {
    const { id } = await enroll(w);
    const { id: otherId } = await new SessionTable().mint(id);
    const cookie = cookieName(w.home) + "=" + otherId;
    const res = await req(w.base, "/apis/sessions", { headers: { cookie } });
    assertEquals(res.status, 401, "an id from another table is not a credential here");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
