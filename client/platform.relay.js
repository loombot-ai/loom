// THE PLATFORM A CLIENT PAGE RUNS ON - AND THIS IS THE RELAY CLIENT'S.
//
// Same page, same modules, one different file: the RELAY CLIENT - the build the relay serves from loombot.ai - passes
// an `onResolve` plugin so that `./platform.js` resolves HERE (`tools/client_build.ts`). `client/panel.js` does
// not know which of the two it got, and that is the design (`docs/client-split.md` §14).
//
// EVERYTHING IN HERE REACHES THE RELAY, and that is exactly why the LOCAL CLIENT cannot have it: measured
// 2026-10-14, the transport and `@noble` came to 62,297 bytes even with the branch cut by a define. The
// LOCAL CLIENT is built for a machine that is already its own server, so it needs none of this - and a name
// it cannot reach is better than a name it must not use.
// WHERE THE ACCOUNT SERVICE IS: THE DOCUMENT SAYS IT, AND THIS PAGE READS IT (`account_origin.ts`).
//
// IT IS NOT A `define` AND IT IS NOT A CONSTANT IN THE BUNDLE ANY MORE (2026-10-19, card
// t20261019-050119-d344). The script this file is bundled into is now a content-hashed FILE with a
// year-long immutable cache, so a byte of it that depends on the deployment is a byte the browser cannot
// keep - and the address of the account is exactly that. The document carries one line
// (`globalThis.LOOM_ACCOUNT_ORIGIN="..."`, written by `tools/client_build.ts` `accountOriginLine`) and a
// deployment that stands beside another account rewrites that line and nothing else.
//
// A MISSING LINE THROWS, which is the point: a page that guessed would send a ticket to an account that
// did not mint it, and that failure is a page sitting at "the account could not be reached" (measured
// 2026-10-18, a locally-built RELAY CLIENT asking PRODUCTION).
import { documentAccountOrigin } from "../relay/peer/account_origin.ts";
import { LoomClient } from "../relay/peer/client.ts";
import { toResponse } from "../relay/peer_http.ts";
import { SERVICE_WORKER_PATH } from "../relay/peer/sw_source.ts";
import { parseClientLease } from "../relay/lease.ts";
import {
  claimTicket,
  clearCredential,
  needsRenewal,
  readCredential,
  renewCredential,
  ticketFromSearch,
  UNREADABLE_REFUSAL,
  writeCredential,
} from "../relay/peer/credential.ts";
import { tunnelWebSocket } from "../relay/peer_ws.ts";
import { NO_DEVICE_CLOSE } from "../relay/protocol.ts";

// WHERE THIS PAGE'S ACCOUNT IS, READ FROM THE DOCUMENT. See the note above the imports for why it is
// not a constant of the build any more; `relay/peer/account_origin.ts` carries the whole argument, and
// the line the document holds is the global it reads.
const ACCOUNT_ORIGIN = documentAccountOrigin();

/**
 * WHOSE MACHINE THIS IS, WHICH IS THE ONE THING THIS DOCUMENT CAN SAY THAT ITS BUILD CANNOT: the build
 * wrote the line with no account in it (there is none at build time - one document serves every machine)
 * and the reader has one in the lease it is holding. So the RELAY CLIENT fills its own line.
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
const PEER_TAG_KEY = "loom.client.peer";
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

/**
 * THIS TAB'S REDIAL TAG, made once and kept in the session (`relay/protocol.ts` `PEER_TAG_PREFIX`).
 *
 * THE SOCKET THIS TAB'S TWIN HELD IS THE ONE THAT BLOCKS THE REDIAL: a phone that slept raises no close
 * event - no close frame, no FIN - so the relay's object still counts the socket its page opened before the
 * sleep, and a redial arrives to a count that is full of the tab's own dead twins. MEASURED on workerd,
 * 2026-10-24: eight vanished sockets held all eight places and every redial was refused, the refusal
 * outliving a six-minute probe, and one tab's repeated sleep-wake filled the device by its eighth cycle.
 * The relay's answer is on the dial, not on a clock: this tag rides every dial this tab makes, and the
 * object retires the socket holding the same tag on the same path before it counts places. One tag per tab
 * (`sessionStorage`, like the lease) and one socket per path is what makes that safe - the twin a redial
 * names is this tab's own, and a tab never holds two live sockets on one path.
 *
 * THE CATCH IS A BROWSER THAT REFUSES STORAGE: it dials without a tag, exactly as it already dials without
 * a lease, and is admitted or refused as before - nothing on the relay waits for a tag.
 */
function peerTag() {
  try {
    const held = sessionStorage.getItem(PEER_TAG_KEY);
    if (held !== null && /^[A-Za-z0-9_-]{1,128}$/.test(held)) return held;
    const made = crypto.randomUUID();
    sessionStorage.setItem(PEER_TAG_KEY, made);
    return made;
  } catch {
    return "";
  }
}

/**
 * THE GUARD THAT KEEPS THIS PAGE'S RENEWAL TO ONE ASK PER CREDENTIAL, and the record of the one it was asked
 * for (2026-10-20, finding 2 of card t20261020-0844).
 *
 * A RENEWAL IS A REQUEST TO THE ACCOUNT, made when this page's own credential is past its time and the link is
 * not up - read off a status callback, which arrives once a second. What must not happen is one request a
 * second, and the two ends of this one link answered that question two ways: `loomd/relay.ts` floors the
 * machine's asking at `LEASE_ASK_RETRY_MS`, while this page had NO FLOOR AT ALL and a guard of
 * `renewedFor !== lease` that its own SUCCESS cleared. `renewedFor` was set to the DEAD lease being replaced,
 * and a successful renewal re-enters `startRemote`, which reads a DIFFERENT lease string out of the same store
 * - so with a clock ahead of the account's (every callback then says the freshly issued credential is already
 * past its time) the page asked once a second until the account's own limit refused it (loom-hq board
 * t20261014-190000-r8l1: 30 a minute per clientId).
 *
 * SO THE GUARD REMEMBERS WHAT THE RENEWAL WROTE, not what it replaced: `renewed` below reads the store the
 * renewal has just filled, and the rule the comment always claimed becomes true - ONE ASK PER CREDENTIAL. A
 * credential only changes when the account issues one, so this is stricter than the machine's minute, and the
 * failing case needs no floor of its own: a refusal leaves the dead credential in place, and the gate closes on
 * that.
 *
 * IT IS A FUNCTION WITH A TEST (`tests/client_renewal_gate_test.ts`) BECAUSE THERE IS NO OTHER WAY TO DRIVE
 * THIS PAGE: a browser is the only thing that runs it, so the decision has to be a function of its own for a
 * test to hand it a store and a clock. That is what the two-bug hunt on 2026-10-18 learned - the live page is
 * where this family is FOUND, and a unit is what keeps it fixed.
 */
export function renewalGuard(readLease) {
  let renewedFor = "";
  return {
    /** Is this status one the page has to ask the account for a new lease on? */
    due(seen) {
      return seen.phase !== "ready" && seen.lease !== "" && seen.held !== null &&
        needsRenewal(seen.held, seen.now) && renewedFor !== seen.lease;
    },
    /** The ask has gone out for THIS credential, and it is not asked for again while it is the one held. */
    asked(lease) {
      renewedFor = lease;
    },
    /** It SUCCEEDED: the store holds the credential the renewal wrote, and that is the one now spent. */
    renewed() {
      renewedFor = readLease();
    },
    /** The lease this page has already asked for - the `already` operand of the probe in `startRemote`. */
    askedFor() {
      return renewedFor;
    },
  };
}

/**
 * HOW MANY FRESH DIALS A REFUSED ONE IS WORTH, AND HOW FAR APART (card t20261024-185833-2804, reopened
 * 2026-10-25).
 *
 * THE TWO WINDOWS A REFUSAL CAN MEAN ARE NOT DISTINGUISHABLE, AND ONLY ONE OF THEM NEEDS A SENTENCE. The relay
 * refuses a dial with the same bytes on purpose - no prober may ask which half was wrong - so this page cannot
 * tell "the machine is between connections" (its socket has gone and its places have not, so a dial meets a
 * full count until it returns: that window closes on its own) from "a twin under another tag is holding the
 * place" (a page from before the tag, or another tab: that window never closes). IT DOES NOT HAVE TO TELL THEM
 * APART. The difference is TIME, and six
 * seconds of it settles the question empirically: an attempt admitted inside the window is the whole answer,
 * and a budget that runs out leaves the page exactly where it already was - at the honest sentence, said once.
 *
 * MEASURED 2026-10-18, ON THIS CARD, AND THE BOUND IS THAT MEASUREMENT: an earlier page retried a refused dial
 * every 30s FOREVER, said nothing, and left a person looking at a page that would never load. So the retry is
 * bounded in TWO numbers, every attempt is counted where a person can read it (`globalThis.__dial`), and the
 * end of the budget is the sentence rather than silence.
 *
 * TWO NUMBERS AND NOT THREE (2026-10-28, finding R8 of `docs/relay-review-2026-10-28.md`). There used to be a
 * third, `REDIAL_PATIENCE_MS`, spelled 1500 six lines below `REDIAL_FIRST_GAP_MS` and documented as "the same
 * 1.5s, hence six seconds" - so the code asserted a relationship it also duplicated, and the "six seconds" was
 * prose a reviewer had to re-add. It was separated when the last dial's patience was thought to be a different
 * question from the gap between dials; that paragraph is now the record that it is not. ONE NUMBER, and the
 * window it buys is DERIVED (`REDIAL_WINDOW_MS` below) rather than asserted.
 */
export const REDIAL_ATTEMPTS = 3;
/** The gap before the second attempt, doubling for each attempt after it - AND the last dial's patience. */
export const REDIAL_FIRST_GAP_MS = 1500;

/**
 * THE NEXT STEP AFTER `made` REDIALS, AS DATA - so the bound lives in one place rather than in a counter three
 * functions away, and so a test can ask it the question the page asks it.
 *
 * `waitMs` MEANS BOTH THINGS IT HAS TO MEAN: how long until the next decision, and - in the `dial: false` case -
 * how long the dial that has just gone out is given before the sentence. The end of the budget is reached by
 * COUNT and never by a clock, so no clock that jumps can make the retry endless, and `made` being anything but
 * a small integer (`NaN` included) is the end of it rather than a dial with a `NaN` wait.
 */
export function redialStep(made) {
  const attempt = Number(made) + 1;
  if (!(attempt >= 1 && attempt <= REDIAL_ATTEMPTS)) {
    return { dial: false, waitMs: REDIAL_FIRST_GAP_MS };
  }
  return {
    dial: true,
    waitMs: attempt === 1 ? 0 : REDIAL_FIRST_GAP_MS * Math.pow(2, attempt - 2),
  };
}

/**
 * WHAT ONE WHOLE WINDOW COSTS A PERSON, DERIVED FROM `redialStep` AND NOT WRITTEN DOWN BESIDE IT (finding R8).
 *
 * It is the fold the window itself performs: every step's wait until the budget says `dial: false`, plus that
 * last wait, which is the time the final dial is given to be admitted. So the "six seconds" the doc block above
 * argues and `tests/client_redial_test.ts` pins are ONE number computed from the two the budget is made of,
 * and moving either moves this with it - the drift R8 was about is not available.
 */
export const REDIAL_WINDOW_MS = (function () {
  let spent = 0;
  for (let made = 0; made <= REDIAL_ATTEMPTS; made += 1) {
    const step = redialStep(made);
    spent += step.waitMs;
    if (!step.dial) return spent;
  }
  return spent;
})();

/**
 * THE BOUNDED REDIAL, AS A THING A TEST CAN DRIVE: the page's own acts are handed in, so what "three attempts,
 * then the sentence, once" MEANS is pinned by `tests/client_redial_test.ts` rather than by a browser - the
 * conclusion the two-bug hunt of 2026-10-18 reached about this page, and the reason `renewalGuard` and
 * `upNow` are shaped the way they are.
 *
 * FOUR ACTS AND NO FIFTH, each one a thing the page already does:
 *   up()        is the link up NOW - asked before every attempt and again before the sentence, so a page that
 *               joined while the budget ran is neither dialled at again nor told it was refused.
 *   dial(n)     one FRESH dial, `n` counted from 1: the caller drops the refused client and starts a new one.
 *   say()       THE SENTENCE. It is the last thing that happens here and nothing follows it.
 *   after(ms, f) a timer, injected because a test must not spend six seconds of wall clock on this.
 *
 * start() IS SAFE TO CALL TWICE and the second call does nothing: two chains would be two dials at once and,
 * worse, a second sentence.
 */
export function boundedRedial(acts) {
  let made = 0;
  let over = false;
  let began = false;

  function step() {
    if (over) return;
    if (acts.up() === true) {
      over = true;
      return;
    }
    const next = redialStep(made);
    if (!next.dial) {
      over = true;
      acts.say();
      return;
    }
    made += 1;
    acts.dial(made);
    const then = redialStep(made);
    acts.after(then.waitMs, step);
  }

  return {
    attempts: REDIAL_ATTEMPTS,
    /** How many fresh dials this window has spent. */
    made: function () {
      return made;
    },
    /** Whether this window is finished - by a join, or by the sentence. */
    over: function () {
      return over;
    },
    start: function () {
      if (began) return;
      began = true;
      acts.after(0, step);
    },
  };
}

let client = null;

// THE CREDENTIAL A RENEWAL HAS BEEN ASKED FOR IS THE GUARD'S (`renewalGuard` above), and this is the one
// instance of it this page uses; what is left here is the ticker's own flag, because re-dialling (after a
// renewal) must not start a second loop against the same client.
const renewal = renewalGuard(leaseHeld);
let tickerOn = false;
// EACH CLIENT IS NAMED AS IT IS MADE, so `__dial.replaced` can say WHICH one a re-entry replaced instead of
// leaving a reader to guess from a frozen status.
let dialSeq = 0;
let carried = null;
// WHETHER THIS PAGE HAS ALREADY SAID WHY IT STOPPED. `stop()` only sets the peer's phase; the `stopped`
// status arrives on the NEXT tick and its own sentence would overwrite the specific reason a failed
// renewal gave (measured 2026-10-18 - swapping the two calls was not enough, the overwrite comes from
// the ticker). Declared HERE, above every reader: a `let` below its first use is a TDZ throw, not a
// hoisted undefined.
let saidWhy = false;
// THE WINDOW AN ABSENT MACHINE IS GIVEN (`absentStep` above), and the ONE timer that reads it again. Declared
// here with `saidWhy`, above every reader: the status handler writes both, and a `let` below its first use is a
// TDZ throw rather than a hoisted undefined.
let grace = absentGrace();
let graceTimer = null;
// THE ABSENCE THE RESUME REDIAL ANSWERS (`resumeStep` below), and what the page saw while it ran. `hiddenAt`
// is the moment the page was last seen hiding - null while it is not away - and `resumeSawClose` says whether
// ANY status inside that window told the page the link had left `ready`. A close reaches this page only as a
// STATUS (the peer's own `onLinkLost` the moment a close lands, or the ticker's read a second into being
// visible), so that is where it is observed - never from a socket event this page does not have. Declared
// here with the other module state the status handler writes: a `let` below its first use is a TDZ throw,
// not a hoisted undefined.
let hiddenAt = null;
let resumeSawClose = false;
// THE PHASE THE PEER LAST REPORTED, kept because `dialingNow` below needs it BESIDE the handshake clock: the
// phase says a dial was being made, the clock says whether it still is (2026-10-28, card a642). Written by the
// status handler and nowhere else - a second writer would be a second opinion about one fact.
let linkPhase = "";
/** AND THE LAST SENTENCE THE LINK SAID, kept with the phase for the absent window's timer (`heldStatus`). */
let linkWhy = "";
// THE PROBE'S COUNTS, cumulative across the re-entries that rewrite `globalThis.__dial` - the same reason
// `redialsTried` below lives outside it.
let resumeRedials = 0;
let resumeHiddenFor = null;
// HOW MANY TIMES THE PAGE ASKED THE LINK WHETHER IT IS A LINK, and what the answer was (card a642). Cumulative
// for the same reason: a person reading the live page must be able to count the questions and the misses,
// whatever `globalThis.__dial` was rewritten to since.
let resumeProbes = 0;
let resumeProbeSaid = 0;
// THE LAST PING, for the probe on the live page: when it went out, whether it came back, and when that was
// decided. One slot, because the page asks one question at a time and a queue of answered questions is a log.
let linkProbe = null;
const waiting = [];
// AND THE ONES THAT HEAR EVERY ANSWER, which is a different job from the ones above: see `onSaid` below.
const hearing = [];

/**
 * ONE REQUEST, DOWN THE TUNNEL. `client.call` takes an HTTP shape and the relay hands it to the loomd on the
 * other end; `toResponse` turns the answer back into a real `Response`, so the CALLER cannot tell the
 * difference between this and `fetch` - which is the whole point of the seam being here and not in the page.
 */
