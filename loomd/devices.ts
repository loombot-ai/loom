import { b64urlDecode } from "./b64.ts";
// THE DEVICE TABLE: `~/.loom/devices.json`.
//
// **A device credential is a KEYPAIR, and this file holds only the PUBLIC half** (Xiaohu, 2026-10-05;
// `loom-hq/docs/remote-access.md` section 3.3). The page generates the private key itself
// (`generateKey({ extractable: false })`), it never leaves the device, and not even script running on
// that origin can read it out. So this file — unlike the master key file it replaces — holds NO SECRET:
// reading it tells you which devices exist, and nothing else. That is the whole point of the change,
// because the master key was a file that WAS the key to every device.
//
// Three things here are deliberate, argued in the doc rather than picked for convenience:
//
//  1. FAIL CLOSED, and "unreadable" is NOT "empty". A machine with no file has no devices, which is a
//     fine state. A file that exists and cannot be read is a DIFFERENT state, and it refuses every
//     device rather than pretending the table is empty — otherwise an interrupted write silently
//     un-pairs every phone, framed as success.
//  2. REVOKE WRITES `revokedAt`; it does not delete the row. "Which devices have there ever been" is
//     the question you ask AFTER a phone is lost, and a deleted row cannot answer it.
//  3. `lastSeenAt`/`lastIp` ARE THROTTLED to one write a minute (`TOUCH_MS`). They are the only fields
//     that change in ordinary use, and an unthrottled one would rewrite this file on every request.
//
// NOT here, on purpose: the session table. A session is an opaque id whose sha256 is all the server
// keeps (`section 3.3`); it lives in memory. Nothing in this file is a session, and nothing in it is a
// secret.
//
// `lastIp` is recorded for the panel and read by NOTHING ELSE: behind a tunnel the peer address is
// loopback (`section 7.5`), so it is evidence of nothing and must never become a check.

export type Device = {
  id: string;
  label: string;
  /** base64url of the SPKI public key. Public by construction: it is the half the device hands over. */
  pub: string;
  createdAt: number;
  lastSeenAt: number;
  lastIp?: string;
  revokedAt: number | null;
};

export type DevicesFile = { version: number; devices: Device[] };

const DEVICES_VERSION = 1;

/** `lastSeenAt`/`lastIp` are written at most this often (`section 7.3`). */
export const TOUCH_MS = 60_000;

/** 8 hex characters: short enough to read out loud, wide enough that a collision is not a worry. */
const ID_CHARS = 8;

/** base64url, and nothing else: the value travels in JSON and in a URL, never through a shell. */
const B64URL = /^[A-Za-z0-9_-]+$/;

/** A P-256 SPKI is 91 bytes, so this is a structural sanity check and not a parse. */
const PUB_MIN_BYTES = 30;
const PUB_MAX_BYTES = 200;

/**
 * THE PAIRED-BROWSER TABLE OF A WORKDIR: `<scope>/.loom/devices.json` (card t20261018-201256-0912).
 *
 * It is the identity half of the same decision the relay section got: a device row is what a workdir PAIRED
 * (a browser that typed that workdir's code), so two workdirs on one machine have two tables and revoking one
 * leaves the other alone. It used to be `~/.loom/devices.json`, one table for every workdir under a HOME.
 */
export function devicesPath(scope: string): string {
  return scope.replace(/[/]+$/, "") + "/.loom/devices.json";
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

function emptyDevices(): DevicesFile {
  return { version: DEVICES_VERSION, devices: [] };
}

function newDeviceId(rand?: () => Uint8Array): string {
  const bytes = (rand ?? defaultRand)();
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out.slice(0, ID_CHARS);
}

function defaultRand(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(4));
}

// --- what a public key has to look like to be STORED ---------------------------------------------
//
// This is a sanity check, not a verification: whether the key can verify a signature is answered by
// `crypto.subtle.importKey` at the moment one arrives, and a key that cannot is simply one no signature
// is ever accepted for. What this rejects is a value that is not a key at all — a truncated paste, a
// private key someone tried to hand over, a empty string — because a row holding one of those is a row
// the panel would show as a working device forever.
export function validPub(pub: unknown): pub is string {
  if (typeof pub !== "string" || pub.length === 0 || !B64URL.test(pub)) return false;
  let bytes: Uint8Array;
  try {
    bytes = b64urlDecode(pub);
  } catch {
    return false;
  }
  return bytes.length >= PUB_MIN_BYTES && bytes.length <= PUB_MAX_BYTES;
}

