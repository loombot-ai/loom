// THE PHONE'S OWN CREDENTIAL: WHERE IT COMES FROM, WHERE IT LIVES, AND HOW IT IS RENEWED.
//
// WHAT CHANGED, IN ONE PARAGRAPH. A phone used to be handed the machine's own line - its url, its DEVICE KEY
// and the machine's lease - and it proved itself to the relay by deriving the same admission token the machine
// derives. The account page hands it something else: a ONE-TIME TICKET on a link, which this module exchanges
// for a CLIENT lease that names the
// device, an expiry MINUTES away and this phone's own `clientId`. The device key is not in any of it, and the
// phone never needs it: it dials with `clientLeaseProtocols(lease)` and pins the device BY ID (a hash of the
// key, which is what `deviceId` is).
//
// WHY localStorage AND NOT IndexedDB (where the pairing line lives): the credential is small, it is replaced
// wholesale every few minutes, and it must be readable SYNCHRONOUSLY at boot - a page that has to await an
// object store to know whether it can connect shows a spinner where a sentence belongs. The ticket is spent
// the moment it is claimed, so what is stored is a lease that expires; a credential left on a phone that is
// never used again is worth minutes, not a week.
//
// EVERYTHING HERE TAKES WHAT IT NEEDS AS AN ARGUMENT - the storage, the fetch, the clock, the account's origin
// - because a page is the one place in this repository that cannot be tested by running it: `relay/peer/`'s
// tests drive these functions with a Map and a scripted fetcher, and `boot()` in `main.ts` is the only code
// that passes the browser in.

/**
 * WHERE THE ACCOUNT LIVES. The page is served from the RELAY's origin and the account is another one, so this
 * is the second origin the phone ever talks to - and it is a constant rather than a parameter of the link: a
 * page that took its account's origin out of the URL would be a page a stranger could point at a service of
 * their own. A local rig substitutes it in the bundle it serves.
 */
export const ACCOUNT_ORIGIN = "https://loombot.ai";

/** The key one credential is kept under. One phone, one relay, one credential at a time. */
export const CREDENTIAL_KEY = "loom-relay-credential";

/**
 * HOW LONG BEFORE ITS EXPIRY A CREDENTIAL IS RENEWED. The lease is minutes long, so this is a fraction of it:
 * the phone asks the account for the next one while the current one still works, which is what makes the link
 * unbroken - and what makes a KICK take effect within a minute of the statement running out.
 */
export const RENEW_BEFORE_MS = 2 * 60 * 1000;

/** WHAT A PHONE HOLDS. `exp` is in the lease as well; carrying it here means reading it costs no parsing. */
export interface Credential {
  readonly deviceId: string;
  readonly clientId: string;
  readonly lease: string;
  readonly exp: number;
}

/** The storage this module uses, which is `localStorage` in a browser and a Map in a test. */
export interface CredentialStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /**
   * OPTIONAL, because the DOM type this page is written against (`LoomStorage`) has no such member and this
   * module will not widen the surface of a page just to forget something: `clearCredential` writes an empty
   * value when it cannot remove, and `readCredential` treats empty as absent.
   */
  removeItem?(key: string): void;
}

/** What the account answers an exchange or a renewal with, and what it refuses with. */
interface Answer {
  readonly lease?: unknown;
  readonly deviceId?: unknown;
  readonly clientId?: unknown;
  readonly exp?: unknown;
  readonly message?: unknown;
}

/**
 * The device id in a path that IS one, or null. THE FALLBACK, AND NOT HOW A PHONE FINDS ITS DEVICE.
 *
 * WHERE THE DEVICE ACTUALLY COMES FROM: the account's answer. `claimTicket` returns the credential the account
 * signed, `credentialFrom` takes `deviceId` out of that body, and `pinnedDeviceId` is what pins the machine
 * that greets the page -- so NOTHING ABOUT THE PAGE'S OWN ADDRESS HAS TO NAME IT, which is what let a phone's
 * page move to the ROOT of its own host, where there is no segment to read at all
 * (`https://relay.loombot.ai/?ticket=...`).
 *
 * THE LIVE CLIENT DOES NOT USE THIS. `client/remote.js` reads the device-scoped shape `/d/<device>/...` with
 * its own parser (`deviceInPath`) and treats that as a fallback too: what it really has is the credential,
 * plus the device it remembers from the last claim (`lastDevice`). This one answers the SUPERSEDED shell's old
 * landing form (`/<device>`, `relay/peer/main.ts`) and is kept so the parser and its test go on saying what
 * that address meant; reading a shape nothing is served at is not worth teaching a second rule.
 */
export function deviceIdInPath(pathname: string): string | null {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length !== 1) return null;
  return /^[a-z0-9-]{1,63}$/.test(parts[0]) ? parts[0] : null;
}

/** The ticket a page was opened with, or null. `?ticket=` and nothing else: a page never guesses. */
export function ticketFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("ticket");
  return value === null || value.trim() === "" ? null : value.trim();
}

/**
 * A CREDENTIAL AS KEPT, or null. JUNK IS NULL, as everywhere in this repository: a half-written value, one from
 * an older page, or something another script on this origin wrote is not a reason to throw at boot. A lease that
 * is already past its expiry is still returned - `isExpired` is the question, and the caller knows the clock.
 */
export function readCredential(store: CredentialStore): Credential | null {
  let text: string | null = null;
  try {
    text = store.getItem(CREDENTIAL_KEY);
  } catch {
    return null;
  }
  if (text === null || text === "") return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.deviceId !== "string" || o.deviceId === "") return null;
  if (typeof o.clientId !== "string" || o.clientId === "") return null;
  if (typeof o.lease !== "string" || !o.lease.startsWith("loom-client.")) return null;
  if (typeof o.exp !== "number" || !Number.isFinite(o.exp)) return null;
  return { deviceId: o.deviceId, clientId: o.clientId, lease: o.lease, exp: o.exp };
}

