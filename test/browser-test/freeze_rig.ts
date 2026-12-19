#!/usr/bin/env -S deno run -A
/**
 * A LOCK/UNLOCK REPRODUCTION WITH NO ACCOUNT, NO DEPLOY AND NO LAPTOP LID (card t20261031-225429-0414).
 *
 * THE QUESTION THIS ANSWERS: "how does anyone test a lock/unlock without closing the laptop?" By simulating the
 * three things a lock actually does, none of which needs the owner's machine:
 *
 *   1. FROZEN      `Page.setWebLifecycleState({state:"frozen"})` - the browser's own lifecycle, which stops the
 *                  renderer's timers dead. A `visibilitychange` alone does not do this.
 *   2. NO NETWORK  `Network.emulateNetworkConditions({offline:true})` set WHILE frozen, so the socket dies the
 *                  way it dies when the radio sleeps. `--offline` in the case spec turns this on.
 *   3. BACK        `offline:false`, then `setWebLifecycleState({state:"active"})` - the card's order.
 *
 * WHAT IS REAL HERE: a real `wrangler dev` relay worker (the Durable Object, the admission, the socket), a real
 * `loombot` on a real pty in its own workdir and its own HOME, a real headless Chrome on the relay client's own
 * document AND ITS OWN BUNDLE - `tools/client_build.ts` `remoteClient()` builds the page from THIS tree, so a
 * change to `client/` is on the page under test with no deploy and no substitution.
 *
 * WHAT IS NOT REAL: the ACCOUNT. Production's `/auth/dev` is an email+password login against a DB row since
 * 2026-11-05 (`apps/loom-account/src/dev.ts`), and `~/.loom.dev.vars` `DEV_LOGIN` is only a flag now - so the
 * rig that used to walk the account to get a CLIENT LEASE cannot any more. This one never asks: it is the
 * ACCOUNT for the length of the run. It mints the lease-signing key, hands the Worker only the public half, and
 * signs the browser's client lease itself, which it seeds into the page's own storage. That is the same trust
 * boundary `relay/peer/dev_check.ts` already stands in for, extended to the page.
 *
 * THE MEASUREMENT ITSELF IS NOT HERE: `test/browser-test/lib/lock_comes_back.ts` runs it - the recorder installed
 * before the page's script, the sockets, the beats, the sends, the staleness - and this file supplies the stack
 * and the deps. One measurement, two homes: the production one needs the account, this one does not.
 *
 *   deno run -A --config <repo>/deno.json test/browser-test/freeze_rig.ts \
 *     [--relay-port 8791] [--loombot-port 7913] [--keep] [--evidence <dir>] \
 *     [--cases "name:lockSecs[:restartAfterSec][:offline][:open],..."]
 *
 * The default case is the card's shape: 30 s frozen with the network gone, then back.
 *
 * ═══════════ WHERE IT STANDS (2026-11-08) — READ THIS BEFORE TRUSTING A RUN ═══════════
 * **AND THE ADDRESSES IN IT ARE THE ONES THAT STOOD ON 2026-11-08**, not today's: the mount was `/d/` until
 * 2026-11-16 and is `/server/` now (`relay/seam.ts`), so "one 101 on /d/<id>/device" is a reading from that day.
 * The rig's own panel address is built from `SEAM.SERVER_MOUNT` (`panel` below), which is what moves.
 *
 * THE STACK COMES UP AND IS MEASURED WORKING: the relay worker answers, loombot dials it (`relay: connected`,
 * `device connected`, one 101 on /d/<id>/device), the browser pairs to loombot on a real pty code, a session is
 * created with `hold` (so no model is needed), and the client lease the rig signed is read back off the page's
 * own storage ("expires in 28726.9 s"). THE PAGE'S OWN DIAL IS WHAT IS MISSING: `GET /client/ws` is answered
 * 403 and the relay logs `refused FOREIGN_ORIGIN`, so `__peer.phase` never leaves `waiting` and every socket
 * closes 1006.
 *
 * THE ORIGIN THE BROWSER SENDS IS CORRECT - `http://127.0.0.1:<relay-port>`, captured from
 * `Network.webSocketWillSendHandshakeRequest`, and `origin.ts` admits a loopback origin when the request ALSO
 * arrived at a loopback host. So the open question is ONE VALUE: what `request.url`'s host is inside the
 * Worker under this `wrangler dev --assets` setup (the dev stack reaches the same rule through a proxy and its
 * DEV_STACK.md says the upstream sees its own port there).
 *
 * ANSWERED 2026-11-08, with the instrument (`note()` of `origin` and `requestUrl` at `clientOriginAllowed`'s
 * refusal, in the sibling checkout, reverted after the run):
 *
 *     [relay] ORIGIN DEBUG refused origin=http://relay.loombot.ai url=http://relay.loombot.ai/client/ws
 *
 * SO IT IS NEITHER THE BROWSER NOR THE HEADER, AND `request.url`'s HOST IS THE WHOLE ANSWER: `wrangler.toml`
 * carries `routes = [{ pattern = "relay.loombot.ai", custom_domain = true }]`, and `wrangler dev` presents the
 * Worker ITS OWN CONFIGURED HOST rather than the one it was dialled on. The arrival is therefore never a
 * loopback host, so the loopback clause of `origin.ts` — the one written for exactly this, a panel somebody
 * runs on this machine — cannot fire, and `CLIENT_ORIGINS` holds no `http://` entry.
 *
 * THE FIX WAS THE CONFIG AND NOT THE RULE, AND IT IS IN PLACE (2026-11-08): `scratchWorkerConfig()` below
 * writes a copy of the app's `wrangler.toml` with the `routes` block taken out and starts `wrangler dev -c`
 * on that, the shape `loom-hq/tools/dev_stack.ts` already uses for the ACCOUNT ("No `routes`, no
 * `workers_dev`: this config is never deployed"). Then the Worker's own host IS the loopback address, and
 * the page's `Origin` is admitted by the clause written for it.
 *
 * MEASURED, one dial each way, the same wrangler and the same loopback `Origin` header:
 *
 *     the app's own config  ->  403, `[relay] refused FOREIGN_ORIGIN`
 *     the scratch copy      ->  403, `[relay] refused NOT_ENTITLED`      <- the ORIGIN was admitted; only
 *                                                                           the client lease was missing
 *
 * So a run that answers NOT_ENTITLED where a lease is seeded, or opens a 101, is measuring the page; a run
 * that answers FOREIGN_ORIGIN is measuring this config mistake again and nothing else.
 */
