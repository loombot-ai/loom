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
import { assert, assertEquals } from "@std/assert";
import { b64urlDecode, b64urlEncode } from "../loomd/b64.ts";
import { deviceIdOfKey } from "../relay/admission.ts";
import { decodeKey } from "../relay/peer_key.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import { readConfig, writeConfig } from "../loom/providers/config.ts";
import {
  deviceFlow,
  machineId,
  readAccount,
  renewIntoConfig,
  renewLease,
  writeAccount,
} from "../loomd/account.ts";

const KEY = b64urlEncode(new Uint8Array(32).fill(7));
const RELAY_URL = "wss://relay.loombot.dev/device";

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
  assertEquals(
    b64urlDecode(KEY),
    decodeKey(KEY),
    "the dialer and the phone decode a key the same way",
  );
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

Deno.test("account: the session is kept 0600, and a missing or garbled file is a state and not a crash", async () => {
  await withHome(async (home) => {
    assertEquals(await readAccount({ home }), null, "no file: not logged in");
    await writeAccount(
      { origin: "https://account.test/", deviceId: "a".repeat(32), session: "s" },
      { home },
    );
    const back = await readAccount({ home });
    assertEquals(
      back?.origin,
      "https://account.test",
      "a trailing slash is trimmed, so a path can be appended",
    );
    assertEquals(back?.session, "s");
    const stat = await Deno.stat(home + "/.loom/account.json");
    assertEquals(
      (stat.mode ?? 0) & 0o777,
      0o600,
      "a credential on disk is readable by its owner only",
    );
    await Deno.writeTextFile(home + "/.loom/account.json", "not json at all");
    assertEquals(await readAccount({ home }), null, "garbage is not a session");
    await Deno.writeTextFile(
      home + "/.loom/account.json",
      JSON.stringify({ origin: "https://a.test" }),
    );
    assertEquals(await readAccount({ home }), null, "a half-written file is not a session either");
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

Deno.test("account: a renewal lands in the config section the phone copies, and a fresh lease is not renewed", async () => {
  await withHome(async (home) => {
    const id = await machineId(KEY);
    writeConfig({ providers: {}, relay: { url: RELAY_URL, deviceKey: KEY } }, { home });
    await writeAccount({ origin: "https://account.test", deviceId: id, session: "s" }, { home });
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
    assertEquals(await renewIntoConfig({ home, fetch: fake }), "renewed");
    assertEquals(calls, 1);
    const after = readConfig({ home }).relay;
    assertEquals(after?.lease, lease, "the lease is where a phone will copy it from");
    assertEquals(after?.url, RELAY_URL, "and the rest of the section is untouched");
    assertEquals(after?.deviceKey, KEY);
    assertEquals(await renewIntoConfig({ home, fetch: fake }), "the lease on file is still usable");
    assertEquals(
      calls,
      1,
      "nothing fresh is renewed: the account is not asked twice for the same hour",
    );
  });
});
