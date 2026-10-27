/**
 * THE SPIKE FOR CARD t20261027-035613-3b36: DOES THE SERVICE WORKER SEE THE FOREGROUND TAB?
 *
 * THE CARD'S ONE UNKNOWN, and everything the product's quiet rule would rest on: if a worker can ask
 * `clients.matchAll()` at push time and find a client whose `visibilityState` is `visible`, then the
 * machine can push ALWAYS and the worker suppresses the banner itself - and the page's visibility
 * beat and the machine's watched-state map (the "heartbeat") are both deletable. If it cannot, the
 * heartbeat stays and the reason is a measurement rather than a preference. NOTHING IS DELETED UNTIL
 * THIS ANSWERS.
 *
 * WHAT ANSWERS IT: one page and one worker on a real secure origin of THIS machine.
 *
 *   GET  /push-spike/                the page - subscribe, push now, push in 20 s, and the receipts
 *   GET  /push-spike-view/           a page on the SAME ORIGIN and OUTSIDE the worker's scope
 *   GET  /push-spike/sw.js           the worker (scope /push-spike/): its push handler asks both
 *                                    matchAll questions, shows a banner carrying the answer, and
 *                                    posts the whole receipt back here
 *   GET  /push-spike/manifest.json   what makes the page installable (iOS pushes only to an installed
 *                                    web app, and only an installed one may ask for permission)
 *   GET  /push-spike/state?k=        what this machine holds: subscribed, and the receipts
 *   POST /push-spike/subscribe?k=    the browser's subscription arrives
 *   POST /push-spike/send?k=         this machine pushes - now, or after a delay, so a person can put
 *                                    the app behind them or swipe it away before it lands
 *   POST /push-spike/log?k=          the worker's receipt
 *
 * WHY THIS LIVES IN loomd AND NOT AT THE RELAY - the one thing the card's premise has wrong. Card
 * 8733's spike page is NOT under loomd's routes: it is `apps/loom-relay/assets/push-test/` in
 * loom-hq, served at https://relay.loombot.ai/push-test/. A page on THAT origin cannot reach this
 * machine's routes at all - the relay moves WebSockets only (`index.ts` refuses everything else with
 * a 426) and loomd's odd routes come down a tunnel that a page has to speak a lease protocol on. What
 * loomd DOES have is a secure origin of its own: `--public-host` names a tailnet (or tunnel) hostname,
 * this workdir's process is served on one today, and the phone reaches it over HTTPS with no relay in
 * the path. Which is also why the push made here goes straight to the phone's own push service - the
 * same path the product's notifications take.
 *
 * THE PAGE IS THE TOGGLE, deliberately: opening it mints this machine's VAPID key if it has none
 * (`PushStore.ensureKey` - the same call the settings row makes), because a page that could not
 * subscribe would need a second control nobody can press from a phone with no devtools.
 *
 * THE SUBSCRIPTION IS KEPT IN THIS SPIKE'S OWN FILE, `<scope>/.loom/push-spike.json` (0600), and NOT
 * in `push.json`: a subscription in the product's store would make this machine's real turn
 * notifications arrive in THIS worker, and the answer would be polluted by pushes nobody pressed for.
 *
 * THE TOKEN IS THE WHOLE CREDENTIAL. Every route here is admitted by `?k=<token>` and nothing else.
 * It sits above the cookie guard on purpose: the phone reaching this host has no session here (its
 * normal pages come down the relay's origin, not this one), and a pairing code would be a second
 * thing to type on a phone with no keyboard worth the name. The token is minted on first use, kept
 * 0600 in the state file, and never logged - the boot line names the FILE, not the value.
 *
 * EVERY PUSH MUST END IN A VISIBLE NOTIFICATION (8733's measured rule): iOS REVOKES a subscription
 * whose worker accepts a push and shows nothing. So this worker ALWAYS shows one - and the banner's
 * own body carries the measurement ("controlled 0, same-origin 1, visible 1"), so the answer can be
 * read off the lock screen, with the whole receipt posted back here for the record.
 *
 * DELETE THIS FILE, the `spikeRoute` mount in `routes.ts`, and `tests/loomd_push_spike_test.ts` when
 * the card closes. The state file is `<scope>/.loom/push-spike.json`, and it goes with them.
 */
import { join } from "@std/path";
// THE ONE HEAD EVERY loomd PAGE HAS (`shared/document_shell.ts`): the charset, the title, the icon
// links and the phone's viewport are that module's, and `tests/document_shell_test.ts` fails any file
// under `loomd/` that writes its own charset meta. The four tags this spike adds below
// `head()` are what makes a page INSTALLABLE, which is a spike's problem and not a page's.
import { head } from "../shared/document_shell.ts";
import { sameSecret } from "./auth.ts";
import { b64urlEncode } from "./b64.ts";
import { type PushStore, pushTo, type VapidConfig } from "./push.ts";
import type { PushPayload, SubscriptionKeys } from "./push_web.ts";

/** The one prefix this spike answers under. `/push-spike-view/` is NOT under it, on purpose. */
export const SPIKE_PREFIX = "/push-spike";
export const SPIKE_PAGE_PATH = SPIKE_PREFIX + "/";
export const SPIKE_SW_PATH = SPIKE_PREFIX + "/sw.js";
export const SPIKE_MANIFEST_PATH = SPIKE_PREFIX + "/manifest.json";
export const SPIKE_STATE_PATH = SPIKE_PREFIX + "/state";
export const SPIKE_SUBSCRIBE_PATH = SPIKE_PREFIX + "/subscribe";
export const SPIKE_SEND_PATH = SPIKE_PREFIX + "/send";
export const SPIKE_LOG_PATH = SPIKE_PREFIX + "/log";

