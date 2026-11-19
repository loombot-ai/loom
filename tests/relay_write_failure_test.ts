/**
 * A WRITE THAT FAILS MUST TEACH THE LINK SOMETHING (2026-11-11).
 *
 * THE DEFECT THIS FILE IS ABOUT, measured: `connectionFor(ws).send` called `ws.send` with no guard, and
 * `sayState` is called from a 250 ms interval (`loombot/routes.ts` `stateTick`). An uncaught throw inside a
 * `setInterval` callback EXITS THE DENO PROCESS, so one socket that would not take a frame was one dead daemon,
 * with every agent on it — the frame was small, the loss was everything.
 *
 * THE FIX IS AT THE SEAM AND NOT IN THE TICK, because the tick is not where the fact is known: only the
 * transport can say whether the bytes went out. So `RelayConnection.send` ANSWERS, `connectionFor` is what
 * translates a WebSocket into that answer, and `DialOut.write` is what CONCLUDES from it — drop the socket and
 * start the ladder, the same two calls `liveness()` reaches after three unanswered probes.
 *
 * WHY A THROW IS THAT CONCLUSION AND NOT A RETRY: a throw is the runtime saying the socket is no longer open,
 * which is the one close event a half-open peer never sends. And a state frame is a TRANSITION — "this session
 * is busy now" is false by the time a new socket is up — so it is not re-sent; the next `join` re-syncs a page
 * with a snapshot (`loombot/routes.ts` `stateSnapshot`).
 *
 * TWO TESTS, because there are two halves and one of them is invisible from the other:
 *   1. the LINK'S half — a transport whose `send` throws, driven through `sayState`, drops the socket, redials,
 *      and says so in ONE line of the relay log (`relay/log_file.ts`, the one sink). Both ways a write can fail
 *      are driven here, because `write` has two arms and they are told apart only by their line: a transport
 *      that THROWS and one that ANSWERS false.
 *   2. the SEAM'S half — `connectionFor` over a socket that is closed, and over one that throws.
 *
 * WHAT WAS MEASURED ON THE RUNTIME (Deno, 2026-11-12), because it is why the seam asks `readyState` at all:
 * `ws.send` on a CLOSED socket THROWS NOTHING and puts nothing on the wire — it discards the bytes in silence —
 * and it throws `InvalidStateError: 'readyState' not OPEN` only while the socket is still CONNECTING. So a
 * guard that waited for a throw would wait for a case the ordinary death does not produce.
 */
import { assert, assertEquals } from "@std/assert";
import {
  DialOut,
  type RelayConnection,
  type RelaySocketEvents,
  type RelayTransport,
} from "../relay/dial_out.ts";
import { RelayLog, relaySink } from "../relay/log_file.ts";
import { LINK_GREETING_ACK } from "../relay/protocol.ts";
import { deviceSessions } from "../relay/device.ts";
import { connectionFor } from "../loombot/relay.ts";
import {
  admissionFor,
  countingBytes,
  RecordingAead,
  RIG_PORT,
  transcriptKey,
} from "./fixtures/relay_fakes.ts";

/** The rig's own liveness numbers: the same ratio as ALIVE_MS/ALIVE_TIMEOUT_MS, reached in eight ticks. */
const ALIVE = 2000;
const ALIVE_TIMEOUT = 6000;

const DEVICE_KEY = new Uint8Array(32).fill(7);
/** A real address carries two secrets on purpose: neither may reach the log by this road. */
const URL = "wss://relay.invalid/device?device=SECRET-DEVICE-ID&key=SECRET-KEY-VALUE";
const ADMISSION = await admissionFor(DEVICE_KEY, RIG_PORT);

/**
 * A CONNECTION THE TEST DRIVES BY HAND: it takes the bytes and answers `true`, or fails the way it is told to.
 *
 * The two failures are the two a `RelayConnection` can present — and they are NOT the same code path in `write`:
 * a transport that THROWS has broken the interface's own promise (a foreign implementation, or a runtime that
 * chose to throw), while one that ANSWERS `false` is doing what the interface asks (the seam, below, is that
 * one). Each gets its own line, and the test asserts which.
 */
class TestConn implements RelayConnection {
  readonly sent: (string | Uint8Array)[] = [];
  closed = 0;
  /** `null` takes everything, an `Error` is thrown at the caller, `"refuse"` answers `false`. */
  failure: Error | "refuse" | null = null;
  send(data: string | Uint8Array): boolean {
    if (this.failure === "refuse") return false;
    if (this.failure !== null) throw this.failure;
    this.sent.push(data);
    return true;
  }
  close(): void {
    this.closed++;
  }
}

