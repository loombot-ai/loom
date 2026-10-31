// THE PHONE'S OWN CREDENTIAL: WHERE IT COMES FROM, WHERE IT LIVES, AND HOW IT IS RENEWED.
//
// WHAT CHANGED, IN ONE PARAGRAPH. A phone used to be handed the machine's own line - its url, its DEVICE KEY
// and the machine's lease - and it proved itself to the relay by deriving the same admission token the machine
// derives. The account page hands it something else: a ONE-TIME TICKET on a link, which this module exchanges
// for a CLIENT lease that names the
// device and an expiry MINUTES away, plus this phone's own `clientId` - which the ACCOUNT keeps as the name of
// this phone and the signed lease no longer carries (it was deleted from the format, 2026-10-17). The device
// key is not in any of it, and the
// phone never needs it: it dials with `clientLeaseProtocols(lease)` and pins the device BY ID (a hash of the
// key, which is what `deviceId` is).
//
// WHY A SMALL SYNCHRONOUS STORE AND NOT IndexedDB (where the pairing line lives): the credential is small, it
// is replaced wholesale every few minutes, and it must be readable SYNCHRONOUSLY at boot - a page that has to
// await an object store to know whether it can connect shows a spinner where a sentence belongs. The ticket is
// spent the moment it is claimed, so what is stored is a lease that expires; a credential left on a phone that
// is never used again is worth minutes, not a week.
//
// WHICH STORE IS THE CALLER'S, AND IT IS NOT THIS FILE'S ANSWER (`CredentialStore` below). This paragraph and
// the interface both said `localStorage` until 2026-10-20, and the phone's page passed `sessionStorage` from
// then until 2026-10-31. A LEASE IS NOW AN AUTHORISATION FOR THE BROWSER AND NOT FOR A TAB (card
// t20261031-194335-9947): it is in `localStorage`, shared by every tab, and bounded by its own `exp` - because
// the owner's overnight tab lost its `sessionStorage` and could not even ask for a new lease, since the device
// id lived in that store beside it. The two-bug hunt of 2026-10-17 found the writer and the reader disagreeing
// about exactly this, which is why the store is a parameter at all.
//
// EVERYTHING HERE TAKES WHAT IT NEEDS AS AN ARGUMENT - the storage, the fetch, the clock, the account's origin
// - because a page is the one place in this repository that cannot be tested by running it: `relay/peer/`'s
// tests drive these functions with a Map and a scripted fetcher, and `boot()` in `main.ts` is the only code
// that passes the browser in.

/**
 * WHERE THE ACCOUNT LIVES IS AN ARGUMENT, AND IT HAS NO DEFAULT HERE ANY MORE (2026-10-19).
 *
 * It was a constant in this module - `https://loombot.ai` - and it was the wrong shape for a fact that
 * belongs to a DEPLOYMENT: the page is served from the relay's origin and the account is another one, so
 * the address has to travel with the document that was served, and a module that carried its own copy
 * carried it into the bundle as a string literal. The bundle is a content-hashed file with a year-long
 * immutable cache now (card t20261019-050119-d344), so the address is a LINE IN THE DOCUMENT and the page
 * reads it there (`relay/peer/account_origin.ts` `documentAccountOrigin`).
 *
 * A REQUIRED OPTION AND NOT A FALLBACK, for the reason a `??` would hide: the one failure this whole
 * arrangement exists to prevent is a page that exchanges its ticket at an account that did not mint it
 * (MEASURED 2026-10-18, a locally-built relay client asking PRODUCTION, which the CORS preflight
 * refused). A caller that does not know which account it is talking to does not get to guess: it has to
 * say, and the two callers that need an answer read the document's own line.
 *
 * IT IS NOT READ OUT OF THE URL EITHER, and never was: a page that took its account's origin out of the
 * link would be a page a stranger could point at a service of their own.
 */

/**
 * THE KEYS. ONE CREDENTIAL PER DEVICE, plus a pointer to the last one claimed.
 *
 * IT USED TO BE ONE KEY FOR EVERYTHING, and the comment here said so: "One phone, one relay, one credential
 * at a time." That is true of one PHONE and false of one BROWSER: two tabs on the same origin share
 * `localStorage`, so the second machine a person opened OVERWROTE the first one - and the first tab, on its
 * next reload, silently became the second machine. THE DEVICE IS PART OF THE KEY (`:<deviceId>`), the plain
 * key is only ever READ (so a phone that already holds one keeps working), and which device a tab is looking
 * at is NOT STORED AT ALL: it is in the address (`deviceFromPanelPath` below), so two tabs on two machines
 * never consult one answer, and a tab the browser discarded can always rebuild it.
 */
export const CREDENTIAL_KEY = "loom-relay-credential";

/** Where one device's credential lives. */
export function credentialKeyFor(deviceId: string): string {
  return CREDENTIAL_KEY + ":" + deviceId;
}

