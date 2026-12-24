/**
 * THE RELAY CLIENT'S OWN LINK - `relay/peer/client.ts`, WHICH HAD NO TEST IN THIS REPOSITORY AT ALL until this
 * file (the only one was loom-hq's `relay_client_transport_test.ts`, in the other repo). That absence is
 * finding 9 of card t20261020-191350-4a16: this file chooses its own liveness numbers - a 30-second heartbeat
 * and a 75-second idle timeout, against the wire's `HEARTBEAT_MS` and `IDLE_TIMEOUT_MS` (90_000) - and with no
 * test under the file, "these numbers disagree" is an untested behaviour change rather than a decision.
 *
 * WHAT THE TESTS BELOW PIN, in the order they matter:
 *
 *   1. the paths and the credential - the relay's own socket path, with the CLIENT lease offered on the
 *      handshake, reaching a real handshaken link (the rig is the phone's own: a real `DeviceEnd` over
 *      `Pipe` from `tests/fixtures/relay_peer_fakes.ts`, and no socket anywhere);
 *   2. THE CLIENT'S PATIENCE IS ITS OWN NUMBER, and it is not the wire's - the assertion that fails if someone
 *      aligns the two without deciding (which is why the reason is written in `relay/peer/client.ts`);
 *   3. THE IDLE TIMEOUT MEASURES THE RELAY, NOT THE MACHINE. The edge answers every `ping` with `pong` in its
 *      own runtime (`loom-hq/apps/loom-relay/object.ts` property 2, `setWebSocketAutoResponse`, registered on
 *      the object's state so it applies to the browser's socket too), and `PeerClient.message` counts ANY
 *      message as inbound - so a pong from the relay is what keeps both ends alive, and neither end's patience
 *      is a statement about the machine it is paired with.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { newLeaseKey, signClientLease } from "../relay/lease_issue.ts";
import { clientSocketUrl, leaseFacts, LoomClient } from "../relay/peer/client.ts";
import {
  CLIENT_SOCKET_PATH,
  HEARTBEAT_MS,
  IDLE_TIMEOUT_MS,
  LINK_PING,
  PEER_TAG_PREFIX,
} from "../relay/protocol.ts";
import { countingBytes } from "./fixtures/relay_fakes.ts";
import { ADMISSION, DeviceEnd, Pipe, SILENT } from "./fixtures/relay_peer_fakes.ts";
import { joinedPage, leaseKeyFor } from "./fixtures/relay_page_rig.ts";

/** The relay's own name, which is also where this client's page is served from. */
const ORIGIN = "https://relay.test";

/**
 * THE CLIENT'S PATIENCE, AS `relay/peer/client.ts` CHOOSES IT, written here as a number rather than imported:
 * the point of these tests is which number the FILE carries, and an import would follow a change to it instead
 * of refusing one.
 *
 * IT MOVED 75_000 -> 60_000 ON 2026-10-28 (finding R7 of `docs/relay-review-2026-10-28.md`) because 75_000 was
 * 2.5 heartbeats and on no grid. The file now DERIVES it - `HEARTBEAT_MS * 2` - and this literal is what
 * refuses a derivation that no longer comes out at two beats. 60_000 is the 15 seconds a page gives up sooner.
 */
const CLIENT_IDLE_MS = 60_000;

/**
 * ONE CLIENT, ITS PIPE, AND A CLOCK THE TEST MOVES. The device is the fixture's real far end, so the hello -
 * and therefore "the link is ready" - is the protocol's own rather than this file's idea of it.
 */
