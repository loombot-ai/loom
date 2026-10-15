/**
 * THE PANEL'S TWO ACCOUNT VERBS, over HTTP, against a real `serveRegistry` on a real port: **Sign in** (a 303
 * to the account service's own page with the six digits PREFILLED, and an approval taken up behind that
 * answer) and **Sign out** (best effort at the account, the session gone, the lease gone, the relay stopped).
 *
 * THE ACCOUNT SERVICE IS A STAND-IN ON LOOPBACK, and it has to be. The real one is another origin no test may
 * dial, and the half that matters here is what loomd SENDS and what it does with the answer - which is a
 * request log this file decides. It is pointed at by `ACCOUNT_ORIGIN`, the same variable a person running
 * loomd against a staging account would use, and `serveRegistry` reads it ONCE, as the server starts.
 *
 * THE RELAY IS A COUNTER, NOT A LINK. `RelayBox` is the seam `routes.ts` holds (2026-10-12), so what this
 * file watches is that Sign in called `start` and Sign out called `stop`; whether a machine MAY dial on a
 * lease is `relay.ts` and `tests/loomd_relay_test.ts`.
 *
 * THE APPROVAL IS THE BACKGROUND HALF, so every wait here is a poll with a ceiling (`until`), never a sleep -
 * except where the claim IS that something has not happened yet, and then the window is named.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { type RelayBox } from "../loomd/routes.ts";
import { machineId, readAccount, readLease, writeAccount, writeLease } from "../loomd/account.ts";
import { readConfig, writeConfig } from "../loom/providers/config.ts";
import { b64urlEncode } from "../loomd/b64.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { until } from "./poll.ts";

/** A device key, so the machine has an id the relay would agree with. */
const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const RELAY_URL = "wss://relay.test/device";
/** THE OTHER STACK, on the same machine: a credential for it must never be this server's business. */
const PROD = "https://loombot.ai";

/** The stand-in account service: what it was asked, in order, and what it answered. */
interface AccountSvc {
  /** Its origin. Written once the port is known, which is after the service is listening. */
  base: string;
  /** "METHOD path", in the order the requests arrived. */
  readonly calls: string[];
  /** The body of each call, index for index with `calls`. */
  readonly bodies: string[];
  /** The authorization header of each call, index for index with `calls`. */
  readonly auth: string[];
  /** How many `/device/token` polls it has answered. */
  polls: number;
  shutdown: () => Promise<void>;
}

/**
 * A STAND-IN ACCOUNT SERVICE. `approveAfter` polls is what lets a test watch loomd ANSWER before anybody
 * approved anything, and its revocation route answers exactly WHAT THE REAL SERVICE ANSWERS TODAY: that
 * handler reads the ACCOUNT's cookie (`account` `flow.ts` `revokeMachine`), and a device session is not one.
 */
function accountService(
  o: { deviceId: string; intervalSeconds?: number; approveAfter?: number },
): AccountSvc {
  const svc: AccountSvc = {
    base: "",
    calls: [],
    bodies: [],
    auth: [],
    polls: 0,
    shutdown: () => Promise.resolve(),
  };
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
    const path = new URL(req.url).pathname;
    svc.calls.push(req.method + " " + path);
    svc.bodies.push(await req.text());
    svc.auth.push(req.headers.get("authorization") ?? "(none)");
    if (path === "/device/code") {
      return Response.json({
        device_code: "dc-secret",
        user_code: "482913",
        interval: o.intervalSeconds ?? 1,
        verification_uri: svc.base + "/device",
      });
    }
    if (path === "/device/token") {
      svc.polls++;
      return svc.polls < (o.approveAfter ?? 1)
        ? Response.json({ error: "authorization_pending" }, { status: 400 })
        : Response.json({ device_token: "sealed-session", device_id: o.deviceId });
    }
    if (path === "/devices/" + o.deviceId + "/revoke") {
      return Response.json(
        { error: "no_session", message: "revoking a machine needs the account's own session" },
        { status: 401 },
      );
    }
    return new Response("not found", { status: 404 });
  });
  svc.base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  svc.shutdown = () => server.shutdown();
  return svc;
}

/** What a form POST came back with, WITH THE BODY READ: a second `text()` on a response throws. */
interface Pressed {
  readonly status: number;
  readonly location: string | null;
  readonly contentType: string | null;
  readonly body: string;
}

