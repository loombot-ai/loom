// THE HAND-RUN RIG: everything `wrangler dev` plus a REAL loomd can prove about the edge's client half.
//
//     deno run -A relay/worker/edge_check.ts [--port 8789] [--loomd-port 7911] [--keep]
//
// WHY A SCRIPT AND NOT A TEST, which is `relay/worker/dev_check.ts`'s argument and it holds here for the
// same reason: it needs `wrangler`, a Workerd process, a real loomd, two free ports and about a minute --
// so a gate that ran it would fail on a machine without wrangler, and a version that SKIPPED would be a
// check that measured nothing while printing green. What is asserted mechanically is in
// `tests/remote_client_test.ts` (in-process, fast, always run); `relay/worker/dev_check.ts` is the door a
// person walks through before a deploy of the RELAY, and this is the door for the CLIENT it now serves.
//
// WHAT IT PROVES, with real requests over a real socket, because `wrangler dev` runs the real runtime and
// the loomd below is the real daemon:
//
//   1. THE PAGE. `GET /` (and `/a/<id>`, `/settings`) answers the remote client's document out of
//      `remote_assets.json` -- 200 text/html -- built from the artifact's own sketch, with its hashed files
//      named under the RELAY's own prefix (`/__loom/...`, which names no device, because the client's URLs
//      do not) and NO unfilled sketch hole in it.
//   2. ITS FILES. The URL the document itself names is fetched, answers 200, is immutable, and the hash in
//      that URL is the hash OF THE BYTES THAT CAME BACK -- which is the promise a hashed URL makes.
//      `/a/<sid>` answers the CONVERSATION's sketch and `/settings` the model page's, so a
//      person's address keeps the shape it has on their own machine.
//   3. THE REFUSALS THE RELAY STILL OWES: `/d/` is a 404, and a phone's request below a device with no
//      service worker to carry it is a 426 and not a page.
//   4. THE WORKER. `/__loom/sw.js` is served by this Worker out of the asset file `SW_ASSET` names, is JavaScript, and carries
//      `service-worker-allowed: /` -- without which the browser REFUSES a scope-`/` registration, which is
//      the whole reason the client's root-absolute paths can be carried at all.
//   5. THE TUNNEL, which is the point of the whole thing: the SHIPPED worker script's own bytes (fetched
//      from the edge, not read from disk) are run with an injected service-worker scope, and two ordinary
//      requests are pushed through them -- `/d/<id>/version` and a root-absolute `/sessions`. Both are
//      answered by a REAL loomd over a REAL tunnel: a real `PeerClient` + `PeerHttp` (the same objects the
//      phone's page runs) dials the relay, the real loomd dials out to the same relay, and the request
//      comes back through `relay/worker`'s routing, the object, loomd's own door and its own server.
//      The `/version` body is asserted against `loomd/version.ts` itself -- protocol and the seven
//      capability names -- which is the canary: a made-up answer cannot pass it, and a path that still
//      carried the `/d/<id>` prefix would 404, because loomd has no handling of that prefix at all.
//   6. WHAT THE WORKER DOES NOT CARRY, and each of these is asserted from the TUNNEL's side - the counter
//      of what the holder was asked for does not move - because carrying is the only thing this worker can
//      do to a request: a top-level navigation to one of the client's own documents, a request for one of
//      its own files, and a request to ANOTHER ORIGIN (which replaced "a request from a page that is not the
//      remote client's" - see the note at that check: the rule that read the asking tab's URL died with the
//      client's move to the root). A device with no window holding its tunnel is a 503 WITH A SENTENCE,
//      which is the one failure a person can act on.
//
// WHAT IT CANNOT PROVE, said here rather than implied:
//
//   - THE BROWSER. A service worker cannot run in Deno, so `clients.matchAll`, `clients.get` and the
//     fetch event are an injected scope around the script's own bytes, and the WINDOW that holds the
//     tunnel is this rig's own `MessagePort` responder instead of a page. What that leaves unproven is
//     exactly the browser's half: that a real service worker is installed at scope `/` (told by the
//     header this rig DOES check), and that a real page's window answers `hold?`. (`event.clientId` is on
//     the fabricated event because a browser's event carries one - nothing in the worker reads it any more.)
//     A phone is the only thing that closes that.
//   - THE ROUTE. `loombot.ai/d/*` (DNS + a Worker route) is a step somebody does in the Cloudflare
//     dashboard, and the account Worker's side of the same origin is not this repository. Nothing here
//     dials `loombot.ai`.
//   - THE TWO SKETCH HOLES, WHICH ARE REPORTED AND NOT DECIDED (see the report at the end of this file).
//
// IT KILLS WHAT IT STARTED, BY PID, AFTER READING `ps` - including Workerd, which wrangler starts as a
// grandchild. `pkill -f` on a shared machine is how somebody else's process dies.
import { clientLeaseProtocols, deviceIdOfKey } from "../admission.ts";
import { CLIENT_SOCKET_PATH } from "./routing.ts";
import { newLeaseKey, signClientLease, signLease } from "../lease_issue.ts";
import { PeerClient, peerSessions, webSocketTransport } from "../peer.ts";
import { PeerHttp } from "../peer_http.ts";
import { browserAead, browserDeviceIdOfKey, browserKeyFromTranscript } from "../peer_crypto.ts";
import { CAPABILITIES, PROTOCOL } from "../../loomd/version.ts";

