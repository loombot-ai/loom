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
import { clientAnswer, SW_ASSET, SW_PATH } from "./remote.ts";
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

export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const url = new URL(request.url);
    // THE EDGE'S OWN CLIENT FIRST, and BEFORE `routeOf`: `/d/sw.js` has no device in it at all, and the
    // client's documents and files resolve a device the relay's own rules have no answer for. Nothing
    // here wakes an object -- that is the whole split: a request for the client costs this Worker a
    // string out of its own bundle, and the tunnel is a browser's business (`assets/d/sw.js`).
    if (url.pathname === SW_PATH) return await serviceWorker(request, env);
    // A TOP-LEVEL NAVIGATION IS THE PHONE'S OWN PAGE, AND THAT PAGE IS THE CLIENT'S DOCUMENT (measured
    // 2026-10-16, and it is the last of the three things this rig found). `clientAnswer` renders the
    // artifact's sketch for `/`, `/a/<id>` and `/settings`, and the page that sketch loads (`client/remote.js`,
    // the remote client) is the window that holds the tunnel and registers this relay's worker.
    //
    // THE SHELL AT `relay/worker/assets/index.html` IS NOT THAT PAGE, and serving it to a window is not a
    // split but a substitution: it is the SUPERSEDED hand-off (`relay/peer/main.ts` says so itself - a frame
    // around loomd's page, "what relay.loombot.dev/<device> used to serve", and `relay/peer/sw.ts` is the
    // worker both kinds of page register). Its document carries none of the phone's own markup - measured:
    // 0 occurrences of `#menu`, `#provbtn`, `#scrim` and `loomRemote` in 149628 bytes - so a window sent there
    // fails the phone rig's own checks by construction and throws on the first one that touches the page.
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
    // EVERY OTHER PATH IS THE TUNNEL'S - A PHONE'S TUNNEL OR A CLIENT'S SOCKET - and ONE check admits both:
    // a client lease, signed for THIS device, that has not run out. There is no admission token to look for
    // and no device key to derive one from - neither holds it - and the sentence below is the only thing a
    // refused caller is told.
    //
    // THE SECOND READING IS THE OWNER'S DECISION, AND IT IS INTENDED HERE RATHER THAN INHERITED FROM WHAT A
    // PATH IS NOT. A lease's sentence says two things at once (`relay/admission.ts` `clientLeaseProtocols`):
    // "an account may relay from this device until this instant" AND "it may open a socket on this device".
    // So what this line admits is a phone's tunnel down `/panel` AND a client's socket path - the shape loomd
    // answers at `/a/<id>/ws`, dialled through here as `/d/<id>/a/<session>/ws`. What that socket meets at
    // LOOMD is a different door and a decision this one does not make: §5 Phase 3 of the design says the
    // socket needs an admission of its own at loomd's end, and none of this line's yes is that.
    //
    // TWO THINGS PIN IT AND NEITHER IS A COMMENT. `tests/relay_worker_test.ts` dials a socket path beside the
    // panel one: ADMITTED on a live lease, and REFUSED on the same path for every credential that must not
    // admit a socket (none, run out, forged, another device's, the machine's). `relay/peer/dev_check.ts`
    // dials the same socket path on a raw handshake against real workerd, once with a live lease and once
    // with the lease that has run out.
    //
    // AND IT IS DELIBERATELY NOT ASKED WHAT A SOCKET PATH IS: this check reads a credential and not a path, so
    // it admits every path below a device that is not `/device` - `/v1/chat` and `/upload/...` with a socket -
    // and it counts nothing. What keeps the second reading from becoming a wider one is that a decision about
    // paths and counts has not been made, not that this line refuses anything it should not: one lease may
    // open as many sockets as the object's eight browser slots allow, beside the phone's own tunnel.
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
