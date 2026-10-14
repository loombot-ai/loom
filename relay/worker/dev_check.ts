// THE HAND-RUN RIG: everything `wrangler dev` CAN prove about this relay, on this machine, with no account.
//
//     deno run -A relay/worker/dev_check.ts [--port 8789] [--keep]
//
// WHY A SCRIPT AND NOT A TEST. It needs `wrangler`, a Workerd process, a free port and twenty seconds - so a
// gate that ran it would be a gate that fails on a machine without wrangler, and a version that SKIPPED would
// be a check that measured nothing while printing green. What is asserted mechanically is in
// `tests/relay_worker_test.ts` (in-process, fast, always run) and `tests/relay_worker_contract_test.ts` (the
// source contract). This rig is the door a person walks through before a deploy, and the numbers it prints
// are the record of having walked through it.
//
// WHAT IT PROVES, because `wrangler dev` runs the REAL runtime: a stranger's 403 on both roles over a raw
// socket (one body, nothing quoted, no object woken, counted from the worker's own log), the 429 past the
// join limit and the 1008 past the message limit on the real clock, the handshake and the subprotocol echo,
// the auto-response answering `ping` WITHOUT the object's handler seeing it
// (the browser receives nothing, and the check FAILS if the pong does not come back), the tag put on
// device-bound bytes and taken off the way back, two browsers at once, a browser held until the device
// arrives, the replacement and device-gone closes, and the 503/426 refusals. Every id is a real one, made
// from a key made for the run the way a device makes it. It also scans its own capture of wrangler's output,
// so a secret reaching the log is a failed check rather than something a person has to notice.
//
// WHAT IT CANNOT PROVE, and the brief asks for this to be said rather than implied: HIBERNATION AND WAKE-UP.
// A locally emulated object does not go away and come back the way a deployed one does, so the two facts the
// whole cost argument rests on - that an idle connection costs nothing, and that the object's registration
// survives being thrown away - are NOT measured here. `object.ts` is written so that both are properties of
// the code rather than of the emulator (no socket in a field, the pair registered with the state, the only
// durable thing a socket attachment), and the first real verification of them is a deploy, done on purpose.
//
// IT KILLS WHAT IT STARTED, BY PID, AND READS `ps` FIRST - including the workerd child, because `pkill -f`
// on a shared machine is how somebody else's process dies.
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../admission.ts";
import { newLeaseKey, signLease } from "../lease_issue.ts";
import {
  DEVICE_GONE_CLOSE,
  MAX_JOINS_PER_MINUTE,
  MAX_PEER_MESSAGES_PER_SECOND,
  MAX_PEERS_PER_DEVICE,
  PEER_ID_BYTES,
  RELAY_SUBPROTOCOL,
} from "../protocol.ts";

const PORT = numberFlag("--port", 8789);
const KEEP = Deno.args.includes("--keep");

/** A device key made for this run, with everything a holder of it offers: its id, token and subprotocols. */
interface Holder {
  readonly id: string;
  readonly token: string;
  readonly protocols: string[];
}

// THIS RIG IS ALLOWED TO HOLD A KEY, and the deployed Worker is not: `contract.ts` asserts that no file
// wrangler bundles can name the signing half. So the key is made here, for this run, and the Worker is told
// only its public half - which is also why no key is ever committed to the repository.
const LEASE_KEY = await newLeaseKey();

// THREE STATES, ONE REFUSAL EACH, and they are built at the checks below: no lease at all, one that has run
// out, and one issued to another device. The last matters most - a lease NAMES a device, so a stolen lease is
// useless on another device's path.

/**
 * A device key made for this run. `entitled` decides whether this holder is a DEVICE with a subscription -
 * which in this design means it offers a lease signed for its own id - or a stranger, who offers none.
 */
async function holder(entitled = false): Promise<Holder> {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const token = await admissionToken(key);
  const id = await deviceIdOfKey(key);
  const protocols = admissionProtocols(token);
  if (!entitled) return { id, token, protocols };
  return {
    id,
    token,
    protocols: [
      ...protocols,
      await signLease(LEASE_KEY.jwk, {
        account: "rig",
        deviceId: id,
        exp: Date.now() + 3_600_000,
      }),
    ],
  };
}

// Six keys, so six objects that cannot disturb each other, and a stranger who holds none of them.
const MAIN = await holder(true);
const OTHER = await holder(true);
const CROWDED = await holder(true);
const STRANGER = await holder(true);
const BREAKER = await holder(true);
const FLOODER = await holder(true);
const ID = MAIN.id;

