// ONE DEVICE, ONE DURABLE OBJECT, AND NOTHING IN IT IS PERSISTED - NOT EVEN WHO IS CONNECTED.
//
// READ THE NEXT FOUR PARAGRAPHS BEFORE CHANGING ANYTHING IN THIS FILE. Each names a property the whole cost
// argument rests on, and every one of them is SILENT when broken: the code still works, the tests that
// measure behaviour still pass, and the bill arrives weeks later. `relay/worker/contract.ts` asserts each by
// name so that a reviewer does not have to hold four properties in their head at once.
//
// 1. `acceptWebSocket`, NEVER `accept`. A plain `accept()` keeps the object awake for as long as the socket
//    is open, so an idle phone panel would be billed for wall-clock seconds around the clock. The
//    Hibernation WebSocket API is what makes an idle connection free, and it is one method name.
//
// 2. `setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping","pong"))`. The device pings every 30
//    seconds (protocol.ts HEARTBEAT_MS) and every one of those was going to be a wake-up and a billable
//    request. With the pair registered the RUNTIME answers them; this object is not scheduled at all. This
//    is the line that makes property 1 pay.
//
// 3. WHO IS CONNECTED IS `getWebSockets()`. There is no routing table, no map of device id to socket, and
//    nothing in `storage` - the sockets ARE the state, and the only thing attached to one is a browser's
//    id (the device's socket needs no attachment). The object also keeps NO SOCKET IN A FIELD: hibernation
//    resets in-memory state, so a field would be a stale reference after a wake and the object would have
//    to be right about what it remembered. Every handler here asks the runtime who is connected, at the
//    moment it needs to know.
//
// 4. THE FRAME PATH ADDS NO MESSAGES. Cloudflare bills every WebSocket message as a request, so the one
//    thing this object must never do is turn one inbound message into several outbound ones - and it
//    forwards each inbound message ONCE, to the one other end it belongs to, changing nothing but a 4-byte
//    browser tag: put IN FRONT of what a browser sent on its way to the device, taken OFF what the device
//    sent on its way to the browser. Bytes grow by exactly `PEER_ID_BYTES` in the device direction and not
//    at all in the other; the COUNT of messages is preserved exactly, in both directions. It CANNOT batch a
//    sender's frames into fewer messages: one WebSocket message is one frame on this wire
//    (`relay/protocol.ts`), a message carrying a second frame is refused `FRAME_TRAILING` by the far end,
//    and a relay that re-framed would have to parse - which is the thing this object exists not to do. A
//    sender that later batches keeps its batch through here untouched. The measurement behind that
//    sentence is in `tests/relay_worker_test.ts`.
//
// WHAT THIS OBJECT IS FOR, since everything above is about its cost: it joins ONE resident device socket to
// any number of browser sockets (at most `MAX_PEERS_PER_DEVICE`), and it is the only party that knows
// which browser a device message is for. Each browser has its own session with the device - its own hello,
// key and counters - so the relay never has to understand a frame to keep two of them apart; it only
// needs a name for each, and it chooses one: a random u32, unique among the browsers connected now and
// never zero (a counter would restart at zero after a hibernation and collide with one the device still
// holds). The name travels as the tag on device-bound bytes and in three JSON texts on the channel the
// relay already uses to talk to a device: `join` and `leave` from here, `drop` from the device.
//
// ADMISSION IS NOT DECIDED HERE. This object is reachable only through the namespace binding, and the one
// Worker that holds the binding (`index.ts`) has already checked that the handshake carries a token whose
// hash is this object's id, so everything arriving at `fetch` is a holder of the device's key. Checking
// again would be a second copy of the rule to keep in step with the first, and it would put the cost of a
// refusal inside the object, which is the one place a refusal must not be paid.
//
// TWO CIRCUIT BREAKERS, because holding the key does not make a connection well behaved (a phone stuck in a
// redial loop, a page that loops): at most `MAX_JOINS_PER_MINUTE` browsers are admitted in any sliding
// minute (a 429 for the next), and a browser that sends more than `MAX_PEER_MESSAGES_PER_SECOND` in one
// second is closed with 1008. The counts are in memory and they RESET WHEN THE OBJECT HIBERNATES, on
// purpose: a breaker answers "is this happening right now", and a ledger that survived a sleep would need
// the storage this object does not have. They hold numbers and a browser's id - never a socket, so
// property 3 stands. What is deliberately not limited here: the device's own messages (it is one socket the
// relay does not police), and anything about bytes - the relay counts messages because messages are what
// it is billed in.
//
// WHAT HAPPENS WHEN THE TWO SIDES ARE NOT BOTH THERE, because a browser's redial and the device's redial
// race and neither can be made to win:
//   - A browser arriving with no device is ACCEPTED AND HELD, not refused. The device gets its `join` when
//     it connects. A refusal would make the browser back off while the device was seconds from returning.
//   - The device's socket going away closes every browser with `DEVICE_GONE_CLOSE`: their sessions have no peer
//     any more, and the code tells a browser to dial again at once. A second device socket REPLACES the
//     first (two machines holding one id is a real conflict, and the old one is told `REPLACED`), and the
//     browsers go the same way - a fresh device has no session for any of them.
//   - A browser leaving costs the device one `leave` and touches nobody else.
//
// WHAT IS DELIBERATELY NOT HERE: nothing is cached for a late browser (the device makes a hello per
// browser, on `join`); a device message for an id nobody holds is dropped without a word; nothing a browser
// sends as TEXT is forwarded, because the text channel is the relay's own and a forwarded `{"peer":"drop"}`
// would let a browser speak as the relay; and a browser's message that arrives while no device is
// connected is dropped, because the browser has had no hello to answer.
//
// A PEER THE RELAY ITSELF HUNG UP ON IS RETIRED FIRST (its attachment id becomes 0). A close takes a
// round trip, so the socket stays listed, and its close event arrives later - after the device may have
// reconnected, after the id may have been given to someone else. A retired socket forwards nothing and its
// close event tells the device nothing, so a stale `leave` can never name an id that now belongs to another
// browser. The same reasoning is why a close event of a device socket that has been replaced is ignored: a
// newer device is connected, and the browsers on it are not the ones the old socket's close is about.
import {
  decodePeerControl,
  DEVICE_GONE_CLOSE,
  encodePeerControl,
  MAX_JOINS_PER_MINUTE,
  MAX_PEER_MESSAGES_PER_SECOND,
  MAX_PEERS_PER_DEVICE,
  type PeerControl,
  RELAY_SUBPROTOCOL,
  tagMessage,
  untagMessage,
} from "../protocol.ts";
import { CLIENT_SOCKET_PATH, isDevicePath, isUpgrade, routeOf } from "./routing.ts";
import { note, refusal } from "./say.ts";
import type { RelayEnv, RelaySocket, Runtime, SocketHost } from "./workerd.ts";
import { workerd } from "./workerd.ts";