import { launchChrome, navigate } from "./lib/cdp.ts";
import { exists, onPath, precondition } from "./lib/rig.ts";
import { lockComesBack } from "./lib/lock_comes_back.ts";
import { remoteClient } from "../../tools/client_build.ts";
import { deviceIdOfKey } from "../../relay/admission.ts";
// THE PANEL'S MOUNT COMES FROM THE SEAM, not from this rig's memory of it.
import { SEAM } from "../../relay/seam.generated.ts";
import { newLeaseKey, signClientLease, signLease } from "../../relay/lease_issue.ts";
import { stopDevServer } from "../../loom/devserver.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-freeze-rig-" + Date.now().toString(36);
const RIG = TMP;
const EVIDENCE = flag("evidence") ?? RIG + "/evidence";
const RELAY_PORT = Number(flag("relay-port") ?? 8791);
const LOOMBOT_PORT = Number(flag("loombot-port") ?? 7913);
const KEEP = Deno.args.includes("--keep");
/** The account this rig stands in for: nothing listens there, and with a seeded lease nothing is asked. */
const ACCOUNT_AT = "http://127.0.0.1:1";
/** WHERE THE RELAY WORKER LIVES: it left this repository on 2026-10-17 (`relay/peer/dev_check.ts`). */
const RELAY_APP = Deno.env.get("LOOM_RELAY_APP") ??
  new URL("../../../loom-hq/apps/loom-relay", import.meta.url).pathname;
if (!exists(RELAY_APP + "/wrangler.toml")) {
  precondition("no relay app at " + RELAY_APP + " (LOOM_RELAY_APP names one)");
}
if (!onPath("wrangler")) precondition("no wrangler on PATH");

