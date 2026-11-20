/**
 * A WRITE THE SOCKET REFUSES MUST TEACH THE BROWSER'S LINK SOMETHING (2026-11-12).
 *
 * THE DISAGREEMENT THIS FILE CLOSES, measured the same day: `relay/dial_out.ts` `RelayConnection.send` answered
 * `boolean` - "false = it was NOT written, and the socket is not open any more" - and `DialOut.write` treated a
 * falsy answer as DEATH (drop the socket, start the ladder). `relay/peer.ts` `PeerConnection.send` still
 * declared `void`, and `PeerClient.sendBytes` threw the answer away. So a browser's frame on a half-open socket
 * was lost in silence, and the page only found out from its own liveness probe a whole probe-window later.
 *
 * THE COST WAS ALREADY PAID IN ANOTHER REPOSITORY: `loom-hq` `05a5dde`, `apps/loom-relay/tests/relay_mux_test.ts`
 * - the rig's fake transport answered `undefined`, which under the shared contract means "refused", so the
 * machine killed its own link on frame #1 and SEVEN TESTS WERE RED. The fake's type was `send(data: never): void`
 * and that is why it type-checked: TypeScript accepts a boolean-returning function wherever `void` is declared,
 * and reads nothing at all from the function that returns nothing. The type did not lie; the DECLARATION was
 * vague enough to be satisfied by silence.
 *
 * WHAT THE TWO ENDS NOW SHARE, word for word:
 *   · `send(data): boolean` — `true` only if the bytes went out, `false` if the socket is not open any more, and
 *     an implementation NEVER throws for a write it could not make;
 *   · the conclusion: a `false` is the socket's DEATH - `dropConnection(); closed();` - which is the same two
 *     calls `relay/dial_out.ts` `write` makes and the same two `tick` makes after `idleTimeoutMs` of silence;
 *   · and NOT a retry: no queue, no timer, the frame is lost, and the next `join` re-syncs the page.
 *
 * FOUR TESTS, because the fact has four faces and each can rot on its own:
 *   1. THE FRAME'S PATH, through the real fixture: a stream's frame is written, then the pipe starts refusing,
 *      and the link concludes death - one log line, one `onLinkLost`, the socket closed, the frame NOT re-sent,
 *      and the backoff dialling again on the next tick.
 *   2. THE CALLER'S ANSWER: `alive()` - which is `write` and nothing else - answers `false`, so a page learns
 *      from its own write instead of waiting for its probe. `client/platform.relay.js` already reads anything
 *      but `true` as "the link is gone now", which is exactly what has just been concluded.
 *   3. THE FAKE THAT ANSWERS NOTHING: `loom-hq` `05a5dde` in one class. `undefined` is not "probably fine", it
 *      is a refused write, and this test states the rule that made that rig red rather than silently broken.
 *   4. THE SEAM: `webSocketTransport` over a socket that is CLOSED and over one that THROWS, because that
 *      translation is the only place a real WebSocket becomes an answer - and it is the browser's half of
 *      `loombot/relay.ts` `connectionFor`.
 *
 * WHAT THE MUTANTS PROVE, each run by hand on 2026-11-12 and written into the report:
 *   · an implementation that returns NOTHING fails `deno check` - `TS2322`, "Type 'boolean | undefined' is
 *     not assignable to type 'boolean'", with the interface's own declaration named as the expected type. That
 *     is the loom-hq fake: on the old `void` declaration it type-checked, and now it cannot.
 *   · `void` back on `PeerConnection.send` while `PeerClient.write` reads it fails too - `TS1345`, "An
 *     expression of type 'void' cannot be tested for truthiness". THE DECLARATION AND THE READER ARE ONE
 *     FIX: `void` slips through exactly as long as nobody reads the answer, which is the whole history of this
 *     card.
 *   · the mutant NEITHER gate catches, named because it is the shape that would come back: a `sendBytes` that
 *     keeps the declaration, writes, and THROWS THE ANSWER AWAY. `deno check` is green - ignoring a return is
 *     legal - and only test 1 is red. That is why the test and the declaration had to land together.
 */
