// THE PHONE'S END OF THE LINK: it dials the relay, waits for the DEVICE to say hello, and then holds a
// connection that carries streams - one per HTTP exchange (`relay/peer_http.ts`).
//
// IT IS THE MIRROR OF `relay/dial_out.ts`, AND IT IS NOT A SECOND ONE. Everything that is a MACHINE is the
// protocol's own and shared: `Reconnect` owns dial/live/waiting and the backoff, `Link` owns the streams and
// the counters, `Session` owns the nonce discipline, `RelayStreams` owns the frames-to-messages seam, and
// `GuardedClock` is the same eight lines both ends use. What is different is only WHAT THE TWO ENDS SAY:
//
//   - the DEVICE sends a hello as its first message and the peer never does;
//   - the PEER receives it - either live, or from the relay's pin if it attaches after the device - and
//     `Session.acceptHello` refuses it unless it carries the pinned device key and a nonce this peer has
//     never accepted. Until that succeeds the link is NOT ready, and nothing may be sealed on it.
//
// WHY THE PEER MAKES NOTHING UP. The handshake nonce is the device's and is fresh per connection
// (`loom-hq/docs/remote-access.md` 7.10: the re-handshake nonce must be given by loombot at the INNER layer, never by
// the relay). A peer has nothing to contribute to that, so it contributes nothing: it has no nonce maker and
// no API by which a value off the wire could become one. A notice carrying a nonce is refused whole here
// for the same reason `client.ts` refuses it - a relay that offered one would be choosing a value this end
// then reuses.
//
// WHAT IT DOES WITH TIME, WHICH IS NOTHING. A clock is injected and one `tick()` per second is the caller's
// whole job (`relay/clock.ts` guards it), so a phone that slept for an hour, a network that changed under it
// and a relay that restarted are all SEQUENCES a test can drive without sleeping.
import { GuardedClock } from "./clock.ts";
import {
  type Aead,
  type ConnectionState,
  decodePeerAck,
  DEVICE_GONE_CLOSE,
  DEVICE_UNANSWERED_CLOSE,
  DISCONNECTED_CLOSE,
  HEARTBEAT_MS,
  LINK_ALIVE,
  NO_DEVICE_CLOSE,
  NonceWindow,
  Reconnect,
  RelayProtocolError,
  Session,
  TOO_MANY_SOCKETS_CLOSE,
  unnumberMessage,
} from "./protocol.ts";
import { type OpenedStream, refusalLine, RelayStreams, type StreamHandler } from "./stream.ts";

/** One open connection, as the peer uses it. The caller owns the socket underneath. */
export interface PeerConnection {
  /**
   * One message: bytes are a frame (or the hello), text is the relay's own channel.
   *
   * **`send` ANSWERS WHETHER THE WRITE HAPPENED, AND IT DOES NOT THROW - the same contract
   * `RelayConnection.send` states** (`relay/dial_out.ts`, 2026-11-11). It answered NOTHING on this end until
   * 2026-11-12, and the disagreement was not cosmetic: `loom-hq` `05a5dde` had a rig whose fake transport
   * answered `undefined`, which under the shared contract means "refused", so the machine killed its own link
   * on frame #1 and seven tests were red. A declared `void` is what let that type-check - TypeScript accepts a
   * boolean-returning function wherever `void` is declared, and reads nothing at all from the one that returns
   * nothing - so the answer is DECLARED here and READ by `PeerClient.write` below.
   *
   * `false` = it was NOT written, and the socket is not open any more. An implementation reports a write it
   * could not make as `false` rather than throwing, because its caller runs inside a page's message handler,
   * where an uncaught throw is a dead tab; `webSocketTransport` below is the one place a real WebSocket is
   * translated into that answer. What `false` MEANS to the link - death, and NOT a retry - is `PeerClient`
   * `write`'s.
   */
  send(data: Uint8Array | string): boolean;
  close(): void;
}

/** How a transport reports what a socket did. */
export interface PeerSocketEvents {
  open(conn: PeerConnection): void;
  message(data: Uint8Array | string): void;
  /**
   * The socket ended, and the close code comes with it: it is the only thing that says WHY. A phone whose
   * link keeps dropping could only ever say "the link dropped" without it, which names no cause to anyone
   * trying to fix it - 1006 is a socket that died with no close frame, 1001 is the relay saying the far
   * end left, 1000 is an orderly goodbye. Both are optional: a dial that never opened has none.
   */
  closed(code?: number, reason?: string): void;
}

/** A WebSocket in a browser, a scripted pipe in a test, and this file knows neither. */
export interface PeerTransport {
  /** `protocols` is what the socket offers in Sec-WebSocket-Protocol, passed on as given. */
  dial(url: string, protocols: readonly string[], events: PeerSocketEvents): void;
}