/**
 * WHETHER A REQUEST MAY GO DOWN THE TUNNEL *NOW* (2026-10-21, card t20261022-030939-c6a3).
 *
 * "THERE IS A CLIENT" IS NOT THE QUESTION, AND THAT MISREADING IS A BUG A PERSON CAN SEE. `startRemote` assigns
 * `client` BEFORE the handshake that makes it usable, so for the first second of every page load there is a
 * client and no link. `send` used to queue only while `client === null`, so a request made in that window went
 * straight into `call` -> `PeerHttp.request` -> `openStream` -> `!ready` -> `linkGone("there is no handshaken
 * link to ask on")`: it FAILED instead of waiting. MEASURED, in a real browser through the real relay: a
 * pasted image's chip is drawn during that window after a REFRESH, its thumbnail fetch was rejected, and
 * `assetUrl` below fell back to the machine's path - which is the 404 on the relay's edge the card is about.
 * (`relay/peer.ts` `openStream` and `relay/peer_http.ts:161` are the two lines that decide it.)
 *
 * A FUNCTION OF ITS OWN because this is a decision, and this page is otherwise only reachable from a browser:
 * `tests/upload_across_refresh_test.ts` drives it, the way `renewalGuard` is driven by its own.
 *
 * =========== AND IT IS THE ONLY ONE (2026-10-28, finding R6 of `docs/relay-review-2026-10-28.md`) ===========
 *
 * This expression was written five times under four names - `tunnelUp` here, `upNow` below, and twice inline
 * (inside `redialRefused`'s `up` act and inside `handshakeExpired`), with a fifth copy in `linkDead`'s own
 * prose. `upNow`'s comment claimed it had been "named once"; three other copies stayed, so the page had four
 * opinions about one question, and `tunnelUp`'s `held !== undefined` was an opinion the other three did not
 * have - exactly the drift a merge removes. THE PREDICATE IS THIS FUNCTION, it is `upNow`, it takes the link as
 * its argument so a test can hold it, and every caller in this file asks it: `send`, `redialRefused`,
 * `handshakeExpired`, `linkIsDead` and `resumeOnVisible`. Nothing else in this file may spell
 * `ready === true` again.
 *
 * ONE SPELLING IS NOT THIS PREDICATE AND IS NOT A DUPLICATE OF IT: `renewalGuard.due` and `absentStep` read the
 * PHASE off a STATUS (`phase !== "ready"`), which is a report about the peer rather than a link in hand. Those
 * are the sixth and seventh readers of the same word, they are pushed by `relay/peer.ts`, and they are listed
 * and left alone in the report this card ends with.
 */
export function upNow(held) {
  return held !== null && held !== undefined && held.ready === true;
}

export function send(url, init) {
  return new Promise((resolve, reject) => {
    const up = () => {
      // THE BODY IS TURNED INTO BYTES HERE (`outgoing`), because this is the last place that still knows
      // what the caller MEANT - a File, a string, a plain object - and the tunnel carries bytes
      // (`client.call`). A File or a Blob is why this is async: its bytes come from `arrayBuffer()`.
      outgoing(init).then(
        (made) =>
          client.call((init && init.method || "GET").toUpperCase(), url, made.body, made.headers),
        (e) => Promise.reject(e),
      ).then(
        (answer) => resolve(toResponse(answer)),
        (e) => reject(new Error(String((e && e.message) || e))),
      );
    };
    if (!upNow(client)) {
      // NOT CONNECTED YET is not a failure: the page asks as it loads, and the link takes a moment. Queue it.
      // `upNow` rather than `client === null`, because the client object exists before its link does and a
      // request in that gap is REFUSED, not queued (the note on `upNow` is the measurement).
      waiting.push(up);
      return;
    }
    up();
  });
}

/**
 * WHAT A CALLER'S `init` MEANS IN BYTES, AND WHICH HEADERS SAY SO (2026-10-18).
 *
 * A PASTE'S FILE IS THE REASON THIS EXISTS AT ALL: `call` used to `JSON.stringify` whatever it was given,
 * so a File crossed the tunnel as `{}` - two bytes - and the machine refused it for looking like nothing,
 * while the name in `x-loom-name` was dropped with every other header because `call` took none. The three
 * shapes a caller may hand over are a File/Blob (bytes from `arrayBuffer()`), a string (its UTF-8 bytes,
 * ALREADY the body it means), and anything else (json, with the content-type that says so); and
 * `content-length` is set from the bytes so the machine can refuse an oversized paste BEFORE buffering it
 * (`loomd` reads exactly that header for the pre-check).
 */
async function outgoing(init) {
  const body = init && init.body !== undefined && init.body !== null ? init.body : null;
  const headers = Object.assign({}, (init && init.headers) || null);
  if (body === null) return { body: null, headers: headers };
  let bytes;
  if (typeof body === "string") bytes = new TextEncoder().encode(body);
  else if (body instanceof Uint8Array) bytes = body;
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
  else if (typeof Blob !== "undefined" && body instanceof Blob) {
    bytes = new Uint8Array(await body.arrayBuffer());
    if (headers["content-type"] === undefined && body.type) headers["content-type"] = body.type;
  } else {
    bytes = new TextEncoder().encode(JSON.stringify(body));
    headers["content-type"] = "application/json";
  }
  if (headers["content-length"] === undefined) headers["content-length"] = String(bytes.length);
  return { body: bytes, headers: headers };
}

/**
 * THERE IS NO RENEWAL HERE, AND SAYING SO IS THE ANSWER. The LOCAL CLIENT signs the device back in with the
 * key in IndexedDB. This page holds a lease the ACCOUNT issued, and only the account can renew it - so this
 * asks the account (`renewCredential`) and, when that is not possible, answers with a sentence a person can
 * act on rather than with a page that quietly stops working.
 */
/**
 * NO RENEWAL IS EVER IN FLIGHT HERE, and that is not a stub: this page has no long-lived promise to
 * share - what it has is a lease it cannot renew by itself. The question a read asks before it goes
 * ("is one already running?") is answered honestly with no, and the 401 that follows gets the sentence
 * `renew` builds.
 */
export function renewing() {
  return false;
}

/**
 * ============ ONE RULE: A SENTENCE NAMES WHAT THE PAGE KNOWS (card t20261028-195314-6256) ============
 *
 * Two findings of `docs/relay-review-2026-10-28.md` meet here, and they are the same mistake twice: a string
 * written for a path that no longer exists, still being drawn over a path that decides something else.
 *
 * R10 - "the relay refused this page; reload to rejoin the session" had exactly two producers: `renew()`'s
 * "nothing to renew" answer below, and the page's OWN ten-second handshake clock (`handshakeExpired`). When
 * fc1d22e wrote it, a refused dial and an expired credential were the only two ways to arrive; the deadline
 * arrived later (2026-10-25) and reused the words rather than earning its own - so the commonest producer of
 * "the relay refused this page" was a timer, with the relay having refused nothing. The owner hit it twice in
 * one day and went looking at the relay.
 *
 * R11 - and the case where the relay HAD refused could not say anything: the relay's refusal has a sentence
 * of its own (`NO_CLIENT_LEASE`) that a refused WebSocket handshake never carries to a page, so the page
 * invented a guess instead. The relay's own words reach a person only on a CLOSE, and a close's words were
 * being thrown away (`relayWords` below).
 *
 * So there are three sentences below and not one, each named for the machine that produces it, and none of
 * them says "the relay refused" unless the relay's own bytes said it.
 */
/**
 * THE SENTENCE THE PAGE'S OWN CLOCK ENDS WITH, AND THE FACT IT NAMES (R10).
 *
 * `handshakeExpired` below is a deadline THIS PAGE sets, on a dial THIS PAGE made: it fires when
 * `HANDSHAKE_DEADLINE_MS` runs out and the link still has not reached `ready`, and nothing the relay said is
 * involved - the relay may have answered nothing at all. So the words name only what this page knows: the
 * connection it started did not finish, and a reload is the move that starts a fresh one.
 *
 * NO PRESS GOES WITH IT, and that is not an omission: the account page is where a DEVICE is repaired, and a
 * clock running out is not evidence about the device. Offering it here would be the same false accusation in
 * a different shape.
 */
const HANDSHAKE_EXPIRED_SENTENCE = "this page did not finish connecting; reload to try again";

/**
 * THE SENTENCE A DIAL ENDS WITH WHEN THE RELAY'S ANSWER WAS NOT READABLE AT ALL (R11).
 *
 * THE RELAY HAS WORDS FOR EVERY REFUSAL IT MAKES - `NO_CLIENT_LEASE`, "this phone has no client lease for
 * this device", is the one body every client-path refusal returns (`loom-hq/apps/loom-relay/index.ts`) - and
 * they are worded so a prober cannot tell which half of a credential was wrong. A BROWSER CANNOT READ THEM:
 * a handshake refused before the 101 gives the page no status, no body and no reason, so a `1006` here is
 * every one of "the lease is stale", "the path was outside the class", "the relay was never reached" and "the
 * network dropped". The page must not claim the relay refused it - it cannot know that - and must not stay
 * silent either, which is the defect this card exists to end. So it says the one thing it does know: nothing
 * it can read came back, and a reload is the next move.
 *
 * THE RELAY'S OWN WORDS ARE QUOTED WHENEVER THEY REACH THIS PAGE AT ALL - `relayWords` below, off a close
 * frame, which is the one shape a browser can read without a timer of its own (`relay/protocol.ts`
 * `NO_DEVICE_CLOSE`). A refused handshake cannot carry them, and this sentence is what is left.
 */
const NOT_ADMITTED_SENTENCE =
  "this page could not open a link to the relay, and no reason it can read came back; reload to try again";

export async function renew() {
  const device = deviceHeld();
  const held = device ? readCredential(safeStore(), device) : null;
  if (held === null) {
    return { ok: false, why: "this browser is not bound to that machine any more" };
  }
  if (!needsRenewal(held, Date.now())) {
    // THE CREDENTIAL IS FINE, SO WHAT FAILED IS THE DIAL - and what this page can NOT conclude from that is
    // that the session ended. The relay refuses a bad lease, an expired one, a path outside the client class
    // and a device mismatch with THE SAME BYTES, on purpose, so no prober can ask which half was wrong - which
    // means a refused dial carries no fact about the session at all. It SAID "this session ended" while the
    // session was alive and every sub-agent in it was running (Xiaohu, 2026-10-24, from the phone); a reload
    // rejoined it. The only word this page may trust for "ended" is the relay's own close - a 1008 with the
    // session's reason on it - and a refused handshake is not that word. So say what is known and what to do:
    //
    // AND `ok` HERE MEANS THE CREDENTIAL IN THE STORE IS GOOD - NOT THAT A NEW ONE WAS WRITTEN (2026-10-28,
    // finding R12 of `docs/relay-review-2026-10-28.md`).
    //
    // THIS USED TO BE A FAILURE WITH A FLAG ON IT: `{ ok: false, why: NOT_ADMITTED_SENTENCE, nothingToRenew:
    // true }`. The flag existed so `renewalAnswer` could route the answer to a bounded retry instead of the
    // sentence (`REDIAL_ATTEMPTS`, above) - a sentence that had to travel on an object meaning "refused" so the
    // one caller that read the flag could tell the two apart. Nothing else could. R12's premise is what makes
    // that unreachable: the only caller reaches here from `renewal.due`, which REQUIRES `needsRenewal`, so this
    // branch fires only when the store moved under the page between the two tests - a race, not a state.
    //
    // SO THE ANSWER IS WHAT THE FACT IS: nothing needed renewing, the dial with what the store now holds is the
    // next move, and it is ONE dial. Its conclusion belongs to the ONE clock every dial this page makes already
    // owes (`startRemote` arms `HANDSHAKE_DEADLINE_MS`, which fires `handshakeExpired` and its budget) - which
    // is what makes the page's redial budget ONE budget rather than two places that may spend it.
    //
    // WHAT THIS COSTS, SAID AS A NUMBER: on the race above, the page now makes one fresh dial at once instead of
    // three over six seconds, and if that dial never completes the sentence arrives at about 16 s (the 10 s
    // clock plus the 6 s window) rather than at about 6 s. Three dials become one. See the report for the four
    // callers this reaches - all of them "try once more, then the same answer".
    return { ok: true };
  }
  try {
    const next = await renewCredential({
      credential: held,
      accountOrigin: ACCOUNT_ORIGIN,
      fetch: globalThis.fetch.bind(globalThis),
    });
    // IT ANSWERS `Claimed`, NOT `Credential` - and a failure was being written to the store as if it were
    // a credential, then reported as success. Measured 2026-10-18: the page said ok, held an empty lease,
    // took the no-lease branch on its own re-entry, and never dialled again - a silent dead end that is
    // worse than a refusal, because nothing tells the person to reload. A plain-JS file, so no type caught it.
    // THE STATUS TRAVELS WITH THE SENTENCE, because the caller above branches on WHICH answer it was: a 403 is
    // the account cutting this phone off and leaves for the account page, a 401 is its session missing from the
    // request and stays with the sign-in offered (`unrenewable` below), and anything else is not a refusal at
    // all and stays with the sentence alone.
    if (!next.ok) {
      return { ok: false, why: next.failure.why, status: next.failure.status };
    }
    // `Claimed` IS AN ENVELOPE: the credential is `next.credential`, and writing the envelope itself
    // stored a record with no lease while reporting success (measured 2026-10-18 - the second half of
    // the same mistake the envelope caused in `claim`).
    writeCredential(safeStore(), next.credential);
    // AND THE KEY THE NEXT DIAL READS. `writeCredential` writes the credential record and the device
    // pointer; `leaseHeld` - what `startRemote` hands the client - reads THIS key, and only the exchange
    // that spends a ticket wrote it. A renewal that left it alone would dial again with the dead token and
    // be refused all over again (found 2026-10-18 by asking the live page what it held).
    safeStore().setItem(LEASE_KEY, next.credential.lease);
    return { ok: true };
  } catch (e) {
    clearCredential(safeStore(), device);
    return {
      ok: false,
      why: "your access to that machine has ended: " + String((e && e.message) || e),
    };
  }
}

/**
 * WHICH OF THE TWO THINGS A RENEWAL'S ANSWER MEANS (card t20261024-185833-2804, reopened 2026-10-25; back to
 * two answers on 2026-10-28, finding R12 of `docs/relay-review-2026-10-28.md`).
 *
 *   "again"    THE STORE'S CREDENTIAL IS THE ONE TO DIAL WITH - either the account has just issued a new one
 *              (finding 2 of card t20261020-0844: `renewal.renewed()` reads the store, never the dead string the
 *              ask was made for), or nothing needed renewing at all and what the store holds is already right.
 *              The page dials again, once.
 *   "refusal"  THE ACCOUNT ANSWERED NO, or this browser holds no credential at all: a settled failure, and the
 *              page owes it the sentence and (for a 403 of the account's four) one press to the account page.
 *
 * THERE USED TO BE A THIRD, "redial", FOR "NOTHING WAS ASKED BECAUSE THERE WAS NOTHING TO RENEW". It is gone
 * with `nothingToRenew` itself (R12): the answer is "dial again with what you hold", which is `renew()`'s
 * `ok: true`, and the conclusion belongs to the clock every dial already owes rather than to a private six
 * seconds on this path. A PAGE'S REDIAL BUDGET IS ONE BUDGET.
 *
 * A FUNCTION OF ITS OWN for the reason `renewalGuard`, `refusalAct` and `openingMove` are: this page only ever
 * runs in a browser, so which answer leads where has to be readable by a test without one. IT DECIDES NOTHING
 * ABOUT THE CREDENTIAL, and it never asks whether one needed renewing: `renew()` has already asked that with
 * the credential in its hand, and an answer that says the credential is fine IS the dial-again answer.
 */
