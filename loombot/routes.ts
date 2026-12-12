// THE HTTP SURFACE: every route loombot answers, and the push loop behind every open page.
//
// Split out of `loombot/serve.ts` with no route, no status code and no header changed. The seam is what a
// thing is FOR: `serve.ts` is loombot as a PROCESS (argv in, a bound server out), and this is loombot as a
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
import { ASSET_PREFIX, assetResponse, cacheable, LOOM, servedPage, THEME } from "./page_assets.ts";
// PREACT'S ONE PATH (`/ui/preact-<version>.js`), which is not a page asset: the version is its identity and
// it is served by a route of its own, so a page that adopts it adds one tag and no build.
import { PREACT_URL, preactResponse } from "./preact_js.ts";
import { SETTINGS_PATH } from "../shared/settings_path.ts";
import { CAPABILITIES, PROTOCOL } from "./version.ts";
// ONE PLACE THAT ENCODES A TEXT RESPONSE, whatever route produced it ('compress.ts').
import { compressResponse, gzipText } from "./compress.ts";

import { readSnapshot } from "../loom/shown.ts";
// THE SENSITIVE VALUES' ONE PLACE OF RULES (2026-11-24): `loom/pii.ts` is what `loom pii add` validates with,
// and `/apis/pii` asks the same functions rather than re-deriving the skeleton, the length table and the
// duplicate check. `pii_api.ts` decides only what travels, and nothing it answers can carry a value.
import { piiPath } from "../loom/pii.ts";
import { piiApi } from "./pii_api.ts";
import {
  challengeRoute,
  check,
  codeRoute,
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
import { PairCode, pairDoor } from "./pair_code.ts";
import { type Device, DeviceRepo } from "./devices.ts";
import { NonceTable, SessionTable } from "./sessions.ts";
// THE MODEL ON THIS MACHINE, as four routes that know nothing about a page (`provider_api.ts`): the state,
// the config, the key, the verify. Mounted here rather than declared in serve.ts because this file is where
// the routes live and where the cookie guard is, and it is given the HOME and the BIND this server was
// started with - the two facts its rules turn on.
import { providerApi } from "./provider_api.ts";
import { CODEX_SIGNIN_PATH, codexSignInApi } from "./codex_signin.ts";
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
// THE DEVICE PANEL'S ROUTES (loombot/devices_api.ts): what has paired with this machine, and how to take one
// back. Mounted from here for the same reason the model's are - this file is where the guard is, and a route
// about THIS MACHINE rather than about one session belongs after it.
import { devicesApi } from "./devices_api.ts";
// THIS WORKDIR'S TRACES CONSENT (loombot/consent_api.ts): read it and turn it on or off. Mounted here for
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
  serverIdHere,
  writeAccount,
} from "./account.ts";
import type { AccountView } from "../shared/account_line.ts";
import { appAnswered, appCall, appPeers, appPlayer, partNames } from "./app_channel.ts";
import { noneMatch } from "./apps.ts";
import { noteAdmit, noteRefuse, refusalCount } from "./admissions.ts";
import { etagOf } from "./registered.ts";
import { pastedInput, saveUpload, tooBig, uploadCap, uploadPath } from "./uploads.ts";
import { sniffImage } from "../loom/repl/sendable.ts";
// THE NOTIFICATIONS (card t20261025-042734-8733): the pure decision layer (`notify.ts` - the three
// states, the grace, the dedupe, the one trigger) and the ONE road a notification takes off this
// machine, which since 2026-11-01 is THE RELAY LINK THIS MACHINE ALREADY HOLDS (card
// t20261101-035251-6387): one intent frame up the device socket, and the relay's Durable Object decides
// from its own sockets whether anybody is looking while the account does the delivering. Mounted HERE
// because this file owns the tick: the machine decides every 250ms, and says what it decided.
//
// **THE SELF-HOSTED HALF IS GONE** (the owner, 2026-10-31: "没有账户、没有loombot的那种机器不需要推。推
// 送通知只有loombot user才有。"): `push.ts` minted this machine a VAPID key of its own, `push_api.ts`
// served the settings row the two routes that read and minted it, `push_spike.ts` was the experiment
// that key was proved on, and a machine with no account has no subscription and nobody to reach. So
// NOTHING HERE SIGNS ANYTHING: the account holds the key, and this file only says what happened.
import {
  bannerWords,
  type Observation,
  type SessionState,
  SessionStates,
  type Transition,
} from "./state.ts";
import { encodeStateFrame } from "../relay/protocol.ts";

/** The HTTP surface: an agent list, a page per agent, and a socket per agent. */

