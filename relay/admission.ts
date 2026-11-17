// ADMISSION: WHO MAY KNOCK ON A DEVICE'S DOOR, decided by the id in the URL and NOTHING stored anywhere.
//
// The relay used to ask nothing of a connection but a path: whoever dialled `/d/<id>/device` with the
// subprotocol became THE device and closed the real one, and whoever dialled `/d/<id>/panel` took one of the
// eight browser slots. The id is not a secret (it is in the line a person pastes, in screenshots, in logs), so
// it cannot be the credential. This file is the credential, and it is built so the relay needs to KNOW nothing:
//
//   token  = HKDF-SHA256(the device's key, info "loom relay admission v1")      32 bytes, shown base64url
//   id     = the first 128 bits of SHA-256(token), as 32 lowercase hex digits
//
// The device and every phone paired with it hold the key, so both can compute the token. The relay is handed
// the token on the handshake and checks one thing: that its hash is the id in the path. A stranger who knows
// the id cannot produce a token whose hash is that id (that is a 2^128 preimage search), and a relay that
// remembers nothing has no registration to squat, no storage to migrate and no key rotation to explain: a new
// key is a new id.
//
// WHY 128 BITS. The relay accepts ANY token that hashes to the id, not only the one the key makes, so a
// forger needs only a preimage of the truncated hash. At 64 bits that is within reach of a determined
// attacker; at 128 it is not.
//
// WHERE THE TOKEN TRAVELS: as a second WebSocket subprotocol, `loom-admit.<token>`, offered beside
// `loom-relay.2`. A browser's WebSocket cannot set a header, and a query string would put the token in every
// log that records a URL; the subprotocol header is both available and not logged by the relay. The relay
// echoes `loom-relay.2` only, so the token is never sent back.
//
// WHAT THE RELAY LEARNS: the token, on every connection. That is no loss: the relay is the transport, it can
// already open a session to the device at will, and what keeps it out is loombot's own login inside the tunnel,
// not this. What the token buys is that a connection which has not got it costs the relay one cheap hash and
// wakes no Durable Object.
import { PEER_TAG_PREFIX, RELAY_SUBPROTOCOL } from "./protocol.ts";

// WEBCRYPTO AND NOTHING ELSE, which is why every function here is async. This file runs in loombot, in a phone,
// and in the relay's Worker, and the Worker is bundled by wrangler from a directory with no node_modules: an
// npm or jsr import would not resolve there. `crypto.subtle` is in all three, and the only synchronous callers
// that mattered (the cipher inside a session) are in other files that keep their own primitives.

/**
 * THE DOMAIN SEPARATION: the same key makes other things too, and none of them may collide with this.
 *
 * THE PORT IS PART OF IT (2026-11-10, card t20261110-214539-c416). A key admits a MACHINE; a SERVER is one
 * loombot on that machine, serving on one port, and a server is what the account lists and what the relay
 * gives a slot to. So the token is derived per `(key, port)` - `ADMISSION_DOMAIN + ":" + port` - and every
 * port gets its own id INCLUDING the default one. There is no carve-out for 7777 and no `instance` concept:
 * two servers on one machine derive two tokens, hold two ids, and sit in two slots that never evict each
 * other, which is the eviction this derivation exists to end.
 *
 * WHY THE PORT IS A LEGITIMATE DISCRIMINATOR, measured in this repo: a taken port FAILS LOUDLY, and
 * `loombot/serve.ts` `freePortNear` only SUGGESTS the next number - it binds nothing - so a server's port is
 * the person's own stable choice rather than an auto-assigned number that moves under them, and two
 * processes on one host cannot share one.
 */
export const ADMISSION_DOMAIN = "loom relay admission v1";

/** `ADMISSION_DOMAIN` as bytes: the base every `info` below is built from. */
export const ADMISSION_INFO = new TextEncoder().encode(ADMISSION_DOMAIN);

/** The token's length in bytes, before base64url. */
export const ADMISSION_TOKEN_BYTES = 32;

/** The id's length in hex digits: 128 bits. */
export const DEVICE_ID_HEX_DIGITS = 32;

/** What precedes the token in the subprotocol that carries it. */
export const ADMISSION_PREFIX = "loom-admit.";

const B64URL = /^[A-Za-z0-9_-]{43}$/;

function toBase64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=";
  return Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The port a server identity is derived for: 1..65535, and nothing else.
 *
 * A THROW RATHER THAN A DEFAULT, on purpose. A missing port that fell back to the default would silently mint
 * the identity of some OTHER server, which is the defect this card is about one level down - and a
 * `Number(undefined)` is `NaN`, whose `info` would be one string for every such caller.
 */
function checkPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError(
      "an admission token names ONE server, so the port has to be one: got " + JSON.stringify(port),
    );
  }
}

/** The HKDF `info` a key and a port derive under: the domain, then the port. */
export function admissionInfoFor(port: number): Uint8Array<ArrayBuffer> {
  checkPort(port);
  return new TextEncoder().encode(ADMISSION_DOMAIN + ":" + port);
}

/**
 * The token a holder of `deviceKey` presents FOR THE SERVER ON `port`. Deterministic: the same key and the
 * same port always make the same one, and another port on the same key makes another.
 */
export async function admissionToken(deviceKey: Uint8Array, port: number): Promise<string> {
  const material = await crypto.subtle.importKey("raw", new Uint8Array(deviceKey), "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: admissionInfoFor(port) },
    material,
    ADMISSION_TOKEN_BYTES * 8,
  );
  return toBase64Url(new Uint8Array(bits));
}

/**
 * The id a token belongs to, or null when what was given is not a token at all (wrong length, wrong
 * alphabet). Null rather than a throw: the relay calls this on bytes a stranger chose.
 */
export async function deviceIdOfToken(token: string): Promise<string | null> {
  if (!B64URL.test(token)) return null;
  const bytes = fromBase64Url(token);
  if (bytes.length !== ADMISSION_TOKEN_BYTES) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return hex(new Uint8Array(digest)).slice(0, DEVICE_ID_HEX_DIGITS);
}

/**
 * **THE ONE FUNCTION THAT DERIVES A SERVER'S ID**: `(deviceKey, port)` in, the id a relay's path names out.
 * Every reader of a device identity goes through here - the URL check, the dial-out, the bind, the lease's
 * own check, `/apis/server`, and the phone's mirror of the derivation, which is pinned to this one by
 * `tests/relay_peer_crypto_test.ts`. There is no second spelling and no stored id anywhere.
 *
 * A SERVER IS A LOOMBOT ON A PORT (2026-11-10, card t20261110-214539-c416, the owner's ruling):
 * `既然我们说loombot是server` - and `server是不是比instance更好？还需要instance这个概念吗？` The answer was
 * that `instance` is a word nobody needs: the port IS the discriminator, so the identity is the machine key
 * plus the port it serves on, for EVERY port including the default, with no migration path and no
 * persisted id. The machine (the key) stays the AUTHORIZATION unit; a server is what the account lists and
 * what the relay gives a slot to; a browser gets a ticket for one server.
 *
 * WHY THE ID HAS TO MOVE WITH THE PORT RATHER THAN SIT BESIDE IT: the relay's check is `hash(token) == id`,
 * and it reads the id out of the path - so the token has to be per (key, port) for the path to be able to
 * name one server. The relay needs no port, no lookup and no new state; two servers on one key simply
 * arrive as two ids, which is two Durable Objects that cannot close each other's sockets.
 *
 * **THE WIRE KEEPS `device`, `deviceId` AND `/server/<id>/device`, AND THE PRODUCT WORD IS SERVER.** Renaming the
 * wire is mechanical churn this card does not pay for: the schema fields, the lease's payload, the account's
 * rows and the relay's routes all stay spelled `device`, and what they CARRY is a server. So a `deviceId` in
 * this repository means a server's id, and anything a person reads says server.
 */
export async function deviceIdOfKey(deviceKey: Uint8Array, port: number): Promise<string> {
  return (await deviceIdOfToken(await admissionToken(deviceKey, port))) as string;
}

/**
 * THE MACHINE'S DOOR: the wire, the token that admits it, and - when there is one - the MACHINE LEASE that
 * entitles it. This is what a device offers, and nothing else offers it any more.
 *
 * A PHONE USED TO OFFER EXACTLY THIS - the same token, from the same key, plus the device's lease - and that
 * is what "one credential on both ends" meant: a phone that could prove nothing of its own had to hold the
 * device key. It offers `clientLeaseProtocols` below instead, and the device key never reaches it.
 */
export function admissionProtocols(token: string, lease?: string | null): string[] {
  // ONE WIRE, ONE TOKEN, AND - WHEN THERE IS ONE - ONE LEASE, and nothing else. A fourth token used to ride here
  // (`loom-close-code.1`, 2026-10-29 to 2026-10-30): a machine's statement that it parks on a close CODE and
  // not on a sentence, which the relay read to decide which of two closes to send a replaced device. With one
  // machine in the world there is no older one to tell anything, so the relay always sends `DEVICE_REPLACED_CLOSE`
  // and the offer says nothing about closes at all.
  const offered = [RELAY_SUBPROTOCOL, ADMISSION_PREFIX + token];
  if (lease) offered.push(lease);
  return offered;
}