// AND THERE IS NO KEY FOR WHICH DEVICE A TAB IS LOOKING AT. There were two (`LAST_KEY`, a pointer written by
// every claim, and `TAB_KEY`, the session-scoped twin), and both are gone: THE ADDRESS NAMES THE DEVICE (card
// t20261031-194335-9947), so a stored answer can only ever disagree with it. It is the one fact this design
// keeps in no store at all.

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

/** The storage the CALLER passes: `localStorage` on the phone's page, a Map in a test. This module touches no storage of its own. */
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

/** What the account answers an exchange, a renewal or a mint with, and what it refuses with. */
interface Answer {
  readonly lease?: unknown;
  readonly deviceId?: unknown;
  readonly clientId?: unknown;
  readonly exp?: unknown;
  readonly ticket?: unknown;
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
 * THE ONE ADDRESS THE LIVE CLIENT DOES NOT READ ITS DEVICE OUT OF - and that is now the whole difference
 * between this function and `deviceFromPanelPath` below. This answers the SUPERSEDED shell's landing form
 * (`/<device>`, whose one caller was `relay/peer/main.ts`, deleted 2026-10-19) and is kept so the parser and
 * its test go on saying what that address meant; reading a shape nothing is served at is not worth teaching a
 * second rule.
 */
export function deviceIdInPath(pathname: string): string | null {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length !== 1) return null;
  return /^[a-z0-9-]{1,63}$/.test(parts[0]) ? parts[0] : null;
}

/**
 * THE MACHINE A PANEL'S ADDRESS NAMES, or null when the address names none. `relay.loombot.ai/d/<device>/`
 * IS THE PANEL (card t20261031-194335-9947), and this is the ONLY way the page learns which machine it is for:
 * the device id is in no store at all, so a tab the browser discarded overnight can always rebuild it.
 *
 * WHY THAT IS THE WHOLE FIX. The device used to live in `sessionStorage` beside the lease, so a discarded tab
 * lost both - and the page could not even ask for a new lease, because it no longer knew which machine it was
 * for. It said "no lease in this tab" over an address that had been working for hours (the owner's morning,
 * 2026-10-30). AN ADDRESS CANNOT BE DISCARDED.
 *
 * THE ALPHABET IS CHECKED, and it is the relay's own (`loom-hq` `apps/loom-relay/routing.ts` `isRoutingKey`):
 * a device id is a DNS label, so anything else - a traversal, an encoded slash, a junk segment - is an address
 * that names no machine rather than an id to key a store with and send to the account.
 */
export function deviceFromPanelPath(pathname: string): string | null {
  const parts = pathname.split("/").filter((part) => part !== "");
  if (parts.length < 2 || parts[0] !== "d") return null;
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(parts[1]) ? parts[1] : null;
}

/**
 * THE TICKET A PAGE WAS OPENED WITH, or null. `?t=` and NOTHING ELSE: a page never guesses, and it does not
 * accept a second spelling of the one secret it is handed.
 *
 * IT WAS `?ticket=` UNTIL 2026-10-31 (card t20261031-194335-9947). Two spellings of one secret is two ways to
 * deliver it and one more string to keep honest, so the old one is not read at all - the account mints the
 * short one (`loom-hq` `apps/loom-account/src/clients.ts` `phoneLink`), and a page opened with `?ticket=`
 * holds no ticket and says so with the sentence every credential-less page uses.
 *
 * THE TRADE, SAID WHERE IT IS TAKEN: `?t=` is a secret in an address bar - and in a history entry, and in
 * whatever the browser syncs - for as long as it is there. It is one-time, five minutes, and spent by the first
 * exchange, and THE PAGE STRIPS IT AT ONCE (`client/platform.relay.js` `stripTicket`, before the exchange is
 * even awaited). A POST-only landing would keep the secret out of the address entirely and cost a form
 * submission inside an installed home-screen app, which is the worse trade (card t20261031-194335-9947).
 */
export function ticketFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("t");
  return value === null || value.trim() === "" ? null : value.trim();
}

/**
 * A CREDENTIAL AS KEPT, or null. JUNK IS NULL, as everywhere in this repository: a half-written value, one from
 * an older page, or something another script on this origin wrote is not a reason to throw at boot. A lease that
 * is already past its expiry is still returned - `isExpired` is the question, and the caller knows the clock.
 *
 * IT IS A CREDENTIAL FOR ONE DEVICE, and the device is what the tab got out of its own ADDRESS
 * (`deviceFromPanelPath` above): passing it is what keeps two tabs on two machines from reading each other's,
 * and it is now the only way to ask, because there is no stored answer left to fall back to.
 *
 * (Two doc comments stood here for this one function, and two more below for `writeCredential` - an interrupted
 * edit, found by the review of card t20261020-0844 and folded together 2026-10-20. Both sentences are kept,
 * because both were about this function.)
 */
