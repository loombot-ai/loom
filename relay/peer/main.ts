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
//   2. THE HAND-OFF. THE PAGE LIVES IN A SAME-ORIGIN IFRAME OF THE SHELL'S OWN DOCUMENT, and a switch is a
//      NAVIGATION of that frame. The shell sets the frame's `src`, the worker carries that request down the
//      tunnel (`sw.ts`, which splices `frame.js` into the frame's document), and the document that was
//      there - with its timers, its sockets and its listeners - is gone, because a navigation is a new realm.
//      `document.write` was the hand-off before this one and it is why this one exists: it KEPT the realm, so
//      the document's own script had to be renamed to run a second time (`freshScripts`) and everything the
//      old page owned outlived the page. A fresh document needs neither.
//   3. THE SHIMS. In the SHELL's window `fetch` and `WebSocket` go over the tunnel. Anything
//      else is left alone: a request or a socket to another origin is not ours to carry. The WebSocket is
//      the one that is not a rewrite of a call: the browser owns a real socket's handshake, so the page's
//      `new WebSocket("/ws")` is answered by a class of ours that does the handshake itself, as one upgrade
//      exchange on the tunnel (`relay/peer_ws.ts`), and the tunnel's OWN socket to the relay is dialled with
//      the real class, captured before the global is replaced.
//   4. THE WORKER. A page IN THE FRAME names URLs, and the browser fetches them from the relay's
//      origin, which knows nothing about loomd. `sw.ts` answers those requests by asking a window that holds the
//      tunnel - this one - and this file is that window's half: it registers the worker, waits for it to control
//      the page, and answers `hold?` and request messages down the tunnel. It is also the only place this shell
//      SEES the page it is showing: the frame's own document, and everything the page asks for, arrives here.
//   5. HONESTY. Every state the link can be in has a sentence on the screen, and a drop is never silent.
//      A phone that slept must not look like a phone that is working.
import { type KeyStoreFactory } from "../peer_key.ts";
import { admissionProtocols, admissionToken } from "../admission.ts";
import { clientLeaseProtocols } from "../admission.ts";
import { browserDeviceIdOfKey } from "../peer_crypto.ts";
import { usableLease } from "../lease.ts";
import {
  claimTicket,
  clearCredential,
  type Credential,
  type CredentialStore,
  deviceIdInPath,
  isExpired,
  needsRenewal,
  readCredential,
  renewCredential,
  ticketFromSearch,
  writeCredential,
} from "./credential.ts";
import { deviceIdInUrl } from "../device_url.ts";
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
import type { LoomDocument, LoomElement, LoomLocation, LoomStorage } from "./dom.ts";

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
   * THE PAGE THE FRAME IS SHOWING, or null while there is none.
   *
   * It is not bookkeeping, it is the difference between a page and a page that reloads itself once a second:
   * the ticker drives the link and is the only thing that can notice the link came back, so without this it
   * would navigate the frame at the same address on every tick. A load that FAILS leaves it alone, which is
   * what makes the retry happen by itself.
   */
  showing: string | null;
  /**
   * WHERE THIS SHELL HAS SENT THE FRAME AND NOT SEEN IT ARRIVE YET, or null.
   *
   * The empty half of `showing`: setting a frame's `src` returns before the browser has asked for anything,
   * so "this shell asked for a page" needs a second name for the time between the two - or the ticker, which
   * sees `showing` still null a second later, sends the frame to the same address again, and again.
   */
  navigating: string | null;
  /**
   * HOW MANY PAGES THIS SHELL HAS SHOWN, and how many times the address moved without it. Both are said on
   * the shell's own document rather than kept here: a phone's evidence has to be on the screen, because a
   * phone has no console. `writes` is written on the shell's body, which the page cannot see and does not
   * need: every page this shell shows is a NEW document, so none of them is ever written over a live reader.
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
   * A SCRIPT THIS SHELL CARRIED FOR THE PAGE THAT IS ON SCREEN NEVER CAME BACK - and the one fact the
   * inert guard acts on (see the ticker). `lostMidLoad` is the same kind of evidence kept for the banner's
   * own sentence; this one is narrower (a `script` and nothing else) because the sentence it backs is a
   * claim about the page's SCRIPT.
   *
   * SILENCE IS NOT THIS FACT, and the guard read silence as if it were. A page with nothing to say asks
   * for nothing: the door signs nothing in when no key is stored, so its document is the ONLY request the
   * shell carries for it (measured 2026-10-11, `.loom/evidence/relay_idle.ts`, real Chrome + real loomd: two
   * document requests in 60s, both `dest: iframe`, and no other request at all). The shell
   * wrote that page again twice and then gave up on it - the bottom banner saying its script had not
   * started - while the page's own script was running and its code box was on screen. The panel pages
   * escaped only because each happens to poll `/sessions` every 3s (measured: 20 requests per 60s on /
   * /settings, 40 on a conversation page); a page whose timer stops - a hidden WebKit tab, where an
   * interval stops and a chained timeout goes on, which is exactly the tick against exactly that poll
   * (see the tick comment) - is written again while it is perfectly healthy (measured: 3 navigations of
   * a conversation page in 45s with its poll suspended and its script running).
   *
   * CLEARED WHEN THIS SHELL SENDS THE FRAME SOMEWHERE (`showFrame`: another document is about to arrive)
   * and NOT in `arrived`: a script that fails to load fails BEFORE the frame's load event, so clearing it
   * at arrival would throw away the very failure this remembers.
   */
  lostScript: boolean;
  /**
   * HOW MANY TIMES THE PAGE THIS SHELL IS SHOWING HAS ASKED FOR SOMETHING - the shell's one liveness signal
   * for it.
   *
   * It is deliberately the PAGE's requests and not the tunnel's traffic: the browser loads a page's own files
   * itself (through the service worker) and may take them from its HTTP cache, so "the tunnel carried a
   * request" is not the same statement as "the page's script is running". The count is added up from the two
   * places a page's request can reach this shell: its `fetch` in the SHELL's window (the fetch shim, which is
   * what a page that IS the shell's document uses) and every request the worker carries here on behalf of the
   * FRAME (`answerWorker` - its scripts, its styles, its polls, and not the document itself, which is this
   * shell pointing the frame at an address and says nothing about the page's script).
   *
   * WHAT IT IS NOT IS PROOF THAT A PAGE'S SCRIPT STARTED, though it was read that way until 2026-10-11. The
   * panel pages do poll - `/sessions` every 3s from `/`, `/settings` and a conversation page alike
   * (measured: 20 requests in 60s from `/` and from `/settings`, 40 from a conversation page) - but the door page asks for nothing at all and is fine, and a
   * count of requests cannot tell a page with nothing to say from a page whose script never came. See
   * `Tunnel.lostScript`: the evidence the guard acts on is a script that FAILED, and this count is what
   * says whether the page has gone quiet around it. ONE EXCEPTION: a script that did not come back does not
   * count as an ask (`answerWorker`), because a page asking for code it never gets is not a page whose script
   * is running - and counting it would re-arm the guard with the very failure the guard is about.
   */
  pageAsks: number;
  /** `pageAsks` as of the last page that landed, and how many ticks in a row it has not moved. */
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
    // SOMETHING IN THIS WINDOW IS ALIVE: a same-origin `fetch` from the shell's own document - which only a
    // page that IS that document does (the shell asks the tunnel directly), and a page in the frame reaches
    // the shell through the worker instead (see `answerWorker`). See `Tunnel.pageAsks` and the ticker's
    // quiet guard.
    held.pageAsks++;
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
 * session to `/settings` and back, the page's script never ran at all (the shell was writing the page over
 * the live document, so its module had already been evaluated - see `freshScripts`, which is gone: a page in
 * a frame is a new document every time). Said on the banner, and the page is loaded again.
 *
 * WHAT PROVES IT IS A SCRIPT THAT DID NOT COME BACK, never the page's silence (2026-10-11): every page
 * here has its own reason to be quiet, and the door page - the page a phone meets first - asks for
 * nothing at all once it has landed and is perfectly healthy (measured). See `Tunnel.lostScript`.
 */
