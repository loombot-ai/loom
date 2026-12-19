// THE PLATFORM A CLIENT PAGE RUNS ON - AND THIS IS THE LOCAL CLIENT'S.
//
// There has always been exactly one client page, and the design gave it a second home (`docs/client-split.md`,
// 2026-10-13): the same source, served by loombot as the LOCAL CLIENT in one build and by the relay as the
// RELAY CLIENT in another. The seam between them is the BUILD's, chosen by `tools/client_build.ts` below:
// this file for the LOCAL CLIENT, `client/platform.relay.js` for the RELAY CLIENT. This is that interface,
// written down, and it is small because a MEASUREMENT says it is: the only things a page does that differ between
// its two homes are (1) where a request goes and (2) what happens when the server says the session is over.
// `location`, `localStorage`, `sessionStorage` and the DOM are the browser's, and are the same in both.
//
// THE BUILD CHOOSES THE IMPLEMENTATION, by choosing an ENTRY (the design's own words: one module, two
// builds). `tools/page_build.ts` bundles the LOCAL CLIENT; `tools/client_build.ts` builds the RELAY CLIENT and substitutes the import with an `onResolve` plugin (not esbuild's `alias`, which matches PACKAGE names and not relative paths) so that
// `./platform.js` resolves to `./platform.relay.js`. NOTHING in `panel.js` asks which one it is - and that
// is the whole point: two pages that ask are two pages that drift.
import { loomDevice } from "./device.js";
// THE RULES THIS HOME MUST ANSWER THE SAME WAY AS THE RELAY CLIENT (and cannot import from it: the build
// substitutes `./platform.js`, so that import would be this file asking for itself).
import { SESSION_PREFIX, sessionSegment, socketUrl } from "./platform.shared.js";

/**
 * ONE REQUEST. The raw transport, with no policy: `authedFetch` in `panel.js` owns the 401 rule, and it is
 * the one place a page's requests leave through.
 */
export function send(url, init) {
  return fetch(url, init);
}

/**
 * WHAT CAN GET A SESSION BACK WHEN THE SERVER SAYS IT IS OVER. On this build there is an answer: loombot's
 * door signs the device in again with the key in IndexedDB, and the page carries on without a reload - the
 * thing a person reported as "the page refreshed itself" when it was done by leaving instead
 * (`device.js` has the argument). The RELAY CLIENT has no such key, so there it answers not-ok and the call
 * sites say what happened.
 *
 * The in-flight promise is held HERE rather than in the page, because that is where the state belongs: two
 * callers that both meet a 401 must share one renewal, not start two.
 */
let renewing_ = null;
/**
 * IS A RENEWAL ALREADY IN FLIGHT? refreshPanel asks this before every read, so two 401s share one renewal
 * instead of queueing behind each other (`panel.js` `refreshPanel`). The state is here because the
 * promise is here; a page that kept it too would be a second copy that can disagree.
 */
export function renewing() {
  return renewing_ !== null;
}

export function renew() {
  if (renewing_ !== null) return renewing_;
  const running = loomDevice.signIn(location.pathname + location.search).then(
    (back) => {
      renewing_ = null;
      return back;
    },
    (e) => {
      renewing_ = null;
      return { ok: false, why: String((e && e.message) || e) };
    },
  );
  renewing_ = running;
  return running;
}

/**
 * WHERE A PAGE GOES WHEN NOTHING CAN GET THE SESSION BACK, or null when this home has nowhere to go.
 * The page adds `?next=` and stops its own timers: what to do on the way out is the page's business, and
 * only the address is the platform's.
 */
export function doorUrl() {
  return loomDevice.DOOR;
}

/**
 * NOTHING TO START HERE. The RELAY CLIENT's half used to connect a tunnel and hold a worker; a page loombot serves is
 * already at its server. `panel.js` calls this once, at the bottom of the file - one line, and the line that
 * tells the two builds apart.
 */
export function startRemote() {}