export interface PeerSessionOptions {
  aead: Aead;
  deriveKey: (transcript: Uint8Array) => Uint8Array;
  /**
   * WHAT THIS PHONE PINNED, and it is the whole of identity here: the device's KEY if it holds one (a phone
   * handed the machine's line), or the ID that key makes if it does not (a phone holding only a client lease -
   * which names a device and never a key). Exactly one of the two.
   */
  pinnedDeviceKey?: Uint8Array;
  pinnedDeviceId?: string;
  /**
   * Required with `pinnedDeviceId`: the synchronous id derivation the phone takes from `peer_crypto.ts`, over
   * `(deviceKey, port)` - the port being the one the device's own hello carries (2026-11-10).
   */
  deviceIdOf?: (deviceKey: Uint8Array, port: number) => string | null;
  /**
   * SHARED BY EVERY CONNECTION OF ONE PHONE. A fresh window per dial would remember nothing and catch
   * exactly nothing: the replay it exists to refuse is a SECOND SESSION under one nonce space, which
   * arrives on the NEXT connection rather than this one.
   */
  window?: NonceWindow;
}

/** One session per connection: a fresh key, counters from zero, and the one window that is not fresh. */
export function peerSessions(opts: PeerSessionOptions): () => Session {
  const window = opts.window ?? new NonceWindow();
  return () =>
    new Session({
      role: "peer",
      aead: opts.aead,
      deriveKey: opts.deriveKey,
      pinnedDeviceKey: opts.pinnedDeviceKey,
      pinnedDeviceId: opts.pinnedDeviceId,
      deviceIdOf: opts.deviceIdOf,
      window,
    });
}

/**
 * The phase the caller draws: `Reconnect`'s state, plus the two things it cannot know about the machine -
 * whether its join was answered, and whether its hello has been accepted.
 *
 * `joined` IS THE POSITIVE HALF OF A FACT THE RELAY STARTED REPORTING ON 2026-10-29, and it is a phase of its
 * own for the same reason `handshaking` is: `handshaking` is a socket the relay is HOLDING, which is what a page
 * sees for a machine that is not there at all AND for a machine that has just been introduced to it. The relay
 * now says which of those it is (`relay/protocol.ts` `encodePeerAck`), so the page does not have to guess, and
 * `joined` is that answer with the hello still in flight.
 *
 * IT IS NOT `ready` AND IT MUST NOT BE. Nothing may be sealed on a link whose key is not made, so `ready` stays
 * `session.established && live` and `joined` is the state a caller may DRAW as connected and must not SEND on.
 * The machine's hello is still the only thing that opens a stream (`whenReady`).
 */
export type PeerPhase =
  | "offline"
  | "dialing"
  | "waiting"
  | "handshaking"
  | "joined"
  | "ready"
  | "stopped";

export interface PeerStatus {
  readonly phase: PeerPhase;
  /** How many dials in a row have failed. Zero once one has stayed up. */
  readonly failures: number;
  /** How long the caller's next dial should wait. Meaningful in `waiting`. */
  readonly retryInMs: number;
  /** Why the last thing that happened happened, in a sentence a person can read. Never a key or a payload. */
  readonly why: string | null;
  /**
   * THE CLOSE THE TRANSPORT REPORTED, AS IT REPORTED IT - and the one place the far end's OWN WORDS survive
   * (card t20261028-195314-6256, finding R11).
   *
   * `why` above is a sentence for a LOG: it builds 'socket closed: code=1008 reason="..."' out of the code so
   * an operator can tell a refused dial from a network drop. That is the wrong string to put in front of a
   * person, and it is the only copy `why` keeps - so a page that wanted to show the relay's words had to
   * either parse them back out of `why` or invent its own. These two carry them instead: the code, and the
   * reason verbatim, both `null` until a close arrives and again once a fresh dial is made.
   */
  readonly closeCode: number | null;
  readonly closeReason: string | null;
}

export interface PeerClientOptions {
  /** The relay endpoint for THIS device, built from the pairing. Never a flag and never a default. */
  url: string;
  transport: PeerTransport;
  /**
   * What every dial offers: the relay's wire and the token that admits this phone to this device
   * (`admissionProtocols`). Computed once by the caller, because the key it comes from is fixed for the
   * life of the page and working it out is asynchronous where `connect` is not.
   */
  protocols: readonly string[];
  /** One session per connection. */
  session: () => Session;
  /** What an incoming stream is served by - the tunnel, on this end. */
  handler: StreamHandler;
  /**
   * THE LINK WENT AWAY, once per drop, with the sentence the caller should show. This is where a tunnel
   * errors the exchanges it had in flight: the alternative is a promise that never settles, which is how a
   * page ends up spinning with nothing to say about a phone that slept.
   */
  onLinkLost?: (why: string) => void;
  /**
   * THE JOIN WAS ANSWERED - once per link, whichever arrived first: the relay's `{"peer":"joined"}` or the
   * machine's first frame (which IS the answer, and is what an old relay sends instead - `markAnswered`).
   *
   * IT IS NOT `whenReady` AND IT DOES NOT REPLACE IT: this fires while nothing may yet be sent, and a caller
   * that opened a stream here would be sealing on a key that does not exist. Its job is the one the page cannot
   * do for itself - stop saying "connecting" about a machine the relay has just introduced it to.
   */
  onJoined?: () => void;

