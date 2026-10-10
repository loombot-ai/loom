// THE PAGE'S OWN SCRIPT: the only part of the phone client that knows there is a browser.
//
// Everything below it is protocol and policy - `relay/peer.ts` (the link), `relay/peer_http.ts` (one stream,
// one HTTP exchange), `relay/peer_key.ts` (where the key lives) - and every one of those files runs in a test
// with no DOM at all. This file is where the browser's own ideas are met, and there are exactly five:
//
//   1. GLOBALS. `document`, `indexedDB`, `location`, `sessionStorage`, `fetch`, `WebSocket`, `setTimeout`.
//      They are read HERE and nowhere else, which is what lets the rest of the client be tested without a
//      browser and this file be tested with a fake one (`tests/relay_peer_page_test.ts` runs these very
//      bytes with `new Function` and injected globals).
//   2. THE HAND-OFF. The panel is fetched over the tunnel as an ordinary HTTP exchange and written into the
//      document. `document.write` is not a hack here, it is the property the whole thing rests on: it
//      REPLACES the page while keeping the JavaScript realm, so the shims installed below survive into
//      loomd's own page - which then believes it is talking to a server.
//   3. THE SHIMS. `window.fetch`, `window.WebSocket` and same-origin link clicks go over the tunnel. Anything
//      else is left alone: a request or a socket to another origin is not ours to carry. The WebSocket is
//      the one that is not a rewrite of a call: the browser owns a real socket's handshake, so the page's
//      `new WebSocket("/ws")` is answered by a class of ours that does the handshake itself, as one upgrade
//      exchange on the tunnel (`relay/peer_ws.ts`), and the tunnel's OWN socket to the relay is dialled with
//      the real class, captured before the global is replaced.
//   4. THE WORKER. A page written into the document names URLs, and the browser fetches them from the relay's
//      origin, which knows nothing about loomd. `sw.ts` answers those requests by asking a window that holds the
//      tunnel - this one - and this file is that window's half: it registers the worker, waits for it to control
//      the page, and answers `hold?` and request messages down the tunnel.
//   5. HONESTY. Every state the link can be in has a sentence on the screen, and a drop is never silent.
//      A phone that slept must not look like a phone that is working.
import { type KeyStoreFactory } from "../peer_key.ts";
import { admissionProtocols, admissionToken } from "../admission.ts";
import { idMismatch } from "../device_url.ts";
import { browserAead, browserKeyFromTranscript } from "../peer_crypto.ts";
import { PeerClient, peerSessions, type PeerStatus, webSocketTransport } from "../peer.ts";
import { type OpenedStream } from "../stream.ts";
import { PeerHttp, PeerTunnelError, toResponse, type TunnelResponse } from "../peer_http.ts";
import { tunnelWebSocket } from "../peer_ws.ts";
import { WORKER_BUILD } from "./build_id.ts";
import {
  decodeKey,
  PairingError,
  parsePairing,
  readPairing,
  type RelayPairing,
  savePairing,
} from "../peer_key.ts";
import type { LoomDocument, LoomElement, LoomEvent, LoomLocation, LoomStorage } from "./dom.ts";

/**
 * THE FIVE GLOBALS THIS PAGE RUNS ON, declared here and nowhere else.
 *
 * `declare const` and not `globalThis.document`: the tests run these very bytes through `new Function` with
 * `document`, `indexedDB`, `location`, `sessionStorage` and `setTimeout` INJECTED as parameters, so the
 * identifiers have to be resolved from the enclosing scope at run time. That is also why the fake DOM can be
 * per-test with nothing global touched - the same trick `tests/pairing_page_script_test.ts` uses.
 */
declare const document: LoomDocument;
declare const location: LoomLocation;
declare const sessionStorage: LoomStorage;
declare const history: {
  pushState(data: unknown, title: string, url: string): void;
  replaceState(data: unknown, title: string, url: string): void;
};
declare const indexedDB: KeyStoreFactory | undefined;

/** How often the link is driven. A second is the granularity of both the heartbeat and the retry. */
export const TICK_MS = 1000;

/** Where loomd says an unpaired browser should go, and where a 401 sends this page (see `loadPanel`). */
const PAIR_PATH = "/pairing";

/** A device that answers with a redirect chain longer than this is a loop, and the page says so. */
const MAX_REDIRECTS = 5;

/** Where the tunnel's session cookie lives. sessionStorage: it dies with the tab, and never reaches a URL. */
const SESSION_KEY = "loom-relay-cookie";

/** The path the panel is at, and what a link with no path means. */
const HOME = "/";

interface Page {
  readonly status: LoomElement | null;
  readonly form: LoomElement | null;
  readonly keyField: LoomElement | null;
  readonly note: LoomElement | null;
  readonly limits: LoomElement | null;
}

function look(): Page {
  return {
    status: document.getElementById("loom-status"),
    form: document.getElementById("loom-form"),
    keyField: document.getElementById("loom-key"),
    note: document.getElementById("loom-note"),
    limits: document.getElementById("loom-limits"),
  };
}

/**
 * WHAT THIS BROWSER CANNOT DO, in its own line under the status. It is not the status line because the ticker
 * rewrites that every second, and it is not the form's note because a bad paste replaces that: this one is
 * written when the problem is found and nothing else touches it.
 */
function limit(text: string): void {
  const limits = look().limits;
  if (limits !== null) limits.textContent = text;
}

function say(text: string, bad = false): void {
  const page = look();
  if (page.status !== null) {
    page.status.textContent = text;
    page.status.className = bad ? "bad" : "";
  }
}

// --- the browser's five globals, once ---------------------------------------------------------------

/** `window` is not a name in a module scope, so the shims are installed through `globalThis`. */
function globals(): Record<string, unknown> {
  return globalThis as unknown as Record<string, unknown>;
}

/** The one line the whole page is honest through, and it is derived from the client's own state machine. */
export function statusLine(status: PeerStatus, name: string): string {
  switch (status.phase) {
    case "offline":
      return "Starting…";
    case "dialing":
      return "Reaching " + name + "…";
    case "handshaking":
      return "Connected to " + name + ", waiting for it to say hello…";
    case "ready":
      return "Connected to " + name;
    case "waiting": {
      const secs = Math.max(1, Math.round(status.retryInMs / 1000));
      return "The link dropped (" + (status.why ?? "no reason given") + "). Trying again in " +
        secs +
        "s…";
    }
    case "stopped":
      return "Stopped.";
  }
}

