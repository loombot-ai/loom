// THE DIAL-OUT: loombot's connection TO the relay, and the whole of loombot's side of it.
//
// THE SHAPE, from `loom-hq/docs/relay.md` 2: loombot dials OUT and holds one connection open, so it needs no public
// IP and no inbound port; the relay forwards frames from a phone down the connection that is already there.
// The device is reached at the relay's one host with its id in the path (`loom-hq/apps/loom-relay/routing.ts`), and
// that address is a config value (`relay.url`); the relay sends this end no name.
//
// ONE CONNECTION, MANY SESSIONS (`loom-hq/docs/relay-multiplex.md`). The connection is the device's and outlives
// every browser; each browser that looks at this machine is a SESSION on it, with its own hello, key and
// counters, told apart by a tag the relay puts in front of its messages. A session starts when the relay
// says a browser joined and ends when it says the browser left, when one of its own frames breaks the session's
// protocol (then only that session is ended, here), or when the connection goes - the one thing that ends them
// all. THIS END NEVER ASKS THE RELAY TO CLOSE A BROWSER: it has no vocabulary for that (`drop` is deleted,
// 2026-11-03) and no basis for it - the relay counts the sockets, and a browser it introduced is live.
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
  DIAL_TIMEOUT_MS,
  HEARTBEAT_MS,
  LINK_ALIVE,
  LINK_GREETING,
  LINK_GREETING_ACK,
  LINK_PING,
  LINK_PONG,
  Reconnect,
  RelayProtocolError,
  tagMessage,
  untagMessage,
  WAKE_GAP_MS,
} from "./protocol.ts";
import type { DeviceSession } from "./device.ts";
import { refusalLine, RelayStreams, type SessionHandler } from "./stream.ts";

/**
 * HOW MANY BROWSER SESSIONS THIS END KEEPS A ROUTE FOR. A CACHE BOUND, NOT A PRODUCT LIMIT - and the
 * difference is the whole of card t20261103-162746-54c1.
 *
 * THE PRODUCT LIMIT IS THE RELAY'S AND IT IS 3 (`MAX_CLIENT_SOCKETS_PER_DEVICE`, enforced where the sockets
 * are: `apps/loom-relay/object.ts` `browserArrives` closes a real surplus with `TOO_MANY_SOCKETS_CLOSE` 4006,
 * whose sentence is retryable and whose advice - close a tab on the account page - is the only advice that can
 * work). THIS MAP COUNTS NOTHING A PERSON CHOSE: it holds one entry per peer the relay has introduced, and an
 * introduction is proof the peer existed. It is a ROUTING CACHE - id -> that tab's conversation, its keys and
 * the last send id its retry dedupe needs - and its one honest failure is being told about a browser that has
 * gone without being told it left (the relay's `leave` is one frame on a socket that may already be closing).
 *
 * SO ITS BOUND IS SET BY HOW MANY LOST `leave`s IT TAKES TO FILL, NOT BY HOW MANY BROWSERS A MACHINE SERVES.
 * 16 is five times the relay's three, and a place over: a live browser can only lose its route after FIVE
 * browsers have gone without their `leave` arriving, where the old bound of two lost the second one. It is still
 * small enough that the map is sixteen numbers and a closure each - nothing to hold - and being wrong about it
 * costs one browser's route, never a refusal: at the bound the OLDEST entry is evicted (`evictOldest`) and the
 * join proceeds.
 *
 * AND IT IS NOT A NUMBER ANYBODY CAN RAISE TO GET MORE TABS: the fourth tab is refused by the relay with 4006, and
 * no value here changes that. Raising this only makes this end remember more departed browsers.
 */
export const SESSION_CACHE_BOUND = 16;

/**
 * THE RELAY'S OWN CODE FOR "A NEWER CONNECTION TOOK THIS SERVER'S SLOT" - AND NO LONGER A REASON TO STOP.
 *
 * A relay holds ONE slot per device id, and since 2026-11-10 an id is derived from the KEY AND THE PORT
 * (`relay/admission.ts` `deviceIdOfKey`). Two loombots on one machine are therefore two servers - two ids,
 * two slots - and a close of this kind can only mean a DUPLICATE of this very server took its place (a
 * second dial of the same server, or a redial that won a race). It is exported here because the log line
 * that names it is this file's, and because the tests drive it by name; the one thing it must NOT do any
 * more is park - a parked link is the one close nothing recovers from (`closed` below says why).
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

/**
 * One open connection, as this end uses it. The caller owns the socket underneath.
 *
 * **`send` ANSWERS WHETHER THE WRITE HAPPENED, AND IT DOES NOT THROW** (2026-11-11). It used to answer
 * nothing, and a socket that threw on the way out took the process with it: the caller that matters runs on a
 * 250 ms interval (`loombot/routes.ts` `stateTick`), and an uncaught throw inside a `setInterval` callback
 * exits Deno — measured. An implementation therefore reports the write it could not make as `false`, which is
 * the transport saying the socket is not open any more; `loombot/relay.ts` `connectionFor` is the one place a
 * real WebSocket is translated into that answer. What `false` MEANS to the link — death, and not a retry — is
 * `write`'s, below.
 */
