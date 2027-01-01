/**
 * LOOMBOT'S WIRING: that a machine with a relay section in its config actually DIALS - offering the relay's
 * protocol - and that what it is wired to is a session PER BROWSER over its own loopback door.
 *
 * Everything under this is tested on its own; what this file proves is that the pieces are connected to
 * each other at all, against a real HTTP server on loopback so that "serves this browser's request" and
 * "stops serving it when the browser leaves" are things the server saw rather than things a fake said.
 */
import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { until } from "./poll.ts";
import { join } from "@std/path";
import { FakeTime } from "@std/testing/time";
import {
  LEASE_ARM_MAX_MS,
  LEASE_ASK_RETRY_MS,
  leaseArmDelay,
  RELAY_TICK_MS,
  shouldRebuild,
  startRelay,
  webSocketTransport,
} from "../loombot/relay.ts";
import { newLeaseKey, signLease } from "../relay/lease_issue.ts";
import { relayPathOf, writeRelaySection } from "../loom/providers/config.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../relay/admission.ts";
import { RELAY_SUBPROTOCOL, untagMessage } from "../relay/protocol.ts";
import { decodeResponseHead, encodeRequestHead } from "../relay/http.ts";
import { admissionFor, FakeRelay, FakeTransport, hex } from "./fixtures/relay_fakes.ts";
import { childEnv } from "./spawned.ts";
import { scratchDir } from "./fixtures/scratch.ts";

const DEVICE_KEY = new Uint8Array(32).fill(7);
/**
 * THE PORT THIS RIG'S SERVER SERVES ON, and every identity in this file is derived for it: since 2026-11-10
 * a server's id is `H(key, port)` (`relay/admission.ts` `deviceIdOfKey`), so an id derived for any other
 * port is a different server's, and the URL it makes would name one this rig does not dial as.
 */
const PORT = 7777;
const ADMISSION = await admissionFor(DEVICE_KEY, PORT);
const CONFIG = {
  url: ADMISSION.url("device"),
  deviceKey: b64urlEncode(DEVICE_KEY),
  // A USABLE LEASE, because a machine WITHOUT one must not dial at all (`relay.ts`, 2026-10-12). Signed for
  // THIS device, so `usableLease` accepts it: the client availability rule checks the format, the device id
  // and the clock, and deliberately NOT the signature - the relay is where a signature is checked.
  lease: await signLease((await newLeaseKey()).jwk, {
    account: "test",
    deviceId: await deviceIdOfKey(DEVICE_KEY, PORT),
    exp: Date.now() + 3_600_000,
  }),
};
/** The shape of an id from before an id was a function of the key: 16 hex digits, written by hand. */
const HAND_WRITTEN_ID = "0123456789abcdef";

const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** The relay line that names relay.url: what a loombot says when the address it was given is not its own. */
function relayUrlLine(seen: string): string {
  return seen.split("\n").find((l) => l.includes("[loombot] relay: ") && l.includes("relay.url")) ??
    "";
}

Deno.test("loombot: a registered machine starts dialing, and stop() ends the link", async () => {
  const transport = new FakeTransport();
  const handle = (await startRelay({
    config: CONFIG,
    lease: CONFIG.lease,
    port: PORT,
    transport,
    log: () => {},
  }))!;
  try {
    assertEquals(transport.dials, [CONFIG.url]);
    // AND THAT IS THE WHOLE OFFER: the wire, the token that admits it, and the lease that entitles it. It is
    // spelled out here rather than spread from `admissionProtocols` because this line is what a handshake
    // really looks like on the wire.
    assertEquals(transport.protocols, [[
      RELAY_SUBPROTOCOL,
      "loom-admit." + ADMISSION.token,
      CONFIG.lease,
    ]]);
    // (the assertion above IS this expectation, and it names the lease too: one fact, one line)
    assertEquals(handle.client.state, "dialing");
    const conn = transport.open();
    assertEquals(handle.client.state, "live");
    // Nothing is said until a browser joins. The first message about a BROWSER is that browser's hello,
    // tagged for it.
    assertEquals(conn.sent, []);
    transport.deliver(JSON.stringify({ peer: "join", id: 5 }));
    assertEquals(conn.bytes.length, 1);
    const { peerId, body } = untagMessage(conn.bytes[0]);
    assertEquals(peerId, 5);
    // VERSION 2 IS THE ONE THAT CARRIES THE PORT (2026-11-10): a phone pins `H(key, port)`, so the hello it
    // verifies has to name the port - and this is the frame's own first byte, asserted on the wire.
    assertEquals(body[0], 2);
  } finally {
    handle.stop();
  }
  assertEquals(handle.client.state, "stopped");
});

/** Wait until `done`, delivering what the device writes meanwhile. A request is served from a promise. */
function served(relay: FakeRelay, done: () => boolean): Promise<void> {
  return until("the device to answer", () => {
    relay.pump();
    return done();
  });
}