/**
 * THE WORKER RUNS FROM A SCRATCH COPY OF THE APP'S `wrangler.toml` WITH `routes` TAKEN OUT (2026-11-08).
 *
 * `wrangler dev` presents the Worker the HOST ITS CONFIG NAMES, not the one it was dialled on: with the
 * app's own file, which carries `routes = [{ pattern = "relay.loombot.ai", custom_domain = true }]`,
 * `request.url` inside the Worker is `http://relay.loombot.ai/...` even when the dial is loopback, so
 * `origin.ts`'s loopback clause cannot fire and EVERY client dial is 403 FOREIGN_ORIGIN. MEASURED, one dial
 * each way, the same wrangler, the same Worker, and the same `Origin: http://127.0.0.1:<port>` header:
 *
 *   the app's own config -> 403, `[relay] refused FOREIGN_ORIGIN`
 *   this scratch copy    -> 403, `[relay] refused NOT_ENTITLED`  -- the ORIGIN WAS ADMITTED, and only the
 *                                                                 client lease was missing
 *
 * `routes` is the only line taken out. Everything a local run needs is carried over untouched - the
 * `[[durable_objects.bindings]]`, the `v1..v4` migrations that let `wrangler dev` build its object list at
 * all, `[assets]`, `[[services]]` - and `main` and the asset directory are rewritten absolute because the
 * copy lives in this run's own directory. THE SHAPE IS `loom-hq/tools/dev_stack.ts`'s, which has run the
 * account this way since it was written ("No `routes`, no `workers_dev`: this config is never deployed").
 */
async function scratchWorkerConfig(): Promise<string> {
  const source = await Deno.readTextFile(RELAY_APP + "/wrangler.toml");
  const stripped = source
    // the `routes = [ ... ]` block and nothing else: the comments above it are the argument, not the route.
    .replace(/^routes = \[\n[\s\S]*?^\]\n/m, "")
    .replace(/^main = "index.ts"$/m, 'main = "' + RELAY_APP + '/index.ts"')
    .replace(/^directory = "\.\/assets"$/m, 'directory = "' + RIG + '/assets"');
  if (/^routes =/m.test(stripped)) {
    throw new Error(
      "the scratch config still names a route: the Worker would present that host again",
    );
  }
  const dir = RIG + "/relay-worker";
  await Deno.mkdir(dir, { recursive: true });
  const path = dir + "/wrangler.toml";
  const header = [
    "# A SCRATCH COPY, WRITTEN BY test/browser-test/freeze_rig.ts.",
    "# `routes` is removed so the Worker presents the host it was dialled on; this file is never deployed.",
    "",
  ].join("\n");
  await Deno.writeTextFile(path, header + stripped);
  return path;
}

function flag(name: string): string | undefined {
  const at = Deno.args.indexOf("--" + name);
  return at >= 0 ? Deno.args[at + 1] : undefined;
}
function say(what: string): void {
  console.log("[freeze-rig] " + what);
}

const CASES = (flag("cases") ?? "frozen:30::offline")
  .split(",")
  .map((spec) => {
    const [name, lock, restart, how] = spec.split(":");
    return {
      name,
      freezeMs: Math.round(Number(lock ?? 30) * 1000),
      open: how === "open",
      restartAtMs: restart === undefined || restart === ""
        ? null
        : Math.round(Number(restart) * 1000),
      forcedDial: how === "dial",
      offline: how === "offline",
    };
  });

// ── the stack ───────────────────────────────────────────────────────────────────────────────────────────

await Deno.mkdir(EVIDENCE, { recursive: true });

say("building the relay client's document and bundle from THIS tree");
const built = await remoteClient(RIG + "/build", { accountOrigin: ACCOUNT_AT });
const assetDir = RIG + "/assets";
await Deno.mkdir(assetDir + "/client", { recursive: true });
await Deno.writeTextFile(assetDir + "/client/index.html", built.documents.session);
// **THE TWO SHEETS ARE A PAIR** (2026-12-05): `files.style` is `{ product, panel }`.
for (const file of [built.files.script, built.files.style.product, built.files.style.panel]) {
  await Deno.writeTextFile(assetDir + "/client/" + file.asset, file.text);
}
await Deno.writeTextFile(assetDir + "/client/" + built.libs.katex.asset, built.libs.katex.text);
say("document " + built.documents.session.length + " bytes, script " + built.files.script.url);