  log?: (line: string) => void;
  now?: () => number;
  random?: () => number;
  baseMs?: number;
  maxMs?: number;
  stableMs?: number;
  heartbeatMs?: number;
  idleTimeoutMs?: number;
}

export class PeerClient implements PeerSocketEvents {
  private readonly url: string;
  private readonly transport: PeerTransport;
  private readonly protocols: readonly string[];
  private readonly makeSession: () => Session;
  private readonly handler: StreamHandler;
  private readonly onLinkLost: (why: string) => void;
  private readonly onJoined: () => void;
  private readonly log: (line: string) => void;
  private readonly reconnect: Reconnect;
  private readonly clock: GuardedClock;
  private conn: PeerConnection | null = null;
  private session: Session | null = null;
  private streams: RelayStreams | null = null;
  private waitingSince = 0;
  private why: string | null = null;
  /** The LAST close's own code and words, cleared by the next dial. See `PeerStatus` for why they exist. */
  private closeCode: number | null = null;
  private closeReason: string | null = null;
  /** Resolvers waiting for the NEXT handshaken link. Re-armed on every drop, because the next link is new. */
  private readyWaiters: Array<() => void> = [];
  /**
   * WHO IS WAITING FOR THE RELAY TO TALK TO THIS END - a caller that asked `alive` and wants the answer the
   * moment it arrives (card t20261028-042133-a642; `onRelayText` below).
   *
   * THE RELAY'S CHANNEL CARRIES TWO KINDS OF TEXT AND BOTH ARE IT TALKING: the page's `ping` and the edge's
   * `pong` (`loom-hq/apps/loom-relay` `object.ts` property 2 - the edge answers in its own runtime, so a pong
   * says the RELAY is there, never anything about the machine), and `{"peer":"joined"}` (2026-10-29), the
   * relay saying a machine answered this link's join. Neither is a frame from the machine, so a count of text
   * messages is still "the relay answered", and a caller that hears one after its question has its answer.
   */
  private readonly relayHearers = new Set<() => void>();
  /**
   * WHETHER THIS LINK'S JOIN HAS BEEN ANSWERED, and it is ONE flag for two pieces of evidence on purpose:
   * the relay's `{"peer":"joined"}` and the machine's first frame are the same fact stated by the two parties
   * that know it, they may arrive in either order, and neither may fire the caller's state change twice
   * (`markAnswered`).
   *
   * PER LINK, NOT PER CLIENT: it is cleared where a dial begins (`open`), so a redial starts at
   * `handshaking` again rather than inheriting the answer the previous socket was given.
   */
  private answered = false;

  constructor(opts: PeerClientOptions) {
    this.url = opts.url;
    this.transport = opts.transport;
    this.protocols = [...opts.protocols];
    this.makeSession = opts.session;
    this.handler = opts.handler;
    this.onLinkLost = opts.onLinkLost ?? (() => {});
    this.onJoined = opts.onJoined ?? (() => {});
    this.log = opts.log ?? (() => {});
    const heartbeatMs = opts.heartbeatMs ?? undefined;
    this.clock = new GuardedClock(opts.now ?? Date.now, heartbeatMs ?? HEARTBEAT_MS);
    this.reconnect = new Reconnect({
      now: () => this.clock.read(),
      random: opts.random,
      baseMs: opts.baseMs,
      maxMs: opts.maxMs,
      stableMs: opts.stableMs,
      heartbeatMs,
      idleTimeoutMs: opts.idleTimeoutMs,
    });
  }

  /** What `Reconnect` thinks, plus whether the device has actually said hello. */
  get phase(): PeerPhase {
    if (this.reconnect.state === "live") {
      if (this.session?.established === true) return "ready";
      return this.answered ? "joined" : "handshaking";
    }
    return this.reconnect.state === "idle" ? "offline" : this.reconnect.state;
  }

  get state(): ConnectionState {
    return this.reconnect.state;
  }

  /** True once the device's hello is in and the key is made: the only moment a stream may be opened. */
  get ready(): boolean {
    return this.session?.established === true && this.reconnect.state === "live";
  }

  get failures(): number {
    return this.reconnect.failures;
  }