// --- the tunnel's cookie, kept out of the browser's jar ---------------------------------------------

/**
 * THE SESSION, IN MEMORY AND IN sessionStorage - and never in a cookie the browser jar owns.
 *
 * A relayed answer's `Set-Cookie` cannot be installed by JavaScript (HttpOnly is the point of it), so the
 * shim keeps the value itself and puts it back on every tunnelled request. sessionStorage is what makes a
 * reload work - and a reload is not optional, because the door answers an unauthenticated navigation with a
 * REDIRECT to its pairing page, and a browser following that redirect reloads this page. It dies with the
 * tab, it is never in a URL, and it is not localStorage: a credential for a phone that was left on a table
 * should not outlive the tab.
 */
function cookieJar(): {
  header: () => string;
  absorb: (headers: Readonly<Record<string, string>>) => void;
} {
  const read = (): Record<string, string> => {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw === null) return {};
      const parsed: unknown = JSON.parse(raw);
      return parsed !== null && typeof parsed === "object"
        ? (parsed as Record<string, string>)
        : {};
    } catch {
      return {};
    }
  };
  const held = read();
  const keep = (): void => {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(held));
    } catch {
      // A browser with no sessionStorage (a locked-down private window) still works for this page's life.
    }
  };
  return {
    header: () => Object.entries(held).map(([name, value]) => name + "=" + value).join("; "),
    absorb: (headers) => {
      // THE DEVICE SIDE JOINS MULTIPLE `set-cookie` VALUES WITH ", ", which is what `Object.fromEntries` does
      // to a header list - lossy in general (`Expires` holds a comma) and exact for the one cookie this door
      // sets, which is `NAME=value; Max-Age=...; Path=/; ...` with no comma of its own.
      const raw = headers["set-cookie"];
      if (raw === undefined) return;
      for (const one of raw.split(", ")) {
        const pair = one.split(";")[0] ?? "";
        const at = pair.indexOf("=");
        if (at <= 0) continue;
        held[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
        keep();
      }
    },
  };
}

// --- the tunnel's own fetch -------------------------------------------------------------------------

/**
 * WHERE A TUNNELLED REQUEST SAYS IT CAME FROM, which is THE RELAY'S HOST.
 *
 * `loomd/auth.ts` refuses a request whose `Origin` names neither its `Host` nor a name it was told about, and
 * the name it was told about is the relay's host out of the device's own `relay.url`
 * (`loomd/serve.ts` pushes it into `publicHosts`). A relayed request arrives over loopback, so its Host is
 * `127.0.0.1:<port>` and this header is the ONLY thing that can carry the marker - which is what
 * `relay/door.ts` means by calling the relay "another door with a proxy marker on it".
 *
 * It is derived from the SAME url the socket dialled, so there is one source of truth for what the relay is
 * called.
 */
export function relayOrigin(url: string): string {
  const parsed = new URL(url);
  const scheme = parsed.protocol === "wss:" ? "https:" : "http:";
  // ONE SHAPE, AND THE NAME IS THE HOST. The relay serves every device from ONE name - `relay.loombot.dev` -
  // with the device id in the path (`relay/worker/routing.ts` says why: a certificate covers `*.loombot.dev`
  // and nothing two levels below it, so `relay.loombot.dev/d/<id>/...` is the shape that can actually be
  // reached). The name is therefore the parsed host, exactly as it arrived, and nothing is rebuilt: a name
  // this end invented would be a name nobody serves.
  //
  // There is nothing else to decide: the device id is in the path of every real request, so the scheme is
  // the only thing left to derive.
  return scheme + "//" + parsed.host;
}

/**
 * THE URL THIS END DIALS, WHICH IS NOT THE URL A PERSON PASTES.
 *
 * The line a person has is the one in their own `~/.loom/config.json`, and that line is the DEVICE's:
 * `wss://relay.loombot.dev/d/<deviceId>/device`. A phone that dialled it VERBATIM would be knocking on the
 * device's door: it would take the device's place and close the real device's connection, which is the
 * one thing a phone must never do.
 *
 * So the ONE segment that means "the device dials out" is rewritten to the peer path, and everything else -
 * host, device id, scheme - is left exactly as it came. A line that is already a peer line is returned
 * untouched, because the fix must not depend on the caller knowing which kind it has.
 */
export function peerUrl(url: string): string {
  const parsed = new URL(url);
  if (!parsed.pathname.endsWith("/" + DEVICE_SEGMENT)) return url;
  parsed.pathname = parsed.pathname.slice(0, -DEVICE_SEGMENT.length) + PEER_SEGMENT;
  return parsed.toString();
}

/** The path segment the relay reads as "this is the device's own dial-out" (`routing.ts` DEVICE_PATH). */
const DEVICE_SEGMENT = "device";

/** Every other path is a peer, and this is the one the phone uses. */
const PEER_SEGMENT = "panel";

/** What one request is, once the browser's own rules have made it concrete. */
interface Outgoing {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array | null;
}

/**
 * A `fetch` CALL, READ THE WAY THE BROWSER WOULD READ IT.
 *
 * The page hands `fetch` whatever it has: a string, a `File` it was given by a picker, a `FormData`, a
 * `URLSearchParams`, a typed array, or a whole `Request`. The browser turns every one of those into a method,
 * headers and bytes by rules of its own - a `Blob`'s `type` becomes the `Content-Type`, a `FormData` gets a
 * multipart boundary, a `URLSearchParams` is form-encoded - and a table of those rules written here would be
 * a second copy that is wrong about one of them. So the request is built BY the platform and read back:
 * `new Request` does the normalising, `arrayBuffer()` does the reading. (A phone that could not attach an
 * image was this file saying "text and byte bodies, and that is neither" about a `File`.)
 *
 * The browser also drops the headers a page may not set (`cookie`, `origin`, `host`), which is right: the
 * tunnel supplies its own.
 */
async function outgoing(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  url: URL,
): Promise<Outgoing> {
  const request = new Request(
    typeof input === "string" || input instanceof URL ? url.href : input,
    init,
  );
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    headers[name.toLowerCase()] = value;
  });
  const body = request.body === null ? null : new Uint8Array(await request.arrayBuffer());
  return { method: request.method.toUpperCase(), headers, body };
}