/**
 * THE PAGE OUTSIDE THE WORKER'S SCOPE, and it is the whole of experiment D. The product's own page is
 * never inside the worker's scope either (8733's worker is `/push-test/`, the client's page is
 * `/client/`), so a spike that only ever measured a page the worker CONTROLS would answer a question
 * the product does not have. It is `/push-spike-view/` and not `/push-spike/view/` for exactly that
 * reason - a subdirectory would be inside the scope and prove nothing. `spikeRouteIsOutsideScope`
 * below is the assertion, so a rename cannot quietly delete the experiment.
 */
export const SPIKE_OTHER_PAGE_PATH = "/push-spike-view/";

/** Every path this module answers; anything else falls through to the guard untouched. */
const SPIKE_PATHS: ReadonlySet<string> = new Set([
  SPIKE_PREFIX,
  SPIKE_PAGE_PATH,
  SPIKE_SW_PATH,
  SPIKE_MANIFEST_PATH,
  SPIKE_STATE_PATH,
  SPIKE_SUBSCRIBE_PATH,
  SPIKE_SEND_PATH,
  SPIKE_LOG_PATH,
  SPIKE_OTHER_PAGE_PATH,
]);

/** Whether a path belongs to the spike at all - the check that keeps `routes.ts`'s mount to one line. */
export function isSpikePath(path: string): boolean {
  return SPIKE_PATHS.has(path);
}

/** The page whose address carries the token: what a person types, taps or adds to the Home Screen. */
export function spikeUrlPath(token: string): string {
  return SPIKE_PAGE_PATH + "?k=" + encodeURIComponent(token);
}

/** Where this workdir's spike state lives - one place the path is spelled, like `pushPathOf`. */
export function spikeStatePath(scope: string): string {
  return join(scope.replace(/[/]+$/, ""), ".loom", "push-spike.json");
}

/** One subscribing device, as the browser handed it over. The same three fields a push needs. */
export interface SpikeSubscription {
  readonly endpoint: string;
  readonly keys: SubscriptionKeys;
  readonly at: number;
}

/** What the worker said it could see, kept as the JSON it posted: the receipts ARE the answer, and a
 * lossy rewrite of one here would be a second opinion standing where the measurement should be. */
export type SpikeReceipt = Record<string, unknown>;

/** How many receipts the file keeps - a session's four experiments twice over, and still small enough
 * to be a file a person can read. */
export const SPIKE_RECEIPTS_KEPT = 20;

/** A sentence that says what to do next, like every other refusal in this neighbourhood. */
export class SpikeError extends Error {}

function why(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A PUSH SERVICE IS HTTPS, with ONE exception spelled: a LOOPBACK endpoint may be http, which is what
 * a test rig (and a push service on this machine) looks like. The same rule `push.ts` applies to the
 * product's subscriptions - repeated here rather than widened there, because the product's store must
 * not grow an escape hatch for a spike.
 */
function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return "";
  }
}

function readSubscription(raw: unknown, at: number): SpikeSubscription {
  if (!isObject(raw)) throw new SpikeError("a subscription is an object, and this one was not");
  const endpoint = raw.endpoint;
  const keys = raw.keys;
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new SpikeError("a subscription needs an endpoint, and this one named none");
  }
  const host = endpointHost(endpoint);
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]" ||
    host === "::1";
  if (!endpoint.startsWith("https://") && !(endpoint.startsWith("http://") && loopback)) {
    throw new SpikeError("a subscription needs an https endpoint, and this one did not name one");
  }
  if (!isObject(keys) || typeof keys.p256dh !== "string" || typeof keys.auth !== "string") {
    throw new SpikeError("a subscription needs its keys (p256dh and auth), and this one had none");
  }
  if (keys.p256dh.length === 0 || keys.auth.length === 0) {
    throw new SpikeError("a subscription's keys cannot be empty");
  }
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, at };
}

/**
 * THE SPIKE'S WHOLE STATE, in one small file: the token, the subscription this machine pushes to, and
 * the receipts the worker posted.
 *
 * IT NEVER REFUSES TO LOAD. Every other config in this daemon throws on a file it cannot parse, and
 * the reason is good (`push.ts` says it: a half-written file must not read as "notifications off"
 * quietly). This file is a spike's scratch, mounted in the daemon's boot path, and a daemon that will
 * not start because a test page's JSON got truncated would be a much worse trade - so a broken file is
 * one line on stderr and an empty start.
 */
export class SpikeStore {
  readonly #path: string;
  #token = "";
  #subscription?: SpikeSubscription;
  #receipts: SpikeReceipt[] = [];

  private constructor(path: string) {
    this.#path = path;
  }