  /**
   * HEAR EVERY TEXT THE RELAY SENDS THIS END, as it is handled: a `pong`, a `{"peer":"joined"}`, an
   * `alive` answer - see `ping` below. Returns the function that stops hearing; a hearer is called for every
   * text until then.
   */
  onRelayText(hear: () => void): () => void {
    this.relayHearers.add(hear);
    return () => this.relayHearers.delete(hear);
  }

  /**
   * THE PRESENCE BEAT, AND NOT A QUESTION WITH AN ANSWER (card t20261028-042133-a642).
   *
   * It sends the word the wire's own heartbeat sends (`relay/protocol.ts` `HEARTBEAT_MS` 30s). WHAT ANSWERS IT
   * IS THE MACHINE'S HALF ONLY: the edge's object answers `ping` on the DEVICE socket
   * (`apps/loom-relay/object.ts` `webSocketMessage`, the `RELAY_PING` arm before the peer id is read) and on a
   * BROWSER socket the same word falls through `textIsControl(text, "client")` and is dropped in silence. So this
   * is worth sending - the object stamps the page's place on every frame it hears (`spoke`), which is what keeps
   * a live tab's slot from being released as silent - and it is NOT something to ask a question with.
   *
   * `alive` BELOW IS THE ONE TO ASK. Measured 2026-11-08: a page that asked THIS word and waited
   * `LINK_PING_MS` (4 s) was told the link was dead by its own probe, on a healthy tunnel, and re-dialled - a
   * new browser socket, a `join`, a `leave`, every time a tab came back to the screen.
   */
  ping(): boolean {
    if (this.conn === null) return false;
    // THE WRITE'S OWN ANSWER, because a refused write leaves nothing to ask on one moment later: `write` has
    // already concluded the link is dead, and `true` here would be a page told its question went out on a
    // socket it did not.
    return this.sendText("ping");
  }

  /**
   * ============ ASK THE LINK WHETHER IT IS A LINK, WITH THE WORD THE EDGE'S RUNTIME ANSWERS ============
   *
   * THE QUESTION `ping` CANNOT BE ASKED WITH, and the difference is one registration on the other side:
   * `LINK_ALIVE` is answered by the edge's RUNTIME (`apps/loom-relay/object.ts` `setWebSocketAutoResponse`,
   * 2026-11-06), so a BROWSER's question is answered by the runtime itself - no object wake, no request, no code
   * path - while a browser's `ping` is answered by nothing at all.
   *
   * WHY THAT MATTERS TO A PAGE AND NOT TO A MACHINE: a machine's socket is `/device`, whose branch of
   * `webSocketMessage` answers `ping` with `pong`. A page's socket is a BROWSER, and the only control frames
   * that branch knows are the acknowledgement and the ping it drops. So the two ends of this wire look
   * symmetrical and are not, and a client that asked with `ping` was asking a question nothing was going to
   * answer.
   *
   * THE ANSWER IS HEARD, NOT RETURNED: `alive-ack` arrives as text, so it reaches `onRelayText`'s hearers
   * (`message`), and the caller owns the deadline. Nothing here waits.
   *
   * FALSE WHEN THERE IS NOTHING TO ASK ON: no connection is an answer in itself, and a caller that asked into one
   * would wait out a deadline to be told what it already knew.
   */
  alive(): boolean {
    if (this.conn === null) return false;
    // THE SAME ANSWER AS `ping` ABOVE, and it is why this one is a boolean a page can act on: `client/platform
    // .relay.js` treats anything but `true` as "the link is gone NOW", which after a refused write is exactly
    // what `write` has just concluded - the page learns from its own write instead of waiting out its probe.
    return this.sendText(LINK_ALIVE);
  }

  get delayMs(): number {
    return this.reconnect.delayMs;
  }

  /** Everything the caller needs to draw an honest line about the link, and nothing derived from its bytes. */
  status(): PeerStatus {
    const phase = this.phase;
    return {
      phase,
      failures: this.reconnect.failures,
      retryInMs: phase === "waiting" ? this.reconnect.delayMs : 0,
      why: this.why,
      closeCode: this.closeCode,
      closeReason: this.closeReason,
    };
  }

  /** Begin, or retry after a failure. Refused while a dial is already out or a link is live. */
  connect(): void {
    if (this.reconnect.state === "stopped") return;
    try {
      this.reconnect.dial();
    } catch (err) {
      this.note(err);
      return;
    }
    this.why = null;
    // AND THE WORDS OF THE CLOSE BEFORE IT: a dial is a new question, and a caller reading the status must not
    // be handed the previous link's sentence as if it were this dial's answer.
    this.closeCode = null;
    this.closeReason = null;
    try {
      this.transport.dial(this.url, this.protocols, this);
    } catch (err) {
      // A transport that could not even start a dial is a failed dial, not a crash: the backoff owns it.
      this.why = "this browser would not open the connection";
      this.log("dial failed: " + describe(err));
      this.closed();
    }
  }

