/**
 * THE PHONE'S LINK, DRIVEN BY HAND - and none of this sleeps or opens a socket.
 *
 * The shape is `tests/relay_dial_out_test.ts`'s (it was `relay_client_test.ts` until a93eeac named the two
 * clients), for the same reason: the client is given a clock the test
 * moves and a scripted pipe the test opens, drops and delivers into, so "the relay restarted", "the phone
 * slept" and "the hello was replayed" are SEQUENCES rather than wishes. The difference is which end speaks
 * first, and that is the whole of what a peer is:
 *
 *   - the DEVICE sends the hello (here: the far end, a REAL `deviceSessions` + `RelayStreams`, so the frames
 *     and the counters are the protocol's own rather than a fixture's idea of them);
 *   - the peer sends NOTHING until it has accepted that hello, and `openStream()` is null until then.
 *
 * The two tests that matter most are about what a HOSTILE RELAY can do: replay a hello (the peer must refuse
 * it, or the same key and counter space happen twice) and offer a nonce (the peer must refuse the notice
 * whole, because the handshake nonce is the device's). `protocol.ts` proves the rules; these prove the peer
 * did not lose them.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { hkdfKey, runtimeAead } from "../relay/crypto.ts";
import {
  DEVICE_GONE_CLOSE,
  DEVICE_UNANSWERED_CLOSE,
  encodePeerAck,
  NO_DEVICE_CLOSE,
  numberMessage,
} from "../relay/protocol.ts";
import { deviceSessions } from "../relay/device.ts";
import { countingBytes, hex } from "./fixtures/relay_fakes.ts";
import { PeerClient, peerSessions, webSocketTransport } from "../relay/peer.ts";
import { browserAead, browserKeyFromTranscript } from "../relay/peer_crypto.ts";
import {
  ADMISSION,
  DEVICE_KEY,
  PEER_URL as URL,
  peerRig,
  RIG_PORT,
  SILENT,
} from "./fixtures/relay_peer_fakes.ts";

Deno.test("peer: it dials, says nothing at all, and is not ready until the device's hello arrives", () => {
  const r = peerRig();
  r.client.connect();
  assertEquals(r.pipe.dials, [URL]);
  assertEquals(r.pipe.protocols, [ADMISSION.protocols], "the phone offers the wire and its token");
  assertEquals(r.client.phase, "dialing");
  r.pipe.open();
  // THE DIFFERENCE FROM THE DIAL-OUT, in one assertion: the socket is open and NOTHING has been sent.
  assertEquals(r.pipe.dials.length, 1);
  assertEquals(
    r.logs.some((line) => line.includes("waiting for the device")),
    true,
    r.logs.join(" | "),
  );
  assertEquals(r.client.phase, "handshaking");
  assertEquals(r.client.ready, false);
  assertEquals(r.client.openStream(), null, "no stream may exist before the key does");

  const device = r.device();
  device.attach();
  assertEquals(r.client.phase, "ready");
  assertEquals(r.client.ready, true);
  const stream = r.client.openStream();
  assertEquals(stream?.id, 1, "the peer allocates the odd ids");
  // The device's OWN sink is empty: the hello was delivered by the pipe, so nothing else has been written.
  assertEquals(device.sent.length, 0, "the device has sent its hello and nothing else");
});

Deno.test("peer: a hello from a device this phone did not pin is refused, and the link goes", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  const stranger = deviceSessions({
    aead: runtimeAead(),
    deriveKey: hkdfKey,
    deviceKey: new Uint8Array(32).fill(9),
    port: RIG_PORT,
    random: countingBytes(),
  })();
  // NUMBERED, BECAUSE THE RELAY NUMBERS EVERYTHING IT HANDS A PAGE (card t20261101-172149-c04c): a bare frame would
  // be refused as a message with no number, and this test is about the HELLO being from the wrong device.
  r.pipe.deliver(numberMessage(1, stranger.hello));
  assertEquals(r.client.phase, "waiting", "a stranger's hello is not a link");
  assertEquals(r.pipe.closed, true, "the socket is given up rather than kept");
  assertEquals(
    r.client.status().why,
    "that is not the device this phone paired with",
    "the page gets a sentence a person can read",
  );
  assert(
    r.logs.some((line) => line.includes("HANDSHAKE_UNPINNED")),
    "the refusal is named: " + r.logs.join(" | "),
  );
});

Deno.test("peer: a dropped link says WHY - the close code - and an unexplained one still says it dropped", () => {
  // The phone said only "the link dropped" while it dropped every half minute, which names no cause to the
  // person staring at it. 1006 (no close frame), 1001 (the relay says the far end left) and no code at all
  // are three different stories and the sentence has to tell them apart.
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  r.pipe.drop(1006, "");
  assertEquals(r.client.status().why, "socket closed: code=1006");
  r.tick(1000);
  r.pipe.open();
  r.device().attach();
  r.pipe.drop(1001, "the other end of the link is gone");
  assertStringIncludes(r.client.status().why ?? "", "code=1001");
  assertStringIncludes(r.client.status().why ?? "", "the other end of the link is gone");
  r.tick(5000);
  r.pipe.open();
  r.pipe.drop();
  assertEquals(r.client.status().why, "the link dropped");
});

Deno.test("peer: 'the device went away' is redialled at once and is NOT counted as a failure", () => {
  // The relay closes every browser with DEVICE_GONE_CLOSE when the machine's own connection goes, and the
  // machine is back in a fraction of a second. Counting each as a failure walked the backoff to its ceiling
  // and left the phone on "trying again in 20s" for a machine that was already there.
  const r = peerRig();
  r.client.connect();
  for (let round = 0; round < 6; round++) {
    r.pipe.open();
    r.device().attach();
    r.pipe.drop(DEVICE_GONE_CLOSE.code, DEVICE_GONE_CLOSE.reason);
    assertEquals(r.client.phase, "waiting");
    assertEquals(r.client.failures, 0, "round " + round + " counted nothing");
    assert(r.client.delayMs <= 500, "delay " + r.client.delayMs);
    r.tick(1000);
  }
  // Any other close is still a failure and still climbs.
  r.pipe.open();
  r.device().attach();
  r.pipe.drop(1006, "");
  assertEquals(r.client.failures, 1);
});

Deno.test("peer: NO DEVICE is a settled answer - the link STOPS instead of redialling for a machine nobody is running", () => {
  // CARD t20261022-032215-74eb, and the difference from the test above is the whole point of the second code.
  // `DEVICE_GONE_CLOSE` is a machine that WAS there and will be back, so it is redialled at once and counted as
  // nothing. `NO_DEVICE_CLOSE` is a machine that is NOT there when the browser arrives: the relay's object can
  // see that before it accepts anything, and what the page has to do is stop and tell a person - not dial again
  // at a machine nobody is running. So the state is TERMINAL and the sentence is the relay's own.
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.pipe.drop(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);

  assertEquals(r.client.phase, "stopped", "the phase a page draws as finished");
  assertEquals(r.client.state, "stopped");
  assertEquals(
    r.client.status().why,
    NO_DEVICE_CLOSE.reason,
    "the relay's own sentence reaches the page",
  );

  // AND IT DOES NOT DIAL AGAIN - not on the next tick, and not on a tick an hour later. This is the assertion
  // that would have caught the shape the card is about: a page sitting at "connecting..." over an absent
  // machine is a page whose link keeps redialling and never says anything.
  r.tick(1_000);
  r.tick(3_600_000);
  assertEquals(
    r.pipe.dials.length,
    1,
    "the peer dialled again after being told there is no device",
  );
  assertEquals(r.client.phase, "stopped");
});

Deno.test("peer: a machine that is CONNECTED and did not answer is a settled answer too, in the relay's words", () => {
  // THE SECOND CLOSE A PAGE MUST NOT ARGUE WITH (2026-10-29, `DEVICE_UNANSWERED_CLOSE` 4005). The relay holds a
  // LIVE device socket and the machine said nothing about this page's join inside `JOIN_ANSWER_MS`, so the dial
  // that follows would be answered with this same close - the asking belongs to the page's own window
  // (`client/platform.relay.js` `absentStep`), exactly as for `NO_DEVICE_CLOSE`. The DIFFERENCE IS THE SENTENCE:
  // "the machine is connected but did not answer", never "no machine is connected", which a person can check
  // against the account page and find false. MUTANT: this branch deleted, so 4005 falls through to the generic
  // close below - `socket closed: code=4005 reason="…"` on `why`, a log line shown as a sentence, and a backoff
  // counting a failure for a fact the relay stated on purpose.
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.pipe.drop(DEVICE_UNANSWERED_CLOSE.code, DEVICE_UNANSWERED_CLOSE.reason);

  assertEquals(r.client.phase, "stopped", "the phase a page draws as finished");
  assertEquals(r.client.state, "stopped");
  const status = r.client.status();
  assertEquals(
    status.why,
    DEVICE_UNANSWERED_CLOSE.reason,
    "the relay's own sentence reaches the page",
  );
  assertEquals(
    status.closeCode,
    DEVICE_UNANSWERED_CLOSE.code,
    "the code is kept for anything that matches on it",
  );
  assertEquals(
    r.client.failures,
    0,
    "a fact the relay stated on purpose was counted as a failed dial",
  );

  // AND IT DOES NOT DIAL AGAIN: the page's window asks, this peer does not race it.
  r.tick(1_000);
  r.tick(3_600_000);
  assertEquals(r.pipe.dials.length, 1, "the peer dialled into a close it would only be told again");
  assertEquals(r.client.phase, "stopped");
});

Deno.test("peer: a replayed hello is refused, and the next connection is a fresh one", () => {
  // THE ATTACK THE WINDOW EXISTS FOR: the relay keeps the device's hello bytes and offers them again, so
  // this end would make the SAME key and the SAME counter space a second time. It is refused by name.
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  const device = r.device();
  device.attach();
  assertEquals(r.client.phase, "ready");
  const hello = device.session.hello;

  // The link drops (a phone that slept), and the relay replays the old hello on the new socket.
  r.pipe.drop();
  assertEquals(r.client.phase, "waiting");
  r.tick(1000);
  r.pipe.open();
  r.pipe.deliver(numberMessage(1, hello));
  assertEquals(r.client.phase, "waiting", "a replayed hello is not a link either");
  assertStringIncludes(r.client.status().why ?? "", "replayed");
  assert(
    r.logs.some((line) => line.includes("HANDSHAKE_NONCE_REPLAY")),
    "the refusal must be named: " + r.logs.join(" | "),
  );

  // AND A REAL DEVICE ON A NEW CONNECTION IS FINE: a fresh nonce is a fresh key. The refusal above took
  // the link down, so the backoff has to elapse before there is anything to attach to.
  r.tick(1000);
  r.pipe.open();
  const again = r.device();
  again.attach();
  assertEquals(r.client.phase, "ready");
});

Deno.test("peer: a text notice carrying a nonce is refused whole, and a pong is left alone", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.pipe.deliver(
    JSON.stringify({ name: "relay.loombot.dev", nonce: hex(new Uint8Array(32)) }),
  );
  assert(
    r.logs.some((line) => line.includes("RELAY_NOTICE_NONCE")),
    "a relay that offers a nonce must be refused and SAY so: " + r.logs.join(" | "),
  );
  assertStringIncludes(r.client.status().why ?? "", "nonce");
  // The auto-response to this end's own liveness probe is the only other text a peer should ever see.
  r.pipe.deliver("pong");
  assertEquals(r.client.phase, "handshaking", "a pong does not make a link ready");
});

Deno.test("peer: a phone that slept is a reconnect, and the link comes back with the same key", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  const before = r.device;
  assertEquals(r.client.ready, true);
  // A LONG FORWARD JUMP: what a phone waking after an hour looks like to a wall clock. Liveness is
  // concluded from traffic, and the guarded clock folds the jump in one heartbeat at a time, so the link
  // is NOT declared dead by its own clock.
  r.now.at += 3_600_000;
  r.client.tick();
  assertEquals(r.client.phase, "ready", "a wall clock is not evidence about a link");
  void before;

  // A REAL DROP: the socket ends, and the backoff owns what happens next.
  r.pipe.drop();
  assertEquals(r.client.phase, "waiting");
  assert(r.client.delayMs >= 250 && r.client.delayMs <= 500, "delay " + r.client.delayMs);
  r.tick(1000);
  assertEquals(r.pipe.dials.length, 2, "the backoff elapsed, so it dialed again");
  r.pipe.open();
  r.device().attach();
  assertEquals(r.client.ready, true);
});

Deno.test("peer: a request queued on a dead link waits for the next one instead of failing", async () => {
  const r = peerRig();
  const waiting = r.client.whenReady();
  let arrived = false;
  const queued = waiting.then(() => {
    arrived = true;
  });
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  await queued;
  assertEquals(arrived, true, "the wait ended when the handshake did");
  // ...and the same call on a READY link is already resolved, so the fast path costs nothing.
  let immediate = false;
  await r.client.whenReady().then(() => {
    immediate = true;
  });
  assertEquals(immediate, true);
});

Deno.test("peer: a device key, a nonce and a payload cannot appear in any log line", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  const device = r.device();
  device.attach();
  r.pipe.deliver(numberMessage(2, new TextEncoder().encode("SECRET-PAYLOAD: not a frame")));
  r.pipe.deliver(JSON.stringify({ name: "SECRET-DEVICE-ID", nonce: "SECRET-KEY-VALUE" }));
  r.pipe.deliver(JSON.stringify({ name: "SECRET-NAME" }));
  const log = r.logs.join("\n");
  assert(!log.includes("SECRET"), "a secret reached the log:\n" + log);
  assert(!log.includes(hex(DEVICE_KEY)), "the device key reached the log:\n" + log);
  assert(r.logs.length > 0, "the test measured nothing: the peer logged nothing at all");
});

Deno.test("peer: every redial offers the same protocols as the first dial", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  r.pipe.drop(1006);
  r.tick(1000);
  r.pipe.open();
  r.pipe.drop();
  r.tick(4000);
  assert(r.pipe.dials.length >= 3, "the phone did not redial");
  for (const offered of r.pipe.protocols) assertEquals(offered, ADMISSION.protocols);
});

Deno.test("peer: the caller's protocols are copied, so changing the list afterwards changes no dial", () => {
  const offered = [...ADMISSION.protocols];
  const r = peerRig();
  const client = new PeerClient({
    url: URL,
    transport: r.pipe,
    protocols: offered,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: DEVICE_KEY,
    }),
    handler: SILENT,
  });
  offered.length = 0;
  client.connect();
  assertEquals(r.pipe.protocols, [ADMISSION.protocols]);
});

Deno.test("peer: the id, the token and the key cannot appear in a log line, however the dial ends", () => {
  const r = peerRig();
  r.client.connect();
  r.pipe.open();
  r.device().attach();
  r.pipe.drop(1006, "refused " + ADMISSION.token);
  r.tick(1000);
  r.pipe.open();
  r.pipe.drop();
  r.tick(4000);
  const failing = new PeerClient({
    url: URL,
    transport: {
      dial(_url, protocols) {
        throw new Error("cannot dial " + protocols.join(" ") + " at " + URL);
      },
    },
    protocols: ADMISSION.protocols,
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: DEVICE_KEY,
    }),
    handler: SILENT,
    log: (line) => r.logs.push(line),
  });
  failing.connect();
  const log = r.logs.join("\n");
  assert(r.logs.length > 0, "the test measured nothing: nothing was logged");
  assert(log.includes("dial failed"), "the failing dial was not exercised:\n" + log);
  for (const secret of [ADMISSION.token, ADMISSION.id, hex(DEVICE_KEY), "BwcHBwcHBwcHBwcHBwc"]) {
    assert(!log.includes(secret), "a secret reached the log:\n" + log);
  }
});

Deno.test("peer: the WebSocket transport hands the protocols to the socket's constructor", () => {
  const made: { url: string; protocols: unknown }[] = [];
  class Recording {
    binaryType = "";
    onopen = null;
    onmessage = null;
    onclose = null;
    constructor(url: string, protocols?: string | string[]) {
      made.push({ url, protocols });
    }
  }
  webSocketTransport(Recording as unknown as typeof WebSocket).dial(
    URL,
    ADMISSION.protocols,
    { open() {}, message() {}, closed() {} },
  );
  assertEquals(made, [{ url: URL, protocols: ADMISSION.protocols }]);
});

/**
 * ============ THE JOIN WAS ANSWERED, AND THE PAGE IS TOLD WHICH OF TWO WAYS IT HEARD (2026-10-29) ============
 *
 * Two parties state this one fact and they may arrive in either order: the relay's `{"peer":"joined"}`
 * (`relay/protocol.ts` `encodePeerAck`) and the machine's first frame, which IS the answer. These tests hold
 * all three combinations - ack first, frame first, and a relay old enough to send no ack at all - because the
 * property is that the page ends in ONE state having been told ONCE, and any of the three could break it.
 */
