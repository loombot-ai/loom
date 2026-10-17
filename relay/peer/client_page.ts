// THE CLIENT'S PAGE, AND IT IS BUILT RATHER THAN WRITTEN BY HAND.
//
// WHY IT MOVED HERE. The page was an inline script inside `relay/worker/assets/client/index.html`, holding
// its own copy of the socket's path and calling loomd's routes with `fetch` itself - while
// `relay/peer/client.ts`, the transport that owns that socket and its grammar, sat beside it unused. The
// swap that closes that gap is this file: THE SAME DOM HALF, RUNNING ON THE TRANSPORT. It is bundled
// (`relay/peer/build.ts`) and inlined into the document `relay/peer/client_shell.ts` makes, so the bytes the
// relay serves are the bytes these lines make and cannot drift from them.
//
// WHAT IS UNCHANGED, and deliberately so (Phase 1b's first cut, and every claim it was verified against):
//
//   - ONE SNAPSHOT ON LOAD AND ONE ON EVERY RECONNECT, and nothing in between. No poll, no interval, no
//     cursor and no sequence number: every render is drawn from the snapshot, and an EVENT SAYS ONLY LOOK.
//   - THE ENTITLEMENT IS THE CREDENTIAL, never a field in an answer. `GET /sessions` answers sessions, and
//     "is this client still entitled" is read out of the lease this browser holds (expiry, locally) and met
//     by the relay's refusal at the next handshake (which a page cannot read). That is 1.6's constraint, and
//     it is why a lease the account revoked while the page was closed is learned from the next snapshot.
//   - NO COPY OF ANY NAME THE RELAY OWNS. The socket's path is imported (`worker/routing.ts`
//     `CLIENT_SOCKET_PATH`), the lease's two strings are imported (`lease.ts`), and the wire's subprotocol
//     and the lease's place on the handshake are `admission.ts`'s, reached through `LoomClient` rather than
//     spelled here. The old page could import nothing, so it copied them and a test guarded the copies; both
//     are gone, because there is now ONE thing rather than two that could disagree.
//
// WHAT THIS FILE IS THE ONLY PLACE FOR: the browser's own ideas. `document`, `location`, `sessionStorage`
// and `fetch` are read as FREE VARIABLES, which is what lets a rig shadow every one of them as a `new
// Function` parameter and run THESE BYTES with a fake document, a scripted account and a real far end
// (`tests/relay_client_page_test.ts`, the client's own rig shape). `fetch` is the ONE call this page makes
// outside its own tunnel - the ticket exchange at the account - and it is a free name for the same reason
// the other three are: `relay/peer/credential.ts` takes the browser in as an argument, and this is where it
// comes from. `WebSocket` is deliberately NOT among them:
// this page never spells one. `LoomClient` dials with `webSocketTransport()`, and whether that free name is a
// browser's socket or a rig's fake is decided by whoever runs these bytes.
import { LoomClient } from "./client.ts";
import type { PeerStatus } from "../peer.ts";
import { toResponse, type TunnelRequest, type TunnelResponse } from "../peer_http.ts";
import { type TunnelWebSocket, tunnelWebSocket } from "../peer_ws.ts";
import { CLIENT_PREFIX, LEASE_VERSION } from "../lease.ts";
import { CLIENT_SOCKET_PATH } from "../worker/routing.ts";
import type { LoomDocument, LoomElement, LoomLocation, LoomStorage } from "./dom.ts";
// WHAT BOTH SURFACES DRAW, AND THE TOKENS THEY DRAW IT WITH, from the one directory neither surface owns
// (`ui/mod.ts`). This page is the FIRST caller: it used to hold these three renders and the shell used to
// hold the palette, which is two places a session row and a colour could come to disagree.
import { drawSessions, modelLine, type ModelState, type Session } from "../../ui/mod.ts";
// AND THE WAY IN: the account's one-time ticket becomes this tab's lease, and the code that does it is the
// CLIENT'S OWN (`relay/peer/credential.ts`) - so the path it posts to, the body it sends and the refusals it
// understands cannot come to disagree with the one service that answers them.
import { claimTicket, ticketFromSearch } from "./credential.ts";