// THE ACCOUNT'S OWN KEY, FOR THE LENGTH OF THE RUN: it makes the machine's lease and the browser's.
const KEY_BYTES = new Uint8Array(32).fill(11);
// THE PORT IS THE LOOMBOT THIS RIG DRIVES (`LOOMBOT_PORT`, 7913): an id is `H(key, port)` since 2026-11-10,
// and a URL naming an id the rig's own server does not dial as would be refused by name before any socket.
const DEVICE = await deviceIdOfKey(KEY_BYTES, LOOMBOT_PORT);
const LEASE_KEY = await newLeaseKey();
const MACHINE_LEASE = await signLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: DEVICE,
  exp: Date.now() + 3_600_000,
});
// EIGHT HOURS, ON PURPOSE: a lease that would need renewing inside a short case would measure the renewal
// guard rather than the lock, and the renewal's only home is the account this rig does not have.
const CLIENT_LEASE = await signClientLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: DEVICE,
  exp: Date.now() + 8 * 3_600_000,
});

const SCOPE = RIG + "/work";
const HOME = RIG + "/home";
await Deno.mkdir(SCOPE + "/.loom", { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });

/**
 * A MACHINE THAT CAN OPEN A SESSION AT ALL, BECAUSE `hold` IS NOT ENOUGH (MEASURED 2026-11-08).
 *
 * The rig used to create its session with `hold: true` and configure no model, on the argument that a
 * session with no turn needs none. It does: `GET /session/<id>/ws` is answered by loombot's `registry.open`
 * before the upgrade, and with no model that throws ("loombot: no session can start - no model is
 * configured", `loombot/serve.ts`) - so the CONVERSATION socket is `500` and closes 1006, on a fresh load,
 * every time, and `#status` can never leave `connecting…`. Five runs of this rig measured that 500 and
 * read it as the card's bug. It is the rig's own missing model.
 *
 * `scripted:` is the deterministic provider the hermetic tests run on (`loom/providers/scripted.ts`), it
 * reads a JSON script and calls nothing on the network, and it answers every turn - so a send gets a node
 * back and the page's warm-up gate means what it says.
 */
const SCRIPT = RIG + "/script.json";
await Deno.writeTextFile(
  SCRIPT,
  JSON.stringify([{ final: "the rig's own machine answered" }], null, 2) + "\n",
);
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify(
    { default: "rig", providers: { rig: { protocol: "scripted", model: SCRIPT } } },
    null,
    2,
  ) + "\n",
);
const RELAY_URL = "ws://127.0.0.1:" + RELAY_PORT + "/server/" + DEVICE;
await Deno.writeTextFile(
  SCOPE + "/.loom/relay.json",
  JSON.stringify({ url: RELAY_URL + "/device", deviceKey: base64url(KEY_BYTES) }, null, 2) + "\n",
  { mode: 0o600 },
);
await Deno.writeTextFile(
  SCOPE + "/.loom/lease.json",
  JSON.stringify({ origin: ACCOUNT_AT, lease: MACHINE_LEASE }, null, 2) + "\n",
  { mode: 0o600 },
);

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}