  /** Stop for good: the person turned the phone's tunnel off. Nothing dials after this. */
  stop(): void {
    this.reconnect.stop();
    this.dropConnection();
    this.why = "stopped";
  }

  /** THE ONE THING THE CALLER'S TIMER DOES - the same job `RelayClient.tick` does, for the same reason. */
  tick(): void {
    const at = this.clock.read();
    if (this.reconnect.state === "waiting") {
      if (at - this.waitingSince >= this.reconnect.delayMs) this.connect();
      return;
    }
    this.clock.read();
    const decision = this.reconnect.keepalive();
    if (decision === "ping") {
      this.sendText("ping");
    } else if (decision === "dead") {
      this.why = "the relay went quiet";
      this.log("dead: no traffic for " + this.reconnect.idleTimeoutMs + "ms");
      this.dropConnection();
      this.closed();
    }
  }

  /**
   * A STREAM THIS END OWNS, or null when there is no handshaken link to open one on.
   *
   * NULL IS A REAL ANSWER and not an error: the caller is the tunnel, which waits for the next link rather
   * than failing a request. `whenReady()` is how it waits.
   *
   * `claim` is passed straight through to the seam, and the tunnel uses it to register an exchange BEFORE the
   * question is on the wire (see `RelayStreams.open`).
   */
  openStream(claim?: (stream: OpenedStream) => void): OpenedStream | null {
    if (!this.ready) return null;
    return this.streams?.open(claim) ?? null;
  }

  /**
   * THE NEXT HANDSHAKEN LINK. Resolves at once when there is one, and otherwise when the next arrives -
   * which is what makes a request queue survive a drop instead of failing into the page.
   */
  whenReady(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((ok) => this.readyWaiters.push(ok));
  }

  // --- PeerSocketEvents, called by the transport ------------------------------------------------------

  open(conn: PeerConnection): void {
    if (this.reconnect.state !== "dialing") {
      // A dial that finished after this end had already given up. It is not a link; let it go.
      conn.close();
      return;
    }
    this.conn = conn;
    this.reconnect.connected();
    // A NEW LINK HAS NOT BEEN ANSWERED YET, whatever the last one was told.
    this.answered = false;
    let session: Session;
    try {
      session = this.makeSession();
    } catch (err) {
      this.note(err);
      this.dropConnection();
      this.closed();
      return;
    }
    this.session = session;
    this.streams = new RelayStreams({
      role: "peer",
      seal: session,
      handler: this.handler,
      send: (message) => this.sendBytes(message),
      fail: (err) => this.linkRefused(err),
      log: this.log,
    });
    this.log("dialed: waiting for the device's hello");
  }

  message(data: Uint8Array | string): void {
    this.reconnect.received();
    if (typeof data === "string") {
      // WHAT THE RELAY SAYS IN TEXT: `notice` parses and refuses notices it does
      // not like, a `pong` is not JSON at all - it is the edge's answer to a `ping` - and the third word is
      // `{"peer":"joined"}` (2026-10-29), the relay saying this link's join was answered. A page that asked
      // hears all three (`onRelayText` above) - AFTER this end has handled it, so a hearer reads the phase the
      // text moved, and a hearer that throws cannot cut the handling short. EACH HEARER IS GUARDED ON ITS OWN:
      // one that throws must not stop the hearers after it, nor escape this method into the socket's handler.
      if (decodePeerAck(data) !== null) {
        // EVIDENCE ABOUT THE MACHINE, NOT ABOUT THIS SOCKET'S KEY: the link is not ready on it - `whenReady`
        // still waits for the hello, because nothing may be sealed before the key is made - and what it
        // moves is the phase, off `handshaking`, which is the one state a page cannot read for itself.
        this.markAnswered();
      } else {
        this.notice(data);
      }
      for (const hear of [...this.relayHearers]) {
        try {
          hear();
        } catch {
          /* that hearer's own failure: the others still hear, and the socket's handler never sees it */
        }
      }
      return;
    }
    const session = this.session;
    if (session === null) return;
    // THE RELAY'S NUMBER COMES OFF FIRST. Every binary message the relay hands this page carries four bytes in front
    // of the same payload: the relay's own count of the messages it has given this socket. NOTHING COMPARES IT ANY
    // MORE - the acknowledgement that named it is deleted (card t20261110-051705-1fd2) - but the four bytes are still
    // ON THE WIRE, because the end that writes them and this one ship on two clocks. A frame too short to hold one is
    // not a frame this end can read at all, so it is refused by CODE and the link is taken down - the same shape as a
    // tagged message the relay cannot read (`untagMessage`), read in the other direction.
    let numbered: { msg: number; body: Uint8Array };
    try {
      numbered = unnumberMessage(data);
    } catch (err) {
      this.linkRefused(err as RelayProtocolError);
      return;
    }
    // A MACHINE'S FRAME FOR THIS PEER IS THE ANSWER TOO, and this sentence is the compatibility path: a relay
    // built before 2026-10-29 never sends `{"peer":"joined"}`, and a frame from the machine is exactly what
    // its join was waiting for - the same fact, taken from the party that actually answered it. It is taken in
    // whichever order the two arrive, and only once (`markAnswered`), so an old relay and a new one produce
    // the same state and neither can move it twice.
    this.markAnswered();
    if (!session.established) {
      // THE FIRST BINARY MESSAGE IS THE HELLO, and this is the whole of the peer's handshake: there is no
      // message this end sends, and no path by which it could make the nonce instead.
      this.acceptHello(session, numbered.body);
      return;
    }
    this.streams?.frame(numbered.body);
  }

