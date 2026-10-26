/**
 * THE MACHINE'S OWN PUSH: the subscription the machine was handed, the key it signs with, and the one
 * request that carries an encrypted notification to a push service (card t20261025-042734-8733).
 *
 * THE SHAPE IS THE CARD'S STEP 2: each machine holds its own subscription and pushes DIRECTLY - no
 * relay, no account service in the path - which is what makes multi-machine work with nothing new
 * between them: every machine pushes its own transitions about its own sessions. The subscription
 * arrives over the session socket (`routes.ts`'s `notify-subscribe`); the config is this workdir's own
 * file, `<scope>/.loom/push.json`, beside `relay.json` and `devices.json` - a workdir is one machine's
 * unit all the way through, and one workdir's notifications must not be another's.
 *
 * THE KEY IS THE ONE SUBTLETY, and it is crypto rather than design: a push subscription is bound to
 * the VAPID PUBLIC KEY it was made with, and only the holder of that key's private half can push to
 * it. So the machine does not invent a key and hope - it CHECKS: a subscription is accepted only when
 * its `applicationServerKey` is the public half of the key already in the config. THE MACHINE MINTS
 * ITS OWN KEYPAIR the first time something needs one (`ensureKey`, asked by the page over
 * `POST /apis/push/key` on its way to subscribing) and serves the public half at `GET /apis/push`;
 * an existing key is NEVER regenerated, so every device's toggle lands on the same half and the
 * check keeps working unchanged. Nothing is pasted, and no key concept reaches a person (card
 * t20261026-050929-85ce).
 *
 * THE FILE IS WRITTEN FIRST AND MEMORY MOVES ONLY ON SUCCESS (`devices.ts`'s rule): a caller that is
 * told `true` has a config that is on disk, and a caller that is told why-not has lost nothing.
 */
import {
  encrypt,
  type PushPayload,
  type SubscriptionKeys,
  vapidAuthorization,
  vapidPublicKey,
} from "./push_web.ts";
import { join } from "@std/path";

/** Where this workdir's push config lives - the one place the path is spelled. */
export function pushPathOf(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), ".loom", "push.json");
}

/** The subject a key signs with when the config names none: the `mailto:` or `https:` address a
 * push service can complain to. The machine's own key is minted with it (`ensureKey`), and
 * `parseVapid` falls back to it for a key on file that carries no `sub`. */
const DEFAULT_SUBJECT = "mailto:spike@loombot.ai";

/** The VAPID signing key, as the private JWK the machine mints (`ensureKey`) or reads from its own
 * config. Write-only in every API: it is read back never, and the public half is DERIVED
 * (`vapidPublicKey`) so there is no second value to keep in step. */
export interface VapidConfig {
  /** The private key as a `P-256` JSON Web Key: `kty`, `crv`, `x`, `y` and `d`. */
  readonly jwk: JsonWebKey;
  /** `mailto:` or `https:` address the push service can complain to. */
  readonly subject: string;
}

/** ONE SUBSCRIBING DEVICE, as the browser handed it over - the parts a push needs and nothing else. */
export interface StoredSubscription {
  /** The push service's URL for this device. */
  readonly endpoint: string;
  /** The subscription's two public halves, base64url as the browser minted them. */
  readonly keys: SubscriptionKeys;
  /** When the machine accepted it. */
  readonly at: number;
}

/** What `<scope>/.loom/push.json` holds. `vapid` absent means the machine cannot sign yet; an empty
 * `subscriptions` means nothing is listening. The file is small and it is the whole of the state. */
export interface PushConfig {
  readonly vapid?: VapidConfig;
  readonly subscriptions: readonly StoredSubscription[];
}

/** A sentence that says what to do next - the shape every refusal in this module answers with. */
export class PushConfigError extends Error {}

/** The fields a subscription JSON must carry, checked by name so a malformed hand-over is a sentence
 * rather than a stored half-subscription. */
function parseSubscription(raw: unknown, at: number): StoredSubscription {
  if (typeof raw !== "object" || raw === null) {
    throw new PushConfigError("a subscription is an object, and this was not");
  }
  const r = raw as Record<string, unknown>;
  const endpoint = r.endpoint;
  const keys = r.keys as Record<string, unknown> | undefined;
  // A PUSH SERVICE IS HTTPS, and that is the rule - with one exception, spelled: a LOOPBACK endpoint
  // may be http, which is what a test rig (and a dev push service on this machine) looks like. A
  // remote endpoint that is not https is not a push service; it is somebody collecting subscriptions.
  const loopback = typeof endpoint === "string" &&
    (() => {
      try {
        const host = new URL(endpoint).hostname;
        return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
      } catch {
        return false;
      }
    })();
  if (
    typeof endpoint !== "string" ||
    (!endpoint.startsWith("https://") && !(endpoint.startsWith("http://") && loopback))
  ) {
    throw new PushConfigError(
      "a subscription needs an https endpoint, and this one did not name one",
    );
  }
  if (
    typeof keys?.p256dh !== "string" || typeof keys?.auth !== "string" ||
    keys.p256dh.length === 0 || keys.auth.length === 0
  ) {
    throw new PushConfigError(
      "a subscription needs its keys (p256dh and auth), and this one was missing them",
    );
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, at };
}