export function renewalAnswer(answer) {
  if (answer !== null && typeof answer === "object" && answer.ok === true) return "again";
  return "refusal";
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
 * ============ THE STATES THAT LEAVE, AND THE ONE THAT STOPPED LEAVING ============
 *
 * There is nothing this page can say about a machine it cannot reach. It holds a credential and a link and
 * nothing else - no machine list, no pairing state, no agent state - while a person watching it needs the one
 * fact it does not have. THE ACCOUNT HAS ALL OF THEM: its machine list is the surface that answers "which
 * machines are online, and why is this one not".
 *
 * SO NO STATE ON THIS PAGE IS ONE TO WAIT IN (Xiaohu, 2026-10-22, card t20261022-032215-74eb): "when there is
 * no permission, or when the credential has expired, must not sit at `connecting...`. It should redirect to
 * the account page immediately" - and then, correcting the design: "the third case, a credential accepted and
 * the machine genuinely absent, should ALSO redirect, so the person can see which machines are online and
 * which are not." THREE ANSWERS, THREE REASONS, and each one is concluded from an ANSWER rather than from an
 * interval:
 *
 *   NO_CREDENTIAL  no lease in this tab and no ticket on the address. Nothing is in flight and nothing will be,
 *                  so there is no answer to wait for either: this one leaves on a fact it already has.
 *   REFUSED        the account would not take this browser's credential - a claim of a spent or made-up ticket,
 *                  or a renewal of one the account has CUT OFF (403: the phone was kicked, the machine is gone,
 *                  no subscription, too many phones). IT STAYS AND SAYS WHICH OF THE FOUR IT WAS - see the next
 *                  paragraph, and `unrenewable` below.
 *
 * AND REFUSED STOPPED LEAVING ON 2026-10-24 (card t20261024-050844-59c9). Xiaohu's question is the whole of
 * the argument - "if I am redirected, where does that sentence show?" - and the answer is nowhere: a document
 * that navigates in the same turn it learns WHY replaces the only page that could have said it. That is what
 * he hit on production (five 403s against eighteen successes in four hours, the page back on the account with
 * nothing said), so the four 403s are now SAID AND STAYED, with the account page as ONE PRESS under the
 * sentence. `03ed`, which this replaces, weighed only that each of the four is repaired on the account page -
 * true - and never weighed that a person cannot see which of the four happened.
 *
 * AND THE FOURTH ROW WAS ALREADY RE-EXAMINED, because it held two different facts (2026-10-24, card
 * t20261024-002409-03ed). A RENEWAL CAN BE REFUSED WITHOUT ANYTHING BEING WRONG WITH THE CREDENTIAL: the
 * account answers 401 when its session was not on the request ("sign in in this browser once"), and that is a
 * press of Connect, not a machine list. Leaving on THAT took Xiaohu off his machine on a phone and asked him
 * to start again, and the page has stayed on a 401 since - saying the account's own sentence and offering the
 * sign-in. `unrenewable` below says which 403s are the account's four, measured on production by
 * `test/browser-test/lease_renewal_probe.ts`.
 *   NO_MACHINE     the credential is good and the relay took it; the relay then said the one thing it knows and
 *                  this page cannot work out for itself - no device is connected (`NO_DEVICE_CLOSE` in
 *                  `relay/protocol.ts`). IT DOES NOT LEAVE ON THAT ANSWER ANY MORE, and the paragraph below the
 *                  constant block is why: a relay knows a machine by the socket it holds, so this answer can be
 *                  true for a second and false the next, and it is read again before it is believed.
 *
 * AND THE ONE WAIT THAT STAYS IS NONE OF THE THREE: `startRemote` assigns `client` before the link is ready,
 * and `upNow` above exists for exactly that window. It is the handshake of a working pair in flight - the
 * credential is fine and the machine is answering - so it is a second, not a state, and nothing leaves during
 * it.
 *
 * THE REASON IS A FIXED WORD AND NEVER A SENTENCE. It travels in a URL and the account draws its own words
 * from it; a sentence here would be this page's prose inside another page's document, arriving from whoever
 * typed the address.
 *
 * ================ AND NO PATH NAVIGATES ON ITS OWN (2026-10-25, card t20261025-022128-934f) ================
 *
 * Xiaohu restarted loomd at about 2:25 and read the address the account page had been reached by:
 * `why=no-machine&device=0ee9507ec6d31077132cf25347d859f0`, the machine OFFLINE on that page - and a refresh a
 * moment later said ONLINE and connectable. A MOMENT WAS TREATED AS A FACT. The relay knows a machine by the
 * socket it holds, so for the seconds the machine spent reconnecting the object behind its id answered "there is
 * no machine here", the status callback called `leave(NO_MACHINE)`, and the page replaced itself with the
 * account page over a machine that was about to be there.
 *
 * SO `leave()` IS REACHABLE ONLY FROM A PERSON'S PRESS. The account's four 403s stopped leaving on 2026-10-24
 * (`99439e3` - say the sentence, offer the door) and the claim refusal with them; the two that were left are now
 * with them: the NO_MACHINE status, which gets a bounded window and then a sentence (`absentStep` and
 * `absentAct` below), and the visit that arrives with no credential at all (`noCredentialAct`). A callback that
 * navigates cannot be argued with, because the sentence leaves with the document - which was the whole argument
 * of `99439e3`, and it holds twice over when the fact acted on may be gone by the time the next document renders.
 *
 * THE ONE NAVIGATION THAT IS NOT A LEAVE IS NOT A COUNTER-EXAMPLE: `claim` ends with
 * `location.replace(location.pathname)` after a ticket has been SPENT, which reloads this same page to take the
 * single-use ticket out of the address bar. It goes nowhere, and it is the only act on this page that must happen
 * without being pressed.
 */
const NO_CREDENTIAL = "no-credential";
const REFUSED = "refused";
const NO_MACHINE = "no-machine";

/** The words on the one press a page that is staying owes, wherever it is owed (`pressDoor` below). */
const OPEN_ACCOUNT_LABEL = "open the account page";

/** The account's machine list: the one surface that can say which machines are online and why one is not. */
const ACCOUNT_PAGE_PATH = "/account";

/**
 * WHERE THIS PAGE SENDS A PERSON IT CANNOT SERVE, and the two facts it carries.
 *
 * `device` IS WHAT MAKES IT "BACK WHERE THEY WERE" RATHER THAN "THE ACCOUNT'S FRONT PAGE" (deliverable 3 of the
 * card): the account marks that row, says why it cannot be connected to, and holds the Connect button - which
 * is the ONLY way back here, because the ticket this visit had is single-use and spent, and a session on this
 * page comes from the account minting a new one. A redirect to the bare list would have dropped the one thing
 * the person was trying to reach.
 *
 * AND NO PART OF THIS IS A URL THIS PAGE WAS HANDED. The origin is the document's own line (`ACCOUNT_ORIGIN`),
 * the path is the one constant above, and `device` is an id out of a credential or a session record. A caller
 * cannot aim this at another origin and no field here is filled by a stranger's link.
 */
export function accountAddress(reason, device, accountOrigin) {
  const query = ["why=" + encodeURIComponent(reason)];
  if (device) query.push("device=" + encodeURIComponent(device));
  return String(accountOrigin).replace(/\/$/, "") + ACCOUNT_PAGE_PATH + "?" +
    query.join("&");
}

// THE PAGE HAS LEFT ONCE, OR NOT AT ALL. A door is drawn in TWO slots (`client/panel.js` `panelMsgDoor` writes
// the panel's line and the composer's), and a second press there - or a navigation from anywhere else - is a
// second render on the account that nobody asked for.
let left = false;

/**
 * GO, ONCE, AND STOP THE LINK ON THE WAY OUT - AND ONLY EVER FROM A PERSON'S PRESS (2026-10-25, card
 * t20261025-022128-934f).
 *
 * `replace` RATHER THAN `assign`, on purpose: a Back button that returns to a page whose only act is to leave
 * again is a loop a person would read as a browser that cannot make up its mind.
 *
 * THERE IS EXACTLY ONE CALL SITE AND IT IS INSIDE THE DOOR: every path that used to arrive here on its own now
 * says its sentence and offers a `pressDoor` instead. `tests/client_redirect_test.ts` reads this file for that
 * (one `leave(` call, no reason word called with it) and presses the door twice to require one navigation - so a
 * path that navigates again, and a second navigation, are each a red gate rather than a matter of care.
 *
 * `to` IS THE ADDRESS THE DOOR ALREADY DREW, handed on rather than rebuilt from `deviceHeld()` here: the href a
 * person can copy, the href a middle-click opens and the address a press takes them to have to be one string.
 * The reason word is inside it (`?why=`), so `globalThis.__leave` still names the branch this page left on.
 */
function leave(to) {
  if (left) return false;
  left = true;
  try {
    globalThis.__leave = { to: to };
  } catch { /* probe only */ }
  try {
    if (client !== null && typeof client.stop === "function") client.stop();
  } catch { /* a link that refuses to close must not keep a person here */ }
  location.replace(to);
  return true;
}

/**
 * ================ THE THREE DECISIONS, WHICH ARE FUNCTIONS ON PURPOSE ================
 *
 * A FUNCTION OF ITS OWN FOR THE SAME REASON `upNow` AND `renewalGuard` ARE: this page is only ever run by a
 * browser, so a decision left inside `startRemote` or a status callback is a decision nothing can hold still.
 * These three ARE the page's answers to the three states, and `tests/client_redirect_test.ts` drives each one
 * with the operands the page hands it.
 */

/**
 * WHAT THIS PAGE DOES WITH NO LEASE: claim a ticket, or go. There is no third answer, because a page holding no
 * credential and no ticket has nothing in flight and nothing to wait for - and waiting for a session that
 * nothing is going to mint is exactly the state this card is about.
 */
export function openingMove(ticket) {
  return ticket === null ? NO_CREDENTIAL : "claim";
}

/**
 * WHAT A STATUS MEANS FOR THIS PAGE, when it is not `ready`: one of the reason words, or null to stay.
 *
 * IT READS `why` AND NOT `phase` ALONE. The relay's "there is no machine here" arrives as a STOPPED phase with
 * that sentence on it (`relay/peer.ts`), and `stopped` is also what `client.stop()` produces - the first is an
 * answer to act on and the second is this page cleaning up after itself. Matching the sentence is matching WHAT
 * THE RELAY SAID, and the constant is imported rather than spelled again.
 */
export function leavingFor(status) {
  if (!status) return null;
  if (status.phase === "ready") return null;
  if (status.why === NO_DEVICE_CLOSE.reason) return NO_MACHINE;
  return null;
}

/**
 * HOW LONG A "THERE IS NO MACHINE HERE" IS GIVEN BEFORE IT IS BELIEVED (2026-10-25, card t20261025-022128-934f).
 *
 * THE RELAY KNOWS A MACHINE BY THE SOCKET IT HOLDS, so a machine that has just restarted, or slept, or moved
 * networks is absent for as long as it takes to dial again - and the answer this page reads in that window is the
 * same answer a machine that is switched off gives. Measured on Xiaohu's own page: `why=no-machine`, the machine
 * OFFLINE there, and a refresh a moment later ONLINE. So the answer is READ AGAIN before it is believed: the
 * answer that starts the window and `ABSENT_REREADS` more, `ABSENT_GAP_MS` apart, is about five seconds - and
 * while that runs NOTHING is said, drawn or navigated. A machine that comes back inside it produces nothing at
 * all, which is the whole point: there was no event to report.
 *
 * A READ IS A DIAL AND NOT A STATUS, which is the second thing the dev stack taught this (2026-10-25). After
 * `NO_DEVICE_CLOSE` the peer STOPS, so the page's own ticker reports the SAME frozen answer once a second; a
 * window that counted statuses counted three reads in two seconds, said the sentence, and never made its first
 * re-dial at all. So what is counted is the page's own DIALS (`readAgain` moves it where one happens), and a
 * repeat of an answer already in hand costs nothing.
 *
 * AND IT IS BOUNDED IN TWO WAYS, because the shape this must not become is 2026-10-18: a page that asked again
 * every 30 seconds forever, said nothing while it did, and left a person looking at a page that would never load.
 * The COUNT is the ordinary end of a window; `ABSENT_DEADLINE_MS` is the wall clock that ends one which produced
 * NO answer at all - a dial that never completes, a status frozen at `dialing`, a client torn down mid-read. Once
 * the sentence is said the page stops reading, and the only thing that opens a window afterwards is a machine the
 * relay has stopped admitting (a socket that stays up is the relay saying a device is attached).
 *
 * ============ AND THE NUMBERS ARE THE RELAY'S ROUND TRIPS, NOT A TIMER ADDED TO THEM (2026-10-28) ============
 *
 * THESE WERE 2 AND 2500, AND THE WINDOW THEY BOUGHT WAS FIFTEEN SECONDS. They were chosen when a read was assumed
 * to be instant; a read is a DIAL, and a dial that meets no device is not instant on this stack. MEASURED against
 * the live relay on 2026-10-28 with the test machine's loomd frozen, in Chrome, from the browser's own
 * `WebSocket` events: `open` at one moment, `close` 4003 exactly 2.0s later, three times over - the relay
 * accepts the socket and closes it from its own timer (`apps/loom-relay/object.ts` `clientArrives`), and the
 * browser reports that close when it does. So two re-reads 2.5s apart was 2x(2.0s + 2.5s) = nine seconds of
 * reading before the sentence, ~15s from the press that opened the page.
 *
 * A PERSON IS OWED THE TRUE SENTENCE IN ABOUT FIVE SECONDS, so the window is ONE re-read and half a second of gap:
 * the answer, one fresh dial half a second later, and its answer - which the relay takes two seconds to give. That
 * is two of the relay's own answers about 2.5s apart, and the property the older numbers were protecting (a machine
 * that is on its way back must produce NOTHING) no longer rests on elapsed time at all: it rests on `hold` above,
 * which keeps the window open for as long as the relay is holding the page's socket, and on `ready` resetting it.
 */
export const ABSENT_REREADS = 1;
export const ABSENT_GAP_MS = 500;
export const ABSENT_DEADLINE_MS = 8000;

/** A window that has not started: no read made, no clock running, nothing said. */
export function absentGrace() {
  return { rereads: 0, since: null, said: false };
}

/**
 * WHAT THE WINDOW'S TIMER ASKS WITH: THE PAGE'S OWN PHASE, AND NOTHING ELSE (2026-10-28).
 *
 * `readAgain` used to hand `absentStep` no status at all, which is why the window could only ever learn that a
 * machine had come back from a status callback having already reset it - and that reset is the row `hold` above
 * replaced. A timer knows one thing: what the link is doing right now. So it says exactly that, and the window
 * decides the same way it decides for a status the relay sent: a held socket holds the window, and a stopped one
 * means the relay's answer came back and the read is owed.
 *
 * `why` IS HANDED ON so the no-machine answer keeps its identity across the gap between the answer and the timer:
 * without it a stopped phase would read as "some close" and the window would count a read as if it had been an
 * answer.
 */
export function heldStatus(phase, why) {
  return {
    phase: typeof phase === "string" ? phase : "",
    why: typeof why === "string" && why !== "" ? why : null,
  };
}

/**
 * ONE STATUS, AND WHAT THIS PAGE DOES WITH IT: the plan, and the window it leaves behind.
 *
 * A FUNCTION OF ITS OWN for the reason `openingMove`, `leavingFor` and `renewalGuard` are - this page only ever
 * runs in a browser, so a decision left inside a status callback is a decision nothing can hold still, and
 * `tests/client_redirect_test.ts` drives all four answers with a clock of its own.
 *
 *   `nothing`  say nothing, draw nothing, navigate nowhere: the window is over and the sentence already said.
 *   `again`    the relay said "no machine" and the window still owes a read: dial once more.
 *   `wait`     a read is in flight and there is no answer yet: touch nothing (the deadline still ticks).
 *   `hold`     the relay is HOLDING this page's socket, so a device socket exists behind it: keep the window and
 *              do nothing at all - no read, no count, no sentence. See the note below; this is the row the absence
 *              below was being lost to.
 *   `say`      the window is spent: the sentence and the press, ONCE.
 */
export function absentStep(grace, status, now) {
  // THE MACHINE IS BACK, AND THAT IS THE ONLY THING THIS WINDOW RESETS ON: a frame crossed it, so the pair
  // handshook and the absence is over. The reads are given back, and a machine that goes absent again later is a
  // new absence rather than the tail of this one.
  if (status && status.phase === "ready") {
    return { grace: absentGrace(), act: "nothing" };
  }
  // ============ AND A SOCKET THE RELAY IS STILL HOLDING IS THE WINDOW'S `hold` (2026-10-28) ============
  //
  // `handshaking` MEANS TWO DIFFERENT THINGS AND THIS WINDOW WAS COUNTING THEM AS ONE, which is why the relay's
  // no-machine sentence reached nobody for a day. The relay admits a page's socket BEFORE the device's hello
  // (`object.ts` `browserArrives`), so `handshaking` is the phase of a machine that is there AND of a machine
  // that is not: with no live device the object accepts, says `NO_DEVICE_CLOSE` and closes within two seconds,
  // and the page's peer reports `handshaking` for those two seconds first.
  //
  // THIS ROW USED TO RESET THE WINDOW, so every read the window made came back as `handshaking`, threw the count
  // away, and then started a fresh window on the close - forever. Measured against the live relay on 2026-10-28
  // with the device frozen: three `NO_DEVICE_CLOSE` closes a second, `#composermsg` empty, no sentence and no
  // press at 105 seconds, a redial every five ("the relay now speaks, and the page still does not").
  //
  // SO AN UNANSWERED HANDSHAKE IS NOT A RECOVERY AND NOT A COUNT: it holds the window where it is. A READ THAT IS
  // HELD IS NOT MADE EITHER (`readAgain` asks this function about the phase at the moment its timer fires), so
  // the page does not tear down a socket the relay is holding for a machine that is on its way back - which is
  // the property this row was added for on 2026-10-25 (dev stack: a window that waited only for `ready` went on
  // reading and then SAID the sentence over a machine that was already back). What ends a held handshake is not
  // this window's business: `handshakeStep`'s own clock does it, in the page's own words.
  if (status && status.phase === "handshaking") {
    return { grace: grace, act: "hold" };
  }
  const absent = leavingFor(status) === NO_MACHINE;
  if (grace.since === null) {
    // NOTHING IS RUNNING: only the relay's own answer starts a window. Every other status is this page dialling,
    // which is none of this decision's business.
    if (!absent) return { grace: grace, act: "nothing" };
    return { grace: { rereads: 0, since: now, said: false }, act: "again" };
  }
  // SAID ONCE, AND NEVER AGAIN: the page is staying with its sentence and its press, and a link that keeps
  // reporting `stopped` behind it must not keep spending reads the window no longer has.
  if (grace.said) return { grace: grace, act: "nothing" };
  // THE COUNT IS THE PAGE'S OWN DIALS, so this only ASKS: `again` is answered by `readAgain`, which coalesces a
  // timer that is already pending and counts the read when it makes one - so a status that repeats asks again
  // and costs nothing, and a frozen answer can never be read as three.
  if (grace.rereads >= ABSENT_REREADS || now - grace.since >= ABSENT_DEADLINE_MS) {
    return { grace: { rereads: grace.rereads, since: grace.since, said: true }, act: "say" };
  }
  return { grace: grace, act: absent ? "again" : "wait" };
}

/**
 * HOW LONG A DIAL IS GIVEN TO REACH `ready` BEFORE IT IS TREATED AS REFUSED (card t20261025-052106-b591).
 *
 * EVERY OTHER FAILURE HAS A PATH: a refused dial gets the bounded redial and then the sentence (2804), a
 * no-machine answer gets the grace window, the sentence and a press (934f). But a handshake that NEITHER
 * COMPLETES NOR FAILS had no clock at all - and it is a real state on this stack, not a theory: the relay
 * admits the page's socket BEFORE loomd's hello (the `handshaking` phase the no-machine lane measured),
 * and the relay is a Durable Object that can be evicted, restarted by a deploy, or slow to wake, any of
 * which leaves a handshake hanging rather than refused. The page waited for a `ready` that never came, the
 * row sat at `connecting…`, and only a reload recovered it (Xiaohu, 2026-10-25, from the phone).
 *
 * TEN SECONDS, AND WHY THAT NUMBER: longer than the six seconds the redial window spends (REDIAL_* above),
 * so a dial inside a window is concluded by the window's own patience long before this fires, and shorter
 * than a person's patience - about how long a row may say `connecting…` before the page owes either a
 * link or a sentence.
 *
 * THE CLOCK IS CANCELLED ON READY, ON CLOSE AND ON STOP - the three ways a dial ends that are not this
 * failure - and each arrives as a phase on a status: `ready` is the arrival, `waiting` is a close (the
 * peer's own backoff owns the retry, and the page arms again for the dial it makes next), `stopped` is a
 * stop. WHAT THE EXPIRY MEANS is `handshakeFireAct` below; the status cannot say, because it cannot see
 * `ready` any better than the clock could.
 */
export const HANDSHAKE_DEADLINE_MS = 10000;

/**
 * WHAT ONE STATUS TELLS THE HANDSHAKE DEADLINE, AS DATA - the shape `absentStep` above answers in, for the
 * same reason: this page only ever runs in a browser, so a decision left in a status callback is a decision
 * nothing can hold still.
 *
 *   "arm"     a dial is in flight (`dialing` or `handshaking`) and no clock is running: start one. THE
 *             STATUS ARMS, and not only `startRemote`, because a dial the page did not make is still a
 *             dial: the peer redials on its own after a close, and each of its dials is owed the same clock.
 *   "wait"    a clock is running and the dial has not run it out - or there is nothing in flight to time.
 *   "cancel"  the dial ended one of the three ways that are not this failure: give the clock back.
 *   "fire"    the clock ran out on a dial still in flight: the deadline has expired.
 */
export function handshakeStep(since, status, now) {
  const phase = status && typeof status.phase === "string" ? status.phase : "";
  if (
    phase === "ready" || phase === "waiting" || phase === "stopped" ||
    phase === "offline"
  ) {
    return { since: null, act: since === null ? "wait" : "cancel" };
  }
  if (phase !== "dialing" && phase !== "handshaking") {
    return { since: since, act: "wait" };
  }
  if (since === null) return { since: now, act: "arm" };
  if (now - since >= HANDSHAKE_DEADLINE_MS) return { since: null, act: "fire" };
  return { since: since, act: "wait" };
}

/**
 * WHAT AN EXPIRED DEADLINE MEANS, AS DATA - the two guards that keep a clock from refusing a dial that does
 * not deserve it, decided where a test can drive them.
 *
 *   ready  THE DIAL MADE IT while the clock ran out. A clock that refused one would close a working link and
 *          redial over a page that was up - the mutant `tests/client_handshake_deadline_test.ts` breaks
 *          this file with, and the reason the fire asks `ready` again instead of trusting the timer.
 *   said   THE PAGE HAS ALREADY SAID ITS PIECE: a sentence is on the screen and the client behind it was
 *          stopped when it was drawn (`stayActs`). A deadline that opened a second window behind a
 *          sentence would end in a second one.
 */
export function handshakeFireAct(ready, said) {
  if (ready) return "none";
  if (said) return "none";
  return "refused";
}

/**
 * HOW LONG A PAGE MAY TRUST THE SOCKET IT LEFT BEHIND WHEN IT COMES BACK (card t20261026-052016-e2b7).
 *
 * iOS SUSPENDS THE PAGE, and a suspended page's socket can die without a close event - no close frame, no
 * FIN - while the peer's own idle timeout needs the ticks a suspended page does not run. So the page that
 * comes back holds a transport that says `ready` and carries nothing, and it hangs on that belief; a page
 * that RELOADS joins at once, which is the proof the path beyond the socket is fine and the socket is the
 * thing that died. THE FIX IS DISTRUST: after a long absence the page closes the socket it left behind and
 * dials fresh - the same teardown and dial a refused dial's window uses, with the handshake deadline backing
 * the new dial. The cost when the socket was in fact alive is one fresh handshake; the cost of trusting a
 * zombie is a page that hangs on "connecting" until a person reloads it.
 *
 * WHAT CHANGED ON 2026-10-28 (cards t20261028-042133-a642 / c1de): the wall still decides WHEN the page
 * stops trusting what it holds, and it no longer decides WHAT IT DOES ABOUT IT. Past it, the page asks the
 * ONE question (`linkDead` below) and, if the link claims `ready` with nothing seen, it asks the LINK
 * (`probeStep`, one ping, `LINK_PING_MS`) instead of tearing a working socket down on a guess. The wall
 * itself is unchanged, and so is the reason for the number.
 *
 * TEN SECONDS, AND WHY THAT NUMBER: shorter is a tab switch, and a tab switch must not cost a dial. It is
 * also the wall the handshake deadline itself draws (`HANDSHAKE_DEADLINE_MS` above) - a dial that was in
 * flight when the page hid is THAT clock's to judge, not this one's.
 */
export const RESUME_REDIAL_MS = 10000;

/**
 * HOW LONG THE LINK HAS TO ANSWER ONE PING, ON RESUME AND AT A SEND'S FIRST TIMEOUT
 * (cards t20261028-042133-a642 and t20261028-032448-c1de).
 *
 * FOUR SECONDS, AND WHERE THE NUMBER COMES FROM. The question is put to the RELAY, whose edge answers a
 * `ping` with a `pong` in its own runtime (`loom-hq/apps/loom-relay` `object.ts` property 2) - one round
 * trip, measured in tens of milliseconds on a desktop connection and a few hundred from a phone. A resumed
 * page may also have to re-dial before it can ask, so the deadline has to cover a dial; and the whole point
 * is that it is SHORTER than the patience it replaces. The patience it replaces, in numbers:
 * `relay/protocol.ts` `HEARTBEAT_MS` is 30_000 and a link is declared dead after three missed ones
 * (`IDLE_TIMEOUT_MS` 90_000), and `RESUME_REDIAL_MS` above is how long a resumed page waited before it
 * distrusted a socket. Four seconds turns "unknown" into a fact well inside either. Asked by Xiaohu,
 * 2026-10-28: "15 秒超时？有没有更快的方法知道连接断了？" - and the answer is a question, not a timer.
 *
 * IT IS A DEADLINE AND NOT A HEARTBEAT. Nothing here runs on a schedule: a ping goes out when a question is
 * asked - a page that has just come back, a send nobody answered - and never otherwise, so a phone's radio
 * stays asleep. `PROBE_TICK_MS` below is how often a probe LOOKS for the answer, and it is bounded by this.
 */
export const LINK_PING_MS = 4000;

/**
 * HOW OFTEN A PING IN FLIGHT LOOKS FOR ITS ANSWER, in milliseconds.
 *
 * The answer arrives as a message the peer counts (`relay/peer.ts` `relaySaid`) rather than as a promise, so
 * "has it come back" is a comparison that has to be re-read. A tenth of a second is a person's threshold of
 * noticing and forty looks at most: it costs one interval per probe, spent entirely inside `LINK_PING_MS`.
 */
export const PROBE_TICK_MS = 100;

/**
 * IS THE LINK DEAD - THE ONE ANSWER, ASKED BY THE RESUME PATH AND THE SEND PATH ALIKE
 * (cards t20261028-042133-a642 and t20261028-032448-c1de).
 *
 * THE TWO CARDS ARGUED FROM ONE REPORT AND ARE ONE BUG. Xiaohu, 2026-10-28: lock the phone, come back to the
 * open relay client, and nothing arrives and nothing sends until the page is refreshed - and separately,
 * twice in one night, "no answer from the machine" while the client was already re-dialling. Both are the
 * page asking "is the link dead" and being answered by a rule that could not tell two different worlds apart.
 * So the rule is written ONCE, here, and both paths ask it.
 *
 * THE THREE FACTS A CALLER CAN KNOW:
 *
 *   up       a handshaken link exists: `client !== null && client.ready === true`. "There is a client" is NOT
 *            this question (`upNow` above argues the same point at length): `startRemote` assigns a client
 *            before the handshake that makes it usable.
 *   dialing  a dial is IN FLIGHT NOW - and "now" is the whole of it. The rule this replaces read
 *            `up !== true` as "a dial is in flight", which was FALSE for every dial that died while the page
 *            was suspended: a suspended page runs no ticker and no deadline, so a dial begun before the
 *            phone locked still looked like a dial in flight hours later. `dialingNow` below is what makes
 *            this input mean what it says - a dial whose own deadline ran out is a dial that DIED.
 *   gone     the link died and somebody saw it: a close during the page's absence, a `ping` unanswered past
 *            `LINK_PING_MS`, or - the send path's own evidence - a message nobody answered.
 *
 * THE RULE, in this order, and each line is a different world:
 *
 *   dialing            NOT dead. Something is being repaired right now, and a caller that tore it down would
 *                      spend the joins the relay counts. THIS IS THE LINE THE OLD GATE DID NOT HAVE, and the
 *                      four cases of card a642 are written around it.
 *   else up !== true   DEAD. Nothing handshaken and nothing dialling: no repair is under way.
 *   else gone          DEAD. It says `ready` and nothing crosses it - the zombie socket, the silent link.
 *   else               ALIVE as far as anything can tell, and the caller's next move is to ASK rather than
 *                      guess (`probeStep` below, and `resumeStep`'s `probe`).
 */
export function linkDead(link) {
  if (link.dialing === true) return false;
  if (link.up !== true) return true;
  return link.gone === true;
}

/**
 * WHAT AN ANSWER TO THE ONE QUESTION MEANS, AS DATA - the ping's own rule, so the deadline is a number a test
 * can hold still instead of a sleep (`tests/client_resume_redial_test.ts`).
 *
 *   alive  the link answered: it is a link, and whatever the caller was worried about is not the link.
 *   wait   nothing yet, and the deadline has not run out.
 *   dead   `LINK_PING_MS` with no answer: the same fact a close frame would have delivered, arrived at by
 *          asking. The caller then asks `linkDead` with `gone: true`, which is where the act is decided.
 */
export function probeStep(answered, askedAt, now) {
  if (answered === true) return { act: "alive" };
  if (now - askedAt >= LINK_PING_MS) return { act: "dead" };
  return { act: "wait" };
}

/**
 * WHAT COMING BACK VISIBLE MEANS, AS DATA - the shape `absentStep` and `handshakeStep` answer in, so the gate
 * is drivable without a browser (`tests/client_resume_redial_test.ts`).
 *
 *   hold    keep what the page came back to: the absence was too short to matter (a tab switch is not a
 *           suspension), or a dial is IN FLIGHT NOW and its own deadline judges it.
 *   redial  the ONE predicate says the link is dead - nothing handshaken and nothing dialling, or a `ready`
 *           the page watched die. Dial now.
 *   probe   a link that CLAIMS `ready` after a long absence with nothing seen. The page may not trust it and
 *           must not guess, so it asks: one ping, `LINK_PING_MS`, and `probeStep` is the answer. This is the
 *           second lever Xiaohu asked for (2026-10-28): a blind teardown costs a handshake even when the
 *           socket was alive, and a ping costs one message when it was not.
 *
 * THE CARD'S FOUR CASES ARE THIS FUNCTION'S FIRST FOUR TESTS, and `dialing` is the fifth argument that makes
 * them sayable - the distinction the old gate was missing:
 *   (a) hidden > 10s, a close seen, nothing dialling  -> redial
 *   (b) hidden > 10s, `up` false, nothing dialling    -> redial
 *   (c) hidden > 10s, a dial IS in flight             -> hold
 *   (d) hidden < 10s                                  -> hold
 */
export function resumeStep(hiddenAt, sawClose, up, now, dialing) {
  if (hiddenAt === null) return { act: "hold", hiddenFor: null };
  const hiddenFor = now - hiddenAt;
  if (hiddenFor <= RESUME_REDIAL_MS) return { act: "hold", hiddenFor };
  // A DIAL IN FLIGHT NOW IS NOT A DEAD LINK - case (c), and the line the old gate did not have. Asked here
  // as well as inside `linkDead` because it decides the ACT and not only the verdict: a dial under way is
  // neither a reason to dial nor a reason to ask. It is a reason to wait, and its own deadline is what ends
  // the wait (`handshakeStep`, which refuses a dial that never completes).
  if (dialing === true) return { act: "hold", hiddenFor };
  // THE ONE ANSWER, from the page's facts and the one piece of evidence the absence gave it.
  if (linkDead({ up: up, dialing: false, gone: sawClose === true })) {
    return { act: "redial", hiddenFor };
  }
  // IT SAYS `ready` AND THE PAGE MAY NOT TRUST IT. What is left is a QUESTION, not a guess.
  return { act: "probe", hiddenFor };
}

/**
 * WHICH ANSWERS ARE THE ACCOUNT SAYING NO - the account answered, and the answer was a refusal rather than a
 * dropped network or a 500.
 *
 * IT IS NOT THE QUESTION "SHOULD THE PAGE LEAVE", which is `unrenewable` below. This one is asked twice: to
 * know that there IS a door worth offering (a network failure has none), and by the tests that pin the pair
 * apart.
 */
export function refusedByCredential(status) {
  return status === 401 || status === 403;
}

/**
 * WHICH REFUSALS ARE THE ACCOUNT'S FOUR - `phone_revoked`, `device_revoked`, `not_entitled`,
 * `too_many_clients` - and the answer is 403, the account refusing THIS CLIENT.
 *
 * IT EARNED A REDIRECT UNTIL 2026-10-24, AND IT DOES NOT ANY MORE (card t20261024-050844-59c9). What it
 * decides now is the SENTENCE (`refusalSentence` below) and the words on the press (`refusalDoor`), and it
 * decides no navigation at all: the four are four different remedies - nothing, reconnect the machine,
 * subscribe, kick one of eight phones - and the page that moved a person off his own screen never said which
 * of the four had happened to him. `03ed` argued the other way and was not wrong about the remedies; it just
 * never asked where the sentence would show.
 *
 * MEASURED ON PRODUCTION, 2026-10-24, at the moment of a forced renewal (`test/browser-test/lease_renewal_probe.ts`
 * answers all five; THE SENTENCES BELOW ARE QUOTED FROM THE ACCOUNT'S OWN SOURCE, `apps/loom-account/src/clients.ts`
 * `renewClient` and `flow.ts` `notEntitled`/`tooManyClients` - copied from there and never paraphrased here,
 * because a paraphrase in this comment is how four sentences become one on a screen):
 *
 *   200                    a new lease, and the page does not move.
 *   401 no_session         "renewing a client's lease needs the account's session in this browser: sign in in
 *                          this browser once". THE REQUEST CARRIED NO SESSION. Nothing was refused - the
 *                          account could not see who was asking - and ONE PRESS OF CONNECT REPAIRS IT. It used
 *                          to leave the page too, which is Xiaohu's bug on a phone: the account page asked him
 *                          to start again over a login that was never broken.
 *   403 phone_revoked      "this client was kicked from the account: its lease runs out and is not renewed"
 *   403 device_revoked     "the machine this client was given is not here any more"
 *   403 not_entitled       "this account has no subscription, so it renews no lease: the machine stops
 *                          relaying when its lease runs out"
 *   403 too_many_clients   "this account already holds 8 live clients. Kick one on the account page, then
 *                          pair again."
 */
export function unrenewable(status) {
  return status === 403;
}

/**
 * THE DOOR A REFUSAL THAT IS NOT FINAL IS OWED: where the sign-in that repairs it lives, and the words that say
 * so. The address is `accountAddress`'s - the account's own origin out of the document, one path, and the
 * machine out of a credential - so this cannot be aimed anywhere a redirect could not.
 *
 * `REFUSED` IS THE REASON WORD AND NOT A NEW ONE: the account page already draws that arrival, and it is the
 * truth about a renewal the account would not take. A FOURTH WORD WOULD BE A FOURTH THING ITS DOCUMENT HAS TO
 * LEARN (`apps/loom-account/src/page.ts` `ARRIVAL_REASONS`), for an arrival that is not a new case.
 */
export function repairDoor(device, accountOrigin) {
  return {
    href: accountAddress(REFUSED, device, accountOrigin),
    label: "sign in to loom and connect again",
  };
}

/**
 * THE WORDS ON THE PRESS A 403 IS OWED (card t20261024-050844-59c9).
 *
 * `repairDoor` above is the 401's door and its words are "sign in", because a sign-in is exactly what repairs
 * a 401. NONE of the four 403s is repaired by signing in: they are repaired on the account page by kicking a
 * phone, connecting the machine, subscribing, or picking a session. So the ADDRESS IS THE SAME ONE - it is
 * `accountAddress`, the account's own origin, one path and this machine, which is also the address a redirect
 * would have used, so a press can never be a worse destination than the navigation it replaces - and only the
 * words differ, because the words are the one thing that tells a person what he is going to find there.
 */
export function refusalDoor(device, accountOrigin) {
  // THE SAME DOOR `repairDoor` BUILDS, WITH ITS WORDS CHANGED AND NOTHING ELSE: the href is taken from it
  // rather than spelled again here, so the two can never drift into two destinations.
  const door = repairDoor(device, accountOrigin);
  return { href: door.href, label: OPEN_ACCOUNT_LABEL };
}

/**
 * THE ONE DOOR THAT NAVIGATES, AND IT NAVIGATES ON A PRESS (2026-10-25, card t20261025-022128-934f).
 *
 * `refusalDoor` above is an `href` the browser follows and that is already a press; this is the same address with
 * the PRESS in it, so that the one navigation this page allows runs through `leave` - the once-guard, the link
 * stopped on the way out, `replace` rather than `assign`. `client/panel.js` `drawDoor` binds `press` to the anchor
 * and keeps the href, so the address is still copyable and still opens in another tab.
 *
 * IT IS BUILT FROM THE SAME `accountAddress` EVERY OTHER DOOR IS, with the reason word chosen by the caller, so a
 * press can never be a worse destination than the navigation it replaced.
 */
export function pressDoor(reason, device, accountOrigin) {
  const href = accountAddress(reason, device, accountOrigin);
  return {
    href: href,
    label: OPEN_ACCOUNT_LABEL,
    press: function () {
      leave(href);
    },
  };
}

/** One sentence and the reason word it is owed, on one line a person can read and quote to us. */
function reasonLine(said, reason) {
  return said + " (why=" + reason + ")";
}

/** THE RELAY'S OWN SENTENCE OFF A STATUS, or the constant it carries when there is no status to read it from. */
function relaySentence(status) {
  const said = status && typeof status.why === "string" ? status.why.trim() : "";
  return said === "" ? NO_DEVICE_CLOSE.reason : said;
}

/**
 * THE SENTENCE A MACHINE THAT STAYED ABSENT EARNS, AND THE REASON WORD BESIDE IT (card t20261025-022128-934f).
 *
 * THE RELAY'S OWN WORDS, VERBATIM: `NO_DEVICE_CLOSE.reason` is what `relay/peer.ts` puts on the status this page
 * read, and it is the only sentence anyone has about the fact - this page has nothing to add to it. The reason
 * word is the one the account page's address carries (`?why=no-machine`), the same token Xiaohu read off his own
 * address bar, so what he pastes to us names the branch it came from. It is a CODE, and it is the one part of this
 * line that is not prose.
 */
export function absentSentence(status) {
  return reasonLine(relaySentence(status), NO_MACHINE);
}

/**
 * THE RELAY'S OWN WORDS OFF A CLOSE, OR NULL WHEN THE CLOSE CARRIED NONE THIS PAGE MAY QUOTE (R11).
 *
 * A CLOSE FRAME IS THE ONE SHAPE A BROWSER CAN READ. The relay's edge states the argument where the constants
 * are (`relay/protocol.ts` `NO_DEVICE_CLOSE`: "a browser whose WebSocket handshake is refused is told NOTHING
 * it can read"), so an answer the relay wants a page to act on has to arrive as an accepted socket closed with
 * a code and a reason. `relay/peer.ts` hands both up on the status untouched (`closeCode`, `closeReason`) and
 * `why` keeps the line it builds for a LOG - `socket closed: code=1008 reason="…"` - which is not a sentence
 * to put in front of a person and is never shown as one.
 *
 * TWO THINGS HAVE TO BE TRUE BEFORE THESE CARRY A SENTENCE FOR A PERSON:
 *   - there ARE words (`closeReason`), and
 *   - the code is the far end's OWN - 1008, or the 4000-4999 private-use range the relay picks its answers
 *     from. A 1006, a 1005 or a 0 is the absence of a frame: a socket that died without one, or a browser's
 *     own failed handshake, where nothing was said and nothing exists to quote.
 * NOT EVERY SUCH CLOSE IS A REFUSAL TO BE SAID, and `closeStep` below is where that is decided. This
 * function answers only "what did the relay say".
 */
export function relayWords(status) {
  const said =
    status !== null && typeof status === "object" && typeof status.closeReason === "string"
      ? status.closeReason.trim()
      : "";
  if (said === "") return null;
  const code = status !== null && typeof status === "object" && typeof status.closeCode === "number"
    ? status.closeCode
    : 0;
  if (code !== 1008 && (code < 4000 || code > 4999)) return null;
  return said;
}

/**
 * WHETHER A CLOSE IS THE RELAY REFUSING THIS PAGE, AS DATA - `absentStep`'s and `handshakeStep`'s shape, for
 * the same reason: this page only ever runs in a browser, so a decision left inside a status callback is a
 * decision nothing can hold still.
 *
 *   "say"      the far end ended THIS connection on purpose and in words of its own, and dialling again would
 *              only repeat them. That is a 1008 - policy - which is what the relay sends a browser when the
 *              MACHINE ended the session ("the device ended this session") or when the device already serves
 *              as many browsers as it can ("this device already serves as many browsers as it can"). Both are
 *              things a person does something about, on the account page, and both used to reach the screen
 *              as nothing at all: the page redialled, was told the same thing again, and sat at `connecting…`.
 *   "nothing"  everything else. Deliberately:
 *              - `NO_DEVICE_CLOSE` (4003) is the ABSENT WINDOW's case and is decided before this one, because
 *                a machine that is coming back must produce no sentence at all (`absentStep`);
 *              - `DEVICE_GONE_CLOSE` (4002) asks for another dial IN ITS OWN WORDS ("the device went away;
 *                dial again"), so saying it would be this page arguing with its own next move;
 *              - REPLACED (1000) is this tab's own older socket being retired, and the newer connection is the
 *                page still on screen;
 *              - a rate-limit close is a fact about a flood, not a thing a person can act on;
 *              - and a close with NO readable words has nothing to say that `NOT_ADMITTED_SENTENCE` does not
 *                say better elsewhere.
 */
export function closeStep(status) {
  if (status === null || typeof status !== "object") return "nothing";
  if (status.phase !== "waiting" && status.phase !== "stopped") return "nothing";
  if (status.closeCode !== 1008) return "nothing";
  return relayWords(status) === null ? "nothing" : "say";
}

/**
 * WHAT THIS PAGE OWES A CLOSE IT CAN NAME: THE RELAY'S SENTENCE, VERBATIM, AND THE ACCOUNT PAGE AS ONE PRESS.
 *
 * VERBATIM IS THE WHOLE POINT (R11): the relay worded it, the person is owed it, and this page has nothing to
 * add - which is also why no reason word is appended here, unlike the absent machine's line (`absentSentence`
 * carries `why=no-machine` because that token is the account's own branch and a person quotes it back to us).
 * The press goes to the account page, which is the one surface that can kick a client or pick a session, with
 * the reason word `refused`: the relay did refuse THIS page, in these words, so the word is true here and is
 * exactly the word that was false on the clock's path (R10).
 */
export function closeAct(status, where) {
  const said = relayWords(status);
  return {
    say: {
      ok: false,
      why: said === null ? NOT_ADMITTED_SENTENCE : said,
      repair: pressDoor(REFUSED, where.device, where.accountOrigin),
    },
  };
}

/**
 * THE WORD THIS PAGE'S OWN STATUS LINE OWES ONCE IT HAS SAID ITS PIECE (card t20261028-195314-6256).
 *
 * MEASURED, AND IT IS THE HALF OF THE COMPLAINT THAT NO SENTENCE FIXED: with the relay saying "there is no
 * machine here", the sentence was drawn in `#composermsg` and `#status` went on reading `connecting…` - so
 * anyone watching the one line that says what the page is DOING still read a hang (the gate on
 * `relay-joins-browsers-to-a-dead-device-socket` has the 28-second measurement). The status line belongs to
 * `client/conversation.js`, which speaks for the SESSION socket: once this page has said "there is no link"
 * and stopped the client behind that sentence, "connecting…" is a claim this page knows is false. So the word
 * comes from here, where the sentence was said, and `""` means "the page has said nothing - say what you
 * were going to say".
 */
const NOT_CONNECTED_WORD = "not connected";
export function statusWord(said) {
  return said === true ? NOT_CONNECTED_WORD : "";
}

/** The same question asked of THIS page's own state (`saidWhy` is set where a sentence is said, cleared on
 * `ready`), for the one caller outside this file: `client/conversation.js`'s status line. */
export function linkSaid() {
  return statusWord(saidWhy);
}

/**
 * THE SENTENCE A PAGE WITH NO CREDENTIAL AT ALL OWES: its own words, because no relay has answered and there is
 * nothing to quote. It says what is missing, and it carries its reason word like every other sentence here.
 */
const NO_CREDENTIAL_SENTENCE =
  "this page has no session to dial with: no lease in this tab and no ticket on its address";

/**
 * WHAT THIS PAGE OWES A MACHINE THAT STAYED ABSENT: the relay's sentence, the reason word, and the account page as
 * ONE PRESS - the address today's code would have navigated to, `accountAddress('no-machine', device, origin)`, on
 * the page he is already looking at.
 *
 * THE SAME SHAPE AS A REFUSAL'S PLAN (`refusalAct` above) ON PURPOSE: one sentence and at most one door, carried
 * out by the same two acts in the same order and drawn by the same `client/panel.js` line. An absent machine and a
 * refused credential are different facts, and the page treats them alike because its own rule is the same for
 * both - say it HERE, and let the person decide when to go.
 */
export function absentAct(status, where) {
  return {
    say: {
      ok: false,
      why: absentSentence(status),
      repair: pressDoor(NO_MACHINE, where.device, where.accountOrigin),
    },
  };
}

/** AND WHAT THIS PAGE OWES A VISIT THAT ARRIVED WITH NO CREDENTIAL AT ALL (`openingMove`'s other answer). */
export function noCredentialAct(where) {
  return {
    say: {
      ok: false,
      why: reasonLine(NO_CREDENTIAL_SENTENCE, NO_CREDENTIAL),
      repair: pressDoor(NO_CREDENTIAL, where.device, where.accountOrigin),
    },
  };
}

/**
 * THE SENTENCE A PERSON IS SHOWN FOR A REFUSAL: THE ACCOUNT'S OWN, UNCHANGED (card t20261024-050844-59c9).
 *
 * THE FOUR 403s ARE FOUR SENTENCES AND THE DIFFERENCE IS THE POINT: "you were kicked", "the machine that
 * client was given is gone", "there is no subscription", "eight clients are live" are four different things
 * to do next, and a page that answers all four with "the account refused this phone" has collapsed them back
 * into the defect this card is about. `relay/peer/credential.ts` `failureFrom` puts the account's `message` on
 * `why`, verbatim; this returns it verbatim. NOTHING IS ADDED, NOTHING IS SHORTENED, and in particular the
 * four are NOT spelled out here, because a copy of the account's prose in this file is a copy that drifts the
 * day the account is reworded - the one place they are written down in this tree is the comment on
 * `unrenewable` above, which quotes them whole for exactly that reason.
 *
 * WHAT IT ADDS IS ONLY FOR A REFUSAL THAT ARRIVED WITHOUT A SENTENCE: `UNREADABLE_REFUSAL`, the same words
 * `failureFrom` uses, so a body the page could not parse is still a refusal a person is told about - refused,
 * and that its reason was not readable. SILENCE IS THE DEFECT THIS CARD EXISTS TO END, and a refusal whose
 * reason was lost is not a reason to say nothing.
 */
export function refusalSentence(failure) {
  const said = failure !== null && typeof failure === "object" && typeof failure.why === "string"
    ? failure.why
    : "";
  return said.trim() === "" ? UNREADABLE_REFUSAL : said;
}

/**
 * WHAT THE PAGE DOES WITH A RENEWAL OR A TICKET THE ACCOUNT ANSWERED: THE PLAN, AS DATA.
 *
 * A FUNCTION OF ITS OWN for the reason `openingMove`, `leavingFor` and `renewalGuard` are: this page only ever
 * runs in a browser, so an answer left inline in a status callback is an answer nothing can hold still. This
 * one was inline in TWO places - the renewal's refusal and `claim`'s - and it was wrong in both the same way.
 *
 * ONE PLAN FOR EVERY REFUSAL, because they are one decision with one axis: WHICH REFUSAL WAS IT. Every branch
 * of that axis now ends the same way - the sentence, the press where there is one, and the page stays. The
 * status picks the PRESS and nothing else: `unrenewable` gets the account page for this machine,
 * `refusedByCredential` gets the sign-in, and a failure to ASK - a network that dropped, a 500 - gets no press
 * at all, because a network that dropped must not be reported as a credential that was taken away and there is
 * nothing on the account page to press about it.
 */
export function refusalAct(failure, where) {
  const status = failure !== null && typeof failure === "object" ? failure.status : undefined;
  const repair = unrenewable(status)
    ? refusalDoor(where.device, where.accountOrigin)
    : refusedByCredential(status)
    ? repairDoor(where.device, where.accountOrigin)
    : null;
  return { say: { ok: false, why: refusalSentence(failure), repair: repair } };
}

/**
 * AND THE PLAN CARRIED OUT, IN THE ONLY ORDER THESE TWO ACTS MAY HAPPEN IN: SAY, THEN STOP.
 *
 * THE ORDER IS NOT TIDINESS. `client.stop()` drives the peer to `stopped`, and that branch announces its own
 * general sentence ("the link to that machine dropped"); the page draws the last thing announced, so a stop
 * before the say is a page saying the vague thing about a refusal it could name - which is what it said on
 * 2026-10-18 and would have said again here. `acts.say` is also where `saidWhy` is set, and that flag is what
 * keeps the general sentence from being announced at all.
 *
 * THERE IS NO THIRD ACT, AND THAT IS THE 2026-10-24 DECISION: NOTHING HERE NAVIGATES. A page that navigates
 * cannot show a sentence - the sentence leaves with the document - so "say it, then leave" was incoherent.
 * `tests/client_redirect_test.ts` holds `acts` to these two calls and reads this file for a REFUSED leave that
 * must not come back.
 *
 * AND IT IS THE PAGE'S ONLY CARRIER FOR A SENTENCE IT STAYS TO SHOW (2026-10-25, card t20261025-022128-934f): a
 * machine that stayed absent and a visit with no credential ride this same pair of acts, with their own plans
 * (`absentAct` and `noCredentialAct`) and the same reason for the order.
 */
export function carryOutRefusal(plan, acts) {
  acts.say(plan.say);
  acts.stop();
  return plan;
}

/**
 * THE TWO PLACES A REFUSAL ARRIVES - a ticket `claim` could not spend, and a renewal the account answered -
 * wired to this page's own acts: `announce` is the message, which is what puts it in the composer's line and in
 * the panel's record (`client/panel.js` `panelMsgDoor`), and `client.stop()` closes the link so a stopped page
 * does not keep dialling a credential the account will not renew.
 *
 * `saidWhy` IS SET IN `say`, WHICH RUNS BEFORE `stop`, and that is what makes the order safe: the peer's own
 * `stopped` branch announces "the link to that machine dropped" for any stop it sees, and is silent only for
 * one this page has already explained.
 */
/**
 * THE ONE REDIAL WINDOW THIS PAGE MAY HAVE OPEN (card t20261024-185833-2804, reopened 2026-10-25).
 *
 * `liveRedial` is the window itself: at most one is open, a second `redialRefused` during one is ignored (`a
 * window is not restarted by the callbacks already inside it`), and a finished one is replaced by the next
 * refusal's. `redialsTried` is the PROBE'S history and it is here rather than only on `globalThis.__dial`
 * because that object is REWRITTEN by every `startRemote()` - the one place the history cannot live is inside
 * the thing each attempt replaces.
 */
let liveRedial = null;
const redialsTried = [];
/**
 * HOW MANY TIMES THIS PAGE HAS LET GO OF A LINK AND DIALED ANOTHER - ONE number, whatever asked for it.
 *
 * The five triggers below each kept their own count (`redialsTried`, `grace.rereads`, `handshakesTimed`,
 * `resumeRedials`) and a person reading the live page had to add them up and know which window was which to
 * say how hard this page had tried. They still each keep theirs, because each answers a question about ITS OWN
 * window; this one answers the question a person actually asks ("how many times did it re-dial?") and it is
 * moved in `redialNow` and nowhere else.
 */
let relinks = 0;

/** Every attempt, where a person on the live page can read it: attempt number, how many there are, and when. */
function probeRedial(field) {
  try {
    globalThis.__dial.redial = field;
    globalThis.__dial.redials = redialsTried.slice();
    globalThis.__dial.relinks = relinks;
  } catch {
    /* probe only: a page with no `__dial` is a page with no probe, not a page that must fail */
  }
}

/**
 * THE REFUSED CLIENT IS LET GO BEFORE ANOTHER DIALS, and it is not tidiness: where it still has a socket, that
 * socket is exactly the twin the next dial would meet - this tab's tag on this path, which the relay's object
 * retires when it sees the redial (`relay/admission.ts` `peerTagOffered`). Closing it here is the same act one
 * round trip earlier, and it is what stops a window's three attempts from leaving three sockets behind.
 */
function dropRefusedClient() {
  try {
    if (client !== null && typeof client.stop === "function") client.stop();
  } catch { /* a link that refuses to close must not keep the retry from going out */ }
  client = null;
}

/**
 * ================= PUT A LINK BACK. THE ONE PLACE THAT DECIDES WHAT THAT MEANS =================
 *
 * (2026-10-28, finding R5 of `docs/relay-review-2026-10-28.md`.)
 *
 * THE FACT THAT HAD FIVE WRITERS: "this page has no usable link; put one back". Four places performed it -
 * `redialRefused`'s own dial, `readAgain`'s tail, `repairTheLink`, and the renewal's "again" arm - in three
 * different spellings of the same two lines, and ONE of them (`readAgain`) did not stop the client the other
 * three stopped. A reader tracing one close had to hold five counters to know what would happen next, which is
 * the cost the review named: not size, but one fact with several writers.
 *
 * THIS IS THE ACT, and every trigger asks it. What stays with the triggers is the TRIGGER - which question
 * made the link dead (a machine that is absent, a handshake that hung, a page that came back from a suspension,
 * a dial the relay refused) - because those are four different questions and collapsing THEM would mean one
 * clock answering all four, which is a behaviour change and not a unification. The questions are separate; the
 * ACT is here; the count of the act is `relinks`.
 */
function redialNow() {
  // THE ONE WAY TO LET A CLIENT GO: stop it, then forget it. `client = null` on its own was the renewal arm's
  // spelling, and it left the old peer's socket open - a link nothing was going to close and nothing would ask
  // about again.
  dropRefusedClient();
  relinks += 1;
  // AND THE ONE DIAL, which owes the page's one clock: `startRemote` arms the handshake deadline itself.
  startRemote();
}

/**
 * IS A BOUNDED WINDOW ALREADY SPENDING DIALS? One question, asked in three places, spelled identically three
 * times before this. A second teardown racing a window's attempts would only spend the joins the relay counts.
 */
function redialRunning() {
  return liveRedial !== null && liveRedial.over() === false;
}

/**
 * SPEND THE BUDGET ON FRESH DIALS, THEN SAY THE SENTENCE ONCE (card t20261024-185833-2804, reopened 2026-10-25).
 *
 * ONE CALLER, AND THAT IS THE POINT (2026-10-28, finding R12): this window belongs to `handshakeExpired` - a
 * dial this page made that neither completed nor failed - and to nothing else. The renewal's "nothing to renew"
 * answer used to be the second caller, spending six seconds on a race whose conclusion this page's one clock
 * already owns; it now dials once and owes the same clock as every other dial.
 *
 * `answered` is handed back to `answerRefusal` when the attempts run out, so the words a person reads are the
 * ones fc1d22e wrote, unchanged, produced in one place. NOTHING HERE NAVIGATES: the acts are a dial, a probe,
 * and the sentence `answerRefusal` already stands for (`say` then `stop`, no `leave`), so a second navigation
 * is not something this path can produce.
 */
function redialRefused(answered) {
  if (redialRunning()) return;
  let last = null;
  liveRedial = boundedRedial({
    // ASKED, NOT SPELLED AGAIN (finding R6): this was one of the four copies of the predicate, and the page
    // that joined on an earlier attempt still is not dialled at again.
    up: function () {
      return upNow(client);
    },
    dial: function (attempt) {
      // THE ACT, ASKED FOR - not spelled again. This was the second of the three copies of it.
      redialNow();
      const at = Date.now();
      last = { attempt: attempt, of: REDIAL_ATTEMPTS, at: at };
      redialsTried.push({ attempt: attempt, at: at });
      probeRedial(last);
    },
    say: function () {
      const lastAt = last === null ? Date.now() : last.at;
      probeRedial({
        attempt: last === null ? REDIAL_ATTEMPTS : last.attempt,
        of: REDIAL_ATTEMPTS,
        at: lastAt,
        gaveUp: true,
        gaveUpAt: Date.now(),
      });
      answerRefusal(answered);
    },
    after: function (ms, fn) {
      setTimeout(fn, ms);
    },
  });
  liveRedial.start();
}

/**
 * IS A DIAL IN FLIGHT *NOW* - the distinction the old resume gate did not draw (card t20261028-042133-a642).
 *
 * THE LAST PHASE THE PAGE HEARD IS A FACT ABOUT THE PAST. The peer reports `dialing` when it starts one, and a
 * page that is SUSPENDED hears nothing for as long as the phone is locked - so a dial begun before the lock
 * was still "in flight" hours later, and the gate believed it. What makes a dial in flight NOW is that its own
 * clock is still running: `armHandshake` starts one at every dial this page makes, `handshakeStep` at every
 * dial the peer makes, and `HANDSHAKE_DEADLINE_MS` is when that dial stops being a dial (it is refused and
 * re-dialled - `handshakeExpired`). A deadline that ran out while the page was suspended is a dial that DIED
 * while the page was gone, which is the whole of Xiaohu's report.
 *
 * A PHASE WITH NO CLOCK AT ALL is still a dial being made - a client built before this clock existed, or one
 * whose arm was already given back. Treating it as dead would tear down a dial that may still join, and the
 * worst the other way costs is one wait.
 */
function dialingNow(now) {
  if (linkPhase !== "dialing" && linkPhase !== "handshaking") return false;
  if (handshakeSince === null) return true;
  return now - handshakeSince < HANDSHAKE_DEADLINE_MS;
}

/**
 * THE ONE PREDICATE, ASKED FROM THE PAGE'S OWN FACTS - and the seam the send path reaches
 * (card t20261028-032448-c1de, `client/conversation.js` `armSendTimeout`).
 *
 * `gone` IS THE CALLER'S EVIDENCE THAT THE LINK DIED, and it is the only thing the caller knows that this
 * file does not: `conversation.js` passes true when a send went unanswered, and `wsSend` passes false because
 * a frame it is about to hand over has no evidence of its own. Everything else - whether a link is
 * handshaken, whether a dial is in flight NOW - is this page's to know, so it is read here and nowhere else.
 */
export function linkIsDead(gone) {
  return linkDead({ up: upNow(client), dialing: dialingNow(Date.now()), gone: gone === true });
}

/**
 * THE PROBE'S COUNTS, WHERE A PERSON ON THE LIVE PAGE CAN READ THEM - refreshed at the moment a question is
 * answered, because the object they live on (`globalThis.__dial`) is REWRITTEN by every `startRemote` and a
 * count that only moved when a dial happened would read as if the page had never asked anything.
 */
function probeProbe() {
  try {
    const held = globalThis.__dial;
    if (held === undefined || held === null) return;
    held.resume = {
      hiddenFor: resumeHiddenFor,
      redialed: resumeRedials,
      probed: resumeProbes,
      missed: resumeProbeSaid,
    };
    held.probe = linkProbe;
  } catch {
    /* probe only: a page with no `__dial` is a page with no probe, not a page that must fail */
  }
}

/**
 * ASK THE LINK WHETHER IT IS A LINK: ONE ping, `LINK_PING_MS` to answer, and `then(alive)` EXACTLY ONCE
 * (card t20261028-042133-a642).
 *
 * WHY A COUNT AND NOT A PROMISE ON THE WIRE. `relay/peer.ts` counts the text messages the relay sends
 * (`relaySaid`); a `pong` is one of them and nothing else on this wire is text, so "did it answer" is whether
 * that count moved past the value read BEFORE the ping went out - taken here, once, so a pong from a moment
 * ago cannot be mistaken for this one's answer.
 *
 * THE THREE WAYS IT ENDS, and each calls `then` once:
 *   - the relay answered: `then(true)`, and the caller keeps what it holds;
 *   - the deadline passed in silence: `then(false)` - `probeStep`'s `dead`, which is a close frame's fact
 *     arrived at by asking instead of by waiting for `IDLE_TIMEOUT_MS`'s ninety seconds;
 *   - the ping could not even be sent (`ping` is false: no connection at all): `then(false)` AT ONCE, because
 *     there is nothing to wait for and the caller's own predicate has already said what that means.
 *
 * NOTHING HERE DIALS AND NOTHING HERE SAYS ANYTHING: it is one question, and the caller owns both acts.
 *
 * EXPORTED BECAUSE IT IS THE PLATFORM SEAM: `client/conversation.js` asks it at a send's first timeout
 * (`platform.probeLink`), and `client/platform.js` answers the same name for the machine's own page. A
 * function here that the page calls through the seam MUST be exported, or the relay's build resolves it to
 * undefined and warns - which is how this one was caught (`deno run -A tools/client_build.ts`).
 */
export function probeLink(then) {
  let done = false;
  const heard = client !== null && typeof client.relaySaid === "number" ? client.relaySaid : 0;
  const asked = Date.now();
  let timer = null;
  const answer = function (alive) {
    if (done) return;
    done = true;
    if (timer !== null) clearInterval(timer);
    resumeProbes += 1;
    if (alive !== true) resumeProbeSaid += 1;
    linkProbe = { asked: asked, alive: alive === true, at: Date.now() };
    probeProbe();
    then(alive === true);
  };
  if (client === null || typeof client.ping !== "function" || client.ping() !== true) {
    answer(false);
    return;
  }
  timer = setInterval(function () {
    const said = client !== null && typeof client.relaySaid === "number" ? client.relaySaid : 0;
    const step = probeStep(said > heard, asked, Date.now());
    if (step.act === "alive") answer(true);
    else if (step.act === "dead") answer(false);
  }, PROBE_TICK_MS);
}

/**
 * PUT A LINK BACK, NOW - the ONE REPAIR, for the resume path and for a send's retry alike
 * (cards t20261028-042133-a642 and t20261028-032448-c1de).
 *
 * THE ACT IS `redialNow` (finding R5) - the one place that stops the socket the relay still holds, so the fresh
 * dial meets no twin of its own, and makes the dial whose handshake the deadline backs. What is left here is the
 * one thing only this window owns: its own timer, and the absence it is measuring. A WINDOW FOR AN ABSENT
 * MACHINE ENDS HERE TOO: it was opened by answers read before the
 * absence, and the fresh dial is the newest word - a read left pending behind it would tear the fresh link
 * down to read again over a machine that is answering. Nothing is said: the page is repairing a link, and a
 * dial that joins announces `ok` the way any join does.
 */
function repairTheLink() {
  if (graceTimer !== null) {
    clearTimeout(graceTimer);
    graceTimer = null;
  }
  grace = absentGrace();
  // THE ACT, ASKED FOR. The absent window is the fourth copy of these two lines and the only one that also
  // owns a timer to give back, which is why the clearing stays here and the dialling does not.
  redialNow();
}

/**
 * THE REPAIR, AS THE PLATFORM SEAM (`client/conversation.js` calls this and nothing else about the link).
 * False when there is nothing for it to do because a bounded redial window is already spending its dials -
 * those attempts ARE the fresh dial, under the same tag, and a second teardown racing them would only spend
 * the joins the relay counts.
 */
export function relinkNow() {
  if (redialRunning()) return false;
  repairTheLink();
  return true;
}

/**
 * THE PAGE CAME BACK VISIBLE, AND THIS IS WHAT IT DOES ABOUT THE LINK IT LEFT BEHIND
 * (cards t20261026-052016-e2b7, t20261028-042133-a642).
 *
 * `resumeStep` above is the whole decision; this is where its three acts are carried out, and all three are
 * the page's own hands:
 *
 *   hold    nothing at all. A glance, or a dial that is in flight NOW.
 *   redial  the repair above, at once: the link is dead by the ONE predicate.
 *   probe   ONE ping, and then the repair above only if nothing answers within `LINK_PING_MS`. This is the
 *           form card a642's second half asks for: the page does not guess about a link that claims `ready`,
 *           it asks - and a link that WAS alive is kept, at the cost of one message instead of a handshake.
 *
 * `now` IS A PARAMETER AND NOT `Date.now()` for the reason `absentStep` and `handshakeStep` are functions: the
 * gate must be drivable with a clock the test moves. The listener below is the only caller that hands it a
 * real one.
 */
export function resumeOnVisible(now) {
  const at = hiddenAt;
  hiddenAt = null;
  const step = resumeStep(at, resumeSawClose, upNow(client), now, dialingNow(now));
  if (step.act === "hold") return step;
  resumeHiddenFor = step.hiddenFor;
  // A REDIAL WINDOW STILL OPEN WINS, and that is not an interlock for its own sake: its attempts ARE the
  // fresh dial this would make, under the same tag.
  if (redialRunning()) return step;
  if (step.act === "probe") {
    probeLink(function (alive) {
      // THE LINK ANSWERED: it is a link, and the page keeps exactly what it came back to. Nothing is said,
      // nothing is dialled, and the next frame that crosses proves it again.
      if (alive) return;
      resumeRedials += 1;
      repairTheLink();
    });
    return step;
  }
  resumeRedials += 1;
  repairTheLink();
  return step;
}

/**
 * THE LISTENER, AND WHY IT IS WIRING RATHER THAN A DECISION: `visibilitychange` fires twice that matter
 * here. The page hid - the absence begins, and whatever the page saw inside it is evidence for the gate, so
 * the saw-close mark is cleared here where the window opens. The page is visible again - the absence ends,
 * and what is left of it is `resumeOnVisible`'s to judge.
 */
function onVisibility() {
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    resumeSawClose = false;
    return;
  }
  resumeOnVisible(Date.now());
}

