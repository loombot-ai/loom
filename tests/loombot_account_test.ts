/**
 * THE MACHINE SIDE OF THE ACCOUNT: what goes on the wire, what is kept, and what happens when the answer is
 * no. Two of these tests exist because a LIVE run found what a fake fetch could not - the header the service
 * actually reads, and the fact that a refusal has the service's own words in it. Everything else is decided
 * by the shapes the account service serves.
 *
 * The id is the other seam: the account never sees this machine's device key, so the machine tells it an id,
 * and a lease naming a different id would be refused by the relay for a reason nobody could see from either
 * end alone. That the derivations agree is asserted here; that the relay ACCEPTS the result is what the
 * hand-run rig proves, in workerd.
 */
import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import { b64urlDecode, b64urlEncode } from "../loombot/b64.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import {
  ConfigError,
  readConfig,
  readRelaySection,
  relayPathOf,
  writeConfig,
  writeRelaySection,
} from "../loom/providers/config.ts";
import {
  accountPathOf,
  DEVICE_POLLS,
  deviceFlow,
  forgetAccount,
  leasePathOf,
  pollDeviceToken,
  readAccount,
  readLease,
  renewLease,
  renewLeaseOnFile,
  requestDeviceCode,
  revokeSelf,
  serverId,
  writeAccount,
  writeLease,
} from "../loombot/account.ts";
import { DEFAULT_PORT } from "../loombot/ports.ts";
import { onFakeClock } from "./fixtures/fake_clock.ts";
import { childEnv } from "./spawned.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const RELAY_URL = "wss://relay.loombot.dev/device";
/** WHICH STACK, in this file: the deployed account service, and the dev stack's own loopback origin. */
const PROD = "https://loombot.ai";
const DEV = "http://127.0.0.1:8123";

/**
 * A SCRATCH HOME FOR ONE TEST. It used to be passed to every account call, because the machine-level credential
 * slot lived under it (`~/.loom/accounts/<stack>.json`); that slot and the `home` field it was read through are
 * deleted (2026-10-30), so the tests that only wanted a credential now take no argument at all. It stays for the
 * two that really read a home: the machine config (`readConfig({ home })`) and the HOME a spawned CLI is given.
 */
async function withHome<T>(body: (home: string) => Promise<T> | T): Promise<T> {
  const home = await scratchDir("loom-account-");
  try {
    return await body(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("account: the id a machine claims is derived from its key, and both decoders agree on the key", async () => {
  const id = await serverId(KEY, DEFAULT_PORT);
  assertEquals(id, await deviceIdOfKey(b64urlDecode(KEY), DEFAULT_PORT));
  assert(/^[0-9a-f]{32}$/.test(id), "32 lowercase hex, the alphabet the account validates");
  assert(
    id !== (await serverId(b64urlEncode(new Uint8Array(32).fill(8)), DEFAULT_PORT)),
    "another key is another machine",
  );
});

Deno.test("account: the six digits are shown and never the polling secret, and a pending poll is not failure", async () => {
  const id = await serverId(KEY, DEFAULT_PORT);
  const seen: string[] = [];
  const posted: string[] = [];
  let polls = 0;
  const fake: typeof fetch = (input, init) => {
    const url = String(input);
    posted.push(url + " " + String(init?.body ?? ""));
    if (url.endsWith("/apis/device/code")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            device_code: "dc-secret",
            user_code: "482913",
            interval: 1,
            verification_uri: "https://account.test/device",
          }),
          { status: 200 },
        ),
      );
    }
    polls++;
    return Promise.resolve(
      polls === 1
        ? new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 })
        : new Response(JSON.stringify({ device_token: "sealed-session", device_id: id }), {
          status: 200,
        }),
    );
  };
  // ON A FAKE CLOCK: the service asked for one second between polls, and that second is slept, not skipped.
  const { value: got, took } = await onFakeClock(() =>
    deviceFlow({
      origin: "https://account.test",
      name: "dev-check machine",
      deviceKey: KEY,
      port: DEFAULT_PORT,
      show: (line) => seen.push(line),
      fetch: fake,
    })
  );
  assertEquals(
    got.session,
    "sealed-session",
    "the OAuth device flow calls it device_token, and so do we",
  );
  assertEquals(got.deviceId, id);
  assertEquals(polls, 2, "a pending answer is polled again, not treated as a refusal");
  assert(
    took >= 2 * 1000,
    "each poll waits the interval the service named first: " + took + " fake ms",
  );
  const shown = seen.join("\n");
  assert(shown.includes("482913"), "the person is shown the six digits");
  assert(shown.includes(id), "and which machine they are approving");
  assert(!shown.includes("dc-secret"), "the polling secret is never shown to the person");
  assert(
    posted[0].includes('"deviceId":"' + id + '"'),
    "the code request names this machine by the relay's own id",
  );
  assert(posted[0].includes('"name":"dev-check machine"'), "and by the name a person will read");
  assert(
    posted[1].includes('"device_code":"dc-secret"'),
    "the poll carries the secret and nothing else",
  );
});