/**
 * One hop, and the redirects followed by hand: the tunnel is the network, so nobody else will follow them.
 * `follow` is false for the service worker's requests, whose redirects are the BROWSER's to follow - a
 * navigation that is told to go elsewhere must change its own URL, which no answer built here could do.
 */
async function ask(
  tunnel: PeerHttp,
  sent: Outgoing,
  target: string,
  origin: string,
  cookie: string,
  follow = true,
): Promise<TunnelResponse & { readonly landed: string }> {
  let method = sent.method;
  let body = sent.body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers: Record<string, string> = { ...sent.headers, origin };
    if (cookie !== "") headers.cookie = cookie;
    const answer = await tunnel.request({ method, target, headers, body });
    const where = answer.headers["location"];
    if (!follow || ![301, 302, 303, 307, 308].includes(answer.status) || where === undefined) {
      return { ...answer, landed: target };
    }
    // The answer is not going to be read; giving the stream up is what keeps the link from holding bytes
    // nobody wants.
    void answer.body.cancel().catch(() => {});
    if (!where.startsWith("/")) {
      throw new PairingError("the door redirected off this device: " + where);
    }
    target = where;
    if (answer.status === 303) {
      method = "GET";
      body = null;
    }
  }
  throw new PairingError("that request redirected more than " + MAX_REDIRECTS + " times.");
}

/**
 * THE THREE THINGS THE SHIMS AND THE PAGE SHARE: the link, the tunnel over it, and where they point.
 *
 * One object rather than three arguments, because `installFetchShim` is installed ONCE and has to read the
 * CURRENT link out of it: a reconnect replaces the client's socket underneath, not the shim.
 */
interface Tunnel {
  client: PeerClient | null;
  tunnel: PeerHttp;
  origin: string;
  jar: ReturnType<typeof cookieJar>;
  /**
   * THE PAGE CURRENTLY WRITTEN INTO THE DOCUMENT, or null while there is none.
   *
   * It is not bookkeeping, it is the difference between a page and a page that reloads itself once a second:
   * the ticker drives the link and is the only thing that can notice the link came back, so without this it
   * would re-fetch and re-write the same page on every tick. A load that FAILS leaves it alone, which is what
   * makes the retry happen by itself.
   */
  showing: string | null;
  /**
   * HOW MANY DOCUMENTS THIS SHELL HAS WRITTEN, and how many times the address moved without it. Both are
   * said on the page it writes (see `loadPanel`) rather than kept here: a phone's evidence has to be on
   * the screen, because a phone has no console.
   */
  writes: number;
  /** Times the address bar moved and this shell did NOT move it: a page labelling itself, never a load. */
  relabels: number;
  /** True once a service worker controls this page: until then a script the written page loads would go to the relay. */
  worker: boolean;
  /** Why this browser cannot show a page at all, or null. The ticker redraws the status line every second, so it has to know. */
  unavailable: string | null;
  /** True once a request the written page is built from failed for good; cleared when a page is written. */
  lostMidLoad: boolean;
  /**
   * HOW MANY TIMES THE WRITTEN PAGE'S OWN SCRIPT HAS CALLED `fetch` (see the fetch shim).
   *
   * This is the shell's one liveness signal for the page it wrote, and it is deliberately the PAGE's calls and
   * not the tunnel's traffic: the browser loads a page's own files itself (through the service worker, see
   * `answerWorker`) and may take them from its HTTP cache without asking anything, so "the tunnel carried a
   * request" is not the same statement as "the page's script is running". Every page loomd serves polls the
   * panel with `fetch` (its own script, on a 3s timer), so a written page that has not called this once is a
   * page whose script never started.
   */
  pageFetches: number;
  /** `pageFetches` as of the last write, and how many ticks in a row it has not moved. */
  quietAt: number;
  quietTicks: number;
  /** How many times this shell has written a page again because it never came alive, and whether it gave up. */
  inertTries: number;
  inertGaveUp: boolean;
}

/**
 * THE SHIM. Installed once, before the panel is written into the document, and reading the CURRENT tunnel
 * out of a holder so a reconnect does not need it reinstalled.
 */
function installFetchShim(held: Tunnel): void {
  const real = globals()["fetch"] as typeof fetch;
  const shimmed = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : (input as Request).url,
      location.href,
    );
    if (url.origin !== location.origin) return await real(input as RequestInfo, init);
    // THE PAGE IS ALIVE: something ON the page called `fetch`, which only the page's own script does (the shell
    // asks the tunnel directly). See `Tunnel.pageFetches` and the ticker's quiet guard.
    held.pageFetches++;
    const target = url.pathname + url.search;
    // READ ONCE, BEFORE THE RETRY: a body that is a stream or a `Request` can be consumed a single time, and
    // the second attempt must send the same bytes the first one did.
    const answer = await exchange(held, await outgoing(input, init, url), target, true);
    return toResponse(answer);
  };
  globals()["fetch"] = shimmed;
}

/**
 * HOW MANY TIMES A REQUEST THAT LOST ITS LINK BEFORE ANY ANSWER IS ASKED AGAIN. A drop closes every browser and
 * the device's own redial can replace the new socket a moment later, so two drops can land inside one page
 * load, and the browser does not retry a module import ("Importing a module script failed") the way it keeps
 * a page waiting: a request that gave up after one retry fails the whole app. Each retry waits for a
 * handshaken link first, so the bound counts drops, not seconds; a body that was already half delivered is not
 * retried at all (`peer_http.ts`).
 */
const RETRIES = 3;

/**
 * ONE REQUEST, ASKED OF THE DEVICE, for the fetch shim and the service worker alike. The answer comes back
 * without its `set-cookie`: the jar has absorbed it, and nothing else may see a credential.
 */
