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
// THE SEAM'S OWN COPY: relay/seam.ts is the source and tools/seam_paths.ts renders this.
import { SEAM } from "../relay/seam.generated.ts";
import { parseClientLease } from "../relay/lease.ts";
import {
  claimTicket,
  clearCredential,
  deviceFromPanelPath,
  mintTicket,
  needsRenewal,
  readCredential,
  RENEW_BEFORE_MS,
  renewCredential,
  ticketFromSearch,
  UNREADABLE_REFUSAL,
  writeCredential,
} from "../relay/peer/credential.ts";
// THE RULES THIS HOME MUST ANSWER THE SAME WAY AS THE LOCAL CLIENT. NOT FROM `./platform.js`: the build
// substitutes that specifier with THIS FILE (`tools/client_build.ts` `PLATFORM_SEAM`), so the import would
// resolve to this file asking for itself - and the stub's no-ops are bytes this build must not carry.
import { SESSION_PREFIX, sessionSegment, socketUrl } from "./platform.shared.js";
import { tunnelWebSocket } from "../relay/peer_ws.ts";
import {
  DEVICE_UNANSWERED_CLOSE,
  DISCONNECTED_CLOSE,
  NO_DEVICE_CLOSE,
  TOO_MANY_SOCKETS_CLOSE,
} from "../relay/protocol.ts";

// WHERE THIS PAGE'S ACCOUNT IS, READ FROM THE DOCUMENT. See the note above the imports for why it is
// not a constant of the build any more; `relay/peer/account_origin.ts` carries the whole argument, and
// the line the document holds is the global it reads.
const ACCOUNT_ORIGIN = documentAccountOrigin();

/**
 * WHERE THIS PAGE'S ACCOUNT IS, FOR THE ONE ROW THAT ASKS IT FOR THE ADDRESS (`client/panel.js`, the phone's account
 * row). `GET /apis/servers` answers `account_email` and is CORS-open to this host WITH credentials - it is the route
 * the relay's own front door draws its header from - and this page is on the same SITE as the account, so the
 * `SameSite=Lax` session cookie rides (see `relay/peer/account_origin.ts` and `loom-hq/docs/relay-front-door.md` §1).
 *
 * THE MACHINE'S HOME ANSWERS `""` TO THE SAME QUESTION (`client/platform.js`): from the machine's own address that
 * fetch is cross-site, so the cookie never arrives.
 */
export function accountOrigin() {
  return ACCOUNT_ORIGIN;
}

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
const PEER_TAG_KEY = "loom.client.peer";
const TICK_MS = 1000;

/**
 * WHERE ONE MACHINE'S LEASE LIVES, IN THE STORE EVERY TAB SHARES. THE DEVICE IS PART OF THE KEY, and it is the
 * only thing that is: this browser holds one lease per machine, two tabs on ONE machine hold the SAME lease
 * (which is what "an authorisation for the browser" means), and two tabs on two machines never read each
 * other's.
 */
function leaseKeyFor(device) {
  return LEASE_KEY + ":" + device;
}

/**
 * THE LEASE THIS BROWSER HOLDS FOR THE MACHINE IN THE ADDRESS, or the empty string.
 *
 * `localStorage` AND NOT `sessionStorage` (card t20261031-194335-9947, the owner's overnight tab): a browser
 * discards a sleeping tab's `sessionStorage`, and what that discarded was the lease AND - in the design this
 * replaced - the device id beside it, so the page could not even ASK for a new one. A LEASE IS AN
 * AUTHORISATION FOR THE BROWSER, bounded by its own `exp` (`CLIENT_LEASE_MS`, fifteen minutes): every tab of
 * this browser shares it, and its SHORT LIFE is what makes sharing it safe.
 *
 * AN ENTRY PAST ITS `exp` IS ABSENT, and that is asked HERE rather than by each caller: the relay refuses an
 * expired lease with bytes that name neither the lease nor the path, so a page that dialled with one spent a
 * dial to learn what it already knew. `parseClientLease` is the relay's own reader (`relay/lease.ts`), so
 * "expired" means here exactly what it means at the edge.
 */
export function leaseHeld() {
  const device = deviceHeld();
  if (device === "") return "";
  let held = "";
  try {
    held = localStorage.getItem(leaseKeyFor(device)) || "";
  } catch {
    // A browser that refuses storage (a private window) holds no lease, and saying so is the honest answer.
    return "";
  }
  if (held.indexOf("loom-client.") !== 0) return "";
  // WHAT THIS PAGE MAY CONCLUDE FROM A TOKEN IT CANNOT READ IS NOTHING. Verifying a signature is the RELAY's
  // (`relay/lease.ts` `verifyClientLease`), and a page that threw away a token it could not parse would be
  // inventing a second, weaker verification rule and a wrong answer to "may I dial". What it CAN read is its
  // own deadline, and that is the fact the page needs: a lease whose `exp` has passed is ABSENT, and one with
  // no readable deadline is dialled with and judged by the only end that can judge it.
  const parsed = parseClientLease(held);
  if (parsed !== null && !(parsed.fields.exp > Date.now())) return "";
  return held;
}

/**
 * THE MACHINE THIS PAGE IS FOR, FROM ITS OWN ADDRESS AND FROM NOWHERE ELSE: `/server/<id>/...`
 * (`relay/peer/credential.ts` `deviceFromPanelPath`).
 *
 * IT IS IN NO STORE AT ALL, and that is the whole correction of card t20261031-194335-9947. An address cannot
 * be discarded by a browser that sleeps a tab, so a page opened tomorrow on the same bookmark still knows
 * which machine it is for - and can mint a lease for it with no Connect press (`mint` below). What the page
 * must never do is GUESS, so a path that names no machine answers "" and the visit is told it names none
 * (`noCredentialAct`).
 */
export function deviceHeld() {
  try {
    const path = (typeof location !== "undefined" && location && location.pathname) || "";
    return deviceFromPanelPath(path) || "";
  } catch {
    return "";
  }
}

/**
 * TAKE THE TICKET OUT OF THE ADDRESS BAR, NOW, and keep the value the caller already read.
 *
 * THE TRADE THIS KEEPS SMALL (card t20261031-194335-9947): `?t=` is a one-time secret in an address bar, which
 * is a place secrets leak from - a history entry, a screenshot, anything the browser syncs. It is stripped
 * with `history.replaceState` in the SAME TURN it is read, BEFORE the exchange is awaited, so the window is
 * one frame rather than one round trip to the account. A POST-only landing would keep it out of the address
 * entirely and cost a form submission inside an installed home-screen app, which the card judged worse.
 *
 * A BROWSER THAT REFUSES `history` IS NOT AN ERROR: the address keeps a ticket that was spent a moment later,
 * and everything else on this page still works.
 */
