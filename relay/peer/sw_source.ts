// THE PAGE'S OWN SERVICE WORKER, AS BYTES: WHAT MAKES AN APP PAGE A DOCUMENT AT A REAL ADDRESS.
//
// THE FAULT THIS EXISTS FOR, MEASURED 2026-10-21 AND AGAIN TONIGHT (card t20261022-032133-ed06): through the
// relay an app page reached the panel's frame as `URL.createObjectURL(blob)` - `client/platform.relay.js`
// `assetUrl` fetched the machine's path down the tunnel and handed the frame those bytes. A `blob:` document's
// BASE URL IS OPAQUE, so nothing inside it resolves: `<link rel="stylesheet" href="/theme.css">` and
// `<script src="app.js">` are never requested AT ALL (no network entry; two `performance` entries with an
// empty name), the app's script never runs, and the page's 33 declarations that take a theme variable come
// out UNSET - which looks like a bare page rather than a broken one.
//
// WHY A SERVICE WORKER AND NOT A FORWARDING PATH ON THE EDGE, which is where this started: A DOCUMENT
// NAVIGATION CARRIES NO CREDENTIAL. The lease lives in `sessionStorage` (`platform.relay.js` `leaseHeld`) and
// reaches nothing but a WebSocket handshake this page opens itself; an `<iframe src>` is a browser navigation
// with no header to attach one to, and the design carries no cookie at all. So an edge admitting
// `/d/<id>/a/<session>/app/<name>/` could decide on the PATH ALONE - and the bytes it would then hand a
// stranger carry the page token loomd splices into them (`loomd/routes.ts` `appPageSnippet`), which is what
// admits the app's own socket. A worker inside the page is the one place a credential can be attached to
// EVERY request a frame makes, INCLUDING the root-absolute `/theme.css` that no path prefix can cover, and
// the page already holds the credentialed transport. What is measurable about the alternative is in the
// card's own report: the edge serves `/theme.css` from its asset layer because a relay-origin app page asks
// for it there, and the edge's 426/403 are JSON, which is what a frame shows when nothing carries it.
//
// WHAT IT CARRIES, AND NOTHING ELSE: a GET whose path is `/d/<device>/a/<session>/app/<name>/...`. THE DEVICE
// IS IN THE ADDRESS because the app derives its own socket from `location` (`loom/library/task-board/page/
// app.js`: `location.protocol + location.host + location.pathname + "/ws"`), so the address the frame loads
// from has to be one the EDGE can route - and `/d/<id>/...` is the only shape it routes by
// (`apps/loom-relay/routing.ts`). Everything else - the relay's own document, `/theme.css`, `/s/<session>`,
// any other path - is left to the network by RETURNING instead of answering.
//
// THE PAGE IS ASKED, NOT IMPERSONATED. This worker holds no key and opens no socket: it asks the top-level
// page it controls for the bytes, down the tunnel that page already has (`relay/peer_http.ts`, admitted by
// the lease at the edge and by the machine's door mark at the far end). That is why a request with no lease
// is REFUSED IN JSON rather than answered with a stand-in blob.
//
// WHICH PAGE, AND WHY IT IS ONE AND NOT ALL OF THEM (2026-10-22, same card, from Xiaohu's review). The first
// version asked EVERY top-level page at once and took the first answer, which is N tunnel round trips per
// asset with N tabs open - N-1 of them wasted, and every one of them a full download of the file on a phone's
// link. A frame is owned: it was navigated by ONE page, and every request inside it is made by a CLIENT that
// belongs to that page's frame tree. So the worker reads `event.clientId`, and when the request comes from a
// nested frame it looks up the page that carried that frame's DOCUMENT (`event.resultingClientId`, recorded
// at the one moment the two ids are visible together). The owner is asked ALONE; the fan-out happens only
// when there is no owner or the owner could not answer, which is also what the fan-out was for.
//
// AND THE MACHINE'S ANSWER IS FILTERED, NOT COPIED (same review). `content-type` is the point of carrying
// anything at all, and `cache-control`/`etag` are the machine's own freshness policy, which this worker has
// no business improving on. The rest is dropped BY CONSTRUCTION rather than by luck: a `set-cookie` from the
// machine would be set on the RELAY's origin and would be a credential of the relay's, not of the machine
// (loomd sends one today on its pairing route - a POST - and none on an app page: measured, `auth.ts:954` is
// the only `set-cookie` in loomd), `content-encoding` cannot be right here because the door asks the machine
// for `identity` and already handed this end plain bytes, `content-length` describes a body that is rebuilt
// in this scope, and a `content-security-policy` written for the machine's origin would refuse the relay's
// own socket in the frame. `location` IS kept, REWRITTEN onto this origin: the machine answers a bare app
// path with a 301 to `path + "/"` (`loomd/routes.ts`), and `/a/...` is not a path this edge routes at all -
// so the frame would be sent to the edge's 404 by an answer that is correct on the machine.