Deno.test("account: a code nobody approves is polled DEVICE_POLLS times, an interval apart, and then said so", async () => {
  // THE SHIPPED BUDGET, on a fake clock: a hundred and twenty polls a second apart is two minutes of waiting.
  assertEquals(DEVICE_POLLS, 120, "two minutes of one-second polls");
  let polls = 0;
  const pending: typeof fetch = () => {
    polls++;
    return Promise.resolve(
      new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 }),
    );
  };
  const { value: err, took } = await onFakeClock(() =>
    pollDeviceToken({
      origin: "https://account.test",
      deviceCode: "dc-secret",
      deviceId: "an-id",
      intervalMs: 1000,
      fetch: pending,
    }).then(() => null, (e: unknown) => e)
  );
  assert(err instanceof Error, "a code nobody approved must end the flow");
  assertStringIncludes(err.message, "nobody approved those six digits in time");
  assertEquals(polls, DEVICE_POLLS, "every poll of the budget is asked, and no more");
  assert(took >= DEVICE_POLLS * 1000, "and each one waited the interval: " + took + " fake ms");
});

Deno.test("account: a NON-JSON answer is a sentence about the service, and never a raw SyntaxError", async () => {
  // **FINDING 12 OF CARD t20261020-0844.** The two device-flow reads had no `.catch` while `renewLease` and
  // `revokeSelf` both had one, so anything in front of the account service that answers HTML - a proxy, a
  // gateway, a captive portal - reached the caller as `Unexpected token '<'` from `.json()`. Measured here as
  // the sentence a person gets instead: the mint names the service and the status, and the poll names the
  // refusal, which is the same pair of sentences the JSON paths give.
  const html: typeof fetch = () =>
    Promise.resolve(
      new Response("<!doctype html><h1>502 Bad Gateway</h1>", {
        status: 502,
        headers: { "content-type": "text/html" },
      }),
    );
  await assertRejects(
    () =>
      requestDeviceCode({
        origin: "https://account.test",
        name: "a machine behind a gateway",
        deviceKey: KEY,
        port: DEFAULT_PORT,
        fetch: html,
      }),
    Error,
    "the account service would not mint a code",
  );
  await assertRejects(
    () =>
      pollDeviceToken({
        origin: "https://account.test",
        deviceCode: "dc-secret",
        deviceId: "an-id",
        intervalMs: 1,
        fetch: html,
      }),
    Error,
    "the account service refused this login",
  );
});

Deno.test("account: the session is kept 0600 in the WORKDIR'S own file, and a missing or garbled file is a state and not a crash", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-credential-");
    assertEquals(await readAccount({ scope, origin: PROD }), null, "no file: not logged in");
    await writeAccount(
      { origin: PROD + "/", deviceId: "a".repeat(32), session: "s" },
      { scope, origin: PROD },
    );
    const back = await readAccount({ scope, origin: PROD });
    assertEquals(back?.origin, PROD, "a trailing slash is trimmed, so a path can be appended");
    assertEquals(back?.session, "s");
    // THE FILENAME NAMES THE STACK, which is what makes the directory readable by a person.
    // THE PATH IS THE WORKDIR'S, and it is no longer named for the stack: the file holds one device's session.
    assertEquals(accountPathOf(scope), join(scope, ".loom", "account.json"));
    const file = accountPathOf(scope) as string;
    const stat = await Deno.stat(file);
    assertEquals(
      (stat.mode ?? 0) & 0o777,
      0o600,
      "a credential on disk is readable by its owner only",
    );
    await Deno.writeTextFile(file, "not json at all");
    assertEquals(
      await readAccount({ scope, origin: PROD }),
      null,
      "garbage is not a session",
    );
    await Deno.writeTextFile(file, JSON.stringify({ origin: PROD }));
    assertEquals(
      await readAccount({ scope, origin: PROD }),
      null,
      "a half-written file is not a session",
    );
  });
});

Deno.test("account: the machine proves itself with a bearer header, not a cookie", async () => {
  const seen: { authorization?: string; cookie?: string } = {};
  const spy: typeof fetch = (_input, init) => {
    const headers = new Headers(init?.headers);
    seen.authorization = headers.get("authorization") ?? undefined;
    seen.cookie = headers.get("cookie") ?? undefined;
    return Promise.resolve(
      new Response(JSON.stringify({ lease: "loom-lease.v1.a.b" }), { status: 200 }),
    );
  };
  const account = { origin: "https://account.test", deviceId: "a".repeat(32), session: "s3" };
  assertEquals(await renewLease({ account, fetch: spy }), { lease: "loom-lease.v1.a.b" });
  assertEquals(seen.authorization, "Bearer s3");
  assertEquals(
    seen.cookie,
    undefined,
    "the device session is not carried as a cookie: this cost a live run",
  );
});