Deno.test("loombot: each browser is served by its own session, and one leaving stops only its requests", async () => {
  let slowAborted: () => void = () => {};
  const aborted = new Promise<void>((resolve) => slowAborted = resolve);
  const server = Deno.serve({ port: 0, onListen() {} }, (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/slow") {
      // Headers go out at once and the body never ends: a streamed answer in flight.
      req.signal.addEventListener("abort", () => slowAborted());
      return new Response(
        new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("first")) }),
      );
    }
    return new Response("hello " + path);
  });
  const transport = new FakeTransport();
  // **THIS SERVER'S OWN PORT IS HALF OF ITS IDENTITY** (2026-11-10): the door below is bound to a port the
  // runtime chose, so the id, the url it dials and the lease that entitles it are all derived for THAT
  // number. A config naming `PORT` would be refused by name before any socket - which is the check working,
  // not a test inconvenience.
  const herePort = (server.addr as Deno.NetAddr).port;
  const hereId = await deviceIdOfKey(DEVICE_KEY, herePort);
  const handle = (await startRelay({
    config: {
      url: "wss://relay.loombot.dev/server/" + hereId + "/device",
      deviceKey: CONFIG.deviceKey,
    },
    lease: await signLease((await newLeaseKey()).jwk, {
      account: "test",
      deviceId: hereId,
      exp: Date.now() + 3_600_000,
    }),
    port: herePort,
    transport,
    log: () => {},
  }))!;
  try {
    transport.open();
    const relay = new FakeRelay(transport, DEVICE_KEY, runtimeAead(), hkdfKey);
    const ask = (id: number, target: string) => {
      const browser = relay.join(id);
      const stream = browser.live.open();
      stream.write(encodeRequestHead({ method: "GET", target, headers: {} }));
      stream.end();
      return browser;
    };
    // Both browsers use stream 1, which is why a handler cannot be shared between their sessions.
    const a = ask(11, "/slow");
    const b = ask(22, "/b");
    await served(relay, () => b.live.heard.some((h) => h.type === "close"));
    const answer = b.live.heard.filter((h) => h.type === "data").map((h) => h.plaintext);
    assertEquals(decodeResponseHead(answer[0]).status, 200);
    assertEquals(dec(answer[1]), "hello /b");
    await served(
      relay,
      () => a.live.heard.some((h) => h.type === "data" && dec(h.plaintext) === "first"),
    );
    assert(!a.live.heard.some((h) => h.type === "close"), "the slow answer is still going");
    // Browser a leaves: its request is aborted at the server, and browser b is untouched.
    relay.leave(11);
    // THE BOUND IS A HANG DETECTOR, AND IT IS MEASURED RATHER THAN GUESSED (2026-11-11, this Mac, 8 cores):
    // leave -> the loopback server's own abort is 2.1-8.8 ms (median 2.5) at idle, 3.7-4.1 ms with the machine
    // at load average 13.9, and 5.3-10.6 ms with eight copies of this file running at once. Ten seconds is
    // three orders of magnitude of headroom, and a hung request needs no bound at all - so raising this number
    // is never the answer. AND IT WAS NEVER THE SUBJECT: this test went red 13 times in 90 runs AT IDLE, where
    // the abort did not arrive LATE - it never arrived at all, and the loopback request stayed ESTABLISHED for
    // ever, because `relay/door.ts` aborted the fetch without closing the body it was still reading (`relayBody`
    // there has the numbers and the fix). A red here now means the abort never came.
    await Promise.race([
      aborted,
      new Promise((_, reject) =>
        setTimeout(
          () =>
            reject(
              new Error(
                "the request was not aborted: the loopback server never saw it (not late - the abort is 2-9 ms " +
                  "when it arrives at all; see `relay/door.ts` `relayBody`)",
              ),
            ),
          10_000,
        )
      ),
    ]);
    assertEquals(handle.client.peers, 1);
    const c = ask(33, "/c");
    await served(relay, () => c.live.heard.some((h) => h.type === "close"));
  } finally {
    handle.stop();
    // A request that was NOT aborted keeps the server from shutting down, and a hung test is a worse
    // report than the assertion above it; so the wait is bounded.
    await Promise.race([server.shutdown(), new Promise((resolve) => setTimeout(resolve, 1000))]);
  }
});

/**
 * ONE WIRE FOR THIS DEVICE, with an `exp` the TEST chooses. A lease's life is a clock and a clock is a number,
 * so every test below moves the number rather than waiting for one (`a sleep is not a test`).
 */
async function wireFor(jwk: JsonWebKey, exp: number): Promise<string> {
  return await signLease(jwk, {
    account: "test",
    deviceId: await deviceIdOfKey(DEVICE_KEY, PORT),
    exp,
  });
}

/**
 * MOVE THE LINK'S FAKE CLOCK, a tick at a time. A lease is judged against `Date.now()` and the link's own timer
 * is the shipped `RELAY_TICK_MS` interval, so a test moves the clock and the SHIPPED timer does the ticking.
 * Each tick's asynchronous half (`keepLease`'s ask) lands before the next - one turn of the event loop, which
 * is what a real second gives it.
 */
async function advance(time: FakeTime, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= RELAY_TICK_MS) {
    time.tick(Math.min(RELAY_TICK_MS, left));
    await time.runMicrotasks();
  }
}

Deno.test("loombot: a link with NOTHING TO RENEW re-offers, on every redial, the list it was built with", async () => {
  using time = new FakeTime(0);
  // THE UNDO-RED FOR THE RENEWAL, and what this file asserted before there was one: a caller that hands over a
  // lease and no `renew` gets the link exactly as it was - one list, computed once, offered on every dial. The
  // three tests below are the same link WITH a way to renew, which is the whole of the change.
  const transport = new FakeTransport();
  const handle = (await startRelay({
    config: CONFIG,
    lease: CONFIG.lease,
    port: PORT,
    transport,
    log: () => {},
  }))!;
  try {
    transport.open();
    transport.drop();
    for (let i = 0; i < 5 && transport.dials.length < 3; i++) {
      await advance(time, RELAY_TICK_MS);
      if (handle.client.state === "dialing") {
        transport.open();
        transport.drop();
      }
    }
    assert(transport.dials.length >= 2, "the device did not redial");
    for (const offered of transport.protocols) {
      assertEquals(
        offered,
        admissionProtocols(ADMISSION.token, CONFIG.lease),
        "the lease is offered beside the token",
      );
    }
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a machine that STARTS with an expired lease renews one and dials - the deadlock, broken", async () => {
  using time = new FakeTime(5_000);
  // CRITERION 3 OF THE CARD: a lease already unusable at boot must not leave the machine with no link, NO TIMER,
  // and nothing that would ever ask again. The renewal is the link's own, and it runs BEFORE the read that
  // decides whether a link may exist.
  const key = await newLeaseKey();
  const dead = await wireFor(key.jwk, 1_000);
  const fresh = await wireFor(key.jwk, 1_000_000);
  // THE CLOCK STARTS AT 5 s, past the dead wire's expiry: as this machine stands, the relay would refuse it.
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const handle = await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: dead,
    renew: () => {
      asks++;
      return Promise.resolve({ lease: fresh, said: "renewed" });
    },
  });
  try {
    assert(
      handle !== null,
      "a machine whose lease is already unusable must still reach the renewal: " +
        logs.join(" / "),
    );
    assertEquals(asks, 1, "the renewal ran, and before the read that decides whether to dial");
    assertEquals(transport.dials.length, 1, "so the machine dialled");
    assertEquals(transport.protocols[0]?.[2], fresh, "with the RENEWED wire, not the dead one");
    assert(logs.includes("renewed"), "and the renewal was said out loud: " + logs.join(" / "));
    // AND NO RESTART WAS INVOLVED, and no clock was waited on: the only thing that expired is the number the
    // test moved. The wire is good now, so the next tick asks for nothing.
    await advance(time, RELAY_TICK_MS);
    assertEquals(asks, 1, "a usable wire is not asked for again: " + logs.join(" / "));
  } finally {
    handle?.stop();
  }
});