  closed(code?: number, reason?: string): void {
    // Guarded by STATE and not by conn: a dial the transport could not even start never had a connection,
    // and it is still a failure the backoff has to count.
    if (this.reconnect.state !== "live" && this.reconnect.state !== "dialing") return;
    this.conn = null;
    this.session = null;
    this.streams = null;
    // THE FAR END'S OWN WORDS, KEPT BEFORE ANY OF THEM IS TURNED INTO PROSE FOR A LOG (`why` below).
    this.closeCode = typeof code === "number" ? code : null;
    this.closeReason = typeof reason === "string" && reason.trim() !== "" ? reason : null;
    // NO MACHINE, AND THAT IS AN ANSWER RATHER THAN A FAILURE TO RETRY (card t20261022-032215-74eb). The relay
    // accepted this page's socket, then said the one thing it knows and this page cannot work out for itself:
    // there is no device here. The difference from `DEVICE_GONE_CLOSE` twenty lines down is the whole point -
    // that one is a device that will be back, and this one is a device that is not there - so the reconnect
    // STOPS rather than dialling again, and the sentence travels in `why` for the caller to act on. A client
    // page that dialled again is a page at `connecting...` over a machine nobody is running, which is the
    // complaint this code exists to answer.
    if (code === NO_DEVICE_CLOSE.code) {
      this.reconnect.stop();
      this.waitingSince = this.clock.read();
      this.why = NO_DEVICE_CLOSE.reason;
      this.onLinkLost(this.why);
      return;
    }
    // THE MACHINE IS THERE AND IS NOT ANSWERING (2026-10-29, `DEVICE_UNANSWERED_CLOSE` 4005). The relay holds a
    // LIVE socket for this device and the machine said nothing about this page's join inside `JOIN_ANSWER_MS`
    // (10 s), so neither of the sentence above is true: there IS a machine (its socket took a beat a second ago),
    // and this is not "the link dropped" either (nothing dropped - the relay hung this browser up on purpose).
    // IT STOPS LIKE THE BRANCH ABOVE, for the same mechanical reason: a dial made now would be answered with this
    // same close, so the asking belongs to the page's own window (`client/platform.relay.js` `absentStep`), which
    // redials on a cadence and ends with a press rather than silence. What differs is the fact and the words.
    if (code === DEVICE_UNANSWERED_CLOSE.code) {
      this.reconnect.stop();
      this.waitingSince = this.clock.read();
      this.why = DEVICE_UNANSWERED_CLOSE.reason;
      this.onLinkLost(this.why);
      return;
    }
    // THE DEVICE WENT AWAY AND THE RELAY SAYS SO: that is not this phone's link failing, and the machine is
    // back in a moment, so the redial is at once and is not counted. Any other close is a failure.
    // THE FOURTH TAB (2026-10-31, `TOO_MANY_SOCKETS_CLOSE` 4006, card t20261031-233723-823b). The relay accepted
    // this page's socket and then closed it with a count and a door: this machine already has its
    // `MAX_CLIENT_SOCKETS_PER_DEVICE` client sockets open, and the person can close one on the account page.
    //
    // IT STOPS LIKE THE TWO ABOVE, and for the same mechanical reason: a dial made now would be answered with this
    // same close, so the asking belongs to the page's own window (`client/platform.relay.js` `absentStep`, which
    // reads this reason as `NO_ROOM`), which redials on a slow cadence and ends with a press. THAT is what "not
    // terminal" means here - this tab is turned away, the MACHINE is fine, and a socket freed somewhere else
    // brings this one back without a reload.
    if (code === TOO_MANY_SOCKETS_CLOSE.code) {
      this.reconnect.stop();
      this.waitingSince = this.clock.read();
      this.why = TOO_MANY_SOCKETS_CLOSE.reason;
      this.onLinkLost(this.why);
      return;
    }
    // AND A TAB THE ACCOUNT PAGE DISCONNECTED (4007). It stops for the OPPOSITE reason: a person pressed
    // DISCONNECT, so a page that dialled again by itself would undo that press one round trip later. The sentence
    // is the relay's and the page quotes it (`closeStep`), and the one press that opens this tab again is the
    // person's (`closeAct` carries it).
    if (code === DISCONNECTED_CLOSE.code) {
      this.reconnect.stop();
      this.waitingSince = this.clock.read();
      this.why = DISCONNECTED_CLOSE.reason;
      this.onLinkLost(this.why);
      return;
    }
    if (code === DEVICE_GONE_CLOSE.code && this.why === null) {
      const { delayMs } = this.reconnect.redialAtOnce();
      this.waitingSince = this.clock.read();
      this.why = "the device went away";
      this.log("device gone: dialing again in " + delayMs + "ms");
      this.onLinkLost(this.why);
      return;
    }
    const { failures, delayMs } = this.reconnect.disconnected();
    this.waitingSince = this.clock.read();
    if (this.why === null) {
      this.why = code === undefined
        ? "the link dropped"
        : "socket closed: code=" + code + (reason ? " reason=" + JSON.stringify(reason) : "");
    }
    this.log("waiting " + delayMs + "ms after " + failures + " failures");
    // TOLD ONCE, AFTER the state has moved: a caller that reacts by failing its in-flight work must not be
    // able to see a link that is still half alive.
    this.onLinkLost(this.why);
  }