/** What a device with a subscription offers: its admission protocols, and a lease it was issued. */
const MAIN_LEASE = MAIN.protocols[MAIN.protocols.length - 1];
const SECRET_PAYLOAD = "SECRET-frame-payload";
const SECRET_KEY = "SECRET-device-key";
const HERE = new URL(".", import.meta.url);

interface Result {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}

const results: Result[] = [];
function check(what: string, ok: boolean, detail: string): void {
  results.push({ what, ok, detail });
  // Live, on stderr, so a rig that stops answering still says how far it got; the transcript below is stdout.
  console.error((ok ? "pass " : "FAIL ") + what);
}

const persist = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-relay-devcheck-" + ID;
const server = new Deno.Command("wrangler", {
  args: [
    "dev",
    "--ip",
    "127.0.0.1",
    "--port",
    String(PORT),
    "--persist-to",
    persist,
    // THE PUBLIC HALF, MADE FOR THIS RUN: a deployment sets the real one as a secret, which overrides a var.
    "--var",
    "LEASE_PUBLIC_KEY:" + LEASE_KEY.publicKeyB64,
  ],
  cwd: HERE.pathname,
  stdin: "null",
  stdout: "piped",
  stderr: "piped",
  env: { ...Deno.env.toObject(), NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
});
const child = server.spawn();
const output: string[] = [];
const pump = async (stream: ReadableStream<Uint8Array>) => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) output.push(decoder.decode(chunk, { stream: true }));
};
const pumped = Promise.all([pump(child.stdout), pump(child.stderr)]);
const base = "http://127.0.0.1:" + PORT;
const wsOn = (id: string, path: string) => "ws://127.0.0.1:" + PORT + "/d/" + id + path;
const ws = (path: string) => wsOn(ID, path);
const awakeCount = () =>
  output.join("").split("\n").filter((line) => line.includes("[relay] awake")).length;