Deno.test("loombot: a machine that STARTS with an expired lease and an UNREACHABLE account keeps the retry", async () => {
  using time = new FakeTime(5_000);
  // **THE BRANCH THE TEST ABOVE DOES NOT REACH.** That
  // one hands the link a renewal that SUCCEEDS on the first ask: here the account is away instead, and the
  // machine must still have a link and the timer that drives every ask. What this test moves is time and the
  // account's availability, and nothing else: no restart, no panel sign-in, no clock waited on.
  const key = await newLeaseKey();
  const dead = await wireFor(key.jwk, 1_000);
  const fresh = await wireFor(key.jwk, 1_000_000);
  // THE CLOCK STARTS AT 5 s, past the dead wire's expiry: as this machine stands, the relay would refuse it.
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const handle = await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: dead,
    renew: () => {
      asks++;
      // THE ACCOUNT IS AWAY FOR THE FIRST TWO ASKS, and then it answers - which is the whole of what a person
      // fixes when they bring a service back, with no restart of loombot.
      return Promise.resolve(
        asks <= 2
          ? { lease: null, said: "the account service is unreachable" }
          : { lease: fresh, said: "renewed" },
      );
    },
  });
  try {
    assert(
      handle !== null,
      "a machine whose FIRST ask could not get a lease must still have a link: " +
        logs.join(" / "),
    );
    assertEquals(asks, 1, "the ask is made before the read that decides whether to dial");
    assertEquals(transport.dials.length, 0, "and NOTHING dials without a wire");
    assert(
      logs.some((line) => line.includes("expired or names another device")),
      "with the sentence that says why: " + logs.join(" / "),
    );
    // ONE ASK A MINUTE AND NOT ONE A TICK: the tick runs a second at a time and a machine with no subscription
    // must not be turned into a request a second (`LEASE_ASK_RETRY_MS`).
    await advance(time, 10_000);
    assertEquals(asks, 1, "a tick inside the interval asks nothing: " + logs.join(" / "));
    // AND THE ACCOUNT ANSWERS LATER. The tick is the ONLY occasion there is, and it is enough.
    await advance(time, LEASE_ASK_RETRY_MS);
    assertEquals(
      asks,
      2,
      "the ask is made again when the account might have one: " + logs.join(" / "),
    );
    assertEquals(transport.dials.length, 0, "and a second failure is still no wire and no dial");
    await advance(time, LEASE_ASK_RETRY_MS);
    assertEquals(asks, 3, "and again, at the interval: " + logs.join(" / "));
    assertEquals(
      transport.dials.length,
      1,
      "the wire landed, so the machine dialled: " + logs.join(" / "),
    );
    assertEquals(
      transport.protocols[0]?.[2],
      fresh,
      "with the wire the ask produced, not the dead one it booted with",
    );
    assert(logs.includes("renewed"), "and the renewal was said out loud: " + logs.join(" / "));
  } finally {
    handle?.stop();
  }
});