/** WHERE THE EDGE SERVES THIS FILE FROM: the asset layer, at the origin root, so its scope is `/`. */
export const SERVICE_WORKER_PATH = "/sw.js";

/**
 * THE WORDS A PERSON READS COME FROM THE MACHINE'S OWN DECISION LAYER (card t20261028-040757-2093), IMPORTED
 * RATHER THAN COPIED: `loomd/notify.ts` `SENTENCES` is the one place the three sentences are written, and
 * interpolating them into the worker below is what makes "the three sentences are unchanged" a fact about a single
 * constant instead of a promise two files keep to each other. The alternative - a table here, pinned by a test -
 * catches the drift AFTER it happens; an import cannot drift at all.
 *
 * It is a safe import for a file whose product is a standalone worker: this module runs at BUILD time, in Deno, and
 * what `loomd/notify.ts` costs is two constants and a type (it has no clock, no socket and no config - see its own
 * header). The bytes that reach a browser are the `JSON.stringify` of two string maps.
 */
import { NOTIFY_TITLE, SENTENCES } from "../../loomd/notify.ts";

/**
 * THE ADDRESS THIS WORKER ANSWERS FOR, and the two captures are the DEVICE (which this worker must keep, to
 * put a machine path back on this origin) and the MACHINE'S OWN PATH, which is what the page then asks the
 * tunnel for. `/d/<device>` is the relay's routing prefix and everything after it is loomd's spelling. One
 * regex, here, so the address the client builds (`client/platform.relay.js` `appFrameAddress`) and the shape
 * the worker accepts cannot drift apart: `tests/relay_app_frame_test.ts` holds both, and
 * `tests/relay_sw_source_test.ts` RUNS the worker below against this pattern.
 */
export const CARRIED_FRAME = /^\/d\/([^/]+)(\/a\/[^/]+\/app\/[^/]+\/.*)$/;

/** How long the worker waits for a page to answer before it says so. A person is looking at the frame. */
export const PATIENCE_MS = 20_000;

/**
 * THE FILE ITSELF, and it is text rather than a bundle on purpose: it imports nothing, it speaks no
 * protocol, and every byte of it is about which requests it does NOT touch. `apps/loom-relay/build.ts`
 * writes it to `assets/sw.js` - the same way `theme.css` and `404.html` are written - so a deploy and the
 * local dev stack serve one set of bytes.
 *
 * IT IS RUN, NOT MERELY READ, BY A TEST: `tests/relay_sw_source_test.ts` evaluates this string against a
 * fake `self`, a fake `clients` and fake pages, and asserts on the bytes and headers the frame would be
 * handed - including that a `set-cookie` from the machine never reaches it, and that ONE request makes ONE
 * ask when the page that owns the frame is known. A worker this size that only a browser can exercise is a
 * worker whose fetch handler is tested by looking at it.
 */
