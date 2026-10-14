/**
 * THE MACHINE'S SIDE OF THE ACCOUNT: log in once with a device flow, then renew the relay lease for as long
 * as this machine is entitled - and put it where the phone and loomd both already read it.
 *
 * THREE THINGS THIS FILE IS CAREFUL ABOUT.
 *
 * 1. THE DEVICE ID IS COMPUTED FROM THE DEVICE KEY, HERE, BY THE RELAY'S OWN FUNCTION (`deviceIdOfKey`). The
 *    account service never sees the key - holding the thing that admits a machine is not a power it should
 *    have - so the machine tells it which id it is, and the only way for that to be right is for both ends to
 *    run the same derivation. There is one implementation and this is a call to it.
 * 2. THE SESSION IS A CREDENTIAL AND LIVES IN ITS OWN FILE (`~/.loom/account.json`, mode 0600), NEVER in the
 *    relay section of the config: that section is what a phone copies, and a phone must never be handed the
 *    account session that could register or revoke machines.
 * 3. NO SUBSCRIPTION AND NO SESSION ARE BOTH NORMAL STATES, not errors. A machine with no account file renews
 *    nothing and dials exactly as it did before; a machine whose account says it is not entitled keeps the
 *    lease it had until it expires, because the relay is the thing that decides, from a signature.
 */
import { deviceIdOfKey } from "../relay/admission.ts";
import { CAPABILITIES, PROTOCOL } from "./version.ts";
import { usableLease } from "../relay/lease.ts";
import { b64urlDecode } from "./b64.ts";
import { readConfig, writeConfig } from "../loom/providers/config.ts";
import { join } from "@std/path";

export interface AccountFile {
  /** Where this machine logs in: the account service's own origin, no trailing slash. */
  readonly origin: string;
  /** The 32-hex id the relay derives from this machine's device key. Kept so a renewal can be checked. */
  readonly deviceId: string;
  /** The sealed device session. A credential: this file is 0600 and is never printed. */
  readonly session: string;
}

export interface AccountDeps {
  readonly home?: string | undefined;
  readonly fetch?: typeof fetch;
  /** Now, in ms. Injectable so a test can decide whether a lease on file is fresh. */
  readonly now?: number;
  readonly log?: (line: string) => void;
}

export async function machineId(deviceKey: string): Promise<string> {
  return await deviceIdOfKey(b64urlDecode(deviceKey));
}

export function accountPath(home: string | undefined): string | null {
  return home === undefined ? null : join(home, ".loom", "account.json");
}

export async function readAccount(deps: AccountDeps = {}): Promise<AccountFile | null> {
  const path = accountPath(deps.home);
  if (path === null) return null;
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch {
    return null; // no file at all: this machine has no account yet, which is a state and not a failure.
  }
  try {
    const o = JSON.parse(text) as Partial<AccountFile>;
    if (
      typeof o.origin !== "string" || typeof o.deviceId !== "string" ||
      typeof o.session !== "string"
    ) {
      return null;
    }
    return { origin: o.origin.replace(/\/+$/, ""), deviceId: o.deviceId, session: o.session };
  } catch {
    return null;
  }
}

export async function writeAccount(file: AccountFile, deps: AccountDeps = {}): Promise<void> {
  const path = accountPath(deps.home);
  if (path === null) {
    throw new Error("no HOME is set, so there is nowhere to keep the account session");
  }
  await Deno.mkdir(join(deps.home as string, ".loom"), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
}

/**
 * UNBIND THIS MACHINE: the session file goes. ABSENT IS A STATE (`readAccount` above), so a second sign-out,
 * or a file somebody already deleted, is not a failure - there is nothing to undo. What it does NOT do is
 * touch the relay section of the config: a lease on file outlives the session it came from, and dropping it
 * is the caller's step, because the caller is what knows whether the relay is still meant to run.
 */
export async function forgetAccount(deps: AccountDeps = {}): Promise<void> {
  const path = accountPath(deps.home);
  if (path === null) return;
  try {
    await Deno.remove(path);
  } catch {
    // No file is the state this call exists to reach.
  }
}

interface CodeResponse {
  readonly device_code?: string;
  readonly user_code?: string;
  readonly interval?: number;
  readonly verification_uri?: string;
  readonly error?: string;
  readonly message?: string;
}

/**
 * Log this machine in: ask for a code, show the six digits to the person the way loomd shows its pairing code
 * (only on a terminal, never into a log), then poll until somebody approves or the code dies. The session is
 * returned, not stored - the caller decides when it is worth keeping.
 */
export async function deviceFlow(opts: {
  readonly origin: string;
  readonly name: string;
  readonly deviceKey: string;
  readonly show: (line: string) => void;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly attempts?: number;
}): Promise<{ session: string; deviceId: string }> {
  const code = await requestDeviceCode({
    origin: opts.origin,
    name: opts.name,
    deviceKey: opts.deviceKey,
    fetch: opts.fetch,
  });
  opts.show("  this machine is " + code.deviceId);
  opts.show("  to let it relay, open " + code.verificationUri + " and type: " + code.userCode);
  return await pollDeviceToken({
    origin: opts.origin,
    deviceCode: code.deviceCode,
    deviceId: code.deviceId,
    intervalMs: code.intervalMs,
    fetch: opts.fetch,
    sleep: opts.sleep,
    attempts: opts.attempts,
  });
}

export interface DeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly intervalMs: number;
  readonly deviceId: string;
}