Deno.test("loombot: a lease that runs out while the machine is UP is renewed at its expiry, and the redial carries it", async () => {
  using time = new FakeTime(0);
  // **THE 24-HOUR FAILURE ITSELF**, with the clock moved by hand. The wire dies while the link is up; the
  // socket drops - a network, a relay deploy, the relay evicting this device's second socket, all of which the
  // relay reports as 1006 or 1001 - and the redial that follows must not offer the SAME DEAD WIRE for ever.
  const key = await newLeaseKey();
  // TEN SECONDS OF LIFE: long enough for three of the shipped one-second ticks while it is good.
  const dead = await wireFor(key.jwk, 10_000);
  const fresh = await wireFor(key.jwk, 1_000_000);
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: dead,
    renew: () => {
      asks++;
      return Promise.resolve({ lease: fresh, said: "renewed" });
    },
  }))!;
  try {
    assertEquals(transport.protocols[0]?.[2], dead, "the wire it started with is live at t=0");
    transport.open();
    // A USABLE WIRE IS ASKED FOR NOTHING, which is `renewLeaseOnFile`'s own skip surviving: the machine must
    // not pay a file read, let alone a request, for a lease that still has hours on it.
    for (let i = 0; i < 3; i++) await advance(time, RELAY_TICK_MS);
    assertEquals(asks, 0, "nothing is asked while the wire is good: " + logs.join(" / "));
    // AND IT DIES, AND THE SOCKET GOES WITH IT.
    await advance(time, 10_500 - Date.now());
    transport.drop(1006);
    let offered = dead;
    for (let i = 0; i < 20 && offered !== fresh; i++) {
      await advance(time, RELAY_TICK_MS);
      offered = transport.protocols.at(-1)?.[2] ?? "";
      if (handle.client.state === "dialing") transport.open();
      // THE RELAY REFUSING THE DEAD WIRE, which is what the machine met for the rest of its life before this.
      transport.drop(403);
    }
    assert(
      asks >= 1,
      "the link asked for a new lease once its own had run out: " + logs.join(" / "),
    );
    assertEquals(
      offered,
      fresh,
      "the dial after the renewal carried the RENEWED wire: " + logs.join(" / "),
    );
    assert(
      transport.dials.length >= 2,
      "and it dialled again with no restart: " + logs.join(" / "),
    );
    assertEquals(
      transport.protocols[0]?.[2],
      dead,
      "the first dial carried the wire it started with",
    );
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a renewal that cannot get a lease says why ONCE, keeps the wire it had, and asks again later", async () => {
  using time = new FakeTime(0);
  // CRITERION 7: A FAILED RENEWAL MUST NOT LEAVE THE MACHINE WORSE OFF. The wire it was holding is still what
  // it offers, the sentence is the account's own, and the machine is asked again rather than switched off - a
  // subscription that starts has to be able to land on a machine that has been up for days.
  const key = await newLeaseKey();
  const dead = await wireFor(key.jwk, 1_000);
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const refused = "this account has no subscription";
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: dead,
    renew: () => {
      asks++;
      return Promise.resolve({ lease: null, said: refused });
    },
  }))!;
  const refusals = () => logs.filter((line) => line.includes(refused)).length;
  try {
    assertEquals(asks, 0, "the wire it started with is good, so nothing was asked at boot");
    transport.open();
    transport.drop(1006);
    // TEN SECONDS OF TICKS, ONE ASK: the lease runs out, and the tick that notices is the one-second
    // heartbeat and not a retry of its own.
    await advance(time, 1_100 - Date.now());
    for (let i = 0; i < 10; i++) {
      await advance(time, RELAY_TICK_MS);
      if (handle.client.state === "dialing") transport.open();
      transport.drop(403);
    }
    assertEquals(asks, 1, "asked once in ten seconds, not once a tick: " + logs.join(" / "));
    assertEquals(
      refusals(),
      1,
      "and the account's own sentence is said once: " + logs.join(" / "),
    );
    assertEquals(
      transport.protocols.at(-1)?.[2],
      dead,
      "the wire it had is still what it offers, so nothing was lost: " + logs.join(" / "),
    );
    // AND IT ASKS AGAIN, at the interval and not before.
    await advance(time, LEASE_ASK_RETRY_MS + 1_000);
    assertEquals(asks, 2, "asked again once LEASE_ASK_RETRY_MS had passed: " + logs.join(" / "));
    assertEquals(
      refusals(),
      1,
      "and the same sentence is still not repeated: " + logs.join(" / "),
    );
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a usable lease is renewed AT its expiry, by its own timer - not at the next heartbeat tick", async () => {
  using time = new FakeTime(0);
  // THE LEASE HAS ONE EVENT, ITS `exp`, AND THE LINK ARMS ONE TIMER FOR IT (2026-12-20). The clock is moved to
  // the expiry ITSELF and the ask must already have happened: a check on the 1 s heartbeat has not run at
  // 10.5 s (its last look, at 10 s, saw a usable wire), and the timer armed at `exp` has.
  const key = await newLeaseKey();
  const expiring = await wireFor(key.jwk, 10_500);
  const fresh = await wireFor(key.jwk, 1_000_000);
  const transport = new FakeTransport();
  let asks = 0;
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: () => {},
    lease: expiring,
    renew: () => {
      asks++;
      return Promise.resolve({ lease: fresh, said: "renewed" });
    },
  }))!;
  try {
    assertEquals(asks, 0, "a usable wire is asked for nothing at boot");
    time.tick(10_499);
    await time.runMicrotasks();
    assertEquals(asks, 0, "and nothing before it runs out");
    time.tick(1);
    await time.runMicrotasks();
    assertEquals(asks, 1, "asked at the expiry itself, not at the heartbeat tick after it");
    // AND THE NEXT TIMER IS THE RENEWED WIRE'S: nothing more is asked while it is good.
    time.tick(100_000);
    await time.runMicrotasks();
    assertEquals(asks, 1, "the renewed wire is good, so nothing more is asked");
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a renewal whose follow-up THROWS still arms the next one - the chain is a finally", async () => {
  using time = new FakeTime(0);
  // THE CHAIN IS A SELF-RESCHEDULING TIMER (review of #114, item 1): one throw after the ask - here the `offer`
  // of the renewed wire - must not end renewals for the life of the process, nor, unhandled, the process
  // itself. What is asked is that the throw is SAID, and that the NEXT renewal still happens.
  const key = await newLeaseKey();
  const expiring = await wireFor(key.jwk, 10_500);
  const second = await wireFor(key.jwk, 20_000);
  const third = await wireFor(key.jwk, 10_000_000);
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: expiring,
    renew: () => {
      asks++;
      return Promise.resolve({ lease: asks === 1 ? second : third, said: "renewed" });
    },
  }))!;
  const offer = handle.client.offer.bind(handle.client);
  let throws = 1;
  handle.client.offer = (protocols) => {
    if (throws-- > 0) throw new Error("offer refused, once");
    offer(protocols);
  };
  try {
    time.tick(10_500);
    await time.runMicrotasks();
    assertEquals(asks, 1, "the expiring wire was renewed at its exp");
    assert(
      logs.some((line) => line.includes("lease renewal failed: offer refused, once")),
      "the throw was said: " + logs.join(" / "),
    );
    // THE SECOND WIRE RUNS OUT AT 20 s, and the floor between two asks is `LEASE_ASK_RETRY_MS`: by then the next
    // ask is due whichever is later. A chain the throw ended asks nothing, ever.
    time.tick(Math.max(20_000, 10_500 + LEASE_ASK_RETRY_MS) - 10_500);
    await time.runMicrotasks();
    assertEquals(asks, 2, "the throw did not end the renewals: the next timer was armed anyway");
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a renewal this machine cannot use does NOT name the account's success word as the failure", async () => {
  using time = new FakeTime(5_000);
  // THE WHOLE OF IT IS THE ONE LINE A PERSON READS. `ask`
  // printed `answer.said` whenever the wire it got back was unusable - and on the machine this finding is
  // about the renewal SUCCEEDED and `renewLeaseOnFile` answered "renewed", so the log said "renewed" as the
  // reason this machine had no lease, once a minute, forever.
  //
  // WHY THAT MACHINE EXISTS: the account issues a lease whose `exp` is 24 hours out, and every end judges it
  // against raw `Date.now()` (`relay/lease.ts` `usableLease`; `relay/clock.ts` guards LIVENESS only) - so a
  // machine whose clock runs ahead of the account's by more than the lease life refuses every fresh lease the
  // moment it arrives. Saying that needs no 24 hours: the wire's `exp` is behind THIS machine's clock by the
  // time the renewal answers, which is the same fact with the numbers moved.
  const key = await newLeaseKey();
  const expiredByOurClock = await wireFor(key.jwk, 1_000);
  // THE CLOCK STARTS AT 5 s: this machine's clock, already past the end of the lease the account has just signed.
  const transport = new FakeTransport();
  const logs: string[] = [];
  let asks = 0;
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: expiredByOurClock,
    renew: () => {
      asks++;
      // EXACTLY WHAT A RENEWAL THAT WORKED HANDS BACK: the wire this machine now holds, and its own verdict
      // on the renewal - which is the account's word and NOT a reason the wire is unusable.
      return Promise.resolve({ lease: expiredByOurClock, said: "renewed" });
    },
  }))!;
  const reasons = () => logs.filter((line) => line.includes("expired by this machine's own clock"));
  try {
    assertEquals(asks, 1, "the boot ask ran: " + logs.join(" / "));
    assert(
      !logs.some((line) => line.includes("renewed")),
      "the account's SUCCESS WORD must not be the reason this machine has no wire: " +
        logs.join(" / "),
    );
    assert(
      reasons().length === 1,
      "and what actually failed is said instead: " + logs.join(" / "),
    );
    // AND IT IS SAID ONCE PER CHANGE, like the account's own sentence: this machine asks once a minute for as
    // long as it lasts, and a reason repeated every minute is the noise that dedup exists for.
    await advance(time, LEASE_ASK_RETRY_MS + 1_000);
    assertEquals(asks, 2, "asked again: " + logs.join(" / "));
    assertEquals(reasons().length, 1, "and the reason is not repeated: " + logs.join(" / "));
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a lease issued to ANOTHER device is the same case, and it does not say the account succeeded", async () => {
  using _time = new FakeTime(0);
  // THE SAME DEFECT AND THE SAME FIX, IN THE OTHER SHAPE `usableLease` refuses: a wire that IS a lease, that
  // came back from a renewal that worked, and that this machine may not dial with because the account issued
  // it to somebody else. One branch of `whyUnusable` and no second defect - but a line a person reads is the
  // thing this finding is about, so both shapes are pinned.
  const otherId = await deviceIdOfKey(new Uint8Array(32).fill(9), PORT);
  const theirs = await signLease((await newLeaseKey()).jwk, {
    account: "test",
    deviceId: otherId,
    exp: 1_000_000,
  });
  const transport = new FakeTransport();
  const logs: string[] = [];
  const handle = (await startRelay({
    config: CONFIG,
    port: PORT,
    transport,
    log: (line) => logs.push(line),
    lease: null,
    renew: () => Promise.resolve({ lease: theirs, said: "renewed" }),
  }))!;
  try {
    assert(
      logs.some((line) => line.includes("is for another device")),
      "the lease's own device is named as the reason: " + logs.join(" / "),
    );
    assert(
      !logs.some((line) => line.includes("renewed")),
      "and not the account's success word: " + logs.join(" / "),
    );
    // AND THE ID ITSELF STAYS OUT: every other line in `loombot/relay.ts` is built from a code, a stream id and
    // a count, so a device id cannot reach loombot's log even when the account hands it one.
    assert(
      !logs.some((line) => line.includes(otherId)),
      "no device id is printed with it: " + logs.join(" / "),
    );
  } finally {
    handle.stop();
  }
});

