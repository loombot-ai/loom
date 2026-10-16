// THE WORKER: THE EDGE, AND IT IS FIVE DECISIONS WIDE.
//
// Everything an ordinary request meets happens here, before any object exists: a URL that names no device is
// a 404, a request that is not a WebSocket upgrade is a 426, and a handshake that does not hold the
// device's key is a 403. All three are cheap and all three are SILENT about the request - the refusal body
// is a sentence about the relay, never the URL or the header back (see `say.ts`).
//
// ADMISSION IS DECIDED HERE AND NOT IN THE OBJECT, for one reason: a stranger who is refused must cost
// nothing. `env.RELAY_DEVICE.get(...)` is what wakes an object, so the check sits in front of it and a
// request for a made-up id is one hash and a 403, with no object created, woken or billed.
//
// TWO CREDENTIALS, ONE DOOR EACH, and that is the whole split below. The device's own path
// (`/d/<id>/device`) is UNCHANGED: it proves it holds the device key (`admits`, `relay/admission.ts`) and
// offers a MACHINE lease. EVERY OTHER PATH IS A PHONE'S, and a phone proves itself with a CLIENT lease -
// signed by the same account key under its own prefix, naming the device in the path - so a phone no longer
// needs the device key, and the device key never leaves the machine. `relay/lease.ts` is both formats, and
// this file only decides which one a path asks for.
//
// What is left is a handshake from a holder of the key, and it is routed by ONE lookup:
// `idFromName(deviceId)`. That IS the routing table - there is no index, no registry and no row anywhere
// that says which device is connected, or which ids exist, because the answer to the first question lives in
// one object's socket list and the second has no answer: an id is valid when a key makes it. A device that
// is not dialled in is still a valid name with an object behind it; the object is what says "no device
// here" (503), since the edge cannot know it without asking.
import { admits } from "../admission.ts";
import { clientAnswer, isClientDocument, SW_ASSET, SW_PATH } from "./remote.ts";
import { isDevicePath, isUpgrade, routeOf } from "./routing.ts";
import { clientLeaseOffered, leaseOffered, verifyClientLease, verifyLease } from "../lease.ts";
import { note, refusal } from "./say.ts";
import type { RelayEnv } from "./workerd.ts";

// The class the `[[durable_objects.bindings]]` migration names. A Worker that does not export it fails to
// deploy rather than failing at the first connection.
export { RelayDevice } from "./object.ts";

// THE SERVICE WORKER, OUT OF THE WORKER'S OWN ASSETS DIRECTORY.
//
// `/d/*` reaches the Worker before the asset layer does (`wrangler.toml` `run_worker_first`), so the one
// file the edge serves that is neither a document nor a client file is fetched from `env.ASSETS` here.
//
// THE TWO HEADERS ARE THE POINT OF THE ROUTE, and neither can be left to `_headers` alone:
//
//   - `service-worker-allowed: /` is what lets a script at `/d/sw.js` be registered with SCOPE `/`, which
//     is the only scope that can see the client's root-absolute paths (`/sessions`, `/provider`) -- the
//     fact `client/remote.js` records. Without it the browser refuses the registration outright.
//   - `no-cache` is what makes a new deploy's worker replace the old one: a browser keeps a worker for
//     weeks, and its own update check must not be answered out of a cache.
//
// A RESPONSE THAT IS NOT JAVASCRIPT IS A 503 AND NOT A PAGE: the asset layer's single-page fallback
// answers a missing file with the SHELL, and a service worker script that is a page is a registration
// that fails with nothing anywhere saying why.
async function serviceWorker(request: Request, env: RelayEnv): Promise<Response> {
  if (env.ASSETS === undefined) {
    note("refused NO_ASSETS");
    return refusal(503, "this relay cannot serve its worker script: no assets binding");
  }
  const answer = await env.ASSETS.fetch(new Request(new URL(SW_ASSET, request.url)));
  const type = answer.headers.get("content-type") ?? "";
  if (answer.status !== 200 || !type.includes("javascript")) {
    note("refused NOT_AN_ASSET");
    return refusal(503, "this relay has no worker script at that address");
  }
  const headers = new Headers(answer.headers);
  headers.set("service-worker-allowed", "/");
  headers.set("cache-control", "no-cache");
  return new Response(answer.body, { status: 200, headers });
}

const SHELL_ASSET = "/index.html";

/**
 * IS THE BROWSER LOADING THIS AS A WINDOW, rather than as the shell's own frame or a subresource?
 *
 * `Sec-Fetch-Dest` is the one honest answer, and it is the header this whole split rests on: `document`
 * for a top-level navigation, `iframe` for a frame, empty or `empty` for a `fetch()`. A client that sends
 * neither (an old browser, or a rig driving fetch by hand) is treated as NOT top-level, so the sketch --
 * the answer that has always been served -- is what an unknown caller keeps getting.
 */
export function isTopLevelDocument(request: Request): boolean {
  const dest = request.headers.get("sec-fetch-dest");
  const mode = request.headers.get("sec-fetch-mode");
  return dest === "document" && (mode === null || mode === "navigate");
}