declare const document: LoomDocument;
declare const location: LoomLocation;
declare const sessionStorage: LoomStorage;
/**
 * THE ACCOUNT CALL, AND ITS SHAPE IS THE ONE CROSS-ORIGIN REQUEST THIS PAGE MAKES: `claimTicket` posts a
 * JSON body to the account and reads a JSON answer. `typeof globalThis.fetch` rather than `typeof fetch`
 * because the bare name is THIS declaration, and the type comes from the runtime the page is handed.
 */
declare const fetch: typeof globalThis.fetch;

/** How often the link is driven. A second is the granularity of both the heartbeat and the retry. */
export const TICK_MS = 1000;

/** The two reads and the one write are loomd's own paths, root-absolute: loomd answers rooted at itself. */
const SESSIONS = "/sessions";
const PROVIDER = "/provider";

/** Where the lease is kept. `sessionStorage` because a lease belongs to the tab that holds it (Phase 1b). */
const LEASE_KEY = "loom.client.lease";

/**
 * THE NUDGE CHANNEL'S ADDRESS, AND IT IS THE SAME PATH THE SESSION DIALS - one path at two layers
 * (`routing.ts` `CLIENT_SOCKET_PATH` at the relay's edge, `loomd/routes.ts` `CLIENT_WS` inside the tunnel,
 * and a test pins the two constants to each other): the page dials it at the relay's own name for the sealed
 * peer session, and asks LOOMD for it inside that session for the two events.
 *
 * THE SCHEME IS SPELLED HERE AND ONLY HERE, because this one is `peer_ws.ts`'s socket - a browser WebSocket
 * reimplemented on a tunnel stream - and that class takes the scheme it will actually speak. The session's
 * own dial is the other way round: it hands the browser's constructor the page's `https://` origin and lets
 * it convert, which is the address this page is AT rather than a second name for it.
 */
function eventsUrl(): string {
  return location.origin.replace(/^http/, "ws") + CLIENT_SOCKET_PATH;
}

/** THE SNAPSHOT, AND IT IS THE ONLY THING ANYTHING IS DRAWN FROM. */
interface State {
  // WHAT A SESSION IS, AND WHAT A MODEL IS, are `ui/render.ts`'s two shapes: the ones loomd's own page
  // draws, declared ONCE so the two surfaces cannot come to disagree about them.
  sessions: readonly Session[];
  provider: ModelState | null;
}

let state: State = { sessions: [], provider: null };
/** The one session this page holds, or null while it holds none (no lease, or a lease it cannot present). */
let client: LoomClient | null = null;
/** The nudge channel: loomd's own socket, reached through the session above. */
let events: TunnelWebSocket | null = null;
/** The round in flight, and whether a look arrived while it was in flight. */
let inflight: Promise<void> | null = null;
let missed = false;
/** The one action, while it is in flight. */
let working = false;
/** The session's last known readiness, which is what turns into a sentence on the screen. */
let up = false;

const at = (id: string): LoomElement | null => document.getElementById(id);

function say(id: string, sentence: string): void {
  const node = at(id);
  if (node) node.textContent = sentence;
}

function show(id: string, on: boolean): void {
  const node = at(id);
  if (node) node.hidden = !on;
}

// --- the entitlement, and it is the credential the page holds ---------------------------------------

/**
 * THE LEASE THIS PAGE HOLDS, AND IT HAS TO BE A CLIENT'S. Empty is a real answer - this browser has not been
 * paired - and so is a string that is not one of ours: a client's credential or a ticket is not a WEAKER
 * lease, it is the wrong credential. Phase 5 names that case: a page that reaches for the old credential
 * instead of its own is not missing a route, and the refusal belongs here.
 */