import { assert, assertEquals } from "@std/assert";
import {
  PeerClient,
  type PeerConnection,
  peerSessions,
  type PeerSocketEvents,
  type PeerTransport,
  webSocketTransport,
} from "../relay/peer.ts";
import { browserAead, browserKeyFromTranscript } from "../relay/peer_crypto.ts";
import { ADMISSION, DEVICE_KEY, PEER_URL, peerRig, SILENT } from "./fixtures/relay_peer_fakes.ts";

/** The one line `write` says, in the words `relay/dial_out.ts` `write` uses, so one grep finds both ends. */
const failedLines = (logs: string[]): string[] =>
  logs.filter((one) => one.includes("a write failed"));

/**
 * THE FRAME'S PATH, and the whole of the card: a frame that could not be written takes the link down.
 *
 * WOULD BREAK, and each was checked by breaking it:
 *   · `sendBytes` discarding the answer (the old code): the frame is dropped, the socket is KEPT, no dial goes
 *     out, `state` stays `live` and every assertion after the refusal is red.
 *   · `write` concluding without dropping: `state` stays `live`, the next `tick` writes again into the same dead
 *     socket, and `failures` never moves.
 *   · `write` re-sending the frame: `fromPeer` grows by a second copy after the refusal.
 *   · the line going anywhere but the log: `failedLines` is empty.
 */
Deno.test("peer: a refused write concludes the link is dead - one line, one onLinkLost, a redial, no retry", () => {
  const lost: string[] = [];
  const r = peerRig({ onLinkLost: (why) => lost.push(why) });
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  assertEquals(r.client.ready, true, "the handshake is in, so a frame has somewhere to go");

  // THE POSITIVE CONTROL: this socket takes bytes, so what follows cannot be a link that never had one. The
  // stream's own `open` frame is on the wire before the first `write`, which is why the count is taken here.
  const stream = r.client.openStream();
  assert(stream !== null, "a handshaken link opens a stream");
  const wrote = r.pipe.fromPeer.length;
  stream.write(new Uint8Array([1, 2, 3]));
  assertEquals(r.pipe.fromPeer.length, wrote + 1, "the frame went out on this socket");
  assertEquals(r.client.state, "live", "and the link is live on it");
  assertEquals(lost.length, 0, "nothing has concluded anything yet");
  assertEquals(failedLines(r.logs).length, 0, "and nothing has been said about a failure");

  // (1) THE SOCKET REFUSES THE WRITE - the half-open case: the relay still holds a link this end cannot write on.
  r.pipe.refuseWrites = true;
  const before = r.pipe.fromPeer.length;
  stream.write(new Uint8Array([4, 5, 6]));
  assertEquals(r.pipe.fromPeer.length, before, "the frame did NOT go out");
  assertEquals(r.client.state, "waiting", "and the link is not on that socket any more");
  assertEquals(r.client.ready, false, "nothing may be sealed on it either");
  assertEquals(r.client.failures, 1, "counted once, by the backoff");
  assertEquals(lost, ["the link dropped"], "the page is told ONCE, and only once");
  assertEquals(r.pipe.closed, true, "the dead socket was closed");
  const said = failedLines(r.logs);
  assertEquals(said.length, 1, "one line: " + JSON.stringify(said));
  assert(said[0].includes("the socket refused it"), "and it names the refusal: " + said[0]);

  // (2) NOT A RETRY AND NOT A QUEUE: the next tick is the BACKOFF's dial, and the frame that did not go out is
  // not offered to the new socket. The next `join` re-syncs the page; a lost frame has no reader waiting on it.
  r.tick(1000);
  assertEquals(r.pipe.dials.length, 2, "the backoff dialled again - the ladder, not a retry loop");
  r.pipe.refuseWrites = false;
  r.pipe.open();
  r.device().attach();
  assertEquals(r.client.state, "live", "and the new socket is a link");
  assertEquals(
    r.pipe.fromPeer.length,
    before,
    "the refused frame was NOT re-sent: it is lost, by design",
  );
  assertEquals(lost.length, 1, "and no second conclusion was reported for one death");

  // (3) THE NEW LINK WRITES, which is what says the conclusion was about the OLD socket and not about writes.
  const again = r.client.openStream();
  assert(again !== null, "the new link opens a stream");
  const reopened = r.pipe.fromPeer.length;
  again.write(new Uint8Array([7]));
  assertEquals(r.pipe.fromPeer.length, reopened + 1, "a frame goes out again");
  assertEquals(r.client.state, "live", "and the link stays live");
});