/**
 * THE CLIENT'S DOOR: the wire and ITS OWN client lease, and no token at all - because a client does not hold
 * the device key, which is the whole point of the split. The relay reads the `loom-client.` prefix on every
 * path but `/device` (`loom-hq/apps/loom-relay/index.ts`), so this list is what admits a client and what entitles it, in
 * one statement that names a device and an expiry.
 *
 * TWO ENTITLEMENTS, ONE STATEMENT, and this is the file where the owner's decision is written down: the
 * sentence a client lease carries means BOTH an account may relay from this device until this instant - the
 * tunnel a client holds down `/panel`, one of the device's eight browser slots - AND it may open a socket on
 * this device - a session's own socket. THE COUNT OF CREDENTIALS DOES NOT MOVE: one signature, one expiry,
 * one statement, and ONE check, `verifyClientLease`, for every path a client has. Both readings are that
 * same decision, and what makes them true is not a sentence but the arms: `tests/relay_worker_test.ts` dials
 * the panel, a socket and a path OUTSIDE the class with the same seven credentials, and `relay/peer/dev_check.ts`
 * dials the same three on a raw handshake against real workerd.
 *
 * WHICH PATHS IS THE OTHER HALF OF THE SAME DECISION, and the owner NARROWED it (2026-10-17): a lease covers
 * a NAMED CLASS and not everything below a device. The class is `loom-hq/apps/loom-relay/routing.ts` `isClientPath` -
 * the panel tunnel and a session's socket - and the edge checks it BEFORE this credential, with the SAME
 * refusal bytes, so a path outside the class is refused whether or not the lease is any good. The reason is
 * a measurement rather than a preference: with the credential alone the edge was admitting `/stop` and
 * `/v1/chat` and `/upload/...`, so a remote lease could put a stop command on the machine.
 *
 * WHAT THIS CHECK STILL DOES NOT ANSWER, said here so nothing leans on it: the credential is compared exactly
 * as it always was - a signature, the DEVICE the statement names, an expiry - and NOTHING counts sockets. A
 * socket takes one of the SAME eight browser slots a phone's tunnel takes (`loom-hq/apps/loom-relay/object.ts`
 * `browserArrives`; measured: eight admitted, the ninth a 503), which is the owner's decision of the same
 * date and not an oversight.
 */
export function clientLeaseProtocols(lease: string): string[] {
  return [RELAY_SUBPROTOCOL, lease];
}

/**
 * The token a handshake offered, or null when there is none or when there are several: two tokens in one
 * handshake is not a thing an honest client does, and choosing between them would be a guess about intent.
 */
export function tokenOffered(header: string | null): string | null {
  if (header === null) return null;
  const found = header.split(",").map((part) => part.trim()).filter((part) =>
    part.startsWith(ADMISSION_PREFIX)
  );
  return found.length === 1 ? found[0].slice(ADMISSION_PREFIX.length) : null;
}

/**
 * The redial tag a handshake offered (`protocol.ts` `PEER_TAG_PREFIX`), or null. THE SAME SHAPE AS
 * `tokenOffered` above - scan, pick the one that is this kind, refuse two - and the same refusal of two:
 * an honest client offers one tag, and choosing between two would be a guess about intent. It is read by
 * the OBJECT (`apps/loom-relay/object.ts` `browserArrives`), never by the edge: the tag decides nothing
 * about admission, and an edge that read it would be checking a credential that does not entitle anything.
 */
export function peerTagOffered(header: string | null): string | null {
  const found =
    header?.split(",").map((part) => part.trim()).filter((part) =>
      part.startsWith(PEER_TAG_PREFIX)
    ) ?? [];
  return found.length === 1 ? found[0] : null;
}

/**
 * Whether the handshake's `Sec-WebSocket-Protocol` admits a connection to `id`. The comparison does not
 * stop at the first differing digit, so how long the relay took says nothing about how close a guess was.
 */
export async function admits(id: string, header: string | null): Promise<boolean> {
  const token = tokenOffered(header);
  if (token === null) return false;
  const claimed = await deviceIdOfToken(token);
  if (claimed === null || claimed.length !== id.length) return false;
  let diff = 0;
  for (let i = 0; i < id.length; i++) diff |= claimed.charCodeAt(i) ^ id.charCodeAt(i);
  return diff === 0;
}