  // --- the handshake ---------------------------------------------------------------------------------

  private acceptHello(session: Session, bytes: Uint8Array): void {
    try {
      session.acceptHello(bytes);
    } catch (err) {
      // A hello that is not the pinned device's, or one this peer has already accepted, is not a link that
      // can be repaired: the same key and the same counter space a second time is nonce reuse, and the
      // window is the only thing standing between the relay and that. So the connection goes.
      this.why = helloWhy(err);
      this.note(err);
      this.dropConnection();
      this.closed();
      return;
    }
    this.why = null;
    this.log("handshake: the device's key is the pinned one");
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const ok of waiters) ok();
  }

  /**
   * THE JOIN WAS ANSWERED, ONCE, BY WHICHEVER OF THE TWO SAID IT FIRST.
   *
   * TWO PARTIES STATE THIS ONE FACT AND THEY ARE NOT THE SAME MESSAGE. The relay's `{"peer":"joined"}` is the
   * relay's own bookkeeping read out loud (it stops waiting for the answer the moment it forwards one); the
   * machine's first frame IS the answer. A page may not depend on their order - a relay that states the fact a
   * moment later is still a correct relay - and a page may not be told the same thing twice, so the first one
   * wins and the second is a no-op. That is the whole of "neither may double-fire a state change", and it is
   * why this is one flag and not two.
   */
  private markAnswered(): void {
    if (this.answered) return;
    this.answered = true;
    this.log("join answered");
    this.onJoined();
  }

  // --- the relay's own channel ------------------------------------------------------------------------

  /**
   * A TEXT MESSAGE IS THE RELAY TALKING, not a frame - and everything it says has already been read by the
   * time it reaches here: the answer to this end's own liveness probe (`pong`, handled by the runtime), the
   * joined ack (`decodePeerAck`, taken in `message`), and whatever is left, which is a notice.
   *
   * A NOTICE THAT CARRIES A NONCE IS REFUSED WHOLE, exactly as `client.ts` refuses it: the handshake nonce
   * is the device's, and a relay that offered one would be choosing a value this end then reuses.
   */
  private notice(text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
    if ("nonce" in (raw as Record<string, unknown>)) {
      this.why = "the relay offered a nonce, which is the device's to make";
      this.log("refused RELAY_NOTICE_NONCE (a nonce is the device's, not the relay's)");
    }
  }

  // --- the plumbing -----------------------------------------------------------------------------------

  private sendBytes(message: Uint8Array): boolean {
    if (!this.write(message)) return false;
    this.reconnect.sent();
    return true;
  }

  private sendText(text: string): boolean {
    if (!this.write(text)) return false;
    this.reconnect.sent();
    return true;
  }

  /**
   * ONE WRITE OUT, AND WHAT A FAILED ONE CONCLUDES - the conclusion `relay/dial_out.ts` `write` draws, because
   * the two ends of this wire answer one fact and must do the same thing with it (2026-11-12).
   *
   * **A REFUSED WRITE IS THE SOCKET'S DEATH, AND IT IS THE SAME DEATH `tick` CONCLUDES.** After `idleTimeoutMs`
   * of silence `tick` does `dropConnection(); closed();` and nothing else, and a write that could not be made is
   * that fact arrived at sooner: the runtime saying the socket is not open, which is the one close event a
   * half-open peer never sends. That is what this arm exists for - a browser's frame on a half-open socket
   * used to be lost in silence, and the page only found out from its own liveness probe a whole probe-window
   * later. Now the link goes here, the backoff owns the next dial, and `onLinkLost` tells the page, which
   * fails its in-flight requests instead of waiting.
   *
   * IT IS NOT RETRIED, and there is no queue and no timer behind this: a frame is a TRANSITION ("this stream
   * carries these bytes now"), the next `join` re-syncs a page against a snapshot, and a frame that did not go
   * out has no reader waiting on it. A retry would be a queue of stale sentences.
   *
   * THE LINE NAMES THE FAILURE AND NOTHING IT CARRIED: `describe` answers the error's NAME, and the frame, the
   * url and the device key never reach it. The words are `relay/dial_out.ts` `write`'s own, so one grep finds
   * both ends of the wire failing the same way.
   */
  private write(data: Uint8Array | string): boolean {
    const conn = this.conn;
    // NO CONNECTION IS NOT A DEATH and is nothing to conclude: there is no socket to be wrong about, and the
    // dial that is out owns what comes next.
    if (conn === null) return false;
    let failure: string;
    try {
      if (conn.send(data)) return true;
      failure = "the socket refused it";
    } catch (err) {
      // A TRANSPORT THAT THROWS HAS BROKEN THE CONTRACT ABOVE, and a page must not pay for it: the throw is
      // answered as the failed write it is, exactly as the machine's end answers one.
      failure = "the transport threw " + describe(err);
    }
    this.log("dead: a write failed (" + failure + "), so this link is not on it any more");
    this.dropConnection();
    this.closed();
    return false;
  }

  /** A refusal whose scope is the link: this connection is done, and the backoff owns what happens next. */
  private linkRefused(err: RelayProtocolError): void {
    this.why = refusalWhy(err);
    this.log(refusalLine(err, err.streamId));
    this.dropConnection();
    this.closed();
  }

  private dropConnection(): void {
    const conn = this.conn;
    this.conn = null;
    this.session = null;
    this.streams = null;
    if (conn !== null) conn.close();
  }

  private note(err: unknown): void {
    if (err instanceof RelayProtocolError) this.log(refusalLine(err, err.streamId));
    else this.log("refused " + describe(err));
  }
}

