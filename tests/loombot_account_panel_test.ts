/**
 * THE PANEL'S TWO ACCOUNT VERBS, over HTTP, against a real `serveRegistry` on a real port: **Bind** (a 303
 * to the account service's own page with the six digits PREFILLED, and an approval taken up behind that
 * answer), and **Unbind** (the account told with the machine's own device session, then the credential, the
 * lease and the link gone). Both halves of one claim: the line on the page says what the machine IS.
 *
 * **UNBIND IS NOT BEST EFFORT, AND THAT IS PINNED HERE** (2026-10-15). Forgetting a credential is a local
 * act; unbinding is an ACCOUNT act, and a button that said "unbound" while the account still listed this
 * machine would be a control quietly doing less than it says - so a refusal is REPORTED and nothing changes.
 * `Sign out` is not on this line at all: the lease is PER USER, so signing out of one workspace would end
 * every workspace of that person. That act lives on the account's own page.
 *
 * THE ACCOUNT SERVICE IS A STAND-IN ON LOOPBACK, and it has to be. The real one is another origin no test may
 * dial, and the half that matters here is what loombot SENDS and what it does with the answer - which is a
 * request log this file decides. It is pointed at by `ACCOUNT_ORIGIN`, the same variable a person running
 * loombot against a staging account would use; THIS FILE hands that origin to `serveRegistry` (`accountAt`)
 * instead of setting the variable, because the environment is process-wide and every file of a run shares
 * it (2026-10-17).
 *
 * THE RELAY IS A COUNTER, NOT A LINK. `RelayBox` is the seam `routes.ts` holds (2026-10-12), so what this
 * file watches is that Bind called `start` and Unbind called `stop`; whether a machine MAY dial on a
 * lease is `relay.ts` and `tests/loombot_relay_test.ts`.
 *
 * THE APPROVAL IS THE BACKGROUND HALF, so every wait here is a poll with a ceiling (`until`), never a sleep -
 * except where the claim IS that something has not happened yet, and then the window is named.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { type RelayBox } from "../loombot/routes.ts";
import { readAccount, readLease, serverId, writeAccount, writeLease } from "../loombot/account.ts";
import { readRelaySection, relayPathOf, writeRelaySection } from "../loom/providers/config.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import { deviceIdInUrl } from "../relay/device_url.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { VIA_RELAY_HEADER } from "../loombot/auth.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * THE MARK THE RELAY STAMPS ON A REQUEST IT CARRIED (`loombot/auth.ts` `viaRelay`): what makes a request a
 * PHONE's rather than a browser's, and so the only way to ask this server for the row a phone is served.
 */
const PHONE_MARK = "phone-mark-7f2c";

/** A device key, so the machine has an id the relay would agree with. */
const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const RELAY_URL = "wss://relay.test/device";
/** A relay file a person broke: 42 characters where the reader pins 43. */
const MALFORMED_RELAY = JSON.stringify({ url: RELAY_URL, deviceKey: KEY.slice(0, 42) }, null, 2) +
  "\n";
/** THE OTHER STACK, on the same machine: a credential for it must never be this server's business. */
const PROD = "https://loombot.ai";
/** THE ACCOUNT THE STAND-IN SAYS THIS MACHINE IS BOUND TO: the shape the service mints, `u_` and 16 hex. */
const ACCOUNT = "u_2effbade1a2b3c4d";

/**
 * THE ROW AS SERVED, and nothing else: from its own form to the end of it, so a claim about the row is a claim
 * about the row - the page around it carries tooltips of its own, and `!page.includes("title=")` would be a
 * test of the whole panel wearing this row's name.
 */
const rowOf = (page: string) => {
  const at = page.indexOf('<form id="acctline"');
  if (at < 0) return "";
  return page.slice(at, page.indexOf("</form>", at) + 7);
};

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
  /** How many `/apis/device/token` polls it has answered. */
  polls: number;
  shutdown: () => Promise<void>;
}

/**
 * A STAND-IN ACCOUNT SERVICE. `approveAfter` polls is what lets a test watch loombot ANSWER before anybody
 * approved anything, and its two answers are the two the REAL service gives, MEASURED AGAINST THE DEPLOYED
 * ONE ON 2026-10-15: `POST /apis/device/token` names the account beside the token, and `POST /apis/servers/<id>/revoke`
 * takes A MACHINE'S OWN DEVICE SESSION - which may revoke exactly the device it is for (`account` `flow.ts`
 * `revokeMachine`). `refused` is the other answer the service really gives: a credential it no longer
 * accepts.
 *
 * AND THAT PATH HAS NO `/apis` ON IT (2026-10-21, card t20261021-185514-a6a4). loombot had `origin +
 * "/apis/servers/<id>/revoke"` here, which is a path the account service does not own: the web site
 * answers it 405 with an empty body, and the stand-in used to be written to answer the same way, so this
 * file agreed with a bug for four days. The path asserted below is the deployed service's.
 */