// THE RELAY CLIENT'S BUILD ONLY: the local client (`platform.js`) never imports this file, and a test
// harness imports it without a document - both answers are already the right ones for them.
if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("visibilitychange", onVisibility);
}

function answerRefusal(failure) {
  return carryOutRefusal(
    refusalAct(failure, { device: deviceHeld(), accountOrigin: ACCOUNT_ORIGIN }),
    stayActs(),
  );
}

// THE HANDSHAKE DEADLINE'S OWN STATE, and the probe's counters beside it. `handshakeSince` is the clock
// the status handler reads and writes through `handshakeStep`; the counters are CUMULATIVE and live here
// rather than only on `globalThis.__dial` because that object is REWRITTEN by every `startRemote()` -
// the same reason `redialsTried` above lives outside it.
let handshakeTimer = null;
let handshakeSince = null;
let handshakesTimed = 0;
let handshakesExpired = 0;
let handshakesExpiredAt = 0;

/** The deadline, where a person on the live page can read it: how many clocks started, how many ran out. */
function probeHandshake() {
  try {
    globalThis.__dial.deadline = {
      started: handshakesTimed,
      expired: handshakesExpired,
      expiredAt: handshakesExpiredAt,
      since: handshakeSince,
    };
  } catch {
    /* probe only: a page with no `__dial` is a page with no probe, not a page that must fail */
  }
}