function leaseHeld(): string {
  try {
    const held = sessionStorage.getItem(LEASE_KEY) || "";
    return held.indexOf(CLIENT_PREFIX) === 0 ? held : "";
  } catch {
    // A browser that refuses storage (a private window, a locked-down setting) holds no lease, and saying so
    // is the honest answer: there is nothing here to present.
    return "";
  }
}

/**
 * WHAT THE LEASE SAYS ABOUT ITSELF: the instant it stops being good, or 0 when this page cannot read one.
 *
 * IT IS READ AND NOT VERIFIED - a page cannot check an Ed25519 signature and does not try. What verifies a
 * lease is the relay's edge, before any socket opens, so this number decides only what the SCREEN says; it
 * never decides whether the relay will take this client.
 *
 * The wire is `<prefix><version>.<base64url payload>.<signature>` (`relay/lease.ts` `splitWire`), and the
 * expiry is read out of the payload as text rather than by verifying anything.
 */
function leaseUntil(lease: string): number {
  try {
    const parts = lease.slice(CLIENT_PREFIX.length).split(".");
    if (parts.length !== 3 || parts[0] !== LEASE_VERSION) return 0;
    const digits = /"\s*exp\s*"\s*:\s*(\d+)/.exec(asciiOf(decodeBase64url(parts[1])));
    return digits === null ? 0 : Number(digits[1]);
  } catch {
    return 0;
  }
}

