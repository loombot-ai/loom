// THE DIAL-OUT: loomd's connection TO the relay, and the whole of loomd's side of it.
//
// THE SHAPE, from `loom-hq/docs/relay.md` 2: loomd dials OUT and holds one connection open, so it needs no public
// IP and no inbound port; the relay forwards frames from a phone down the connection that is already there.
// The device is reached at the relay's one host with its id in the path (`loom-hq/apps/loom-relay/routing.ts`), and
// that address is a config value (`relay.url`); the relay sends this end no name.
//
// ONE CONNECTION, MANY SESSIONS (`loom-hq/docs/relay-multiplex.md`). The connection is the device's and outlives
// every browser; each browser that looks at this machine is a SESSION on it, with its own hello, key and
// counters, told apart by a tag the relay puts in front of its messages. A session starts when the relay
// says a browser joined and ends when it says the browser left, when this end refuses one of its frames
// (then only that browser is dropped), or when the connection goes - the one thing that ends them all.
// Nothing about a browser's coming or going touches the connection or the backoff, so there is no "reset"
// close and no failure to count for one.
//
// NOT HERE: any reading of what a session carries. The tag is stripped and the rest goes to that session's
// own `RelayStreams`; a tag naming nobody, or too short to be one, is logged by name and the message is
// dropped - a relay that misaddresses a message is not a reason to lose every browser's session.
//
// NOTHING HERE TOUCHES TIME OR A SOCKET. `Reconnect` already models dial/live/waiting, the backoff and the
// heartbeat, and it is driven the same way here: a clock is injected, `tick()` asks what to do now, and the
// caller owns the interval. That is what lets the tests below prove a relay restart, a half-open socket and
// a clock that jumps WITHOUT any of them sleeping - each is a sequence of `tick()` calls against a clock
// the test moves by hand.
//
// THE CLOCK IS MONOTONIC ON PURPOSE. Liveness is concluded from TRAFFIC, and `Date.now()` is a number that
// can move backwards under NTP or forwards when a laptop wakes; either would make silence look like
// activity or activity look like silence. So the raw clock is passed through a guard that counts at most
// one heartbeat per step, and that guard - not the wall clock - is what `Reconnect` reads.
//
// WHAT IS NEVER LOGGED: a device id, a key, a nonce and a payload. The log is built only from a code, a
// scope, a stream id and a count, and the test that guards it feeds all four through a link and asserts no
// one of them appears in a line.
import { GuardedClock } from "./clock.ts";
import {
  type ConnectionState,
  decodePeerControl,
  DEVICE_REPLACED_CLOSE,
  encodeNotifyFrame,
  encodePeerControl,
  HEARTBEAT_MS,
  MAX_CLIENT_SOCKETS_PER_DEVICE,
  type NotifyAsk,
  Reconnect,
  RelayProtocolError,
  tagMessage,
  untagMessage,
} from "./protocol.ts";
import type { DeviceSession } from "./device.ts";
import { refusalLine, RelayStreams, type SessionHandler } from "./stream.ts";

/**
 * THE RELAY'S OWN CODE FOR "A NEWER CONNECTION TOOK THIS DEVICE'S SLOT", AND THE ONE CLOSE THIS END PARKS ON.
 *
 * A relay holds ONE slot per device, and a device id is derived from the KEY (`deviceIdOfKey`), so two
 * loomds sharing one device key take each other's place: whoever dials last owns the slot, and the one that
 * was there is closed with `DEVICE_REPLACED_CLOSE`. That is the one failure the port cannot prevent - two
 * loomds on DIFFERENT ports in ONE workdir still share the key - and the close is the whole of the
 * notification (`closed` below acts on it).
 *
 * IT IS THE CODE AND NOT THE SENTENCE (2026-10-29), AND SINCE 2026-10-30 IT IS THE CODE ALONE. This used to be
 * `1000` plus an English sentence, compared character for character by `closed`, so one edited word in a
 * sentence nobody had thought of as an interface turned the park into an infinite mutual eviction: measured,
 * two dials on one key and seven dials each in sixty seconds once the sentence ended in a full stop. `1000`
 * also means "normal closure", which says nothing. The reason still travels - a person reads a log - and
 * NOTHING ON THIS END COMPARES IT: `1000` carrying the old sentence, or any other, is waited out and dialled
 * again exactly like any other ordinary end.
 *
 * THE DEPLOY WINDOW IS GONE (Xiaohu, 2026-10-30: one machine, restarted whenever it is asked). There used to
 * be a second arm here for the `1000` + sentence a relay deployed before 2026-10-29 still sends - a relay and
 * a machine cannot be updated at the same instant - and with no installed machine older than the code, the
 * arm protects nothing and is deleted.

/** One open connection, as this end uses it. The caller owns the socket underneath. */
export interface RelayConnection {
  /** One message: bytes are a frame, text is the relay's own channel. */
  send(data: Uint8Array | string): void;
  close(): void;
}