// `underScope` AND `folderNameProblem` ARE GONE with the picker, and neither has a caller left:
// confinement is now a fact about the PROCESS — every session works in the loombot workdir, resolved once at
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
 * THE ONE LINE loombot PUTS INTO AN APP PAGE IT SERVES — and the only place loombot writes anything into an
 * app's bytes.
 *
 * WHY IT CAN EXIST AT ALL: loombot HOLDS THE BYTES and serves them (ruling 1, `registered.ts`), so the page and
 * the registration that answers it arrive in one act. Nothing has to be present in the app's own HTML for
 * this to work — which is what makes it a CONTRACT rather than a favour: an app written before this existed
 * is served a page that still gets the two things below.
 *
 * WHAT IT IS NOT: a template, and not a rewrite. The app's own file is untouched (the manifest still holds
 * exactly the bytes the app handed over) and the served copy differs from it by ONE added line, first thing
 * in the head.
 *
 * **IT CARRIED FOUR JOBS, IT CARRIED TWO, AND IT CARRIES THREE** (cards t20261024-022904-fb60 and
 * t20261027-025619-fb7e). An app's page had a socket, so loombot spliced in the token that admitted it
 * (`window.loomApp.token`), a REDIAL for it, and a DECODER for frames that crossed the relay as bytes. A
 * page has no socket now: its data is one `fetch` to `__event` under its own address, a `fetch` needs no
 * credential loombot mints, and nothing is ever pushed at it. The three jobs went with the socket, and what
 * is left is the three things a page cannot do for itself — none of them about data:
 *
 *   1. THE PANEL DISMISS. A pointer down in this document never reaches the panel's window (a different
 *      document), so the panel is TOLD. Nothing is prevented, stopped or swallowed — the click still
 *      reaches the app, which is the whole reason this is a message and not `pointer-events: none` on the
 *      frame. Posted to ANY origin on purpose: the panel validates the source window and the origin on
 *      receipt, and a published app cannot know its embedder's origin in advance. A constant travels,
 *      nothing else.
 *   2. THE CHANGE. An app is FETCH-FIRST, so there is nothing to push down: what the app's server sends
 *      arrives on the PANEL's session socket, and the panel posts ONE message into this page —
 *      `{type:"loom/app-changed"}`, no data, no id, no app name, because the frame knows what it is
 *      showing. It becomes a DOCUMENT EVENT here, so an app listens with
 *      `document.addEventListener("loom/app-changed", reRead)` and nothing else. Validated on both halves
 *      (the parent window, and this page's own origin), because any window can post to a page.
 *      **AND IT NOW CARRIES ONE FACT, `rev`, which is a VERSION and not an id** (card
 *      t20261024-061042-9b1e): the app's state version, handed over as `detail.rev`. A page that has
 *      already drawn that state may skip the read — that is what turns a save's own change into ONE
 *      request instead of two — and a page that ignores it, or an app that keeps no number, reads on
 *      every notice exactly as before. It is the one thing that can be carried without being understood.
 *   3. THE LOCAL CLOSE. A page's Close is a REQUEST to its app (`__event` `close`), and the app may decline
 *      it — a DURABLE app answers `detached` and keeps running — or may not be reachable at all. Either
 *      way the human pressed Close, and the panel can deregister this frame and fold: it is the PARENT,
 *      so only a message can ask it. `window.loomApp.close()` is that one verb: it posts
 *      `{type:"loom/app-close"}`, answers whether there WAS a panel to tell (a standalone tab has none),
 *      and never asks the app anything. A page that cannot reach its app is exactly the case it exists
 *      for. **ONE VERB, EVERY APP**: the page contract, not the app's page, is where a Close that works
 *      with the channel down lives — the viewer and the board both inherit it (card t20261027-025619-fb7e).

 * AND THE FRAME DECODER IS SAID HERE RATHER THAN LEFT AS A GAP: it existed because every page did
 * `JSON.parse(ev.data)` and through the relay the wire carries bytes (`relay/protocol.ts`), which was
 * measured on 2026-10-22 (card t20261022-040459-37bd — the board's `#list` holding 1 child through the relay
 * against 5 on loombot's own origin). A page receives no frame at all now, so there is no type to correct.
 */
export function appPageSnippet(tag?: string): string {
  return [
    '<script data-loom="page-contract">',
    "/* loombot splices this line into every app page IT SERVES (loombot/routes.ts, appPageSnippet). It is the",
    "   page's whole half of the app contract, and the app's own files need nothing for it. THREE things,",
    "   and none of them about data — a page's DATA is one `fetch` to `__event` under its own address",
    "   (card t20261024-022904-fb60), and a fetch needs nothing spliced in:",
    "",
    "     a pointer down in this document never reaches the panel's window (a different document), so the",
    "     panel is TOLD. Nothing is prevented, stopped or swallowed -- the click still reaches the app,",
    "     which is the whole reason this is a message and not pointer-events:none on the frame. Posted to",
    "     ANY origin on purpose: the panel validates the source window and the origin on receipt, and a",
    "     published app cannot know its embedder's origin in advance. A constant travels, nothing else.",
    "",
    "     THE PAGE SAYS WHEN SOMETHING CHANGED. An app's server sends on the panel's session socket, and the",
    "     panel posts ONE message into this page: `{type:'loom/app-changed', parts, rev}` -- the NAMES of the",
    "     parts of the app's state that changed (null when the app names none), and the app's revision (null",
    "     when it keeps none). It carries no data and no id -- the frame knows what it is showing -- and it",
    "     is turned into a DOCUMENT EVENT here, so an app listens with",
    "     `document.addEventListener('loom/app-changed', reRead)` and nothing else. A push is a RE-READ: the",
    "     page asks its own app again, and draws the answer.",
    "",
    "     AND THE TWO ARE AN OPTIMIZATION, NEVER A FILTER. `detail.parts` says WHAT changed and",
    "     `detail.rev` says WHETHER this page has already handled it -- the page keeps the `rev` its own",
    "     ANSWER carried, so the push that echoes the save it just made is not newer and costs it nothing.",
    "     THE RULE THAT MAKES THE NAMES SAFE IS THE READER'S: a name the page does not know, and a push",
    "     that names none, BOTH mean READ EVERYTHING YOU DRAW -- so a forgotten name, or a wrong one, costs",
    "     a read and can never cost an update. And one number cannot certify which PARTS a page holds: a",
    "     named part it is drawing is read whenever the number is newer. An app that names nothing, and a",
    "     page that ignores all of this, behave exactly as before",
    "     (building-a-loom-app/README.md, THE PAGE CONTRACT, rule 7).",
    "",
    "     THE LOCAL CLOSE. `window.loomApp.close()` is the page's whole half of a Close that cannot go",
    "     through the app -- the channel is down, or the app is durable and declines with `detached`. It",
    "     posts `{type:'loom/app-close'}` to the parent, which deregisters this frame and folds the panel,",
    "     and answers whether there WAS a parent to tell (a standalone tab has none). It never asks the",
    "     app anything: the point is that the page can close its own frame without one. */",
    "(function () {",
    "  addEventListener('pointerdown', function () {",
    "    if (parent !== window) parent.postMessage({ type: 'loom/panel-dismiss' }, '*');",
    "  }, true);",
    "  addEventListener('message', function (e) {",
    "    if (e.source !== parent || e.origin !== location.origin) return;",
    "    var d = e.data;",
    "    if (!d || d.type !== 'loom/app-changed') return;",
    "    var parts = Array.isArray(d.parts) ? d.parts : null;",
    "    var rev = typeof d.rev === 'number' && isFinite(d.rev) ? d.rev : null;",
    "    document.dispatchEvent(",
    "      new CustomEvent('loom/app-changed', { detail: { parts: parts, rev: rev } })",
    "    );",
    "  });",
    "  window.loomApp = window.loomApp || {};",
    "  /*",
    "     **AND WHICH BYTES THIS DOCUMENT WAS BUILT FROM** (card t20261027-145404-6a9e). The panel's record of",
    "     a frame says what the APP is (the strip's tag), not what the frame actually loaded: a browser holding",
    "     an older document for the same address leaves those two books disagreeing, and a frame running an",
    "     older page's handlers is a panel whose every press does nothing — measured on Xiaohu's phone, where",
    "     a nested restart moved the app's version and tag while the frame kept a document from before the",
    "     handlers it was missing. So the app's registration tag travels INTO the page, and `frameIsHome` asks",
    "     the document what it is instead of believing the record.",
    "  window.loomApp.built = " + JSON.stringify(tag ?? "") + ";",
    "     **A 401 IS NOT A REFUSAL — IT IS A SESSION THAT RAN OUT, AND NOTHING HERE COULD SAY SO** (card",
    "     t20261027-145404-6a9e). loombot's session cookie has an ABSOLUTE life (`sessions.ts`",
    "     `SESSION_TTL_MS`, 15 minutes). After it, every `__event` POST an app page makes comes back `401",
    "     text/plain` — and an app page had no renewal, no retry and no sentence, so a press did NOTHING,",
    "     for ever, until somebody reloaded the page (a reload goes through the door and gets a fresh",
    "     cookie). That is the whole of Xiaohu's 'the taps are dead': measured on his phone with the page's",
    "     own tap counter, the press ARRIVED (down 1, click 1, li.row) and the request it started was",
    "     refused. So the layer every app page shares gets the same answer the panel's own upload got",
    "     (card t20261027-042210-28cd): renew ONCE, retry ONCE.",
    "",
    "     THE RENEWAL IS THE PANEL'S, ASKED BY MESSAGE, and that is not indirection for its own sake: the",
    "     device exchange is ONE copy (`client/device.js`, and the signed message is `device_auth.ts`'s",
    "     subject), and an app page carrying a second copy is exactly the drift that module exists to",
    "     prevent. This page cannot reach it (a different document), and the page that frames it has it —",
    "     so the request goes up and an answer comes back. A standalone tab has no parent and answers",
    "     `false`: there is nobody to renew for it, and the caller says its own sentence. */",
    "  var renewing = null;",
    "  window.loomApp.renew = function () {",
    "    if (parent === window) return Promise.resolve(false);",
    "    if (renewing) return renewing;",
    "    var id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);",
    "    renewing = new Promise(function (ok) {",
    "      var done = function (e) {",
    "        var d = e.data;",
    "        if (!d || d.type !== 'loom/app-renewed' || d.id !== id) return;",
    "        removeEventListener('message', done);",
    "        ok(d.ok === true);",
    "      };",
    "      addEventListener('message', done);",
    "      try {",
    "        parent.postMessage({ type: 'loom/app-renew', id: id }, '*');",
    "      } catch (x) {",
    "        removeEventListener('message', done);",
    "        ok(false);",
    "      }",
    "      // A RENEWAL THAT IS NEVER ANSWERED IS A FAILED ONE: the panel may be gone, or frozen, and an app",
    "      // page waiting for ever is an app page whose every press hangs.",
    "      setTimeout(function () {",
    "        removeEventListener('message', done);",
    "        ok(false);",
    "      }, 20000);",
    "    }).then(function (ok) {",
    "      renewing = null;",
    "      return ok;",
    "    });",
    "    return renewing;",
    "  };",
    "  /*",
    "     THE ONE WAY AN APP PAGE ASKS ITS APP. `fetch` with ONE renewal and ONE retry, and nothing else:",
    "     `404` (the app is over) and `503` (nobody answered this time) are the PAGE's business and are",
    "     handed back untouched. When the renewal fails the 401 is handed back too, so the page can say one",
    "     honest sentence of its own instead of inventing a reason here. */",
    "  window.loomApp.fetch = function (url, init) {",
    "    return fetch(url, init).then(function (res) {",
    "      if (!res || res.status !== 401) return res;",
    "      return window.loomApp.renew().then(function (ok) {",
    "        return ok ? fetch(url, init) : res;",
    "      });",
    "    });",
    "  };",
    "  window.loomApp.close = function () {",
    "    if (parent === window) return false;",
    "    try { parent.postMessage({ type: 'loom/app-close' }, '*'); } catch (e) { return false; }",
    "    return true;",
    "  };",
    "})();",
    "</script>",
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
 * of its markup would be loombot making a rule about somebody else's file, and the app would have no way to
 * know which rule it broke.
 */
function headOfPage(html: string): number {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return head.index + head[0].length;
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return root.index + root[0].length;
  return 0;
}

/** The served copy of a page file: the app's bytes with loombot's one line in them, and nothing else. */
function appPageBytes(html: Uint8Array, tag?: string): Uint8Array {
  const text = new TextDecoder().decode(html);
  const at = headOfPage(text);
  return new TextEncoder().encode(text.slice(0, at) + appPageSnippet(tag) + text.slice(at));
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
 * forges a line in loombot's log - the rule `whoAsked` already carried, in one place now that the guard's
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
   * THE TUNNEL'S OWN STATE, AND SINCE WHEN (2026-11-06) - what lets the account line say "remote access is
   * reconnecting since 12:04" instead of a hollow dot with no explanation.
   *
   * IT IS A SECOND QUESTION AND NOT A REPLACEMENT FOR `isOn`: "is the link dialing" is the yes/no the panel has
   * always drawn, and this says WHICH of the ways it is answering that - a link that is trying and a link that
   * has given up both drew as "off" before, which is exactly the difference a person restarting loombot needed.
   *
   * OPTIONAL, like `state`: a server with no relay has nothing to say, and `null` is its answer.
   */
  readonly link?: () => {
    readonly state: "connected" | "reconnecting" | "off";
    /** How many dials in a row have failed (`relay/protocol.ts` `Reconnect.failures`). */
    readonly failures: number;
    readonly since: number;
  } | null;
  /**
   * **THE ID THIS SERVER DIALS AS** (2026-11-10, card t20261110-214539-c416): derived from this workdir's
   * key plus the port this process serves on, so `GET /apis/server` can answer "which server is this"
   * with the identity the relay and the account both know it by. `null` when this workdir has no relay
   * section - a server nobody has bound has no id yet, which is a state rather than a failure.
   *
   * ASKED PER CALL AND NOT REMEMBERED: a Bind press mints the key while the process runs, and an identity
   * cached at boot would answer null for the life of the server.
   */
  readonly identity?: () => Promise<string | null>;
  /**
   * Dial, if this machine may. IDEMPOTENT: a link that is already up is left alone, so a second sign-in
   * cannot stack a second dialer. Whether a machine MAY dial is not decided here - `startRelay` owns that
   * (`relay.ts`: no usable lease means no dial at all).
   */
  start(): Promise<void>;
  /** End the link, if there is one. Idempotent, and it is what Sign out does to the machine's half. */
  stop(): void;
  /**
   * SEND ONE SESSION'S STATE UP THE LINK (card t20261104-060017-0253): the already-encoded control frame, and
   * `false` when there is no socket to put it on. It is a STRING rather than an object because the frame is
   * written ONCE (`relay/protocol.ts` `encodeStateFrame`) and three readers take those same bytes: the relay's
   * gate, the relay's browsers it forwards them to, and this machine's own pages.
   *
   * THE ARGUMENT IS THE WHOLE OF WHAT CROSSES: a session id, one of three state words and the instant the
   * state began. No name, no title, no row - the panel's content rides the binary frame the tunnel already
   * carries, and that is what makes a status change stop costing one.
   *
   * OPTIONAL, because a server with no relay is an ordinary server: the tick asks with `?.` and a box that
   * cannot send says nothing. Whether it becomes a phone's banner is the RELAY's question (a socket, and what
   * that page acknowledged) and the ACCOUNT's (who to send to).
   */
  readonly state?: (frame: string) => boolean;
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
  state: () => false,
  link: () => null,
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

// WHICH ACCOUNT THIS MACHINE TALKS TO IS `accountOrigin()` (`loombot/account.ts`), and this server reads it
// ONCE, below: `ACCOUNT_ORIGIN`, default https://loombot.ai. The reader moved there on 2026-10-15 because
// the storage that turns on it - one credential file and one lease PER STACK - is that file's, and a second
// spelling of the rule is a second answer the day the two disagree (the argument `opts.prod` is passed by).
/**
 * THE CLIENT'S OWN SOCKET: ONE PATH AT TWO LAYERS, AND A TEST PINS THE TWO TOGETHER.
 *
 * The RELAY CLIENT dials it at the RELAY's name, where the relay admits it on a client lease
 * (`relay/protocol.ts` `CLIENT_SOCKET_PATH`, which the edge re-exports), and this is the path the client asks LOOMBOT for once it is
 * inside the tunnel. A relay that admitted one path and a machine that answered another would be a 404 in a
 * place nobody looks, so `tests/loombot_client_socket_test.ts` asserts the two constants are the same string.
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
 * closed. The snapshot is `GET /session/<id>/apps` (`client/conversation.js` `refreshTabs`).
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
 *
 * **IT NAMES THE PARTS THE APP CHANGED WHEN THE APP NAMED THEM** (card t20261024-061052-2740):
 * `{event:"app", app, parts:["list"]}`. The word's meaning is unchanged — "this app changed, look" — and
 * the names let a page keep its place: a page reads the parts it is DRAWING among those named, and the page
 * contract's rule 7 is what makes a name safe rather than an instruction (a name a page does not know, and
 * a push that names none, both mean READ EVERYTHING — so a wrong or forgotten name costs a read and never
 * an update).
 *
 * AND IT CARRIES THE APP'S `rev` WHEN THE APP KEEPS ONE — ONE MONOTONIC NUMBER for the whole app, which
 * answers only "is this newer than what I handled". The page learns it from the ANSWER to its own request
 * (the app stamps `rev` on every frame, answers included), so the push that echoes the page's own save is
 * not newer and costs it nothing. What one number CANNOT do is certify which parts a page holds: a named
 * part it is drawing is read whenever the number is newer, and rule 7 says so in as many words.
 *
 * NAMES AND A NUMBER DO DIFFERENT JOBS: `parts` says WHAT changed, `rev` says WHETHER this page has
 * already handled it. Neither is an instruction, and this process interprets neither — it carries what the
 * app said, because loombot holding an opinion about an app's state is the thing every design in this file
 * has avoided.
 *
 * ABSENT IS NORMAL AND SAFE in both directions: an app that names nothing sends no `parts`, one that keeps
 * no counter sends no `rev`, a page in front of a loombot that carries neither reads on every notice, and all
 * of that is exactly how things behaved before either field existed.
 */
export const CLIENT_EVENT_APP = "app";

/**
 * **HOW LONG A REGISTRATION MAY OUTLIVE ITS SERVER'S SOCKET** (card t20261026-194612-b639).
 *
 * An app's own socket is the only first-hand evidence loombot has that its server is alive. The harness's
 * table of MCP servers is a SECOND account of the same fact (`Session.#clients`), and the ghost this bound
 * exists for is a registration that outlived that account: SIGTERM'd mid-unregister, the process gone, the
 * name held until a loombot restart.
 *
 * Ten seconds is long enough for the channel's own dial ladder to bring a live server back (`channel.ts`: a
 * clean close redials at once, an abnormal one climbs a few hundred milliseconds at a time) and short
 * enough that a restart is not a person waiting. It is NOT the only door — a fresh server of the same owner
 * takes a corpse over AT ONCE (`registered.ts` `corpse`), because waiting is what the bound is for and a
 * restart has nothing to wait for.
 *
 * A TEST overrides it with `appReapMs`, and nothing else should: a shorter one reaps an app whose server is
 * merely slow to dial, which is the very thing this bound exists to make impossible.
 */
export const APP_REAP_MS = 10_000;

/**
 * **A REPEATED SEND ID IS A REPEAT, NOT A SECOND MESSAGE** (2026-10-28, card t20261028-195314-b561; finding
 * R1 in `docs/relay-review-2026-10-28.md`).
 *
 * THE ID HAS TWO JOBS IN ONE PROTOCOL, and this is the paragraph that stops the next reader deleting one
 * half:
 *
 *   1. **THE PAGE'S CORRELATION** (2026-10-22, card t20261022-030129-84c5). `newSendId` makes it, both
 *      answers carry it back, and `answersOurSend` refuses an answer whose id is not the one it made -- the
 *      page holds its composer until that answer lands, so an echo that differs by a character leaves the
 *      page waiting for ever. That is why it is echoed, and why it is read from the wire only to be bounded
 *      (a client's own string, at most 64 characters) and sent back.
 *   2. **THE MACHINE'S DEDUPE** (this card). Since the 4 s send timeout the page deliberately RE-SENDS the
 *      same message under the SAME id when the link was dead (`client/conversation.js`, `retryTheSend`,
 *      `armSendTimeout`): the same string on purpose, because a new id would be a new message to the
 *      machine and a duplicate a person reads twice. Until this, `rid` was echoed and forgotten, so the
 *      agent got the message twice -- two turns in the transcript, two bills for the same words.
 *
 * Both halves are the same string by necessity, so BOTH must survive: delete the echo and the page never
 * clears its composer; delete the record below and a retried message arrives twice.
 *
 * BOUNDED, and per SESSION rather than per process:
 *
 *   - ONE message is in flight at a time (the page disables the composer between Enter and the answer), so
 *     the distinct ids a retry can name is one. A handful is generous, and a map that is never trimmed is
 *     the bug this would otherwise introduce.
 *   - Keyed by the AGENT the id was delivered by, in a `WeakMap`, so the record ENDS WITH THE SESSION: a
 *     session that is stopped and opened again is a new agent with an empty record, and it must never
 *     answer already-sent for an id it never saw. `registry.open` hands back the SAME agent while the
 *     session is running, which is what makes the case the report came from dedupe at all: the page
 *     redialled, reconnected, and re-sent under the id it still held.
 *
 * A send with NO id is untouched by all of this -- no id, nothing to repeat, delivered exactly as before.
 */
export const SEND_IDS_REMEMBERED = 8;

/** The ids already DELIVERED, per session object. Small, so the trim below is a `shift`, not a clock. */
const sentIds = new WeakMap<object, string[]>();

/** Has this session already had this id delivered? Read-only -- `rememberSend` is the only writer. */
function alreadySent(session: object, rid: string): boolean {
  return sentIds.get(session)?.includes(rid) === true;
}

/**
 * Remember a delivery, AFTER it happened and never before: a send that was REFUSED (the image cap, a bad
 * paste) did not reach the agent, so that id may still be tried again -- and must be.
 */
function rememberSend(session: object, rid: string): void {
  const ids = sentIds.get(session) ?? [];
  ids.push(rid);
  if (ids.length > SEND_IDS_REMEMBERED) ids.shift();
  sentIds.set(session, ids);
}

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
     * THE ACCOUNT SERVICE'S ORIGIN, resolved ONCE by whoever starts this server - `loombot/serve.ts` reads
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
     * How long a registration may outlive its server's socket, in ms — see `APP_REAP_MS`, which is what an
     * omitted value means. The only caller with a reason to move it is a test that cannot spend ten seconds
     * proving a bound fired.
     */
    appReapMs?: number;
    /**
     * The teardown `POST /apis/close` runs. `main` passes the SAME function its SIGINT/SIGTERM listener calls
     * (`loombot/serve.ts`), so a close and a Ctrl-C cannot drift into two shutdowns.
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
     * SHOW THE LIVE PAIRING CODE on the terminal this loombot was started in (`pair_code.ts` `pairBanner`).
     *
     * `main` passes the call its own pair store is printed by, so a request and the code a person types can
     * never be about two different codes: `GET /pairing` is a REASON TO SHOW ONE - a person has just opened the
     * door on a phone, and this terminal may have scrolled past the code - and SHOWING NEVER ROTATES ANYTHING
     * (the rule is in `pair_code.ts`; `mint()` replaces, so a request that minted would be a pairing denial of
     * service that needs no credential at all). Omitted, a page request shows nothing, which is what most
     * tests want.
     *
     * **IT IS NOT CALLED FOR A CALLER THAT IS ALREADY PAIRED** (Xiaohu, 2026-10-06): a request carrying a
     * live device is sent into the app below, and never reaches this call. That browser is through the door
     * already, so a code shown for it is one nobody is going to type - see the route for the whole reason.
     *
     * **AND IT HAS TWO CALLERS, BOTH OF THEM A BROWSER AT THE DOOR** (2026-11-08): the `GET` for a person
     * who opened the address (`pairDoor` says a request with no `next` earns one), and `POST /pairing/code`,
     * which the page itself sends when its sign-in failed - the second caller `pair_code.ts`'s header names,
     * and the one that keeps a browser whose session merely expired from printing a code on its way in. None
     * of them rotates anything; a caller that is not a browser at the door is still the bug.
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
  // THE COOKIE NAME, once per server: it identifies this INSTANCE, because a browser sends every loombot on
  // this host every other loombot's cookie (see `cookieName`). Computed here rather than per request so the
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
  // (`opts.accountAt`, which `loombot/serve.ts` read for the relay too), or the environment here for a caller
  // that passed none. ONE value for the guard, the panel, the sign-in and the sign-out.
  const accountsAt = opts.accountAt ?? accountOrigin();
  // HOME — not the picker's root any more (the SCOPE is), but still what a typed `~` means. Read ONCE per
  // server, not per request, and a caller may pass it (`opts.home`): a loombot does not change HOME while it
  // runs, and a per-request read let any other code in the process that moved HOME change the answer
  // (tests/loombot_routes_test.ts, "/dirs takes its home once"). REQUIRED, like the scope: it used to fall
  // back to ".", so with no HOME a typed `~` meant loombot's cwd. `loombot/serve.ts` refuses to start first.
  // Omitted, the REGISTRY's home — one loombot has one home, and the `~` this server resolves must be the one the
  // registry registers — and the process's HOME only for a registry that carries none.
  const found = opts.home !== undefined
    ? homeOf(opts.home)
    : registry.home !== undefined
    ? registry.home ?? undefined
    : homeOf(undefined);
  if (found === undefined) {
    throw new Error(
      "serveRegistry: no HOME — a typed ~ would mean nothing, and loombot will not guess one",
    );
  }
  /**
   * WHETHER THIS SERVER HAS THE DEV-ONLY CLOSE — ONE boolean for the route and for the page, because a
   * control the page draws and the server does not answer is a button that cannot work.
   *
   * **PROD IS THE GATE, and it is not re-derived here.** `opts.prod` is what `loombot/serve.ts` got from
   * `resolveProd` through the shared flag mapping (`loom/flags.ts`) — the same value every session option
   * is built from — so a checkout is off and a BUNDLE is on, with one rule and one reading.
   *
   * THAT CLAUSE USED TO BE FALSE FOR THE PAGE (card t20261029-013212-1c76, measured on the published 0.3.2):
   * `resolveProd` read `LOOM_PROD` and nothing else, and nothing sets that on an installed machine, so a
   * release read as a checkout here and served the dev page — the control drawn, the route registered and
   * live. The rule now asks the artifact its own shape (`BUNDLED`, `loom/root.ts`) when the environment is
   * silent; `resolveProd` says why at length.
   *
   * **NOT MERELY DISABLED: NOT REGISTERED.** In prod the route falls through to the 404 at the bottom of
   * this handler, and the page is the RELEASE half of the build — a separate file, with the control and the
   * functions only it reaches cut out before minification (`tools/page_build.ts`, chosen by `page_assets.ts`
   * `servedPage` from THIS boolean). A release's lifecycle belongs to whatever supervises it, and a remote
   * shutdown over the token is otherwise a fine denial-of-service primitive with no upside: the machine a
   * release runs on has an operator with a service manager.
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
  // loombot can no longer force one - `--provider` is refused by name, and the panel is the one place to
  // choose. It also fed the panel's notice about 'a flag beating the file', which could no longer fire: a
  // notice nobody can trigger is a lie about how the product works, and the panel is where people look to
  // understand it. So the option went, and the notice with it.
  const provider = providerApi({
    home: found,
  });
  /**
   * **THE CHATGPT SIGN-IN, built once per server for the same reason and with one fact more than the
   * model's routes: it OWNS A PROCESS.** `codex login` runs on this machine for up to five minutes, so the
   * run has to be one per server rather than one per request - that is what makes a second press a no-op -
   * and it is held here, beside the routes, so a second server in the same process (the tests build them by
   * the dozen) cannot see the first one's login.
   *
   * IT TAKES NO `spawn`: the product always runs `codex login`, and the seam is `CodexSignInOpts` for the
   * tests that must not start one (`tests/codex_login_test.ts`).
   */
  const codexSignIn = codexSignInApi({ home: found });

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
   * cached at boot: the file changes under a running loombot (a sign-in that just landed, a sign-out in this
   * very tab), and a remembered value is how the panel comes to say something that stopped being true.
   */
  const accountView = async (): Promise<AccountView> => {
    // THE ACTIVE STACK'S CREDENTIAL AND NOBODY ELSE'S: a prod credential on a machine running the dev
    // stack reads back as null here, so the panel says "bind" - which is true, for this stack.
    const account = await readAccount({ scope: opts.scope, origin: accountsAt });
    // **WHO THIS MACHINE IS BOUND TO** (2026-10-15). The credential names its account only when a loombot that
    // knew to keep one wrote it, so a file from before that borrows the name from the LEASE this machine
    // renews - the statement the account service signed, which carries the account it was issued to
    // (`accountOnLease`). Both are the same id out of the same service, and the fallback is there so that a
    // machine bound yesterday does not have to be bound again today to say who it belongs to.
    const bound = account === null ? null : account.account ??
      await accountOnLease({ scope: opts.scope, origin: accountsAt });
    const link = relay.link?.() ?? null;
    return {
      signedIn: account !== null,
      ...(bound === null ? {} : { account: bound }),
      // **AND THE ADDRESS THE MACHINE IS BOUND TO** (2026-11-27), read off the same credential and nothing else:
      // no call, no cookie, no second source. It is here for ONE reader - the phone's row, which a request that
      // came down the relay link draws (`account_line.ts` `phoneRow`) - and it is ABSENT rather than empty when
      // this machine's credential predates the field, so the row falls back to the word it always drew and asks
      // the account service the way it always did.
      ...(account?.accountEmail === undefined ? {} : { email: account.accountEmail }),
      relayOn: relay.isOn(),
      // AND THE TUNNEL'S OWN STATE, when this server has a link at all: read at the moment the document is
      // built, so a page loaded while the link is reconnecting says so - with the instant it began trying, which
      // is the half that tells "it is working on it" from "it has been stuck for an hour".
      ...(link === null ? {} : { relayLink: link }),
      // AND NOT `Deno.hostname()` (owner's ruling, 2026-11-09, card `t20261109-232902-a23b`): this server IS
      // the machine and could name it without asking anybody, but the row printed that name in the place a
      // sentence belongs - and on the owner's machine it is a container's hex id, `c0c7db018bed`, which
      // nobody can act on. The row states whether the machine is REACHABLE now; the account is the identity
      // both homes agree about, and the edge's document gets it from the lease, so nothing here is asked for
      // and nothing has to be kept in step.
    };
  };

  /**
   * **THE HALF OF A BIND THAT OUTLIVES THE REQUEST.** `POST /apis/account/bind` hands the browser to the
   * account service and ANSWERS; this runs behind that answer, waiting for somebody to approve the six
   * digits - up to ten minutes of waiting, which is why the request cannot do it (`pollDeviceToken`).
   *
   * WHAT IT DOES WHEN THE APPROVAL LANDS, in this order: the session is written where a credential belongs -
   * `<scope>/.loom/account.json`, mode 0600, carrying the origin it belongs to (`loombot/account.ts`
   * `accountPathOf`) - and then the relay is started through THE SAME CALL BOOT MAKES (`start` on the
   * box) - so the lease is
   * renewed from the account this machine now has, and there is one policy
   * about when a machine dials rather than two.
   *
   * NOBODY IS HOLDING A RESPONSE, so ITS FAILURES ARE ITS OWN: a code nobody approved, a service that went
   * away mid-poll, a disk that refused the write - each is one line in loombot's log, and the machine is left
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
        // **THE ACCOUNT COMES FROM THE SERVICE'S OWN ANSWER** (`POST /apis/device/token` carries it beside the
        // session), and it is kept here because THIS is the one moment in the machine's life when the account
        // is handed to it: everything the panel says afterwards - "bound to loom: <account>" - is read off
        // this file, with no call and no browser.
        account: got.account,
        // **AND THE ADDRESS, FROM THE SAME ANSWER** (2026-11-27): `POST /apis/device/token` carries
        // `account_email` beside the account id, and a credential written here holds it from its first write -
        // which is the whole point of the field arriving while almost no install exists to backfill.
        accountEmail: got.accountEmail,
        session: got.session,
      }, { scope: opts.scope, origin: o.origin });
      // **AND IF THE SERVICE NAMED ANOTHER SERVER, SAY SO** (2026-11-11). The credential just written is the
      // service's own answer (`pollDeviceToken` keeps its `device_id` when it sends one), and this machine
      // dials as `o.code.deviceId`. When those differ, every phone ticket issued for the account's row reaches
      // a relay with no machine behind it - the owner's error, one level up - and the machine's own log is the
      // only place it can be said: this is a diagnostic and NOT a refusal, because the credential is still
      // usable for renewal and a machine that threw it away would have to be bound again to find out.
      if (got.deviceId !== o.code.deviceId) {
        console.error(
          "[loombot] account: the account service answered for server " + got.deviceId +
            " and this server claims " + o.code.deviceId + " on port " + servedOn() +
            " - they disagree, so the relay will not find this machine at the id the account holds",
        );
      }
      console.error(
        "[loombot] account: bound device " + got.deviceId +
          (got.account === undefined ? "" : " to " + got.account),
      );
      await relay.start();
    } catch (e) {
      console.error("[loombot] account: " + (e instanceof Error ? e.message : String(e)));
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
   * `GET /session/<id>/apps` below, which is the snapshot, and the per-page check in `pushClients`, which is what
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
   * `player` comes from the LIVE peer set (`app_channel.ts` `appPlayer`) and not from the registration, which
   * is why this projection can move with no registration moving at all: the app's own server connected, or
   * went away. **`viewers` IS GONE** (card t20261024-022904-fb60): a page is a request that arrives and is
   * answered, so no count of them exists anywhere, and a number that can only ever be 0 is a fact a reader
   * would have to learn to distrust. What read it — the strip's tooltip, which stopped drawing it on
   * 2026-10-20 — reads `player` alone.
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
      // AND THE BYTES' IDENTITY beside it (card t20261025-201529-5968): the version's direction says "the
      // bytes moved" only within one life of loombot — a restart resets the count to 1 under a page whose
      // frame is standing on version 3 of the last life — so the page reloads when THIS changes and not on
      // the direction. Equal bytes across a restart give an equal tag (`registered.ts` `appEtagOf`), so
      // a restart that touched nothing reloads nothing, and one that changed the bytes reloads whatever the
      // count did.
      etag: r.etag,
      // THE REVEAL SERIAL, beside the version because the page needs BOTH and they answer different
      // questions: the version says the bytes moved, this says the human asked to be shown. A page acts on
      // this one going UP while it was watching (`web.ts`, `drawTabs`), never on its value.
      reveal: r.reveal,
      registered: true,
      player: appPlayer(`${id}/${r.id}`) !== null,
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
   * A `CLIENT_WS` socket is the RELAY CLIENT's own and joins as it opens. A CONVERSATION socket (`/session/<id>/ws`)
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
   * THE CLIENT SOCKETS THAT CAME DOWN THIS MACHINE'S RELAY LINK, which is the only thing the state frames need
   * to know (card t20261104-060017-0253). A relayed page is handed a state frame BY THE RELAY, once, for every
   * browser on that device; sending it from here as well would say one fact twice and pay a forwarded binary
   * frame for the privilege. A page on this machine hears it here, on the socket it already holds.
   *
   * IT IS READ AT THE UPGRADE AND NEVER AGAIN, because that is the one moment the request says which door the
   * socket came through (`auth.ts` `viaRelay`, the mark this process minted). A WebSocket is never reused, so
   * the set only ever holds live sockets - the same argument `sent` and `clientSent` are held to.
   */
  const relayed = new Set<WebSocket>();
  /**
   * WHAT EACH PAGE SOCKET HAS ALREADY BEEN TOLD, per session: the `rev` last sent for that id. An id that
   * is absent is one this socket was never told about, and an id that is still in here but not in the
   * projection is one that has GONE — which is the second reason this is a map of ids rather than one
   * string: a removal cannot be described by a row, so the comparison has to be able to say "and this one
   * is not there any more" (`gone` below).
   */

  /**
   * THE EPISODES OF THE DECISION LAYER, one for the process: the tick feeds it observations, it
   * answers with the notifications that are due. All of the rules live in `notify.ts`; this closure
   * only reads the machine and fires what the layer decides.
   */
  const states = new SessionStates();
  /**
   * NOTHING HERE READS A PAGE, and that is a decision with a card (t20261028-041748-2963): the tick used to keep a
   * per-socket "I am being looked at" timestamp, reported by the page every ten seconds and honoured for a TTL, and
   * that heartbeat is GONE from both ends. Whether a notification is redundant because the person is looking at
   * that very session is a question the SERVICE WORKER answers from a client it can see, and the machine asks
   * nobody anything: what it decides from is the three states, the grace and the dedupe.
   */
  /**
   * THE TICK'S NOTIFICATION HALF: observe every loaded session, let the decider decide, and push
   * what it decided. THE PUSH IS FIRE-AND-FORGET on purpose - a slow push service must not stall the
   * tick that drives every socket's frame - and its failures are one line each, because a phone that
   * did not get a push has no way to say so; the log is the only place the attempt exists.
   */
  /**
   * ONE CONTROL FRAME UP THE LINK, AND IT IS THE SAME BYTES A PAGE READS (card t20261104-060017-0253).
   *
   * WHAT REPLACED WHAT. Until today a machine said a session's state twice: the panel's binary diff frame
   * carried the new status word, and a `{"peer":"notify",...}` intent - with the session's NAME on it, and a
   * one-second grace in front of it - told the relay whether a person should be interrupted. The state is a
   * CONTROL FRAME now, sent once per transition, and this function is its only sender: the panel draws the dot
   * from it, and the relay hands it to the account when the machine put `notify` on it (`apps/loom-relay/
   * object.ts` `machineSaidState` - there is no gate on sockets any more). There is nothing left to debounce,
   * because a frame that says "now X" needs no guess
   * about whether it will hold - a state that heals a moment later produces the next frame.
   *
   * IT IS SENT TO TWO KINDS OF READER, AND THAT IS NOT A DUPLICATE. A page on THIS machine hears it on the
   * socket it already holds. A page on the RELAY does not get it from here at all: the relay's object receives
   * this one frame on the device socket and forwards it to its own browser sockets, which is why a status
   * change no longer costs a binary frame forwarded per page. `relayed` below is how the two sets are told
   * apart, and it is the difference between one frame and two.
   *
   * THE COST THAT IS STILL PAID, written down so it is not discovered: the sender is THIS process over the
   * socket THIS process holds, so a turn that ends and a process that dies immediately after leaves nobody to
   * say the state changed, and a phone is not told. A RELAY THAT INFERRED the state from the frames it carries
   * was considered and rejected twice: to infer "this turn is over" the object would have to know what it is
   * inferring from, which is one machine's conversation - the thing a relay that only gates on sockets cannot
   * read. There is no version of that inference that keeps the relay unable to spell a session.
   */
  const sendState = (id: string, at: Transition, was?: SessionState): void => {
    // THE BANNER RIDES WITH IT, when `bannerWords` says so (2026-11-04, the owner's decision on card
    // t20261104-060017-0253): `idle` and `parked` carry the session's name AS A TITLE and the state's own sentence
    // AS A BODY, `busy` and `closed` carry nothing (2026-11-12: two strings, because the edge may not read the state
    // word to pick a sentence - contract rule `notify-path-reads-no-state-words` - so a `parked` banner used to
    // arrive saying "A turn finished"). That decision is ONE function, on this side (`state.ts`), because it is a
    // fact about a conversation. The relay hands the two strings to the account for a banner and does nothing else
    // with them; `registry.row` is a summary build per transition - twice a turn at most, never a per-tick read.
    const frame = encodeStateFrame({
      ...at,
      notify: bannerWords(
        at.state,
        id,
        registry.row(id)?.title ?? "",
        was,
        registry.stalled(id)?.text,
      ),
    });
    const gone: WebSocket[] = [];
    for (const socket of clients) {
      if (socket.readyState !== WebSocket.OPEN) continue;
      // A RELAYED SOCKET HEARS THIS FRAME FROM THE RELAY, once, for every browser on that device: sending it
      // here as well would put the same fact on the wire twice and pay a forwarded binary frame for it.
      if (relayed.has(socket)) continue;
      // A WRITE THAT FAILS MEANS THIS SOCKET IS GONE (2026-11-12), the conclusion `loombot/relay.ts`
      // `connectionFor` draws for the relay seam: a throw here used to escape the loop and take the frames
      // to the OTHER page sockets with it. Collected, then closed, because closing inside the loop mutates the
      // set being walked.
      try {
        socket.send(frame);
      } catch {
        gone.push(socket);
      }
    }
    for (const socket of gone) {
      try {
        socket.close();
      } catch {
        // already gone; the close is a courtesy to the other end
      }
    }
    if (relay.state?.(frame) === true) return;
    // ONE LINE, AND ONLY FOR A MACHINE THAT HAS A LINK TO HAVE USED. A machine with no relay at all is not
    // failing to say anything - it has nobody to say it to - and a line per turn for that would be noise.
    if (relay.isOn()) {
      console.error("[loombot] state: no relay link to carry " + id + "'s state to a phone");
    }
  };

  /**
   * WHAT THIS SESSION'S STATE IS, AS THE FRAME THAT SAYS IT: the answer to a CONNECT and to an ask
   * (card t20261107-033909-4884, the owner's question of 2026-11-06: why is the state empty after connecting).
   *
   * WHY IT HAS TO EXIST. A `peer:"state"` frame is a TRANSITION and nothing else - `state.ts` SessionStates
   * answers `null` for the first observation of a session, because a process that comes up beside ten idle
   * sessions announces none of them - so a page that connects to a session which is ALREADY `parked` (or
   * `busy`, or `closed`) heard no word at all until something changed. That is the whole of the report: the
   * row was empty because NOTHING WAS EVER SENT, not because the row hid it. A snapshot is the same
   * vocabulary, the same encoder and the same observation, sent once to the socket that just arrived.
   *
   * NO `notify` ON IT, deliberately: a snapshot is an answer to a reader, and a banner is news. A word here
   * would ring somebody's phone every time a page was opened.
   *
   * `step` IS STILL THE ONE THAT RECORDS `since` - the instant the row reads is the instant a transition
   * would have carried. And when the step FINDS A TRANSITION (the state moved between the last tick and this
   * connect) it is announced as usual rather than swallowed, because a connect must not eat a change.
   */
  const stateSnapshot = (id: string): string | null => {
    if (!registry.sessions.has(id)) return null;
    // THE STATE IT CAME FROM, read BEFORE the step records the new one: `bannerWords` needs it to refuse a
    // banner for `idle -> parked` (one banner per turn, the owner's ruling of 2026-11-09).
    const was = states.snapshot(id)?.state;
    const moved = states.step(id, observationOf(id), Date.now());
    if (moved !== null) sendState(id, moved, was);
    const at = states.snapshot(id);
    if (at === undefined) return null;
    return encodeStateFrame({ session: id, state: at.state, since: at.since });
  };

  /**
   * THE TICK'S STATE HALF: observe every loaded session, ask `state.ts` whether the state CHANGED, and say so
   * once when it did.
   *
   * ONE FRAME PER TRANSITION AND NOTHING ELSE, which is what replaced the grace: `SessionStates` remembers the
   * word it last reported, so a tick that finds twenty sessions in the states they were already in sends
   * nothing at all. The first observation of a session is a baseline, and the row's own snapshot is where a
   * reader gets THAT one.
   */
  /**
   * WHAT THE TICK SEES ABOUT ONE SESSION, in ONE place: the transitions a panel is patched with and the
   * SNAPSHOT a connecting page is answered with are made of this same observation, so a page and a phone
   * cannot be told two different words about one session (card t20261107-033909-4884).
   */
  const observationOf = (id: string): Observation => {
    const agent = registry.sessions.get(id)?.agent;
    const root = agent?.rollout.root;
    // THE ROOT'S OWN WORD AND NOTHING BESIDE IT: `busy` was `agent.busy`, the lossy projection of this very status,
    // and a frame that carried both is what let one be believed over the other.
    return {
      status: agent ? root?.status ?? "idle" : "closed",
      stalled: registry.stalled(id) !== undefined,
    };
  };

  const stateTick = (now: number): void => {
    // NOBODY IS WATCHING, SO NOTHING IS OBSERVED (2026-11-09, card t20261109-144103-2ab2). This runs on the
    // same 250 ms tick as `pushClients`, whose own first line says the rule - but it was called BEFORE that
    // guard, so with no browser attached every session was still observed four times a second: `observationOf`
    // reads the notices file and scans the transcript. What a connecting page needs is not these observations
    // (its snapshot is `observationOf` taken at that moment) but the NEXT transition, which this still sends.
    // A READER IS EITHER A PAGE ON THIS MACHINE OR THE RELAY LINK (2026-11-09, the owner's bug: every time he
    // opened a browser he got ONE push notification). The guard used to be `clients.size === 0`, and that was
    // wrong in a way that is invisible from here: a state frame is also what the RELAY reads to decide whether to
    // notify (`apps/loom-relay/object.ts` `machineSaidState`), so skipping the tick while no local page was open
    // FROZE
    // `states` at yesterday's words - and the first tick after a page connected reported every session whose
    // state had moved in between as a TRANSITION. Each of those is a notification.
    if (clients.size === 0 && !relay.isOn()) return;
    for (const id of registry.sessions.keys()) {
      // THE STATE THIS ONE REPLACES, read before the step overwrites it - `bannerWords` refuses a banner for a
      // move between the two states a person acts on (`idle -> parked`), so the tick has to carry where it came from.
      const was = states.snapshot(id)?.state;
      const moved = states.step(id, observationOf(id), now);
      if (moved !== null) sendState(id, moved, was);
    }
    // AND THE STATES OF SESSIONS THAT ARE GONE: an id is never reused, so an entry whose session was deleted
    // can never move again - dropped here, or the map grows one entry forever.
    for (const id of states.ids) {
      if (!registry.sessions.has(id)) states.forget(id);
    }
  };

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
      // mid-append) made `registry.items` throw here, and loombot exited within 250ms of the file changing.
      // So the frame for one socket is built inside a try, the failure is SAID on stderr — once per socket
      // per distinct error, not four times a second — and the loop goes on to the next socket.
      let entry: Held;
      try {
        entry = frameFor(id);
      } catch (e) {
        const why = `[loombot] cannot draw session ${id}: ${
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
          `[loombot] cannot compress session ${id}: ${e instanceof Error ? e.message : String(e)}`,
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
    // AN EMPTY KEY IS A KEY (2026-11-09, card t20261109-144103-2ab2): it is what a session created and not
    // yet spoken in has, and what a closed session with no file has - and both are frames that cannot change
    // until the key stops being empty. Excluding it rebuilt the frame (projectRich over the transcript) on
    // every tick, four times a second, for nothing.
    if (at !== undefined && at.key === key) return at;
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
      // THE STATUS WORD AND `busy` ARE NOT IN THIS FRAME ANY MORE (card t20261104-060017-0253), and this is
      // the line the whole change is about: the tail is part of the frame's KEY (`frameFor` above), so a
      // status flip used to rebuild the frame, re-compress it and re-send it through the relay - a whole
      // conversation's worth of bytes to say one word, and the same word the state control frame was about to
      // say properly. What stays here is what the page DRAWS as content: the transcript itself, the queue, the
      // model, the agents, the token counts.
      //
      // `stalled` below stays, beside them, and it is content rather than state: it carries the FAILURE'S
      // WORDS (`registry.stalled`) that the card prints as the reason, and a stall always arrives with a new
      // notice in the transcript, so a frame is owed for it anyway. WHEN it began is not repeated there - the
      // state frame's `since` is the one clock, and `state === "parked"` is the one word that says it happened.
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
      // ledger for this loombot, so a reader learns what this process refused rather than what it refused here.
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
    // AND THE NOTIFICATIONS' TICK, on the same clock for the same reason the sockets are polled: the
    // transcript is the source of truth, and a decision made on anything else can disagree with it.
    stateTick(Date.now());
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
   * THE ONE NAME AN APP'S DATA HAS, under the app's own directory: `/session/<id>/app/<name>/__event`.
   *
   * IT IS NOT A FILE and cannot be one: `registered.ts` refuses the name at registration, so a lookup of
   * this path can never be a static answer and a static answer can never be this path.
   */
  const APP_CALL_PATH = "__event";

  /**
   * ONE APP'S OWN SOCKET — the app's SERVER, and the only participant that can answer a page.
   *
   * **THERE USED TO BE TWO KINDS OF SOCKET HERE AND THERE IS ONE** (card t20261024-022904-fb60). A
   * model-authored `app.js` opened `/ws?cred=<the page's token>` and loombot relayed between the two; an app is
   * FETCH-FIRST now, so a page's questions arrive as `POST __event` (the route below), and this file never
   * sees a page. What is left on this socket is the PLAYER: the channel server the owning agent mounts
   * (`app_mcp.ts`), holding `?player=<the credential registration handed back>`.
   *
   * AND THE PRESENCE CASCADE WENT WITH THE BROWSER SOCKETS. `browsers` existed to tell "the last page left"
   * from "the player dropped": loombot closed the player cleanly when the last browser went, and the app read
   * that close as "nobody is looking" (`channel.ts` set `watching` false and dialled straight back in). A
   * page is a request that arrives and is answered now, so there is no last one to notice and NOTHING IN
   * LOOMBOT'S BOOKKEEPING IS A BROWSER. What that costs is said where it lands: `viewers` is gone from the tab
   * projection, `watching()` no longer goes back to false, and no log line reports a departure. What it buys
   * is the thing the design exists for — an app's DATA and its BYTES take one carriage.
   *
   * It refereed one app until 2026-09-22, and the rule that came out of that still holds: no event name is
   * reserved, no rule lives here, and loombot reads no field of a frame but `reply`.
   */
  function appSocket(req: Request, id: string, name: string): Response {
    if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
    // Keyed by SESSION and name: two directories may each hold an app called `chess`, and one peer set for
    // both would relay one person's frames into the other's app.
    const key = `${id}/${name}`;
    const { socket, response } = Deno.upgradeWebSocket(req);
    // **THE UPGRADE IS THE ADMISSION, SO IT IS RECORDED HERE** — this is the one place an APP socket is
    // actually created, which is what makes "which admission let it in" answerable from the server's side
    // alone: no entry, no socket. The credential was compared by the caller; what this adds is the FACT of
    // the upgrade, with the door it came through and the app it speaks for. A session that no longer exists
    // answers 404 above and never reaches this line.
    noteAdmit({
      admission: "player-token",
      path: new URL(req.url).pathname,
      app: name,
      given: "player",
      why: "match",
    });
    const peers = appPeers.get(key) ?? new Set<WebSocket>();
    appPeers.set(key, peers);
    socket.onopen = () => {
      peers.add(socket);
      // **A SERVER IS HERE, so whatever the reap was about to decide is the wrong decision**: the fact that
      // it has been away is no longer true, and the timer it armed is cancelled rather than left to fire
      // into a live app (card t20261026-194612-b639).
      appGoneAt.delete(key);
      clearReap(key);
      // NOTHING IS SENT ON OPEN, because this process holds no app state to send. It greeted every socket
      // with a board until the referee moved out, and a channel announces itself with its own first frame
      // now — which the app's own rules answer in about a millisecond.
    };
    socket.onclose = () => {
      peers.delete(socket);
      // THE LAST ONE OUT STARTS THE CLOCK (`armReap`): a server that went away and did not come back is a
      // registration loombot must not keep, and this is the evidence rather than the guess. The Set is what
      // makes it correct for the one case that looks like a corpse and is not — a server redialling while
      // its old socket is still closing, which is two sockets for a moment and not a departure.
      if (peers.size === 0) {
        appGoneAt.set(key, Date.now());
        armReap(id, name, key);
      }
      // NOTHING IS TOLD AND NOTHING IS CLOSED. The channel dials straight back in (`channel.ts`), which is
      // what makes a restart of loombot or of the app invisible to a person; a page is not this socket's
      // business, and no count of them is kept anywhere.
    };
    socket.onmessage = (ev) => {
      let asked: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(ev.data));
        asked = typeof parsed === "object" && parsed !== null ? parsed : null;
      } catch {
        // NOT JSON IS NOT AN ANSWER: there is nobody to refuse it to, and inventing one here would be loombot
        // speaking an app's vocabulary.
        asked = null;
      }
      // **A FRAME FROM THE APP IS AN ANSWER OR IT IS A PUSH.** AN ANSWER carries a `reply` this process
      // minted for a POST that is waiting (`app_channel.ts` `appCall`): it goes to that request and to
      // nothing else, because the page that asked is the only page entitled to it. A PUSH is
      // `tools.<app>.send(...)` or a rule asking the agent — nothing is waiting, and what a page gets
      // instead is ONE WORD, "this app changed", which is what makes it read again (`CLIENT_EVENT_APP`).
      if (asked !== null && appAnswered(key, asked)) return;
      // **THE PUSH NAMES THE PARTS IT CHANGED, AND THIS PROCESS CARRIES THE NAMES** (card
      // t20261024-061052-2740). Nothing is compared or remembered here: the names are the app's, the map of
      // what a page has drawn is the page's, and a middle that kept its own idea of either would be a
      // second state to get out of step. `partNames` only refuses a shape a page could not read.
      const parts = partNames(asked?.parts);
      // AND THE APP'S NUMBER, when it keeps one: the page holds the number its own ANSWER carried, so a
      // push that is not newer is the echo of a change it has already drawn and costs it nothing. This
      // process does not compare them — it has no idea what a page holds (`app_channel.ts` `partNames`).
      const rev = typeof asked?.rev === "number" && Number.isFinite(asked.rev) ? asked.rev : null;
      for (const [sock, on] of sockets) {
        if (on !== id || sock.readyState !== WebSocket.OPEN) continue;
        sock.send(JSON.stringify({
          event: CLIENT_EVENT_APP,
          app: name,
          ...(rev === null ? {} : { rev }),
          ...(parts === null ? {} : { parts }),
        }));
      }
    };
    return response;
  }

  /**
   * **THE REAP** (card t20261026-194612-b639): loombot must not keep an app's name for a server that is gone.
   *
   * Ruling 2 is "an app lives exactly as long as its MCP", and until now it was implemented in one place
   * only — `RegisteredApps.serverGone`, called by the HARNESS when it stops a server. That makes loombot's
   * belief about who is alive a function of somebody else's bookkeeping, and a registration outlives its
   * server the moment the two disagree: SIGTERM'd mid-unregister, the process gone, the name held until a
   * loombot restart. The app's own socket is the evidence loombot can see for itself.
   *
   * So: when the last server socket for an app closes, note WHEN and give it `APP_REAP_MS` to come back. A
   * redial cancels; a re-registration in the meantime makes the old registration not a corpse (see
   * `RegisteredApps.corpse`, where the three conditions live); anything else is a dead server's
   * registration and goes, which is what frees the name for the next one.
   *
   * THE TIMER IS UNREF'D, deliberately: a pending reap must never hold loombot's process open, and a stop
   * that has just killed every app is exactly when one is pending.
   */
  const appGoneAt = new Map<string, number>();
  const reaps = new Map<string, ReturnType<typeof setTimeout>>();

  function clearReap(key: string): void {
    const timer = reaps.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    reaps.delete(key);
  }

  /** A server went away: say WHEN, and give it the bound to come back in. */
  function armReap(sessionId: string, id: string, key: string): void {
    clearReap(key);
    const bound = opts.appReapMs ?? APP_REAP_MS;
    const timer = setTimeout(() => {
      reaps.delete(key);
      // **THE ONLY QUESTION IS WHETHER IT IS A CORPSE**, and `corpse` re-reads the clock AND the live peer
      // set rather than trusting the two lines of reasoning that armed this timer: a redial that arrived
      // while the timer was queued is a live server, and its registration stays.
      const corpse = registry.registered.corpse(sessionId, id);
      appGoneAt.delete(key);
      if (!corpse || !registry.registered.drop(sessionId, id)) return;
      // SAID ONCE, because a registration leaving without anybody asking is the shape of a bug: an operator
      // reading loombot's log must be able to tell this from "the agent stopped it".
      console.error(
        '[loombot] app: dropped "' + id + '" of session ' + sessionId +
          " — its server's socket closed and nothing re-registered or reconnected in " + bound +
          "ms",
      );
    }, bound);
    Deno.unrefTimer(timer);
    reaps.set(key, timer);
  }

  /**
   * **WHAT THIS FILE KNOWS ABOUT AN APP'S OWN SOCKET, HANDED TO THE REGISTRY** (`registered.ts`
   * `AppChannels`): the peer sets are this file's bookkeeping, so the registry asks rather than keeping a
   * second idea of who is connected.
   */
  registry.registered.channels = {
    live: (sessionId, id) => appPlayer(sessionId + "/" + id) !== null,
    wentAwayAt: (sessionId, id) => appGoneAt.get(sessionId + "/" + id),
  };

  /**
   * THE PORT THIS SERVER IS ACTUALLY ON, which is the port its identity is derived from - so `/apis/server`
   * cannot report a number this server does not serve on. The argument is the real port in every path that
   * matters (`loombot/serve.ts` binds what it was told); it is `0` only for a caller that let the runtime
   * choose, which is how a test starts a server, and there the bound address is the answer.
   */
  const servedOn = (): number => {
    const addr = server.addr;
    return "port" in addr ? addr.port : port;
  };
  const server = Deno.serve({ hostname, port }, async (req, info) => {
    const url = new URL(req.url);
    const path = url.pathname;
    // A PATH THAT DOES NOT DECODE is refused here, once, rather than thrown out of whichever route's
    // `decodeURIComponent` met it first: measured, `/session/%E0/stop`, `/delete`, `/apps`, `/ws` and `/upload`
    // were each a 500 with a URIError stack on loombot's stderr. Checking the WHOLE path covers every segment,
    // because an escape cannot span a `/`.
    try {
      decodeURIComponent(path);
    } catch {
      return new Response("malformed percent-escape in the path", { status: 400 });
    }

    // **THE PEER, READ ONCE PER REQUEST.** ONE route turns on it now: `/apis/server`, which answers loopback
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
    // nobody declared is the DNS-rebinding shape (`tracking:loombot-checks-no-origin-or-host`, gap 3) and from
    // inside it looks EXACTLY like a local one: a rebinding page is on loopback and a browser adds no proxy
    // header of its own. Those two routes are gone, and the duplication went with them.
    const misnamed = originAndHostRefusal(req, opts.publicHosts ?? []);

    // **THE CONNECT PAGE IS THE ONE ROUTE ABOVE THE GUARD**, because it is the way in: a person who has a
    // code needs somewhere to use it, and guarding the form would mean guarding the door with
    // itself. It reads one from a body and does nothing else - no listing, no session, nothing worth reaching
    // unauthenticated for its own sake - and it never echoes back what was typed. See `pairingRoute`.
    // **IT USED TO BE TWO ROUTES, and the second one is gone** (2026-10-05): `POST /pair` minted a code as
    // JSON for any caller this machine considered local. A code is shown on loombot's own terminal now
    // (`serve.ts`), which is the one sink a remote caller cannot read - and the page below may CAUSE that
    // showing without ever minting a different code.
    // **IT IS THE ONLY NAME THE DOOR HAS** (`PAIRING_PREFIX`). A second name would be a second route the
    // guard has to exempt, which is exactly what the one-prefix rule exists to make impossible.

    // **THE DOOR'S THREE EXCHANGES, UNDER THE SAME PREFIX** (`loom-hq/docs/remote-access.md` 7.4d). Above the guard
    // for the reason the page is: they ARE how a caller becomes authenticated. Nothing here lists anything,
    // nothing here reads the workspace, and the only credential that crosses them is a code (one use, minted
    // on loombot's own terminal) or a signature over a nonce issued here a minute ago.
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
        // **THE PAGE'S OWN ASK** (2026-11-08, `auth.ts` `codeRoute`): what a browser sends when it could not
        // sign itself in, which is the ONLY request in this flow that knows the answer the door cannot read.
        // Under the same prefix for the same reason as the three above - it is how a caller becomes
        // authenticated, so it cannot be behind the guard - and it needs none of `world`: no credential is
        // presented, and what it buys is a line on this machine's terminal.
        case "/code":
          return codeRoute(() => opts.showPairCode?.());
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
      // **THE TWO FACTS A SHOWING TURNS ON, read once here** (2026-10-21, card t20261021-003315-7b45;
      // rewritten 2026-11-08): whether this request was SENT to the door - it carries a `next`, which only
      // the guard's `toPairing` and the panel's `leaveForDoor` write - and whether THIS BROWSER already has
      // a device here, which is exactly `held`, because `deviceOf` answers only a LIVE one.
      // **WHY IT IS NOT `held` ALONE** (2026-11-08, Xiaohu, twice: a code printed on a paired machine). A
      // session cookie is `Max-Age=900` and an ABSOLUTE fifteen minutes (`sessions.ts` `SESSION_TTL_MS`, and
      // `verify` refuses rather than extends), so a browser idle for a quarter of an hour arrives here with a
      // cookie the table has already expired - while its DEVICE KEY sits in its own IndexedDB where no cookie
      // expiry reaches. That browser is not a stranger: the page signs it back in with no input at all
      // (`client/device.js` `signIn`) and lands on `next`. The six digits this branch printed on the way were
      // the only part of that journey nobody used.
      // AND `held` CANNOT TELL IT FROM THE PERSON WHO CLEARED SITE DATA, which is the caller the 2026-10-21
      // correction exists to keep working. It must not try: the key never travels on a navigation, so from
      // inside one request the two are identical. What the page knows AFTER TRYING is the answer - so a
      // request that was SENT here is shown nothing at this point, and asks for a code itself (`/pairing/code`
      // below) if its sign-in fails. `pairDoor` is that rule; `why` is its words for the branch it took.
      // The code stays safe either way: `pair_code.ts` mints one for the LOCAL peer only, so a stranger on
      // the network cannot read it.
      const sent = url.searchParams.get("next") !== null;
      const { show, why } = pairDoor({ browserKnown: held !== undefined, sentHere: sent });
      // **AND THE LINE SAYS SO WHEN NOTHING IS SHOWN - AND WHICH REASON IT WAS.** A page with no code behind
      // it is exactly the state that took an investigation, and the condition that used to stand here
      // (`held === undefined && !show`) could never be true: `show` was `held === undefined`, so `!show` was
      // `held !== undefined`, and the two could not hold at once. The line therefore never named a reason at
      // all, and the words it would have used described a rule already retired. `why` is `pairDoor`'s own
      // sentence for the branch it took, so a later reader of this log can tell a paired browser sent in from
      // one that was sent here and has not asked yet.
      console.error(`[loombot] GET ${PAIRING_PREFIX}: ${whoAsked(req, held)}` + why);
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
      // person this line exists for. A stranger that was SENT here is the one caller shown nothing at this
      // point, for the reason above - and it is not turned away: its page asks the moment a sign-in fails.
      //
      // **NOTHING THE CALLER CAN READ DEPENDS ON IT**, and since 2026-11-08 that has one exception, named
      // rather than glossed: the script IS told whether a code is behind the box (`showed`), because it has to
      // know whether to ask for one. The CODE never travels to the caller - it goes to a terminal, the body is
      // the same markup either way, and a caller who is not at this machine gets nothing it can read. The
      // terminal check is `main`'s - this file is HANDED the call rather than reading stdout itself
      // (`serve.ts` passes `showPairCode`), so there is one decision and one printer.
      //
      // **AND THE PAGE IS SERVED EITHER WAY; ONLY THE SHOWING IS DECIDED** (2026-10-21, card
      // t20261021-003315-7b45). This branch is reached by callers that look identical from inside a single
      // request and are not: a PERSON at the door; a browser that was paired until this process restarted (the
      // session table is memory, `sessions.ts`); and one whose session merely expired. The last two are
      // strangers to `held` and hold a device key. The page is the same bytes for all three, `show` is false
      // for the two sent here, and their own script signs the device back in and continues to `next` - so the
      // six digits would be a five-minute way in nobody is there to type. When that sign-in fails, the page
      // asks for the code (`codeRoute`) and the digits appear then, which is the caller that does need them.
      const page = await pairingRoute(req, show);
      if (show) opts.showPairCode?.();
      return page;
    }
    // **WHO HOLDS THIS PORT** — one field, for exactly one caller: another loombot that has just failed to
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
    // **WHAT THIS LOOMBOT CAN DO** — the one route that must answer ACROSS THE NETWORK.
    //
    // THE CONTRAST WITH `/apis/server` BELOW IS THE WHOLE ARGUMENT FOR HAVING BOTH: that one answers LOOPBACK
    // ONLY and 404s for anyone else, because a directory path is this machine's business; this one is the
    // opposite, because the caller that needs it holds NO COOKIE and may never hold one — a loombot too old to
    // bind must still be readable.
    //
    // **NO CLIENT IN THIS TREE READS IT TODAY** (measured 2026-10-17: `tests/loombot_version_test.ts` is its
    // only caller). The reader it was written for is a client served from the EDGE rather than by this
    // machine, and the one that used to do it went with the old path; the route is not dead for that —
    // `loombot/version.ts` is the contract the next edge-served client tests itself against.
    // `loombot/version.ts` carries the rest: why names and not version numbers, and what each name promises.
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

    if (path === "/apis/server" && req.method === "GET") {
      // LOOPBACK GETS ALL OF IT, AND EVERYONE ELSE GETS THE ONE FIELD THAT IS NOT THIS MACHINE'S OWN
      // BUSINESS. `scope` IS the directory this loombot was started in, and the argument one route above
      // says why that stays here: a directory path is this machine's business. The HOSTNAME is not - it
      // is the answer to "which loombot am I looking at", which is exactly what the reader of a client's
      // document on the other side of the relay needs, and that reader has no cookie and never will.
      //
      // SO THIS ROUTE KEEPS ITS PROPERTY (it says which loombot this is) AND ITS BOUNDARY (a directory is
      // for this machine). `build` and `run.ts` both read it, and a stranger still learns nothing.
      const here = isLoopback(peer);
      // **"WHICH SERVER IS THIS" AND "IS ITS LINK ALIVE", IN ONE ANSWER** (2026-11-10, card
      // t20261110-214539-c416). The id used to be unavailable anywhere a person could read it, and the link's
      // health not at all: on 2026-11-09 the machine went unreachable after a relay deploy and the only answer
      // any tool had was "restart it". `server` is the identity it DIALS AS (the key plus this port) and the
      // port it serves on; `relay` is the link's own state machine - the state, the consecutive failures and
      // the instant the state began (`relay/protocol.ts` `Reconnect`).
      //
      // WHAT A STRANGER GETS IS `server` AND NOTHING ELSE, and the line between the two fields is the same
      // one `scope` and `hostname` already draw: an id and a port are facts of the address a person pastes
      // (`/server/<id>/device`) and of the socket in front of them, while HOW THIS MACHINE'S LINK IS DOING is
      // this
      // machine's business. `server.id` is null until this workdir has been bound, which is honest - there is
      // no identity to report yet.
      const link = relay.link?.() ?? null;
      return Response.json({
        loombot: true,
        version: VERSION,
        hostname: Deno.hostname(),
        ...(here ? { scope } : {}),
        server: { id: (await relay.identity?.()) ?? null, port: servedOn() },
        ...(here ? { relay: link } : {}),
      });
    }

    // **THE PALETTE, PUBLISHED** — the one line an app needs to look like loombot instead of guessing:
    // a link element in its head pointing at /theme.css. Same origin as the app's own assets, so it
    // resolves both inside the panel's iframe and in a standalone tab opened from the URL workers.viewer.show() returns.
    //
    // ABOVE THE COOKIE GUARD on purpose. A colour is not a secret (the connect page below is built from the
    // same string and is served to anyone who asks), it must arrive before first paint rather than after a
    // session is established, and a stylesheet that 401s would leave an app page looking broken in exactly
    // the state where a person is least able to tell why. shared/theme.ts has the rest of the argument.
    if (path === "/theme.css" && req.method === "GET") {
      // **THE SAME POLICY AS EVERY ASSET** (2026-12-12, card d2a8): this answered `no-store`, so a browser kept
      // no copy at all and re-downloaded the sheet on every navigation, an app page inside the panel's frame
      // included. A stable name with the content hash as its validator costs one 304 and nothing else.
      return compressResponse(
        req,
        cacheable(THEME.text, "text/css; charset=utf-8", THEME.hash, req),
      );
    }
    // **AND THE MODULE AN APP PAGE IMPORTS** (2026-12-11, card 89b0): `/loom.js` is loom's components - the same
    // file the panel imports, bundled as ESM with its exports kept - at a fixed name for the reason `/theme.css`
    // has one: an app page is bytes loom did not build, so it can never name a hash, and without this it had to
    // carry its own copy of the code that draws `.block`. Same door as `/theme.css` (no session, no credential):
    // a page needs it before it can draw anything.
    if (path === "/loom.js" && req.method === "GET") {
      // The same policy, for the same reason: a stable name an app page imports, and `no-store` made every
      // navigation fetch 2,542 bytes that had not changed (2026-12-12, card d2a8).
      return compressResponse(
        req,
        cacheable(LOOM.text, "text/javascript; charset=utf-8", LOOM.hash, req),
      );
    }

    // **NO ICON, AND NO 401 EITHER.** Every page loombot serves now DECLARES its icon in the head, so a browser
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
    // page and its three exchanges, then `/apis/version`, `/apis/server`, `/theme.css` and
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
    // only thing it could have presented through the guard below is the loombot token — a credential for
    // EVERY session, handed to something whose whole job is one app. So it presents that app's own
    // secret instead: the one loombot MINTED when the app registered and handed back in the response,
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
    const appWs = path.match(/^\/session\/([^/]+)\/app\/([^/]+)\/ws$/);
    if (appWs && url.searchParams.has("player")) {
      const sessionId = decodeURIComponent(appWs[1]);
      const name = decodeURIComponent(appWs[2]);
      const given = url.searchParams.get("player") ?? "";
      // ONE COMPARISON, against the credential loombot MINTED for this registration and wrote nowhere. It
      // checked `.player` in the app directory when none matched, until the scan went on 2026-09-24: a
      // directory with a `.player` in it could then speak for the channel of an app it has no process
      // behind, which is the second answer to "what app is this" that deletion removes.
      const how = registry.registered.verdict(sessionId, name, given);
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
      return appSocket(req, sessionId, name);
    }

    // **THE PAGE'S OWN TOKEN IS GONE, AND THIS IS WHERE THE BRANCH THAT CHECKED IT WAS** (card
    // t20261024-022904-fb60). `?cred` was minted per registration and spliced into the `index.html` loombot
    // serves, so a page could admit itself to its own SOCKET. A page has no socket: its data is `POST
    // __event` under its own address, carried by the same session cookie as every other request a browser
    // makes, and by the service worker at the edge when the app is published. loombot mints nothing for a
    // page and splices nothing into an app's bytes for one, so a request presenting `?cred` presents
    // nothing: it falls through to the refusal below with every other uncredentialled socket.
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
    // opens, not an app's (`/session/<id>/app/<name>/ws` belongs to ONE DISPLAY OF ONE APP, and a client that is
    // not looking at that app has no such socket at all) and not a session's (`/session/<id>/ws` is one page's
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
    // two events, and the consequence of each is readable from the frame itself or from the snapshot beside it.
    //
    //   {"event":"sessions"}   the list moved — one opened, closed, was renamed, or a row's status changed.
    //                          THE FRAME CARRIES THE ROWS THAT MOVED AND THE IDS THAT ARE GONE (`pushClients`
    //                          below, 2026-10-22), so a status flip costs no read; a bare name is NOT one of
    //                          the shapes this server sends, and since 2026-10-30 the page re-reads nothing
    //                          for one (`client/conversation.js`). The whole list is `GET /apis/sessions`.
    //   {"event":"provider"}   the model configuration changed. The snapshot is `GET /apis/provider`.
    //
    // AND NOTHING ELSE, IN EITHER DIRECTION. Down: no OTHER event carries state, for the reason above. Up: this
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
        // AND IT IS ALWAYS RELAYED: the guard above admits this socket only with the mark the relay's door
        // writes, so a state frame here would be a second copy of the one the relay forwards.
        relayed.add(socket);
        // THE STATE IT IS ABOUT TO READ ITSELF, recorded as already sent: the client takes its own snapshot
        // when its socket opens, so the first thing it hears is a CHANGE and never an echo of the state it
        // just fetched.
        clientSent.set(socket, clientProjection(null));
      };
      socket.onclose = () => {
        clients.delete(socket);
        relayed.delete(socket);
        clientSent.delete(socket);
      };
      socket.onmessage = () => {};
      return response;
    }

    // **THE SECOND DOOR, AND IT IS LOOMBOT'S OWN** (`auth.ts` `viaRelay`). A request that came down this
    // machine's relay link is a person's phone: the relay's edge admitted it only against an account-signed
    // client lease for this device, and the mark it carries was written by THIS process's own door, after
    // the wire's version of the header - if any - was dropped (`relay/door.ts`). Nothing here re-checks a
    // credential, because the edge already did and this end has no account key to check one with.
    //
    // THE LOCAL DOOR IS UNTOUCHED: a browser on this machine cannot carry the mark, so it meets exactly the
    // guard it always did. `check` still runs first and unconditionally, so a phone that ALSO holds a
    // session is a device being seen, as before.
    // **THE PAGE ASSETS ARE OUTSIDE THE DOOR, AND THAT IS THE OWNER'S DECISION** (2026-12-11, card 5a4f).
    //
    // The door exists so that nobody USES this daemon without pairing; it was never how the front end's own code
    // was kept secret, and it could not be: loom is a public AGPL repository and every byte under `/assets/` is a
    // build output of it. What the exemption buys is UNIFORMITY - every page, including the one a person meets
    // before having a session, links its sheets and its script the same way (`/assets/<name>.<hash>.<ext>`),
    // instead of the pairing page inlining a `<style>` because it alone could not reach a file.
    //
    // WHAT IT COSTS, SAID PLAINLY: anyone who can reach this host can READ the panel's client code without
    // pairing. They cannot DO anything with it - every route that touches a session, a file, a conversation or a
    // machine is still behind the guard below, and this handler can answer only bytes out of the build artifact.
    //
    // THE LINE THIS MUST KEEP: a name under `ASSET_PREFIX` is ALWAYS a build output and NEVER data. There is no
    // path from here to a session, a transcript or a file on disk: `assetResponse` is a Map lookup whose key is
    // the request path, and no key is ever computed from anything a caller sends.

    if (req.method === "GET" && path.startsWith(ASSET_PREFIX)) {
      // THE PAGE'S SCRIPT AND STYLE, which are the largest things loombot sends - 81,625 characters of
      // session script, and 273,596 more for the maths renderer, a file of its own since 2026-10-14.
      // A file is cached for a year under a URL that carries a
      // hash of its bytes, so this is paid once per browser, and the 'vary' that comes with it is what stops a
      // cache handing the encoded copy to a client that cannot read it ('compress.ts').
      return compressResponse(
        req,
        assetResponse(path, req) ?? new Response("not found", { status: 404 }),
      );
    }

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
      console.error(`[loombot] 303 ${oneLine(path)} -> ${PAIRING_PREFIX} (next=${oneLine(next)})`);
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
    // Phase 2, 2026-10-17): the route KEEPS the meaning it has here — the machine's loombot goes away — because
    // a path that cannot name a session cannot be about one, and what put it in the client's inventory is the
    // close button the OLD page already has (`client/panel.js`: `POST /apis/close`, no body). The client's own page
    // draws no control for it at all (Phase 1b: the list, the model, and opening a session, and nothing more),
    // and this paragraph exists so the next reader stops re-deriving the route's meaning from a prose summary
    // that calls the same path "closing a session".
    //
    // IT IS A CLOSE AND NOT A RESTART. Nothing inside loombot restarts anything; what brings it back is
    // OUTSIDE it — a shell loop, launchd, systemd (`loom-hq/docs/runner.md` carries the one-liner) — which is what
    // makes this the simple version: no re-exec, no supervisor detection, and no bind-retry against a
    // predecessor that has not released the port.
    //
    // THE EXIT IS THE CTRL-C PATH, not a second shutdown. `opts.close` is the function `main` binds to
    // SIGINT and SIGTERM (`loombot/serve.ts`), so a close flushes every session's traces and cascades the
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

    // **THE CHATGPT SIGN-IN: one path, two verbs, and it also STARTS A PROCESS** (2026-11-06). Behind the
    // guard above for the model's reason and one of its own: `GET` names a path on this machine and says what
    // a sign-in is worth (a plan, an expiry), and `POST` runs `codex login` here - so an unauthenticated caller
    // who could press it would be able to make this machine open a browser flow. It is in the list below for
    // the reason the model's four are: a path that is not spelled out here is dead.
    if (path === CODEX_SIGNIN_PATH) {
      // AWAITED: the answer ends in `codex login status`, which is a process (47 ms measured) - the one fact
      // in this module that is not a `stat`.
      const answered = await codexSignIn(req, url);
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
    // `/apis/devices`, `/apis/server`), it is a fact about THIS MACHINE rather than about one session, and
    // it is behind the guard below/above with those three because a caller without a session on this
    // machine must not be able to flip a switch about what leaves it. THE VERB IS THE DIFFERENCE and not a
    // second address: on and off are one field of one record, unlike the devices' three acts on a set.
    //
    // IT IS THE MACHINE'S OWN RECORD AND THE EDGE REACHES IT ANYWAY, which is the whole point of the sheet
    // carrying the section: on the RELAY CLIENT `client/platform.js`'s `send` goes down the tunnel, so the
    // same fetch from a phone arrives HERE - at the loombot that phone is connected to, in the workdir that
    // loombot was started in. Nothing about the route changes on that path; what changes is who is asking.
    if (path === "/apis/consent") {
      const answered = await consentApi(req, opts.scope);
      if (answered) return compressResponse(req, answered);
    }

    // **THE ACCOUNT: this machine binds, and unbinds again** (Xiaohu, 2026-10-12; the words are his, 2026-10-15). TWO FORM POSTS, and
    // both of them END IN A 303, because the browser that pressed a button is NAVIGATING rather than
    // fetching - which is why neither verb needs a line of JavaScript in the panel.
    //
    // BEHIND THE GUARD, with the model's routes and the devices' and for the same reason: whoever presses
    // Bind already holds a session on THIS loombot - a pairing code is how it was obtained
    // (loom-hq/docs/remote-access.md 7.4d) - and a bind offered to a caller with no session would add this machine to
    // an account on a stranger's behalf. Unbind is the same argument backwards, and it is why THAT one is
    // guarded too: the act that makes an account let go of a machine is not one to hand a stranger either.
    if (path === "/apis/account/bind" && req.method === "POST") {
      // ALREADY SIGNED IN IS A 303 AND NOTHING ELSE. Asking for a second code would redeem it into a SECOND
      // device row for one machine, and the list a phone reads would then say this machine is attached twice.
      // **AND IT IS 303 ONLY WHEN THE CREDENTIAL ON FILE IS *THIS* SERVER'S** (2026-11-11, card
      // t20261110-214539-c416). The file's existence was the whole question, and it is not: since the id is
      // `H(key, port)`, a credential written for another port - or written before the port was part of the
      // identity - names a server this machine no longer is. The press then answered "you are bound", the
      // panel kept saying so, and THE ACCOUNT KEPT A ROW FOR A SERVER NOTHING DIALLED AS: every phone ticket
      // issued for that row reached a relay with no machine behind it ("no machine is connected to the relay
      // for this credential"), and there was no press in the product that could replace the row - a re-bind
      // was answered with this same 303. Measured on the owner's machine, 2026-11-10: it DIALS as bcb973...
      // and the account holds ac4b9d..., so `我重新bind也连不上` was true.
      //
      // SO THE QUESTION IS THE IDENTITY, asked of the ONE reader the dial and `/apis/server` use
      // (`serverIdHere`), with the port the socket is really on. A disagreement is not an error and not a
      // refusal: it is the state a re-bind is FOR, so the press continues into the mint/claim below and the
      // approval overwrites the stale credential with the answer for THIS server.
      const held = await readAccount({ scope: opts.scope, origin: accountsAt });
      if (held !== null) {
        const mine = await serverIdHere(opts.scope, servedOn());
        if (mine === null || mine === held.deviceId) return seeOther("/");
        console.error(
          "[loombot] account: the credential on file is for server " + held.deviceId +
            " and this server on port " + servedOn() + " is " + mine +
            " - binding this one (the account lists both until the old row is removed)",
        );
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
          // THE PORT THIS SERVER SERVES ON: the id minted here is this server's, and the panel is the one
          // Bind path that has the number at hand (2026-11-10). A section minted for another port would be
          // refused by name at dial time, so this is not a default but the fact.
          port: servedOn(),
          log: (line) => console.error("[loombot] account: " + line),
        })).deviceKey;
      } catch (e) {
        if (!(e instanceof ConfigError)) throw e;
        return new Response(
          "loombot cannot bind this workdir: " + e.message,
          { status: 409, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      let code: DeviceCode;
      try {
        code = await requestDeviceCode({
          origin: accountsAt,
          name: Deno.hostname(),
          deviceKey,
          port: servedOn(),
        });
      } catch (e) {
        return new Response(
          "the account service would not start a bind: " +
            (e instanceof Error ? e.message : String(e)),
          { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } },
        );
      }
      // WHAT GOES IN THE LOG IS NOTHING A STRANGER COULD USE: a device id, which the account page itself
      // prints - and never the six digits or the polling secret. loombot's stderr IS its log, and a code in a
      // log is a code somebody else can type.
      console.error(
        "[loombot] account: a bind for device " + code.deviceId +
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
      // ① THE ACCOUNT IS TOLD FIRST, AND THIS TIME ITS ANSWER IS THE ANSWER. `POST /apis/devices/<id>/revoke` is
      // the one revocation switch the service has, and it takes a MACHINE'S OWN device session as well as the
      // account's cookie (`account` `flow.ts` `revokeMachine`): a device session may revoke exactly the
      // device it is for and nothing else, which is precisely "unbind this machine". Measured against the
      // deployed service on 2026-10-21, by posting that path with a device's own token (`account.ts`
      // `revokeSelf`), which is also where the `/apis` that used to be in front of it is written down: loombot's
      // own routes live under `/apis` and the account's do not.
      //
      // UNBIND IS NOT BEST EFFORT, AND THAT IS WHERE IT PARTS COMPANY WITH THE SIGN-OUT IT REPLACES.
      // Forgetting a credential is a LOCAL act, and it is right to do it with the account service down.
      // Unbinding is an ACCOUNT act: a button that said "unbound" while the account still listed this machine
      // would be the one thing this panel must not do - a control that quietly does less than it says. So a
      // refusal is REPORTED, in the account's own words, and not one thing here changes: the credential stays,
      // the link keeps running, and the line goes on saying "bound to loom: <account>", which is still true.
      const account = await readAccount({ scope: opts.scope, origin: accountsAt });
      if (account !== null) {
        const told = await revokeSelf({ account, relayPath: relayPathOf(opts.scope) });
        if ("reason" in told) {
          // **AND WHEN THE ACCOUNT HAS NO SUCH MACHINE, THE ADVICE BELOW IS A DEAD END** (2026-10-21, measured
          // on a live loombot). Revoking a machine from the account page is what removes it from that page's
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
        console.error("[loombot] account: unbound at the account");
      }
      // ② THE CREDENTIAL GOES, AND ③ THE LEASE WITH IT. A lease outlives the session it came from: the next
      // start would find no account to renew with, and `startRelay` would dial on a lease still valid for up
      // to a day - a machine that unbound, and is still reachable (2026-10-12, the reason this step is here at
      // all). BOTH LIVE IN THIS WORKDIR - `<scope>/.loom/account.json` and `<scope>/.loom/lease.json` beside it
      // - and each carries the stack it belongs to, so what goes is this stack's pair and never another's: a
      // dev unbind leaves a prod credential and a prod lease exactly as it found them, and there is NOTHING
      // ELSE HERE TO GO: the machine-level single slot (`~/.loom/account.json`) has not been read by anything
      // since 2026-10-30 (`account.ts` `readAccount` says so), so an unbind has no second copy to retire.
      await forgetAccount({ scope: opts.scope, origin: accountsAt });
      console.error("[loombot] account: this machine is unbound, and its credential is gone");
      // ④ THE LINK STOPS - OUTSIDE the `if`, because a link with no session behind it is exactly what an
      // unbind must not leave running - and ⑤ the person lands where the answer is: `/`, which now renders
      // unbound (the words come from `accountBlock`, off the same session file and this same box).
      relay.stop();
      return seeOther("/");
    }

    // **TURN REMOTE ACCESS BACK ON** (the owner, 2026-11-24: signed in and offline is a state with a press).
    //
    // WHY THIS IS NOT BIND: a machine that is already bound answered `POST /apis/account/bind` with a 303 and
    // nothing else — a second device code would redeem a SECOND row for one machine — so the one press the
    // panel could offer a machine whose link had died was the one press guaranteed to change nothing. What
    // that machine needs is the thing a sign-in does at the END of a bind: re-read the lease and dial
    // (`serve.ts` `relayBox.start`, which is idempotent for a link that is up and re-reads everything for one
    // that never dialled). Nothing about the account changes here, which is why it needs no call to it.
    if (path === "/apis/account/relay" && req.method === "POST") {
      await relay.start();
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
      // WITH THE STATE, and for the reader that has no socket: a page's first paint and this read are where the
      // panel gets the dots it did not see a frame for (`withStates`).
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
      // deploying loombot under a live tab must not swallow its first message. The new page asks for `hold` and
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
    // THE TABS: GET /session/<id>/apps — the apps REGISTERED with this session, and who is on each channel.
    //
    // A projection of the registrations plus the live peer sets, with nothing kept between requests: an
    // app is an MCP server that handed loombot its bytes, so `startWorker.mcp` is how one appears and
    // stopping that server is how one goes. NO DIRECTORY IS A TAB: one nobody is running is exactly the
    // tab that opens onto a live-looking page with nothing behind it.
    //
    // `player` is here, and NOT because a tab prints it: since 2026-10-20 the strip draws ONE dot with two
    // states — the app's channel is up or it is not — and no words at all, because "player gone" and "no
    // player" were loom's own bookkeeping on a tab. The FACT stays because it is load-bearing elsewhere,
    // and it is why this is a projection of the LIVE peers: a page's POST is answered by the player socket
    // or not at all. **`viewers` IS DELETED WITH THE BROWSER SOCKETS** (card t20261024-022904-fb60) — a
    // page is a request, and nothing in this process counts them.
    const appsMatch = path.match(/^\/session\/([^/]+)\/apps$/);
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
    // A GENERATED APP, per session: /session/<id>/app/<name> and its files, out of the registration this session
    // holds (`registered.ts`) and out of nothing else. The id is in the URL because two directories may
    // each hold an app of one name, and because a registration belongs to ONE session's agent.
    //
    // The bytes are IN MEMORY, which is what makes them impossible to drift from the process that answers
    // the page's socket: nothing reads `<dir>/.loom/apps/<name>/<file>` per request.
    //
    // The auth check above covers these, which is the reason it lives there and not at each route.
    const appMatch = path.match(/^\/session\/([^/]+)\/app\/([^/]+)(?:\/(.*))?$/);
    if (appMatch) {
      const id = decodeURIComponent(appMatch[1]);
      const name = decodeURIComponent(appMatch[2]);
      const rest = appMatch[3] ?? "";
      // NO `ws` CASE HERE ANY MORE. The socket is decided ABOVE the cookie guard — the `?player` and
      // `?cred` branches — because neither of its two credentials is a session, and a socket with
      // neither of them must not be admitted by the cookie this route is behind. A `ws` path never
      // reaches this line: those branches have already answered it.
      /**
       * **`POST /session/<id>/app/<name>/leaving` IS DELETED** (card t20261024-022904-fb60), and this is where it
       * was. It existed for ONE cause: the panel saying it was about to swap the iframe for another app, so a
       * departure could be labelled instead of guessed at. There is no departure to label — no page socket,
       * no close, nothing a cause could be attached to — and the panel's await went with it. A request to
       * this path falls through to the app's own route below, which has no name `leaving` and refuses it.
       */
      if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
      /**
       * **THE APP'S DATA, AS ONE POST - an app is fetch-first and has no socket** (card t20261024-022904-fb60).
       *
       *     POST /session/<id>/app/<name>/__event   {"event": "...", "data": {...}}
       *     200  {"action": "...", "data": {...}}   the app's own frame, exactly as a socket used to carry it
       *     503  {"ok": false, "reason": "..."}     nobody could answer
       *     400  {"ok": false, "reason": "..."}     a body that names no event
       *
       * WHY A REQUEST AND NOT DATA OF THE PAGE'S OWN: the app's rules live in the app's SERVER
       * (`app_mcp.ts` and the app's `rules.ts`), which is reachable from here on the PLAYER socket and
       * nowhere else. So this route is a BRIDGE and not a copy: loombot asks the player with a correlation id
       * (`app_channel.ts` `appCall`) and answers with the frame the app sent back. No app state is read here.
       *
       * WHY A PATH UNDER THE APP AND NOT A NEW ONE: the service worker at the edge carries exactly
       * `/server/<device>/session/<session>/app/<name>/...` (`relay/peer/sw_source.ts` `CARRIED_FRAME`), so the
       * app's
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
       * `/session/<id>/app/tally` served index.html directly, and every test passed because every test asks for
       * a file by name. A BROWSER does not: it resolves `<script src="app.js">` RELATIVE to the current
       * path, and without the trailing slash the current directory is `/session/<id>/app/` — so app.js was
       * fetched from `/a/<id>/app/app.js` and 404ed. Measured 2026-09-22 in headless Chrome against a live
       * loombot: the page rendered as dead HTML, no socket, no state, buttons that did nothing, and the only
       * evidence was a 404 in a console nobody was reading.
       *
       * This is what every static file server does for a directory, and for the same reason. The bare URL
       * stays the one you bookmark — it just arrives via one 301.
       */
      if (rest === "" && !path.endsWith("/")) {
        return new Response(null, { status: 301, headers: { location: path + "/" } });
      }
      // `index.html` for the bare route, so `/session/<id>/app/chess` is the thing you bookmark.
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
      // **THE PAGE IS SERVED WITH LOOMBOT'S OWN LINE IN IT; every other file is served byte for byte as
      // the app handed it over.** Only `index.html`, and that is the route contract rather than a
      // guess about layout: it is the file a browser loads for `/session/<id>/app/<name>/`, so it is the one
      // that has to tell the page its credential. The app's BYTES are not touched — the manifest still
      // holds exactly what arrived (ruling 1) and this copy exists only in the response — and a page
      // reached later by navigation keeps the token in `sessionStorage` if it wants one (`README.md`).
      //
      // THE ETAG IS OF WHAT IS SERVED, not of the file it came from, or a 304 would hand back a page
      // without the token in it. That costs one digest of a page-sized buffer on the requests that
      // revalidate as well as the ones that download; measured here, that is 59 microseconds for a 15 KB
      // page (500 digests, this laptop) against the ~6.7 ms per 2 MiB a registration pays once.
      const inject = file === "index.html";
      // THE APP'S OWN TAG GOES INTO THE PAGE (card t20261027-145404-6a9e): what the strip calls this app's
      // bytes, so the document can say which bytes it is and a frame holding an older one can be proven
      // stale instead of trusted.
      const bytes = inject ? appPageBytes(got.bytes, reg.etag) : got.bytes;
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
    const stopMatch = path.match(/^\/session\/([^/]+)\/stop$/);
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
    const deleteMatch = path.match(/^\/session\/([^/]+)[/]delete$/);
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
    // RENAME: POST /session/<id>/rename with {name} — the panel's inline edit of a row's title.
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
    const renameMatch = path.match(/^\/session\/([^/]+)[/]rename$/);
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
    // POST /session/<id>/model with {spec}, keyed by the ID for the reason /rename is (two sessions may share a
    // name and only the id addresses one) and POST rather than GET for the reason /stop is: a prefetch must
    // not be able to change what a session runs on.
    //
    // THE SPEC IS THE CONFIG OWN SPELLING - a NAME for an entry, PROTOCOL:MODEL[@URL] for a one-off - so the
    // choice resolves through the SAME function a start resolves through: registry.setModel calls
    // resolveProvider with the spec as the flag and returns that function own message when it refuses. Two
    // consequences, both deliberate: a spec that passes here is a spec that starts, and the refusal the page
    // shows is the resolver sentence rather than a second vocabulary written in this file.
    const modelMatch = path.match(/^\/session\/([^/]+)[/]model$/);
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
    // START A ROW THAT SAYS IT IS CLOSED: POST /session/<id>/open (card t20261024-035214-0959).
    //
    // A CLICK ON A CLOSED ROW STARTS IT, and until this route there were exactly two places that did it:
    // `GET /session/<id>` (`pageMatch`, below) and `/session/<id>/ws`. BOTH ARE BEHIND A DOCUMENT OR A SOCKET, and a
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
    const openMatch = path.match(/^\/session\/([^/]+)[/]open$/);
    if (openMatch && req.method === "POST") {
      const id = decodeURIComponent(openMatch[1]);
      // AN ID THIS REGISTRY DOES NOT HOLD is a 404 that names it, exactly as `/session/<id>/ws` answers (and for
      // the same reason): a row left on a page that has been open a while is the ordinary way to get here,
      // and a 500 reads as loombot failing rather than as the answer. A malformed escape never reaches this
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
    // A PICTURE A REPLY SHOWED: /session/<id>/shown/<name> (`loom/shown.ts`). Takes a snapshot NAME, never a
    // path — the name must be a content hash loom wrote beside this session's conversation, so a browser
    // can only ask for what loom already copied, and traversal is not a question to defend against. Below
    // the cookie guard like everything else; the type is SNIFFED from the bytes and served with nosniff.
    const shownMatch = path.match(/^\/session\/([^/]+)[/]shown[/]([^/]+)$/);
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
    const upMatch = path.match(/^\/session\/([^/]+)[/]upload$/);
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
      try {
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
      } catch (e) {
        // **THE MACHINE'S OWN PLUMBING CAN FAIL, AND THAT IS A REFUSAL LIKE ANY OTHER** (2026-10-25, card
        // t20261025-064420-a7dd). `saveUpload` writes under the run, and a run dir that cannot take a file —
        // the disk full, a permission, an obstruction — used to throw PAST this route, and the server's
        // default 500 answered in text. The page read no JSON in it and said the one sentence its fallback
        // has, "the machine would not take <file>" — no reason, about a refusal the machine never worded.
        // Now every throw here is the machine's own JSON refusal, with the reason word the composer quotes;
        // measured against a real loombot, the same failure that answered `Internal Server Error` answers this.
        try {
          await req.body?.cancel();
        } catch { /* the body is not ours to cancel any more */ }
        return Response.json(
          {
            ok: false,
            error: `${label} was not attached: the machine could not store it — ${
              e instanceof Error ? e.message : String(e)
            } (why=upload-store)`,
          },
          { status: 500 },
        );
      }
    }
    // A staged paste's bytes, for the chip's thumbnail — which is how a chip restored from a draft after a
    // reload draws its picture without the draft holding any bytes. Images only, by sniff; only an id
    // `uploads.ts` could have minted, so this names no path.
    const upGet = path.match(/^\/session\/([^/]+)[/]upload[/]([^/]+)$/);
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
    // `client/conversation.js` opens `contentBase() + "/ws"` — `/session/<id>/ws` on a session page, `/client/ws` for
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
      // WHICH DOOR THIS SOCKET CAME THROUGH, read FIRST: an upgraded request carries no headers afterwards, and
      // a handler that has awaited has already let the runtime close them.
      const throughRelay = viaRelay(req, relay.tunnelMark);
      const { socket, response } = Deno.upgradeWebSocket(req);
      socket.onopen = () => {
        clients.add(socket);
        if (throughRelay) relayed.add(socket);
        // THE STATE IT IS ABOUT TO READ ITSELF, recorded as already sent: the first thing a watching page hears
        // is a CHANGE, never an echo of what it has just fetched (`pushClients`).
        clientSent.set(socket, clientProjection(null));
      };
      socket.onclose = () => {
        clients.delete(socket);
        relayed.delete(socket);
        clientSent.delete(socket);
      };
      socket.onmessage = () => {};
      return response;
    }
    // A socket for one agent: /session/<id>/ws
    const wsMatch = path.match(/^\/session\/([^/]+)\/ws$/);
    if (wsMatch) {
      const id = decodeURIComponent(wsMatch[1]);
      // AN ID THIS REGISTRY DOES NOT HOLD is a 404 that names it — a tab left open on a session that was
      // deleted, reconnecting. It was a 500 ("cannot open api: no such session"), which reads as loombot
      // failing rather than as the answer. Ids are never reused (`Index`), so a missing id is gone for good
      // and cannot quietly come to mean another session.
      if (!hasSession(id)) return new Response(`no such session: ${id}`, { status: 404 });
      // NOT AN UPGRADE: the question a page asks when its socket closed — is this session still here? —
      // answered 426 WITHOUT opening it. It used to reach `registry.open` (starting the agent of whatever
      // page merely asked) and then `Deno.upgradeWebSocket`, which throws on a plain request: a 500.
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response(`${id} is a session; this path is its socket`, { status: 426 });
      }
      // WHICH DOOR THIS SOCKET CAME THROUGH, READ BEFORE THE UPGRADE AND BEFORE ANY AWAIT: an upgraded request
      // carries no headers afterwards (`relayed`).
      const throughRelay = viaRelay(req, relay.tunnelMark);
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
        // AND THE STATE OF THIS MOMENT, which no frame was ever going to say (card t20261107-033909-4884).
        // AFTER the frame it is about, deliberately: two measurements read the FIRST thing a socket is sent -
        // `loombot_disk_history_test` its `frames[0]`, `loombot_frame_cost_test` the first frame carrying
        // `items` - and both are about the projection. A state frame has no `items` and stands beside them.
        const snap = stateSnapshot(id);
        if (snap !== null) socket.send(snap);
      };
      socket.onclose = () => {
        sockets.delete(socket);
        // Dropped together: a WebSocket object is never reused, but leaving its last frame behind would
        // grow `sent` for the lifetime of the process, one entry per tab anyone ever opened. The page set
        // goes the same way: a socket is in it only while it is watching, and it cannot be watching once it
        // is closed.
        sent.delete(socket);
        clients.delete(socket);
        relayed.delete(socket);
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
            if (throughRelay) relayed.add(socket);
            clientSent.set(socket, clientProjection(id));
            // AND IT MAY SAY, IN THAT SAME FRAME, THAT IT CAN INFLATE ONE (2026-10-24, card `f41b`).
            // A FIELD ON A FRAME THAT ALREADY EXISTED rather than a new message type, for the reason `hold` is a
            // field on `send`: an old loombot ignores what it does not read, so a page can roll out ahead of the
            // machine it will meet, and the announcement cannot become an "unknown event" being answered
            // instead of a request. `=== true` and nothing looser — a page that cannot inflate omits it and
            // keeps receiving JSON, which is the one hard constraint the whole design is for.
            if (msg.inflate === true) inflate.add(socket);
            // THE ASK IS ANSWERED WITH THE STATE AS IT IS NOW, not only with future changes (card
            // t20261107-033909-4884). An open already carries one, so a page hears the same bytes twice on a
            // connect: both are byte-identical and `panelApplyState` refuses the second by `since` - but an
            // ask AFTER a stop is how a page learns the word `closed` without waiting for anything.
            const snap = stateSnapshot(id);
            if (snap !== null) socket.send(snap);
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
            // **A REPEATED ID IS THE SAME MESSAGE SENT AGAIN: ANSWER IT, DELIVER NOTHING** (2026-10-28, card
            // t20261028-195314-b561; finding R1 in `docs/relay-review-2026-10-28.md`). The page re-sends under
            // the id it already used when its send timed out on a link that was down (`retryTheSend`), and
            // until now that id was echoed and forgotten -- so the person who pressed Enter ONCE got two
            // turns, two transcript entries and two bills. Every `sent` below is what frees the composer, so a
            // repeat answered with silence would be the page waiting out its 4 s timeout for nothing.
            //
            // ABOVE `pastedInput`, deliberately: a repeat must not re-decode images or touch the session's
            // run directory, and NOTHING is pushed -- nothing changed, so no watching tab has anything to be
            // told. `rid` is empty for a page that sends no id, and an empty id is never a repeat: no id, no
            // dedupe, delivered exactly as it always was.
            if (rid && alreadySent(session, rid)) {
              socket.send(
                JSON.stringify({
                  type: "sent",
                  id: rid,
                  // The page re-sends the SAME text under the same id, so these are the fields the first
                  // answer carried: what it clears from the composer and what it drops from the paste strip.
                  text: msg.text,
                  uploads: ids,
                }),
              );
              return;
            }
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
            // AND NOW THE ID IS REMEMBERED -- after the delivery, never before it: a send refused above (the
            // image cap, a bad paste) did not reach the agent, so that id is not spent and may be tried again.
            // Where it lives, and why it is per session rather than per process, is `SEND_IDS_REMEMBERED`.
            if (rid) rememberSend(session, rid);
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

    // The page for one agent: /session/<id>
    //
    // No cookie is planted here any more. This used to be the one-time exchange that turned `?token=` in the
    // query string into a cookie, and then the place a typed key or code was redeemed for one. Neither exists:
    // the three exchanges are the door's own endpoints, and nothing here reads a credential from a request.
    // THE SCRIPT AND THE STYLE: separate files with their hash in the URL, which the browser keeps for a
    // year (`page_assets.ts`). Before the page routes and after the guard, like everything else that is not
    // the way in. A URL this build does not have is a 404 and never another file's bytes.
    // **PREACT, ON A PATH OF ITS OWN** (card t20261109-165042-d2e5): one immutable file every page that
    // wants a diffing renderer can reuse, at the path the owner named - and served by THIS loom rather than
    // a CDN, because a page must not need a third party to be reachable to render itself and the login
    // page's CSP would have to be widened to allow one. The compression is the assets' own, below: 11,608
    // bytes of file is 5,054 on the wire.
    if (req.method === "GET" && path === PREACT_URL) {
      return compressResponse(req, preactResponse());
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
    // THE ONE FUNNEL EVERY BROWSER DOCUMENT LEAVES BY, so this is where a page is encoded: '/', '/session/<id>',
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
     * ONE funnel for every address a browser can get, `/session/<id>`, `/` and the three settings addresses, so a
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
        // THE MODEL'S FIRST PAINT, embedded beside the panel's: ONE projection (`provider.state()`), the same one
        // GET /apis/provider answers with, so the boot value and the read value cannot disagree. It is what the
        // settings page's model block draws its empty state, its rows and its editor from before any script runs.
        provider: provider.state(),
        // AND THIS WORKDIR'S UPLOAD CONSENT, in the same breath and from the same kind of projection: the settings
        // page's traces block states it in the bytes, so the switch's own position, the time it was turned on and
        // the directory it is about are on the screen before any script runs.
        consent: consentView(opts.scope),
        // WHERE THE ACCOUNT IS, for the one link that block carries - the machine's own answer, the value every
        // other account route here uses, so a staging stack's link does not point at production.
        accountOrigin: accountsAt,
        closeable,
      }));

    const pageMatch = path.match(/^\/session\/([^/]+)$/);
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
    // t20261022-043219-09eb). `/` used to be a page of its own — `loombot/home_page.ts` and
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
    // and that is the whole change: there used to be a SECOND document here - `loombot/settings_page.ts`, with
    // its own bundle - so walking to settings on this machine dropped the conversation's socket to reach a
    // form the sheet beside it already had on the edge. Xiaohu: unify DOWN, the sheet wins everywhere.
    //
    // THE SHEET IS WHAT MAKES THESE ADDRESSES MEAN SOMETHING NOW: `client/panel.js` `settingsWanted` reads the
    // fragment OR the path, so all three open it on load - `/settings/devices` still names the device list
    // (loom-hq/docs/remote-access.md 7.4d names it as the panel's address rather than as a door), it just does
    // it with a fragment's worth of markup instead of a second document, a second script and a second copy of
    // the sidebar to keep in step. THE FOUR ADDRESSES ARE ASSERTED TO BE ONE DOCUMENT, byte for byte, in
    // tests/loombot_routes_test.ts.
    if (
      path === SETTINGS_PATH || path === SETTINGS_PATH + "/models" ||
      path === SETTINGS_PATH + "/devices"
    ) {
      return page();
    }

    // **THE SENSITIVE VALUES: ONE ROUTE, TWO VERBS, AND NO PAGE** (the owner, 2026-11-24). The list lives inside
    // the settings page now - a block of that page rather than a screen of its own - so the client reads it and
    // writes it as JSON (`loombot/pii_api.ts`), the way it already reads the model and the devices.
    //
    // `/pii` IS DELETED, AND NOT REDIRECTED: it was a document of its own that nobody reaches from anywhere in the
    // product any more, and an address that answers for a screen that no longer exists is a lie a bookmark can tell
    // for years. What answered it - the form, its 303 back to itself, the refusal rendered into the page - went with
    // it, and so did the page's own markup (`shared/pii_view.ts`).
    //
    // THE PATH IS SPELLED OUT HERE like the model's four and the devices' three, so a route added in that module is
    // dead until it is named - the failure `provider_api.ts`'s comment records happening once already.
    if (path === "/apis/pii") return await piiApi(req, piiPath(found));
    return new Response("not found", { status: 404 });
  });

  // WHERE THIS LOOMBOT ANSWERS, told to the app store the moment it is real.
  //
  // A registering app is handed its page URL and its socket URL (`RegisteredApps.register`), and it is the
  // whole point of ruling 4 that it never had to work them out: there is no `--loombot-addr`, no port
  // discovery and no session id in the request. `server.addr` rather than `port` because `port: 0` is
  // what every test and every "pick me a port" caller passes, and a URL naming port 0 reaches nothing.
  registry.registered.listenOn(hostname, (server.addr as Deno.NetAddr).port);
  server.finished.finally(() => {
    clearInterval(pushTimer);
    // A PENDING REAP DOES NOT OUTLIVE THE SERVER it would have reaped for.
    for (const timer of reaps.values()) clearTimeout(timer);
    reaps.clear();
  });
  // NEW ASSETS, and the open pages are TOLD (ruling 3). loombot is the postman for everything an app sends
  // and this is the one frame it originates — justified by what the alternative is: a human refining an
  // app reloads and sees the old bytes, or worse the new page against a server that has moved on. The
  // panel also reloads the iframe on a version change (`web.ts`), which is what makes a page that ignores
  // this frame still correct; a standalone page gets the frame and can reload itself.
  // **THE `app_replaced` BROADCAST IS DELETED** (card t20261024-022904-fb60): it existed to tell a page its
  // bytes had been swapped, over the page's socket. A page has none, and a page on old bytes is reloaded by
  // the PANEL when the version moves (`web.ts`), which is the half that was load-bearing. A page that
  // ignored it was always correct, and now there is nothing to ignore.
  return server;
}