/**
 * NOTHING IS DELAYED HERE, AND NOTHING RUNS: the holes `whenCarried` waited for were the RELAY CLIENT's, and loombot
 * fills its own document as it serves it (`loombot/page_assets.ts` `servedPage`).
 *
 * **THE HOOK MUST NOT FIRE, and that is not a placeholder** - it is the behaviour that was there before this
 * file existed, and the reason is in `panel.js` `provLoad`: on a page with no embedded provider state it
 * calls `whenCarried(provRefresh)`, so a hook that RAN would ask `GET /apis/provider` on a machine that has
 * already answered - the exact defect of 2026-10-15 ("the control said add model on a machine that HAS a
 * model, and nothing ever asked"). Measured 2026-10-17: I first wrote `fn()` here, and six tests caught it
 * by naming the extra `/apis/provider` request. The function stays because the PAGE calls it; it does nothing
 * because this home has nothing to wait for.
 */
export function whenCarried() {}

/**
 * AND NOTHING HEARS AN ANSWER HERE, for the same reason: on this home nothing is ever ANNOUNCED - loombot fills
 * the document as it serves it - so a hearer would be listening to a channel this build does not have. The
 * name exists because `client/panel.js` is one file built twice and imports it.
 */
export function onSaid() {}

/**
 * IS THE LINK DEAD? THERE IS NO SECOND LINK ON THIS HOME, SO THE ANSWER IS NO (cards t20261028-042133-a642 /
 * t20261028-032448-c1de).
 *
 * The question exists because the RELAY CLIENT has a relay socket UNDER its conversation socket, and that
 * socket can be dead while the conversation socket says OPEN - which is the whole of both cards. On the
 * machine's own page the conversation socket IS the link: a browser socket that dies fires its close, and
 * `client/conversation.js` `onClose` already handles it (a frame still in `pending` is flushed by the next
 * open, one that had left hands the composer back with the words in it). So the honest answer is "there is
 * nothing under it to be dead", and a page that answered anything else here would re-send a message for a
 * failure the socket has already reported.
 */
export function linkIsDead() {
  return false;
}

/**
 * WHAT THE STATUS LINE OWES INSTEAD OF `connecting…`, GIVEN WHAT THIS PAGE HAS CONCLUDED - and here it has
 * concluded nothing, because there is no relay under this socket to conclude anything about.
 *
 * The question exists for the RELAY CLIENT only (`client/platform.relay.js` `linkSaid`, and the note at
 * `client/conversation.js`'s first status word says why `#status` had to stop claiming it was connecting over
 * a page that had already said why it was not). On the machine's own page the socket IS the link: it opens
 * within a millisecond of loopback, and a socket that will not open is the machine the page is already on -
 * there is no second surface to explain it from, so `""` sends `conversation.js` back to its own word.
 */
export function linkSaid() {
  return "";
}

/**
 * AND WHAT THE HOVER SAYS, WHICH ON THIS PAGE IS NOTHING TO SAY.
 *
 * The relay's home has four different failures that all read `connecting…`, so its `title` carries the counts
 * (`client/platform.relay.js` `linkDetail`). Here the socket IS the link - it opens within a millisecond of
 * loopback, and a socket that will not open is the machine the page is already about - so there is no second
 * surface to explain, and `""` is the honest answer.
 *
 * IT EXISTS ON BOTH HOMES BECAUSE THE CALLER IS SHARED: `conversation.js` asks `platform.linkDetail()` whichever
 * home it was built against, and a missing export is not an error a browser reports - it is `undefined`, and the
 * tooltip silently says nothing. That is exactly what happened when this function was added to the relay alone
 * (esbuild: "Import \"linkDetail\" will always be undefined"), which is why the local home spells it out.
 */
export function linkDetail() {
  return "";
}

/** The local page has no link, so there is nothing to explain and nothing is ready. */
export function linkReady() {
  return false;
}