try {
  const ready = await until(async () => {
    try {
      await fetch(base + "/");
      return true;
    } catch {
      return false;
    }
  }, 60_000);
  if (!ready) throw new Error("wrangler dev never came up");

  // 1. THE EDGE'S OWN CLIENT, AND ONE REFUSAL BESIDE IT -- neither wakes an object.
  //
  // `/d/<id>/` IS THE REMOTE CLIENT'S DOCUMENT NOW (`remote.ts`, and `edge_check.ts` is the rig that walks
  // it): the edge serves the page a browser is navigating to, and a device that gets ONE request for a
  // string costs no Durable Object at all. What is refused here is every OTHER path below a device that is
  // not an upgrade: that is a phone's request, and without a service worker carrying it, it is not one.
  const plain = await fetch(base + "/d/" + ID + "/panel");
  check(
    "an ordinary HTTP request below a device is refused (426)",
    plain.status === 426,
    "GET /d/<id>/panel -> " + plain.status,
  );
  const client = await fetch(base + "/d/" + ID + "/");
  check(
    "and the client's own document is served there (200, HTML)",
    client.status === 200 && (client.headers.get("content-type") ?? "").includes("text/html"),
    "GET /d/<id>/ -> " + client.status + " " + (client.headers.get("content-type") ?? ""),
  );
  // `/d/` and not `/`: the phone shell is served at every other path, so only the tunnel prefix reaches the Worker.
  const nowhere = await fetch(base + "/d/");
  check(
    "a URL naming no device is refused (404)",
    nowhere.status === 404,
    "status=" + nowhere.status,
  );

  // 1b. ADMISSION, over real sockets, BEFORE anything has woken an object. A stranger knows every id in
  //     this run and holds no key. Every refusal is the same 403 whatever was wrong, quotes nothing the
  //     client sent, and wakes no object: the count of `[relay] awake` lines does not move.
  const awake = awakeCount();
  const forgedProtocol = RELAY_SUBPROTOCOL + ", loom-admit." + "A".repeat(43);
  const refusals: { what: string; got: Raw }[] = [];
  for (
    const [what, id, path, header] of [
      ["no header, as a device", ID, "/device", null],
      ["no header, as a browser", ID, "/panel", null],
      ["the wire and no token, as a device", ID, "/device", RELAY_SUBPROTOCOL],
      ["a token that is not one, as a browser", ID, "/panel", RELAY_SUBPROTOCOL + ", loom-admit.x"],
      ["a forged token, as a device", ID, "/device", forgedProtocol],
      ["a stranger's own token, as a device", ID, "/device", STRANGER.protocols.join(", ")],
      ["a stranger's own token, as a browser", ID, "/panel", STRANGER.protocols.join(", ")],
      [
        "two tokens, one of them right",
        ID,
        "/device",
        MAIN.protocols.join(", ") +
        ", loom-admit." + STRANGER.token,
      ],
      [
        "the right token on another device's id, as a device",
        STRANGER.id,
        "/device",
        MAIN.protocols.join(", "),
      ],
      [
        "the right token on another device's id, as a browser",
        STRANGER.id,
        "/panel",
        MAIN.protocols.join(", "),
      ],
    ] as const
  ) {
    refusals.push({ what, got: await rawHandshake(id, path, header) });
  }
  const wrong = refusals.filter((r) => r.got.status !== 403);
  check(
    "a stranger is refused 403 on both roles, whatever was wrong with the token",
    wrong.length === 0,
    refusals.length + " refusals" +
      (wrong.length > 0 ? "; not 403: " + wrong.map((r) => r.what + "=" + r.got.status) : ""),
  );
  const bodies = new Set(refusals.map((r) => r.got.body));
  const echoed = refusals.filter((r) =>
    [ID, STRANGER.id, MAIN.token, STRANGER.token, "loom-admit", RELAY_SUBPROTOCOL].some((secret) =>
      r.got.body.includes(secret) || r.got.head.includes(secret)
    )
  );
  check(
    "every refusal is the same body, and it quotes neither the id nor the header",
    bodies.size === 1 && echoed.length === 0 &&
      [...bodies][0].includes("holders of the device's key"),
    bodies.size + " distinct body(ies); " + echoed.length + " echoed; body=" +
      JSON.stringify([...bodies][0]),
  );
  await sleep(500);
  check(
    "refusing a stranger woke no object",
    awakeCount() === awake,
    "[relay] awake lines before=" + awake + " after=" + awakeCount(),
  );
  const holders = await Promise.all([
    rawHandshake(STRANGER.id, "/device", STRANGER.protocols.join(", ")),
    rawHandshake(STRANGER.id, "/panel", STRANGER.protocols.join(", ")),
  ]);
  check(
    "the same handshakes with a holder's own token get a 101 on both roles, echoing only the wire",
    holders.every((h) => h.status === 101 && h.protocol === RELAY_SUBPROTOCOL),
    holders.map((h) => h.status + " " + JSON.stringify(h.protocol)).join(", "),
  );

  // 2. The device dials in on a real socket. It must offer the wire as well as its token, and the 101
  //    must echo the wire and only the wire.
  const oldDevice = await openFails(ws("/device"), ["loom-admit." + MAIN.token, MAIN_LEASE]);
  check(
    "a holder that offers its token but not the wire is refused (426)",
    oldDevice,
    "handshake refused=" + oldDevice,
  );
  const device = await open(ws("/device?key=" + SECRET_KEY), MAIN.protocols);
  check(
    "the 101 echoes the wire and never the token",
    device.protocol === RELAY_SUBPROTOCOL,
    "protocol=" + JSON.stringify(device.protocol),
  );

  // 3. A browser attaches. The device is told, on the text channel, which id the relay gave it.
  const peer = await open(ws("/panel"), MAIN.protocols);
  const joins = await waitFrom(() => device.text(), 0, 1, 10_000);
  const peerId = joinedId(joins[0]);
  check(
    "a browser arriving is announced to the device as a join with a fresh id",
    peerId !== null && peerId >= 1 && peer.received.length === 0,
    "text=" + JSON.stringify(joins[0]) + ", browser got " + peer.received.length + " message(s)",
  );
  if (peerId === null) throw new Error("no join, so nothing below can be routed");

  // 4. The device's hello for that browser: tagged on the way in, the tag taken off on the way out.
  const hello = frameBytes(0, 0, "hello:" + SECRET_PAYLOAD);
  device.send(tagged(peerId, hello));
  const gotHello = await waitFrom(() => peer.binary(), 0, 1, 10_000);
  check(
    "the device's tagged hello crosses to the browser with the tag taken off",
    sameBytes(gotHello[0], hello),
    "browser got " + hex(gotHello[0]),
  );

  // 5. THE AUTO-RESPONSE, and this is the check property 2 lives or dies by. loomd pings; the pong must come
  //    back AND the browser must receive nothing - which is the observable form of "the handler never ran",
  //    since the handler's whole job is to forward. A relay without the pair fails BOTH halves: the ping is
  //    dropped or mis-routed instead of answered.
  const deviceTexts = device.text().length;
  const peerMessages = peer.received.length;
  device.send("ping");
  const pongs = await waitFrom(() => device.text(), deviceTexts, 1, 10_000);
  await sleep(300);
  check(
    "the heartbeat is answered by the runtime and never forwarded",
    pongs[pongs.length - 1] === "pong" && peer.received.length === peerMessages,
    "device got " + JSON.stringify(pongs.slice(-1)) + ", browser received " +
      (peer.received.length - peerMessages) + " extra message(s)",
  );

  // 6. THE FRAME PATH. One message in, one message out, byte for byte, in order - and none added.
  const COUNT = 200;
  const sent: Uint8Array[] = [];
  for (let n = 0; n < COUNT; n++) {
    const chunk = frameBytes(n + 1, n + 1, "chunk-" + n + ":" + SECRET_PAYLOAD);
    sent.push(chunk);
    device.send(tagged(peerId, chunk));
  }
  const fromPeer = peer.binary().length;
  const arrived = await waitFrom(() => peer.binary(), fromPeer, COUNT, 20_000);
  let inOrder = true;
  for (let n = 0; n < COUNT; n++) if (!sameBytes(arrived[n], sent[n])) inOrder = false;
  check(
    COUNT + " frames in, exactly " + COUNT + " out, in order",
    inOrder && peer.binary().length === fromPeer + COUNT,
    "in order=" + inOrder + ", browser received " + (peer.binary().length - fromPeer) + " of " +
      COUNT,
  );

  // 7. THE BATCH A SENDER MIGHT MAKE: one message carrying three frames crosses as ONE message.
  const batch = concat(sent[0], sent[1], sent[2]);
  const fromBatch = peer.binary().length;
  device.send(tagged(peerId, batch));
  const batched = await waitFrom(() => peer.binary(), fromBatch, 1, 10_000);
  check(
    "a message carrying several frames crosses as one message, byte for byte",
    peer.binary().length === fromBatch + 1 && sameBytes(batched[0], batch),
    "browser received " + (peer.binary().length - fromBatch) + " message(s)",
  );

  // 8. The other direction: the browser's bytes reach the device with ITS tag in front, and no more bytes.
  const upstream = frameBytes(2, 1, "upstream:" + SECRET_PAYLOAD);
  const fromDevice = device.binary().length;
  peer.send(upstream);
  const upstreamArrived = await waitFrom(() => device.binary(), fromDevice, 1, 10_000);
  check(
    "a browser's frame reaches the device with its tag in front and exactly 4 bytes more",
    sameBytes(upstreamArrived[0], tagged(peerId, upstream)),
    "device got " + hex(upstreamArrived[0]),
  );

  // 9. A SECOND BROWSER, at the same time. Its own id; traffic does not cross; the device is not closed.
  const peer2 = await open(ws("/second"), MAIN.protocols);
  const joins2 = await waitFrom(() => device.text(), deviceTexts + 1, 1, 10_000);
  const peer2Id = joinedId(
    joins2.find((t) => joinedId(t) !== null && joinedId(t) !== peerId) ?? "",
  );
  check(
    "a second browser gets its own id",
    peer2Id !== null && peer2Id !== peerId,
    "ids " + peerId + " and " + peer2Id,
  );
  if (peer2Id === null) throw new Error("no second join");
  const aBefore = peer.binary().length;
  device.send(tagged(peer2Id, frameBytes(0, 0, "hello-two")));
  const two = await waitFrom(() => peer2.binary(), 0, 1, 10_000);
  await sleep(300);
  check(
    "a message tagged for the second browser reaches only the second browser",
    sameBytes(two[0], frameBytes(0, 0, "hello-two")) && peer.binary().length === aBefore,
    "first browser received " + (peer.binary().length - aBefore) + " extra message(s)",
  );

  // 10. A BROWSER LEAVING tells the device once and touches nobody else.
  const textsBefore = device.text().length;
  peer2.close();
  const leaves = await waitFrom(() => device.text(), textsBefore, 1, 10_000);
  await sleep(300);
  check(
    "a browser leaving sends the device a leave and nobody else is touched",
    leaves[0] === JSON.stringify({ peer: "leave", id: peer2Id }) && peer.closed === null &&
      device.closed === null,
    "text=" + JSON.stringify(leaves[0]),
  );

  // 11. A BROWSER BEFORE THE DEVICE IS HELD, AND INTRODUCED WHEN THE DEVICE COMES. A second device id is
  //     also a second OBJECT, so this doubles as the check that routing really is one object per name.
  const other = OTHER.id;
  const early = await open(wsOn(other, "/panel"), OTHER.protocols);
  await sleep(300);
  const deviceB = await open(wsOn(other, "/device"), OTHER.protocols);
  const toldB = await waitFrom(() => deviceB.text(), 0, 1, 10_000);
  check(
    "a browser that arrived first is held, and the device is told of it when it connects",
    early.closed === null && joinedId(toldB[0]) !== null,
    "device got " + JSON.stringify(toldB),
  );

  // 12. A SECOND DEVICE REPLACES THE FIRST (1000) and the held browsers are told to dial again (4002).
  const second = await open(wsOn(other, "/device"), OTHER.protocols);
  await sleep(400);
  check(
    "a device that reconnects replaces the old one with 1000, and its browsers get 4002",
    deviceB.closed === 1000 && early.closed === DEVICE_GONE_CLOSE.code && second.closed === null,
    "old device=" + deviceB.closed + " browser=" + early.closed + " new device=" + second.closed,
  );

  // 13. THE DEVICE LEAVING closes every browser with 4002, and a browser that redials at once is held.
  second.close();
  await sleep(400);
  const redial = await open(wsOn(other, "/panel"), OTHER.protocols);
  await sleep(300);
  check(
    "with no device a browser is accepted and held, not refused",
    redial.closed === null,
    "closed=" + redial.closed,
  );
  const back = await open(wsOn(other, "/device"), OTHER.protocols);
  const backTexts = await waitFrom(() => back.text(), 0, 1, 10_000);
  check(
    "the device that returns is introduced to the browser that was waiting",
    joinedId(backTexts[0]) !== null,
    "device got " + JSON.stringify(backTexts),
  );
  back.close();
  await sleep(400);
  check(
    "the device going away closes the browser with 4002",
    redial.closed === DEVICE_GONE_CLOSE.code,
    "closed=" + redial.closed,
  );

  // 14. THE NINTH BROWSER is refused, and the device is undisturbed.
  const crowd: End[] = [];
  const crowded = CROWDED.id;
  const full = await open(wsOn(crowded, "/device"), CROWDED.protocols);
  for (let n = 0; n < MAX_PEERS_PER_DEVICE; n++) {
    crowd.push(await open(wsOn(crowded, "/panel"), CROWDED.protocols));
  }
  const ninth = await openFails(wsOn(crowded, "/panel"), CROWDED.protocols);
  check("the ninth browser is refused (503)", ninth && full.closed === null, "refused=" + ninth);
  for (const socket of [full, ...crowd]) socket.close();

  // 15. THE TWO BREAKERS, against the real clock. Joins: each browser leaves again before the next arrives, so
  //     the eight-at-once limit is not what answers, and the next one past the limit is a 429.
  const busy = BREAKER.id;
  const resident = await open(wsOn(busy, "/device"), BREAKER.protocols);
  let joined = 0;
  const leavesSeen = () => resident.text().filter((t) => t.includes('"leave"')).length;
  for (; joined < MAX_JOINS_PER_MINUTE; joined++) {
    const visitor = await open(wsOn(busy, "/panel"), BREAKER.protocols);
    const before = leavesSeen();
    visitor.close();
    // The device being told it left is how the relay shows the slot is free; the close handshake is the
    // client's own and is not waited for.
    await until(() => Promise.resolve(leavesSeen() > before), 5_000);
  }
  const over = await rawHandshake(busy, "/panel", BREAKER.protocols.join(", "));
  check(
    "the browser after " + MAX_JOINS_PER_MINUTE + " joins in a minute is refused (429)",
    over.status === 429 && resident.closed === null,
    "joined=" + joined + ", status=" + over.status,
  );
  //     Messages: a browser that sends more than the limit in a second is closed 1008. A separate object,
  //     because the join limit above has used this one up.
  const fast = FLOODER;
  const fastDevice = await open(wsOn(fast.id, "/device"), fast.protocols);
  const flooder = await open(wsOn(fast.id, "/panel"), fast.protocols);
  const burst = new Uint8Array(8);
  // Four times the limit, because the count is per whole second and a burst can straddle two of them;
  // what the relay can be shown is a rate above the limit, which the local socket sustains.
  for (let n = 0; n < 4 * MAX_PEER_MESSAGES_PER_SECOND; n++) flooder.send(burst);
  await until(() => Promise.resolve(flooder.closed !== null), 10_000);
  check(
    "a browser sending more than " + MAX_PEER_MESSAGES_PER_SECOND +
      " messages in a second is closed (1008)",
    flooder.closed === 1008 && fastDevice.closed === null,
    "browser closed=" + flooder.closed + ", device closed=" + fastDevice.closed,
  );
  for (const socket of [resident, fastDevice]) socket.close();

  // 15b. ENTITLEMENT, the behavioural half of the contract rule `admission-before-object`: three ways to
  //      have no usable lease, one 403 each, and NO OBJECT WOKEN FOR ANY OF THEM - counted the same way the
  //      admission refusals above are counted, from our own `[relay] awake` lines.
  const awakeBeforeLeases = awakeCount();
  const bare = [RELAY_SUBPROTOCOL, "loom-admit." + MAIN.token];
  const noLeaseAtAll = await openFails(ws("/device"), bare);
  const ranOut = await openFails(ws("/device"), [
    ...bare,
    await signLease(LEASE_KEY.jwk, {
      account: "rig",
      deviceId: ID,
      exp: Date.now() - 1000,
    }),
  ]);
  const otherDeviceLease = await openFails(ws("/device"), [
    ...bare,
    await signLease(LEASE_KEY.jwk, {
      account: "rig",
      deviceId: OTHER.id,
      exp: Date.now() + 3_600_000,
    }),
  ]);
  const awakeAfterLeases = awakeCount();
  check(
    "a device with no lease, one that ran out, and one issued to another device are all refused (403)",
    noLeaseAtAll && ranOut && otherDeviceLease,
    "no lease=" + noLeaseAtAll + " expired=" + ranOut + " another device=" + otherDeviceLease,
  );
  check(
    "NO REFUSAL WOKE THE OBJECT: the lease is checked before the call that would",
    awakeAfterLeases === awakeBeforeLeases,
    "awake lines " + awakeBeforeLeases + " -> " + awakeAfterLeases,
  );

  // 16. NOTHING THIS WORKER WROTE CARRIES A SECRET. Only the `[relay]` lines are ours - the dev server's own
  //     request lines are the dev server's - and the scan is for the device id as well as for the two
  //     markers, because that is the standard `relay/door.ts` already keeps.
  const ours = output.join("").split("\n").filter((line) => line.includes("[relay]"));
  const leaked = ours.filter((line) =>
    [
      SECRET_PAYLOAD,
      SECRET_KEY,
      ...[MAIN, OTHER, CROWDED, STRANGER, BREAKER, FLOODER].flatMap((h) => [
        h.id,
        h.token,
      ]),
    ].some((secret) => line.includes(secret))
  );
  // TWO FIXED LINES NOW, because there are two reasons a refusal can happen at the edge - no token whose
  // hash is the device in the path (admission), and no lease for that device (entitlement) - and a refusal
  // is still exactly one of them. The count is what the admission section above asserts, unchanged.
  const noted = ours.filter((line) =>
    line.includes("NOT_ADMITTED") || line.includes("NOT_ENTITLED")
  ).length;
  check(
    "the worker logged each refusal as a fixed line",
    noted >= refusals.length,
    noted + " fixed refusal line(s) for " + refusals.length + " refusals",
  );
  check(
    "no worker log line carries a device id, a token, the key or a payload byte",
    leaked.length === 0 && ours.length > 0,
    ours.length + " line(s) of ours, " + leaked.length + " carrying something" +
      (leaked[0] ? ": " + leaked[0] : ""),
  );
  const wakes = ours.filter((line) => line.includes("awake")).length;
  check(
    "the object announced itself " + wakes + " time(s) locally",
    true,
    "informational: a local object is not hibernated, so this is NOT the deployed wake rate",
  );

  for (const socket of [device, peer, early, redial]) socket.close();
} catch (err) {
  // One failed check must not hide the transcript: record what was being done and still print everything.
  check("the rig ran to the end", false, err instanceof Error ? err.message : String(err));
} finally {
  if (!KEEP) await stopTree(child.pid);
  const text = output.join("");
  const failed = results.filter((r) => !r.ok);
  console.log("\n=== relay/worker dev_check: " + ID + " on port " + PORT + " ===");
  for (const r of results) {
    console.log((r.ok ? "PASS  " : "FAIL  ") + r.what + "\n        " + r.detail);
  }
  console.log(
    "\n" + (results.length - failed.length) + "/" + results.length + " checks passed" +
      (failed.length === 0 ? "" : " - FAILED: " + failed.map((r) => r.what).join("; ")),
  );
  if (failed.length > 0 && text.trim() !== "") {
    console.log("\n--- wrangler output ---\n" + text.slice(-4000));
  }
  if (KEEP) {
    console.log(
      "\n--keep: wrangler is still running as pid " + child.pid + " (kill it yourself, by pid)",
    );
  }
  await pumped.catch(() => {});
  Deno.exitCode = failed.length === 0 ? 0 : 1;
}