/** THE SHELL, out of the Worker's own assets -- the same directory `/d/sw.js` is read from. */
async function shellDocument(request: Request, env: RelayEnv): Promise<Response> {
  if (env.ASSETS === undefined) {
    note("refused NO_ASSETS");
    return refusal(503, "this relay has no shell to send");
  }
  const answer = await env.ASSETS.fetch(new Request(new URL(SHELL_ASSET, request.url)));
  const headers = new Headers(answer.headers);
  headers.set("cache-control", "no-cache");
  headers.set("x-content-type-options", "nosniff");
  return new Response(answer.body, { status: answer.status, headers });
}

export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const url = new URL(request.url);
    // THE EDGE'S OWN CLIENT FIRST, and BEFORE `routeOf`: `/d/sw.js` has no device in it at all, and the
    // client's documents and files resolve a device the relay's own rules have no answer for. Nothing
    // here wakes an object -- that is the whole split: a request for the client costs this Worker a
    // string out of its own bundle, and the tunnel is a browser's business (`assets/d/sw.js`).
    if (url.pathname === SW_PATH) return await serviceWorker(request, env);
    // A TOP-LEVEL DOCUMENT NAVIGATION IS THE SHELL'S (`relay/peer_page.ts` `phonePage`), NOT LOOMD'S
    // SKETCH. Measured on the live Worker 2026-10-16, and it is the whole of the owner's phone saying
    // `connecting…` forever: `/` was answered with LOOMD's page sketch, whose script opens a WebSocket
    // to LOOMD's own `/ws`; the shell that knows how to carry that socket (`sw.ts` injects
    // `/__loom/frame.js` into a FRAME, and `frame.js` replaces the page's WebSocket with one that goes
    // down the tunnel) was never sent, so no service worker was ever registered (measured:
    // `navigator.serviceWorker.controller === null`), so the socket was dialled straight at the edge --
    // and a WebSocket upgrade cannot reach a Worker.
    //
    // THE BROWSER TELLS THE TWO APART, which is what makes this possible at all: a top-level document
    // navigation arrives with `Sec-Fetch-Dest: document`, and the shell's own frame asking for the same
    // URL arrives with `Sec-Fetch-Dest: iframe`. So the shell is served where a window is the reader, and
    // LOOMD's sketch keeps being served where the shell's frame is -- exactly the split `sw.ts`
    // `goesToTunnel` already assumes.
    if (isTopLevelDocument(request) && isClientDocument(url.pathname)) {
      return await shellDocument(request, env);
    }
    const answer = clientAnswer(url.pathname);
    if (answer !== null) return answer;
    const route = routeOf(url);
    if (route === null) {
      note("refused NOT_A_DEVICE_URL");
      return refusal(404, "this relay routes by device id and this URL names none");
    }
    if (!isUpgrade(request.headers)) {
      note("refused NOT_AN_UPGRADE");
      return refusal(426, "this relay moves WebSockets only");
    }
    // THE DEVICE'S DOOR, and NOTHING BELOW THIS CHANGED with the arrival of client leases: missing,
    // malformed, another device's and two tokens are ONE answer, so a refusal is not a question anyone can
    // probe. The body names the rule and quotes nothing the client sent.
    const protocols = request.headers.get("sec-websocket-protocol");
    if (isDevicePath(route.path)) {
      if (!await admits(route.id, protocols)) {
        note("refused NOT_ADMITTED");
        return refusal(403, "this relay admits only holders of the device's key");
      }
      // ENTITLEMENT, AND IT SITS HERE FOR THE SAME REASON ADMISSION DOES: `env.RELAY_DEVICE.get(...)` is
      // what wakes an object, so a device with no lease must cost nothing - one offline signature check and
      // a 403, with the object never created, woken or billed.
      //
      // THIS REFUSAL IS ALLOWED TO SAY MORE THAN THE ONE ABOVE, and that asymmetry is deliberate: a caller
      // that reached this line has ALREADY PROVED IT HOLDS THE DEVICE KEY, so telling it "no subscription
      // for this device" tells a stranger nothing - it is a sentence for the person holding the phone, who
      // otherwise sees only "cannot connect" and has nothing to act on. The body still quotes nothing.
      if (!await verifyLease(env.LEASE_PUBLIC_KEY, leaseOffered(protocols), route.id, Date.now())) {
        note("refused NOT_ENTITLED");
        return refusal(403, "this device has no relay subscription");
      }
      return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(route.id)).fetch(request);
    }
    // EVERY OTHER PATH IS A PHONE'S, and ONE check admits it: a client lease, signed for THIS device, that
    // has not run out. There is no admission token to look for and no device key to derive one from - the
    // phone never had to hold it - and the sentence below is the only thing a refused phone is told.
    //
    // A REVOKED PHONE IS REFUSED BY EXPIRY AND NOT BY A LOOKUP: the account stops renewing the `clientId`,
    // so the lease in the phone's hand runs out - minutes later - and this line is what it meets.
    if (
      !await verifyClientLease(
        env.LEASE_PUBLIC_KEY,
        clientLeaseOffered(protocols),
        route.id,
        Date.now(),
      )
    ) {
      note("refused NOT_ENTITLED");
      return refusal(403, "this phone has no client lease for this device");
    }
    return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(route.id)).fetch(request);
  },
};
