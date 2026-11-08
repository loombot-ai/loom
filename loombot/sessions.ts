import { b64urlEncode } from "./b64.ts";
// THE SESSION TABLE, and the nonces a device signs to get one.
//
// A session is an OPAQUE ID whose sha256 is all this process keeps (`loom-hq/docs/remote-access.md` section 3.3,
// decided 2026-10-05). Two consequences worth stating, because both were argued rather than assumed:
//
//  1. NOTHING HERE CAN BE FORGED INTO A SESSION. There is no signing key to steal: the only value that
//     works is a 32-byte random id, and the table holds its hash. So a leaked table (a memory dump, a
//     future sessions.json) hands nobody a usable id. This is why the earlier proposal of a SIGNED
//     cookie was dropped: it needed a long-lived key whose theft would mint a session for any device.
//  2. MEMORY ONLY, and a restart logging everyone out is NOT a cost. The device holds a private key, so
//     re-establishing a session is one signature that no human has to participate in. The master key
//     lived in a FILE precisely because a process-random key logged everyone out on every restart; with
//     device keypairs that problem is gone, and a file here would put a usable id on disk for no gain.
//
// The lookup is by hash, so there is no constant-time comparison to make: an attacker who could measure
// the lookup time would have to already know an id that IS in the table. (A shared secret is compared
// with `sameSecret`; a random id is looked up. Different problems.)

export type Session = {
  deviceId: string;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
};

/** Fifteen minutes: long enough that no ordinary interaction notices, short enough that a stolen cookie
 *  expires while nobody is looking. A device renews it by signing again, with no human involved. */
export const SESSION_TTL_MS = 15 * 60_000;

/** A nonce is good for one signature and one minute: enough for a phone on a slow link, no more. */
export const NONCE_TTL_MS = 60_000;

export function newSessionId(rand?: () => Uint8Array): string {
  return b64urlEncode((rand ?? (() => crypto.getRandomValues(new Uint8Array(32))))());
}

export function newNonce(rand?: () => Uint8Array): string {
  return b64urlEncode((rand ?? (() => crypto.getRandomValues(new Uint8Array(16))))());
}

/** The key a session is stored under: sha256 of the id, hex. The id itself is never stored. */
export async function sessionKey(id: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class SessionTable {
  private byKey = new Map<string, Session>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? SESSION_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  /** The id is returned ONCE, to be put in a cookie, and never kept here. */
  async mint(
    deviceId: string,
    opts: { id?: string } = {},
  ): Promise<{ id: string; expiresAt: number }> {
    this.sweep();
    const id = opts.id ?? newSessionId();
    const at = this.now();
    const session: Session = {
      deviceId,
      createdAt: at,
      expiresAt: at + this.ttlMs,
      lastSeenAt: at,
    };
    this.byKey.set(await sessionKey(id), session);
    return { id, expiresAt: session.expiresAt };
  }

  /** Which device this id belongs to, or null. An expired id is deleted in the act of being refused. */
  async verify(id: string): Promise<{ deviceId: string; expiresAt: number } | null> {
    const at = this.now();
    const key = await sessionKey(id);
    const session = this.byKey.get(key);
    if (!session) return null;
    if (session.expiresAt <= at) {
      this.byKey.delete(key);
      return null;
    }
    session.lastSeenAt = at;
    return { deviceId: session.deviceId, expiresAt: session.expiresAt };
  }

  /** Revoking a device must take its LIVE sessions with it, in the same process and without a restart. */
  revokeDevice(deviceId: string): number {
    let killed = 0;
    for (const [key, session] of this.byKey) {
      if (session.deviceId !== deviceId) continue;
      this.byKey.delete(key);
      killed++;
    }
    return killed;
  }

  revokeAll(): number {
    const killed = this.byKey.size;
    this.byKey.clear();
    return killed;
  }

  sweep(): number {
    const at = this.now();
    let gone = 0;
    for (const [key, session] of this.byKey) {
      if (session.expiresAt > at) continue;
      this.byKey.delete(key);
      gone++;
    }
    return gone;
  }

  get size(): number {
    return this.byKey.size;
  }

  /** The STORED keys, for a test (and a future panel): the point is that no raw id is among them. */
  storedKeys(): string[] {
    return [...this.byKey.keys()];
  }
}

// --- nonces: what a device signs to prove it holds the private key --------------------------------
//
// One nonce, one device, one signature, one minute. The nonce comes from LOOMBOT and never from the caller,
// and it is single-use: a replayed signature fails on the nonce even though the signature is still valid.
// (This is also why the nonce has to come from inside the end-to-end layer in the relay era - a relay
// that could hand out the challenge could then replay it: section 7.10.)
export class NonceTable {
  private issued = new Map<string, { deviceId: string; expiresAt: number }>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? NONCE_TTL_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  issue(deviceId: string, opts: { nonce?: string } = {}): { nonce: string; expiresAt: number } {
    this.sweep();
    const nonce = opts.nonce ?? newNonce();
    const expiresAt = this.now() + this.ttlMs;
    this.issued.set(nonce, { deviceId, expiresAt });
    return { nonce, expiresAt };
  }

  /** Consumes the nonce: a second call with the same value is false, which is the replay refusal. */
  redeem(deviceId: string, nonce: string): boolean {
    const found = this.issued.get(nonce);
    if (!found) return false;
    this.issued.delete(nonce);
    if (found.deviceId !== deviceId) return false;
    return found.expiresAt > this.now();
  }

  sweep(): number {
    const at = this.now();
    let gone = 0;
    for (const [nonce, rec] of this.issued) {
      if (rec.expiresAt > at) continue;
      this.issued.delete(nonce);
      gone++;
    }
    return gone;
  }

  get size(): number {
    return this.issued.size;
  }
}