/** The private JWK the config holds, checked by name: anything that cannot sign is refused here,
 * the moment it is read, rather than at the moment a notification needed it. */
function parseVapid(raw: unknown): VapidConfig {
  if (typeof raw !== "object" || raw === null) {
    throw new PushConfigError("the VAPID key is a JSON Web Key, and this was not");
  }
  const jwk = raw as Record<string, unknown>;
  const subject = typeof jwk.sub === "string" && jwk.sub.length > 0 ? jwk.sub : DEFAULT_SUBJECT;
  const out = { jwk: jwk as unknown as JsonWebKey, subject };
  if (
    jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" || typeof jwk.d !== "string"
  ) {
    throw new PushConfigError(
      "the VAPID key must be a private P-256 JWK (kty EC, crv P-256, x, y and d), and this one was not",
    );
  }
  return out;
}

/**
 * THE CONFIG, IN MEMORY AND ON DISK. One per loomd; the socket handlers and the HTTP route mutate it,
 * the tick reads it, and every mutation is one write of the whole file.
 */
export class PushStore {
  #vapid?: VapidConfig;
  #subscriptions: StoredSubscription[] = [];
  readonly #path: string;

  private constructor(path: string) {
    this.#path = path;
  }

  /** Read the workdir's file into memory. An ABSENT file is a normal state (nothing handed over
   * yet); a MALFORMED one throws, as every config read here does - a half-written file must not
   * read as "notifications off" quietly. */
  static load(scope: string): PushStore {
    const store = new PushStore(pushPathOf(scope));
    let text: string;
    try {
      text = Deno.readTextFileSync(store.#path);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return store;
      throw new PushConfigError(
        store.#path + ": cannot be read: " + (e instanceof Error ? e.message : String(e)),
      );
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new PushConfigError(
        store.#path + ": is not JSON: " + (e instanceof Error ? e.message : String(e)),
      );
    }
    const r = raw as Record<string, unknown>;
    if (r.vapid !== undefined) store.#vapid = parseVapid(r.vapid);
    const subs = Array.isArray(r.subscriptions) ? r.subscriptions : [];
    store.#subscriptions = subs.map((s) => parseSubscription(s, 0));
    return store;
  }

  #write(): void {
    const cut = this.#path.lastIndexOf("/");
    if (cut > 0) Deno.mkdirSync(this.#path.slice(0, cut), { recursive: true });
    const file: Record<string, unknown> = {
      subscriptions: this.#subscriptions.map((s) => ({
        endpoint: s.endpoint,
        keys: { p256dh: s.keys.p256dh, auth: s.keys.auth },
        at: s.at,
      })),
    };
    // THE KEY IS WRITTEN ONLY WHEN IT EXISTS: a config that has never held one must not grow an
    // empty `vapid` object, because "absent" is how "cannot sign yet" reads.
    if (this.#vapid !== undefined) {
      file.vapid = { ...this.#vapid.jwk, sub: this.#vapid.subject };
    }
    Deno.writeTextFileSync(this.#path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  }

  /** The config as it stands. The JWK's private half is NOT in this answer's callers' hands twice:
   * the API that serves state derives the public half instead (`publicKeyOf`). */
  get config(): PushConfig {
    return { vapid: this.#vapid, subscriptions: this.#subscriptions };
  }

  /** Whether a push is possible: a key to sign with and at least one device listening. This is what
   * "notifications on" means on the machine - the toggle's OFF is `clear()`, and there is no third
   * state a reader has to learn. */
  get enabled(): boolean {
    return this.#vapid !== undefined && this.#subscriptions.length > 0;
  }

  /** The public half the page subscribes with, or none. Derived, never stored twice. */
  publicKeyOf(): string | undefined {
    return this.#vapid === undefined ? undefined : vapidPublicKey(this.#vapid.jwk);
  }

  /**
   * THE MACHINE MINTS ITS OWN KEY THE FIRST TIME SOMETHING NEEDS ONE (card t20261026-050929-85ce):
   * nobody is handed a JWK to hold - the first toggle that can subscribe asks for the public half
   * (`POST /apis/push/key`), and this generates the pair if the config has none, writes it (0600,
   * `#write`), and serves the public half. AN EXISTING KEY IS NEVER REGENERATED: a subscription is
   * bound to the key it was made with, so a second device's toggle - or this machine's own second
   * one - must land on the same half, and a key minted over a held one would break every
   * subscription the machine already carries. Two first toggles that overlap share one generation
   * (the in-flight promise below), so a race cannot mint two keys and quietly keep the loser.
   *
   * Returns the public half the page subscribes with.
   */
  ensureKey(): Promise<string> {
    const mine = this.publicKeyOf();
    if (mine !== undefined) return Promise.resolve(mine);
    if (this.#generating === undefined) {
      this.#generating = this.#generateKey().finally(() => {
        this.#generating = undefined;
      });
    }
    return this.#generating;
  }

  #generating?: Promise<string>;

  async #generateKey(): Promise<string> {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    ) as CryptoKeyPair;
    const full = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // THE FILE HOLDS THE FIVE FIELDS THE SIGNER READS, and nothing beside them (the export's `ext`
    // and `key_ops` do not survive): the same shape `parseVapid` accepts on load, so what loads
    // back is what was written.
    this.#vapid = {
      jwk: { kty: full.kty, crv: full.crv, x: full.x, y: full.y, d: full.d } as JsonWebKey,
      subject: DEFAULT_SUBJECT,
    };
    this.#write();
    const served = this.publicKeyOf();
    if (served === undefined) throw new Error("the key was minted but has no public half");
    return served;
  }

  /**
   * Accept a subscription handed over the socket. THE CHECK IS THE CRYPTO: the subscription's
   * `applicationServerKey` must be the public half of the key in the config, because a push to it is
   * signed with that key and a service that sees the wrong signer refuses the push (a 403, not a
   * dropped message). Refusals are sentences, so the row can show the next step rather than a code.
   */
  addSubscription(raw: unknown, now: number): StoredSubscription {
    if (this.#vapid === undefined) {
      throw new PushConfigError(
        "the machine has no VAPID key to sign with yet - turn notifications on first (the press that subscribes mints the machine's key)",
      );
    }
    // THE SHAPE FIRST, so a malformed hand-over is a sentence rather than a TypeError half-way
    // through - and only then the key check, which is the check that decides whether it can be used.
    const sub = parseSubscription(raw, now);
    const mine = this.publicKeyOf();
    const theirs = (raw as Record<string, unknown>).applicationServerKey;
    if (typeof theirs === "string" && theirs !== mine) {
      throw new PushConfigError(
        "this subscription was made for a different VAPID key than this machine signs with",
      );
    }
    // ONE SUBSCRIPTION PER ENDPOINT, whatever the browser did: a re-subscribe (a reload, a second
    // permission grant) replaces its row rather than stacking a second copy of the same phone.
    this.#subscriptions = [
      ...this.#subscriptions.filter((s) => s.endpoint !== sub.endpoint),
      sub,
    ];
    this.#write();
    return sub;
  }

  /** The subscriptions the machine would push to right now. */
  get subscriptions(): readonly StoredSubscription[] {
    return this.#subscriptions;
  }

  /** OFF: drop every subscription. The KEY STAYS - it is this machine's identity as a pusher, not a
   * switch, and re-enabling is then one subscription away. */
  clear(): void {
    this.#subscriptions = [];
    this.#write();
  }

  /** A subscription the service has said is gone (404/410) leaves the config, so a dead phone is
   * not pushed to forever. Nothing else prunes: a 500 is the service's bad day, not the phone's. */
  prune(endpoint: string): void {
    const before = this.#subscriptions.length;
    this.#subscriptions = this.#subscriptions.filter((s) => s.endpoint !== endpoint);
    if (this.#subscriptions.length !== before) this.#write();
  }
}

/** The headers one push carries, spelled where they can be tested: a DAY of TTL (a phone asleep when
 * the push was sent still gets it), `urgency: high` (a turn ending is why the person is being woken),
 * and the body crossed as the ENCRYPTED RECORD, never as JSON - which is the failure the spike
 * existed to rule out, because a plain JSON body is accepted with a 201 and dropped by the browser
 * in silence. */
export async function pushTo(
  sub: StoredSubscription,
  payload: PushPayload,
  vapid: VapidConfig,
): Promise<{ status: number; ok: boolean; pruned: boolean }> {
  const authorization = await vapidAuthorization(sub.endpoint, vapid);
  const body = await encrypt(payload, sub.keys);
  const answer = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      authorization,
      ttl: "86400",
      urgency: "high",
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
    },
    body,
  });
  // THE PRUNE RULE IS THE SERVICE'S OWN: 404 and 410 are the service saying this subscription is
  // gone. Anything else - a 429, a 500, a network that blinked - is NOT, because a subscription
  // pruned on a bad day is a phone that silently stops being pushed to.
  return {
    status: answer.status,
    ok: answer.status >= 200 && answer.status < 300,
    pruned: answer.status === 404 || answer.status === 410,
  };
}