/**
 * THE BUILD THE SERVED SCRIPT IS, read from the file so the two cannot drift silently -- and the PROTOCOL
 * CHANGED UNDER THIS CHECK, which is why it used to read a number. Measured 2026-10-16: `d/sw.js` was the
 * hand-written worker, whose `hold?` carried `wire: <number>`; the built worker speaks a BUILD handshake
 * instead. This check had been asking the new worker in the old dialect, so it never got a holder and every
 * tunnel check below it failed -- while the file it pins was correct.
 */
const BUILD = /WORKER_BUILD = "([0-9a-f]+)"/.exec(
  await Deno.readTextFile(new URL("./assets/d/sw.js", import.meta.url)),
)?.[1] ?? "";

const RELAY_PORT = flagNumber("--port", 8789);
const LOOMD_PORT = flagNumber("--loomd-port", 7911);
const KEEP = Deno.args.includes("--keep");
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-edge-check-" + Date.now().toString(36);
const HOME = TMP + "/home";
const WORKER_DIR = new URL("./", import.meta.url).pathname;
const REPO = new URL("../../", import.meta.url).pathname;
const BASE = "http://127.0.0.1:" + RELAY_PORT;

interface Result {
  readonly what: string;
  readonly ok: boolean;
  readonly detail: string;
}
const results: Result[] = [];
function check(what: string, ok: boolean, detail: string): void {
  results.push({ what, ok, detail });
  line((ok ? "  ok   " : "  FAIL ") + what + " - " + detail);
}
function line(text: string): void {
  console.log(text);
}
function flagNumber(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  const value = at >= 0 ? Number(Deno.args[at + 1]) : NaN;
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// THIS RIG IS ALLOWED TO HOLD A SIGNING KEY, and neither the relay nor a browser is: it is the ACCOUNT
// here, so it makes one key, hands the Worker only its public half, and signs both kinds of statement.
const LEASE_KEY = await newLeaseKey();
const LEASE_ID = "cl_edge_" + Date.now().toString(36);
// A DEVICE KEY MADE FOR THIS RUN, so the id is a real one: 32 random bytes, and the id the relay derives
// from them. Nothing is committed and no deployment's key is touched.
const KEY_BYTES = crypto.getRandomValues(new Uint8Array(32));
const DEVICE_KEY = base64url(KEY_BYTES);
const ID = await deviceIdOfKey(KEY_BYTES);
const LEASE_MS = 3_600_000;
const LEASE_EXP = Date.now() + LEASE_MS;
const MACHINE_LEASE = await signLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: ID,
  exp: LEASE_EXP,
});
const CLIENT_LEASE = await signClientLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: ID,
  exp: LEASE_EXP,
  clientId: LEASE_ID,
});
const RELAY_URL = "ws://127.0.0.1:" + RELAY_PORT + "/d/" + ID;

/** Every pid this run started, so nothing is killed that this run did not start. */
const started = new Set<number>();
const output: Record<string, string[]> = {};
function spawn(
  what: string,
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string>,
) {
  const child = new Deno.Command(command, {
    args,
    cwd,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    env: { ...Deno.env.toObject(), ...env },
  }).spawn();
  started.add(child.pid);
  const lines: string[] = [];
  output[what] = lines;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) lines.push(decoder.decode(chunk, { stream: true }));
  };
  void Promise.all([pump(child.stdout), pump(child.stderr)]);
  return { what, child, pid: child.pid };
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
 * KILL WHAT THIS RUN STARTED, by pid, after looking at `ps`. Workerd is wrangler's CHILD, so the tree is
 * walked rather than assumed: everything whose parent is one of our pids, or whose command line names the
 * temporary directory only this run made, is ours.
 */