/** How a transport reports what a socket did. The client is the implementation of all three. */
export interface RelaySocketEvents {
  open(conn: RelayConnection): void;
  message(data: Uint8Array | string): void;
  /**
   * The socket ended, AND THE CLOSE CODE COMES WITH IT.
   *
   * The code is the only thing that says WHY a link went away, and not carrying it made a reconnect loop
   * unreadable: 1006 is an abnormal end with no close frame at all (the socket died underneath us), 1001
   * is the far end saying it is going away - which is exactly what this relay sends when a second socket
   * of a role replaces this one - and 1000 would be an orderly goodbye. Without it the only line was
   * "waiting 345ms after 1 failures", and that sentence cannot tell a dead network from a device the
   * relay has just evicted. Both arguments are optional because a dial that never opened has no code.
   */
  closed(code?: number, reason?: string): void;
}

/**
 * HOW THE LINK IS MADE. A WebSocket in loomd, a scripted pipe in a test, and this file knows neither: it
 * calls `dial` once per attempt and is told what happened.
 *
 * `protocols` is what the dial must OFFER in Sec-WebSocket-Protocol: the relay's wire and the token that
 * admits this device (`admissionProtocols`). A socket that offered any fails its handshake if the answer
 * does not echo one - so the transport passes the list on as it is and does not decide it.
 */
export interface RelayTransport {
  dial(url: string, protocols: readonly string[], events: RelaySocketEvents): void;
}

export interface DialOutOptions {
  /** Where the relay is, from the machine config. Never a flag and never a default. */
  url: string;
  transport: RelayTransport;
  /**
   * What every dial offers, computed once by the caller: it comes from the device's key, which does not
   * change while this process runs, and working it out is asynchronous where `connect` is not. A redial
   * offers exactly the same list.
   */
  protocols: readonly string[];
  /** One session per BROWSER: a fresh nonce, a fresh key, counters from zero. */
  session: () => DeviceSession;
  /**
   * What serves one browser's streams. Called once per session and given that browser's id: stream ids
   * start again in every session, so a handler that keeps state by stream id cannot be shared.
   */
  handler: (peerId: number) => SessionHandler;
  log?: (line: string) => void;
  now?: () => number;
  random?: () => number;
  baseMs?: number;
  maxMs?: number;
  stableMs?: number;
  heartbeatMs?: number;
  idleTimeoutMs?: number;
}

/** One browser's session on the connection: its streams, and how it ends. */
interface PeerSession {
  readonly streams: RelayStreams;
  /** Stops it writing and cancels what its handler is still serving. */
  end(): void;
}

export class DialOut implements RelaySocketEvents {
  private readonly url: string;
  private readonly transport: RelayTransport;
  private protocols: readonly string[];
  private readonly makeSession: () => DeviceSession;
  private readonly makeHandler: (peerId: number) => SessionHandler;
  private readonly log: (line: string) => void;
  private readonly reconnect: Reconnect;
  /** THE GUARDED CLOCK, now shared with the phone's own client (relay/clock.ts). */
  private readonly clock: GuardedClock;
  private conn: RelayConnection | null = null;
  /** The live sessions, by the id the relay gave the browser. Empty whenever there is no connection. */
  private readonly sessions = new Map<number, PeerSession>();
  private waitingSince = 0;