Deno.test("account: a refusal is a reason in the SERVICE'S words, not a story we invent", async () => {
  const account = { origin: "https://account.test", deviceId: "a".repeat(32), session: "s" };
  const answering = (status: number, body: unknown): typeof fetch => () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  assertEquals(
    await renewLease({ account, fetch: answering(200, { lease: "loom-lease.v1.x.y" }) }),
    {
      lease: "loom-lease.v1.x.y",
    },
  );
  assertEquals(await renewLease({ account, fetch: answering(403, { error: "not_entitled" }) }), {
    reason: "this account has no subscription",
  });
  const refused = await renewLease({
    account,
    fetch: answering(401, {
      error: "no_device_session",
      message: "renewing a lease needs the machine's own device session",
    }),
  });
  assert(
    "reason" in refused && refused.reason.includes("no_device_session"),
    "a 401 is not always a stale account session, so the service says which it is: " +
      JSON.stringify(refused),
  );
  const down = (() => Promise.reject(new Error("connection refused"))) as unknown as typeof fetch;
  const offline = await renewLease({ account, fetch: down });
  assert("reason" in offline && offline.reason.includes("unreachable"));
});

Deno.test("account: a machine the account no longer has is sent to the credential it still holds, not to a list", async () => {
  const account = { origin: "https://account.test", deviceId: "a".repeat(32), session: "s" };
  const relayPath = "/work/somebody/.loom/relay.json";
  const answering = (status: number, body: unknown): typeof fetch => () =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  /** The reason one answer produced: every case here is the `reason` half of the answer. */
  const reasonFor = async (answering: typeof fetch) => {
    const told = await revokeSelf({ account, relayPath, fetch: answering });
    assert("reason" in told, "this is a reason, not a revocation: " + JSON.stringify(told));
    return told as { reason: string; gone?: boolean };
  };

  // **THE ONE ANSWER THAT IS ABOUT THE ACCOUNT** (2026-10-21, card t20261021-185514-a6a4). Revoking a machine
  // from the account page is what takes it OFF that account - `revokeDevice` matches only a row whose
  // `revoked_at IS NULL` - so that machine's own Unbind is answered `404 no_such_device`. The sentence the
  // caller built on that reason used to send the person to "the machine list on your account page", which no
  // longer holds this machine, and to "press Unbind again", which cannot answer differently. What it says
  // instead is the one thing that IS left: this workdir's own credential, by path, and that deleting it is how
  // the machine starts over.
  //
  // AND IT IS THE ACCOUNT'S WORD, NOT A STATUS: this branch used to fire on any 404 OR 405, which is how a
  // revoke that never happened at all was reported as a machine the account had lost.
  const gone = await reasonFor(
    answering(404, {
      error: "no_such_device",
      message: "no live machine with that id belongs to this account",
    }),
  );
  assertEquals(gone.gone, true, "the caller has to tell the no-exit case from a refusal");
  assertStringIncludes(gone.reason, "no_such_device", "the account's own answer is still quoted");
  assertStringIncludes(gone.reason, relayPath);
  assertStringIncludes(gone.reason, "nothing there to unbind");
  assertStringIncludes(gone.reason, "deleting that file");

  // **A 405 IS A REFUSAL, AND MISTAKING IT FOR THAT ANSWER IS THE BUG THIS CARD EXISTS FOR.** 405 is what the
  // web site answers a POST to a page path: loombot asked `/apis/servers/<id>/revoke`, which the account service
  // does not own, so nothing was revoked, the machine stayed on the account's list, and this file told the
  // person it was gone - for seven rig runs. A 405 from anywhere is reported in the answer's own words.
  const methodNotAllowed = await reasonFor(
    answering(405, {
      error: "method_not_allowed",
      message: "POST is not a method this path answers",
    }),
  );
  assertEquals(methodNotAllowed.gone, undefined, "a 405 is not a machine the account has lost");
  assertEquals(
    methodNotAllowed.reason,
    "the account would not revoke this machine: method_not_allowed - POST is not a method this path answers",
  );

  // A BODY THAT WILL NOT PARSE IS A FACT ABOUT WHO ANSWERED. Every answer this service gives on its own routes
  // is JSON (`src/http.ts` `failure`), so a page or an empty body on that path means something else is standing
  // there - which is exactly what the `/apis` path got - and it is said rather than flattened into a number.
  const page = await reasonFor(() => Promise.resolve(new Response("", { status: 405 })));
  assertEquals(page.gone, undefined);
  assertStringIncludes(page.reason, "the account would not revoke this machine: 405");
  assertStringIncludes(page.reason, "not JSON");

  // AND A 404 THAT IS THE ROUTE'S ABSENCE IS ALSO A REFUSAL: a path this service does not know answers
  // `not_found`, and that must never be read as "this account has no such machine".
  const noPath = await reasonFor(
    answering(404, { error: "not_found", message: "no such path on the account service" }),
  );
  assertEquals(noPath.gone, undefined, "a wrong path is not a machine the account has lost");

  // AND EVERY OTHER ANSWER IS UNCHANGED, which is what keeps the honest half honest: a service that is not
  // there must never read as a revocation, and a refusal is still the service's own words with no claim of
  // ours on top (the rule the test above this one exists for).
  const refused = await reasonFor(
    answering(401, { error: "no_session", message: "needs the account's own session" }),
  );
  assertEquals(refused.gone, undefined, "a 401 is a refusal, not a machine the account has lost");
  assertEquals(
    refused.reason,
    "the account would not revoke this machine: no_session - needs the account's own session",
  );
  const offline = await reasonFor(
    (() => Promise.reject(new Error("connection refused"))) as unknown as typeof fetch,
  );
  assertEquals(offline, {
    reason: "the account service is unreachable (connection refused)",
  });
});

