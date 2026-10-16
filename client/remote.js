// THE TUNNEL, HELD BY THE PAGE: the remote client's own half, and the reason there are two builds at all
// (docs/client-split.md, docs/client-split-step2.md).
//
// THIS FILE IS THE REMOTE BUILD'S, and it is chosen by the BUILD rather than by a branch inside it: the
// local pass bundles `client/remote.local.js` in its place (`tools/page_build.ts` `localRemote`, where the
// measured argument is). It has to be that way, and one build proved it: every line below is a static import
// of `relay/`, an import is not a branch, and a module whose top level CALLS something is not one a bundler
// may drop -- building the local client with the remote branch defined away put `@noble` and the transport
// into `loomd/page_assets.json` anyway (session page 81,503 -> 143,800 bytes). So the two clients are one
// program with one difference, and the difference is a file: what a browser loads next is fixed once, here,
// without touching a single loomd.
//
// A CLIENT SERVED BY THE EDGE (`relay/worker/remote.ts`) IS AT THE ROOT OF A HOST OF ITS OWN -- `/` is the
// picker, `/a/<id>` a conversation, `/settings` the model page, its files and its worker under `/__loom/` --
// AND THE MACHINE HOLDING THE DATA IS NOT THAT HOST. Two facts follow, and this file is both of them:
//
//   1. THE WORKER. A service worker is the only thing a browser lets an origin put in front of its own
//      fetches, so one at the edge (`/__loom/sw.js`, registered at scope `/` because this client's paths are
//      ROOT-ABSOLUTE) is what carries a request to the machine. It HOLDS NOTHING: a worker is killed when it
//      is idle, so every request starts by asking the windows which of them holds a tunnel, and the holder
//      answers with THE DEVICE IT HOLDS -- the page's address no longer names one (`{t:"hold?", device,
//      wire}`, `device` being null when the worker has to ask).
//   2. THE TUNNEL. This page is that window. `relay/peer/main.ts` is the SUPERSEDED shell's version of the
//      same thing (a frame around loomd's page, at the relay's root before this client existed), and the
//      three pieces under it are REUSED VERBATIM rather than re-derived:
//      `relay/peer.ts` (the link), `relay/peer_http.ts` (one stream, one HTTP exchange) and
//      `relay/peer/credential.ts` (where the credential lives). What is NOT here is the phone's shell:
//      no frame and no hand-off navigation (the edge serves this client's own documents, so the page the
//      person is looking at IS the page), no ticker, no banner, no input, and no socket shim.
//
// THE WIRE IS `relay/worker/assets/d/sw.js`'s, message for message:
//
//   page   -> worker   {t:"wire?"} with a port        the worker answers {t:"wire", wire}
//   worker -> every window {t:"hold?", device, wire} with one port each; a window holding a tunnel and
//                                                     speaking THAT wire answers {t:"yes", device} -- its
//                                                     own device, which is how the worker learns it when
//                                                     `device` is null -- and every other window says nothing
//   worker -> that window {t:"req", method, target, headers, body, dest}
//   window -> worker   {t:"head", status, headers}, then {t:"data", buf}..., then {t:"end"} or
//                      {t:"error", why}
//   worker -> window   {t:"cancel"}                   the reader gave up
//
// `target` IS ALREADY THE MACHINE'S OWN PATH: the worker strips `/d/<device>` before it hands a request
// over, because loomd has no handling of that prefix at all (measured; see the worker's own top). A
// ROOT-ABSOLUTE path is already loomd's own and is passed through as it is.
//
// `wire?` IS ASKED BEFORE ANY OF IT IS TRUSTED. A browser keeps a worker for weeks, so the one in control
// may be OLDER than this page; an old worker's `hold?` carries no `wire` and finds no holder, which is a
// 503 with a sentence rather than a request handed to a dialect this page cannot read. Asking first turns
// that into the one thing a person can act on -- reload -- and that is the phone's `STALE_WORKER`.
//
// AND ONE THING THE PAGE CANNOT DO, said here rather than found later: a WebSocket handshake never reaches
// a service worker, so the panel's own `/ws` does NOT go down the tunnel. Its poll does, which is the
// fallback `sw.js` names at its own top.
import { clientLeaseProtocols } from "../relay/admission.ts";
import { PeerClient, peerSessions, webSocketTransport } from "../relay/peer.ts";
import { PeerHttp, PeerTunnelError } from "../relay/peer_http.ts";
import {
  browserAead,
  browserDeviceIdOfKey,
  browserKeyFromTranscript,
} from "../relay/peer_crypto.ts";
import {
  ACCOUNT_ORIGIN,
  claimTicket,
  clearCredential,
  CREDENTIAL_KEY,
  isExpired,
  needsRenewal,
  readCredential,
  renewCredential,
  ticketFromSearch,
  writeCredential,
} from "../relay/peer/credential.ts";

/** THE TUNNEL'S PREFIX: `/d/<device>/...`, the shape `relay/worker/routing.ts` reads one bit of. */
const CLIENT_PREFIX = "/d/";

/**
 * The worker the edge serves -- at `/__loom/sw.js`, out of the file `relay/worker/remote.ts` `SW_ASSET` names
 * -- and the scope it is registered at (see the top of this file).
 */
const SW_PATH = "/__loom/sw.js";

/** THE WIRE THIS PAGE SPEAKS, and it is `relay/worker/assets/d/sw.js`'s `WIRE`: the two have to agree. */
const WIRE = 1;

/** How long a worker has to say which wire it speaks. One that never does is one from before wires were named. */
const WIRE_MS = 2000;

/** How long this page waits for the RIGHT worker to control it before it says what to do (`main.ts`). */
const CONTROL_MS = 8000;