export function readCredential(store: CredentialStore, deviceId?: string): Credential | null {
  // THE ORDER: the device asked for, then the pointer, then the PLAIN key - which is where a phone that
  // held a credential before this change still has it. Nothing is migrated on read; the next write lands
  // under the device-scoped key and the plain one is simply never consulted again.
  const asked = deviceId !== undefined && deviceId !== "" ? deviceId : null;
  if (asked !== null) {
    // A DEVICE NAMED IS A DEVICE ANSWERED, and NOTHING ELSE. Falling back to the pointer here would hand a
    // tab the credential of a DIFFERENT machine - which is the very thing this change exists to stop, and it
    // is what `relay_peer_credential_test.ts` caught: after forgetting machine A, asking for A came back with
    // B. The legacy plain key is not a fallback for a named device either: it belongs to whatever machine the
    // phone had before this file kept more than one, and guessing that it is THIS one is the bug.
    const mine = readOne(store, credentialKeyFor(asked));
    if (mine !== null) return mine;
    // THE LEGACY KEY IS A CANDIDATE, NOT A DEFAULT: it is read only to ask whether the machine it names IS
    // the one being asked for. A phone that paired before this file kept more than one keeps working, and a
    // tab asking for a machine nobody holds still gets nothing rather than somebody else's credential.
    const legacy = readOne(store, CREDENTIAL_KEY);
    return legacy !== null && legacy.deviceId === asked ? legacy : null;
  }
  // AND NOTHING ELSE. This used to follow a POINTER - a stored device id, written by every claim, for a page
  // that had no device in its address. NO PAGE HAS SUCH AN ADDRESS ANY MORE (card t20261031-194335-9947: the
  // panel NAMES its machine in the path), so the pointer was only a second store of the device id, which is the
  // one thing this design keeps out of every store. (Its other lesson stands, and is why this is not coming
  // back in a new shape: it was tried as a CREDENTIAL first, and a bare id is not JSON -
  // `relay_peer_credential_test.ts` caught `readCredential` answering null with a credential in the store.)
  return readOne(store, CREDENTIAL_KEY);
}

