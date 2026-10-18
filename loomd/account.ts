/**
 * THE MACHINE'S SIDE OF THE ACCOUNT: log in once with a device flow, then renew the relay lease for as long
 * as this machine is entitled.
 *
 * FOUR THINGS THIS FILE IS CAREFUL ABOUT.
 *
 * 1. THE DEVICE ID IS COMPUTED FROM THE DEVICE KEY, HERE, BY THE RELAY'S OWN FUNCTION (`deviceIdOfKey`). The
 *    account service never sees the key - holding the thing that admits a machine is not a power it should
 *    have - so the machine tells it which id it is, and the only way for that to be right is for both ends to
 *    run the same derivation. There is one implementation and this is a call to it.
 * 2. ONE CREDENTIAL PER STACK, AND ONE LEASE PER STACK (2026-10-15). The session is 0600 in
 *    `~/.loom/accounts/<stack>.json`, named for the origin it belongs to, and the lease is the file beside it
 *    - so a sign-in and a renewal on the dev stack write the dev files AND NOTHING ELSE. One slot for both
 *    stacks was the defect: a dev sign-in overwrote the prod credential and a dev renewal overwrote the prod
 *    lease, and a machine that went back to prod went back to a session somebody else's login had replaced.
 * 3. THE ACTIVE STACK IS THE ENVIRONMENT (`ACCOUNT_ORIGIN`, default https://loombot.ai, read once per
 *    server), NEVER A FILE. `origin` is REQUIRED in `AccountDeps`, so no caller can reach a credential
 *    without naming the stack it is on, and a file whose own `origin` field names another stack reads back as
 *    null. Nothing here decides a stack from what it finds on disk.
 * 4. NO SUBSCRIPTION AND NO SESSION ARE BOTH NORMAL STATES, not errors. A machine with no account file renews
 *    nothing and dials exactly as it did before; a machine whose account says it is not entitled keeps the
 *    lease it had until it expires, because the relay is the thing that decides, from a signature.
 */
import { deviceIdOfKey } from "../relay/admission.ts";
import { CAPABILITIES, PROTOCOL } from "./version.ts";
import { parseLease, usableLease } from "../relay/lease.ts";
import { b64urlDecode } from "./b64.ts";
import { relayPathOf } from "../loom/providers/config.ts";
import { join } from "@std/path";
import { dirOf } from "./devices.ts";
import { relayConfigOf } from "./relay.ts";

/** Where this machine signs in unless the environment names another account service. */
export const DEFAULT_ACCOUNT_ORIGIN = "https://loombot.ai";

/**
 * THE ACCOUNT SERVICE'S ORIGIN FOR THIS PROCESS, with no trailing slash so a path can be appended to it, and
 * with `ACCOUNT_ORIGIN` - ONE variable - the only thing that decides it. This was `loomd/routes.ts`'s private
 * reading until 2026-10-15; it lives beside the storage that turns on it, because the CLI, the panel and
 * loomd's own boot all have to agree and a second spelling of the rule is a second answer.
 *
 * THE CALLER READS IT ONCE PER SERVER: `loomd/serve.ts` reads it as its server starts and passes the same
 * value to the routes (`accountAt`), so two readings cannot disagree - the rule `prod` is passed by.
 */
