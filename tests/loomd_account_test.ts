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
import { assert, assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { b64urlDecode, b64urlEncode } from "../loomd/b64.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import {
  readConfig,
  readRelaySection,
  relayPathOf,
  writeConfig,
  writeRelaySection,
} from "../loom/providers/config.ts";
import {
  accountPathOf,
  deviceFlow,
  forgetAccount,
  leasePathOf,
  machineId,
  readAccount,
  readLease,
  renewLease,
  renewLeaseOnFile,
  writeAccount,
  writeLease,
} from "../loomd/account.ts";

const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const RELAY_URL = "wss://relay.loombot.dev/device";
/** WHICH STACK, in this file: the deployed account service, and the dev stack's own loopback origin. */
const PROD = "https://loombot.ai";
const DEV = "http://127.0.0.1:8123";

async function withHome<T>(body: (home: string) => Promise<T> | T): Promise<T> {
  const home = await Deno.makeTempDir({ prefix: "loom-account-" });
  try {
    return await body(home);
  } finally {
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
}

Deno.test("account: the id a machine claims is derived from its key, and both decoders agree on the key", async () => {
  const id = await machineId(KEY);
  assertEquals(id, await deviceIdOfKey(b64urlDecode(KEY)));
  assert(/^[0-9a-f]{32}$/.test(id), "32 lowercase hex, the alphabet the account validates");
  assert(
    id !== (await machineId(b64urlEncode(new Uint8Array(32).fill(8)))),
    "another key is another machine",
  );
});

Deno.test("account: the six digits are shown and never the polling secret, and a pending poll is not failure", async () => {
  const id = await machineId(KEY);
  const seen: string[] = [];
  const posted: string[] = [];
  let polls = 0;
  const fake: typeof fetch = (input, init) => {
    const url = String(input);
    posted.push(url + " " + String(init?.body ?? ""));
    if (url.endsWith("/device/code")) {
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
  const got = await deviceFlow({
    origin: "https://account.test",
    name: "dev-check machine",
    deviceKey: KEY,
    show: (line) => seen.push(line),
    fetch: fake,
    sleep: () => Promise.resolve(),
  });
  assertEquals(
    got.session,
    "sealed-session",
    "the OAuth device flow calls it device_token, and so do we",
  );
  assertEquals(got.deviceId, id);
  assertEquals(polls, 2, "a pending answer is polled again, not treated as a refusal");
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

Deno.test("account: the session is kept 0600 in the WORKDIR'S own file, and a missing or garbled file is a state and not a crash", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-credential-" });
    assertEquals(await readAccount({ scope, home, origin: PROD }), null, "no file: not logged in");
    await writeAccount(
      { origin: PROD + "/", deviceId: "a".repeat(32), session: "s" },
      { scope, home, origin: PROD },
    );
    const back = await readAccount({ scope, home, origin: PROD });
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
      await readAccount({ scope, home, origin: PROD }),
      null,
      "garbage is not a session",
    );
    await Deno.writeTextFile(file, JSON.stringify({ origin: PROD }));
    assertEquals(
      await readAccount({ scope, home, origin: PROD }),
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

Deno.test("account: a renewal lands in this WORKDIR's own lease file, and a fresh lease is not renewed", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-lease-scope-" });
    const id = await machineId(KEY);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s" }, { scope, home, origin: PROD });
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
    assertEquals(await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake }), "renewed");
    assertEquals(calls, 1);
    assertEquals(
      await readLease({ scope, home, origin: PROD }),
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
      await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake }),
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
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-slide-scope-" });
    const id = await machineId(KEY);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s-old" }, {
      scope,
      home,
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
    assertEquals(await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake }), "renewed");
    // THE CREDENTIAL ON DISK IS THE ONE THE ANSWER CARRIED, and the call that fetched it went out with the old
    // one - a renewal is the moment a machine's credential is replaced (`account` `src/flow.ts`).
    assertEquals(
      (await readAccount({ scope, home, origin: PROD }))?.session,
      "s-new",
      "the renewal's new session never reached the file",
    );
    assertEquals(sent, ["Bearer s-old"]);
    // AND THE NEXT RENEWAL USES THE NEW ONE, which is the whole point of writing it back.
    await Deno.remove(leasePathOf(scope));
    assertEquals(await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake }), "renewed");
    assertEquals(sent, ["Bearer s-old", "Bearer s-new"]);
  });
});

Deno.test("account: a write that FAILS does not lose the old credential - the machine still renews with it", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({
      prefix: "loom-account-failedwrite-scope-",
    });
    const id = await machineId(KEY);
    writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
    await writeAccount({ origin: PROD, deviceId: id, session: "s-old" }, {
      scope,
      home,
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
      said = await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake });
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
      (await readAccount({ scope, home, origin: PROD }))?.session,
      "s-old",
      "a failed write lost the credential it was replacing",
    );
    assertEquals(sent, ["Bearer s-old"]);
    // AND IT IS TRANSIENT RATHER THAN TERMINAL: with the directory writable again, the same renewal lands and
    // the credential is replaced.
    assertEquals(await renewLeaseOnFile({ scope, home, origin: PROD, fetch: fake }), "renewed");
    assertEquals((await readAccount({ scope, home, origin: PROD }))?.session, "s-new");
    assertEquals(sent, ["Bearer s-old", "Bearer s-old"]);
  });
});