Deno.test("loombot: a workdir with a relay section and NO account says the lease is missing, and nothing about the account", async () => {
  // THE OTHER END OF THE RENEWAL, THROUGH THE REAL PROCESS: `serve.ts` hands the link the ask, and the ask
  // reads the account as a STATE before it calls anything. A workdir that has never bound has no account and
  // no lease, so the one line it owes a person is the missing lease - and a machine where `renewLeaseOnFile`
  // answers "no account on this machine" must not print that on every boot. That string comparison stood here
  // until this change, and it is what went stale in the 2026-10-18 move.
  const root = await scratchDir("loom-relay-noaccount-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // THE PORT FIRST, THEN THE SECTION, BECAUSE THE SECTION NAMES THIS SERVER (2026-11-10): its URL carries
  // `H(key, port)`, and a section minted for another port is refused by name at dial time - which would
  // make this test see "not dialling" where it is looking for "no lease".
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  writeRelaySection(relayPathOf(root), {
    url: "wss://relay.loombot.dev/server/" + await deviceIdOfKey(DEVICE_KEY, port) + "/device",
    deviceKey: CONFIG.deviceKey,
  });
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
    ],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: home }),
  }).spawn();
  child.stdout.cancel().catch(() => {});
  let seen = "";
  try {
    // ONE PUMP, AND NOTHING RACES THE READ - `Promise.race([reader.read(), timeout])` DISCARDS the chunk a
    // late child prints (tests/AGENT.md), and this child's relay line lands after its door opens.
    const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
    void (async () => {
      while (true) {
        const next = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (next.done) return;
        seen += next.value ?? "";
      }
    })();
    await until(
      "loombot's door",
      () => isServing(port),
      () => "port " + port + "; stderr so far:\n" + (seen || "(none)"),
      120_000,
    );
    await until(
      "a line about the relay once the door is open",
      () => /\[loombot\] relay: [^\n]*lease/.test(seen) || seen.includes("dialing out"),
      () => seen || "(none)",
    );
  } finally {
    child.kill("SIGKILL");
    await child.status;
    await child.stderr.cancel().catch(() => {});
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
  assertMatch(seen, /\[loombot\] relay: [^\n]*lease/);
  assert(!/relay: [^\n]*expired/.test(seen), "a missing lease is said as an expired one:\n" + seen);
  assert(
    !seen.includes("no account on this machine"),
    "the absence of an account is not news:\n" + seen,
  );
  assert(!seen.includes("dialing out"), "a machine with no lease may not claim to dial:\n" + seen);
});