/** One loomd, one account service, and the cookie a paired browser holds on it. */
interface Panel {
  readonly base: string;
  readonly home: string;
  readonly box: { started: number; stopped: number; on: boolean };
  /** The document at a path, as the panel's poll and a person both read it. */
  get(path: string): Promise<string>;
  /** A FORM POST, with redirects NOT followed: the 303 and its Location are the thing under test. */
  post(path: string): Promise<Pressed>;
}

/**
 * A SERVER WITH A CONFIG WORTH SIGNING IN TO (`relaySection`), because the TWO THINGS SIGN IN NEEDS are a
 * device key to claim an id with and an account service to ask: the first is the relay section of this
 * machine's config, and the second is `ACCOUNT_ORIGIN`, read once as the server starts.
 */
async function withPanel(
  o: { intervalSeconds?: number; approveAfter?: number; relaySection?: boolean },
  body: (p: Panel, svc: AccountSvc, deviceId: string) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "loomd_account_panel_" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const deviceId = await machineId(KEY);
  const svc = accountService({ deviceId, ...o });
  if (o.relaySection !== false) {
    writeConfig({ providers: {}, relay: { url: RELAY_URL, deviceKey: KEY } }, { home });
  }
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const reg = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: home,
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
    }),
  });
  const box = { started: 0, stopped: 0, on: false };
  const relay: RelayBox = {
    isOn: () => box.on,
    start: () => {
      box.started++;
      box.on = true;
      return Promise.resolve();
    },
    stop: () => {
      box.stopped++;
      box.on = false;
    },
    // NO RELAY DOOR IS A COUNTER: the relayed mark an authorized phone carries (`auth.ts` `viaRelay`) is
    // not this test's subject, and an empty value matches nothing.
    tunnelMark: "",
  };
  // THE ORIGIN IS READ AS THE SERVER STARTS, so it is set for exactly that moment and put back after it: left
  // set, the NEXT test's server would point at a service this one has already shut down.
  const before = Deno.env.get("ACCOUNT_ORIGIN");
  Deno.env.set("ACCOUNT_ORIGIN", svc.base);
  let server: Deno.HttpServer;
  try {
    server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home, relay });
  } finally {
    if (before === undefined) Deno.env.delete("ACCOUNT_ORIGIN");
    else Deno.env.set("ACCOUNT_ORIGIN", before);
  }
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  try {
    await body(
      {
        base,
        home,
        box,
        get: async (path) => (await fetch(base + path, { headers: { cookie } })).text(),
        post: async (path) => {
          const res = await fetch(base + path, {
            method: "POST",
            headers: { cookie },
            redirect: "manual",
          });
          return {
            status: res.status,
            location: res.headers.get("location"),
            contentType: res.headers.get("content-type"),
            body: await res.text(),
          };
        },
      },
      svc,
      deviceId,
    );
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await svc.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

Deno.test("panel: signed out, the page says sign in to enable remote access and offers that one form", async () => {
  await withPanel({}, async (p, svc) => {
    const page = await p.get("/");
    assertStringIncludes(page, "sign in to enable remote access");
    assertStringIncludes(page, 'action="/account/signin"');
    assertStringIncludes(page, ">Sign in<");
    assert(
      !page.includes("/account/signout"),
      "a machine with no account offers no Sign out: there is nothing to sign out of",
    );
    assert(
      !page.includes("signed in as device"),
      "and it does not claim a session it does not have",
    );
    assertEquals(p.box.started, 0, "nothing has dialled");
    assertEquals(svc.calls, [], "and the account service has not been asked anything");
  });
});

Deno.test("panel: Sign in answers 303 with the six digits prefilled, before anybody approves them", async () => {
  await withPanel({ intervalSeconds: 1, approveAfter: 2 }, async (p, svc, deviceId) => {
    const res = await p.post("/account/signin");
    assertEquals(res.status, 303, "a form POST is answered by a navigation");
    assertEquals(
      res.location,
      svc.base + "/device?user_code=482913",
      "the account service's own page, with the code already in it",
    );
    assertEquals(res.body, "", "a 303 says where to go and nothing else");
    // THE RESPONSE DOES NOT WAIT FOR THE APPROVAL, and this is the assertion that says so: the poll cannot
    // have started, because `pollDeviceToken` sleeps its interval (1s here) before its first attempt - and the
    // 303 is already back. The window is the whole claim: nothing has polled YET.
    assert(
      !svc.calls.includes("POST /device/token"),
      "the sign-in waited for an approval before answering: " + JSON.stringify(svc.calls),
    );
    assertEquals(svc.calls, ["POST /device/code"], "one code was minted, for this machine");
    assertStringIncludes(
      svc.bodies[0],
      '"deviceId":"' + deviceId + '"',
      "and it names this machine by the id the relay derives from its key",
    );
    assertStringIncludes(
      svc.bodies[0],
      '"name":"' + Deno.hostname() + '"',
      "and by the name a person will read in the account's list",
    );

    // AND THEN IT LANDS. The poll runs behind the answer, so this is where it is watched from: the session is
    // written, the relay is started, and the NEXT document says so.
    await until(
      "the machine to be signed in",
      async () => (await readAccount({ home: p.home, origin: svc.base })) !== null,
      () => "the panel still says: " + JSON.stringify(svc.calls),
      { timeoutMs: 15_000 },
    );
    const account = await readAccount({ home: p.home, origin: svc.base });
    assertEquals(account?.session, "sealed-session");
    assertEquals(account?.origin, svc.base, "the origin the panel is what a renewal is aimed at");
    assertEquals(account?.deviceId, deviceId);
    await until(
      "the relay to be started by the sign-in",
      () => p.box.started === 1,
      () => JSON.stringify(p.box),
      { timeoutMs: 15_000 },
    );
    const page = await p.get("/");
    // THE ID IS IN A `code` ELEMENT, so the sentence and the id are asserted apart - what the page OFFERS
    // is the pair, and neither half is on a signed-out page.
    assertStringIncludes(page, "signed in as device");
    assertStringIncludes(page, deviceId);
    assertStringIncludes(page, "remote access is on");
    assertStringIncludes(page, 'action="/account/signout"');
    assert(
      !page.includes('action="/account/signin"'),
      "a signed-in machine offers Sign out, not Sign in",
    );

    // A SECOND PRESS IS A 303 AND NOTHING ELSE: a second code would be a second device row for one machine,
    // and the list a phone reads would then say this machine is attached twice.
    const again = await p.post("/account/signin");
    assertEquals(again.status, 303);
    assertEquals(again.location, "/");
    assertEquals(
      svc.calls.filter((c) => c === "POST /device/code").length,
      1,
      "the account was not asked for a second code",
    );
  });
});

Deno.test("panel: Sign out revokes best effort, forgets the session, drops the lease and stops the relay", async () => {
  await withPanel({ intervalSeconds: 1 }, async (p, svc, deviceId) => {
    // A PROD STACK ON THE SAME MACHINE, planted before this server even offers its Sign in: the panel's
    // account is the stack the ENVIRONMENT names (`ACCOUNT_ORIGIN` is the stand-in service here), so a prod
    // credential is not a session on this server - and nothing below may touch either of these two files.
    await writeAccount(
      { origin: PROD, deviceId, session: "prod-session" },
      { home: p.home, origin: PROD },
    );
    await writeLease("loom-lease.v1.prod.x", { home: p.home, origin: PROD });

    // SIGNED IN FIRST, through the flow above, so this test starts where a person would be.
    await p.post("/account/signin");
    await until(
      "the machine to be signed in",
      async () => (await readAccount({ home: p.home, origin: svc.base })) !== null,
      null,
      { timeoutMs: 15_000 },
    );
    await until("the relay to be on", () => p.box.started === 1, null, { timeoutMs: 15_000 });
    // A LEASE ON FILE, as a signed-in machine has (the renewal that puts one there is `renewLeaseOnFile`'s
    // subject, not this test's): what is asked here is whether Sign out takes it away again. It is THIS
    // STACK'S OWN FILE (`~/.loom/accounts/<stack>.lease.json`), which is where a lease lives now.
    const leaseKey = await newLeaseKey();
    const lease = await signLease(leaseKey.jwk, {
      account: "acct-A",
      deviceId,
      exp: Date.now() + 3_600_000,
    });
    await writeLease(lease, { home: p.home, origin: svc.base });
    assertEquals(
      await readLease({ home: p.home, origin: svc.base }),
      lease,
      "the lease is on file to begin with",
    );

    // WHAT LOOMD SAYS ABOUT THE REFUSAL IS PART OF THE CLAIM, so the log is read here rather than inferred.
    const said: string[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => said.push(args.map((a) => String(a)).join(" "));
    let res: Pressed;
    try {
      res = await p.post("/account/signout");
    } finally {
      console.error = realError;
    }
    assertEquals(res!.status, 303);
    assertEquals(res!.location, "/", "the person lands on the panel");

    // 1 THE ACCOUNT WAS TOLD, in the one form this machine has: its own device session as a bearer token.
    const at = svc.calls.indexOf("POST /devices/" + deviceId + "/revoke");
    assert(at >= 0, "the account was not told: " + JSON.stringify(svc.calls));
    assertEquals(svc.auth[at], "Bearer sealed-session");
    assert(
      said.some((line) => line.includes("no_session")),
      "the service's own words reach loomd's log - it answers a device session with 401 no_session - and the " +
        "machine signs out anyway: " + JSON.stringify(said),
    );

    // 2 THE SESSION IS GONE.
    assertEquals(await readAccount({ home: p.home, origin: svc.base }), null);

    // 3 AND THE LEASE WITH IT. A lease outlives the session it came from, so a machine that signed out would
    // otherwise be reachable on it for up to a day. What goes is THIS STACK'S pair: the relay section's url
    // and deviceKey stay, because they are this machine's and not the account's, and the prod stack planted
    // above is still exactly what it was.
    assertEquals(await readLease({ home: p.home, origin: svc.base }), null);
    const section = readConfig({ home: p.home }).relay;
    assertEquals(
      section?.deviceKey,
      KEY,
      "the device key stays: it is this machine's, not the account's",
    );
    assertEquals(section?.url, RELAY_URL);
    assertEquals(
      (await readAccount({ home: p.home, origin: PROD }))?.session,
      "prod-session",
      "a sign-out on THIS stack must not unbind the prod one",
    );
    assertEquals(await readLease({ home: p.home, origin: PROD }), "loom-lease.v1.prod.x");

    // 4 THE LINK STOPPED, 5 and the panel says so.
    assertEquals(p.box.stopped, 1);
    assertEquals(p.box.on, false);
    const page = await p.get("/");
    assertStringIncludes(page, "sign in to enable remote access");
    assert(
      !page.includes("signed in as device"),
      "the panel does not claim the session it just dropped",
    );
  });
});

Deno.test("panel: a machine with no device key is refused in a sentence, and nothing is asked of the account", async () => {
  await withPanel({ relaySection: false }, async (p, svc) => {
    const res = await p.post("/account/signin");
    assertEquals(res.status, 409);
    assertStringIncludes(res.body, "no relay section");
    assertStringIncludes(res.body, "config.json");
    assertStringIncludes(res.contentType ?? "", "text/plain");
    assertEquals(svc.calls, [], "no code was minted for a machine that has no key to sign in with");
    assertEquals(p.box.started, 0);
  });
});

Deno.test("panel: the panel follows ACCOUNT_ORIGIN, not whatever credential the machine holds", async () => {
  await withPanel({}, async (p) => {
    // A PROD CREDENTIAL AND A PROD LEASE, on the same HOME as this server - which is a DEV server, because
    // ACCOUNT_ORIGIN is the stand-in account service.
    await writeAccount(
      { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" },
      { home: p.home, origin: PROD },
    );
    await writeLease("loom-lease.v1.prod.x", { home: p.home, origin: PROD });
    const page = await p.get("/");
    assertStringIncludes(page, "sign in to enable remote access");
    assertStringIncludes(page, 'action="/account/signin"');
    assert(
      !page.includes("signed in as device"),
      "a prod credential is not a session on the dev stack: the page says sign in",
    );
    // AND THE PROD STACK IS EXACTLY WHAT IT WAS.
    assertEquals((await readAccount({ home: p.home, origin: PROD }))?.session, "prod-session");
    assertEquals(await readLease({ home: p.home, origin: PROD }), "loom-lease.v1.prod.x");
  });
});