/**
 * ONE DIAL PER CALL, ANSWERED WITH THE SAME CONNECTION — so every "dial went out" is a socket this test can drive
 * and no dial is left hanging in the state machine.
 */
function connTransport(conn: TestConn): RelayTransport & { readonly dials: number } {
  let dials = 0;
  return {
    get dials() {
      return dials;
    },
    dial(_url: string, _protocols: readonly string[], events: RelaySocketEvents) {
      dials++;
      events.open(conn);
    },
  };
}

/**
 * THE RUNTIME, AS THE SEAM'S TEST NEEDS IT: a readyState the test sets, a `send` that either records the bytes
 * or throws, and a close that counts. No events of its own — `connectionFor` takes a WebSocket and nothing else.
 */
class StubSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readyState = StubSocket.OPEN;
  readonly sent: (string | Uint8Array)[] = [];
  closed = 0;
  failure: unknown = null;
  send(data: string | Uint8Array): void {
    if (this.failure !== null) throw this.failure;
    this.sent.push(data);
  }
  close(): void {
    this.closed++;
    this.readyState = StubSocket.CLOSED;
  }
}

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");
const failures = (text: string): string[] =>
  lines(text).filter((one) => one.includes("a write failed"));

interface Rig {
  readonly client: DialOut;
  readonly transport: RelayTransport & { readonly dials: number };
  readonly conn: TestConn;
  readonly file: RelayLog;
  /** What the terminal got — the same text, because the sink is the production one. */
  readonly stderr: string[];
  /** Pretend time passes, one tick per second, which is the granularity the link is driven at. */
  tick(ms: number): void;
  /** The file, exactly as a person would open it. */
  text(): string;
  cleanup(): Promise<void>;
}

/** ONE DAEMON'S LINK, WRITING THIS RUN'S FILE THROUGH THE PRODUCTION SINK (`relaySink`). */
async function rig(): Promise<Rig> {
  const scope = await Deno.makeTempDir({ dir: Deno.env.get("TMPDIR") });
  const at = { ms: 0 };
  const stderr: string[] = [];
  const file = new RelayLog({
    scope,
    runId: "w7f3a1c2",
    pid: 4242,
    now: () => at.ms,
    onError: (line) => stderr.push("ERROR " + line),
  });
  const conn = new TestConn();
  const transport = connTransport(conn);
  const client = new DialOut({
    url: URL,
    transport,
    protocols: ADMISSION.protocols,
    session: deviceSessions({
      aead: new RecordingAead(),
      deriveKey: transcriptKey,
      deviceKey: DEVICE_KEY,
      port: RIG_PORT,
      random: countingBytes(),
    }),
    handler: () => ({ opened() {}, data() {}, closed() {}, reset() {}, cancelAll() {} }),
    log: relaySink(file, (line) => stderr.push(line)),
    now: () => at.ms,
    random: () => 0.5,
    baseMs: 500,
    maxMs: 4000,
    stableMs: 2000,
    heartbeatMs: 1000,
    idleTimeoutMs: 3000,
    aliveMs: ALIVE,
    aliveTimeoutMs: ALIVE_TIMEOUT,
  });
  return {
    client,
    transport,
    conn,
    file,
    stderr,
    tick(ms) {
      for (let done = 0; done < ms; done += 1000) {
        at.ms += 1000;
        client.tick();
      }
    },
    text() {
      return Deno.readTextFileSync(file.path);
    },
    async cleanup() {
      client.stop();
      file.close();
      await Deno.remove(scope, { recursive: true }).catch(() => {});
    },
  };
}

/**
 * THE LINK'S HALF: a transport whose `send` throws, driven through `sayState`.
 *
 * WOULD BREAK, and each was checked by breaking it:
 *   · `write` treating a failed send as a no-op (the frame dropped, the link kept): the link stays `live`, no
 *     dial goes out, and the first assertions after the failure go red.
 *   · `write` retrying the frame instead of concluding: the frame would appear a second time in `conn.sent`.
 *   · `write` letting the throw through (no try/catch, a transport that breaks its contract): this test does not
 *     fail an assertion, it THROWS out of `sayState` — which is the process exiting, reproduced.
 *   · the line going anywhere but the one sink: the file would hold no `a write failed` line.
 */
