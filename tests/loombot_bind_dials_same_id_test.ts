/**
 * **THE ID THIS MACHINE CLAIMS AT BIND IS THE ID IT DIALS WITH** (2026-11-11, card t20261110-214539-c416).
 *
 * THE DEFECT THIS FILE EXISTS FOR, measured on the owner's machine: the panel's Bind press answered 303
 * whenever a credential FILE existed, never asking whether that credential was THIS server's. A machine bound
 * before the port became half of the identity (`H(key, port)`) therefore kept an account row naming one id
 * and dialled another: it said `relay现在连不上`, and `我重新bind也连不上` was exactly true - the press it was
 * told to press was the one answering "you are bound".
 *
 * SO THE THREE NUMBERS ARE PINNED TO EACH OTHER HERE, and none of them is this file's own arithmetic:
 *
 *     the id the account service was TOLD   (the request body the press sent)
 *     the id the credential on disk holds   (what the panel reads and the account's row is)
 *     the id the LINK ANNOUNCES              (`startRelay`'s handle, the real dial function, this port)
 *
 * A test that derived the third one itself would be a fourth computation, and two computations that agree by
 * luck is the bug rather than the proof: the handle carries it (`loombot/relay.ts` `RelayHandle.deviceId`).
 *
 * THE SECOND TEST IS THE PRESS ITSELF: a credential for ANOTHER server is re-bound, and the relay section's
 * address - which names the id the machine dials as - is repaired to this server's, keeping the key, because
 * that key may already be registered to a person's account. THE THIRD IS THE GUARD: a credential that IS this
 * server's is answered with 303 and NOTHING is asked of the account, so a fix for the first case cannot have
 * been bought by binding a second row on every press.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import type { RelayBox } from "../loombot/routes.ts";
import { readAccount, serverId, writeAccount } from "../loombot/account.ts";
// THE ROW'S OWN RENDERER, for the half of this file's question a DOCUMENT cannot answer (2026-11-24): a
// machine that is bound and not reachable draws a different press from one whose link is up, so the unbind
// press is asserted where it is decided (`shared/account_line.ts` `accountBlock`) and not in these bytes.
import { accountBlock } from "../shared/account_line.ts";
import { readRelaySection, relayPathOf, writeRelaySection } from "../loom/providers/config.ts";
import { startRelay } from "../loombot/relay.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { deviceIdInUrl, idMismatch } from "../relay/device_url.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The account the stand-in says this machine is bound to: the shape the service mints, `u_` and 16 hex. */
const ACCOUNT = "u_2effbade1a2b3c4d";

/** A key this file wrote itself, so a section it plants is a section it can reason about. */
const KEY = b64urlEncode(new Uint8Array(32).fill(7));

/**
 * THE STAND-IN ACCOUNT SERVICE, AND IT ECHOES THE CLAIM RATHER THAN KNOWING AN ID.
 *
 * That is what the REAL one does (`loom-hq` `apps/loom-account` `src/flow.ts` `deviceCode`): it never sees a
 * device key and cannot derive an id, so `device_id` in the token answer is the string the machine put in
 * the code request. A stand-in given a fixed id would make this whole file agree with itself by construction
 * - which is precisely the trap: the owner's two numbers were two computations, not two answers.
 */
function accountService(o: { answers?: string } = {}) {
  const svc = {
    base: "",
    calls: [] as string[],
    bodies: [] as string[],
    /** The id the LAST code request claimed: what the account's row would hold. */
    claimed: null as string | null,
    shutdown: () => Promise.resolve(),
  };
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
    const path = new URL(req.url).pathname;
    svc.calls.push(req.method + " " + path);
    const body = await req.text();
    svc.bodies.push(body);
    if (path === "/apis/device/code") {
      svc.claimed = (JSON.parse(body) as { deviceId?: string }).deviceId ?? null;
      return Response.json({
        device_code: "dc-secret",
        user_code: "482913",
        interval: 1,
        verification_uri: svc.base + "/device",
      });
    }
    if (path === "/apis/device/token") {
      return Response.json({
        device_token: "sealed-session",
        device_id: o.answers ?? svc.claimed,
        account: ACCOUNT,
      });
    }
    return new Response("not found", { status: 404 });
  });
  svc.base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  svc.shutdown = () => server.shutdown();
  return svc;
}

/** A port nothing is holding: chosen BEFORE the server starts, because the id is derived for it. */
function freePort(): number {
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (listener.addr as Deno.NetAddr).port;
  listener.close();
  return port;
}

