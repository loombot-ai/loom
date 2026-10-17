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
import { CLIENT_PAGE_ASSET, CLIENT_PAGE_PATH, clientAnswer, SW_ASSET, SW_PATH } from "./remote.ts";
import { CLIENT_SOCKET_PATH, isClientPath, isDevicePath, isUpgrade, routeOf } from "./routing.ts";
import {
  clientLeaseOffered,
  leaseOffered,
  parseClientLease,
  verifyClientLease,
  verifyLease,
} from "../lease.ts";
import { note, refusal } from "./say.ts";
import type { RelayEnv } from "./workerd.ts";

/**
 * ONE SENTENCE FOR EVERY REFUSAL ON A CLIENT'S PATH, and there are three of them: the tunnel a phone holds
 * (`/d/<id>/panel`), a session's own socket, and the client's own socket. A prober must not be able to ask
 * which half was wrong - whether the path was outside the class or the lease was no good - so the bytes are
 * the same on all three and the body quotes nothing the caller sent (`say.ts`).
 */
const NO_CLIENT_LEASE = "this phone has no client lease for this device";

// The class the `[[durable_objects.bindings]]` migration names. A Worker that does not export it fails to
// deploy rather than failing at the first connection.
export { RelayDevice } from "./object.ts";

// THE SERVICE WORKER, OUT OF THE WORKER'S OWN ASSETS DIRECTORY -- one of the TWO files this edge reads
// through that binding, the other being the client's own document (`clientPage` below).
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
 * THE CLIENT'S OWN DOCUMENT, OUT OF THE SAME ASSET DIRECTORY AND THROUGH THE SAME BINDING AS THE WORKER
 * SCRIPT ABOVE -- and it is a ROUTE because with `run_worker_first` nothing else can be one.
 *
 * WHY THE PATH IS THE DIRECTORY (`/client/`, `remote.ts` `CLIENT_PAGE_PATH`) AND NOT THE FILE NAME.
 * The built document is `relay/worker/assets/client/index.html` (`relay/peer/build.ts` `CLIENT_PAGE_OUT`),
 * and the address a browser has for it is the DIRECTORY: an asset layer canonicalises a directory's index
 * file to that directory, so `/client/index.html` is a 307 to `/client/` wherever an asset layer answers at
 * all (MEASURED: `relay/worker/new_page_check.ts`). A second route for the file name would be a second
 * door to one document, at an address no person types -- and the rig asks this edge for BOTH spellings, so
 * the two answers are measured rather than assumed: `/client/` is the page, `/client/index.html` is not a
 * route and stays the relay's own 404.
 *
 * AND THE BINDING ANSWERS THE FILE RATHER THAN THE DIRECTORY, which is why the fetch below names the file:
 * MEASURED on this tree's own configuration under `wrangler dev` (`run_worker_first = true`, unchanged),
 * `GET /client/` comes back 200 text/html, no-cache, 136590 bytes BYTE-IDENTICAL to
 * `relay/worker/assets/client/index.html`; `GET /client/index.html` is 404; `GET /client/ws` is still 426
 * (the socket's path, not a document); `GET /nope` is 404.
 *
 * THE PAGE IS PUBLIC, AND THAT IS WHAT IT IS FOR RATHER THAN A POLICY. This is the document a browser
 * fetches BEFORE it holds anything -- before a lease, before a ticket, before it has ever spoken to the
 * account -- and it is the same bytes for every visitor, so there is no admission to check and no
 * entitlement to consult. An admission check added here would refuse the one request the page exists to
 * answer: a visitor who has nothing yet. `routing.ts` `isClientPath` has no member for this path on
 * purpose -- that class is what a client LEASE buys, and this document is bought by nobody.
 *
 * AND IT DOES NOT REPLACE THE ARTIFACT'S THREE. What a window at `/`, `/a/<id>` and `/settings` gets is
 * still `clientAnswer` below, which is the old path; `tests/relay_migration_test.ts` pins both halves
 * while both are alive, and this one by driving the Worker with a binding that answers ONE file.
 */
async function clientPage(request: Request, env: RelayEnv): Promise<Response> {
  if (env.ASSETS === undefined) {
    note("refused NO_ASSETS");
    return refusal(503, "this relay cannot serve its own page: no assets binding");
  }
  const answer = await env.ASSETS.fetch(new Request(new URL(CLIENT_PAGE_ASSET, request.url)));
  const type = answer.headers.get("content-type") ?? "";
  if (answer.status !== 200 || !type.includes("html")) {
    note("refused NOT_AN_ASSET");
    return refusal(503, "this relay has no page at that address");
  }
  const headers = new Headers(answer.headers);
  // A DOCUMENT IS NEVER IMMUTABLE, the same rule `clientAnswer` gives the edge's other three: this one
  // inlines the current build's bundle, so a browser must revalidate it rather than keep yesterday's page,
  // whose socket path and markup may have moved with it.
  headers.set("cache-control", "no-cache");
  headers.set("x-content-type-options", "nosniff");
  return new Response(answer.body, { status: 200, headers });
}

/**
 * THE CLIENT'S OWN SOCKET: THE ONE PATH AT THIS EDGE THAT DERIVES A DEVICE INSTEAD OF READING ONE OUT OF THE
 * URL, and the shape is why (`routing.ts` `CLIENT_SOCKET_PATH`: the page's address carries no device either,
 * and the lease names the machine).
 *
 * THE ORDER IS THE ONE EVERY OTHER PATH TAKES: the upgrade, and then the credential. A non-upgrade is the 426
 * it is below a device, and every way of having no lease is one 403 with the same bytes and no signature
 * check - so this branch cannot be asked whether the path, the length or the signature was the problem.
 *
 * `verifyClientLease` IS ASKED ABOUT THE ID THE LEASE ITSELF NAMES, and that is not a loophole: the device id
 * is INSIDE the signed payload, so the signature is what makes it a fact, and the comparison the function
 * makes everywhere else (lease id against the id in the path) has nothing here to compare - there is no id in
 * the path.
 *
 * AND NO SECOND COPY OF THE ID RULE IS WRITTEN HERE, which is a decision rather than an omission: a device id
 * reaches `idFromName` below only if `parseClientLease` accepted it, and that reader already refuses anything
 * that is not `/^[0-9a-f]{32}$/` (`relay/lease.ts` `commonFields`). A second check would be the kind of
 * safeguard that reads well and can never fire - the mutation that removed it left every test green, which is
 * how it was found instead of argued about.
 *
 * AND THE ACTIONS, WHICH HAVE NO ADMISSION HERE AT ALL. The four paths the client's inventory names
 * (`/sessions`, `/provider`, `/a/<id>/rename`, `/close` - five method entries over four paths) never arrive
 * at this edge as URLs, which is why `isClientPath` has no member for them: a non-upgrade at the relay's own
 * name is a 426 unless it is one of the client's documents or its worker script, and a Worker cannot carry
 * one into the tunnel either - this object is a frame mux and the frames are sealed end to end between the
 * browser and the device. So the client makes each call the way `relay/peer_http.ts` already does: ONE STREAM
 * over this socket, a request head, a body and an answer (`relay/http.ts`). THE LEASE IS THEREFORE PRESENTED
 * ONCE, ON THIS HANDSHAKE, and the actions inherit it instead of carrying a second copy of it that could
 * drift.
 *
 * WHAT ADMITS AN ACTION AT THE FAR END IS THE MACHINE'S OWN DOOR, and not a cookie: `relay/door.ts` stamps
 * every request it hands back over loopback (`TunnelStamp`, from a secret `loomd/serve.ts` mints once per
 * process), and `loomd/routes.ts:1372` is the one line that reads it - a request is admitted when it is
 * paired OR when it carries the mark. `loomd/auth.ts` states the argument, in its own comment on `viaRelay`:
 * "IT IS A SECOND WAY IN AND IT IS MEANT TO BE. The relay's edge has already refused every browser that held
 * no account-signed client lease for this device." The client holds no loomd cookie and does not need one.
 */
async function clientSocket(request: Request, env: RelayEnv): Promise<Response> {
  if (!isUpgrade(request.headers)) {
    note("refused NOT_AN_UPGRADE");
    return refusal(426, "this relay moves WebSockets only");
  }
  const wire = clientLeaseOffered(request.headers.get("sec-websocket-protocol"));
  const named = parseClientLease(wire);
  if (named === null) {
    note("refused NOT_ENTITLED");
    return refusal(403, NO_CLIENT_LEASE);
  }
  const held = await verifyClientLease(
    env.LEASE_PUBLIC_KEY,
    wire,
    named.fields.deviceId,
    Date.now(),
  );
  if (held === null) {
    note("refused NOT_ENTITLED");
    return refusal(403, NO_CLIENT_LEASE);
  }
  return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(held.deviceId)).fetch(request);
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
    // AND THE CLIENT'S OWN DOCUMENT, at the DIRECTORY's URL, and it is up here for the same reasons the
    // two branches around it are: it costs this Worker a file out of its own bundle and wakes no object,
    // and it is PUBLIC -- the document a browser fetches before it holds a lease, the same bytes for every
    // visitor, so there is no admission to add to it (`clientPage` above says why the path is a directory).
    if (url.pathname === CLIENT_PAGE_PATH) return await clientPage(request, env);
    // AND THE CLIENT'S OWN SOCKET, which is the edge's other kind of client path and the only one whose
    // device is not in the URL at all. It costs no object either when the lease is no good, which is why it
    // is answered up here rather than below `routeOf`.
    if (url.pathname === CLIENT_SOCKET_PATH) return await clientSocket(request, env);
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
    // EVERY OTHER PATH IS THE TUNNEL'S, AND ONLY THE CLIENT'S OWN PATHS ARE ANSWERED AT ALL. A client lease
    // admits a caller, and `isClientPath` says which paths there are to admit: the tunnel a client holds down
    // `/panel`, and a session's own socket. There is no admission token to look for and no device key to
    // derive one from - neither holds it - and ONE sentence is all a refused caller is ever told, whether the
    // path was outside the class or the lease was no good.
    //
    // THE CLASS IS THE OWNER'S NARROWING (2026-10-17), and it exists because the second reading was MEASURED
    // to be WIDER than the decision: this edge read a credential and no path, so a lease whose sentence means
    // a socket on this device was admitting EVERY path below a device, and a remote lease could put `/stop`
    // on the machine. What a client actually dials here is two shapes, so the class is those two and nothing
    // else; `relay/worker/routing.ts` says why each shape is exact rather than approximate.
    //
    // THE PATH IS CHECKED FIRST AND THE REFUSAL IS THE SAME BYTES, deliberately: a prober must not be able to
    // ask which half was wrong, an out-of-class path costs no signature check, and nothing is woken either
    // way. It is an entitlement boundary and not a second router - no path is handed anywhere new, and what
    // the caller below reaches is the same object the panel tunnel reaches.
    if (!isClientPath(route.path)) {
      note("refused NOT_ENTITLED");
      return refusal(403, NO_CLIENT_LEASE);
    }
    // THE CREDENTIAL LINE BELOW ANSWERS ONLY THE CREDENTIAL, never how many: a socket takes one of the SAME
    // eight browser slots a phone's tunnel takes (`relay/worker/object.ts` `browserArrives`), which is the
    // owner's decision of the same date rather than an oversight.
    //
    // TWO THINGS PIN IT AND NEITHER IS A COMMENT. `tests/relay_worker_test.ts` dials the panel, a socket and
    // a path OUTSIDE the class with the SAME seven credentials: admitted for the first two on a live lease,
    // refused for every credential on the third. `relay/peer/dev_check.ts` dials the same three against real
    // workerd - the panel and the socket 101 on a live lease, `/stop` 403 even with one.
    //
    // A REVOKED PHONE IS REFUSED BY EXPIRY AND NOT BY A LOOKUP: the account stops renewing THIS PHONE, so
    // the lease in its hand runs out - minutes later - and this line is what it meets. NOTHING HERE NAMES
    // WHICH PHONE IT IS, and nothing needs to: `clientId` was deleted from the format (2026-10-17).
    if (
      !await verifyClientLease(
        env.LEASE_PUBLIC_KEY,
        clientLeaseOffered(protocols),
        route.id,
        Date.now(),
      )
    ) {
      note("refused NOT_ENTITLED");
      return refusal(403, NO_CLIENT_LEASE);
    }
    return env.RELAY_DEVICE.get(env.RELAY_DEVICE.idFromName(route.id)).fetch(request);
  },
};