function decodeBase64url(encoded: string): number[] {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes: number[] = [];
  let bits = 0;
  let buffer = 0;
  for (let i = 0; i < encoded.length; i++) {
    const value = alphabet.indexOf(encoded.charAt(i));
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

function asciiOf(bytes: readonly number[]): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}

/**
 * THE ENTITLEMENT. 1.6 asks the state a client takes on reconnect to answer "the entitlement it holds, and
 * whether it is still the entitlement the account believes in". The first half is a fact this page HAS. The
 * second is a QUESTION, answered in exactly two ways and neither is a lookup:
 *
 *   - EXPIRY, locally. The account renews a lease it still believes in and stops renewing one it has
 *     revoked, so a lease whose `exp` has passed IS the revocation as this page can see it. The relay says
 *     the same from its side: "a revoked phone is refused by EXPIRY and not by a lookup".
 *   - THE HANDSHAKE, where the relay refuses it - and A PAGE CANNOT READ THAT REFUSAL: a browser tells
 *     script nothing about a refused WebSocket handshake, so a refusal and an unreachable relay look
 *     identical from here, and the link sentence says only what it knows. It is therefore the LOCAL half
 *     that the banner and the button speak to.
 *
 * SO NO SNAPSHOT CARRIES IT AND NO EVENT ANNOUNCES IT, which is the constraint biting rather than an
 * omission: an event saying "revoked" could be lost while this page was closed, and no snapshot could then
 * correct it - the definition of an event that cannot be lost. There is no `lease` event, by construction.
 */
function entitlement(): string {
  const held = leaseHeld();
  if (held === "") return "none";
  const until = leaseUntil(held);
  if (until === 0) return "unreadable";
  return until > Date.now() ? "live" : "expired";
}

function live(): boolean {
  return entitlement() === "live";
}

function leaseSentence(owed: string): string {
  if (owed === "none") {
    return "This browser holds no client lease for this relay: the account has to pair it again.";
  }
  if (owed === "expired") {
    return "This client's lease has run out, so the account is no longer renewing it: nothing here " +
      "can open a session until it pairs this browser again.";
  }
  return "This browser's credential is not a client lease this page can read, so nothing here will " +
    "present it.";
}

// --- the screen -------------------------------------------------------------------------------------

/**
 * THE ONE ACTION IS ALLOWED WHEN THE LEASE IS LIVE AND NOTHING ELSE IS IN FLIGHT - and it is driven by the
 * SNAPSHOT, so a lease the account revoked while this page was closed takes the button away without a
 * single event having arrived.
 */
function allow(): void {
  const button = at("start");
  if (button) button.disabled = working || !live();
}

function fail(error: unknown): void {
  const box = at("error");
  say("error", error instanceof Error ? error.message : String(error));
  if (box) box.hidden = false;
}

function clearError(): void {
  say("error", "");
  show("error", false);
}

function draw(): void {
  const owed = entitlement();
  say("lease", owed === "live" ? "" : leaseSentence(owed));
  show("lease", owed !== "live");
  // THE THREE RENDERS ARE `ui/render.ts`'S, AND WHAT IS LEFT HERE IS THIS PAGE'S OWN BUSINESS: WHERE a
  // sentence goes, and that the empty line is an element with an id in THIS document. The list answers with
  // the number of rows it drew, which is the whole of what a caller needs to decide about that line.
  const model = modelLine(state.provider);
  if (model !== null) say("provider", model);
  const list = at("sessions");
  if (list !== null) show("empty", drawSessions(document, list, state.sessions) === 0);
  allow();
}

// --- the snapshot -----------------------------------------------------------------------------------

/**
 * ONE CALL OF THE TRANSPORT, and it is a stream underneath: a request head, a body and an answer
 * (`relay/peer_http.ts`). What is NOT under it is a URL of the relay's: the path is loomd's own, and the
 * page above this line does not know that a WebSocket is carrying it.
 */
function read(path: string): Promise<unknown> {
  const held = client;
  if (held === null) return Promise.reject(new Error("this page holds no session"));
  return held.call("GET", path).then((answer) => {
    if (answer.status < 200 || answer.status >= 300) {
      throw new Error(path + " answered " + answer.status);
    }
    return toResponse(answer).json();
  });
}

/**
 * ONE ROUND OF THE TWO READS, AND THE ROUND IS THE SNAPSHOT: the page asks for the two things it draws and
 * for nothing else. `/sessions` answers SESSIONS - a bare list, which is the shape the route has today and
 * the shape the OLD page polls while both clients are alive (Phase 5) - and the entitlement is deliberately
 * not a field in it (see `entitlement`).
 */
function snapshot(): Promise<void> {
  return Promise.all([read(SESSIONS), read(PROVIDER)]).then((answers) => {
    state = {
      sessions: Array.isArray(answers[0]) ? answers[0] as Session[] : [],
      provider: (answers[1] ?? null) as ModelState | null,
    };
    clearError();
    draw();
  });
}

/**
 * AN EVENT SAYS LOOK. A burst of them is ONE look: an event that arrives while a snapshot is in flight sets
 * a flag rather than starting a second round, and the flag is spent on exactly one more round when the first
 * lands.
 */
function refresh(): Promise<void> {
  if (inflight !== null) {
    missed = true;
    return inflight;
  }
  inflight = snapshot().catch(fail).then(() => {
    inflight = null;
    if (missed) {
      missed = false;
      return refresh();
    }
  });
  return inflight;
}

/** THE ONE ACTION: `POST /sessions`, the only path this page writes. */
function start(): Promise<void> {
  const box = at("text");
  const what = box && box.value !== undefined ? box.value.trim() : "";
  const held = client;
  if (!what || held === null) return Promise.resolve();
  working = true;
  allow();
  return held.call("POST", SESSIONS, { text: what }).then((answer) =>
    toResponse(answer).json().then((body) => {
      if (answer.status < 200 || answer.status >= 300) {
        const reason = (body as { reason?: string } | null)?.reason;
        throw new Error(reason ? reason : SESSIONS + " answered " + answer.status);
      }
    })
  ).then(() => {
    if (box) box.value = "";
    clearError();
    // THE SESSION THE ANSWER NAMED IS NOT DRAWN FROM THE ANSWER. A fresh snapshot is what puts it on the
    // screen, which is the same rule every other render obeys.
    return refresh();
  }).catch(fail).then(() => {
    working = false;
    allow();
  });
}

// --- the link, and the one channel that nudges it ---------------------------------------------------

/**
 * WHAT AN EVENT IS ALLOWED TO SAY: its name, and nothing else. Everything else in the frame is ignored on
 * purpose - a fact that reached the screen from an event would be a fact the next snapshot could not correct.
 */
function eventName(data: unknown): string {
  try {
    const event = JSON.parse(String(data)) as { event?: unknown };
    return typeof event.event === "string" ? event.event : "something";
  } catch {
    return "something";
  }
}

/**
 * THE NUDGE CHANNEL, AND IT RIDES THE SESSION RATHER THAN SITTING BESIDE IT.
 *
 * The two events loomd says (`{"event":"sessions"}`, `{"event":"provider"}`) are pushed on ITS OWN socket at
 * `/client/ws` - one path at two layers (`loomd/routes.ts` `CLIENT_WS` and `routing.ts`
 * `CLIENT_SOCKET_PATH` are the same string, and a test pins them to each other): the page DIALS that path at
 * the relay's name for the sealed peer session above, and ASKS LOOMD FOR IT inside the tunnel for this one.
 *
 * IT IS A TUNNEL SOCKET, not a second dial: `peer_ws.ts` owns the browser's WebSocket over one exchange on
 * the transport (`TunnelWsDeps.request`), so the handshake, the masking and the framing are the client's own
 * code and there is no second protocol here. A socket that will not open is not fatal: nothing this page
 * draws comes from an event, so a page whose channel is down is LATE rather than WRONG, and the tick below
 * tries again.
 */
function openEvents(): void {
  if (events !== null) return;
  const held = client;
  if (held === null) return;
  let opened: TunnelWebSocket;
  try {
    const Sock = tunnelWebSocket({
      request: (req: TunnelRequest): Promise<TunnelResponse> => held.request(req),
      // THE CLIENT HOLDS NO COOKIE, and needs none: what admits it is the lease, presented once on the
      // session's handshake. A cookie here would be a second credential for a door that takes one.
      cookie: () => "",
      origin: location.origin,
      random: (length: number) => crypto.getRandomValues(new Uint8Array(length)),
    });
    opened = new Sock(eventsUrl());
  } catch {
    // A DIAL THAT DID NOT HAPPEN RATHER THAN A BROKEN PAGE: `peer_ws.ts` refuses a URL that is not a
    // websocket's, and the tick below is the retry. Nothing is said on the screen, because nothing this page
    // draws comes from an event - a page with no nudge channel is LATE, never wrong.
    return;
  }
  events = opened;
  opened.onmessage = (event) => {
    say("link", "connected to the relay - " + eventName(event.data));
    void refresh();
  };
  opened.onclose = () => {
    if (events !== opened) return;
    events = null;
    // THE LINK MAY BE PERFECTLY UP: this is the nudge channel and not the session, so the sentence names
    // the thing that actually stopped. The tick below opens another one, and what is on the screen is
    // still the last snapshot - LATE, never wrong, which is the whole of what a lost event may cost.
    if (up) say("link", "the machine's events went quiet - reconnecting...");
  };
  opened.onerror = () => {};
}

function closeEvents(): void {
  const held = events;
  events = null;
  if (held === null) return;
  try {
    held.close();
  } catch {
    // A socket that is already gone is gone; there is nothing to report and nothing to do about it.
  }
}

/**
 * WHAT THE SESSION IS DOING, turned into the one sentence this page has for it. The transport owns the
 * reconnect - its own backoff, ticked below, is the retry that used to be four lines here - so this is a
 * READER of the phase and not a state machine of its own.
 */
function watch(status: PeerStatus): void {
  const ready = status.phase === "ready";
  if (ready === up) return;
  up = ready;
  if (!ready) {
    say("link", "the relay went away - reconnecting...");
    closeEvents();
    return;
  }
  // THE LINK IS UP, WHICH IS THE ONLY MOMENT A SNAPSHOT IS POSSIBLE: the two reads go down the tunnel this
  // session just opened, and there is nothing to read before it exists. ONE PER LINK-UP IS ONE ON LOAD AND ONE
  // ON EVERY RECONNECT, and the nudge channel is opened beside it rather than instead of it - what is on the
  // screen must not depend on the channel that only says LOOK.
  say("link", "connected to the relay");
  openEvents();
  void refresh();
}

/**
 * ONE SECOND, AND IT IS THE ONLY CLOCK THIS PAGE HAS. It drives the link - the heartbeat, the idle timeout
 * and the retry schedule are all the transport's and all need ticking - and it re-opens the nudge channel if
 * it is not up. IT IS NOT A POLL: nothing here asks the far end anything, and a connected page with an open
 * channel asks for nothing at all until an event says look.
 *
 * A CHAIN OF `setTimeout`, NOT A `setInterval`: in a page Safari reports as hidden, a repeating interval
 * fired seven times and never again, while a timeout re-armed by its own callback goes on - slower and
 * slower, but on (measured 2026-10-09, `docs/relay-subresources.md` item 4). The tick is the heartbeat of
 * the whole link, so "slow" beats "never"; and it is why no interval is ever armed here.
 */
function tick(): void {
  client?.tick();
  if (client !== null && client.ready && events === null) openEvents();
  setTimeout(tick, TICK_MS);
}

/**
 * THE PAGE. One snapshot on load, one on every reconnect, and the one action.
 *
 * A CLIENT WITH NOTHING TO PRESENT DOES NOT PRETEND, and it does not dial either: there is nothing to draw
 * (the screen IS the snapshot) and no handshake worth opening, so the page says which of the two it is
 * missing - and the sentence comes from the SAME place the banner does, so the two cannot come to disagree.
 */
/**
 * THE BROWSER'S OWN `fetch`, AS SOMETHING THIS PAGE CAN HAND OVER. `claimTicket` calls what it is given
 * POSITIONALLY (it takes the browser in as an argument, `relay/peer/credential.ts`), so `this` inside that
 * call is the options object - and the DOM's `fetch` must be called with the window as its receiver, or
 * Chrome answers `TypeError: Failed to execute 'fetch' on 'Window': Illegal invocation` and NOTHING leaves
 * the page. MEASURED in a real browser: `relay/worker/credential_check.ts` drove the whole flow to the
 * ticket, and the page then said 'the account could not be reached' about a fetch it never made. One arrow,
 * and the global is called bare - the same wrapper the old page kept for the same reason
 * (`relay/peer/main.ts` `pageFetch`).
 */
function pageFetch(): typeof fetch {
  return (...args: Parameters<typeof fetch>) => fetch(...args);
}

// --- the way in: the account's one-time ticket, and the lease it buys --------------------------------

/**
 * WHERE A CREDENTIAL COMES FROM, AND IT IS NOT THIS PAGE'S TO MINT. The account's own page has the one
 * press a person makes - 'use on this device' - and its answer is a NAVIGATION: it mints a client and a
 * one-time ticket and sends the browser to the link the ACCOUNT owns, `RELAY_ORIGIN + "/?ticket=" +
 * ticket` (`apps/loom-account/src/clients.ts` `phoneLink`, and the design's inventory says the ticket's
 * address is exactly that). This page is what lands there, and THE TICKET IS SPENT HERE:
 * `POST /client/ticket` at the account answers with the `loom-client.` lease the account signed, and that
 * string is what this tab keeps (`LEASE_KEY`, `sessionStorage`, because a lease belongs to the tab that
 * holds it - Phase 1b).
 *
 * THE EXCHANGE IS NOT RE-IMPLEMENTED HERE. `relay/peer/credential.ts` is the client's own module for it -
 * `ticketFromSearch` reads the address, `claimTicket` makes the ONE cross-origin call - so this page and
 * the account cannot come to disagree about the path, the body or the refusals. AND THE TICKET IS NOT
 * KEPT: the exchange spends it, and the lease is what the next visit reads.
 *
 * A TICKET IS IGNORED WHILE THIS TAB HOLDS A LIVE LEASE. A ticket and a live lease together mean a reload -
 * or a restored tab - of the page the SAME ticket already opened, and re-exchanging a spent ticket would
 * show a person a refusal for a page that works. The rule is deliberately NOT 'a ticket always wins' and
 * not 'a ticket never wins' either: the daily re-Connect is a tab whose lease has run out, and there the
 * ticket IS claimed - which is the case a rule that ignored tickets entirely would break, and the case the
 * account's own button exists for.
 *
 * THE SPENT TICKET STAYS IN THE ADDRESS BAR, and that is a boundary rather than an oversight: this page's
 * document contract (`dom.ts`) has no `history`, and widening it for a cosmetic win would put a second
 * browser API behind the fake a rig hands in. What stays in the URL is a secret that has been spent, and
 * the account refuses it a second time.
 */
async function claim(ticket: string): Promise<void> {
  say("link", "the account sent this browser a ticket, and this page is claiming it...");
  draw();
  const claimed = await claimTicket({ ticket, deviceId: null, fetch: pageFetch() });
  if (!claimed.ok) {
    // THE ACCOUNT'S OWN SENTENCE: a spent ticket, an expired one, a machine that is gone and a network that
    // did not answer are four different sentences there, and the person's one action is the same.
    say("link", claimed.failure.why);
    draw();
    return;
  }
  try {
    sessionStorage.setItem(LEASE_KEY, claimed.credential.lease);
  } catch {
    // A BROWSER THAT REFUSES STORAGE (a private window, a locked-down setting) cannot hold a lease at all,
    // and saying so is the honest answer: there is nothing here to present.
    say("link", "this browser will not keep the client lease, so nothing here can present one.");
    draw();
    return;
  }
  begin();
}

/**
 * THE PAGE. One snapshot on load, one on every reconnect, and the one action.
 *
 * A CLIENT WITH NOTHING TO PRESENT DOES NOT PRETEND, and it does not dial either: there is nothing to draw
 * (the screen IS the snapshot) and no handshake worth opening, so the page says which of the two it is
 * missing - and the sentence comes from the SAME place the banner does, so the two cannot come to disagree.
 *
 * THE TICKET IS READ FIRST, because it is the only thing that turns a browser with nothing into a client:
 * the address is the account's own link, and a page that only read its own storage would answer 'pair it
 * again' to the one link the account hands out.
 */
export function boot(): void {
  const form = at("new");
  if (form) {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void start();
    });
  }
  const ticket = ticketFromSearch(location.search);
  if (ticket !== null && !live()) {
    void claim(ticket);
    return;
  }
  begin();
}

