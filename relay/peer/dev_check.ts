// THE HAND-RUN END-TO-END: a REAL relay worker, a REAL loombot, and the phone's own client carrying a real HTTP
// exchange over the streams. Three processes, one port each, no account and no deploy.
//
//     deno run -A relay/peer/dev_check.ts [--port 8789] [--loombot-port 7911] [--keep]
//
// WHERE THE WORKER IS, BECAUSE IT IS NOT IN THIS REPOSITORY ANY MORE (2026-10-17, commit `40e65a4`): the
// Worker, its `wrangler.toml` and its assets moved to `loom-hq/apps/loom-relay`, so this rig spawns
// `wrangler dev` THERE. `LOOM_RELAY_APP` names that directory (default the sibling checkout
// `~/Workspace/loombot-ai/loom-hq/apps/loom-relay`, which is the same shape `tools/account_e2e.ts`
// uses for `apps/loom-account`) - and it is a PREREQUISITE, not an accident: with no directory there the rig
// FAILS naming the repository, the commit and the variable, because a rig that skips itself reads exactly
// like one that passed. Until 2026-10-20 this line named `relay/worker/`, which this repository has not had
// since that commit: every run died in 0.4 s on `Failed to spawn ...: No such cwd .../relay/worker` and
// NOTHING about the relay was measured while the file was still typed by the gate (card
// `t20261019-114111-50c8`).
//
// AND A GREEN HERE SPANS TWO CHECKOUTS, which is the boundary to know before trusting one: the PEER half
// (this file's imports) and `loombot/main.ts` are read from THIS tree, while the Worker half - and, through
// the sibling's generated `wire_source.ts`, `loom/relay/{protocol,admission,lease}.ts` - is read from
// whatever the sibling's own mapping resolves `loom/` to: `~/Workspace/loom`, the MAIN checkout,
// never this worktree. A change to the wire is not under test here until that mapping is pointed at it
// (`two-repo-change-through-an-import-map`), and this paragraph is here so nobody has to find that out
// from a green run.
//
// WHY A SCRIPT AND NOT A TEST, and the edge's hand-run rig made the same argument before it went with the
// Worker (`loom-hq/apps/loom-relay/tools/dev_stack.ts` is its survivor there): it needs `wrangler`, a Workerd process, the loom-hq checkout the Worker lives in, two free ports, a temporary HOME and about twenty seconds -
// so a gate that ran it would fail on a machine without wrangler, and a version that SKIPPED would be a check
// that measured nothing while printing green. What is asserted mechanically is in
// `tests/relay_peer_http_test.ts` and `tests/relay_peer_test.ts`. (A third file, `tests/relay_peer_page_test.ts`,
// asserted this client's own behaviour in a page and went with the phone page on 2026-10-19.)
//
// WHAT IT PROVES, and what it does not, because the difference is the whole point of running it:
//
//   - PROVEN: the phone's client (the same `PeerClient` + `PeerHttp` the page bundle ships) dials a real
//     relay over a real socket, the real loombot dials out to the same relay, the device's hello crosses, the
//     inner session is established with the pinned key, an HTTP exchange is opened as a stream and LOOMBOT'S OWN
//     SERVER answers it - through the edge's routing (`loom-hq/apps/loom-relay/routing.ts`), the relay's pin, `loombot/relay.ts`'s door, and
//     `loopbackDoor`'s handback into loombot's own port. Every link in that sentence is a real process.
//   - PROVEN TOO, and it is what the raw dials at the end are for: the relay's EDGE admits a SOCKET path on a
//     live client lease and refuses the same path on one that has run out. That is the SECOND READING of a
//     client lease's sentence - "it may open a socket on this device" beside "it may relay from this device"
//     (Phase 1 of `loom-hq/docs/pairing-account-binding-and-the-client-channel.md`). What it does NOT prove is loombot's
//     end of that socket: the socket does not exist there yet, and Phase 3 owes it an admission of its own.
//     The same arms, in the fast suite and with every failure mode, are in `tests/relay_worker_test.ts`.
//   - PROVEN WITH THEM, and it is the ruling being obeyed rather than a reading: a path BELOW the device that
//     is OUTSIDE the class a lease covers (`/stop`) is refused with a LIVE lease. A lease's two entitlements
//     are `loom-hq/apps/loom-relay/routing.ts` `isClientPath` - the panel tunnel and a session's socket - and anything
//     else below a device is refused (403 here; the same-response-bytes half is asserted in the fast suite).
//   - NOT PROVEN, and no claim is made: THE BROWSER. This drives the client from Deno, so `document`, the
//     fetch shim and the hand-off are covered by NOTHING now: `tests/relay_peer_page_test.ts` covered them
//     with a fake DOM and went with the phone page on 2026-10-19. A real browser at a real page is the only
//     thing that closes that gap, and `--keep` exists so somebody can point one at it.
//
// IT KILLS WHAT IT STARTED, BY PID, AFTER READING `ps` - including Workerd, which wrangler starts as a
// grandchild. `pkill -f` on a shared machine is how somebody else's process dies.
// THE TREE STOP: `wrangler dev`'s node supervisor respawns the workerd that binds the port, so a one-pid
// teardown leaves the port answering — see loom/devserver.ts.
import { SEAM } from "../seam.generated.ts";
import { stopDevServer } from "../../loom/devserver.ts";
import { browserAead, browserDeviceIdOfKey, browserKeyFromTranscript } from "../peer_crypto.ts";
import { PeerClient, peerSessions, webSocketTransport } from "../peer.ts";
import { PeerHttp } from "../peer_http.ts";
import {
  admissionProtocols,
  admissionToken,
  clientLeaseProtocols,
  deviceIdOfKey,
} from "../admission.ts";
import { newLeaseKey, signClientLease, signLease } from "../lease_issue.ts";

