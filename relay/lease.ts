// RELAY ENTITLEMENT: A LEASE IS A SIGNED STATEMENT THAT ONE ACCOUNT MAY RELAY FROM ONE DEVICE UNTIL AN INSTANT.
//
// WHY A SIGNATURE AND NOT A LOOKUP. Admission (`admission.ts`) proves a caller holds the device key, and it does
// it with HKDF - key DERIVATION, not a signature: the same secret in gives the same token out, so anyone who can
// check a token can also make one. That is exactly why the relay holds no secret today. Entitlement needs the
// opposite property: the relay must be able to check something it CANNOT create, so that a relay that is fully
// compromised still cannot mint access, and so that no account data has to reach it. That is a signature, and
// Ed25519 is the one measured available in workerd at this Worker compatibility date with a 32-byte public key
// (library: `proving-a-webcrypto-primitive-in-workerd`).
//
//   wire    = loom-lease.v1.<base64url(payload bytes)>.<base64url(64-byte signature)>
//   payload = {"v":"v1","account":"...","deviceId":"<32 hex>","exp":<ms since epoch>}
//
// THE PHONE'S LEASE IS THESE SAME BYTES UNDER ANOTHER PREFIX (`loom-client.`): one statement, two
// entitlements. It carried a fourth field, `clientId`, until 2026-10-17 - `ClientLease` below records what
// that field was, why nothing read it, and the one-release transition that takes it away.
//
// THE DELIVERED BYTES ARE THE SIGNED BYTES. The signature is over the payload EXACTLY as it travels, so there is
// no canonicalisation rule to get wrong and no second way to write the same statement. `leasePayload` below is
// the writer both sides share; ITS FIELD ORDER IS PART OF THE FORMAT (the pinned vector in `tests/relay_lease_test.ts`
// pins it), so reordering those fields changes every signature ever issued.
//
// WHERE IT TRAVELS: as a second WebSocket subprotocol, `loom-lease.<wire>`, for the reason admission.ts gives - a
// browser cannot set a header, and a query string would put it in every log that records a URL - and `loom-lease.`
// is a valid subprotocol value (RFC 6455 tokens allow letters, digits and `-._~`, which is all base64url uses).
//
// WHAT THE RELAY LEARNS: the account, the device and the expiry, on every connection - and NOTHING ELSE, because
// there is nothing else in it. It must never be logged: `deviceId` and `account` identify a person, and the rig
// asserts that no log line carries an identifier.
//
// WEBCRYPTO AND NOTHING ELSE, which is why every function here is async: this file is bundled into the Worker by
// wrangler from a directory with no node_modules, so an npm or jsr import would not resolve there.

/** The subprotocol value prefix, and the only place the wire format spells its own name. */
export const LEASE_PREFIX = "loom-lease.";
/** The version both on the wire and inside the signed payload; they must agree. */
export const LEASE_VERSION = "v1";

/**
 * THE PHONE'S PREFIX, and the only thing on the wire that tells the two kinds of holder apart. `loom-lease.`
 * names a MACHINE; `loom-client.` names ONE PHONE. The account signs both with the same key, the relay decides
 * which one a path asks for (`loom-hq/apps/loom-relay/index.ts`), and nothing else about the two formats differs.
 */
export const CLIENT_PREFIX = "loom-client.";

/**
 * What a lease says. `exp` is WALL-CLOCK MILLISECONDS, the unit every stamp in this repository uses (`Date.now`).
 *
 * `account` is carried but the relay does not act on it: it exists so the statement itself names who it was issued
 * to, which is what a later account-side service (device inventory, per-account caps) will read the same lease for.
 */
export interface Lease {
  account: string;
  deviceId: string;
  exp: number;
}
/**
 * WHAT A PHONE'S LEASE SAYS: THE SAME THREE FACTS AS A MACHINE'S, AND NOW NOTHING ELSE.
 *
 * `clientId` WAS THE FOURTH FIELD, AND IT IS GONE (2026-10-17). It was the ACCOUNT'S own name for one phone
 * - minted when that phone was paired, shown in the account's device list, named by its kick route - and the
 * account still keeps it there. What it never had was a READER THAT DECIDED ANYTHING: the relay checks the
 * signature, the device and the expiry, and no line of the edge ever looked at the id, so the signed copy was
 * a second home for a name with no second use. The owner's ruling: the default is to delete, because a field
 * nobody reads is complexity with a cost and no benefit.
 *
 * THE TRANSITION IS ONE RELEASE WIDE, AND IT IS A REFUSAL RATHER THAN A TOLERANCE. `parseClientLease` below
 * refuses a payload that still carries `clientId`, so an account that has not been updated is a phone that
 * cannot dial rather than a field kept forever. A lease is MINUTES long (the account's `CLIENT_LEASE_MS`), so
 * what the window costs is ONE LEASE: the account's writer ships in the same release and no phone outlives it.
 */