  /** Read the workdir's file. An absent file is the normal state; an unreadable one is a line. */
  static load(scope: string): SpikeStore {
    const store = new SpikeStore(spikeStatePath(scope));
    let text: string;
    try {
      text = Deno.readTextFileSync(store.#path);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return store;
      console.error("[loomd] push spike: " + store.#path + " cannot be read: " + why(e));
      return store;
    }
    try {
      const raw: unknown = JSON.parse(text);
      if (!isObject(raw)) throw new SpikeError("it is not an object");
      if (typeof raw.token === "string" && raw.token.length >= 16) store.#token = raw.token;
      if (raw.subscription !== undefined && raw.subscription !== null) {
        store.#subscription = readSubscription(raw.subscription, 0);
      }
      if (Array.isArray(raw.receipts)) {
        store.#receipts = raw.receipts.filter(isObject).slice(-SPIKE_RECEIPTS_KEPT);
      }
    } catch (e) {
      console.error(
        "[loomd] push spike: " + store.#path + " is not usable state, starting empty: " + why(e),
      );
    }
    return store;
  }

  /** Where the state lives - for the refusals below, which have to tell a person what to read. */
  get path(): string {
    return this.#path;
  }

  /**
   * THE TOKEN, minted on first use. A request that names no token cannot be answered without one, so
   * the first request to any route here writes this file: 24 random bytes, base64url, in a URL.
   */
  get token(): string {
    if (this.#token === "") {
      this.#token = b64urlEncode(crypto.getRandomValues(new Uint8Array(24)));
      this.#write();
    }
    return this.#token;
  }

  /** The one device this machine would push to, or none. */
  get subscription(): SpikeSubscription | undefined {
    return this.#subscription;
  }

  /** The receipts, oldest first, newest last - the page reverses them for a reader. */
  get receipts(): readonly SpikeReceipt[] {
    return this.#receipts;
  }

  /**
   * A SUBSCRIPTION THE PAGE HANDED OVER. `vapidKey` is the public half this machine signs with, and
   * the check is the product's own (`push.ts` `addSubscription`): a subscription is bound to the key
   * it was made with, so one made for another key is refused with a sentence rather than stored and
   * pushed to in silence.
   */
  addSubscription(raw: unknown, vapidKey: string | undefined): SpikeSubscription {
    const sub = readSubscription(raw, Date.now());
    const theirs = isObject(raw) ? raw.applicationServerKey : undefined;
    if (vapidKey !== undefined && typeof theirs === "string" && theirs !== vapidKey) {
      throw new SpikeError(
        "this subscription was made for a different VAPID key than this machine signs with",
      );
    }
    this.#subscription = sub;
    this.#write();
    return sub;
  }

  /** One receipt from the worker: appended, and the file keeps the newest SPIKE_RECEIPTS_KEPT. */
  addReceipt(raw: unknown): SpikeReceipt {
    if (!isObject(raw)) throw new SpikeError("a receipt is an object, and this one was not");
    this.#receipts = [...this.#receipts, raw].slice(-SPIKE_RECEIPTS_KEPT);
    this.#write();
    return raw;
  }

  #write(): void {
    const cut = this.#path.lastIndexOf("/");
    if (cut > 0) Deno.mkdirSync(this.#path.slice(0, cut), { recursive: true });
    const file: Record<string, unknown> = { token: this.#token, receipts: this.#receipts };
    if (this.#subscription !== undefined) {
      file.subscription = {
        endpoint: this.#subscription.endpoint,
        keys: this.#subscription.keys,
        at: this.#subscription.at,
      };
    }
    Deno.writeTextFileSync(this.#path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  }
}

/** What a route here is handed: this spike's own state, and the machine's push store for its key. */
export interface SpikeDeps {
  readonly store: SpikeStore;
  readonly pushStore: PushStore;
  /** One line per act, to loomd's stderr. Nothing secret passes through here: no token, no endpoint
   * (its first segment names an account at Apple's or Google's push service), no keys. */
  readonly say: (line: string) => void;
}

/** The payload this spike pushes: the product's shape, plus the token the worker needs to answer on.
 * It rides INSIDE the encrypted record, so the machine can hand it out without handing the token to
 * anyone but the phone that is already subscribed. */
interface SpikePayload extends PushPayload {
  readonly k: string;
}

/** The receipt the worker posts, in the fields this end reads back out of it for a log line. */
function receiptSummary(raw: Record<string, unknown>): string {
  const one = isObject(raw.matchAllDefault) ? raw.matchAllDefault.count : "?";
  const all = isObject(raw.matchAllIncludeUncontrolled)
    ? raw.matchAllIncludeUncontrolled.count
    : "?";
  const visible = typeof raw.visibleCount === "number" ? raw.visibleCount : "?";
  const suppress = raw.wouldSuppress === true ? "yes" : "no";
  return "controlled " + one + ", same-origin " + all + ", visible " + visible +
    " -> the product would " + (suppress === "yes" ? "SUPPRESS" : "SHOW");
}

function jsonRefusal(status: number, sentence: string): Response {
  return Response.json({ error: sentence }, { status });
}

/**
 * THE MACHINE'S HALF OF ONE PUSH. Now, or after `delay` seconds - and the delay is the point of the
 * spike rather than a convenience: a person cannot press a button and be in another app at the same
 * time, so the three states the question asks about (front, behind, gone) all need a push that lands
 * AFTER the press.
 */
async function sendNow(
  deps: SpikeDeps,
  sub: SpikeSubscription,
  vapid: VapidConfig,
  seconds: number,
): Promise<{ status: number; ok: boolean; pruned: boolean }> {
  const payload: SpikePayload = {
    title: "push spike",
    subtitle: Deno.hostname(),
    body: seconds > 0
      ? "pressed " + seconds + "s ago - this landed while the app was elsewhere"
      : "pressed just now, with the app in front",
    tag: "push-spike",
    k: deps.store.token,
  };
  const answer = await pushTo(sub, payload, vapid);
  if (answer.pruned) {
    deps.say("push spike: the service says this subscription is gone (" + answer.status + ")");
  } else if (!answer.ok) {
    deps.say("push spike: the push service answered " + answer.status);
  } else {
    deps.say("push spike: the push service took it (" + answer.status + ")");
  }
  return { status: answer.status, ok: answer.ok, pruned: answer.pruned };
}

/**
 * ONE REQUEST, ONE ANSWER, and `undefined` for a path this spike does not own - the shape every
 * route group in this daemon has (`pushApi`, `consentApi`, `devicesApi`).
 *
 * `url` is handed in rather than re-parsed, because `routes.ts` has already parsed it once and a
 * second parse is a second answer waiting to disagree with the first.
 */
export async function spikeRoute(
  req: Request,
  url: URL,
  deps: SpikeDeps,
): Promise<Response | undefined> {
  const path = url.pathname;
  if (!isSpikePath(path)) return undefined;

  // **THE WORKER'S OWN BYTES ARE NOT A CREDENTIAL, AND ARE SERVED WITHOUT THE TOKEN.** The browser
  // fetches a registration's script itself, and a MEASURED failure is why this branch comes first: the
  // page's `register("/push-spike/sw.js")` was answered 403 by this very check, so the button on the
  // phone would have failed at the one step with no devtools to show why (a headless Chrome run found
  // it in eight seconds). What the worker DOES needs the token, and cannot get one except out of an
  // encrypted push - so the script it runs is public and the receipts are not.
  if (path === SPIKE_SW_PATH) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("the worker is a GET", { status: 405 });
    }
    // `Service-Worker-Allowed` states the scope rather than leaving it to the script's own directory,
    // and `no-cache` is what makes a changed worker land on the next press instead of tomorrow.
    return new Response(SW_SOURCE, {
      headers: {
        "content-type": "text/javascript; charset=utf-8",
        "service-worker-allowed": SPIKE_PAGE_PATH,
        "cache-control": "no-cache",
      },
    });
  }

  // AND THE TOKEN FOR EVERYTHING ELSE, before any branch can do anything: `sameSecret` and not
  // `===`, because the value is compared on a path anybody on the tailnet can retry.
  const given = url.searchParams.get("k") ?? "";
  if (!sameSecret(given, deps.store.token)) {
    return jsonRefusal(
      403,
      "this spike answers only with its token: read it out of " + deps.store.path +
        " (it is the ?k= in the address loomd printed at boot)",
    );
  }

  if (path === SPIKE_MANIFEST_PATH) {
    const manifest = {
      name: "loom push spike",
      short_name: "push spike",
      // THE ADDRESS CARRIES THE TOKEN, so the installed icon opens a page that can talk to the routes.
      start_url: spikeUrlPath(deps.store.token),
      // AND THE SCOPE IS NAMED, not inferred: it is what makes `/push-spike-view/` a navigation OUT of
      // the installed app (iOS opens it in Safari) rather than a route inside it.
      scope: SPIKE_PAGE_PATH,
      display: "standalone",
      background_color: "#0f172a",
      theme_color: "#0f172a",
    };
    return new Response(JSON.stringify(manifest), {
      headers: {
        "content-type": "application/manifest+json",
        "cache-control": "no-cache",
      },
    });
  }

  if (path === SPIKE_PAGE_PATH || path === SPIKE_PREFIX || path === SPIKE_OTHER_PAGE_PATH) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("the page is a GET", { status: 405 });
    }
    const other = path === SPIKE_OTHER_PAGE_PATH;
    // THE PAGE IS THE TOGGLE: a page that cannot subscribe is a page with nothing to press, so the key
    // is minted here if the machine has never had one. The OTHER page never asks - it cannot subscribe.
    let publicKey: string | undefined;
    if (!other) {
      try {
        publicKey = await deps.pushStore.ensureKey();
      } catch (e) {
        publicKey = undefined;
        deps.say("push spike: no VAPID key: " + why(e));
      }
    }
    return new Response(
      pageHtml({
        token: deps.store.token,
        publicKey,
        other,
        subscribed: deps.store.subscription !== undefined,
      }),
      {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      },
    );
  }

  if (path === SPIKE_STATE_PATH) {
    const sub = deps.store.subscription;
    return Response.json({
      machine: {
        on: deps.pushStore.enabled,
        publicKey: deps.pushStore.publicKeyOf(),
        host: Deno.hostname(),
      },
      subscribed: sub === undefined ? null : {
        // THE HOST ALONE: the endpoint's path is a capability at the push service, and nothing on the
        // page needs it. `apple` versus `googleapis` is the one fact worth showing - it says which
        // push service this phone took, and a phone that took FCM is not the iOS path at all.
        service: endpointHost(sub.endpoint),
        at: sub.at,
      },
      receipts: deps.store.receipts,
      now: Date.now(),
    }, { headers: { "cache-control": "no-store" } });
  }

  if (path === SPIKE_SUBSCRIBE_PATH) {
    if (req.method !== "POST") return new Response("subscribe is a POST", { status: 405 });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonRefusal(400, "this route takes the browser's subscription as JSON");
    }
    try {
      const sub = deps.store.addSubscription(body, deps.pushStore.publicKeyOf());
      deps.say("push spike: subscribed, via " + endpointHost(sub.endpoint));
      return Response.json({ ok: true, service: endpointHost(sub.endpoint), at: sub.at });
    } catch (e) {
      return jsonRefusal(400, e instanceof SpikeError ? e.message : why(e));
    }
  }