/** The device's liveness probe, and the answer the runtime gives it without waking this object. */
export const RELAY_PING = "ping";
export const RELAY_PONG = "pong";

/** The two roles, and they are TAGS on the socket, which is how the runtime indexes them. */
const DEVICE = "device";
const PEER = "peer";

const REPLACED = { code: 1000, reason: "replaced by a newer connection" };
/** What one browser is told when the device ended its session: a frame it refused, not a relay fault. */
const SESSION_ENDED = { code: 1008, reason: "the device ended this session" };
/** What a browser is told when it sends faster than the relay will carry. The limit is named in the text. */
const TOO_FAST = {
  code: 1008,
  reason: "this connection sent more than " + MAX_PEER_MESSAGES_PER_SECOND +
    " messages in one second",
};
const OPEN = 1;
const MINUTE_MS = 60_000;
const SECOND_MS = 1000;

/** A retired browser: the relay has hung up on it and nothing more may be said about it. */
const RETIRED = 0;

export class RelayDevice {
  /** When each browser admitted in the last minute arrived. Numbers only; see the breakers' paragraph. */
  private joins: number[] = [];
  /** Per browser id: which second it is counting and how many messages that second has had so far. */
  private readonly rates = new Map<number, { second: number; count: number }>();
  private readonly host: SocketHost;
  private readonly rt: Runtime;