/**
 * THE LINK, WHICH IS EVERYTHING THAT HAPPENS AFTER A CREDENTIAL EXISTS - the claim above runs into it, and
 * so does a page that already held one.
 */
function begin(): void {
  // THE SENTENCE THE MARKUP ALREADY CARRIES, said again because a claim has just replaced it: what happens
  // to this line next is the transport's to say, and a page that has just claimed a ticket must not sit on
  // 'claiming...' while it is connected.
  say("link", "connecting...");
  if (!live()) {
    say("link", "no client lease this relay would take");
    draw();
    return;
  }
  // THE ADDRESS IS THE PAGE'S OWN ORIGIN PLUS THE ONE PATH, both the transport's business: `clientSocketUrl`
  // is `CLIENT_SOCKET_PATH` at the origin the page was served from, which is what makes the handshake
  // same-origin. `origin` is the page's own spelling (`https://...`), and a browser's WebSocket constructor
  // takes it - it converts `http`/`https` to `ws`/`wss` itself, so this is the address the page is AT rather
  // than a second name for it.
  client = new LoomClient({
    lease: leaseHeld(),
    origin: location.origin,
    onStatus: watch,
  });
  client.connect();
  // AND THE CLOCK STARTS, one second out: the transport is driven by its caller, so a page that never ticks is
  // a page whose heartbeat, idle timeout and reconnect never happen. Nothing here ever stops it - the page
  // lives as long as the document it IS, and a document going away takes the chain with it.
  setTimeout(tick, TICK_MS);
}

void boot();