/**
 * ONE CLOCK, FOR THE DIAL NOW IN FLIGHT. A second arm replaces the first - the redial window's dials chain
 * arms, and a timer left pending behind a newer one would fire on a dial that is no longer the current one.
 */
function armHandshake() {
  if (handshakeTimer !== null) clearTimeout(handshakeTimer);
  handshakeSince = Date.now();
  handshakesTimed += 1;
  // A REAL TIMER, and not a field the status poll reads late: the ticker that delivers statuses dies with
  // the client it ticks (`tick` below), and a deadline that depended on it could hang with the handshake
  // it was timing.
  handshakeTimer = setTimeout(handshakeExpired, HANDSHAKE_DEADLINE_MS);
  probeHandshake();
}

/** THE CLOCK IS GIVEN BACK - on ready, on close, on stop - and the timer with it, so nothing fires later. */
function cancelHandshake() {
  if (handshakeTimer !== null) clearTimeout(handshakeTimer);
  handshakeTimer = null;
  handshakeSince = null;
  probeHandshake();
}

/**
 * THE DEADLINE RAN OUT ON A DIAL THAT NEVER REACHED `ready`: treat it as refused (card t20261025-052106-b591).
 *
 * The clock is spent FIRST, so whichever of the two paths got here (this timer, or the status handler reading
 * the same fact a second later) leaves nothing pending behind a dial that is no longer the current one. Then
 * the fire decision's two guards, and then THE EXISTING RETRY PATH: the hung socket is closed - the same act
 * the redial window's own dial does - and `redialRefused` runs, three fresh dials and then the sentence ONCE.
 * NOTHING HERE SAYS ANYTHING ITSELF: a sentence without the redial having run is the mutant this order exists
 * to refuse.
 *
 * THE WORDS ARE ITS OWN (card t20261028-195314-6256, finding R10). This path used to hand `redialRefused` the
 * refused-dial sentence, "the relay refused this page" - over a dial the RELAY never answered, and over the
 * commonest way a person ever met that sentence. `HANDSHAKE_EXPIRED_SENTENCE` is what a clock running out has
 * to say: the page started a connection, the connection did not finish, and a reload starts another.
 */