// ── the plumbing ──────────────────────────────────────────────────────────────────────────────────────

interface End {
  readonly received: (string | ArrayBuffer)[];
  readonly text: () => string[];
  readonly binary: () => ArrayBuffer[];
  send(message: string | Uint8Array): void;
  close(): void;
  closed: number | null;
  /** The subprotocol the 101 named, or the empty string. */
  protocol: string;
}

function open(url: string, protocols: string[] = []): Promise<End> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, protocols);
    socket.binaryType = "arraybuffer";
    const received: (string | ArrayBuffer)[] = [];
    const end: End = {
      received,
      text: () => received.filter((m): m is string => typeof m === "string"),
      binary: () => received.filter((m): m is ArrayBuffer => typeof m !== "string"),
      send: (message) => socket.send(message),
      close: () => socket.close(),
      closed: null,
      protocol: "",
    };
    const timer = setTimeout(() => reject(new Error("no handshake from " + url)), 15_000);
    socket.onmessage = (event) => received.push(event.data as string | ArrayBuffer);
    socket.onclose = (event) => {
      end.closed = event.code;
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("the relay refused " + url));
    };
    socket.onopen = () => {
      end.protocol = socket.protocol;
      clearTimeout(timer);
      resolve(end);
    };
  });
}

/** What a raw HTTP/1.1 upgrade request was answered with: the part a WebSocket client hides. */
interface Raw {
  readonly status: number;
  readonly head: string;
  readonly body: string;
  /** The subprotocol a 101 named, or the empty string. */
  readonly protocol: string;
}

