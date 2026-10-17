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
import { CLIENT_PAGE_ASSET, CLIENT_PAGE_PATH } from "./remote.ts";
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

/**
 * THE CLIENT'S OWN DOCUMENT, OUT OF THE WORKER'S OWN ASSET DIRECTORY AND THROUGH THE `ASSETS` BINDING.
 * IT IS THE ONLY DOCUMENT THIS EDGE SERVES, and the only asset it reads (see `remote.ts`).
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
 * AND IT REPLACED THE ARTIFACT'S THREE RATHER THAN JOINING THEM. `/`, `/a/<id>` and `/settings` used
 * to be `clientAnswer` rendering that artifact, and the page they carried needed a service worker this
 * edge served; ALL OF THAT IS GONE (2026-10-17, and `remote.ts` keeps the argument). What a path that is
 * none of the above meets now is the URL rule below: this relay routes by device id, and `/` names none.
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
  // A DOCUMENT IS NEVER IMMUTABLE: this one inlines the current build's bundle, so a browser must
  // revalidate it rather than keep yesterday's page, whose socket path and markup may have moved.
  headers.set("cache-control", "no-cache");
  headers.set("x-content-type-options", "nosniff");
  return new Response(answer.body, { status: 200, headers });
}

/**
 * THE ROOT OF THIS HOST IS THE WAY IN, AND IT IS NOT A DOCUMENT.
 *
 * THE ADDRESS IS THE ACCOUNT'S OWN. `apps/loom-account/src/clients.ts` `phoneLink` is
 * `RELAY_ORIGIN + "/?ticket=" + ticket`: a person presses 'use on this device' on the account, the
 * account mints a client and a one-time ticket, and the browser is sent to the ROOT of this host with that
 * ticket on it. That is the one link a phone ever follows, and until this line existed it met the URL rule
 * below - 'this relay routes by device id and this URL names none' - so the front door of the whole client
 * channel was a 404. `tests/relay_migration_test.ts` is where that fact was asserted.
 *
 * WHY A REDIRECT AND NOT THE PAGE'S BYTES AT TWO ADDRESSES. The document has ONE address, `/client/`, and
 * `tests/relay_migration_test.ts` asserts where the built file is served from; serving the same bytes at a
 * second path would be a second place for a stale copy to hide, which is the failure the family's byte
 * comparison exists to catch. An address that is a WAY IN is not a second document, and after the redirect
 * the browser holds the page's own address - a reload, a bookmark and a history entry all name the page.
 *
 * THE QUERY STRING IS CARRIED, because it IS the credential's delivery: `?ticket=` is what the page reads
 * (`relay/peer/client_page.ts` `boot`) and spending it at the account is what puts a lease in the tab.
 * Nothing here reads it, and that is the relay's own rule about what it is allowed to see.
 */
function rootIsTheWayIn(url: URL): Response {
  return Response.redirect(new URL(CLIENT_PAGE_PATH + url.search, url).toString(), 307);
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
 * name is a 426 unless it is one of the edge's own paths, and a Worker cannot carry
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
    // AND THE CLIENT'S OWN DOCUMENT, at the DIRECTORY's URL, and it is up here for the same reasons the
    // two branches around it are: it costs this Worker a file out of its own bundle and wakes no object,
    // and it is PUBLIC -- the document a browser fetches before it holds a lease, the same bytes for every
    // visitor, so there is no admission to add to it (`clientPage` above says why the path is a directory).
    if (url.pathname === CLIENT_PAGE_PATH) return await clientPage(request, env);
    // AND THE ROOT, WHICH IS WHERE THE ACCOUNT'S OWN LINK LANDS (`phoneLink`: `RELAY_ORIGIN + "/?ticket="
    // + ticket). It is a way IN and not a second document - `rootIsTheWayIn` below says why.
    if (url.pathname === "/") return rootIsTheWayIn(url);
    // AND THE CLIENT'S OWN SOCKET, which is the edge's other kind of client path and the only one whose
    // device is not in the URL at all. It costs no object either when the lease is no good, which is why it
    // is answered up here rather than below `routeOf`.
    if (url.pathname === CLIENT_SOCKET_PATH) return await clientSocket(request, env);
    // THE ARTIFACT'S THREE DOCUMENTS USED TO BE ANSWERED HERE, and they are not any more: `/`, `/a/<id>`
    // and `/settings` were `clientAnswer` rendering `relay/worker/remote_assets.json` into loomd's own
    // sketch, and the page they carried (`client/remote.js`) held the tunnel and registered the service
    // worker this edge served. THE PAGE AND THE WORKER WERE ONE RETIREMENT -- the page refuses to start
    // without the registration -- and they went together, with the artifact and the file map behind them.
    // What a path that is none of the above meets now is the URL rule below: this relay routes by device
    // id, and `/` names none.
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