  if (path === SPIKE_SEND_PATH) {
    if (req.method !== "POST") return new Response("send is a POST", { status: 405 });
    const sub = deps.store.subscription;
    if (sub === undefined) {
      return jsonRefusal(409, "nothing is subscribed yet: press the first button on the page");
    }
    const vapid = deps.pushStore.config.vapid;
    if (vapid === undefined) {
      return jsonRefusal(500, "this machine has no VAPID key, so it cannot sign a push");
    }
    let asked: Record<string, unknown> = {};
    try {
      const body: unknown = await req.json();
      if (isObject(body)) asked = body;
    } catch {
      // A press with no body means "now" - the page always sends one, a curl may not.
    }
    const raw = typeof asked.delay === "number" ? asked.delay : 0;
    const seconds = Math.min(Math.max(Math.round(Number.isFinite(raw) ? raw : 0), 0), 300);
    if (seconds === 0) {
      try {
        const answer = await sendNow(deps, sub, vapid, 0);
        return Response.json(answer);
      } catch (e) {
        deps.say("push spike: the push failed: " + why(e));
        return jsonRefusal(502, "the push could not be sent: " + why(e));
      }
    }
    // A TIMER, AND NOTHING AWAITS IT: the answer is "queued" the moment it is queued, because the
    // person pressing it is about to leave the app and must not be waiting on a button.
    setTimeout(() => {
      sendNow(deps, sub, vapid, seconds).catch((e) =>
        deps.say("push spike: the delayed push failed: " + why(e))
      );
    }, seconds * 1000);
    deps.say("push spike: a push is queued for " + seconds + "s from now");
    return Response.json({ scheduled: seconds });
  }