/** The link's own clock, one tick a second (`peer.ts` `tick`). Not a UI: nothing anywhere is drawn from it. */
const TICK_MS = 1000;

/** How many times one exchange is asked again after a RETRYABLE failure (`main.ts` `RETRIES`). */
const RETRIES = 3;

/**
 * WHERE THE RELAYED DOOR'S OWN COOKIE IS KEPT, per tab. A relayed answer's `Set-Cookie` cannot be installed
 * by JavaScript, so this keeps the value and puts it back on every tunnelled request -- the same thing
 * `main.ts` does, under this client's own key because both pages can be served by the same origin in a rig.
 */
const JAR_KEY = "loom-remote-cookie";

/** A device id, the rule `relay/worker/routing.ts` reads a routing key by. One rule, one reader, two halves. */
const DEVICE_ID = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const NO_WORKER =
  "This browser cannot hold the tunnel this machine is reached through (no service worker: a private " +
  "window, Lockdown Mode, or an address that is not https).";

const STALE_WORKER =
  "A newer version of this client was installed and this tab is still running the old one. Reload the page.";

const NO_TICKET =
  "This browser holds no credential for this machine. Sign in at loombot.ai and open this address again.";

const WILL_NOT_STORE =
  "This browser will not keep the credential (no localStorage), so it lasts only while this tab stays open.";

/**
 * WHAT THIS CLIENT IS DOING, WITHOUT A UI. There is no banner here -- this is the client, not a shell around
 * one -- so the state a person (or a rig) can read is one object on the window and one line per CHANGE on
 * the console. `state` is what this file decided; `link` is the transport's own phase, written by the tick.
 */
const face = {
  state: "starting",
  why: "",
  deviceId: null,
  link: "offline",
  requests: 0,
};

function say(state, why) {
  const next = why ?? "";
  if (face.state === state && face.why === next) return;
  face.state = state;
  face.why = next;
  // THE TWO HOLES IN THE PAGE THE EDGE SERVED ARE FILLED HERE, AND IT IS DELIBERATELY THE ONE PLACE
  // EVERY PATH GOES THROUGH. `say("holding")` is written at five call sites, and a call beside one of
  // them is a call beside none of them: MEASURED IN CHROME 2026-10-14, the page held the tunnel
  // (`loomRemote.state` "holding", 11 requests served) and both boxes were still EMPTY, because the
  // path that had got there was another one. `say` already returns early when nothing changed, so this
  // runs once per state change and not once per call.
  //
  // THE FAILURE IS PRINTED. An empty box is a worse page, and a silent `catch` is how it would stay
  // unexplained -- the first version of this swallowed the error and cost a round.
  try {
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.loomRemote = state;
    }
  } catch {
    // A rig with a made-up document needs no attribute.
  }
  console.info("loom remote: " + state + (next === "" ? "" : " - " + next));
}

// --- the two addresses this file reads -----------------------------------------------------------------

/**
 * THE DEVICE IN A DEVICE-SCOPED ADDRESS, or null. THE FALLBACK AND NOT THE WAY IN: a phone is landed at the
 * ROOT of this host now, so the device comes from the CREDENTIAL (`relay/peer/credential.ts`) and is
 * remembered for the next visit (`lastDevice`). What still answers here is the device-scoped address a rig
 * and the older `/d/<device>/...` form use.
 */
export function deviceInPath(pathname) {
  if (pathname.indexOf(CLIENT_PREFIX) !== 0) return null;
  const below = pathname.slice(CLIENT_PREFIX.length);
  const cut = below.indexOf("/");
  const id = (cut === -1 ? below : below.slice(0, cut)).toLowerCase();
  return DEVICE_ID.test(id) ? id : null;
}

/**
 * THE RELAY'S OWN SOCKET FOR ONE DEVICE, out of the origin this page was served from -- which is the edge's,
 * because the edge is what serves this page. `https` becomes `wss`, everything else `ws`; the path is the
 * machine's own shape (`/d/<device>/panel`), which the relay reads one bit of (`routing.ts`).
 */
export function tunnelUrl(origin, deviceId) {
  const socket = origin.startsWith("https:")
    ? "wss:" + origin.slice("https:".length)
    : "ws:" + origin.slice("http:".length);
  return socket + CLIENT_PREFIX + deviceId + "/panel";
}

/**
 * THE CREDENTIAL, UNDER THE DEVICE IT IS FOR. One origin serves EVERY device a person looks at now, so the
 * phone's one key (`credential.ts` `CREDENTIAL_KEY`) would let two devices overwrite each other's; the store
 * is wrapped and the item is named by the device. Everything else about it is `localStorage`, as it is on a
 * phone: a credential must be readable SYNCHRONOUSLY at boot, and it is replaced wholesale every few minutes.
 */
function storeFor(deviceId) {
  return deviceStore(realStore(), deviceId);
}