// --- reading -------------------------------------------------------------------------------------

export type Loaded =
  | { ok: true; file: DevicesFile; existed: boolean }
  | { ok: false; why: string };

/**
 * Read the table. `{ ok: false }` means REFUSE EVERY DEVICE — see the header: an unreadable table is not
 * an empty one. A missing file is the empty one, and it is not an error.
 */
export async function loadDevices(path: string): Promise<Loaded> {
  let text: string;
  try {
    text = await Deno.readTextFile(path);
  } catch (err) {
    if (err instanceof Deno.errors.NotFound) {
      return { ok: true, file: emptyDevices(), existed: false };
    }
    return { ok: false, why: "cannot read " + path + ": " + String(err) };
  }
  const file = parseDevices(text);
  if (file === null) {
    return { ok: false, why: path + " is not a device table (refusing every device)" };
  }
  return { ok: true, file, existed: true };
}

/** `null` = this is not a device table. Every field is checked, because a half-read row is a device
 *  whose revocation might not be honoured. */
export function parseDevices(text: string): DevicesFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== DEVICES_VERSION) return null;
  if (!Array.isArray(obj.devices)) return null;
  const devices: Device[] = [];
  for (const entry of obj.devices) {
    if (typeof entry !== "object" || entry === null) return null;
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== "string" || e.id.length === 0) return null;
    if (typeof e.label !== "string") return null;
    if (!validPub(e.pub)) return null;
    if (typeof e.createdAt !== "number") return null;
    if (typeof e.lastSeenAt !== "number") return null;
    if (e.revokedAt !== null && typeof e.revokedAt !== "number") return null;
    if (e.lastIp !== undefined && typeof e.lastIp !== "string") return null;
    devices.push({
      id: e.id,
      label: e.label,
      pub: e.pub,
      createdAt: e.createdAt,
      lastSeenAt: e.lastSeenAt,
      ...(e.lastIp === undefined ? {} : { lastIp: e.lastIp }),
      revokedAt: e.revokedAt,
    });
  }
  return { version: DEVICES_VERSION, devices };
}

// --- writing -------------------------------------------------------------------------------------

/**
 * ATOMIC (temp file plus rename) and 0600. The
 * `chmod` AFTER the rename is not redundant: a rename onto an existing path keeps that file's old mode.
 */