async function exchange(
  held: Tunnel,
  sent: Outgoing,
  target: string,
  follow: boolean,
): Promise<TunnelResponse> {
  // READ ONCE, BEFORE THE RETRY: the caller has already turned its body into bytes, so the second attempt
  // sends the same ones the first did.
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    // A REQUEST MADE WHILE THE LINK IS DOWN WAITS FOR IT rather than failing the page: that is what makes
    // the panel's poll recover by itself after a phone has slept, and it is why the wait is on the CLIENT
    // (which knows when a new link is handshaken) rather than on the tunnel (which knows only that it has
    // none). The wait ends when a link exists - the backoff keeps dialing for as long as the page is open.
    if (held.client !== null && !held.client.ready) await held.client.whenReady();
    try {
      const answer = await ask(held.tunnel, sent, target, held.origin, held.jar.header(), follow);
      held.jar.absorb(answer.headers);
      const headers = { ...answer.headers };
      delete headers["set-cookie"];
      return { status: answer.status, headers, body: answer.body };
    } catch (err) {
      if (err instanceof PeerTunnelError && err.retryable && attempt < RETRIES) continue;
      throw err;
    }
  }
  throw new PeerTunnelError("the tunnel could not carry " + target, true);
}

/**
 * THE SOCKET SHIM. A same-origin WebSocket is carried by the tunnel and every other one is the browser's own.
 *
 * `real` is the class the page had BEFORE this replaced it, and it is passed in rather than read here because
 * the tunnel's own link to the relay is a real socket too: the moment the global is the shim, `new WebSocket`
 * means "ask the tunnel", and the tunnel cannot be asked to dial itself.
 *
 * A socket opened while the link is down WAITS for it, for the reason the fetch shim does: the panel's own
 * reconnect then lands on a link that exists instead of failing once per second while a phone wakes up.
 */
function installSocketShim(held: Tunnel, real: typeof WebSocket): void {
  const carried = tunnelWebSocket({
    request: async (req) => {
      if (held.client !== null && !held.client.ready) await held.client.whenReady();
      return await held.tunnel.request(req);
    },
    cookie: () => held.jar.header(),
    origin: held.origin,
    random: (length) => crypto.getRandomValues(new Uint8Array(length)),
  });
  const here = new URL(location.href).host;
  const choose = function (url: string | URL, protocols?: string | string[]) {
    const target = new URL(String(url), location.href);
    const ours = /^(wss?|https?):$/.test(target.protocol) && target.host === here;
    return ours ? new carried(target, protocols) : new real(url, protocols);
  } as unknown as typeof WebSocket;
  for (
    const [name, value] of [["CONNECTING", 0], ["OPEN", 1], ["CLOSING", 2], ["CLOSED", 3]] as const
  ) {
    Object.defineProperty(choose, name, { value, enumerable: true });
  }
  globals()["WebSocket"] = choose;
  // A FRAME'S DOCUMENT is served by the service worker with `/__loom/frame.js` at the top (`sw.ts`), and that
  // script hands the frame THIS class: the frame is same-origin, its own network stack cannot dial the device,
  // and the tunnel is held here.
  globals()["loomTunnelWebSocket"] = choose;
}

// --- the service worker -----------------------------------------------------------------------------

/** Where the worker is served from. `/__loom/` is the relay's own namespace; `_headers` widens its scope to `/`. */
const WORKER_URL = "/__loom/sw.js";

/** How long a visit waits for the RIGHT worker to control this page before it says it cannot. */
const CONTROL_MS = 8000;

/** How long a worker has to say which build it is. One that never does is one from before builds were named. */
const BUILD_ANSWER_MS = 2000;

const NO_WORKER =
  "This browser cannot run the service worker the phone client needs to load pages through " +
  "the tunnel, so loomd's own page may show but its apps will not. A private window, Lockdown Mode, an " +
  "address that is not https or a browser without service workers is the usual reason.";

const STALE_WORKER =
  "A newer version of this page was installed and this tab is still running the old one. " +
  "Reload the page.";

/** A worker, as far as this page talks to it: it takes a message and a port to answer on. */
interface WorkerHandle {
  postMessage(message: unknown, transfer: Transferable[]): void;
}

/** The registration, as far as this page uses it. */
interface WorkerRegistration {
  update(): Promise<unknown>;
}

/** The part of `navigator.serviceWorker` this page uses. */
interface WorkerContainer {
  readonly controller: WorkerHandle | null;
  readonly ready: Promise<unknown>;
  register(url: string, options: { scope: string }): Promise<WorkerRegistration>;
  addEventListener(
    type: "message",
    handler: (event: { data: unknown; ports: readonly MessagePort[] }) => void,
  ): void;
  addEventListener(type: "controllerchange", handler: () => void): void;
  removeEventListener(type: "controllerchange", handler: () => void): void;
}

/** `navigator.serviceWorker`, which a private window, Lockdown Mode and an http:// address do not have. */
function workerContainer(): WorkerContainer | undefined {
  return (globals()["navigator"] as { serviceWorker?: WorkerContainer } | undefined)?.serviceWorker;
}

/** Which build a worker is, or null when it does not say in time. */
function buildOf(worker: WorkerHandle): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (id: string | null): void => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(id);
    };
    const timer = setTimeout(() => finish(null), BUILD_ANSWER_MS);
    channel.port1.onmessage = (event: MessageEvent) => {
      const data = event.data as { t?: string; id?: string };
      finish(data.t === "build" && typeof data.id === "string" ? data.id : null);
    };
    worker.postMessage({ t: "build?" }, [channel.port2]);
  });
}

/** Does the worker that controls this page belong to the same build as the page? */
async function sameBuild(container: WorkerContainer): Promise<boolean> {
  const worker = container.controller;
  return worker !== null && await buildOf(worker) === WORKER_BUILD;
}

/**
 * A WORKER OF THIS PAGE'S OWN BUILD THAT CONTROLS IT, or an error that says what to do.
 *
 * THE WORKER OUTLIVES THE PAGE: a phone keeps a registered worker for weeks, so a freshly loaded shell very often
 * finds the PREVIOUS build's worker already in control, and the two speak different dialects of the wire
 * (`sw.ts`). The page therefore asks the controller which build it is and, when it is not this one, calls
 * `update()` - `register` of a script that is already registered does not look for a newer one - and waits for
 * the new worker to take control, which it does by itself (`skipWaiting` and `clients.claim()`, no reload). If
 * that does not happen within CONTROL_MS the page says to reload rather than guessing, because a worker of the
 * wrong build answers every request with a 503 and the person would see an app that silently does not load.
 *
 * First visit: `register` resolves before the worker controls anything, and `clients.claim()` in its activate
 * step is what hands it this page a moment later, so the page waits for that rather than for a reload.
 */