/** `localStorage`, or null for a browser that will not give it up (a locked-down one throws on the READ). */
function realStore() {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

/**
 * WHICH DEVICE THIS BROWSER WAS LAST LET IN TO, and why it has to be written down.
 *
 * THE ADDRESS DOES NOT NAME A DEVICE ANY MORE. A phone's page is the ROOT of `relay.loombot.ai` now, so a
 * returning browser that opens `/` has a CREDENTIAL and no address to read the device out of. The credential
 * store is keyed BY DEVICE (`storeFor`), which is what lets one browser hold credentials for several
 * machines -- and is exactly why the device cannot be recovered from it by guessing. This is the pointer.
 */
const LAST_DEVICE_KEY = CREDENTIAL_KEY + ":last";

/** The device this browser was last let in to, or null. Junk is null, as everywhere on this page. */
export function lastDevice() {
  const real = realStore();
  try {
    const said = real === null ? null : real.getItem(LAST_DEVICE_KEY);
    return said !== null && DEVICE_ID.test(said) ? said : null;
  } catch {
    return null;
  }
}

/** Remember it, for the next visit that arrives with no address to read. A refusal to store is not an error. */
export function rememberDevice(deviceId) {
  const real = realStore();
  try {
    if (real !== null) real.setItem(LAST_DEVICE_KEY, deviceId);
  } catch {
    // nothing can be remembered with a storage that refuses writes
  }
}

/**
 * WHICH MACHINE THIS PAGE IS ABOUT, from the three places that can say, IN THE ORDER A PAGE MEETS THEM:
 * the address (the device-scoped form a rig and an old bookmark use), the pointer this browser wrote down
 * when its last claim worked (`lastDevice`), and last A TICKET IN THE ADDRESS.
 *
 * **A TICKET NAMES A MACHINE WITHOUT NAMING IT, AND THAT IS THE WHOLE OF THIS FUNCTION.** It was minted FOR
 * one (`apps/loom-account/src/clients.ts` `useDevice`), the account is the only party that knows which one,
 * and what the browser is handed is `relay.loombot.ai/?ticket=...` -- the account's own `phoneLink`, whose
 * comment says it in as many words: 'the device is not in the address ... the page takes it out of the
 * credential the exchange signs'. So a ticket gives this page not an id but THE RIGHT TO ASK, and
 * `known:false` is how that is said: there is no device to read a credential under YET (`deviceStore` names
 * the item by device), and the exchange is what fills it in -- `credentialFrom` reads the device out of the
 * account's own answer.
 *
 * MEASURED 2026-10-15 IN A REAL BROWSER, and it is why this function exists at all: `hold` read the address
 * and the pointer only, and STOPPED when both were empty -- BEFORE the ticket was looked at. A browser that
 * has never been to this host has neither, so **the one link the account hands a phone could not be claimed
 * by any browser**: the page answered `no-credential`, registered no service worker, and every request it
 * made went to the network instead of down a tunnel -- `/sessions` answered 404 by the relay, which is what
 * that looks like (a path that is the MACHINE's is the relay's own 404 when nothing carries it), an empty
 * panel, and 'add model' on the model control, forever. The two halves of the design disagreed about who
 * names the machine, and the client was the half that was wrong.
 *
 * null IS 'NOTHING HERE NAMES A MACHINE': no address, no pointer and no ticket is a page with no way to ask
 * anyone anything, and `NO_TICKET` is what it is told.
 */
export function deviceForPage(page) {
  const named = deviceInPath(page.pathname);
  if (named !== null) return { deviceId: named, known: true };
  if (page.remembered !== null) return { deviceId: page.remembered, known: true };
  if (page.ticket === null) return null;
  return { deviceId: null, known: false };
}

/**
 * THAT STORE, as a value: `real` is `localStorage` in a browser and a `Map` in a test
 * (`tests/remote_holder_test.ts`), which is the same seam `relay/peer/credential.ts` is written across.
 * `null` for a browser that will not keep anything: the credential in hand still works for this page's
 * life, which is what `WILL_NOT_STORE` says.
 */
export function deviceStore(real, deviceId) {
  if (real === null || real === undefined) return null;
  const key = CREDENTIAL_KEY + ":" + deviceId;
  const item = (name) => name === CREDENTIAL_KEY ? key : name;
  return {
    getItem: (name) => real.getItem(item(name)),
    setItem: (name, value) => real.setItem(item(name), value),
    removeItem: (name) => real.removeItem(item(name)),
  };
}

/**
 * A CREDENTIAL FOR THIS DEVICE, and where it comes from -- the same three states the phone's `boot()` has,
 * with no page to send anybody to:
 *
 *   1. A TICKET IN THE ADDRESS (`?ticket=`), which is how the account hands a browser over. It is spent
 *      here and never kept (`relay/peer/credential.ts`); WHAT IS KEPT IS THE LEASE.
 *   2. A CREDENTIAL THIS BROWSER ALREADY HOLDS, renewed when it is close to running out.
 *   3. THE ACCOUNT, ASKED DIRECTLY: `POST /devices/<id>/use` on the account's own origin, WHICH IS THIS
 *      PAGE'S OWN ORIGIN -- `loombot.ai/d/<id>/...` is the relay's and the rest of that origin is the
 *      account's (`docs/client-split-step2.md` 3) -- so a signed-in browser's cookie goes with it
 *      (`credentials: "include"`), it answers `{clientId, ticket}`, and the ticket is spent as in 1. ONE
 *      ORIGIN, ONE COOKIE, NO CORS.
 *
 *      IT IS READ AT RUNTIME (`accountAt` below), and that is the difference this page had to learn the
 *      hard way: the constant was the same thing on `loombot.ai` and a DIFFERENT origin on any other host,
 *      so the first-time flow could not run anywhere but production (`localhost:8080` got a CORS refusal
 *      from `https://loombot.ai`, which is the `Failed to fetch` a local run used to show).
 *
 * IT TAKES EVERYTHING IT NEEDS AS AN ARGUMENT -- the device, the fetch, the storage, the address's search
 * and the clock -- for the reason `credential.ts` does: this is the half a browser rig cannot reach without
 * an account, so it is the half a test drives (`tests/remote_holder_test.ts`).
 */
/**
 * WHERE THE ACCOUNT IS, AND IT IS NOT THIS PAGE'S OWN ORIGIN ANY MORE.
 *
 * The page is served by the relay's Worker at `relay.loombot.ai` and the account is `loombot.ai`: two hosts,
 * ONE registrable domain. That is what makes the credentialed renewal work -- `SameSite=Lax` asks for
 * SAME-SITE, not same-origin -- and it is why the account's session cookie is NOT widened with `Domain=`
 * (`apps/loom-account/src/http.ts`). The account's pages answer the exchange and the renewal CROSS-ORIGIN,
 * for exactly one origin, which is the CORS allowance in that same file.
 *
 * READ DEFENSIVELY, because this module is also driven from Deno (`tests/remote_holder_test.ts`), where
 * there is no global object to read at all; the constant is the answer there and everywhere else unless a
 * rig says otherwise -- `globalThis.loomAccountOrigin` is that seam, and it is how a rig points the client
 * at a stand-in account on another loopback port.
 */
function accountAt() {
  try {
    const said = globalThis.loomAccountOrigin;
    if (typeof said === "string" && said !== "") return said;
  } catch {
    // No global object here: the constant is the only answer left.
  }
  return ACCOUNT_ORIGIN;
}

export async function remoteCredential(opts) {
  const { deviceId, store, search, now } = opts;
  const ticket = ticketFromSearch(search);
  if (ticket !== null) {
    const claimed = await claimTicket({
      ticket,
      deviceId,
      accountOrigin: opts.accountOrigin,
      fetch: opts.fetch,
    });
    if (claimed.ok) return keep(store, claimed.credential, true);
    // A TICKET THAT DID NOT WORK IS STILL SPENT, and the address it came in on is not where it may stay:
    // `hold` takes it out of the bar either way, and what is left is the credential (if any) below.
    //
    // AND WHEN THE TICKET WAS THE ONLY THING NAMING A MACHINE, THERE IS NOTHING BELOW: a credential is kept
    // under a device's own key and this page has no device, and `/devices/<id>/use` is a question about a
    // machine this page cannot name. So the account's own sentence is the answer -- the one thing a person
    // holding a phone can act on (`ticket_spent` says press the button again).
    if (deviceId === null) return { ok: false, why: claimed.failure.why };
  }
  const held = store === null ? null : readCredential(store);
  if (held !== null && held.deviceId === deviceId && !isExpired(held, now)) {
    if (!needsRenewal(held, now)) {
      return { ok: true, credential: held, spentTicket: ticket !== null };
    }
    const renewed = await renewCredential({
      credential: held,
      accountOrigin: opts.accountOrigin,
      fetch: opts.fetch,
    });
    if (renewed.ok) return keep(store, renewed.credential, ticket !== null);
    if (renewed.failure.revoked) {
      // A KICK IS NOT RETRIED: the account says this `clientId` is gone, so the credential in hand is
      // worthless and the only honest thing left is to say so and let the link go (`main.ts`).
      if (store !== null) clearCredential(store);
      return { ok: false, why: renewed.failure.why };
    }
    // THE ACCOUNT COULD NOT BE REACHED, and an unreachable account is not a refusal: what is in hand still
    // works until it runs out, and the tick asks again -- the phone's decision, for the phone's reason.
    say("holding", renewed.failure.why);
    return { ok: true, credential: held, spentTicket: ticket !== null };
  }
  return await ticketFromAccount(opts, ticket !== null);
}

/**
 * THE ACCOUNT'S OWN STEP, and the one thing on this page that is NOT the machine's business: this browser
 * is signed in at the account (the cookie says so), it is asking for a one-time ticket for THIS device, and
 * the account answers `{clientId, ticket}` or a refusal. The shape of the request is the account's contract
 * and the account is another repository: what is here is a bare POST with the account's own content type,
 * which is the form every other call to it takes (`loomd/account.ts` `renewLease`, `revokeSelf`).
 */
async function ticketFromAccount(opts, spentTicket) {
  // A PAGE THAT CANNOT NAME A MACHINE HAS NOTHING TO ASK ABOUT: `/devices/<id>/use` exists for a device this
  // page already knows, and a URL built around no id (`/devices/null/use`) is a request nobody should make.
  if (opts.deviceId === null || opts.deviceId === undefined || opts.deviceId === "") {
    return { ok: false, why: NO_TICKET };
  }
  let answer;
  try {
    // THE CREDENTIAL THIS BROWSER ALREADY HOLDS IS SENT ALONG, and that is the whole of how a RE-pairing
    // replaces its own row instead of spending a second client slot (the account's quota counts clients, 8
    // per account: card t20261014-183000-c1nt). Only for THIS device: a credential for another machine is
    // not this browser's to spend here, and the account checks the id against the caller anyway.
    //
    // AND THE ORIGIN COMES FROM THE PAGE (`opts.accountOrigin`, filled from `accountAt()`): the constant
    // below is only the fallback, because on a local dev stack the account is not at loombot.ai and a
    // cross-origin POST with a JSON content type is a preflight away from `Failed to fetch`.
    const held = opts.store == null ? null : readCredential(opts.store);
    const mine = held !== null && held.deviceId === opts.deviceId
      ? { clientId: held.clientId }
      : {};
    answer = await opts.fetch(
      (opts.accountOrigin ?? ACCOUNT_ORIGIN) + "/devices/" + opts.deviceId + "/use",
      {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(mine),
      },
    );
  } catch (err) {
    return { ok: false, why: "the account could not be reached: " + describe(err) };
  }
  if (!answer.ok) {
    return {
      ok: false,
      why: answer.status === 401 || answer.status === 403
        ? NO_TICKET
        : "the account would not hand this browser a ticket for this machine (" + answer.status +
          ")",
    };
  }
  const body = await asJson(answer);
  const ticket = typeof body.ticket === "string" && body.ticket !== "" ? body.ticket : null;
  if (ticket === null) return { ok: false, why: "the account answered without a ticket" };
  const claimed = await claimTicket({
    ticket,
    deviceId: opts.deviceId,
    accountOrigin: opts.accountOrigin,
    fetch: opts.fetch,
  });
  if (!claimed.ok) return { ok: false, why: claimed.failure.why };
  return keep(opts.store, claimed.credential, spentTicket);
}

/** WHAT IS KEPT IS THE LEASE, never the ticket, and a browser that will not keep it is said (not failed). */
function keep(store, credential, spentTicket) {
  if (store !== null && !writeCredential(store, credential)) say("unkeepable", WILL_NOT_STORE);
  return { ok: true, credential, spentTicket };
}

/** A JSON body, or an empty one: a refusal from a proxy is not JSON and must not throw here. */
async function asJson(answer) {
  try {
    const parsed = await answer.json();
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// --- the tunnel ----------------------------------------------------------------------------------------

/**
 * THE LINK, THE TUNNEL OVER IT AND THE CREDENTIAL THEY WERE MADE FROM, in one object: an exchange reads the
 * CURRENT link out of it, because a renewal replaces the client (its protocols ARE the lease) and never the
 * tunnel. One page is about one device, so there is one of these.
 */
function holder(credential) {
  const held = {
    credential,
    client: null,
    tunnel: null,
    jar: cookieJar(),
    beat: 0,
    renewing: false,
  };
  held.tunnel = new PeerHttp({
    open: (claim) => held.client === null ? null : held.client.openStream(claim),
    onLost: (why, count) =>
      say("offline", why + " (" + count + " request" + (count === 1 ? "" : "s") + " lost)"),
  });
  dial(held);
  held.beat = setInterval(() => beat(held), TICK_MS);
  return held;
}

/** ONE DIAL, with the lease in hand: the same two objects and the same four arguments as the phone's page. */
function dial(held) {
  const previous = held.client;
  const credential = held.credential;
  held.client = new PeerClient({
    url: tunnelUrl(location.origin, credential.deviceId),
    // The free identifier and not `globalThis.WebSocket`: in a browser they are one thing, and a rig that
    // injects a fake has to be able to see the one this file dials with.
    transport: webSocketTransport(WebSocket),
    protocols: clientLeaseProtocols(credential.lease),
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      // THE DEVICE, PINNED BY ID: this page holds no key, so the HASH of the key the device presents is the
      // only thing that can say whether the device that greeted it is the one the credential names.
      pinnedDeviceId: credential.deviceId,
      deviceIdOf: browserDeviceIdOfKey,
    }),
    handler: held.tunnel,
    onLinkLost: (why) => held.tunnel.lost(why),
    log: () => {},
  });
  held.client.connect();
  // THE DIAL BEFORE THIS ONE GOES, rather than both holding a socket to the relay: a renewal is one link
  // replacing another, and the first thing the new one carries is the request that was waiting for it.
  if (previous !== null) previous.stop();
}

/** THE LINK'S OWN CLOCK, and the one other thing a long-lived tunnel needs: the credential kept alive. */
/**
 * ASK THE MACHINE WHAT THE TWO HOLES IN THE PAGE SAY, AND WRITE IT IN.
 *
 * The edge serves THE SAME ARTIFACT loomd does (`docs/client-split-step2.md`), and its sketch has two
 * holes: the directory a session may read and write, and the line saying whether this machine is signed
 * in. The edge knows neither fact -- and it CANNOT ask, because the tunnel lives in THIS WINDOW: the
 * worker that served the document has no socket to send the question down. The client has one, now that
 * it is holding, so it asks over its own tunnel (`GET /slots`, the route above the cookie guard beside
 * `/version`) and writes the answers into the containers the sketch already gave them.
 *
 * `workdir` goes inside the `<code>` the grant sentence carries; `account` is MARKUP and is the whole
 * content of `#account` (a sentence plus a POST form, `loomd/account_line.ts`). Both come from the
 * machine verbatim, so the phone reads exactly what the machine does.
 *
 * ONLY WHERE THE BOX IS EMPTY. loomd fills both when IT serves the page (`page_assets.ts` `servedPage`),
 * and this module is in the local build too -- there it is a no-op, and that empty check is the whole
 * guard: no build define, no second copy of the markup, and a local page cannot be overwritten by an
 * answer that crossed the network.
 */
async function fillPageSlots() {
  const answer = await fetch("/slots");
  if (!answer.ok) return;
  const slots = await answer.json();
  const code = document.querySelector("#grant code");
  if (code !== null && (code.textContent ?? "").trim() === "" && slots.workdir) {
    code.textContent = slots.workdir;
  }
  const box = document.getElementById("account");
  if (box !== null && box.innerHTML.trim() === "" && slots.account) box.innerHTML = slots.account;
}

function beat(held) {
  held.client.tick();
  face.link = held.client.status().phase;
  if (held.credential.deviceId === null || !needsRenewal(held.credential, Date.now())) return;
  if (held.renewing) return;
  held.renewing = true;
  void renewCredential({
    credential: held.credential,
    accountOrigin: accountAt(),
    fetch: (...args) => globalThis.fetch(...args),
  }).then((renewed) => {
    held.renewing = false;
    if (!renewed.ok) {
      if (!renewed.failure.revoked) return; // unreachable: the lease in hand is used until it runs out
      say("refused", renewed.failure.why);
      stop(held);
      return;
    }
    if (renewed.credential.lease === held.credential.lease) return;
    // A NEW LEASE IS A NEW HANDSHAKE: the protocols a dial carries ARE the lease, so the link is replaced
    // by one dialled with the renewal rather than left to run out under a dial that cannot be renewed.
    held.credential = renewed.credential;
    keep(storeFor(renewed.credential.deviceId), renewed.credential, false);
    dial(held);
  }).catch((err) => {
    held.renewing = false;
    say("holding", describe(err));
  });
}

/** NOTHING IS HELD ANY MORE: the link goes and the clock stops, so no dial outlives the thing it dialled for. */
function stop(held) {
  clearInterval(held.beat);
  held.client.stop();
}

/** THE RELAYED DOOR'S OWN COOKIE, in memory and in `sessionStorage`, under this client's own key. */
function cookieJar() {
  const read = () => {
    try {
      const raw = sessionStorage.getItem(JAR_KEY);
      if (raw === null) return {};
      const parsed = JSON.parse(raw);
      return parsed !== null && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  };
  const held = read();
  const keep = () => {
    try {
      sessionStorage.setItem(JAR_KEY, JSON.stringify(held));
    } catch {
      // A browser with no sessionStorage still works for this page's life.
    }
  };
  return {
    header: () => Object.entries(held).map(([name, value]) => name + "=" + value).join("; "),
    absorb: (headers) => {
      // THE DEVICE SIDE JOINS MULTIPLE `set-cookie` VALUES WITH ", ", which is what a header list does to
      // them - lossy in general (`Expires` holds a comma) and exact for the one cookie this door sets.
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

/**
 * ONE REQUEST, ASKED OF THE DEVICE. The answer comes back without its `set-cookie`: the jar has absorbed it,
 * and nothing else may see a credential. `main.ts` asks the same way -- and the difference is what it does
 * with the answer, which here is nothing: there is no frame to hand a 401 to and no page to count.
 */
async function exchange(held, sent, target) {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    // A REQUEST MADE WHILE THE LINK IS DOWN WAITS FOR IT rather than failing the page: the backoff keeps
    // dialing for as long as the tab is open, and this is what makes a page reloaded after a sleep work.
    if (!held.client.ready) await held.client.whenReady();
    try {
      const got = await held.tunnel.request({
        method: sent.method,
        target,
        headers: asked(held, sent),
        body: sent.body,
      });
      held.jar.absorb(got.headers);
      const headers = { ...got.headers };
      delete headers["set-cookie"];
      face.requests++;
      return { status: got.status, headers, body: got.body };
    } catch (err) {
      if (err instanceof PeerTunnelError && err.retryable && attempt < RETRIES) continue;
      throw err;
    }
  }
  throw new PeerTunnelError("the tunnel could not carry " + target, true);
}

// --- WHAT HAS TO WAIT FOR THE TUNNEL ------------------------------------------------------------------

/** Whether the worker has this page in hand: the one fact `whenCarried` is about. */
let faceCarried = false;
/** The modules waiting for it, in the order they asked. */
const carriedHooks = [];

/**
 * ONE CALLBACK, RUN WHEN THIS PAGE IS CARRIED BY ITS OWN WORKER -- or at once, if it already is.
 *
 * **A PAGE THE EDGE SERVED HAS HOLES THE MACHINE'S OWN DOCUMENTS DO NOT.** loomd fills them when IT serves
 * the page (`page_assets.ts` `servedPage`, the `PROVIDER_BOOT` line and the account line), and the edge
 * serves the SAME sketch with those holes EMPTY, because it cannot ask the machine about them -- the tunnel
 * lives in this window (`remote.ts` says so at its own top). So the page has to ask, and the ask is a
 * ROOT-ABSOLUTE path that belongs to the machine: before the worker controls this page it is the RELAY's 404
 * (`relay/worker/wrangler.toml` names `/sessions` on a first visit as exactly that), and after it is loomd's
 * own answer. A module that needs one therefore REGISTERS HERE rather than guessing at the timing.
 *
 * It is a hook and not a call from here because the drawing is the module's: the model control is drawn by
 * `client/panel.js` (`drawProvider`), and this file is the one that knows WHEN.
 */
export function whenCarried(fn) {
  if (faceCarried) {
    fn();
    return;
  }
  carriedHooks.push(fn);
}
/** The page is carried: from here a root-absolute request is the machine's. Runs each hook once. */
function carriedNow() {
  if (faceCarried) return;
  faceCarried = true;
  for (const fn of carriedHooks.splice(0)) {
    try {
      fn();
    } catch (err) {
      // A HOOK THAT THROWS MUST NOT TAKE THE PAGE WITH IT: the tunnel is up and everything else still works.
      console.info("loom remote: a carried hook failed - " + describe(err));
    }
  }
}

/** WHAT A REQUEST CARRIES, plus the two headers only the tunnel can supply: this origin, and the jar. */
function asked(held, sent) {
  const headers = { ...sent.headers, origin: location.origin };
  const cookie = held.jar.header();
  if (cookie !== "") headers.cookie = cookie;
  return headers;
}

// --- the worker's half ---------------------------------------------------------------------------------

/** ONE REQUEST FROM THE WORKER, ANSWERED DOWN THE TUNNEL AND STREAMED BACK OVER THE PORT IT BROUGHT. */
async function answer(held, req, port) {
  let reader = null;
  let cancelled = false;
  port.onmessage = (event) => {
    const data = event.data || {};
    if (data.t === "cancel") {
      cancelled = true;
      if (reader !== null) void reader.cancel().catch(() => {});
    }
  };
  try {
    const sent = {
      method: req.method,
      headers: req.headers || {},
      body: req.body === null || req.body === undefined ? null : new Uint8Array(req.body),
    };
    const got = await exchange(held, sent, req.target);
    port.postMessage({ t: "head", status: got.status, headers: got.headers });
    reader = got.body.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done === true || cancelled) break;
      // A COPY: the chunk is a view into a decrypted frame, and a transferred buffer is detached here.
      const copy = next.value.slice().buffer;
      port.postMessage({ t: "data", buf: copy }, [copy]);
    }
    if (!cancelled) port.postMessage({ t: "end" });
  } catch (err) {
    if (!cancelled) port.postMessage({ t: "error", why: describe(err) });
  } finally {
    port.close();
  }
}

/** Which wire the worker in control speaks, or null when it does not say in time. */
function wireOf(worker) {
  return new Promise((resolve) => {
    if (worker === null || worker === undefined) {
      resolve(null);
      return;
    }
    const channel = new MessageChannel();
    const finish = (wire) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(wire);
    };
    const timer = setTimeout(() => finish(null), WIRE_MS);
    channel.port1.onmessage = (event) => {
      const data = event.data || {};
      finish(data.t === "wire" ? data.wire : null);
    };
    worker.postMessage({ t: "wire?" }, [channel.port2]);
  });
}

/**
 * THIS PAGE, WAITING TO BE CONTROLLED BY ITS OWN WIRE'S WORKER. A first visit has no controller yet -- the
 * worker's `activate` claims this page a moment after `register` resolves -- and a visit to a deploy that
 * landed since has the PREVIOUS build's worker in control, which `update()` replaces (a `register` of a
 * script that is already registered does not look for a newer one). `false` is the page saying to reload.
 */
async function controlledByWire(container, registration) {
  if (await wireOf(container.controller) === WIRE) return true;
  return await new Promise((resolve) => {
    const timer = setTimeout(() => {
      container.removeEventListener("controllerchange", check);
      resolve(false);
    }, CONTROL_MS);
    const check = () => {
      void wireOf(container.controller).then((wire) => {
        if (wire !== WIRE) return;
        clearTimeout(timer);
        container.removeEventListener("controllerchange", check);
        resolve(true);
      });
    };
    container.addEventListener("controllerchange", check);
    registration.update().catch(() => {});
    check();
  });
}

/**
 * THE WORKER, AND THIS PAGE'S HALF OF IT. The listener is on the CONTAINER and not on the worker, because a
 * deploy that replaces the worker under this tab still has to find the holder it asked: `hold?` arrives with
 * the device it is for and the wire it speaks, and anything else is not answered at all.
 */
async function answerWindows(held, deviceId) {
  const container = navigator.serviceWorker;
  container.addEventListener("message", (event) => {
    const data = event.data;
    const port = event.ports === undefined ? undefined : event.ports[0];
    if (data === null || data === undefined || data.t !== "hold?" || port === undefined) return;
    // ONE ORIGIN SERVES EVERY DEVICE, and a window is asked only for its own -- BUT THE WORKER MAY NOT KNOW
    // WHICH ONE THAT IS. The page's address no longer names a device, so a `hold?` carrying `device: null`
    // is the worker asking ANY holder, and THIS window answers with the device its own tunnel is for
    // (`sw.js` `findHolder`). A request that DOES name a device, and names another, is not this page's.
    if (data.wire !== WIRE) return;
    if (data.device !== null && data.device !== deviceId) return;
    port.onmessage = (next) => {
      const req = next.data;
      if (req !== null && req !== undefined && req.t === "req") void answer(held, req, port);
    };
    port.postMessage({ t: "yes", device: deviceId });
  });
  const registration = await container.register(SW_PATH, { scope: "/" });
  await container.ready;
  if (await controlledByWire(container, registration)) {
    say("holding");
    // AND THE PAGE IS CARRIED FROM HERE (`whenCarried`): this is the one place where being carried is a
    // fact rather than a hope, which is why the hooks run from here and not from `say`.
    carriedNow();
    // **HERE, AND NOT IN `say`, AND NOT BESIDE ONE `say("holding")` -- both were tried and both were wrong.**
    // The page is CARRIED BY THE WORKER only once the worker controls it, and a `fetch` before that goes to
    // the network: measured in Chrome 2026-10-14, `fetch("/slots")` answered the EDGE'S OWN HTML and
    // `answer.json()` threw `Unexpected token '<', "<!doctype "`. `say("holding")` is reached on paths that
    // have NOT yet been claimed by the worker, and there are five of them; `controlledByWire` returning true
    // is the one place where being carried is a fact.
    void fillPageSlots().catch((err) => console.info("loom remote: slots - " + String(err)));
  } else say("stale-worker", STALE_WORKER);
  // THE WORKER IS NEVER ASSUMED TO BE RIGHT FOREVER: one that takes control later (an update, or a first
  // visit whose claim lands late) has to say its wire too, or this page goes on answering nothing.
  container.addEventListener("controllerchange", () => {
    void wireOf(container.controller).then((wire) => {
      if (face.state !== "stale-worker") return;
      if (wire === WIRE) say("holding");
    });
  });
}

// --- the whole of it -----------------------------------------------------------------------------------

/** THE WHOLE OF IT: which device, a credential for it, a tunnel, and the worker that asks this page. */
async function hold() {
  // THE DEVICE COMES FROM THE CREDENTIAL, AND THE ADDRESS IS ONLY THE FALLBACK IT ALWAYS WAS. A phone is
  // landed at the ROOT of this host (`relay.loombot.ai/?ticket=...`), so there is no device in the address
  // to read: `deviceInPath` still answers for the device-scoped form a rig uses, `lastDevice` is what a
  // RETURNING browser has -- the pointer the last successful claim wrote -- and A TICKET IS WHAT A FIRST
  // VISIT HAS. `deviceForPage` is that whole decision, and it is exported so a test can hold it: the line
  // that used to stand here asked the address and the pointer and stopped, which made the account's own
  // phone link unclaimable (`deviceForPage` has the measurement).
  const page = deviceForPage({
    pathname: location.pathname,
    ticket: ticketFromSearch(location.search),
    remembered: lastDevice(),
  });
  if (page === null) {
    // NOTHING HERE NAMES A MACHINE, and there is nowhere on this page to type one: the honest answer is the
    // account, which is where a machine is chosen.
    say("no-credential", NO_TICKET);
    return;
  }
  // A DEVICE THAT ONLY A TICKET NAMES IS NOT KNOWN YET, so nothing here pretends it is: the page says so
  // about itself, and the device it turns out to be is written in below, from the account's own answer.
  face.deviceId = page.known ? page.deviceId : null;
  say("starting");
  const got = await remoteCredential({
    deviceId: page.deviceId,
    // **`globalThis.fetch`, BOUND — NOT `fetch`, AND NOT AN ARROW THAT CALLS IT BARE.** The value below is
    // handed to `opts.fetch` and INVOKED AS A METHOD OF ITS ARGUMENT (`opts.fetch(...)`), so the receiver
    // becomes `opts`; WebKit refuses that outright. MEASURED IN REAL SAFARI 2026-10-14: the page came up
    // `{"state":"no-credential","why":"the account could not be reached: Can only call Window.fetch on
    // instances of Window"}`, i.e. the first-time flow — the one that mints the credential — could not run
    // at all. A bare `(...args) => fetch(...args)` does NOT fix it: that calls it with a global-scope
    // reference and `undefined` as the receiver, which WebKit refuses for the same reason. The receiver has
    // to be the global object itself.
    fetch: (...args) => globalThis.fetch(...args),
    accountOrigin: accountAt(),
    // A DEVICE THAT ONLY A TICKET NAMES HAS NO KEY FOR A CREDENTIAL TO BE KEPT UNDER: `deviceStore` names the
    // item by device, and a provisional one would be an item nothing can find again -- the next visit reads
    // `storeFor(lastDevice())`. So there is no store yet, and the credential is kept under the device THE
    // ANSWER NAMES, below.
    store: page.known ? storeFor(page.deviceId) : null,
    search: location.search,
    now: Date.now(),
  });
  if (ticketFromSearch(location.search) !== null) {
    // AND THE TICKET LEAVES THE ADDRESS BAR: it is spent, and a spent secret on screen is still a secret on
    // screen. The credential is what is kept, never the ticket.
    history.replaceState(null, "", location.pathname);
  }
  if (!got.ok) {
    say("no-credential", got.why);
    return;
  }
  // KEPT UNDER THE DEVICE THE ANSWER NAMED, which is the key the NEXT VISIT reads: `lastDevice()` gives that
  // id back and `storeFor(id)` is where this line puts the lease. A PHONE THAT HAD ONLY A TICKET IS THIS
  // LINE'S WHOLE CASE, and without it the phone would hold a credential it cannot find again -- the ticket
  // leaves the address (`history.replaceState` above), so a reload would be a page with no ticket, no key
  // and no credential: this same bug, one visit later. Skipping a store that cannot be written is `keep`'s
  // own behaviour (`keep` above), and `WILL_NOT_STORE` is the sentence for it.
  if (!page.known) {
    const keepable = storeFor(got.credential.deviceId);
    if (keepable !== null && !writeCredential(keepable, got.credential)) {
      say("unkeepable", WILL_NOT_STORE);
    }
  }
  // AND THE DEVICE IS REMEMBERED, FROM THE ANSWER AND NOT FROM THE ADDRESS: `credentialFrom` takes it out of
  // the account's own answer, which is the device the ticket was minted for.
  rememberDevice(got.credential.deviceId);
  face.deviceId = got.credential.deviceId;
  say("holding");
  // TWO HOLES IN THE PAGE THE EDGE SERVED, and they are the only ones: the directory a session may read
  // and write, and the line saying whether this machine is signed in. The edge serves THE SAME ARTIFACT
  // loomd does (`docs/client-split-step2.md`), and it knows neither fact -- and it CANNOT ask: the tunnel
  // lives in this window, so the worker that served the document has no socket to send the question down.
  // The client does, now that it is holding, so it asks over its own tunnel (`/slots`, above the cookie
  // guard beside `/version`) and writes the answers into the containers the sketch already gave them.
  //
  // ONLY WHERE THE BOX IS EMPTY. loomd fills both when IT serves the page (`page_assets.ts` `servedPage`),
  // and this module is the local build's too -- it is a no-op there, and that is the whole guard: no
  // define, no second copy of the markup, and a local page can never be overwritten by a remote answer.
  const held = holder(got.credential);
  try {
    await answerWindows(held, got.credential.deviceId);
  } catch (err) {
    // WITHOUT A WORKER NOTHING ON THIS PAGE CAN BE CARRIED, so the link is not worth holding (`main.ts`).
    say("no-worker", NO_WORKER + " (" + describe(err) + ")");
    stop(held);
  }
}

/** The browser's own globals are read HERE and nowhere else, which is what lets the halves above be driven. */
export function startRemote() {
  try {
    globalThis.loomRemote = face;
  } catch {
    // A rig with no `window` is not a page that holds anything.
  }
  if (typeof navigator === "undefined" || navigator.serviceWorker === undefined) {
    say("no-worker", NO_WORKER);
    return;
  }
  void hold().catch((err) => say("failed", describe(err)));
}

/** A sentence for a state, from whatever a promise threw. Never a key, a lease or a byte. */
function describe(err) {
  return err instanceof Error ? err.message : String(err);
}