export async function saveDevices(path: string, file: DevicesFile): Promise<void> {
  await Deno.mkdir(dirOf(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".tmp";
  await Deno.writeTextFile(tmp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  await Deno.rename(tmp, path);
  await Deno.chmod(path, 0o600).catch(() => {});
}

// --- operations ----------------------------------------------------------------------------------

export function isLive(d: Device, at: number): boolean {
  return d.revokedAt === null || d.revokedAt > at;
}

export function findDevice(file: DevicesFile, id: string): Device | undefined {
  return file.devices.find((d) => d.id === id);
}

export function byPub(file: DevicesFile, pub: string): Device | undefined {
  return file.devices.find((d) => d.pub === pub);
}

type AddResult = { ok: true; file: DevicesFile; device: Device } | {
  ok: false;
  why: string;
};

export function addDevice(
  file: DevicesFile,
  opts: { label: string; pub: unknown; at: number; ip?: string; id?: string },
): AddResult {
  if (!validPub(opts.pub)) return { ok: false, why: "pub is not a base64url SPKI public key" };
  const label = opts.label.trim().slice(0, 64) || "unnamed device";
  const id = opts.id ?? newDeviceId();
  if (findDevice(file, id)) return { ok: false, why: "device id " + id + " already exists" };
  const device: Device = {
    id,
    label,
    pub: opts.pub,
    createdAt: opts.at,
    lastSeenAt: opts.at,
    ...(opts.ip === undefined ? {} : { lastIp: opts.ip }),
    revokedAt: null,
  };
  return {
    ok: true,
    file: { version: DEVICES_VERSION, devices: [...file.devices, device] },
    device,
  };
}

export function revokeDevice(
  file: DevicesFile,
  id: string,
  at: number,
): { file: DevicesFile; revoked: boolean } {
  let revoked = false;
  const devices = file.devices.map((d) => {
    if (d.id !== id || !isLive(d, at)) return d;
    revoked = true;
    return { ...d, revokedAt: at };
  });
  return { file: { version: DEVICES_VERSION, devices }, revoked };
}

/** The exit you must not lose when per-device revocation arrives: revoke many at once. */
export function revokeAllDevices(
  file: DevicesFile,
  at: number,
): { file: DevicesFile; count: number } {
  let count = 0;
  const devices = file.devices.map((d) => {
    if (!isLive(d, at)) return d;
    count++;
    return { ...d, revokedAt: at };
  });
  return { file: { version: DEVICES_VERSION, devices }, count };
}

/**
 * Remember that this device was seen. Returns `changed: false` when the file does not need rewriting,
 * which is the normal case: `TOUCH_MS` is a minute and ordinary use is faster than that.
 */
export function touchDevice(
  file: DevicesFile,
  id: string,
  at: number,
  ip?: string,
): { file: DevicesFile; changed: boolean } {
  let changed = false;
  const devices = file.devices.map((d) => {
    if (d.id !== id) return d;
    const freshEnough = at - d.lastSeenAt < TOUCH_MS;
    const sameIp = ip === undefined || ip === d.lastIp;
    if (freshEnough && sameIp) return d;
    changed = true;
    return {
      ...d,
      lastSeenAt: freshEnough ? d.lastSeenAt : at,
      ...(ip === undefined ? {} : { lastIp: ip }),
    };
  });
  return { file: { version: DEVICES_VERSION, devices }, changed };
}

/** A label to start from, from the User-Agent. The panel lets it be renamed; this only avoids a table
 *  of rows all called "unnamed device". */
export function labelFromUserAgent(ua: string | null): string {
  const s = ua ?? "";
  const os = /iPhone/.test(s)
    ? "iPhone"
    : /iPad/.test(s)
    ? "iPad"
    : /Android/.test(s)
    ? "Android"
    : /Macintosh|Mac OS X/.test(s)
    ? "Mac"
    : /Windows/.test(s)
    ? "Windows"
    : /Linux/.test(s)
    ? "Linux"
    : "device";
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /OPR\//.test(s)
    ? "Opera"
    : /Firefox\//.test(s)
    ? "Firefox"
    : /Chrome\//.test(s)
    ? "Chrome"
    : /Safari\//.test(s)
    ? "Safari"
    : "";
  return browser ? os + " \u00b7 " + browser : os;
}

/**
 * THE TABLE AS THE SERVER HOLDS IT: one path, one in-memory copy, every write going through both.
 *
 * Why a holder rather than the free functions above: enrollment, revocation, the panel and the guard all
 * mutate the same file, and each of them doing its own `load`/`save` is how two of them end up writing over
 * each other. Here there is exactly one copy, and it is the one the file says.
 *
 * **AN UNREADABLE TABLE IS NEVER WRITTEN OVER.** Reading is fail-closed in both directions: every device
 * credential is refused while the file cannot be read (the guard asks `readable`), AND enrolling refuses,
 * because saving the table we hold would REPLACE the file we could not read - which is how a corrupt file
 * becomes an empty one and every device is silently lost. Fixing it is a human's job, at the terminal.
 */
export class DeviceRepo {
  #path: string;
  #file: DevicesFile;
  #readable: boolean;
  #why: string;

  private constructor(path: string, file: DevicesFile, readable: boolean, why: string) {
    this.#path = path;
    this.#file = file;
    this.#readable = readable;
    this.#why = why;
  }

  /**
   * A repo with NO readable table, and the fail-closed default for a server that was given none: every device
   * credential is refused and enrollment refuses, while nothing else about the server changes. Sync on
   * purpose - the alternative is making every caller await a file that is not there.
   */
  static none(why = "this server was given no device table"): DeviceRepo {
    return new DeviceRepo("", emptyDevices(), false, why);
  }

  static async open(path: string): Promise<DeviceRepo> {
    const loaded = await loadDevices(path);
    return loaded.ok
      ? new DeviceRepo(path, loaded.file, true, "")
      : new DeviceRepo(path, emptyDevices(), false, loaded.why);
  }

  get path(): string {
    return this.#path;
  }

  /** False means REFUSE EVERY DEVICE, and refuse to enroll - see the header. */
  get readable(): boolean {
    return this.#readable;
  }

  /** Why it is unreadable, for the operator's log. Never sent to a caller. */
  get why(): string {
    return this.#why;
  }

  list(): readonly Device[] {
    return this.#file.devices;
  }

  /** The device behind an id, ONLY if it is live: unknown, revoked and expired all answer undefined. */
  live(id: string, at: number): Device | undefined {
    if (!this.#readable) return undefined;
    const found = findDevice(this.#file, id);
    return found !== undefined && isLive(found, at) ? found : undefined;
  }

  /** Enroll one. Writes the file BEFORE the caller is allowed to treat it as enrolled. */
  async add(
    opts: { pub: unknown; label: string; at: number; ip?: string },
  ): Promise<{ ok: true; device: Device } | { ok: false; why: string }> {
    if (!this.#readable) {
      return { ok: false, why: "the device table could not be read: " + this.#why };
    }
    const added = addDevice(this.#file, opts);
    if (!added.ok) return added;
    try {
      await saveDevices(this.#path, added.file);
    } catch (e) {
      return { ok: false, why: "could not write the device table: " + String(e) };
    }
    this.#file = added.file;
    return { ok: true, device: added.device };
  }

  /**
   * TAKE ONE DEVICE AWAY, and answer whether that was RECORDED - not whether the row in memory moved.
   *
   * The file comes first, exactly as it does in `add`, and the reason is sharper in this direction: a
   * revocation that was not written is not a revocation, and claiming one is the worst of both worlds.
   * This process would refuse the device from that moment and the panel would draw it as revoked, while the
   * file a RESTART reads never heard about it - so the phone comes back, and nobody is told. `devices_api`
   * answers `false` as a refusal for that reason, and asks the table which of the two it was.
   */
  async revoke(id: string, at: number): Promise<boolean> {
    if (!this.#readable) return false;
    const done = revokeDevice(this.#file, id, at);
    if (!done.revoked) return false;
    return await this.#write(done.file);
  }

  /**
   * Revoke every live device at once - the "rotate the key" story's replacement (loom-hq/docs/remote-access.md 7.2).
   *
   * HOW MANY THIS CALL TOOK AWAY, which is 0 when the table would not take the write - see `revoke`. The two
   * 0s are not the same thing and only the caller can tell them apart (it holds the list): nothing was live,
   * or nothing could be recorded.
   */
  async revokeAll(at: number): Promise<number> {
    if (!this.#readable) return 0;
    const done = revokeAllDevices(this.#file, at);
    if (done.count === 0) return 0;
    return (await this.#write(done.file)) ? done.count : 0;
  }

  /**
   * Remember that this device was seen. THROTTLED by `touchDevice` (once a minute), because this is the one
   * write on the request path: a phone polling a page must not rewrite the table per request. A write that
   * fails is NOT an error here - the device is still known and still authorised by the copy in memory.
   */
  async touch(id: string, at: number, ip?: string): Promise<void> {
    if (!this.#readable) return;
    const done = touchDevice(this.#file, id, at, ip);
    if (!done.changed) return;
    this.#file = done.file;
    try {
      await saveDevices(this.#path, done.file);
    } catch { /* the table in memory is still right; the next successful write persists it */ }
  }

  /**
   * THE FILE FIRST, THE COPY IN MEMORY SECOND, AND A FAILURE MOVES NEITHER - which is the whole difference
   * between this and `touch`.
   *
   * `touch` may swallow its own failure: `lastSeenAt` drifting from the file is not a security fact, and the
   * device is still known and still authorised. A revocation IS one. The table is the authority the guard
   * reads (`auth.ts` `check` -> `devices.live`), so a copy that has run ahead of the file is a decision that
   * dies with this process, while the file it disagrees with is the one that survives a restart.
   *
   * So: write, and only on success let memory follow. A caller that is told `false` has changed nothing and
   * can say so; a caller that is told `true` has a decision that is on disk.
   */
  async #write(file: DevicesFile): Promise<boolean> {
    try {
      await saveDevices(this.#path, file);
    } catch {
      return false;
    }
    this.#file = file;
    return true;
  }
}