/**
 * THE CALLER'S ANSWER, and the half of the card that is a boolean: `alive()` is `sendText` and nothing else, so
 * its answer IS the write's answer. A page that gets `false` here has been told what `client/platform.relay.js`
 * already acts on - anything but `true` is "the link is gone now".
 *
 * WOULD BREAK: `alive()` returning `true` whenever a connection object existed (the shape before this change),
 * which is a page told its question went out on a socket it did not.
 */
Deno.test("peer: the caller's own write answers false, and that answer is the link's death", () => {
  const lost: string[] = [];
  const r = peerRig({ onLinkLost: (why) => lost.push(why) });
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  assertEquals(r.client.ready, true, "the link is handshaken");

  r.pipe.refuseWrites = true;
  assertEquals(r.client.alive(), false, "the caller is told the write did not happen");
  assertEquals(r.client.state, "waiting", "and the link is concluded dead, not retried");
  assertEquals(r.client.failures, 1, "one failure, with the backoff's next rung");
  assertEquals(lost.length, 1, "the page is told");
  assertEquals(r.pipe.closed, true, "the socket was given up");
  // AND THE SECOND ASK IS THE ABSENCE, not a second failure: there is no connection to ask on.
  assertEquals(r.client.alive(), false, "no link, nothing to ask: the same answer, at once");
  assertEquals(r.client.failures, 1, "and it did not count a second one");
});

/**
 * THE FAKE THAT ANSWERS NOTHING - `loom-hq` `05a5dde` in one class, and the reason this card exists.
 *
 * A fake whose `send` body falls off the end returns `undefined`. Under the shared contract that is "refused",
 * so the machine killed its own link on frame #1 and seven tests went red in the other repository. THIS TEST
 * STATES THE RULE that made them red: silence is a refusal, and a rig that says nothing about a write is a rig
 * that has said the socket is dead. A fake that means "it went out" must say `true`.
 */
Deno.test("peer: a transport that answers NOTHING is read as a refused write - the loom-hq trap, pinned", () => {
  const lost: string[] = [];
  const conn = new SilentConn();
  let dials = 0;
  const transport: PeerTransport = {
    dial(_url: string, _protocols: readonly string[], events: PeerSocketEvents) {
      dials += 1;
      events.open(conn);
    },
  };
  const client = new PeerClient({
    url: PEER_URL,
    transport,
    protocols: ADMISSION.protocols,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: DEVICE_KEY,
    }),
    handler: SILENT,
    onLinkLost: (why) => lost.push(why),
  });
  client.connect();
  assertEquals(dials, 1, "the dial went out");
  assertEquals(client.state, "live", "and as far as this end knows the socket is open");
  assertEquals(
    client.alive(),
    false,
    "an answer of `undefined` is NOT 'probably fine': the contract has no third state",
  );
  assertEquals(client.state, "waiting", "so the link is concluded dead");
  assertEquals(conn.closed, 1, "the socket is given up rather than kept");
  assertEquals(lost.length, 1, "and the page is told once");
});

