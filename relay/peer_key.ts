// WHERE A PHONE'S TUNNEL KEY LIVES, and it is the SAME PLACE loomd's pairing page keeps its own.
//
// THERE IS ONE STORE AND THIS IS IT. `loomd/device_session_js.ts` opens IndexedDB "loomd" version 1, makes
// one object store called "device", and keeps the pairing key under the record name "self". A second
// database, a second store or a second naming scheme for the key this page needs would be the drift that
// module is written against - so a phone has ONE place its secrets live, reachable by one `open()`, and the
// tunnel's record is a second ROW in the same store ("relay") rather than a place of its own.
//
// WHY THE KEY IS NOT IN A URL, EVER. The device id may be - `relay/worker/routing.ts` says out loud that it
// is a routing key and not a secret. The KEY is not: a value in a URL is in the address bar, in the history,
// in the Referer of every link on the page and in any log in front of us, so the only way in is a form the
// person pastes into and the only way to keep it is this record.
//
// WHAT A PHONE DOES WHEN THE KEY IS GONE - a fresh browser, a wiped site, a private tab - is the caller's
// business and it is NOT a crash: `readPairing` answers null for every one of "no database", "no store",
// "no record" and "a record this version cannot read", and the page draws a form instead.
//
// THE KEY IS base64url OF EXACTLY 32 BYTES, which is the width `loom/providers/config.ts` writes into
// `~/.loom/config.json` as `relay.deviceKey` and the width the protocol pins. The two readers validate the
// same way, and this one REFUSES rather than half-accepting: a key of the wrong length would dial, hand over
// a hello no phone could pin correctly, and look connected while useless.

/**
 * THE SLICE OF IndexedDB THIS FILE USES, DECLARED RATHER THAN ASSUMED.
 *
 * Deno's type library for this project has no DOM in it, so `IDBFactory` is not a name here - and that is
 * the useful version of this problem rather than an obstacle: five methods and three event properties is the
 * WHOLE of what the store needs, a fake that satisfies it is fifteen lines, and a page that started using a
 * sixth would stop compiling instead of quietly depending on a browser it was never tested in.
 */
export interface KeyRequest {
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  result?: unknown;
  error?: unknown;
}

export interface KeyObjectStore {
  get(key: string): KeyRequest;
  put(value: unknown, key: string): KeyRequest;
  delete(key: string): KeyRequest;
}

export interface KeyDatabase {
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(name: string): unknown;
  transaction(
    name: string,
    mode: "readonly" | "readwrite",
  ): { objectStore(name: string): KeyObjectStore };
  close(): void;
}

export interface KeyOpenRequest extends KeyRequest {
  onupgradeneeded: (() => void) | null;
  result: KeyDatabase;
}

export interface KeyStoreFactory {
  open(name: string, version?: number): KeyOpenRequest;
}

/** The database, store and record `loomd/device_session_js.ts` uses. One copy of these three strings each. */
export const KEY_DB = "loomd";
export const KEY_STORE = "device";
export const RELAY_RECORD = "relay";

/** What this page needs to reach one device, and nothing else. */
import { parseLease } from "./lease.ts";

export interface RelayPairing {
  /** The relay endpoint for THIS device: ws:// or wss://, and always the peer path. */
  readonly url: string;
  /** base64url of this machine's device key, as `~/.loom/config.json` holds it. */
  readonly deviceKey: string;
  /**
   * THE DEVICE'S LEASE, when the machine has one to hand over. It is the DEVICE's, and a phone offers the
   * same statement its machine does - a decision: the lease names a device and an expiry, the phone already
   * holds the device key, and a phone without its device can relay nothing. Refreshed by pairing again, or
   * over the tunnel while one is up; `usableLease` decides whether it may be offered at all.
   */
  readonly lease?: string;
}

/** Everything a record or a paste can be wrong about, as a sentence for the person holding the phone. */
export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PairingError";
  }
}

const RELAY_KEY = /^[A-Za-z0-9_-]{43}$/;