async function controlledByWorker(held: Tunnel): Promise<void> {
  const container = workerContainer();
  if (container === undefined) throw new Error(NO_WORKER);
  container.addEventListener("message", (event) => {
    const data = event.data as { t?: string; build?: string } | null;
    const port = event.ports[0];
    // ONLY ITS OWN BUILD'S REQUESTS: a worker of another build is not answered, so it finds no holder.
    if (data?.t !== "hold?" || data.build !== WORKER_BUILD || port === undefined) return;
    port.onmessage = (next: MessageEvent) => {
      if ((next.data as { t?: string }).t === "req") {
        void answerWorker(held, next.data as WorkerRequest, port);
      }
    };
    port.postMessage({ t: "yes" });
  });
  let registration: WorkerRegistration;
  try {
    registration = await container.register(WORKER_URL, { scope: "/" });
    await container.ready;
  } catch (err) {
    throw new Error(NO_WORKER + " (" + describe(err) + ")");
  }
  if (!await sameBuild(container)) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(STALE_WORKER)), CONTROL_MS);
      const check = (): void => {
        void sameBuild(container).then((same) => {
          if (!same) return;
          clearTimeout(timer);
          container.removeEventListener("controllerchange", check);
          resolve();
        });
      };
      container.addEventListener("controllerchange", check);
      // A first visit has no controller yet and gets one from `claim()`; a stale one is replaced by update().
      registration.update().catch(() => {});
      check();
    });
  }
  held.worker = true;
  // A deploy that lands while this tab is open replaces the worker under it. The tab keeps its old build's
  // dialect, so it says so instead of going quiet.
  container.addEventListener("controllerchange", () => {
    void sameBuild(container).then((same) => {
      if (same) return;
      held.unavailable = STALE_WORKER;
      held.client?.stop();
      draw(held);
    });
  });
}

/** What the worker sends for one request; see `sw.ts` for the wire. */
interface WorkerRequest {
  readonly method: string;
  readonly target: string;
  readonly headers: Record<string, string>;
  readonly body: ArrayBuffer | null;
  /** What the browser is loading it for: `script`, `style`, `iframe`... or empty for a `fetch()`. */
  readonly dest: string;
}

/**
 * WHAT A PAGE IS BUILT FROM. A request of one of these kinds that the tunnel could not finish leaves the page
 * it belongs to with a hole in it - the browser does not retry a module, a stylesheet or a frame the way a
 * script's own `fetch()` can retry a poll - so it is said on the banner.
 */
const BUILDING_KINDS = new Set([
  "script",
  "style",
  "font",
  "image",
  "iframe",
  "frame",
  "worker",
  "sharedworker",
]);

const PARTIAL_PAGE =
  "The connection dropped while this page was loading, so part of it may be missing. " +
  "Reload the page.";

/**
 * A PAGE THAT ARRIVED AND NEVER ASKED FOR ANYTHING, IN ITS OWN SENTENCE (2026-10-09, a phone).
 *
 * The markup of every loomd page ships the word `loading…` where its status line goes, and the page's own
 * script replaces it - so a page whose script never started LOOKS loaded and says nothing else, forever. That
 * is the one failure a reader cannot tell from a slow connection, and the shell is the only thing in the
 * system that can (it holds the tunnel the page would have to ask through). Measured on a phone: from a
 * session to `/settings` and back, the page arrived and its script never ran at all (see `freshScripts`
 * for why). Said on the banner, and the page is written again.
 */
const INERT_PAGE =
  "This page's own script has not started, so nothing on it is connected. Writing it again.";
/** The same, once writing it again has been tried: a page this shell cannot bring alive is a reload. */
const INERT_GAVE_UP =
  "This page's own script has not started, so nothing on it is connected. Reload the page.";
/** How many ticks in a row a written page may ask for nothing before it is said and written again. */
const QUIET_TICKS = 8;
/** How many times a page that never came alive is written again before the sentence becomes "reload". */
const INERT_TRIES = 2;

/** One request from the worker, answered down the tunnel and streamed back over the port it brought. */
async function answerWorker(held: Tunnel, req: WorkerRequest, port: MessagePort): Promise<void> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let cancelled = false;
  port.onmessage = (event: MessageEvent) => {
    if ((event.data as { t?: string }).t === "cancel") {
      cancelled = true;
      void reader?.cancel().catch(() => {});
    }
  };
  try {
    const sent: Outgoing = {
      method: req.method,
      headers: req.headers,
      body: req.body === null ? null : new Uint8Array(req.body),
    };
    const answer = await exchange(held, sent, req.target, false);
    port.postMessage({ t: "head", status: answer.status, headers: answer.headers });
    reader = answer.body.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done || cancelled) break;
      // A COPY, because the chunk is a view into a decrypted frame and a transferred buffer is detached here.
      const copy = next.value.slice().buffer;
      port.postMessage({ t: "data", buf: copy }, [copy]);
    }
    if (!cancelled) port.postMessage({ t: "end" });
  } catch (err) {
    if (!cancelled) {
      port.postMessage({ t: "error", why: describe(err) });
      if (BUILDING_KINDS.has(req.dest)) {
        held.lostMidLoad = true;
        draw(held);
      }
    }
  } finally {
    port.close();
  }
}

// --- the hand-off -----------------------------------------------------------------------------------

/**
 * A NEW NAME FOR THE SCRIPT OF EVERY PAGE THIS SHELL WRITES, AND WHY IT IS NOT BOOKKEEPING (2026-10-09, a phone).
 *
 * `document.open()` REPLACES A DOCUMENT'S CONTENT AND NOT THE DOCUMENT, which is exactly what this shell
 * relies on for the realm and the shims - and it is also why an in-shell navigation left loomd's own page
 * INERT: **a `<script type="module" src="X">` whose URL the document has already fetched and evaluated is
 * neither fetched nor run again**, so the second page written into this document kept the server's
 * `loading…` and never opened its socket ("from settings back to the session page hangs on loading; a full
 * refresh gets in"). A refresh works because a real navigation makes a NEW document, and a new module map.
 *
 * Measured in headless Chrome, one document, `document.write` twice: the same external module URL ran once
 * and was never even requested again (the page's status stayed at the server's text); the same bytes with a
 * different query ran again; a CLASSIC script and an INLINE module both ran every time. That last row is why
 * only the conversation page was ever affected: loomd serves its script as a file
 * (`page_assets.ts`: `/assets/session.<hash>.js` behind `immutable`), while the home and settings pages'
 * scripts are classic.
 *
 * So the marker is the write ordinal, and the cost is one re-download of the page's own script per in-shell
 * navigation - which is what a browser navigation costs anyway, and less than a page that cannot connect.
 */