/**
 * ASK FOR A CODE, AND RETURN BEFORE ANYBODY APPROVES IT. `deviceFlow` polls to the end, which is right for a
 * terminal - one call, one person reading it - and WRONG for the panel, where the browser leaves for the
 * approval page the moment it holds the code, and a request that waited would be a request that hung for up to
 * ten minutes. The two halves are the same conversation with the account, split at the only place a caller needs.
 */
export async function requestDeviceCode(opts: {
  readonly origin: string;
  readonly name: string;
  readonly deviceKey: string;
  readonly fetch?: typeof fetch;
}): Promise<DeviceCode> {
  const doFetch = opts.fetch ?? fetch;
  const deviceId = await machineId(opts.deviceKey);
  const ask = await doFetch(opts.origin + "/device/code", {
    method: "POST",
    headers: { "content-type": "application/json" },
    // **THE MACHINE'S CLAIM, SENT WITH THE CODE** (`docs/client-split-step2.md` 2c): the account service
    // never talks to a loomd, so the page that decides whether to bind this machine has nothing else to go
    // on. Read from `loomd/version.ts`, the ONE place the names are defined — a second list here would be a
    // second truth, and the two would drift the first time either was edited.
    body: JSON.stringify({
      name: opts.name,
      deviceId,
      protocol: PROTOCOL,
      capabilities: [...CAPABILITIES],
    }),
  });
  const minted = (await ask.json()) as CodeResponse;
  if (!ask.ok || typeof minted.device_code !== "string" || typeof minted.user_code !== "string") {
    throw new Error("the account service would not mint a code: " + (minted.message ?? ask.status));
  }
  return {
    deviceCode: minted.device_code,
    userCode: minted.user_code,
    verificationUri: minted.verification_uri ?? opts.origin + "/device",
    intervalMs: Math.max(1, minted.interval ?? 5) * 1000,
    deviceId,
  };
}

/** The other half: wait until somebody approves the code, or say why nobody did. */
export async function pollDeviceToken(opts: {
  readonly origin: string;
  readonly deviceCode: string;
  readonly deviceId: string;
  readonly intervalMs: number;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly attempts?: number;
}): Promise<{ session: string; deviceId: string }> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = opts.attempts ?? 120;
  for (let i = 0; i < tries; i++) {
    await sleep(opts.intervalMs);
    const poll = await doFetch(opts.origin + "/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device_code: opts.deviceCode }),
    });
    const body = (await poll.json()) as {
      device_token?: string;
      device_id?: string;
      error?: string;
      message?: string;
    };
    if (poll.ok && typeof body.device_token === "string") {
      return { session: body.device_token, deviceId: body.device_id ?? opts.deviceId };
    }
    if (body.error === "authorization_pending") continue;
    throw new Error("the account service refused this login: " + (body.error ?? poll.status));
  }
  throw new Error("nobody approved those six digits in time");
}

/**
 * THE ONE CALL loomd MAKES ON A MACHINE THAT IS ALREADY LOGGED IN. It answers with the lease to use, or with
 * the reason there is none - and "not entitled" is a reason, not an exception: an account that has stopped
 * paying must leave a machine that dials, is refused by the relay, and says so in one line.
 */
export async function renewLease(opts: {
  readonly account: AccountFile;
  readonly fetch?: typeof fetch;
}): Promise<{ lease: string } | { reason: string }> {
  const doFetch = opts.fetch ?? fetch;
  let answer: Response;
  try {
    answer = await doFetch(opts.account.origin + "/lease", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + opts.account.session,
      },
    });
  } catch (e) {
    return {
      reason: "the account service is unreachable (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    };
  }
  const body = (await answer.json().catch(() => ({}))) as {
    lease?: string;
    error?: string;
    message?: string;
  };
  if (answer.ok && typeof body.lease === "string") return { lease: body.lease };
  if (body.error === "not_entitled") return { reason: "this account has no subscription" };
  // THE SERVICE NAMES ITS OWN REASON - a 401 is not always a stale session, and inventing words here costs
  // a live run. It cost one: this file sent the session as a cookie, and then nested its own headers object
  // inside itself so that no authorization header went out at all - and the unit test that should have
  // caught it was never read, because the rig was failing and the test output was scrolled past.
  return {
    reason: "the account refused the renewal: " + (body.error ?? answer.status) +
      (body.message === undefined ? "" : " - " + body.message),
  };
}

