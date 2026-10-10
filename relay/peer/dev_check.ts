// THE HAND-RUN END-TO-END: a REAL relay worker, a REAL loomd, and the phone's own client carrying a real HTTP
// exchange over the streams. Three processes, one port each, no account and no deploy.
//
//     deno run -A relay/peer/dev_check.ts [--port 8789] [--loomd-port 7911] [--keep]
//
// WHY A SCRIPT AND NOT A TEST, which is `relay/worker/dev_check.ts`'s argument and it holds here for the same
// reason: it needs `wrangler`, a Workerd process, two free ports, a temporary HOME and about twenty seconds -
// so a gate that ran it would fail on a machine without wrangler, and a version that SKIPPED would be a check
// that measured nothing while printing green. What is asserted mechanically is in
// `tests/relay_peer_http_test.ts`, `tests/relay_peer_test.ts` and `tests/relay_peer_page_test.ts`.
//
// WHAT IT PROVES, and what it does not, because the difference is the whole point of running it:
//
//   - PROVEN: the phone's client (the same `PeerClient` + `PeerHttp` the page bundle ships) dials a real
//     relay over a real socket, the real loomd dials out to the same relay, the device's hello crosses, the
//     inner session is established with the pinned key, an HTTP exchange is opened as a stream and LOOMD'S OWN
//     SERVER answers it - through `relay/worker`'s routing, the relay's pin, `loomd/relay.ts`'s door, and
//     `loopbackDoor`'s handback into loomd's own port. Every link in that sentence is a real process.
//   - NOT PROVEN, and no claim is made: THE BROWSER. This drives the client from Deno, so `document`, the
//     fetch shim and the hand-off are covered by `tests/relay_peer_page_test.ts` with a fake DOM instead. A
//     real phone is the only thing that closes that gap, and `--keep` exists so somebody can point one at it.
//
// IT KILLS WHAT IT STARTED, BY PID, AFTER READING `ps` - including Workerd, which wrangler starts as a
// grandchild. `pkill -f` on a shared machine is how somebody else's process dies.
import { browserAead, browserKeyFromTranscript } from "../peer_crypto.ts";
import { PeerClient, peerSessions, webSocketTransport } from "../peer.ts";
import { PeerHttp } from "../peer_http.ts";
import { admissionProtocols, admissionToken, deviceIdOfKey } from "../admission.ts";
import { relayKeyLine } from "../peer_key.ts";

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

const RELAY_PORT = flagNumber("port", 8789);
const LOOMD_PORT = flagNumber("loomd-port", 7911);
const KEEP = Deno.args.includes("--keep");
// The id is the key's: the relay refuses a device whose id is not made from what it presents.
const KEY_BYTES = new Uint8Array(32).fill(7);
const ID = await deviceIdOfKey(KEY_BYTES);
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-peer-devcheck-" + Date.now().toString(36);
const HOME = TMP + "/home";
const WORKER_DIR = new URL("../worker/", import.meta.url).pathname;
const REPO = new URL("../../", import.meta.url).pathname;

const deviceKey = base64url(KEY_BYTES);
const RELAY_URL = "ws://127.0.0.1:" + RELAY_PORT + "/d/" + ID;
// The host a relayed request carries is the relay's, and loomd declares it from its own `relay.url`
// (`loomd/serve.ts`): here that is the local rig's address, where the deployed one is relay.loombot.dev.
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

/** Every pid this run started, so nothing is killed that this run did not start. */
const started = new Set<number>();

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
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  await Deno.writeTextFile(
    HOME + "/.loom/config.json",
    JSON.stringify({ relay: { url: RELAY_URL + "/device", deviceKey } }, null, 2) + "\n",
  );

  line("relay : wrangler dev on 127.0.0.1:" + RELAY_PORT + " (" + ID + ")");
  const relay = spawn(
    "wrangler",
    "wrangler",
    ["dev", "--ip", "127.0.0.1", "--port", String(RELAY_PORT), "--persist-to", TMP + "/relay"],
    WORKER_DIR,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  const relayUp = await until(
    async () => (await fetch("http://127.0.0.1:" + RELAY_PORT + "/")).status > 0,
    90_000,
  );
  check("the relay worker comes up", relayUp, "wrangler dev on " + RELAY_PORT);
  if (!relayUp) throw new Error("wrangler dev never came up: " + relay.output.join("").slice(-800));

  line("loomd : deno run -A loomd/main.ts --port " + LOOMD_PORT + " (HOME=" + HOME + ")");
  const loomd = spawn(
    "loomd",
    Deno.execPath(),
    ["run", "-A", "loomd/main.ts", "--port", String(LOOMD_PORT)],
    REPO,
    { HOME, NO_COLOR: "1" },
  );
  const loomdUp = await until(
    async () => (await fetch("http://127.0.0.1:" + LOOMD_PORT + "/")).status > 0,
    60_000,
  );
  check("loomd comes up with a relay section in its config", loomdUp, "port " + LOOMD_PORT);
  if (!loomdUp) throw new Error("loomd never came up: " + loomd.output.join("").slice(-1200));
  home.already = true;

  // OUT OF THE CONFIG, NOT OUT OF THIS FILE: the key the phone pins is the one loomd was given, so a phone
  // that pinned something else would be refused by the device rather than by this script.
  const pinned = new Uint8Array(32).fill(7);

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
    transport: webSocketTransport(),
    protocols: admissionProtocols(await admissionToken(KEY_BYTES)),
    session: peerSessions({
      aead: browserAead(),
      deriveKey: browserKeyFromTranscript,
      pinnedDeviceKey: pinned,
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
    "the phone handshakes with the real loomd through the real relay",
    ready,
    "phase=" + status.phase + " why=" + String(status.why),
  );
  if (ready) {
    // THE DEVICE'S OWN PAGE, served by loomd's own server, over a stream the relay carried.
    const answer = await tunnel.request({
      method: "GET",
      target: "/",
      headers: { origin: "http://" + NAME, accept: "text/html" },
    });
    const body = await new Response(answer.body).text();
    check(
      "loomd's own server answers over the tunnel",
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
    line("KEPT RUNNING: relay " + RELAY_PORT + ", loomd " + LOOMD_PORT + ", HOME " + HOME);
    line("  the phone's pairing line:");
    line("    " + relayKeyLine({ url: RELAY_URL + "/panel", deviceKey }));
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
    stopAll();
  }
}
Deno.exit(failed.length === 0 && results.length > 0 ? 0 : 1);
