// THE HTTP SURFACE: every route loomd answers, and the push loop behind every open page.
//
// Split out of `loomd/serve.ts` with no route, no status code and no header changed. The seam is what a
// thing is FOR: `serve.ts` is loomd as a PROCESS (argv in, a bound server out), and this is loomd as a
// SERVER (a request in, a response out). Nothing here reads argv, and nothing in serve.ts knows a path.
//
// `serveRegistry` is one function on purpose. Its routes CLOSE OVER the state of one server — the cookie
// name computed once, the token, the scope, the sockets map, the push loop — so a route group lifted out of
// that closure would need a context object invented for it to be handed. That is a refactor with a
// behaviour question in it (what is per-server, what is per-request), not a move, so it was not done here.
// The two things that ARE separable came out: the home page as a document (`home_page.ts`) and the app
// channel's bookkeeping (`app_channel.ts`).
import { type HomeArg, homeOf } from "../loom/home.ts";
import { VERSION } from "../loom/version.ts";
// NO `@std/path` IMPORT ANY MORE: the picker and the foldername check that built paths are gone, and the
// one path this file compares is the workdir the registry already resolved.
import { Registry } from "./registry.ts";
import { agentStats } from "./agent_stats.ts";
import { ASSET_PREFIX, assetResponse, servedPage } from "./page_assets.ts";
import { themeResponse } from "../shared/theme.ts";
import { CAPABILITIES, PROTOCOL } from "./version.ts";
// ONE PLACE THAT ENCODES A TEXT RESPONSE, whatever route produced it ('compress.ts').
import { compressResponse, gzipText } from "./compress.ts";

import { readSnapshot } from "../loom/shown.ts";
import {
  challengeRoute,
  check,
  cookieName,
  deviceOf,
  enrollRoute,
  isLoopback,
  originAndHostRefusal,
  PAIRING_PREFIX,
  pairingRoute,
  type PairingWorld,
  safeNext,
  sessionRoute,
  toPairing,
  unauthorized,
  viaRelay,
  wantsHtml,
} from "./auth.ts";
// THE PHONE'S WAY IN: the one live code, the QR, and the URL the QR carries (`pair_code.ts`). Imported HERE
// rather than by `auth.ts`, because the PEER ADDRESS — which decides who may be shown a code — is this file's
// to know, and a page module that read it would need it handed to it anyway.
import { PairCode } from "./pair_code.ts";
import { type Device, DeviceRepo } from "./devices.ts";
import { NonceTable, SessionTable } from "./sessions.ts";
// THE MODEL ON THIS MACHINE, as four routes that know nothing about a page (`provider_api.ts`): the state,
// the config, the key, the verify. Mounted here rather than declared in serve.ts because this file is where
// the routes live and where the cookie guard is, and it is given the HOME and the BIND this server was
// started with - the two facts its rules turn on.
import { providerApi } from "./provider_api.ts";
// **THE RELAY SECTION IS NOT SPELLED IN THIS FILE ANY MORE, AND BIND NO LONGER READS IT** (2026-10-19).
//
// The reader is still `relay.ts` `relayConfigOf`, and the DIAL path still uses it. What changed is the
// Bind route: a workdir that has never bound has NO device key, and nobody can type one - the key is 32
// random bytes and the device id is DERIVED from it (`relay/admission.ts` `deviceIdOfKey`) - so Bind
// calls `account.ts` `relaySectionFor`, which mints the identity when there is none and returns the
// section. Refusing there was a sentence whose next action nobody could take, which is the bug it fixes.
//
// NO CONFIG WRITER HERE EITHER (2026-10-15). Sign out used to take the lease back OUT of the relay
// section, which was the one slot both stacks shared; the lease is `account.ts`'s per-stack file now, and
// `forgetAccount` is what takes it away.
//
// THE TWO THINGS THIS FILE TAKES FROM THE CONFIG MODULE: the class its reader throws - a section that will
// not parse is answered here as a sentence rather than as a 500, because a browser is the caller - and
// `relayPathOf`, which names this workdir's own credential file in the answer an Unbind gets when the account
// no longer has this machine (`revokeSelf`).
import { ConfigError, relayPathOf } from "../loom/providers/config.ts";
// THE DEVICE PANEL'S ROUTES (loomd/devices_api.ts): what has paired with this machine, and how to take one
// back. Mounted from here for the same reason the model's are - this file is where the guard is, and a route
// about THIS MACHINE rather than about one session belongs after it.
import { devicesApi } from "./devices_api.ts";
// THIS WORKDIR'S TRACES CONSENT (loomd/consent_api.ts): read it and turn it on or off. Mounted here for
// the devices' own reason - this file is where the guard is, and the record is THIS MACHINE's rather than
// one session's - and its projection is also what the settings sheet renders into the document (page()).
import { consentApi, consentView } from "./consent_api.ts";
// THE ACCOUNT'S OWN TWO ROUTES -- Bind and Unbind -- and the account-service calls they make. The
// machine's side of that service is `account.ts` (the split halves, the session file, the lease); this file
// is the SURFACE a browser presses, and it is where the cookie guard already is. `AccountView` is the one
// module the page markup and the daemon share without dragging the authored scripts along (`account_line.ts`).
import {
  accountOnLease,
  accountOrigin,
  type DeviceCode,
  forgetAccount,
  pollDeviceToken,
  readAccount,
  relaySectionFor,
  requestDeviceCode,
  revokeSelf,
  writeAccount,
} from "./account.ts";
import type { AccountView } from "../shared/account_line.ts";
import {
  appAnswered,
  appCall,
  appLeaving,
  appPeers,
  appPlayer,
  appPresence,
  browsers,
  leavingReason,
} from "./app_channel.ts";
import { noneMatch } from "./apps.ts";
import { noteAdmit, noteRefuse, refusalCount } from "./admissions.ts";
import { etagOf } from "./registered.ts";
import { pastedInput, saveUpload, tooBig, uploadCap, uploadPath } from "./uploads.ts";
import { sniffImage } from "../loom/repl/sendable.ts";

/** The HTTP surface: an agent list, a page per agent, and a socket per agent. */

// `underScope` AND `folderNameProblem` ARE GONE with the picker, and neither has a caller left:
// confinement is now a fact about the PROCESS — every session works in the loomd workdir, resolved once at
// startup — so no request carries a path to compare against the scope, and no request makes a directory.
// A check with nothing to check is dead code that reads like a safeguard, which is worse than no check.

/**
 * Is this request a SPECULATIVE load — a prefetch or a prerender the browser made on its own guess, which no
 * person asked for? The page route starts a closed session, so a load has a side effect, and a load the
 * browser merely anticipated must not have it.
 *
 * The markers, all of which carry the token `prefetch`: `Sec-Purpose: prefetch` and
 * `Sec-Purpose: prefetch;prerender` (current Chromium), `Purpose: prefetch` (older Chromium and Safari),
 * `X-Moz: prefetch` (older Firefox). Matched as a TOKEN, not a substring, so a header that merely contains
 * the letters does not count.
 *
 * **A DENYLIST, deliberately — `Sec-Fetch-Mode: navigate` is NOT required.** Requiring it would stop every
 * client that sends no Fetch Metadata (curl, an older browser, a test) from starting a session here, and
 * the only thing it would buy is refusing loads that are neither speculative nor browser navigations. Those
 * reach this route only with the session cookie (everything else is 303'd to the connect page first), i.e. from a
 * client the owner is driving; and a real page load opens the socket, which starts the session a moment
 * later anyway. So the gain is nil and the cost is the first-paint ordering in exactly the clients that
 * lack the headers. Restored tabs are real navigations and are not marked: they start, as they would via
 * the socket.
 */
function isSpeculative(headers: Headers): boolean {
  const marked = (v: string | null) =>
    v !== null && v.split(/[;,]/).some((t) => t.trim().toLowerCase() === "prefetch");
  return marked(headers.get("sec-purpose")) || marked(headers.get("purpose")) ||
    marked(headers.get("x-moz"));
}

/**
 * THE ONE LINE loomd PUTS INTO AN APP PAGE IT SERVES — and the only place loomd writes anything into an
 * app's bytes.
 *
 * WHY IT CAN EXIST AT ALL: loomd HOLDS THE BYTES and serves them (ruling 1, `registered.ts`), so the page
 * and the registration that answers it arrive in one act. The page's credential cannot come from the app's
 * server — the token belongs to a REGISTRATION, minted when that registration arrived — so it is spliced in
 * here, from the registration that is answering this very request.
 *
 * WHAT IT IS NOT: a template, and not a rewrite. The app's own file is untouched (the manifest still holds
 * exactly the bytes the app handed over) and the served copy differs from it by ONE added line, first thing
 * in the head. Nothing has to be present in the app's own HTML for this to work — which is what makes it a
 * CONTRACT rather than a favour: an app written before this existed is served a page that still tells it its
 * token.
 *
 * ONE SCRIPT, THREE JOBS, every one of them the page's side of something the app cannot reach on its own:
 *
 *   1. the token, as `window.loomApp.token`. The page presents it on the app socket as `?cred=` — see the
 *      two branches above the cookie guard in the request handler. A QUERY PARAMETER and not a first frame,
 *      deliberately: it mirrors `?player` exactly, so the socket is admitted or refused BEFORE the upgrade
 *      (one rule, checked in one place, constant-time), instead of upgrading every caller and then closing
 *      the ones that turn out to have no credential.
 *   2. the PANEL DISMISS, `{type:"loom/panel-dismiss"}` posted to the parent on a pointer down. The panel
 *      used to install this listener itself, through `appFrame.contentDocument`, which is only possible
 *      while the frame is SAME-ORIGIN. A message is the version that survives the app moving to its own
 *      origin, and it is BETTER in the same-origin case too: nothing in the app's document can stop it (a
 *      capture-phase listener over there answers to nobody), and nothing here can swallow the click — it
 *      only says the press happened, so the click still reaches the app.
 *   3. THE REDIAL — the app's own socket, redialled for the page whenever it drops (`redial`, below). This
 *      is the ONE part of the contract an app could not implement for itself without every app
 *      implementing it: the process half has a retry ladder (`channel.ts`, `MAX_RETRIES`) and the page
 *      half had none, so a dropped socket was the human's problem — "the channel closed. Reload when loom
 *      is back." — in EVERY app at once. loomd already writes into every app page here, so the fix for all
 *      of them is here, and no app's own `app.js` changes for it.
 *   4. THE FRAMES, AS TEXT — through the relay this page is a document at the EDGE's origin and its socket
 *      is admitted by the edge, which forwards the BYTES loomd sent: the wire carries payload bytes and
 *      never a string (`relay/protocol.ts`), so `ev.data` arrives as an ArrayBuffer (or a Blob) and every
 *      page in the library — all of them do `JSON.parse(ev.data)` — throws `SyntaxError` in its own
 *      `onmessage` and draws nothing. Measured 2026-10-22 (card t20261022-040459-37bd): the task board
 *      showed 1 child in `#list` through the relay and 5 on the machine's own origin, same run. On
 *      loomd's own origin the frame is ALREADY text (this is the same code path, a different transport),
 *      so the decode is here, in one line written into every app page, and neither branch may touch the
 *      other: a text frame is passed through untouched, and a binary one is decoded once (`frames`,
 *      below). `binaryType` is set so the bytes are readable synchronously — a Blob cannot be decoded in
 *      the same turn, and an app that asked for one anyway still gets text (its bytes are read async).
 *
 * NO TOKEN IS EVER IN A URL THE HUMAN SEES: this is in the page's memory and on the socket loomd's own
 * route answers. It is not in the registration response either, so an agent cannot read the page's
 * credential — the page is the only participant that needs it.
 */
export function appPageSnippet(token: string): string {
  return [
    '<script data-loom="page-contract">',
    "/* loomd splices this line into every app page IT SERVES (loomd/routes.ts, appPageSnippet). It is the",
    "   page's whole half of the app contract, and the app's own files need nothing for it:",
    "",
    "     window.loomApp.token   the PAGE TOKEN. Derive the socket from location.protocol + location.host",
    "                           (never location.origin) and present this:  ... + '?cred=' + token",
    "                           A page served from another origin has no loomd cookie to present, and",
    "                           this token is what admits its socket. It dies with the registration.",
    "",
    "   and the rest of it is done FOR the page, because it is the same in every app:",
    "",
    "     a pointer down in this document never reaches the panel's window (a different document), so the",
    "     panel is TOLD. Nothing is prevented, stopped or swallowed -- the click still reaches the app,",
    "     which is the whole reason this is a message and not pointer-events:none on the frame. Posted to",
    "     ANY origin on purpose: the panel validates the source window and the origin on receipt, and a",
    "     published app cannot know its embedder's origin in advance. A constant travels, nothing else.",
    "",
    "     the APP SOCKET is redialled whenever it drops: a ladder of six dials over about a minute, then",
    "     -- and only then -- the page's own close handler runs, which is where 'reload when loom is back'",
    "     is said. Coming back to the tab, or the network coming back, dials at once with a fresh ladder.",
    "     Nothing an app has to do or know.",
    "",
    "     THE PAGE SAYS WHEN SOMETHING CHANGED. An app is FETCH-FIRST (card t20261024-022904-fb60): its",
    "     data is one `fetch` to `__event` under its own address, so there is no socket of its own to push",
    "     anything down. What the app's server sends arrives on the panel's session socket, and the panel",
    "     posts ONE message into this page: `{type:'loom/app-changed'}`. It carries no data, no id and no app",
    "     name -- the frame knows what it is showing -- and it is turned into a DOCUMENT EVENT here, so an app",
    "     listens with `document.addEventListener('loom/app-changed', reRead)` and nothing else. Validated on",
    "     both halves (the parent window, and this page's own origin), because any window can post to a page.",
    "",
    "     every frame from this page's socket is handed to the app as TEXT, whatever the transport",
    "     carried. Through the RELAY the wire carries bytes and nothing else (`relay/protocol.ts`) and the",
    "     frame is decoded here, before the app's own handler sees it; on the machine's own origin loomd",
    "     speaks TEXT already and nothing is decoded twice. Every page in the library does",
    "     `JSON.parse(ev.data)`, and none of them changes for this. */",
    "(function () {",
    "  window.loomApp = { token: " + JSON.stringify(token) + " };",
    "  addEventListener('pointerdown', function () {",
    "    if (parent !== window) parent.postMessage({ type: 'loom/panel-dismiss' }, '*');",
    "  }, true);",
    "  addEventListener('message', function (e) {",
    "    if (e.source !== parent || e.origin !== location.origin) return;",
    "    var d = e.data;",
    "    if (!d || d.type !== 'loom/app-changed') return;",
    "    document.dispatchEvent(new Event('loom/app-changed'));",
    "  });",
    frames(),
    redial(),
    "})();",
    "</script>",
  ].join("\n");
}

/**
 * JOB 4: THE FRAME, AS TEXT — the same frame loomd sent, whatever the transport did to it.
 *
 * THE TWO TRANSPORTS, and they disagree about nothing but their type. On the machine's own origin
 * (`/a/<session>/app/<name>/`) the page's socket IS loomd's socket, loomd writes text, and `ev.data` is
 * already a string. Through the relay the page is a document at the EDGE's origin, its socket is admitted
 * and terminated by the edge, and what crosses the wire to the machine is BYTES — `relay/protocol.ts` says
 * a frame is a header and a payload of bytes, and "the payload is never a string". So the browser hands
 * the page an ArrayBuffer (or a Blob, with the default `binaryType`), and every page in this library does
 * `JSON.parse(ev.data)`. That was the measured fault: `SyntaxError` inside `onMessage` through the relay,
 * the board's `#list` holding 1 child against 5 on the machine's own origin, in the same run.
 *
 * WHY THE DECODE IS HERE AND NOT IN AN APP: there are several apps (`task-board`, `file-viewer`, the
 * library's two examples, anything published before today), the rule is identical in all of them, and an
 * app that was already published cannot be changed at all. This is the one place loomd writes into every
 * app page it serves, which is what makes one edit all of them. A page served on loomd's own origin gets
 * this too, and for it the function below is the IDENTITY: a string is passed through as the SAME event
 * object, so the machine's path is not "also works" but untouched — no re-decode, no copy.
 *
 * WHAT IS DECODED, and why `binaryType` is set first: `JSON.parse` needs a string in THIS turn, and only
 * an ArrayBuffer can be read synchronously — a Blob needs a promise and would hand the app its frame after
 * its own handler returned. So `redial` sets `binaryType = 'arraybuffer'` on every socket it wires. An app
 * that asks for `blob` anyway is not lied to (the setting is passed through and reads back as it asked):
 * its bytes are read with `Blob.text()` and delivered in arrival order, which for a text channel is the
 * only order there is. Anything that is neither a string, bytes, nor a Blob is handed over as it arrived —
 * this decides the TYPE of a frame, not what a page may receive.
 */
function frames(): string {
  return [
    "  // ---- job 4: the frame as text, whichever transport carried it ----------------------------",
    "  var UTF8 = new TextDecoder();",
    "",
    "  // A string comes back AS ITSELF, and that identity is the machine's own origin: the page was handed",
    "  // text already, so nothing is decoded twice and the event it gets is the one the browser made.",
    "  function asText(data) {",
    "    if (typeof data === 'string') return data;",
    "    if (data instanceof ArrayBuffer) return UTF8.decode(new Uint8Array(data));",
    "    if (ArrayBuffer.isView && ArrayBuffer.isView(data)) return UTF8.decode(data);",
    "    return null;",
    "  }",
    "",
    "  // THE EVENT THE APP SEES, built with the frame as text. Everything else about it is the browser's:",
    "  // `type` is what a handler switches on, and `target` is the socket it came from.",
    "  function asMessage(ev, text) {",
    "    var m = { type: 'message', data: text, target: ev.target };",
    "    try { m.origin = ev.origin; m.lastEventId = ev.lastEventId; m.ports = ev.ports; } catch (e) {}",
    "    return m;",
    "  }",
  ].join("\n");
}

/**
 * JOB 3, AND WHY IT IS HERE AND NOT IN AN APP. The page half of the app channel had no retry of its own:
 * a dropped socket stayed dropped until a HUMAN reloaded the tab, so every app said "the channel closed.
 * Reload when loom is back." over a channel that was often one dial away from being back. (Xiaohu,
 * 2026-10-10: seen often on a phone, and "switching to another app and back" made it disappear — because
 * that reloads the frame, and a reload dials once.)
 *
 * WHY THE DOCUMENT AND NOT EACH APP'S `app.js`: the policy is the same in every app, and an app that was
 * written — or PUBLISHED — before this existed has to get it too. This is the one place loomd writes into
 * every app page it serves, which is what makes one edit all of them; the app's own contract is narrowed
 * rather than widened (its `close` now means the host has STOPPED, instead of "a socket once died").
 *
 * THE POLICY, and every number in it has a reason:
 *
 *   A LADDER, BOUNDED, 1s/2s/4s/8s/15s/15s — six dials, about a minute. A page MAY retry where a PROCESS
 *   may not (`channel.ts`, MAX_RETRIES, is bounded because "a process reconnecting to a loomd that is
 *   gone is precisely the thing that outlives interest in the app") — a page cannot outlive anything: it
 *   dies with its tab, and it is the human's own window on a channel they are looking at.
 *   AND THEN IT GIVES UP: the app's `onclose` is handed the close it has been holding, which is where
 *   those words belong — said after the page really has stopped trying, and not before. A drop that
 *   recovers is never announced at all, which is the half of the bug a retry alone would leave behind.
 *   NOT WHILE THE TAB IS HIDDEN. A background page gets no dial: iOS suspends it mid-dial anyway, and an
 *   attempt a second in a tab nobody is looking at is work with no reader. The drop is remembered and the
 *   redial happens the moment the person is back — which is exactly the case that reached a phone.
 *   A HUMAN OR A NETWORK RETURNING DIALS AT ONCE, with a fresh ladder: `visibilitychange` (coming back
 *   to the tab) and `online` (the network returning). Those are new reasons to try, not a continuation of
 *   the old one, which is why the ladder starts over — and it is the same event that made "switch away
 *   and back" work by accident, now without the reload.
 *   ONLY THE APP CHANNEL IS TOUCHED: a socket that is not this page's own channel (`/ws?` and `cred=`
 *   in its URL) is handed straight back to the real WebSocket. An app is free to open whatever else it
 *   wants.
 *
 * WHAT THE APP IS TOLD, and this is the whole of the new contract: `open` means the channel is LIVE,
 * every time it is said — the first dial and every redial — so an app re-sends its `ready` there and
 * clears whatever it said when it was told the channel was gone (the file viewer already un-greys there).
 * `close` means THE HOST HAS STOPPED TRYING, and an app that greyed itself and said "reload" is telling
 * the truth. A close the APP asked for (`socket.close()`) is never ours to retry and is passed through.
 *
 * THE UN-GREYING IS THE HOST'S, because the verdict was: `dead` on the body is the class every page in
 * this library greys itself with when it is told the channel is gone (all four pages use it, and each
 * page's own CSS dims it), so the process that DECIDED the page was dead is the one that clears it when a
 * dial succeeds after it had given up. An app that never used the class is unaffected.
 *
 * THE WRAPPING ITSELF: the app keeps the object it was given, and every property it can see is answered
 * from the socket that is open NOW — so `ws.send()` after a redial sends on the new socket, `onopen`
 * fires again on it, and `addEventListener` listeners are re-attached to each new one. `instanceof
 * WebSocket` still holds, and the four static readyState constants are still there.
 */