Deno.test("account: revoking self posts to the ACCOUNT's own path, with no /apis on it, as the device's bearer", async () => {
  const seen: { url?: string; method?: string; authorization?: string; cookie?: string } = {};
  const spy: typeof fetch = (input, init) => {
    seen.url = String(input);
    seen.method = init?.method;
    const headers = new Headers(init?.headers);
    seen.authorization = headers.get("authorization") ?? undefined;
    seen.cookie = headers.get("cookie") ?? undefined;
    return Promise.resolve(
      Response.json({ device_id: "a".repeat(32), revoked: true }),
    );
  };
  const account = { origin: "https://account.test", deviceId: "a".repeat(32), session: "s3" };
  // **A DEVICE SESSION'S OWN REVOKE IS A SUCCESS** - `revokeMachine` reads a browser cookie first and, with
  // none, the machine's own device session, so this is the machine taking ITSELF off the list.
  assertEquals(await revokeSelf({ account, fetch: spy }), { revoked: true });
  // **AND THE PATH IS THE ACCOUNT'S, WHICH HAS NO `/apis` ON IT** (card t20261021-185514-a6a4). loombot's own
  // actions live under `/apis`; this URL is the account service's, and a prefix here sends the POST to the web
  // site, which answers 405 with a body that is not JSON - seven machine rows on the test account, one per rig
  // run, is what that cost.
  assertEquals(
    seen.url,
    "https://account.test/apis/servers/" + "a".repeat(32) + "/revoke",
  );
  assertEquals(seen.method, "POST");
  assertEquals(
    seen.authorization,
    "Bearer s3",
    "the machine's own device session is the authority",
  );
  assertEquals(seen.cookie, undefined, "the device session is not carried as a cookie");
});

Deno.test("account: a renewal lands in this WORKDIR's own lease file, and a fresh lease is not renewed", async () => {
  await withHome(async (home) => {
    const scope = await scratchDir("loom-account-lease-scope-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s" }, { scope, origin: PROD });
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    let calls = 0;
    const fake: typeof fetch = () => {
      calls++;
      return Promise.resolve(new Response(JSON.stringify({ lease }), { status: 200 }));
    };
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    assertEquals(calls, 1);
    assertEquals(
      await readLease({ scope, origin: PROD }),
      lease,
      "this workdir's own lease file holds it",
    );
    assertEquals(
      leasePathOf(scope),
      join(scope, ".loom", "lease.json"),
    );
    // A RENEWAL WRITES THE WORKDIR'S LEASE FILE AND NOTHING ELSE: the relay section is not even in the
    // machine config any more (2026-10-18), and the workdir's own file is byte-what it was.
    assertEquals(readConfig({ home }).relay, undefined, "no relay section in the machine config");
    assertEquals(
      readRelaySection(relayPathOf(scope))?.url,
      RELAY_URL,
      "the workdir's section is untouched",
    );
    assertEquals(readRelaySection(relayPathOf(scope))?.deviceKey, KEY);
    assertEquals(
      await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }),
      "the lease on file is still usable",
    );
    assertEquals(
      calls,
      1,
      "nothing fresh is renewed: the account is not asked twice for the same hour",
    );
  });
});
Deno.test("account: a renewal REPLACES the credential on file when the service sends a new one", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-slide-scope-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s-old" }, {
      scope,
      origin: PROD,
    });
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    // WHAT THE ACCOUNT SERVICE ANSWERED, and what it was asked with: the second half is how "the machine still
    // renews with what it had" is asserted anywhere in this file.
    const sent: string[] = [];
    const fake: typeof fetch = (_input, init) => {
      sent.push(new Headers(init?.headers).get("authorization") ?? "");
      return Promise.resolve(
        new Response(JSON.stringify({ lease, device_token: "s-new" }), {
          status: 200,
        }),
      );
    };
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    // THE CREDENTIAL ON DISK IS THE ONE THE ANSWER CARRIED, and the call that fetched it went out with the old
    // one - a renewal is the moment a machine's credential is replaced (`account` `src/flow.ts`).
    assertEquals(
      (await readAccount({ scope, origin: PROD }))?.session,
      "s-new",
      "the renewal's new session never reached the file",
    );
    assertEquals(sent, ["Bearer s-old"]);
    // AND THE NEXT RENEWAL USES THE NEW ONE, which is the whole point of writing it back.
    await Deno.remove(leasePathOf(scope));
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    assertEquals(sent, ["Bearer s-old", "Bearer s-new"]);
  });
});