  if (path === SPIKE_LOG_PATH) {
    if (req.method !== "POST") return new Response("log is a POST", { status: 405 });
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return jsonRefusal(400, "a receipt is JSON, and this was not");
    }
    try {
      const receipt = deps.store.addReceipt(body);
      deps.say("push spike: the worker saw " + receiptSummary(receipt));
      return Response.json({ ok: true, kept: deps.store.receipts.length });
    } catch (e) {
      return jsonRefusal(400, e instanceof SpikeError ? e.message : why(e));
    }
  }

  return undefined;
}

/**
 * The worker, as bytes, served at `/push-spike/sw.js`.
 *
 * IT IS A STRING RATHER THAN A FILE for the reason `relay/peer/sw_source.ts` gives: a compiled loomd
 * carries its module graph and not the checkout beside it, so a path next to the binary is not a
 * thing that exists. And it is RUN by a test (`tests/loomd_push_spike_test.ts` evaluates it against a
 * fake `self`, a fake `clients` and a fake `fetch`), so the five lines the product would keep are
 * measured rather than read.
 *
 * NO `fetch` HANDLER, ON PURPOSE: this worker caches nothing and carries nothing, so registering it
 * cannot affect a page it does not own.
 */
export const SW_SOURCE = [
  "// THE SPIKE'S SERVICE WORKER (card t20261027-035613-3b36), at /push-spike/sw.js, scope",
  "// /push-spike/. Its whole job is to answer one question at push time: which clients can it see,",
  "// and does any of them say it is visible? The answer goes three places - the banner's own body,",
  "// the machine's log, and the machine's state file - because a phone with no devtools can only",
  "// read what it is shown.",
  'self.addEventListener("install", function () {',
  "  // A worker that waits for every tab to close cannot receive the push a person is waiting for.",
  "  self.skipWaiting();",
  "});",
  "",
  'self.addEventListener("activate", function (event) {',
  "  event.waitUntil(self.clients.claim());",
  "});",
  "",
  "// The product's rule, in the shape the product would use it: a client that says it is visible means",
  "// the person is already looking, and a banner over that is noise.",
  "function visible(clients) {",
  "  var out = [];",
  "  for (var i = 0; i < clients.length; i++) {",
  '    if (clients[i].visibilityState === "visible") out.push(clients[i]);',
  "  }",
  "  return out;",
  "}",
  "",
  "function describe(client) {",
  "  return {",
  "    url: client.url,",
  "    visibilityState: client.visibilityState,",
  "    focused: client.focused,",
  "  };",
  "}",
  "",
  'self.addEventListener("push", function (event) {',
  "  var payload = null;",
  "  var bytes = 0;",
  "  if (event.data) {",
  "    bytes = event.data.byteLength;",
  "    try {",
  "      payload = event.data.json();",
  "    } catch (error) {",
  '      payload = { title: "push received", body: event.data.text() };',
  "    }",
  "  }",
  "  event.waitUntil((async function () {",
  "    // BOTH QUESTIONS, and the difference between them is the whole spike. The FIRST is the API",
  "    // without includeUncontrolled: it answers ONLY the clients this worker controls, and the",
  "    // product's worker does not control its page (a narrow scope, a page elsewhere on the origin).",
  "    // The SECOND is the same origin including clients this worker does NOT control - which is what",
  "    // the product would have to rely on.",
  "    var controlled = [];",
  "    var everyone = [];",
  "    var failure = null;",
  "    try {",
  '      var mine = await self.clients.matchAll({ type: "window" });',
  "      for (var i = 0; i < mine.length; i++) controlled.push(describe(mine[i]));",
  "      var all = await self.clients.matchAll({",
  '        type: "window",',
  "        includeUncontrolled: true,",
  "      });",
  "      for (var j = 0; j < all.length; j++) everyone.push(describe(all[j]));",
  "    } catch (error) {",
  "      failure = error && error.message ? error.message : String(error);",
  "    }",
  "    var seen = visible(everyone).length;",
  '    var summary = "controlled " + controlled.length +',
  '      ", same-origin " + everyone.length +',
  '      ", visible " + seen +',
  '      (everyone.length === 0 ? " (no clients at all)" : " (" + everyone.map(function (c) {',
  '        return (c.visibilityState || "?") + (c.focused ? "*" : "");',
  '      }).join(" ") + ")");',
  "    var receipt = {",
  "      at: Date.now(),",
  "      bytes: bytes,",
  "      payload: payload,",
  "      scope: self.registration.scope,",
  '      worker: self.registration.active ? self.registration.active.scriptURL : "not active yet",',
  '      permission: typeof Notification !== "undefined" ? Notification.permission : "no Notification",',
  "      matchAllDefault: { count: controlled.length, clients: controlled },",
  "      matchAllIncludeUncontrolled: { count: everyone.length, clients: everyone },",
  "      visibleCount: seen,",
  "      wouldSuppress: seen > 0,",
  "      failure: failure,",
  "    };",
  "    // THE BANNER ALWAYS SHOWS (8733's measured rule: iOS REVOKES the subscription of a worker that",
  "    // accepts a push and shows nothing), and its body IS the answer, so it can be read off the lock",
  "    // screen when the app is behind or gone.",
  '    await self.registration.showNotification((payload && payload.title) || "push spike", {',
  "      body: summary,",
  '      tag: "push-spike",',
  '      data: { url: "/push-spike/" },',
  "    });",
  "    // AND THE RECEIPT, because the banner is what a person reads once and the machine is what the",
  "    // card gets judged on. The token rides in the payload: the worker has no other way to hold one,",
  "    // and a push with no token is a push this spike did not send.",
  "    try {",
  '      await fetch("/push-spike/log?k=" + encodeURIComponent((payload && payload.k) || ""), {',
  '        method: "POST",',
  '        headers: { "content-type": "application/json" },',
  "        body: JSON.stringify(receipt),",
  "      });",
  "    } catch (error) {",
  "      // A receipt that cannot be delivered must not make the push look undelivered.",
  "    }",
  "  })());",
  "});",
  "",
  'self.addEventListener("notificationclick", function (event) {',
  "  event.notification.close();",
  "  event.waitUntil((async function () {",
  "    // THE SAME QUESTION AGAIN, unasked: a click's matchAll (with includeUncontrolled) is the other",
  "    // place the product would need to see a page it does not control, and this spike measures it",
  "    // for the price of five lines.",
  '    var all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });',
  "    for (var i = 0; i < all.length; i++) {",
  '      if (all[i].url.indexOf("/push-spike") !== -1 && "focus" in all[i]) return all[i].focus();',
  "    }",
  '    return self.clients.openWindow("/push-spike/");',
  "  })());",
  "});",
  "",
].join("\n");