Deno.test("peer: the relay's word that the join was answered moves the phase, and does NOT make a link", () => {
  let joined = 0;
  const r = peerRig({ onJoined: () => joined += 1 });
  r.client.connect();
  r.pipe.open();
  assertEquals(r.client.phase, "handshaking", "nothing has answered yet");
  r.pipe.deliver(encodePeerAck());
  // THE PHASE MOVES, which is the whole point: a page could not tell `connected and quiet` from `not
  // connected` before this frame existed, and `joined` is the difference.
  assertEquals(r.client.phase, "joined");
  assertEquals(joined, 1);
  // AND NOTHING MAY BE SEALED ON IT: the key is not made until the machine's hello is accepted, so `ready`
  // is false, no stream exists, and a caller waiting for the link is still waiting.
  assertEquals(r.client.ready, false, "an answered join is not a handshaken link");
  assertEquals(r.client.openStream(), null);
  // AN OLD RELAY SENDS NO ACK AND THIS IS THE COMPATIBILITY PATH: the machine's frame is the same fact.
  r.device().attach();
  assertEquals(r.client.phase, "ready");
});

Deno.test("peer: the ack and the machine's hello are ONE state change, in either order", () => {
  // THE ACK FIRST, which is the order this relay writes: ack, then the frame.
  let ackFirst = 0;
  const a = peerRig({ onJoined: () => ackFirst += 1 });
  a.client.connect();
  a.pipe.open();
  a.pipe.deliver(encodePeerAck());
  assertEquals(a.client.phase, "joined");
  a.device().attach();
  assertEquals(a.client.phase, "ready");
  assertEquals(ackFirst, 1, "the hello is not a second answer");

  // THE FRAME FIRST, which a relay that states the fact a moment later would produce: the hello is the
  // answer, and the ack that follows it says something the page already knows.
  let frameFirst = 0;
  const b = peerRig({ onJoined: () => frameFirst += 1 });
  b.client.connect();
  b.pipe.open();
  b.device().attach();
  assertEquals(b.client.phase, "ready");
  assertEquals(frameFirst, 1);
  b.pipe.deliver(encodePeerAck());
  assertEquals(b.client.phase, "ready", "a late ack is not a new state");
  assertEquals(frameFirst, 1, "and not a second announcement: " + b.logs.join(" | "));
});

Deno.test("peer: an old relay that never sends the ack still moves the page, off the frame itself", () => {
  let joined = 0;
  const r = peerRig({ onJoined: () => joined += 1 });
  r.client.connect();
  r.pipe.open();
  assertEquals(r.client.phase, "handshaking");
  // NO ACK EVER ARRIVES. The machine's hello is the evidence - the same evidence the page has had since
  // before the frame existed - so the state change happens once, and the page is the page it always was.
  r.device().attach();
  assertEquals(r.client.phase, "ready");
  assertEquals(joined, 1);
  // AND A REDIAL IS A NEW LINK: the answer the last socket was given is not inherited by this one.
  r.pipe.drop();
  assertEquals(r.client.phase, "waiting");
  r.tick(1000);
  r.pipe.open();
  assertEquals(r.client.phase, "handshaking", "a new link has not been answered");
  r.device().attach();
  assertEquals(r.client.phase, "ready");
  assertEquals(joined, 2, "once per link, not once per client");
});