interface Result {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}
const results: Result[] = [];
function check(what: string, ok: boolean, detail: string): void {
  results.push({ what, ok, detail });
}

function flagNumber(name: string, fallback: number): number {
  const at = Deno.args.indexOf("--" + name);
  const value = at >= 0 ? Number(Deno.args[at + 1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * THE PAGE THE RELAY SERVES IS AT `https://relay.loombot.ai`, AND THIS RIG STANDS IN FOR IT. Since card
 * `t20261029-011050-96df` the edge requires a CLIENT dial to name a browser origin - `loom-hq/apps/loom-relay/
 * origin.ts` holds the list, and the reason a page can be held to it and a script cannot - and Deno's WebSocket
 * client sends no `Origin` of its own. So every client dial below says which page it is, in the same way the rig
 * already says which device it is by minting that device's lease: it is a stand-in, and it declares what it
 * stands in for. A dial that wants the refusal passes another origin explicitly.
 */
const PANEL_ORIGIN = "https://relay.loombot.ai";

const RELAY_PORT = flagNumber("port", 8789);
const LOOMBOT_PORT = flagNumber("loombot-port", 7911);
const KEEP = Deno.args.includes("--keep");
// The id is the key's AND THE PORT THIS RIG'S LOOMBOT SERVES ON (`LOOMBOT_PORT`, 7911 by default): since
// 2026-11-10 a server's identity is `H(key, port)`, so a rig that dialled one id while its loombot derived
// another would be measuring a refusal it made itself.
const KEY_BYTES = new Uint8Array(32).fill(7);
const ID = await deviceIdOfKey(KEY_BYTES, LOOMBOT_PORT);
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-peer-devcheck-" + Date.now().toString(36);
const HOME = TMP + "/home";
// LOOMBOT'S SCOPE IS THE DIRECTORY IT IS STARTED IN - there is no --scope flag (`loombot/serve.ts`) - and the
// workdir, not the machine, is the unit that holds a relay identity since 2026-10-18 (card
// t20261018-201256-0912): `<scope>/.loom/relay.json` and `<scope>/.loom/lease.json`. So the rig starts
// loombot in a scratch workdir of its own under TMP rather than in THIS checkout, where a section would
// hijack whatever identity that directory already has. See the block that writes them, below.
const SCOPE = TMP + "/workdir";
// THE ACCOUNT ORIGIN THE LEASE ON FILE IS LABELLED WITH. `accountOrigin()` is `ACCOUNT_ORIGIN` and
// defaults to https://loombot.ai; the rig reads the SAME variable and hands loombot the same value, because a
// lease whose `origin` is not the stack loombot is on is not read at all (`account.ts` `readLeaseFile`).
const ACCOUNT_AT = (Deno.env.get("ACCOUNT_ORIGIN") ?? "https://loombot.ai").replace(/\/+$/, "");
// THE WORKER IS NOT IN THIS REPOSITORY ANY MORE, and this is where that is DECIDED rather than assumed:
// `relay/worker/` was deleted on 2026-10-17 (commit 40e65a4, "REPO-PLAN") with the Worker that moved to
// `loom-hq/apps/loom-relay`. `LOOM_RELAY_APP` points at a worktree of that repository when the Worker under
// test is not the main one. A path that is unset or not a directory is an ERROR below, NEVER a skip (the
// header says why, and cards 5712 and a9de in loom-hq are the same failure from the other side).
const RELAY_APP = Deno.env.get("LOOM_RELAY_APP") ?? "";
const WORKER_DIR = RELAY_APP.endsWith("/") ? RELAY_APP : RELAY_APP + "/";
const REPO = new URL("../../", import.meta.url).pathname;

const deviceKey = base64url(KEY_BYTES);
// THIS RIG IS ALLOWED TO HOLD A SIGNING KEY, and neither the relay nor a phone is: it is the ACCOUNT here, so
// it makes one key, hands the Worker only the public half, and signs both kinds of statement with it - which is
// the fact the two local processes are proving one against the other.
const LEASE_KEY = await newLeaseKey();
/** The machine's own statement, exactly as `POST /apis/lease` would issue one. loombot will not dial without it. */
const MACHINE_LEASE = await signLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: ID,
  exp: Date.now() + 3_600_000,
});
/**
 * THE PHONE'S OWN CREDENTIAL, and the whole point of this rig: signed by the SAME key under `loom-client.`,
 * and the phone holds NO device key at all. THE STATEMENT NO LONGER NAMES THE PHONE: `clientId` was deleted
 * from the format (2026-10-17) because nothing on the relay read it, so what a phone is ENTITLED to and what
 * has to be REVOKED are both the expiry - the account stops renewing and the lease in the phone's hand runs
 * out. It is deliberately SHORT (seconds, so the rig does not wait minutes for that part of the design)
 * because a phone renews itself.
 */
async function phoneLease(ms: number): Promise<string> {
  return await signClientLease(LEASE_KEY.jwk, {
    account: "rig",
    deviceId: ID,
    exp: Date.now() + ms,
  });
}
const RELAY_URL = "ws://127.0.0.1:" + RELAY_PORT + SEAM.SERVER_MOUNT + ID;
// The host a relayed request carries is the relay's, and loombot declares it from its own `relay.url`
// (`loombot/serve.ts`): here that is the local rig's address, where the deployed one is loombot.ai.
const NAME = "127.0.0.1:" + RELAY_PORT;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}