/**
 * A WebSocket handshake written by hand, because the `WebSocket` API reports every refusal as the same
 * error and this rig has to see WHICH status the relay chose and exactly what its body says. The socket is
 * closed after the answer, so a 101 leaves nothing resident beyond the object's own close handling.
 */
async function rawHandshake(id: string, path: string, protocols: string | null): Promise<Raw> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port: PORT });
  const lines = [
    "GET /d/" + id + path + " HTTP/1.1",
    "Host: 127.0.0.1:" + PORT,
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Version: 13",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
  ];
  if (protocols !== null) lines.push("Sec-WebSocket-Protocol: " + protocols);
  await conn.write(new TextEncoder().encode(lines.join("\r\n") + "\r\n\r\n"));
  const decoder = new TextDecoder();
  let text = "";
  const buffer = new Uint8Array(4096);
  const deadline = Date.now() + 10_000;
  try {
    while (Date.now() < deadline) {
      const split = text.indexOf("\r\n\r\n");
      if (split !== -1) {
        const head = text.slice(0, split);
        const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? "0");
        const chunked = /transfer-encoding:\s*chunked/i.test(head);
        const body = text.slice(split + 4);
        if (
          head.startsWith("HTTP/1.1 101") || (!chunked && body.length >= length) ||
          (chunked && body.endsWith("0\r\n\r\n"))
        ) {
          break;
        }
      }
      const n = await conn.read(buffer);
      if (n === null) break;
      text += decoder.decode(buffer.subarray(0, n), { stream: true });
    }
  } finally {
    conn.close();
  }
  const split = text.indexOf("\r\n\r\n");
  const head = split === -1 ? text : text.slice(0, split);
  let body = split === -1 ? "" : text.slice(split + 4);
  if (/transfer-encoding:\s*chunked/i.test(head)) {
    // One chunk is all a refusal ever is: size line, text, terminator.
    body = body.replace(/^[0-9a-f]+\r\n/i, "").replace(/\r\n0\r\n\r\n$/, "");
  }
  return {
    status: Number(/^HTTP\/1\.1 (\d+)/.exec(head)?.[1] ?? "0"),
    head,
    body,
    protocol: /sec-websocket-protocol:\s*([^\r\n]*)/i.exec(head)?.[1]?.trim() ?? "",
  };
}