const INERT_PAGE =
  "This page's own script has not started, so nothing on it is connected. Writing it again.";
/** The same, once writing it again has been tried: a page this shell cannot bring alive is a reload. */
const INERT_GAVE_UP =
  "This page's own script has not started, so nothing on it is connected. Reload the page.";
/** How many ticks of silence, with a script that never came back, before the page is said and written again. */
const QUIET_TICKS = 8;
/** How many times a page that never came alive is written again before the sentence becomes "reload". */
const INERT_TRIES = 2;

/** One request from the worker, answered down the tunnel and streamed back over the port it brought. */
async function answerWorker(held: Tunnel, req: WorkerRequest, port: MessagePort): Promise<void> {
  // A FRAME'S DOCUMENT, rather than one of its subresources or one of its frames: the kinds this shell has to
  // read a status and an address out of (the door, and what the ticker calls the page on screen).
  const framed = req.dest === "iframe" || req.dest === "frame";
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
    // WHAT CAME BACK DECIDES WHETHER THIS WAS THE PAGE ASKING AT ALL (`Tunnel.pageAsks`). Everything the
    // page asks for arrives here - its modules, its styles, its own polls - and that, and not the tunnel's
    // traffic, is what says its script started. Its DOCUMENT is the exception that is not about the page's
    // script at all (`framed` above), and a SCRIPT THAT DID NOT COME BACK is the exception that says the
    // opposite of alive: loomd's own module or a chunk a page loads later, 404 or 500 - the shell carries the
    // request, so it is the only thing in the system that can see the answer. It therefore does NOT count as
    // an ask, and it IS the evidence the ticker's guard acts on (`Tunnel.lostScript`). Counting it would
    // re-arm the quiet clock and the leash with the failure itself, and a page whose module is missing would
    // be written again every QUIET_TICKS forever - the one thing INERT_TRIES exists to stop.
    if (req.dest === "script" && answer.status >= 400) held.lostScript = true;
    else if (!framed) held.pageAsks++;
    port.postMessage({ t: "head", status: answer.status, headers: answer.headers });
    // A 401 IS AN INSTRUCTION, AND THIS SHELL IS THE ONLY THING THAT CAN FOLLOW IT. loomd answers an unpaired
    // browser with a sentence that says to open `/pairing` and type the six digits - and on a phone there is
    // no address bar that can take that step, because a path with no device id in it never reaches the device
    // at all. So the page the tunnel DID carry is what opens the door: one hop, once, and only from a 401 on
    // the frame's OWN document, which is the one this shell sent it to (`navigating`); a 401 from a frame
    // inside the page is the page's business.
    if (framed && held.navigating !== null && answer.status === 401 && req.target !== PAIR_PATH) {
      // THE DOOR IS A DESTINATION, AND THE ADDRESS BAR HAS TO SAY SO before the frame gets there: the ticker
      // asks one question - is the page on screen the page the URL names? - and a hop that left the URL at
      // `/` would answer no on every tick, which is the page that flashed once a second on 2026-10-08.
      history.replaceState(null, "", PAIR_PATH);
      showFrame(held, PAIR_PATH);
    }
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
      // THE SAME RULE FOR A REQUEST THIS SHELL COULD NOT FINISH (see the note in the try above): a script the
      // page asked for and did not get is not the page asking; anything else is.
      if (req.dest === "script") held.lostScript = true;
      else if (!framed) held.pageAsks++;
      if (BUILDING_KINDS.has(req.dest)) {
        held.lostMidLoad = true;
        draw(held);
      }
      // THE FRAME'S OWN DOCUMENT COULD NOT BE CARRIED. The ticker's retry is the recovery, and it can only
      // retry what it knows is no longer on its way - see `Tunnel.navigating`.
      if (framed && held.navigating !== null) held.navigating = null;
    }
  } finally {
    port.close();
  }
}