function line(text: string): void {
  console.log(text);
}

/**
 * A RAW HANDSHAKE, so a REFUSAL is a status code rather than a client state machine's sentence: this is the
 * relay's own answer to a credential, which is what the expiry half of the design is about. A 101 is a socket
 * this script lets the runtime reap at exit; anything else is a number to assert on.
 */
async function dial(
  path: string,
  protocols: readonly string[],
  origin: string | null = PANEL_ORIGIN,
): Promise<number> {
  try {
    const headers: Record<string, string> = {
      upgrade: "websocket",
      connection: "upgrade",
      "sec-websocket-version": "13",
      "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      "sec-websocket-protocol": protocols.join(", "),
    };
    // THE PAGE'S OWN ORIGIN, WHICH IS WHAT A BROWSER SENDS AND WHAT THE EDGE NOW REQUIRES OF A CLIENT DIAL
    // (`PANEL_ORIGIN` above) - OR NONE AT ALL, which is what `loombot` sends and what one arm below needs: a
    // header that is ABSENT and a header that is empty are the same answer at the edge, so only the absent one
    // is worth dialling.
    if (origin !== null) headers["origin"] = origin;
    const answer = await fetch("http://127.0.0.1:" + RELAY_PORT + path, { headers });
    await answer.body?.cancel();
    return answer.status;
  } catch (err) {
    line("  dial failed: " + (err instanceof Error ? err.message : String(err)));
    return -1;
  }
}