/** The `loom-hq` fake, written down: a `boolean` member whose body returns nothing. The cast is the test's. */
class SilentConn implements PeerConnection {
  closed = 0;
  send(_data: Uint8Array | string): boolean {
    // `boolean` is a compile-time claim and nothing at runtime, which is how a fake that answers nothing
    // type-checked in the other repository while meaning "refused" to the end that read it.
    return undefined as unknown as boolean;
  }
  close(): void {
    this.closed += 1;
  }
}

/**
 * THE SEAM'S HALF, which tests 1-3 cannot reach: they hand the link a connection that refuses, and this is the
 * wrapper that turns a real WebSocket's SILENCE or THROW into an answer - the browser's half of
 * `loombot/relay.ts` `connectionFor`, and it asks the same two questions for the same measured reason.
 *
 * WOULD BREAK: dropping the `readyState` check (a CLOSED socket answers `true` and the bytes go to a runtime
 * that discards them in silence - the write "succeeds" and the frame is lost with nobody told), or dropping the
 * try/catch (the `InvalidStateError` of a CONNECTING socket escapes into the page's frame writer).
 */
Deno.test("the peer's transport seam: a closed socket and a socket that throws are answers, never throws", () => {
  const seen: PeerConnection[] = [];
  webSocketTransport(StubSocket as unknown as typeof WebSocket).dial(
    PEER_URL,
    ADMISSION.protocols,
    { open: (conn) => seen.push(conn), message() {}, closed() {} },
  );
  const socket = StubSocket.made[StubSocket.made.length - 1];
  socket.onopen?.();
  assertEquals(seen.length, 1, "the seam hands the connection over on open");
  const conn = seen[0];
  assertEquals(conn.send("open"), true, "an OPEN socket takes the bytes");
  assertEquals(socket.sent, ["open"], "and they are on it");

  socket.readyState = StubSocket.CLOSED;
  assertEquals(conn.send("after-close"), false, "a CLOSED socket answers false");
  assertEquals(
    socket.sent,
    ["open"],
    "and NOTHING is handed to the runtime, which would discard it in silence",
  );

  socket.readyState = StubSocket.OPEN;
  socket.failure = new TypeError("send on a socket the relay has dropped");
  assertEquals(conn.send("throws"), false, "a throw is answered as a failed write");
  assertEquals(socket.sent, ["open"], "with nothing more on the wire");
  conn.close();
  assertEquals(socket.closed, 1, "and the seam closes the socket it was given");
});

/** A WebSocket, as the seam's test needs it: a readyState the test sets, a `send` that records or throws. */
class StubSocket {
  /** THE INSTANCES THE TRANSPORT MADE: `dial` constructs the socket itself, so the test has to find it. */
  static readonly made: StubSocket[] = [];
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = StubSocket.OPEN;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly sent: (string | Uint8Array)[] = [];
  closed = 0;
  failure: unknown = null;
  constructor() {
    StubSocket.made.push(this);
  }
  send(data: string | Uint8Array): void {
    if (this.failure !== null) throw this.failure;
    this.sent.push(data);
  }
  close(): void {
    this.closed += 1;
    this.readyState = StubSocket.CLOSED;
  }
}

/** The seam opens the connection on the socket's own `onopen`, which this rig fires by hand. */
Deno.test("the peer's transport seam: nothing is handed over before the socket opens", () => {
  let opened = 0;
  webSocketTransport(StubSocket as unknown as typeof WebSocket).dial(
    PEER_URL,
    ADMISSION.protocols,
    {
      open() {
        opened += 1;
      },
      message() {},
      closed() {},
    },
  );
  const socket = StubSocket.made[StubSocket.made.length - 1];
  assertEquals(opened, 0, "a socket that has not opened is not a connection");
  socket.onopen?.();
  assertEquals(opened, 1, "and the socket's open is what hands it over");
});