function handshakeExpired() {
  cancelHandshake();
  if (handshakeFireAct(upNow(client), saidWhy) === "none") return;
  handshakesExpired += 1;
  handshakesExpiredAt = Date.now();
  probeHandshake();
  // NO PRE-DROP (finding R5). This used to stop the client and then ask for the redial - and `redialRefused`
  // returns at once while a bounded window is already spending its dials, so the page could close the last link
  // it had and then decline to replace it. The window's own first act is `redialNow`, which drops and dials
  // together: there is one place that does both, and it is not here.
  redialRefused({ ok: false, why: HANDSHAKE_EXPIRED_SENTENCE });
}

/**
 * THE PAGE'S OWN TWO ACTS FOR A SENTENCE IT STAYS TO SHOW, IN ONE PLACE BECAUSE THREE PATHS NOW OWE THEM.
 *
 * The order and the reason for it are `carryOutRefusal`'s; what this adds is that a refused credential, a machine
 * that stayed absent and a visit with no credential all speak through the SAME pair, so none of the three can
 * drift into stopping first and having the vague sentence drawn over it.
 */
function stayActs() {
  return {
    say: function (what) {
      saidWhy = true;
      announce(what);
    },
    stop: function () {
      try {
        if (client !== null && typeof client.stop === "function") client.stop();
      } catch { /* a link that refuses to close must not keep a person here */ }
    },
  };
}

/**
 * ONE MORE READ OF THE WINDOW (`absentStep`'s `again`): dial again, and let the status that dial brings be the next
 * read.
 *
 * A REDIAL RATHER THAN A QUESTION, because a relay has no other way to be asked: the peer STOPS its reconnect on
 * `NO_DEVICE_CLOSE` (`relay/peer.ts` - which is what keeps a page from sitting at `connecting…` over a machine
 * nobody is running), and the object decides "is this device here" at the dial. The redial carries this tab's peer
 * tag, so the socket this page's own last dial left behind is retired rather than counted (`relay/protocol.ts`
 * `PEER_TAG_PREFIX`, 2026-10-24): a window cannot fill the device with its own twins.
 *
 * THE TIMER ASKS THE WINDOW FIRST, WITH NO STATUS AT ALL, and that is what keeps the whole thing bounded: a client
 * torn down mid-read, or a dial that could not be made at all, leaves no status to be read, and the deadline is
 * then the only thing left to close the window on. A read also never outlives its question - a window that closed
 * while this timer slept (the machine came back, or the sentence is already said) dials nothing.
 */
function readAgain() {
  if (graceTimer !== null) return;
  graceTimer = setTimeout(function () {
    graceTimer = null;
    // WHAT THE LINK IS DOING NOW, rather than "no status at all": a socket the relay is still holding a gap later
    // is a device socket on the other side of it, and the read is not made (`heldStatus` and `absentStep`'s
    // `hold` carry the argument and the measurement).
    const step = absentStep(grace, heldStatus(linkPhase, linkWhy), Date.now());
    grace = step.grace;
    if (step.act === "say") {
      sayAbsent(heldStatus(linkPhase, linkWhy));
      return;
    }
    if (step.act === "nothing" || step.act === "hold") return;
    // THIS IS THE READ, SO THIS IS WHERE IT IS COUNTED. A status callback cannot count one: the page's own ticker
    // reports the same frozen answer every second, which read as three reads in two seconds on the dev stack and
    // spent the window before its first re-dial.
    grace = { rereads: grace.rereads + 1, since: grace.since, said: false };
    // THE ACT, ASKED FOR - the third of the three copies, and the one that had drifted: it stopped the client
    // and then asked `grace.said` AFTER the fresh `grace` above had already been set to `said: false`, so the
    // guard below could never fire and the page stopped a link that it then declined to replace.
    redialNow();
  }, ABSENT_GAP_MS);
}

/** A CLOSE THIS PAGE CAN NAME: the relay's own sentence and the one press (`closeAct` above). */
function sayClosed(status) {
  return carryOutRefusal(
    closeAct(status, { device: deviceHeld(), accountOrigin: ACCOUNT_ORIGIN }),
    stayActs(),
  );
}

/** THE WINDOW IS SPENT: the relay's own sentence, the reason word, and the one press (`absentAct` above). */
function sayAbsent(status) {
  return carryOutRefusal(
    absentAct(status, { device: deviceHeld(), accountOrigin: ACCOUNT_ORIGIN }),
    stayActs(),
  );
}