export function freshScripts(html: string, write: number): string {
  return html.replace(
    // A SPACE IS ALLOWED after the angle bracket, which is also why this line does not spell the tag's name out:
    // this shell's own page is asserted to hold exactly ONE script tag, counted in the BYTES OF THE BUNDLE
    // (relay_peer_page_test.ts), and a comment travels in there.
    /(<\s*script\b[^>]*?\bsrc\s*=\s*)("([^"]*)"|'([^']*)')/gi,
    (
      whole,
      prefix: string,
      quoted: string,
      double: string | undefined,
      single: string | undefined,
    ) => {
      const src = double ?? single ?? "";
      if (src === "") return whole;
      const mark = src.includes("?") ? "&" : "?";
      const quote = quoted[0];
      return prefix + quote + src + mark + "loomwrite=" + write + quote;
    },
  );
}

/** Write loomd's page over ours, keeping the realm - and therefore keeping the shims. */
function writeDocument(html: string): void {
  document.open();
  document.write(html);
  document.close();
}

/**
 * REINSTALLED AFTER EVERY WRITE, because `document.open()` drops the document's listeners with its markup.
 * Two things: the banner (so a later drop is still visible on loomd's own page) and same-origin links, which
 * a browser would otherwise navigate to the SHELL's origin rather than down the tunnel.
 */
function installPage(held: Tunnel, load: (target: string) => Promise<void>): void {
  const banner = document.createElement("div");
  banner.id = "loom-banner";
  banner.hidden = true;
  document.body.appendChild(banner);
  document.addEventListener("click", (event: LoomEvent) => {
    // A LINK THE PAGE ALREADY HANDLED IS NOT A NAVIGATION: the panel's app tabs are anchors whose own click
    // opens the app in its frame, and following them as well replaced the whole panel with the app's page.
    if (event.defaultPrevented === true) return;
    const anchor = event.target?.closest("a") ?? null;
    if (anchor === null) return;
    const href = anchor.getAttribute("href") ?? "";
    if (href === "" || href.startsWith("#") || anchor.target === "_blank") return;
    const url = new URL(href, location.href);
    if (url.origin !== location.origin) return;
    event.preventDefault();
    history.pushState(null, "", url.pathname + url.search);
    // The page on screen is no longer the one the URL names, so the ticker's own guard is told before the
    // fetch starts: if this load fails, the next tick tries again rather than leaving a stale page under a
    // new URL.
    held.showing = null;
    void load(url.pathname + url.search);
  });
  // BACK AND FORWARD, in the other direction. `popstate` is a `window` event and there is no `window` in a
  // module scope, so it goes on through `globalThis` - and only if the document's realm has one, because the
  // fake DOM the tests run this file in registers nothing and must not be lied to about it.
  const onPop = globals()["addEventListener"];
  if (typeof onPop === "function") {
    (onPop as (type: string, handler: () => void) => void).call(globalThis, "popstate", () => {
      held.showing = null;
      void load(location.pathname + location.search);
    });
  }
}

// --- the page ---------------------------------------------------------------------------------------

async function loadPanel(held: Tunnel, target: string): Promise<void> {
  say("Loading " + target + "…");
  let answer: Awaited<ReturnType<typeof ask>>;
  try {
    answer = await ask(
      held.tunnel,
      { method: "GET", headers: {}, body: null },
      target,
      held.origin,
      held.jar.header(),
    );
  } catch (err) {
    say("That page could not be fetched over the tunnel: " + describe(err), true);
    return;
  }
  held.jar.absorb(answer.headers);
  const type = answer.headers["content-type"] ?? "";
  const text = await new Response(answer.body).text();
  if (answer.status !== 200 || !type.includes("text/html")) {
    // A 401 IS AN INSTRUCTION, AND THIS PAGE IS THE ONLY THING THAT CAN FOLLOW IT. loomd answers an
    // unpaired browser with plain text that says to open `/pairing` and type the six digits - and on a
    // phone there is no address bar that can take that step, because a path with no device id in it never
    // reaches the Durable Object at all (the relay answers NOT_A_DEVICE_URL) and the tunnel is the only
    // way in. So the page the tunnel DID carry is what opens the door: one hop, once, and only from a 401.
    //
    // The `target !== PAIR_PATH` guard is what makes it one hop rather than a loop: if the pairing page
    // itself came back 401 there is nothing further to follow, and the honest answer is loomd's own text.
    // THE DOOR IS A DESTINATION, AND THE ADDRESS BAR HAS TO SAY SO. The ticker asks one question - is the
    // page on screen the page the URL names? - and `entryPath()` reads the answer out of `location`. A hop
    // that left the URL at `/` would put the door on screen while the URL still named the panel, so every
    // tick would fetch `/`, get the 401 again, hop again and write the door over itself: a page that
    // flashes once a second, which is what a phone, Chrome and Safari all showed (2026-10-08). Moving the
    // URL with the page is the same rule a click follows, and the door page drives from there: it signs
    // the device in, or asks for a code, and either way the next move is its own.
    if (answer.status === 401 && target !== PAIR_PATH) {
      history.replaceState(null, "", PAIR_PATH);
      // AND IT SAYS SO, because the address moved without the READER: `showing` null is what tells the
      // ticker "this shell asked for this page", so a door that fails to load is tried again on the next
      // tick rather than being re-labelled into never being fetched at all (see the ticker).
      held.showing = null;
      await loadPanel(held, PAIR_PATH);
      return;
    }
    // NOT A PAGE: show it as text rather than pretending it is the panel. A 403 from the door's name check
    // is the other one this meets, and its body is a sentence that says what to do about it.
    say(text.slice(0, 600), answer.status !== 200);
    return;
  }
  // THE ADDRESS BAR IS THE PAGE'S BASE URL. A redirect followed down the tunnel (`/app/x` -> `/app/x/`) leaves
  // the bar at the path that was asked for, and every relative URL in the page - `app.js` - then resolves one
  // directory too high and loads nothing. Moving the bar to where the page really is is what a browser does.
  if (answer.landed !== target) history.replaceState(null, "", answer.landed);
  writeDocument(freshScripts(text, held.writes + 1));
  // **THE PAGE IS TOLD WHICH WRITE IT IS.** A phone has no console, so the one piece of evidence that a
  // document was rewritten (rather than loaded by the browser again) has to be ON the document: the
  // page's own status row reads this (web_panel_js.ts, the diag line). Written on the body, which the
  // document we just wrote defines; a fake document without a dataset member is left alone.
  held.writes++;
  if (document.body.dataset !== undefined) {
    document.body.dataset.relayWrites = String(held.writes);
    document.body.dataset.relayRelabels = String(held.relabels);
  }
  held.showing = answer.landed;
  held.lostMidLoad = false;
  // THE QUIET CLOCK STARTS NOW: from here, a page that never calls `fetch` is a page whose script never ran.
  held.quietAt = held.pageFetches;
  held.quietTicks = 0;
  installPage(held, (next) => loadPanel(held, next));
  draw(held);
}