/**
 * THE PAGE'S SOCKET, AS DENO CAN MAKE IT. A browser's WebSocket sends `Origin` and cannot be told not to; Deno's
 * sends none, so a rig standing in for the panel hands one in - and the OPTIONS BAG is the SECOND argument: the
 * third-argument form (`new WebSocket(url, protocols, { headers })`) is accepted and SILENTLY dropped, which is
 * a handshake with no origin and a 403 that reads like a lease problem (`deno` 2.9.7, measured).
 *
 * `webSocketTransport` calls this class the way it calls the global - `new Socket(url, [...protocols])` - so the
 * constructor takes the same two shapes and normalises them back into a bag.
 */
function pageSocket(): typeof WebSocket {
  return class extends WebSocket {
    constructor(
      url: string | URL,
      protocolsOrOptions?: string | string[] | WebSocketOptions,
    ) {
      super(url, withOrigin(protocolsOrOptions));
    }
  } as unknown as typeof WebSocket;
}

function withOrigin(
  protocolsOrOptions: string | string[] | WebSocketOptions | undefined,
): WebSocketOptions {
  const bag: WebSocketOptions = typeof protocolsOrOptions === "string" ||
      Array.isArray(protocolsOrOptions)
    ? { protocols: protocolsOrOptions }
    : (protocolsOrOptions ?? {});
  return {
    ...bag,
    headers: {
      ...(bag.headers as Record<string, string> | undefined),
      origin: PANEL_ORIGIN,
    },
  };
}

/** Every pid this run started, so nothing is killed that this run did not start. */
const started = new Set<number>();
/** `wrangler dev`'s own pid, kept apart: its tree is the one that respawns, so it is stopped as a tree. */
let wranglerPid = 0;

function spawn(
  what: string,
  command: string,
  cmdArgs: string[],
  cwd: string,
  env: Record<string, string>,
) {
  const child = new Deno.Command(command, {
    args: cmdArgs,
    cwd,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: { ...Deno.env.toObject(), ...env },
  }).spawn();
  started.add(child.pid);
  const output: string[] = [];
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) output.push(decoder.decode(chunk, { stream: true }));
  };
  void Promise.all([pump(child.stdout), pump(child.stderr)]);
  return { what, child, output, pid: child.pid };
}

async function until(what: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    try {
      if (await what()) return true;
    } catch {
      // not yet
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return false;
}

/**
 * KILL WHAT THIS RUN STARTED, by pid, after looking at `ps`.
 *
 * THE WRANGLER TREE GOES FIRST AND AS A TREE (`loom/devserver.ts`): `wrangler dev` is a node supervisor,
 * an esbuild and the workerd that binds, and killing the workerd is not a stop — the supervisor starts
 * another one on the same port, MEASURED 2026-11-08 twice on 8787 — so the port stayed bound while this
 * rig called itself finished. The tree stop ends all of them parents-first, escalates to SIGKILL, and
 * only answers once the port refuses a connection.
 *
 * The rest of this run's children (loombot, and anything else in `started`) are then killed by the same
 * walk as before: descendants within four rounds, plus anything whose argv names this run's temp
 * directory. Never by name — `pkill -f` on a shared machine is how somebody else's process dies.
 */
async function stopAll(): Promise<void> {
  if (wranglerPid > 0) {
    const stopped = await stopDevServer({ pid: wranglerPid, port: RELAY_PORT, marker: TMP });
    for (const pid of stopped.killed) line("  killed pid " + pid + " (wrangler's tree)");
    line(
      "  the relay port " + RELAY_PORT + " is free again: " +
        (stopped.portFree === true ? "yes" : "NO - something is still listening on it"),
    );
  }
  const ps = new Deno.Command("ps", { args: ["-axo", "pid=,ppid=,command="], stdout: "piped" })
    .outputSync();
  const rows = new TextDecoder().decode(ps.stdout).split("\n").map((one) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(one);
    return match === null
      ? null
      : { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] };
  }).filter((row) => row !== null);
  const mine = new Set(started);
  for (let round = 0; round < 4; round++) {
    for (const row of rows) {
      if (mine.has(row.ppid)) mine.add(row.pid);
    }
  }
  for (const row of rows) {
    if (row.command.includes(TMP)) mine.add(row.pid);
  }
  for (const pid of mine) {
    if (pid === Deno.pid) continue;
    try {
      Deno.kill(pid, "SIGTERM");
      line("  killed pid " + pid);
    } catch {
      // already gone
    }
  }
}