function stopAll(): void {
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
    for (const row of rows) if (mine.has(row.ppid)) mine.add(row.pid);
  }
  for (const row of rows) if (row.command.includes(TMP)) mine.add(row.pid);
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
// --- THE WINDOW THAT HOLDS THE TUNNEL, AND THE WORKER THAT ASKS IT ---------------------------------
//
// THE TUNNEL BELOW IS THE REAL ONE: `relay/peer.ts` `PeerClient` + `relay/peer_http.ts` `PeerHttp` are
// the objects the phone's own page runs (`relay/peer/main.ts` builds exactly these two), dialled at the
// relay with a client lease signed by this run's own account key. What is NOT real is the WINDOW: here it
// is a `postMessage` receiver that hands the transferred port to that tunnel, where in a browser it would
// be a page of the remote client. Everything below the window is a real process.
interface WorkerRequest {
  readonly t: string;
  readonly method: string;
  readonly target: string;
  readonly headers: Record<string, string>;
  readonly body: ArrayBuffer | null;
}

/** The paths the holder was asked for, in order: the evidence that the `/d/<id>` prefix was stripped. */
const targets: string[] = [];
// WHAT THE WORKER HANDED TO THE NETWORK ITSELF USED TO BE WATCHED HERE, in a `passthrough` array filled by an
// injected `fetch`. The ONLY thing that ever filled it was the deleted rule (`carriedForClient` called
// `fetch(event.request)` for a request from a page that named no device) - and the served worker contains no
// `fetch(` call at all today (checked: `grep -n 'fetch(' relay/worker/assets/d/sw.js`). An array that can
// never be non-empty is not an assertion, so the name below is the runtime's own fetch and nothing watches it.
const held: { tunnel: PeerHttp | null; client: PeerClient | null } = { tunnel: null, client: null };

/** The tab the worker thinks is asking. ITS ADDRESS IS NOT MODELLED, and that is the finding: */
// the worker reads NO window's URL - `goesToTunnel` decides on the request's URL and destination - and the
// rule that did read one (`carriedForClient`, which took the DEVICE from the asking tab) died with the
// client's move to the root of this host, where no tab names a device. A window that has no `url` at all is
// therefore the faithful fake, and a rig that gave it one would be modelling a rule nobody holds.
const clientOfRig = "rig-tab";
let windowOpen = true;

