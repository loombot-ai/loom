// THE PLATFORM A CLIENT PAGE RUNS ON - AND THIS IS THE EDGE ONE.
//
// Same page, same modules, one different file: the build that serves the client from loombot.ai passes
// esbuild's `alias` so that `./platform.js` resolves HERE (`tools/client_build.ts`). `client/panel.js` does
// not know which of the two it got, and that is the design (`docs/client-split.md` §14).
//
// EVERYTHING IN HERE REACHES THE RELAY, and that is exactly why the LOCAL build cannot have it: measured
// 2026-10-14, the transport and `@noble` came to 62,297 bytes even with the branch cut by a define. The
// local page is built for a machine that is already its own server, so it needs none of this - and a name
// it cannot reach is better than a name it must not use.
// WHERE THE ACCOUNT SERVICE IS, DECLARED HERE SO THE BUILD CAN SAY IT. A `define` replaces a name it
// KNOWS, and an identifier that nothing declares is not one of them: taking the import away left this
// name bare, esbuild left it alone, and the page quietly reached the value from `credential.ts`'s own
// constant instead (measured 2026-10-18 - a locally-built client asked PRODUCTION to exchange a ticket
// only the local account had signed: "refused: the account could not be reached"). The binding is what
// makes the define take effect.
const ACCOUNT_ORIGIN = typeof LOOM_ACCOUNT_ORIGIN === "undefined"
  ? "https://loombot.ai"
  : LOOM_ACCOUNT_ORIGIN;

import { LoomClient } from "../relay/peer/client.ts";
import { toResponse } from "../relay/peer_http.ts";
import { parseClientLease } from "../relay/lease.ts";
import {
  claimTicket,
  clearCredential,
  needsRenewal,
  readCredential,
  renewCredential,
  ticketFromSearch,
  writeCredential,
} from "../relay/peer/credential.ts";
import { tunnelWebSocket } from "../relay/peer_ws.ts";

/**
 * WHOSE MACHINE THIS IS, WHICH IS THE ONE THING THIS DOCUMENT CAN SAY THAT ITS BUILD CANNOT: the build
 * wrote the line with no account in it (there is none at build time - one document serves every machine)
 * and the reader has one in the lease it is holding. So the client fills its own line.
 *
 * NOT VERIFIED, AND THAT IS CORRECT: this is for DISPLAY. A lease a stranger forged would name a machine
 * that stranger does not have, and every request this page makes still rides a socket the RELAY admitted
 * on a signed lease. Nothing here decides anything.
 *
 * AND IT IS THE SAME FILTER AS THE BUILD'S: `boundLine` runs the account through `asAccount`, which keeps
 * an account's alphabet and drops everything else - so a lease field full of markup renders as nothing.
 */
export function account() {
  const device = deviceHeld();
  const held = device ? readCredential(safeStore(), device) : null;
  if (held === null) return null;
  const parsed = parseClientLease(held.lease);
  return parsed === null ? null : parsed.fields.account;
}

const LEASE_KEY = "loom.client.lease";
const DEVICE_KEY = "loom.client.device";
const TICK_MS = 1000;

/**
 * THE LEASE THIS TAB HOLDS, or the empty string. `sessionStorage` and not `localStorage`, and the reason is
 * in the relay's own design: a lease is a session, and a session that outlives the tab it was granted in is a
 * credential lying around on a shared machine.
 */
function leaseHeld() {
  try {
    const held = sessionStorage.getItem(LEASE_KEY) || "";
    return held.indexOf("loom-client.") === 0 ? held : "";
  } catch {
    // A browser that refuses storage (a private window) holds no lease, and saying so is the honest answer.
    return "";
  }
}

/** The device this page is addressed to, from the path or from what a previous visit recorded. */
function deviceHeld() {
  try {
    return sessionStorage.getItem(DEVICE_KEY) || "";
  } catch {
    return "";
  }
}