export const SERVICE_WORKER_SOURCE =
  `// THE PAGE'S OWN SERVICE WORKER. Written by loom (relay/peer/sw_source.ts), shipped by the edge's build
// (apps/loom-relay/build.ts) and served at /sw.js. Do not edit this copy: edit the source.
//
// IT ANSWERS ONE SHAPE - /d/<device>/a/<session>/app/<name>/... - and it answers it by ASKING THE PAGE THAT
// OWNS THE FRAME for the bytes, down the tunnel that page already holds. Nothing is cached, nothing is
// decided, and no credential is stored here: a worker with no page, or a page with no lease, gets a JSON
// refusal, which is what the frame then shows.
const CARRIED = /^\\/d\\/([^/]+)(\\/a\\/[^/]+\\/app\\/[^/]+\\/.*)$/;
const PATIENCE_MS = 20000;
// WHAT A MACHINE'S ANSWER MAY KEEP. See the long note in the source (relay/peer/sw_source.ts) for why each
// of these is here and why nothing else is: a set-cookie would be the RELAY's credential, content-encoding
// cannot be true after the door asked for identity, content-length describes a body rebuilt here, and a
// content-security-policy written for the machine's origin would refuse the app's own socket.
const KEPT = ["content-type", "cache-control", "etag"];
// THE MOST FRAMES THIS WORKER REMEMBERS THE CARRIER OF, so a long-lived tab cannot grow this without end.
const MAX_REMEMBERED = 64;
let asked = 0;
// TWO KINDS OF MEMORY, and the second is what makes an APP's own files cost one ask each: the FRAME a
// client id belongs to (from a navigation's resultingClientId), and the PAGE that last carried an app, by
// the app's own path prefix. The second is a HINT about who to ASK, never about what to answer: a page
// that cannot carry is still fallen back from, so a wrong hint costs one ask and can never serve a byte the
// machine did not just give.
const carrierOf = new Map();
const appCarrier = new Map();
// AN APP'S PREFIX: the part of its path that does not change from file to file, /a/<session>/app/<name>/.
const PREFIX = /^(\\/a\\/[^/]+\\/app\\/[^/]+\\/)/;

self.addEventListener("install", function () {
  // A worker that waits for every tab to close is a worker that cannot answer the frame in front of you.
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  // AND THE PAGE THAT REGISTERED IT IS CONTROLLED WITHOUT A RELOAD, which is what lets the frame it draws
  // be a real address on the first load rather than on the second.
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  const request = event.request;
  // A GET, AND A POST TO AN APP'S OWN PATH. An app is FETCH-FIRST (card t20261024-022904-fb60): its assets
  // are GETs and its DATA is one POST to /a/<session>/app/<name>/__event, and both are carried here because
  // both are the same mechanism - if the data took a second one, the second one would be the socket this
  // design deleted. Nothing else is: a WebSocket is never offered to a fetch handler at all, and a POST
  // anywhere else on this origin belongs to the relay.
  const method = request.method;
  if (method !== "GET" && method !== "POST") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const found = CARRIED.exec(url.pathname);
  // NOT THIS WORKER'S: the relay's own document, /theme.css, /s/<session>, every other path on this origin.
  // Returning rather than answering is what leaves them to the network, which is where they are answered.
  if (found === null) return;
  if (method === "POST" && !found[2].endsWith("__event")) return;
  event.respondWith(carried(found[1], found[2] + url.search, event, method, request));
});

/** One machine path, over the tunnel of the page that owns the frame it was asked for by. */
async function carried(device, path, event, method, request) {
  const found = PREFIX.exec(path);
  const app = device + (found === null ? "" : found[1]);
  // THE BODY IS READ HERE, BEFORE THE ASK, and travels as bytes the page then hands to its own fetch. A
  // request body can only be read once, so this is the one place it can be taken.
  const body = method === "POST" ? await request.arrayBuffer() : null;
  // AND ITS CONTENT TYPE, because the page rebuilds the request: a body crossing the tunnel with no type
  // is bytes the machine has to guess at, and this worker copies the machine's answer headers for the same
  // reason (the request is a request, not an approximation of one).
  const type = method === "POST" ? request.headers.get("content-type") : null;
  const answer = await askSomePage(path, app, event, method, body, type);
  if (answer.page === null && answer.answer === null) {
    return refused(503, "no page on this origin is open to carry the machine's bytes");
  }
  if (answer.answer === null) {
    return refused(504, "the page carrying this frame answered nothing");
  }
  // THE MACHINE'S OWN REFUSAL IS CARRIED AS IT IS: a 404, a 401 and a 500 are answers, and a frame that
  // shows them is telling the truth. Only "there was no answer at all" becomes this worker's own words.
  if (answer.answer.loom !== "carried") {
    return refused(answer.answer.status || 503, answer.answer.reason || "the tunnel refused it");
  }
  // THE FRAME'S CARRIER IS NOW KNOWN, which is what makes its NEXT request a single ask (remember).
  remember(event, answer.page, app);
  return carriedResponse(device, answer.answer);
}

/**
 * ASK ONE PAGE WHEN ONE PAGE OWNS THE FRAME, and fall back to asking them all when none does. This is the
 * whole of the fan-out decision: with N tabs open, N asks per asset was N-1 wasted tunnel round trips and
 * N-1 wasted downloads of a file nobody would ever use.
 */
async function askSomePage(path, app, event, method, body, type) {
  const owner = await ownerOf(event, app);
  const id = ++asked;
  if (owner !== null) {
    const mine = await ask(owner, id, path, method, body, type);
    if (mine.answer !== null && mine.answer.loom === "carried") return mine;
    // THE OWNER COULD NOT ANSWER IT - a tab whose lease is gone, a page reloading under us - so the others
    // are asked after all, in parallel, and the first page that CARRIES the bytes wins. A refusal is only
    // the answer when nobody could carry them, and then the owner's own words are the truthful ones.
    const others = (await topLevel()).filter((page) => page.id !== owner.id);
    const their = await first(others.map((page) => ask(page, id, path, method, body, type)));
    if (their.answer !== null && their.answer.loom === "carried") return their;
    if (mine.answer !== null) return mine;
    return their;
  }
  // NO OWNER IS KNOWN (a frame restored on load, a navigation nothing initiated): every page is asked, as
  // this worker always did. One frame pays for it once - the answer teaches the next request its owner.
  return await first((await topLevel()).map((page) => ask(page, id, path, method, body, type)));
}

/** The pages on this origin that could carry anything: top-level, and controlled by this worker. */
async function topLevel() {
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: false });
  return pages.filter((page) => page.frameType === "top-level");
}

/**
 * THE PAGE THAT OWNS THE REQUEST, or null when the worker cannot say.
 *
 * 'event.clientId' is the client that made the request, and there are exactly two shapes it arrives in:
 * the frame's DOCUMENT is navigated by the page that set the 'src', so the client IS that page; and
 * everything the frame then asks for (app.js, a picture) is made by the FRAME's own client, whose carrier
 * was recorded when its document came through ('remember'). The second is the one that costs money and the
 * second is the one this lookup exists for.
 */
async function ownerOf(event, app) {
  const id = event.clientId;
  if (!id) {
    // NOTHING NAMES THE REQUESTER (an engine that withholds clientId for a subresource): the app's own
    // hint is still worth one ask, and it is checked like any other candidate.
    return await livePage(appCarrier.get(app));
  }
  // (1) THE FRAME'S OWN REQUESTS FIRST, by the id the frame's document recorded, and WITHOUT asking
  // 'clients.get' about the frame: an id this worker labelled is enough, and a nested client that an engine
  // declines to list must not be able to turn a single ask back into a fan-out.
  const carrier = carrierOf.get(id);
  if (carrier !== undefined) {
    const page = await livePage(carrier);
    if (page !== null) return page;
    // A CARRIER THAT HAS GONE TAKES ITS MEMORY WITH IT, so the next request falls back to the fan-out rather
    // than to a page that is not there.
    carrierOf.delete(id);
  }
  // AND THE APP'S HINT, which is how a frame's OWN FILES stop being asked of every tab: the page that
  // carried this app's document is the page that owns the frame it drew.
  const hinted = await livePage(appCarrier.get(app));
  if (hinted !== null) return hinted;
  // (2) THE REQUEST WAS MADE BY A PAGE ITSELF: the frame's document is navigated by the page that set the
  // 'src', so the request's own client IS the owner.
  const page = await pageFor(id);
  if (page !== null && page.frameType === "top-level") return page;
  return null;
}

/** 'clients.get' for an id that may be empty, stale or another origin's - a null answer, never a throw. */
async function pageFor(id) {
  if (!id) return null;
  try {
    const client = await self.clients.get(id);
    return client || null;
  } catch (err) {
    return null;
  }
}

/**
 * REMEMBER WHICH PAGE CARRIED A FRAME, at the one moment both ids are visible: a navigation's request
 * carries the id of the client it is ABOUT TO CREATE in \'resultingClientId\', and that id is what the
 * frame's own subresource requests will name in their \'clientId\'.
 */
function remember(event, page, app) {
  if (!page) return;
  remember1(carrierOf, event.resultingClientId, page.id);
  if (app !== "") remember1(appCarrier, app, page.id);
}

/** One entry, and the OLDEST evicted: a Map iterates in insertion order, and losing an entry costs one fan-out. */
function remember1(where, key, pageId) {
  if (!key) return;
  if (where.size >= MAX_REMEMBERED && !where.has(key)) {
    const oldest = where.keys().next().value;
    if (oldest !== undefined) where.delete(oldest);
  }
  where.set(key, pageId);
}

/** A remembered page id, as a page - or null when that page is gone. */
async function livePage(id) {
  const page = await pageFor(id);
  return page !== null && page.frameType === "top-level" ? page : null;
}

/**
 * Ask ONE page, over a channel of its own, and answer whatever it says - or nothing.
 *
 * THE METHOD AND THE BODY TRAVEL WITH THE PATH, because the app's data is a POST: the worker took the body
 * off the frame's own request (a body can only be read once) and hands the bytes to the page, which passes
 * them to the fetch it makes down the tunnel. A GET carries neither, and the page then sends none.
 */
function ask(page, id, path, method, body, type) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (answer) => {
      if (done) return;
      done = true;
      resolve({ page: page, answer: answer });
    };
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => finish(event.data);
    setTimeout(() => finish(null), PATIENCE_MS);
    const carried = { loom: "carry", id: id, path: path, method: method || "GET" };
    if (type) carried.type = type;
    if (body) {
      carried.body = body;
      page.postMessage(carried, [channel.port2, body]);
    } else {
      page.postMessage(carried, [channel.port2]);
    }
  });
}

/**
 * THE FIRST ANSWER THAT CARRIES THE BYTES, and a wait that ends: two pages may hold a lease and one of them
 * may be reloading. A page that answered with a REFUSAL is kept only so its words can be used when nobody
 * carries anything - it must never win over a page that could.
 */
function first(questions) {
  return new Promise((resolve) => {
    if (questions.length === 0) {
      resolve({ page: null, answer: null });
      return;
    }
    let done = false;
    let left = questions.length;
    let refusal = null;
    const settle = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    for (const question of questions) {
      question.then((got) => {
        if (done) return;
        if (got.answer !== null && got.answer.loom === "carried") {
          settle(got);
          return;
        }
        if (got.answer !== null && refusal === null) refusal = got;
        if (--left === 0) settle(refusal === null ? { page: null, answer: null } : refusal);
      });
    }
  });
}

/**
 * THE MACHINE'S ANSWER AS THE FRAME GETS IT: the allow-list, a redirect put back on this origin, and a body
 * built here rather than trusted. A status that cannot carry one is built with none - the fetch spec refuses
 * a body on a 304 - so an answer this worker does not understand cannot become an exception in the frame.
 */
function carriedResponse(device, answer) {
  const came = new Map();
  for (const pair of answer.headers || []) came.set(String(pair[0]).toLowerCase(), String(pair[1]));
  const headers = new Headers();
  for (const name of KEPT) {
    const value = came.get(name);
    if (value !== undefined) headers.set(name, value);
  }
  const location = came.get("location");
  if (location !== undefined) headers.set("location", onThisOrigin(device, location));
  const status = Number(answer.status) || 502;
  const body = status === 304 || status === 204 || status === 205 ? null : answer.body;
  return new Response(body, { status: status, headers: headers });
}

/**
 * A REDIRECT'S PATH, PUT BACK ON THIS ORIGIN. \'loomd/routes.ts\' answers a bare app path with a 301 to
 * \'path + "/"\' - the machine's own spelling, which this edge does not route at all (\'routeOf\' reads
 * \'/d/<id>\' and nothing else), so a frame given that Location would land on the edge's 404. A relative
 * Location is left alone: it resolves against the frame's own address, which already carries the prefix.
 */
function onThisOrigin(device, location) {
  return location.charAt(0) === "/" ? "/d/" + device + location : location;
}

/** WHAT A FRAME SHOWS WHEN NOTHING COULD CARRY IT: JSON, in a sentence - never a stand-in document. */
function refused(status, reason) {
  return new Response(JSON.stringify({ ok: false, reason: reason }), {
    status: status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

// ── THE PUSH, AND THE PRESS ON IT ────────────────────────────────────────────────────────────────────────
//
// THE HOSTED PUSH CARRIES NOTHING (cards t20261026-050930-1717 and t20261028-040757-2093), so the identity in the
// banner is FETCHED rather than delivered. The machine sends the relay one frame naming a SESSION and a STATE; the
// relay stamps the DEVICE from the socket it arrived on, signs an EMPTY push with the service key, and this worker
// - which never sees that frame - asks the relay what the wake-up was about. The relay answers
// \`{device, session, state}\` for the account this browser's own subscription belongs to, and the subscription IS
// the credential: \`x-loom-push-endpoint\` is the endpoint read off \`registration.pushManager\`, the one secret a
// service worker holds and the push service's own name for this browser. The account service, which owns the rows,
// is the party that verifies it.
//
// TWO IDS AND A WORD CROSS THAT ASK, AND NO WORDS OF ANYBODY'S. No transcript, no title, no session name, no
// message text. The SENTENCES below are \`loomd/notify.ts\`'s own table, IMPORTED into this file's source so that
// there is one copy of them and no way for a redeploy to keep an old one; the device is the name the ACCOUNT
// already holds for that machine; and the session is shown by its ID, because an id is not somebody's words.
//
// WITHOUT THESE TWO HANDLERS THERE IS NO NOTIFICATION AT ALL: a notification the browser invents opens the site's
// root in a NEW TAB, which has no lease - that is the 'no-credential' page Xiaohu hit on 2026-10-27.
//
// THE QUIET RULE, in its conservative form: a page of this origin that is VISIBLE is the person looking at the
// app, and the app already shows the turn's end - so the worker stays silent. Everything else (no page, a hidden
// tab, a home-screen app in the background) gets one notification.
//
// ONE NOTIFICATION PER SESSION, REPLACED BY THE NEXT (Xiaohu, 2026-10-28). The tag IS the session, so a second
// turn in one session REPLACES the banner instead of stacking under it, and two sessions are two banners. Nothing
// counts and nothing is remembered: \`tag\` plus \`renotify\` is the whole mechanism - the alternative, one banner
// for everything with '3 turns finished' in it, would need somebody to hold that count AND would hide WHICH
// session, which is the thing this notification is for. A browser without \`tag\` support stacks them instead,
// which is a degradation of the layout rather than a failure to tell anybody.
const SENTENCES = ${JSON.stringify(SENTENCES)};
const TITLE = ${JSON.stringify(NOTIFY_TITLE)};
// THE ONE ADDRESS THIS WORKER ASKS, on its own origin, and the header it proves the subscription with. The
// endpoint is a header rather than a query parameter on purpose: a URL ends up in logs, and this one is a
// capability - whoever holds it can be pushed to.
const WAKE_PATH = "/push/wake";
// THE TAG THAT MEANS "a notification with no identity", which is what an older relay's push or a failed fetch
// produces - and what this worker showed for every push before it could ask.
const TAG = "loom";

/** The sentence for one state, or the empty string for a state this worker does not know. */
function sentenceOf(state) {
  if (state === "finished") return SENTENCES.finished;
  if (state === "parked") return SENTENCES.parked;
  if (state === "asked") return SENTENCES.asked;
  return "";
}

/** One session's banners are one tag, and the tag is the only place this worker remembers a session. */
function tagOf(session) {
  return session === "" ? TAG : TAG + ":" + session;
}

/** THIS BROWSER'S OWN PUSH ENDPOINT, which is the whole of the credential the wake-up ask carries. */
function endpointOf() {
  const manager = self.registration && self.registration.pushManager;
  if (!manager || !manager.getSubscription) return Promise.resolve("");
  return manager.getSubscription().then(function (held) {
    return held && held.endpoint ? String(held.endpoint) : "";
  }).catch(function () {
    return "";
  });
}

/**
 * WHAT THIS PUSH WAS ABOUT, or null - and NULL IS NOT AN ERROR. A relay that is down, a deployment that predates
 * this route, a browser that will not hand over its subscription and an older machine's identity-free frame all
 * arrive here, and the answer to every one of them is the fixed sentence this worker showed before it could ask.
 * That is the backward-compatible half of this file: a failed fetch is the OLD BEHAVIOUR, not a failure.
 */
function woke() {
  return endpointOf().then(function (endpoint) {
    if (endpoint === "") return null;
    // \`self.fetch\` rather than the bare name: in a worker \`self\` IS the global, so this is the same function - and
    // it is the one seam a test's fake scope can stand in for.
    const ask = self.fetch || fetch;
    return ask(WAKE_PATH, {
      cache: "no-store",
      headers: { "x-loom-push-endpoint": endpoint },
    }).then(function (answer) {
      return answer && answer.ok ? answer.json() : null;
    }).then(function (body) {
      if (!body || typeof body.session !== "string" || body.session === "") return null;
      return {
        device: typeof body.device === "string" ? body.device : "",
        state: typeof body.state === "string" ? body.state : "",
        session: body.session,
      };
    }).catch(function () {
      return null;
    });
  }).catch(function () {
    return null;
  });
}

/**
 * WHICH SESSION EACH CLIENT LAST SAID IT IS SHOWING, and the whole of what this worker remembers.
 *
 * THE PAGE POSTS IT (card t20261028-041748-2963) on the three moments its answer can change - load,
 * \`visibilitychange\` and a session switch - and never on a timer: the heartbeat this replaces ran every ten seconds
 * in the page AND held a TTL in loomd, and both are deleted. It is MEMORY rather than storage on purpose: a worker
 * that has been asleep holds no reports, and no report means SHOW. That asymmetry is the whole decision - a
 * notification nobody needed is a nuisance, and a notification that never came because a worker guessed is the
 * failure Xiaohu refused.
 */
const showing = new Map();

self.addEventListener("message", function (event) {
  const data = event && event.data;
  if (!data || data.loom !== "showing") return;
  // THE CLIENT THAT SAID IT, not the tab it thinks it is: \`event.source\` is the sender, and its id is the same id
  // \`clients.matchAll\` answers with - which is what makes "a VISIBLE client showing THIS session" checkable at all.
  const id = event.source && typeof event.source.id === "string" ? event.source.id : "";
  if (id === "") return;
  const session = typeof data.session === "string" ? data.session : "";
  // AN EMPTY SESSION IS A PAGE SHOWING NOTHING (the picker, or a tab that has just gone to the background), and
  // forgetting the entry is what makes it stop suppressing anything.
  if (session === "") showing.delete(id);
  else showing.set(id, session);
});

/**
 * IS A VISIBLE PAGE SHOWING THIS VERY SESSION? The one question this worker answers yes to, and every uncertainty is
 * a no: a client with no report, a client that is hidden, a client whose report is about another session, and a
 * \`matchAll\` that answers nothing at all are all "show it".
 */
function showingThis(pages, session) {
  for (const page of pages) {
    if (page.visibilityState !== "visible") continue;
    if (showing.get(page.id) === session) return true;
  }
  return false;
}

self.addEventListener("push", function (event) {
  event.waitUntil((async function () {
    // THE FLIP OF THE ORDER THIS HANDLER USED TO HAVE: the identity is fetched FIRST, because the one suppression
    // this worker performs is a COMPARISON, and a comparison needs both sides.
    const ask = await woke();
    if (ask !== null) {
      const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      if (showingThis(pages, ask.session)) return; // the person is looking at THIS session
    }
    if (ask === null) {
      await self.registration.showNotification(TITLE, {
        body: SENTENCES.finished,
        tag: TAG,
        renotify: true,
        data: { at: Date.now() },
      });
      return;
    }
    const sentence = sentenceOf(ask.state) || SENTENCES.finished;
    await self.registration.showNotification(TITLE, {
      // \`<device> · <session> — <sentence>\`, which is the line the card asks for. A device the account could not
      // name is left out rather than spelled as an empty word: the session and the sentence still tell the truth.
      body: ask.device === ""
        ? ask.session + " — " + sentence
        : ask.device + " · " + ask.session + " — " + sentence,
      tag: tagOf(ask.session),
      renotify: true,
      data: { at: Date.now(), session: ask.session },
    });
  })());
});

// THE PRESS GOES TO THE PAGE THAT IS ALREADY OPEN, because that page is the one holding the lease - and it goes
// as a MESSAGE, not an address. Opening a fresh tab is the case with NO credential at all (measured 2026-10-27: a
// notification's new tab has no lease and answers 'no-credential'). Only when there is no page at all does this
// open one, and then it is the ROOT, which is the only address that gets itself a credential.
self.addEventListener("notificationclick", function (event) {
  const notification = event.notification;
  const data = (notification && notification.data) || {};
  const session = typeof data.session === "string" ? data.session : "";
  if (notification) notification.close();
  event.waitUntil((async function () {
    // A LIST YOU HAVE ACTED ON DOES NOT STAY BEHIND (Xiaohu, 2026-10-28): the press closes THAT SESSION's set -
    // this banner and any of its siblings - so what is left in the notification centre is what nobody has read.
    if (session !== "") {
      // A BROWSER THAT DOES NOT KNOW \`getNotifications\` MUST NOT COST THE TAP ITSELF: this runs BEFORE the page is
      // focused and told which session to open, so an exception here would be a press that does nothing at all -
      // the one outcome the card forbids. (Older Web Push implementations omit it; iOS has it from 16.4.)
      try {
        const held = await self.registration.getNotifications({ tag: tagOf(session) });
        for (const one of held) one.close();
      } catch {
        // The stale banner stays in the notification centre. The session still opens.
      }
    }
    const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (pages.length > 0) {
      const page = pages[0];
      try {
        await page.focus();
      } catch {
        // A PAGE THAT WILL NOT COME FORWARD IS STILL A PAGE TO TELL: the message below is what opens the session,
        // and a browser that refuses the focus has still been asked.
      }
      if (session !== "") page.postMessage({ loom: "open-session", session: session });
      return;
    }
    await self.clients.openWindow("/");
  })());
});
`;