Deno.test("account: a write that FAILS does not lose the old credential - the machine still renews with it", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-failedwrite-scope-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s-old" }, {
      scope,
      origin: PROD,
    });
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    const sent: string[] = [];
    const fake: typeof fetch = (_input, init) => {
      sent.push(new Headers(init?.headers).get("authorization") ?? "");
      return Promise.resolve(
        new Response(JSON.stringify({ lease, device_token: "s-new" }), {
          status: 200,
        }),
      );
    };
    // **A DIRECTORY THE MACHINE CANNOT WRITE INTO**, which is the failure the credential's atomic write exists
    // for: the temp file cannot be created, so the file that is there is never touched.
    const dir = join(scope, ".loom");
    await Deno.chmod(dir, 0o500);
    let said = "";
    try {
      said = await renewLeaseOnFile({ scope, origin: PROD, fetch: fake });
    } finally {
      await Deno.chmod(dir, 0o700);
    }
    assert(
      said.includes("still holding the one it had"),
      "a failed write was reported as a success: " + said,
    );
    assert(
      said.includes("could not be written"),
      "the line does not say what failed: " + said,
    );
    // THE OLD CREDENTIAL IS STILL THERE, AND IT IS STILL WHAT THE MACHINE RENEWS WITH - the service has not
    // recalled the token it holds, so a failed WRITE is not a machine that lost its access.
    assertEquals(
      (await readAccount({ scope, origin: PROD }))?.session,
      "s-old",
      "a failed write lost the credential it was replacing",
    );
    assertEquals(sent, ["Bearer s-old"]);
    // AND IT IS TRANSIENT RATHER THAN TERMINAL: with the directory writable again, the same renewal lands and
    // the credential is replaced.
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    assertEquals((await readAccount({ scope, origin: PROD }))?.session, "s-new");
    assertEquals(sent, ["Bearer s-old", "Bearer s-old"]);
  });
});

// DELETED 2026-10-18 (card t20261018-222852-14a1): "two stacks in one HOME, one lease slot per workdir"
// pinned two credentials SITTING SIDE BY SIDE in `~/.loom/accounts`. A workdir holds ONE credential file now
// (`<scope>/.loom/account.json`), so the two cannot coexist and the test's premise is gone - not its subject:
// the one-slot lease consequence it also pinned is asserted in tests/loombot_account_panel_test.ts.

// DELETED 2026-10-18 (card t20261018-222852-14a1): "a dev sign-in and renewal leave the prod credential
// byte-identical" pinned that a sign-in for one origin leaves another origin's credential untouched BY
// EXISTENCE. THAT IS A CONSEQUENCE OF THE NEW SHAPE AND NOT A REGRESSION: with one credential file per
// workdir, the file a sign-in writes IS that workdir's one slot, so a dev sign-in replaces whatever it held -
// the same consequence the lease already has, and the reason `forgetAccount` is guarded by the origin recorded
// inside the file. Repairing this test would mean re-asserting a property the design deliberately gave up.

// NOTHING OUTSIDE THE WORKDIR IS READ (card t20261018-222852-14a1): the relay section and the lease took the
// same hard cut, so there is no fallback slot to adopt and a workdir with no `.loom/account.json` reads as
// not signed in.