export interface RelayConnection {
  /**
   * One message: bytes are a frame, text is the relay's own channel. `false` = it was NOT written, and the
   * socket is not open any more.
   */
  send(data: Uint8Array | string): boolean;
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
 * HOW THE LINK IS MADE. A WebSocket in loombot, a scripted pipe in a test, and this file knows neither: it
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
  /** The machine's OWN liveness clock, which runs whether or not a browser is attached (`ALIVE_MS`). */
  aliveMs?: number;
  aliveTimeoutMs?: number;
  /** How long ONE dial may stay out with no answer before it is given up on (`DIAL_TIMEOUT_MS`, 30 s). */
  dialTimeoutMs?: number;
  /**
   * How long a gap between two of the CALLER's ticks has to be before it is evidence that this process itself was
   * not running (`WAKE_GAP_MS`, four probe intervals). Not a liveness number: `aliveMs` is how often the socket is
   * asked about while this process runs, and this is how much skipped time means the asking stopped.
   */
  wakeGapMs?: number;
}

/** One browser's session on the connection: its streams, and how it ends. */
interface PeerSession {
  readonly streams: RelayStreams;
  /** Stops it writing and cancels what its handler is still serving. */
  end(): void;
}

export class DialOut {
  private readonly url: string;
  private readonly transport: RelayTransport;
  private protocols: readonly string[];
  private readonly makeSession: () => DeviceSession;
  private readonly makeHandler: (peerId: number) => SessionHandler;
  private readonly log: (line: string) => void;
  private readonly reconnect: Reconnect;
  /** THE GUARDED CLOCK, now shared with the phone's own client (relay/clock.ts). */
  private readonly clock: GuardedClock;
  /**
   * THE RAW CLOCK, kept beside the guarded one.
   *
   * The guard is what every liveness question is asked of, and it is right for all of them. The one thing it
   * deliberately hides is how much real time a step covered - a wake is folded into one heartbeat so that it
   * cannot read as three missed beats - and the gap between two of the caller's own ticks is exactly that hidden
   * number. So the gap is measured on this clock, before anything folds it (`tick`).
   */
  private readonly now: () => number;
  /** The gap that means this process was not running; see `WAKE_GAP_MS`. */
  private readonly wakeGapMs: number;
  /** The one attempt nothing else has a deadline on; see `DIAL_TIMEOUT_MS`. */
  private readonly dialTimeoutMs: number;
  /** When the caller's tick last ran, on the raw clock. The first tick has nothing to be a gap from. */
  private lastTickAt: number | null = null;
  /**
   * WHICH DIAL THIS LINK IS ON, and every event carries the number of the dial it belongs to (`connect`).
   *
   * ONE DialOut LIVES FOR THE WHOLE PROCESS AND MAKES EVERY DIAL, so without a number there is nothing to say
   * WHICH SOCKET an event is about - and a socket this end has given up on reports its own end a moment later,
   * onto a link that is now somebody else's (2026-11-07: the flap after a laptop woke, where a stale socket's
   * close parked the live one and nothing dialled again). Zero means no dial is this link's.
   */
  private dials = 0;
  private dialNow = 0;
  private conn: RelayConnection | null = null;
  /**
   * THE ROUTES THIS END HOLDS, by the id the relay gave the browser - a routing cache with a bound of its own
   * (`SESSION_CACHE_BOUND`), empty whenever there is no connection. Nothing is ever refused because of its size.
   */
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
    this.now = opts.now ?? Date.now;
    this.wakeGapMs = opts.wakeGapMs ?? WAKE_GAP_MS;
    this.dialTimeoutMs = opts.dialTimeoutMs ?? DIAL_TIMEOUT_MS;