/** NO LEASE AND NO TICKET: the sentence, the reason word and the press, and the page stays (`noCredentialAct`). */
function noCredential() {
  return carryOutRefusal(
    noCredentialAct({ device: deviceHeld(), accountOrigin: ACCOUNT_ORIGIN }),
    stayActs(),
  );
}

/**
 * THE TUNNEL, STARTED ONCE. The transport is driven by its caller, so a page that never ticks is a page whose
 * heartbeat, idle timeout and reconnect never happen - hence `setTimeout(tick, TICK_MS)` below, and the same
 * shape the tested page uses (`loom-hq/apps/loom-relay/tests/relay_client_transport_test.ts`).
 */
export function startRemote() {
  try {
    globalThis.__started = (globalThis.__started || 0) + 1;
    // __dial - WHERE THIS CALL GOT TO (2026-10-18). Written at entry, so a call that returns at the guard
    // below is still recorded. `leaseLen` is here because the FIRST thing this function decides is whether it
    // has a lease at all: length 0 means it took the no-session branch and returned without dialling, which
    // is a different failure from a dial that did not connect. See the catch at the end of this function.
    globalThis.__dial = {
      entered: true,
      claimed: false,
      connected: false,
      threw: null,
      replaced: client === null ? null : (client.__dialId || "unnumbered"),
      leaseLen: leaseHeld().length,
      // THE ONE COUNT (finding R5): every re-dial this page has made, whatever asked for it.
      relinks: relinks,
      resume: {
        hiddenFor: resumeHiddenFor,
        redialed: resumeRedials,
        probed: resumeProbes,
        missed: resumeProbeSaid,
      },
      // THE LAST PING, RIDING THE SAME OBJECT: a redial rewrites this whole record, and a probe that answered
      // a moment before it is exactly what a person looking at the page wants to see beside the dial.
      probe: linkProbe,
    };
  } catch { /* probe only */ }
  if (client !== null) return;
  try {
    const ticket = ticketFromSearch(location.search);
    const lease = leaseHeld();
    // THE PARSED CREDENTIAL, NOT THE RAW TOKEN: `needsRenewal` reads `credential.exp`, and a string has no
    // `exp` - so `needsRenewal(<token>, now)` is `NaN <= RENEW_BEFORE_MS`, FALSE for a lease that expired an
    // hour ago. That is the bug a probe on the live page found (2026-10-18: refusals with the lease past its
    // time, and this gate false on every tick).
    const held = deviceHeld() === "" ? null : readCredential(safeStore(), deviceHeld());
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
      // NO LEASE IS A STATE THIS PAGE CANNOT EXPLAIN, SO IT DOES NOT SIT AT `connecting…` OVER IT (card
      // t20261022-032215-74eb) - AND IT NO LONGER LEAVES ON THE SPOT EITHER (2026-10-25, card
      // t20261025-022128-934f). What 74eb was right about survives whole: there is nothing here to wait for,
      // and no machine list, no pairing state and no agent state to put beside the sentence - the ACCOUNT is the
      // only surface that can say why nothing is happening (`accountAddress` above carries the argument). What it
      // got wrong is what `99439e3` found on the 403s: a page that replaces itself in the same turn has nowhere
      // to show the sentence it was owed. So it says what it knows, offers the account page as one press, and
      // stays.
      //
      // A TICKET IS THE ONE THING THAT STILL GOES OUT FIRST: a first visit arrives holding one, and the claim
      // is what turns it into a credential. Its refusal is the next state, and it says-and-stays too.
      const move = openingMove(ticket);
      if (move === "claim") {
        try {
          globalThis.__dial.claimed = true;
        } catch { /* probe only */ }
        void claim(ticket);
      } else noCredential();
      return;
    }
    client = new LoomClient({
      lease,
      origin: location.origin,
      peerTag: peerTag(),
      onStatus: (status) => {
        // THE FIELD IS `phase` (`relay/peer.ts` `PeerStatus`), NOT `kind`: this read `status.kind === "open"`,
        // a name that interface never had, so BOTH branches were dead, `announce` was never called, and the
        // page sat at `loading…` with its account line still the build-time sentence (measured 2026-10-18,
        // in production and against a locally-built client).
        try {
          globalThis.__peer = { phase: status && status.phase, why: status && status.why };
        } catch { /* a page that cannot write a global is not a page that must fail */ }
        // THE PHASE, KEPT FOR `dialingNow` ABOVE (card t20261028-042133-a642). The global is a probe for a
        // person reading the live page; this is the copy the gate reads, and it is written in the same place
        // so the two cannot disagree about what the peer last said.
        linkPhase = status && typeof status.phase === "string" ? status.phase : "";
        // AND THE SENTENCE WITH IT, for the window's timer (`heldStatus`): the phase says what the link is doing,
        // this says what the last answer WAS - and a stopped link whose last answer was the relay's no-machine is
        // the same fact a second later, not a new one.
        linkWhy = status && typeof status.why === "string" ? status.why : linkWhy;

        // A CLOSE DURING AN ABSENCE IS SEEN HERE OR NOWHERE (`resumeStep` above): the page is hidden, so
        // no ticker runs, and the one event a close produces is the status this callback is - the peer's own
        // `onLinkLost` the moment the close lands, or the ticker's read a second into being visible. Any
        // phase that is not `ready` is evidence the link left the page's hands, and the resume redial
        // stands down for whichever machinery already owns it (the peer's reconnect, the absent window, or
        // the handshake deadline).
        if (hiddenAt !== null && status !== null && status.phase !== "ready") {
          resumeSawClose = true;
        }

        // KEPT FOR A NAMED CRITERION (2026-10-18): "a handshake the relay refuses because the lease is past
        // its time makes the page renew itself once and come back". It is the operands of the gate below,
        // written where a person can read them from the live page (the tree does this with __peer and __sr).
        // IT EARNS ITS LINES: the two bugs this hunt found were both invisible without it. `needsRenewal` was
        // handed the RAW TOKEN, which has no `exp` - so the gate read `NaN <= 2min`, false for a lease an hour
        // past its time, and the branch never ran. Neither a NaN nor an empty read throws.
        try {
          globalThis.__renewProbe = {
            phase: status && status.phase,
            leaseHeld: lease !== "",
            heldParsed: held !== null,
            needs: held !== null && needsRenewal(held, Date.now()),
            already: renewal.askedFor() === lease,
          };
        } catch { /* probe only */ }
        // ============ AN ABSENT MACHINE IS READ AGAIN BEFORE IT IS BELIEVED ============
        //
        // Asked on EVERY status and not only on `NO_MACHINE`, because a window can also end with no answer at all
        // - a dial that never completes, a client torn down mid-read - and `ABSENT_DEADLINE_MS` is the only thing
        // that closes that one. `absentStep` is the whole decision; this is where its three acts are carried out,
        // and NONE of them navigates.
        const step = absentStep(grace, status, Date.now());
        grace = step.grace;
        if (step.act === "again") readAgain();
        else if (step.act === "say") sayAbsent(status);
        // ============ A HANDSHAKE THAT NEITHER COMPLETES NOR FAILS GETS A CLOCK ============
        //
        // Asked on EVERY status, beside `absentStep`, because two clocks watch one stream for two
        // failures: the grace window believes an ANSWER (there is no machine), this one believes the ABSENCE
        // of one - a dial in flight that never arrives and never refuses. `handshakeStep` is the whole
        // decision; this is where its four acts are carried out, and none of them navigates.
        const clock = handshakeStep(handshakeSince, status, Date.now());
        handshakeSince = clock.since;
        if (clock.act === "arm") armHandshake();
        else if (clock.act === "cancel") cancelHandshake();
        else if (clock.act === "fire") handshakeExpired();
        if (status && status.phase === "ready") {
          saidWhy = false;
          announce({ ok: true });
        } else if (leavingFor(status) === NO_MACHINE) {
          // ================= THE CREDENTIAL WAS ACCEPTED AND THERE IS NO MACHINE (Xiaohu's third case) =================
          //
          // The relay took this page's lease, and the object behind the device id answered in the one way a
          // browser can read: it accepted the socket and closed it with `NO_DEVICE_CLOSE` (`relay/peer.ts`
          // stops the reconnect on that code). `phase` is `stopped` for it, which is why this branch has to be
          // read BEFORE the general one below - that one would say "the link to that machine dropped" about a
          // machine that was never there.
          //
          // AND THIS BRANCH SAYS NOTHING AND GOES NOWHERE. It is a READ, not a conclusion: `absentStep` above has
          // just decided whether it spends one of the window's three, and the sentence belongs to the LAST one.
          // A machine that comes back inside the window produces no sentence, no control and no navigation,
          // because there was no event to report - which is Xiaohu's 2:25, and the whole of this card.
          //
          // WHAT 74eb WAS RIGHT ABOUT IS KEPT AND IT IS THE PART THAT MATTERS: nothing is in flight, so this is
          // not a timeout to wait out. It is five seconds of reading, and then the relay's own sentence and a
          // press - no longer a page that replaces itself over a machine that was about to be there.
        } else if (closeStep(status) === "say") {
          // ============ THE RELAY REFUSED THIS PAGE, AND PUT IT IN WORDS (R11) ============
          //
          // `closeStep` is the whole decision (a 1008 close carrying words of its own), and this is where its
          // one act is carried out: the relay's sentence VERBATIM, the reason word `refused`, and the account
          // page as one press. Before this branch the words went nowhere: `why` kept them inside
          // `socket closed: code=1008 reason="…"` for a log, and the page either said "the link to that machine
          // dropped" over a refusal it could have quoted, or said nothing at all and redialled into the same
          // refusal until a person gave up (the ninth browser on a device, the session the machine ended).
          //
          // THE ABSENT WINDOW ABOVE IS ASKED FIRST AND KEEPS ITS OWN CASE: a machine that is merely away must
          // produce no sentence until it is read again (`absentStep`), and `closeStep` excludes that code.
          if (!saidWhy) sayClosed(status);
        } else if (status && status.phase === "stopped") {
          // AND A RUNNING WINDOW KEEPS THIS BRANCH QUIET TOO: its reads tear a client down and dial again, so
          // `stop()` produces `stopped` statuses of this page's own making - and "the link to that machine
          // dropped" over a machine the page is still asking about is a sentence about an event that has not
          // happened.
          if (!saidWhy && grace.since === null) {
            announce({ ok: false, why: "the link to that machine dropped" });
          }
        } else if (
          // NOT `why !== null`: a REFUSED HANDSHAKE is reported as another dial in flight (`phase: dialing`,
          // `why: null` between attempts - measured 2026-10-18, 5 refusals with the lease 104s past its time
          // and not one renewal), so the failure this page must act on is not in the status stream at all.
          // What IS readable is local and stable, and it is the guard's own question (`renewalGuard` above):
          // the credential this page holds is past its time, the link is not up, and this credential has not
          // already been asked for. The first tick is a second after connect(), so the doomed handshake still
          // goes out and is still refused - and then this asks for a new lease, once, and dials again with it.
          status && renewal.due({ phase: status.phase, lease, held, now: Date.now() })
        ) {
          // A HANDSHAKE THE RELAY REFUSED. The relay answers NOT_ENTITLED before the 101
          // (loom-hq/apps/loom-relay/index.ts), and a browser reports only a failed handshake - never the
          // reason - so the page reads ITS OWN credential, which it can: needsRenewal is the same test the
          // relay is making. WHEN THE LEASE IS PAST ITS TIME, renewing is the one thing that fixes it, and it
          // is asked ONCE PER CREDENTIAL: a renewal that fails is a settled failure a person has to act on,
          // not a reason to keep knocking with the same dead lease. Measured 2026-10-18: this page retried a
          // refused lease every 30s forever, said nothing, and left a person looking at a page that would
          // never load.
          //
          // AND THE RE-READ MAY FIND THE CREDENTIAL FINE, which is not the same state and is not this branch's
          // "renew": the authority is what `renew()` reads with the credential in its hand, never this
          // callback's operand. Then nothing is owed to the account and the refusal was about the DIAL - which
          // `renew()` answers as the dial-again it is (finding R12), so this callback needs no second branch
          // for it: one fresh dial here, and the page's ONE clock concludes a dial that does not complete.
          renewal.asked(lease);
          void renew().then(function (r) {
            const move = renewalAnswer(r);
            if (move === "again") {
              // **THE CREDENTIAL THE RENEWAL WROTE, AND THE GUARD MOVES TO IT** (finding 2 of card
              // t20261020-0844): `renew()` set `LEASE_KEY` before it answered ok, so this is the same string
              // the `startRemote()` below will read - and without this line the success cleared the very
              // guard it was answering, which is the one ask a second the finding is about.
              renewal.renewed();
              // THE ACT, ASKED FOR - and the one place that was NOT stopping the client it replaced: it set
              // `client = null` and left the old peer's socket open. `redialNow` closes it, which is what the
              // other three copies always did.
              redialNow();
              return;
            }
            // THE ACCOUNT ANSWERED THIS RENEWAL WITH A NO, AND THE PAGE OWES IT THE SENTENCE BEFORE ANYTHING
            // ELSE HAPPENS (card t20261024-050844-59c9). A 403 does NOT leave any more - it stays, says which
            // of the account's four it was in the account's own words, and offers the account page as one
            // press - and a 401 keeps the answer it has had since `03ed`. That whole decision, and why the
            // sentence has to be drawn before the link is stopped, is `refusalAct` and `carryOutRefusal`
            // above.
            answerRefusal(r);
          });
        }
      },
    });
    client.__dialId = ++dialSeq;
    try {
      globalThis.__dial.connected = true;
    } catch { /* probe only */ }
    client.connect();
    // THE DIAL'S OWN CLOCK, ARMED AT THE DIAL rather than at the first status a second later: every
    // dial this page makes is owed the deadline, and this is where a dial begins. (`handshakeStep`
    // arms the peer's own dials, which never pass through here.)
    armHandshake();
    if (!tickerOn) {
      tickerOn = true;
      setTimeout(tick, TICK_MS);
    }
  } catch (e) {
    // THE SILENT KIND OF FAILURE, WHICH IS WHY THIS CATCH EXISTS: this function is reached from a promise
    // chain (`void renew().then(...)`), so an exception in here becomes an unhandled rejection - nothing on
    // the page, nothing in the log, and a status that freezes at whatever the previous client last said.
    // It is recorded and NOT re-thrown: the caller could do nothing with it either way, and a page whose
    // dial died should say so where a person can read it.
    try {
      globalThis.__dial.threw = String((e && e.message) || e);
    } catch { /* probe only */ }
  }
}

function tick() {
  // THE CHAIN DOES NOT DIE WITH A NULL CLIENT (card t20261025-052106-b591). Between the deadline's
  // drop of a hung socket and the redial window's first dial there is a macrotask with no client at all,
  // and a tick that landed in it would end the chain for good - no statuses, no heartbeat, a page that
  // looks alive and is not. A tick with no client is a no-op, and the chain outlives it.
  if (client !== null) client.tick();
  setTimeout(tick, TICK_MS);
}