// THE LOOMBOT'S WORDS ARE THE ONLY PLACE `relay: connected` AND THE PAIRING CODE EXIST, so they are kept.
let transcript = "";
const pump = (stream: ReadableStream<Uint8Array>): void => {
  const decoder = new TextDecoder();
  void (async () => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        transcript += decoder.decode(value, { stream: true });
      }
    } catch { /* the process is gone */ }
  })();
};
async function waitFor(re: RegExp, why: string, ms: number): Promise<string> {
  const from = Date.now();
  while (Date.now() - from < ms) {
    const at = transcript.search(re);
    if (at >= 0) return transcript.slice(at, at + 220).split("\n")[0];
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("waited " + ms + " ms for " + why + "; loombot said: " + transcript.slice(-1200));
}

const workerConfig = await scratchWorkerConfig();
say("relay: wrangler dev on 127.0.0.1:" + RELAY_PORT + " (" + DEVICE + ") serving " + assetDir);
say(
  "relay: config " + workerConfig +
    " (routes removed: the Worker presents the host it is dialled on)",
);
const relay = new Deno.Command("wrangler", {
  args: [
    "dev",
    "-c",
    workerConfig,
    "--ip",
    "127.0.0.1",
    "--port",
    String(RELAY_PORT),
    "--assets",
    assetDir,
    "--persist-to",
    RIG + "/relay",
    "--var",
    "LEASE_PUBLIC_KEY:" + LEASE_KEY.publicKeyB64,
  ],
  cwd: RELAY_APP,
  env: { ...Deno.env.toObject(), NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  stdout: "piped",
  stderr: "piped",
}).spawn();
pump(relay.stdout);
pump(relay.stderr);

let loombot: Deno.ChildProcess | undefined;
let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
let chrome: Awaited<ReturnType<typeof launchChrome>> | undefined;

const spawnLoombot = (): void => {
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      Deno.execPath(),
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      REPO + "loombot/main.ts",
      "--port",
      String(LOOMBOT_PORT),
    ],
    cwd: SCOPE,
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", ACCOUNT_ORIGIN: ACCOUNT_AT },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  loombotIn = loombot.stdin.getWriter();
  pump(loombot.stdout);
  pump(loombot.stderr);
};

const stopLoombot = async (): Promise<void> => {
  const held = loombot;
  if (!held) return;
  try {
    await loombotIn?.write(new TextEncoder().encode("\u0003"));
  } catch { /* its stdin is already gone */ }
  const gone = await Promise.race([
    held.status.then(() => true),
    new Promise<boolean>((r) => setTimeout(() => r(false), 15_000)),
  ]);
  if (!gone) {
    try {
      held.kill("SIGTERM");
    } catch { /* already gone */ }
  }
  await held.status.catch(() => {});
  loombot = undefined;
  loombotIn = undefined;
};

// ── the run ────────────────────────────────────────────────────────────────────────────────────────────
let ok = false;
/** EVERY HANDSHAKE'S OWN BYTES, kept across the try so a FAILURE also says what the browser sent. */
const handshakes: Array<Record<string, unknown>> = [];
try {
  const relayUp = await untilFetch("http://127.0.0.1:" + RELAY_PORT + "/rig-ping", 90_000);
  if (!relayUp) throw new Error("wrangler dev never came up: " + transcript.slice(-800));
  say("the relay answers");

  spawnLoombot();
  await waitFor(/Listening on/, "the listening line", 120_000);
  await waitFor(/relay: connected/, "loombot's relay: connected", 120_000);
  say("loombot is up and dialled into the relay");

  chrome = await launchChrome();
  await chrome.cdp.send("Network.enable", {});
  // EVERY HANDSHAKE'S OWN BYTES, WHICH IS WHERE A 403's CAUSE IS (the relay answers every refused client dial
  // with the same sentence, so the reason is either in its log or in the header the browser actually sent).
  chrome.on("Network.webSocketWillSendHandshakeRequest", (p) => {
    const req = p.request as { url?: string; headers?: Record<string, string> } | undefined;
    const headers = req?.headers ?? {};
    handshakes.push({
      at: Date.now(),
      url: String(req?.url ?? ""),
      origin: headers["Origin"] ?? headers["origin"] ?? null,
      protocols: headers["Sec-WebSocket-Protocol"] ?? headers["sec-websocket-protocol"] ?? null,
    });
  });

  // THE BROWSER PAIRED TO THIS LOOMBOT, so `POST /apis/sessions` (the staleness mutation) is answered.
  await navigate(chrome, "http://127.0.0.1:" + LOOMBOT_PORT + "/pairing", { timeoutMs: 60_000 });
  const codeLine = await waitFor(/code \d{6}/, "the pairing code on the pty", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits in: " + codeLine);
  // THE BOX APPEARS ONLY AFTER THE PAGE'S OWN SIGN-IN FAILS, so wait for a real box before typing at it.
  const { until, fill, pressSelector } = await import("./lib/cdp.ts");
  await until(
    chrome,
    `(() => { const g = document.getElementById("go");
      if (!g) return false; const r = g.getBoundingClientRect();
      return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  say("the browser is paired to this loombot");

  const loombotCookie = async (): Promise<string> => {
    const r = await chrome!.cdp.send("Network.getCookies", {
      urls: ["http://127.0.0.1:" + LOOMBOT_PORT + "/"],
    });
    const jar = (r.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [];
    return jar.map((c) => c.name + "=" + c.value).join("; ");
  };

  // ONE SESSION, WITH NO TURN: `hold` names the row and delivers nothing, so no model and no provider.
  const created = await fetch("http://127.0.0.1:" + LOOMBOT_PORT + "/apis/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: await loombotCookie() },
    body: JSON.stringify({ text: "freeze rig", hold: true }),
  });
  const made = await created.json() as { ok?: boolean; id?: string; reason?: string };
  if (!made.id) throw new Error("no session: " + created.status + " " + JSON.stringify(made));
  const session = made.id;
  say("a session on the machine: " + session);

  // THE LEASE THE BROWSER DIALS WITH. Its OWN storage, on the relay's origin, before the client page runs:
  // `platform.relay.js` `leaseHeld` reads exactly this key, and a page that finds one never asks the account.
  await navigate(chrome, "http://127.0.0.1:" + RELAY_PORT + "/rig-seed", { timeoutMs: 30_000 });
  await chrome.cdp.send("Runtime.evaluate", {
    expression: `localStorage.setItem(${JSON.stringify("loom.client.lease:" + DEVICE)}, ${
      JSON.stringify(CLIENT_LEASE)
    }); localStorage.getItem(${JSON.stringify("loom.client.lease:" + DEVICE)}).length`,
  });
  say("the client lease is seeded into the page's own storage");

  const result = await lockComesBack({
    chrome,
    // THE DOCUMENT'S ADDRESS IS THE PANEL'S, AND THE CASE APPENDS `/session/<id>` TO IT (`lock_comes_back.ts`).
    relay: "http://127.0.0.1:" + RELAY_PORT,
    // THE PANEL'S OWN ADDRESS: `/server/<id>` on this stack (2026-11-16). A session is below it, and the
    // bare `/s/<id>` this case used to append named no machine at all - it is deleted, not deprecated.
    panel: "http://127.0.0.1:" + RELAY_PORT + SEAM.SERVER_MOUNT + DEVICE,
    session,
    evidence: EVIDENCE,
    port: LOOMBOT_PORT,
    loombotCookie,
    killMachine: async () => {
      const pid = loombot?.pid ?? -1;
      await stopLoombot();
      return "pid " + String(pid) + " ended with ^C (SIGINT through the pty)";
    },
    startMachine: async () => {
      spawnLoombot();
      return await waitFor(/relay: connected/, "a restarted loombot's relay: connected", 120_000);
    },
    repairPairing: () => Promise.resolve("the local rig has no account to re-pair"),
    cases: CASES,
  });
  ok = result.ok;
  await Deno.writeTextFile(EVIDENCE + "/handshakes.json", JSON.stringify(handshakes, null, 2));
  say("handshakes: " + handshakes.length + "; first " + JSON.stringify(handshakes[0] ?? null));
  for (const line of result.evidence) console.log(line);
  say("readings: " + EVIDENCE + "/lock-comes-back.json");
} catch (e) {
  say("THE RIG DID NOT FINISH: " + (e instanceof Error ? e.stack ?? e.message : String(e)));
  await Deno.writeTextFile(EVIDENCE + "/handshakes.json", JSON.stringify(handshakes, null, 2))
    .catch(() => {});
  say("handshakes: " + JSON.stringify(handshakes.slice(0, 2)));
  console.log(
    "── BOTH ENDS, the last 6000 bytes (relay first, loombot after) ──\n" + transcript.slice(-6000),
  );
} finally {
  // BOTH ENDS ARE LOGGED AND KEPT: a reproduction whose relay said why and nobody wrote it down is one
  // sentence and no evidence.
  await Deno.writeTextFile(EVIDENCE + "/stack.log", transcript).catch(() => {});
  try {
    if (chrome) {
      await chrome.stop();
      await chrome.removeProfile();
    }
  } catch { /* already gone */ }
  await stopLoombot().catch(() => {});
  try {
    await stopDevServer({ pid: relay.pid, port: RELAY_PORT, marker: RIG });
  } catch { /* already gone */ }
  if (!KEEP) await Deno.remove(TMP, { recursive: true }).catch(() => {});
  say("done: " + (ok ? "green" : "RED") + (KEEP ? " (kept " + TMP + ")" : ""));
}

async function untilFetch(url: string, ms: number): Promise<boolean> {
  const from = Date.now();
  while (Date.now() - from < ms) {
    try {
      const r = await fetch(url);
      await r.body?.cancel();
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  return false;
}