/** Keep it, or say why not. A browser that refuses to store (a private window has its own rules) is a refusal
 * the page can show rather than a crash: the phone still works for as long as this tab lives. */
export function writeCredential(store: CredentialStore, credential: Credential): boolean {
  try {
    store.setItem(CREDENTIAL_KEY, JSON.stringify(credential));
    return true;
  } catch {
    return false;
  }
}

/** Forget it: what a page does when the account says the phone was kicked. */
export function clearCredential(store: CredentialStore): void {
  try {
    if (typeof store.removeItem === "function") store.removeItem(CREDENTIAL_KEY);
    else store.setItem(CREDENTIAL_KEY, "");
  } catch {
    // a storage that cannot be written cannot hold anything to forget
  }
}

/** Whether this credential has run out. The relay's own rule, offline: a lease dies AT its expiry. */
export function isExpired(credential: Credential, now: number): boolean {
  return !(credential.exp > now);
}

/**
 * WHETHER THE NEXT FEW MINUTES WOULD RUN OUT BEFORE THIS LEASE DOES - the whole of the page's renewal
 * decision, and it is deliberately not "on every tick": a lease is minutes long and a renewal is a request to
 * another origin, so the phone asks when it has to and not once a second.
 */
export function needsRenewal(credential: Credential, now: number): boolean {
  return credential.exp - now <= RENEW_BEFORE_MS;
}

/** What a phone can be told, in a sentence: a refusal from the account, or a network that did not answer. */
export interface Failure {
  readonly why: string;
  /** True when the account said this PHONE was kicked, which is the one refusal with nothing to retry. */
  readonly revoked: boolean;
}

export type Claimed = { readonly ok: true; readonly credential: Credential } | {
  readonly ok: false;
  readonly failure: Failure;
};

/** The shape a refusal takes, whatever the account said. Never the body: it may quote the lease. */
function failureFrom(status: number, body: Answer): Failure {
  const said = typeof body.message === "string" ? body.message : "";
  if (status === 401) {
    return {
      why: said === "" ? "the account does not know this browser: sign in there once" : said,
      revoked: false,
    };
  }
  if (status === 403) {
    return { why: said === "" ? "the account refused this phone" : said, revoked: true };
  }
  return { why: said === "" ? "the account answered " + status : said, revoked: false };
}

function credentialFrom(body: Answer, deviceIdFallback: string): Credential | null {
  if (typeof body.lease !== "string" || !body.lease.startsWith("loom-client.")) return null;
  if (typeof body.exp !== "number" || !Number.isFinite(body.exp)) return null;
  if (typeof body.clientId !== "string" || body.clientId === "") return null;
  const deviceId = typeof body.deviceId === "string" && body.deviceId !== ""
    ? body.deviceId
    : deviceIdFallback;
  if (deviceId === "") return null;
  return { deviceId, clientId: body.clientId, lease: body.lease, exp: body.exp };
}

/**
 * THE EXCHANGE: one ticket, once. The account SPENDS it - a second attempt with the same ticket is refused
 * there, not here - and what comes back is this phone's credential. `deviceId` is taken from the answer and
 * falls back to the id in the page's own path, which is the id the ticket was minted for.
 */
export async function claimTicket(opts: {
  readonly ticket: string;
  readonly deviceId: string | null;
  readonly accountOrigin?: string;
  readonly fetch: typeof fetch;
}): Promise<Claimed> {
  const origin = opts.accountOrigin ?? ACCOUNT_ORIGIN;
  let answer: Response;
  try {
    answer = await opts.fetch(origin + "/client/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: opts.ticket }),
    });
  } catch (err) {
    return {
      ok: false,
      failure: { why: "the account could not be reached: " + describe(err), revoked: false },
    };
  }
  const body = await readAnswer(answer);
  if (!answer.ok) return { ok: false, failure: failureFrom(answer.status, body) };
  const credential = credentialFrom(body, opts.deviceId ?? "");
  if (credential === null) {
    return {
      ok: false,
      failure: { why: "the account answered without a credential", revoked: false },
    };
  }
  return { ok: true, credential };
}

/**
 * THE RENEWAL, and it is the same act as the exchange with one difference: it is a request on behalf of a
 * SIGNED-IN PERSON, so the browser sends the account's cookie with it (`credentials: "include"`) - which is
 * exactly what a kicked phone cannot do anything with, because the account refuses the `clientId` before it
 * signs anything.
 */
export async function renewCredential(opts: {
  readonly credential: Credential;
  readonly accountOrigin?: string;
  readonly fetch: typeof fetch;
}): Promise<Claimed> {
  const origin = opts.accountOrigin ?? ACCOUNT_ORIGIN;
  let answer: Response;
  try {
    answer = await opts.fetch(origin + "/client/lease", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: opts.credential.clientId }),
    });
  } catch (err) {
    return {
      ok: false,
      failure: { why: "the account could not be reached: " + describe(err), revoked: false },
    };
  }
  const body = await readAnswer(answer);
  if (!answer.ok) return { ok: false, failure: failureFrom(answer.status, body) };
  const credential = credentialFrom(body, opts.credential.deviceId);
  if (credential === null) {
    return {
      ok: false,
      failure: { why: "the account answered without a credential", revoked: false },
    };
  }
  return { ok: true, credential };
}

/** A JSON body, or an empty one: a refusal from a proxy is not JSON and must not throw here. */
async function readAnswer(answer: Response): Promise<Answer> {
  try {
    const parsed: unknown = await answer.json();
    return parsed !== null && typeof parsed === "object" ? parsed as Answer : {};
  } catch {
    return {};
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