/**
 * THE PAGE. Server-rendered rather than a file for the same reason the worker is a string, and with
 * the token and the public key INLINED: the permission prompt must be the FIRST thing a click does
 * (8733's measured rule - iOS ignores one that arrives after an await), so nothing may be fetched
 * before it.
 */
export function pageHtml(opts: {
  readonly token: string;
  readonly publicKey: string | undefined;
  readonly other: boolean;
  readonly subscribed: boolean;
}): string {
  // `null` AND NOT AN EMPTY STRING: "var PUBLIC_KEY = ;" is a script that does not parse, and a page
  // that renders blank on a phone has no devtools to explain itself with.
  const key = opts.publicKey === undefined ? "null" : JSON.stringify(opts.publicKey);
  const otherUrl = SPIKE_OTHER_PAGE_PATH + "?k=" + encodeURIComponent(opts.token);
  const title = opts.other ? "push spike - outside the worker's scope" : "loom push spike";
  const todo = opts.other
    ? [
      "<h2>You are on the page OUTSIDE the worker's scope</h2>",
      '<p class="small">This page is the same origin as the spike and NOT inside the worker\'s',
      "scope (`/push-spike/`). That is the product's own arrangement: its worker's scope is narrow",
      "and the page a person looks at is somewhere else. The worker cannot control this page, so it",
      "can only see it by asking for <code>includeUncontrolled</code>. <b>Keep this page in front</b>",
      "and the push queued from the app will land here - the receipt below says whether the worker",
      "saw it, and what it said about being visible.</p>",
    ]
    : [
      "<h2>What to do - four experiments, in order</h2>",
      '<ol class="small">',
      "<li><b>In front.</b> With this app open, press <b>2</b>. The banner should say",
      "<i>same-origin 1, visible 1</i>; the receipt should say the product WOULD SUPPRESS.</li>",
      "<li><b>Behind.</b> Press <b>3</b>, then press the Home button. The banner lands with the app",
      "behind it: expect <i>visible 0</i>.</li>",
      "<li><b>Gone.</b> Press <b>3</b>, then swipe this app away from the app switcher. Expect",
      "<i>controlled 0, same-origin 0</i>.</li>",
      `<li><b>Outside the worker's scope.</b> Press <b>3</b>, then tap <a href="${otherUrl}">`,
      "this page</a> - it opens in Safari because it is outside the app's scope - and keep it in",
      "front. The receipt is the one that decides the card: <i>same-origin 1, visible 1</i> means the",
      "worker CAN see a page it does not control and the heartbeat can go.</li>",
      "</ol>",
    ];
  return [
    head(title),
    '<link rel="manifest" href="' + SPIKE_MANIFEST_PATH + "?k=" +
    encodeURIComponent(opts.token) + '">',
    '<link rel="apple-touch-icon" href="https://loombot.ai/apple-touch-icon.png">',
    '<meta name="apple-mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-title" content="push spike">',
    "<style>",
    ":root { color-scheme: dark }",
    "body { margin: 0; padding: 20px 18px 60px; font: 16px/1.5 -apple-system, system-ui, sans-serif;",
    "  background: #0f172a; color: #e2e8f0 }",
    "h1 { font-size: 20px; margin: 0 0 4px }",
    "h2 { font-size: 15px; margin: 26px 0 6px; color: #cbd5e1 }",
    "p { margin: 10px 0 }",
    "button { font: inherit; padding: 14px 16px; border: 0; border-radius: 10px; background: #38bdf8;",
    "  color: #04141f; font-weight: 600; width: 100%; margin: 6px 0 }",
    "button[disabled] { background: #334155; color: #94a3b8 }",
    "ol { padding-left: 22px } li { margin: 8px 0 }",
    "pre { background: #111c33; padding: 10px; border-radius: 8px; overflow-x: auto; font-size: 12px;",
    "  white-space: pre-wrap; word-break: break-all; margin: 6px 0 }",
    ".small { font-size: 13px; color: #94a3b8 }",
    ".ok { color: #4ade80 } .bad { color: #f87171 } .warn { color: #fbbf24 }",
    "details { margin: 6px 0 } summary { font-size: 13px; color: #93c5fd }",
    "code { font-size: 12px }",
    "</style>",
    "</head>",
    "<body>",
    "<h1>" + title + "</h1>",
    '<p class="small" id="where">' + (opts.subscribed ? "subscribed" : "not subscribed yet") +
    " - reading the machine...</p>",
    opts.other ? "" : [
      '<button id="on">1 &middot; Turn on notifications and subscribe</button>',
      '<button id="now">2 &middot; Push now (this app in front)</button>',
      '<button id="soon">3 &middot; Push in 20 seconds</button>',
    ].join("\n"),
    '<p class="small" id="say"></p>',
    todo.join("\n"),
    '<h2>Receipts <span class="small">(newest first, what the worker could see)</span></h2>',
    '<div id="list" class="small">none yet</div>',
    "<script>",
    "// THE TOKEN AND THE PUBLIC KEY ARE THE PAGE'S, INLINED: nothing is fetched before the",
    "// permission prompt, because iOS ignores a prompt that arrives after an await.",
    "var K = " + JSON.stringify(opts.token) + ";",
    "var PUBLIC_KEY = " + key + ";",
    "var OTHER = " + (opts.other ? "true" : "false") + ";",
    "function el(id) { return document.getElementById(id); }",
    "function show(text, kind) {",
    '  el("say").textContent = text || "";',
    '  el("say").className = "small" + (kind ? " " + kind : "");',
    "}",
    "function decodeKey(text) {",
    '  var padded = text.replace(/-/g, "+").replace(/_/g, "/");',
    '  while (padded.length % 4 !== 0) padded += "=";',
    "  var raw = atob(padded);",
    "  var out = new Uint8Array(raw.length);",
    "  for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);",
    "  return out;",
    "}",
    "function clock(at) {",
    "  try { return new Date(at).toLocaleTimeString(); } catch (error) { return String(at); }",
    "}",
    "function summary(receipt) {",
    '  var mine = receipt.matchAllDefault || { count: "?" };',
    '  var all = receipt.matchAllIncludeUncontrolled || { count: "?" };',
    "  return [",
    '    "controlled " + mine.count,',
    '    "same-origin " + all.count,',
    '    "visible " + (typeof receipt.visibleCount === "number" ? receipt.visibleCount : "?"),',
    '  ].join(" / ");',
    "}",
    "function paint(receipts) {",
    '  var list = el("list");',
    "  if (!receipts || receipts.length === 0) {",
    '    list.textContent = "no receipt has arrived yet - the worker posts one the moment it is pushed";',
    "    return;",
    "  }",
    '  list.innerHTML = "";',
    "  for (var i = receipts.length - 1; i >= 0; i--) {",
    "    var receipt = receipts[i];",
    '    var box = document.createElement("div");',
    '    var verdict = receipt.wouldSuppress === true ? "SUPPRESS" : "SHOW";',
    '    var colour = receipt.wouldSuppress === true ? "ok" : "warn";',
    '    box.innerHTML = "";',
    '    var head = document.createElement("p");',
    '    head.className = "small";',
    "    head.appendChild(document.createTextNode(",
    '      clock(receipt.at) + " - " + summary(receipt) + " - the product would "',
    "    ));",
    '    var mark = document.createElement("b");',
    "    mark.className = colour;",
    "    mark.textContent = verdict;",
    "    head.appendChild(mark);",
    "    box.appendChild(head);",
    '    var det = document.createElement("details");',
    '    var sum = document.createElement("summary");',
    '    var caption = "the whole receipt (scope " + (receipt.scope || "?") +',
    '      ", permission " + (receipt.permission || "?") +',
    '      ", " + (receipt.bytes || 0) + " bytes)";',
    "    sum.textContent = caption;",
    "    det.appendChild(sum);",
    '    var pre = document.createElement("pre");',
    "    pre.textContent = JSON.stringify(receipt, null, 2);",
    "    det.appendChild(pre);",
    "    box.appendChild(det);",
    "    list.appendChild(box);",
    "  }",
    "}",
    "async function state() {",
    '  var answer = await fetch("/push-spike/state?k=" + K, { cache: "no-store" });',
    "  return await answer.json();",
    "}",
    "async function refresh() {",
    "  try {",
    "    var now = await state();",
    "    paint(now.receipts);",
    "    var where = [];",
    '    where.push(now.subscribed ? ("subscribed via " + now.subscribed.service) : "not subscribed yet");',
    '    where.push("machine " + now.machine.host + (now.machine.on ? "" : " (notifications off in the product)"));',
    "    if (!OTHER) {",
    "      where.push(navigator.serviceWorker && navigator.serviceWorker.controller ?",
    '        "controlled by a worker" : "no worker controls this page yet");',
    "    } else {",
    '      where.push("this page is OUTSIDE the worker\'s scope: " +',
    '        (navigator.serviceWorker && navigator.serviceWorker.controller ? "CONTROLLED (wrong!)" : "not controlled (right)"));',
    "    }",
    '    el("where").textContent = where.join(" - ");',
    "  } catch (error) {",
    '    el("where").textContent = "cannot read the machine: " + (error && error.message ? error.message : error);',
    "  }",
    "}",
    "if (!OTHER) {",
    '  el("on").addEventListener("click", async function () {',
    '    el("on").disabled = true;',
    "    try {",
    '      if (!("serviceWorker" in navigator)) return show("no service worker in this browser", "bad");',
    '      if (!("PushManager" in window)) {',
    '        return show("no PushManager: iOS pushes only to an app added to the Home Screen (16.4+)", "bad");',
    "      }",
    '      if (!PUBLIC_KEY) return show("this machine has no VAPID key, so nothing can subscribe", "bad");',
    "      // FIRST, AND BEFORE ANY AWAIT: iOS ignores a permission request that arrives after one.",
    "      var permission = await Notification.requestPermission();",
    '      show("permission: " + permission);',
    '      if (permission !== "granted") return show("permission was not granted (" + permission + ")", "bad");',
    '      var registration = await navigator.serviceWorker.register("/push-spike/sw.js", {',
    '        scope: "/push-spike/",',
    '        updateViaCache: "none",',
    "      });",
    "      await navigator.serviceWorker.ready;",
    "      var subscription = await registration.pushManager.getSubscription();",
    "      if (subscription === null) {",
    "        subscription = await registration.pushManager.subscribe({",
    "          userVisibleOnly: true,",
    "          applicationServerKey: decodeKey(PUBLIC_KEY),",
    "        });",
    "      }",
    '      var answer = await fetch("/push-spike/subscribe?k=" + K, {',
    '        method: "POST",',
    '        headers: { "content-type": "application/json" },',
    "        body: JSON.stringify(Object.assign({ applicationServerKey: PUBLIC_KEY }, subscription.toJSON())),",
    "      });",
    "      var said = await answer.json();",
    '      if (said.error) return show("refused: " + said.error, "bad");',
    '      show("subscribed via " + said.service + " - press 2 next", "ok");',
    "      refresh();",
    "    } catch (error) {",
    '      show("failed: " + (error && error.message ? error.message : error), "bad");',
    "    } finally {",
    '      el("on").disabled = false;',
    "    }",
    "  });",
    "  async function push(delay) {",
    "    try {",
    '      var answer = await fetch("/push-spike/send?k=" + K, {',
    '        method: "POST",',
    '        headers: { "content-type": "application/json" },',
    "        body: JSON.stringify({ delay: delay }),",
    "      });",
    "      var said = await answer.json();",
    '      if (said.error) return show("refused: " + said.error, "bad");',
    '      if (typeof said.scheduled === "number") {',
    '        return show("queued: a push in " + said.scheduled +',
    '          "s - now press the Home button, or swipe the app away", "warn");',
    "      }",
    '      show("the push service said " + said.status + (said.ok ? "" : " (not delivered)"),',
    '        said.ok ? "ok" : "bad");',
    "      setTimeout(refresh, 1500);",
    "    } catch (error) {",
    '      show("failed: " + (error && error.message ? error.message : error), "bad");',
    "    }",
    "  }",
    '  el("now").addEventListener("click", function () { push(0); });',
    '  el("soon").addEventListener("click", function () { push(20); });',
    "}",
    "refresh();",
    "// THE PAGE REFRESHES ITS OWN RECEIPTS while it is being looked at, and only then: a spike must not",
    "// be the thing that makes a leap of its own (the product's whole question is about visibility).",
    'setInterval(function () { if (document.visibilityState === "visible") refresh(); }, 2500);',
    'document.addEventListener("visibilitychange", refresh);',
    "</script>",
    "</body>",
    "</html>",
  ].join("\n");
}