export type ClientLease = Lease;

/** THE WRITER BOTH SIDES SHARE. Field order is the format - see the banner. */
export function leasePayload(lease: Lease): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(JSON.stringify({
    v: LEASE_VERSION,
    account: lease.account,
    deviceId: lease.deviceId,
    exp: lease.exp,
  }));
}

/** Strict: a character outside base64url, or a length no encoder produces, is not a lease. */
function unb64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (s.length === 0 || s.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const pad = s.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (s.length % 4)) % 4);
  try {
    const raw = atob(pad);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * A WIRE STRING TAKEN APART: the payload bytes AS THEY ARRIVED (which is what the signature covers, so there is
 * no canonicalisation rule to get wrong), the signature, and the payload's own JSON. Null for anything that is
 * not exactly one of these - a character outside base64url, a length no encoder produces, a version that does
 * not match, junk in the payload.
 *
 * ONE SPLITTER FOR BOTH KINDS, and that is the point of the refactor: the machine's wire and the phone's differ
 * in their PREFIX and in which fields the payload must carry, and in nothing else. `parseLease` and
 * `parseClientLease` below are the two answers that differ, over this one reader.
 */
function splitWire(
  wire: string | null | undefined,
  prefix: string,
): {
  payload: Uint8Array<ArrayBuffer>;
  signature: Uint8Array<ArrayBuffer>;
  fields: Record<string, unknown>;
} | null {
  if (typeof wire !== "string" || !wire.startsWith(prefix)) return null;
  const parts = wire.slice(prefix.length).split(".");
  if (parts.length !== 3) return null;
  const [version, payloadB64, sigB64] = parts;
  if (version !== LEASE_VERSION) return null;
  const payload = unb64url(payloadB64);
  const signature = unb64url(sigB64);
  if (!payload || !signature || signature.length !== 64) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(payload));
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== LEASE_VERSION) return null;
  return { payload, signature, fields: o };
}

/** The three fields BOTH kinds of lease carry, or null when one is missing or the wrong shape. */
function commonFields(
  o: Record<string, unknown>,
): { account: string; deviceId: string; exp: number } | null {
  if (typeof o.account !== "string" || o.account.length === 0) return null;
  if (typeof o.deviceId !== "string" || !/^[0-9a-f]{32}$/.test(o.deviceId)) return null;
  if (typeof o.exp !== "number" || !Number.isFinite(o.exp) || !Number.isInteger(o.exp)) return null;
  return { account: o.account, deviceId: o.deviceId, exp: o.exp };
}

/**
 * A MACHINE LEASE as it arrived, or null. JUNK IS NULL AND NOT AN EXCEPTION: the relay feeds this whatever a
 * stranger put in a subprotocol list, the same convention `admission.ts` follows for a token.
 */
export function parseLease(wire: string | null | undefined):
  | { payload: Uint8Array<ArrayBuffer>; signature: Uint8Array<ArrayBuffer>; fields: Lease }
  | null {
  const split = splitWire(wire, LEASE_PREFIX);
  if (!split) return null;
  const fields = commonFields(split.fields);
  if (!fields) return null;
  return { payload: split.payload, signature: split.signature, fields };
}

/**
 * A PHONE'S LEASE as it arrived, or null. THE PREFIX IS THE ONLY DIFFERENCE from a machine's lease now, and
 * the second way to be null is the TRANSITION: a payload that still carries `clientId` is refused HERE, at the
 * reader, for one release (`ClientLease` above says what the field was and how long the window is). The
 * refusal lives at the reader rather than being left to the issuer because the issuer is the ACCOUNT, in
 * another repository: this is the only half of the transition the relay itself can hold.
 */
export function parseClientLease(wire: string | null | undefined):
  | { payload: Uint8Array<ArrayBuffer>; signature: Uint8Array<ArrayBuffer>; fields: ClientLease }
  | null {
  const split = splitWire(wire, CLIENT_PREFIX);
  if (!split) return null;
  const fields = commonFields(split.fields);
  if (!fields) return null;
  if (split.fields.clientId !== undefined) return null;
  return { payload: split.payload, signature: split.signature, fields };
}
/** One imported key per distinct value, so a connection does not pay an import every time. */
const keys = new Map<string, Promise<CryptoKey | null>>();

function verifyKey(publicKeyB64: string): Promise<CryptoKey | null> {
  let k = keys.get(publicKeyB64);
  if (!k) {
    k = (async () => {
      const raw = unb64url(publicKeyB64);
      if (!raw || raw.length !== 32) return null;
      try {
        return await crypto.subtle.importKey("raw", raw, "Ed25519", false, ["verify"]);
      } catch {
        return null;
      }
    })();
    keys.set(publicKeyB64, k);
  }
  return k;
}