function accountService(
  o: {
    deviceId: string;
    intervalSeconds?: number;
    approveAfter?: number;
    /** The account `POST /apis/device/token` names for this session. */
    account?: string;
    /** What its one revocation switch answers: 200 as the deployed service does, the 401 it gives a
     * credential it will not accept, or the `404 no_such_device` it gives for a machine the account no longer
     * has - which is what a machine revoked from the account page gets from its own Unbind. */
    revoke?: "ok" | "refused" | "gone";
  },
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
    if (path === "/apis/device/code") {
      return Response.json({
        device_code: "dc-secret",
        user_code: "482913",
        interval: o.intervalSeconds ?? 1,
        verification_uri: svc.base + "/device",
      });
    }
    if (path === "/apis/device/token") {
      svc.polls++;
      return svc.polls < (o.approveAfter ?? 1)
        ? Response.json({ error: "authorization_pending" }, { status: 400 })
        : Response.json({
          device_token: "sealed-session",
          device_id: o.deviceId,
          // THE ACCOUNT, BESIDE THE TOKEN: the account service answers this today, and it is the only moment
          // in a machine's life when the account is handed to it - what the panel says afterwards is read
          // off the credential this writes.
          account: o.account ?? ACCOUNT,
        });
    }
    if (path === "/apis/servers/" + o.deviceId + "/revoke") {
      if ((o.revoke ?? "ok") === "refused") {
        return Response.json(
          {
            error: "no_session",
            message:
              "revoking a machine needs the account's own session, or that machine's own device " +
              "session",
          },
          { status: 401 },
        );
      }
      // THE MACHINE THIS ACCOUNT NO LONGER HAS: revoking it from the account page is what removed it, and the
      // service says so in its own words - `404 no_such_device` (`account` `flow.ts` `revokeMachine`, whose
      // write matches `revoked_at IS NULL`). IT IS NOT A 405: that number was the web site answering loombot's
      // wrong path, and a stand-in that answers 405 here is a stand-in that agrees with the bug.
      if (o.revoke === "gone") {
        return Response.json(
          {
            error: "no_such_device",
            message: "no live machine with that id belongs to this account",
          },
          { status: 404 },
        );
      }
      return Response.json({ device_id: o.deviceId, revoked: true });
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

/** One loombot, one account service, and the cookie a paired browser holds on it. */
/** A port that was free a moment ago: this rig's server picks it so the identity can be derived for it. */
function freePort(): number {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

interface Panel {
  readonly base: string;
  readonly home: string;
  /**
   * THE PORT THE SERVER IS ON, which is half of the identity the Bind route mints since 2026-11-10
   * (`H(key, port)`): a test that derived the id for another port would be checking its own arithmetic
   * rather than the file that landed.
   */
  readonly port: number;
  readonly box: { started: number; stopped: number; on: boolean };
  /** The document at a path, as the panel's poll and a person both read it. */
  get(path: string): Promise<string>;
  /**
   * THE SAME DOCUMENT, ASKED FOR BY A PHONE: the one extra header the relay stamps on a request it carried
   * (`loombot/auth.ts` `VIA_RELAY_HEADER`, `viaRelay`). The server draws a different account row for that
   * reader (`shared/account_line.ts` `phoneRow`), and that row is the only place the machine's own
   * answer about its account reaches a phone - so it needs a way to be asked for.
   */
  phone(path: string): Promise<string>;
  /** A FORM POST, with redirects NOT followed: the 303 and its Location are the thing under test. */
  post(path: string): Promise<Pressed>;
}

/**
 * A SERVER WITH A CONFIG WORTH SIGNING IN TO (`relaySection`), because the TWO THINGS SIGN IN NEEDS are a
 * device key to claim an id with and an account service to ask: the first is the relay section of this
 * machine's config, and the second is this stand-in's origin, HANDED to the server (`accountAt`) as it starts
 * — the same value `ACCOUNT_ORIGIN` names for a person running loombot against a staging account.
 *
 * **AND `relaySection: false` IS A SUPPORTED STATE NOW** (2026-10-19): a workdir that has never bound has no
 * file, and the server MINTS the key rather than refusing - which is why that option no longer names a
 * machine that cannot sign in. No key is computed here: the server makes its own, and what this file reads
 * afterwards is the file that landed.
 */
async function withPanel(
  o: {
    intervalSeconds?: number;
    approveAfter?: number;
    /**
     * `undefined`: a complete section, as a machine that has bound has. `false`: NO file at all - a workdir
     * that has never bound, which the server is now expected to MINT for. `"malformed"`: a file its own reader
     * refuses, which must be reported rather than replaced (2026-10-19).
     */
    relaySection?: boolean | "malformed";
    account?: string;
    revoke?: "ok" | "refused" | "gone";
    /**
     * The sentence `loombot/relay.ts` refuses a dial with, as the real box reports it (`serve.ts` `link`): a
     * machine with a relay section that will not be dialled. Absent: the link is only up or down.
     */
    refused?: string;
  },
  body: (p: Panel, svc: AccountSvc, deviceId: string) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("loombot_account_panel_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // THE PORT IS CHOSEN BEFORE THE SERVER STARTS, because the identity the account is told about is
  // "derived for the port this server will serve on" (2026-11-10) - a rig that started on port 0 and
  // derived an id afterwards would have to guess.
  const port = freePort();
  const deviceId = await serverId(KEY, port);
  const svc = accountService({ deviceId, ...o });
  if (o.relaySection === "malformed") {
    await Deno.mkdir(join(home, ".loom"), { recursive: true });
    await Deno.writeTextFile(relayPathOf(home), MALFORMED_RELAY);
  } else if (o.relaySection !== false) {
    // THE WORKDIR'S FILE, not the machine's (2026-10-18): this harness makes the scope the same directory as
    // the home, so the two used to be one line and are now one line in a different place.
    writeRelaySection(relayPathOf(home), { url: RELAY_URL, deviceKey: KEY });
  }
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const reg = new Registry({
    home,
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
    // THE RELAYED MARK AN AUTHORIZED PHONE CARRIES (`auth.ts` `viaRelay`). It used to be empty - "not this
    // test's subject" - and it IS one now (2026-11-27): the account row a PHONE is served is the one place the
    // machine's own answer about its account reaches a phone, so a request has to be able to arrive as one.
    // `get` sends no such header, so every other test reads exactly what it read before.
    tunnelMark: PHONE_MARK,
    ...(o.refused === undefined ? {} : {
      link: () => box.on ? null : { state: "off" as const, failures: 0, since: 1, why: o.refused },
    }),
  };
  // THE ORIGIN IS HANDED TO THE SERVER, not set on the process (2026-10-17). `serveRegistry` takes `accountAt`
  // for exactly this: the account service's origin, "resolved ONCE by whoever starts this server" — the same
  // seam `home` and `scope` already use. ACCOUNT_ORIGIN is process-wide, and `deno test --parallel` runs every
  // test FILE in ONE process (an isolate per file, ONE environment for all of them), so setting it here also
  // set it for whichever sibling booted a server inside this window — and `tests/loombot_slots_relay_test.ts`
  // writes the same variable for its own stack, which decides WHICH CREDENTIAL FILE is read.
  const server = serveRegistry(reg, port, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay,
    accountAt: svc.base,
  });
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const cookie = await sessionCookie(home);
  try {
    await body(
      {
        base,
        home,
        port,
        box,
        get: async (path) => (await fetch(base + path, { headers: { cookie } })).text(),
        phone: async (path) =>
          (await fetch(base + path, {
            headers: { cookie, [VIA_RELAY_HEADER]: PHONE_MARK },
          })).text(),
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

Deno.test("panel: unbound, the row is the machine and a dead link, and it offers that one form", async () => {
  await withPanel({}, async (p, svc) => {
    const page = await p.get("/");
    // **A MACHINE WITH NO ACCOUNT, AND THE PRESS IS HOW IT SAYS SO** (owner's decision, 2026-11-24): the row is
    // ONE full-width button - no state words, no dot, no door to the account page, no sentence above it - and on
    // a machine with nothing bound that press is the one that asks the account service for a code.
    const row = rowOf(page);
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(row, 'data-state="enable"');
    assertStringIncludes(row, 'action="/apis/account/bind"');
    assertStringIncludes(row, 'data-press="bind"');
    assertStringIncludes(page, "color:var(--dim)");
    for (
      const gone of ['class="dot', "acctstate", "acctlink", "acctget", "on your phone", "title="]
    ) {
      assert(!row.includes(gone), "the deleted row is back on it: " + gone);
    }
    assert(
      !page.includes("/apis/account/unbind"),
      "a machine with no account offers no Disable press: there is no binding to let go of",
    );
    assert(
      !page.includes("/account/signout"),
      "and no Sign out: the lease is per user, so signing out of one workspace would end every one of " +
        "them - that act lives on the account's own page",
    );
    assertEquals(p.box.started, 0, "nothing has dialled");
    assertEquals(svc.calls, [], "and the account service has not been asked anything");
  });
});

Deno.test("panel: Bind answers 303 with the six digits prefilled, before anybody approves them", async () => {
  await withPanel({ intervalSeconds: 1, approveAfter: 2 }, async (p, svc, deviceId) => {
    const res = await p.post("/apis/account/bind");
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
      !svc.calls.includes("POST /apis/device/token"),
      "the sign-in waited for an approval before answering: " + JSON.stringify(svc.calls),
    );
    assertEquals(svc.calls, ["POST /apis/device/code"], "one code was minted, for this machine");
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
      async () => (await readAccount({ scope: p.home, origin: svc.base })) !== null,
      () => "the panel still says: " + JSON.stringify(svc.calls),
      { timeoutMs: 15_000 },
    );
    const account = await readAccount({ scope: p.home, origin: svc.base });
    assertEquals(account?.session, "sealed-session");
    assertEquals(account?.origin, svc.base, "the origin the panel is what a renewal is aimed at");
    assertEquals(account?.deviceId, deviceId);
    assertEquals(
      account?.account,
      ACCOUNT,
      "the account the service named came with the session and is kept with it",
    );
    await until(
      "the relay to be started by the sign-in",
      () => p.box.started === 1,
      () => JSON.stringify(p.box),
      { timeoutMs: 15_000 },
    );
    const page = await p.get("/");
    // **THE ROW IS WORKING** (owner's decision, 2026-11-24): the link is live, so the press says the opposite
    // action and the phone beside it is green. NOTHING ELSE IS ON IT - no state word, no dot, no door, and no
    // tooltip - which is also why no id can leak from here: neither the device's nor the account's.
    const row = rowOf(page);
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(row, 'data-state="working"');
    assertStringIncludes(row, "color:var(--ok)");
    assertStringIncludes(row, 'action="/apis/account/unbind"');
    assert(
      !row.includes(deviceId) && !row.includes(ACCOUNT),
      "the row names no id at all: " + row,
    );
    assert(
      !page.includes('action="/apis/account/bind"'),
      "a bound machine offers Disable, not Enable",
    );
    assert(
      !page.includes("/account/signout"),
      "and no Sign out: the lease is per user, so that act is the account page's",
    );

    // A SECOND PRESS IS A 303 AND NOTHING ELSE: a second code would be a second device row for one machine,
    // and the list a phone reads would then say this machine is attached twice.
    const again = await p.post("/apis/account/bind");
    assertEquals(again.status, 303);
    assertEquals(again.location, "/");
    assertEquals(
      svc.calls.filter((c) => c === "POST /apis/device/code").length,
      1,
      "the account was not asked for a second code",
    );
  });
});

Deno.test("panel: Unbind tells the account with the machine's own session, forgets the pair and stops the relay", async () => {
  await withPanel({ intervalSeconds: 1 }, async (p, svc, deviceId) => {
    // DELETED 2026-10-18 (card t20261018-222852-14a1): this test used to plant a PROD credential and a prod
    // lease in THIS workdir and then assert an unbind of the dev stack left them alone. A workdir holds ONE
    // credential file now (`<scope>/.loom/account.json`) and the bind below writes it, so prod's credential
    // cannot be here to survive - the premise is gone, not the behaviour. What IS pinned: the one-slot lease
    // consequence in the test below, and the origin guard on the sign-out in tests/loombot_account_test.ts.

    // BOUND FIRST, through the flow above, so this test starts where a person would be.
    await p.post("/apis/account/bind");
    await until(
      "the machine to be bound",
      async () => (await readAccount({ scope: p.home, origin: svc.base })) !== null,
      null,
      { timeoutMs: 15_000 },
    );
    await until("the relay to be on", () => p.box.started === 1, null, { timeoutMs: 15_000 });
    // A LEASE ON FILE, as a bound machine has (the renewal that puts one there is `renewLeaseOnFile`'s
    // subject, not this test's): what is asked here is whether Unbind takes it away again. It is THIS
    // STACK'S OWN FILE (`~/.loom/accounts/<stack>.lease.json`), which is where a lease lives now.
    const leaseKey = await newLeaseKey();
    const lease = await signLease(leaseKey.jwk, {
      account: ACCOUNT,
      deviceId,
      exp: Date.now() + 3_600_000,
    });
    await writeLease(lease, { scope: p.home, origin: svc.base });
    assertEquals(
      await readLease({ scope: p.home, origin: svc.base }),
      lease,
      "the lease is on file to begin with",
    );

    const res = await p.post("/apis/account/unbind");
    assertEquals(res.status, 303, "the account took it, so this is a navigation");
    assertEquals(res.location, "/", "the person lands on the panel");

    // 1 THE ACCOUNT WAS TOLD, IN THE ONE FORM THIS MACHINE HAS: ITS OWN DEVICE SESSION as a bearer token.
    // That is the act under test - the service lets a device session revoke exactly the device it is for.
    // AND THE PATH IS THE ACCOUNT SERVICE'S, WHICH IS NOW SPELLED LIKE THIS MACHINE'S OWN (2026-11-08, card
    // t20261108-195036-075d): both surfaces put every machine verb under `/apis/`, so the prefix no longer tells
    // them apart - THE ORIGIN DOES (this URL is `svc.base`, the account; loombot's own `/apis/devices` and
    // `/apis/account/bind` are on this machine's port). Card t20261021-185514-a6a4 is what made the distinction
    // visible at all; it is the host that carries it, not the path.
    const at = svc.calls.indexOf("POST /apis/servers/" + deviceId + "/revoke");
    assert(at >= 0, "the account was not told: " + JSON.stringify(svc.calls));
    assertEquals(svc.auth[at], "Bearer sealed-session");

    // 2 THE CREDENTIAL IS GONE.
    assertEquals(await readAccount({ scope: p.home, origin: svc.base }), null);

    // 3 AND THE LEASE WITH IT. A lease outlives the session it came from, so a machine that unbound would
    // otherwise be reachable on it for up to a day. What goes is THIS STACK'S pair: the relay section's url
    // and deviceKey stay, because they are this machine's and not the account's, and the prod stack planted
    // above is still exactly what it was.
    assertEquals(await readLease({ scope: p.home, origin: svc.base }), null);
    // THE WORKDIR'S FILE (2026-10-18): the machine config has no relay section any more.
    const section = readRelaySection(relayPathOf(p.home));
    assertEquals(
      section?.deviceKey,
      KEY,
      "the device key stays: it is this machine's, not the account's",
    );
    assertEquals(section?.url, RELAY_URL);

    // 4 THE LINK STOPPED, 5 and the panel says so.
    assertEquals(p.box.stopped, 1);
    assertEquals(p.box.on, false);
    const page = await p.get("/");
    // AND THE ROW GOES BACK TO THE ENABLE PRESS (2026-11-24): the one that asks for an account, which is what a
    // machine that just let go of one has to offer - and the box's stale "on" cannot draw anything else,
    // because a signed-out machine is never working (`shared/account_line.ts`).
    const row = rowOf(page);
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(row, 'action="/apis/account/bind"');
    assert(
      !page.includes('action="/apis/account/unbind"'),
      "the panel does not offer to switch off a binding it just dropped",
    );
  });
});

Deno.test("panel: a refused Unbind changes nothing here, and the line still says bound", async () => {
  await withPanel({ intervalSeconds: 1, revoke: "refused" }, async (p, svc, deviceId) => {
    await p.post("/apis/account/bind");
    await until(
      "the machine to be bound",
      async () => (await readAccount({ scope: p.home, origin: svc.base })) !== null,
      null,
      { timeoutMs: 15_000 },
    );
    await until("the relay to be on", () => p.box.started === 1, null, { timeoutMs: 15_000 });
    const leaseKey = await newLeaseKey();
    const lease = await signLease(leaseKey.jwk, {
      account: ACCOUNT,
      deviceId,
      exp: Date.now() + 3_600_000,
    });
    await writeLease(lease, { scope: p.home, origin: svc.base });

    const res = await p.post("/apis/account/unbind");
    // **A 409 AND NOT A 303**, which is the whole decision: the account refused, so this machine is still
    // bound and must not navigate to a page that says it is not. The account's own words are the answer.
    assertEquals(res.status, 409);
    assertStringIncludes(res.contentType ?? "", "text/plain");
    assertStringIncludes(res.body, "no_session");
    assertStringIncludes(res.body, "still bound");

    // NOT ONE THING HERE CHANGED.
    assertEquals(
      (await readAccount({ scope: p.home, origin: svc.base }))?.account,
      ACCOUNT,
    );
    assertEquals(await readLease({ scope: p.home, origin: svc.base }), lease);
    assertEquals(p.box.stopped, 0, "the link keeps running: this machine is still bound");
    assertEquals(p.box.on, true);
    const page = await p.get("/");
    // AND THE ROW STILL SAYS WHAT THIS MACHINE IS, which is now the only way it can: a working machine's press
    // is the one that switches remote access off, so the refusal did not leave the panel offering a redial.
    assertStringIncludes(rowOf(page), '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(rowOf(page), 'action="/apis/account/unbind"');
  });
});

Deno.test("panel: Unbind of a machine the account no longer has names the local credential, not the machine list", async () => {
  await withPanel({ intervalSeconds: 1, revoke: "gone" }, async (p, svc, deviceId) => {
    await p.post("/apis/account/bind");
    await until(
      "the machine to be bound",
      async () => (await readAccount({ scope: p.home, origin: svc.base })) !== null,
      null,
      { timeoutMs: 15_000 },
    );
    await until("the relay to be on", () => p.box.started === 1, null, { timeoutMs: 15_000 });
    const leaseKey = await newLeaseKey();
    const lease = await signLease(leaseKey.jwk, {
      account: ACCOUNT,
      deviceId,
      exp: Date.now() + 3_600_000,
    });
    await writeLease(lease, { scope: p.home, origin: svc.base });

    const res = await p.post("/apis/account/unbind");
    // **THE ACCOUNT HAS NO LIVE MACHINE OF THIS ID, AND THE SENTENCE SAYS SO** (2026-10-21). The account did
    // not unbind this machine - it had nothing to unbind - so nothing here changed and the 409 is right. What
    // was wrong was the way out it offered: revoking a machine from the account page is what removed it from
    // that page's machine list, so "remove this machine from the machine list on your account page" points at
    // a list it is not on, and "press Unbind again" cannot answer differently. The line a person reads names
    // what is left instead - and it is reached by the account's OWN word (`no_such_device`), never by a status
    // number: a 405 here is not this fact, it is the web site answering a path the service does not own.
    assertEquals(res.status, 409);
    assertStringIncludes(res.contentType ?? "", "text/plain");
    assertStringIncludes(res.body, "no_such_device");
    assertStringIncludes(res.body, relayPathOf(p.home));
    assertStringIncludes(res.body, "deleting that file");
    assert(
      !res.body.includes("remove this machine from the machine list"),
      "the dead end is gone: that act is what took this machine off the list",
    );
    assert(
      !res.body.includes("still bound to that account"),
      "the account no longer has this machine, so saying it is bound to that account is not true",
    );

    // AND NOTHING HERE CHANGED, which the sentence also says: the link runs on the local file, and every
    // credential is still on disk.
    assertStringIncludes(res.body, "the link keeps running");
    assertEquals(p.box.stopped, 0);
    assertEquals(await readLease({ scope: p.home, origin: svc.base }), lease);
    assertEquals(
      (await readAccount({ scope: p.home, origin: svc.base }))?.account,
      ACCOUNT,
    );
  });
});

Deno.test("panel: the offline row's press turns remote access back on, and the route it posts to is answered", async () => {
  // **THE THIRD STATE'S PRESS, PRESSED** (2026-11-24). The row offers `Remote access` on a machine that
  // is bound and cannot be reached (`shared/account_line.ts`), and this is the half a markup assertion cannot
  // give: that the action it names is a ROUTE, that it answers by navigating, and that what it does is what a
  // sign-in does at the END of a bind - dial again, without asking the account for a second device code.
  await withPanel({}, async (p, svc, deviceId) => {
    // BOUND WITH NO LINK: a credential on disk and nothing to dial with, which is the state the owner's phone
    // found and could do nothing about.
    await writeAccount(
      { origin: svc.base, deviceId, session: "sealed-session" },
      { scope: p.home, origin: svc.base },
    );
    const page = await p.get("/");
    assertStringIncludes(page, 'action="/apis/account/relay"');
    assertStringIncludes(rowOf(page), '<span class="acctlabel">Remote access</span>');
    // AND THE SCRIPT KNOWS WHICH PRESS THIS IS (`data-press`), which is the one difference between this row and
    // the one an unbound machine draws: a dial is answered on this machine, a bind is a navigation to another
    // origin, and the two are answered differently (`client/panel.js` `acctPress`).
    assertStringIncludes(rowOf(page), 'data-press="dial"');
    assertEquals(p.box.started, 0, "nothing has dialled yet");

    const res = await p.post("/apis/account/relay");
    assertEquals(res.status, 303, "a press is a NAVIGATION, answered by a See Other");
    assertEquals(
      res.location,
      "/",
      "and the person lands back on the panel, which now says online",
    );
    assertEquals(p.box.started, 1, "and the link was told to dial");
    // NOTHING WAS ASKED OF THE ACCOUNT: this is a local act on a binding that already exists, which is exactly
    // why it is not `/apis/account/bind` - that press would have redeemed a SECOND device row for one machine.
    assertEquals(svc.calls, [], "and the account service was not asked anything");
    // AND THE DOCUMENT THE PERSON LANDS ON AGREES WITH WHAT JUST HAPPENED: the box answers that the link is up,
    // so the row says the opposite action.
    const after = await p.get("/");
    assertStringIncludes(after, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(
      after,
      'action="/apis/account/unbind"',
      "now there IS something to switch off",
    );
  });
});

Deno.test("panel: a machine loombot refuses to dial is offered the bind that repairs it, not a dial", async () => {
  // **THE STALE ADDRESS**: `relay.url` names the id this key makes for ANOTHER port, so `loombot/relay.ts` will
  // not dial and says so. The row used to offer DIAL - the one press that re-reads the same section and is refused
  // again (`test/browser-test/bind_dials_same_id.ts`: three dials, never working). The repair loombot names is an
  // address for THIS server, and the bind is the press that writes one.
  const why =
    "not dialling - relay.url names device aaaa but this key on port 1 belongs to device bbbb" +
    "; set relay.url to wss://relay.test/server/bbbb/device";
  await withPanel({ refused: why }, async (p, svc) => {
    // THE CREDENTIAL NAMES THE OTHER PORT'S ID, as the stale machine's does.
    const stale = await serverId(KEY, p.port + 1);
    await writeAccount(
      { origin: svc.base, deviceId: stale, session: "sealed-session" },
      { scope: p.home, origin: svc.base },
    );
    const row = rowOf(await p.get("/"));
    assertStringIncludes(
      row,
      'action="/apis/account/bind"',
      "the row still offers a press that cannot work",
    );
    assertStringIncludes(row, 'data-press="bind"');
    assert(!row.includes('data-press="dial"'), "a refused machine is offered a dial: " + row);
    // NOT WORKING, AND SAID SO: the state is the ink and data-state, and neither changes - only the press does.
    assertStringIncludes(row, 'data-state="enable"');
    assertStringIncludes(row, "color:var(--dim)");
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    // AND THE PRESS IS ANSWERED: not the already-bound 303 to `/`, but the account's own approve page, because the
    // credential names another server (`routes.ts` "binding this one").
    const res = await p.post("/apis/account/bind");
    assertEquals(res.status, 303);
    assert(
      res.location !== "/" && res.location !== null,
      "the bind answered as if already bound: " + res.location,
    );
    assert(
      svc.calls.some((c) => c.includes("/apis/device/code")),
      "no code was asked for: " + svc.calls,
    );
  });
  // A BOUND MACHINE WHOSE LINK IS ONLY DOWN STILL GETS ITS DIAL: the refusal, and nothing else, moves the press.
  await withPanel({}, async (p, svc, deviceId) => {
    await writeAccount(
      { origin: svc.base, deviceId, session: "sealed-session" },
      { scope: p.home, origin: svc.base },
    );
    assertStringIncludes(rowOf(await p.get("/")), 'data-press="dial"');
  });
});

Deno.test("panel: a credential from before the account field is read as a binding, and names nothing", async () => {
  await withPanel({}, async (p, svc, deviceId) => {
    // A CREDENTIAL WRITTEN BY AN OLDER LOOMBOT: no `account` field, because there was none to write. The name
    // is not invented and it is not asked for over the network - it is read off the lease this machine dials
    // with, which the account itself signed.
    await writeAccount(
      { origin: svc.base, deviceId, session: "sealed-session" },
      { scope: p.home, origin: svc.base },
    );
    const leaseKey = await newLeaseKey();
    await writeLease(
      await signLease(leaseKey.jwk, { account: ACCOUNT, deviceId, exp: Date.now() + 3_600_000 }),
      { scope: p.home, origin: svc.base },
    );
    const page = await p.get("/");
    // BOUND AND NOT REACHABLE, so the press is the one that DIALS AGAIN (2026-11-24): the credential is on file
    // and there is no link up, which is exactly the state a phone found and could do nothing with.
    assertStringIncludes(page, 'action="/apis/account/relay"');
    assertStringIncludes(rowOf(page), '<span class="acctlabel">Remote access</span>');
    // AND NO NAME IS ON THE ROW, which is the decision and not a gap: an opaque id is not a fact a person acts
    // on. What the lease DID give the view is asserted where it still shows - the enabled press this machine's
    // binding earns it, rather than the bind press a machine with no account draws.
    assert(
      !rowOf(page).includes(ACCOUNT),
      "the row names no account: " + rowOf(page),
    );
    assert(
      !page.includes('action="/apis/account/bind"'),
      "a bound machine does not offer to bind: " + page.length,
    );
    assert(
      !page.includes('action="/apis/account/unbind"'),
      "and nothing to switch off: " + page.length,
    );
  });
});

Deno.test("panel: bound with nothing to name the account, the line names none rather than inventing one", async () => {
  await withPanel({}, async (p, svc, deviceId) => {
    // BOUND AND NOT ENTITLED, or bound and never renewed: a credential with no lease beside it. There is no
    // account to read anywhere on this machine, and the honest line says exactly that.
    await writeAccount(
      { origin: svc.base, deviceId, session: "sealed-session" },
      { scope: p.home, origin: svc.base },
    );
    const page = await p.get("/");
    // BOUND WITH A LINK THAT IS DOWN: the row is the enable press, and there is no name on it because there is
    // no name on the row at all.
    const row = rowOf(page);
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(row, 'data-state="enable"');
    assert(
      !row.includes(ACCOUNT) && !row.includes("bound"),
      "no name is rendered, because none is known: " + row,
    );
    // AND THE PRESS IS THE ONE THAT HELPS (2026-11-24): bound with no link is not working, so what it offers is
    // the press that dials again rather than the one that lets go of an account nobody can reach.
    assertStringIncludes(page, 'action="/apis/account/relay"');
    assert(!page.includes('action="/apis/account/unbind"'));
  });
});

Deno.test("panel: a phone is served the address THIS MACHINE holds, and the word when it holds none", async () => {
  await withPanel({}, async (p, svc, deviceId) => {
    // A CREDENTIAL FROM BEFORE THE FIELD: bound, named, and with no address in it - which is every install
    // that exists at the moment the field arrives.
    await writeAccount(
      { origin: svc.base, deviceId, session: "sealed-session", account: ACCOUNT },
      { scope: p.home, origin: svc.base },
    );
    // THE WORD, which is what this row said before the field existed, and what the edge's own document writes
    // for every machine (one document serves every machine, so it can know no address).
    const bare = await p.phone("/");
    assertStringIncludes(bare, 'id="acctmail" class="rowtext acctmail"><svg class="rowicon"');
    assertStringIncludes(bare, ">account</span>");

    // AND THEN THE HEAL: the same credential WITH an address on it (a renewal wrote it - `renewLeaseOnFile`),
    // read per request like the rest of this row, so nothing was decided at boot.
    await writeAccount(
      {
        origin: svc.base,
        deviceId,
        session: "sealed-session",
        account: ACCOUNT,
        accountEmail: "owner@example.test",
      },
      { scope: p.home, origin: svc.base },
    );
    const phone = await p.phone("/");
    assertStringIncludes(
      phone,
      'id="acctmail" class="rowtext acctmail"><svg class="rowicon"',
      "the machine's own answer was not in the row a phone is served",
    );
    assertStringIncludes(phone, ">owner@example.test</span>");
    // IT IS THE PHONE'S ROW AND NOT THE MACHINE'S: no Bind, no Unbind, and the press still leaves for the servers
    // page - the address is one change to this row, not a new row. `/` and not this machine's account origin (the
    // owner, 2026-11-27): a document that came down the relay is served UNDER THE RELAY'S ORIGIN, so `/` is the
    // servers page there, and the row needs no origin told to it to name it.
    assertStringIncludes(phone, 'href="/"');
    assertEquals(
      phone.includes('action="/apis/account/'),
      false,
      "a phone was offered a press on the machine",
    );
  });
});

/**
 * **A WORKDIR THAT HAS NEVER BOUND IS GIVEN A DEVICE KEY, AND THE BIND GOES ON** (2026-10-19).
 *
 * THIS IS THE REPORTED BUG, over HTTP against a real server: the press used to come back with a sentence
 * telling the person to add a `deviceKey` to `relay.json` - a 43-character secret only the machine can make,
 * and whose device id is DERIVED from it - so the sentence had no next action. NO KEY IS MADE HERE: the
 * workdir starts with no file at all, the route is pressed, and what this reads afterwards is the file that
 * landed. It is the same harness option the failing test used before the fix, unchanged.
 */
Deno.test("panel: a workdir with no relay section at all is given one, and the bind proceeds", async () => {
  await withPanel({ relaySection: false }, async (p, svc) => {
    const path = relayPathOf(p.home);
    await assertRejects(() => Deno.stat(path), Deno.errors.NotFound);
    const res = await p.post("/apis/account/bind");
    assertEquals(
      res.status,
      303,
      "the press that could not work now hands the browser to the account service",
    );
    assertEquals(res.location, svc.base + "/device?user_code=482913");
    // THE WORKDIR HAS AN IDENTITY, and the address in it names the id the minted key derives from.
    const section = readRelaySection(path);
    const key = section?.deviceKey ?? "";
    assert(
      /^[A-Za-z0-9_-]{43}$/.test(key),
      "43 characters, the width the reader pins: " + JSON.stringify(section),
    );
    const id = await serverId(key, p.port);
    assertEquals(
      deviceIdInUrl(section?.url ?? ""),
      id,
      "the path form both ends read, naming the id this key makes",
    );
    // **AND THE ACCOUNT WAS ASKED ABOUT THAT ID**, so the bind continued with the key this workdir just
    // made rather than with anything handed in.
    assertEquals(
      svc.calls,
      ["POST /apis/device/code"],
      "one code was minted, for the device this workdir now is",
    );
    assertEquals(
      JSON.parse(svc.bodies[0]).deviceId,
      id,
      "the account was told this workdir's own id",
    );
    assertEquals(
      p.box.started,
      0,
      "and nothing has dialled yet: an approval is what starts the link",
    );
  });
});

/**
 * **AND A RELAY FILE THAT WILL NOT PARSE IS STILL REFUSED** - in the reader's own words, which name the file
 * and the field, and with the remedy the person needs. It is NOT the absent case (that one is minted), and it
 * is not quietly replaced either: a key may already be registered to an account, and only the person holding
 * that account can say what to do about it. Those two failures reading as one sentence is the trap.
 */
Deno.test("panel: a relay file that will not parse is refused in a sentence, and is left alone", async () => {
  await withPanel({ relaySection: "malformed" }, async (p, svc) => {
    const res = await p.post("/apis/account/bind");
    assertEquals(res.status, 409, "a refusal a person can read rather than a 500");
    assertStringIncludes(res.body, relayPathOf(p.home), "the file is named");
    assertStringIncludes(res.body, "relay.deviceKey", "and the field");
    assertStringIncludes(res.body, "delete it", "and what to do about it");
    assert(
      !res.body.includes("no device key to bind with"),
      "a workdir that HAS a key is never told to add one: " + res.body,
    );
    assertEquals(svc.calls, [], "nothing was asked of the account for a file nobody can read");
    assertEquals(p.box.started, 0);
    assertEquals(await Deno.readTextFile(relayPathOf(p.home)), MALFORMED_RELAY);
  });
});

Deno.test("panel: the panel follows ACCOUNT_ORIGIN, not whatever credential the machine holds", async () => {
  await withPanel({}, async (p) => {
    // A PROD CREDENTIAL AND A PROD LEASE, on the same HOME as this server - which is a DEV server, because
    // ACCOUNT_ORIGIN is the stand-in account service.
    await writeAccount(
      { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" },
      { scope: p.home, origin: PROD },
    );
    await writeLease("loom-lease.v1.prod.x", { scope: p.home, origin: PROD });
    const page = await p.get("/");
    // A PROD CREDENTIAL IS NO BINDING, so this document is the BIND press (2026-11-24): a machine with no account
    // on this stack, whose row says so by asking for one.
    const row = rowOf(page);
    assertStringIncludes(row, '<span class="acctlabel">Remote access</span>');
    assertStringIncludes(row, 'action="/apis/account/bind"');
    assert(
      !page.includes('action="/apis/account/relay"'),
      "a prod credential is not a binding on the dev stack: nothing here has a link to dial",
    );
    // AND THE PROD STACK IS EXACTLY WHAT IT WAS.
    assertEquals(
      (await readAccount({ scope: p.home, origin: PROD }))?.session,
      "prod-session",
    );
    assertEquals(
      await readLease({ scope: p.home, origin: PROD }),
      "loom-lease.v1.prod.x",
    );
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