// --- the hand-off -----------------------------------------------------------------------------------

/**
 * THE FRAME THE PAGE LIVES IN, created the first time this shell shows a page.
 *
 * An `<iframe>` OF THE SHELL'S OWN DOCUMENT, and not a second window: same-origin, so the address it landed
 * on is readable (`frameWhere`), so `frame.js` hands the document in it the tunnel's own WebSocket class,
 * and so every request it makes is answered by this same shell (`answerWorker`).
 *
 * A SWITCH IS A NAVIGATION OF THIS ELEMENT, and that is the whole design. A navigation makes a new document
 * and a new realm, so the page that was there - its timers, its sockets, its listeners, the module map that
 * made its script run once - goes with it. That is the property `document.write` could NOT give (it kept the
 * realm), and the reason this hand-off replaced it: a written page's script had to be renamed to run a
 * second time (`freshScripts`), and everything the page it replaced still owned outlived it.
 *
 * `load` IS ON THE ELEMENT, and that is not bookkeeping either: it fires for every navigation the frame
 * makes - including the ones this shell did not ask for, a link inside the page and Back - and each of
 * those is a moment the address bar and the ticker's one question have to be told about.
 */
function frameFor(held: Tunnel): LoomElement | null {
  const found = document.getElementById("loom-frame");
  if (found !== null) return found;
  const box = document.createElement("iframe");
  box.id = "loom-frame";
  box.addEventListener("load", () => arrived(held, box));
  document.body.appendChild(box);
  return box;
}