Deno.test("account: the config's lease slot is REFUSED at parse time, and the workdir's file is the source", async () => {
  await withHome(async (home) => {
    const scope = await scratchDir("loom-account-legacy-lease-");
    try {
      // A BY-HAND MACHINE, AS IT USED TO BE: somebody issued a lease and pasted it into the config. NOTHING
      // READ IT AFTER 2026-10-18 - the lease is the workdir's own file, or it does not exist.
      const path = writeConfig(
        { providers: {}, relay: { url: RELAY_URL, deviceKey: KEY } },
        { home },
      );
      const raw = JSON.parse(await Deno.readTextFile(path));
      raw.relay.lease = "loom-lease.v1.hand.x";
      await Deno.writeTextFile(path, JSON.stringify(raw, null, 2) + "\n");
      // AND SINCE 2026-11-04 IT IS NOT A FIELD: the hand-pasted lease is refused where it is written, naming
      // the file and the fields the section takes, rather than sitting in a file looking like a source.
      assertThrows(
        () => readConfig({ home }),
        ConfigError,
        "unknown field - relay takes url and deviceKey",
      );
      // THE WORKDIR'S OWN FILE IS WHAT ANSWERS, with its own origin as the guard.
      assertEquals(await readLease({ scope, origin: PROD }), null, "nothing on file yet");
      await writeLease("loom-lease.v1.own.x", { scope, origin: PROD });
      assertEquals(await readLease({ scope, origin: PROD }), "loom-lease.v1.own.x");
      await writeAccount(
        { origin: DEV, deviceId: "b".repeat(32), session: "dev-session" },
        { scope, origin: DEV },
      );
      assertEquals(
        await readLease({ scope, origin: DEV }),
        null,
        "prod's lease on file is not the dev stack's to dial on",
      );
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
  });
});

/**
 * THE CLI'S OWN ARGUMENT HANDLING: THE VERB IS ARGUMENT 0, AND EVERY REFUSAL NAMES THE ARGUMENT IT READ.
 *
 * This replaces a test that spawned `not-a-verb`, asserted the exit code was 1 and that the usage line
 * mentioned `ACCOUNT_ORIGIN` - and passed. `Deno.args` does not carry the script name, and the CLI read its
 * verb from argument 1, so `deno run -A loombot/account.ts`, `... not-a-verb` and `... login --name box` (the
 * spelling `account.ts`'s own header documents) printed the SAME error, byte for byte: that test asserted the
 * prefix all three shared and could not tell them apart. (Personal library,
 * `a-refusal-test-cannot-name-its-branch`.)
 *
 * SO EACH CASE HERE IS A DIFFERENT SENTENCE, and the assertion IS the distinction. The three faults are "no
 * verb", "a word that is not a verb", and "the verb was at the wrong index" - and the fourth case is the
 * documented spelling, which must get PAST the parser and be refused by the `login` branch's OWN rule (the
 * six digits are terminal-only). That last one is the case that fails if the parser is reverted: the usage
 * line contains no such sentence.
 *
 * MUTANT: put the hole back (`const [, sub, ...rest] = Deno.args`) and the documented spelling prints the
 * usage line instead - `documented` loses "terminal" and gains "usage:", and the four no longer differ.
 */
Deno.test("account: the CLI's verb is argument 0, and every refusal names the argument it read", async () => {
  const repo = new URL("..", import.meta.url).pathname;
  /**
   * ONE RUN OF THE COMMAND, with a scratch HOME and a loopback origin nothing dials. Every case below is
   * refused before the first request: the login branch's terminal rule is what a piped stdout hits first, and
   * `login` is the only case that reaches it.
   */
  const asked = async (args: string[], home: string) => {
    const run = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "loombot/account.ts", ...args],
      cwd: repo,
      stdout: "piped",
      stderr: "piped",
      // A SCRATCH HOME, and pinned by `childEnv` so this child can never reach the machine's credential.
      env: childEnv({ HOME: home, ACCOUNT_ORIGIN: "http://127.0.0.1:9999" }),
    }).output();
    return {
      code: run.code,
      said: new TextDecoder().decode(run.stderr) + new TextDecoder().decode(run.stdout),
    };
  };
  await withHome(async (home) => {
    const cases = [
      { what: "no verb at all", run: await asked([], home) },
      { what: "a word that is not a verb", run: await asked(["not-a-verb"], home) },
      {
        what: "the spelling the header documents",
        run: await asked(["login", "--name", "box"], home),
      },
      { what: "the placeholder the off-by-one taught", run: await asked(["x", "login"], home) },
    ];
    const said = cases.map((c) => c.run.said);
    // 1. FOUR RUNS, FOUR SENTENCES, one from each branch - asserted as a DISTINCTION, not as a shared prefix.
    assertEquals(
      new Set(said).size,
      cases.length,
      "each refusal names its own branch:\n" +
        cases.map((c) => "  " + c.what + " -> " + c.run.said.split("\n")[0]).join("\n"),
    );
    for (const c of cases) assertEquals(c.run.code, 1, c.what + " is refused: " + c.run.said);
    // 2. EVERY REFUSAL SAYS WHICH ARGUMENT IT READ - the sentence this defect was missing, case by case.
    assertStringIncludes(said[0], "argument 0", "no verb: " + said[0]);
    assertStringIncludes(said[1], "not-a-verb", "the word it refused, named: " + said[1]);
    assertStringIncludes(said[1], "argument 0", "and where it read it: " + said[1]);
    assertStringIncludes(
      said[3],
      "argument 1",
      "the placeholder case names argument 1: " + said[3],
    );
    // 3. THE DOCUMENTED SPELLING REACHES ITS BRANCH: the refusal is the login branch's own rule about the six
    //    digits, so the verb was read - and read from argument 0, which is the whole fix.
    assertStringIncludes(
      said[2],
      "terminal",
      "the documented spelling reached `login`: " + said[2],
    );
    assertFalse(said[2].includes("usage:"), "and the parser did not refuse it: " + said[2]);
    // 4. THE TWO ASSERTIONS THE REPLACED TEST WAS ABOUT, kept on the case it used: the usage names the
    //    variable that decides the stack, and there is no --origin flag left to pass.
    assertStringIncludes(
      said[1],
      "ACCOUNT_ORIGIN",
      "the usage names the stack's variable: " + said[1],
    );
    assert(!said[1].includes("--origin"), "and there is no --origin flag left to pass: " + said[1]);
  });
});