function stripTicket() {
  try {
    const here = new URL(location.href);
    if (!here.searchParams.has(SEAM.TICKET_PARAM)) return;
    here.searchParams.delete(SEAM.TICKET_PARAM);
    const search = here.searchParams.toString();
    history.replaceState(null, "", here.pathname + (search === "" ? "" : "?" + search) + here.hash);
  } catch { /* a browser that refuses history keeps the address it has */ }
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
 * object retires the socket holding the same tag on the same path before it counts places. One tag per TAB,
 * and this is the ONE thing on the page that is still `sessionStorage` (`leaseHeld` above moved to
 * `localStorage` on 2026-10-31, and the difference is what each one is about: a lease is the BROWSER's, a
 * redial tag is THIS TAB's). One socket per path is what makes that safe - the twin a redial names is this
 * tab's own, and a tab never holds two live sockets on one path.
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
 * A RENEWAL IS A REQUEST TO THE ACCOUNT, made when this page's own credential is past its time - read off a
 * status callback, which arrives once a second, and off the one timer below. What must not happen is one request
 * a second, and the two ends of this one link answered that question two ways: `loombot/relay.ts` floors the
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
export function renewalGuard(readLease, readDevice) {
  // WHICH MACHINE THE ASK WENT OUT FOR, BESIDE WHICH LEASE IT WAS ABOUT (card t20261031-194335-9947). The
  // record was the lease string alone, and the store is now shared by every tab of this browser - so a lease
  // another tab wrote for another machine is readable from here, and a guard that compared leases only could
  // conclude that a credential this tab never asked about had already been asked for, leaving that machine on
  // a dead lease for ever. The pair is what "this tab has asked for this" means.
  let renewedFor = "";
  let renewedForDevice = "";
  const deviceNow = () => {
    try {
      return typeof readDevice === "function" ? String(readDevice()) : deviceHeld();
    } catch {
      return "";
    }
  };
  return {
    /**
     * IS THIS STATUS ONE THE PAGE HAS TO ASK THE ACCOUNT FOR A NEW LEASE ON?
     *
     * THE CREDENTIAL'S DEADLINE IS THE ACCOUNT'S AND NOT THE LINK'S: `exp` inside the lease is the one clock
     * that decides when this page asks for a new one, and it does not care whether the link is up.
     *
     * THAT SENTENCE IS THE WHOLE FIX OF CARD t20261029-044226-1af0. This read `seen.phase !== "ready" && ...`
     * - a clause standing in for "the link is not up", which is not this question and is not even the same
     * subject: a page that stayed CONNECTED never asked, so after `CLIENT_LEASE_MS` (15 min) it held an expired
     * credential and nothing in it noticed, and a refresh was the only cure (a fresh page starts not-ready, so
     * the clause let the guard fire). A credential's expiry has nothing to do with whether the link is up;
     * `needsRenewal` already asks the only question there is.
     */
    due(seen) {
      if (seen.lease === "" || seen.held === null) return false;
      if (renewedFor === seen.lease && renewedForDevice === deviceNow()) return false;
      return needsRenewal(seen.held, seen.now);
    },
    /** The ask has gone out for THIS credential OF THIS MACHINE, and is not asked for again while it is. */
    asked(lease) {
      renewedFor = lease;
      renewedForDevice = deviceNow();
    },
    /** It SUCCEEDED: the store holds the credential the renewal wrote, and that is the one now spent. */
    renewed() {
      renewedFor = readLease();
      renewedForDevice = deviceNow();
    },
    /** The lease this page has already asked for - the `already` operand of the probe in `startRemote`. */
    askedFor() {
      return renewedForDevice === deviceNow() ? renewedFor : "";
    },
  };
}

/**
 * HOW LONG UNTIL THIS CREDENTIAL MUST BE RENEWED - `exp - RENEW_BEFORE_MS - now`, all three read off the lease's
 * own clock. THIS IS THE RENEWAL TIMER'S WHOLE ARMING RULE, in a function so that the rule can be held still
 * without a browser (the page only ever runs in one, which is why every decision in this file is a function).
 *
 * `null` means there is no credential to arm anything from. ZERO means the moment has already passed: the page
 * asks now, rather than scheduling a wait that is already over - which is what a tab whose timers the browser
 * throttled while it was hidden comes back to.
 */
export function renewalDelay(held, now) {
  if (held === null || held === undefined || typeof held.exp !== "number") return null;
  return Math.max(0, held.exp - RENEW_BEFORE_MS - now);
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
// THE ONE RENEWAL TIMER PER CONNECTION (`armRenewal` below): armed from the credential's own `exp`, cancelled
// when the connection goes and re-armed when a renewal writes a new credential. Declared with the other
// page-wide `let`s, above every reader, for the TDZ reason given twice above.
let renewalTimer = null;
// AND THE LEASE AN ASK IS IN FLIGHT FOR, or "" - the floor under a re-mint. NOT the guard's `renewedFor`: that
// one answers "has this credential had its ask?" and the answer outlives the ask, which is right for a stream
// of statuses (ask once) and wrong for a dial (a refused dial is new evidence that the credential is dead).
let askingFor = "";
// THE PHASE THE PEER LAST REPORTED - and it is only for the PROBES now, never for a decision: what a decision
// asks is `client.status()`, which is the peer's own live answer (see `dialingNow` below). Written by the
// status handler and nowhere else.
let linkPhase = "";
// WHETHER THE LINK WAS UP ON THE LAST STATUS (`linkUpStep` above): the ack for an answered join and the
// machine's hello are two statuses about ONE connection, and only the first of them is a state change. Declared
// with `linkPhase` for the reason given there - the status handler is below every one of these.
let linkUp = false;
/** AND THE LAST SENTENCE THE LINK SAID, kept with the phase for the absent window's timer (`heldStatus`). */
let linkWhy = "";
// THE PROBE'S COUNTS, cumulative across the re-entries that rewrite `globalThis.__dial`: a person reading the
// live page must be able to count the questions and the misses whatever that object was rewritten to since.
let resumeRedials = 0;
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
// ============ AND THE ONES THAT HEAR THE LINK COME UP (card t20261101-013054-4075) ============
//
// A THIRD CHANNEL, AND THE THREE ANSWER THREE DIFFERENT QUESTIONS. `waiting` is what the page owes a caller that
// arrived BEFORE the link did, and it is spent on the first answer (`whenCarried`). `hearing` is every answer the
// page ever makes (`onSaid`). This one is every time a link COMES UP, for the whole life of the page - which is
// the question an object built ON a link has to keep asking, because the link under it can be replaced and the
// object cannot tell.
const upHeard = [];
// HOW MANY TIMES A LINK HAS COME UP ON THIS PAGE - ONE NUMBER PER CONNECTION, and deliberately not the client's
// identity: `relay/peer.ts` reconnects INSIDE one client, so two joins can share a client object while the
// WebSocket under both of them is a different one. A thing riding a connection needs the connection's number.
let linkGen = 0;

/**
 * ONE REQUEST, DOWN THE TUNNEL. `client.call` takes an HTTP shape and the relay hands it to the loombot on the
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
 * (inside a refused dial's budget and inside an expired handshake clock, both of which this card deletes), with a
 * fifth copy in `linkDead`'s own prose. `upNow`'s comment claimed it had been "named once"; three other copies
 * stayed, so the page had four opinions about one question, and `tunnelUp`'s `held !== undefined` was an opinion
 * the other three did not have - exactly the drift a merge removes. THE PREDICATE IS THIS FUNCTION, it is
 * `upNow`, it takes the link as its argument so a test can hold it, and every caller in this file asks it:
 * `send` TWICE (a request's door, and the flush `joined` wakes into a queue again), `askForLease` (the
 * renewal's own re-dial: the arm keeps the socket and asks for a dial only when there is no link left to
 * keep), `linkIsDead`, and `resumeOnVisible`. Nothing else in this file may spell `ready === true` again,
 * and `tests/client_one_rule_test.ts` checks the spelling (a caller of `upNow` needs no permission).
 *
 * AND TWO MORE ASK IT ABOUT A LINK A STREAM CAN RIDE (2026-11-07, card: the phone's connect/disconnect loop):
 * `whenHandshaken` (the fork's own answer: a socket built at a link-up must not wait for the next tick of a
 * clock when the link is already handshaken) and `handshakeAnswered` (the status handler's drain, which is the
 * one place this page learns the handshake has landed). They are the same question the two above ask - is there
 * a link NOW - and they exist because `joined` and `ready` are two different facts.
 *
 * `relinkNow` WAS NAMED HERE AND IT IS NOT ONE OF THEM: it asks the one act (`redialNow`) for a link, and
 * the act is what asks this predicate. A name in this list that does not call it is drift.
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
      // A QUEUED SEND FLUSHED TOO EARLY GOES BACK IN THE QUEUE (2026-10-29). The link is announced on
      // `joined`, which drains this queue ONE MESSAGE BEFORE the tunnel's key is made - and `client.call` on a
      // link that is not handshaken is REFUSED rather than queued (see `upNow`), so a flush at `joined` would
      // lose the request. The queue is the same queue: the `ready` status drains it, a message later.
      if (!upNow(client)) {
        waiting.push(up);
        return;
      }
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
 * (`loombot` reads exactly that header for the pre-check).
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
 * "nothing to renew" answer below - which is ONE dial, and its conclusion is the relay's to give (this card
 * deleted the page's own ten-second handshake clock; `docs/relay-design.md` §3). When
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
    // rejoined it. The only words this page may trust for a decision the far end made are the relay's own close,
    // carrying a code from the private-use band it numbers its answers in - and a refused handshake is not that.
    // So say what is known and what to do:
    //
    // AND `ok` HERE MEANS THE CREDENTIAL IN THE STORE IS GOOD - NOT THAT A NEW ONE WAS WRITTEN (2026-10-28,
    // finding R12 of `docs/relay-review-2026-10-28.md`).
    //
    // THIS USED TO BE A FAILURE WITH A FLAG ON IT: `{ ok: false, why: NOT_ADMITTED_SENTENCE, nothingToRenew:
    // true }`. The flag existed so `renewalAnswer` could route the answer to a bounded retry instead of the
    // sentence it used to buy three dials for - a sentence that had to travel on an object meaning "refused" so
    // one caller that read the flag could tell the two apart. Nothing else could. R12's premise is what makes
    // that unreachable: the only caller reaches here from `renewal.due`, which REQUIRES `needsRenewal`, so this
    // branch fires only when the store moved under the page between the two tests - a race, not a state.
    //
    // SO THE ANSWER IS WHAT THE FACT IS: nothing needed renewing, the dial with what the store now holds is the
    // next move, and it is ONE dial. Its conclusion belongs to the ONE clock every dial this page makes already
    // owes (one dial, whose conclusion is the relay's word or the page's next look, never a clock) - which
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
    // AND THE KEY THE NEXT DIAL READS, WHICH IS THE ONE NAMED FOR THIS MACHINE. `writeCredential` writes the
    // credential record; `leaseHeld` - what `startRemote` hands the client - reads the lease token under
    // `leaseKeyFor(<device>)`, and only the exchange that spends a ticket wrote it. A renewal that left it
    // alone would dial again with the dead token and be refused all over again (found 2026-10-18 by asking
    // the live page what it held).
    safeStore().setItem(leaseKeyFor(next.credential.deviceId), next.credential.lease);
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

/**
 * THE ONE ASK FOR A NEW CREDENTIAL, and the one place a renewal's success is acted on.
 *
 * IT IS CALLED FROM THREE PLACES AND IT IS THE SAME ACT IN ALL THREE: `due()` in the status handler (a status
 * that says this page's credential is past its time), `armRenewal`'s timer (the only clock that fires on a page
 * whose link is up, which is the case this card is about), and `mintBeforeDial` (a dial that would otherwise go
 * out with a stale credential). `because` names which, for the live probe and for nothing else.
 *
 * THE GUARD'S RULE IS KEPT AND IT IS KEPT HERE, in one line rather than in each caller: one ask per credential,
 * because a credential only changes when the account issues one (`renewal.asked`).
 */
function askForLease(because) {
  const lease = leaseHeld();
  // ONE ASK AT A TIME, whatever asked for it: the timer and a status can land in the same second (the timer is
  // armed for the moment the credential enters the window, and the next status is the guard's backstop for
  // exactly that moment), and two renewals for one credential is the request the account's own limit refuses.
  if (lease !== "" && askingFor === lease) return;
  askingFor = lease;
  renewal.asked(lease);
  try {
    globalThis.__renewAsk = { at: Date.now(), because: because, leaseLen: lease.length };
  } catch { /* probe only */ }
  void renew().then(function (r) {
    if (askingFor === lease) askingFor = "";
    const move = renewalAnswer(r);
    if (move === "again") {
      // **THE CREDENTIAL THE RENEWAL WROTE, AND THE GUARD MOVES TO IT** (finding 2 of card t20261020-0844):
      // `renew()` wrote `leaseKeyFor(<device>)` before it answered ok, so this is the same string
      // `startRemote()` will read -
      // and without this line the success cleared the very guard it was answering, which is the one ask a
      // second the finding is about.
      renewal.renewed();
      // ============ AND THE LIVE SOCKET IS NOT TOUCHED ============
      //
      // A RENEWAL IS NOT A RECONNECT, and this is the line that decides it. `relay/object.ts` does not re-verify
      // a credential on an ESTABLISHED socket - it verified it at the 101 - so a page whose link is up keeps
      // that link, its rows, its conversation socket and every request in flight, and THE NEW LEASE TAKES
      // EFFECT ON THE NEXT DIAL. (There is no next dial until the link drops, and by then the credential the
      // page holds is the new one.) Tearing the socket down here - which is what this arm did while it was only
      // ever reached from a refused dial, where there was no socket worth keeping - would turn every renewal
      // into a reconnect on a link the relay has just confirmed is fine.
      armRenewal();
      if (!upNow(client)) redialNow();
      return;
    }
    // THE ACCOUNT ANSWERED THIS RENEWAL WITH A NO, AND THE PAGE OWES IT THE SENTENCE BEFORE ANYTHING ELSE
    // HAPPENS (card t20261024-050844-59c9). A 403 does NOT leave any more - it stays, says which of the
    // account's four it was in the account's own words, and offers the press it is owed - and a 401
    // keeps the answer it has had since `03ed`. That whole decision, and why the sentence has to be drawn
    // before the link is stopped, is `refusalAct` and `carryOutRefusal` above.
    answerRefusal(r);
  });
}

/**
 * ARM THE ONE RENEWAL TIMER FOR THIS CONNECTION - AND IT IS ARMED FROM THE CREDENTIAL'S OWN `exp`, minus
 * `RENEW_BEFORE_MS`: the same two numbers `needsRenewal` compares, read off the lease this page is holding.
 *
 * NOT A POLL AND NOT A FIXED INTERVAL, on purpose. A poll would be a cadence of the page's own invention with
 * nothing to do with when the credential dies, and this page's rule (`docs/relay-design.md` §3, one clock) is
 * that every period it waits is read off the thing that will change it. The timer fires once, at the instant a
 * refresh becomes possible-and-necessary, and is re-armed from the credential the answer writes.
 *
 * WHY A TIMER AT ALL WHEN `due()` ALREADY ASKS: `due()` is only READ on a status, and a page whose link is up
 * and working has no status that says anything new - so a tab left alone on a healthy machine held an EXPIRED
 * credential for as long as it was left, and a reload was the only cure. The timer is what asks while
 * everything looks fine; the guard stays as the backstop for the one case a timer cannot cover, a tab whose
 * timers the browser throttled while it was hidden (it wakes with the moment already passed, and the first
 * status after it asks - which is why `due()` had to stop excluding `ready` as well as this being armed).
 *
 * ONE PER CONNECTION, and the three facts that keep it that way: it is armed at a dial (`startRemote`), it is
 * DISARMED wherever the connection goes (`dropRefusedClient`, and the stop act that ends the asking), and a
 * renewal re-arms it from what the account just wrote. So there is never a second timer waiting to ask for a
 * credential this page has already replaced.
 */
export function armRenewal() {
  disarmRenewal();
  const device = deviceHeld();
  const held = device === "" ? null : readCredential(safeStore(), device);
  if (held === null || leaseHeld() === "") return;
  const inMs = renewalDelay(held, Date.now());
  if (inMs === null) return;
  renewalTimer = setTimeout(function () {
    renewalTimer = null;
    askForLease("timer");
  }, inMs);
  // AND IN A HARNESS THIS TIMER MUST NOT HOLD THE PROCESS OPEN. A browser's `setTimeout` answers a number; the
  // one `deno test` supplies answers a Timeout object with an `unref`, and a page loaded by a test then keeps
  // that test's process alive for the whole fifteen minutes the credential has left (measured 2026-10-29:
  // `tests/client_resume_redial_test.ts` hung for eight minutes and was killed). `unref` does not stop it
  // firing - it stops it being a reason to wait. A browser has neither, and this is inert there.
  try {
    renewalTimer?.unref?.();
  } catch { /* a number has no unref, and needs none */ }
  try {
    globalThis.__renewTimer = {
      armedAt: Date.now(),
      inMs: inMs,
      exp: held.exp,
      beforeMs: RENEW_BEFORE_MS,
    };
  } catch { /* probe only */ }
}

/**
 * NO CONNECTION, NO RENEWAL: the one place the timer is let go.
 *
 * EXPORTED WITH `armRenewal` for the reason `renewalGuard` is: this page only ever runs in a browser, so the
 * two halves of "one timer per connection" are only testable if a test can call them.
 */
export function disarmRenewal() {
  if (renewalTimer !== null) {
    clearTimeout(renewalTimer);
    renewalTimer = null;
  }
  try {
    globalThis.__renewTimer = null;
  } catch { /* probe only */ }
}

/**
 * A DIAL REFUSED FOR A STALE CREDENTIAL IS NOT A LINK FAILURE, AND THIS IS WHERE THE TWO ARE TOLD APART
 * (card t20261029-044226-1af0) - the branch this page never made.
 *
 * THE REFUSAL ITSELF CANNOT BE CLASSIFIED, which is exactly why the page has to classify its own credential: a
 * handshake refused before the 101 gives the page no code, no body and no reason, so a `1006` is every one of
 * "the credential is stale", "the path was outside the class", "the relay was never reached" (the long note on
 * `NOT_ADMITTED_SENTENCE`). What CAN be read is the credential this page is holding, and `needsRenewal` is the
 * same test the relay makes when it verifies a lease - so the page asks it BEFORE it dials.
 *
 * WITHOUT THIS, the retry budget, `failed to connect` and its Retry button all spend themselves re-dialling a
 * dead credential: every attempt is refused, nothing in the page changes, and the only exit is a reload.
 */
function mintBeforeDial() {
  const device = deviceHeld();
  const held = device === "" ? null : readCredential(safeStore(), device);
  const lease = leaseHeld();
  const act = dialDecision(held, lease, askingFor === lease && askingFor !== "", Date.now());
  if (act === "mint") askForLease("stale-dial");
  return act !== "dial";
}

/**
 * WHETHER A DIAL MAY GO OUT WITH WHAT THIS PAGE IS HOLDING - the classification above as one function, for the
 * reason `renewalGuard` and `renewalAnswer` are functions: this page only ever runs in a browser, so a rule
 * nothing can hold still is a rule nothing can test.
 *
 *   "dial"  the credential is good (or there is none): what is wrong, if anything, is the LINK, and a dial is
 *           what the page does about a link.
 *   "mint"  the credential is stale: this dial would be refused with the same bytes the last one was, so the
 *           account is asked for a new one and the dial waits for its answer.
 *   "wait"  the same, with that ask already in flight - the answer dials.
 *
 * THE FLOOR IS THE ASK IN FLIGHT AND NOT "WE ASKED ONCE": `renewalGuard`'s one-ask-per-credential rule is
 * about a STREAM (a status a second) and its answer outlives the ask; a refused dial is not a stream, it is new
 * evidence that the credential is dead, and letting the old ask veto it is the dead end this card removes - one
 * failed renewal (a blip) closed the guard for that credential for ever, and every later attempt was refused.
 */
export function dialDecision(held, lease, asking, now) {
  if (held === null || held === undefined || lease === "") return "dial";
  if (!needsRenewal(held, now)) return "dial";
  return asking === true ? "wait" : "mint";
}

function safeStore() {
  // THE PROBE IS A READ, NOT A REFERENCE: `localStorage` as a VALUE does not throw even in a window that
  // refuses it - the first `getItem` does. A `try { return localStorage }` is therefore dead code with a
  // `catch` nothing reaches (deno lint caught it as two unreachable statements, 2026-10-17), and the honest
  // test is the one the credential functions will make anyway.
  // `localStorage`, AND THE SAME ONE `leaseHeld` READS. This pair has been on both sides of the question, so
  // the rule is written once and is not a matter of taste: A STORE IS ONLY A STORE IF THE READER AND THE
  // WRITER AGREE WHICH ONE. The bug that taught it (measured 2026-10-17) was `writeCredential` putting the
  // lease where `leaseHeld` never looked, so a tab that had just handed over its ticket held nothing, dialled
  // nothing and drew nothing, while the account's own log said it had spent the ticket for a lease. Since
  // 2026-10-31 both are `localStorage` and both are keyed by device (`leaseHeld` above): a lease is the
  // BROWSER's, and its fifteen-minute `exp` is the bound that makes a shared store safe.
  try {
    localStorage.getItem("loom.store.probe");
    return localStorage;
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
 * Xiaohu restarted loombot at about 2:25 and read the address the account page had been reached by:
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
/**
 * THE OTHER REASON WORD, AND WHY THE PAGE NEEDS A SECOND ONE (2026-10-29).
 *
 * `NO_MACHINE` IS A CLAIM ABOUT THE MACHINE, and it stopped being true of every page the relay turned away: a
 * machine whose socket is alive and whose application is stuck is CONNECTED, and the relay says so with its own
 * close (`relay/protocol.ts` `DEVICE_UNANSWERED_CLOSE`, 4005) ten seconds after a join it never answered. The two
 * facts need two words because they need two SENTENCES; what they do NOT need is two mechanisms - the window,
 * the asking, the budget and the press are the same for both (`absentStep`, `readAgain`), so the word is the whole
 * of what is new.
 *
 * A FIXED WORD LIKE THE OTHER TWO, because it travels in a URL and this page never puts prose in an address. The
 * account page owns its own words for the words it knows (`loom-hq` `apps/loom-account` `src/page.ts`
 * `ARRIVAL_REASONS`), and it does not know this one yet - deliberately: teaching it is a change to that page and
 * its own deploy, and an unknown word there is "not an arrival at all", so the person lands on the machine list
 * with no arrival card rather than with a false one ("there is no machine on the other end" would be a lie here:
 * the machine is online and its row will say so).
 */
const NOT_ANSWERING = "not-answering";
/**
 * THE THIRD REASON WORD, AND IT NAMES A FACT ABOUT THIS TAB RATHER THAN ABOUT THE MACHINE (2026-10-31, card
 * t20261031-233723-823b).
 *
 * `NO_MACHINE` IS A CLAIM ABOUT THE MACHINE and `NOT_ANSWERING` is a claim about its application; neither is true
 * of a tab the relay turned away because the machine already serves its client sockets
 * (`relay/protocol.ts` `TOO_MANY_SOCKETS_CLOSE`, 4006, over `MAX_CLIENT_SOCKETS_PER_DEVICE`). The machine is
 * there, it is answering, and three other tabs are talking through it - so this word says what a person does:
 * close one of them on the account page.
 *
 * AND IT IS THE SAME WINDOW AS THE OTHER TWO (`absentStep`): same asking, same budget, same press, and only the
 * words differ. That is what makes "the tab past the ceiling is not terminal" a fact about the code rather
 * in a comment - a socket freed on the account page brings this tab back without a reload.
 */
const NO_ROOM = "no-room";

/**
 * THE WORDS ON THE ONE PRESS A PAGE THAT CANNOT REACH ITS MACHINE OWES, AND THEY SAY WHERE IT GOES (2026-11-12, the
 * owner: "连不上的时候loombot还是提示跳到账户页 … relay主页是不是更合理").
 *
 * HE IS RIGHT, AND THE SENTENCE HAD GONE STALE RATHER THAN WRONG: `/account` stopped listing the machines in 0.3.7
 * - it keeps the profile, the subscription, session backup and signing out, and ONE link to the servers - so a
 * failure that sent a person there landed him on a page that cannot show his server, cannot Connect it and cannot
 * refresh it. The page that can is the DOOR, the relay's own front page, which is where THIS document was served
 * from (`doorAddress` below). So the words name the servers and nothing names a page he cannot use.
 */
const SERVERS_LABEL = "your servers";

/**
 * THE ONE SET OF WORDS THAT STILL LANDS ON THE ACCOUNT PAGE, and it says which page (`refusalDoor` below): the
 * account's four 403s are the account's own sentences, one of them names that page, and the subscription that
 * repairs `not_entitled` is there.
 */
const OPEN_ACCOUNT_LABEL = "open the account page";

/** The account's page: the seam's own word for it, kept for the ONE press that still lands there (`refusalDoor`). */
const ACCOUNT_PAGE_PATH = SEAM.ACCOUNT_PAGE_PATH;

/**
 * THE ACCOUNT PAGE'S OWN ADDRESS, WITH THIS MACHINE AND THIS ARRIVAL IN IT - and since 2026-11-12 it has ONE
 * caller, `refusalDoor`, because a machine that cannot be reached is a fact the DOOR answers and the account page
 * no longer lists machines at all.
 *
 * `device` IS WHAT MAKES IT "BACK WHERE THEY WERE" RATHER THAN "THE ACCOUNT'S FRONT PAGE": the account marks that
 * row and says why it cannot be connected to. The ticket this visit had is single-use and spent, so a session on
 * this page comes from the account minting a new one - a visit to the bare list would have dropped the one thing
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

/**
 * WHERE THE DOOR IS: THE RELAY'S FRONT PAGE, DERIVED FROM THIS DOCUMENT AND NEVER SPELLED (2026-11-12).
 *
 * THE ORIGIN IS THIS PAGE'S OWN, because the relay is what serves this document: `https://relay.loombot.ai` in
 * production, and whatever origin a local stack is on when it stands up its own relay - so a rig sends ITS person to
 * ITS door, and no bundle carries a hostname a second deployment would have to edit. That is the same argument the
 * account's line above is read by (`relay/peer/account_origin.ts`), and the same one `tools/client_build.ts`
 * settles by putting the value in the document rather than in the hashed file.
 *
 * THE ONE SLASH IS THE DOOR ITSELF: the relay's front page is its root, so there is no path to spell and nothing in
 * `relay/seam.ts` to keep in step - a seam entry for "/" would be a second name for the root.
 *
 * AND AN ORIGIN NOBODY SUPPLIED LEAVES IT ROOT-RELATIVE, which is precise for a page served FROM the door's own
 * origin and is the same answer `shared/account_line.ts` `accountPageHref` gives for the account's.
 */
export function doorAddress(relayOrigin) {
  return String(relayOrigin ?? "").trim().replace(/\/+$/, "") + "/";
}

/** THIS DOCUMENT'S ORIGIN, read when a door is DRAWN rather than when the module loads: a press happens long after
 * load, and the origin is the one fact a door needs that the document already holds. A page with an opaque origin
 * reports the word "null", which is not a host - it leaves `doorAddress` root-relative. */
function relayOriginHere() {
  const here = globalThis.location;
  const origin = here && typeof here.origin === "string" ? here.origin.trim() : "";
  return origin === "null" ? "" : origin;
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
    if (client !== null) client.stop();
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
 * WHAT THIS PAGE DOES WITH NO LEASE, and there are THREE answers now rather than two (card
 * t20261031-194335-9947).
 *
 *   "claim"        it arrived holding a ticket: exchange it at the account, which is what a first Connect is.
 *   "mint"         it arrived holding NOTHING and knowing its machine, because the machine is in the ADDRESS.
 *                  Whether this browser may have a lease is the ACCOUNT's question - it answers with the
 *                  session cookie - so the page asks for a ticket (`mint` below) rather than showing a dead
 *                  end. That is the owner's overnight tab, and it is why it needs no Connect press.
 *   NO_CREDENTIAL  it names no machine either - `/session/<id>`, `/settings`, a stale bookmark of another address of
 *                  this document. There is nothing to mint FOR, so the page says so and offers the account.
 *
 * `device` IS AN OPERAND AND NOT A MODULE READ, for the reason every decision here is a function: the rule is
 * a fact about the two things a visit arrived with, and a test has to be able to hand it both.
 */
export function openingMove(ticket, device) {
  if (ticket !== null) return "claim";
  return device === undefined || device === null || device === "" ? NO_CREDENTIAL : "mint";
}

/**
 * WHAT A STATUS MEANS FOR THIS PAGE, when it is not `ready`: one of the reason words, or null to stay.
 *
 * `joined` IS NOT "NO MACHINE" (2026-10-29): it is the relay saying a machine answered this page's join, so the
 * one sentence this function can return would be false at exactly the moment the page knows it is. It is left
 * for `why` to name a fact, and a link that has been answered has no such fact to name.
 *
 * IT READS `why` AND NOT `phase` ALONE. The relay's "there is no machine here" arrives as a STOPPED phase with
 * that sentence on it (`relay/peer.ts`), and `stopped` is also what `client.stop()` produces - the first is an
 * answer to act on and the second is this page cleaning up after itself. Matching the sentence is matching WHAT
 * THE RELAY SAID, and the constant is imported rather than spelled again.
 *
 * TWO ANSWERS NOW, AND THE SECOND ONE IS NOT A SUBTRACTION (2026-10-29): a machine that is CONNECTED and did not
 * answer its join is not an absent machine and not a dropped link, and it must reach the SAME window as an
 * absent one (`absentStep`), because the asking is identical and only the sentence differs. So it is answered
 * here, beside the other one, rather than in a branch of its own further down - one place decides "the relay
 * turned this page away for a reason the window owns", and the WINDOW decides what that costs.
 */
export function leavingFor(status) {
  if (!status) return null;
  if (status.phase === "ready" || status.phase === "joined") return null;
  if (status.why === NO_DEVICE_CLOSE.reason) return NO_MACHINE;
  if (status.why === DEVICE_UNANSWERED_CLOSE.reason) return NOT_ANSWERING;
  // THE FOURTH TAB, AND IT IS THE WINDOW'S THIRD FACT (2026-10-31): the relay took this page's lease and then said
  // the machine already has its three client sockets. `relay/peer.ts` stops the link on this code, so the asking
  // belongs to the window - which is exactly what makes this tab recover by itself once a tab is closed.
  if (status.why === TOO_MANY_SOCKETS_CLOSE.reason) return NO_ROOM;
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
 * the live relay on 2026-10-28 with the test machine's loombot frozen, in Chrome, from the browser's own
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

/**
 * HOW OFTEN THE PAGE ASKS AGAIN ONCE IT HAS SAID "THERE IS NO MACHINE" — AND WHY IT ASKS AT ALL
 * (card t20261029-022715-5649).
 *
 * "THE RELAY SAYS WHAT IT KNOWS, AND 4003 IS THE TRUTH ABOUT NOW" is not the same statement as "nothing will
 * change". The fact it reports can only change ONE way: the machine attaches its socket again. Nothing tells a
 * page that, because the page has no socket - the relay closed it with `NO_DEVICE_CLOSE` and
 * `relay/peer.ts` stops the peer there on purpose (a page that dialled a machine nobody runs was the complaint
 * that code answers). So the page is the only party that can find out, and the only way to find out is to ask.
 *
 * THIS WAS THE TERMINAL STATE THE OWNER HIT, and it is worth the sentence: measured on the real page against
 * the production relay on 2026-10-29, the machine restarted six seconds after the tab came back, and forty
 * seconds later the page still read "not connected" with the no-machine sentence and had not dialled once. The
 * window had "spent" its one re-read before the machine was back, and `said` meant never again. Only a reload
 * could ask again - which is the report, word for word.
 *
 * TEN SECONDS: the relay answers a dial in about two (`NO_DEVICE_CLOSE` is sent within two seconds of the
 * accept), so this is five answers a minute against the relay's own `MAX_JOINS_PER_MINUTE` of 120, and it is
 * slow enough that a phone whose machine is off is not holding its radio awake. Nothing is said on this
 * cadence: the sentence went out once, and what a person sees is a page that is going to be there when the
 * machine is.
 */
export const ABSENT_RETRY_MS = 10000;

/**
 * HOW MANY ASKS A PAGE MAKES BEFORE IT STOPS AND SAYS SO (Xiaohu, 2026-10-29).
 *
 * THE OWNER'S DECISION, IN HIS WORDS: "不过机器不在我还是希望设一个上限，加错误显示（connecting -> failed to
 * connect），用户不会觉得客户端应该无限重试" - a page that asks forever reads as a client with no limit, and the
 * sentence it said once at +6s never told anyone whether the asking would ever end. So the cadence above gets a
 * budget, and the state it ends in has a WORD on the glass, the same sentence, and a way out.
 *
 * TEN, AND THE ARGUMENT IS A PERSON'S PATIENCE MEASURED FROM THE PRESS THAT OPENED THE PAGE. Ten asks at
 * `ABSENT_RETRY_MS` are a hundred seconds, and the sentence before them is about five (`ABSENT_REREADS` x (the
 * relay's two-second answer + `ABSENT_GAP_MS`)). MEASURED ON THE PRODUCTION RELAY, 2026-10-29, machine off, real
 * Chrome and this tree's bundle: the sentence at 4.3 s from the Connect press, twelve dials in total (the page's
 * own, the window's one read, and the ten asks at 10.1 s apart), and `failed to connect` at 97.2 s - then 81.3 s
 * with not one dial, the last 8 of them with the machine back up. A person watching for two minutes sees one of
 * two things: a link, or a failure with a retry on it, which is the window the owner named. The number is pinned
 * against that window in `tests/client_redirect_test.ts`, so raising it past two minutes is a red gate rather than
 * a new patience nobody chose.
 *
 * A COUNT AND NOT A WALL, because an ask IS A DIAL and the difference is a machine that is ON ITS WAY BACK: a
 * socket the relay is HOLDING - its device is attaching - spends nothing here (`absentStep`'s `hold`, and
 * `readAgain` counts where a dial happens and nowhere else). A wall clock would spend the budget on a hold and
 * then declare a failure about a machine that was answering. It is also the same budget on a phone whose timers
 * the browser throttles in a background tab: ten questions, however long the tab was allowed to take - and a tab
 * that comes back asks again itself (`askAgain`, from `visibilitychange`).
 *
 * THIS IS NOT A HANDSHAKE DEADLINE, and the difference is the whole of card t20261029-022715-5649. The page
 * concludes nothing from SILENCE: "no machine", "the device went away" and "the join was not answered" are the
 * relay's three facts and it says them by closing the socket. What is counted here is the page's own QUESTIONS -
 * this is the page saying "I asked ten times and will ask no more until someone acts", which is a fact about the
 * page and not a claim about the relay.
 */
export const ABSENT_GIVE_UP_ASKS = 10;

/** THE WORD A STOPPED PAGE USES, and the owner's own two: `connecting -> failed to connect`. */
const FAILED_WORD = "failed to connect";

/** THE WORDS ON THE ONE PRESS THAT STARTS THE ASKING AGAIN. */
const RETRY_LABEL = "retry";

/**
 * A window that has not started: no read made, no clock running, nothing said, no ask spent, nothing stopped.
 *
 * `asks` and `stopped` are the budget's two halves (`ABSENT_GIVE_UP_ASKS`): the dials this page has made at the
 * slow cadence since its sentence, and whether it has given up. A caller that hands `absentStep` the other three
 * fields reads as a page with a budget it has not touched, which is what every caller that has no budget to spend
 * means.
 */
export function absentGrace() {
  return { rereads: 0, since: null, said: false, asks: 0, stopped: false };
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
 * ============ THE LINK IS UP, AND IT MAY SAY SO TWICE BEFORE IT IS READY (2026-10-29) ============
 *
 * `joined` IS A NEW PHASE AND THIS IS THE ONE PLACE THAT HAS TO KNOW ABOUT IT. The relay now tells a page that
 * its join was answered (`relay/protocol.ts` `encodePeerAck`), and that message arrives while the machine's
 * hello is still in flight - so the first status saying "there is a machine and it answered" is `joined`, and
 * `ready` follows one message later.
 *
 * WHAT IS ANNOUNCED IS THE TRANSITION, NOT THE PHASE. The announcement below drains the queue of callers that
 * arrived before the link did, and it is the OK a person sees drawn; firing it on both phases is one connection
 * announcing itself twice, and a listener that acts on the OK acts twice. So `changed` is true on the tick the
 * link becomes up by EITHER phase, and false on every later one - whichever of the ack and the machine's first
 * frame arrived first, and whatever order they arrive in.
 *
 * AND IT IS STILL NOT A LICENCE TO SEND. `upNow` (the tunnel is handshaken) is what a request needs, so a send
 * queued while the link is only `joined` goes back in the queue rather than failing - the guard in `send`.
 */
export function linkUpStep(wasUp, status) {
  const phase = status && typeof status.phase === "string" ? status.phase : "";
  const up = phase === "joined" || phase === "ready";
  return { up: up, changed: up && wasUp !== true };
}

/**
 * ONE STATUS, AND WHAT THIS PAGE DOES WITH IT: the plan, and the window it leaves behind.
 *
 * A FUNCTION OF ITS OWN for the reason `openingMove`, `leavingFor` and `renewalGuard` are - this page only ever
 * runs in a browser, so a decision left inside a status callback is a decision nothing can hold still, and
 * `tests/client_redirect_test.ts` drives all four answers with a clock of its own.
 *
 *   `nothing`  say nothing, draw nothing, navigate nowhere: the window is not open and there is nothing to ask.
 *   `again`    the relay said "no machine" and the window owes a read: dial once more, after `gap`.
 *   `wait`     a read is in flight, or the sentence is already said and the read after it is armed: touch nothing.
 *   `hold`     the relay is HOLDING this page's socket, so a device socket exists behind it: keep the window and
 *              do nothing at all - no read, no count, no sentence. See the note below; this is the row the absence
 *              below was being lost to.
 *   `say`      the sentence and the press, ONCE - and the window keeps asking after it, at `gap`.
 *   `stop`     the budget is spent (`ABSENT_GIVE_UP_ASKS` dials in): the same sentence, the press that
 *              starts the asking again, and NOTHING armed behind it. Said once; every answer after it is
 *              `nothing`.
 *
 * `gap` IS THE NEXT ASK'S OWN INTERVAL, handed to the caller with the act rather than looked up by it: the
 * window is the thing that knows whether the sentence has been said, and the two cadences are different numbers
 * (`ABSENT_GAP_MS` before the sentence, `ABSENT_RETRY_MS` after it).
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
  // this window's business: what ends a held handshake is the relay (a close with a code, or the device's hello)
  // and the page's next look at it when it becomes visible - there is no page clock on it any more.
  //
  // AND `joined` IS THE SAME ROW FOR A BETTER REASON (2026-10-29): the relay has ANSWERED, it has told this page
  // that a machine answered its join, and the hello is one message behind. Nothing has crossed yet, so nothing
  // is reset (that is `ready`'s row and it stays there); the machine is known to be there, so no read is spent
  // and no sentence is owed. What ends this is the machine's hello or the relay's close - both of them facts
  // from the party that owns them, neither of them this window's to invent.
  if (status && (status.phase === "handshaking" || status.phase === "joined")) {
    return { grace: grace, act: "hold" };
  }
  // BOTH OF THE RELAY'S ANSWERS THAT THE WINDOW OWNS, and not the absent machine alone (2026-10-29): a machine
  // that is CONNECTED and not answering is read again on the same cadence, believed on the same rule and given up
  // on at the same budget, because everything about the two facts except the sentence is the same fact.
  const absent = leavingFor(status) !== null;
  if (grace.since === null) {
    // NOTHING IS RUNNING: only the relay's own answer starts a window. Every other status is this page dialling,
    // which is none of this decision's business.
    if (!absent) return { grace: grace, act: "nothing" };
    return { grace: { rereads: 0, since: now, said: false }, act: "again", gap: ABSENT_GAP_MS };
  }
  // SAID ONCE, AND THE ASKING GOES ON (card t20261029-022715-5649). This row used to be `nothing` - "the page
  // is staying with its sentence, so a link that keeps reporting `stopped` must not keep spending reads" - and
  // that `nothing` was THE TERMINAL STATE: a machine that came back was never found, because the one read the
  // window owned had been spent before it did. What the sentence means is "there is no machine NOW"; it is not
  // a promise about a minute's time, and `readAgain` keeps asking at `ABSENT_RETRY_MS` either way.
  if (grace.said) {
    // ============ THE BUDGET: THE PAGE ASKS, AND THEN IT STOPS AND SAYS SO (Xiaohu, 2026-10-29) ============
    //
    // This row was `nothing` and is `stop` now, and what separates them is what a person is TOLD. A window that
    // went quiet said `not connected` over a sentence with no press on it - the state whose only exit is a
    // reload, which is the bug card t20261029-022715-5649 fixed by asking, and this card must not put back as
    // the state it stops in. `stop` is said ONCE: the row above answers every later answer with `nothing`, so
    // the words and the press are drawn once and the page then holds still.
    //
    // `asks` IS THE PAGE'S OWN DIALS, moved in `readAgain` where a dial happens and never by a status (the peer
    // reports the same stopped answer every second - see the note below). A grace handed in without the field
    // reads as zero, so a missing number can never stop a page early.
    if (grace.stopped === true) return { grace: grace, act: "nothing" };
    if ((grace.asks || 0) >= ABSENT_GIVE_UP_ASKS) {
      // ============ AND THE STOP WAITS FOR AN ANSWER (the whole of card t20261029-022715-5649) ============
      //
      // A `dialing` status here is THIS PAGE'S dial in flight - the tenth ask's own phase, arriving a millisecond
      // after the dial and before the relay has said anything. Stopping on it would be the page concluding that a
      // dial failed, which is the deadline that card deleted, and it would also stop the tenth ask before its
      // answer was read. So a status of the page's own making keeps the window where it is, and the answer that
      // follows it - the relay's, a second or two later - is what stops the page.
      if (status && status.phase === "dialing") return { grace: grace, act: "wait" };
      return {
        grace: {
          rereads: grace.rereads,
          since: grace.since,
          said: true,
          asks: grace.asks || 0,
          stopped: true,
        },
        act: "stop",
      };
    }
    return { grace: grace, act: "wait" };
  }
  // THE COUNT IS THE PAGE'S OWN DIALS, so this only ASKS: `again` is answered by `readAgain`, which coalesces a
  // timer that is already pending and counts the read when it makes one - so a status that repeats asks again
  // and costs nothing, and a frozen answer can never be read as three.
  if (grace.rereads >= ABSENT_REREADS || now - grace.since >= ABSENT_DEADLINE_MS) {
    return {
      grace: {
        rereads: grace.rereads,
        since: grace.since,
        said: true,
        asks: grace.asks || 0,
        stopped: false,
      },
      act: "say",
      gap: ABSENT_RETRY_MS,
    };
  }
  return { grace: grace, act: absent ? "again" : "wait", gap: ABSENT_GAP_MS };
}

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
 * (`IDLE_TIMEOUT_MS` 90_000), and a resumed page used to wait ten seconds before it distrusted a socket (that
 * wait is gone: it distrusted nothing — it ASKS). Four seconds turns "unknown" into a fact well inside either. Asked by Xiaohu,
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
 * ================= WHO KNOWS WHAT ABOUT A LINK THAT IS NOT UP =================
 *
 * (card t20261029-022715-5649; the table is `docs/relay-design.md` §3 and this is the same four lines in the
 * code that obeys them.)
 *
 *   THERE IS NO MACHINE.                  The RELAY owns it: it closes the peer with `NO_DEVICE_CLOSE` (4003).
 *                                         This page says those words ONCE and asks again (`ABSENT_RETRY_MS`).
 *   THE MACHINE WAS THERE AND WENT AWAY.  The RELAY owns it: `DEVICE_GONE_CLOSE`, whose whole meaning is "the
 *                                         device will be back" - and the peer redials at once on it.
 *   THE MACHINE IS THERE AND THE JOIN
 *   WAS NOT ANSWERED.                     The RELAY owns it, and only it: the join went out and nothing came
 *                                         back. There is nothing here for a page to time out - it WAITS.
 *   THIS SOCKET DIED.                     The BROWSER owns it: the socket's own `close` (with its code and
 *                                         reason), and `visibilitychange` on the way back.
 *
 * WHAT FOLLOWS, AND IT IS THE WHOLE CARD: the page is never the party that decides a connection FAILED. It has
 * two jobs, and both are acts rather than conclusions - dial when its socket closes, and look again when it
 * becomes visible. Every clock that said otherwise (`HANDSHAKE_DEADLINE_MS` and the budget under it, and the
 * `RESUME_REDIAL_MS` wall) is gone.
 */

/**
 * WHAT COMING BACK VISIBLE MEANS, AS DATA — AND THERE IS NO CLOCK IN IT
 * (card t20261029-022715-5649; `docs/relay-design.md` §3, "ONE CLOCK, AND IT IS THE RELAY'S").
 *
 * THE PAGE USED TO MEASURE THE ABSENCE (`RESUME_REDIAL_MS`, ten seconds) and do nothing at all when it came
 * back inside that. Two kinds of return fell through the hole it made, and both were measured on the real page
 * against the production relay on 2026-10-29:
 *
 *   - a tab switch of a few seconds with the socket dying inside it. The relay says so - the close it sent was
 *     `4002 "the device went away; dial again"` - and the page held, because the absence was short.
 *   - a page that was NEVER SEEN VISIBLE (a tab loaded in the background): there is no hiding moment, so the
 *     absence could not be measured at all and every return was a no-op.
 *
 * SO THERE IS NOTHING TO MEASURE, AND THE TWO FACTS ARE THE LINK'S, READ NOW: is a link handshaken
 * (`upNow`), and is a dial in flight NOW (`dialingNow`, which asks the client rather than remembering a
 * report). The three answers are the page's two jobs and one question:
 *
 *   hold    a dial is in flight NOW. Nothing is torn down; the dial is already the answer on its way.
 *   redial  nothing handshaken and nothing dialling: the link is dead by the ONE predicate (`linkDead`).
 *   probe   a link that CLAIMS `ready`. The page may not trust it and must not guess, so it ASKS: one ping,
 *           `LINK_PING_MS` of patience, and the relay's own runtime is what answers it (card a642). An
 *           unanswered ping is the socket's death established by asking instead of by a clock.
 *
 * THE CARD'S THREE CASES ARE THIS FUNCTION'S FIRST THREE TESTS in `tests/client_resume_redial_test.ts`.
 */
export function resumeStep(up, dialing) {
  if (dialing === true) return { act: "hold" };
  if (linkDead({ up: up, dialing: false, gone: false })) return { act: "redial" };
  return { act: "probe" };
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
 * THE DOOR A 401 IS OWED, AND IT IS THE DOOR (2026-11-12).
 *
 * The fact is "the request carried no session", and what repairs it is a sign-in. THE DOOR IS WHERE A SIGN-IN IS
 * WORTH ARRIVING AT: a person with no session is sent FROM the relay's front page to sign-in and back to it, so he
 * ends up in front of his servers - while the account page would leave him on a list of machines it no longer keeps
 * (0.3.7). It carries no machine and no reason word any more, because the servers list reads neither - and since
 * 2026-11-24 the SENTENCE above it does not either (owner: a reason code is plumbing, and a token nobody can act
 * on does not go on a customer's page). The word lives in the account page's ADDRESS (`accountAddress`), which is
 * the one place a machine reads it, and on this page's probe (`reasonLine`).
 */
export function repairDoor() {
  return { href: doorAddress(relayOriginHere()), label: SERVERS_LABEL };
}

/**
 * THE ONE PRESS THAT STILL LANDS ON THE ACCOUNT PAGE (card t20261024-050844-59c9), and why it is the one.
 *
 * THE FOUR 403s ARE THE ACCOUNT'S ANSWERS ABOUT THIS PHONE and not a failure to reach a machine: it was kicked, the
 * machine is gone, there is no subscription, or eight clients are live. Their sentences are the account's VERBATIM
 * (`refusalSentence`), one of them NAMES that page ("Kick one on the account page, then pair again"), and the
 * subscription that repairs `not_entitled` is kept there - so this press goes where its sentence says, and the words
 * say it too (`OPEN_ACCOUNT_LABEL`). Every other press on this page goes to the door instead (2026-11-12).
 *
 * THE ADDRESS IS `accountAddress`'s: the account's own origin out of the document, one path and this machine, which
 * is also the address a redirect would have used, so a press can never be an aim a redirect could not have made.
 * `REFUSED` IS THE REASON WORD AND NOT A NEW ONE: the account page already draws that arrival, and it is the truth
 * about a renewal the account would not take. A FOURTH WORD WOULD BE A FOURTH THING ITS DOCUMENT HAS TO LEARN
 * (`apps/loom-account/src/page.ts` `ARRIVAL_REASONS`), for an arrival that is not a new case.
 */
export function refusalDoor(device, accountOrigin) {
  return {
    href: accountAddress(REFUSED, device, accountOrigin),
    label: OPEN_ACCOUNT_LABEL,
  };
}

/**
 * THE ONE DOOR THAT NAVIGATES, AND IT NAVIGATES ON A PRESS (2026-10-25, card t20261025-022128-934f), TO THE DOOR.
 *
 * `repairDoor` above is an `href` the browser follows and that is already a press; this is the same address with
 * the PRESS in it, so that the one navigation this page allows runs through `leave` - the once-guard, the link
 * stopped on the way out, `replace` rather than `assign`. `client/panel.js` `drawDoor` binds `press` to the anchor
 * and keeps the href, so the address is still copyable and still opens in another tab.
 *
 * IT IS THE RELAY'S FRONT PAGE (2026-11-12, `doorAddress` above), BECAUSE THE SERVERS LIST IS WHAT ANSWERS BOTH FACTS
 * THIS DOOR IS OWED: a machine that stayed absent and a visit with no credential at all. Connect and Refresh are
 * there, and nothing else in this tree lists a person's servers any more. It carries no machine and no reason word:
 * the servers list reads neither, and the reason word is on the sentence beside it - which is the part a person
 * pastes back to us.
 */
export function pressDoor() {
  const href = doorAddress(relayOriginHere());
  return {
    href: href,
    label: SERVERS_LABEL,
    press: function () {
      leave(href);
    },
  };
}

/**
 * THE ONE SENTENCE A FAILURE IS SAID IN - AND THE REASON CODE IS NOT IN IT (owner, 2026-11-24).
 *
 * `(why=no-machine)` sat at the end of this line, and it is PLUMBING: a token nobody can act on, on a page a person
 * is reading. The same rule keeps a route, a method, a socket name and a status number off a customer's page. What
 * a person can act on is the sentence, so the sentence is what they get.
 *
 * THE CODE IS NOT LOST, AND IT MOVED WHERE MACHINES READ IT. `accountAddress`'s `?why=` is untouched - that is the
 * address the ACCOUNT PAGE parses and the one `leave` navigates to - and the branch is put on this page's own probe
 * (`__said.code`), which is the console line a support call asks a person for. `tests/client_redirect_test.ts`
 * pins both halves: no `(why=` on the glass, and the code still readable off the probe.
 */
function reasonLine(said, reason) {
  try {
    globalThis.__said = { why: said, code: reason };
  } catch { /* a page that cannot write a global is not a page that must fail */ }
  return said;
}

/** THE RELAY'S OWN SENTENCE OFF A STATUS, or the constant it carries when there is no status to read it from. */
function relaySentence(status) {
  const said = status && typeof status.why === "string" ? status.why.trim() : "";
  return said === "" ? NO_DEVICE_CLOSE.reason : said;
}

/**
 * THE SENTENCE FOR A MACHINE THAT IS CONNECTED AND DID NOT ANSWER, AND WHY IT IS NOT INVENTED HERE (2026-10-29).
 *
 * THE RELAY WORDED IT AND THIS PAGE QUOTES IT, which is the rule already written above the absent machine
 * (`NO_DEVICE_CLOSE`'s words are the relay's, verbatim, and this page has nothing to add). The words ride on the
 * close frame itself, so a person reading `wrangler tail`, a browser's console and this page reads ONE sentence
 * rather than three copies of one; the name exists so the sentence has a name where every other sentence on this
 * page has one, and so a test can pin what a person is shown without spelling it a second time here.
 *
 * AND WHAT NO SENTENCE HERE MAY SAY IS "no machine": the socket is right there - `liveDevices()` counts it because
 * its beat stamped the attachment inside `HEARTBEAT_MS * 2` - and that check being false is the whole reason this
 * fact stopped sharing the absent machine's words.
 */
export const NOT_ANSWERING_SENTENCE = DEVICE_UNANSWERED_CLOSE.reason;

/**
 * THE SENTENCE A MACHINE THAT COULD NOT BE REACHED EARNS, AND WHY IT IS THIS PAGE'S WORDS AND NOT THE RELAY'S
 * (card t20261123-212727-7052; the window it is said in is card t20261025-022128-934f's).
 *
 * THE ONE PLACE IN THIS FILE THAT DOES NOT QUOTE THE RELAY, and it departs on purpose. The relay's sentence is
 * `NO_DEVICE_CLOSE.reason`: "no machine is connected to the relay for this credential" - a claim about the MACHINE,
 * taken from ONE moment of its socket list. A person reads it as "your machine is not running", goes to start a
 * machine that is already up, and that is the cost of quoting a moment as a fact. MEASURED 2026-11-24: 225 of ~276
 * of the daemon's redials are `after 0 failures`, so its socket disappears underneath it every 10-30 minutes and
 * the relay link is back about 300ms later - the machine was running the whole time.
 *
 * WHAT THE PAGE KNOWS BY THE TIME IT SAYS ANYTHING is `absentStep`'s answer: it asked, waited `ABSENT_GAP_MS`, and
 * asked once more - told twice that there is nothing behind the credential. That is a fact about the ATTEMPT, and
 * it is the one this page may state; "try again in a moment" is the act left, and the press is beside it. THE
 * REASON WORD DOES NOT MOVE WITH THE PROSE: `NO_MACHINE` is a code (the account page's branch, the door's press),
 * and a re-wording of this line may not change it.
 */
export const UNREACHABLE_SENTENCE = "could not reach the machine just now; try again in a moment.";

/**
 * THE SENTENCE A MACHINE THAT STAYED ABSENT EARNS, AND THE REASON WORD BESIDE IT (card t20261025-022128-934f).
 *
 * TWO FACTS, TWO SENTENCES, chosen by the word `leavingFor` gives: a machine this page could not reach at all
 * (`UNREACHABLE_SENTENCE` above) and a machine that is connected and did not answer its join
 * (`NOT_ANSWERING_SENTENCE`). The third the window owns - a machine with no room for another tab - quotes the
 * relay, because those words already name the act ("close one on your account page").
 *
 * THE FALLBACK MATTERS AS MUCH AS THE SENTENCE: `why` may be empty (the window's own timer, a link torn down
 * mid-read), and a status with no words is the absent machine's - so it gets the unreachable sentence and never the
 * other fact's. Each word is still its own branch of the account's address (and, for the second, a branch it does
 * not draw a card for yet: see `NOT_ANSWERING`) - the word travels there, not on the sentence a person reads
 * (`reasonLine` above).
 */
export function absentSentence(status) {
  // THE WORD IS THE WINDOW'S OWN (`leavingFor`), and the default is the absent machine's: this line used to
  // collapse every non-`NOT_ANSWERING` answer into `NO_MACHINE`, which was true while those were the only two.
  const word = leavingFor(status) ?? NO_MACHINE;
  // THERE ARE TWO NAMED SENTENCES AND ONE QUOTED ONE. The pair exist because `why` may be empty and a shared
  // fallback would have to guess between them; every other answer the window owns is the relay's own words.
  let said = relaySentence(status);
  if (word === NOT_ANSWERING) said = NOT_ANSWERING_SENTENCE;
  else if (word === NO_MACHINE) said = UNREACHABLE_SENTENCE;
  return reasonLine(said, word);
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
 *   - the code is the far end's OWN, from the 4000-4999 private-use range the relay numbers its answers in. A
 *     1006, a 1005 or a 0 is the absence of a frame: a socket that died without one, or a browser's own failed
 *     handshake, where nothing was said and nothing exists to quote. AND 1008 IS NOT ONE OF THEM ANY MORE
 *     (2026-11-03): the codes in that range are the relay's ANSWERS (`relay/protocol.ts` `CLOSE_CODES`), while
 *     1008 is a policy close and the relay's only remaining use of it is a flood it has already counted - a fact
 *     about this socket, not a sentence a person is owed (`object.ts` `TOO_FAST`).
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
  if (code < 4000 || code > 4999) return null;
  return said;
}

/**
 * WHETHER A CLOSE IS THE RELAY REFUSING THIS PAGE, AS DATA - `absentStep`'s shape, for
 * the same reason: this page only ever runs in a browser, so a decision left inside a status callback is a
 * decision nothing can hold still.
 *
 *   "say"      SOMEBODY PRESSED SOMETHING, and this page saying so would be the only way the person learns it:
 *              `DISCONNECTED_CLOSE` (4007) is the account page disconnecting THIS tab, and its sentence is the
 *              relay's own. Dialling again on its own would undo the press one round trip later, so the page
 *              stops and offers the one press that dials again. IT IS THE ONLY "say" THERE IS (2026-11-03, card
 *              t20261103-162746-54c1): every code that means a FAULT, A LIMIT or A MACHINE'S OWN DECISION is a
 *              state the browser comes back from, and a page that stopped on one of those could never come back
 *              by itself - which is what the deleted `SESSION_ENDED` (1008, "the device ended this session") did
 *              to a third tab whose machine had merely run out of room. `relay/protocol.ts` `CLOSE_CODES` is the
 *              table these two arms are read against, and its one `terminal: true` entry is this code.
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
  // ONE CODE IS SAID: `DISCONNECTED_CLOSE` (4007), the account page disconnecting THIS tab on a person's press.
  // NO RELAY SENTENCE ON A FAULT OR A LIMIT STOPS THIS PAGE, and that is a rule rather than a coincidence - the
  // third tab's refusal (4006) asks again in the window above, a 4002 asks for another dial in its own words, a
  // 4003 is the absent window's, a 4005 is a machine that may answer the next join, and a 1008 is a flood the
  // relay has already counted. `relay/protocol.ts` `CLOSE_CODES` lists them, and its `terminal` column is what
  // `tests/client_sentences_test.ts` holds this function to: THIS branch is the only place `"say"` comes from.
  if (status.closeCode !== DISCONNECTED_CLOSE.code) return "nothing";
  return relayWords(status) === null ? "nothing" : "say";
}

/**
 * WHAT THIS PAGE OWES A CLOSE IT CAN NAME: THE RELAY'S SENTENCE, VERBATIM, AND THE ONE PRESS THAT IS THE MESSAGE.
 *
 * VERBATIM IS THE WHOLE POINT (R11): the relay worded it, the person is owed it, and this page has nothing to
 * add - which is also why no reason word is appended here, unlike the absent machine's line (`absentSentence`
 * carries `why=no-machine` because that token is the account's own branch and a person quotes it back to us).
 *
 * ONE CODE REACHES THIS AND IT IS NOBODY'S FAULT BUT A PRESS (2026-11-03, card t20261103-162746-54c1). `closeStep`
 * says "say" for `DISCONNECTED_CLOSE` (4007) and for nothing else any more, so there is no account-page door to
 * build here: the credential is good, the machine is fine, and somebody pressed DISCONNECT on the account page -
 * which is where they already were. The press this page owes is the one that dials again (`retry`), because
 * opening this tab is that person's decision and not a timer's.
 *
 * THE DOOR THAT WAS HERE IS DELETED WITH THE BRANCH THAT COULD REACH IT: `pressDoor(REFUSED, …)` - the account
 * page carrying the reason word `refused` - was owed by a close that REFUSED this page in words of its own, and
 * no close a relay or a machine can send does that any more. `pressDoor` itself stays: the absent machine and the
 * missing credential still owe their doors, and the reason word `refused` is still the account's own arrival.
 */
export function closeAct(status) {
  const said = relayWords(status);
  const why = said === null ? NOT_ADMITTED_SENTENCE : said;
  // A TAB THE ACCOUNT PAGE DISCONNECTED IS NOT A REFUSAL OF ANYTHING (2026-10-31, card t20261031-233723-823b): the
  // credential is good, the machine is fine, and somebody pressed DISCONNECT on the account page. So its door is not
  // "back to the account" - the person was just there - but the one press that dials again, because opening this tab
  // is now that person's decision and not a timer's.
  return {
    say: {
      ok: false,
      why: why,
      repair: null,
      retry: { label: RETRY_LABEL, press: askAgain },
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
export function statusWord(said, failed) {
  // THREE ANSWERS NOW, AND THE THIRD IS THE OWNER'S: `connecting…` while the page has concluded nothing,
  // `not connected` once it has said why it has no link AND IS STILL ASKING, and `failed to connect` once the
  // budget is spent - the words Xiaohu asked for, and the only one of the three that is a full stop. The
  // difference between the last two is not decoration: one page is going to find the machine by itself and the
  // other will not, and a person looking at the line has to be able to tell which he is looking at.
  if (failed === true) return FAILED_WORD;
  return said === true ? NOT_CONNECTED_WORD : "";
}

/** The same question asked of THIS page's own state (`saidWhy` is set where a sentence is said, cleared on
 * `ready`), for the one caller outside this file: `client/conversation.js`'s status line. */
/**
 * WHAT THE STATUS LINE'S HOVER SAYS: the four facts that tell a stuck page WHICH stuck page it is.
 *
 * Xiaohu, 2026-12-14: "已经打开 relay 页面过一段时间会去看会卡在 connecting … 点击刷新就好了 … 很偶尔出现". The
 * page already counts all of this (`__dial.resume`, `linkProbe`, `grace.asks`) because a person reading the live
 * page must be able to count the questions and the misses - what was missing is a way to see it WITHOUT a console,
 * which is what a `title` is for on this page (`drawAgents`: "the account's own sentence is the `title`").
 *
 * THE FOUR ANSWERS IT SEPARATES, and they are the four candidate causes of that report:
 *   redials 0            the page never tried again - nothing is listening for the death
 *   asks 10/10           the budget is spent and the page has given up asking
 *   last: <refusal>      the relay or the account said no (a lease, a credential)
 *   probe answered long ago while the link still says up - the socket is dead and nobody noticed
 *
 * A READ, NOT A RECORD: every field is written by the code that already owns it, and this only assembles them.
 * One line each, because the tooltip wraps at the panel's width on a phone.
 */
export function linkDetail() {
  const held = (() => {
    try {
      return globalThis.__dial ?? null;
    } catch {
      return null;
    }
  })();
  const resume = held?.resume ?? {};
  const probe = held?.probe ?? linkProbe ?? null;
  const ago = (at) => {
    if (!at) return "never";
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s < 60) return s + "s ago";
    if (s < 3600) return Math.round(s / 60) + "m ago";
    return Math.round(s / 3600) + "h ago";
  };
  const said = linkSaid();
  const asks = (grace.asks || 0) + "/" + ABSENT_GIVE_UP_ASKS;
  return [
    "last  " + (said === "" ? "no sentence yet" : said),
    "asks  " + asks + (grace.stopped === true ? " (gave up)" : "") +
    " · redials " + (resume.redialed ?? 0) +
    " · probes " + (resume.probed ?? 0) + ", " + (resume.missed ?? 0) + " missed",
    "probe " +
    (probe === null ? "never asked" : (probe.alive ? "answered " : "no answer ") + ago(probe.at)) +
    // WHICH "STUCK" THIS IS: `probeLink` answers "did any text arrive", `upNow` answers "is the link ready", and a
    // page can be the first without the second - which is `connecting…` with `redials 0` and probes that answered.
    " · " + (upNow(client) ? "link ready" : "link NOT ready") +
    // WHICH "NOT READY": the peer's own phase (`relay/peer.ts` `phase`), the one word that separates a dial in
    // flight from a `joined` page whose machine never said hello.
    (phaseNow() === "" ? "" : " (" + phaseNow() + ")"),
  ].join("\n");
}

/**
 * **"IS THERE ANYTHING TO EXPLAIN" IS NOT "IS THERE A SENTENCE"** (2026-12-18, measured: `thinking` carried the
 * dotted hint and a three-line card reading `last no sentence yet / asks 0/10 / probe never asked`). The page is
 * READY when the last thing it announced was `ok` - `announce({ ok: true })` is what a link coming up sends - and a
 * ready page has nothing to explain. `connecting…` is `linkSaid() === ""` too, and it is exactly the state that owes
 * an explanation, which is why the test is on the announcement and not on the word.
 */
export function linkReady() {
  // THE LINK, NOW - not the last thing it said. A page that was ready, was hidden and is dialling again is
  // `connecting…` with `carried` still holding the old `ok`, which is exactly the case this function got wrong.
  return upNow(client);
}

export function linkSaid() {
  // AND THE WINDOW IS ASKED TOO, because a stopped page has said its sentence AND stopped: `statusWord` above is
  // the one place that knows the difference, and `grace.stopped` is the one field that holds it.
  return statusWord(saidWhy, grace.stopped === true);
}

/**
 * THE SENTENCE A PAGE WITH NO CREDENTIAL AT ALL OWES: its own words, because no relay has answered and there is
 * nothing to quote. It says what is missing, and it carries its reason word like every other sentence here.
 */
const NO_CREDENTIAL_SENTENCE =
  "this page has no session to dial with: no lease in this tab and no ticket on its address";

/**
 * WHAT THIS PAGE OWES A MACHINE THAT STAYED ABSENT: the relay's sentence, the reason word, and ONE PRESS - the DOOR,
 * the relay's own front page, where his servers are listed with Connect and Refresh under them (2026-11-12: the
 * account page stopped listing machines, so it is no longer a place a failure can send anyone).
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
      // THE PRESS CARRIES THE SAME WORD THE SENTENCE DOES (`leavingFor`), and it has to: the reason word is the
      // one part of this line that travels, and a connected machine that did not answer is not the absent one.
      repair: pressDoor(),
      // AND, ONCE THE PAGE HAS STOPPED, THE ONE PRESS THAT STARTS IT AGAIN (Xiaohu, 2026-10-29). The press is the
      // platform's own `askAgain` and not a caller's: a press handed in could be one that navigates, and this one
      // must dial. `null` while the asking is still going - the page is already asking, and a button that
      // duplicates a timer teaches a person to press it for nothing.
      retry: where.failed === true ? { label: RETRY_LABEL, press: askAgain } : null,
    },
  };
}

/** AND WHAT THIS PAGE OWES A VISIT THAT ARRIVED WITH NO CREDENTIAL AT ALL (`openingMove`'s other answer). */
export function noCredentialAct() {
  return {
    say: {
      ok: false,
      why: reasonLine(NO_CREDENTIAL_SENTENCE, NO_CREDENTIAL),
      repair: pressDoor(),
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
 * status picks the PRESS and nothing else: `unrenewable` gets the account page for this machine, a 401 gets the
 * door (which is where a sign-in happens and comes back from), and a failure to ASK - a network that dropped, a
 * 500 - gets no press at all, because a network that dropped must not be reported as a credential that was taken
 * away and there is nothing anywhere to press about it.
 */
export function refusalAct(failure, where) {
  const status = failure !== null && typeof failure === "object" ? failure.status : undefined;
  const repair = unrenewable(status)
    ? refusalDoor(where.device, where.accountOrigin)
    : refusedByCredential(status)
    ? repairDoor()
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
 * HOW MANY TIMES THIS PAGE HAS LET GO OF A LINK AND DIALED ANOTHER - ONE number, whatever asked for it.
 *
 * The five triggers below each kept their own count (`grace.rereads`, `resumeRedials`, `resumeProbes`, the
 * peer's own `failures`, the absent window's) and a person reading the live page had to add them up to
 * say how hard this page had tried. They still each keep theirs, because each answers a question about ITS OWN
 * window; this one answers the question a person actually asks ("how many times did it re-dial?") and it is
 * moved in `redialNow` and nowhere else.
 */
let relinks = 0;

/**
 * THE REFUSED CLIENT IS LET GO BEFORE ANOTHER DIALS, and it is not tidiness: where it still has a socket, that
 * socket is exactly the twin the next dial would meet - this tab's tag on this path, which the relay's object
 * retires when it sees the redial (`relay/admission.ts` `peerTagOffered`). Closing it here is the same act one
 * round trip earlier, and it is what stops a window's three attempts from leaving three sockets behind.
 */
function dropRefusedClient() {
  try {
    // NOT `typeof client.stop === "function"` ANY MORE (2026-11-08): `client` is only ever a `LoomClient`, whose
    // `stop()`, `status()` and `alive()` are unconditional (`relay/peer/client.ts`), so the guard's false arm was
    // a branch no page could reach - the tombstone shape `tools/probe_gate.ts` reds on. The `null` check stays:
    // no client, no stop.
    if (client !== null) client.stop();
  } catch { /* a link that refuses to close must not keep the retry from going out */ }
  client = null;
  // ============ AND THE LEDGER THAT STOPS A LINK BEING ANNOUNCED TWICE IS CLOSED HERE ============
  //
  // `linkUp` is what makes one connection say `ok` once (`linkUpStep` above). It is written from the
  // STATUSES, so it only comes back down when some status says the link is not up - and a resume redial can
  // produce no such status at all (card t20261031-202512-08e8). MEASURED 2026-10-31: `redialNow` tears the old
  // client down and dials again INSIDE ONE CALL, and a fresh join that arrives within one `TICK_MS` - the
  // ordinary case, a relay round trip being a fraction of a second - leaves no status between the two. The
  // next status the page saw was the fresh link's own `ready`, so `linkUpStep` answered
  // `{up: true, changed: false}` about a connection nobody had ever been told about: the page NEVER announced
  // the join it had just made, the panel went on showing a sentence about a link that was no longer down, and
  // `tests/client_resume_redial_test.ts`'s `onceOk` never settled - which is the test that could not finish.
  //
  // THE PAGE KNOWS, because it is the one letting the link go. The ledger is closed at the act, not inferred
  // from a status the act may have outrun.
  linkUp = false;
  // NO CONNECTION, NO RENEWAL TIMER: one per connection means the timer dies with the connection it was armed
  // for, and the next dial arms its own (`armRenewal`, from `startRemote`).
  disarmRenewal();
}

/**
 * ================= PUT A LINK BACK. THE ONE PLACE THAT DECIDES WHAT THAT MEANS =================
 *
 * (2026-10-28, finding R5 of `docs/relay-review-2026-10-28.md`.)
 *
 * THE FACT THAT HAD FIVE WRITERS: "this page has no usable link; put one back". Four places performed it -
 * a refused dial's own budget, `readAgain`'s tail, `repairTheLink`, and the renewal's "again" arm - in three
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
  // AND A DIAL WITH A STALE CREDENTIAL IS NOT MADE AT ALL (card t20261029-044226-1af0). Every trigger that
  // reaches this line - a send's retry, a returning tab, the absent window's cadence, and `failed to connect`'s
  // Retry press - would otherwise put the same expired lease on the wire, be refused for it, and come back here
  // to do it again; that is the dead end whose only exit was a reload. The re-mint answers by dialling with the
  // credential the account writes, so the dial is not lost, it is replaced.
  if (mintBeforeDial()) return;
  // AND THE ONE DIAL, which owes the page's one clock: `startRemote` arms the handshake deadline itself.
  startRemote();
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
  return linkDead({ up: upNow(client), dialing: dialingNow(), gone: gone === true });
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
 * ============ ASK THE LINK WHETHER IT IS A LINK - WITH THE ONE WORD A BROWSER SOCKET IS ANSWERED FOR ============
 * (card t20261028-042133-a642, and the word fixed 2026-11-08 by the phone's connect/disconnect loop.)
 *
 * ONE QUESTION, `LINK_PING_MS` TO ANSWER, and `then(alive)` EXACTLY ONCE. What changed is the QUESTION, and it
 * changed because the old one was never going to be answered: THIS PAGE ASKED WITH `ping`, and the edge answers
 * `ping` on the MACHINE'S socket only (`apps/loom-relay/object.ts` `webSocketMessage`: the `RELAY_PING` arm
 * before the peer id is read). On a BROWSER socket the same word falls through `textIsControl(text, "client")`
 * and is dropped in silence - so `probeStep` said `dead` after four seconds, every time, on a healthy tunnel,
 * and `resumeOnVisible` repaired a link that was never broken. MEASURED 2026-11-08 on a real browser through a
 * real relay: one visibility flip on an idle page cost a new browser socket, a `join` and a `leave` in loombot's
 * log, which is the report this fixes ("a new peer id every round, each attaching one session and leaving").
 *
 * SO IT ASKS WITH `alive` (`relay/peer.ts`), which sends `LINK_ALIVE` - the word the edge's RUNTIME answers
 * (`setWebSocketAutoResponse`, 2026-11-06), for a browser as much as for a machine, with no object wake and no
 * code path. `ping` is left where it belongs: the presence beat, which stamps this page's place on the object
 * (`spoke`) and is answered by nobody.
 *
 * WHY A COUNT AND NOT A PROMISE ON THE WIRE. `relay/peer.ts` counts the text messages the relay sends
 * (`relaySaid`); the answer (`LINK_ALIVE_ACK`) is one of them, so "did it answer" is whether that count moved
 * past the value read BEFORE the question went out - taken here, once, so an answer from a moment ago cannot be
 * mistaken for this one's.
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
  // THE QUESTION IS `alive`, NOT `ping` (see the note above): one word, and only one of the two is answered on a
  // socket that is a BROWSER. There is no fallback, on purpose - the page and the bundle it rides are deployed
  // together, so a branch for an older client is a branch no request can reach. A fallback here would be a
  // TOMBSTONE, and tools/probe_gate.ts (`deno task probes`) reds on one instead of leaving it for a person to
  // re-read: MEASURED 2026-11-08, a `typeof client.ping === "function"` fallback cost an evening chasing a
  // reconnect loop the fallback itself produced (card t20261108-045557-799a; deleted in 33a16e1).
  const ask = client === null ? null : () => client.alive();
  if (ask === null || ask() !== true) {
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
 * IS A DIAL IN FLIGHT *NOW* - ASKED OF THE CLIENT, BECAUSE THE CLIENT IS THE ONLY THING THAT KNOWS
 * (card t20261029-022715-5649).
 *
 * The page used to keep a copy of the peer's last reported phase and date it with a clock of its own
 * (a `since` field against a ten-second deadline), because a suspended page hears nothing while the phone
 * is locked - so a dial begun before the lock still looked like a dial in flight hours later. Both halves are
 * gone: `client.status()` is the peer's own answer, computed from its LIVE reconnect state, so a `dialing`
 * phase that has outlived its dial cannot exist. No client is no dial. `linkPhase` is the probes' record and
 * decides nothing.
 */
function phaseNow() {
  if (client === null) return "";
  const said = client.status();
  return said !== null && typeof said === "object" && typeof said.phase === "string"
    ? said.phase
    : "";
}

function dialingNow() {
  // `client.status` IS NOT PROBED (2026-11-08): it is `LoomClient`'s own method, unconditional like `stop` and
  // `alive` in `relay/peer/client.ts`, so `typeof client.status !== "function"` was a branch no page could reach.
  if (client === null) return false;
  const said = client.status();
  const phase = said !== null && typeof said === "object" ? said.phase : "";
  // AND `joined` IS THE THIRD SPELLING OF A DIAL IN FLIGHT (2026-10-29): the socket is open and the machine's
  // hello has not come yet, so nothing a caller is waiting on has failed. That moment used to be reported as
  // `handshaking`; the relay now says which of its two meanings it is, and the answer to THIS question is the
  // same either way.
  return phase === "dialing" || phase === "handshaking" || phase === "joined";
}

/**
 * THE REPAIR, AS THE PLATFORM SEAM (`client/conversation.js` calls this and nothing else about the link).
 *
 * IT ANSWERS TRUE ALWAYS NOW. It used to return false while a bounded redial window was spending its dials,
 * because a second teardown racing those attempts would only spend the joins the relay counts - and that window
 * went with the page's deadline (card t20261029-022715-5649). What is left is ONE act, `repairTheLink`, and no
 * second owner of "who dials next".
 */
export function relinkNow() {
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
 *   hold    nothing at all. A dial is in flight NOW.
 *   redial  the repair above, at once: the link is dead by the ONE predicate.
 *   probe   ONE ping, and then the repair above only if nothing answers within `LINK_PING_MS`. This is the
 *           form card a642's second half asks for: the page does not guess about a link that claims `ready`,
 *           it asks - and a link that WAS alive is kept, at the cost of one message instead of a handshake.
 *
 * IT TAKES NO CLOCK, and that is the card (t20261029-022715-5649): every instant this decision needs is the
 * one the browser just reported, and every fact it reads is the link's state NOW.
 */
export function resumeOnVisible() {
  const step = resumeStep(upNow(client), dialingNow());
  if (step.act === "hold") return step;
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
 * THE LISTENER, AND WHY IT IS WIRING RATHER THAN A DECISION: `visibilitychange` is the one EVENT that says a
 * person has this page on his screen again, and it is delivered to a tab whose timers were throttled or not
 * running at all - which is exactly the tab this card is about.
 *
 * WHAT IT READS IS NOTHING. Not how long the page was away, not what happened inside the absence: the hiding
 * half is nothing but "this is not a return", and the return is `resumeOnVisible`'s to answer from the link as
 * it is NOW. A CLOCK IS NOT USED INSTEAD, and could not be: a timer can only say that time passed, which is
 * not evidence about a socket, and the event is the platform telling us the one thing that changed.
 */
function onVisibility() {
  if (document.visibilityState === "hidden") return;
  // ============ A TAB THAT COMES BACK IS A PERSON ASKING AGAIN (Xiaohu, 2026-10-29) ============
  //
  // After the budget this is the ONLY thing that would ask. `resumeOnVisible` below reads the LINK, and a stopped
  // page has none: it would find nothing up and nothing dialling, and `resumeStep` would redial - the act without
  // the budget, so a page left in a background tab would climb back to asking forever one tab-switch at a time,
  // and `failed to connect` would be a word that flickers. So a stopped window goes through the press's own act.
  if (grace.stopped === true) {
    askAgain();
    return;
  }
  resumeOnVisible();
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
      // AND THE STOP IS SET AND CLEARED WITH THE SENTENCE (`saidStop` above, which says why): one rule, beside the
      // one place the word is read (`linkSaid`).
      grace.stopped = saidStop(what);
      announce(what);
    },
    stop: function () {
      try {
        if (client !== null) client.stop();
      } catch { /* a link that refuses to close must not keep a person here */ }
      // AND THE RENEWAL TIMER GOES WITH THE LINK: a stopped page has no connection to keep a credential for, and
      // a timer left running would ask the account for a lease and then insist on dialling the machine this page
      // has just told a person is gone.
      disarmRenewal();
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
 * torn down mid-read, or a dial that could not be made at all, leaves no status to be read, and the timer is then
 * the only thing left to close the window on. A read also never outlives its question - a window that closed
 * while this timer slept (the machine came back) dials nothing.
 *
 * AND IT ARMS THE NEXT ASK ITSELF (card t20261029-022715-5649). The window is allowed to be OPEN and the page told
 * "no machine" for as long as the machine is away, so the cadence cannot depend on a status arriving: a read that
 * could not be made at all leaves no status either. `gap` is which cadence decided this read - `ABSENT_GAP_MS`
 * before the sentence, `ABSENT_RETRY_MS` after it - and the one it arms is the one the window says now.
 */
function readAgain(gap) {
  if (graceTimer !== null) return;
  const after = typeof gap === "number" && gap > 0 ? gap : ABSENT_GAP_MS;
  graceTimer = setTimeout(function () {
    graceTimer = null;
    // WHAT THE LINK IS DOING NOW, rather than "no status at all": a socket the relay is still holding a gap later
    // is a device socket on the other side of it, and the read is not made (`heldStatus` and `absentStep`'s
    // `hold` carry the argument and the measurement).
    const step = absentStep(grace, heldStatus(linkPhase, linkWhy), Date.now());
    grace = step.grace;
    if (step.act === "nothing") return;
    if (step.act === "hold") {
      readAgain(ABSENT_GAP_MS);
      return;
    }
    if (step.act === "stop") {
      // THE BUDGET IS SPENT, AND NOTHING IS ARMED BEHIND THE SENTENCE: `sayAbsent` is the one place that knows
      // which of the two moments this is (the window says so), so the words, the press and the silence after them
      // are decided there and not here.
      sayAbsent(heldStatus(linkPhase, linkWhy));
      return;
    }
    if (step.act === "say") {
      // THE SENTENCE, ONCE - and it arms the slower cadence below on its way out.
      sayAbsent(heldStatus(linkPhase, linkWhy));
    } else {
      // THIS IS THE READ, SO THIS IS WHERE IT IS COUNTED. A status callback cannot count one: the page's own
      // ticker reports the same frozen answer every second, which read as three reads in two seconds on the dev
      // stack and spent the window before its first re-dial.
      grace = {
        rereads: grace.rereads + 1,
        since: grace.since,
        said: grace.said,
        asks: grace.asks || 0,
        stopped: false,
      };
    }
    // THE ACT, ASKED FOR - the third of the three copies, and the one that had drifted: it stopped the client
    // and then asked `grace.said` AFTER the fresh `grace` above had already been set to `said: false`, so the
    // guard below could never fire and the page stopped a link that it then declined to replace.
    redialNow();
    // THE DIAL'S OWN ANSWER CAN HAVE SPENT THE BUDGET ALREADY, on a peer that reports synchronously: a stopped
    // window has cleared the timer from `sayAbsent` and must not be handed a new one below - and it has nothing
    // left to count.
    if (grace.stopped === true) return;
    // AND AN ASK IS A DIAL, WHICH IS WHAT THE BUDGET COUNTS (`ABSENT_GIVE_UP_ASKS`). Counted HERE, where the dial
    // was made, for the reason the read above is counted here: the peer reports a frozen answer every second, so
    // a status callback counting this would spend ten asks of a person's patience in ten seconds. Only after the
    // sentence: the reads before it are the window's own one (`ABSENT_REREADS`) and have their own bound.
    if (grace.said) {
      grace = {
        rereads: grace.rereads,
        since: grace.since,
        said: true,
        asks: (grace.asks || 0) + 1,
        stopped: false,
      };
    }
    readAgain(grace.said ? ABSENT_RETRY_MS : ABSENT_GAP_MS);
  }, after);
}

/** A CLOSE THIS PAGE CAN NAME: the relay's own sentence and the one press (`closeAct` above). */
function sayClosed(status) {
  return carryOutRefusal(
    closeAct(status),
    stayActs(),
  );
}

/**
 * THE SENTENCE THE RELAY'S OWN ANSWER EARNS: its words, the reason word, and the one press (`absentAct` above).
 *
 * IT IS NOT THE END OF THE ASKING (card t20261029-022715-5649): saying it once is what a person is owed, and
 * `readAgain` is armed from here at `ABSENT_RETRY_MS` so the page is still asking when the machine comes back.
 * The two are one act with one sentence between them, which is why they are written here and not by the two
 * callers.
 */
/**
 * THE STOP BELONGS TO THE SENTENCE THAT CARRIES ITS WAY OUT, and nothing else may claim it (Xiaohu, 2026-10-29).
 *
 * `absentAct` is the one producer that puts a `retry` on a sentence - the press that starts the asking again - so
 * "the page has stopped asking" is read off the plan that has one. A page that was stopped and is then refused by
 * the ACCOUNT stops saying `failed to connect` at the same moment its words change, which is the whole rule of
 * this file: a sentence names what the page knows NOW.
 *
 * A FUNCTION OF ITS OWN for the reason every decision in this file is: `stayActs().say` runs inside an
 * announcement, and a rule left inside a callback is a rule nothing can hold still.
 */
export function saidStop(what) {
  return what !== null && typeof what === "object" && what.retry ? true : false;
}

/**
 * WHICH OF ITS TWO MOMENTS THIS IS, IT READS OFF THE WINDOW (`grace.stopped`) rather than taking a flag from its
 * callers: the window is the thing that knows, `absentStep` has already stored the answer by the time this runs,
 * and two call sites handing it a boolean is two places for the difference to drift.
 *
 * WHILE THE WINDOW IS OPEN this says the sentence once and arms `ABSENT_RETRY_MS`. WHEN IT HAS STOPPED
 * (`absentStep`'s `stop`, after `ABSENT_GIVE_UP_ASKS` dials) the SAME function draws the same sentence with the
 * one press that starts the asking again, and leaves nothing armed behind it. The sentence and its way out are
 * ONE place because a page whose failure has no press on it is a page whose only exit is a reload - the bug card
 * t20261029-022715-5649 fixed, and not a state this card is allowed to put back.
 */
function sayAbsent(status) {
  const stopped = grace.stopped === true;
  const plan = carryOutRefusal(
    absentAct(status, { failed: stopped }),
    stayActs(),
  );
  if (stopped) stopAsking();
  else readAgain(ABSENT_RETRY_MS);
  return plan;
}

/**
 * THE PAGE STOPS ASKING, AND THE HALF THIS FUNCTION OWNS IS THE TIMER.
 *
 * The LINK is already stopped by the time this runs: `carryOutRefusal` performs the page's two acts in order
 * (`say` then `stop`), which is where the peer's own reconnect is taken away. What is left is the timer that
 * would ask again in ten seconds, and WITHOUT IT the budget would be a sentence drawn over a page that never
 * stopped - the words said once and a dial every ten seconds underneath, which is worse than either end of it.
 */
function stopAsking() {
  if (graceTimer !== null) {
    clearTimeout(graceTimer);
    graceTimer = null;
  }
}

/**
 * A PERSON ASKED AGAIN, OR THE TAB CAME BACK: the window starts over and the page dials now (Xiaohu, 2026-10-29).
 *
 * IT IS THE ONLY WAY OUT OF `failed to connect`, AND IT IS EXPORTED BECAUSE IT **IS** THE BUTTON: `absentAct`
 * puts this function on the plan as the press (`retry`), so the press a person makes and the press a returning
 * tab makes (`onVisibility`) are one act - not two that have to be kept in step.
 *
 * WHY THE WINDOW STARTS OVER rather than gaining one dial: the budget is the page's own patience, and patience a
 * person has just supplied is not the patience that ran out. Ten more asks from here, or a link.
 *
 * THE TWO WRITES BEFORE THE DIAL ARE THE STATE A PERSON IS SHOWN, and both go the same way `ready`'s do: the
 * sentence comes down (`ok` + `clear`, which is the panel's own rule for it) and `linkSaid` goes back to the
 * empty word - so `#status` reads `connecting…` again, because the page IS connecting again, which is the one
 * thing that "" has always meant.
 */
export function askAgain() {
  saidWhy = false;
  // THE ONE ACT THAT CLEARS THE TIMER, RESETS THE WINDOW AND DIALS (see its note): the budget, the stop and the
  // cadence are all the window's, so a second dialect of "start over" written here is the drift this page spends
  // its comments on.
  repairTheLink();
  announce({ ok: true, clear: true });
  return true;
}

/** NO LEASE AND NO TICKET: the sentence, the reason word and the press, and the page stays (`noCredentialAct`). */
function noCredential() {
  return carryOutRefusal(
    noCredentialAct(),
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
    // THE TICKET COMES OFF THE ADDRESS IN THIS TURN, before anything is awaited (`stripTicket` above), and the
    // value is this call's own from here on: what `?t=` must never be is a secret left in a bar for a round
    // trip - or, worse, a refresh, which would spend a ticket that is already gone.
    const ticket = ticketFromSearch(location.search);
    if (ticket !== null) stripTicket();
    const lease = leaseHeld();
    // THE PARSED CREDENTIAL, NOT THE RAW TOKEN: `needsRenewal` reads `credential.exp`, and a string has no
    // `exp` - so `needsRenewal(<token>, now)` is `NaN <= RENEW_BEFORE_MS`, FALSE for a lease that expired an
    // hour ago. That is the bug a probe on the live page found (2026-10-18: refusals with the lease past its
    // time, and this gate false on every tick). The read lives in the status callback now - `heldNow` - because
    // the guard has to ask it of the credential the page holds AT THAT MOMENT, not the one this dial carried.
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
      // and no machine list, no pairing state and no agent state to put beside the sentence - the DOOR is the only
      // surface that can say why nothing is happening (`doorAddress` above carries the argument). What it got
      // wrong is what `99439e3` found on the 403s: a page that replaces itself in the same turn has nowhere to show
      // the sentence it was owed. So it says what it knows, offers the door as one press, and stays.
      //
      // A TICKET IS THE ONE THING THAT STILL GOES OUT FIRST: a first visit arrives holding one, and the claim
      // is what turns it into a credential. Its refusal is the next state, and it says-and-stays too.
      const move = openingMove(ticket, deviceHeld());
      if (move === "claim") {
        try {
          globalThis.__dial.claimed = true;
        } catch { /* probe only */ }
        void claim(ticket);
      } else if (move === "mint") {
        // NO LEASE, NO TICKET, AND THE ADDRESS NAMES A MACHINE (card t20261031-194335-9947): the account is
        // asked for a ticket with the cookie the browser already has, and the exchange below turns it into a
        // lease. This is the whole point of putting the device in the path.
        try {
          globalThis.__dial.minted = true;
        } catch { /* probe only */ }
        void mint("no-lease");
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

        // ============ THE CREDENTIAL AS IT IS *NOW*, NOT AS IT WAS WHEN THIS CLIENT WAS MADE ============
        //
        // (`lease` and `held` above are this `startRemote`'s own copy, read once at the dial.) A RENEWAL MADE
        // WHILE THE LINK IS UP WRITES THE STORE AND LEAVES THIS CLIENT - and this callback - IN PLACE, so from
        // that moment the captured lease is the credential the page no longer holds. A guard reading it would
        // find it past its time for ever and ask once a second: the very loop `one ask per credential` exists
        // to prevent (`renewalGuard` above, finding 2 of card t20261020-0844). So every operand below is read
        // from the store, which is the one place the answer lives - and it is cheap: one `localStorage.getItem`
        // of the lease and a parse of the record already in memory.
        const heldNow = deviceHeld() === "" ? null : readCredential(safeStore(), deviceHeld());
        const leaseNow = leaseHeld();
        // KEPT FOR A NAMED CRITERION (2026-10-18): "a handshake the relay refuses because the lease is past
        // its time makes the page renew itself once and come back". It is the operands of the gate below,
        // written where a person can read them from the live page (the tree does this with __peer and __sr).
        // IT EARNS ITS LINES: the two bugs this hunt found were both invisible without it. `needsRenewal` was
        // handed the RAW TOKEN, which has no `exp` - so the gate read `NaN <= 2min`, false for a lease an hour
        // past its time, and the branch never ran. Neither a NaN nor an empty read throws.
        try {
          globalThis.__renewProbe = {
            phase: status && status.phase,
            leaseHeld: leaseNow !== "",
            heldParsed: heldNow !== null,
            needs: heldNow !== null && needsRenewal(heldNow, Date.now()),
            already: renewal.askedFor() === leaseNow,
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
        if (step.act === "again") readAgain(step.gap);
        else if (step.act === "say" || step.act === "stop") sayAbsent(status);
        // ============ AND NO SECOND CLOCK WATCHES THIS STREAM (card t20261029-022715-5649) ============
        //
        // There used to be one here beside `absentStep`: a ten-second deadline that concluded a dial in
        // flight had failed and spent a three-dial budget on it, ending in a sentence that told the person to
        // reload ("this page did not finish connecting; reload to try again"). Two clocks watched one stream,
        // and the four facts of `docs/relay-design.md` §3 say only ONE of them was ever right: a page cannot
        // know whether a dial failed - the relay knows, and it says so by closing the socket with a code, or by
        // not answering the join at all, which is its fact to report. So the page's job is the two it has left:
        // dial when the socket closes, and look again when it becomes visible.
        // THE LINK IS UP ON EITHER PHASE AND IT IS ANNOUNCED ONCE (`linkUpStep` above): `joined` is the relay
        // saying a machine answered this page's join, and it is the first status that says so - `ready` follows
        // one message later and is the same connection, not a second one.
        const linkStep = linkUpStep(linkUp, status);
        linkUp = linkStep.up;
        // AND THE LINK THAT CAN CARRY A STREAM IS A LATER FACT THAN THE LINK THAT ANSWERED (see
        // `whenHandshaken` above): its waiters are run the moment it is true, and dropped the moment the link
        // leaves the up phase - the same transition at which `announce` tells the parked callers it is gone.
        if (upNow(client)) handshakeAnswered(true);
        else if (!linkStep.up && handshakes.length > 0) handshakeAnswered(false);
        if (linkStep.up) {
          // A CONNECTION THAT COMES UP IS A NEW ONE, SO IT GETS A NEW NUMBER BEFORE THE PAGE IS TOLD ANYTHING
          // (card t20261101-013054-4075). `announce` below drains the queue of callers waiting for a link, and
          // each of those records the number it went down on - which is only right if this connection's number
          // is already its own by then.
          if (linkStep.changed) linkGen += 1;
          // AND A PAGE THAT IS CONNECTED AGAIN IS NOT STILL SAYING WHY IT WAS NOT (card t20261029-022715-5649).
          // `clear` is the one thing the panel needs to know that the OK is not merely "a join": this page HAD
          // said a sentence, and a sentence about the relay's answer is a statement about NOW. Without it, the
          // page that recovered by itself - which is what this card is for - goes on telling a person there is
          // no machine while the rows are drawn and the tunnel is answering.
          const wasSaid = saidWhy;
          saidWhy = false;
          // `wasSaid` KEEPS ITS OWN ANNOUNCEMENT: a sentence said while the link was up (a refusal that arrived
          // hours into a working page) is cleared by the next status, exactly as it was before, and that is a
          // `clear` and not a second OK.
          if (linkStep.changed || wasSaid) {
            announce(wasSaid ? { ok: true, clear: true } : { ok: true });
          }
          // AND THE LINK HAS COME UP, WHICH IS AN EVENT OF ITS OWN (see `onLinkUp` above). It is fired AFTER the
          // announce and not before: the queue `announce` drains is where a socket built before the tunnel
          // existed is parked, so by now that socket has gone down THIS connection and reads as riding it.
          if (linkStep.changed) linkCameUp();
        } else if (leavingFor(status) !== null) {
          // ============ THE CREDENTIAL WAS ACCEPTED AND THERE IS NO ANSWER BEHIND IT (Xiaohu's third case) ============
          //
          // The relay took this page's lease, and the object behind the device id answered in the one way a
          // browser can read: it accepted the socket and closed it with `NO_DEVICE_CLOSE` (no machine at all), or
          // - since 2026-10-29 - `DEVICE_UNANSWERED_CLOSE` (a live machine that did not answer this page's join).
          // `relay/peer.ts` stops the reconnect on BOTH codes and puts the relay's own sentence on `why`, and
          // `phase` is `stopped` for them, which is why this branch has to be read BEFORE the general one below:
          // that one would say "the link to that machine dropped" about a machine that was never there, or about
          // one whose socket is right there and whose application is stuck. The WINDOW owns the difference - it
          // decided the sentence already (`absentSentence`, two words, two sentences) - and this branch owns
          // neither, which is why it is written once for both.
          //
          // AND THIS BRANCH SAYS NOTHING AND GOES NOWHERE. It is a READ, not a conclusion: `absentStep` above has
          // just decided whether the window owes its one re-read yet, and the sentence belongs to the read that
          // comes back with the same answer.
          // A machine that comes back inside the window produces no sentence, no control and no navigation,
          // because there was no event to report - which is Xiaohu's 2:25, and the whole of this card.
          //
          // WHAT 74eb WAS RIGHT ABOUT IS KEPT AND IT IS THE PART THAT MATTERS: nothing is in flight, so this is
          // not a timeout to wait out. It is five seconds of reading, and then the relay's own sentence and a
          // press - no longer a page that replaces itself over a machine that was about to be there.
        } else if (closeStep(status) === "say") {
          // ============ SOMEBODY ENDED THIS TAB ON PURPOSE, AND THE RELAY PUT IT IN WORDS (R11) ============
          //
          // `closeStep` is the whole decision, and it is ONE code now (2026-11-03): `DISCONNECTED_CLOSE` (4007),
          // an account page disconnecting THIS tab. This is where its one act is carried out: the relay's
          // sentence VERBATIM, and no door at all - the person was just there (`closeAct`). Before that branch
          // existed the words went nowhere: `why` kept them inside `socket closed: code=4007 reason="…"` for a
          // log, and the page either said "the link to that machine dropped" over a decision it could have
          // quoted, or said nothing at all and redialled into the same close until a person gave up.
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
          // the credential this page holds is past its time, and this credential has not already been asked for.
          //
          // AND IT IS ASKED ON EVERY STATUS INCLUDING `ready` ONES (card t20261029-044226-1af0): this branch
          // used to be reached only by a page whose link was NOT up, which is why the one page that most needed a
          // renewal - a connected one, whose credential simply grew old - was the one page that never asked. That
          // is also why this is no longer the ONLY ask: `armRenewal`'s timer is the precise instrument, and this
          // is the backstop for a tab whose timers were throttled while it was hidden.
          status &&
          renewal.due({ phase: status.phase, lease: leaseNow, held: heldNow, now: Date.now() })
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
          //
          // ONE ASK, IN ONE PLACE (`askForLease` above): the timer and a stale dial's re-mint come here too,
          // so what a renewal writes and what it does with a live socket cannot differ between three callers.
          askForLease("status");
        }
      },
    });
    client.__dialId = ++dialSeq;
    try {
      globalThis.__dial.connected = true;
    } catch { /* probe only */ }
    client.connect();
    // AND THE ONE RENEWAL TIMER FOR THIS CONNECTION, armed from the credential this dial is carrying
    // (`armRenewal` above says what from, and why it is a timer rather than a poll). It is armed HERE because a
    // dial is the one event that makes a connection, so "one per connection" is one arming per dial.
    armRenewal();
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
  // THE NEXT TICK IS ARMED FIRST, AND ONE TICK'S THROW CANNOT END THE CHAIN (2026-12-22). Third report of a
  // page that sat at `connecting...` with `link NOT ready` until it was reloaded: this chain is the only
  // thing that redials out of `waiting`, and `client.tick()` reaches this page's own `onStatus`
  // (`relay/peer/client.ts`), so one exception out of page code ended every tick after it - no redial, no
  // status, the row where the throw found it. A page that fails to tick has to be able to say so, which is
  // what `__tickError` is here, for the reason `__dial.threw` is.
  setTimeout(tick, TICK_MS);
  // THE CHAIN DOES NOT DIE WITH A NULL CLIENT (card t20261025-052106-b591). Between the deadline's
  // drop of a hung socket and the redial window's first dial there is a macrotask with no client at all,
  // and a tick that landed in it would end the chain for good - no statuses, no heartbeat, a page that
  // looks alive and is not. A tick with no client is a no-op, and the chain outlives it.
  if (client === null) return;
  let failed = null;
  try {
    client.tick();
  } catch (e) {
    failed = String((e && e.message) || e);
    // AND THE THROW IS NOT SWALLOWED: if it is deterministic, every tick now throws in the same place and the
    // chain lives while page code stops partway through - so devtools is where a person sees it, not only a
    // probe. What throws in `onStatus` is the bug behind the report; this is what makes it readable.
    console.error("tick threw", e);
  }
  // THE LAST TICK'S OUTCOME, AND ONLY THE LAST: a good tick clears what the one before it wrote, so a rig
  // reading this can tell a throw NOW from one an hour ago - the way `__dial.threw` is reset by the next dial.
  globalThis.__tickError = failed;
}

/**
 * A TICKET ASKED FOR WITH THE ACCOUNT'S COOKIE, WITH NOTHING PRESSED (card t20261031-194335-9947).
 *
 * WHAT IT IS FOR. The page knows its machine from the ADDRESS, so a browser that holds nothing at all - a new
 * profile, a cleared store, the morning after - can still come back: it asks the account for a ticket
 * (`credential.ts` `mintTicket`, the same POST the account page's Connect button makes) and exchanges it
 * exactly as a first visit does. NO CONNECT PRESS AND NO ACCOUNT-PAGE VISIT. The cookie decides: a signed-in
 * browser is one call from a lease, and a signed-out one gets the account's own sentence with the account page
 * as one press (`answerRefusal`).
 *
 * IT GOES THROUGH `claim` AND DOES NOT ASK FOR A LEASE, because the EXCHANGE is where the account counts this
 * account's slots and replaces the row this browser held before it forgot everything (`exchangeTicket`), so
 * the sequence is: mint a ticket, spend it, hold the lease. A mint that answered with a lease would be a
 * second place that issues one.
 *
 * A FAILURE HERE IS THE PAGE'S ORDINARY REFUSAL and not a new state: the sentence, and the door.
 */
async function mint(reason) {
  const device = deviceHeld();
  if (device === "") return;
  try {
    globalThis.__sr.mint = "entered:" + String(reason);
  } catch { /* probe only */ }
  const got = await mintTicket({
    deviceId: device,
    accountOrigin: ACCOUNT_ORIGIN,
    fetch: globalThis.fetch.bind(globalThis),
  });
  if (!got.ok) {
    try {
      globalThis.__sr.mint = "refused: " + String(got.failure && got.failure.why);
    } catch { /* probe only */ }
    answerRefusal(got.failure);
    return;
  }
  try {
    globalThis.__sr.mint = "ok";
  } catch { /* probe only */ }
  await claim(got.ticket);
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
      // sentence, on the page he is looking at, with the press that refusal is owed under it - not a navigation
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
    safeStore().setItem(leaseKeyFor(credential.deviceId), credential.lease);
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
  // The page registers SEVERAL callbacks before the tunnel exists - the provider line's, the session list's,
  // and the account row's while it still had one - and `splice(0)` empties the queue as it goes. So the FIRST
  // one to throw used to take every one after it with it, permanently: they were already out of the array, so
  // nothing could ever call them again. That is exactly what `loading…` in production was - the provider
  // line's callback never ran because an earlier one on the same queue threw - which is why the guard
  // belongs HERE and not in one caller.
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
 * because loombot has already filled its document; here the holes are real and this is what fills them.
 */
export function whenCarried(fn) {
  if (carried !== null) {
    fn(carried);
    return;
  }
  waiting.push(fn);
}

/**
 * ============ A LINK THAT HAS ANSWERED IS NOT YET A LINK A STREAM CAN RIDE (2026-11-07, MEASURED) ============
 *
 * `joined` AND `ready` ARE TWO MESSAGES, AND THE CONVERSATION'S EXCHANGE WAS BEING BUILT ON THE FIRST ONE. The
 * relay answers this page's join (`joined`) and the machine's hello follows (`ready`), and the hello is the
 * handshake - which a REQUEST needs: `relay/peer_http.ts` `request` refuses a link that is not handshaken, by
 * code ("there is no handshaken link to ask on"). `openConversationSocket` asked `whenCarried` and was answered
 * inside the `joined` announcement, so every exchange it built at a link-up was handed a link that could not
 * carry its upgrade. MEASURED 2026-11-07 in `tests/fixtures/relay_page_rig.ts`'s rig, with the relay's real
 * order (the ack, and the hello one message later): the socket the announcement built answered `error` and
 * `close 1006` IN THE SAME MILLISECOND IT WAS BUILT, while `ridingLiveLink` said TRUE about it - its
 * `rode.gen` had already recorded the new connection, so the announcement could never rebuild the exchange it
 * had just killed, and the page was left to the retry's own second (a doubled backoff, and a frame written in
 * that second that no ack can answer: the "no answer from the machine" report of the same night).
 *
 * SO THE WAIT IS FOR THE HANDSHAKE, and it is asked of the LIVE predicate (`upNow`) rather than of a flag fed by
 * a status: a link that is already handshaken must not make a socket wait for the next tick of the page's clock.
 */
const handshakes = [];
export function whenHandshaken(fn) {
  if (upNow(client)) {
    fn(true);
    return;
  }
  handshakes.push(fn);
}

/**
 * ANSWER THE WAITERS - `true` when the link can now carry a stream, `false` when it left instead. Called from
 * the status handler, which is the one place this page learns either fact, and guarded so an empty queue costs
 * nothing on the ticks that say nothing new.
 */
function handshakeAnswered(canCarry) {
  for (const fn of handshakes.splice(0)) telling(fn, canCarry);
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
 * ============ THE LINK COMING UP IS AN EVENT, AND THIS IS HOW SOMETHING RIDING IT FINDS OUT ============
 * (card t20261101-013054-4075)
 *
 * THE BUG THIS EXISTS TO MAKE IMPOSSIBLE. A page has two ways of having a link put under it: a LOAD, which runs
 * `startRemote` and builds everything fresh, and a RECONNECT - a repair (`repairTheLink`), a return
 * (`resumeOnVisible`), a redial - which puts a NEW connection under the SAME page. Everything built in the load
 * path is therefore built exactly once, and every object that was built there is riding a connection that may no
 * longer exist: measured 2026-10-31 as 'transport ready, send parks, status connecting', where only a reload
 * brought the conversation back. THE TEMPTING FIX IS TO ADD A CONSTRUCTION TO THE REPAIR - and that is the bug
 * again, one path later: the repair would construct, and the NEXT path that brings a link up would not. So the
 * act is not in any path. The link coming up is announced here, once, from the one place that already decides a
 * connection has joined (`linkUpStep` -> the status handler in `startRemote`), and a thing that rides a link
 * SUBSCRIBES (`onLinkUp`) and rebuilds itself. A subscription cannot be forgotten by a caller that has not
 * been written yet.
 *
 * WHAT A HEARER IS TOLD IS THE CONNECTION'S NUMBER (`linkGen`), not the client and not the status: the question a
 * rider has to answer is 'is the connection that just came up the one I am on', and only a per-connection number
 * answers it. `relay/peer.ts` reconnects inside ONE client object, so comparing clients would call two
 * different connections the same one.
 *
 * FIRED AFTER `announce`, AND THE ORDER IS LOAD-BEARING: `announce` drains `waiting`, which is where a caller's
 * request that arrived before the link is parked. A socket that was built before the tunnel existed therefore
 * goes down THIS connection inside that drain, and by the time its hearers are told it is already riding this
 * one - so the first link-up of a page's life rebuilds nothing, which is what keeps a load at ONE socket.
 *
 * `client/platform.js` HAS NO COUNTERPART AND NEEDS NONE: on the machine's own page the conversation socket IS
 * the link, so a link that comes up is the socket's own open and a link that dies is its own close - the two
 * events the page already handles (`onOpen`/`onClose` in `client/conversation.js`).
 */
export function onLinkUp(fn) {
  upHeard.push(fn);
  // A HEARER THAT ARRIVES AFTER THE LINK DID IS ANSWERED AT ONCE, for the reason `whenCarried` answers at once:
  // the alternative is a subscriber whose first event depends on a connection it was not there for. It is also
  // harmless by construction - the thing subscribing has just been built on that connection, so it asks
  // `ridingLiveLink` and keeps what it holds.
  if (upNow(client)) telling(fn, linkGen);
}

/** THE ONE PLACE A CONNECTION IS ANNOUNCED (see `onLinkUp` above). Called from the status handler, on `changed`. */
function linkCameUp() {
  for (const fn of upHeard.slice()) telling(fn, linkGen);
}

// AND NO `machineName` ANY MORE (owner's ruling, 2026-11-09, card t20261109-232902-a23b): the account row no
// longer names the machine - the id it printed (`c0c7db018bed`) was one nobody can act on - so the edge's
// document no longer asks `/apis/server` for a hostname at boot. `/apis/server` itself STAYS: it is how
// a loombot on a port identifies itself (`loombot/serve.ts`), and that reader is not this page.

/**
 * THE CONVERSATION'S SOCKET, OVER THE TUNNEL - the other half of the platform fact whose local
 * implementation is `platform.js` `openConversationSocket`, and the half that actually needs an
 * implementation: here the machine is NOT this origin, so a page's own `WebSocket` cannot reach it at all.
 *
 * ONE EXCHANGE ON THE LINK THE PAGE ALREADY HOLDS. `relay/peer_ws.ts` is that client - RFC 6455's client
 * half (the key and accept, masking, fragmentation, control frames, the close handshake) with
 * `PeerHttp.request` underneath - and this file supplies the four things it takes: a request that goes down
 * the tunnel, no cookie (the LEASE is this page's credential; loombot admits the socket on its door's own
 * mark, `relay/door.ts` `viaRelay`), the page's origin, and `crypto.getRandomValues`.
 *
 * THE PATH NEEDS NO TRANSLATION, AND THAT IS THE DESIGN RATHER THAN A COINCIDENCE: the RELAY CLIENT dials
 * `/client/ws` at the relay, where the edge admits it on the lease, and it asks the SAME path of loombot once
 * the request is inside the tunnel (`loombot/routes.ts` `CLIENT_WS`, which names the path "one path at two
 * layers" and has a test pinning the two constants together).
 *
 * A SOCKET OPENED BEFORE THE LINK IS UP WAITS, which is the state every page starts in - the panel draws
 * and the conversation asks for its socket as it loads. `whenCarried` is this platform's word for "the
 * machine is reachable now" (the same word `machineName` uses); a link that came up REFUSED is answered as
 * a socket that never opened rather than one that hangs.
 *
 * ============ AND EACH SOCKET IS BUILT FOR THE CONNECTION IT GOES DOWN (card t20261101-013054-4075) ============
 *
 * THIS WAS ONE CLASS, BUILT LAZILY AND NEVER REBUILT (`if (carriedSocket === null) ...`), which is the
 * conversation's half of the defect `onLinkUp` above is about: a page load built it, and a repair or a return -
 * which put a new connection under the same page - did not. So the four things below are per SOCKET now, and the
 * one of them that matters is `request`: it records the NUMBER OF THE CONNECTION the exchange actually went down
 * (`rode`), at the moment it goes down, and the socket hands that back as `carriedOn`. That is the whole
 * mechanism by which `client/conversation.js` can ask `ridingLiveLink` and know whether to rebuild: a socket
 * whose exchange went down connection 3 is not riding connection 4, whatever the objects around it say.
 *
 * NOTHING IS RECORDED AT CONSTRUCTION, AND THAT IS DELIBERATE: every page builds its first socket while there is
 * no link at all, so the only moment that has an answer is the one inside `whenCarried` below.
 */
export function openConversationSocket(path) {
  // THE CONNECTION THIS ONE SOCKET'S EXCHANGE GOES DOWN, or null while it has not gone anywhere.
  const rode = { gen: null };
  const Carried = tunnelWebSocket({
    request: (req) =>
      new Promise(function (resolve, reject) {
        whenCarried(function (what) {
          if (client === null || what === null || what.ok !== true) {
            reject(new Error(String((what && what.why) || "the link to that machine is not up")));
            return;
          }
          // THE NUMBER IS THE CONNECTION THIS EXCHANGE WAS FORKED FROM, recorded at the fork and again where
          // it goes down: a socket built on a link that is up is riding it from the moment it is built, which
          // is what makes a link-up's own rebuild answer `ridingLiveLink` true instead of asking again.
          rode.gen = linkGen;
          // AND A LINK THAT HAS ANSWERED IS NOT YET ONE A STREAM CAN RIDE (`whenHandshaken` above): the
          // announcement is fired at `joined`, one message before the handshake, so an exchange built on it
          // used to be refused at once and die in the millisecond it was born. Waiting is the difference
          // between an exchange that opens and one that cannot, at the one moment the page cannot retry.
          whenHandshaken(function (carrying) {
            if (client === null || carrying !== true) {
              reject(new Error(String((what && what.why) || "the link to that machine is not up")));
              return;
            }
            // THE NUMBER IS THE CONNECTION THE EXCHANGE WENT DOWN, recorded here, where it goes down.
            rode.gen = linkGen;
            client.request(req).then(resolve, reject);
          });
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
  // THE URL IS ABSOLUTE AND IT CARRIES THE PAGE OWN NAME, because relay/peer_ws.ts is a WebSocket
  // CLIENT: it parses with new URL and refuses any scheme that is not ws:/wss:. Only the PATH of it
  // crosses - the tunnel carries a request to LOOMBOT, so the host here names the relay for the URL
  // sake and is never dialled - and the SCHEME follows the page, which is the one rule this file shares with
  // the local home and therefore must not spell itself (`client/platform.shared.js` `socketUrl`): a ws://
  // socket from an https:// page is blocked as mixed content.
  // THE MAPPING IS `machinePath`'S, and it is the ONE place that knows which paths belong to the machine
  // (2026-10-18): this function used to re-derive it a second time, from a regex over `location.pathname`.
  const socket = new Carried(socketUrl(machinePath(path)));
  // ASKED, NOT COPIED: the answer is not known until the exchange goes down, which is after this returns.
  socket.carriedOn = function () {
    return rode.gen;
  };
  return socket;
}

/**
 * IS THIS SOCKET RIDING THE CONNECTION THAT IS UP NOW - the one question `client/conversation.js` asks its
 * subscription (`onLinkUp` above), and the reason it is asked HERE rather than there: which connection a socket
 * went down is this file's own record (`openConversationSocket`), and the number of the connection that is up now
 * is this file's own counter (`linkGen`). TRUE IS THE ANSWER FOR A SOCKET THAT HAS JUST BEEN BUILT ON THIS
 * CONNECTION, which is what makes the first link-up of a page's life rebuild nothing - one page load, one socket.
 *
 * IT ASKS NOTHING ABOUT `upNow`, and could not: the announcement fires at `joined`, one message before the link
 * is handshaken, so a predicate that also required `ready` would answer 'not riding' about the socket it had
 * just been built for.
 */
export function ridingLiveLink(socket) {
  // EVERY SOCKET THIS PREDICATE IS HANDED IS BUILT BY `openConversationSocket` BELOW (2026-11-08): it assigns
  // `socket.carriedOn` as it builds, so `typeof socket.carriedOn === "function"` was a branch no request could
  // reach - the same tombstone shape as probeLink's dead fallback.
  return socket !== null && socket !== undefined && socket.carriedOn() === linkGen;
}

/**
 * WHERE A PICTURE IN THE TRANSCRIPT IS FETCHED FROM, OVER THE TUNNEL.
 *
 * THE RENDERER BUILDS ITS PATHS FROM THE PAGE OWN MOUNT (`panel.js contentBase`), and on this home that
 * mount is the RELAY address: a picture the machine has at `/session/<id>/shown/<hash>` is therefore spelled
 * `/session/<id>/shown/<hash>` here, an address this edge does not have. So the prefix is put back to what the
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
 * the MACHINE's own spelling (`/session/<session>/upload/<id>`, rewritten by `machinePath` above) and the page's
 * mount on this home is the RELAY's (`/session/<id>/...`); the relay's own router answers anything that is not
 * the document or a `/server/<id>/...` socket with `routeOf` -> null -> 404 "this relay routes by device id and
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
 * origin, `/server/<id>` + the machine's own path (2026-10-22, card t20261022-032133-ed06).
 *
 * WHY THE DEVICE IS IN IT. Two things inside an app page are resolved by the BROWSER and cannot be answered by
 * anything unless they land on an address someone serves: the app's own socket, which it derives from
 * `location` (`loom/library/task-board/src/app.js`: scheme + host + pathname + `/ws`), and the root-absolute
 * `/theme.css` it links. The socket lands on whatever origin the document is at, at the document's own path
 * plus `/ws` - so the document's path has to be ONE THIS EDGE ROUTES, and `/server/<id>/...` is the only shape it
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
  return SEAM.SERVER_MOUNT + encodeURIComponent(device) + asked;
}

/** The machine's own spelling of an app page and everything under it, one regex, named once. */
const APP_PAGE = /^\/session\/[^/]+\/app\/[^/]+\//;

/**
 * IS `path` A PATH THIS PAGE WILL CARRY TO THE MACHINE FOR A FRAME? The service worker sends what it took off
 * the frame's address - which is already the machine's spelling, because `/server/<id>` is a prefix and not a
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
 * `/server/<id>` prefix the edge puts every page under, and the one thing this home has to add to the answer
 * the machine gives (`platform.js` `appAddress` returns `/` flat, where there is no prefix to keep).
 */
export function appAddress(mount) {
  // `/server/<id>/`, AND NOT `/server/<id>/client/` (card t20261031-194335-9947, decision 1): the panel IS the
  // machine's own address now, so a second level under it would name one thing twice. With no device in the
  // path this is `/`, which is what the machine's own home answers too.
  return String(mount || "") + "/";
}

/**
 * WHERE A SESSION IS ADDRESSED HERE: the RELAY address. /session/<id> names nothing on this edge - its root
 * serves the RELAY CLIENT's document and a session is that same document at another address - and the machine is
 * asked /session/<id> once the request is inside the tunnel (one path at two layers, as everywhere else).
 */
export function sessionAddress(id) {
  // A MISSING ID HAS NO ADDRESS (card t20261024-034422-d92f, 2026-10-24). `encodeURIComponent(undefined)` is
  // the STRING "undefined", so this line minted an address for any caller without an id - and the edge really
  // answers that, because a session's address is the client DOCUMENT and the machine is what says whether a
  // session exists (library: `relay-s-address-is-a-page-not-a-key`). Refusing the ADDRESS at the edge would be a
  // second answer to a question loombot already answers, so the SPELLING is refused here, at the one place that
  // makes it: a browser navigating to `/session/undefined` was a page asking for the address of nothing.
  //
  // THE ANSWER IS THE EMPTY STRING, which is not an address at all - every caller checks it before it puts
  // one in an `href` or a `history.pushState`, and it is what a caller that forgets gets, where a null would
  // concatenate into "null/upload". IT IS NOT A THROW: one of those callers is a click handler
  // (`client/conversation.js` `switchTo`), where an exception is a press that does nothing and says nothing.
  // The machine's own home refuses in exactly this shape, so a row behaves alike on both - WHICH IS WHY THE
  // GUARD IS NOT WRITTEN HERE ANY MORE: `sessionSegment` (`client/platform.shared.js`) is the one spelling, and
  // this function only decides what the address LOOKS like on this home. It was written twice until
  // 2026-11-08 (card t20261107-235135-2747), and `tests/client_platform_shared_test.ts` holds the two together.
  const segment = sessionSegment(id);
  if (segment === "") return "";
  // AND IT CARRIES THE MACHINE, because the machine is what a page learns from its address and from nowhere
  // else (`deviceFromPanelPath`): `/server/<id>/session/<id>` is the same document, the edge answers it, and
  // `pagePath`/`machinePath` take the server pair off again for the two questions that are about the MACHINE's
  // own paths.
  const device = deviceFromPanelPath(
    (typeof location !== "undefined" && location && location.pathname) || "",
  );
  // *** A PAGE THAT CANNOT TELL ITS MACHINE SAYS SO, AND MINTS NOTHING (2026-11-16). *** This used to answer
  // `/s/<id>` here - an address with no machine in it, which is an address that NAMES NO MACHINE at all: the
  // machine is what a page learns from its address and from nowhere else, so the page it opened could not say
  // which one it was for. The owner's rule is delete, never deprecate, so the branch is gone rather than kept
  // for a history entry, and the relay stopped answering that spelling in the same change.
  //
  // AND THIS IS THE ONE PLACE THAT DECIDES IT: every caller already answers an empty address with its own
  // sentence (`client/panel.js` `addressFor` -> "that session has no address, so there is no page to open";
  // `client/conversation.js` `addressFor` -> null), so nothing new has to be said anywhere.
  if (device === null) return "";
  return SEAM.SERVER_MOUNT + device + SESSION_PREFIX + segment;
}

/**
 * THE PATH A MACHINE KNOWS FOR SOMETHING THIS PAGE NAMES.
 *
 * THE PAGE ADDRESSES THE MACHINE THROUGH ITS OWN MOUNT (`base`), and on this home that mount is the RELAY
 * address: a picture the machine has at `/session/<id>/shown/<hash>`, an upload it takes at
 * `/session/<id>/upload` and an app it serves at `/session/<id>/app/<name>/` are ALREADY the machine's own
 * spelling, so the only thing this function takes off is the mount. It is still THE ONE PLACE that knows
 * which paths belong to the machine.
 *
 * IT SWAPPED A WORD UNTIL 2026-11-16, AND THAT IS WHAT THE RENAME REMOVED. The machine spelled a session
 * `/a/<id>` (AGENT) and the relay spelled it `/session/<id>`, so this function had to put `/a/` back on its
 * way down the tunnel - and every caller's comment had to remember which side of the tunnel it stood on.
 * The segment is `session` on both homes now (`client/platform.shared.js`), so there is NOTHING to swap: one
 * translation in one place became no translation, and the two vocabularies meet nowhere.
 */
export function machinePath(path) {
  // **ANY SESSION'S ADDRESS, NOT ONLY THIS PAGE'S** (2026-10-22, card t20261022-043219-09eb). The rule used to
  // be "rewrite the page's own session", which is every path a SESSION page asks for — but the picker uploads a
  // picture under the row it has just made, and that row is not the page it is standing on: the request would
  // have gone down the tunnel still spelled `/session/<id>/upload`, which was an address loombot did not have
  // while it spelled a session `/a/<id>`. Dropping the mount and rewriting nothing serves that case as well as
  // it serves the page's own, because the mount is the only part that is the relay's.
  //
  // **AND THE EDGE'S DEVICE PREFIX COMES OFF FIRST** (2026-10-24, card t20261023-235935-762c). The relay client
  // is served under `/server/<id>`, and `contentBase()` is `location.pathname`, so every address this page builds
  // from it — a picture's `/shown/<key>`, an upload, an app frame — begins with that pair. It was sent down the
  // tunnel still spelled `/server/<id>/session/<id>/shown/<key>`, which is not an address loombot has, so the fetch
  // failed and a picture became a broken glyph. THIS is the one place that knows which paths belong to the
  // MACHINE (the comment above says so), so the prefix comes off here rather than at each of the three callers.
  //
  // The `?? "/"` is not decoration: `/server/<id>` with nothing after it is the client's root, and the machine's
  // own spelling of that root is `/`.
  const onMachine = new RegExp("^" + SEAM.SERVER_MOUNT + "[^/]+(/.*)?$").exec(path);
  return onMachine === null ? path : (onMachine[1] ?? "/");
}

/**
 * A REQUEST THE MACHINE ANSWERS, SENT BY THE PAGE: over this edge it has to ride the tunnel.
 */
export function machineFetch(url, init) {
  return send(machinePath(url), init);
}