/**
 * SEND THE FRAME TO AN ADDRESS. Setting `src` returns before the browser has asked for anything, so this is
 * "the shell asked for this page" and not "the page is up": `navigating` holds the address until the frame's
 * own `load` says it landed, and the ticker sends it nowhere twice inside that window.
 */
function showFrame(held: Tunnel, target: string): void {
  const box = frameFor(held);
  if (box === null) return;
  // ANOTHER DOCUMENT IS ABOUT TO ARRIVE, so what a script of the last one did is no longer evidence about
  // this page (`Tunnel.lostScript`).
  held.lostScript = false;
  held.showing = null;
  held.navigating = target;
  box.src = target;
}

/**
 * THE PAGE LANDED: the one moment the frame's address is readable, and therefore the one place the shell's
 * two names for the page on screen - `showing`, and the address bar - are brought up to date.
 */
function arrived(held: Tunnel, box: LoomElement): void {
  const at = frameWhere(box) ?? held.navigating;
  held.navigating = null;
  if (at === null) return;
  held.showing = at;
  held.lostMidLoad = false;
  // THE QUIET CLOCK STARTS NOW: from here, a page that asks for nothing is a page whose script never ran.
  held.quietAt = held.pageAsks;
  held.quietTicks = 0;
  held.writes++;
  // WHAT THIS SHELL HAS SHOWN, said on the SHELL's own document. It is NOT for the page: every page this
  // shell shows is a new document, so none of them is ever written over a live reader, and the mark a page
  // would have read to tell the two apart (`relayWrites`, loomd's reader-position logic) is deliberately
  // not put on the page's body at all.
  if (document.body.dataset !== undefined) {
    document.body.dataset.relayWrites = String(held.writes);
    document.body.dataset.relayRelabels = String(held.relabels);
  }
  // AND THE ADDRESS BAR NAMES IT. `replaceState` and not `pushState`: the browser has already made the
  // history entry this navigation is - a frame's navigation is one, and it is the entry Back returns
  // through - and a second entry per switch would make Back walk the same page twice.
  history.replaceState(null, "", at);
  draw(held);
}

/** Where a frame landed, as its own window says: readable because the shell's frames are same-origin. */
function frameWhere(box: LoomElement): string | null {
  try {
    const href = box.contentWindow?.location?.href ?? "";
    // A FRAME WITH NOTHING IN IT IS NOT A PLACE. Chrome emits a navigation for a frame's empty document
    // ("about:blank") around a real one, and `about:blank` has a `pathname`, so reading it as the landed
    // address would put the word "blank" in the address bar; null says "use the address this shell sent it to".
    if (href === "" || href === "about:blank") return null;
    const url = new URL(href);
    return url.pathname + url.search;
  } catch {
    // A frame of another origin, or one whose window is not there yet. Nothing to read, and the address
    // this shell sent it to is the honest answer (`arrived` falls back to `navigating`).
    return null;
  }
}

// --- the page ---------------------------------------------------------------------------------------

/**
 * SHOW A PAGE: hand its address to the frame, and say so on the shell's own line.
 *
 * NOTHING IS FETCHED HERE, and that is the point. The page's own document request is made by the BROWSER -
 * which is what makes a switch a navigation and the document a new one - and it is carried by the worker
 * (`sw.ts`), which is also where this shell reads what became of it (`answerWorker`: the 401 that opens the
 * door, and the requests that prove the page's own script is alive).
 */