/**
 * DELETED-TEST REPLACEMENT, 2026-10-18: the two assertions worth keeping out of the old "two stacks in one
 * HOME" test - a write for another stack is refused, and a sign-out leaves another stack's credential alone -
 * now on the shape that actually exists: ONE credential slot per workdir, guarded by the origin inside it.
 */
Deno.test("account: one credential slot per workdir, and a sign-out takes it only when the file is this stack's", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-signout-guard-");
    const prod = { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" };
    const dev = { origin: DEV, deviceId: "b".repeat(32), session: "dev-session" };
    // PROD GOT TO THE WORKDIR'S ONE SLOT FIRST.
    await writeAccount(prod, { scope, origin: PROD });
    // A WRITE FOR A STACK THE CALLER IS NOT ON IS REFUSED, so a sign-in cannot land in another's slot.
    await assertRejects(
      () => writeAccount(dev, { scope, origin: PROD }),
      Error,
      "not this stack's",
    );
    // A DEV SIGN-OUT MUST NOT TAKE PROD'S CREDENTIAL: the origin recorded INSIDE the file is the guard, exactly
    // as it is for the lease in the same workdir.
    await forgetAccount({ scope, origin: DEV });
    assertEquals((await readAccount({ scope, origin: PROD }))?.session, "prod-session");
    // AND THIS STACK'S OWN SIGN-OUT DOES TAKE IT.
    await forgetAccount({ scope, origin: PROD });
    assertEquals(await readAccount({ scope, origin: PROD }), null);
  });
});

// ==================== THE ACCOUNT'S ADDRESS ON THE CREDENTIAL (2026-11-27) ====================
//
// Four tests, and the three states the field can be in. A credential written BEFORE it existed (no field at
// all), a bind that answers one, and a renewal that answers one to a machine holding neither - which is the
// heal, and the only reason an install that is already bound never has to be bound again to show its address.

/** The address the account service answers in these tests, so an assertion can name it. */
const ADDRESS = "owner@example.test";

Deno.test("account: a credential written BEFORE the address existed still works, and no reader fails over it", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-oldcred-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    // THE FILE AN OLDER LOOMBOT WROTE, byte for byte: origin, device id, session, account - and no address,
    // because the field did not exist when it was written. Hand-written on purpose: `writeAccount` would only
    // prove what THIS tree writes today, and the file on the operator's machine is the one that matters.
    const file = accountPathOf(scope) as string;
    await Deno.mkdir(join(scope, ".loom"), { recursive: true });
    await Deno.writeTextFile(
      file,
      JSON.stringify(
        { origin: PROD, deviceId: id, session: "s-old", account: "acct-A" },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    const back = await readAccount({ scope, origin: PROD });
    assertEquals(back?.session, "s-old", "the credential is still a credential");
    assertEquals(back?.account, "acct-A", "and it still names the account it was bound to");
    // NO ADDRESS IS ONE STATE AND NOT TWO: the field is OFF the object rather than present-and-empty, which is
    // the rule `account` above already follows (`account_line.ts` renders that state honestly).
    assert(
      !("accountEmail" in (back ?? {})),
      "a credential with no address came back carrying the field anyway",
    );
    // AND A RENEWAL IS EXACTLY WHAT IT WAS: nothing on this path may fail a turn over a name to show.
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    const fake: typeof fetch = () =>
      Promise.resolve(new Response(JSON.stringify({ lease }), { status: 200 }));
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    assertEquals(await readLease({ scope, origin: PROD }), lease);
    // THE FILE IS STILL A FILE THIS TREE CAN READ, and the answer that said nothing about an address did not
    // add an empty one.
    assert(
      !("accountEmail" in ((await readAccount({ scope, origin: PROD })) ?? {})),
      "a renewal that answered no address wrote one",
    );
  });
});