/**
 * ASK THE LINK WHETHER IT IS A LINK - AND THE ANSWER HERE IS YES, AT ONCE.
 *
 * This home's socket is the link, so there is nothing to ask: a page that was told "no answer" would send a
 * second copy of a message the machine is about to take. The one caller (`conversation.js` `armSendTimeout`)
 * only asks after `linkIsDead` said the link was not obviously gone, and "the link is a link" is the answer
 * that leaves the message alone and gives it the rest of its wait.
 */
export function probeLink(then) {
  then(true);
}

/**
 * AND THERE IS NOTHING TO RE-DIAL HERE, for the reason `linkIsDead` gives: the socket is the link, and the
 * socket's own reconnect is `onClose`'s. The name exists because the page is one file built twice.
 */
export function relinkNow() {}

/**
 * NO ACCOUNT, AND THAT IS NOT A STUB: this is loombot's own page, served by the machine to itself, and the
 * account this line names belongs to the OTHER build (see `platform.relay.js`). The edge's document is the
 * one a stranger reads, and it is the one that has to say whose machine it is.
 */
export function account() {
  return null;
}
// AND NO `machineName` ANY MORE (owner's ruling, 2026-11-09, card t20261109-232902-a23b): the panel's account
// row no longer names the machine, so nothing asks for a hostname any more. The ONE thing this platform
// answered was `null` for this page - it IS the machine, and its row was written with the machine in it -
// and what it kept was the panel's request count at zero, which the panel now simply never raises.

/**
 * WHERE THIS PAGE'S ACCOUNT IS, AND WHY THE LOCAL CLIENT HAS NO ANSWER.
 *
 * The relay client's row asks the account service for the account's address (`client/panel.js`, the phone's account
 * row), so it needs that origin - and its document carries one (`LOOM_ACCOUNT_ORIGIN`, written by
 * `tools/client_build.ts`). THIS home cannot make that fetch even if it wanted to: this page is served by the machine
 * at the machine's own address, so a request to the account is CROSS-SITE, and the account's session cookie is
 * `SameSite=Lax` - the browser drops it and the answer is a 401 for a person who is signed in. `""` is that fact, and
 * the caller says nothing rather than asking.
 */
export function accountOrigin() {
  return "";
}

/**
 * THE CONVERSATION'S SOCKET, AND THIS HOME OPENS IT DIRECTLY.
 *
 * The page asks for ONE path (the panel's own base plus "/ws") and what differs between the two homes is
 * how it is REACHED: on the machine the page is same-origin with loombot, so this is the browser's own
 * WebSocket against the address the document came from. THE ADDRESS ITSELF IS NOT THIS FILE'S: `socketUrl`
 * (`client/platform.shared.js`) spells it, and the scheme follows the page there because a ws:// socket
 * opened from an https:// page is blocked as mixed content - a loombot behind TLS (a reverse proxy, tailscale
 * serve, a Cloudflare tunnel, which is how a phone reaches one) would load the page and then never connect,
 * reporting only "disconnected". The relay home passes that same function a MACHINE path instead; the
 * address is the one thing the two must not spell differently.
 *
 * THE EDGE'S ANSWER IS THE OTHER HALF OF THIS FACT (`platform.relay.js`): there the same path is asked
 * THROUGH the peer tunnel, because the relay is not the machine. That is the whole of the difference - the
 * page keeps one call and never asks which build it is in.
 */
export function openConversationSocket(path) {
  // THE PATH IS GIVEN (2026-10-18), NOT DERIVED HERE: `conversation.js` asks `contentBase() + "/ws"`
  // and this home's half is only the TRANSPORT - the browser's own WebSocket against the address the
  // document came from. The derivation used to exist here too, as a second copy of a rule panel.js cannot
  // be imported for (panel.js imports this file and the client has no cycle) - so it lived in two places,
  // and a rule in two places is a rule that can disagree with itself.
  return new WebSocket(socketUrl(path));
}