/** What a refused start must never print: the key in any spelling, and the token made from it. */
async function secretsOf(): Promise<string[]> {
  return [CONFIG.deviceKey, hex(DEVICE_KEY), await admissionToken(DEVICE_KEY, PORT)];
}
/**
 * IS THAT PROCESS'S DOOR OPEN? loombot binds the port it was given (`serve.ts`, `serveRegistry`) BEFORE it
 * says a word about the relay, so a connection that is accepted is the process's own readiness — an event
 * on the machine rather than a line of its log, and something no amount of load can make untrue.
 */
async function isServing(port: number): Promise<boolean> {
  try {
    const sock = await Deno.connect({ hostname: "127.0.0.1", port });
    sock.close();
    return true;
  } catch {
    return false;
  }
}

Deno.test("loombot: a url that names another device is not dialled, and the log says what to set", async () => {
  const wrong = "wss://relay.loombot.dev/server/" + HAND_WRITTEN_ID + "/device";
  const transport = new FakeTransport();
  const lines: string[] = [];
  const handle = await startRelay({
    config: { url: wrong, deviceKey: CONFIG.deviceKey },
    port: PORT,
    transport,
    log: (line) => lines.push(line),
  });
  assertEquals(handle, null);
  assertEquals(transport.dials, [], "nothing may be dialled with the wrong id");
  assertEquals(lines.length, 1, "one line, so a terminal shows it once");
  // THE PORT IS IN THE LINE (2026-11-10): the id is `H(key, port)`, so "this key belongs to another
  // server" and "this key on THIS port is another id" are different diagnoses, and a person running
  // two loombots has to be able to tell them apart from one line.
  for (const fact of ["relay.url", HAND_WRITTEN_ID, ADMISSION.id, ADMISSION.url("device")]) {
    assertStringIncludes(lines[0], fact);
  }
  assertMatch(lines[0], new RegExp("\\b" + PORT + "\\b"));
  for (const secret of await secretsOf()) assert(!lines[0].includes(secret), "a secret was logged");
});

Deno.test("loombot: a url that names no device is not dialled either, and the fix keeps host and query", async () => {
  const transport = new FakeTransport();
  const lines: string[] = [];
  // AND THE SAME SENTENCE GOES TO WHOEVER ANSWERS A PERSON (`onRefuse`, 2026-11-11): `/apis/server` reads a
  // `relay` field off the daemon, and before this channel a refusal and "no relay section at all" were the
  // same answer there - `null` - so a machine that could not dial looked like remote access switched off.
  const refused: string[] = [];
  const handle = await startRelay({
    config: { url: "wss://relay.example:8443/device?x=1", deviceKey: CONFIG.deviceKey },
    port: PORT,
    transport,
    log: (line) => lines.push(line),
    onRefuse: (why) => refused.push(why),
  });
  assertEquals(refused, lines, "the answer and the log line are one sentence, not two diagnoses");
  assertEquals(handle, null);
  assertEquals(transport.dials, []);
  assertEquals(lines.length, 1);
  assertStringIncludes(lines[0], "names device (none)");
  assertStringIncludes(lines[0], "device " + ADMISSION.id + ";");
  assertStringIncludes(
    lines[0],
    "set relay.url to wss://relay.example:8443/server/" + ADMISSION.id + "/device?x=1",
  );
});

Deno.test("loombot: a real process with a wrong id in its config says so in the terminal and dials nothing", async () => {
  const root = await scratchDir("loom-relay-wrongid-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // THE WORKDIR'S FILE (2026-10-18): this process's scope is `root` - its cwd - and the relay section is read from there.
  writeRelaySection(relayPathOf(root), {
    url: "wss://relay.invalid/server/" + HAND_WRITTEN_ID + "/device",
    deviceKey: CONFIG.deviceKey,
  });
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
    ],
    cwd: root,
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: home }),
  }).spawn();
  child.stdout.cancel().catch(() => {});
  let seen = "";
  try {
    // THE STREAM IS READ BY ONE PUMP, AND NOTHING RACES THE READ.
    //
    // A loop of `await Promise.race([reader.read(), setTimeout(1000)])` SILENTLY THROWS CHUNKS AWAY: the
    // loser of that race is a `read()` that is still PENDING, so when
    // the child's output finally arrives it is delivered to the abandoned promise, which nobody is
    // awaiting. MEASURED 2026-10-09 with a child that prints at a chosen moment and a parent
    // running exactly this loop (a probe, not kept): a child that prints at t=400ms is seen by both
    // shapes; one that prints at t=2000ms is seen by a direct read and LOST by the race. That is what
    // load does to this boot — 1.9s to bind here, 3.8–4.0s with six of them at once — so `seen` stayed
    // empty FOREVER: the bytes were not late, they were discarded. It is
    // why raising 30s to 120s changed nothing, and why the criterion below
    // is the process's DOOR rather than its first line.
    const reader = child.stderr.pipeThrough(new TextDecoderStream()).getReader();
    let eof = false;
    /** How it ended, if it has: Deno's `ChildProcess` answers this on `status`, not as a property. */
    let code: number | null = null;
    child.status.then((s) => code = s.code).catch(() => {});
    void (async () => {
      while (true) {
        const next = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (next.done) {
          eof = true;
          return;
        }
        seen += next.value ?? "";
      }
    })();
    /** What THIS child has done so far, for a failure that says which of the two things it never reached. */
    const where = () =>
      "loombot pid " + child.pid + (eof ? " exited " + code : " is still running") +
      "; stderr so far: " + (seen ? "\n" + seen : "(nothing at all)");
    // ONE: ITS DOOR. An event, not a line: nothing about a busy machine can make a bound port unbound,
    // and a loombot that never binds says so in the message instead of being called a slow one.
    await until(
      "loombot's door",
      () => isServing(port),
      () => "port " + port + " — " + where(),
      120_000,
    );
    // TWO: WHAT IT SAID ABOUT THE RELAY. Once the door is open this is milliseconds away (measured: the
    // line lands 25ms after the door), so the bound here is only a hang detector on a process that is
    // serving and silent. THE ASSERTIONS INSIDE THE TEST ARE UNCHANGED — only the moment of looking is.
    await until(
      "what this loombot did with the relay, once its door on port " + port + " is open",
      () => relayUrlLine(seen) !== "" || eof,
      where,
    );
    // Let the rest of the boot lines arrive, so "dialing out" would be seen if it were printed — the pump
    // above is the only reader, so nothing can be lost while this waits.
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    child.kill("SIGKILL");
    await child.status;
    await child.stderr.cancel().catch(() => {});
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
  const line = relayUrlLine(seen);
  // EACH OF THESE READS THE CHILD'S OWN WORDS ON THE WAY OUT, so a red says what the process DID say
  // rather than only that the string was not in it.
  const said = "what loombot printed:\n" + (seen || "(nothing at all)");
  for (const fact of ["[loombot] relay: ", "relay.url", HAND_WRITTEN_ID]) {
    assertStringIncludes(line, fact, said);
  }
  // THE ID IS THE ONE THIS CHILD'S OWN PORT MAKES (2026-11-10): it was started on `port`, so `H(key, port)`
  // is what it would have dialled as - and the address it is told to set names that, not the 7777 one.
  const childId = await deviceIdOfKey(DEVICE_KEY, port);
  assertMatch(line, new RegExp("\\b" + port + "\\b"), said);
  assertStringIncludes(line, childId, said);
  assertStringIncludes(
    line,
    "wss://relay.invalid/server/" + childId + "/device",
    said,
  );
  assert(!seen.includes("dialing out"), "it claimed to dial:\n" + seen);
  for (const secret of await secretsOf()) assert(!seen.includes(secret), "a secret was printed");
});