function readOne(store: CredentialStore, key: string): Credential | null {
  let text: string | null = null;
  try {
    text = store.getItem(key);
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

/**
 * Keep it, or say why not. Written under ITS DEVICE, which is what lets one browser hold several machines at
 * once - and NOTHING BESIDE IT: there is no "which device was last" to write, because the address is the only
 * thing that says which machine a tab is for (card t20261031-194335-9947). A browser that refuses to store (a
 * private window has its own rules) is a refusal the page can show rather than a crash: the phone still works
 * for as long as the record it just wrote is readable - which is also why the store is the CALLER's
 * (`CredentialStore`), and the page's is `localStorage`.
 *
 * (The second doc comment here was the same interrupted edit as the pair above - card t20261020-0844.)
 */
export function writeCredential(store: CredentialStore, credential: Credential): boolean {
  try {
    store.setItem(credentialKeyFor(credential.deviceId), JSON.stringify(credential));
    return true;
  } catch {
    return false;
  }
}

/** Forget it: what a page does when the account says the phone was kicked. */
/** Forget ONE device's credential (or, with no argument, the legacy plain key too). Never the other devices'. */
export function clearCredential(store: CredentialStore, deviceId?: string): void {
  const drop = (key: string): void => {
    try {
      if (typeof store.removeItem === "function") store.removeItem(key);
      else store.setItem(key, "");
    } catch {
      // a storage that cannot be written cannot hold anything to forget
    }
  };
  try {
    drop(deviceId !== undefined && deviceId !== "" ? credentialKeyFor(deviceId) : CREDENTIAL_KEY);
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
  /**
   * THE ACCOUNT'S OWN STATUS, WHEN THE ACCOUNT ANSWERED: 401 and 403 are the two refusals of a credential,
   * and they are the difference between "the account would not take this credential" and "the account could
   * not be reached". `client/platform.relay.js` reads exactly this to decide that a page has to go to the
   * account rather than wait (card t20261022-032215-74eb) - the SENTENCE is for a person and is not a fact
   * anything may branch on. Absent when no answer came back at all (a fetch that threw).
   */
  readonly status?: number;
}

export type Claimed = { readonly ok: true; readonly credential: Credential } | {
  readonly ok: false;
  readonly failure: Failure;
};

/**
 * WHAT A PERSON IS TOLD WHEN THE ACCOUNT REFUSED AND ITS BODY COULD NOT BE READ (card
 * t20261024-050844-59c9).
 *
 * `readAnswer` above keeps a body that is not JSON out of this function, and a proxy's HTML 403, a cut-off
 * answer and a JSON body without a `message` all arrive here as an EMPTY sentence. The empty sentence is the
 * one thing that must not reach a page: a refusal nobody can read is the state that card exists to end, so
 * the fallback says BOTH halves - that this WAS a refusal, and that its reason was not readable. Nothing is
 * guessed and nothing is put in its place.
 *
 * IT IS EXPORTED because `client/platform.relay.js` `refusalSentence` is the last reader before a person and
 * answers these same words for a failure that lost its sentence on the way: one situation, one sentence,
 * whichever of the two places it is noticed in.
 */
export const UNREADABLE_REFUSAL =
  "the account refused this client, and the reason it gave was not readable";

/** The shape a refusal takes, whatever the account said. Never the body: it may quote the lease. */
function failureFrom(status: number, body: Answer): Failure {
  const said = typeof body.message === "string" ? body.message : "";
  if (status === 401) {
    return {
      why: said === "" ? "the account does not know this browser: sign in there once" : said,
      revoked: false,
      status: status,
    };
  }
  if (status === 403) {
    return {
      // AND NO SENTENCE IS NOT AN OPTION HERE (card t20261024-050844-59c9): see UNREADABLE_REFUSAL above.
      why: said === "" ? UNREADABLE_REFUSAL : said,
      revoked: true,
      status: status,
    };
  }
  return {
    why: said === "" ? "the account answered " + status : said,
    revoked: false,
    status: status,
  };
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
  /**
   * THE CREDENTIAL THIS EXCHANGE REPLACES, if this tab already held one for that machine - and it is the
   * whole of Xiaohu's option 2 (card t20261020-071636-ed90). The account revokes it as it issues the new
   * one, so ONE TAB HOLDS ONE SLOT however many times its Connect is pressed. Sent as "" when this tab has
   * none, which is the first Connect and needs no replacement.
   */
  readonly clientId?: string | null;
  readonly accountOrigin: string;
  readonly fetch: typeof fetch;
}): Promise<Claimed> {
  const origin = opts.accountOrigin;
  let answer: Response;
  try {
    answer = await opts.fetch(origin + "/client/ticket", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket: opts.ticket, clientId: opts.clientId ?? "" }),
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
  readonly accountOrigin: string;
  readonly fetch: typeof fetch;
}): Promise<Claimed> {
  const origin = opts.accountOrigin;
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

/**
 * THE MINT WITH NOTHING PRESSED: a ticket for THIS machine, asked of the ACCOUNT with the cookie the browser
 * already has. It is the third call in this family and the only one that needs no credential at all.
 *
 * WHY IT HAS TO EXIST (card t20261031-194335-9947). A page knows which machine it is for from its ADDRESS, so
 * a browser whose store was cleared - a new profile, a cleared history, a browser that dropped a sleeping tab's
 * storage - can still come back: no Connect press, no account page, no ticket in a link. What it cannot do is
 * RENEW, because a renewal names a credential it no longer holds; the account's own session is the entitlement
 * that is left, and this is the route that turns it into a ticket (`loom-hq` `apps/loom-account/src/clients.ts`
 * `useDevice`, the same handler the account page's Connect button posts to).
 *
 * CREDENTIALED ON PURPOSE, AND THIS IS THE ONE CALL THAT IS: `credentials: "include"` is what sends the
 * account's `SameSite=Lax` session cookie, and same-site is enough because the panel and the account share a
 * registrable domain. A browser with no session gets the account's 401 and the sentence that says to sign in
 * there once - which is the one thing this cannot do for a person.
 *
 * IT MINTS A TICKET AND NOT A LEASE, and that is not a hop for its own sake: the EXCHANGE is where the account
 * counts slots and replaces the row this browser used to hold (`exchangeTicket`, Xiaohu's option 2), so a mint
 * that answered with a lease would be a second place that issues one.
 */
export async function mintTicket(opts: {
  readonly deviceId: string;
  readonly accountOrigin: string;
  readonly fetch: typeof fetch;
}): Promise<
  { readonly ok: true; readonly ticket: string } | { readonly ok: false; readonly failure: Failure }
> {
  const origin = opts.accountOrigin;
  let answer: Response;
  try {
    answer = await opts.fetch(
      origin + "/devices/" + encodeURIComponent(opts.deviceId) + "/use",
      { method: "POST", credentials: "include" },
    );
  } catch (err) {
    return {
      ok: false,
      failure: { why: "the account could not be reached: " + describe(err), revoked: false },
    };
  }
  const body = await readAnswer(answer);
  if (!answer.ok) return { ok: false, failure: failureFrom(answer.status, body) };
  const ticket = typeof body.ticket === "string" ? body.ticket.trim() : "";
  if (ticket === "") {
    return {
      ok: false,
      failure: { why: "the account answered without a ticket", revoked: false },
    };
  }
  return { ok: true, ticket };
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