function redial(): string {
  return [
    "  // ---- job 3: the app socket, redialled for the page -------------------------------------------",
    "  var Native = window.WebSocket;",
    "  var LADDER = [1000, 2000, 4000, 8000, 15000, 15000];",
    "  var tries = 0;",
    "  var timer = 0;",
    "  var told = false;",
    "  var last = null;",
    "  var sockets = [];",
    "",
    "  function isChannel(url) {",
    "    try { url = String(url); } catch (e) { return false; }",
    "    return url.indexOf('/ws?') >= 0 && url.indexOf('cred=') >= 0;",
    "  }",
    "",
    "  function wakeAll() {",
    "    for (var i = 0; i < sockets.length; i++) sockets[i].wake();",
    "  }",
    "  function live(url) {",
    "    for (var i = 0; i < sockets.length; i++) {",
    "      if (sockets[i].url === url && sockets[i].up()) return true;",
    "    }",
    "    return false;",
    "  }",
    "  document.addEventListener('visibilitychange', function () {",
    "    if (!document.hidden) wakeAll();",
    "  });",
    "  addEventListener('online', wakeAll);",
    "",
    "  function Watched(url, protocols) {",
    "    var cur = null;",
    "    var closing = false;",
    "    var handlers = Object.create(null);",
    "    var listeners = [];",
    "    var wraps = [];",
    "    var props = {};",
    "    var self = new Proxy(Object.create(Native.prototype), {",
    "      get: function (t, k) {",
    "        if (k === 'send') return function (d) { return cur.send(d); };",
    "        if (k === 'close') return function (c, r) {",
    "          closing = true;",
    "          return cur.close(c, r);",
    "        };",
    "        if (k === 'addEventListener') return function (type, fn, opts) {",
    "          listeners.push([type, fn, opts]);",
    "          attach(type, fn, opts);",
    "        };",
    "        if (k === 'removeEventListener') return function (type, fn, opts) {",
    "          for (var i = 0; i < listeners.length; i++) {",
    "            if (listeners[i][0] === type && listeners[i][1] === fn) listeners.splice(i--, 1);",
    "          }",
    "          detach(type, fn, opts);",
    "        };",
    "        if (k in handlers) return handlers[k];",
    "        var v = cur[k];",
    "        return typeof v === 'function' ? v.bind(cur) : v;",
    "      },",
    "      set: function (t, k, v) {",
    "        if (k === 'onopen' || k === 'onmessage' || k === 'onclose' || k === 'onerror') {",
    "          handlers[k] = v;",
    "        } else {",
    "          props[k] = v;",
    "          cur[k] = v;",
    "        }",
    "        return true;",
    "      },",
    "    });",
    "",
    "    function fire(name, ev) {",
    "      var fn = handlers[name];",
    "      if (typeof fn === 'function') fn.call(self, ev);",
    "    }",
    "",
    "    // THE FRAME, AS TEXT, for both halves of the WebSocket surface an app may use: `onmessage` and",
    "    // `addEventListener('message')` are different doors into the same socket, and a page that took the",
    "    // second would otherwise see raw bytes while the first saw text.",
    "    function deliver(fn, ev) {",
    "      var data = ev ? ev.data : null;",
    "      // NO FRAME AND TEXT ARE THE SAME ANSWER: the event goes over as the browser made it. That second",
    "      // case is loomd's own origin, where the frame was never binary and must not be touched.",
    "      if (data === null || data === undefined || typeof data === 'string') return fn.call(self, ev);",
    "      var text = asText(data);",
    "      if (text !== null) return fn.call(self, asMessage(ev, text));",
    "      // A BLOB is what `binaryType = 'blob'` buys, and only an app that asked for it gets here. Its",
    "      // bytes are read asynchronously, so that frame arrives a turn later than the others — in",
    "      // arrival order, which is the whole order a text channel has.",
    "      if (typeof data.text === 'function') {",
    "        ev.data.text().then(function (t) { fn.call(self, { type: 'message', data: t, target: self }); });",
    "        return;",
    "      }",
    "      // ANYTHING ELSE IS NOT A FRAME THIS KNOWS, and it is handed over as it arrived rather than eaten.",
    "      fn.call(self, ev);",
    "    }",
    "",
    "    function onMessage(m) { fire('onmessage', m); }",
    "",
    "    // The wrapper is what is attached for a message listener, so removal has to find it again by the",
    "    // pair it was added with: an app removing its own listener must not leave a wrapper behind.",
    "    function wrapOf(fn) {",
    "      for (var i = wraps.length - 1; i >= 0; i--) if (wraps[i][0] === fn) return wraps[i][1];",
    "      return fn;",
    "    }",
    "    function attach(type, fn, opts) {",
    "      if (type !== 'message') return cur.addEventListener(type, fn, opts);",
    "      var wrap = function (ev) { deliver(fn, ev); };",
    "      wraps.push([fn, wrap]);",
    "      cur.addEventListener(type, wrap, opts);",
    "    }",
    "    function detach(type, fn, opts) {",
    "      var wrap = type === 'message' ? wrapOf(fn) : fn;",
    "      for (var i = wraps.length - 1; i >= 0; i--) if (wraps[i][0] === fn) wraps.splice(i, 1);",
    "      cur.removeEventListener(type, wrap, opts);",
    "    }",
    "",
    "    function wire() {",
    "      // BYTES ARE ONLY SYNC-READABLE AS AN ARRAYBUFFER: through the relay this socket delivers the",
    "      // frame as binary, and `JSON.parse` needs a string in this turn. On loomd's own origin the",
    "      // frame is text, `binaryType` is never consulted, and nothing below decodes anything. An app",
    "      // that sets `binaryType` itself is applied here, after this line, and is not overruled.",
    "      cur.binaryType = 'arraybuffer';",
    "      wraps = [];",
    "      for (var k in props) cur[k] = props[k];",
    "      for (var i = 0; i < listeners.length; i++) {",
    "        attach(listeners[i][0], listeners[i][1], listeners[i][2]);",
    "      }",
    "      cur.onmessage = function (ev) { deliver(onMessage, ev); };",
    "      // A FAILED DIAL IS OURS: the browser fires error and then close, and the app hears neither until",
    "      // this has run out of dials.",
    "      cur.onerror = function () {};",
    "      cur.onopen = function (ev) {",
    "        var back = told;",
    "        told = false;",
    "        tries = 0;",
    "        if (back && document.body) document.body.classList.remove('dead');",
    "        fire('onopen', ev);",
    "      };",
    "      cur.onclose = function (ev) {",
    "        if (closing) {",
    "          closing = false;",
    "          return fire('onclose', ev);",
    "        }",
    "        dropped(ev);",
    "      };",
    "    }",
    "",
    "    function dial() {",
    "      if (document.hidden) return;",
    "      clearTimeout(timer);",
    "      timer = 0;",
    "      try {",
    "        cur = new Native(url, protocols);",
    "      } catch (e) {",
    "        return dropped();",
    "      }",
    "      wire();",
    "    }",
    "",
    "    function dropped(ev) {",
    "      if (ev) last = ev;",
    "      if (document.hidden) return;",
    "      if (tries < LADDER.length) {",
    "        timer = setTimeout(dial, LADDER[tries]);",
    "        tries++;",
    "        return;",
    "      }",
    "      giveUp();",
    "    }",
    "",
    "    function giveUp() {",
    "      if (told) return;",
    "      told = true;",
    "      fire('onclose', last);",
    "    }",
    "",
    "    function up() {",
    "      return !!cur && cur.readyState <= Native.OPEN;",
    "    }",
    "",
    "    function wake() {",
    "      tries = 0;",
    "      // ONE SOCKET TO THIS CHANNEL AT A TIME: an app that redials on its own (the file viewer's ladder",
    "      // is older than this one and it still runs) must not be joined by a second socket here, or every",
    "      // frame would arrive twice and two sockets would look like two browsers to the app's server.",
    "      if (up() || live(url)) return;",
    "      dial();",
    "    }",
    "",
    "    cur = new Native(url, protocols);",
    "    wire();",
    "    sockets.push({ url: url, wake: wake, up: up });",
    "    return self;",
    "  }",
    "",
    "  function LoomWebSocket(url, protocols) {",
    "    return isChannel(url) ? Watched(url, protocols) : new Native(url, protocols);",
    "  }",
    "  LoomWebSocket.prototype = Native.prototype;",
    "  LoomWebSocket.CONNECTING = Native.CONNECTING;",
    "  LoomWebSocket.OPEN = Native.OPEN;",
    "  LoomWebSocket.CLOSING = Native.CLOSING;",
    "  LoomWebSocket.CLOSED = Native.CLOSED;",
    "  window.WebSocket = LoomWebSocket;",
  ].join("\n");
}

/**
 * Where that line goes: immediately after the `<head ...>` open tag, so it is in the document BEFORE any
 * of the app's own scripts can run, and so a page that measures its own tooling (`document.head`) still
 * finds what it wrote.
 *
 * THE FALLBACKS ARE FOR PAGES THAT ARE WRONG BUT LEGAL. No head: right after `<html ...>`, which the parser
 * closes into an implicit head anyway — the script then lands in that head and runs at the same moment. No
 * html either: at the very top, which is the same fact to a parser. Refusing to serve a page for the shape
 * of its markup would be loomd making a rule about somebody else's file, and the app would have no way to
 * know which rule it broke.
 */
function headOfPage(html: string): number {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return head.index + head[0].length;
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return root.index + root[0].length;
  return 0;
}

/** The served copy of a page file: the app's bytes with loomd's one line in them, and nothing else. */
function appPageBytes(html: Uint8Array, token: string): Uint8Array {
  const text = new TextDecoder().decode(html);
  const at = headOfPage(text);
  return new TextEncoder().encode(text.slice(0, at) + appPageSnippet(token) + text.slice(at));
}

/**
 * The door's answer to a method nothing there handles. It NAMES the one that would work (`Allow`), because a
 * 405 without it is a dead end for anything scripted.
 */
function methodNotAllowed(allow: string): Response {
  return new Response("method not allowed\n", {
    status: 405,
    headers: { "content-type": "text/plain; charset=utf-8", allow },
  });
}

/**
 * **WHO ASKED FOR THE DOOR**, as half a line of log: the `Referer` and the device the request carried.
 *
 * It exists because an unexpected `GET /pairing` should leave evidence behind rather than a question (Xiaohu,
 * 2026-10-06), and it is a function rather than an interpolation at the call so that the two things worth
 * seeing are named in one place: which page sent the browser here, and which device it was holding.
 *
 * **NOTHING HERE CAN CARRY A CODE**, by construction: this file never holds one (`serve.ts` owns the store
 * and the printer), and both fields are quoted and length-capped because the stored label and the `Referer`
 * are text other people supplied - a newline in either one would forge a log line.
 */
function whoAsked(req: Request, device: Device | undefined): string {
  const referer = oneLine(req.headers.get("referer") ?? "");
  const who = device === undefined ? "(no device)" : JSON.stringify(device.label) + " " + device.id;
  return "referer " + (referer === "" ? "(none)" : JSON.stringify(referer)) + ", device " + who;
}

/**
 * ONE LOG LINE'S WORTH OF A VALUE SOMEBODY ELSE SUPPLIED: no CR, LF or tab, and capped.
 *
 * The `Referer` and the path in a request line are both text another party chose, and a newline in either
 * forges a line in loomd's log - the rule `whoAsked` already carried, in one place now that the guard's
 * redirect leaves a line of its own (card t20261021-003315-7b45).
 */
function oneLine(text: string, max = 200): string {
  return text.replace(/[\r\n\t]+/g, " ").slice(0, max);
}

/**
 * THE RELAY LINK AS THIS FILE NEEDS IT: three questions, all about the one link this process has. It is
 * `serve.ts`'s object (`startRelayLink` and the `relay` variable), and the interface is here because a route
 * is what holds it.
 */
export interface RelayBox {
  /** Whether the link is dialing right now. This is what the panel's account line states. */
  isOn(): boolean;
  /**
   * Dial, if this machine may. IDEMPOTENT: a link that is already up is left alone, so a second sign-in
   * cannot stack a second dialer. Whether a machine MAY dial is not decided here - `startRelay` owns that
   * (`relay.ts`: no usable lease means no dial at all).
   */
  start(): Promise<void>;
  /** End the link, if there is one. Idempotent, and it is what Sign out does to the machine's half. */
  stop(): void;
  /**
   * THE MARK A REQUEST CARRIES WHEN IT CAME DOWN THIS MACHINE'S RELAY LINK (`auth.ts` `viaRelay`), and
   * the one thing the guard below reads besides a session. `serve.ts` mints it once per process and hands
   * the SAME value to the link, whose door is the only writer of it (`relay/door.ts` `TunnelStamp`) - so
   * this field is a reader's copy of a fact rather than a secret this file could hand to anybody.
   *
   * EMPTY WHEN THERE IS NO RELAY AT ALL, and an empty value matches nothing: a server that cannot be
   * reached through a relay must not be reachable as if it had been.
   */
  readonly tunnelMark: string;
}

/** A SERVER WITH NO RELAY: off for ever, and nothing can turn it on. */
const NO_RELAY: RelayBox = {
  isOn: () => false,
  start: () => Promise.resolve(),
  stop: () => {},
  tunnelMark: "",
};

/**
 * **A 303, AND NOTHING ELSE.** Both account routes are FORM POSTS, so the answer to a press is a
 * NAVIGATION: the method becomes GET on purpose (a reload of the answer must not POST again), and the body is
 * empty because the next thing the browser does is fetch the Location. A RELATIVE Location is right here and
 * `auth.ts` `toPairing` does the same; the one absolute case is the account service's own approval page,
 * which is another origin and cannot be spelled any other way.
 */
function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location } });
}

// WHICH ACCOUNT THIS MACHINE TALKS TO IS `accountOrigin()` (`loomd/account.ts`), and this server reads it
// ONCE, below: `ACCOUNT_ORIGIN`, default https://loombot.ai. The reader moved there on 2026-10-15 because
// the storage that turns on it - one credential file and one lease PER STACK - is that file's, and a second
// spelling of the rule is a second answer the day the two disagree (the argument `opts.prod` is passed by).
/**
 * THE CLIENT'S OWN SOCKET: ONE PATH AT TWO LAYERS, AND A TEST PINS THE TWO TOGETHER.
 *
 * The RELAY CLIENT dials it at the RELAY's name, where the relay admits it on a client lease
 * (`relay/protocol.ts` `CLIENT_SOCKET_PATH`, which the edge re-exports), and this is the path the client asks LOOMD for once it is
 * inside the tunnel. A relay that admitted one path and a machine that answered another would be a 404 in a
 * place nobody looks, so `tests/loomd_client_socket_test.ts` asserts the two constants are the same string.
 */
export const CLIENT_WS = "/client/ws";

/**
 * THE WORDS THESE SOCKETS SAY: two of them on every page socket, and a third only on a CONVERSATION socket,
 * which is the one that is on a session at all (2026-10-19, card t20261019-213042-a6d0).
 *
 * AN EVENT CARRIES NOTHING THAT A SNAPSHOT DOES NOT ALSO CARRY, which is 1.6's constraint: every event's
 * consequence must be readable from a full snapshot, so a client that missed one is LATE and never WRONG.
 * The test for a word stays what it was — DELETE it and ask whether a client that never heard it would be
 * wrong or merely late.
 *
 * **`sessions` NOW CARRIES ITS ROWS, AND THAT IS A COST FIX RATHER THAN A RELAXATION** (2026-10-22, card
 * t20261022-t20261023-031657-add6). A name and nothing else was never the safety property; it was the
 * expense: the page answered it by reading the whole list, so ONE status flip cost O(N) bytes, O(N) DOM and
 * — on a relayed machine — a round trip through a durable object. So the frame now carries exactly what the
 * snapshot carries, the rows that moved and the ids that are gone, each row with the `rev` that says which
 * account of it is newer. The rule survives in its own words: a page that missed a frame reads the snapshot
 * and is LATE, never WRONG — the snapshot carries the same rows and the same numbers (`Registry.list`).
 *
 * AND THAT IS WHY THERE IS NO `lease` EVENT, which is the case the rule bites on. A credential revoked while
 * the client is closed cannot be announced to a socket nobody holds, and no snapshot answers it either: the
 * entitlement is the lease the client itself holds, answered by its own expiry and by the relay's refusal at
 * the next handshake. An event saying "revoked" would be exactly the event that cannot be lost, and this
 * design refuses that (§1.6's worked example).
 */
export const CLIENT_EVENT_SESSIONS = "sessions";
/** The config changed — `GET /apis/provider` is the snapshot that answers it. */
export const CLIENT_EVENT_PROVIDER = "provider";
/**
 * ONE SESSION'S APP STRIP MOVED: an app registered under it, was re-registered, or a window on one opened or
 * closed. The snapshot is `GET /a/<id>/apps` (`client/conversation.js` `refreshTabs`).
 *
 * THE THIRD WORD, AND THE ONLY ONE NOT SAID ON EVERY PAGE SOCKET: a strip belongs to ONE session, so this is
 * spoken on a CONVERSATION socket alone (`pushClients` above, 2026-10-19, card t20261019-213042-a6d0).
 *
 * THE "DELETE IT AND SEE" TEST APPLIED RATHER THAN ASSUMED, which is the rule the two above are stated with:
 * a page that never heard this one would be LATE — its strip moves at the next open or reload — and not
 * WRONG, because the word carries no fact and only points at the snapshot beside it.
 */
export const CLIENT_EVENT_APPS = "apps";
/**
 * THE APP ITSELF SAID SOMETHING NOBODY ASKED FOR: a push. The word carries the app's NAME and nothing else,
 * because there is nothing else a page can use: an app is fetch-first (card t20261024-022904-fb60), so what
 * the app's server sent is NOT delivered as data - the page holding the frame is TOLD, it says so to the
 * frame with one `postMessage`, and the frame re-reads.
 *
 * THE SAME RULE AS THE THREE WORDS ABOVE: a nudge, never a payload. A page that misses one is LATE, not
 * WRONG - it re-reads at the next event a person causes - which is what keeps a lost nudge survivable
 * instead of making it a protocol.
 *
 * SPOKEN ON A CONVERSATION SOCKET ONLY, like `CLIENT_EVENT_APPS`: an app belongs to one session, and a page
 * showing another session's app must not reload a frame it is not showing.
 */
export const CLIENT_EVENT_APP = "app";