  // The runtime constructs a Durable Object with (state, env). This one reads nothing from the
  // environment: everything it needs arrives with a connection.
  constructor(host: SocketHost, _env: RelayEnv, rt: Runtime = workerd) {
    this.host = host;
    this.rt = rt;
    // PROPERTY 2, and it is unconditional: registered with the state rather than with a socket, so it
    // applies to every socket this object will ever accept, including one accepted after a wake.
    host.setWebSocketAutoResponse(rt.autoResponse(RELAY_PING, RELAY_PONG));
    // One line per WAKE, which in production is the number the cost argument is about. Fixed prose: no
    // request, no url, no id.
    note("awake");
  }

  /**
   * THE HANDSHAKE, and the only place a routing decision is made.
   *
   * The request reaching here has passed three checks at the edge (it names a device, it is an upgrade, it
   * holds the device's key), so an ordinary HTTP GET and a stranger never wake this object at all. What is
   * left is a WebSocket handshake from the device or from a browser, told apart by one path.
   */
  fetch(request: Request): Response {
    const url = new URL(request.url);
    const route = routeOf(url);
    if (route === null) {
      // THE CLIENT'S OWN SOCKET NAMES NO DEVICE, and that is its shape rather than a missing segment: the edge
      // derived the device from the lease and `idFromName` has already picked THIS object
      // (`relay/worker/index.ts` `clientSocket`), so there is no id in the path for the router to confirm and
      // the path itself is the confirmation - one exact string, the only one the edge admits this way.
      //
      // AND EVERYTHING ELSE ABOUT IT IS A PANEL TUNNEL: it is a browser arriving, it takes one of the same
      // eight places (`browserArrives`), and the device is told a browser joined exactly as it is for a phone.
      if (url.pathname === CLIENT_SOCKET_PATH) {
        if (!isUpgrade(request.headers)) return refusal(426, "this relay moves WebSockets only");
        return this.browserArrives();
      }
      return refusal(404, "this relay routes by device id and this URL names none");
    }
    if (!isUpgrade(request.headers)) return refusal(426, "this relay moves WebSockets only");
    if (isDevicePath(route.path)) return this.deviceArrives(request);
    return this.browserArrives();
  }

  private deviceArrives(request: Request): Response {
    // REFUSED BY NAME, before anything is accepted: a loomd that does not offer the subprotocol does not speak
    // the tagged wire, and a relay that carried it would tag nothing and confuse every browser on it.
    if (!offers(request.headers, RELAY_SUBPROTOCOL)) {
      note("refused OLD_DEVICE");
      return refusal(
        426,
        "this loomd speaks the old relay protocol; update loomd and restart it",
      );
    }
    const older = this.devices();
    const held = this.browsers();
    const { client, server } = this.rt.pair();
    // The new socket is accepted BEFORE the old one is closed, so that when the old one's close event
    // arrives there is already a newer device for it to be ignored in favour of.
    this.host.acceptWebSocket(server, [DEVICE]);
    if (older.length > 0) {
      for (const old of older) this.hangUp(old, REPLACED);
      // The browsers' sessions were with the old device; the new one has none of them.
      for (const browser of held) this.retireAndHangUp(browser, DEVICE_GONE_CLOSE);
      note("device replaced");
    }
    // Browsers that were waiting for a device (only possible when there was none, since a replacement closed
    // them above) are introduced now, in the order they came.
    if (older.length === 0) {
      for (const browser of held) this.tell(server, "join", this.idOf(browser));
    }
    note("device connected");
    return this.rt.upgraded(client, RELAY_SUBPROTOCOL);
  }