async function clientRig(opts: { idleTimeoutMs?: number; peerTag?: string } = {}) {
  const pipe = new Pipe();
  const logs: string[] = [];
  const phases: string[] = [];
  let at = 0;
  const lease = await signClientLease((await newLeaseKey()).jwk, {
    account: "rig",
    deviceId: ADMISSION.id,
    exp: 3_600_000,
  });
  const client = new LoomClient({
    lease,
    origin: ORIGIN,
    transport: pipe,
    now: () => at,
    log: (line) => logs.push(line),
    onStatus: (status) => phases.push(status.phase),
    ...(opts.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: opts.idleTimeoutMs }),
    ...(opts.peerTag === undefined ? {} : { peerTag: opts.peerTag }),
  });
  const device = new DeviceEnd(pipe, SILENT, countingBytes());
  return {
    client,
    device,
    lease,
    logs,
    phases,
    pipe,
    /** Silence, one tick per second, exactly as the page's own timer drives it. */
    quiet(ms: number) {
      for (let done = 0; done < ms; done += 1000) {
        at += 1000;
        client.tick();
      }
    },
  };
}

Deno.test("client: it dials the relay's own path, offers the lease, and reaches ready", async () => {
  const r = await clientRig();
  r.client.connect();
  assertEquals(r.pipe.dials, [clientSocketUrl(ORIGIN)]);
  assertEquals(r.pipe.dials[0], ORIGIN + CLIENT_SOCKET_PATH, "the relay's path names no device");
  assertEquals(leaseFacts(r.lease)?.deviceId, ADMISSION.id, "the lease is the machine's own id");
  assert(
    r.pipe.protocols[0]?.includes(r.lease) === true,
    "the lease itself is on the handshake: " + (r.pipe.protocols[0] ?? []).join(", "),
  );
  assertEquals(r.client.ready, false, "nothing is a link before the machine's hello");
  r.pipe.open();
  r.device.attach();
  assertEquals(r.client.ready, true, "the hello made it one: " + r.logs.join(" | "));
  assertEquals(r.client.status().phase, "ready");
});

Deno.test("client: the dial carries the tab's tag beside the lease, and no tag dials without one", async () => {
  const tagged = await clientRig({ peerTag: "tab-one" });
  tagged.client.connect();
  // THE TAG RIDES THE HANDSHAKE the lease rides: one subprotocol list, the edge reads its own prefixes out
  // of it, and the object reads the tag. A redial under the same tag is what retires the vanished twin.
  assert(
    tagged.pipe.protocols[0]?.includes(PEER_TAG_PREFIX + "tab-one") === true,
    "the tag is on the handshake: " + (tagged.pipe.protocols[0] ?? []).join(", "),
  );
  assert(
    tagged.pipe.protocols[0]?.includes(tagged.lease) === true,
    "the lease is still on the handshake: " + (tagged.pipe.protocols[0] ?? []).join(", "),
  );
  // AND A PAGE THAT OFFERS NO TAG DIALS WITHOUT ONE - the wire is unchanged for it, and so is the object's
  // answer, which is what makes the tag additive rather than a second credential.
  const plain = await clientRig();
  plain.client.connect();
  assert(
    (plain.pipe.protocols[0] ?? []).every((protocol) => !protocol.startsWith(PEER_TAG_PREFIX)),
    "no tag, no token: " + (plain.pipe.protocols[0] ?? []).join(", "),
  );
});