/**
 * A WebSocket, because a browser has one and it is the least effortful transport the design allows. A
 * browser's socket cannot set a header, so the admission token travels in the subprotocol list.
 */
export function webSocketTransport(Socket: typeof WebSocket = WebSocket): PeerTransport {
  return {
    dial(url, protocols, events) {
      let ws: WebSocket;
      try {
        ws = new Socket(url, [...protocols]);
      } catch {
        events.closed();
        return;
      }
      ws.binaryType = "arraybuffer";
      ws.onopen = () =>
        events.open({
          // THE TRANSPORT SEAM, AND WHERE A WRITE THAT CANNOT HAPPEN IS TOLD APART FROM ONE THAT CAN: the
          // browser's half of `loomdb/relay.ts` `connectionFor`, and it asks the same two questions for the
          // same MEASURED reason (Deno, 2026-11-12) - `ws.send` answers nothing, DISCARDS the bytes in silence
          // once the socket is CLOSING or CLOSED, and throws `InvalidStateError` while it is still CONNECTING.
          // So the readyState is ASKED rather than assumed, and the throw is caught, because a runtime that
          // chooses to throw must not reach the page's frame writer.
          send: (data) => {
            if (ws.readyState !== Socket.OPEN) return false;
            try {
              ws.send(data as never);
              return true;
            } catch {
              return false;
            }
          },
          close: () => ws.close(),
        });
      ws.onmessage = (event: MessageEvent) =>
        events.message(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      ws.onclose = (event: CloseEvent) => events.closed(event.code, event.reason);
      // onerror is not acted on: a failed socket is always followed by a close, and acting on both would
      // count one failure twice and double the backoff.
    },
  };
}

function helloWhy(err: unknown): string {
  if (err instanceof RelayProtocolError && err.code === "HANDSHAKE_UNPINNED") {
    return "that is not the device this phone paired with";
  }
  if (err instanceof RelayProtocolError && err.code === "HANDSHAKE_NONCE_REPLAY") {
    return "the relay replayed a hello this phone has already accepted";
  }
  return "the device's hello did not make sense";
}

function refusalWhy(err: RelayProtocolError): string {
  switch (err.code) {
    case "SESSION_TAG":
      return "the frames did not authenticate: the two ends disagree about the key";
    case "FRAME_OUT_OF_ORDER":
      return "the relay reordered or repeated a frame";
    default:
      return "the link was refused (" + err.code + ")";
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}