/** The banner on loomd's own page: what the link is doing, when it is not simply working. */
function draw(held: Tunnel): void {
  if (held.client === null) return;
  const banner = document.getElementById("loom-banner");
  if (held.unavailable !== null) {
    // ON LOOMD'S OWN PAGE the banner is the only line that is still there (a worker replaced under an open
    // tab is found after the page was written); on the shell it is the status and the limits line.
    if (banner !== null) {
      banner.hidden = false;
      banner.textContent = held.unavailable;
      banner.className = "bad";
    } else {
      say(held.unavailable, true);
      limit(held.unavailable);
    }
    return;
  }
  const status = held.client.status();
  if (banner === null) {
    // THE SHELL IS STILL ON SCREEN, so its own status line is the honest one - and it says the same thing.
    say(statusLine(status, held.origin), status.phase === "waiting");
    return;
  }
  const ready = status.phase === "ready";
  // A LINK THAT IS BACK DOES NOT MEAN THE PAGE IS WHOLE: what was cut off while it was down stays cut off.
  // WHAT IS WRONG WITH THE PAGE OUTWEIGHS WHAT THE LINK IS DOING: a link that is back does not make a page
  // whose script never started work, and that page's own status line says `loading…` forever.
  const inert = held.inertGaveUp ? INERT_GAVE_UP : held.inertTries > 0 ? INERT_PAGE : "";
  const said = ready
    ? (inert !== "" ? inert : held.lostMidLoad ? PARTIAL_PAGE : "")
    : statusLine(status, held.origin);
  banner.hidden = said === "";
  banner.textContent = said;
  banner.className = said === "" ? "" : "bad";
}

/**
 * WHETHER THIS LINE'S DEVICE ID IS THE ONE ITS KEY MAKES, in a sentence for the person holding the phone, or
 * null when it is. A relay refuses a connection whose id is not its key's with a 403, and a browser reports
 * that as a socket that closed and nothing else, so the page says it BEFORE dialling. The sentence names the
 * ids, which are in the line already, and never the key.
 */
export async function pairingProblem(pairing: RelayPairing): Promise<string | null> {
  const wrong = await idMismatch(pairing.url, decodeKey(pairing.deviceKey));
  if (wrong === null) return null;
  return "The device id in this line (" + (wrong.named ?? "none") + ") does not belong to its " +
    "deviceKey. The id for this key is " + wrong.belongs +
    ": change it in the url, which would then be " +
    wrong.corrected + ", and paste the line again.";
}

/**
 * Everything one pairing needs: one link, one tunnel, one ticker. A line whose id is not its key's dials
 * nothing and asks for a corrected one on the form.
 */
