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
// WHAT IT PROVES, because `wrangler dev` runs the REAL runtime: the edge's own documents at the ROOT of its
// host, with a 426 and a 404 beside them; THE TWO DOORS over raw sockets - the device's key and its machine
// lease on `/device`, a CLIENT lease on the class (`/panel` and a session's socket) - each door with ONE
// refusal sentence that quotes nothing sent, and every refusal asserted BY STATUS instead of by "it refused"
// (a boolean cannot tell 403 from 426 from 503, and one check here used to pass on exactly that); a LIVE
// lease REFUSED on a path outside the class (`/stop`), which is the narrowing; the 429 past the join limit and
// the 1008 past the message limit on the real clock; the handshake and the subprotocol echo; the auto-response
// answering `ping` WITHOUT the object's handler seeing it (the browser receives nothing, and the check FAILS if
// the pong does not come back); the tag put on device-bound bytes and taken off the way back; two browsers at
// once - the SECOND DIALLED AT A SESSION SOCKET, which the object counts as one of its eight browser slots -
// a browser held until the device arrives; the replacement and device-gone closes; and the 503/426 refusals.
// Every id is a real one, made from a key made for the run the way a device makes it, and every client
// credential is a lease this run SIGNED, the way the account signs one. It also scans its own capture of
// wrangler's output, so a secret reaching the log is a failed check rather than something a person notices.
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
import {
  admissionProtocols,
  admissionToken,
  clientLeaseProtocols,
  deviceIdOfKey,
} from "../admission.ts";
import { newLeaseKey, signClientLease, signLease } from "../lease_issue.ts";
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

// TWO KINDS OF LEASE, AND THREE STATES EACH, built at the checks below: none at all, one that has run out, and
// one issued to ANOTHER DEVICE - a MACHINE lease for the device's own door and a CLIENT lease for the class.
// The last matters most on both doors: a lease NAMES a device, so a stolen one is useless elsewhere. The
// client door has a FOURTH state the device's does not - a live lease on a path OUTSIDE the class - and that
// one is the narrowing (owner, 2026-10-17).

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

/**
 * WHAT A CLIENT OFFERS, and the split's whole point: a lease the ACCOUNT signed for a device, under its own
 * prefix, and NO device key at all - a phone or a client never holds the thing that makes the id.
 * `clientLeaseProtocols` is the same function the page uses, so this rig dials the class of paths a real
 * client dials, with a real credential, rather than a stand-in that happens to be admitted.
 */
async function clientProtocols(
  deviceId: string,
  opts: { exp?: number; clientId?: string } = {},
): Promise<string[]> {
  return clientLeaseProtocols(
    await signClientLease(LEASE_KEY.jwk, {
      account: "rig",
      deviceId,
      exp: opts.exp ?? Date.now() + 3_600_000,
      clientId: opts.clientId ?? "cl_rig_" + deviceId.slice(0, 8),
    }),
  );
}
const SECRET_PAYLOAD = "SECRET-frame-payload";
const SECRET_KEY = "SECRET-device-key";
import { CLIENT_SOCKET_PATH } from "./routing.ts";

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
/**
 * THE WAKE COUNT, AFTER THE LOG HAS HAD A MOMENT. The lines arrive asynchronously through TWO pipes (stdout
 * and stderr, pumped separately into one array), so a count read the instant a refusal returns can be missing
 * lines the Worker has already written - which is a false red, and one of these checks went red exactly that
 * way on a loaded machine (2026-10-17). Every comparison of an awake count settles first.
 */