/**
 * ============ AND THE LINK COMING UP IS NOT AN EVENT ON THIS HOME (card t20261101-013054-4075) ============
 *
 * THE TWO NAMES EXIST SO THE PAGE IS ONE FILE BUILT TWICE, and neither of them is a stub standing in for work
 * that should happen here. On the machine's own page `openConversationSocket` above IS the link: the browser's
 * WebSocket is the connection, a link that comes up is that socket's own `open`, and a link that dies is its own
 * `close` - the two events `client/conversation.js` already handles. There is nothing under the socket for a
 * second connection to be swapped into, so nothing subscribes and nothing rebuilds: the page's own `onClose`
 * -> `replaceSocket` is the whole recovery, on the first close, which is why this home has never had the bug the
 * edge's page had.
 *
 * THE EDGE'S ANSWERS ARE THE OTHER HALF (`client/platform.relay.js` `onLinkUp` / `ridingLiveLink`): there the
 * conversation socket rides a relay connection that can be replaced while the socket goes on saying OPEN.
 */
export function onLinkUp(_fn) {}

/**
 * AND THE ONE ANSWER IS YES, because the socket IS the transport here. It is not consulted - `onLinkUp` above
 * never calls back - but it is the truth, and a name that lies when a future caller does ask is worse than a name
 * that is missing (the note in `client/AGENT.md` about a name only one build has).
 */
export function ridingLiveLink(_socket) {
  return true;
}

/**
 * WHERE A PICTURE IN THE TRANSCRIPT IS FETCHED FROM.
 *
 * ON THIS HOME THERE IS NOTHING TO DO: the page and the data are the same server, so the path the
 * renderer builds is one loombot already serves (the same reason `send` here is plain `fetch`). The edge
 * answers the other half (platform.relay.js), where that path names a machine the relay is not.
 */
export function assetUrl(path) {
  return Promise.resolve(path);
}

/**
 * WHERE THIS PAGE'S OWN APP IS, for a move that leaves a settings ADDRESS (the sheet's `close` there is a
 * navigation, because the address is a place: `client/panel.js` `settingsViewClose`).
 *
 * ON THIS HOME IT IS THE ROOT, and the argument is ignored because there is nothing to compose: loombot serves
 * `/` and the page was reached at `/settings`, so the way back is one character. THE EDGE'S ANSWER IS ITS
 * ONE DOCUMENT UNDER THE DEVICE (`platform.relay.js`), and it takes the mount this page was served under.
 */
export function appAddress(_mount) {
  return "/";
}

/**
 * WHERE A SESSION IS ADDRESSED ON THIS HOME: the machine own page. A row links here, and a browser sent
 * here gets the page loombot serves for that session - which is why this home needs no click handling at
 * all (the RELAY CLIENT answers /session/<id> and takes the click itself; platform.relay.js).
 */
export function sessionAddress(id) {
  // AN ID THAT IS NOT ONE HAS NO ADDRESS (card t20261024-034422-d92f). `encodeURIComponent(undefined)` is the
  // string "undefined", so this line used to answer `/a/undefined` for an id the page did not have - a page
  // that names no session. The answer is the empty string, checked by every caller before it becomes an
  // `href` or a `pushState`, and NOT a throw, because `switchTo` asks from inside a click handler. The RELAY
  // home refuses in the same shape and for the same reason, and with the same measured case: `/session/undefined`
  // (`client/platform.relay.js`). `panel.js` cannot tell which build it got, so the two must answer alike -
  // WHICH IS WHY THE GUARD IS NOT WRITTEN HERE ANY MORE: `sessionSegment` (`client/platform.shared.js`) is
  // the one spelling, and this function only decides what the address LOOKS like on this home.
  const segment = sessionSegment(id);
  if (segment === "") return "";
  return SESSION_PREFIX + segment;
}

/**
 * A REQUEST THE MACHINE ANSWERS, SENT BY THE PAGE (an upload, today).
 *
 * ON THIS HOME IT IS A PLAIN fetch: the page and the data are one server, and every path the page builds
 * is one loombot serves. The RELAY CLIENT answers the other half - there the request has to ride the tunnel
 * (platform.relay.js machineFetch), because a POST cannot be a navigation the browser is sent on.
 */
export function machineFetch(url, init) {
  return fetch(url, init);
}