function loadPanel(held: Tunnel, target: string): void {
  say("Loading " + target + "…");
  showFrame(held, target);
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
/**
 * WHAT CONNECTING NEEDS, whichever way this phone was let in, and there are now TWO ways - which is what this
 * type exists for: `start` below takes the machine's line (the way a phone was paired), and
 * `startWithCredential` takes a CLIENT lease the account handed over. Everything after the door is identical,
 * and identical is the point: one tunnel, one ticker, one place a page learns the link came back.
 */
interface Door {
  readonly url: string;
  readonly origin: string;
  readonly protocols: readonly string[];
  readonly pinnedDeviceId: string;
  /** NULL WHEN THE PHONE HOLDS NO DEVICE KEY AT ALL, which is the whole of the new way in. */
  readonly pinnedDeviceKey: Uint8Array | null;
}

export async function start(pairing: RelayPairing): Promise<void> {
  const problem = await pairingProblem(pairing);
  if (problem !== null) {
    showForm(problem);
    return;
  }
  // WORKED OUT ONCE: the key is fixed for this page, and every redial offers the same list.
  // THE SAME RULE THE MACHINE USES, on the device id this pairing is FOR: a lease that names another device,
  // or has run out, is simply not offered - and the relay then refuses with one answer however it is wrong.
  const offered = usableLease(pairing.lease, deviceIdInUrl(pairing.url) ?? "", Date.now());
  const protocols = admissionProtocols(await admissionToken(decodeKey(pairing.deviceKey)), offered);
  dial({
    url: peerUrl(pairing.url),
    origin: relayOrigin(pairing.url),
    protocols,
    pinnedDeviceId: deviceIdInUrl(pairing.url) ?? "",
    pinnedDeviceKey: decodeKey(pairing.deviceKey),
  });
}

/**
 * THE WAY IN THAT NEEDS NO DEVICE KEY: a credential the account handed this phone, exchanged from a one-time
 * ticket (`relay/peer/credential.ts`). The url is built from THIS page's own origin - the page is served by
 * the relay - and the device it is for is the id inside the lease, so nothing here has to be told twice.
 *
 * AND IT PINS THE DEVICE BY ID: `browserDeviceIdOfKey` checks that the device which greeted this end really is
 * the one the credential names. That is what makes holding no key safe - a different device cannot present one
 * whose hash is this id - and it is why the page can now be let in without the machine's secret ever reaching
 * it.
 */
export function startWithCredential(credential: Credential): void {
  dial({
    url: relaySocketUrl(location.origin, credential.deviceId),
    origin: location.origin,
    protocols: clientLeaseProtocols(credential.lease),
    pinnedDeviceId: credential.deviceId,
    pinnedDeviceKey: null,
  });
}

/**
 * The relay's own socket for one device, out of THE ORIGIN THE PAGE WAS SERVED FROM - which is the relay's,
 * because the relay is what serves this page. `https` becomes `wss`, everything else `ws`; the device id comes
 * out of the credential, so there is no second place to get it wrong.
 */
function relaySocketUrl(origin: string, deviceId: string): string {
  const socket = origin.startsWith("https:")
    ? "wss:" + origin.slice("https:".length)
    : "ws:" + origin.slice("http:".length);
  return socket + "/d/" + deviceId + "/panel";
}

/** EVERYTHING ONE LINK IS, from the hello to the ticker, and it does not care how the phone was let in. */
function dial(door: Door): void {
  const protocols = door.protocols;
  const origin = door.origin;
  const jar = cookieJar();
  const held: Tunnel = {
    client: null,
    tunnel: null as unknown as PeerHttp,
    origin,
    jar,
    showing: null,
    navigating: null,
    writes: 0,
    relabels: 0,
    worker: false,
    unavailable: null,
    lostMidLoad: false,
    lostScript: false,
    pageAsks: 0,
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
    url: door.url,
    transport: webSocketTransport(realSocket),
    protocols,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      // ONE PIN OR THE OTHER, never both: the key a paired phone holds, or the ID a credential names.
      ...(door.pinnedDeviceKey === null
        ? { pinnedDeviceId: door.pinnedDeviceId, deviceIdOf: browserDeviceIdOfKey }
        : { pinnedDeviceKey: door.pinnedDeviceKey }),
    }),
    handler: tunnel,
    onLinkLost: (why) => tunnel.lost(why),
    log: () => {},
  });
  held.client = client;
  installFetchShim(held);
  installSocketShim(held, realSocket);
  // THE FIRST PAGE, AND EVERY LATER ONE, comes through here, and there is exactly ONE reason to send the
  // frame somewhere: THIS SHELL ASKED FOR IT. `showing` null is that reason -- the first page, and the hop to
  // the door -- and `navigating` covers the window between setting the frame's address and the frame landing
  // on it, in which `showing` is still null and a tick would otherwise send it there again. A load that FAILS
  // leaves `navigating` null, so the next tick is the retry.
  //
  // **A PAGE IS ONLY EVER REPLACED BY SOMETHING THAT ASKED TO REPLACE IT.** The other half of that guard is
  // the one a phone found on 2026-10-09: an address that moved while `showing` was NOT null did not move
  // because of the reader -- a page labels itself (`web_panel_js.ts` takes a `?panelmsg=` back out of the
  // address once it has shown it) -- and obeying the address then would take the reader off the page they are
  // reading, once per tick for as long as the two disagree. Nothing on screen changes when the address moves
  // under a page that is already the page: the address bar is this page's own LABEL, and the shell follows it
  // instead of obeying it. A real navigation is not this case at all: it reloads the shell, which starts with
  // `showing` null and shows the page it landed on.
  //
  // A NAVIGATION THIS SHELL DID NOT ASK FOR is neither of those and is not this loop's business: a link inside
  // the page, and Back, navigate the frame natively, and the frame's own `load` is what tells this shell where
  // it landed and moves the address bar to match (`arrived`).
  // A CHAIN OF `setTimeout`, NOT A `setInterval`: in a page Safari reports as hidden, a repeating interval
  // fired seven times and never again, while a timeout re-armed by its own callback went on - slower and
  // slower (one second, then four, then ten), but on (measured 2026-10-09, docs/relay-subresources.md item
  // 4). The tick is the heartbeat and the retry of the whole link, so "slow" beats "never".
  let beat: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const step = (): void => {
    client.tick();
    const want = entryPath();
    if (held.worker && client.ready) {
      if (held.showing === null && held.navigating === null) {
        loadPanel(held, want);
      } else if (held.showing !== null && held.showing !== want) {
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
    // THE OTHER SILENCE, and the one a reader cannot tell from a slow connection: a page that ARRIVED AND
    // WHOSE OWN SCRIPT NEVER CAME. WHAT SAYS SO IS A FAILED SCRIPT AND NOT SILENCE - silence is what a page
    // with nothing to say looks like as well, and this shell is the only thing in the system that sees the
    // answer a page's own script came back with (`Tunnel.lostScript`, set in `answerWorker`). A page that has
    // asked for nothing in QUIET_TICKS ticks AND lost a script is SAID on the shell's own line and the frame
    // is sent to the page again - which is a real second chance, because the document it lands on is a NEW
    // one, with an empty module map. Both stop after INERT_TRIES: a page that cannot come alive is not one to
    // reload forever.
    if (held.showing !== null && client.ready) {
      if (held.pageAsks !== held.quietAt) {
        held.quietAt = held.pageAsks;
        held.quietTicks = 0;
        held.inertTries = 0;
        held.inertGaveUp = false;
      } else {
        held.quietTicks++;
        // AND THE EVIDENCE IS WHAT ACTS. A page that has asked for nothing because it has nothing to say -
        // the door page, a panel page whose timer a hidden tab stopped - is NOT a page whose script never
        // started, and writing it again is how a reader loses their place (`Tunnel.lostScript`).
        if (held.lostScript && held.quietTicks >= QUIET_TICKS) {
          held.quietTicks = 0;
          if (held.inertTries < INERT_TRIES) {
            held.inertTries++;
            held.showing = null;
          } else {
            held.inertGaveUp = true;
          }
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
/**
 * THE BROWSER'S OWN STORE, which is the one place this page steps outside its eight injected globals - and read
 * through `globals()` for exactly that reason: `localStorage` is not one of them (`document`, `indexedDB`,
 * `location`, `sessionStorage`, `history`, the two timers and `WebSocket` are), and a credential has to outlive
 * the tab, which `sessionStorage` cannot do. ABSENT OR UNUSABLE IS NULL, not a throw: a browser in a private
 * window, a page under a policy that forbids it, and this repository's own page tests all reach the same
 * branch, and the phone still works for as long as the page is open.
 */
function phoneStore(): CredentialStore | null {
  const raw = globals()["localStorage"] as CredentialStore | undefined;
  if (raw === undefined || raw === null) return null;
  if (typeof raw.getItem !== "function" || typeof raw.setItem !== "function") return null;
  return raw;
}

/** `fetch` AS IT IS NOW, not as it was when this module was evaluated: the page's own tests swap it in and out. */
function pageFetch(): typeof fetch {
  return ((...args: Parameters<typeof fetch>) => fetch(...args)) as typeof fetch;
}

/**
 * THE CREDENTIAL THIS PHONE HOLDS, RENEWED IF IT HAS TO BE - or null when it holds none, it has run out, or the
 * account has said it was kicked.
 *
 * A KICK IS NOT RETRIED, and an unreachable account is: the first says the credential is worthless, so it is
 * cleared; the second may be a phone with no signal, and the statement in hand still works until it expires.
 */
async function heldCredential(): Promise<Credential | null> {
  const store = phoneStore();
  if (store === null) return null;
  let credential = readCredential(store);
  if (credential === null) return null;
  if (isExpired(credential, Date.now())) {
    clearCredential(store);
    return null;
  }
  if (needsRenewal(credential, Date.now())) {
    const renewed = await renewCredential({ credential, fetch: pageFetch() });
    if (renewed.ok) {
      credential = renewed.credential;
      if (!writeCredential(store, credential)) say(WILL_NOT_STORE, true);
    } else if (renewed.failure.revoked) {
      clearCredential(store);
      return null;
    } else {
      // The account could not be reached. Say so, and use what is in hand while it lasts.
      say(renewed.failure.why, true);
    }
  }
  return credential;
}

const WILL_NOT_STORE =
  "This browser will not keep the phone's credential: it lasts only while this page stays open.";

export async function boot(): Promise<void> {
  wireForm();
  // BEFORE THE FORM IS OFFERED: a person who pastes a key into a browser that cannot use it would be refused
  // a moment later, so the sentence is already on the screen they paste into.
  if (workerContainer() === undefined) limit(NO_WORKER);
  // 1. THE TICKET, WHICH IS THE WAY IN NOW: the account's button sent this browser here with one. It is spent on
  // the exchange, and WHAT IS KEPT IS THE CREDENTIAL, never the ticket - it is a live secret with minutes to
  // live, and keeping it would be keeping something with no use and one risk (`relay/peer/credential.ts`).
  const ticket = ticketFromSearch(location.search);
  if (ticket !== null) {
    const claimed = await claimTicket({
      ticket,
      deviceId: deviceIdInPath(location.pathname),
      fetch: pageFetch(),
    });
    if (!claimed.ok) {
      showForm(claimed.failure.why);
      return;
    }
    const store = phoneStore();
    if (store === null || !writeCredential(store, claimed.credential)) say(WILL_NOT_STORE, true);
    // AND THE TICKET LEAVES THE ADDRESS BAR: it is spent, and a spent secret on screen is still a secret on
    // screen - the next person to look at this phone would see it.
    history.replaceState(null, "", location.pathname);
    startWithCredential(claimed.credential);
    return;
  }
  // 2. A CREDENTIAL THIS PHONE ALREADY HOLDS.
  const credential = await heldCredential();
  if (credential !== null) {
    history.replaceState(null, "", location.pathname);
    startWithCredential(credential);
    return;
  }
  // 3. THE MACHINE'S LINE, WHICH IS HOW A PHONE WAS PAIRED - and a line alone is no longer enough to reach a
  // device: it holds the MACHINE's credential, which the relay refuses on a phone's path (the split is by
  // credential, `relay/worker/index.ts`). So a phone that has only a line is told how to get a credential.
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