Deno.test("client: the phone's link gives up on the relay at ITS OWN 60s, not at the wire's 90s", async () => {
  const r = await clientRig();
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  // A HEALTHY LINK WITH NOTHING ON IT still hears from the relay: the pongs its own pings come back as. This
  // run has none of those - the pipe is silent from here - which is exactly what the timeout is for.
  r.quiet(CLIENT_IDLE_MS - 1000);
  assertEquals(
    r.client.ready,
    true,
    "59 seconds of silence is still a link: " + r.logs.join(" | "),
  );
  r.quiet(1000);
  assertEquals(r.client.ready, false, "the 60th is not: " + r.logs.join(" | "));
  assert(
    r.logs.some((line) => line.includes("no traffic for " + CLIENT_IDLE_MS + "ms")),
    "the line names the number it used: " + r.logs.join(" | "),
  );
  assertStringIncludes(r.client.status().why ?? "", "quiet", "and the page is told, in words");
  assert(r.phases.includes("waiting"), "the status stream moved off ready: " + r.phases.join(", "));
  // AND IT IS NOT THE WIRE'S NUMBER, IT IS THE WIRE'S GRID ONE BEAT EARLIER. `IDLE_TIMEOUT_MS` is what the
  // machine's own dial-out runs on (three beats); this end is one page, so it stops at two. Both are now whole
  // numbers of `HEARTBEAT_MS`, which is the whole of finding R7: it was 2.5 and nothing recorded why.
  assertEquals(IDLE_TIMEOUT_MS, 90_000, "the wire's own idle timeout");
  assertEquals(
    HEARTBEAT_MS,
    30_000,
    "and the wire's heartbeat, which the client does NOT override",
  );
  assert(
    IDLE_TIMEOUT_MS > CLIENT_IDLE_MS,
    "the client is the impatient end: " + CLIENT_IDLE_MS + " < " + IDLE_TIMEOUT_MS,
  );
});

Deno.test("client: the number belongs to the END, so the wire's own 90s survives the 60th second", async () => {
  // THE SAME LINK WITH THE MACHINE'S NUMBER HANDED TO IT. Nothing else changes, which is what makes the two
  // numbers a choice at the seam rather than a property of the protocol: this page is more patient when it is
  // told to be, and the test above is the only thing that says which of the two the page actually gets.
  const r = await clientRig({ idleTimeoutMs: IDLE_TIMEOUT_MS });
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  r.quiet(CLIENT_IDLE_MS);
  assertEquals(r.client.ready, true, "60 seconds is nothing at 90: " + r.logs.join(" | "));
  r.quiet(IDLE_TIMEOUT_MS - CLIENT_IDLE_MS);
  assertEquals(r.client.ready, false, "and the 90th second is the one it gives up on");
  assert(
    r.logs.some((line) => line.includes("no traffic for " + IDLE_TIMEOUT_MS + "ms")),
    "with the number it was given: " + r.logs.join(" | "),
  );
});

Deno.test("client: it is the RELAY's pong that keeps the phone alive, not anything the machine sends", async () => {
  // THE FACT THE WHOLE FINDING TURNS ON. A pong is produced by the EDGE's own runtime, not by the machine -
  // and the machine says nothing at all after its hello in this test, for three minutes. The link stays up,
  // because liveness is concluded from the relay's traffic; so the client's shorter patience is not a shorter
  // patience WITH THE MACHINE, and the two ends' numbers are not two opinions about the same thing.
  const r = await clientRig();
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  for (let round = 0; round < 6; round++) {
    r.quiet(HEARTBEAT_MS);
    r.pipe.deliver("pong");
  }
  assertEquals(r.client.ready, true, "180 seconds with the machine silent: " + r.logs.join(" | "));
  assertEquals(
    r.pipe.dials.length,
    1,
    "and not one redial in it: " + r.logs.join(" | "),
  );
});

Deno.test("client: a page can ASK whether its link is a link, and HEAR the relay's answer", async () => {
  // THE PLUMBING CARD t20261028-042133-a642 NEEDS, at the layer that owns the wire. `LoomClient.ping` is the
  // SAME text the heartbeat sends (`relay/peer.ts` `sendText("ping")`), asked on demand instead of on a
  // timer, and `onRelayText` is how a caller hears the edge's answer. The relay answers in its own runtime
  // (`loom-hq/apps/loom-relay/object.ts` property 2), so this count moves without the machine being involved
  // at all - which is what makes a pong a statement about the LINK and about nothing else.
  const r = await clientRig();
  assertEquals(
    r.client.ping(),
    false,
    "no link, nothing to ask: the answer is the caller's at once",
  );
  let heard = 0;
  const stop = r.client.onRelayText(() => heard++);
  assertEquals(heard, 0, "and nothing has been said");
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  assertEquals(r.client.ping(), true, "a handshaken link can be asked");
  assert(
    r.pipe.fromPeer.includes("ping"),
    "the ping is the wire's own text and it went out: " + JSON.stringify(r.pipe.fromPeer),
  );
  r.pipe.deliver("pong");
  assertEquals(heard, 1, "the relay's answer is heard, once, as it arrives");
  assertEquals(r.client.ready, true, "and the link is not disturbed by being asked about");
  // AND A SECOND ANSWER IS HEARD AGAIN, until the hearer stops hearing.
  assertEquals(r.client.ping(), true);
  r.pipe.deliver("pong");
  assertEquals(heard, 2, "each answer is heard once");
  stop();
  r.pipe.deliver("pong");
  assertEquals(heard, 2, "and a hearer that stopped hears nothing more");
});