interface Rig {
  readonly home: string;
  readonly port: number;
  readonly base: string;
  readonly cookie: string;
  readonly box: { started: number; stopped: number };
  readonly svc: ReturnType<typeof accountService>;
  shutdown: () => Promise<void>;
}

/** ONE LOOMBOT ON A REAL PORT, ONE STAND-IN ACCOUNT, AND THE COOKIE A PAIRED BROWSER HOLDS. */
async function rig(
  o: {
    prepare?: (home: string, origin: string) => Promise<void>;
    /** What the stand-in answers in its token answer, when a test wants a service that names ANOTHER id. */
    answers?: string;
  },
): Promise<Rig> {
  const root = await scratchDir("loombot_bind_dials_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const port = freePort();
  const svc = accountService({ answers: o.answers });
  await o.prepare?.(home, svc.base);
  const reg = new Registry({
    home,
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  const box = { started: 0, stopped: 0 };
  const relay: RelayBox = {
    isOn: () => false,
    start: () => {
      box.started++;
      return Promise.resolve();
    },
    stop: () => {
      box.stopped++;
    },
    tunnelMark: "",
  };
  const server = serveRegistry(reg, port, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    home,
    relay,
    accountAt: svc.base,
  });
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  return {
    home,
    port,
    base,
    cookie: await sessionCookie(home),
    box,
    svc,
    shutdown: async () => {
      await server.shutdown();
      await reg.closeAll();
      await svc.shutdown();
      await Deno.remove(root, { recursive: true }).catch(() => {});
    },
  };
}

/** A FORM POST with redirects NOT followed: the 303 and its Location are two thirds of the answer. */
async function press(r: Rig): Promise<{ status: number; location: string | null }> {
  const res = await fetch(r.base + "/apis/account/bind", {
    method: "POST",
    headers: { cookie: r.cookie },
    redirect: "manual",
  });
  await res.text();
  return { status: res.status, location: res.headers.get("location") };
}

/** What the LINK announces, through the real dial function, for the section on file and this port. */
async function announced(home: string, port: number): Promise<string | null> {
  const config = readRelaySection(relayPathOf(home));
  if (config === null) throw new Error("this rig has no relay section to dial");
  const handle = await startRelay({
    config,
    port,
    lease: null,
    log: () => {},
    stamp: { name: "x-loom-via-relay", value: "t" },
  });
  const id = handle?.deviceId ?? null;
  handle?.stop();
  return id;
}

Deno.test("bind: the id the machine claims is the id the link announces", async () => {
  const r = await rig({});
  try {
    const res = await press(r);
    assertEquals(res.status, 303, "a form POST is answered by a navigation");
    assertStringIncludes(res.location ?? "", "/device?user_code=", "to the account's own page");
    const claimed = JSON.parse(r.svc.bodies[0] ?? "{}").deviceId as string;
    assert(/^[0-9a-f]{32}$/.test(claimed), "the claim is a 32-hex id: " + claimed);
    // THE CREDENTIAL IS WRITTEN BEHIND THE ANSWER (`finishSignIn`), so it is watched for rather than slept on.
    await until(
      "the credential on disk",
      async () => (await readAccount({ scope: r.home, origin: r.svc.base })) !== null,
      () => "the account service was asked: " + JSON.stringify(r.svc.calls),
      { timeoutMs: 15_000 },
    );
    const account = await readAccount({ scope: r.home, origin: r.svc.base });
    const section = readRelaySection(relayPathOf(r.home));
    const linkId = await announced(r.home, r.port);
    assertEquals(account?.deviceId, claimed, "the credential holds the id the machine claimed");
    assertEquals(
      deviceIdInUrl(section?.url ?? ""),
      claimed,
      "and the address it will dial names it too",
    );
    assertEquals(
      linkId,
      claimed,
      "and the LINK announces it - the dial's own answer, not this file's",
    );
    // THE PORT IS HALF OF THE ID, which is what makes the two above one answer rather than two formulas: the
    // same key on another port is another server, and this test's port is not the default one.
    const otherPort = await serverId(section?.deviceKey ?? "", r.port + 1);
    assert(
      otherPort !== claimed,
      "the id is this port's, not a formula that ignores the port: " + otherPort,
    );
    // AND `/apis/server`'S OWN ANSWER IS NOT ASSERTED HERE, on purpose: this rig hands `serveRegistry` its own
    // `RelayBox`, and the route's id comes from THAT box (`loombot/serve.ts` `identity` is the real one). A
    // rig that computed it would be the fourth computation this whole file exists to do without - the real
    // server's answer is read in the browser run (`test/browser-test/bind_dials_same_id.ts`), off the page's
    // own `/apis/server`.
  } finally {
    await r.shutdown();
  }
});

Deno.test("bind: a credential for another server is re-bound, and the link then dials this one", async () => {
  // THE OWNER'S MACHINE, REPRODUCED: a key and a credential that name the server on ANOTHER port - which is
  // every machine bound before the port was part of the identity. The panel says bound; today's press says
  // "you are bound" again and nothing else happens (measured before this fix: 0 requests to the account).
  const stale = await serverId(KEY, 1);
  let otherPort = 0;
  const r = await rig({
    prepare: async (home, origin) => {
      otherPort = freePort();
      const staleId = await serverId(KEY, otherPort);
      writeRelaySection(relayPathOf(home), {
        url: "wss://relay.test/server/" + staleId + "/device",
        deviceKey: KEY,
      });
      await Deno.mkdir(join(home, ".loom"), { recursive: true });
      await writeAccount(
        { origin, deviceId: staleId, account: ACCOUNT, session: "sealed-session" },
        { scope: home, origin },
      );
    },
  });
  try {
    const staleId = await serverId(KEY, otherPort);
    assert(staleId !== stale, "the two ports make two ids, which is the premise of this test");
    const page = await (await fetch(r.base + "/", { headers: { cookie: r.cookie } })).text();
    // **THE PANEL SAYS THIS MACHINE IS BOUND, AND SINCE 2026-11-24 THE PRESS IS HOW IT SAYS IT.** The row is
    // markup filled per request (`servedPage` -> `pageSlots` -> `accountBlock`), so the served document is
    // still the right thing to read - and the state words, the dot and the tooltip that used to carry this are
    // deleted.
    //
    // THE PROOF IS THE ROUTE THE PRESS POSTS TO, which is a stronger one than the tooltip was: a machine with NO
    // account posts to `/apis/account/bind` (the press that asks for a code), and this machine posts to
    // `/apis/account/relay` (the press that re-reads its lease and dials). The two enable rows are otherwise the
    // same bytes (`shared/account_line.ts`), so this attribute is the whole difference.
    assertStringIncludes(
      page,
      // THE ROW IS A THING, NOT A VERB (owner, 2026-11-27): its label is the constant `Remote access` in every
      // state, and the state is the phone icon's ink. So the row that is NOT dialling is pinned by its route
      // (below), not by a verb in its words.
      '<span class="acctlabel">Remote access</span>',
      "the row names the facility, not the action",
    );
    assertStringIncludes(
      page,
      'action="/apis/account/relay"',
      "the press that turns remote access back on, which only a BOUND machine is offered",
    );
    assert(
      !page.includes('action="/apis/account/bind"'),
      "and NOT the bind press: a bound machine does not offer to bind a second time",
    );
    assert(
      !page.includes(ACCOUNT),
      "and the account is named nowhere on this page: the row is one press, and an opaque id is not a sentence",
    );
    // AND THE UNBIND PRESS IS STILL WHAT A REACHABLE BOUND MACHINE DRAWS, asserted where that decision now
    // lives - the row's own renderer, handed the view the page is filled from. A document assertion cannot see
    // it on THIS page, because this machine is in the other bound state.
    assertStringIncludes(
      accountBlock({ signedIn: true, account: ACCOUNT, relayOn: true }),
      'action="/apis/account/unbind"',
      "a bound machine whose link is up still offers the unbind press",
    );
    // AND THAT ROUTE IS ONE THE SERVER ANSWERS: `tests/loombot_account_panel_test.ts` presses it and gets a
    // 303, and presses THIS page's press (`/apis/account/relay`) and gets one too - so neither action is a
    // string that only looks like a route.
    const answered = await press(r);
    assertEquals(answered.status, 303, "the press still answers by navigating");
    assertStringIncludes(
      answered.location ?? "",
      "/device?user_code=",
      "and it hands the person to the account's page to approve a NEW bind, not back to / - " +
        JSON.stringify(answered.location),
    );
    assertEquals(
      r.svc.calls[0],
      "POST /apis/device/code",
      "so the account service was asked: " + JSON.stringify(r.svc.calls),
    );
    const mine = await serverId(KEY, r.port);
    assertEquals(
      JSON.parse(r.svc.bodies[0] ?? "{}").deviceId,
      mine,
      "the claim names the server this machine IS, for the port it serves on",
    );
    await until(
      "the credential to be replaced",
      async () => (await readAccount({ scope: r.home, origin: r.svc.base }))?.deviceId === mine,
      async () => JSON.stringify(await readAccount({ scope: r.home, origin: r.svc.base })),
      { timeoutMs: 15_000 },
    );
    // THE ADDRESS WAS REPAIRED, AND THE KEY WAS NOT REPLACED: a new key would be a new machine, and the old id
    // in the address may already be registered to this person's account.
    const section = readRelaySection(relayPathOf(r.home));
    assertEquals(section?.deviceKey, KEY, "the key on file is the one that was there");
    assertEquals(
      deviceIdInUrl(section?.url ?? ""),
      mine,
      "and the address now names this server: " + section?.url,
    );
    assertEquals(
      await announced(r.home, r.port),
      mine,
      "so the link dials as the id the account now holds",
    );
    assertEquals(
      await idMismatch(section?.url ?? "", new Uint8Array(32).fill(7), r.port),
      null,
      "and the dial's own check agrees",
    );
  } finally {
    await r.shutdown();
  }
});

Deno.test("bind: a credential that IS this server's is answered with 303 and asks nothing", async () => {
  // THE GUARD, so the fix above cannot have been bought by binding a second row on EVERY press: the account
  // keeps a row per server (there is a cap on them), and a press that re-registered an already-correct machine
  // would fill it and put a duplicate in front of a person.
  const r = await rig({});
  try {
    // The rig chose the port before the server started, and this body needs it to write the RIGHT credential.
    const id = await serverId(KEY, r.port);
    writeRelaySection(relayPathOf(r.home), {
      url: "wss://relay.test/server/" + id + "/device",
      deviceKey: KEY,
    });
    await Deno.mkdir(join(r.home, ".loom"), { recursive: true });
    await writeAccount(
      { origin: r.svc.base, deviceId: id, account: ACCOUNT, session: "sealed-session" },
      { scope: r.home, origin: r.svc.base },
    );
    const answered = await press(r);
    assertEquals(answered.status, 303);
    assertEquals(answered.location, "/", "back to the panel, which already says bound");
    assertEquals(
      r.svc.calls,
      [],
      "nothing is asked of the account: " + JSON.stringify(r.svc.calls),
    );
    assertEquals(r.box.started, 0, "and no second sign-in is started");
  } finally {
    await r.shutdown();
  }
});

Deno.test("bind: a service that answers another id is said out loud, and the credential is kept", async () => {
  // THE ONE LEVEL UP FROM THIS FILE'S DEFECT, measured rather than feared: the account service cannot derive an
  // id (it never sees the key), so today it ECHOES the claim - and if a later service ever reuses a row and
  // answers the id it already held, this machine would hold a credential for a server it is not. The
  // credential is still worth keeping (a renewal uses it, and throwing it away would leave the machine bound
  // and unable to say why), so the answer here is ONE LINE in the log that names both numbers.
  const r = await rig({ answers: "a".repeat(32) });
  const said: string[] = [];
  const real = console.error;
  console.error = (...args: unknown[]) => {
    said.push(args.map(String).join(" "));
  };
  try {
    await press(r);
    await until(
      "the credential on disk",
      async () => (await readAccount({ scope: r.home, origin: r.svc.base })) !== null,
      () => "the account service was asked: " + JSON.stringify(r.svc.calls),
      { timeoutMs: 15_000 },
    );
  } finally {
    console.error = real;
  }
  const claim = JSON.parse(r.svc.bodies[0] ?? "{}").deviceId as string;
  assert(
    said.some((line) =>
      line.includes(claim) && line.includes("a".repeat(32)) && line.includes("disagree")
    ),
    "both ids, in one line, out of the machine's own log: " + JSON.stringify(said),
  );
  assertEquals(
    (await readAccount({ scope: r.home, origin: r.svc.base }))?.deviceId,
    "a".repeat(32),
    "and what the service answered is what is kept, so a renewal can use it",
  );
  await r.shutdown();
});

// THE TEMP DIRS THIS FILE MADE GO WITH IT: registered last, which is what `fixtures/scratch.ts` requires.
removeScratchAtEnd();