export function accountOrigin(): string {
  return (Deno.env.get("ACCOUNT_ORIGIN") ?? DEFAULT_ACCOUNT_ORIGIN).replace(/\/+$/, "");
}
export interface AccountFile {
  /** Where this machine logs in: the account service's own origin, no trailing slash. */
  readonly origin: string;
  /** The 32-hex id the relay derives from this machine's device key. Kept so a renewal can be checked. */
  readonly deviceId: string;
  /** The sealed device session. A credential: this file is 0600 and is never printed. */
  readonly session: string;
  /**
   * **THE ACCOUNT THIS MACHINE IS BOUND TO** (2026-10-15), as the account service itself named it: the
   * `account` field of the device-flow token answer, which is the id the service signs into every lease it
   * issues. It is kept here because THE PANEL HAS TO SAY WHO THIS MACHINE IS BOUND TO and nothing else on the
   * machine knows: this file is the only thing a sign-in writes, and the lease is absent on a machine that is
   * bound and simply not entitled.
   *
   * OPTIONAL, AND DELIBERATELY. A credential written by an older loomd has no such field, and what a file
   * like that means is "nobody is named", never a guess: the panel borrows the name from the lease for that
   * one case (`accountOnLease`) and says "bound to loom" without one when even that is silent.
   */
  readonly account?: string | undefined;
}

export interface AccountDeps {
  readonly home?: string | undefined;
  /**
   * THE WORKDIR THIS LOOMD SERVES (card t20261018-201256-0912). The lease is PER WORKDIR because it carries
   * the device id it was issued to (`usableLease` checks it) and two workdirs hold two device keys, so one
   * lease can only match one of them. A caller that names no workdir has no lease at all.
   */
  readonly scope?: string | undefined;
  /**
   * THE ACTIVE STACK: `accountOrigin()` - `ACCOUNT_ORIGIN`, default https://loombot.ai - RESOLVED BY THE
   * CALLER, because it is read once per server and two readings are two answers the day they disagree.
   * REQUIRED on purpose: a caller that does not say which stack it is on cannot reach a credential at all.
   */
  readonly origin: string;
  readonly fetch?: typeof fetch;
  /** Now, in ms. Injectable so a test can decide whether a lease on file is fresh. */
  readonly now?: number;
  readonly log?: (line: string) => void;
}

export async function machineId(deviceKey: string): Promise<string> {
  return await deviceIdOfKey(b64urlDecode(deviceKey));
}

/**
 * THE LEGACY SINGLE SLOT, `~/.loom/account.json`: one file for whichever stack signed in last, which is the
 * defect per-stack files replace. It is still READ - for the stack its own `origin` field names and for no
 * other one - and it is otherwise left exactly where it is: a prod credential has to survive a dev run
 * byte-identical.
 */
export function legacyAccountPath(home: string | undefined): string | null {
  return home === undefined ? null : join(home, ".loom", "account.json");
}

/**
 * THE NAME ONE STACK'S FILES CARRY, derived from its origin, so a filename names the stack a person is on:
 * `https://loombot.ai` -> `https-loombot.ai`, `http://127.0.0.1:8123` -> `http-127.0.0.1-8123`. THE SCHEME IS
 * PART OF IT, because two origins that differ only there are two stacks. What GUARDS a file is the `origin`
 * field it records - checked on every read below - and the name is for a person reading the directory.
 */
export function stackName(origin: string): string {
  let name = origin;
  try {
    const url = new URL(origin);
    name = url.protocol.replace(/:$/, "") + "-" + url.hostname +
      (url.port === "" ? "" : "-" + url.port);
  } catch {
    // Not a URL at all: the string itself is all there is to name it by, and it is sanitised below.
  }
  const safe = name.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return safe === "" ? "account" : safe;
}

/** THE DIRECTORY ONE STACK'S FILES LIVE IN: `~/.loom/accounts`, 0700 like the rest of `~/.loom`. */
function accountsDir(home: string): string {
  return join(home, ".loom", "accounts");
}

/** THIS STACK'S CREDENTIAL: `~/.loom/accounts/<stack>.json`, mode 0600. */
export function accountPath(home: string | undefined, origin: string): string | null {
  return home === undefined ? null : join(accountsDir(home), stackName(origin) + ".json");
}

/** THIS WORKDIR'S LEASE: `<scope>/.loom/lease.json`, mode 0600, beside the relay section it belongs to. */
export function leasePathOf(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), ".loom", "lease.json");
}