Deno.test("client: a hearer that THROWS does not stop the hearers after it, nor escape the delivery", async () => {
  // REVIEW OF #114, ITEM 4: the hearer loop in `relay/peer.ts` `message` was one unguarded `for`, so the first
  // hearer that threw cut every later one short and propagated into the socket's own message handler.
  const r = await clientRig();
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  let after = 0;
  r.client.onRelayText(() => {
    throw new Error("this hearer is broken");
  });
  r.client.onRelayText(() => after++);
  r.pipe.deliver("pong");
  assertEquals(after, 1, "the hearer after the broken one still heard the text");
  assertEquals(r.client.ready, true, "and the link is not disturbed by a hearer's failure");
});

/**
 * THE PAGE'S BEAT IS THE WIRE'S, AND THE WIRE'S IS THIRTY SECONDS (card t20261104-061435-ecbb).
 *
 * THE CARD ASKED WHETHER `LINK_PING` COULD BE DELETED, on the belief that "the page pings every four seconds"
 * (`object.ts` said so, and so did a comment in loom-hq's own relay test). MEASURED ON THE DEPLOYED RELAY,
 * 2026-11-03, with a real headless Chrome page held open and idle: the page's beat is ONE `ping` every 30 s -
 * 20 in ten minutes - and `LINK_PING_MS` (4000) is a DEADLINE, spent only while a probe is in flight. There is
 * no four-second timer anywhere in the page, so the number a deletion would have removed was never the number
 * being paid for.
 *
 * WHAT THIS PINS, in the only place a timer's interval can be observed rather than read: 29 seconds of a held,
 * quiet link put NOTHING on the wire, and the 30th puts exactly one frame. A page that grew a beat of its own -
 * at 4 s, at 15 s, at anything but `HEARTBEAT_MS` - moves either number and fails here.
 */
Deno.test("client: a quiet page says nothing for 29 seconds and one word at the wire's 30th", async () => {
  const r = await clientRig();
  r.client.connect();
  r.pipe.open();
  r.device.attach();
  const pings = () => r.pipe.fromPeer.filter((message) => message === LINK_PING).length;
  assertEquals(pings(), 0, "a fresh link has said nothing: " + JSON.stringify(r.pipe.fromPeer));
  // NINETEEN SECONDS BEFORE THE WIRE'S BEAT, AND THEN NINE MORE WITH NOTHING SPOKEN. The count is taken at 4, 8
  // and 16 seconds on the way past, because those are the numbers the card's belief was made of.
  let elapsed = 0;
  for (const at of [4_000, 8_000, 16_000, HEARTBEAT_MS - 1_000]) {
    r.quiet(at - elapsed);
    elapsed = at;
    assertEquals(
      pings(),
      0,
      at + "ms into a quiet link nothing has been said: " + JSON.stringify(r.pipe.fromPeer),
    );
  }
  r.quiet(1_000);
  assertEquals(pings(), 1, "the 30th second is the beat, and it is one frame");
  // AND IT IS ONE FRAME OF THE WIRE'S TEXT, not a page's own word: `LINK_PING` is what both ends read.
  assertEquals(LINK_PING, "ping");
  assertEquals(HEARTBEAT_MS, 30_000, "the number this test is the other half of");
});