/**
 * THE SIGNATURE HALF, and it is shared: import the key once, check these exact bytes, and answer one way for
 * every way it can fail (no key configured, a key that is not 32 bytes, a signature that does not hold).
 *
 * NO CONFIGURED KEY MEANS NO LEASES, deliberately: a deployment that forgot to set one refuses everybody
 * rather than admitting everybody, and the rig proves it.
 */
async function signatureHolds(
  publicKeyB64: string | undefined,
  payload: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (!publicKeyB64) return false;
  const key = await verifyKey(publicKeyB64);
  if (!key) return false;
  try {
    return await crypto.subtle.verify("Ed25519", key, signature, payload);
  } catch {
    return false;
  }
}

/**
 * THE ENTIRE ENTITLEMENT CHECK FOR A MACHINE, offline: the signature holds, the lease names THIS device, and
 * it has not expired. Null means "no lease", and that covers a missing key, junk, a forgery, another device's
 * lease and an old one - one answer for every refusal, so a refusal is not a question anyone can probe.
 */
export async function verifyLease(
  publicKeyB64: string | undefined,
  wire: string | null | undefined,
  deviceId: string,
  now: number,
): Promise<Lease | null> {
  const parsed = parseLease(wire);
  if (!parsed) return null;
  if (!await signatureHolds(publicKeyB64, parsed.payload, parsed.signature)) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return parsed.fields;
}

/**
 * THE SAME CHECK FOR A PHONE, and the SAME KEY: the account signs both kinds with one private key, the relay
 * verifies both with one public key, and a client lease is no easier to forge than a machine's - only easier
 * to STOP, because the account remembers the `clientId` and simply stops renewing it.
 *
 * `deviceId` is the id IN THE PATH, so a phone's lease is useless on another device: it names one.
 */
export async function verifyClientLease(
  publicKeyB64: string | undefined,
  wire: string | null | undefined,
  deviceId: string,
  now: number,
): Promise<ClientLease | null> {
  const parsed = parseClientLease(wire);
  if (!parsed) return null;
  if (!await signatureHolds(publicKeyB64, parsed.payload, parsed.signature)) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return parsed.fields;
}
/**
 * WHICH LEASE MAY BE OFFERED, decided the same way on every holder - the machine and the phone are the same
 * kind of holder and a second spelling of this rule is a second thing to get wrong.
 *
 * Null covers every way of having none: nothing at all, junk, a statement for another device, one that has
 * run out. The relay answers all of them the same way, and a person needs one sentence rather than five.
 *
 * No public key is needed to decide this: the signature is the RELAY's business, and what a client can and
 * should check offline is that the statement is about this device and has not expired.
 */
export function usableLease(
  lease: string | null | undefined,
  deviceId: string,
  now: number,
): string | null {
  const parsed = parseLease(lease);
  if (!parsed) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return lease as string;
}

/**
 * THE SAME RULE FOR A PHONE'S OWN LEASE, and the phone does not get to offer one for another device either.
 * This is the offline half of a phone's renewal: a lease that has run out is not offered, so the page asks the
 * account for the next one instead of dialling with a statement the relay will refuse.
 */
export function usableClientLease(
  lease: string | null | undefined,
  deviceId: string,
  now: number,
): string | null {
  const parsed = parseClientLease(lease);
  if (!parsed) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return lease as string;
}

/**
 * The first subprotocol value under one prefix, or null. Mirrors `admission.ts` tokenOffered: scan the list
 * and pick the one that is this KIND - no parsing, and no decision about whether it is any good. A handshake
 * may offer a machine lease and a phone lease at once (a holder that has both), and each path reads only its
 * own prefix, which is why this takes the prefix rather than knowing about two.
 */
function offeredValue(header: string | null | undefined, prefix: string): string | null {
  if (typeof header !== "string") return null;
  for (const part of header.split(",")) {
    const value = part.trim();
    if (value.startsWith(prefix)) return value;
  }
  return null;
}

/** The MACHINE lease a handshake offered, or null. What `/server/<id>/device` is read for. */
export function leaseOffered(header: string | null | undefined): string | null {
  return offeredValue(header, LEASE_PREFIX);
}

/**
 * THE CLIENT LEASE a handshake offered, or null. What EVERY OTHER PATH is read for: a phone proves itself with
 * its own lease and never with the device key, which is the whole point of the second prefix.
 */
export function clientLeaseOffered(header: string | null | undefined): string | null {
  return offeredValue(header, CLIENT_PREFIX);
}