/** Is this a WebSocket endpoint? The same rule `loom/providers/config.ts` applies to the machine's own file. */
function isRelayUrl(value: string): boolean {
  if (!/^wss?:\/\//.test(value)) return false;
  try {
    const url = new URL(value);
    return url.host !== "" && (url.protocol === "ws:" || url.protocol === "wss:");
  } catch {
    return false;
  }
}

/**
 * THE ONE LINE A PERSON PASTES, read strictly. It is the shape of the `relay` section of
 * `~/.loom/config.json` - `{"url":"wss://...","deviceKey":"..."}` - because that is the fact the phone needs
 * and the laptop already has it written down; anything else (a bare key, a key in a URL, an extra field) is
 * refused by name rather than guessed at.
 */
export function parsePairing(text: string): RelayPairing {
  const trimmed = text.trim();
  if (trimmed === "") {
    throw new PairingError("paste the relay line from your laptop's config first.");
  }
  if (trimmed.includes("://") && !trimmed.startsWith("{")) {
    throw new PairingError(
      "that looks like a URL, and a URL is where a key must never go: paste the whole line, braces and all.",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    throw new PairingError("that is not the line from the config file. It is JSON, in braces.");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new PairingError("that is not the line from the config file. It is a JSON object.");
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.url !== "string" || !isRelayUrl(o.url)) {
    throw new PairingError("the url must start with ws:// or wss:// and name a host.");
  }
  if (typeof o.deviceKey !== "string" || !RELAY_KEY.test(o.deviceKey)) {
    throw new PairingError("the deviceKey must be 43 characters of base64url, which is 32 bytes.");
  }
  // THE LEASE RIDES IN THE SAME LINE, and it is checked here only for SHAPE: whether it names this device
  // and has not run out is `usableLease`'s call, made where the id is known, so a stale lease can sit in a
  // pairing harmlessly and simply not be offered.
  const lease = o.lease === undefined ? undefined : String(o.lease);
  if (lease !== undefined && parseLease(lease) === null) {
    throw new PairingError("the lease in that line is not a lease this phone can read.");
  }
  return { url: o.url, deviceKey: o.deviceKey, ...(lease === undefined ? {} : { lease }) };
}

/**
 * THE LINE ITSELF, in the shape `~/.loom/config.json` holds it - what a person copies off their laptop, what
 * the form accepts, and what a check can print for somebody who wants to point a phone at it. Written here
 * rather than spelled out at each of those three places, because a second spelling of it is a second thing to
 * get wrong and the parse rules above are strict.
 */
export function relayKeyLine(pairing: RelayPairing): string {
  // The lease is written only when there is one: a machine with no subscription produces exactly the line
  // it always did, and the difference between "no lease" and "an empty lease" never reaches a phone.
  return JSON.stringify({
    url: pairing.url,
    deviceKey: pairing.deviceKey,
    ...(pairing.lease === undefined ? {} : { lease: pairing.lease }),
  });
}

/** base64url to bytes, with no padding, which is the encoding `~/.loom/config.json` uses. */
export function decodeKey(value: string): Uint8Array {
  if (!RELAY_KEY.test(value)) throw new PairingError("that is not a 32-byte base64url key.");
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The store `loomd/device_session_js.ts` opens: same database, same version, same object store. */
function openStore(indexedDB: KeyStoreFactory): Promise<KeyDatabase> {
  return new Promise((ok, no) => {
    const opening = indexedDB.open(KEY_DB, 1);
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains(KEY_STORE)) {
        opening.result.createObjectStore(KEY_STORE);
      }
    };
    opening.onsuccess = () => ok(opening.result);
    opening.onerror = () => no(opening.error);
  });
}

/**
 * THE PAIRING THIS PHONE HOLDS, or null - and null is the answer to every question that is not a valid
 * record: a browser with no IndexedDB at all (a private window that refuses it), a store the pairing page
 * made for itself, a record from a version of this file that wrote something else. A missing key is a
 * screen, not an exception.
 */
export async function readPairing(
  indexedDB: KeyStoreFactory | undefined,
): Promise<RelayPairing | null> {
  if (indexedDB === undefined) return null;
  let db: KeyDatabase;
  try {
    db = await openStore(indexedDB);
  } catch {
    return null;
  }
  try {
    const held = await new Promise<unknown>((ok, no) => {
      const got = db.transaction(KEY_STORE, "readonly").objectStore(KEY_STORE).get(RELAY_RECORD);
      got.onsuccess = () => ok(got.result ?? null);
      got.onerror = () => no(got.error);
    });
    if (held === null || typeof held !== "object") return null;
    const o = held as Record<string, unknown>;
    if (typeof o.url !== "string" || typeof o.deviceKey !== "string") return null;
    // Re-validated on the way OUT as well as in: a record is attacker-reachable in exactly the way a paste
    // is not (another page on this origin, a synced profile), and it is the one that ends up pinning a key.
    return parsePairing(JSON.stringify({ url: o.url, deviceKey: o.deviceKey }));
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Keep it, in the same store the pairing key lives in. Throws only if the browser will not write. */
export async function savePairing(
  indexedDB: KeyStoreFactory,
  pairing: RelayPairing,
): Promise<void> {
  const db = await openStore(indexedDB);
  try {
    await new Promise<void>((ok, no) => {
      const put = db.transaction(KEY_STORE, "readwrite").objectStore(KEY_STORE)
        .put({ url: pairing.url, deviceKey: pairing.deviceKey }, RELAY_RECORD);
      put.onsuccess = () => ok();
      put.onerror = () => no(put.error);
    });
  } finally {
    db.close();
  }
}

/** Forget it: the phone is being handed to somebody else, or the key is being replaced. */
export async function forgetPairing(indexedDB: KeyStoreFactory): Promise<void> {
  const db = await openStore(indexedDB);
  try {
    await new Promise<void>((ok, no) => {
      const del = db.transaction(KEY_STORE, "readwrite").objectStore(KEY_STORE).delete(
        RELAY_RECORD,
      );
      del.onsuccess = () => ok();
      del.onerror = () => no(del.error);
    });
  } finally {
    db.close();
  }
}