export function serveRegistry(
  registry: Registry,
  port: number,
  opts: {
    scope: string;
    hostname?: string;
    /** Names beyond loopback this server answers to (`--public-host`). Empty: loopback names alone. */
    publicHosts?: readonly string[];
    home?: HomeArg;
    /**
     * THE ACCOUNT SERVICE'S ORIGIN, resolved ONCE by whoever starts this server - `loomd/serve.ts` reads
     * ACCOUNT_ORIGIN and hands the SAME value to the relay it dials with. Omitted, this server reads the
     * environment once for itself, which is what a test calling `serveRegistry` directly does. Either way
     * it is read once per server and never per request.
     */
    accountAt?: string;
    /**
     * Whether this is a RELEASE. `resolveProd` (`loom/flags.ts`) resolved it ONCE, at the door that parsed
     * argv, and it is passed here rather than read from the environment a second time — two readings of
     * LOOM_PROD are two answers the day they disagree.
     */
    prod?: boolean;
    /**
     * The teardown `POST /apis/close` runs. `main` passes the SAME function its SIGINT/SIGTERM listener calls
     * (`loomd/serve.ts`), so a close and a Ctrl-C cannot drift into two shutdowns.
     */
    close?: () => void | Promise<void>;
    /**
     * **THE RELAY, AS ONE MUTABLE BOX** (Xiaohu, 2026-10-12). `serve.ts` owns the link; this file's account
     * routes are what press on it, and `page()` is what states it. ONE object with three methods rather than
     * a callback per verb, because the three answers must be about the SAME link: `isOn` is what the panel
     * says, and `start`/`stop` are what a sign-in and a sign-out do. It is mutated, not replaced, so a
     * route's answer cannot be about a link that has since been swapped underneath it.
     *
     * OMITTED: a server with NO relay at all. It says off and nothing can turn it on, which is the honest
     * answer for `main`'s teaser-free callers - and it is what every test that does not care about the relay
     * gets rather than a null it would have to check.
     */
    relay?: RelayBox;
    /**
     * The ONE live pairing code for this server (`pair_code.ts`). `main` passes the one store its terminal and
     * its page share, so the two show the SAME code rather than two; omitted, a
     * server makes its own, which is what a test that does not care about pairing wants.
     */
    pairCodes?: PairCode;
    /**
     * SHOW THE LIVE PAIRING CODE on the terminal this loomd was started in (`pair_code.ts` `pairBanner`).
     *
     * `main` passes the same call its boot banner makes, so the page and the boot line cannot show two
     * different codes: `GET /pairing` is a REASON TO SHOW ONE - a person has just opened the door on a phone,
     * and this terminal may have scrolled past the code - and SHOWING NEVER ROTATES ANYTHING (the rule is in
     * `pair_code.ts`; `mint()` replaces, so a request that minted would be a pairing denial of service that
     * needs no credential at all). Omitted, a page request shows nothing, which is what most tests want.
     *
     * **IT IS NOT CALLED FOR A CALLER THAT IS ALREADY PAIRED** (Xiaohu, 2026-10-06): a request carrying a
     * live device is sent into the app below, and never reaches this call. That browser is through the door
     * already, so a code shown for it is one nobody is going to type - see the route for the whole reason.
     */
    showPairCode?: () => void;
    /**
     * THE DEVICE TABLE, AND THE TWO TABLES THAT HANG OFF IT (2026-10-05). `main` opens the table once
     * (`DeviceRepo.open`, so the file is read at startup and the fail-closed answer is known before the first
     * request) and passes it here. Omitted, a server has an UNREADABLE table, which refuses every device
     * credential AND every enrollment rather than admitting anybody - see `devices.ts`.
     */
    devices?: DeviceRepo;
    /** Live sessions, keyed by sha256 of the id, in memory only: a restart ends them (`sessions.ts`). */
    sessions?: SessionTable;
    /** One-shot, one-minute nonces for the signature exchange, bound to the device they were issued for. */
    nonces?: NonceTable;
  },
): Deno.HttpServer {
  const scope = opts.scope;
  if (!scope) {
    throw new Error(
      "serveRegistry: a scope is required — it is the root the picker starts at and may not leave, and an " +
        "empty one would confine nothing",
    );
  }
  const hostname = opts.hostname ?? "127.0.0.1";
  // THE COOKIE NAME, once per server: it identifies this INSTANCE, because a browser sends every loomd on
  // this host every other loomd's cookie (see `cookieName`). Computed here rather than per request so the
  // guard, the connect route and the page cannot end up disagreeing about which cookie is ours.
  const cookie = cookieName(scope);
  // ONE CODE STORE PER SERVER, for the same reason the cookie name is computed here: the terminal
  // (`serve.ts`), which is the ONLY place a code is ever shown, and a store per request
  // would be three.
  const pairCodes = opts.pairCodes ?? new PairCode();
  // THE DEVICE TABLES, one per server, for the reason the cookie name is computed here: a session, a nonce and
  // the device behind them are facts about THIS server's lifetime, and a table built per request would be none.
  const devices = opts.devices ?? DeviceRepo.none();
  const sessions = opts.sessions ?? new SessionTable();
  const nonces = opts.nonces ?? new NonceTable();
  /**
   * THE RELAY BOX, exactly as `serve.ts` handed it in, or the box that is off for ever. Read PER REQUEST
   * rather than remembered: a sign-in starts the link while a browser is watching, and the page it is
   * looking at when it comes back must state the link that exists now.
   */
  const relay = opts.relay ?? NO_RELAY;
  // WHERE THIS MACHINE SIGNS IN, read ONCE for this server: the value its caller already resolved
  // (`opts.accountAt`, which `loomd/serve.ts` read for the relay too), or the environment here for a caller
  // that passed none. ONE value for the guard, the panel, the sign-in and the sign-out.
  const accountsAt = opts.accountAt ?? accountOrigin();
  // HOME — not the picker's root any more (the SCOPE is), but still what a typed `~` means. Read ONCE per
  // server, not per request, and a caller may pass it (`opts.home`): a loomd does not change HOME while it
  // runs, and a per-request read let any other code in the process that moved HOME change the answer
  // (tests/loomd_routes_test.ts, "/dirs takes its home once"). REQUIRED, like the scope: it used to fall
  // back to ".", so with no HOME a typed `~` meant loomd's cwd. `loomd/serve.ts` refuses to start first.
  // Omitted, the REGISTRY's home — one loomd has one home, and the `~` this server resolves must be the one the
  // registry registers — and the process's HOME only for a registry that carries none.
  const found = opts.home !== undefined
    ? homeOf(opts.home)
    : registry.home !== undefined
    ? registry.home ?? undefined
    : homeOf(undefined);
  if (found === undefined) {
    throw new Error(
      "serveRegistry: no HOME — a typed ~ would mean nothing, and loomd will not guess one",
    );
  }
  /**
   * WHETHER THIS SERVER HAS THE DEV-ONLY CLOSE — ONE boolean for the route and for the page, because a
   * control the page draws and the server does not answer is a button that cannot work.
   *
   * **PROD IS THE GATE, and it is not re-derived here.** `opts.prod` is what `loomd/serve.ts` got from
   * `resolveProd` through the shared flag mapping (`loom/flags.ts`) — the same value every session option
   * is built from — so a checkout is off and a compiled artifact is on with one rule and one reading.
   *
   * **NOT MERELY DISABLED: NOT REGISTERED.** In prod the route falls through to the 404 at the bottom of
   * this handler, and the control is CUT out of the page before it is served (`stripDevOnly`). A release's
   * lifecycle belongs to whatever supervises it, and a remote shutdown over the token is otherwise a fine
   * denial-of-service primitive with no upside: the machine a release runs on has an operator with a
   * service manager.
   *
   * A SERVER WITH NO CLOSER HAS NO CLOSE either: `close` matters because a route that could not shut
   * anything down is worse than an absent one, and it is what keeps the in-process `serveRegistry` callers
   * in `tests/` unchanged — no closer, no route, no item.
   */
  const closeable = opts.prod !== true && opts.close !== undefined;
  /**
   * THE MODEL'S FOUR ROUTES, built once per server with the one fact they turn on: this server's HOME
   * (where `~/.loom/config.json` is). It used to take the bind too, because a key was refused off loopback;
   * `--host` is gone, so who may type a key is the device layer's question (loom-hq/docs/remote-access.md), not an
   * address.
   *
   * `state()` is also what the panel's first paint is embedded from (`page` below), so the sheet can open
   * itself on a page that has made no request yet.
   */
  // NO `provider` OPTION ANY MORE (Xiaohu, 2026-10-05): it was 'the model the COMMAND LINE forced', and a
  // loomd can no longer force one - `--provider` is refused by name, and the panel is the one place to
  // choose. It also fed the panel's notice about 'a flag beating the file', which could no longer fire: a
  // notice nobody can trigger is a lie about how the product works, and the panel is where people look to
  // understand it. So the option went, and the notice with it.
  const provider = providerApi({
    home: found,
  });

  /**
   * THE DEVICE PANEL, built once per server from the tables that server already holds.
   *
   * `who` IS `auth.ts` `deviceOf` AND NOT A SECOND LOOK AT THE COOKIE: it is the same lookup the guard two
   * lines into the request handler performs, asked again to learn WHICH device the request is - the guard's
   * own answer is a boolean, and the panel marks the row it is being read from (loom-hq/docs/remote-access.md 7.6).
   * It is read only on purpose: `touch` is the GUARD's job, once per request, and it has already run by the
   * time these routes are reached.
   *
   * IT RESOLVES THE COOKIE FROM THIS SERVER'S OWN TABLES, so a device revoked here is refused by the very
   * next request through the guard - the same process, no restart, because the table is the authority.
   */
  const devicePanel = devicesApi({
    devices,
    sessions,
    who: async (r) => (await deviceOf(r, cookie, { sessions, devices, now: Date.now() }))?.id,
    // THE SECOND DOOR, ASKED THE SAME WAY THE GUARD ASKS IT: a phone that arrived down the relay link
    // carries the door's own mark and no cookie, so a surface that asked only `who` would refuse the one
    // caller this machine has authorized for the very act this panel is for (seeing and revoking what has
    // paired). See `devices_api.ts` for why the answer it gets is the ordinary one.
    viaRelay: (r) => viaRelay(r, relay.tunnelMark),
  });

  /**
   * WHAT THE PANEL SAYS ABOUT THE ACCOUNT: the session file on this machine (`account.ts`) and the relay
   * box's own answer, read at the moment a document is built. ONE PROJECTION, per page load rather than
   * cached at boot: the file changes under a running loomd (a sign-in that just landed, a sign-out in this
   * very tab), and a remembered value is how the panel comes to say something that stopped being true.
   */
  const accountView = async (): Promise<AccountView> => {
    // THE ACTIVE STACK'S CREDENTIAL AND NOBODY ELSE'S: a prod credential on a machine running the dev
    // stack reads back as null here, so the panel says "bind" - which is true, for this stack.
    const account = await readAccount({ scope: opts.scope, home: found, origin: accountsAt });
    // **WHO THIS MACHINE IS BOUND TO** (2026-10-15). The credential names its account only when a loomd that
    // knew to keep one wrote it, so a file from before that borrows the name from the LEASE this machine
    // renews - the statement the account service signed, which carries the account it was issued to
    // (`accountOnLease`). Both are the same id out of the same service, and the fallback is there so that a
    // machine bound yesterday does not have to be bound again today to say who it belongs to.
    const bound = account === null ? null : account.account ??
      await accountOnLease({ scope: opts.scope, home: found, origin: accountsAt });
    return {
      signedIn: account !== null,
      ...(bound === null ? {} : { account: bound }),
      relayOn: relay.isOn(),
      // WHICH MACHINE THIS IS, KNOWN HERE AND NOWHERE ELSE: this server IS the machine, so the sentence it
      // writes can name it without asking anybody - no request, and nothing to keep in step. The line reads
      // `bound to <account> on <hostname>`, and the page a browser gets from HERE is the one that can say
      // it; the edge's document is built once for every machine and its client asks
      // (`GET /apis/instance`) instead.
      machine: Deno.hostname(),
    };
  };

  /**
   * **THE HALF OF A BIND THAT OUTLIVES THE REQUEST.** `POST /apis/account/bind` hands the browser to the
   * account service and ANSWERS; this runs behind that answer, waiting for somebody to approve the six
   * digits - up to ten minutes of waiting, which is why the request cannot do it (`pollDeviceToken`).
   *
   * WHAT IT DOES WHEN THE APPROVAL LANDS, in this order: the session is written where a credential belongs -
   * `<scope>/.loom/account.json`, mode 0600, carrying the origin it belongs to (`loomd/account.ts`
   * `accountPathOf`) - and then the relay is started through THE SAME CALL BOOT MAKES (`start` on the
   * box) - so the lease is
   * renewed from the account this machine now has, and there is one policy
   * about when a machine dials rather than two.
   *
   * NOBODY IS HOLDING A RESPONSE, so ITS FAILURES ARE ITS OWN: a code nobody approved, a service that went
   * away mid-poll, a disk that refused the write - each is one line in loomd's log, and the machine is left
   * exactly as it was, signed out. Nothing here prints the six digits or the session.
   */
  const finishSignIn = async (o: { code: DeviceCode; origin: string }): Promise<void> => {
    try {
      const got = await pollDeviceToken({
        origin: o.origin,
        deviceCode: o.code.deviceCode,
        deviceId: o.code.deviceId,
        intervalMs: o.code.intervalMs,
      });
      await writeAccount({
        origin: o.origin,
        deviceId: got.deviceId,
        // **THE ACCOUNT COMES FROM THE SERVICE'S OWN ANSWER** (`POST /device/token` carries it beside the
        // session), and it is kept here because THIS is the one moment in the machine's life when the account
        // is handed to it: everything the panel says afterwards - "bound to loom: <account>" - is read off
        // this file, with no call and no browser.
        account: got.account,
        session: got.session,
      }, { scope: opts.scope, home: found, origin: o.origin });
      console.error(
        "[loomd] account: bound device " + got.deviceId +
          (got.account === undefined ? "" : " to " + got.account),
      );
      await relay.start();
    } catch (e) {
      console.error("[loomd] account: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  // One push loop for every socket, keyed by the agent it is watching. Polling rather than eventing for
  // the reason `web.ts` gives: the transcript is the single source of truth, and a redraw cannot
  // disagree with it the way an event stream can.
  const sockets = new Map<WebSocket, string>();
  /** The close code a delete sends to every socket on the session — see the delete route. */
  const DELETED_CLOSE = 4404;
  /**
   * The last frame each socket was actually sent, so an unchanged projection costs nothing.
   *
   * **The timer is a CHECK, not a send.** Polling stays, for the reason given just above; sending the
   * result of every poll was a separate decision, and the wrong one. Measured against an idle agent over
   * three seconds: 12 frames, 11 of them byte-identical to the frame before, 1 distinct payload. Every
   * one of those redraws replaced the whole transcript in the DOM, and a DOM text selection cannot
   * survive having its anchor nodes replaced — so a reader who highlighted a line lost it within 250ms,
   * four times a second, forever. Idle is the worst case precisely because nothing justifies any of it;
   * during a turn the same three seconds carried 14 frames with 2 distinct payloads, so even then 12 of
   * 13 transitions said nothing new.
   *
   * Compared as the serialised frame rather than field by field: it is the exact bytes the client will
   * act on, so the comparison cannot be subtler than the thing it is protecting. Keyed per SOCKET, not
   * per agent — two tabs on one conversation connect at different moments, and a shared "last sent"
   * would let the later one miss the state it never received.
   */
  const sent = new Map<WebSocket, string>();

  /**
   * THE FRAME EACH SESSION IS DRAWN FROM, AND THE PEERS THAT CAN INFLATE ONE (2026-10-24, cards `a1e2` and
   * `f41b`). Both are the socket side of one function — the frame — so they live beside `sent`, which is the
   * per-socket half of it.
   *
   * `held` is keyed by SESSION and not by socket, and that is the whole of `a1e2`: the frame is a function of
   * the session (`pushFrame` takes an id and nothing else), so two tabs on one conversation were paying for
   * two projections a tick to get one answer. `push` below carries the argument.
   */
  type Held = { key: string; frame: string; gz?: Uint8Array; compressing?: boolean };
  const held = new Map<string, Held>();
  /**
   * THE PEERS THAT SAID THEY CAN INFLATE A FRAME, which is what makes `f41b` deployable at all: the edge's
   * page and this machine SKEW BY DESIGN, so a compressed frame only ever goes to a peer that announced it
   * can read one. Every other socket keeps getting JSON, byte for byte as before.
   */
  const inflate = new Set<WebSocket>();

  /**
   * THE APP STRIP AS THE PAGE DRAWS IT, AND IT HAS TWO READERS (2026-10-19, card t20261019-213042-a6d0):
   * `GET /a/<id>/apps` below, which is the snapshot, and the per-page check in `pushClients`, which is what
   * keeps a strip up to date WITHOUT the page asking for it.
   *
   * ONE FUNCTION RATHER THAN TWO SPELLINGS, and that is the whole reason it moved out of the route: the bytes
   * a nudge compares have to be the bytes the route answers, or a strip can be told to look when nothing
   * moved and stay silent when something did.
   *
   * THE REGISTRATIONS, and there is no second source. This was a UNION with the directories under `.loom/apps`
   * for one day (`tracking:apps-register-themselves`); with the scan gone an app need not be a directory and a
   * directory is not an app. Entries carry `id` because a sub-agent's app is served under `<name>@<agent>`:
   * the NAME is what a human reads and the ID is what the URL uses.
   *
   * `registered: true` stays on every entry although nothing can be false any more: the panel reads it
   * (`web.ts`), a page a human has open outlives this deploy, and a field that vanishes is a strip that
   * renders nothing. It is the one word that says where these bytes came from.
   *
   * `player` and `viewers` come from the LIVE channel sets (`app_channel.ts` `appPresence`) and not from the
   * registration, which is why this projection can move with no registration moving at all: somebody opened
   * or closed a window on an app.
   */
  const appEntries = (id: string): Record<string, unknown>[] =>
    registry.registered.list(id).map((r) => ({
      name: r.name,
      id: r.id,
      // THE LABEL, when the app set one: display only, and absent rather than null when it did not, so the
      // page's fallback to the name is one `||`.
      title: r.title,
      agent: r.agent,
      // The VERSION is how a page knows a re-registration from a reconnect, and how the panel knows to reload
      // the frame it is already showing (ruling 3).
      version: r.version,
      // THE REVEAL SERIAL, beside the version because the page needs BOTH and they answer different
      // questions: the version says the bytes moved, this says the human asked to be shown. A page acts on
      // this one going UP while it was watching (`web.ts`, `drawTabs`), never on its value.
      reveal: r.reveal,
      registered: true,
      ...appPresence(`${id}/${r.id}`),
      // NOT SORTED: list() is registration order, which is the strip's order (registered.ts).
    }));

  /**
   * THE PAGE'S SOCKETS, and the same "a check and not a send" rule as the panel's loop above: what is pushed
   * is the CHANGE, and an event is only ever a nudge (`CLIENT_EVENT_SESSIONS` and its comment).
   *
   * ONE PROJECTION, COMPARED PER SOCKET, for the reason `sent` gives: two clients connect at different
   * moments, and a shared "last sent" would let the later one miss a change it never received.
   *
   * **TWO KINDS OF SOCKET ARE IN HERE, AND NEITHER IS IDLE** (2026-10-19, card t20261019-213042-a6d0).
   * A `CLIENT_WS` socket is the RELAY CLIENT's own and joins as it opens. A CONVERSATION socket (`/a/<id>/ws`)
   * is a session page's and joins when the PAGE ASKS — the `watch` frame in its own handler below. Asking is
   * the difference that matters: every consumer that does not ask keeps the one vocabulary this socket has
   * always had, while a page that does gets the nudges on the socket it already holds — no second socket, no
   * new path, no new admission. That is what let a session page stop polling (`client/conversation.js`).
   *
   * AND THE ONE FIELD THE TWO KINDS DO NOT SHARE IS `apps`: a conversation socket is ON one session and can be
   * nudged when that session's strip moves, while a socket with no session has no strip at all — and there
   * `apps` is ABSENT rather than empty, because an absent field cannot be compared against a non-empty one to
   * announce a change that never happened.
   */
  const clients = new Set<WebSocket>();
  /**
   * WHAT EACH PAGE SOCKET HAS ALREADY BEEN TOLD, per session: the `rev` last sent for that id. An id that
   * is absent is one this socket was never told about, and an id that is still in here but not in the
   * projection is one that has GONE — which is the second reason this is a map of ids rather than one
   * string: a removal cannot be described by a row, so the comparison has to be able to say "and this one
   * is not there any more" (`gone` below).
   */
  const clientSent = new Map<
    WebSocket,
    { sessions: Map<string, number>; model: string; apps?: string }
  >();
  /** The session rows as they are NOW, keyed by id: what a socket that has just opened has already read. */
  const clientSeen = () => {
    const sessions = new Map<string, number>();
    for (const row of registry.list()) sessions.set(row.id, row.rev);
    return sessions;
  };
  const clientProjection = (id: string | null) => ({
    sessions: clientSeen(),
    model: JSON.stringify(provider.state()),
    ...(id === null ? {} : { apps: JSON.stringify(appEntries(id)) }),
  });
  /**
   * THE CHANGE, RATHER THAN A POINTER TO IT (2026-10-22, card t20261022-t20261023-031657-add6).
   *
   * A `sessions` event used to carry its NAME and nothing else, so a page answered it by reading the whole
   * list: O(N) bytes and O(N) DOM for ONE status flip, and on a relayed machine that read is a round trip
   * through a durable object rather than a request to loopback. Xiaohu's words for why it mattered: status
   * changing is "a very common thing, especially with many sessions".
   *
   * SO THE FRAME CARRIES THE ROWS THAT MOVED, each with its own `rev`, and the ids that are GONE. The page
   * applies a row only when its `rev` is newer than the one it is holding (`client/panel.js` `applyRow`),
   * which is what makes a frame and a snapshot safe to receive in either order — and the snapshot carries
   * the same numbers, from the same `Registry.list()`.
   *
   * A REMOVAL IS THE HALF A NAME CANNOT DO. With a pointer, a deleted session disappeared because the next
   * full read did not contain it. A patch has nothing to compare against, so the frame has to say it: an id
   * that was in `clientSent` and is not in the projection goes out in `gone`.
   *
   * AND IT IS STILL A NUDGE FOR ANYTHING THAT DOES NOT READ `rows`: a page built before this one takes the
   * name and re-reads the list, which is correct, just expensive (`client/conversation.js` `onFrame`).
   */
  const pushClients = () => {
    // A MACHINE NOBODY IS HOLDING A SOCKET TO COMPUTES NOTHING, and that line is the cost argument: this runs
    // on the same 250ms tick as the panel's push, and `registry.list()` reads the disk.
    if (clients.size === 0) return;
    // THE HALVES EVERY SOCKET SHARES ARE BUILT ONCE PER TICK, and a strip is built once per SESSION: several
    // tabs on one conversation are one strip, and the tick is the machine's own work rather than the relay's.
    const rows = registry.list();
    const model = JSON.stringify(provider.state());
    const strips = new Map<string, string>();
    for (const socket of clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      const was = clientSent.get(socket);
      // A SOCKET WITH NO RECORD TAKES ITS OWN SNAPSHOT AS IT OPENS, so the first thing it hears is a CHANGE
      // and never an echo of the state it just read. This branch is the belt for a socket that arrived
      // between the record being written and this tick.
      if (was === undefined) {
        clientSent.set(socket, clientProjection(sockets.get(socket) ?? null));
        continue;
      }
      const id = sockets.get(socket) ?? null;
      let apps: string | undefined;
      if (id !== null) {
        apps = strips.get(id);
        if (apps === undefined) {
          apps = JSON.stringify(appEntries(id));
          strips.set(id, apps);
        }
      }
      const changed: ReturnType<Registry["list"]> = [];
      const gone: string[] = [];
      const now = new Map<string, number>();
      for (const row of rows) {
        now.set(row.id, row.rev);
        const seen = was.sessions.get(row.id);
        // STRICTLY NEWER, so a row this socket has not been told about is a change too — a session created
        // between two ticks is exactly that case.
        if (seen === undefined || row.rev > seen) changed.push(row);
      }
      for (const seen of was.sessions.keys()) if (!now.has(seen)) gone.push(seen);
      if (changed.length > 0 || gone.length > 0) {
        socket.send(JSON.stringify({
          event: CLIENT_EVENT_SESSIONS,
          rows: changed,
          ...(gone.length > 0 ? { gone } : {}),
        }));
      }
      was.sessions = now;
      if (was.model !== model) {
        socket.send(JSON.stringify({ event: CLIENT_EVENT_PROVIDER }));
        was.model = model;
      }
      // AN OLD PAGE NEVER HEARS THIS ONE AND DOES NOT NEED TO: `apps` is what the poll asked for before the
      // nudges existed, every page still takes that snapshot as it loads, and a frame a page does not know is
      // a frame it ignores (`client/conversation.js` `onFrame`).
      if (apps !== undefined && was.apps !== apps) {
        socket.send(JSON.stringify({ event: CLIENT_EVENT_APPS }));
        was.apps = apps;
      }
    }
  };

  /**
   * THE FRAME THIS LOOP SENDS, BUILT AGAIN ONLY WHEN THE KEY SAYS IT WOULD COME OUT DIFFERENT
   * (2026-10-24, card `a1e2`).
   *
   * `pushFrame` projects the WHOLE conversation — `projectRich` over every message of it — and this loop
   * used to do that four times a second for every open socket and only then compare the result with the last
   * frame sent. The comparison was right; the work in front of it was not. A page with 294 items cost a full
   * projection of 294 items, four times a second, for as long as it was open, whether the agent was working
   * or idle. It is the one cost in this area that depends on neither the frame's size nor the transport: the
   * relay never sees it, and no encoding would have touched it.
   *
   * SO THE PROJECTION IS CONDITIONAL AND THE SEND IS NOT. `registry.frameKey` is a handful of field reads, and
   * a tick whose key has not moved sends the frame already in hand. THE FIRST PAINT NEEDS NO SPECIAL CASE and
   * gets none: a socket that has just connected has nothing in `sent`, so it is never "nothing changed" — it
   * takes the held frame on the very next tick, which is the same 250 ms it waited before. And the cheap case
   * stays cheap: a session that projects to one greeting is not cached at all (`frameKey` says so by
   * answering ""), so nothing here can hold a greeting that has gone stale.
   */
  const push = () => {
    for (const [ws, id] of sockets) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      // ONE SESSION'S FAILURE STAYS ITS OWN. This runs on a bare timer, and a throw out of a timer
      // callback is an uncaught error, which ENDS THE PROCESS — every session's agents with it. Measured
      // before this guard: a closed session whose conversation had a torn last line (a writer killed
      // mid-append) made `registry.items` throw here, and loomd exited within 250ms of the file changing.
      // So the frame for one socket is built inside a try, the failure is SAID on stderr — once per socket
      // per distinct error, not four times a second — and the loop goes on to the next socket.
      let entry: Held;
      try {
        entry = frameFor(id);
      } catch (e) {
        const why = `[loomd] cannot draw session ${id}: ${
          e instanceof Error ? e.message : String(e)
        }`;
        if (sent.get(ws) !== why) console.error(why);
        sent.set(ws, why);
        continue;
      }
      owe(ws, id, entry);
    }
    // A SESSION THAT IS GONE TAKES ITS LAST FRAME WITH IT: an id deleted while a tab watched it would
    // otherwise keep a 155 KB string alive for the life of the process, exactly as `sent` would.
    if (held.size > registry.sessions.size) {
      for (const id of held.keys()) if (!registry.sessions.has(id)) held.delete(id);
    }
  };
  /**
   * THE SEND ONE SOCKET IS OWED, which is the only part of a tick that is per socket: the frame is per
   * SESSION, so two tabs on one conversation share one of them.
   *
   * A PEER THAT ANNOUNCED IT CAN INFLATE A FRAME (`watch`, below) GETS THE BYTES — and a frame whose bytes
   * are not made yet is NOT sent as JSON instead: `startCompress` hands it over the moment they exist, which
   * is a few milliseconds rather than a tick, so the page never sees one state twice.
   */
  const owe = (ws: WebSocket, id: string, entry: Held) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (sent.get(ws) === entry.frame) return;
    if (!inflate.has(ws)) {
      sent.set(ws, entry.frame);
      ws.send(entry.frame);
      return;
    }
    if (entry.gz === undefined) {
      startCompress(id, entry);
      return;
    }
    sent.set(ws, entry.frame);
    ws.send(entry.gz);
  };
  /**
   * THE FRAME'S BYTES, MADE ONCE PER FRAME AND ONLY WHEN A PEER THAT WANTS THEM IS WATCHING.
   *
   * Never for a peer that did not ask: an old edge page must keep receiving JSON (`inflate` above). The
   * measurement this is for: on a real 294-item conversation a state frame of 112,223 bytes became 39,829 — 35.5%
   * kept, taken 2026-10-24 against 10ba320 — and because a streamed reply is up to forty frames in ten seconds,
   * that is ~4.5 MB per turn becoming ~1.6 MB, on a phone's mobile data.
   *
   * IT SAVES NO REQUEST AND MUST NOT BE DESCRIBED AS IF IT DID: a state frame is one wire frame already (the
   * cap is `MAX_PAYLOAD_BYTES` in `relay/protocol.ts`), and the 64 KiB `CHUNK_BYTES` beside it is an HTTP body
   * being chunked, which is a different thing.
   */
  const startCompress = (id: string, entry: Held) => {
    if (entry.gz !== undefined || entry.compressing) return;
    entry.compressing = true;
    gzipText(entry.frame).then(
      (bytes) => {
        entry.compressing = false;
        entry.gz = bytes;
        // A FRAME THAT CHANGED WHILE ITS BYTES WERE BEING MADE KEEPS ITS OWN ENTRY: this one is nobody's now,
        // and sending it would put the page a frame behind what the next tick is about to hand it.
        if (held.get(id) !== entry) return;
        for (const [ws, wid] of sockets) if (wid === id) owe(ws, id, entry);
      },
      (e) => {
        entry.compressing = false;
        // SAID ONCE, AND THE FRAME GOES OUT AS TEXT RATHER THAN NOT AT ALL: a peer that can inflate can also
        // read JSON, because what it announced is a capability and not a format.
        console.error(
          `[loomd] cannot compress session ${id}: ${e instanceof Error ? e.message : String(e)}`,
        );
        for (const [ws, wid] of sockets) {
          if (wid !== id) continue;
          // AND IT IS NO LONGER A COMPRESSED PEER, which is what keeps its frames IN ORDER: a compressed frame
          // is decoded asynchronously on the page (`client/conversation.js`, one at a time) while JSON is read
          // where it lands, so a page receiving both could draw an older state after a newer one. Dropping the
          // capability makes the rest of this socket's life one kind of frame, and the announcement comes back
          // with the next reconnect.
          inflate.delete(ws);
          if (sent.get(ws) === entry.frame) continue;
          sent.set(ws, entry.frame);
          ws.send(entry.frame);
        }
      },
    );
  };
  /**
   * The frame for one session: the held one while its key has not moved, a fresh build when it has.
   *
   * THE KEY IS MADE OF THE WHOLE FRAME AND ITS ORDER IS THE SAFETY. Everything but `items` is read first (`tail`
   * below - a handful of field reads), then the transcript's identity, and only then the projection, so a frame
   * is never filed under a key that already describes a NEWER state: a change landing in the gap makes the frame
   * newer than its key, the next tick rebuilds it, and nobody sees anything wrong. Read the other way round -
   * project, then key - a change in that gap would be filed under a key that describes it, and the page would
   * sit on a frame it will never be given again.
   *
   * AND BOTH HALVES ARE IN THE KEY, which is not a detail: the first version of this keyed the projection alone,
   * and a measurement caught it inside a minute. A message sent mid-turn queues, and the queued bubble, the
   * status word and `busy` all change while the transcript does not - so that frame was dropped, and the page
   * went straight from "nothing is happening" to the answer with the words it had just typed never drawn.
   */
  const frameFor = (id: string): Held => {
    const tail = frameTail(id);
    const content = registry.frameKey(id);
    const key = content === "" ? "" : content + "|" + JSON.stringify(tail);
    const at = held.get(id);
    if (key !== "" && at !== undefined && at.key === key) return at;
    const entry: Held = { key, frame: pushFrame(id, tail) };
    held.set(id, entry);
    return entry;
  };
  /** The state frame for one session, as the socket watching it will receive it. */
  const pushFrame = (id: string, tail: Record<string, unknown>): string =>
    JSON.stringify({ type: "state", items: registry.items(id), ...tail });
  /**
   * EVERY FIELD OF THAT FRAME THAT IS NOT `items`, and it is a function of its own for one reason worth the
   * split: together with the transcript's own key it makes the key a frame is held under (`frameFor` above), so
   * a field added here is a field the cache watches and no state can change without the frame being rebuilt. One
   * construction site, two readers.
   */
  const frameTail = (id: string): Record<string, unknown> => {
    const session = registry.sessions.get(id)?.agent;
    const stalled = registry.stalled(id);
    // THE MODEL THE WHOLE SESSION IS ON, one line for the agent card rather than one per agent: the choice is
    // resolved per SESSION (serve.ts sessionOptionsFor), and a child agent may name a provider of its own, so
    // this is the session model rather than a claim about every agent below. Absent when there is no session,
    // which is this frame house rule for every field it may not have.
    const model = registry.modelLabel(id);
    // `context` and `contextLimit` mirror what the CLI status row shows (`cli/status.ts`): the tokens the
    // LAST provider call paid for, against the window compaction fires inside. Read off the root's usage
    // rather than tracked here, so the two renderers cannot disagree about the same number.
    return {
      queued: registry.queued(id),
      // Queued words of yours the agent will never read, its session having ended: the page puts them
      // back in the draft and acknowledges. Absent when there are none.
      ...(registry.unsent(id) ? { unsent: registry.unsent(id) } : {}),
      // WHAT THE ROOT IS DOING, in the one status vocabulary: `root.status`, derived by the worker itself
      // (`loom/worker/worker.ts`) — the SAME read the page's agent card draws its root line from, the panel
      // row draws (`registry.ts`), and the CLI prints in its status row and its worker tree (`cli/status.ts`,
      // `cli/commands.ts`). Until 2026-10-05 the page composed a word of its own out of `busy` below, and the
      // two renderers could say "thinking…" and `running` about one root in one instant: `busy` is a LOSSY
      // PROJECTION of this word (`running` or `thinking`, `session.ts`), and a projection turned back into a
      // word is where the second, coarser vocabulary came from. Absent without a root — a session before its
      // first turn — and the page then says nothing about the agent.
      ...(session?.rollout.root ? { status: session.rollout.root.status } : {}),
      // A TURN IN FLIGHT, as a boolean, kept for the one consumer that wants a boolean: the page's Interrupt
      // item enables on it (`setTurnBusy`). It is no longer read as a WORD anywhere — that is `status`.
      busy: session?.busy ?? false,
      context: session?.rollout.root?.usage?.lastInput ?? 0,
      contextLimit: session?.contextLimit ?? 0,
      // The one image budget (`--max-inline-imgs`), so the composer refuses the paste past it AT the paste
      // rather than at the send. The send checks it again (`pastedInput`): the page is a convenience.
      // The session's CONFIGURED cap (`Session.imageCap`), root or no root; absent without a session.
      maxImages: session?.imageCap,
      // The agent count and its cache card, aggregated HERE so the page never derives it from the
      // transcript (`agent_stats.ts`). Absent without a session: there is no run to count.
      ...(session ? { agents: agentStats(session.rollout) } : {}),
      ...(model ? { model } : {}),
      // PARKED BECAUSE THE LAST TURN FAILED, with the reason and when it happened (`registry.stalled`).
      // Absent whenever the agent is not in that state, so the page draws the field and never a predicate
      // of its own — and `busy` above stays the answer to "is a turn in flight", which is a different
      // question. This is the half of the 2026-09-25 report that a notice in the log does not fix: the
      // status row said nothing and the card said `idle` while every turn was being refused.
      ...(stalled ? { stalled } : {}),
      // HOW MANY APP-SOCKET HANDSHAKES THIS PROCESS HAS TURNED AWAY, as a NUMBER (`admissions.ts`), with one
      // line of log per refusal saying which door and why. PROCESS-WIDE and not per session: the tally is one
      // ledger for this loomd, so a reader learns what this process refused rather than what it refused here.
      // Absent while nothing has been refused. Nothing about it can carry a credential or a query string: it
      // is a count of refusals, and that is the whole message - which is what makes it safe to cross at all.
      // NOTHING DRAWS IT (Xiaohu, 2026-10-10: "4 refused" is not worth a place on the status bar, only on the
      // log, which has one line per refusal) - the field stays the number for whoever asks this process.
      ...(refusalCount() ? { refusals: refusalCount() } : {}),
    };
  };
  // STOPPED WITH THE SERVER. It was never cleared, so a server that had shut down kept a timer projecting
  // for sockets that could no longer exist — and kept the PROCESS alive: measured, a script that served and
  // then awaited `shutdown()` never exited on its own.
  const pushTimer = setInterval(() => {
    push();
    pushClients();
  }, 250);

  /**
   * WHETHER THIS ID IS A SESSION AT ALL — the only thing an app route needs from the filesystem side,
   * and it needs it to say "no such session" rather than "no such app".
   *
   * AN APP IS A REGISTRATION (`registry.registered`, `tracking:apps-register-themselves`), held in
   * memory and gone when its MCP server stops — not a directory under `.loom/apps` that a route could
   * list for the tab strip or read an asset out of. So the routes below read no directory at all, and an
   * app's own files are nobody's business but the app's.
   */
  const hasSession = (id: string) => registry.sessions.has(id);

  /**
   * THE ONE NAME AN APP'S DATA HAS, under the app's own directory: `/a/<id>/app/<name>/__event`.
   *
   * IT IS NOT A FILE and cannot be one: `registered.ts` refuses the name at registration, so a lookup of
   * this path can never be a static answer and a static answer can never be this path.
   */
  const APP_CALL_PATH = "__event";

  /**
   * The socket for one app. Model-authored `app.js` opens it; the CHANNEL SERVER the owning agent mounts
   * opens another with `?player`. loomd RELAYS between them and knows no app's rules.
   *
   * **It refereed one app until 2026-09-22, and that is why this comment says so out loud.** A board lived
   * in `loomd/game.ts`: a `move` frame was applied, persisted to `state.json` and broadcast by this
   * process. One app's rules in the daemon meant every other app was a second-class citizen — `move` was a
   * reserved event name for all of them — and the rules could not be read, tested or copied by the agent
   * that owned the app. The board now lives where every other app's rules live, as a library example
   * (`loom/library/building-a-loom-app/example-ttt/`), and what is left here is what is GENERIC: the files,
   * the tab strip, the player credential, and this relay.
   *
   * ONE USER, ONE BROWSER: every socket on an app is broadcast to, which is right for one person with a
   * second tab open and does not claim to serve two players sharing a URL.
   */
  function appSocket(
    req: Request,
    id: string,
    name: string,
    via: "player-token" | "page-token",
  ): Response {
    if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
    // Keyed by SESSION and name: two directories may each hold an app called `chess`, and one peer set for
    // both would relay one person's frames into the other's page.
    const key = `${id}/${name}`;
    const { socket, response } = Deno.upgradeWebSocket(req);
    // **THE UPGRADE IS THE ADMISSION, SO IT IS RECORDED HERE** - this is the one place an APP socket is
    // actually created, which is what makes `which admission let it in` answerable from the server's side
    // alone: no entry, no socket. The credential was compared by the caller; what this adds is the FACT of
    // the upgrade, with the door it came through (`via`), the app it speaks for, and the kind of credential
    // it presented. A session that no longer exists answers 404 above and never reaches this line, so
    // nothing here can describe an admission that did not happen.
    noteAdmit({
      admission: via,
      path: new URL(req.url).pathname,
      app: name,
      given: via === "player-token" ? "player" : "cred",
      why: "match",
    });
    const peers = appPeers.get(key) ?? new Set<WebSocket>();
    appPeers.set(key, peers);
    socket.onopen = () => {
      peers.add(socket);
      // `?player` marks the agent's channel, so "the last viewer left" can mean BROWSERS. Default is
      // browser: a page cannot be expected to announce itself, and getting this backwards would keep
      // every app alive forever rather than ending one early.
      //
      // PRESENCE of the marker is what classifies the socket; its VALUE was verified before the upgrade,
      // by the branch above the auth guard. So this line cannot let an unauthenticated socket in: a
      // `?player` that did not match the registration's credential never reached `Deno.upgradeWebSocket` —
      // and neither did a browser whose `?cred` was wrong or absent, so a `?cred` socket is a browser
      // here too and the two never blur into each other.
      if (!new URL(req.url).searchParams.has("player")) browsers.add(socket);
      // NOTHING IS SENT ON OPEN, because this process holds no app state to send. It greeted every socket
      // with a board until the referee moved out; a page now announces itself with its own event (`hello`
      // in both shipped examples) and the app's own rules answer it in about a millisecond. A daemon that
      // volunteered a frame here would be inventing state for an app it knows nothing about.
    };
    socket.onclose = () => {
      peers.delete(socket);
      // THE LAST VIEWER LEFT, so nobody is looking at this app any more. Closing the remaining sockets is
      // how the owning app learns, and a clean 1000 is the whole of that signal: the channel redials
      // straight back in, so the human who comes back finds the app they left. NOTHING ELSE TRAVELS WITH
      // IT — no notification to the agent (no shipped app ever asked for one) and no CALL into the app:
      // there is no callback here, because a page's state gates nothing (`channel.ts`, `ChannelInit`).
      // loomd cannot kill an agent and should not; the only honest signal it has is the channel ending,
      // with whatever the panel said about why.
      //
      // "Last" means no BROWSER is left. The player's own channel does not count, or two participants
      // would keep each other alive forever.
      if (![...peers].some((p) => p.readyState === WebSocket.OPEN && browsers.has(p))) {
        // WITH A REASON, IF THE PANEL LEFT ONE. The close code says "cleanly"; the reason is the only place
        // a CAUSE can travel, and the app can then say something true about the departure instead of
        // guessing. `leavingReason` falls back to what loomd observed.
        const why = leavingReason(key);
        for (const p of peers) {
          if (p.readyState === WebSocket.OPEN) p.close(1000, why);
        }
        peers.clear();
      }
    };
    socket.onmessage = (ev) => {
      let msg: { event?: string };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        socket.send(JSON.stringify({ action: "reject", reason: "not JSON" }));
        return;
      }
      // **loomd is the POSTMAN, and since the referee moved out it is nothing else.** An app's event names
      // and its answers are known to one thing only: the channel server the owning agent mounted as
      // `?player` (`loom/library/building-a-loom-app/app_mcp.ts`). So the relay is symmetric and this
      // process reads no field but `event`, and that only to name it in a refusal:
      //
      //     from the PLAYER  -> every browser, verbatim: this is `tools.<app>.send(...)` arriving
      //     from a BROWSER   -> the player, verbatim: only the app's own rules can answer an app's event
      //
      // Measured before any of this relayed (`tests/app_e2e_test.ts`, the whole reason that file is end to
      // end): the page sent `{event:"hello"}` and got `{action:"reject", reason:"unknown event hello"}`
      // back, and a `send` from the agent was rejected to the agent. Both halves were shipped and tested,
      // and neither could reach the other through here.
      //
      // NO EVENT NAME IS RESERVED ANY MORE. `move` used to be the referee's and never reached the player,
      // which made one app's vocabulary a restriction on every app's; a board is now an ordinary app whose
      // rules live beside its page (`example-ttt/rules.ts`).
      const fromBrowser = browsers.has(socket);
      const audience = [...peers].filter((p) =>
        p !== socket && p.readyState === WebSocket.OPEN && browsers.has(p) !== fromBrowser
      );
      if (audience.length === 0 && fromBrowser) {
        // No player, so there is nobody who could EVER answer this: the page is told at once rather than
        // left waiting on a channel that is not there. A player with no browsers is the other way round —
        // nothing to deliver and nobody to tell, so it is dropped in silence.
        socket.send(JSON.stringify({
          action: "reject",
          reason: `no player is connected to app "${name}"`,
          event: msg.event ?? null,
        }));
        return;
      }
      const frame = String(ev.data);
      // **A FRAME FROM THE APP IS AN ANSWER OR IT IS A PUSH, and which one decides where it goes.**
      //
      // AN ANSWER has a `reply` this process minted for a POST that is waiting (`app_channel.ts` `appCall`):
      // it is delivered to that request and to nothing else, because the page that asked is the only page
      // entitled to it. `appAnswered` is the whole test, and it is the only place a `reply` is stripped.
      //
      // A PUSH is `tools.<app>.send(...)` or a rule asking the agent: nothing is waiting, and an app is
      // fetch-first, so there is no page socket to hand it to. What the page gets instead is ONE WORD —
      // "this app changed" — and the frame re-reads (`CLIENT_EVENT_APP`). The relay to browser sockets stays
      // for anything that still opens one; both halves can be true at once and neither breaks the other.
      if (!fromBrowser) {
        let asked: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(frame);
          asked = typeof parsed === "object" && parsed !== null ? parsed : null;
        } catch {
          asked = null;
        }
        if (asked !== null && appAnswered(`${id}/${name}`, asked)) return;
        for (const [sock, on] of sockets) {
          if (on !== id || sock.readyState !== WebSocket.OPEN) continue;
          sock.send(JSON.stringify({ event: CLIENT_EVENT_APP, app: name }));
        }
      }
      for (const p of audience) p.send(frame);
    };
    return response;
  }

  const server = Deno.serve({ hostname, port }, async (req, info) => {
    const url = new URL(req.url);
    const path = url.pathname;
    // A PATH THAT DOES NOT DECODE is refused here, once, rather than thrown out of whichever route's
    // `decodeURIComponent` met it first: measured, `/a/%E0/stop`, `/delete`, `/apps`, `/ws` and `/upload`
    // were each a 500 with a URIError stack on loomd's stderr. Checking the WHOLE path covers every segment,
    // because an escape cannot span a `/`.
    try {
      decodeURIComponent(path);
    } catch {
      return new Response("malformed percent-escape in the path", { status: 400 });
    }

    // **THE PEER, READ ONCE PER REQUEST.** ONE route turns on it now: `/apis/instance`, which answers loopback
    // only, because the question it answers (which scope holds this port) is one only a local process asks.
    // `info.remoteAddr` is the SOCKET's answer, so no header can forge it - and on a transport with no
    // address there is nothing to judge, so the empty string fails every loopback test, which is the
    // direction to fail in.
    //
    // **IT NO LONGER GATES A CREDENTIAL** (2026-10-05, `bugs/open/agent-can-read-the-provider-key-file.md`):
    // the connect page's pairing panel and `POST /pair` both used to hand a live code to a request this
    // function called local. Nothing is handed to any request now, and the RULE ITSELF is deleted (2026-10-05,
    // Xiaohu's call: it had no caller left), so nothing in this file reads a proxy header any more.
    const peer = info.remoteAddr.transport === "tcp" ? info.remoteAddr.hostname : "";

    // **THE DOOR'S NAME CHECK, READ ONCE HERE** and refused in the guard below. It is a pure function of two
    // headers - no HMAC - so computing it once for the whole request costs nothing, and a second call further
    // down would be a second answer waiting to disagree with the first.
    //
    // **ONE CONSUMER NOW** (2026-10-05). It was read here a second time for the two routes ABOVE the guard
    // that HANDED SOMETHING OUT (`POST /pair`, and the connect page's panel), because a request whose `Host`
    // nobody declared is the DNS-rebinding shape (`tracking:loomd-checks-no-origin-or-host`, gap 3) and from
    // inside it looks EXACTLY like a local one: a rebinding page is on loopback and a browser adds no proxy
    // header of its own. Those two routes are gone, and the duplication went with them.
    const misnamed = originAndHostRefusal(req, opts.publicHosts ?? []);

    // **THE CONNECT PAGE IS THE ONE ROUTE ABOVE THE GUARD**, because it is the way in: a person who has a
    // code needs somewhere to use it, and guarding the form would mean guarding the door with
    // itself. It reads one from a body and does nothing else - no listing, no session, nothing worth reaching
    // unauthenticated for its own sake - and it never echoes back what was typed. See `pairingRoute`.
    // **IT USED TO BE TWO ROUTES, and the second one is gone** (2026-10-05): `POST /pair` minted a code as
    // JSON for any caller this machine considered local. A code is shown on loomd's own terminal now
    // (`serve.ts`), which is the one sink a remote caller cannot read - and the page below may CAUSE that
    // showing without ever minting a different code.
    // **IT IS THE ONLY NAME THE DOOR HAS** (`PAIRING_PREFIX`). A second name would be a second route the
    // guard has to exempt, which is exactly what the one-prefix rule exists to make impossible.

    // **THE DOOR'S THREE EXCHANGES, UNDER THE SAME PREFIX** (`loom-hq/docs/remote-access.md` 7.4d). Above the guard
    // for the reason the page is: they ARE how a caller becomes authenticated. Nothing here lists anything,
    // nothing here reads the workspace, and the only credential that crosses them is a code (one use, minted
    // on loomd's own terminal) or a signature over a nonce issued here a minute ago.
    //
    // AN UNKNOWN NAME UNDER THE PREFIX IS A 404 AND NOT A FALL-THROUGH: everything under the door is handled
    // here, so a request that reaches the guard is a request that was not under the door - which is what makes
    // the one-prefix rule checkable by reading one `if`.
    if (path.startsWith(PAIRING_PREFIX + "/")) {
      if (req.method !== "POST") return methodNotAllowed("POST");
      const world: PairingWorld = {
        redeem: (given: string) => pairCodes.redeem(given),
        devices,
        sessions,
        nonces,
        cookie,
        now: Date.now(),
        ip: peer,
      };
      switch (path.slice(PAIRING_PREFIX.length)) {
        case "/enroll":
          return await enrollRoute(req, world);
        case "/challenge":
          return await challengeRoute(req, world);
        case "/session":
          return await sessionRoute(req, world);
        default:
          return new Response("no such pairing route\n", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8" },
          });
      }
    }
    if (path === PAIRING_PREFIX) {
      // **A GET, AND ONLY A GET** (2026-10-05): the page drives the three exchanges, so there is no form to
      // submit and nothing to read from a body. A POST here is a method that does not exist rather than a
      // failed attempt - which is the difference between "try again" and "there is nothing to try".
      if (req.method !== "GET") return methodNotAllowed("GET");
      // **WHO ASKED, SAID ON THE SERVER** (Xiaohu, 2026-10-06): a request that reaches this route is worth
      // being able to account for afterwards, so every one of them leaves a line - the `Referer`, and the
      // device the request carried. `deviceOf` is the read-only lookup the guard is built on, so "which
      // device is this" has one answer in this process rather than two (`auth.ts`).
      const held = await deviceOf(req, cookie, { sessions, devices, now: Date.now() });
      // **THE TWO FACTS A SHOWING TURNS ON, read once here** (2026-10-21, card t20261021-003315-7b45):
      // whether this request was SENT to the door (it carries a `next`, which only the guard's `toPairing`
      // and the panel's `leaveForDoor` write) and whether THIS MACHINE is paired - the identical predicate
      // `serve.ts` answers the boot line `paired` with. `pairShowsCode` is the rule; see `pair_code.ts` for
      // why a stranger after a restart is not a person asking for a code.
      // AND THE ONE FACT THE RULE TURNS ON IS THIS BROWSER (2026-10-21, second reading of card
      // t20261021-003315-7b45). It used to be `!sentBack || !machinePaired`, which read as two ways to
      // earn a code and was one way to lose it: a browser sent here from a guard - the ordinary case
      // after clearing site data - on a machine that still held ANY live device for ANY other browser
      // got no code at all, and the person was told the machine was paired while their own browser
      // could not connect. A `next` does not make a request less of a person's; it is what a person's
      // request looks like after the guard. What decides is whether THIS browser can sign in, which is
      // exactly `held` - `deviceOf` returns only a LIVE device, so `undefined` means this browser has
      // none. The code stays safe without the old clause: `pair_code.ts` mints one for the LOCAL peer
      // only, so a stranger on the network cannot read it.
      const show = held === undefined;
      // AND THE LINE SAYS SO WHEN NOTHING IS SHOWN, because a page with no code behind it is exactly the
      // state that took an investigation: the caller is named, and so is the reason there are no digits.
      console.error(
        `[loomd] GET ${PAIRING_PREFIX}: ${whoAsked(req, held)}` +
          (held === undefined && !show ? " — no code: sent here, and this machine is paired" : ""),
      );
      // **A BROWSER THAT IS ALREADY PAIRED IS SENT IN, NOT SHOWN A CODE BOX** (Xiaohu, 2026-10-06). A live
      // device means this browser came through this door already - a stale tab, a bookmark, somebody typing
      // the address - so a box asking for six digits is pointless and the code printed behind it is worse
      // than pointless: a five-minute way in that nobody asked for. It goes where it was going, and nothing
      // is printed. `safeNext` reduces a `next` that is not a local path to `/`, and the query is dropped
      // with it, because a redirect is the wrong place to carry one.
      if (held !== undefined) {
        return new Response(null, {
          status: 303,
          headers: { location: safeNext(url.searchParams.get("next")) },
        });
      }
      // **THE PAGE IS A REASON TO SHOW THE CODE AND NEVER A REASON TO MAKE ONE** (Xiaohu, 2026-10-05): the
      // phone opens this page while somebody is standing at the machine, and what that person needs is the six
      // digits on the terminal - which may have scrolled past. So a request SHOWS the code that is LIVE, or a
      // first one when there is nothing to show, and a repeat shows the same one. `mint()` REPLACES, so a
      // request that minted would let anything able to reach this path rotate the code forever, and the digits
      // on the terminal would never survive long enough to be typed: that is the denial of service this rule
      // exists to prevent, and it needs no credential at all. It is also why this is the branch a STRANGER
      // gets: no cookie, or a cookie naming a device that is revoked or gone, is a caller with nothing - the
      // person this line exists for.
      //
      // NOTHING ABOUT THE RESPONSE DEPENDS ON IT. The page is the same bytes whether or not a code was shown,
      // the code goes to a terminal rather than into the body, and a caller who is not at this machine gets
      // nothing back it can read. The terminal check is `main`'s - this file is HANDED the call rather than
      // reading stdout itself (`serve.ts` passes `showPairCode`), so there is one decision and one printer.
      //
      // **AND THE PAGE IS SERVED EITHER WAY; ONLY THE SHOWING IS DECIDED** (2026-10-21, card
      // t20261021-003315-7b45). This branch is reached by two callers that look identical from inside a
      // single request and are not: a PERSON at the door, and a browser that was paired until this process
      // restarted - a stranger only because the session table is memory (`sessions.ts`) and the device key
      // never travels on a plain GET. `show` is `pairShowsCode`'s answer on the two facts read above, and
      // for the second caller it is false: the page's own script signs the device back in and continues to
      // `next`, so the six digits would be a five-minute way in that nobody is there to type.
      const page = await pairingRoute(req);
      if (show) opts.showPairCode?.();
      return page;
    }
    // **WHO HOLDS THIS PORT** — one field, for exactly one caller: another loomd that has just failed to
    // bind this port and wants to say WHICH scope is holding it. "Port in use" without that names no way
    // forward, and the alternative — a file of live instances under `~` — is a second account of the truth
    // that a kill -9 leaves lying, in the machine-global place this change is moving away from.
    //
    // ABOVE THE GUARD because the caller cannot have a session: it is a process starting up, not a browser.
    // **LOOPBACK PEERS ONLY**, so `--host 0.0.0.0` does not answer the network with a directory path. It is
    // not a secret the way the token is — `ps` and `lsof` tell a local process the same thing — but a path
    // names this machine's layout, and the port-conflict caller is always local. A page in a browser cannot
    // read it either: we send no CORS header, so a cross-origin fetch gets an opaque response.
    //
    // 404 rather than 401 for a non-loopback peer: for them the route does not exist, and a 401 would be an
    // invitation to present something.
    // **WHAT THIS LOOMD CAN DO** — the one route that must answer ACROSS THE NETWORK.
    //
    // THE CONTRAST WITH `/apis/instance` BELOW IS THE WHOLE ARGUMENT FOR HAVING BOTH: that one answers LOOPBACK
    // ONLY and 404s for anyone else, because a directory path is this machine's business; this one is the
    // opposite, because the caller that needs it holds NO COOKIE and may never hold one — a loomd too old to
    // bind must still be readable.
    //
    // **NO CLIENT IN THIS TREE READS IT TODAY** (measured 2026-10-17: `tests/loomd_version_test.ts` is its
    // only caller). The reader it was written for is a client served from the EDGE rather than by this
    // machine, and the one that used to do it went with the old path; the route is not dead for that —
    // `loomd/version.ts` is the contract the next edge-served client tests itself against.
    // `loomd/version.ts` carries the rest: why names and not version numbers, and what each name promises.
    if (path === "/apis/version" && req.method === "GET") {
      return Response.json({ protocol: PROTOCOL, capabilities: [...CAPABILITIES] });
    }

    // **`GET /slots` WAS HERE, AND IT IS GONE (2026-10-17).** It existed for ONE caller: the page the
    // EDGE served, whose document was built at the relay with two holes in it (this machine's directory and
    // its account line), which the carried page then asked for over the tunnel (`client/remote.js`
    // `fillPageSlots`) and substituted verbatim into itself. That page, the artifact it came from and the
    // service worker its request rode are one retirement, so the route has no consumer left: a phone that
    // wanted this machine's account line reached it through a document, and the client that replaced it holds
    // a socket instead (`relay/peer/client.ts`). WHAT STAYS is the argument the route was fixed for:
    // `servedPage` still hands `pageSlots` the same two values for the document a browser HERE gets, with
    // `onRelay` saying whether the reader is a phone (`account_line.ts`, and the page route below).

    if (path === "/apis/instance" && req.method === "GET") {
      // LOOPBACK GETS ALL OF IT, AND EVERYONE ELSE GETS THE ONE FIELD THAT IS NOT THIS MACHINE'S OWN
      // BUSINESS. `scope` IS the directory this loomd was started in, and the argument one route above
      // says why that stays here: a directory path is this machine's business. The HOSTNAME is not - it
      // is the answer to "which loomd am I looking at", which is exactly what the reader of a client's
      // document on the other side of the relay needs, and that reader has no cookie and never will.
      //
      // SO THIS ROUTE KEEPS ITS PROPERTY (it says which loomd this is) AND ITS BOUNDARY (a directory is
      // for this machine). `build` and `run.ts` both read it, and a stranger still learns nothing.
      const here = isLoopback(peer);
      return Response.json({
        loomd: true,
        version: VERSION,
        hostname: Deno.hostname(),
        ...(here ? { scope } : {}),
      });
    }

    // **THE PALETTE, PUBLISHED** — the one line an app needs to look like loomd instead of guessing:
    // a link element in its head pointing at /theme.css. Same origin as the app's own assets, so it
    // resolves both inside the panel's iframe and in a standalone tab opened from the URL workers.viewer.show() returns.
    //
    // ABOVE THE COOKIE GUARD on purpose. A colour is not a secret (the connect page below is built from the
    // same string and is served to anyone who asks), it must arrive before first paint rather than after a
    // session is established, and a stylesheet that 401s would leave an app page looking broken in exactly
    // the state where a person is least able to tell why. shared/theme.ts has the rest of the argument.
    if (path === "/theme.css" && req.method === "GET") {
      return compressResponse(req, themeResponse());
    }

    // **NO ICON, AND NO 401 EITHER.** Every page loomd serves now DECLARES its icon in the head, so a browser
    // with an icon to follow does not come here at all -- measured over CDP 2026-10-10: with `<link
    // rel="icon">` in the document, a session page's whole request list has no icon in it, not even
    // /favicon.ico. What this route is for is the OTHER browser: one with no link to follow (anything that
    // asked before the page was read), one that ignores an SVG data: icon, or a person who typed the URL. It
    // used to be answered by a 401 before login and the 404 below after -- one meaningless line in every
    // console, on a page that is otherwise working (reported 2026-10-01). So the answer is the quiet one, and
    // the browser stops asking for a day. The ICON ITSELF is `brand_icon.ts`'s (a `data:` URI, four heads).
    //
    // ABOVE THE COOKIE GUARD, with `/theme.css` and for the same kind of reason: the connect page is a page,
    // the browser asks for its icon too, and a request that asks nothing and says nothing should not be
    // refused for the want of a session. Nothing is disclosed -- there is no body, and the status is the
    // same for every caller, cookie or none.
    if (path === "/favicon.ico" && req.method === "GET") {
      return new Response(null, {
        status: 204,
        headers: { "cache-control": "private, max-age=86400" },
      });
    }

    // **Before every other route, including the socket upgrade and `/stop`.** A page-only check is the
    // classic hole: the page displays, while the socket can SEND as the agent and `/stop` can end someone's
    // conversation. One check here rather than three at the routes, so a route added later cannot forget it.
    // **AND BEFORE THE APP SOCKET TOO, WHICH IT WAS NOT** (2026-10-16). The two branches that answer an
    // app-channel socket (`?player`, `?cred`) RETURNED ABOVE this line, so an app socket was the ONE route
    // family the check never reached: measured, a handshake at an undeclared `Host` with a self-consistent
    // `Origin` opened HTTP 101 and was admitted by its token, while a path no branch matched got the 403
    // at the same name. The check is MOVED UP rather than repeated at three branches — `one check here` is
    // the whole argument — and the credential comparisons below still decide WHICH socket this is.
    //
    // **THE ROUTES ABOVE IT** are the ones that must answer a caller holding nothing at all: the pairing
    // page and its three exchanges, then `/apis/version`, `/apis/instance`, `/theme.css` and
    // `/favicon.ico`. Each says why in its own comment, and none of them is a socket, a session or a stop.
    //
    // **THE NAME CHECK, BEFORE THE CREDENTIAL, and cheap on purpose**: no HMAC is computed for a request
    // whose `Host` nobody declared (the DNS-rebinding case) or whose `Origin` is another site. An ABSENT
    // Origin passes, which is what keeps curl, a script and loom's own tooling working; a tunnel's hostname
    // is accepted once `--public-host` names it (see `loom-hq/docs/remote-access.md`) — and a PHONE's app socket
    // keeps working for the same reason: the relay forwards the head VERBATIM, so the name the browser
    // dialled is the name READ here, and `serve.ts` declares it out of `relay.url`.
    if (misnamed) return misnamed;

    // **THE PLAYER SOCKET IS THE SECOND ROUTE ABOVE THE GUARD**, because the credential it presents is
    // not a session. An app owner is an AGENT: it has no browser and no cookie jar, and the
    // only thing it could have presented through the guard below is the loomd token — a credential for
    // EVERY session, handed to something whose whole job is one app. So it presents that app's own
    // secret instead: the one loomd MINTED when the app registered and handed back in the response,
    // compared CONSTANT-TIME (`tracking:loom-apps-as-mcp`, `tracking:apps-register-themselves`). It is
    // never a file on disk: a `.player` at 0600 in the app's directory is the secret-on-disk shape this
    // design exists to avoid.
    //
    // **`?player` COMMITS you to that credential**, rather than being a hint that falls back to the
    // cookie. A wrong token that then got a second chance as a logged-in browser would make the refusal
    // below untestable from a browser, and would mean one request carrying two auth stories.
    //
    // ONE answer — the plain 401 the socket path already gives — for every way this fails: no such
    // session, no such app, no registration behind the name, the wrong token. Each of the alternatives
    // answers a question an unauthenticated caller should not get to ask, and "which of my guesses was
    // nearly right" is exactly the question a 404-here-401-there pair answers.
    const appWs = path.match(/^\/a\/([^/]+)\/app\/([^/]+)\/ws$/);
    if (appWs && url.searchParams.has("player")) {
      const sessionId = decodeURIComponent(appWs[1]);
      const name = decodeURIComponent(appWs[2]);
      const given = url.searchParams.get("player") ?? "";
      // ONE COMPARISON, against the credential loomd MINTED for this registration and wrote nowhere. It
      // checked `.player` in the app directory when none matched, until the scan went on 2026-09-24: a
      // directory with a `.player` in it could then speak for the channel of an app it has no process
      // behind, which is the second answer to "what app is this" that deletion removes.
      const how = registry.registered.verdict("player", sessionId, name, given);
      if (how !== "match") {
        // RECORDED BEFORE THE ANSWER, and the order is the point: a test reads the tally AFTER the client
        // has settled, and an entry written after `return` would never be written at all.
        noteRefuse({
          admission: "player-token",
          path,
          app: name,
          given: given ? "player" : "none",
          why: how,
        });
        return unauthorized();
      }
      // ACCEPTED IS RECORDED TOO, one line later, in `appSocket`, where the upgrade actually happens -
      // `samePlayer` still answers the same question as a boolean for the callers that only want one.
      return appSocket(req, sessionId, name, "player-token");
    }

    // **AND THE PAGE'S OWN TOKEN, for the browser at the other end of the same socket** — the third
    // credential on this route, and the one that makes a published app possible.
    //
    // A browser socket used to have no credential of its own: the cookie guard BELOW admitted it, which
    // works only while the page is SAME-ORIGIN (a page sits behind that guard to be loaded at all, so it
    // carries loomd's cookie, and SameSite=Strict is applied to a WebSocket handshake —
    // `tracking:loomd-checks-no-origin-or-host`). A page PUBLISHED on its own origin carries no loomd
    // cookie at all, so the credential has to travel with the page: loomd mints one per registration
    // (`registered.ts`, `page`) and splices it into the `index.html` it serves (`appPageSnippet`).
    //
    // `?cred` COMMITS you to that credential, exactly as `?player` does above and for the same reason: a
    // wrong token that then got a second chance as a logged-in browser would make the refusal below
    // untestable from a browser, and would mean one request carrying two auth stories. A socket carrying
    // BOTH is the player's (the branch above runs first), so a request never mixes them either.
    //
    // And with NEITHER the route is SHUT, here rather than at the guard: a socket with no `?player` and no
    // `?cred` is refused even when it carries a good session cookie, because the session cookie is not a
    // credential for an app's channel — it is a credential for a PERSON's session, and it is exactly what
    // stops working the day the page is served from elsewhere. Nothing is lost by refusing it: the page
    // that opens this socket is one loomd itself served, so it has the token in hand.
    if (appWs && url.searchParams.has("cred")) {
      const sessionId = decodeURIComponent(appWs[1]);
      const name = decodeURIComponent(appWs[2]);
      const given = url.searchParams.get("cred") ?? "";
      // ONE COMPARISON, constant-time, against the token this registration was minted with — keyed by
      // (session, app), so another app's token is simply not this app's. Every way of failing is the same
      // plain 401 as the player path above, for the same reason: each alternative answers a question an
      // unauthenticated caller should not get to ask.
      const how = registry.registered.verdict("page", sessionId, name, given);
      if (how !== "match") {
        // ONE COMPARISON, ONE ANSWER, AND NOW ONE RECORD: which registration it was compared against,
        // which kind of credential was presented, and the way the comparison failed (`loomd/admissions.ts`
        // holds the vocabulary). A token that did not match and a registration that was never looked up
        // are different findings, and the client cannot tell them apart - every refusal is this 401.
        noteRefuse({
          admission: "page-token",
          path,
          app: name,
          given: given ? "cred" : "none",
          why: how,
        });
        return unauthorized();
      }
      return appSocket(req, sessionId, name, "page-token");
    }
    if (appWs) {
      // **NO CREDENTIAL AT ALL, AND THE COOKIE IS NOT ONE.** Refused HERE, above the guard, and the tally
      // records which door that was: a handshake carrying a session cookie is refused by `no-credential`,
      // not by the guard, so a later change that let the guard answer this path would show up as a
      // DIFFERENT admission rather than as the same 401. That is what the test reads.
      noteRefuse({
        admission: "no-credential",
        path,
        app: decodeURIComponent(appWs[2]),
        given: req.headers.has("cookie") ? "cookie" : "none",
        why: "no parameter",
      });
      return unauthorized();
    }

    // THE RELAY CLIENT'S OWN SOCKET, and it is the design's Door 3: the session-LEVEL socket a RELAY CLIENT
    // opens, not an app's (`/a/<id>/app/<name>/ws` belongs to ONE DISPLAY OF ONE APP, and a client that is
    // not looking at that app has no such socket at all) and not a session's (`/a/<id>/ws` is one page's
    // view of one conversation). The shape borrowed from the app channel is the SHAPE OF ADMISSION — a branch
    // of its own, above the guard, comparing a credential that is not this server's cookie — and it is the app
    // channel's nowhere else.
    //
    // ITS OWN ADMISSION, AND IT IS THE ONE THIS SERVER CAN MAKE. The client's LEASE was compared at the
    // RELAY's edge before anything came down this machine's link (`loom-hq/apps/loom-relay/index.ts` `clientSocket`),
    // and the fact that it was is the door's mark, which only that door can write (`auth.ts` `viaRelay`,
    // `relay/door.ts` `TunnelStamp`). THIS SERVER CANNOT COMPARE A LEASE ITSELF and does not pretend to: the
    // key that verifies one is the relay's own deploy secret, not a file here. So the credential that opens
    // this socket is "a lease, compared at the relay" — and a caller that did not come down the link does not
    // have it. That is the end of the list, and it is also the whole content of the refusal.
    //
    // WHAT IT SAYS, AND THE ONE RULE THE WORDS ARE CHOSEN BY (`CLIENT_EVENT_SESSIONS` carries the argument):
    // two events, each one a nudge whose consequence is readable from the snapshot beside it.
    //
    //   {"event":"sessions"}   the list moved — one opened, closed, was renamed, or a row's status changed.
    //                          The snapshot is `GET /apis/sessions`.
    //   {"event":"provider"}   the model configuration changed. The snapshot is `GET /apis/provider`.
    //
    // AND NOTHING ELSE, IN EITHER DIRECTION. Down: no event carries state, for the reason above. Up: this
    // socket takes no message at all — a client's ACTIONS are requests with an answer, carried as streams
    // (`relay/http.ts`), so a frame arriving here is ignored rather than parsed, and the day one is not
    // ignored is the day this socket became a second router.
    if (path === CLIENT_WS) {
      // ADMISSION BEFORE THE UPGRADE, deliberately: a plain GET of a socket's path must not be a way to ask
      // whether the socket is here instead of whether you may open it.
      if (!viaRelay(req, relay.tunnelMark)) {
        return new Response(
          "401 unauthorized\n\nThe client's socket is opened by a client, and a client is admitted by the " +
            "lease the relay compares before a request comes down this machine's link.\n",
          { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("this path is the client's socket", { status: 426 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        clients.add(socket);
        // THE STATE IT IS ABOUT TO READ ITSELF, recorded as already sent: the client takes its own snapshot
        // when its socket opens, so the first thing it hears is a CHANGE and never an echo of the state it
        // just fetched.
        clientSent.set(socket, clientProjection(null));
      };
      socket.onclose = () => {
        clients.delete(socket);
        clientSent.delete(socket);
      };
      socket.onmessage = () => {};
      return response;
    }

    // **THE SECOND DOOR, AND IT IS LOOMD'S OWN** (`auth.ts` `viaRelay`). A request that came down this
    // machine's relay link is a person's phone: the relay's edge admitted it only against an account-signed
    // client lease for this device, and the mark it carries was written by THIS process's own door, after
    // the wire's version of the header - if any - was dropped (`relay/door.ts`). Nothing here re-checks a
    // credential, because the edge already did and this end has no account key to check one with.
    //
    // THE LOCAL DOOR IS UNTOUCHED: a browser on this machine cannot carry the mark, so it meets exactly the
    // guard it always did. `check` still runs first and unconditionally, so a phone that ALSO holds a
    // session is a device being seen, as before.
    const paired = await check(req, cookie, { sessions, devices, now: Date.now(), ip: peer });

    if (!paired && !viaRelay(req, relay.tunnelMark)) {
      // **AN APP SOCKET MUST NEVER BE DECIDED HERE.** The `?player` and `?cred` branches above answer every
      // `/app/.../ws` path, so a handshake that got this far is a fact worth having in the tally: this is
      // the ONE way a socket could be admitted by a PERSON'S session instead of by an app credential, which
      // is what this route stopped doing on 2026-09-24. The words below name that, so a test does not have
      // to guess it out of a handshake that never came back.
      if (appWs) {
        noteRefuse({
          admission: "cookie-guard",
          path,
          app: decodeURIComponent(appWs[2]),
          given: req.headers.has("cookie") ? "cookie" : "none",
          why: "reached the guard",
        });
      }
      // **A browser gets the FORM; everything else keeps the 401.** A person who has not logged in yet is
      // one navigation away from being able to, and a 401 page telling them to go and find a URL is a worse
      // answer than the form itself. `next` carries the path they asked for, so logging in lands them where
      // they were going rather than at the panel.
      //
      // A `fetch`, a JSON client and the WebSocket upgrade are excluded (`wantsHtml`): none of them can use
      // a form, and a 303 they cannot follow reads as a broken server rather than as "log in". The QUERY is
      // dropped from `next` deliberately — it is the one part of a request line that used to carry a token,
      // and a redirect is exactly the wrong place to reintroduce that.
      // **NOTHING IS CARRIED THROUGH THE REDIRECT BUT THE PATH** (`toPairing`). A `?code=` used to be, and only
      // because a QR pointed at `https://<host>/?code=<six digits>`, which the guard meets as an unauthenticated
      // browser request for `/`. There is no QR any more (2026-10-05), so there is no such URL and nothing to
      // carry — and the rule is unconditional again instead of having exactly one exception.
      if (!wantsHtml(req)) return unauthorized();
      // **AND THE REDIRECT NAMES ITSELF IN THE LOG** (2026-10-21, card t20261021-003315-7b45): the door's
      // own line said who asked, but the request that PUT the browser there left nothing - which is why
      // "why did /pairing get a request after a restart" cost an investigation and a wrong guess about the
      // log's own `device (no device)`. ONE line, and it is the redirect as it is sent: the path asked for,
      // the door, and the `next` a paired browser is coming back to.
      //
      // THE FIELDS ARE SANITISED (`oneLine`): the path came off the request line, and a newline in it would
      // forge a line. `next` is read back OUT OF THE LOCATION rather than recomputed, so this line cannot
      // disagree with the address the browser actually follows. Nothing here can carry a code - this file
      // never holds one.
      const jump = toPairing(path);
      const query = (jump.headers.get("location") ?? "").split("?", 2)[1] ?? "";
      const next = new URLSearchParams(query).get("next") ?? "/";
      console.error(`[loomd] 303 ${oneLine(path)} -> ${PAIRING_PREFIX} (next=${oneLine(next)})`);
      return jump;
    }
    // THE ALARMING HALF, and the reason this pair is worth two lines: a `/app/.../ws` handshake ADMITTED
    // here is a socket opened by a PERSON'S session, and the tally says so in the words a failure needs
    // ("the session-cookie guard admitted it, which this route is not supposed to reach") rather than
    // leaving the test to infer it from a handshake that should not have answered at all.
    if (appWs) {
      noteAdmit({
        admission: "cookie-guard",
        path,
        app: decodeURIComponent(appWs[2]),
        given: req.headers.has("cookie") ? "cookie" : "none",
        why: "the session cookie",
      });
    }

    // **`POST /apis/close` — THE DEV-ONLY CLOSE**, and the first route after the guard: everything above it is
    // the way in, and this is the way out.
    //
    // **AND IT IS THE CLIENT'S FOURTH PATH, WHICH IS A DECISION RATHER THAN AN OVERSIGHT** (relay rewrite,
    // Phase 2, 2026-10-17): the route KEEPS the meaning it has here — the machine's loomd goes away — because
    // a path that cannot name a session cannot be about one, and what put it in the client's inventory is the
    // close button the OLD page already has (`client/panel.js`: `POST /apis/close`, no body). The client's own page
    // draws no control for it at all (Phase 1b: the list, the model, and opening a session, and nothing more),
    // and this paragraph exists so the next reader stops re-deriving the route's meaning from a prose summary
    // that calls the same path "closing a session".
    //
    // IT IS A CLOSE AND NOT A RESTART. Nothing inside loomd restarts anything; what brings it back is
    // OUTSIDE it — a shell loop, launchd, systemd (`loom-hq/docs/runner.md` carries the one-liner) — which is what
    // makes this the simple version: no re-exec, no supervisor detection, and no bind-retry against a
    // predecessor that has not released the port.
    //
    // THE EXIT IS THE CTRL-C PATH, not a second shutdown. `opts.close` is the function `main` binds to
    // SIGINT and SIGTERM (`loomd/serve.ts`), so a close flushes every session's traces and cascades the
    // worker tree exactly as an interrupt at the terminal does — a close button that was a SIGKILL with a
    // nicer label would lose the thing the tidy does on the way out.
    //
    // SCHEDULED, NOT AWAITED: that function ends in `Deno.exit(0)`, so awaiting it here would end the
    // process before this response left the socket. It runs on the next task, and the exit comes only
    // after the cascade has settled — hundreds of milliseconds of writing after this body is on its way.
    if (closeable && path === "/apis/close" && req.method === "POST") {
      setTimeout(() => void opts.close?.(), 0);
      return Response.json({ closing: true });
    }

    // **THE MODEL: read, write, point the default, delete, verify** - five paths, all of them about THIS
    // MACHINE rather than about one session, and all of them behind the guard above (saving a model is not
    // something an unauthenticated caller gets to do, and the state names paths and a variable NAME).
    // Everything they enforce lives in `provider_api.ts`: a save ends in a live call, and a delete takes the
    // file's default with it when the default named what went. The sixth - `POST /apis/provider/key` - was deleted
    // on 2026-10-17: it had no caller anywhere in the tree (see `provider_api.ts`'s header).
    //
    // THE LIST IS SPELLED OUT, so A NEW ROUTE THERE IS DEAD UNTIL IT IS NAMED HERE - measured 2026-10-05, when
    // `/apis/provider/delete` answered 404 from this file while `provider_api.ts` was serving it happily.
    //
    // HERE, and not in a page's own route: the panel is ONE caller of them, and a second surface (a CLI, an
    // app) can be another, which is what "page-agnostic so the surface can move later" bought.
    if (
      path === "/apis/provider" || path === "/apis/provider/delete" ||
      path === "/apis/provider/default" || path === "/apis/provider/verify"
    ) {
      const answered = await provider(req, url);
      if (answered) return compressResponse(req, answered);
    }

    // **THE DEVICES: list, revoke one, revoke all** — three paths, and all three about THIS MACHINE. Behind
    // the guard above for the reason the model's are (7.4d: the panel NEEDS a session — it is not part of the
    // door) and for the stronger one: emptying the device table is how a lost phone stops being accepted, and
    // an unauthenticated caller who could do that would be a denial of service with no upside at all.
    //
    // THE LIST IS SPELLED OUT HERE TOO, like the model's, so a route added in that module is dead until it is
    // named — the failure that file's own comment records happening once already.
    if (
      path === "/apis/devices" || path === "/apis/devices/revoke" ||
      path === "/apis/devices/revoke-all"
    ) {
      const answered = await devicePanel(req, url);
      if (answered) return compressResponse(req, answered);
    }
    // **THE TRACES CONSENT: ONE PATH, TWO VERBS, AND THE RECORD IS THIS WORKDIR'S** (card
    // t20261022-t20261023-042640-be0c). `GET /apis/consent` says what the workdir's
    // `.loom/consent.json` holds; `POST /apis/consent` `{upload: true|false}` turns it on or off through
    // `setConsent`, which is the only writer there has ever been. A REVOKE KEEPS THE TIME uploads were
    // turned ON - the record outlives the consent, and `config.ts` argues why beside the writer.
    //
    // WHY THIS PATH AND NOT A SECOND KIND OF DOOR. It is the `/apis` neighbourhood (`/apis/provider`,
    // `/apis/devices`, `/apis/instance`), it is a fact about THIS MACHINE rather than about one session, and
    // it is behind the guard below/above with those three because a caller without a session on this
    // machine must not be able to flip a switch about what leaves it. THE VERB IS THE DIFFERENCE and not a
    // second address: on and off are one field of one record, unlike the devices' three acts on a set.
    //
    // IT IS THE MACHINE'S OWN RECORD AND THE EDGE REACHES IT ANYWAY, which is the whole point of the sheet
    // carrying the section: on the RELAY CLIENT `client/platform.js`'s `send` goes down the tunnel, so the
    // same fetch from a phone arrives HERE - at the loomd that phone is connected to, in the workdir that
    // loomd was started in. Nothing about the route changes on that path; what changes is who is asking.
    if (path === "/apis/consent") {
      const answered = await consentApi(req, opts.scope);
      if (answered) return compressResponse(req, answered);
    }

    // **THE ACCOUNT: this machine binds, and unbinds again** (Xiaohu, 2026-10-12; the words are his, 2026-10-15). TWO FORM POSTS, and
    // both of them END IN A 303, because the browser that pressed a button is NAVIGATING rather than
    // fetching - which is why neither verb needs a line of JavaScript in the panel.
    //
    // BEHIND THE GUARD, with the model's routes and the devices' and for the same reason: whoever presses
    // Bind already holds a session on THIS loomd - a pairing code is how it was obtained
    // (loom-hq/docs/remote-access.md 7.4d) - and a bind offered to a caller with no session would add this machine to
    // an account on a stranger's behalf. Unbind is the same argument backwards, and it is why THAT one is
    // guarded too: the act that makes an account let go of a machine is not one to hand a stranger either.
    if (path === "/apis/account/bind" && req.method === "POST") {
      // ALREADY SIGNED IN IS A 303 AND NOTHING ELSE. Asking for a second code would redeem it into a SECOND
      // device row for one machine, and the list a phone reads would then say this machine is attached twice.
      if (await readAccount({ scope: opts.scope, home: found, origin: accountsAt }) !== null) {
        return seeOther("/");
      }
      // **THE DEVICE IDENTITY IS MINTED HERE IF THIS WORKDIR HAS NONE** (2026-10-19). What used to stand
      // here was a refusal telling a person to add a `deviceKey` to `relay.json` - the one thing nobody
      // can do, because the key is 32 random bytes and the DEVICE ID IS DERIVED FROM IT
      // (`relay/admission.ts` `deviceIdOfKey`). `relaySectionFor` is the ONE function that mints, and the
      // CLI calls the same one: two mints would be two accounts of what a device identity is.
      //
      // A SECTION THAT WILL NOT PARSE IS STILL A REFUSAL, and it is NOT the absent case - that one is
      // minted - so the two never read as one. Replacing the file would silently throw away a key that may
      // already be registered to an account, so the reader's own words (which name the file and the field)
      // go back instead. A SENTENCE, because a BROWSER is looking at it: `text/plain` is what a person
      // reads in a tab, and a JSON refusal would be a page of punctuation with no way forward in it.
      let deviceKey: string;
      try {
        deviceKey = (await relaySectionFor({
          scope: opts.scope,
          log: (line) => console.error("[loomd] account: " + line),
        })).deviceKey;
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        return new Response(
          "loomd cannot bind this workdir: " + e.message,
          { status: 409, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      let code: DeviceCode;
      try {
        code = await requestDeviceCode({ origin: accountsAt, name: Deno.hostname(), deviceKey });
      } catch (e) {
        return new Response(
          "the account service would not start a bind: " +
            (e instanceof Error ? e.message : String(e)),
          { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      // WHAT GOES IN THE LOG IS NOTHING A STRANGER COULD USE: a device id, which the account page itself
      // prints - and never the six digits or the polling secret. loomd's stderr IS its log, and a code in a
      // log is a code somebody else can type.
      console.error(
        "[loomd] account: a bind for device " + code.deviceId +
          " is waiting for somebody to approve it in a browser",
      );
      // AND THE WAITING IS NOT THIS REQUEST'S: up to ten minutes of it, which a browser must not be made to
      // sit through. Everything it takes to finish is in `finishSignIn`, which is not awaited anywhere.
      void finishSignIn({ code, origin: accountsAt });
      // THE CODE IS PREFILLED IN THE URL, so the person types nothing: the account service's own page reads
      // `?user_code=` and fills its own field (`account` `page.ts`).
      return seeOther(code.verificationUri + "?user_code=" + encodeURIComponent(code.userCode));
    }

    if (path === "/apis/account/unbind" && req.method === "POST") {
      // ① THE ACCOUNT IS TOLD FIRST, AND THIS TIME ITS ANSWER IS THE ANSWER. `POST /devices/<id>/revoke` is
      // the one revocation switch the service has, and it takes a MACHINE'S OWN device session as well as the
      // account's cookie (`account` `flow.ts` `revokeMachine`): a device session may revoke exactly the
      // device it is for and nothing else, which is precisely "unbind this machine". Measured against the
      // deployed service on 2026-10-21, by posting that path with a device's own token (`account.ts`
      // `revokeSelf`), which is also where the `/apis` that used to be in front of it is written down: loomd's
      // own routes live under `/apis` and the account's do not.
      //
      // UNBIND IS NOT BEST EFFORT, AND THAT IS WHERE IT PARTS COMPANY WITH THE SIGN-OUT IT REPLACES.
      // Forgetting a credential is a LOCAL act, and it is right to do it with the account service down.
      // Unbinding is an ACCOUNT act: a button that said "unbound" while the account still listed this machine
      // would be the one thing this panel must not do - a control that quietly does less than it says. So a
      // refusal is REPORTED, in the account's own words, and not one thing here changes: the credential stays,
      // the link keeps running, and the line goes on saying "bound to loom: <account>", which is still true.
      const account = await readAccount({ scope: opts.scope, home: found, origin: accountsAt });
      if (account !== null) {
        const told = await revokeSelf({ account, relayPath: relayPathOf(opts.scope) });
        if ("reason" in told) {
          // **AND WHEN THE ACCOUNT HAS NO SUCH MACHINE, THE ADVICE BELOW IS A DEAD END** (2026-10-21, measured
          // on a live loomd). Revoking a machine from the account page is what removes it from that page's
          // machine list, so a person who did that and then pressed Unbind here was told to "remove this
          // machine from the machine list on your account page" - a list it is not on, emptied of it by the
          // very act they were being sent to repeat - and to "press Unbind again", which cannot answer
          // differently. `revokeSelf` says what is true instead and names the one thing left; what is added
          // here is the state that has NOT changed, because the link is still running off that local file.
          if (told.gone === true) {
            return new Response(
              told.reason +
                " -- nothing here has changed: the link keeps running, and the line still says bound, " +
                "because every local file that says so is still there.",
              { status: 409, headers: { "content-type": "text/plain; charset=utf-8" } },
            );
          }
          return new Response(
            told.reason +
              " -- so this machine is still bound to that account. Unbind needs the account to answer: press " +
              "Unbind again when it is reachable, or remove this machine from the machine list on your account " +
              "page (" + accountsAt +
              "), where the account's own session does the same revocation.",
            { status: 409, headers: { "content-type": "text/plain; charset=utf-8" } },
          );
        }
        console.error("[loomd] account: unbound at the account");
      }
      // ② THE CREDENTIAL GOES, AND ③ THE LEASE WITH IT. A lease outlives the session it came from: the next
      // start would find no account to renew with, and `startRelay` would dial on a lease still valid for up
      // to a day - a machine that unbound, and is still reachable (2026-10-12, the reason this step is here at
      // all). BOTH LIVE IN THIS WORKDIR - `<scope>/.loom/account.json` and `<scope>/.loom/lease.json` beside it
      // - and each carries the stack it belongs to, so what goes is this stack's pair and never another's: a
      // dev unbind leaves a prod credential and a prod lease exactly as it found them. The legacy single
      // slot goes too, but only when
      // its own file names THIS origin (`account.ts` `retireLegacySlot`).
      await forgetAccount({ scope: opts.scope, home: found, origin: accountsAt });
      console.error("[loomd] account: this machine is unbound, and its credential is gone");
      // ④ THE LINK STOPS - OUTSIDE the `if`, because a link with no session behind it is exactly what an
      // unbind must not leave running - and ⑤ the person lands where the answer is: `/`, which now renders
      // unbound (the words come from `accountBlock`, off the same session file and this same box).
      relay.stop();
      return seeOther("/");
    }

    // NO /markdown/parse.js ANY MORE, and its absence is part of the fix. It served the shared parser to
    // the page as a MODULE, which put one request on the page's boot path: one failed request there killed
    // the whole page before a line of it ran, leaving markup that looked perfect and said nothing
    // (tracking:page-dies-silently-when-a-request-fails). The parser is BUNDLED into the page's own script
    // now (`client/markdown.js` imports it), so the route went with the inlining; nothing else ever asked
    // for it.

    // THE SESSIONS, as JSON — the panel's read, and what the panel's first paint is embedded from.
    if (path === "/apis/sessions" && req.method === "GET") {
      return Response.json(registry.list());
    }

    // NEW SESSION: POST /apis/sessions with {text} — IT CREATES THE ROW AND NAMES IT, AND DELIVERS NOTHING.
    //
    // **THE TEXT IS THE ROW'S NAME HERE AND ITS FIRST MESSAGE LATER, AND THE TWO ARE NOT THE SAME EVENT**
    // (2026-10-22, card t20261022-043219-09eb). This route used to hand the text to the agent before it
    // answered, which made the ORDER of a first message unsolvable: an upload needs the session id, the id
    // exists only after this call, and the words were already in the conversation by then — so a picture
    // pasted on the picker could never ride the message it was pasted for. Measured through the deployed
    // client: `/client/upload` answered 404 (the picker's own mount is not a session's), the words went, the
    // pictures stayed in the browser, and a second press made a SECOND session with the same words.
    //
    // So the FIRST SEND is the ordinary one — the conversation socket's `send` frame, the same
    // `pastedInput` + `session.send` every later message takes — and text and pictures ride ONE message.
    // What this route keeps is everything that belongs to CREATION: the row, and its name.
    //
    // **LAZY CREATION IS STILL THIS ROUTE, and the invariant it protects is restated rather than dropped.**
    // A session does not exist until somebody asks for one: nothing is created by sitting on the
    // new-session page, so two tabs left open there still make two sessions rather than one shared row. What
    // used to be "a row with nothing said in it does not exist" is now "a row with nothing to come back to
    // does not exist": the caller is the picker, which creates the row as the first half of a send it is
    // about to make, and a row whose send is refused holds the refused words in that session's draft — which
    // is why a refusal does NOT put the row back any more (see the note on `registry.nameFrom` below).
    //
    // **AND IT IS NAMED HERE, ONCE**, from this text, through the one mechanism both front ends read
    // (`sessions.ts`): `registry.nameFrom` stores the derived name beside the conversation with
    // `from: "derived"`, which is the field a user's rename — and the summarizer that is coming — writes
    // over. It is stored rather than left to be derived at read time because a queued message is not in the
    // live transcript for a tick, and a row reading "(unnamed)" between the create and the send is exactly
    // the flicker that would cause — so `registry.list()` reads this name file for a row that has no
    // conversation yet.
    if (path === "/apis/sessions" && req.method === "POST") {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return Response.json({ ok: false, reason: "expected JSON {text}" }, { status: 400 });
      }
      // A REQUEST IS TEXT. `42` is refused rather than coerced into a session named "42": the only client
      // this route has is the page, which sends a string, and a body that is not one is a mistake worth
      // naming instead of guessing at.
      const text = (body as { text?: unknown } | null)?.text;
      if (typeof text !== "string" || !text.trim()) {
        return Response.json(
          { ok: false, reason: "a session starts with a request — type something and send it" },
          { status: 400 },
        );
      }
      // **`hold` IS OPT-IN, AND THAT IS WHAT MAKES THIS DEPLOYABLE** (2026-10-22). A page open before this
      // shipped still sends `{text}` and still means "create it and deliver it", so that is still what happens:
      // deploying loomd under a live tab must not swallow its first message. The new page asks for `hold` and
      // gets a row with no turn, which is the only shape a picture can ride.
      const hold = (body as { hold?: unknown } | null)?.hold === true;
      const r = registry.create();
      if (!r.ok) return Response.json(r, { status: 400 });
      if (hold) {
        // THE ROW AND ITS NAME, AND NOTHING ELSE (see the note above). The provider is resolved by the FIRST
        // SEND, which is also where a refusal goes back to the composer it belongs in — the page is standing on
        // that session by then. `held: true` is the answer's own word for it, and the page READS it: a machine
        // that does not say it is one that has already delivered the text.
        const name = registry.nameFrom(r.sess.id, text);
        return Response.json({ ok: true, id: r.sess.id, name, held: true });
      }
      // THE CONTRACT BEFORE THIS CHANGE, unchanged: create, open, deliver, and put the row back if the send
      // throws. Nothing keeps a page that predates `hold` from doing exactly what it did yesterday.
      try {
        const session = await registry.open(r.sess.id);
        session.send(text, []);
      } catch (e) {
        await registry.delete(r.sess.id);
        return Response.json(
          { ok: false, reason: e instanceof Error ? e.message : String(e) },
          { status: 400 },
        );
      }
      const name = registry.nameFrom(r.sess.id, text);
      return Response.json({ ok: true, id: r.sess.id, name });
    }
    // THE TABS: GET /a/<id>/apps — the apps REGISTERED with this session, and who is on each channel.
    //
    // A projection of the registrations plus the live peer sets, with nothing kept between requests: an
    // app is an MCP server that handed loomd its bytes, so `startWorker.mcp` is how one appears and
    // stopping that server is how one goes. NO DIRECTORY IS A TAB: one nobody is running is exactly the
    // tab that opens onto a live-looking page with nothing behind it.
    //
    // `player` and `viewers` are both here, and NOT because a tab prints them: since 2026-10-20 the strip
    // draws ONE dot with two states — the app's channel is up or it is not, from `player` alone — and no
    // words at all, because "player gone" and "no player" were loom's own bookkeeping on a tab. The FACTS
    // stay because they are load-bearing elsewhere, and they are why this is a projection of the LIVE
    // peers: whether a player is connected decides the redial and the channel's own last-page call, and
    // `viewers` is what tells those two apart from an app nobody has open at all.
    const appsMatch = path.match(/^\/a\/([^/]+)\/apps$/);
    if (appsMatch && req.method === "GET") {
      const id = decodeURIComponent(appsMatch[1]);
      if (!hasSession(id)) {
        return Response.json({ ok: false, reason: `no such session: ${id}` }, { status: 404 });
      }
      // THE SNAPSHOT ITS OWN NUDGE POINTS AT, built by `appEntries` above rather than here: the nudge
      // compares the bytes this route answers, and one expression with two readers is what keeps a strip from
      // being told to look when nothing moved (2026-10-19, card t20261019-213042-a6d0).
      return Response.json({ ok: true, apps: appEntries(id) });
    }
    // A GENERATED APP, per session: /a/<id>/app/<name> and its files, out of the registration this session
    // holds (`registered.ts`) and out of nothing else. The id is in the URL because two directories may
    // each hold an app of one name, and because a registration belongs to ONE session's agent.
    //
    // The bytes are IN MEMORY, which is what makes them impossible to drift from the process that answers
    // the page's socket: nothing reads `<dir>/.loom/apps/<name>/<file>` per request.
    //
    // The auth check above covers these, which is the reason it lives there and not at each route.
    const appMatch = path.match(/^\/a\/([^/]+)\/app\/([^/]+)(?:\/(.*))?$/);
    if (appMatch) {
      const id = decodeURIComponent(appMatch[1]);
      const name = decodeURIComponent(appMatch[2]);
      const rest = appMatch[3] ?? "";
      // NO `ws` CASE HERE ANY MORE. The socket is decided ABOVE the cookie guard — the `?player` and
      // `?cred` branches — because neither of its two credentials is a session, and a socket with
      // neither of them must not be admitted by the cookie this route is behind. A `ws` path never
      // reaches this line: those branches have already answered it.
      /**
       * THE PANEL SAYING IT IS ABOUT TO CLOSE A FRAME -- the only place a CAUSE for a departure exists.
       *
       * The panel awaits this before it assigns the new `src`, so the note is filed before the socket it
       * explains can close (`appLeaving`). POST, not GET, for the reason /stop is: a prefetch must not be
       * able to write anything, and there is nothing to read here.
       *
       * **THE BODY IS NOT READ.** There is one cause and loomd writes its words (`PANEL_LEFT`), so the POST
       * is the whole of what a page can say: whatever bytes it sends are dropped unparsed rather than looked
       * up in a table and refused when they miss. Nothing a page writes reaches a reason by any spelling,
       * which is a stronger claim than the table ever made and costs no table.
       *
       * 204 rather than a body: the panel has nothing to do with the answer except carry on.
       */
      if (rest === "leaving" && req.method === "POST") {
        if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
        appLeaving.set(`${id}/${name}`, Date.now());
        return new Response(null, { status: 204 });
      }
      if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
      /**
       * **THE APP'S DATA, AS ONE POST - an app is fetch-first and has no socket** (card t20261024-022904-fb60).
       *
       *     POST /a/<id>/app/<name>/__event   {"event": "...", "data": {...}}
       *     200  {"action": "...", "data": {...}}   the app's own frame, exactly as a socket used to carry it
       *     503  {"ok": false, "reason": "..."}     nobody could answer
       *     400  {"ok": false, "reason": "..."}     a body that names no event
       *
       * WHY A REQUEST AND NOT DATA OF THE PAGE'S OWN: the app's rules live in the app's SERVER
       * (`app_mcp.ts` and the app's `rules.ts`), which is reachable from here on the PLAYER socket and
       * nowhere else. So this route is a BRIDGE and not a copy: loomd asks the player with a correlation id
       * (`app_channel.ts` `appCall`) and answers with the frame the app sent back. No app state is read here.
       *
       * WHY A PATH UNDER THE APP AND NOT A NEW ONE: the service worker at the edge carries exactly
       * `/d/<device>/a/<session>/app/<name>/...` (`relay/peer/sw_source.ts` `CARRIED_FRAME`), so the app's
       * DATA and its ASSETS take ONE carriage. A data route anywhere else would be a second mechanism, and a
       * second mechanism is the thing this design exists to delete.
       *
       * WHY `__event` IS RESERVED: it has to be a name a registered file cannot take, or an app shipping a
       * file of that name would shadow its own channel. `registered.ts` refuses it by name.
       *
       * POST, like /stop and /leaving: a prefetch must not be able to ask an app anything, and a browser
       * issues no POST of its own.
       */
      if (rest === APP_CALL_PATH) {
        if (req.method !== "POST") return methodNotAllowed("POST");
        if (!registry.registered.get(id, name)) {
          return new Response(`no such app: ${name}`, { status: 404 });
        }
        let asked: { event?: unknown; data?: unknown };
        try {
          asked = await req.json();
        } catch {
          await req.body?.cancel().catch(() => {});
          return Response.json({ ok: false, reason: "expected JSON {event, data}" }, {
            status: 400,
          });
        }
        const event = typeof asked.event === "string" ? asked.event : "";
        if (!event) {
          return Response.json({ ok: false, reason: "an event needs a name" }, { status: 400 });
        }
        const key = `${id}/${name}`;
        const answered = await appCall(key, event, asked.data ?? {}, (text) => {
          const player = appPlayer(key);
          if (player === null) return false;
          player.send(text);
          return true;
        });
        if (answered.frame === null) {
          return Response.json({ ok: false, reason: answered.why }, { status: 503 });
        }
        return Response.json(answered.frame);
      }
      /**
       * THE BARE PATH REDIRECTS TO THE TRAILING SLASH, and a real browser is the only thing that noticed.
       *
       * `/a/<id>/app/tally` served index.html directly, and every test passed because every test asks for
       * a file by name. A BROWSER does not: it resolves `<script src="app.js">` RELATIVE to the current
       * path, and without the trailing slash the current directory is `/a/<id>/app/` — so app.js was
       * fetched from `/a/<id>/app/app.js` and 404ed. Measured 2026-09-22 in headless Chrome against a live
       * loomd: the page rendered as dead HTML, no socket, no state, buttons that did nothing, and the only
       * evidence was a 404 in a console nobody was reading.
       *
       * This is what every static file server does for a directory, and for the same reason. The bare URL
       * stays the one you bookmark — it just arrives via one 301.
       */
      if (rest === "" && !path.endsWith("/")) {
        return new Response(null, { status: 301, headers: { location: path + "/" } });
      }
      // `index.html` for the bare route, so `/a/<id>/app/chess` is the thing you bookmark.
      //
      // DECODED, because the manifest holds the names the app registered and a browser sends them
      // percent-encoded: `my page.html` arrives as `my%20page.html`, and was a 404 until this. Decoding
      // opens no traversal — the lookup is a Map of registered names, not a path — and cannot throw: a
      // path that does not decode was refused at the top of the handler.
      const file = rest === "" ? "index.html" : decodeURIComponent(rest);
      // **AN APP IS SERVED FROM MEMORY, and there is nothing to fall through to.** A name nothing
      // registered is a 404 even when a directory of that name is sitting in the session's directory: one
      // page assembled from two versions is the drift ruling 1 exists to prevent, and a directory with no
      // process behind it is a tab that opens onto a live-looking app answering nothing.
      const reg = registry.registered.get(id, name);
      if (!reg) {
        return new Response(`no such app: ${name}`, { status: 404 });
      }
      const got = registry.registered.file(id, name, file);
      if (!got) return new Response(`no ${file} in app ${name}`, { status: 404 });
      // **THE PAGE IS SERVED WITH LOOMD'S OWN LINE IN IT; every other file is served byte for byte as
      // the app handed it over.** Only `index.html`, and that is the route contract rather than a
      // guess about layout: it is the file a browser loads for `/a/<id>/app/<name>/`, so it is the one
      // that has to tell the page its credential. The app's BYTES are not touched — the manifest still
      // holds exactly what arrived (ruling 1) and this copy exists only in the response — and a page
      // reached later by navigation keeps the token in `sessionStorage` if it wants one (`SKILL.md`).
      //
      // THE ETAG IS OF WHAT IS SERVED, not of the file it came from, or a 304 would hand back a page
      // without the token in it. That costs one digest of a page-sized buffer on the requests that
      // revalidate as well as the ones that download; measured here, that is 59 microseconds for a 15 KB
      // page (500 digests, this laptop) against the ~6.7 ms per 2 MiB a registration pays once.
      const inject = file === "index.html";
      const bytes = inject ? appPageBytes(got.bytes, reg.page) : got.bytes;
      const etag = inject ? await etagOf(bytes) : await got.etag;
      // CONDITIONAL GET, and still no drift (ruling 1). An app is refined in a LOOP: `app.js` changes
      // under a page that is already open, so a browser must never serve an old one from cache without
      // asking. `no-cache` says exactly that — store it, but revalidate EVERY time — and the strong
      // content ETag makes the revalidation a 304 with no body whenever the bytes are the ones the browser
      // already has. No `max-age`, ever: any freshness window is a window in which a republished app.js
      // is served stale. This replaced `no-store` (2026-09-25) because the first multi-page app, a
      // spelling-bee port with 5 pages sharing 14 modules and a stylesheet, re-downloaded all of them on
      // every navigation. The ETag is of the BYTES, not the version (`etagOf` in `registered.ts`), so
      // after a republish only the files that changed come down again.
      const headers = { "content-type": got.type, "cache-control": "no-cache", etag };
      if (noneMatch(req.headers.get("if-none-match"), etag)) {
        return new Response(null, { status: 304, headers });
      }
      // AN APP'S OWN FILES ARE TEXT OFTEN ENOUGH TO MATTER - a page, a script, a stylesheet - and a picture
      // otherwise. 'compress.ts' leaves a body it cannot name as text exactly as it found it, so this is one
      // line here rather than a second table of content types.
      return compressResponse(req, new Response(bytes.slice(), { headers }));
    }
    // STOP one agent — explicit, because nothing collects automatically. `Session.close()` flushes traces
    // and cascades stop() through the worker tree, so this is also how a person reclaims the processes an
    // agent is holding. POST, not GET: a browser prefetch must not be able to end someone's conversation.
    const stopMatch = path.match(/^\/a\/([^/]+)\/stop$/);
    if (stopMatch && req.method === "POST") {
      const closed = await registry.close(decodeURIComponent(stopMatch[1]));
      return Response.json({ stopped: closed });
    }

    // DELETE a session: the row leaves the panel, its agent is stopped, and its CONVERSATION IS ARCHIVED
    // beside itself as `deleted-<stamp>.jsonl` — so this is destructive and still undoable, which is the
    // shape the brief asks for and the shape the transcripts can afford. The runs the session was holding
    // open are swept by `prune_runs` (`registry.delete`), which is the only thing here that is not a
    // rename.
    //
    // **IT REPLACED TWO ROUTES: `/forget` AND `/clear`.** Forgetting was the undoable half of a pair whose
    // other half emptied a conversation in place, and both existed because a workspace WAS a directory —
    // the conversation belonged to the folder, so a row could be dropped and picked back up. A session is
    // created rather than opened, so a dropped row would never come back, and `create` is what a person
    // wants instead of `clear` anyway: the old conversation stays, with its transcript, to come back to.
    //
    // POST, not GET, for the reason /stop is: a browser prefetch must not be able to edit somebody's list.
    // There is no RENAME, and has not been: the id is not a name anybody types, so renaming it would only
    // move a row a tab is holding.
    const deleteMatch = path.match(/^[/]a[/]([^/]+)[/]delete$/);
    if (deleteMatch && req.method === "POST") {
      const id = decodeURIComponent(deleteMatch[1]);
      // EVERY TAB ON IT IS TOLD, NOW. Without this a tab open on the deleted session stayed "connected" to
      // a row no longer on the panel until its socket dropped for some other reason. 4404 is the close the
      // page reads as a deletion (client/conversation.js, onClose) — an application code, 4000-4999, so no browser
      // or proxy means anything else by it.
      //
      // AT the delete, not after it: `delete()` takes the row out synchronously and then AWAITS the agent's
      // close, which with a turn in flight is seconds. Closed after that await, the tab read connected to a
      // row already gone, and what was typed into it went to a session that no longer existed.
      const known = registry.sessions.has(id);
      const deleting = registry.delete(id);
      if (known) {
        for (const [sock, on] of sockets) {
          if (on === id) sock.close(DELETED_CLOSE, "session deleted");
        }
      }
      const r = await deleting;
      return Response.json(r, { status: r.ok ? 200 : 404 });
    }
    // RENAME: POST /a/<id>/rename with {name} — the panel's inline edit of a row's title.
    //
    // **KEYED BY THE ID, LIKE EVERY OTHER VERB**, which is the invariant this route sits inside: the row's
    // link, its verbs, its open menu and this call are all ids, while the name is TEXT a person reads and
    // types — never a key. Two sessions called `fix the flaky test` rename independently, and nothing
    // here looks a session up by what it is called.
    //
    // AN EMPTY NAME IS A REQUEST, not a malformed body: it CLEARS the override and puts the row back to
    // the name its own first request gives it. That is why the field is required to be present and is
    // allowed to be empty, and why a body with no `name` at all is the 400.
    //
    // POST, like /stop, /delete and /leaving, so a prefetch cannot rename anything.
    const renameMatch = path.match(/^[/]a[/]([^/]+)[/]rename$/);
    if (renameMatch && req.method === "POST") {
      const id = decodeURIComponent(renameMatch[1]);
      let name: unknown;
      try {
        name = ((await req.json()) as { name?: unknown }).name;
      } catch {
        return Response.json({ ok: false, reason: "expected JSON {name}" }, { status: 400 });
      }
      if (typeof name !== "string") {
        return Response.json(
          { ok: false, reason: "expected JSON {name} — a string, empty to clear the name" },
          { status: 400 },
        );
      }
      const r = registry.rename(id, name);
      return Response.json(r, { status: r.ok ? 200 : 404 });
    }
    // CHOOSE THE MODEL THIS CONVERSATION RESUMES ON (Xiaohu, 2026-10-11: the middle path - a session may
    // name its own model, and it takes effect at that session NEXT START).
    //
    // POST /a/<id>/model with {spec}, keyed by the ID for the reason /rename is (two sessions may share a
    // name and only the id addresses one) and POST rather than GET for the reason /stop is: a prefetch must
    // not be able to change what a session runs on.
    //
    // THE SPEC IS THE CONFIG OWN SPELLING - a NAME for an entry, PROTOCOL:MODEL[@URL] for a one-off - so the
    // choice resolves through the SAME function a start resolves through: registry.setModel calls
    // resolveProvider with the spec as the flag and returns that function own message when it refuses. Two
    // consequences, both deliberate: a spec that passes here is a spec that starts, and the refusal the page
    // shows is the resolver sentence rather than a second vocabulary written in this file.
    const modelMatch = path.match(/^[/]a[/]([^/]+)[/]model$/);
    if (modelMatch && req.method === "POST") {
      const id = decodeURIComponent(modelMatch[1]);
      if (!hasSession(id)) {
        return Response.json({ ok: false, reason: `no such session: ${id}` }, { status: 404 });
      }
      let spec: unknown;
      try {
        spec = ((await req.json()) as { spec?: unknown }).spec;
      } catch {
        return Response.json({ ok: false, reason: "expected JSON {spec}" }, { status: 400 });
      }
      if (typeof spec !== "string") {
        return Response.json(
          {
            ok: false,
            reason:
              "expected JSON {spec} - a string: an entry NAME, PROTOCOL:MODEL[@URL], or empty to go back " +
              "to the model new sessions run on",
          },
          { status: 400 },
        );
      }
      const r = await registry.setModel(id, spec);
      // `reason` IS THE FIELD THE PAGE ALREADY READS (panelRename shows it), and it carries the resolver own
      // words: a refusal is never a silent no-op.
      return Response.json(r.ok ? { ok: true } : { ok: false, reason: r.message }, {
        status: r.ok ? 200 : 400,
      });
    }
    // START A ROW THAT SAYS IT IS CLOSED: POST /a/<id>/open (card t20261024-035214-0959).
    //
    // A CLICK ON A CLOSED ROW STARTS IT, and until this route there were exactly two places that did it:
    // `GET /a/<id>` (`pageMatch`, below) and `/a/<id>/ws`. BOTH ARE BEHIND A DOCUMENT OR A SOCKET, and a
    // page that SWITCHES to another session inside itself loads none — `client/conversation.js` `switchTo`,
    // which is the only kind of switch the relay home has. So a closed row pressed there started nothing:
    // the page showed the session's conversation while its row sat under the divider still labelled
    // `closed`, which is what Xiaohu read as a broken page.
    //
    // `registry.open()` IS THE WHOLE OF BOTH HALVES, which is why this is six lines: for a closed session
    // it creates it — the one thing that stamps a start — and for a running one it hands back the agent it
    // already has and stamps NOTHING (see the `startedAt` comment on `Session`). Pressing a running agent
    // must not move its row (Xiaohu, 2026-09-25), so this route is safe to call on EVERY switch, including
    // the machine's own home, where the document that was just loaded has already opened the session.
    //
    // THE ANSWER IS THE ROW, in the shape the panel already reads — the same projection and the same `rev`
    // as `GET /apis/sessions` (`Registry.row`) — so the page draws the truth it asked for at once instead of
    // waiting for the next nudge, and a caller that called twice cannot tell the answers apart.
    //
    // POST, like every other verb that CHANGES something here (/stop, /rename, /model, /delete): a prefetch
    // must not be able to start an agent. That is also why the page route starts nothing for a speculative
    // load and this route exists at all.
    const openMatch = path.match(/^[/]a[/]([^/]+)[/]open$/);
    if (openMatch && req.method === "POST") {
      const id = decodeURIComponent(openMatch[1]);
      // AN ID THIS REGISTRY DOES NOT HOLD is a 404 that names it, exactly as `/a/<id>/ws` answers (and for
      // the same reason): a row left on a page that has been open a while is the ordinary way to get here,
      // and a 500 reads as loomd failing rather than as the answer. A malformed escape never reaches this
      // line — the path is checked whole, above (400).
      if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
      try {
        await registry.open(id);
      } catch (e) {
        // A SESSION THAT CANNOT START IS THE MACHINE'S SENTENCE, not a throw: the same shape the socket
        // route gives it, so a page reads one thing about one failure on either path.
        return new Response(`cannot open ${id}: ${e instanceof Error ? e.message : e}`, {
          status: 500,
        });
      }
      // AND THE OTHER PAGES ARE TOLD NOW rather than on the next tick: the row changed groups, and the
      // frame is a diff (`pushClients`), so a page holding nothing new hears nothing.
      pushClients();
      return Response.json({ ok: true, row: registry.row(id) });
    }
    // A PICTURE A REPLY SHOWED: /a/<id>/shown/<name> (`loom/shown.ts`). Takes a snapshot NAME, never a
    // path — the name must be a content hash loom wrote beside this session's conversation, so a browser
    // can only ask for what loom already copied, and traversal is not a question to defend against. Below
    // the cookie guard like everything else; the type is SNIFFED from the bytes and served with nosniff.
    const shownMatch = path.match(/^[/]a[/]([^/]+)[/]shown[/]([^/]+)$/);
    if (shownMatch && req.method === "GET") {
      const ws = registry.sessions.get(decodeURIComponent(shownMatch[1]));
      const snap = ws ? readSnapshot(registry.conversationFile(ws), shownMatch[2]) : undefined;
      if (!snap) return new Response("no such picture", { status: 404 });
      return new Response(snap.bytes as BodyInit, {
        headers: {
          "content-type": snap.type,
          "x-content-type-options": "nosniff",
          // Content-addressed, so a name never changes what it holds.
          "cache-control": "private, max-age=31536000, immutable",
        },
      });
    }
    // PASTE: the bytes of one file pasted or dropped into the composer, staged under the run until the
    // message that carries it is sent (`uploads.ts`). The answer is the chip, or the refusal the composer
    // shows beside it. POST, and the body is the raw bytes: nothing about a file is taken on the browser's word.
    const upMatch = path.match(/^[/]a[/]([^/]+)[/]upload$/);
    if (upMatch && req.method === "POST") {
      const id = decodeURIComponent(upMatch[1]);
      if (!registry.sessions.has(id)) {
        return Response.json({ ok: false, error: "no such session" }, { status: 404 });
      }
      // Percent-encoded by the page, because a header is bytes and a filename need not be ASCII.
      let name = "";
      try {
        name = decodeURIComponent(req.headers.get("x-loom-name") ?? "").slice(0, 200);
      } catch { /* a malformed name is only a label: go without it */ }
      const declared = Number(req.headers.get("content-length") ?? 0);
      const label = name || "the pasted file";
      // **A SESSION THAT CANNOT OPEN IS THE PAGE'S SENTENCE, NOT A THROW** (2026-10-22). The provider used to
      // be resolved by `POST /apis/sessions`, so this line could not be the first thing to fail; now that
      // creation resolves nothing, a machine with no model reaches HERE first whenever the first message has
      // a picture — and a thrown error would leave the composer saying "the machine would not take <file>"
      // about a file the machine never looked at.
      let session;
      try {
        session = await registry.open(id);
      } catch (e) {
        await req.body?.cancel().catch(() => {});
        return Response.json(
          { ok: false, error: e instanceof Error ? e.message : String(e) },
          { status: 409 },
        );
      }
      // THE SESSION'S PROVIDER's limits, the ones `imageBlock` enforces at the send — so this refusal and that
      // one are one number (`Provider.attachmentLimits`). From the provider, not the root: the provider
      // exists from `Session.open`, so a paste before the root does is held to the same limits.
      const limits = session.attachmentLimits;
      // Refused BEFORE the body is read when the browser says how big it is, so a huge drop is not buffered.
      if (declared > uploadCap(limits)) {
        await req.body?.cancel();
        return Response.json({ ok: false, error: tooBig(label, declared, limits) }, {
          status: 413,
        });
      }
      // AND COUNTED WHILE IT IS READ, for the body that says nothing: a chunked upload has no
      // content-length, `declared` is 0 and the check above passes it. It was read whole with
      // `arrayBuffer()` and refused only after — measured, a 200 MiB chunked POST was buffered in full to be
      // told it was over 4.5 MB. Now the read stops at the first byte past the cap.
      const cap = uploadCap(limits);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = req.body?.getReader();
      for (;;) {
        const got = reader ? await reader.read() : { done: true as const, value: undefined };
        if (got.done) break;
        total += got.value.byteLength;
        if (total > cap) {
          await reader?.cancel();
          return Response.json({ ok: false, error: tooBig(label, total, limits, true) }, {
            status: 413,
          });
        }
        chunks.push(got.value);
      }
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        bytes.set(c, at);
        at += c.byteLength;
      }
      const r = saveUpload(session.runDir, bytes, name, limits);
      return Response.json(r, {
        status: r.ok ? 200 : r.error.includes(" takes at most ") ? 413 : 415,
      });
    }
    // A staged paste's bytes, for the chip's thumbnail — which is how a chip restored from a draft after a
    // reload draws its picture without the draft holding any bytes. Images only, by sniff; only an id
    // `uploads.ts` could have minted, so this names no path.
    const upGet = path.match(/^[/]a[/]([^/]+)[/]upload[/]([^/]+)$/);
    if (upGet && req.method === "GET") {
      const session = registry.sessions.get(decodeURIComponent(upGet[1]))?.agent;
      const file = session ? uploadPath(session.runDir, decodeURIComponent(upGet[2])) : null;
      let bytes: Uint8Array<ArrayBuffer> | null = null;
      try {
        bytes = file ? Deno.readFileSync(file) : null;
      } catch { /* sent, or the run ended: gone */ }
      const type = bytes ? sniffImage(bytes) : "";
      if (!bytes || !type) return new Response("gone", { status: 404 });
      return new Response(bytes, {
        headers: { "content-type": type, "cache-control": "no-store" },
      });
    }
    // **THE PICKER'S OWN SOCKET, WHICH THE MACHINE NEVER HAD** (2026-10-22, card t20261022-043219-09eb).
    // `client/conversation.js` opens `contentBase() + "/ws"` — `/a/<id>/ws` on a session page, `/client/ws` for
    // the relay client's picker, and `/ws` for the picker this machine now serves at `/`. Without this route the
    // page would retry a socket that can never answer, for ever, on the one screen everybody starts from.
    //
    // IT IS THE CLIENT CHANNEL, NOT A CONVERSATION'S: this socket takes no message (`onmessage` below is the
    // same empty function CLIENT_WS has, and for the same reason — a client's ACTIONS are requests with an
    // answer), and it hears the two events about the MACHINE rather than about a session. It is admitted by
    // the ORDINARY cookie guard, because it is this machine's own page — which is also WHY IT SITS HERE, below
    // that guard, and not beside `CLIENT_WS`: `CLIENT_WS` is checked ABOVE it (a phone has no cookie, so that
    // socket is admitted by the relay's own mark instead), and a `/ws` in that neighbourhood would have handed
    // the session list to any relayed request that named the path.
    if (path === "/ws") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("this path is the picker's socket", { status: 426 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        clients.add(socket);
        // THE STATE IT IS ABOUT TO READ ITSELF, recorded as already sent: the first thing a watching page hears
        // is a CHANGE, never an echo of what it has just fetched (`pushClients`).
        clientSent.set(socket, clientProjection(null));
      };
      socket.onclose = () => {
        clients.delete(socket);
        clientSent.delete(socket);
      };
      socket.onmessage = () => {};
      return response;
    }
    // A socket for one agent: /a/<id>/ws
    const wsMatch = path.match(/^\/a\/([^/]+)\/ws$/);
    if (wsMatch) {
      const id = decodeURIComponent(wsMatch[1]);
      // AN ID THIS REGISTRY DOES NOT HOLD is a 404 that names it — a tab left open on a session that was
      // deleted, reconnecting. It was a 500 ("cannot open api: no such session"), which reads as loomd
      // failing rather than as the answer. Ids are never reused (`Index`), so a missing id is gone for good
      // and cannot quietly come to mean another session.
      if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
      // NOT AN UPGRADE: the question a page asks when its socket closed — is this session still here? —
      // answered 426 WITHOUT opening it. It used to reach `registry.open` (starting the agent of whatever
      // page merely asked) and then `Deno.upgradeWebSocket`, which throws on a plain request: a 500.
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response(`${id} is a session; this path is its socket`, { status: 426 });
      }
      // Opened BEFORE the upgrade, because a failure here should be an HTTP error a browser can show,
      // not a socket that closes with no explanation.
      try {
        await registry.open(id);
      } catch (e) {
        return new Response(`cannot open ${id}: ${e instanceof Error ? e.message : e}`, {
          status: 500,
        });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        sockets.set(socket, id);
        push();
      };
      socket.onclose = () => {
        sockets.delete(socket);
        // Dropped together: a WebSocket object is never reused, but leaving its last frame behind would
        // grow `sent` for the lifetime of the process, one entry per tab anyone ever opened. The page set
        // goes the same way: a socket is in it only while it is watching, and it cannot be watching once it
        // is closed.
        sent.delete(socket);
        clients.delete(socket);
        clientSent.delete(socket);
        // AND ITS CAPABILITY, which belongs to this socket the way all three do: a WebSocket is never reused,
        // so a set holding a closed one would only ever grow.
        inflate.delete(socket);
      };
      socket.onmessage = async (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          // **THE PAGE ASKS TO BE NUDGED, AND ASKING IS THE ONLY WAY THIS SOCKET JOINS THE PAGE SET**
          // (2026-10-19, card t20261019-213042-a6d0). Everything that has ever read this socket keeps the one
          // vocabulary it always had — a consumer that never sends this frame sees exactly the state frames it
          // saw before — while the page that sends it gets the nudges a `CLIENT_WS` client gets, on the socket
          // it ALREADY HOLDS: no second socket, no new path, no new admission.
          //
          // BEFORE `registry.open` BELOW, deliberately: asking to be told what moved is not talking to the
          // agent, and must not start a session for a page that is only watching one.
          //
          // ITS PROJECTION STARTS WHERE THE PAGE'S OWN SNAPSHOT STARTS, recorded here rather than at open, so
          // the first thing a watching page hears is a CHANGE and never an echo of what it has just read.
          if (msg.type === "watch") {
            clients.add(socket);
            clientSent.set(socket, clientProjection(id));
            // AND IT MAY SAY, IN THAT SAME FRAME, THAT IT CAN INFLATE ONE (2026-10-24, card `f41b`).
            // A FIELD ON A FRAME THAT ALREADY EXISTED rather than a new message type, for the reason `hold` is a
            // field on `send`: an old loomd ignores what it does not read, so a page can roll out ahead of the
            // machine it will meet, and the announcement cannot become an "unknown event" being answered
            // instead of a request. `=== true` and nothing looser — a page that cannot inflate omits it and
            // keeps receiving JSON, which is the one hard constraint the whole design is for.
            if (msg.inflate === true) inflate.add(socket);
            return;
          }
          // BEFORE the open below: taking your words back into the draft is not talking to the agent, and
          // must not restart a session you just closed.
          if (msg.type === "unsent-taken") {
            registry.takeUnsent(id, msg.seq);
            push();
            return;
          }
          const isSend = msg.type === "send" && typeof msg.text === "string";
          const ids = isSend && Array.isArray(msg.uploads) ? msg.uploads : [];
          // **THE PAGE'S OWN REQUEST ID, HANDED BACK WITH THE ANSWER** (2026-10-22, card
          // t20261022-030129-84c5). The page makes it and only ever compares it with an id it made, so this
          // is a correlation by identity rather than by the words: two copies of one message are one string,
          // and an echo that differs by a character used to leave the page waiting for ever. Bounded because
          // it is a client's own string and it is about to be echoed back: nothing this side ever reads it.
          const rid = isSend && typeof msg.id === "string" && msg.id.length <= 64 ? msg.id : "";
          // A SEND THAT DID NOT REACH THE AGENT GOES BACK TO THE TAB, whatever stopped it. A throw swallowed
          // below (the catch-all is for malformed frames) would otherwise lose the words with no sign:
          // measured, a send while a forget was still closing the agent (the id already out of the registry,
          // the socket not yet closed) vanished. `refused` carries the message back beside the reason -- and
          // since 2026-10-21 the page does NOT clear its composer at the send, so those are the words it is
          // still holding (client/conversation.js, `sending`).
          const refuse = (e: unknown) =>
            socket.send(JSON.stringify({
              type: "refused",
              // THE REQUEST IT ANSWERS, when the page named one (2026-10-22). The page correlates its send
              // state on this rather than on the words, so an answer that is not its own cannot hand back a
              // composer whose message is still on its way. Absent from a page that sends none, and then the
              // echoed `text` is the only correlation there is -- which is what that page falls back to.
              ...(rid ? { id: rid } : {}),
              error: e instanceof Error ? e.message : String(e),
              text: msg.text,
              uploads: ids,
            }));
          // Re-opened per message: an agent collected while a tab sat idle must come back on the next
          // thing typed, rather than silently swallowing it.
          let session;
          try {
            session = await registry.open(id);
          } catch (e) {
            if (isSend) refuse(e);
            return;
          }
          if (isSend) {
            // ONE path, pasted files or none: PASTED FILES ride the SAME message as the text, as blocks built
            // through `imageBlock`, and a send with no uploads is that path with no blocks. A refusal sends
            // NOTHING and goes back to this socket with the message, so the page can put it back in the
            // composer beside the reason — never a silent drop.
            try {
              const input = pastedInput(session.runDir, msg.text, ids, session.imageCap, {
                writeLine: () => {},
              }, session.attachmentLimits);
              session.send(input.text, input.blocks);
            } catch (e) {
              refuse(e);
              return;
            }
            // **THE MESSAGE REACHED THE AGENT, AND THIS IS THE ONLY FRAME THAT SAYS SO** (2026-10-21). The
            // page used to empty its composer when `wsSend` returned, which means only that the bytes reached
            // the socket -- and every `refuse` above happens AFTER that, so the words of a refused message
            // were already gone from the box. It holds the message now and clears it here. Correlated by the
            // request's own `id` (2026-10-22), the same scheme `refused` above uses, with `text` and
            // `uploads` still carried because they are what the page clears and what a refusal hands back.
            socket.send(
              JSON.stringify({
                type: "sent",
                ...(rid ? { id: rid } : {}),
                text: msg.text,
                uploads: ids,
              }),
            );
            push();
          } else if (msg.type === "interrupt") {
            session.interrupt();
            push();
          }
        } catch { /* a malformed frame is the client's problem, not the server's */ }
      };
      return response;
    }

    // The page for one agent: /a/<id>
    //
    // No cookie is planted here any more. This used to be the one-time exchange that turned `?token=` in the
    // query string into a cookie, and then the place a typed key or code was redeemed for one. Neither exists:
    // the three exchanges are the door's own endpoints, and nothing here reads a credential from a request.
    // THE SCRIPT AND THE STYLE: separate files with their hash in the URL, which the browser keeps for a
    // year (`page_assets.ts`). Before the page routes and after the guard, like everything else that is not
    // the way in. A URL this build does not have is a 404 and never another file's bytes.
    if (req.method === "GET" && path.startsWith(ASSET_PREFIX)) {
      // THE PAGE'S SCRIPT AND STYLE, which are the largest things loomd sends - 81,625 characters of
      // session script, and 273,596 more for the maths renderer, a file of its own since 2026-10-14.
      // A file is cached for a year under a URL that carries a
      // hash of its bytes, so this is paid once per browser, and the 'vary' that comes with it is what stops a
      // cache handing the encoded copy to a client that cannot read it ('compress.ts').
      return compressResponse(
        req,
        assetResponse(path) ?? new Response("not found", { status: 404 }),
      );
    }

    // **A DOCUMENT IS NEVER KEPT AT ALL, AND THAT IS A MEASUREMENT RATHER THAN A PREFERENCE.**
    //
    // It carries this moment's rows and model state, and the FILES IT NAMES ARE CONTENT-HASHED, so a
    // browser holding yesterday's document asks for yesterday's script - which a deploy has deleted. The
    // rule was `no-cache` plus an ETag, and on the direct origin that works: every navigation revalidates
    // and a 304 carries no body.
    //
    // OVER THE RELAY IT DOES NOT, AND THAT WAS MEASURED (relay_edge_document_test.ts, 2026-10-19): the
    // Worker serves the ETag and CLOUDFLARE REMOVES IT BEFORE A CLIENT SEES IT - in every client shape,
    // on a URL that had never been fetched, so no cache can be the reason. A browser with nothing to send
    // revalidates nothing and reuses the copy it holds, which is a page that runs YESTERDAY'S BUILD while
    // the deployment is correct. Measured again 2026-10-21: `cache-control: no-cache` arrived WITH
    // `cf-cache-status: HIT` and no `age`, so the edge answered and said nothing about how old its answer
    // was. `no-store` is the one directive that survives that, and the price is honest: a document is
    // 6.8 KB, and 6.8 KB per navigation is worth a person seeing what was deployed.
    // THE ONE FUNNEL EVERY BROWSER DOCUMENT LEAVES BY, so this is where a page is encoded: '/', '/a/<id>',
    // '/settings' and the app panel are all answered through it ('servedPage'), and a page added later cannot
    // forget to ask ('compress.ts' decides by the REQUEST's accept-encoding and by the answer's own bytes).
    const html = (body: string) =>
      compressResponse(
        req,
        new Response(body, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        }),
      );

    /**
     * THE PAGE AS THIS SERVER SERVES IT: the panel's first paint written in, and — when this server has no
     * dev-only close — the dev-only regions cut out BEFORE the bytes leave (`closeable` above).
     *
     * ONE funnel for every address a browser can get, `/a/<id>`, `/` and the three settings addresses, so a
     * page added later cannot forget the cut or the minified script. IT TAKES NO ARGUMENT SINCE 2026-10-23:
     * there is ONE document (`page_assets.ts` `PageKind`), and a caller that had to name it could name one this
     * server does not serve.
     */
    const page = async () =>
      html(servedPage({
        rows: registry.list(),
        // WHETHER THIS MACHINE IS SIGNED IN, as of this request: the one place the panel states it
        // (`account_line.ts` `accountBlock`). Read here rather than remembered at boot, so a sign-in or a
        // sign-out shows up in the next document a browser is served.
        account: await accountView(),
        // AND WHETHER THIS REQUEST CAME DOWN THE RELAY LINK, which is what makes the reader a PHONE.
        // It reaches `accountBlock`, and it is the one thing that keeps Bind/Unbind off a phone's copy of
        // this panel: a phone holds no credential that could authorise either (`account_line.ts`).
        onRelay: viaRelay(req, relay.tunnelMark),
        // THE MODEL'S FIRST PAINT, embedded beside the panel's: the settings sheet opens ITSELF when
        // nothing is configured, because the empty state has to be visible without hunting - including on a
        // page whose script has not run yet. ONE projection (`provider.state()`), the same one GET /apis/provider
        // answers with, so the boot value and the read value cannot disagree.
        provider: provider.state(),
        // AND THIS WORKDIR'S UPLOAD CONSENT, in the same breath and from the same kind of projection: the
        // settings sheet's traces section states it in the bytes, so the switch's own position, the time it
        // was turned on and the directory it is about are on the screen before any script runs.
        consent: consentView(opts.scope),
        // WHERE THE ACCOUNT IS, for the one link that section carries - the machine's own answer, the value
        // every other account route here uses, so a staging stack's link does not point at production.
        accountOrigin: accountsAt,
        closeable,
      }));

    const pageMatch = path.match(/^\/a\/([^/]+)$/);
    if (pageMatch) {
      // A CLICK ON A CLOSED ROW STARTS IT, here. Xiaohu (2026-09-25): "if I click a closed agent, start the
      // agent and move it to the top of the running agent list. If I click on a running agent, don't change
      // it's position". `registry.open()` is the whole of both halves: for a closed session it creates
      // the session, which is the one thing that stamps a start; for a running one it returns the session it
      // has and stamps nothing, so a click, a reload or a bookmark on a running session moves no row.
      //
      // Started HERE rather than left to the socket the page opens a moment later, because the page embeds
      // its first paint: started first, that paint already has the row at the top of the running group,
      // instead of drawing it among the closed ones and jumping on the next redraw. The socket
      // route opens too, and gets this same session. A failure is not the page's to report — the socket
      // route answers it with an HTTP error the page shows — and an id this registry does not know (a stale
      // bookmark) starts nothing and still gets a page; a malformed escape never reaches here (400, above).
      //
      // ONLY A LOAD SOMEBODY ASKED FOR STARTS ANYTHING: a prefetch or prerender (`isSpeculative`) gets the
      // same page, drawn from the registry as it stands, and starts nothing. If the browser then uses that
      // prefetched page, its socket starts the session — the behaviour before 37f7216, a row that moves on
      // the next redraw, which is the right price for a load nobody clicked.
      let sessionId = pageMatch[1];
      try {
        sessionId = decodeURIComponent(sessionId);
        if (registry.sessions.has(sessionId) && !isSpeculative(req.headers)) {
          await registry.open(sessionId);
        }
      } catch { /* see above: the socket reports it */ }
      // EMBEDDED, so the panel is painted by the load rather than by a read: switching sessions is a
      // full document load (every row is a real anchor), and this page used to show an empty sidebar until
      // `GET /apis/sessions` came back. `registry.list()` is that route's own projection, after the start above,
      // so the first paint is already in the order the next read will confirm.
      return page();
    }
    // **THE ONE DOOR WITH NO SESSION IN IT, AND IT IS THE SAME DOCUMENT** (2026-10-22, card
    // t20261022-043219-09eb). `/` used to be a page of its own — `loomd/home_page.ts` and
    // `client/pages/home.js` — and the difference that cost was measured rather than argued: the composer there
    // had no `#chips` element and no paste handler at all, so a screenshot pasted on it was dropped on the
    // floor, while the SAME client's session page (`client/pages/session.js`) sends text and pictures as one
    // message on both homes. Two pickers, one of them unable to attach, is a difference with no case behind it.
    //
    // So `/` is the session document with `HERE === "new"` (`client/panel.js` reads it off the path), which is
    // exactly what the relay client serves at `/client/` — one document, one script, every picker in the
    // system. `/open` is still not a second door: it falls through to the 404 below.
    if (path === "/") return page();
    // THE SETTINGS ADDRESSES: what used to be a document of its own is this same document, opened on the
    // sheet. A LOCATION still, and that is the property worth keeping - a paste, a reload, a bookmark and Back
    // all mean what they say with no client-side history code, because the ADDRESS is the state.
    //
    // **AND `/settings/phone` IS NOT ONE OF THEM ANY MORE** (Xiaohu, 2026-10-05): the phone's section was
    // deleted with the words that had gone stale, and the address went with it rather than being left as a
    // second way to the same page - a deleted thing whose name still answers is the bug this repo fixed the
    // hard way. It falls through to the 404 below, exactly like `/open`.
    //
    // **THE THREE SETTINGS ADDRESSES ARE THE SAME DOCUMENT AS `/`** (card t20261022-t20261023-024629-d583),
    // and that is the whole change: there used to be a SECOND document here - `loomd/settings_page.ts`, with
    // its own bundle - so walking to settings on this machine dropped the conversation's socket to reach a
    // form the sheet beside it already had on the edge. Xiaohu: unify DOWN, the sheet wins everywhere.
    //
    // THE SHEET IS WHAT MAKES THESE ADDRESSES MEAN SOMETHING NOW: `client/panel.js` `settingsWanted` reads the
    // fragment OR the path, so all three open it on load - `/settings/devices` still names the device list
    // (loom-hq/docs/remote-access.md 7.4d names it as the panel's address rather than as a door), it just does
    // it with a fragment's worth of markup instead of a second document, a second script and a second copy of
    // the sidebar to keep in step. THE FOUR ADDRESSES ARE ASSERTED TO BE ONE DOCUMENT, byte for byte, in
    // tests/loomd_routes_test.ts.
    if (
      path === "/settings" || path === "/settings/models" || path === "/settings/devices"
    ) {
      return page();
    }
    return new Response("not found", { status: 404 });
  });
  // WHERE THIS LOOMD ANSWERS, told to the app store the moment it is real.
  //
  // A registering app is handed its page URL and its socket URL (`RegisteredApps.register`), and it is the
  // whole point of ruling 4 that it never had to work them out: there is no `--loomd-addr`, no port
  // discovery and no session id in the request. `server.addr` rather than `port` because `port: 0` is
  // what every test and every "pick me a port" caller passes, and a URL naming port 0 reaches nothing.
  registry.registered.listenOn(hostname, (server.addr as Deno.NetAddr).port);
  server.finished.finally(() => clearInterval(pushTimer));
  // NEW ASSETS, and the open pages are TOLD (ruling 3). loomd is the postman for everything an app sends
  // and this is the one frame it originates — justified by what the alternative is: a human refining an
  // app reloads and sees the old bytes, or worse the new page against a server that has moved on. The
  // panel also reloads the iframe on a version change (`web.ts`), which is what makes a page that ignores
  // this frame still correct; a standalone page gets the frame and can reload itself.
  registry.registered.onReplaced = (sessionId, reg) => {
    const frame = JSON.stringify({
      action: "app_replaced",
      data: { app: reg.name, id: reg.id, version: reg.version },
    });
    for (const p of appPeers.get(`${sessionId}/${reg.id}`) ?? []) {
      if (p.readyState === WebSocket.OPEN && browsers.has(p)) p.send(frame);
    }
  };
  return server;
}
