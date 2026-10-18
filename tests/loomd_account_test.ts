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
  accountPath,
  deviceFlow,
  forgetAccount,
  leasePathOf,
  legacyAccountPath,
  machineId,
  readAccount,
  readLease,
  renewLease,
  renewLeaseOnFile,
  stackName,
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

/** Whether anything is at a path: a file a test expects to have gone, or never to have appeared. */
async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * EVERY FILE UNDER `~/.loom`, WITH ITS BYTES. This is the whole of what a run could have changed, so a
 * comparison of two of these is the strongest form of "it did not touch that": not an assertion about the
 * files a test remembered to check, but about every byte on the machine.
 */
async function loomTree(home: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for await (const entry of Deno.readDir(dir)) {
      const key = prefix + entry.name + (entry.isDirectory ? "/" : "");
      if (entry.isDirectory) await walk(join(dir, entry.name), key);
      else out[key] = await Deno.readTextFile(join(dir, entry.name));
    }
  };
  await walk(join(home, ".loom"), "");
  return out;
}

/** The names that differ between two trees, sorted: empty means nothing changed anywhere. */
function changedKeys(
  before: Record<string, string>,
  after: Record<string, string>,
): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => before[k] !== after[k]).sort();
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

Deno.test("account: the session is kept 0600 in a file named for its stack, and a missing or garbled file is a state and not a crash", async () => {
  await withHome(async (home) => {
    assertEquals(await readAccount({ home, origin: PROD }), null, "no file: not logged in");
    await writeAccount(
      { origin: PROD + "/", deviceId: "a".repeat(32), session: "s" },
      { home, origin: PROD },
    );
    const back = await readAccount({ home, origin: PROD });
    assertEquals(back?.origin, PROD, "a trailing slash is trimmed, so a path can be appended");
    assertEquals(back?.session, "s");
    // THE FILENAME NAMES THE STACK, which is what makes the directory readable by a person.
    assertEquals(accountPath(home, PROD), join(home, ".loom", "accounts", "https-loombot.ai.json"));
    assertEquals(stackName(DEV), "http-127.0.0.1-8123");
    const file = accountPath(home, PROD) as string;
    const stat = await Deno.stat(file);
    assertEquals(
      (stat.mode ?? 0) & 0o777,
      0o600,
      "a credential on disk is readable by its owner only",
    );
    await Deno.writeTextFile(file, "not json at all");
    assertEquals(await readAccount({ home, origin: PROD }), null, "garbage is not a session");
    await Deno.writeTextFile(file, JSON.stringify({ origin: PROD }));
    assertEquals(
      await readAccount({ home, origin: PROD }),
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
    await writeAccount({ origin: PROD, deviceId: id, session: "s" }, { home, origin: PROD });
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
Deno.test("account: two stacks in one HOME, one lease slot per workdir, and neither is the other's", async () => {
  await withHome(async (home) => {
    const scope = await Deno.makeTempDir({ prefix: "loom-account-two-stacks-" });
    const prod = { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" };
    const dev = { origin: DEV, deviceId: "b".repeat(32), session: "dev-session" };
    await writeAccount(prod, { home, origin: PROD });
    await writeAccount(dev, { home, origin: DEV });
    // A WORKDIR HOLDS ONE LEASE (2026-10-18), and the origin printed INSIDE it is what keeps the stacks out
    // of each other: prod's lease is on file here, and the dev stack simply cannot read it.
    await writeLease("loom-lease.v1.prod.x", { scope, home, origin: PROD });
    // BOTH CREDENTIALS ARE ON DISK, SIDE BY SIDE, EACH NAMED FOR ITS OWN ORIGIN.
    assert(await exists(accountPath(home, PROD) as string));
    assert(await exists(accountPath(home, DEV) as string));
    assert(await exists(leasePathOf(scope)));
    // AND THE ACTIVE ONE IS THE ENVIRONMENT: each origin reads back its own credential and its own lease.
    assertEquals((await readAccount({ home, origin: PROD }))?.session, "prod-session");
    assertEquals((await readAccount({ home, origin: DEV }))?.session, "dev-session");
    assertEquals(await readLease({ scope, home, origin: PROD }), "loom-lease.v1.prod.x");
    assertEquals(
      await readLease({ scope, home, origin: DEV }),
      null,
      "the file holds prod's lease, and its own origin says so",
    );
    assertEquals(
      await readAccount({ home, origin: "https://staging.test" }),
      null,
      "a third stack on the same machine is simply not signed in",
    );
    assertEquals(await readLease({ scope, home, origin: "https://staging.test" }), null);
    // A WRITE IS REFUSED FOR A STACK THE CALLER IS NOT ON, so a sign-in cannot land in another's file.
    await assertRejects(() => writeAccount(dev, { home, origin: PROD }), Error, "not this stack's");
    // AND UNBINDING IS THE ACTIVE STACK'S ALONE.
    await forgetAccount({ scope, home, origin: DEV });
    assertEquals(await readAccount({ home, origin: DEV }), null);
    assertEquals(await readLease({ scope, home, origin: DEV }), null);
    assertEquals(
      await readAccount({ home, origin: PROD }),
      prod,
      "a dev sign-out must not unbind the prod stack",
    );
    assertEquals(
      await readLease({ scope, home, origin: PROD }),
      "loom-lease.v1.prod.x",
      "nor take the prod lease with it - a dev sign-out may not delete a file that is prod's",
    );
  });
});

Deno.test("account: a dev sign-in and renewal leave the prod credential byte-identical, and take the workdir's one lease slot", async () => {
  // BOTH SHAPES A REAL MACHINE IS IN: the legacy single slot (its lease in the config's relay section), and
  // the per-stack files a machine has after its first sign-in under this scheme.
  // ONE MACHINE, ONE DEVICE KEY, TWO STACKS: the device id is the same on both - which is what makes this
  // a test of WHERE a lease comes from rather than of WHICH device it names.
  const deviceId = "a".repeat(32);
  for (const migrated of [false, true]) {
    await withHome(async (home) => {
      const scope = await Deno.makeTempDir({ prefix: "loom-account-dev-run-" });
      const prod = { origin: PROD, deviceId, session: "prod-session" };
      const dev = { origin: DEV, deviceId, session: "dev-session" };
      // REAL SIGNED LEASES, so that `usableLease` would ACCEPT prod's on the dev stack: a dev run that read
      // the legacy slot would find a usable lease, dial on it and never ask the dev account - which is the
      // mutant this test is built to catch. A fake lease string could not catch it.
      const prodLease = await signLease((await newLeaseKey()).jwk, {
        account: "acct-prod",
        deviceId,
        exp: Date.now() + 3_600_000,
      });
      const devLease = await signLease((await newLeaseKey()).jwk, {
        account: "acct-dev",
        deviceId,
        exp: Date.now() + 3_600_000,
      });
      // THE LEGACY MACHINE FILE, KEPT AS A CONTROL: its relay section (lease included) is written here and
      // must be read by NOTHING - the workdir's own file below is the only source.
      writeConfig(
        { providers: {}, relay: { url: RELAY_URL, deviceKey: KEY, lease: prodLease } },
        { home },
      );
      writeRelaySection(relayPathOf(scope), { url: RELAY_URL, deviceKey: KEY });
      await Deno.mkdir(join(home, ".loom"), { recursive: true });
      await Deno.writeTextFile(
        legacyAccountPath(home) as string,
        JSON.stringify(prod, null, 2) + "\n",
        { mode: 0o600 },
      );
      if (migrated) {
        await Deno.remove(legacyAccountPath(home) as string);
        await writeAccount(prod, { home, origin: PROD });
        await writeLease(prodLease, { scope, home, origin: PROD });
      }
      const before = await loomTree(home);
      // THE MIGRATED SHAPE has prod's lease in the workdir's file; the LEGACY shape has it only in the config's
      // relay section, which nothing reads any more (2026-10-18) - so there is nothing to read there either.
      assertEquals(
        await readLease({ scope, home, origin: PROD }),
        migrated ? prodLease : null,
      );

      // THE DEV RUN: sign in, then renew - both aimed at the dev origin, which is the environment's answer.
      await writeAccount(dev, { home, origin: DEV });
      let asked = 0;
      const svc: typeof fetch = () => {
        asked++;
        return Promise.resolve(Response.json({ lease: devLease }));
      };
      assertEquals(await renewLeaseOnFile({ scope, home, origin: DEV, fetch: svc }), "renewed");
      assertEquals(asked, 1, "the dev stack asked the DEV account for a lease");

      // WHAT THE DEV STACK NOW IS, and it is only its own two files.
      assertEquals((await readAccount({ home, origin: DEV }))?.session, "dev-session");
      assertEquals(await readLease({ scope, home, origin: DEV }), devLease);

      // THE PROD STACK, BYTE-IDENTICAL: not the two files a test remembered to name, but every byte under
      // `~/.loom` - the only entries that differ are the ones named for the dev origin.
      const changed = changedKeys(before, await loomTree(home));
      assertEquals(
        changed,
        // ONE ENTRY, NOT TWO: the lease is the WORKDIR's file now, so a dev run adds its credential under
        // `~/.loom` and touches no lease there at all.
        ["accounts/http-127.0.0.1-8123.json"],
        "a dev run changed something that is not the dev stack's" +
          (migrated ? " (migrated prod)" : " (legacy prod)"),
      );
      assertEquals(
        await readAccount({ home, origin: PROD }),
        prod,
        "prod still holds its own session",
      );
      // AND THE WORKDIR'S ONE LEASE SLOT NOW BELONGS TO THE DEV RUN - which is the price of one file per
      // workdir, stated here rather than discovered later: prod's own lease was in it, and prod can no longer
      // read it (the origin inside the file is the guard). What a dev run may NEVER touch is the credential.
      assertEquals(
        await readLease({ scope, home, origin: PROD }),
        null,
        "the slot holds the dev stack's lease now, and prod's origin does not match it",
      );
      assertEquals(
        readConfig({ home }).relay?.lease,
        prodLease,
        "the machine config is not written by a renewal, so the installed file keeps its bytes",
      );
    });
  }
});

Deno.test("account: the legacy single slot is adopted for its own origin and never touched for another", async () => {
  await withHome(async (home) => {
    const prod = { origin: PROD, deviceId: "a".repeat(32), session: "prod-session" };
    await Deno.mkdir(join(home, ".loom"), { recursive: true });
    const bytes = JSON.stringify(prod, null, 2) + "\n";
    await Deno.writeTextFile(legacyAccountPath(home) as string, bytes, { mode: 0o600 });

    // ANOTHER STACK READS NOTHING OUT OF IT, AND A WHOLE DEV RUN LEAVES IT BYTE-IDENTICAL.
    assertEquals(
      await readAccount({ home, origin: DEV }),
      null,
      "prod's file is not the dev stack's",
    );
    await writeAccount({ origin: DEV, deviceId: "b".repeat(32), session: "s" }, {
      home,
      origin: DEV,
    });
    await forgetAccount({ home, origin: DEV });
    assertEquals(
      await Deno.readTextFile(legacyAccountPath(home) as string),
      bytes,
      "a prod credential survives a dev sign-in AND a dev sign-out, byte-identical",
    );

    // THE ORIGIN IT DOES NAME READS IT, and its first WRITE retires it - the one-way door out of the slot.
    assertEquals((await readAccount({ home, origin: PROD }))?.session, "prod-session");
    await writeAccount(prod, { home, origin: PROD });
    assert(
      !(await exists(legacyAccountPath(home) as string)),
      "the legacy file goes on its own stack's write",
    );
    assertEquals((await readAccount({ home, origin: PROD }))?.session, "prod-session");
  });
});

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
        { home, origin: DEV },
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