// --- the run ------------------------------------------------------------------------------------------

let failed: Result[] = [];
const home = { already: false };
try {
  // THE FIRST THING SAID, and before one process is started: `wrangler` with no cwd answers `No such cwd`,
  // which names a directory and not a reason. This names the repository, the commit that moved it, and the
  // variable that points at another checkout. It THROWS rather than skipping - a version that skipped would
  // be a check that measured nothing while printing green, which is the failure this file exists inside.
  const workerThere = RELAY_APP !== "" &&
    await Deno.stat(WORKER_DIR).then((one) => one.isDirectory, () => false);
  if (!workerThere) {
    throw new Error(
      (RELAY_APP === "" ? "LOOM_RELAY_APP is unset" : "no relay Worker at " + WORKER_DIR) +
        " - the Worker left this repository on 2026-10-17 (commit 40e65a4) and lives in loom-hq's" +
        " apps/loom-relay; check that repository out, or set LOOM_RELAY_APP=<path to its apps/loom-relay>",
    );
  }

  // THE IDENTITY IS THE WORKDIR'S, AND THIS IS THE SECOND FACT THAT MOVED UNDER THIS RIG (2026-10-18,
  // card t20261018-201256-0912). It wrote `~/.loom/config.json` with a `relay` section until 2026-10-20,
  // and NOTHING reads one: the section loombot dials on is `<scope>/.loom/relay.json` and the lease beside
  // it is `<scope>/.loom/lease.json`. The cost of not knowing is exactly the shape this whole card is
  // about - the rig started, both children came up, the phone's socket was admitted by the real Worker
  // (`GET /d/<id>/panel 101`) and then waited for a hello that could not come (`waiting for the device's
  // hello`, `device gone`), because loombot had no section to dial with. One green check, one red one, and
  // the red one was the rig's own fixture rather than the relay.
  await Deno.mkdir(SCOPE + "/.loom", { recursive: true });
  await Deno.writeTextFile(
    SCOPE + "/.loom/relay.json",
    JSON.stringify({ url: RELAY_URL + SEAM.DEVICE_PATH, deviceKey }, null, 2) + "\n",
    { mode: 0o600 },
  );
  await Deno.writeTextFile(
    SCOPE + "/.loom/lease.json",
    JSON.stringify({ origin: ACCOUNT_AT, lease: MACHINE_LEASE }, null, 2) + "\n",
    { mode: 0o600 },
  );

  line("relay : wrangler dev on 127.0.0.1:" + RELAY_PORT + " (" + ID + ")");
  const relay = spawn(
    "wrangler",
    "wrangler",
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(RELAY_PORT),
      "--persist-to",
      TMP + "/relay",
      "--var",
      "LEASE_PUBLIC_KEY:" + LEASE_KEY.publicKeyB64,
    ],
    WORKER_DIR,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  wranglerPid = relay.pid;
  const relayUp = await until(
    async () => (await fetch("http://127.0.0.1:" + RELAY_PORT + "/")).status > 0,
    90_000,
  );
  check("the relay worker comes up", relayUp, "wrangler dev on " + RELAY_PORT);
  if (!relayUp) throw new Error("wrangler dev never came up: " + relay.output.join("").slice(-800));

  // LOOMBOT IS STARTED IN THE SCRATCH SCOPE, AND THE CONFIG IS NAMED OUTRIGHT: the scope is its cwd, and a
  // cwd outside this checkout has no `deno.json` above it to resolve the import map from.
  line("loombot : deno run -A loombot/main.ts --port " + LOOMBOT_PORT + " (scope=" + SCOPE + ")");
  const loombot = spawn(
    "loombot",
    Deno.execPath(),
    [
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      REPO + "loombot/main.ts",
      "--port",
      String(LOOMBOT_PORT),
    ],
    SCOPE,
    { HOME, NO_COLOR: "1", ACCOUNT_ORIGIN: ACCOUNT_AT },
  );
  const loombotUp = await until(
    async () => (await fetch("http://127.0.0.1:" + LOOMBOT_PORT + "/")).status > 0,
    60_000,
  );
  check("loombot comes up with a relay section in its config", loombotUp, "port " + LOOMBOT_PORT);
  if (!loombotUp) throw new Error("loombot never came up: " + loombot.output.join("").slice(-1200));
  home.already = true;

  // THE PHONE PINS THE DEVICE BY ID, NOT BY KEY, and that is not a detail: the id comes from the client lease
  // it was handed (`deviceId`), the derivation is the synchronous one in `peer_crypto.ts`, and the phone
  // therefore never holds the device key - which is the property the whole card is about.
  const SHORT_MS = 5_000;
  const staleLease = await phoneLease(SHORT_MS);

  const logs: string[] = [];
  // THE TWO ARE MADE OF EACH OTHER, so one of them is held: the tunnel asks the client for a stream and the
  // client hands every incoming stream to the tunnel.
  const held: { client: PeerClient | null } = { client: null };
  const tunnel: PeerHttp = new PeerHttp({
    open: (claim) => held.client?.openStream(claim) ?? null,
    onLost: (why, count) => line("  link lost: " + why + " (" + count + " in flight)"),
  });
  const client: PeerClient = new PeerClient({
    url: RELAY_URL + "/panel",
    // THE PAGE'S SOCKET, AS DENO CAN MAKE IT: a browser's handshake carries `Origin` and cannot be told not to,
    // and Deno's carries none, so the class below hands one in - the OPTIONS BAG is the SECOND argument, and the
    // third-argument form is accepted and silently dropped (`deno` 2.9.7, measured).
    transport: webSocketTransport(pageSocket()),
    protocols: clientLeaseProtocols(staleLease),
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceId: ID,
      deviceIdOf: browserDeviceIdOfKey,
    }),
    handler: tunnel,
    onLinkLost: (why) => tunnel.lost(why),
    log: (one) => logs.push(one),
    heartbeatMs: 5_000,
    idleTimeoutMs: 30_000,
  });
  held.client = client;
  const ticker = setInterval(() => client.tick(), 1_000);
  client.connect();

  const ready = await until(() => client.ready, 30_000);
  const status = client.status();
  check(
    "the phone handshakes with the real loombot through the real relay",
    ready,
    "phase=" + status.phase + " why=" + String(status.why),
  );
  if (ready) {
    // THE DEVICE'S OWN PAGE, served by loombot's own server, over a stream the relay carried. LOOMBOT REDIRECTS ITS
    // ROOT (`/` is not a page there), so the one hop is followed here rather than asserted as a 200 - which is
    // what the rig used to do, and it had gone stale in exactly that way.
    let answer = await tunnel.request({
      method: "GET",
      target: "/",
      headers: { origin: "http://" + NAME, accept: "text/html" },
    });
    let body = await new Response(answer.body).text();
    if (answer.status >= 300 && answer.status < 400 && answer.headers["location"] !== undefined) {
      answer = await tunnel.request({
        method: "GET",
        target: String(answer.headers["location"]),
        headers: { origin: "http://" + NAME, accept: "text/html" },
      });
      body = await new Response(answer.body).text();
    }
    check(
      "loombot's own server answers over the tunnel",
      answer.status === 200 && (answer.headers["content-type"] ?? "").includes("text/html"),
      "status=" + answer.status + " type=" + String(answer.headers["content-type"]) + " bytes=" +
        body.length,
    );
    check(
      "and the answer is a loom page rather than a refusal",
      /<title>|loom/i.test(body) && !/403/.test(body.slice(0, 40)),
      "head=" + JSON.stringify(body.slice(0, 90)),
    );
    const refused = logs.some((one) => one.includes(deviceKey)) ||
      body.includes(deviceKey);
    check("no device key reached a log line or a body", !refused, "log lines=" + logs.length);
  }

  // ---- THE KICK, AND THE MACHINE THAT DOES NOT NOTICE ---------------------------------------------------
  //
  // A PHONE IS KICKED BY NOT RENEWING IT, so the statement in its hand runs out - and the two doors have to
  // disagree here: the phone's must shut, and the machine's must not. Every dial below is the relay's own
  // answer to a credential, taken on a raw handshake so that a refusal is a status rather than a sentence.
  if (ready) {
    line("waiting for the phone's lease (" + Math.round(SHORT_MS / 1000) + "s) to run out");
    await new Promise((ok) => setTimeout(ok, SHORT_MS + 3_000));
    const shut = await dial(SEAM.SERVER_MOUNT + ID + "/panel", clientLeaseProtocols(staleLease));
    check(
      "a phone whose lease has run out is REFUSED - which is what a kick is, minutes later",
      shut === 403,
      "status=" + shut,
    );
    const fresh = await dial(
      SEAM.SERVER_MOUNT + ID + "/panel",
      clientLeaseProtocols(await phoneLease(60_000)),
    );
    check("and a phone holding a live credential still gets in", fresh === 101, "status=" + fresh);
    // THE SECOND READING, DIALED AT A REAL WORKER, and it is the same two arms in the same order: a lease
    // whose sentence also means "it may open a socket on this device" (Phase 1 of
    // loom-hq/docs/pairing-account-binding-and-the-client-channel.md), dialled at a SOCKET path with the lease that
    // ran out and then with a live one. NOTHING ABOUT THE EDGE'S CHECK CHANGED to receive it - it reads a
    // credential and not a path - which is exactly why the dials are here rather than left to a reading:
    // `tests/relay_worker_test.ts` pins the decision in the fast suite, and this is the same decision taken
    // by real workerd over a real socket.
    //
    // WHAT A 101 HERE DOES NOT SAY: `/session/<session>/ws` is the shape loombot answers a session's socket at
    // (`loombot/routes.ts:1989`), and the socket this design wants does not exist at loombot's end yet (Phase 3
    // owes it an admission of its own). This dial is the RELAY'S edge answer and says nothing about that
    // door: it proves the relay let the connection through, not that loombot would answer it.
    const socketShut = await dial(
      SEAM.SERVER_MOUNT + ID + "/session/session1/ws",
      clientLeaseProtocols(staleLease),
    );
    check(
      "a SOCKET path on a lease that has run out is REFUSED, exactly as the panel path is",
      socketShut === 403,
      "status=" + socketShut,
    );
    const socketFresh = await dial(
      SEAM.SERVER_MOUNT + ID + "/session/session1/ws",
      clientLeaseProtocols(await phoneLease(60_000)),
    );
    check(
      "and a SOCKET path on a live client lease is ADMITTED - one statement, a second entitlement",
      socketFresh === 101,
      "status=" + socketFresh,
    );
    // THE OTHER HALF OF THE SAME RULING, and the reason it exists: a path BELOW the device that is OUTSIDE the
    // class is refused EVEN WITH A LIVE LEASE. `/stop` is the shape that made the owner narrow it. What this
    // proves that the in-process arms cannot is that the refusal is the RUNTIME'S answer, from the real
    // Worker, before anything reaches a Durable Object.
    const stopped = await dial(
      SEAM.SERVER_MOUNT + ID + "/stop",
      clientLeaseProtocols(await phoneLease(60_000)),
    );
    check(
      "a LOOMBOT path OUTSIDE the class is REFUSED with a live lease - /stop is not the client's to dial",
      stopped === 403,
      "status=" + stopped,
    );
    // ---- THE PAGE THAT IS NOT OURS ---------------------------------------------------------------
    //
    // THE HOSTILE-WEB-PAGE CASE, TAKEN BY REAL WORKERD AND NOT BY A FAKE: a page holding a LIVE client lease
    // dials from an origin the relay does not serve, and is refused at the handshake - before any object is
    // woken - while the same credential from the panel's own origin is the 101 a few lines above.
    // `loom-hq/apps/loom-relay/origin.ts` is the rule, and its second sentence is the one no dial here can
    // prove: `Origin` is a header, so this closes the PAGE case and nothing else.
    const stolen = await dial(
      SEAM.SERVER_MOUNT + ID + "/panel",
      clientLeaseProtocols(await phoneLease(60_000)),
      "https://evil.example",
    );
    check(
      "a LIVE client lease dialled from ANOTHER ORIGIN is REFUSED at the handshake - the stolen-lease case",
      stolen === 403,
      "status=" + stolen,
    );
    // AND NO ORIGIN AT ALL IS REFUSED TOO, on the other member of the class: a client dial is a BROWSER's dial,
    // and a page cannot leave the header out. `loombot` is the end that legitimately sends none, and its door is
    // the one below.
    const anonymous = await dial(
      SEAM.SERVER_MOUNT + ID + "/session/session1/ws",
      clientLeaseProtocols(await phoneLease(60_000)),
      null,
    );
    check(
      "and a live client lease with NO ORIGIN is REFUSED - a client dial is a page's dial",
      anonymous === 403,
      "status=" + anonymous,
    );
    // AND IT SENDS NO `Origin` AT ALL, WHICH IS THE POINT: Deno's WebSocket client sends none, so a check on
    // this door would refuse every machine that exists. The `null` is deliberate and this arm is the proof.
    const machine = await dial(
      SEAM.SERVER_MOUNT + ID + SEAM.DEVICE_PATH,
      admissionProtocols(await admissionToken(KEY_BYTES, LOOMBOT_PORT), MACHINE_LEASE),
      null,
    );
    check(
      "THE MACHINE'S OWN DOOR IS UNTOUCHED while the phone's is shut",
      machine === 101,
      "status=" + machine,
    );
    const loombotUp = await fetch("http://127.0.0.1:" + LOOMBOT_PORT + "/").then((one) =>
      one.status
    )
      .catch(() => 0);
    check(
      "and loombot itself answers on its own port, which is what the machine renewing looks like here",
      loombotUp > 0,
      "GET http://127.0.0.1:" + LOOMBOT_PORT + "/ -> " + loombotUp,
    );
  }

  failed = results.filter((one) => !one.ok);
  line("");
  for (const one of results) line((one.ok ? "  ok   " : "  FAIL ") + one.what + " - " + one.detail);
  line("");
  line(
    failed.length === 0
      ? "END TO END: all " + results.length + " checks passed"
      : "END TO END: " + failed.length + " failed",
  );

  if (KEEP) {
    line("");
    line("KEPT RUNNING: relay " + RELAY_PORT + ", loombot " + LOOMBOT_PORT + ", HOME " + HOME);
    line("  the phone's pairing line:");
    line(
      "  the phone's way in is the account page's \"Use on this device\" button: this rig has no account,",
    );
    line("  so the credential it would hand over is the one this run signed.");
    line("  and the page's origin for the door: http://" + NAME);
    line("  kill by pid when done: " + [...started].join(" "));
  } else {
    clearInterval(ticker);
    client.stop();
  }
  failed = results.filter((one) => !one.ok);
} catch (err) {
  line("END TO END could not finish: " + (err instanceof Error ? err.message : String(err)));
  failed = [];
} finally {
  // THE CHILDREN GO FIRST, and only then the exit code: `Deno.exit` inside the try would end the process
  // before this ran, and Workerd would outlive the check that started it.
  if (!KEEP) {
    line("");
    line("stopping what this run started");
    await stopAll();
  }
}
Deno.exit(failed.length === 0 && results.length > 0 ? 0 : 1);
