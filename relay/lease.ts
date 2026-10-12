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
 * A lease as it arrived, or null. JUNK IS NULL AND NOT AN EXCEPTION: the relay feeds this whatever a stranger
 * put in a subprotocol list, the same convention `admission.ts` follows for a token.
 */
export function parseLease(wire: string | null | undefined):
  | { payload: Uint8Array<ArrayBuffer>; signature: Uint8Array<ArrayBuffer>; fields: Lease }
  | null {
  if (typeof wire !== "string" || !wire.startsWith(LEASE_PREFIX)) return null;
  const parts = wire.slice(LEASE_PREFIX.length).split(".");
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
  if (typeof o.account !== "string" || o.account.length === 0) return null;
  if (typeof o.deviceId !== "string" || !/^[0-9a-f]{32}$/.test(o.deviceId)) return null;
  if (typeof o.exp !== "number" || !Number.isFinite(o.exp) || !Number.isInteger(o.exp)) return null;
  return { payload, signature, fields: { account: o.account, deviceId: o.deviceId, exp: o.exp } };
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
 * THE ENTIRE ENTITLEMENT CHECK, offline: the signature holds, the lease names THIS device, and it has not expired.
 * Null means "no lease", and that covers a missing key, junk, a forgery, another device lease and an old one -
 * one answer for every refusal, so a refusal is not a question anyone can probe.
 *
 * NO CONFIGURED KEY MEANS NO LEASES, deliberately: a deployment that forgot to set one refuses everybody rather
 * than admitting everybody, and the rig proves it.
 */
export async function verifyLease(
  publicKeyB64: string | undefined,
  wire: string | null | undefined,
  deviceId: string,
  now: number,
): Promise<Lease | null> {
  if (!publicKeyB64) return null;
  const parsed = parseLease(wire);
  if (!parsed) return null;
  const key = await verifyKey(publicKeyB64);
  if (!key) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("Ed25519", key, parsed.signature, parsed.payload);
  } catch {
    return null;
  }
  if (!ok) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return parsed.fields;
}

/**
 * WHICH LEASE MAY BE OFFERED, decided the same way on both clients - the machine and the phone - because
 * they are the same kind of holder and a second spelling of this rule is a second thing to get wrong.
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
  if (!lease) return null;
  const parsed = parseLease(lease);
  if (!parsed) return null;
  if (parsed.fields.deviceId !== deviceId) return null;
  if (!(parsed.fields.exp > now)) return null;
  return lease;
}

/** The lease offered in a handshake, or null. Mirrors `admission.ts` tokenOffered: scan the list, no parsing. */
export function leaseOffered(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null;
  for (const part of header.split(",")) {
    const value = part.trim();
    if (value.startsWith(LEASE_PREFIX)) return value;
  }
  return null;
}