// DELETED 2026-10-18 (card t20261018-222852-14a1): "two stacks in one HOME, one lease slot per workdir"
// pinned two credentials SITTING SIDE BY SIDE in `~/.loom/accounts`. A workdir holds ONE credential file now
// (`<scope>/.loom/account.json`), so the two cannot coexist and the test's premise is gone - not its subject:
// the one-slot lease consequence it also pinned is asserted in tests/loomd_account_panel_test.ts.

// DELETED 2026-10-18 (card t20261018-222852-14a1): "a dev sign-in and renewal leave the prod credential
// byte-identical" pinned that a sign-in for one origin leaves another origin's credential untouched BY
// EXISTENCE. THAT IS A CONSEQUENCE OF THE NEW SHAPE AND NOT A REGRESSION: with one credential file per
// workdir, the file a sign-in writes IS that workdir's one slot, so a dev sign-in replaces whatever it held -
// the same consequence the lease already has, and the reason `forgetAccount` is guarded by the origin recorded
// inside the file. Repairing this test would mean re-asserting a property the design deliberately gave up.

// DELETED 2026-10-18 (card t20261018-222852-14a1): "the legacy single slot is adopted for its own origin"
// pinned that `~/.loom/accounts/<stack>.json` is read as a FALLBACK. Nothing outside the workdir is read at
// all now (the hard cut the relay section and the lease already took), so there is nothing to adopt: a workdir
// with no `.llom/account.json` reads as not signed in.

Deno.test("account: the config's lease slot is NOT a source any more, hand-pasted or not", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-legacy-lease-" });
    try {
      writeConfig(
        { providers: {}, relay: { url: RELAY_URL, deviceKey: KEY, lease: "loom-lease.v1.hand.x" } },
        { home },
      );
      // A BY-HAND MACHINE, AS IT USED TO BE: somebody issued a lease and pasted it into the config. NOTHING
      // READS IT NOW (2026-10-18, the hard cut) - the lease is the workdir's own file, or it does not exist.
      assertEquals(
        await readLease({ scope, home, origin: PROD }),
        null,
        "the config's lease slot is not a source any more",
      );
      // AND THE WORKDIR'S OWN FILE IS WHAT ANSWERS, with its own origin as the guard.
      await writeLease("loom-lease.v1.own.x", { scope, home, origin: PROD });
      assertEquals(await readLease({ scope, home, origin: PROD }), "loom-lease.v1.own.x");
      await writeAccount(
        { origin: DEV, deviceId: "b".repeat(32), session: "dev-session" },
        { scope, home, origin: DEV },
      );
      assertEquals(
        await readLease({ scope, home, origin: DEV }),
        null,
        "prod's lease on file is not the dev stack's to dial on",
      );
    } finally {
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    }
  });
});

Deno.test("account: the CLI takes its stack from ACCOUNT_ORIGIN and has no --origin to pass", async () => {
  const run = await new Deno.Command(Deno.execPath(), {
    args: ["run", "-A", "loomd/account.ts", "not-a-verb"],
    cwd: new URL("..", import.meta.url).pathname,
    clearEnv: false,
    env: { ACCOUNT_ORIGIN: "http://127.0.0.1:9999" },
    stdout: "piped",
    stderr: "piped",
  }).output();
  const said = new TextDecoder().decode(run.stderr) + new TextDecoder().decode(run.stdout);
  assertEquals(run.code, 1, "an unknown verb is a refusal, with the usage: " + said);
  assert(
    said.includes("ACCOUNT_ORIGIN"),
    "the usage says which variable decides the stack: " + said,
  );
  assert(!said.includes("--origin"), "and there is no --origin flag left to pass: " + said);
});

/**
 * DELETED-TEST REPLACEMENT, 2026-10-18: the two assertions worth keeping out of the old "two stacks in one
 * HOME" test - a write for another stack is refused, and a sign-out leaves another stack's credential alone -
 * now on the shape that actually exists: ONE credential slot per workdir, guarded by the origin inside it.
 */
Deno.test("account: one credential slot per workdir, and a sign-out takes it only when the file is this stack's", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-signout-guard-" });
    const prod = { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" };
    const dev = { origin: DEV, deviceId: "b".repeat(32), session: "dev-session" };
    // PROD GOT TO THE WORKDIR'S ONE SLOT FIRST.
    await writeAccount(prod, { scope, home, origin: PROD });
    // A WRITE FOR A STACK THE CALLER IS NOT ON IS REFUSED, so a sign-in cannot land in another's slot.
    await assertRejects(
      () => writeAccount(dev, { scope, home, origin: PROD }),
      Error,
      "not this stack's",
    );
    // A DEV SIGN-OUT MUST NOT TAKE PROD'S CREDENTIAL: the origin recorded INSIDE the file is the guard, exactly
    // as it is for the lease in the same workdir.
    await forgetAccount({ scope, home, origin: DEV });
    assertEquals((await readAccount({ scope, home, origin: PROD }))?.session, "prod-session");
    // AND THIS STACK'S OWN SIGN-OUT DOES TAKE IT.
    await forgetAccount({ scope, home, origin: PROD });
    assertEquals(await readAccount({ scope, home, origin: PROD }), null);
  });
});