let client = null;
let carried = null;
const waiting = [];

/**
 * ONE REQUEST, DOWN THE TUNNEL. `client.call` takes an HTTP shape and the relay hands it to the loomd on the
 * other end; `toResponse` turns the answer back into a real `Response`, so the CALLER cannot tell the
 * difference between this and `fetch` - which is the whole point of the seam being here and not in the page.
 */
export function send(url, init) {
  return new Promise((resolve, reject) => {
    const up = () => {
      try {
        const method = ((init && init.method) || "GET").toUpperCase();
        const body = init && init.body ? safeJson(init.body) : undefined;
        const target = url;
        client.call(method, target, body).then(
          (answer) => resolve(toResponse(answer)),
          (e) => reject(new Error(String((e && e.message) || e))),
        );
      } catch (e) {
        reject(new Error(String((e && e.message) || e)));
      }
    };
    if (client === null) {
      // NOT CONNECTED YET is not a failure: the page asks as it loads, and the link takes a moment. Queue it.
      waiting.push(up);
      return;
    }
    up();
  });
}

function safeJson(body) {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/**
 * THERE IS NO RENEWAL HERE, AND SAYING SO IS THE ANSWER. The local build signs the device back in with the
 * key in IndexedDB. This page holds a lease the ACCOUNT issued, and only the account can renew it - so this
 * asks the account (`renewCredential`) and, when that is not possible, answers with a sentence a person can
 * act on rather than with a page that quietly stops working.
 */
/**
 * NO RENEWAL IS EVER IN FLIGHT HERE, and that is not a stub: this page has no long-lived promise to
 * share - what it has is a lease it cannot renew by itself. The poll's question ("is one already
 * running?") is answered honestly with no, and the 401 that follows gets the sentence `renew` builds.
 */
export function renewing() {
  return false;
}

export async function renew() {
  const device = deviceHeld();
  const held = device ? readCredential(safeStore(), device) : null;
  if (held === null) {
    return { ok: false, why: "this browser is not bound to that machine any more" };
  }
  if (!needsRenewal(held, Date.now())) {
    // THE CREDENTIAL IS FINE, SO WHAT FAILED IS THE LEASE. Asking for a new one is a page reload away, and
    // pretending a renewal happened would hide the difference between "expired" and "this tab lost it".
    return { ok: false, why: "this session ended; reload the page to start a new one" };
  }
  try {
    const next = await renewCredential({
      credential: held,
      accountOrigin: ACCOUNT_ORIGIN,
      fetch: globalThis.fetch.bind(globalThis),
    });
    writeCredential(safeStore(), next);
    return { ok: true };
  } catch (e) {
    clearCredential(safeStore(), device);
    return {
      ok: false,
      why: "your access to that machine has ended: " + String((e && e.message) || e),
    };
  }
}

function safeStore() {
  // THE PROBE IS A READ, NOT A REFERENCE: `localStorage` as a VALUE does not throw even in a window that
  // refuses it - the first `getItem` does. A `try { return localStorage }` is therefore dead code with a
  // `catch` nothing reaches (deno lint caught it as two unreachable statements, 2026-10-17), and the honest
  // test is the one the credential functions will make anyway.
  // `sessionStorage`, AND THE SAME ONE `leaseHeld` READS. It used to be `localStorage`, and that is the
  // bug this rig found (measured 2026-10-17): `writeCredential` put the lease where `leaseHeld` never
  // looked, so a tab that had just handed over its ticket held nothing, dialled nothing, and drew nothing
  // - while the account's own log said it had spent the ticket for a lease. A store is only a store if
  // the reader and the writer agree on WHICH one, and this page's own words (`leaseHeld` above) say a
  // lease is a session: it must not outlive the tab it was granted in.
  try {
    sessionStorage.getItem("loom.store.probe");
    return sessionStorage;
  } catch {
    // A store that throws is a store that holds nothing, and the credential functions take a store-shaped
    // object: an object with the four methods and no bytes is exactly what a private window is.
    const empty = new Map();
    return {
      getItem: (k) => (empty.has(k) ? empty.get(k) : null),
      setItem: (k, v) => empty.set(k, String(v)),
      removeItem: (k) => empty.delete(k),
    };
  }
}

/**
 * A CLIENT OF loombot.ai HAS NO PAIRING DOOR: pairing is a machine's act, and this is not that machine. The
 * page asks; the answer is null, and what a page does with null is its own business (`panel.js` says it).
 */
export function doorUrl() {
  return null;
}

/**
 * WHICH PARTS OF THE PAGE THIS HOME CAN USE, AND IT IS A BUILD-TIME CONSTANT.
 *
 * `LOOM_CAPS_*` is a `define` (`tools/client_build.ts`), not an object: esbuild folds the branch out, so the
 * account and device code is not in these bytes at all. An object would only stop it being DRAWN - the
 * design says "更小更快", and bytes are the point.
 */
export const capabilities = {
  account: LOOM_CAPS_ACCOUNT,
  devices: false,
  pairing: false,
};

/**
 * THE TUNNEL, STARTED ONCE. The transport is driven by its caller, so a page that never ticks is a page whose
 * heartbeat, idle timeout and reconnect never happen - hence `setTimeout(tick, TICK_MS)` below, and the same
 * shape the tested page uses (`relay/peer/client_page.ts`).
 */
export function startRemote() {
  try {
    globalThis.__started = (globalThis.__started || 0) + 1;
  } catch { /* probe only */ }
  if (client !== null) return;
  const ticket = ticketFromSearch(location.search);
  const lease = leaseHeld();
  try {
    globalThis.__sr = {
      search: String(location.search),
      ticket: String(ticket),
      lease: String(lease),
      clientNull: client === null,
      accountOrigin: String(ACCOUNT_ORIGIN),
    };
  } catch { /* probe only */ }
  if (lease === "") {
    // NO LEASE IS A STATE THIS PAGE MUST SHOW, NOT ONE IT MAY HIDE. Claiming a ticket is what a first visit
    // does, and it needs the account; a page that cannot get one has to say what to do instead.
    if (ticket !== null) void claim(ticket);
    else {announce({
        ok: false,
        why: "this link has no session: open the link you were sent, again",
      });}
    return;
  }
  client = new LoomClient({
    lease,
    origin: location.origin,
    onStatus: (status) => {
      // THE FIELD IS `phase` (`relay/peer.ts` `PeerStatus`), NOT `kind`: this read `status.kind === "open"`,
      // a name that interface never had, so BOTH branches were dead, `announce` was never called, and the
      // page sat at `loading…` with its account line still the build-time sentence (measured 2026-10-18,
      // in production and against a locally-built client).
      try {
        globalThis.__peer = { phase: status && status.phase, why: status && status.why };
      } catch { /* a page that cannot write a global is not a page that must fail */ }
      if (status && status.phase === "ready") announce({ ok: true });
      else if (status && status.phase === "stopped") {
        announce({ ok: false, why: "the link to that machine dropped" });
      }
    },
  });
  client.connect();
  setTimeout(tick, TICK_MS);
}

function tick() {
  if (client === null) return;
  client.tick();
  setTimeout(tick, TICK_MS);
}

async function claim(ticket) {
  try {
    try {
      globalThis.__sr.claim = "entered";
    } catch { /* probe only */ }
    const got = await claimTicket({
      ticket,
      deviceId: deviceHeld() || null,
      accountOrigin: ACCOUNT_ORIGIN,
      fetch: globalThis.fetch.bind(globalThis),
    });
    // THE ANSWER IS `{ ok, credential }` AND NOT A CREDENTIAL - `claimTicket` ANSWERS with its failures
    // rather than throwing (`credential.ts` `Claimed`), and this function used to hand that envelope
    // straight to `writeCredential` and to `got.deviceId`. Measured 2026-10-17 by `credential_check.ts`:
    // the account's own log said it had spent the ticket FOR A LEASE, and the tab held no lease string,
    // no credential under a device key, and no socket - three symptoms, one envelope.
    if (!got.ok) {
      try {
        globalThis.__sr.claim = "refused: " + String(got.failure && got.failure.why);
      } catch { /* probe only */ }
      announce({ ok: false, why: got.failure.why });
      return;
    }
    const credential = got.credential;
    try {
      globalThis.__sr.claim = "ok";
    } catch { /* probe only */ }
    writeCredential(safeStore(), credential);
    // THE LEASE STRING TOO, AND IT IS A SECOND KEY ON PURPOSE: `leaseHeld` answers "does this tab hold a
    // lease it can dial with", and the map `writeCredential` fills is keyed BY DEVICE for `LoomClient`'s
    // sake. Both are written here and only here, so they cannot disagree about whether this tab is a
    // client.
    safeStore().setItem(LEASE_KEY, credential.lease);
    if (credential.deviceId) sessionStorage.setItem(DEVICE_KEY, credential.deviceId);
    // THE TICKET IS SPENT AND THE PAGE RELOADS WITHOUT IT: the address a person can copy from the bar must
    // not be a single-use one, or a refresh is a lockout.
    location.replace(location.pathname);
  } catch (e) {
    try {
      globalThis.__sr.claimThrew = String((e && e.message) || e);
    } catch { /* probe only */ }
    announce({ ok: false, why: String((e && e.message) || e) });
  }
}

function announce(what) {
  try {
    globalThis.__announced = what && what.ok ? "ok" : "no: " + String(what && what.why);
  } catch { /* probe only */ }
  carried = what;
  // ONE BAD CALLBACK MUST NOT KILL THE OTHERS, AND THAT IS THE WHOLE PAGE (measured 2026-10-17).
  //
  // The page registers SEVERAL callbacks before the tunnel exists - `machineName`'s, the provider line's,
  // the session list's - and `splice(0)` empties the queue as it goes. So the FIRST one to throw used to
  // take every one after it with it, permanently: they were already out of the array, so nothing could
  // ever call them again. That is exactly what `loading…` in production was - the provider line's callback
  // never ran because an earlier one on the same queue threw - and it is what the note on `machineName`
  // describes happening once before, which means the guard belongs HERE and not in one caller.
  //
  // `threw` is kept where a rig can read it: a page that fails to start has to be able to say which of its
  // own callbacks was the one, or the only evidence is the placeholder in a screenshot.
  for (const fn of waiting.splice(0)) {
    try {
      fn(what);
    } catch (e) {
      try {
        globalThis.__announceThrew = String((e && e.stack) || e);
      } catch { /* nothing to record */ }
    }
  }
}

/**
 * WHAT THIS PAGE OWES A CALLER THAT ARRIVED BEFORE THE TUNNEL DID. The local build runs it immediately,
 * because loomd has already filled its document; here the holes are real and this is what fills them.
 */
export function whenCarried(fn) {
  if (carried !== null) {
    fn(carried);
    return;
  }
  waiting.push(fn);
}
/**
 * WHICH MACHINE THIS IS, ASKED THROUGH THE TUNNEL. This document is built ONCE for every machine, so the
 * machine's name is the one thing only a request can add - and `/apis/instance` is the route that answers
 * it: a NON-loopback caller gets the hostname and the version and NO directory, which is why this page can
 * name the machine it is looking at without ever being told a path on it.
 *
 * IT GOES THROUGH `send`, so it is a real request to the loomd at the other end, admitted by the relay on
 * the lease this tab is carrying - the same door every other request from this page uses.
 *
 * NULL IS THE HONEST ANSWER when there is none: a machine that does not answer, or an older one, leaves the
 * line saying the account alone, which is the sentence it had before this existed.
 */
export function machineName() {
  return new Promise(function (resolve) {
    // THE CALL WAITS FOR THE PAGE TO BE CARRIED, and that is not tidiness: `send` goes down the tunnel,
    // and at boot the tunnel does not exist yet - `startRemote` CLAIMS THE TICKET asynchronously and the
    // socket is built after that. Measured 2026-10-17: asking at boot threw an uncaught error that killed
    // the rest of the page's start-up, which `credential_check.ts` saw as a missing lease and a missing
    // socket. `whenCarried` is this platform's own word for "the machine is reachable now".
    whenCarried(function () {
      send("/apis/instance", {})
        .then(function (res) {
          if (!res || !res.ok) return resolve(null);
          return res.json().then(function (body) {
            resolve(
              typeof body.hostname === "string" && body.hostname !== "" ? body.hostname : null,
            );
          });
        })
        .catch(function () {
          resolve(null);
        });
    });
  });
}

/**
 * THE CONVERSATION'S SOCKET, OVER THE TUNNEL - the other half of the platform fact whose local
 * implementation is `platform.js` `openConversationSocket`, and the half that actually needs an
 * implementation: here the machine is NOT this origin, so a page's own `WebSocket` cannot reach it at all.
 *
 * ONE EXCHANGE ON THE LINK THE PAGE ALREADY HOLDS. `relay/peer_ws.ts` is that client - RFC 6455's client
 * half (the key and accept, masking, fragmentation, control frames, the close handshake) with
 * `PeerHttp.request` underneath - and this file supplies the four things it takes: a request that goes down
 * the tunnel, no cookie (the LEASE is this page's credential; loomd admits the socket on its door's own
 * mark, `relay/door.ts` `viaRelay`), the page's origin, and `crypto.getRandomValues`.
 *
 * THE PATH NEEDS NO TRANSLATION, AND THAT IS THE DESIGN RATHER THAN A COINCIDENCE: the client dials
 * `/client/ws` at the relay, where the edge admits it on the lease, and it asks the SAME path of loomd once
 * the request is inside the tunnel (`loomd/routes.ts` `CLIENT_WS`, which names the path "one path at two
 * layers" and has a test pinning the two constants together).
 *
 * A SOCKET OPENED BEFORE THE LINK IS UP WAITS, which is the state every page starts in - the panel draws
 * and the conversation asks for its socket as it loads. `whenCarried` is this platform's word for "the
 * machine is reachable now" (the same word `machineName` uses); a link that came up REFUSED is answered as
 * a socket that never opened rather than one that hangs.
 */
let carriedSocket = null;

export function openConversationSocket(path) {
  if (carriedSocket === null) {
    carriedSocket = tunnelWebSocket({
      request: (req) =>
        new Promise(function (resolve, reject) {
          whenCarried(function (what) {
            if (client === null || what === null || what.ok !== true) {
              reject(new Error(String((what && what.why) || "the link to that machine is not up")));
              return;
            }
            client.request(req).then(resolve, reject);
          });
        }),
      cookie: function () {
        return "";
      },
      origin: location.origin,
      random: function (length) {
        return crypto.getRandomValues(new Uint8Array(length));
      },
    });
  }
  // THE URL IS ABSOLUTE AND IT CARRIES THE PAGE OWN NAME, because relay/peer_ws.ts is a WebSocket
  // CLIENT: it parses with new URL and refuses any scheme that is not ws:/wss:. Only the PATH of it
  // crosses - the tunnel carries a request to LOOMD, so the host here names the relay for the URL
  // sake and is never dialled - and the scheme follows the page for the reason platform.js gives
  // (a ws:// socket from an https:// page is blocked as mixed content).
  const scheme = location.protocol === "https:" ? "wss://" : "ws://";
  return new carriedSocket(scheme + location.host + path);
}