async function claim(ticket) {
  try {
    try {
      globalThis.__sr.claim = "entered";
    } catch { /* probe only */ }
    // THE CREDENTIAL THIS EXCHANGE REPLACES (Xiaohu's option 2, card t20261020-071636-ed90): the account
    // revokes it as it issues the new one, so one tab holds one slot however many times Connect is pressed.
    // READ BEFORE THE CLAIM, because the claim is what overwrites the store.
    const device = deviceHeld();
    const replaced = device ? readCredential(safeStore(), device) : null;
    const got = await claimTicket({
      ticket,
      deviceId: device || null,
      clientId: replaced === null ? null : replaced.clientId,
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
      // THE ACCOUNT SAID NO TO THE TICKET, AND THAT IS THE WHOLE ANSWER: a ticket that was already spent, one
      // that never existed, and an account that will not take this browser are concluded ON THE ANSWER -
      // `claimTicket` has returned a failure - and not after waiting for a credential that is never coming.
      //
      // AND IT IS THE SAME ANSWER A REFUSED RENEWAL GETS (card t20261024-050844-59c9): the account's own
      // sentence, on the page he is looking at, with the account page as one press under it - not a navigation
      // that shows him neither. `too_many_clients` and `not_entitled` arrive on this path as often as on that
      // one, and a page that moved him for them said nothing about which it was.
      answerRefusal(got.failure);
      return;
    }
    const credential = got.credential;
    try {
      globalThis.__sr.claim = "ok";
    } catch { /* probe only */ }
    writeCredential(safeStore(), credential);
    // THE LEASE STRING TOO, AND IT IS A SECOND KEY ON PURPOSE: `leaseHeld` answers "does this tab hold a
    // lease it can dial with", and the map `writeCredential` fills is keyed BY DEVICE for `LoomClient`'s
    // sake. THE OTHER WRITER OF BOTH IS `renew()`, forty lines above, and it writes the same pair in the
    // same order for the same reason: a credential is not this tab's until these two agree. This comment
    // said "written here and only here" until 2026-10-20, which `renew()` had been contradicting since it
    // learned to store a renewal.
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

/**
 * SAY WHAT JUST HAPPENED, TO EVERYONE THE PAGE HAS TOLD TO LISTEN - THE ONE-SHOT QUEUE FIRST WRITTEN AND
 * `onSaid`'s hearers BESIDE IT.
 *
 * EXPORTED FOR THE REASON `openingMove` IS: what this function guarantees is a sequence, and a sequence inside
 * a page that only ever runs in a browser is a guarantee nothing can hold still. `tests/client_redirect_test.ts`
 * registers one hearer of each kind, announces twice, and requires the permanent one to have heard both -
 * which is the bug of 2026-10-24, written down in `onSaid` below.
 */
export function announce(what) {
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
  for (const fn of hearing) telling(fn, what);
  for (const fn of waiting.splice(0)) telling(fn, what);
}

/**
 * ONE BAD CALLBACK MUST NOT KILL THE OTHERS - THE GUARD, SHARED BY BOTH KINDS OF LISTENER.
 *
 * `splice(0)` empties the one-shot queue as it goes, so the FIRST callback to throw used to take every one
 * after it with it, permanently: they were already out of the array, so nothing could ever call them again.
 * That is exactly what `loading…` in production was - the provider line's callback never ran because an
 * earlier one on the same queue threw. A PERMANENT HEARER IS WORSE OFF STILL: it is called on every answer, so
 * an exception left to escape it takes the announcement out for the rest of the page's life.
 */
function telling(fn, what) {
  try {
    fn(what);
  } catch (e) {
    try {
      globalThis.__announceThrew = String((e && e.stack) || e);
    } catch { /* nothing to record */ }
  }
}

/**
 * WHAT THIS PAGE OWES A CALLER THAT ARRIVED BEFORE THE TUNNEL DID. The LOCAL CLIENT runs it immediately,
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
 * THE CALLBACK THAT HEARS EVERY ANSWER, AND NOT ONLY THE FIRST (card t20261024-050844-59c9).
 *
 * `whenCarried` ABOVE IS A ONE-SHOT ON PURPOSE: it is what the page owes the callers that arrived before the
 * tunnel did - the machine's name, the provider line, the session list - and each of them asks once and is
 * answered once. THE PANEL SUBSCRIBED THE REFUSAL'S OWN LINE THE SAME WAY, and a page that has been WORKING
 * spends that queue on its first `ready`: so a refusal arriving hours later reached no callback at all and
 * drew nothing. That is this card's defect in its other form - "it went back and said nothing", except the
 * sentence had been written and there was nobody left listening - and it is why the four sentences would have
 * been drawn NOWHERE on Xiaohu's own page, which had been up for four hours.
 *
 * A REFUSAL IS NOT THE FIRST ANSWER. It is the LAST one, and it needs a channel that is still there when it
 * arrives. `client/panel.js` is the one caller, and it is called on every answer the page makes.
 */
export function onSaid(fn) {
  hearing.push(fn);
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
 * THE PATH NEEDS NO TRANSLATION, AND THAT IS THE DESIGN RATHER THAN A COINCIDENCE: the RELAY CLIENT dials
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
  // THE MAPPING IS `machinePath`'S, and it is the ONE place that knows which paths belong to the machine
  // (2026-10-18): this function used to re-derive it a second time, from a regex over `location.pathname`.
  return new carriedSocket(scheme + location.host + machinePath(path));
}

/**
 * WHERE A PICTURE IN THE TRANSCRIPT IS FETCHED FROM, OVER THE TUNNEL.
 *
 * THE RENDERER BUILDS ITS PATHS FROM THE PAGE OWN MOUNT (`panel.js contentBase`), and on this home that
 * mount is the RELAY address: a picture the machine has at `/a/<id>/shown/<hash>` is therefore spelled
 * `/s/<id>/shown/<hash>` here, an address this edge does not have. So the prefix is put back to what the
 * machine calls it - the same one-path-two-layers rule `openConversationSocket` follows - and the BYTES
 * come down the tunnel as a blob, because a browser loading an <img> cannot be routed anywhere else.
 *
 * THIS IS THE ONE PLACE THAT KNOWS WHICH PATHS BELONG TO THE MACHINE (the caller asks for a picture and
 * never asks which home it is in): a path under this page own mount becomes the machine path, and
 * anything else is asked for as it stands.
 */
export const MISSING_ASSET = "data:,";

/**
 * WHAT AN ELEMENT IS HANDED WHEN THE MACHINE'S BYTES COULD NOT BE FETCHED: `MISSING_ASSET`, and NEVER `path`
 * (2026-10-21, card t20261022-030939-c6a3).
 *
 * THE FALLBACK USED TO BE `path`, AND ON THIS HOME THAT PATH IS AN ADDRESS THIS EDGE DOES NOT HAVE. `path` is
 * the MACHINE's own spelling (`/a/<session>/upload/<id>`, rewritten by `machinePath` above) and the page's
 * mount on this home is the RELAY's (`/s/<session>/...`); the relay's own router answers anything that is not
 * the document or a `/d/<id>/...` socket with `routeOf` -> null -> 404 "this relay routes by device id and
 * this URL names none". MEASURED (rig run 2026-10-21, deployed edge): the <img> got exactly that URL, the edge
 * answered 404 67 bytes, and the machine - asked the same path with its own cookie, at the same moment -
 * answered 200 with the PNG. So the fallback bought nothing and cost two things: a bounce off the edge for
 * every failed picture, and a console 404 in a place no person looks.
 *
 * WHAT `MISSING_ASSET` BUYS IS THE CALLER'S OWN ERROR PATH: an <img> given bytes that are not an image FIRES
 * `error`, so `conversation.js` `drawChips`'s handler runs and the chip becomes `chip gone` - the picture
 * dropped (`.chip.gone img { display:none }`) and the name struck through, which is what "the image is gone"
 * looks like on this page. A `blob:` URL of a transparent pixel would draw an empty square and say nothing.
 *
 * A FUNCTION OF ITS OWN for the same reason `upNow` is: this is the decision, and a test can hold it.
 */
export function assetSrc(came) {
  return came === null ? MISSING_ASSET : came;
}

/**
 * THE ADDRESS AN APP PAGE IS LOADED FROM ON THIS HOME, WHEN IT CAN BE ONE: a REAL URL on the relay's own
 * origin, `/d/<device>` + the machine's own path (2026-10-22, card t20261022-032133-ed06).
 *
 * WHY THE DEVICE IS IN IT. Two things inside an app page are resolved by the BROWSER and cannot be answered by
 * anything unless they land on an address someone serves: the app's own socket, which it derives from
 * `location` (`loom/library/task-board/page/app.js`: scheme + host + pathname + `/ws`), and the root-absolute
 * `/theme.css` it links. The socket lands on whatever origin the document is at, at the document's own path
 * plus `/ws` - so the document's path has to be ONE THIS EDGE ROUTES, and `/d/<id>/...` is the only shape it
 * routes by (`apps/loom-relay/routing.ts` `routeOf`). The edge admits that socket as the class's fourth
 * member and the machine admits it by the page token spliced into its own bytes.
 *
 * WHY NOT A LEASE IN THE ADDRESS, which is the obvious place to put one: a navigation has no header to carry a
 * credential, and a query is not inherited by a subresource - so `app.js` would arrive with nothing at all. The
 * credential rides the PAGE's socket instead, and `frameTransport` below is how a frame's requests get there.
 *
 * NULL MEANS "THIS IS NOT AN APP PAGE, OR THIS PAGE KNOWS NO DEVICE": an upload and a shown picture keep the
 * blob path, because an `<img>` is not a document and has no base URL to get wrong.
 */
export function appFrameAddress(path) {
  const device = deviceHeld();
  if (device === "") return null;
  const asked = machinePath(path);
  if (!APP_PAGE.test(asked)) return null;
  return "/d/" + encodeURIComponent(device) + asked;
}

/** The machine's own spelling of an app page and everything under it, one regex, named once. */
const APP_PAGE = /^\/a\/[^/]+\/app\/[^/]+\//;

/**
 * IS `path` A PATH THIS PAGE WILL CARRY TO THE MACHINE FOR A FRAME? The service worker sends what it took off
 * the frame's address - which is already the machine's spelling, because `/d/<device>` is a prefix and not a
 * translation - and this is the page's half of that agreement (`relay/peer/sw_source.ts` `CARRIED_FRAME` is
 * the other half; `tests/relay_app_frame_test.ts` holds the two against each other).
 */
export function carriedPath(path) {
  const asked = String(path || "");
  return APP_PAGE.test(asked) ? asked : null;
}

/** The worker this page registers, and the one promise about whether a frame can be given a real address. */
let transport = null;

/**
 * WHETHER THE FRAME'S REQUESTS CAN BE CARRIED, asked once and remembered: the service worker registered, and
 * THIS PAGE CONTROLLED BY IT (`clients.claim()` makes that true without a reload, which is why the frame can be
 * a real address on the first open rather than the second).
 *
 * FALSE IS A REAL ANSWER AND IT IS NOT AN ERROR: a browser that refuses service workers, a page that is not a
 * secure context, and a registration that never arrives all mean the frame has no same-origin address to be
 * given - and the blob path below is what it gets then, which is what this page did before any of this
 * existed. What must NOT happen is a blob standing in for a REFUSAL the machine made: a machine's 401 is
 * carried into the frame as a 401, by the worker, and never turned into a stand-in document here.
 */
export function frameTransport() {
  if (transport !== null) return transport;
  if (typeof navigator === "undefined" || !navigator.serviceWorker) {
    transport = Promise.resolve(false);
    return transport;
  }
  const workers = navigator.serviceWorker;
  workers.addEventListener("message", function (event) {
    carryFor(event);
  });
  transport = workers.register(SERVICE_WORKER_PATH).then(function () {
    return workers.ready;
  }).then(function () {
    if (workers.controller !== null) return true;
    return new Promise(function (resolve) {
      const at = setTimeout(function () {
        resolve(false);
      }, 5000);
      workers.addEventListener("controllerchange", function () {
        clearTimeout(at);
        resolve(workers.controller !== null);
      });
    });
  }).catch(function () {
    return false;
  });
  return transport;
}

/**
 * THE PAGE'S HALF OF A CARRIED REQUEST: the worker asks, this answers, and the answer is the machine's own
 * response - status, headers and bytes - over a port of its own.
 *
 * IT IS `send`, AND THAT IS THE ENTITLEMENT ARGUMENT (`apps/loom-relay/index.ts` `clientSocket`): the bytes
 * travel down the ONE socket this page opened, which the edge admitted on a client lease and which the
 * machine's own door mark admits at the far end. Nothing here reads a credential and nothing here can invent
 * one - so a page with no lease answers in a sentence, and the frame shows that sentence.
 */
export function carryFor(event) {
  const data = event && event.data;
  if (!data || data.loom !== "carry") return;
  const port = event.ports && event.ports[0];
  if (!port) return;
  const asked = carriedPath(data.path);
  if (asked === null) {
    port.postMessage({
      loom: "refused",
      status: 403,
      reason: "this page carries app pages, and that path is not one",
    });
    return;
  }
  // A CARRIED POST IS THE APP'S DATA AND KEEPS ITS METHOD AND BODY (card t20261024-022904-fb60): the worker
  // read the body off the frame's request and handed it here, because a body can only be read once. A GET
  // stays exactly what it was - `cache: "no-store"` and nothing else.
  const init = data.method === "POST"
    ? {
      method: "POST",
      cache: "no-store",
      body: data.body ?? new Uint8Array(0),
      headers: data.type ? { "content-type": data.type } : undefined,
    }
    : { cache: "no-store" };
  send(asked, init).then(function (res) {
    if (!res) {
      port.postMessage({
        loom: "refused",
        status: 502,
        reason: "the machine did not answer",
      });
      return;
    }
    return res.arrayBuffer().then(function (body) {
      const headers = [];
      res.headers.forEach(function (value, name) {
        headers.push([name, value]);
      });
      port.postMessage(
        { loom: "carried", status: res.status, headers: headers, body: body },
        [body],
      );
    });
  }, function (e) {
    port.postMessage({
      loom: "refused",
      status: 503,
      reason: String((e && e.message) || e),
    });
  });
}

/**
 * WHERE AN ELEMENT'S BYTES COME FROM ON THIS HOME — and a FRAME is a different question from a picture.
 *
 * **A FRAME IS A REAL SAME-ORIGIN URL OR IT IS A SENTENCE. IT IS NEVER A `blob:`** (card
 * t20261024-022904-fb60, and 3da2 for the shape alone). A `blob:` document has an OPAQUE origin: nothing
 * inside it resolves, so `/theme.css` and `app.js` are never requested at all, and an app that lives there
 * is a third kind of app in the one area where the design is already hardest — while the browser it would
 * be supporting is one that cannot register a service worker, which in 2026 is nothing that runs this page.
 *
 * So the rejection below is the answer, not a fallback: `conversation.js` catches it and puts the sentence
 * in the panel. A refusal a person can read beats a stand-in document that looks like a broken app.
 *
 * PICTURES KEEP `blobUrl`: a `/shown/<key>` fetch has no frame, no document and no origin, so the bytes are
 * the only thing that can be handed over.
 */
export function assetUrl(path) {
  const frame = appFrameAddress(path);
  if (frame !== null) {
    return frameTransport().then(function (up) {
      if (up) return frame;
      throw new Error(FRAME_NEEDS_WORKER);
    });
  }
  return blobUrl(path);
}

/** What the panel says when it cannot give a frame a real address, in a person's words. */
export const FRAME_NEEDS_WORKER =
  "this browser cannot show an app here: an app is carried by this page's service worker, and this " +
  "browser did not start one (a private window, a blocked worker, or a page served over plain http). " +
  "There is no second kind of app to fall back to.";

/** THE MACHINE'S BYTES AS A `blob:` URL - what an `<img>` is handed, and the frame's own fallback. */
function blobUrl(path) {
  const asked = machinePath(path);
  return send(asked, { cache: "no-store" }).then(function (res) {
    if (!res || !res.ok) return assetSrc(null);
    return res.blob().then(function (blob) {
      return assetSrc(URL.createObjectURL(blob));
    });
  }, function () {
    return assetSrc(null);
  });
}

/**
 * WHERE THIS PAGE'S OWN APP IS, for a move that leaves a settings ADDRESS: the sheet's `close` there is a
 * navigation rather than a fragment drop, because the address is a place (`client/panel.js`
 * `settingsViewClose`).
 *
 * ON THIS HOME IT IS `/client/` UNDER THE DEVICE THE PAGE WAS SERVED FOR - `mount` is `deviceMount()`, the
 * `/d/<device>` prefix the edge puts every page under, and the one thing this home has to add to the answer
 * the machine gives (`platform.js` `appAddress` returns `/` flat, where there is no prefix to keep).
 */
export function appAddress(mount) {
  return String(mount || "") + "/client/";
}

/**
 * WHERE A SESSION IS ADDRESSED HERE: the RELAY address. /a/<id> names nothing on this edge - its root
 * serves the RELAY CLIENT's document and a session is that same document at another address - and the machine is
 * asked /a/<id> once the request is inside the tunnel (one path at two layers, as everywhere else).
 */
export function sessionAddress(id) {
  // A MISSING ID HAS NO ADDRESS (card t20261024-034422-d92f, 2026-10-24). `encodeURIComponent(undefined)` is
  // the STRING "undefined", so this line minted `/s/undefined` for any caller without an id - and the edge
  // really answers that, because `/s/<anything>` is the client DOCUMENT and the machine is what says whether
  // a session exists (library: `relay-s-address-is-a-page-not-a-key`; pinned in loom-hq
  // `apps/loom-hq/tests/relay_session_address_test.ts`). Refusing the ADDRESS at the edge would be a second
  // answer to a question loomd already answers, so the SPELLING is refused here, at the one place that makes
  // it: a browser navigating to `/s/undefined` was a page asking for the address of nothing.
  //
  // THE ANSWER IS THE EMPTY STRING, which is not an address at all - every caller checks it before it puts
  // one in an `href` or a `history.pushState`, and it is what a caller that forgets gets, where a null would
  // concatenate into "null/upload". IT IS NOT A THROW: one of those callers is a click handler
  // (`client/conversation.js` `switchTo`), where an exception is a press that does nothing and says nothing.
  // The machine's own home refuses in exactly this shape (`client/platform.js`), so a row behaves alike on
  // both.
  if (typeof id !== "string" || id === "") return "";
  return "/s/" + encodeURIComponent(id);
}

/**
 * THE PATH A MACHINE KNOWS FOR SOMETHING THIS PAGE NAMES.
 *
 * THE PAGE ADDRESSES THE MACHINE THROUGH ITS OWN MOUNT (`base`), and on this home that mount is the
 * RELAY address: a picture the machine has at /a/<id>/shown/<hash>, an upload it takes at
 * /a/<id>/upload and an app it serves at /a/<id>/app/<name>/ are all spelled /s/<id>/... here. This puts
 * the prefix back, and it is THE ONE PLACE that knows which paths belong to the machine.
 */
export function machinePath(path) {
  // **ANY SESSION'S ADDRESS, NOT ONLY THIS PAGE'S** (2026-10-22, card t20261022-043219-09eb). The rule used to
  // be "rewrite the page's own session", which is every path a SESSION page asks for — but the picker uploads a
  // picture under the row it has just made, and that row is not the page it is standing on: the request would
  // have gone down the tunnel still spelled `/s/<id>/upload`, which is an address loomd does not have.
  //
  // **AND THE EDGE'S DEVICE PREFIX COMES OFF FIRST** (2026-10-24, card t20261023-235935-762c). The relay client
  // is served under `/d/<device>`, and `contentBase()` is `location.pathname`, so every address this page builds
  // from it — a picture's `/shown/<key>`, an upload, an app frame — begins with that pair. It was sent down the
  // tunnel still spelled `/d/<device>/s/<id>/shown/<key>`, which is not an address loomd has, so the fetch
  // failed and a picture became a broken glyph. THIS is the one place that knows which paths belong to the
  // MACHINE (the comment above says so), so the prefix comes off here rather than at each of the three callers.
  //
  // The `?? "/"` is not decoration: `/d/<device>` with nothing after it is the client's root, and the machine's
  // own spelling of that root is `/`.
  const onMachine = /^\/d\/[^/]+(\/.*)?$/.exec(path);
  const from = onMachine === null ? path : (onMachine[1] ?? "/");
  const mine = /^\/s\/([^/]+)(\/.*)?$/.exec(from);
  if (mine === null) return from;
  return "/a/" + mine[1] + (mine[2] ?? "");
}

/**
 * A REQUEST THE MACHINE ANSWERS, SENT BY THE PAGE: over this edge it has to ride the tunnel.
 */
export function machineFetch(url, init) {
  return send(machinePath(url), init);
}