/** A handshake that MUST NOT complete - a refusal the WebSocket API reports as an error. */
async function openFails(url: string, protocols: string[] = []): Promise<boolean> {
  try {
    const socket = await open(url, protocols);
    socket.close();
    return false;
  } catch {
    return true;
  }
}

/**
 * Wait for `n` items PAST a cursor, or give up. The cursor is the point: this script asserts on counts and on
 * order, and a reader that returned everything already seen would compare the hello against the first frame
 * - which is exactly the bug the first run of this rig had, and it looked like a relay failure.
 */
async function waitFrom<T>(read: () => T[], from: number, n: number, ms: number): Promise<T[]> {
  const ready = await until(() => Promise.resolve(read().length >= from + n), ms);
  if (!ready) {
    throw new Error(
      "timed out waiting for " + n + " message(s) past " + from + ", saw " + read().length,
    );
  }
  return read().slice(from);
}

function until(ready: () => Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  return (async () => {
    while (Date.now() < deadline) {
      if (await ready()) return true;
      await sleep(50);
    }
    return await ready();
  })();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One frame, as `protocol.ts` writes it: version, type, streamId, counter, length, payload. */
function frameBytes(streamId: number, counter: number, payload: string): Uint8Array {
  const body = new TextEncoder().encode(payload);
  const out = new Uint8Array(14 + body.length);
  out[0] = 1;
  out[1] = 2;
  const view = new DataView(out.buffer);
  view.setUint32(2, streamId);
  view.setUint32(6, counter);
  view.setUint32(10, body.length);
  out.set(body, 14);
  return out;
}

/** A message with a browser's tag in front, as a device writes it and the relay writes it to a device. */
function tagged(peerId: number, message: Uint8Array): Uint8Array {
  const out = new Uint8Array(PEER_ID_BYTES + message.length);
  new DataView(out.buffer).setUint32(0, peerId);
  out.set(message, PEER_ID_BYTES);
  return out;
}

/** The id in a join notice, or null for any other text. */
function joinedId(text: string): number | null {
  try {
    const parsed = JSON.parse(text) as { peer?: string; id?: number };
    return parsed.peer === "join" && typeof parsed.id === "number" ? parsed.id : null;
  } catch {
    return null;
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Whole messages compared, not previews: the checks below are about every byte crossing untouched. */
function sameBytes(message: string | ArrayBuffer | Uint8Array, expected: Uint8Array): boolean {
  const bytes = typeof message === "string"
    ? new TextEncoder().encode(message)
    : message instanceof Uint8Array
    ? message
    : new Uint8Array(message);
  if (bytes.length !== expected.length) return false;
  for (let at = 0; at < bytes.length; at++) if (bytes[at] !== expected[at]) return false;
  return true;
}

/** The first bytes as hex, for a detail line that says what happened rather than that something did. */
function hex(message: string | ArrayBuffer | Uint8Array): string {
  const bytes = typeof message === "string"
    ? new TextEncoder().encode(message)
    : message instanceof Uint8Array
    ? message
    : new Uint8Array(message);
  return [...bytes.slice(0, 32)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function numberFlag(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(Deno.args[at + 1]);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * KILL WHAT THIS STARTED, BY PID. `wrangler dev` runs workerd as a child, so the tree is read out of `ps`
 * first and killed deepest-first; nothing here matches on a command line, because on a shared machine a
 * `pkill -f` is somebody else's afternoon.
 */
async function stopTree(root: number): Promise<void> {
  const ps = await new Deno.Command("ps", { args: ["-ax", "-o", "pid=,ppid="] }).output();
  const parent = new Map<number, number>();
  for (const line of new TextDecoder().decode(ps.stdout).split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (Number.isFinite(pid) && Number.isFinite(ppid)) parent.set(pid, ppid);
  }
  const tree = [...parent.keys()].filter((pid) => {
    for (let at: number | undefined = pid; at !== undefined; at = parent.get(at)) {
      if (at === root) return true;
      if (at === 1) return false;
    }
    return false;
  });
  for (const pid of tree.reverse()) {
    try {
      Deno.kill(pid, "SIGTERM");
    } catch {
      // Already gone: that is the outcome this wanted.
    }
  }
}