Deno.test("loombot: the real transport puts the admission protocols in the handshake, and only the wire comes back", async () => {
  let offered: string | null = null;
  const server = Deno.serve({ port: 0, onListen() {} }, (req) => {
    offered = req.headers.get("sec-websocket-protocol");
    // The relay answers with the wire protocol alone: the token is never sent back.
    const { socket, response } = Deno.upgradeWebSocket(req, { protocol: RELAY_SUBPROTOCOL });
    socket.onopen = () => socket.close();
    return response;
  });
  try {
    const opened = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    webSocketTransport().dial(
      "ws://127.0.0.1:" + server.addr.port + "/server/" + ADMISSION.id + "/device",
      ADMISSION.protocols,
      { open: () => opened.resolve(), message() {}, closed: () => closed.resolve() },
    );
    await opened.promise;
    await closed.promise;
    assertEquals(offered, ADMISSION.protocols.join(", "));
  } finally {
    await server.shutdown();
  }
});

/**
 * THE DEVICE HALF OF ENTITLEMENT, and the three ways of having no usable lease. A machine with no file, an
 * expired statement and one issued to another device all dial WITHOUT a lease - because the relay answers
 * all three the same way, and the log line a person reads is the same sentence.
 */
Deno.test("loombot: a lease on file is offered beside the token, and one that ran out or names another device is not", async () => {
  const { newLeaseKey, signLease } = await import("../relay/lease_issue.ts");
  const { deviceIdOfKey } = await import("../relay/admission.ts");
  const key = await newLeaseKey();
  const id = await deviceIdOfKey(DEVICE_KEY, PORT);
  const soon = Date.now() + 3_600_000;
  const cases: [string, string | null, string | null][] = [
    [
      "a live lease",
      await signLease(key.jwk, { account: "test", deviceId: id, exp: soon }),
      "lease",
    ],
    [
      "an expired one",
      await signLease(key.jwk, { account: "test", deviceId: id, exp: Date.now() - 1000 }),
      null,
    ],
    [
      "another device lease",
      await signLease(key.jwk, { account: "test", deviceId: "f".repeat(32), exp: soon }),
      null,
    ],
    ["junk", "loom-lease.v1.!!!.!!!", null],
  ];
  for (const [what, lease, wanted] of cases) {
    const transport = new FakeTransport();
    const handle = await startRelay({
      config: CONFIG,
      port: PORT,
      transport,
      log: () => {},
      lease,
    });
    if (wanted === null) {
      // A LEASE THIS MACHINE CANNOT USE MEANS NO DIAL AT ALL (relay.ts, 2026-10-12): expired, another
      // device's, and junk are one answer, and the log carries the sentence that explains it. The clock is
      // the REAL one here: on a clock frozen at 0 an expired lease reads as live.
      //
      // **THE LINK ITSELF IS EXPECTED**: a `handle === null` would also throw away the
      // timer, and a machine in this state could never ask for a lease again. What "no dial" means is the two
      // assertions below: nothing was dialled, and the
      // link has never left `idle` (which is what `serve.ts` reads to say "remote access is off").
      assert(
        handle !== null,
        what + ": the link exists, because the ask for a lease has to stay reachable",
      );
      assertEquals(transport.dials, [], what + ": and no socket was opened");
      assertEquals(handle.client.state, "idle", what + ": and it has never dialled");
      handle.stop();
      continue;
    }

    assert(handle !== null, what + ": the link started (this URL names this device)");
    const offered = transport.protocols[0] ?? [];
    // TWO WITHOUT A LEASE AND THREE WITH ONE, AND NOTHING AFTER THE LEASE (2026-10-30): a capability added
    // quietly would still work and still be dead code.
    assertEquals(
      offered.length,
      wanted === null ? 2 : 3,
      what + ": the offer is the wire and the token" + (wanted === null ? "" : " and the lease") +
        ", and nothing else",
    );
    assert(
      offered.includes(
        "loom-admit." + await (async () => {
          const { admissionToken } = await import("../relay/admission.ts");
          return admissionToken(DEVICE_KEY, PORT);
        })(),
      ),
      what + ": the token is still offered",
    );
    if (wanted !== null) {
      assertEquals(offered[2], lease, what + ": THE lease itself, not a copy of it");
    }
    handle?.stop();
  }
});
Deno.test("loombot: the lease timer sleeps at most a minute, and a link in its backoff is rebuilt", async () => {
  // **THE TWO HALVES OF THE 2027-01-01 DEFECT**, both measured on one machine that sat for 39 hours saying
  // `waiting Nms after K failures (socket closed: code=0 reason="")` and nothing else: a lease that expired
  // unseen, and a press that could not restart the link that was dialling with it.
  const now = 1_798_700_000_000;
  const day = 24 * 60 * 60 * 1000;
  /** THE LAST ASK WAS AN INSTANT AGO, so the ask interval's own floor is what the delay must respect. */
  const askedAt = now - 1_000;
  // ① THE DELAY ITSELF. A wire with a day left on it used to arm ONE timer a day out, and `setTimeout` counts a
  // clock that stops while the machine sleeps: the renewal was due at the lease's expiry and did not happen for
  // 39 hours. NOTHING THE LEASE TIMER ARMS MAY BE MORE THAN A MINUTE AWAY.
  assertEquals(
    leaseArmDelay(now + day, Number.NEGATIVE_INFINITY, now),
    LEASE_ARM_MAX_MS,
    "a lease with a day on it must not put the renewal a day out",
  );
  assert(
    LEASE_ARM_MAX_MS <= LEASE_ASK_RETRY_MS,
    "the ceiling is no wider than the ask interval this file already pays",
  );
  assertEquals(
    leaseArmDelay(now + 30_000, Number.NEGATIVE_INFINITY, now),
    30_000,
    "a wire that dies in thirty seconds is still looked at at ITS OWN expiry, not at the ceiling",
  );
  assertEquals(
    leaseArmDelay(null, askedAt, now),
    LEASE_ASK_RETRY_MS,
    "a machine with no usable wire waits the whole ask interval, and not a tick",
  );
  assertEquals(
    leaseArmDelay(now + 5_000, askedAt, now),
    LEASE_ASK_RETRY_MS - 1_000,
    "AND NEVER SOONER THAN A MINUTE AFTER THE LAST ASK: the wire's own expiry is not allowed to pull it in",
  );
  assertEquals(
    leaseArmDelay(now - day, Number.NEGATIVE_INFINITY, now),
    0,
    "a wire that is ALREADY expired arms for NOW - never a negative delay, which `setTimeout` fires at once",
  );
  // ② THE RULE THE PRESS OBEYS. `loombot/serve.ts` `relayBox.start` is `POST /apis/account/relay`, and it asks
  // THIS function. Putting the guard back to the old `!== "idle"` test makes these assertions red.
  assert(
    shouldRebuild("dialing"),
    "a link in its reconnect backoff is a link a press must REBUILD",
  );
  assert(shouldRebuild("idle"), "a link that has never dialled is a link a press must rebuild");
  assert(shouldRebuild("waiting"), "and one that is waiting out its ladder");
  assert(shouldRebuild("stopped"), "and one that has been stopped");
  assert(!shouldRebuild("live"), "THE ONE STATE A PRESS MUST NOT TOUCH is the link that is up");
  // ③ THE CALL SITE. The delay above is only a number until the LINK hands it to `setTimeout`, and a right
  // pure function with a caller still passing `exp - now` would fix nothing. FakeTime owns `setTimeout` here,
  // so this spy records what the link asked for and passes it straight on.
  using time = new FakeTime(0);
  const realSetTimeout = globalThis.setTimeout;
  const armed: number[] = [];
  globalThis.setTimeout = ((handler: () => void, timeout?: number) => {
    armed.push(timeout ?? 0);
    return realSetTimeout(handler, timeout);
  }) as typeof globalThis.setTimeout;
  try {
    const key = await newLeaseKey();
    const wire = await wireFor(key.jwk, day);
    const transport = new FakeTransport();
    const handle = (await startRelay({
      config: CONFIG,
      port: PORT,
      transport,
      log: () => {},
      lease: wire,
      renew: () => Promise.resolve({ lease: wire, said: "renewed" }),
    }))!;
    try {
      assertEquals(
        armed[0],
        LEASE_ARM_MAX_MS,
        "the LINK armed its lease timer at the ceiling, not at the wire's expiry: " +
          JSON.stringify(armed.slice(0, 4)),
      );
      assert(
        shouldRebuild(handle.client.state),
        "a link that has not connected yet is not one to leave alone: " + handle.client.state,
      );
      transport.open();
      assertEquals(handle.client.state, "live");
      assert(
        !shouldRebuild(handle.client.state),
        "a link that IS up is the one a press must not stack on",
      );
      transport.drop(1006);
      await advance(time, RELAY_TICK_MS);
      assert(
        shouldRebuild(handle.client.state),
        "a dropped link is in its backoff, which is a state a press may replace: " +
          handle.client.state,
      );
    } finally {
      handle.stop();
    }
    // ④ AND THE CEILING COSTS A HEALTHY MACHINE NO REQUEST: a wire with 120 seconds on it is asked for at ITS
    // OWN expiry - nothing at the minute mark, one ask once the 120 seconds are gone.
    const wire2 = await wireFor(key.jwk, 120_000);
    const transport2 = new FakeTransport();
    let asks = 0;
    const handle2 = (await startRelay({
      config: CONFIG,
      port: PORT,
      transport: transport2,
      log: () => {},
      lease: wire2,
      renew: () => {
        asks++;
        return Promise.resolve({ lease: wire2, said: "renewed" });
      },
    }))!;
    try {
      await advance(time, 60_000);
      assertEquals(asks, 0, "a wire with a minute left on it is asked for NOTHING");
      await advance(time, 61_000);
      assertEquals(asks, 1, "and it is asked for once its own 120 seconds have run out");
    } finally {
      handle2.stop();
    }
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});