/** `p`, or a failure naming `what` after `ms`: a hang detector, not a deadline. */
async function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error("waited " + ms + "ms for " + what)), ms);
  });
  try {
    return await Promise.race([p, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves when `tick` itself arms the next `tick` for the `n`th time from now: the chain's own event. */
function tickArms(n: number): { armed: Promise<void>; restore: () => void } {
  const real = globalThis.setTimeout;
  let seen = 0;
  let done = () => {};
  const armed = new Promise<void>((resolve) => (done = resolve));
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const caller = new Error().stack?.split("\n")[2] ?? "";
    if (
      typeof fn === "function" && fn.name === "tick" &&
      /\btick\b.*platform\.relay\.js/.test(caller) && ++seen === n
    ) done();
    return real(fn, ms);
  }) as typeof setTimeout;
  return { armed, restore: () => (globalThis.setTimeout = real) };
}

/**
 * ONE TICK'S THROW CANNOT END THE CHAIN. `tick` (`client/platform.relay.js`) is the only thing that redials out
 * of `waiting`, and `client.tick()` reaches the page's own `onStatus`, so the next tick is armed before the call,
 * the call is guarded, the throw goes to the console, and `__tickError` holds the last tick's outcome.
 */
Deno.test({
  name:
    "a tick that throws cannot end the chain: the next tick runs, and a good tick clears the error",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const rig = await joinedPage("tick-throws");
    const real = LoomClient.prototype.tick;
    const realError = console.error;
    const g = globalThis as unknown as { __tickError?: string | null };
    const logged: unknown[] = [];
    try {
      console.error = (...args: unknown[]) => void logged.push(args[0]);
      let calls = 0;
      let held: unknown;
      const second = new Promise<void>((resolve) => {
        LoomClient.prototype.tick = function () {
          held = this;
          if (++calls === 2) resolve();
          throw new Error("onStatus threw");
        };
      });
      await within(second, 10_000, "a second tick after one that threw");
      assertEquals(g.__tickError, "onStatus threw");
      // The page's client beats on the wire's `HEARTBEAT_MS`: the page passes no `heartbeatMs` of its own.
      // deno-lint-ignore no-explicit-any
      assertEquals((held as any).peer.clock.maxStepMs, HEARTBEAT_MS, "the page's client heartbeat");
      assert(logged.includes("tick threw"), "the throw reaches the console");
      await within(
        new Promise<void>((resolve) => {
          LoomClient.prototype.tick = function () {
            real.call(this);
            queueMicrotask(resolve);
          };
        }),
        10_000,
        "a good tick",
      );
      assertEquals(g.__tickError, null, "a good tick clears the error");
    } finally {
      LoomClient.prototype.tick = real;
      console.error = realError;
      rig.putBack();
    }
  },
});

/**
 * A TICK WITH NO CLIENT IS A NO-OP, AND THE CHAIN OUTLIVES IT. Between dropping a client and dialling the next
 * there can be no client at all (here: no lease to dial with, so the page asks for one and is refused), and a
 * tick that lands then must still arm the next.
 */
Deno.test({
  name: "a tick with no client still arms the next one",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const rig = await joinedPage<
      { askAgain(): boolean; deviceHeld(): string; linkIsDead(gone: boolean): boolean }
    >(
      "tick-no-client",
    );
    const realFetch = globalThis.fetch;
    const store = (globalThis as unknown as { localStorage: Storage }).localStorage;
    store.removeItem(leaseKeyFor(rig.page.deviceHeld()));
    globalThis.fetch = () => Promise.reject(new Error("no account service in this test"));
    const arms = tickArms(2);
    try {
      rig.page.askAgain();
      assertEquals(rig.page.linkIsDead(true), true, "the page holds no link now");
      await within(arms.armed, 10_000, "two ticks with no client, each arming the next");
    } finally {
      arms.restore();
      globalThis.fetch = realFetch;
      rig.putBack();
    }
  },
});