Deno.test("relay: a write that fails concludes the socket is dead — dropped, redialled, one line in the log", async () => {
  const r = await rig();
  try {
    r.client.connect();
    assertEquals(r.transport.dials, 1, "one dial goes out");
    assertEquals(
      r.client.state,
      "live",
      "and the link is live, so the failure below is about the SOCKET",
    );
    // THE POSITIVE CONTROL: the dial's own greeting answer was written on this connection. Without it, "the
    // write failed" below could be a link that never had a socket at all.
    assert(
      r.conn.sent.includes(LINK_GREETING_ACK),
      "the dial's own frame went out: " + JSON.stringify(r.conn.sent),
    );

    const busy = '{"peer":"state","id":"s1","state":"busy","since":1}';
    assertEquals(r.client.sayState(busy), true, "a write that works answers true");
    assert(r.conn.sent.includes(busy), "and the frame is on the socket");
    assertEquals(failures(r.text()).length, 0, "and nothing was said about a failure");

    // ① THE TRANSPORT THROWS. It is the CONNECTED connection — the one the link is on — because that is the
    // whole case: nothing about the link has said anything yet.
    r.conn.failure = new TypeError("ReadyStateError: the socket is not open");
    const before = r.conn.sent.length;
    const idle = '{"peer":"state","id":"s1","state":"idle","since":2}';
    // THIS LINE IS THE TEST: a throw escaping here is the process gone, not an assertion failed.
    const wrote = r.client.sayState(idle);
    assertEquals(wrote, false, "a write that failed answers false");
    assertEquals(r.client.state, "waiting", "and the link is not on that socket any more");
    assertEquals(r.conn.closed, 1, "the dead socket was closed");
    assertEquals(r.conn.sent.length, before, "nothing more was handed to it");
    assert(
      !r.conn.sent.includes(idle),
      "and the frame was NOT retried: a state frame is a transition",
    );

    // ONE LINE IN THE FILE A PERSON OPENS, and the same text on the terminal.
    const first = failures(r.text());
    assertEquals(first.length, 1, "the failure is ONE line: " + JSON.stringify(first));
    assert(first[0].includes("TypeError"), "naming what the runtime said: " + first[0]);
    // AND NONE OF WHAT THE FRAME CARRIED: this is the line that ends up in a file that outlives the run.
    assert(!first[0].includes("s1"), "no session id in it: " + first[0]);
    assert(!r.text().includes(idle), "nor the frame itself");
    assert(!r.text().includes("SECRET"), "nor a device id or key");
    assert(
      r.stderr.some((one) => one.includes("a write failed")),
      "and the terminal got the same line, which is the sink's order",
    );
    // THE SAME LADDER A SILENT SOCKET CLIMBS: one failure counted, the first rung of the backoff.
    assertEquals(
      lines(r.text()).filter((one) => one.includes("after 1 failures")).length,
      1,
      "counted as one failure, with the backoff's next rung: " + r.text(),
    );

    // ② THE REDIAL IS THE ONE PATH: the next tick dials, and the link is LIVE on the new socket.
    r.conn.failure = null;
    r.tick(1000);
    assertEquals(r.transport.dials, 2, "the link dials again");
    assertEquals(r.client.state, "live", "and it is live on the socket it dialled");

    // ③ THE OTHER WAY A WRITE FAILS: the transport ANSWERS false, which is what the seam does for a closed
    // socket. Same conclusion, its own word in the line.
    r.conn.failure = "refuse";
    assertEquals(r.client.sayState(idle), false, "a refused write answers false");
    assertEquals(r.client.state, "waiting", "and it is the same death");
    const both = failures(r.text());
    assertEquals(
      both.length,
      2,
      "one line per failure, not one per frame: " + JSON.stringify(both),
    );
    assertEquals(
      both.filter((one) => one.includes("the transport threw TypeError")).length,
      1,
      "the throw is named: " + JSON.stringify(both),
    );
    assertEquals(
      both.filter((one) => one.includes("the socket refused it")).length,
      1,
      "and so is the refusal: " + JSON.stringify(both),
    );
  } finally {
    await r.cleanup();
  }
});

/**
 * THE SEAM'S HALF, on its own, because the test above cannot reach it: it hands the link a connection that
 * throws, and this is the wrapper that turns a real WebSocket's silence or throw into an answer.
 *
 * WOULD BREAK: dropping the `readyState` check (a CLOSED socket answers `true`, and the bytes go to a runtime
 * that discards them in silence — the write "succeeds" and the frame is lost with nobody told), or dropping the
 * try/catch (the `InvalidStateError` of a CONNECTING socket escapes to its caller, and `sayState` is called
 * every 250 ms).
 */
Deno.test("the transport seam: a closed socket, and a socket that throws, are an answer and never a throw", () => {
  const socket = new StubSocket();
  const conn: RelayConnection = connectionFor(socket as unknown as WebSocket);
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
  socket.failure = new TypeError("send on a socket the peer has dropped");
  assertEquals(conn.send("throws"), false, "a throw is answered as a failed write");
  assertEquals(socket.sent, ["open"], "with nothing more on the wire");
  conn.close();
  assertEquals(socket.closed, 1, "and the seam closes the socket it was given");
});