  private browserArrives(): Response {
    // EVERY CONNECTION THAT IS NOT THE DEVICE IS A BROWSER, AND A CLIENT'S SOCKET IS ONE OF THEM ON PURPOSE
    // (owner, 2026-10-17): it takes one of the SAME eight places a phone's own panel tunnel takes, rather
    // than an allowance of its own. MEASURED on this object, not assumed: eight dials are admitted and the
    // ninth is this refusal, and one panel beside seven sockets fills the device too - so a client that
    // opens sockets is spending the same thing a phone on a tunnel is. It is a limit and not an oversight,
    // and the number is `MAX_PEERS_PER_DEVICE` in `relay/protocol.ts`, where changing it is an argument.
    if (this.browsers().length >= MAX_PEERS_PER_DEVICE) {
      note("refused TOO_MANY_PEERS");
      return refusal(503, "this device already serves as many browsers as it can");
    }
    const now = this.rt.now();
    this.joins = this.joins.filter((at) => at > now - MINUTE_MS);
    if (this.joins.length >= MAX_JOINS_PER_MINUTE) {
      note("refused TOO_MANY_JOINS");
      return refusal(429, "this device has taken as many new browsers this minute as it allows");
    }
    this.joins.push(now);
    const { client, server } = this.rt.pair();
    const peerId = this.freshId();
    this.host.acceptWebSocket(server, [PEER]);
    server.serializeAttachment({ id: peerId });
    // The device hears of it before the browser's first message can reach it: both go over sockets this
    // object writes in the order it writes them. With no device the browser is simply held.
    const device = this.devices()[0];
    if (device !== undefined) this.tell(device, "join", peerId);
    note("browser connected");
    // The browser offered `loom-relay.2` with its token, and a client that offers subprotocols fails the
    // handshake when the answer names none. Only the wire is named: the token is never sent back.
    return this.rt.upgraded(client, RELAY_SUBPROTOCOL);
  }

  /**
   * ONE MESSAGE, FORWARDED ONCE, IN WHICH DIRECTION IT ARRIVED.
   *
   * A message from a browser is bytes with its tag put on; a message from the device is read for its tag and
   * then the rest is forwarded, or - as text - is a control message about one browser. The relay never looks
   * past the tag, and the type check is about the transport telling text from bytes, not about a frame.
   * Anything that is not clearly addressed to a live socket is dropped.
   */
  webSocketMessage(ws: RelaySocket, message: string | ArrayBuffer): void {
    if (ws.readyState !== OPEN) return;
    const peerId = this.idOf(ws);
    if (peerId === null) {
      this.fromDevice(message);
      return;
    }
    if (peerId === RETIRED) return;
    // Counted BEFORE the text is dropped: a flood of text costs the relay a wake-up each, forwarded or not.
    if (this.overRate(peerId)) {
      note("browser closed TOO_FAST");
      this.hangUp(ws, TOO_FAST);
      return;
    }
    if (typeof message === "string") return;
    const device = this.devices()[0];
    if (device === undefined) return;
    device.send(tagMessage(peerId, new Uint8Array(message)));
  }

  private fromDevice(message: string | ArrayBuffer): void {
    if (typeof message === "string") {
      const control = decodePeerControl(message);
      if (control === null || control.peer !== "drop") return;
      const browser = this.browserById(control.id);
      // The device has already destroyed this session, so it is not told to again.
      if (browser !== undefined) this.retireAndHangUp(browser, SESSION_ENDED);
      return;
    }
    let tagged;
    try {
      tagged = untagMessage(new Uint8Array(message));
    } catch {
      return;
    }
    const browser = this.browserById(tagged.peerId);
    if (browser !== undefined) browser.send(tagged.body);
  }