    // The cap on a forward step is one heartbeat, which is what stops a wake from sleep reading as three
    // missed ones - so the heartbeat decides it, and Reconnect is handed the guarded time. The gap between two
    // ticks is measured on `this.now`, the raw clock the caller's timer is on, and never through this guard.
    this.clock = new GuardedClock(this.now, heartbeatMs ?? HEARTBEAT_MS);
    this.reconnect = new Reconnect({
      now: () => this.clock.read(),
      random: opts.random,
      baseMs: opts.baseMs,
      maxMs: opts.maxMs,
      stableMs: opts.stableMs,
      heartbeatMs,
      aliveMs: opts.aliveMs,
      aliveTimeoutMs: opts.aliveTimeoutMs,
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

  /**
   * WHEN THE LINK ENTERED THE STATE IT IS IN, in the guarded milliseconds of this clock - what a panel prints as
   * "reconnecting since 12:04" so that a person can tell a link that is trying from one that is stuck.
   */
  get since(): number {
    return this.reconnect.since;
  }

  /**
   * HOW LONG THE CURRENT STATE HAS LASTED, on this link's own guarded clock - which is the number a caller that
   * wants to PRINT a time needs, because `since` is a monotonic counter and not an epoch. A panel subtracts this
   * from its own wall clock and gets the instant the state began; `loombot/serve.ts` is that caller.
   */
  get stateAgeMs(): number {
    return this.clock.read() - this.reconnect.since;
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
   * no reason (`loombot/relay.ts` `ask` is what renews it; this is what puts the newer wire on the next dial).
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
    // *** ONE LISTENER PER DIAL, AND IT KNOWS WHICH DIAL IT IS (2026-11-07). ***
    //
    // This used to hand the transport `this` - the whole DialOut - for every dial it ever made, and the identity
    // of the socket an event was about was then nowhere in the event: `closed(code)` says what happened, not
    // WHO it happened to. A dial this end gave up on a second ago is still a live WebSocket in the runtime until
    // it finishes closing, and its close arrives AFTER the next dial is live - so the old socket ended the new
    // link. Before 2026-11-10 that was `stop()` on a `DEVICE_REPLACED_CLOSE` - a park with nothing dialling
    // after it, which is a machine that flaps once and is then gone until somebody restarts it (the park is
    // deleted, but the rule that a close about a socket this end gave up on is not news stays). The relay has this line
    // (`object.ts` `webSocketClose`: a replaced socket's late close "means nothing"); this end did not.
    const gen = ++this.dials;
    this.dialNow = gen;
    try {
      this.transport.dial(this.url, this.protocols, {
        open: (conn) => this.open(conn, gen),
        message: (data) => this.message(data, gen),
        closed: (code, reason) => this.closed(code, reason, gen),
      });
    } catch (err) {
      // A transport that could not even start a dial is a failed dial, not a crash: the backoff owns it.
      this.log("dial failed: " + describe(err));
      this.closed(undefined, undefined, gen);
    }
  }

  /** Stop for good: a person turned the relay off. Nothing dials after this. */
  stop(): void {
    this.reconnect.stop();
    this.dropConnection();
  }

  /**
   * THE ONE THING THE CALLER'S TIMER DOES. It retries a waiting dial once the backoff has elapsed, gives up on a
   * dial that never answered, asks whether the process itself was stopped since the last call (`wokeAfter`), and
   * asks whether this socket is still there. NOTHING IS SENT ON A BEAT (2026-11-12): the machine has no
   * presence ping any more, and the reasons - and the hole that leaves - are where the branch used to be, below.
   *
   * *** THE GAP COMES FIRST, AND IT IS NOT A LIVENESS QUESTION (2026-11-07). *** A sleeping laptop runs no timer,
   * and on the way back every missed interval collapses into ONE firing - so this method, the only thing that
   * advances this link, is where a machine that was not running can be seen at all. Everything below reasons
   * about SILENCE, and the silence of a suspended process is silence that never happened: measured on the owner's
   * machine, a laptop closed for a minute left the tunnel corpse-like for the whole probe budget afterwards, and
   * the phone said his machine was not connected while nothing on it was even trying.
   */
  tick(): void {
    const skipped = this.gapSinceLastTick();
    if (skipped !== null && skipped > this.wakeGapMs) this.wokeAfter(skipped);
    const at = this.clock.read();
    if (this.reconnect.state === "waiting") {
      if (at - this.waitingSince >= this.reconnect.delayMs) this.connect();
      return;
    }
    // *** A DIAL THAT NEVER FINISHED IS A FAILED DIAL (2026-11-17, measured). *** `open` and `closed` are the
    // only two events that end a dial, and a socket that reaches the edge and whose upgrade is never answered
    // sends neither: `liveness()` answers nothing while the state is not `live`, and the retry above belongs to
    // `waiting`. Measured on real sockets against a frozen peer: the corpse was concluded at 45 s, the socket
    // taken down, the first rung waited 442 ms, the redial went out - and the link sat in `dialing` for the rest
    // of the run (104 s, not one frame, not one line) with `/apis/server` reading it as "reconnecting" and a
    // `since` that never moved again. This is the deadline the attempt never had, and it is a DEADLINE rather
    // than a poll: it is read on the tick this link already runs, once per attempt, and an attempt that lands
    // inside it costs one comparison.
    if (this.reconnect.state === "dialing" && at - this.reconnect.since >= this.dialTimeoutMs) {
      this.log(
        "dead: the dial had no answer in " + this.dialTimeoutMs +
          "ms, so this link is not waiting on it any more",
      );
      // The same conclusion every other death reaches, so the backoff, the wait and the next dial are the
      // one path: `dialNow` goes to zero with it, which is what makes the abandoned socket's late `open` a
      // dial this end has already given up on (`open` closes it) rather than a link.
      this.closed();
      return;
    }
    this.clock.read();

    // *** THE SOCKET'S OWN EXISTENCE IS ASKED ABOUT WHOEVER IS LOOKING (2026-11-06). *** This is FIRST, before
    // anything about sessions, because the failure it catches has nothing to do with a browser: a relay deploy
    // replaces the Durable Object, the peer is gone, no close frame arrives, and a socket whose peer vanished
    // raises no error, ever. Measured on a real loombot against a frozen peer with nobody attached: 160 s, not one
    // frame sent, no redial, both sockets still ESTABLISHED - and the owner's machine sat in exactly that state
    // until he restarted loombot himself.
    //
    // THE WORD IS `LINK_ALIVE` AND NOT `LINK_PING`, and the difference is the whole cost argument: the edge's
    // RUNTIME answers it (`setWebSocketAutoResponse`) without waking the object and without a billable request,
    // where a ping is answered by the object and is a wake-up. It is also what keeps the presence ask honest: a
    // `pong` that resolves it has to arrive through `webSocketMessage`, and this answer never does.
    const alive = this.reconnect.liveness();
    if (alive === "silent") {
      this.log("dead: no answer to the liveness probe for " + this.reconnect.aliveTimeoutMs + "ms");
      this.dropConnection();
      this.closed();
      return;
    }
    if (alive === "probe") this.probe();
    // *** AND THEN THERE WAS NO BEAT AT ALL (2026-11-12, owner: `删`). *** What stood here was a presence ping
    // on `HEARTBEAT_MS` while a browser was attached - one every 30 s, each one answered by the relay's OBJECT,
    // 120 durable-object requests per attached panel-hour and the largest line on the bill. It was kept on the
    // theory that its verdict would catch a dead link, and the daemon's own log measured that theory: ONE run,
    // 38 hours, 324 lines, 117 `connected` links. Of the links that died, 5 were caught by the free,
    // runtime-answered liveness probe above and 6 by the dial deadline - and NOT ONE by the beat's own verdict
    // (`dead: no traffic for <idleTimeoutMs>`, 0 occurrences in the whole log). So the beat is gone, and this
    // tick now says three things and nothing else: retry a waiting dial, give up on a dial that never answered,
    // and ask the free question about this socket's existence.
    //
    // WHAT STILL SENDS `ping`, AND WHO ANSWERS: the relay's OBJECT asks THIS machine - `apps/loom-relay/object.ts`
    // `presence()` writes `LINK_PING` on this socket at the moment a page needs to know - and this end answers
    // `LINK_PONG` in `text()` below. That is the other direction (edge to machine), it is drawn only while
    // somebody is looking, and it is untouched. The PEER end's beat (`relay/peer.ts` `tick`) is untouched too:
    // `Reconnect.keepalive()` is that end's method now, which is why it and `IDLE_TIMEOUT_MS` survive.
    //
    // `this.sessions` IS NOT PART OF THIS DELETION. The join/leave bookkeeping is still what `peers` counts,
    // what `endSessions` ends and what the cache bound evicts; it simply no longer decides whether to send.
    //
    // *** THE HOLE THIS LEAVES, WRITTEN DOWN SO NOBODY HAS TO REDISCOVER IT (owner's decision, 2026-11-12). ***
    // THE DELETED BEAT WAS THE ONLY FRAME THIS SIDE SENT THAT THE RELAY'S OBJECT ITSELF HAD TO ANSWER. The probe
    // above does not replace it: `LINK_ALIVE` is answered by the edge's RUNTIME (`setWebSocketAutoResponse`),
    // which outlives the object, so a socket whose object is gone is acked for as long as the runtime holds it -
    // measured 2026-11-17, 145 s on real sockets and 600 s on a hand clock, 41 probes, 41 acks, not one
    // transition, and `tests/relay_dial_out_test.ts` pins an hour of exactly that ("a link the edge's runtime
    // keeps answering is never redialled"). NOR DOES THE OBJECT ANNOUNCE ITSELF: the edge's `loom-new` greeting is
    // deleted too (owner, the same day - `object.ts` says why: a constructor runs on every wake out of
    // hibernation, so it made machines redial into the cold window a page draws as "no answer"). The arm in
    // `text()` below is kept for a newer edge and is INERT today.
    //
    // SO: A MACHINE WHOSE OBJECT WAS REPLACED WHILE ITS SOCKET STAYED OPEN IS NOT DETECTED BY ANYTHING FROM THIS
    // SIDE. It keeps a live state, keeps probing, keeps being answered, and WAITS FOR THE OWNER'S RESTART. The
    // tell is the machine's own log (`relay/log_file.ts`): `connected` and no `waiting` for hours is a link that
    // has concluded nothing. Accepted deliberately - the beat was the only wake-up that could have asked, and it
    // bought nothing: it was 120 billable requests an hour for a case it never once caught.
  }

  /**
   * HOW MUCH REAL TIME PASSED BETWEEN THE PREVIOUS TICK AND THIS ONE, or null on the first tick.
   *
   * THE RAW CLOCK AND NOT THE GUARDED ONE, which is the whole point: `GuardedClock` folds a forward step into at
   * most one heartbeat so that a wake cannot read as three missed beats, and that cap is right for every liveness
   * question this link asks (`relay/clock.ts` says why). It is exactly wrong for this one - the answer here is
   * "this process was not running", and the guard exists to hide how much time covered it. So the gap is taken
   * from the clock the CALLER's timer is on, before anything folds it.
   *
   * NOT `performance.now()`: on macOS the monotonic clock Deno exposes is `mach_absolute_time`, which does not
   * advance while the machine is asleep - it would report NO gap for exactly the event this is looking for. The
   * wall clock is the only clock that carries a sleep.
   */
  private gapSinceLastTick(): number | null {
    const at = this.now();
    const last = this.lastTickAt;
    this.lastTickAt = at;
    if (last === null) return null;
    return at - last;
  }

  /**
   * THE PROCESS ITSELF WAS NOT RUNNING - a closed lid, a suspended process, a kernel that froze this one for a
   * minute - and the socket cannot be trusted for it (2026-11-07, the owner's report).
   *
   * NOT "PROBABLY FINE", AND THE POINT IS THAT NOTHING HERE CAN TELL: while no code of this process ran, the relay
   * may have reaped the socket, the edge may have dropped it, or the object behind it may have been replaced by a
   * deploy. A `loom-alive` probe on the way back answers only "is something there NOW", and the death this link is
   * built to notice is a death that raises no error (`liveness`), so the honest act is the one the probe grid
   * reaches after three unanswered questions - take the socket down and dial.
   *
   * WHAT IT COSTS is why the bound is four probe intervals rather than one (`WAKE_GAP_MS`): the new socket REPLACES
   * this machine's socket at the relay, which retires every browser session on it (`DEVICE_GONE_CLOSE`), so each
   * phone re-joins. That is a second of somebody's panel, and it may only be spent on evidence a hiccup cannot
   * produce.
   *
   * AND IT IS NOT A FAILURE. The close is counted like any other (`disconnected`), which is the first rung of the
   * ladder - sub-second, never zero - and a link that had been up for `stableMs` forgets what came before, so a
   * wake is one dial rather than a climb.
   */
  private wokeAfter(skippedMs: number): void {
    if (this.reconnect.state !== "live" && this.reconnect.state !== "dialing") return;
    this.log(
      "woke: " + skippedMs +
        "ms passed between two ticks, so this process was not running and its socket " +
        "cannot be trusted",
    );
    this.dropConnection();
    this.closed();
  }

  /**
   * THE ONE FRAME A MACHINE SAYS OF ITS OWN ACCORD (2026-11-12: the presence beat that used to join it is
   * deleted). It is `LINK_ALIVE` and never `LINK_PING`: the edge's RUNTIME answers it for free, without waking
   * the object. Its own clock (`probed()`), not `sent()`: what `liveness()` must know is when the last QUESTION
   * went out, which is not the same fact as when this end last said anything to anybody. Two questions, two
   * clocks.
   */
  private probe(): void {
    if (!this.write(LINK_ALIVE)) return;
    this.reconnect.probed();
  }

  // --- the transport's events, one listener per dial (`connect`) ------------------------------------
  //
  // EVERY ONE OF THESE IS ABOUT ONE SOCKET, and the socket is named by the dial it was made for. An event from a
  // dial that is not `dialNow` is news about a socket this end has given up on, and the whole of the 2026-11-07
  // flap is what happens when it is treated as news about the link.

  private open(conn: RelayConnection, gen: number): void {
    if (gen !== this.dialNow || this.reconnect.state !== "dialing") {
      // A dial that finished after this end had already given up. It is not a link; let it go.
      conn.close();
      return;
    }
    this.conn = conn;
    this.reconnect.connected();
    // NO HELLO YET: a hello belongs to a browser, and none has been announced. The relay says `join` for
    // each one - including those already waiting for this machine - and each gets its own.
    this.log("connected");
    // *** AND THIS MACHINE ANSWERS THE GREETING IT MAY HAVE JUST CAUSED (2026-11-17). ***
    //
    // THE ORDER ON THE WIRE IS: the relay accepts this socket, the object says LINK_GREETING on it (it is
    // constructed, or it was woken by this very handshake), and THEN the 101 reaches this end. So the greeting
    // that arrives before `open` has no connection to be read on and is dropped by the `gen` guard in
    // `message` - and the one that arrives after it has already been acted on. Either way this end cannot tell
    // "a new object greeted me and I redialled" from "a new object greeted me and I was dialling anyway", and
    // the difference is one frame that would otherwise be lost.
    //
    // SO THE ANSWER IS SENT HERE, ONCE PER DIAL, UNCONDITIONALLY: LINK_GREETING_ACK. It is the machine saying
    // "I heard you and I am still the same link", it is what makes the greeting cost a new object nothing when
    // the machine was healthy all along, and NOTHING ACTS ON IT AT THE RELAY - the object sees it arrive and
    // that is the whole of its use (relay/protocol.ts LINK_GREETING_ACK). One frame per dial, and a dial is
    // not a clock: it happens when a socket was made, which is the one moment this end has something to say
    // anyway.
    // THROUGH `write`, so a socket that cannot take even this one frame is a dead socket here rather than a
    // throw in the transport's `open` event.
    this.write(LINK_GREETING_ACK);
  }

  private message(data: Uint8Array | string, gen: number): void {
    if (gen !== this.dialNow) {
      // A FRAME ON A SOCKET THIS END HAS GIVEN UP ON, and it must not stamp a clock: `received()` is the proof of
      // life the liveness rule is made of, and this is not proof about the link this end is on.
      this.log("stale: a frame from a socket this end has already given up on");
      return;
    }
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

  /**
   * A SOCKET ENDED. `gen` is the dial it belongs to, defaulting to the one this link is on because every internal
   * caller (`wokeAfter`, the death `tick` concludes) is by construction talking about the current socket.
   */
  private closed(code?: number, reason?: string, gen: number = this.dialNow): void {
    if (gen !== this.dialNow) {
      // *** A CLOSE ABOUT A SOCKET THIS END GAVE UP ON IS NOT NEWS ABOUT THIS LINK (2026-11-07). ***
      //
      // THE RELAY'S RULE, SAID HERE IN THIS END'S WORDS. A newer device socket is accepted first and every older
      // one is then hung up with `DEVICE_REPLACED_CLOSE` (`object.ts` `deviceArrives`), and the relay answers the
      // same identity question on its close path (`webSocketClose`: a replaced device socket's late close "means
      // nothing"). This end had no such arm: its own discarded socket could park it, and with 4004 that is
      // `stop()` - nothing dials after it - so a machine that flapped once stayed gone until a person restarted
      // it. The relay counts sockets; this end does not second-guess it, it only declines to be told about a
      // socket nobody is on.
      this.log(
        "stale: a close from a socket this end has already given up on" +
          (code === undefined ? "" : " (code=" + code + ")"),
      );
      return;
    }
    // Guarded by STATE and not by `conn`: a dial the transport could not even start never had a
    // connection, and it is still a failure the backoff has to count.
    if (this.reconnect.state !== "live" && this.reconnect.state !== "dialing") return;
    this.conn = null;
    // This dial's socket is gone, so no dial is this link's until the next one is made.
    this.dialNow = 0;
    this.endSessions();
    // **THE PARK IS GONE, AND THIS IS THE CLOSE IT USED TO CATCH** (2026-11-10, card t20261110-214539-c416,
    // the owner's ruling: `767f就不需要了。没有互踢之后就没必要保留这个逻辑了`).
    //
    // WHAT IT WAS: two loombots on one device key took one relay slot from each other, so the relay closed the
    // older socket with `DEVICE_REPLACED_CLOSE` and this end PARKED - `stop()`, nothing dialling, for ever -
    // because a redial took the slot back and the two evicted each other, a backoff apart (measured
    // 2026-10-28). That was the right answer to a question the identity was asking wrongly: THE ID WAS THE
    // KEY, so every server on one machine was the same device.
    //
    // WHAT REPLACED IT: a server's id is the key PLUS the port it serves on (`relay/admission.ts`
    // `deviceIdOfKey`), so two loombots on one machine are two ids, two relay slots and two Durable Objects
    // that cannot close each other's sockets. A `DEVICE_REPLACED_CLOSE` now means ONE thing - another
    // CONNECTION took this SERVER's slot (a duplicate of this very server, or a redial that won a race) - and
    // the answer to it is the answer to every other close: wait the backoff out and dial again. The relay
    // still sends it and this end still says so in one line, because a person reading a log should know why
    // the link went away; what it must not do is refuse to come back. `stop()` HERE was the one thing that
    // made a transient duplicate permanent.
    //
    // THE CODE IS STILL THE WHOLE MESSAGE (2026-10-29) and `reason` is still only prose: nothing compares a
    // sentence on this end, which `tests/relay_dial_out_test.ts` asserts over five different reasons.
    if (code === DEVICE_REPLACED_CLOSE.code) {
      this.log("another connection took this server's slot; dialling again after the wait");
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
   * A BROWSER ARRIVED. EVERY JOIN IS ACCEPTED, because the relay introduced this peer and an introduction is
   * proof that it is live at the one end that can count sockets (`SESSION_CACHE_BOUND` above says why this map
   * cannot be a second vote). The session gets a nonce and an ephemeral of its own - so a new key - and its
   * hello goes out first, tagged for it. The only thing that can fail here is building THIS session.
   */
  private join(peerId: number): void {
    const old = this.sessions.get(peerId);
    if (old !== undefined) {
      // The relay chooses ids that are unique among live browsers, so this is a leave that was lost. The
      // browser that now holds the id has never had a hello, and the old session has no one to talk to.
      this.log("refused PEER_REJOIN (peer=" + peerId + " already had a session; replaced)");
      this.endSession(peerId, old);
    }
    // AT THE BOUND, THE OLDEST ENTRY GOES FIRST - AND THE JOIN PROCEEDS EITHER WAY (2026-11-03, card
    // t20261103-162746-54c1). The entry here longest is the one whose browser has had the most time to vanish
    // without its `leave` arriving, and the arrival in hand is a browser the relay has just introduced. See
    // `SESSION_CACHE_BOUND` for why this is a cache's bound and not a limit anybody could be refused by.
    if (this.sessions.size >= SESSION_CACHE_BOUND) this.evictOldest();
    let device: DeviceSession;
    try {
      // A NONCE THAT CANNOT BE MADE FRESH IS A SESSION THIS END REFUSES. `Session.hello` refuses a nonce
      // it has used before, so an RNG stuck on one value is caught HERE rather than becoming the same key
      // and the same counter space a second time - which is the failure the window exists for.
      device = this.makeSession();
    } catch (err) {
      this.note(err);
      // NOTHING IS SAID ABOUT IT, AND THAT IS THE WHOLE OF THIS ARM NOW (2026-11-03). It used to answer a session
      // it could not build with `drop`, which the relay turned into a terminal close for that browser - a sentence
      // about the pairing, said about a machine whose RNG was stuck. A session that cannot be built has one honest
      // outcome: no hello goes out, so the relay's own join deadline closes that browser with
      // `DEVICE_UNANSWERED_CLOSE` (4005), whose words are retryable. Named here so a log reader can find it.
      this.log("refused PEER_NO_NONCE (peer=" + peerId + ", no session built)");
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
          // A FRAME THAT BROKE THIS SESSION'S PROTOCOL ENDS THIS SESSION, HERE, AND NOTHING IS SAID TO THE RELAY
          // ABOUT IT (2026-11-03). This used to send `drop`, and at the relay that frame became a terminal 1008 -
          // "the device ended this session" - put in front of a person for one browser's bad frame. There is no
          // word for this now: the session stops writing (its `send` is guarded by `live`), this browser's further
          // frames meet `PEER_UNKNOWN` below, and the relay closes it on its own liveness rules. The refusal that
          // broke it is already one log line (`log:` below), which is where this end's evidence lives.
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
   * THE MAP IS AT ITS CACHE BOUND, SO THE ENTRY THAT HAS BEEN HERE LONGEST GOES (2026-11-03). Oldest-first by
   * insertion order, because an entry's age is the only evidence this end has: the browser that joined longest
   * ago is the one whose `leave` has had the most chances to be lost, and the join that prompted this is a
   * browser the relay has just introduced. It is a routing entry, so ending it costs that browser its route and
   * nothing else - the session's own `end` cancels the door work it had in flight, which is the same pair of
   * calls a `leave` makes.
   *
   * IT IS NAMED IN THE LOG, with the peer and the size it left behind: an eviction is this end admitting it was
   * told about more browsers than it kept, and a line nobody can find is not an admission.
   */
  private evictOldest(): void {
    const oldest = this.sessions.keys().next();
    if (oldest.done) return;
    const evicted = this.sessions.get(oldest.value);
    if (evicted === undefined) return;
    this.log(
      "evicted PEER_CACHE_EVICT (peer=" + oldest.value + ", " + this.sessions.size + " sessions)",
    );
    this.endSession(oldest.value, evicted);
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
   * A TEXT MESSAGE IS THE RELAY TALKING, not a frame. THREE things arrive this way: the relay's own QUESTION
   * about this machine (answered below), `join` / `leave` for a browser, and an answer to this end's own
   * liveness probe - and the last two are the whole of the peer vocabulary (`PeerControl`), so there is no
   * fourth arm to write. A text that decodes as no control is somebody else's and is ignored like any other
   * text this end did not ask for, which is also what a `{"peer":"drop"}` from an older or stranger relay
   * becomes: not a word, and no line pretending it was one.
   *
   * *** THE QUESTION IS ANSWERED HERE, AND IT IS THE MACHINE'S HALF OF THE CARD (2026-11-04,
   * t20261104-064308-d5a4). *** The relay asks this machine whether it is there at the moment somebody needs
   * the answer (`apps/loom-relay/object.ts` `presence()` writes `LINK_PING` on this socket) and reads the
   * answer off the socket with a short budget; this is the answer. THE TWO BYTES ARE THE WIRE'S OWN and no
   * vocabulary was added for it: `relay/protocol.ts` has said since 2026-10-29 that "either end may send it
   * and either end answers it", and until today only one end did - a `ping` from the relay was ignored here,
   * so the sentence was a promise the code did not keep.
   *
   * IT GOES OUT THROUGH `sendText`, which stamps `reconnect.sent()`: an answer is traffic, so a machine that
   * has just been asked does not also ping on the beat.
   */
  private text(text: string): void {
    // *** THE GREETING IS THE ONE TEXT THAT MEANS THE LINK ITSELF IS NEW (2026-11-17). ***
    //
    // AND SINCE 2026-11-12 THE EDGE SENDS NONE (owner: `relay客户端重连挺频繁的。为什么要加greet`), so this arm is
    // inert today and the machine can no longer count on a greeting to find a replaced object - `tick()` records
    // the hole that leaves. The arm stays for an edge that sends one again.
    //
    // A NEWLY CONSTRUCTED RELAY OBJECT SAYS IT ONCE, AT CONSTRUCTION, ON THIS SOCKET. It is not a probe and it is
    // not a question: the object knows it is new, and this is the only way it can say so, because the machine's
    // own probe proves the WRONG THING - LINK_ALIVE is answered by the edge's RUNTIME, which outlives the
    // object, so after a deploy every probe is acked on a socket whose far end is a corpse (measured 2026-11-17:
    // 145 s on real sockets and 600 s on a hand clock, 41 probes, 41 acks, not one transition).
    //
    // WHAT THIS END DOES WITH IT: the link it is holding is not the link it thought, so it is not trusted any
    // more. The same conclusion the probe grid reaches after three unanswered questions - take the socket down
    // and dial - taken at once, because here the evidence is a frame rather than a silence. The redial
    // re-announces this machine to the object that just greeted it, which is the whole of the repair: the new
    // object has no attachment for this machine until one arrives, and a presence ask to it has nothing to reach.
    //
    // IT IS NOT COUNTED AS THE PRESENCE BEAT: a greeting is the relay's frame and not this machine's, so it goes
    // through dropConnection/closed (which count a failure and start the ladder) and never through sent().
    if (text === LINK_GREETING) {
      this.log("greeted: a new relay object holds this socket, so this link is not the one it was");
      this.dropConnection();
      this.closed();
      return;
    }
    // AND THIS MACHINE'S ANSWER TO IT, WHICH IS ALSO A TEXT FRAME THIS END MAY SEND AND NEVER RECEIVE: a relay
    // that echoed one back would be a relay with nothing to say, and it is ignored like any other text this end
    // did not ask for.
    if (text === LINK_GREETING_ACK) return;
    if (text === LINK_PING) {
      this.sendText(LINK_PONG);
      return;
    }
    const control = decodePeerControl(text);
    if (control === null) {
      this.notice(text);
      return;
    }
    if (control.peer === "join") this.join(control.id);
    else this.leave(control.id);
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
    if (!this.write(message)) return;
    this.reconnect.sent();
  }

  /**
   * SAY ONE SESSION'S STATE UP THE LINK (cards t20261026-050930-1717, t20261101-035251-6387 and
   * t20261104-060017-0253): ONE FRAME, and the whole of what this machine says about a session's state.
   *
   * THE ARGUMENT IS THE FRAME, ALREADY WRITTEN (`relay/protocol.ts` `encodeStateFrame`), because the same bytes
   * are handed to this machine's own pages and to this socket: a string rather than a structure is what makes
   * "one fact said once" checkable instead of a convention. Nothing here decides whether anybody should be
   * TOLD - the relay delivers a frame the machine put `notify` on (`loom-hq/apps/loom-relay/object.ts`) - and
   * nothing here decides what the state IS, which `loombot/state.ts` answered before this call.
   *
   * `false` WHEN THERE IS NO LINK — OR WHEN THE WRITE FAILED, which is the same answer because it is the same
   * fact one moment later: `write` has already concluded that the socket is dead and started the redial. Either
   * way it is a fact the caller logs rather than retries: the person who was not told about a turn that finished
   * a second ago is a person looking at the page they were already looking at.
   */
  sayState(frame: string): boolean {
    if (this.conn === null) return false;
    return this.sendText(frame);
  }

  private sendText(text: string): boolean {
    if (!this.write(text)) return false;
    this.reconnect.sent();
    return true;
  }

  /**
   * ONE WRITE OUT, AND WHAT A FAILED ONE CONCLUDES (2026-11-11).
   *
   * Every frame this end sends goes through here — the greeting's answer, the presence ping, a session's bytes,
   * a session's state — so there is one place that has to be right about a socket that will not take one.
   *
   * **A FAILED WRITE IS THE SOCKET'S DEATH, AND IT IS THE SAME DEATH `liveness()` CONCLUDES.** After three
   * unanswered probes `tick` does `dropConnection(); closed();` and nothing else, and a write that could not be
   * made is that same fact arrived at sooner: the runtime saying the socket is not open, which is the one close
   * event a half-open peer never sends. So the conclusion is the same two calls, and there is one path to "this
   * link is gone" rather than two.
   *
   * THE FRAME IS NOT RETRIED, deliberately. A state frame is a TRANSITION — the sentence "this session is busy
   * now" is false by the time a new socket is up — and the next `join` re-syncs a page anyway: a page that
   * connects is answered with a snapshot of where every session stands (`loombot/routes.ts` `stateSnapshot`),
   * so a frame that did not go out has no reader waiting on it. A retry would be a queue of stale sentences.
   *
   * THE LINE NAMES THE FAILURE AND NOTHING IT CARRIED: `describe` answers the error's NAME, and the frame, the
   * url and the device id never reach it. It is the one line a person reads afterwards to know why a phone
   * stopped hearing about their machine (`relay/log_file.ts` is where it lands).
   */
  private write(data: Uint8Array | string): boolean {
    const conn = this.conn;
    if (conn === null) return false;
    let failure: string;
    try {
      if (conn.send(data)) return true;
      failure = "the socket refused it";
    } catch (err) {
      // A TRANSPORT THAT THROWS HAS BROKEN THE CONTRACT `RelayConnection` states, and the process must not pay
      // for it: this is the arm that stands between a foreign implementation and a daemon that exits.
      failure = "the transport threw " + describe(err);
    }
    this.log("dead: a write failed (" + failure + "), so this link is not on it any more");
    this.dropConnection();
    this.closed();
    return false;
  }

  private dropConnection(): void {
    const conn = this.conn;
    this.conn = null;
    // NO DIAL IS THIS LINK'S ANY MORE: a socket given up on here can still report its own end a moment later, and
    // whatever it says is about a socket nobody is on (the `gen` guards above).
    this.dialNow = 0;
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