/**
 * THIS WORKDIR'S LEASE, AND NOTHING ELSE (Xiaohu, 2026-10-18). The lease used to be one per STACK under the
 * HOME; it carries the device id it was issued to, so with one device per workdir it can only belong to one of
 * them. There is no legacy path here and no migration - a once-only move is code nothing ever tests, and there
 * is no release to be compatible with. A caller that names no workdir has no lease, which is the honest answer.
 */
export function leasePath(deps: AccountDeps): string | null {
  return deps.scope === undefined ? null : leasePathOf(deps.scope);
}

/** Whether anything is at this path. A GARBLED file is PRESENT, and must not read as an absent one. */
async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** One file of a credential, or null for absent, unreadable, garbled - and for half-written. */
async function readAccountFile(path: string | null): Promise<AccountFile | null> {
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
    // THE ACCOUNT IS CARRIED ONLY WHEN THERE IS ONE TO CARRY: absent or empty leaves the field OFF the
    // object, so "no name" is one state and not two (`account_line.ts` renders that state honestly).
    return {
      origin: o.origin.replace(/\/+$/, ""),
      deviceId: o.deviceId,
      session: o.session,
      ...(typeof o.account === "string" && o.account !== "" ? { account: o.account } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * THE CREDENTIAL FOR THE ACTIVE STACK, AND ONLY FOR IT.
 *
 * A file that exists and is not this stack's - or is not a credential at all - reads back as null rather than
 * falling through to something older: a torn or garbled file is PRESENT, and "present but wrong" is a
 * different answer from "absent". The legacy slot is the one fallback, and it is taken only when its own
 * origin is the active one.
 */
export async function readAccount(deps: AccountDeps): Promise<AccountFile | null> {
  const path = accountPath(deps.home, deps.origin);
  if (path !== null && await exists(path)) {
    const own = await readAccountFile(path);
    return own !== null && own.origin === deps.origin ? own : null;
  }
  const legacy = await readAccountFile(legacyAccountPath(deps.home));
  return legacy !== null && legacy.origin === deps.origin ? legacy : null;
}

/** Whether the legacy slot is THIS stack's: the one thing that can say so is the origin its own file records. */
async function legacySlotIsMine(deps: AccountDeps): Promise<boolean> {
  const file = await readAccountFile(legacyAccountPath(deps.home));
  return file !== null && file.origin === deps.origin;
}

/**
 * **THE ONE-WAY DOOR OUT OF THE LEGACY SLOT, AND IT IS ON THE WRITE PATHS ONLY.** Once a sign-in for this
 * stack has landed, or this stack has signed out, the old single file has nothing left to say: it goes, and so
 * does the lease in the relay section of the config - a renewal wrote that one from THIS file's session, so it
 * is this stack's too, and this stack's lease now lives beside its credential.
 *
 * A READ NEVER DOES THIS. Reading is what a dev run does to a prod machine, and a prod credential that a dev
 * run deleted would be the very failure per-stack storage exists to prevent.
 */
async function retireLegacySlot(deps: AccountDeps): Promise<void> {
  if (!await legacySlotIsMine(deps)) return;
  const legacy = legacyAccountPath(deps.home);
  if (legacy !== null) await Deno.remove(legacy).catch(() => {});
  // THE RELAY SECTION IS NOT TOUCHED HERE (2026-10-18): it belongs to a WORKDIR, and the machine file is not
  // read for it by anything. What this call retires is the legacy ACCOUNT slot, above.
}

/**
 * KEEP THIS STACK'S CREDENTIAL, 0600, IN ITS OWN FILE. The active stack and the file's own origin must be the
 * same one: a sign-in started for one account may not land in another's file, and that mismatch is the only
 * way a caller can get this wrong, so it is refused rather than quietly written elsewhere.
 */
export async function writeAccount(file: AccountFile, deps: AccountDeps): Promise<void> {
  const origin = file.origin.replace(/\/+$/, "");
  if (origin !== deps.origin) {
    throw new Error(
      "a credential for " + origin + " is not this stack's (" + deps.origin +
        "): a credential is kept in the file named for the origin it belongs to",
    );
  }
  const path = accountPath(deps.home, origin);
  if (path === null) {
    throw new Error("no HOME is set, so there is nowhere to keep the account session");
  }
  await Deno.mkdir(accountsDir(deps.home as string), { recursive: true });
  await Deno.writeTextFile(path, JSON.stringify({ ...file, origin }, null, 2) + "\n", {
    mode: 0o600,
  });
  await retireLegacySlot(deps);
}

/** One file of a lease, or null for absent, unreadable, garbled, or ANOTHER stack's. */
async function readLeaseFile(path: string | null, origin: string): Promise<string | null> {
  if (path === null) return null;
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch {
    return null;
  }
  try {
    const o = JSON.parse(text) as { origin?: unknown; lease?: unknown };
    if (typeof o.origin !== "string" || typeof o.lease !== "string") return null;
    return o.origin.replace(/\/+$/, "") === origin ? o.lease : null;
  } catch {
    return null;
  }
}

/** THIS STACK'S LEASE GOES ON FILE, 0600, BESIDE ITS CREDENTIAL. */
export async function writeLease(lease: string, deps: AccountDeps): Promise<void> {
  const path = leasePath(deps);
  if (path === null) throw new Error("a lease belongs to a workdir, and this caller named none");
  await Deno.mkdir(dirOf(path), { recursive: true });
  await Deno.writeTextFile(
    path,
    JSON.stringify({ origin: deps.origin, lease }, null, 2) + "\n",
    { mode: 0o600 },
  );
}

/**
 * THE LEASE THIS MACHINE DIALS ON, FOR THE ACTIVE STACK. Two places, in this order:
 *
 * 1. `~/.loom/accounts/<stack>.lease.json` - this stack's own file, and what a renewal writes.
 * 2. THE LEGACY SLOT, `config.relay.lease`, honored ONLY while it can be this stack's:
 *    - a legacy `~/.loom/account.json` that names this origin, which is the state a machine is in between the
 *      upgrade and its next sign-in (the pair migrated together, and this half is read-only), or
 *    - a machine with NO credential for ANY OTHER origin, where a person issued a lease by hand
 *      (`relay/lease_issue.ts`) and pasted it into the config. That machine has one lease and no second stack
 *      to share it with.
 *
 * A machine holding a credential for ANOTHER origin gets null here, which is the case this storage exists for:
 * a dev loomd on a machine whose prod session sits in the legacy slot must not dial on prod's lease.
 *
 * IT IS NEVER WRITTEN FROM HERE. A renewal writes the stack's own file, so the legacy slot is read-only - and
 * that is why a dev renewal leaves a prod lease byte-identical.
 */
export async function readLease(deps: AccountDeps): Promise<string | null> {
  // ONE FILE, AND IT IS THE WORKDIR'S. The machine-level carriers this used to fall back to (the stack's file
  // under `~/.loom/accounts`, the legacy `relay.lease` slot) are not read, not moved and not mentioned.
  return await readLeaseFile(leasePath(deps), deps.origin);
}

/**
 * UNBIND THIS MACHINE. THIS STACK'S CREDENTIAL GOES, AND THIS STACK'S LEASE WITH IT - and nothing else: a
 * sign-out on the dev stack must leave a prod credential and a prod lease exactly as it found them. ABSENT IS A
 * STATE, so a second sign-out, or a file somebody already deleted, is not a failure.
 *
 * The legacy slot is `retireLegacySlot`'s business, and it goes only when it names THIS origin: a lease left in
 * the config for another stack is that stack's, and not this call's to delete.
 */
export async function forgetAccount(deps: AccountDeps): Promise<void> {
  const path = accountPath(deps.home, deps.origin);
  if (path !== null) {
    await Deno.remove(path).catch(() => {
      // No file is the state this call exists to reach.
    });
  }
  const lease = leasePath(deps);
  if (lease !== null) {
    // AND ONLY WHEN IT IS THIS STACK'S (2026-10-18). A workdir has ONE lease slot now, so a sign-out that
    // deleted the file blind would take the OTHER stack's lease with it - the thing per-stack storage
    // existed to prevent. The origin inside the file is the guard, exactly as it is on the read path.
    const held = await readLeaseFile(lease, deps.origin);
    if (held !== null) {
      await Deno.remove(lease).catch(() => {
        // And the same for the lease.
      });
    }
  }
  await retireLegacySlot(deps);
}

/**
 * **WHICH ACCOUNT THIS MACHINE DIALS AS**, for the one caller that has to put a name to a binding: the panel
 * (`loomd/routes.ts` `accountView`). Every lease carries the account it was issued to (`relay/lease.ts`,
 * signed by the service over `device.user_id`), so a machine that has renewed at least once can say who it
 * belongs to WITHOUT asking anybody - which is what makes this readable while the relay is off, unrouted, or
 * the machine is not entitled.
 *
 * IT IS READ WITHOUT A SIGNATURE CHECK, the same bargain `usableLease` makes a few functions below: the
 * signature is the RELAY's business, and what a client decides offline is that the statement is about this
 * device. loomd holds no lease public key (the relay does), so a forged lease could put a wrong NAME on the
 * panel and nothing else - which is why what comes back is filtered to an account's alphabet before it is
 * rendered (`account_line.ts` `asAccount`).
 *
 * AN EXPIRED LEASE STILL NAMES AN ACCOUNT, so this deliberately does NOT ask whether the lease is any good:
 * the binding outlives the entitlement, and the line itself says which of the two is off ("remote access is
 * on|off"). Null is one answer for every way of having no name: no lease, junk, a payload without an account.
 */
export async function accountOnLease(deps: AccountDeps): Promise<string | null> {
  return parseLease(await readLease(deps))?.fields.account ?? null;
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
}): Promise<DeviceLogin> {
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

/**
 * WHAT A FINISHED DEVICE FLOW HANDS BACK: the sealed session, the id the machine claimed, and **THE ACCOUNT
 * THE SERVICE SAYS THE SESSION IS FOR**. The account is in the answer already (`POST /device/token` carries
 * it beside the token), and it is carried out of these two functions rather than dropped because the moment a
 * machine learns who it belongs to is the moment it is bound - and there is nowhere else it can learn it from
 * without asking again: the credential is offline, and `GET /apis/devices` wants a browser's session, which a
 * machine does not have. `account` is absent only if a service does not say.
 */
export interface DeviceLogin {
  readonly session: string;
  readonly deviceId: string;
  readonly account?: string | undefined;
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
}): Promise<DeviceLogin> {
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
      account?: string;
      error?: string;
      message?: string;
    };
    if (poll.ok && typeof body.device_token === "string") {
      return {
        session: body.device_token,
        deviceId: body.device_id ?? opts.deviceId,
        ...(typeof body.account === "string" && body.account !== ""
          ? { account: body.account }
          : {}),
      };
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
 * **TELL THE ACCOUNT THIS MACHINE IS LEAVING** - `POST /apis/devices/<id>/revoke`, the one revocation switch the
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
      opts.account.origin + "/apis/devices/" + opts.account.deviceId + "/revoke",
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
 * RENEW AND PUT IT WHERE THIS STACK READS IT. The lease is this machine's FOR ONE STACK, and it goes to
 * `~/.loom/accounts/<stack>.lease.json` - `deps.origin`, the environment's answer - so a renewal aimed at the
 * dev account writes the dev file and cannot touch the prod one.
 *
 * NOTHING HERE WRITES `~/.loom/config.json`. A renewal is not a config edit, and on a stack that did not ask
 * for it a renewal that edited the config would be the sharing this storage exists to prevent: the relay
 * section is read for its url and deviceKey and left exactly as it is.
 */
export async function renewLeaseOnFile(deps: AccountDeps): Promise<string> {
  const account = await readAccount(deps);
  if (account === null) return "no account on this machine";
  if (relayConfigOf({ scope: deps.scope ?? Deno.cwd() }) === null) {
    return "no relay section on this workdir";
  }
  const fresh = usableLease(await readLease(deps), account.deviceId, deps.now ?? Date.now());
  if (fresh !== null) return "the lease on file is still usable";
  const got = await renewLease({ account, fetch: deps.fetch });
  if ("reason" in got) return got.reason;
  await writeLease(got.lease, deps);
  return "renewed";
}

/**
 * THE COMMAND A PERSON RUNS, because a machine has to log in ONCE before any of the above does anything:
 *
 *     ACCOUNT_ORIGIN=https://loombot.ai deno run -A loomd/account.ts login
 *     deno run -A loomd/account.ts renew      # one renewal, for a cron or for seeing why not
 *
 * THERE IS NO --origin FLAG ANY MORE (2026-10-15). WHICH STACK THIS MACHINE IS ON IS THE ENVIRONMENT:
 * `ACCOUNT_ORIGIN`, the same variable loomd reads, default https://loombot.ai. A flag here was a SECOND answer
 * to a question that must have exactly one - a machine signed into dev by flag and then started as prod would
 * hold a dev credential on a prod server, which is what reading the origin from one place prevents.
 *
 * The six digits are printed only on a terminal (`pairBanner`'s rule, for the same reason: a code that reaches
 * a log is a code somebody else can use). The device key comes from the relay section of the config, because
 * that is where this machine already keeps it, and the id it claims is derived from it here.
 */
if (import.meta.main) {
  const [, sub, ...rest] = Deno.args;
  const flag = (name: string): string | undefined => {
    const i = rest.indexOf("--" + name);
    return i < 0 ? undefined : rest[i + 1];
  };
  const home = Deno.env.get("HOME") ?? undefined;
  // THE ONE READING, for every verb below: `login` writes this stack's credential and `renew` renews this
  // stack's lease, and neither takes an origin from anywhere else.
  const origin = accountOrigin();
  const usage = "usage: login [--name <how you will know this machine>] | renew" +
    "\n  which account this machine talks to is ACCOUNT_ORIGIN (default " + DEFAULT_ACCOUNT_ORIGIN +
    ")";
  if (sub === "login") {
    if (!Deno.stdout.isTerminal()) {
      throw new Error(
        "the six digits are shown on a terminal and nowhere else: run this where you can read it",
      );
    }
    // WHICH WORKDIR IS THIS: where the command was run, which is what `loomd/main.ts` makes the scope too.
    const scope = Deno.cwd();
    const section = relayConfigOf({ scope });
    if (section === null) {
      throw new Error(
        "no relay section in " + relayPathOf(scope) + ", so there is no device key to log in with",
      );
    }
    const name = flag("name") ?? Deno.hostname();
    const got = await deviceFlow({
      origin,
      name,
      deviceKey: section.deviceKey,
      show: (line) => console.log(line),
    });
    await writeAccount({
      origin,
      deviceId: got.deviceId,
      account: got.account,
      session: got.session,
    }, { home, origin });
    console.log("  this machine is now known as " + got.deviceId + " to " + origin);
    // THE WORKDIR'S LEASE, because the lease carries the device id it was issued to and this command ran in
    // one workdir: without the scope here the renewal has nowhere to write it (found by running it, 2026-10-18).
    console.log("  " + (await renewLeaseOnFile({ scope, home, origin })));
  } else if (sub === "renew") {
    console.log(await renewLeaseOnFile({ scope: Deno.cwd(), home, origin }));
  } else {
    throw new Error(usage);
  }
}