  /**
   * A SOCKET WENT AWAY, and what that means depends on which one it was.
   *
   * A browser: the device is told, once, and nobody else hears anything. The device: if a newer one is
   * connected this is the old one's late close event and means nothing; otherwise every browser's session
   * has lost its peer, and each is told so.
   */
  webSocketClose(ws: RelaySocket, code: number): void {
    const peerId = this.idOf(ws);
    if (peerId === RETIRED) return;
    if (peerId !== null) {
      this.retire(ws);
      const device = this.devices()[0];
      if (device !== undefined) this.tell(device, "leave", peerId);
      note("browser closed code=" + code);
      return;
    }
    if (this.devices().some((device) => device !== ws)) return;
    for (const browser of this.browsers()) this.retireAndHangUp(browser, DEVICE_GONE_CLOSE);
    note("device closed code=" + code);
  }

  /** An error is a close with a different code. The runtime calls this and then `webSocketClose`. */
  webSocketError(ws: RelaySocket): void {
    note("socket error");
    this.webSocketClose(ws, 1006);
  }

  // ── who is connected, which is only ever asked of the runtime ─────────────────────────────────────

  /** The device sockets that are open: one, or none, or an old one the runtime has not finished closing. */
  private devices(): RelaySocket[] {
    return this.host.getWebSockets(DEVICE).filter((ws) => ws.readyState === OPEN);
  }

  /** The browsers that are connected and have not been hung up on. */
  private browsers(): RelaySocket[] {
    return this.host.getWebSockets(PEER).filter((ws) => {
      const peerId = this.idOf(ws);
      return ws.readyState === OPEN && peerId !== null && peerId !== RETIRED;
    });
  }

  private browserById(peerId: number): RelaySocket | undefined {
    return this.browsers().find((ws) => this.idOf(ws) === peerId);
  }

  /** A browser's id, `RETIRED` for one hung up on, and null for a socket that is not a browser's. */
  private idOf(ws: RelaySocket): number | null {
    const held = ws.deserializeAttachment();
    if (held === null || typeof held !== "object") return null;
    const peerId = (held as { id?: unknown }).id;
    return typeof peerId === "number" ? peerId : null;
  }

  /**
   * A random id, not zero and not any connected browser's. Random rather than counted for the reason in the
   * header; from the CSPRNG because an id is not a secret but should not be guessable in sequence.
   */
  private freshId(): number {
    const taken = new Set(this.browsers().map((ws) => this.idOf(ws)));
    const word = new Uint32Array(1);
    for (;;) {
      crypto.getRandomValues(word);
      if (word[0] !== RETIRED && !taken.has(word[0])) return word[0];
    }
  }

  private tell(device: RelaySocket, peer: PeerControl["peer"], peerId: number | null): void {
    if (peerId === null) return;
    device.send(encodePeerControl({ peer: peer, id: peerId }));
  }

  /**
   * Has this browser sent more than the limit in the second now running? A fixed one-second window: a burst
   * straddling two windows can reach twice the limit, which a breaker set an order of magnitude above honest
   * use does not mind. The socket is hung up on, not retired, so its close event still tells the device it left.
   */
  private overRate(peerId: number): boolean {
    const second = Math.floor(this.rt.now() / SECOND_MS);
    const seen = this.rates.get(peerId);
    if (seen === undefined || seen.second !== second) {
      this.rates.set(peerId, { second: second, count: 1 });
      return false;
    }
    seen.count += 1;
    return seen.count > MAX_PEER_MESSAGES_PER_SECOND;
  }

  private retire(ws: RelaySocket): void {
    this.rates.delete(this.idOf(ws) ?? RETIRED);
    ws.serializeAttachment({ id: RETIRED });
  }

  private retireAndHangUp(ws: RelaySocket, why: { code: number; reason: string }): void {
    this.retire(ws);
    this.hangUp(ws, why);
  }

  private hangUp(ws: RelaySocket, why: { code: number; reason: string }): void {
    if (ws.readyState !== OPEN) return;
    ws.close(why.code, why.reason);
  }
}

/** Does the handshake offer this subprotocol? The header is a comma-separated list of tokens. */
function offers(headers: Headers, protocol: string): boolean {
  const offered = headers.get("sec-websocket-protocol") ?? "";
  return offered.split(",").some((token) => token.trim() === protocol);
}