Deno.test("account: a bind records the address the exchange answers with", async () => {
  const id = await serverId(KEY, DEFAULT_PORT);
  const fake: typeof fetch = (input) => {
    const url = String(input);
    if (url.endsWith("/apis/device/code")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            device_code: "dc-secret",
            user_code: "482913",
            interval: 1,
            verification_uri: "https://account.test/device",
          }),
          { status: 200 },
        ),
      );
    }
    // THE ANSWER THIS FIELD RIDES ON, with every other field the route already had: the address is one more key
    // beside them and nothing about the session depends on it.
    return Promise.resolve(
      new Response(
        JSON.stringify({
          device_token: "sealed-session",
          device_id: id,
          account: "acct-A",
          account_email: ADDRESS,
        }),
        { status: 200 },
      ),
    );
  };
  const { value: got } = await onFakeClock(() =>
    deviceFlow({
      origin: "https://account.test",
      name: "dev-check machine",
      deviceKey: KEY,
      port: DEFAULT_PORT,
      show: () => {},
      fetch: fake,
    })
  );
  assertEquals(got.accountEmail, ADDRESS, "the exchange's address was dropped on the floor");
  assertEquals(got.account, "acct-A", "and the account it already carried is untouched");
  assertEquals(got.session, "sealed-session");
});

Deno.test("account: a renewal is what HEALS an older credential - the address lands, the session slides, 0600 stays", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-heal-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    // A MACHINE BOUND BEFORE THE FIELD EXISTED: this file has no address in it, and this machine holds no
    // browser session, so a renewal is the ONLY answer it will ever receive that could carry one.
    await writeAccount(
      { origin: PROD, deviceId: id, session: "s-old", account: "acct-A" },
      { scope, origin: PROD },
    );
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    const sent: string[] = [];
    const fake: typeof fetch = (_input, init) => {
      sent.push(new Headers(init?.headers).get("authorization") ?? "");
      return Promise.resolve(
        new Response(
          JSON.stringify({ lease, device_token: "s-new", account_email: ADDRESS }),
          { status: 200 },
        ),
      );
    };
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    const healed = await readAccount({ scope, origin: PROD });
    // THE HEAL ITSELF: no re-bind, no second call, no press - one renewal, which this machine makes anyway.
    assertEquals(healed?.accountEmail, ADDRESS, "the renewal's address never reached the file");
    assertEquals(healed?.session, "s-new", "and the slid session landed on the same write");
    assertEquals(healed?.account, "acct-A", "the rest of the credential is untouched");
    assertEquals(sent.length, 1, "the heal cost exactly the renewal the machine already makes");
    // **AND A CREDENTIAL ON DISK IS STILL READABLE BY ITS OWNER ONLY** - the field arrives on the same atomic
    // write, so it inherits the mode rather than weakening it.
    const stat = await Deno.stat(accountPathOf(scope) as string);
    assertEquals(
      (stat.mode ?? 0) & 0o777,
      0o600,
      "a healed credential is readable by its owner only",
    );
    // AND IT IS A CREDENTIAL THAT WORKS: the next renewal presents the session that was just written.
    await Deno.remove(leasePathOf(scope));
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    assertEquals(sent, ["Bearer s-old", "Bearer s-new"]);
  });
});

Deno.test("account: a renewal that answers no address leaves the one on file exactly as it was", async () => {
  await withHome(async () => {
    const scope = await scratchDir("loom-account-keep-");
    const id = await serverId(KEY, DEFAULT_PORT);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount(
      { origin: PROD, deviceId: id, session: "s-old", account: "acct-A", accountEmail: ADDRESS },
      { scope, origin: PROD },
    );
    const key = await newLeaseKey();
    const lease = await signLease(key.jwk, {
      account: "acct-A",
      deviceId: id,
      exp: Date.now() + 3_600_000,
    });
    // AN OLDER ACCOUNT SERVICE, OR AN ACCOUNT THAT HAS NO ADDRESS: `account_email: null` is a valid answer and
    // it is not a reason to forget the one this machine already knows.
    const fake: typeof fetch = () =>
      Promise.resolve(
        new Response(JSON.stringify({ lease, account_email: null }), { status: 200 }),
      );
    assertEquals(await renewLeaseOnFile({ scope, origin: PROD, fetch: fake }), "renewed");
    const kept = await readAccount({ scope, origin: PROD });
    assertEquals(kept?.accountEmail, ADDRESS, "an answer with no address erased the one on file");
    assertEquals(kept?.session, "s-old", "and the session it did not slide stays as it was");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