/**
 * **TELL THE ACCOUNT THIS MACHINE IS LEAVING** - `POST /devices/<id>/revoke`, the one revocation switch the
 * service has (`account` `flow.ts` `revokeMachine`). It is BEST EFFORT, and the answer is a REASON rather
 * than an exception: a machine that has decided to forget its session must not stay signed in because the
 * account service was unreachable, and the caller prints this line instead of propagating it.
 *
 * THE SESSION LOOMD HOLDS IS THE MACHINE'S, AND THIS ROUTE ASKS FOR THE ACCOUNT'S. `revokeMachine` reads its
 * caller with `accountOf` - a browser's account cookie - so a device session earns 401 `no_session` there
 * (read in that service's source, 2026-10-12; the deployed `https://loombot.ai` answers 405 to every one of
 * these paths, so nothing live was asked). What this call can do is send the credential this machine has, in
 * the form every other machine call uses (`authorization: Bearer`, like `renewLease`), and report what came
 * back: the account's own words are the only ones worth printing, and the phone's list keeps saying what it
 * says until the account service answers a device session here.
 */
export async function revokeSelf(opts: {
  readonly account: AccountFile;
  readonly fetch?: typeof fetch;
}): Promise<{ revoked: true } | { reason: string }> {
  const doFetch = opts.fetch ?? fetch;
  try {
    const answer = await doFetch(
      opts.account.origin + "/devices/" + opts.account.deviceId + "/revoke",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + opts.account.session,
        },
      },
    );
    if (answer.ok) return { revoked: true };
    const body = (await answer.json().catch(() => ({}))) as { error?: string; message?: string };
    return {
      reason: "the account would not revoke this machine: " + (body.error ?? answer.status) +
        (body.message === undefined ? "" : " - " + body.message),
    };
  } catch (e) {
    return {
      reason: "the account service is unreachable (" +
        (e instanceof Error ? e.message : String(e)) + ")",
    };
  }
}

/**
 * RENEW AND PUT IT WHERE EVERYTHING ALREADY READS IT. The relay section of the config is the single source -
 * the phone copies that section and loomd dials from it - so a fresh lease needs no second mechanism. The
 * rest of the section is carried through untouched, and `writeConfig` re-parses what it writes, so a config
 * that could not be read back is never left on disk.
 */
export async function renewIntoConfig(deps: AccountDeps = {}): Promise<string> {
  const account = await readAccount(deps);
  if (account === null) return "no account on this machine";
  const config = readConfig({ home: deps.home });
  if (config.relay === undefined) return "no relay section to put a lease in";
  const fresh = usableLease(config.relay.lease ?? null, account.deviceId, deps.now ?? Date.now());
  if (fresh !== null) return "the lease on file is still usable";
  const got = await renewLease({ account, fetch: deps.fetch });
  if ("reason" in got) return got.reason;
  const next = { ...config, relay: { ...config.relay, lease: got.lease } };
  writeConfig(next, { home: deps.home });
  return "renewed";
}

/**
 * THE COMMAND A PERSON RUNS, because a machine has to log in ONCE before any of the above does anything:
 *
 *     deno run -A loomd/account.ts login --origin https://account.loombot.dev
 *     deno run -A loomd/account.ts renew      # one renewal, for a cron or for seeing why not
 *
 * The six digits are printed only on a terminal (`pairBanner`'s rule, for the same reason: a code that
 * reaches a log is a code somebody else can use). The device key comes from the relay section of the config,
 * because that is where this machine already keeps it, and the id it claims is derived from it here.
 */
if (import.meta.main) {
  const [, sub, ...rest] = Deno.args;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf("--" + name);
    return i < 0 ? undefined : rest[i + 1];
  };
  const home = Deno.env.get("HOME") ?? undefined;
  const usage =
    "usage: login --origin <account origin> [--name <how you will know this machine>] | renew";
  if (sub === "login") {
    const origin = flag("origin");
    if (origin === undefined) throw new Error(usage);
    if (!Deno.stdout.isTerminal()) {
      throw new Error(
        "the six digits are shown on a terminal and nowhere else: run this where you can read it",
      );
    }
    const config = readConfig({ home });
    if (config.relay === undefined) {
      throw new Error(
        "no relay section in ~/.loom/config.json, so there is no device key to log in with",
      );
    }
    const name = flag("name") ?? Deno.hostname();
    const got = await deviceFlow({
      origin: origin.replace(/\/+$/, ""),
      name,
      deviceKey: config.relay.deviceKey,
      show: (line) => console.log(line),
    });
    await writeAccount({
      origin: origin.replace(/\/+$/, ""),
      deviceId: got.deviceId,
      session: got.session,
    }, { home });
    console.log("  this machine is now known as " + got.deviceId + " to " + origin);
    console.log("  " + (await renewIntoConfig({ home })));
  } else if (sub === "renew") {
    console.log(await renewIntoConfig({ home }));
  } else {
    throw new Error(usage);
  }
}