export async function start(pairing: RelayPairing): Promise<void> {
  const problem = await pairingProblem(pairing);
  if (problem !== null) {
    showForm(problem);
    return;
  }
  // WORKED OUT ONCE: the key is fixed for this page, and every redial offers the same list.
  const protocols = admissionProtocols(await admissionToken(decodeKey(pairing.deviceKey)));
  const origin = relayOrigin(pairing.url);
  const jar = cookieJar();
  const held: Tunnel = {
    client: null,
    tunnel: null as unknown as PeerHttp,
    origin,
    jar,
    showing: null,
    writes: 0,
    relabels: 0,
    worker: false,
    unavailable: null,
    lostMidLoad: false,
    pageFetches: 0,
    quietAt: 0,
    quietTicks: 0,
    inertTries: 0,
    inertGaveUp: false,
  };
  const tunnel = new PeerHttp({
    open: (claim?: (stream: OpenedStream) => void) => held.client?.openStream(claim) ?? null,
    onLost: (why, count) => {
      say(why + " (" + count + " request" + (count === 1 ? "" : "s") + " lost)", true);
    },
  });
  held.tunnel = tunnel;
  // The free identifier and not `globalThis.WebSocket`: in a browser they are one thing, and the tests inject
  // a fake as a parameter of the bundle, which only the identifier can see.
  const realSocket = WebSocket;
  const client = new PeerClient({
    url: peerUrl(pairing.url),
    transport: webSocketTransport(realSocket),
    protocols,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: decodeKey(pairing.deviceKey),
    }),
    handler: tunnel,
    onLinkLost: (why) => tunnel.lost(why),
    log: () => {},
  });
  held.client = client;
  installFetchShim(held);
  installSocketShim(held, realSocket);
  // THE FIRST PAGE, AND EVERY LATER ONE, comes through here, and there is exactly ONE reason to load one:
  // THIS SHELL ASKED FOR IT. `showing` null is that reason -- the first load, a same-origin link (its own
  // click handler), Back/Forward, and the hop to the door -- and `loading` stops a second fetch while the
  // first answer is still arriving. A load that fails leaves `showing` null, so the next tick is the retry.
  //
  // **A PAGE IS ONLY EVER REPLACED BY SOMETHING THAT ASKED TO REPLACE IT.** The other half of that guard is
  // the one a phone found on 2026-10-09: an address that moved while `showing` was NOT null did not move
  // because of the reader -- a written page labels itself (`web_panel_js.ts` takes a `?panelmsg=` back out
  // of the address once it has shown it) -- and fetching the address then rewrites the document the reader
  // is reading, from the top, once per tick for as long as the two disagree. Nothing on screen changes
  // when the address moves under a page that is already the page: the address bar is this page's own
  // LABEL, and the shell follows it instead of obeying it. A real navigation is not this case at all: it
  // reloads the shell, which starts with `showing` null and loads the page it landed on (see installPage).
  let loading = false;
  // A CHAIN OF `setTimeout`, NOT A `setInterval`: in a page Safari reports as hidden, a repeating interval
  // fired seven times and never again, while a timeout re-armed by its own callback went on - slower and
  // slower (one second, then four, then ten), but on (measured 2026-10-09, docs/relay-subresources.md item
  // 4). The tick is the heartbeat and the retry of the whole link, so "slow" beats "never".
  let beat: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const step = (): void => {
    client.tick();
    const want = entryPath();
    if (held.worker && client.ready && !loading) {
      if (held.showing === null) {
        loading = true;
        void loadPanel(held, want).finally(() => {
          loading = false;
        });
      } else if (held.showing !== want) {
        // THE ADDRESS MOVED AND THIS SHELL DID NOT MOVE IT, so the page on screen moved it: relabel, do
        // not fetch (the comment above). `relabels` is the evidence that this happened at all, and it
        // reaches the reader on the page the shell wrote (see loadPanel).
        held.relabels++;
        // SAID ON THE PAGE AS IT HAPPENS, because this is the count that says whether the reader's own
        // address bar was ever doing this -- and a rewriteless relabel is exactly the case that leaves no
        // other trace anywhere.
        if (document.body.dataset !== undefined) {
          document.body.dataset.relayRelabels = String(held.relabels);
        }
        held.showing = want;
      }
    }
    // THE OTHER SILENCE, and the one a reader cannot tell from a slow connection: a page that ARRIVED AND NEVER
    // ASKED FOR ANYTHING. Every page loomd serves polls its own panel through `fetch` (its script, on a 3s
    // timer), so a written page that has not called it once in QUIET_TICKS ticks did not run its own script -
    // and this shell, which holds the tunnel the page would have had to ask through, is the only thing in the
    // system that can notice. It is SAID on the page it wrote and the page is written again (a page written
    // again names its script differently, so the second write is a real second chance, see `freshScripts`).
    // Both stop after INERT_TRIES: a page that cannot come alive is not one to rewrite forever.
    if (held.showing !== null && client.ready) {
      if (held.pageFetches !== held.quietAt) {
        held.quietAt = held.pageFetches;
        held.quietTicks = 0;
        held.inertTries = 0;
        held.inertGaveUp = false;
      } else if (++held.quietTicks >= QUIET_TICKS) {
        held.quietTicks = 0;
        if (held.inertTries < INERT_TRIES) {
          held.inertTries++;
          held.showing = null;
        } else {
          held.inertGaveUp = true;
        }
      }
    }
    draw(held);
    if (!stopped) beat = setTimeout(step, TICK_MS);
  };
  beat = setTimeout(step, TICK_MS);
  globals()["loomRelayStop"] = () => {
    stopped = true;
    clearTimeout(beat);
    client.stop();
  };
  client.connect();
  void controlledByWorker(held).catch((err) => {
    // A link nobody can use is not worth holding: the device would be dialled for a page that cannot load.
    held.unavailable = describe(err);
    client.stop();
    draw(held);
  });
  draw(held);
}

/** The shell may be served at any path (a static host serving one file for every URL), and `/` is the door. */
function entryPath(): string {
  const here = location.pathname + location.search;
  return here === "/" || here === "/index.html" || here === "" ? HOME : here;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// --- the key-less start -----------------------------------------------------------------------------

/**
 * NO KEY HERE. A fresh browser, a wiped site, a private tab: the honest answer is a screen that says so and
 * one field to paste the laptop's line into. Not a crash, not a redirect, and not a "connecting…" that never
 * ends - the three ways a page usually handles a missing secret.
 */
function showForm(message: string, bad = true): void {
  const page = look();
  say(message, bad);
  if (page.form !== null) page.form.hidden = false;
  if (page.keyField !== null) page.keyField.focus();
}

function wireForm(): void {
  const page = look();
  if (page.form === null) return;
  page.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = page.keyField?.value ?? "";
    const refuse = (message: string): void => {
      if (page.note !== null) {
        page.note.textContent = message;
        page.note.className = "bad";
      }
    };
    let pairing: RelayPairing;
    try {
      pairing = parsePairing(text);
    } catch (err) {
      refuse(err instanceof PairingError ? err.message : describe(err));
      return;
    }
    void (async () => {
      // A line with the wrong id is refused here, before it is kept: saving it would bring the page up
      // next time already knowing it cannot connect.
      const problem = await pairingProblem(pairing);
      if (problem !== null) {
        refuse(problem);
        return;
      }
      // No IndexedDB at all (a private window that refuses it) means the key cannot be kept - and the honest
      // answer is to say so rather than to connect once and lose it on the next tap.
      const store = indexedDB;
      if (store === undefined) {
        refuse("This browser will not store anything, so the key cannot be kept.");
        return;
      }
      try {
        await savePairing(store, pairing);
      } catch (err) {
        refuse("This browser would not store it: " + describe(err));
        return;
      }
      if (page.form !== null) page.form.hidden = true;
      if (page.note !== null) page.note.textContent = "";
      await start(pairing);
    })();
  });
}

/** Boot: read the store, and either connect or ask. This is what the bundle calls at load. */
export async function boot(): Promise<void> {
  wireForm();
  // BEFORE THE FORM IS OFFERED: a person who pastes a key into a browser that cannot use it would be refused
  // a moment later, so the sentence is already on the screen they paste into.
  if (workerContainer() === undefined) limit(NO_WORKER);
  let pairing: RelayPairing | null;
  try {
    pairing = await readPairing(indexedDB);
  } catch {
    pairing = null;
  }
  if (pairing === null) {
    showForm("This browser has no tunnel key for any loomd yet.", false);
    return;
  }
  await start(pairing);
}

void boot();