  constructor(opts: DialOutOptions) {
    this.url = opts.url;
    this.transport = opts.transport;
    this.protocols = [...opts.protocols];
    this.makeSession = opts.session;
    this.makeHandler = opts.handler;
    this.log = opts.log ?? (() => {});
    const heartbeatMs = opts.heartbeatMs ?? undefined;
    // The cap on a forward step is one heartbeat, which is what stops a wake from sleep reading as three
    // missed ones - so the heartbeat decides it, and Reconnect is handed the guarded time.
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

  get state(): ConnectionState {
    return this.reconnect.state;
  }

  /** How many dials in a row have failed. Zero once one has stayed up. */
  get failures(): number {
    return this.reconnect.failures;
  }

  /** How long the caller's next dial should wait. Meaningful in the `waiting` state. */
  get delayMs(): number {
    return this.reconnect.delayMs;
  }

  /** How many browsers have a session on the connection right now. */
  get peers(): number {
    return this.sessions.size;
  }

  /**
   * WHAT THE NEXT DIAL OFFERS, REPLACED (2026-10-19, card t20261019-030658-bf89).
   *
   * The list this was built with has two halves and they do not age the same way: the admission token is
   * derived from a key that does not change while this process runs, while THE LEASE INSIDE IT IS A SIGNED
   * STATEMENT WITH AN `exp` IN IT. So a link that outlives its lease must be able to hand over a newer wire -
   * otherwise every redial after that instant offers one the relay refuses, forever, in a log line that names
   * no reason (`loomd/relay.ts` `ask` is what renews it; this is what puts the newer wire on the next dial).
   *
   * A DIAL ALREADY OUT KEEPS THE LIST IT OFFERED: the handshake is the transport's business and this only
   * changes what the NEXT one is given. That is what makes it safe to call at any moment, in any state.
   */
  offer(protocols: readonly string[]): void {
    this.protocols = [...protocols];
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
    try {
      this.transport.dial(this.url, this.protocols, this);
    } catch (err) {
      // A transport that could not even start a dial is a failed dial, not a crash: the backoff owns it.
      this.log("dial failed: " + describe(err));
      this.closed();
    }
  }

  /** Stop for good: a person turned the relay off. Nothing dials after this. */
  stop(): void {
    this.reconnect.stop();
    this.dropConnection();
  }

  /**
   * THE ONE THING THE CALLER'S TIMER DOES. It advances the guarded clock, retries a waiting dial once the
   * backoff has elapsed, and asks `Reconnect` whether the link needs a ping or is already gone.
   */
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
      this.log("dead: no traffic for " + this.reconnect.idleTimeoutMs + "ms");
      this.dropConnection();
      this.closed();
    }
  }

  // --- RelaySocketEvents, called by the transport ---------------------------------------------------

  open(conn: RelayConnection): void {
    if (this.reconnect.state !== "dialing") {
      // A dial that finished after this end had already given up. It is not a link; let it go.
      conn.close();
      return;
    }
    this.conn = conn;
    this.reconnect.connected();
    // NO HELLO YET: a hello belongs to a browser, and none has been announced. The relay says `join` for
    // each one - including those already waiting for this machine - and each gets its own.
    this.log("connected");
  }

  message(data: Uint8Array | string): void {
    this.reconnect.received();
    if (typeof data === "string") {
      this.text(data);
      return;
    }
    let tagged: { peerId: number; body: Uint8Array };
    try {
      tagged = untagMessage(data);
    } catch (err) {
      this.note(err);
      return;
    }
    const session = this.sessions.get(tagged.peerId);
    if (session === undefined) {
      this.log("refused PEER_UNKNOWN (peer=" + tagged.peerId + " has no session)");
      return;
    }
    session.streams.frame(tagged.body);
  }

  closed(code?: number, reason?: string): void {
    // Guarded by STATE and not by `conn`: a dial the transport could not even start never had a
    // connection, and it is still a failure the backoff has to count.
    if (this.reconnect.state !== "live" && this.reconnect.state !== "dialing") return;
    this.conn = null;
    this.endSessions();
    // **THE ONE CLOSE THAT IS NOT A FAILURE TO WAIT OUT** (Xiaohu, 2026-10-28: "notify the first device to
    // stop before the replace, and the new loomd takes over the old one - nothing else has to happen"). The
    // relay ALREADY notifies the first device: this close IS the notification. What was wrong is that this
    // end treated it like any other close and REDIALLED, so two loomds sharing one device key took the slot
    // back from each other for ever, a backoff apart, while the log said "replaced by a newer connection"
    // until somebody read it.
    //
    // SO IT IS PARKED RATHER THAN RETRIED, and parked with `stop()` rather than by holding a flag: a stopped
    // link is one nothing dials from (`tick` does nothing, `connect` refuses), which is exactly what the
    // newer loomd needs - it owns the identity from here and nothing else has to happen. THE LOCAL SERVER
    // AND ITS SESSIONS ARE NOT TOUCHED: they are not what was replaced, and a browser on this machine is
    // still being served. This link comes back the way any link does - the panel's Sign in, or a restart -
    // and there is ONE line, because there is one thing to know.
    // THE CODE, AND NOTHING ELSE (2026-10-29, and the only arm left since 2026-10-30). `reason` is what a
    // person reads in a log; what this end decides on is the number, because a sentence is prose and prose
    // gets edited. There is no second pair: a `1000` - whatever words accompany it - is "normal closure",
    // waited out and dialled again, because a relay that restarts still has to come back.
    if (code === DEVICE_REPLACED_CLOSE.code) {
      this.log("another loomd has taken this machine's identity; this one is no longer relaying");
      this.stop();
      return;
    }

    const { failures, delayMs } = this.reconnect.disconnected();
    this.waitingSince = this.clock.read();
    this.log(
      "waiting " + delayMs + "ms after " + failures + " failures" +
        (code === undefined
          ? ""
          : " (socket closed: code=" + code + " reason=" + JSON.stringify(reason ?? "") + ")"),
    );
  }

  // --- sessions -------------------------------------------------------------------------------------

  /**
   * A BROWSER ARRIVED. It gets a session of its own - a new nonce and ephemeral, so a new key - and its
   * hello goes out first, tagged for it. Everything that can go wrong here is about THIS browser: a nonce
   * that cannot be made fresh, or more browsers than a device serves, drops that one and leaves the rest.
   */
  private join(peerId: number): void {
    const old = this.sessions.get(peerId);
    if (old !== undefined) {
      // The relay chooses ids that are unique among live browsers, so this is a leave that was lost. The
      // browser that now holds the id has never had a hello, and the old session has no one to talk to.
      this.log("refused PEER_REJOIN (peer=" + peerId + " already had a session; replaced)");
      this.endSession(peerId, old);
    }
    // ============ A FULL MAP IS THIS END'S OWN STALE MEMORY, AND IT MUST NOT REFUSE A LIVE BROWSER ============
    //
    // WHAT THIS BRANCH USED TO DO, AND WHY IT WAS THE WRONG SENTENCE (2026-11-02). It answered a third join with
    // `{"peer":"drop",id}`, and at the relay that frame means exactly one thing: "the device ended this session"
    // - a 1008, terminal, quoted to the person verbatim, with the account page offered as the only way on
    // (`relay/protocol.ts` `SESSION_ENDED` is not written there; the relay builds it at
    // `loom-hq/apps/loom-relay/object.ts` `fromDevice`, and `client/platform.relay.js` `closeStep` stops the
    // redial on it). Xiaohu hit that screen with nothing restarted and nothing wrong with the pairing: the
    // sentence claimed the session was over, and the session was fine.
    //
    // AND THE COUNT IT WAS REFUSING ON CANNOT BE TRUSTED, WHICH IS THE WHOLE ARGUMENT. This map is filled by
    // `join` and shrunk by ONE thing: the relay's `leave` (`leave()` below), a single frame written once over a
    // socket that may already be closing. A `leave` lost in that race is never repeated, so the map keeps a
    // session for a browser that no longer exists - for the life of the link - and after two such losses EVERY
    // browser is refused in the sentence that means the pairing is over. Nothing a person can press clears it:
    // a fresh tab is a fresh join, and it meets the same stale map. (The relay's count has the same shape of
    // hole on its side; that is the other half of this card and it is fixed at the edge, not here.)
    //
    // SO THE JOIN IS THE EVIDENCE, AND IT IS THE ONLY EVIDENCE THIS END NEEDS: the relay picks a fresh random id
    // per browser socket and introduces a peer once per socket (`loom-hq/apps/loom-relay/object.ts`
    // `browserArrives`), so a join that arrives when the map is full is a join for an id this map does not hold
    // - which means at least one entry in it is for a browser the relay has already finished with. The oldest
    // entry is the best evidence of which: sessions are keyed in arrival order, and the one that has been here
    // longest is the one whose browser has had the most time to vanish.
    //
    // THE PROMISE IS STILL KEPT, AND IT IS KEPT AT THE LAYER THAT CAN SEE IT: "two client sockets per machine" is
    // `MAX_CLIENT_SOCKETS_PER_DEVICE` counted off the RELAY's live sockets (`object.ts` `browserArrives`, which
    // closes a real surplus with `TOO_MANY_SOCKETS_CLOSE` 4006 - a non-terminal sentence the page keeps asking
    // through). This map is a guard against a relay that introduces more peers than that, and the guard's answer
    // to "I have no room" is to make room, never to end somebody's session.
    if (this.sessions.size >= MAX_CLIENT_SOCKETS_PER_DEVICE) {
      const oldest = this.sessions.keys().next();
      if (!oldest.done) {
        const evicted = oldest.value;
        const session = this.sessions.get(evicted);
        if (session !== undefined) {
          this.log(
            "evicted PEER_EVICT (peer=" + evicted + ", " + this.sessions.size + " sessions)",
          );
          this.endSession(evicted, session);
        }
      }
    }
    let device: DeviceSession;
    try {
      // A NONCE THAT CANNOT BE MADE FRESH IS A SESSION THIS END REFUSES. `Session.hello` refuses a nonce
      // it has used before, so an RNG stuck on one value is caught HERE rather than becoming the same key
      // and the same counter space a second time - which is the failure the window exists for.
      device = this.makeSession();
    } catch (err) {
      this.note(err);
      this.sendText(encodePeerControl({ peer: "drop", id: peerId }));
      return;
    }
    const handler = this.makeHandler(peerId);
    let live = true;
    const session: PeerSession = {
      streams: new RelayStreams({
        role: "device",
        seal: device,
        handler,
        // A session that has ended writes nothing: its door work is being cancelled, and a late answer
        // would be a message tagged for a browser that is gone.
        send: (message) => {
          if (live) this.sendBytes(tagMessage(peerId, message));
        },
        fail: () => {
          this.sendText(encodePeerControl({ peer: "drop", id: peerId }));
          this.endSession(peerId, session);
        },
        log: (line) => this.log("peer=" + peerId + " " + line),
      }),
      end: () => {
        live = false;
        handler.cancelAll();
      },
    };
    this.sessions.set(peerId, session);
    // THE DEVICE SAYS HELLO FIRST, and the hello is this browser's first message.
    this.sendBytes(tagMessage(peerId, device.hello));
    this.log("peer=" + peerId + " joined (" + this.sessions.size + " sessions)");
  }

  private leave(peerId: number): void {
    const session = this.sessions.get(peerId);
    if (session === undefined) return;
    this.endSession(peerId, session);
    this.log("peer=" + peerId + " left (" + this.sessions.size + " sessions)");
  }

  /** The session is over. Compared by identity, so a late callback cannot end the one that replaced it. */
  private endSession(peerId: number, session: PeerSession): void {
    if (this.sessions.get(peerId) !== session) return;
    this.sessions.delete(peerId);
    session.end();
  }

  /**
   * The connection is gone, and with it every session on it.
   *
   * IT SAYS HOW MANY (2026-10-28, card t20261028-192549-c4a9). This used to be silent, and that silence is
   * why a browser that arrived in the last seconds of a dying link read, from the log alone, exactly like a
   * browser the relay had never introduced: the sessions disappeared with no line at all, so 'joined' with
   * no 'left' was indistinguishable from 'the join never arrived'. The number is the one fact the card
   * needed and the code already had.
   */
  private endSessions(): void {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of all) session.end();
    if (all.length > 0) {
      this.log("the link died with " + all.length + " browser session(s) on it");
    }
  }

  // --- the relay's own channel ----------------------------------------------------------------------

  /**
   * A TEXT MESSAGE IS THE RELAY TALKING, not a frame. Two things arrive this way: an answer to this end's own
   * liveness probe, and `join` / `leave` for a browser. Anything else is left alone. `drop` is this end's word and not the relay's, so one that arrives is
   * somebody else's mistake and is ignored like any other text this end did not ask for.
   */
  private text(text: string): void {
    const control = decodePeerControl(text);
    if (control === null) {
      this.notice(text);
      return;
    }
    if (control.peer === "join") this.join(control.id);
    else if (control.peer === "leave") this.leave(control.id);
    else this.log("refused PEER_DROP_FROM_RELAY (peer=" + control.id + ")");
  }

  /**
   * THE TEXT THAT IS NOT ABOUT A BROWSER: the answer to a probe, and anything else the relay sends. None
   * of it is acted on. The relay sends this end no name, because a device's address is its `relay.url` and
   * the relay has no other name to give.
   *
   * A NOTICE THAT CARRIES A NONCE IS REFUSED WHOLE. The handshake nonce is the DEVICE's and is made here; a
   * relay that offered one would be choosing a value this end then reuses, which is the one thing the whole
   * inner layer is built to make impossible. Refusing it here is the seam keeping the property `protocol.ts`
   * proves - a value off the wire never becomes one this end uses.
   */
  private notice(text: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return;
    }
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
    const o = raw as Record<string, unknown>;
    if ("nonce" in o) {
      this.log("refused RELAY_NOTICE_NONCE (a nonce is this end's to make)");
      return;
    }
  }

  // --- the plumbing ---------------------------------------------------------------------------------

  private sendBytes(message: Uint8Array): void {
    const conn = this.conn;
    if (conn === null) return;
    conn.send(message);
    this.reconnect.sent();
  }

  /**
   * REPORT A DECIDED TRANSITION TO THE RELAY (cards t20261026-050930-1717 and t20261101-035251-6387): ONE FRAME,
   * and the whole of this machine's half of a notification.
   *
   * THE ARGUMENT IS THE INTENT AND THE WHOLE OF IT - a session id, one of three state words and the session's name,
   * which is what `encodeNotifyFrame` puts on the wire and nothing else. THE SENTENCE IS NOT SENT: the account owns
   * the table of words a banner prints, and the DEVICE is the socket the frame arrives on rather than a field, so
   * neither is this end's to send. Nothing here decides whether a notification is DUE - `loomd/notify.ts` does -
   * and nothing here decides whether it is WANTED, which is the relay's gate on its own sockets
   * (`loom-hq/apps/loom-relay/notify_gate.ts`).
   *
   * `false` WHEN THERE IS NO LINK, which is a fact the caller logs rather than retries: the person who was not
   * told about a turn that finished six and a half seconds ago is a person looking at the page they were already
   * looking at.
   */
  notify(ask: NotifyAsk): boolean {
    if (this.conn === null) return false;
    this.sendText(encodeNotifyFrame(ask));
    return true;
  }

  private sendText(text: string): void {
    const conn = this.conn;
    if (conn === null) return;
    conn.send(text);
    this.reconnect.sent();
  }

  private dropConnection(): void {
    const conn = this.conn;
    this.conn = null;
    this.endSessions();
    if (conn !== null) conn.close();
  }

  private note(err: unknown): void {
    if (err instanceof RelayProtocolError) this.log(refusalLine(err, err.streamId));
    else this.log("refused " + describe(err));
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}