async function awakeSettled(): Promise<number> {
  await sleep(500);
  return awakeCount();
}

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

  // 1. THE EDGE'S OWN CLIENT, AND THE REFUSALS BESIDE IT -- none of them wakes an object.
  //
  // THE CLIENT'S DOCUMENTS ARE AT THE ROOT OF THE RELAY'S OWN HOST (`remote.ts` `isClientDocument`: `/`,
  // `/a/<id>` and `/settings...`, and NOTHING else), because the client's URLs name no device at all - the
  // device is in its CREDENTIAL (`relay/peer/credential.ts` pins one by id), not in the path. So
  // `/d/<deviceId>/` is NOT a document either: it is the TUNNEL's prefix, and an ordinary request there is a
  // peer's request with no upgrade, which is a 426.
  const home = await fetch(base + "/");
  const session = await fetch(base + "/a/s1");
  check(
    "the client's own documents are at the ROOT, and cost no object: `/` and `/a/<id>` are the sketch",
    home.status === 200 && (home.headers.get("content-type") ?? "").includes("text/html") &&
      session.status === 200 && (session.headers.get("content-type") ?? "").includes("text/html"),
    "GET / -> " + home.status + " " + (home.headers.get("content-type") ?? "") + "; GET /a/s1 -> " +
      session.status + " " + (session.headers.get("content-type") ?? ""),
  );
  const belowDevice = await fetch(base + "/d/" + ID + "/");
  const plain = await fetch(base + "/d/" + ID + "/panel");
  // AND THE DEVICE-SCOPED MOUNT IS NOT A PAGE EITHER, which is the same fact at the path a person would have
  // had before the second move (2026-10-15, card t20261015-152157-drop): `/settings` is the client's, at the
  // ROOT, and `/d/<deviceId>/settings` names a device - so it is a peer's request with no upgrade, like every
  // other path below that prefix. Named here because it is the one an earlier version of this rig, and still
  // `edge_check.ts`, asserted as the model page.
  const legacySettings = await fetch(base + "/d/" + ID + "/settings");
  check(
    "an ordinary HTTP request below a device is refused (426) - that prefix is the TUNNEL's, not a document's",
    belowDevice.status === 426 && plain.status === 426 && legacySettings.status === 426,
    "GET /d/<id>/ -> " + belowDevice.status + "; GET /d/<id>/panel -> " + plain.status +
      "; GET /d/<id>/settings -> " + legacySettings.status,
  );
  // AND THAT REFUSAL IS NOT THE DOCUMENT SHUFFLED ALONG: `/d/` names nothing `routeOf` accepts, so it is a 404
  // rather than a page.
  const nowhere = await fetch(base + "/d/");
  check(
    "a URL naming no device is refused (404)",
    nowhere.status === 404,
    "status=" + nowhere.status,
  );

  // 1b. THE TWO DOORS, OVER REAL SOCKETS, BEFORE ANYTHING HAS WOKEN AN OBJECT. Each door has ONE credential
  //     and ONE refusal sentence, both refusals are cheap and silent (a 403, nothing the client sent quoted,
  //     and the count of `[relay] awake` lines does not move), and A DEVICE KEY IS NOT A CREDENTIAL ON THE
  //     CLIENT'S DOOR - which is what the split did, and the first thing this rig had to be taught.
  const awake = awakeCount();
  const forgedProtocol = RELAY_SUBPROTOCOL + ", loom-admit." + "A".repeat(43);
  const forgedKey = await newLeaseKey();
  const forgedLease = await signClientLease(forgedKey.jwk, {
    account: "rig",
    deviceId: ID,
    exp: Date.now() + 3_600_000,
    clientId: "cl_rig_forged",
  });
  const refusals: { door: string; what: string; got: Raw }[] = [];
  for (
    const [door, what, id, path, header] of [
      // THE DEVICE'S DOOR: `/device`, and the device's own key is the only credential it wants.
      ["device", "no header", ID, "/device", null],
      ["device", "the wire and no token", ID, "/device", RELAY_SUBPROTOCOL],
      ["device", "a token that is not one", ID, "/device", forgedProtocol],
      ["device", "a stranger's own token", ID, "/device", STRANGER.protocols.join(", ")],
      [
        "device",
        "two tokens, one of them right",
        ID,
        "/device",
        MAIN.protocols.join(", ") + ", loom-admit." + STRANGER.token,
      ],
      [
        "device",
        "the right token on another device's id",
        STRANGER.id,
        "/device",
        MAIN.protocols.join(", "),
      ],
      // THE CLIENT'S DOOR: the panel and a session's socket - the CLASS `routing.ts` `isClientPath` names -
      // and nothing else below a device. No token is even looked for here; the credential is a client lease.
      ["client", "no header", ID, "/panel", null],
      ["client", "the wire and no credential", ID, "/panel", RELAY_SUBPROTOCOL],
      [
        "client",
        "A DEVICE'S OWN TOKEN: the credential the split took off this door",
        ID,
        "/panel",
        MAIN.protocols.join(", "),
      ],
      [
        "client",
        "the MACHINE's lease under its own prefix",
        ID,
        "/panel",
        RELAY_SUBPROTOCOL + ", " + MAIN_LEASE,
      ],
      [
        "client",
        "a client lease that has RUN OUT",
        ID,
        "/panel",
        (await clientProtocols(ID, { exp: Date.now() - 1000, clientId: "cl_rig_expired" })).join(
          ", ",
        ),
      ],
      [
        "client",
        "a client lease NOBODY SIGNED",
        ID,
        "/panel",
        RELAY_SUBPROTOCOL + ", " + forgedLease,
      ],
      [
        "client",
        "a client lease for ANOTHER DEVICE",
        ID,
        "/panel",
        (await clientProtocols(OTHER.id, { clientId: "cl_rig_elsewhere" })).join(", "),
      ],
      [
        "client",
        "a LIVE client lease on ANOTHER device's id",
        STRANGER.id,
        "/panel",
        (await clientProtocols(ID)).join(", "),
      ],
      // AND THE CLASS'S OWN EDGE, WHICH IS THE NARROWING (owner, 2026-10-17): a LIVE lease on a path below
      // the device that is OUTSIDE the class is refused like a bad credential - `/stop` is the shape that
      // made the narrowing necessary, and it is refused with the door's own sentence so a prober cannot
      // tell a wrong path from a bad lease.
      [
        "client",
        "a LIVE client lease on /stop, outside the class",
        ID,
        "/stop",
        (await clientProtocols(ID)).join(", "),
      ],
      [
        "client",
        "a LIVE client lease on /v1/chat, outside the class",
        ID,
        "/v1/chat",
        (await clientProtocols(ID)).join(", "),
      ],
      [
        "client",
        "a LIVE client lease on the socket shape with a trailing segment",
        ID,
        "/a/s1/ws/extra",
        (await clientProtocols(ID)).join(", "),
      ],
    ] as const
  ) {
    refusals.push({ door, what, got: await rawHandshake(id, path, header) });
  }
  // AND THE CLASS'S THIRD MEMBER, which is the only path here that names no device at all: the client's own
  // socket (`routing.ts` `CLIENT_SOCKET_PATH`), dialled at the RELAY's name. ITS REFUSALS GO INTO THE SAME
  // LIST, because the check below is that this door has ONE body too - a second sentence here would be a
  // prober's way to tell this path from the panel.
  for (
    const [what, header] of [
      ["no header", null],
      ["the wire and no credential", RELAY_SUBPROTOCOL],
      ["a MACHINE lease under its own prefix", RELAY_SUBPROTOCOL + ", " + MAIN_LEASE],
    ] as const
  ) {
    refusals.push({
      door: "client",
      what: what + ", on the client's OWN socket",
      got: await rootHandshake(CLIENT_SOCKET_PATH, header),
    });
  }
  const wrong = refusals.filter((r) => r.got.status !== 403);
  check(
    "every refusal is a 403, on BOTH doors, whatever was wrong with the credential or the path",
    wrong.length === 0,
    refusals.length + " refusals" +
      (wrong.length > 0 ? "; not 403: " + wrong.map((r) => r.what + "=" + r.got.status) : ""),
  );
  // ONE BODY PER DOOR, AND TWO DOORS. The sentences differ ON PURPOSE (`index.ts` says why: a caller that
  // reached the device's door has already proved it holds that key, so that door may say more) - and the
  // CLASS'S refusal is the client door's sentence, byte for byte, so asking whether a path is the client's is
  // not a question a stranger can put. NOTHING SENT IS QUOTED BACK on either door: not the id, not a token,
  // not a lease, not the subprotocol header.
  const bodiesOf = (door: string) =>
    new Set(refusals.filter((r) => r.door === door).map((r) => r.got.body));
  const deviceBodies = bodiesOf("device");
  const clientBodies = bodiesOf("client");
  const echoed = refusals.filter((r) =>
    [
      ID,
      STRANGER.id,
      OTHER.id,
      MAIN.token,
      STRANGER.token,
      "loom-admit",
      "loom-client",
      RELAY_SUBPROTOCOL,
    ]
      .some((secret) => r.got.body.includes(secret) || r.got.head.includes(secret))
  );
  check(
    "each door has ONE body, they differ on purpose, and neither quotes what was sent",
    deviceBodies.size === 1 && clientBodies.size === 1 && echoed.length === 0 &&
      [...deviceBodies][0].includes("holders of the device's key") &&
      [...clientBodies][0].includes("no client lease for this device"),
    "device bodies=" + deviceBodies.size + " (" + JSON.stringify([...deviceBodies][0]) +
      "), client bodies=" +
      clientBodies.size + " (" + JSON.stringify([...clientBodies][0]) + "), echoed=" +
      echoed.length,
  );
  const awakeAfter = await awakeSettled();
  check(
    "refusing a stranger woke no object",
    awakeAfter === awake,
    "[relay] awake lines before=" + awake + " after=" + awakeAfter,
  );
  // AND EACH DOOR OPENS ON ITS OWN CREDENTIAL, WHICH IS THE WHOLE ARGUMENT: the device's token and lease get
  // a 101 at `/device`, a client lease gets one at the panel AND at a session's socket, and every 101 echoes
  // the wire and ONLY the wire - the credential is never sent back.
  const admitted = await Promise.all([
    rawHandshake(STRANGER.id, "/device", STRANGER.protocols.join(", ")),
    rawHandshake(STRANGER.id, "/panel", (await clientProtocols(STRANGER.id)).join(", ")),
    rawHandshake(STRANGER.id, "/a/session1/ws", (await clientProtocols(STRANGER.id)).join(", ")),
    rootHandshake(CLIENT_SOCKET_PATH, (await clientProtocols(STRANGER.id)).join(", ")),
  ]);
  check(
    "each door opens on its OWN credential - a session's socket AND the client's own socket are paths a " +
      "client lease opens",
    admitted.every((h) => h.status === 101 && h.protocol === RELAY_SUBPROTOCOL),
    admitted.map((h) => h.status + " " + JSON.stringify(h.protocol)).join(", "),
  );
  // AND THE CLASS'S THIRD MEMBER, NAMED IN THIS RIG'S OWN OUTPUT: a rig nobody can read is a rig nobody
  // runs, and the two checks above fold this path into their counts. THE CLIENT'S OWN SOCKET is the one path
  // at this edge that names NO DEVICE (`routing.ts` `CLIENT_SOCKET_PATH`): the lease is what names the machine
  // there, so there is nothing else to check it against - and a lease is the only thing that opens it.
  const ownWithout = await rootHandshake(CLIENT_SOCKET_PATH, null);
  const ownWith = await rootHandshake(
    CLIENT_SOCKET_PATH,
    (await clientProtocols(STRANGER.id)).join(", "),
  );
  check(
    "the client's OWN socket (a path naming no device): a live lease opens it, the client door's 403 is all " +
      "its absence gets",
    ownWithout.status === 403 && ownWith.status === 101 && ownWith.protocol === RELAY_SUBPROTOCOL,
    "no lease -> " + ownWithout.status + "; a live lease -> " + ownWith.status + " " +
      JSON.stringify(ownWith.protocol),
  );

  // 2. The device dials in on a real socket. It must offer the wire as well as its token, and the 101
  //    must echo the wire and only the wire.
  const oldDevice = await rawHandshake(
    ID,
    "/device",
    "loom-admit." + MAIN.token + ", " + MAIN_LEASE,
  );
  check(
    "a device that offers a token and a lease but not the WIRE is refused (426)",
    oldDevice.status === 426,
    "status=" + oldDevice.status,
  );
  const device = await open(ws("/device?key=" + SECRET_KEY), MAIN.protocols);
  check(
    "the 101 echoes the wire and never the token",
    device.protocol === RELAY_SUBPROTOCOL,
    "protocol=" + JSON.stringify(device.protocol),
  );

  // 3. A CLIENT attaches with its own lease - no device key anywhere in this browser - and the device is told,
  //    on the text channel, which id the relay gave it.
  // A CLIENT, not a device: its own lease, no device key, on the panel - which is IN the class.
  const peer = await open(ws("/panel"), await clientProtocols(ID));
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
  // AT A SESSION'S SOCKET, which is the class's second shape and a connection the OBJECT counts as a browser
  // (`object.ts` `browserArrives`): one of the device's eight slots, beside the panel rather than instead of it.
  const peer2 = await open(ws("/a/session2/ws"), await clientProtocols(ID));
  const joins2 = await waitFrom(() => device.text(), deviceTexts + 1, 1, 10_000);
  const peer2Id = joinedId(
    joins2.find((t) => joinedId(t) !== null && joinedId(t) !== peerId) ?? "",
  );
  check(
    "a second browser dialled at a SESSION SOCKET gets its own id - a socket is a browser to the object",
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
  const early = await open(wsOn(other, "/panel"), await clientProtocols(other));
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
  const redial = await open(wsOn(other, "/panel"), await clientProtocols(other));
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
    crowd.push(await open(wsOn(crowded, "/panel"), await clientProtocols(crowded)));
  }
  // A LIVE CLIENT LEASE, so the refusal the ninth gets is the OBJECT'S 503 and not a 403 from the edge: a
  // device token here would be refused earlier and this check would pass while asserting nothing.
  const ninth = await rawHandshake(
    crowded,
    "/panel",
    (await clientProtocols(crowded, { clientId: "cl_rig_ninth" })).join(", "),
  );
  check(
    "the ninth browser is refused (503), and the device is undisturbed",
    ninth.status === 503 && full.closed === null,
    "status=" + ninth.status + " body=" + JSON.stringify(ninth.body),
  );
  for (const socket of [full, ...crowd]) socket.close();

  // 15. THE TWO BREAKERS, against the real clock. Joins: each browser leaves again before the next arrives, so
  //     the eight-at-once limit is not what answers, and the next one past the limit is a 429.
  const busy = BREAKER.id;
  const resident = await open(wsOn(busy, "/device"), BREAKER.protocols);
  let joined = 0;
  const leavesSeen = () => resident.text().filter((t) => t.includes('"leave"')).length;
  // ONE LEASE, REUSED: a page renews every fifteen minutes, so the same statement arriving 120 times in a
  // minute is what the breaker is really up against.
  const breakerLease = (await clientProtocols(busy)).join(", ");
  for (; joined < MAX_JOINS_PER_MINUTE; joined++) {
    const visitor = await open(wsOn(busy, "/panel"), breakerLease.split(", "));
    const before = leavesSeen();
    visitor.close();
    // The device being told it left is how the relay shows the slot is free; the close handshake is the
    // client's own and is not waited for.
    await until(() => Promise.resolve(leavesSeen() > before), 5_000);
  }
  const over = await rawHandshake(busy, "/panel", breakerLease);
  check(
    "the browser after " + MAX_JOINS_PER_MINUTE + " joins in a minute is refused (429)",
    over.status === 429 && resident.closed === null,
    "joined=" + joined + ", status=" + over.status,
  );
  //     Messages: a browser that sends more than the limit in a second is closed 1008. A separate object,
  //     because the join limit above has used this one up.
  const fast = FLOODER;
  const fastDevice = await open(wsOn(fast.id, "/device"), fast.protocols);
  const flooder = await open(wsOn(fast.id, "/panel"), await clientProtocols(fast.id));
  const burst = new Uint8Array(8);
  // EIGHT TIMES THE LIMIT, AND THE MULTIPLIER IS THE MARGIN: the count is per whole second and a burst
  // straddles two of them, so what has to hold is a RATE above the limit - and on a loaded machine the local
  // socket can deliver under it for a whole second (measured: this check went red at 4x while another suite
  // was running, with the flooder still open and the device undisturbed). The assertion is unchanged.
  for (let n = 0; n < 8 * MAX_PEER_MESSAGES_PER_SECOND; n++) flooder.send(burst);
  await until(() => Promise.resolve(flooder.closed !== null), 10_000);
  check(
    "a browser sending more than " + MAX_PEER_MESSAGES_PER_SECOND +
      " messages in a second is closed (1008)",
    flooder.closed === 1008 && fastDevice.closed === null,
    "browser closed=" + flooder.closed + ", device closed=" + fastDevice.closed,
  );
  for (const socket of [resident, fastDevice]) socket.close();

  // 15b. THE DEVICE DOOR'S ENTITLEMENT, the behavioural half of the contract rule `admission-before-object`:
  //      three ways to have no usable MACHINE lease, one 403 each, and NO OBJECT WOKEN FOR ANY OF THEM -
  //      counted the same way the refusals above are counted, from our own `[relay] awake` lines. THE CLIENT
  //      DOOR'S STATES ARE THE SAME SHAPE and are in 1b - none, run out, another device's, a live lease on a
  //      path outside the class - over that same count, because entitlement is the edge's decision on both.
  const awakeBeforeLeases = await awakeSettled();
  const bare = RELAY_SUBPROTOCOL + ", loom-admit." + MAIN.token;
  const leaseStates = await Promise.all([
    rawHandshake(ID, "/device", bare),
    rawHandshake(
      ID,
      "/device",
      bare + ", " +
        await signLease(LEASE_KEY.jwk, { account: "rig", deviceId: ID, exp: Date.now() - 1000 }),
    ),
    rawHandshake(
      ID,
      "/device",
      bare + ", " +
        await signLease(LEASE_KEY.jwk, {
          account: "rig",
          deviceId: OTHER.id,
          exp: Date.now() + 3_600_000,
        }),
    ),
  ]);
  const awakeAfterLeases = await awakeSettled();
  check(
    "a device with NO lease, one that RAN OUT, and one issued to ANOTHER device are each refused (403)",
    leaseStates.every((h) => h.status === 403),
    leaseStates.map((h) => h.status).join(", "),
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
  // THE VOCABULARY IS THE RULE, and it is a closed one: every refusal is logged as ONE fixed word and with
  // nothing appended, because the log is a shipped surface (`say.ts` says so). Three reasons now share two
  // words - no token whose hash is the device in the path (NOT_ADMITTED), no usable lease (NOT_ENTITLED), and
  // a path OUTSIDE THE CLASS (NOT_ENTITLED too, on purpose: a prober must not be able to tell a wrong path
  // from a bad lease) - so what is asserted is the VOCABULARY and not a count of each word.
  const VOCABULARY = new Set([
    "refused NOT_ADMITTED",
    "refused NOT_ENTITLED",
    "refused NOT_A_DEVICE_URL",
    "refused NOT_AN_UPGRADE",
    "refused OLD_DEVICE",
    "refused TOO_MANY_PEERS",
    "refused TOO_MANY_JOINS",
    "refused NO_ASSETS",
    "refused NOT_AN_ASSET",
  ]);
  const said = ours.map((line) => line.slice(line.indexOf("[relay] ") + "[relay] ".length).trim());
  const refusalLines = said.filter((line) => line.startsWith("refused "));
  const outsideVocabulary = refusalLines.filter((line) => !VOCABULARY.has(line));
  check(
    "every refusal is logged as ONE fixed word, from the vocabulary and with nothing appended",
    outsideVocabulary.length === 0 && refusalLines.length >= refusals.length,
    refusalLines.length + " refusal line(s), " + outsideVocabulary.length +
      " outside the vocabulary" +
      (outsideVocabulary[0] ? ": " + JSON.stringify(outsideVocabulary[0]) : ""),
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
  return await handshakeAt("/d/" + id + path, protocols);
}

/**
 * THE SAME HANDSHAKE AT THE RELAY'S OWN NAME, for the one path in a client's class that names NO DEVICE:
 * the client's own socket (`routing.ts` `CLIENT_SOCKET_PATH`). There is no `/d/<id>` to spell there - the
 * LEASE names the machine - so the target is the path itself.
 */
async function rootHandshake(path: string, protocols: string | null): Promise<Raw> {
  return await handshakeAt(path, protocols);
}

/** One raw handshake, at whatever target the caller spells: the wire is the same at both names. */
async function handshakeAt(target: string, protocols: string | null): Promise<Raw> {
  const conn = await Deno.connect({ hostname: "127.0.0.1", port: PORT });
  const lines = [
    "GET " + target + " HTTP/1.1",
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