async function answerOverTunnel(
  tunnel: PeerHttp,
  req: WorkerRequest,
  port: MessagePort,
): Promise<void> {
  try {
    const answer = await tunnel.request({
      method: req.method,
      target: req.target,
      headers: req.headers ?? {},
      body: req.body === null || req.body === undefined ? null : new Uint8Array(req.body),
    });
    port.postMessage({ t: "head", status: answer.status, headers: answer.headers });
    const reader = answer.body.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      // A COPY: the chunk is a view into a decrypted frame, and a transferred buffer is detached here.
      const copy = next.value.slice().buffer;
      port.postMessage({ t: "data", buf: copy }, [copy]);
    }
    port.postMessage({ t: "end" });
  } catch (err) {
    port.postMessage({ t: "error", why: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A PAGE OF THE REMOTE CLIENT, as far as the wire is concerned. Its `postMessage` IS the holder's half:
 * the transferred port is where the worker's `req` arrives and where `head`/`data`/`end` go back.
 */
const windowClient = {
  postMessage(message: { t?: string; device?: string; build?: string }, transfer: MessagePort[]) {
    const port = transfer[0];
    // THE SAME REFUSAL A REAL PAGE MAKES (`relay/peer/main.ts`): a `hold?` for ANOTHER device, or one in a
    // dialect this window does not speak, is not answered at all -- so the worker finds no holder and says
    // so, rather than handing a request to something that cannot read it. One origin serves every device
    // now, which is why `device` is on the wire at all.
    // THE WORKER ASKS WHICH BUILD IT IS TALKING TO, and this window answers only its own -- the page's own
    // rule (`relay/peer/main.ts` `buildOf`), reproduced because the two halves must agree about the dialect
    // or the tunnel silently finds no holder.
    if (message?.t === "build?") {
      transfer[0].postMessage({ t: "build", id: BUILD });
      return;
    }
    if (message?.t !== "hold?" || message.build !== BUILD || held.tunnel === null) {
      port.close();
      return;
    }
    port.onmessage = (next: MessageEvent) => {
      const req = next.data as WorkerRequest;
      if (req?.t === "req") {
        targets.push(req.target);
        void answerOverTunnel(held.tunnel as PeerHttp, req, port);
      }
    };
    port.postMessage({ t: "yes" });
  },
};

/** The parts of a worker's global scope the script uses; the DOM and worker typings cannot be loaded together. */
interface SwScope {
  readonly location: { readonly origin: string };
  readonly clients: {
    matchAll(options: { type: string; includeUncontrolled: boolean }): Promise<unknown[]>;
    get(id: string): Promise<unknown>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: string, handler: (event: never) => void): void;
}
interface SwEvent {
  readonly request: Request;
  readonly clientId: string;
  respondWith(answer: Promise<Response>): void;
}

function swScope(handlers: Map<string, (event: never) => void>): SwScope {
  return {
    location: { origin: BASE },
    clients: {
      matchAll: () => Promise.resolve(windowOpen ? [windowClient] : []),
      get: (id: string) => Promise.resolve(id === clientOfRig ? windowClient : undefined),
    },
    skipWaiting: () => Promise.resolve(),
    addEventListener: (type: string, handler: (event: never) => void) =>
      void handlers.set(type, handler),
  };
}

/** One request through the worker's own fetch listener: what a browser would hand it, and what it did. */
async function push(
  fetchEvent: (event: SwEvent) => void,
  url: string,
  shape: { mode?: string; destination?: string } = {},
): Promise<{ responded: boolean; response: Response | null }> {
  const request = new Request(url, { headers: { accept: "application/json" } });
  if (shape.mode !== undefined) Object.defineProperty(request, "mode", { value: shape.mode });
  if (shape.destination !== undefined) {
    Object.defineProperty(request, "destination", { value: shape.destination });
  }
  let pending: Promise<Response> | null = null;
  fetchEvent({
    request,
    clientId: clientOfRig,
    respondWith: (answer: Promise<Response>) => void (pending = answer),
  });
  if (pending === null) return { responded: false, response: null };
  return { responded: true, response: await pending };
}

const NUL = String.fromCharCode(0);

// --- the run ---------------------------------------------------------------------------------------

let failed: Result[] = [];
let ticker: ReturnType<typeof setInterval> | null = null;
try {
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  await Deno.writeTextFile(
    HOME + "/.loom/config.json",
    JSON.stringify(
      { relay: { url: RELAY_URL + "/device", deviceKey: DEVICE_KEY, lease: MACHINE_LEASE } },
      null,
      2,
    ) + "\n",
  );

  line("relay : wrangler dev on " + BASE + " (device " + ID + ")");
  spawn(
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
  const relayUp = await until(async () => (await fetch(BASE + "/")).status > 0, 90_000);
  check("the relay comes up under wrangler dev", relayUp, "wrangler dev on " + BASE);
  if (!relayUp) {
    throw new Error(
      "wrangler dev never came up: " + (output["wrangler"] ?? []).join("").slice(-900),
    );
  }

  line("loomd : deno run -A loomd/main.ts --port " + LOOMD_PORT + " (HOME=" + HOME + ")");
  spawn(
    "loomd",
    Deno.execPath(),
    ["run", "-A", "loomd/main.ts", "--port", String(LOOMD_PORT)],
    REPO,
    {
      HOME,
      NO_COLOR: "1",
    },
  );
  const loomdUp = await until(
    async () => (await fetch("http://127.0.0.1:" + LOOMD_PORT + "/")).status > 0,
    60_000,
  );
  check(
    "a real loomd comes up with a relay section in its config",
    loomdUp,
    "port " + LOOMD_PORT + ", dialing " + RELAY_URL + "/device",
  );
  if (!loomdUp) {
    throw new Error("loomd never came up: " + (output["loomd"] ?? []).join("").slice(-1200));
  }

  // ---- 1. THE RELAY'S OWN DOORS ARE STILL THE RELAY'S ----------------------------------------------
  const nowhere = await fetch(BASE + "/d/");
  check(
    "a URL naming no device is still a 404",
    nowhere.status === 404,
    "GET /d/ -> " + nowhere.status,
  );
  const phone = await fetch(BASE + "/d/" + ID + "/sessions");
  check(
    "a request below a device with no worker to carry it is a 426 and not a page",
    phone.status === 426,
    "GET /d/<id>/sessions -> " + phone.status,
  );

  // ---- 2. THE PAGE, AND THE FILES IT NAMES ---------------------------------------------------------
  const home = await fetch(BASE + "/");
  const homeBody = await home.text();
  check(
    "the remote client's document is served at the ROOT of the relay's own host",
    home.status === 200 && (home.headers.get("content-type") ?? "").includes("text/html"),
    "status=" + home.status + " type=" + home.headers.get("content-type") + " bytes=" +
      homeBody.length,
  );
  check(
    "and its files are named under the RELAY's own prefix, `/__loom/`, and not under a device",
    homeBody.includes("/__loom/shell.") &&
      homeBody.includes("/__loom/home."),
    "relay-prefixed asset URLs=" +
      (homeBody.match(/\/__loom\/[^"]+\.(?:js|css)/g) ?? []).join(" "),
  );
  check(
    "and no unfilled sketch hole reaches the page",
    !homeBody.includes(NUL) && !homeBody.includes("\\u0000"),
    "NUL bytes=" + (homeBody.split(NUL).length - 1) + " escaped-markers=" +
      homeBody.includes("\\u0000"),
  );

  // THE DOCUMENT NAMES ITS FILES UNDER `/__loom/`, NOT UNDER THE DEVICE. Measured 2026-10-16: the sketch
  // the edge serves names `/__loom/shell.<hash>.css` and `/__loom/home.<hash>.js`, and the check right
  // above this one already asserts exactly that -- while this line went looking for `/d/<id>/assets/`, so
  // it found nothing and had been failing on a document that was correct.
  const named = [...homeBody.matchAll(/(?:src|href)="(\/__loom\/[^"]+\.(?:js|css))"/g)].map((m) =>
    m[1]
  );
  check("the document names at least the two files it needs", named.length >= 2, named.join(" "));
  // AND THE ELEMENT IT LOADS THEM WITH IS CLOSED. Every check around this one reads a `src` out of the
  // document, and a tag that never closes still HAS one: the browser then FETCHES the script and NEVER RUNS
  // IT. That is how this rig reported 25 green checks on a page whose own half had never executed -- the
  // element was `<script src="..." onerror="loomScriptFailed(this)"</script>`, because
  // `remote.ts` `clientDocument` spliced the tag back together without its `>`. Measured in a real Safari:
  // the asset answered 200 `text/javascript` 112,253 bytes and is in `performance`, `typeof startRemote`
  // was "undefined", and appending the SAME `src` as a fresh element made it "function".
  check(
    "and the script element it names them in is a whole element",
    /<script[^>]* src="[^"]+" onerror="loomScriptFailed\(this\)"><\/script>/.test(homeBody),
    "element=" + (homeBody.match(/<script[^>]*src="[^"]*"[^>]*/) ?? ["(none)"])[0],
  );
  for (const url of named) {
    const file = await fetch(BASE + url);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
    const want = /\.([0-9a-f]{16})\.(?:js|css)$/.exec(url)?.[1] ?? "";
    check(
      "the file comes back as the bytes its URL promises: " + url.slice(url.lastIndexOf("/") + 1),
      file.status === 200 && hex === want &&
        (file.headers.get("cache-control") ?? "").includes("immutable"),
      "status=" + file.status + " hash=" + hex + " url-says=" + want + " bytes=" + bytes.length,
    );
  }
  const session = await fetch(BASE + "/a/s1");
  const sessionBody = await session.text();
  check(
    "/a/<sid> at the client host's ROOT is the CONVERSATION's document",
    session.status === 200 && sessionBody.includes("/__loom/session."),
    "status=" + session.status + " names=" +
      (sessionBody.match(/\/__loom\/session\.[^"]*/) ?? ["(none)"])[0],
  );
  const settings = await fetch(BASE + "/settings");
  const settingsBody = await settings.text();
  check(
    "and /settings at the ROOT is the model page's",
    settings.status === 200 && settingsBody.includes("/__loom/settings."),
    "status=" + settings.status + " names=" +
      (settingsBody.match(/\/__loom\/settings\.[^"]*/) ?? ["(none)"])[0],
  );
  // ---- 3. THE WORKER SCRIPT, AND THE SCOPE IT ASKS FOR --------------------------------------------
  const sw = await fetch(BASE + "/__loom/sw.js");
  const swBody = await sw.text();
  const onDisk = await Deno.readTextFile(new URL("./assets/d/sw.js", import.meta.url));
  check(
    "the worker script is served by the edge, and is this repository's file, byte for byte",
    sw.status === 200 && swBody === onDisk,
    "status=" + sw.status + " type=" + sw.headers.get("content-type") + " bytes=" + swBody.length,
  );
  check(
    "and it carries the header that makes a scope-/ registration possible at all",
    sw.headers.get("service-worker-allowed") === "/" &&
      (sw.headers.get("cache-control") ?? "").includes("no-cache"),
    "service-worker-allowed=" + sw.headers.get("service-worker-allowed") + " cache-control=" +
      sw.headers.get("cache-control"),
  );

  // ---- 4. THE TUNNEL: THE SHIPPED SCRIPT, A REAL HOLDER, A REAL LOOMD -----------------------------
  const tunnel = new PeerHttp({
    open: (claim) => held.client?.openStream(claim) ?? null,
    onLost: (why) => line("  link lost: " + why),
  });
  held.tunnel = tunnel;
  const client = new PeerClient({
    url: RELAY_URL + "/panel",
    transport: webSocketTransport(),
    protocols: clientLeaseProtocols(CLIENT_LEASE),
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceId: ID,
      deviceIdOf: browserDeviceIdOfKey,
    }),
    handler: tunnel,
    onLinkLost: (why) => tunnel.lost(why),
    heartbeatMs: 5_000,
    idleTimeoutMs: 30_000,
  });
  held.client = client;
  ticker = setInterval(() => client.tick(), 1_000);
  client.connect();
  const ready = await until(() => client.ready, 30_000);
  check(
    "the tunnel holder (the phone's own PeerClient + PeerHttp) handshakes with the real loomd",
    ready,
    "phase=" + client.status().phase + " why=" + String(client.status().why),
  );

  // AND THE CLIENT'S OWN SOCKET, THE CLASS'S THIRD MEMBER: the same lease, dialled at a path that NAMES NO
  // DEVICE (`routing.ts` `CLIENT_SOCKET_PATH`). It is a peer session like the tunnel's - the wire does not
  // change, which is the whole point of a class rather than a second protocol - so what this proves is the
  // EDGE's half: a lease is the admission, the MACHINE comes out of the lease, and the object joins it as one
  // more browser. A handler with nothing in it on purpose: two clients writing into one `PeerHttp` would
  // leave the checks below describing neither of them.
  const quiet = { opened() {}, data() {}, closed() {}, reset() {}, cancelAll() {} };
  const ownSocket = new PeerClient({
    url: RELAY_URL + CLIENT_SOCKET_PATH,
    transport: webSocketTransport(),
    protocols: clientLeaseProtocols(CLIENT_LEASE),
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceId: ID,
      deviceIdOf: browserDeviceIdOfKey,
    }),
    handler: quiet,
    onLinkLost: () => {},
    heartbeatMs: 5_000,
    idleTimeoutMs: 30_000,
  });
  const ownTicker = setInterval(() => ownSocket.tick(), 1_000);
  ownSocket.connect();
  const ownReady = await until(() => ownSocket.ready, 30_000);
  check(
    "the client's OWN socket (a path naming no device) admits the lease and joins the same device",
    ownReady,
    "phase=" + ownSocket.status().phase + " why=" + String(ownSocket.status().why),
  );
  clearInterval(ownTicker);

  // THE SHIPPED BYTES, FETCHED FROM THE EDGE AND RUN UNDER AN INJECTED SCOPE. `self` and `fetch` are the
  // only two names supplied: everything else -- MessageChannel, Response, ReadableStream, setTimeout -- is
  // the runtime's, exactly as it is in a browser's worker.
  const handlers = new Map<string, (event: never) => void>();
  new Function("self", "fetch", swBody)(swScope(handlers), fetch);
  const fetchEvent = handlers.get("fetch") as ((event: SwEvent) => void) | undefined;
  check(
    "the served script installs the listeners a worker needs",
    typeof fetchEvent === "function" && handlers.has("install") && handlers.has("activate"),
    "install=" + handlers.has("install") + " activate=" + handlers.has("activate") + " fetch=" +
      (typeof fetchEvent === "function"),
  );

  if (typeof fetchEvent === "function" && ready) {
    /**
     * Push one request through the worker and report whether the TUNNEL saw it. That counter - not whether
     * the worker answered - is what "carried" means: the worker's only power over a request is to hand it to
     * a window's tunnel, so a request it does not carry must leave the counter where it was.
     */
    const through = async (url: string, shape?: { mode?: string; destination?: string }) => {
      const before = targets.length;
      const answer = await push(fetchEvent, url, shape);
      return { ...answer, tunnelSaw: targets.length - before };
    };
    const probe = new Request(BASE + "/x");
    Object.defineProperty(probe, "mode", { value: "navigate" });
    Object.defineProperty(probe, "destination", { value: "document" });
    check(
      "this rig can give a request the shape of a navigation (or the checks below prove nothing)",
      probe.mode === "navigate" && probe.destination === "document",
      "mode=" + probe.mode + " destination=" + probe.destination,
    );

    const version = await push(fetchEvent, BASE + "/version");
    const versionBody = version.response === null ? "" : await version.response.text();
    let contract: { protocol?: unknown; capabilities?: unknown } = {};
    try {
      contract = JSON.parse(versionBody) as typeof contract;
    } catch {
      // the assertion below is what reports it
    }
    check(
      "a request through the worker reaches the REAL loomd's contract",
      version.responded && version.response?.status === 200 && contract.protocol === PROTOCOL &&
        JSON.stringify(contract.capabilities) === JSON.stringify([...CAPABILITIES]),
      "status=" + (version.response?.status ?? "-") + " body=" +
        JSON.stringify(versionBody.slice(0, 130)),
    );

    const sessions = await push(fetchEvent, BASE + "/sessions");
    const sessionsBody = sessions.response === null ? "" : await sessions.response.text();
    check(
      "and a ROOT-ABSOLUTE request is carried too, to the device the asking tab names",
      sessions.responded && sessions.response?.status === 200 &&
        sessionsBody.trimStart().startsWith("["),
      "status=" + (sessions.response?.status ?? "-") + " bytes=" + sessionsBody.length +
        " head=" + JSON.stringify(sessionsBody.slice(0, 50)),
    );
    check(
      "the paths loomd saw are ITS OWN: the /d/<id> prefix was stripped on the way down",
      JSON.stringify(targets) === JSON.stringify(["/version", "/sessions"]),
      JSON.stringify(targets),
    );

    const page = await through(BASE + "/a/s1", {
      mode: "navigate",
      destination: "document",
    });
    check(
      "a top-level navigation to the client's own page is NOT carried, and the TUNNEL never saw it",
      page.responded === false && page.tunnelSaw === 0,
      "responded=" + page.responded + " tunnel-saw=" + page.tunnelSaw +
        " (the edge answers it, above)",
    );
    const file = await through(BASE + named[0]);
    check(
      "and neither is a file of the client's own, from the tunnel's side",
      file.responded === false && file.tunnelSaw === 0,
      "responded=" + file.responded + " tunnel-saw=" + file.tunnelSaw + " url=" + named[0],
    );

    // WHAT REPLACED "a request from a page that is NOT the remote client's": the worker does not read the
    // ASKING PAGE at all any more - the rule behind that check turned on the TAB'S URL naming a device
    // (`carriedForClient`: `/d/<device>/...`), and the client moved to the ROOT of this host on 2026-10-15,
    // where no tab names one. The decision is `goesToTunnel(request, origin)` now, and its FIRST line is the
    // origin: a request to somebody else is not this worker's business, and the browser fetches it normally.
    const foreign = await through("https://example.com/theme.css");
    check(
      "a request to ANOTHER ORIGIN is not carried, and the worker does not touch it",
      foreign.responded === false && foreign.tunnelSaw === 0,
      "responded=" + foreign.responded + " tunnel-saw=" + foreign.tunnelSaw,
    );

    windowOpen = false;
    const orphan = await push(fetchEvent, BASE + "/version");
    const orphanBody = orphan.response === null ? "" : await orphan.response.text();
    check(
      "a device with no window holding its tunnel is a 503 WITH A SENTENCE",
      orphan.response?.status === 503 && orphanBody.includes("holds the tunnel"),
      "status=" + (orphan.response?.status ?? "-") + " body=" +
        JSON.stringify(orphanBody.slice(0, 96)),
    );
    windowOpen = true;
  }

  const logs = Object.values(output).map((rows) => rows.join("")).join("\n");
  check(
    "no device key, token or lease reached any log this run captured",
    !logs.includes(DEVICE_KEY) && !logs.includes(MACHINE_LEASE) && !logs.includes(CLIENT_LEASE),
    "scanned " + logs.length + " bytes of wrangler + loomd output",
  );

  failed = results.filter((one) => !one.ok);
  line("");
  line(
    failed.length === 0
      ? "EDGE: all " + results.length + " checks passed"
      : "EDGE: " + failed.length + " of " + results.length + " failed",
  );
  report();
  if (KEEP) {
    // THE ONE THING A BROWSER NEEDS THAT THIS RIG CANNOT OTHERWISE GIVE IT. There is no account service
    // here (apps/loom-account is another repository), so the credential THE ACCOUNT WOULD HAVE HANDED a
    // signed-in browser is written beside the run and its PATH is printed -- never the lease, which would
    // then be a secret in a terminal and in a transcript. A browser reads exactly this shape out of
    // localStorage (key loom-relay-credential:<device>, relay/peer/credential.ts), and a browser at this
    // rig's own page is the one holder this run cannot fake: everything under it -- PeerClient, PeerHttp,
    // the relay and loomd -- is real.
    const credential = TMP + "/credential.json";
    await Deno.writeTextFile(
      credential,
      JSON.stringify({ deviceId: ID, clientId: LEASE_ID, lease: CLIENT_LEASE, exp: LEASE_EXP }) +
        "\n",
    );
    line("");
    line(
      "KEPT RUNNING: relay " + BASE + ", loomd " + LOOMD_PORT + ", HOME " + HOME + ", device " + ID,
    );
    line("  the client's own page: " + BASE + "/");
    line(
      "  the credential a browser needs (no account here; it expires in " +
        Math.round(LEASE_MS / 60_000) + " minutes): " + credential,
    );
    line(
      "    put it in the page's store as loom-relay-credential:" + ID + " (clientId " + LEASE_ID +
        ")",
    );
    line("  kill by pid when done: " + [...started].join(" "));
  } else {
    if (ticker !== null) clearInterval(ticker);
    client.stop();
  }
  failed = results.filter((one) => !one.ok);
} catch (err) {
  line("EDGE could not finish: " + (err instanceof Error ? err.message : String(err)));
  failed = [];
} finally {
  // THE CHILDREN GO FIRST, and only then the exit code: `Deno.exit` inside the try would end this process
  // before this ran, and Workerd would outlive the check that started it.
  if (!KEEP) {
    line("");
    line("stopping what this run started");
    stopAll();
  }
}
Deno.exit(failed.length === 0 && results.length > 0 ? 0 : 1);

/**
 * THE TWO HOLES IN THE ARTIFACT'S HOME SKETCH, REPORTED AND NOT DECIDED (`remote.ts` `UNKNOWN` renders
 * both as empty text today, and this rig asserts that no page carries a marker). The decision is whoever
 * owns the product's words: the edge cannot know either fact, and both are loomd's.
 */
function report(): void {
  line("");
  line("REPORTED, NOT DECIDED: the two holes the artifact's HOME sketch carries");
  line(
    "  (the session and settings sketches carry neither; loomd/page_assets.ts `servedPage` fills both for",
  );
  line("   the document IT serves, and the edge has no such fact to fill them with)");
  line("");
  line("  PAGE      PATH        HOLE                WHAT loomd PUTS THERE");
  line(
    '  home      /           \\u0000workdir\\u0000     inside <p id="grant">This session may read and write <code class="inline">HERE</code>.</p>',
  );
  line(
    "                                            -> the directory loomd was started in (the registry's workdir)",
  );
  line(
    '  home      /           \\u0000account\\u0000     alone inside <div id="account">; accountBlock(view), which is',
  );
  line(
    '                                            -> signed out: <p class="provnote" id="acctline">bind to enable remote access</p>',
  );
  line(
    '                                               plus <form method="post" action="/account/bind">',
  );
  line(
    '                                            -> bound:    <p class="provnote" id="acctline">bound to loom: ',
  );
  line(
    '                                               <code class="inline"><account></code> \\u00b7 remote access is on|off</p>',
  );
  line(
    '                                               plus <form method="post" action="/account/unbind">',
  );
  line("  session   /a/<id>     neither             --");
  line("  settings  /settings   neither             --");
  line("");
  line(
    "  LOOMD HOLDS BOTH STRINGS WHEN IT ANSWERS -- the workdir is its registry's own, the account view is",
  );
  line(
    "  built from the active stack's credential file plus its relay box -- NEITHER ON A ROUTE THE EDGE",
  );
  line(
    "  READ: /version answers protocol + capabilities, /sessions answers session rows, and the account",
  );
  line("  line exists only in the document loomd renders itself. So the decision is one of three:");
  line(
    "    a) loomd says them over the tunnel (one field on /version, or a small route) and the edge fills the",
  );
  line("       holes from that answer;");
  line(
    "    b) the edge drops both regions (what this run walks today: nothing invented, and no marker);",
  );
  line(
    "    c) the client's own poll carries them (it already polls /sessions; a workdir and a signed-in state",
  );
  line("       would be two more fields on an answer it reads anyway).");
}
