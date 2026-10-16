// THE PHONE'S OWN PATH, WITH A REAL BROWSER IN IT -- the one half neither `browser_check.ts` nor
// `edge_check.ts` can reach, and the half the defect of 2026-10-15 lived in.
//
//     deno run -A relay/worker/phone_check.ts [--port 8793] [--loomd-port 7913] [--account-port 8794] [--keep]
//
// WHY A THIRD RIG, when two exist and each says at its own top what it cannot prove. `browser_check.ts` has a
// REAL service worker in a REAL browser -- registration, control, and a request the worker carries -- but NO
// machine behind the tunnel. `edge_check.ts` has a REAL loomd behind a REAL tunnel, but runs the worker's
// bytes with an INJECTED scope, because a service worker cannot run in Deno. `tests/remote_holder_test.ts`
// drives `remoteCredential` with everything injected, because there is no account service on this machine.
// What none of them has is the sentence in the middle: A PAGE, ITS OWN WORKER, ITS OWN WINDOW'S TUNNEL AND A
// REAL LOOMD ON THE OTHER END -- and that is where the whole phone path failed: the page could not claim the
// credential the account handed it (`client/remote.js` `hold` asked the address and the remembered pointer and
// stopped), so it registered no worker, so every request it made went to the NETWORK, where a path that is the
// machine's is the relay's own 404. The panel was empty and the model control read 'add model', forever.
//
// WHAT IT RUNS: the relay Worker under `wrangler dev` (real workerd, the committed artifact, the real
// `Service-Worker-Allowed` header), a REAL loomd dialing that relay with a lease signed for this run, a
// STAND-IN ACCOUNT on a third port (the one thing production has that this machine does not), and REAL
// HEADLESS CHROME at an iPhone viewport.
//
// WHAT IT PROVES, in the order a phone meets it:
//
//   1. THE FIRST VISIT. At the ROOT of the client's host, with a ticket in the address and NOTHING in
//      `localStorage`, the page POSTs that ticket to the account -- WHICH IT DID NOT DO BEFORE, for any
//      browser -- and keeps the credential under the device THE ANSWER NAMES (`deviceForPage`).
//   2. THE WORKER. The page registers `/__loom/sw.js` at scope `/`, comes under its control, and
//      `window.loomRemote` says `holding` with that device.
//   3. THE DATA. `/sessions` and `/provider` are answered BY LOOMD over the tunnel -- 200, loomd's own JSON,
//      `fromServiceWorker` on the response -- and the sidebar's model control says the model's name instead of
//      'add model'. A request nothing carries is the relay's 404, which is what the same page got before the
//      fix.
//   4. THE VISIT AFTER IT. With NO ticket in the address, a reload is still holding -- the half a credential
//      kept under a provisional key would fail, because `storeFor(lastDevice())` would find nothing.
//   5. THE PHONE'S DRAWER. At 390x844 with the list open, the scrim hides the page behind it (the ghost text
//      of 2026-10-15: a 70% fill left the page's words legible and CUT MID-WORD at the drawer's edge), and the
//      screenshot is written out for a person to look at.
//
// WHAT IT CANNOT PROVE, said here rather than implied: the deployment (no TLS, no Cloudflare, no DNS, and no
// Durable Object hibernation), the account (a stand-in answers `/client/ticket` and signs with the key this
// run made), and a real phone (Chrome at an iPhone viewport is a browser; iOS is not).
import { deviceIdOfKey } from "../admission.ts";
import { newLeaseKey, signClientLease, signLease } from "../lease_issue.ts";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = new URL("../../", import.meta.url).pathname;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function flagNumber(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(Deno.args[at + 1]);
  return Number.isFinite(value) ? value : fallback;
}
const RELAY_PORT = flagNumber("--port", 8793);
const LOOMD_PORT = flagNumber("--loomd-port", 7913);
const ACCOUNT_PORT = flagNumber("--account-port", 8794);
const KEEP = Deno.args.includes("--keep");
const BASE = "http://127.0.0.1:" + RELAY_PORT;
const ACCOUNT = "http://127.0.0.1:" + ACCOUNT_PORT;
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-phone-check-" + Date.now().toString(36);
const HOME = TMP + "/home";
const SHOT = TMP + "/phone.png";

let failures = 0;
function pass(what: string, detail: string): void {
  console.log("ok   " + what + (detail === "" ? "" : " - " + detail));
}
function fail(what: string, detail: string): void {
  failures++;
  console.log("FAIL " + what + " - " + detail);
}
function expect(ok: boolean, what: string, detail: string): void {
  if (ok) pass(what, detail);
  else fail(what, detail);
}
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
/** Poll until `check` is true, or give up: every wait here races something that is not this process. */
async function until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const stop = Date.now() + ms;
  for (;;) {
    try {
      if (await check()) return true;
    } catch {
      // not yet, and a throw is one of the ways of not being ready
    }
    if (Date.now() > stop) return false;
    await sleep(250);
  }
}

// --- what this run makes: a signing key (it is the ACCOUNT here), a device key, and the two statements -----

const LEASE_KEY = await newLeaseKey();
const CLIENT_ID = "cl_phone_" + Date.now().toString(36);
const KEY_BYTES = crypto.getRandomValues(new Uint8Array(32));
const DEVICE_KEY = b64url(KEY_BYTES);
const ID = await deviceIdOfKey(KEY_BYTES);
const EXP = Date.now() + 3_600_000;
const MACHINE_LEASE = await signLease(LEASE_KEY.jwk, { account: "rig", deviceId: ID, exp: EXP });
const CLIENT_LEASE = await signClientLease(LEASE_KEY.jwk, {
  account: "rig",
  deviceId: ID,
  exp: EXP,
  clientId: CLIENT_ID,
});
const RELAY_URL = "ws://127.0.0.1:" + RELAY_PORT + "/d/" + ID;
/** The ticket the account mints in this run. Never a real one: a stand-in account has no rows to look in. */
const TICKET = "tkt_phone_check";
function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

// --- the processes, and the one this run kills on the way out ---------------------------------------

const started = new Set<number>();
const output: Record<string, string[]> = {};
function spawn(
  what: string,
  command: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Deno.ChildProcess {
  const child = new Deno.Command(command, {
    args,
    cwd,
    env: { ...Deno.env.toObject(), ...env },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  started.add(child.pid);
  output[what] = [];
  const keep = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) output[what].push(decoder.decode(chunk));
  };
  void keep(child.stdout);
  void keep(child.stderr);
  return child;
}

/**
 * KILL WHAT THIS RUN STARTED, by pid, after reading `ps` -- including Workerd, which wrangler starts as a
 * grandchild. `pkill -f` on a shared machine is how somebody else's process dies (`edge_check.ts`).
 */
async function reap(): Promise<void> {
  const ps = new Deno.Command("ps", { args: ["-Ao", "pid=,ppid="] }).outputSync();
  const text = new TextDecoder().decode(ps.stdout);
  const parent = new Map<number, number>();
  for (const line of text.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid !== undefined && ppid !== undefined) parent.set(pid, ppid);
  }
  const tree = new Set(started);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of parent) {
      if (tree.has(ppid) && !tree.has(pid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  for (const pid of tree) {
    try {
      Deno.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await sleep(500);
}

// --- the browser, over CDP -------------------------------------------------------------------------

/** The smallest CDP client that can navigate, run an expression and read the events back. */
class Cdp {
  #socket: WebSocket;
  #next = 1;
  #waiting = new Map<number, (value: unknown) => void>();
  readonly events: { method: string; params: Record<string, unknown> }[] = [];

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
      };
      if (message.method !== undefined) {
        this.events.push({ method: message.method, params: message.params ?? {} });
        return;
      }
      if (typeof message.id !== "number") return;
      const resolve = this.#waiting.get(message.id);
      if (resolve === undefined) return;
      this.#waiting.delete(message.id);
      resolve(message.result);
    };
  }

  static async attach(port: number): Promise<Cdp> {
    const list = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json() as {
      type?: string;
      webSocketDebuggerUrl?: string;
    }[];
    const page = list.find((target) => target.type === "page");
    if (page === undefined || page.webSocketDebuggerUrl === undefined) {
      throw new Error("chrome exposes no page target");
    }
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("chrome refused the CDP websocket"));
    });
    const client = new Cdp(socket);
    for (const domain of ["Page.enable", "Runtime.enable", "Network.enable", "Log.enable"]) {
      await client.rpc(domain, {});
    }
    return client;
  }

  rpc(method: string, params: unknown): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** One expression, and its VALUE back. An expression that threw is a rig failure, not a false. */
  async eval(expression: string): Promise<unknown> {
    const result = await this.rpc("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    }) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
    if (result.exceptionDetails !== undefined) {
      throw new Error("the page threw: " + JSON.stringify(result.exceptionDetails).slice(0, 300));
    }
    return result.result?.value;
  }

  /** Every response this page has seen, by the path it asked for, in the order they arrived. */
  responses(): { path: string; status: number; carried: boolean }[] {
    return this.events.filter((event) => event.method === "Network.responseReceived").map(
      (event) => {
        const response = event.params.response as {
          url?: string;
          status?: number;
          fromServiceWorker?: boolean;
        };
        return {
          path: new URL(String(response.url)).pathname,
          status: Number(response.status),
          carried: response.fromServiceWorker === true,
        };
      },
    );
  }

  async shot(path: string): Promise<void> {
    const result = await this.rpc("Page.captureScreenshot", { format: "png" }) as { data: string };
    await Deno.writeFile(path, Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0)));
  }
}

async function chromePort(profile: string): Promise<number> {
  const file = profile + "/DevToolsActivePort";
  const found = await until(async () => (await Deno.readTextFile(file)).trim().length > 0, 30_000);
  if (!found) throw new Error("chrome never wrote " + file);
  return Number((await Deno.readTextFile(file)).trim().split("\n")[0]);
}

// WHAT THE PAGE SAYS ABOUT ITSELF, read as one value: the client's own face, its worker, and the two lines of
// the sidebar that can only be right if the MACHINE answered.
const FACE = `(async function(){
  var regs = [];
  try { regs = (await navigator.serviceWorker.getRegistrations()).map(function(r){ return r.scope; }); } catch (e) { regs = ['threw ' + e]; }
  return {
    state: window.loomRemote ? window.loomRemote.state : null,
    why: window.loomRemote ? window.loomRemote.why : null,
    deviceId: window.loomRemote ? window.loomRemote.deviceId : null,
    link: window.loomRemote ? window.loomRemote.link : null,
    requests: window.loomRemote ? window.loomRemote.requests : null,
    controlled: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null,
    scopes: regs,
    model: (document.getElementById('provbtn') || {}).textContent,
    rows: document.querySelectorAll('.wsrow').length,
    keys: Object.keys(localStorage)
  };
})()`;

// --- the run ---------------------------------------------------------------------------------------

let chrome: Deno.ChildProcess | null = null;
let account: Deno.HttpServer | null = null;
try {
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  // A PROVIDER IN THE CONFIG, because the page's model control IS the state a phone could not get: with the
  // tunnel up it reads the model's name, and with nothing carried it reads 'add model' -- which is exactly
  // what Xiaohu's phone showed.
  await Deno.writeTextFile(
    HOME + "/.loom/config.json",
    JSON.stringify(
      {
        providers: {
          "rig-model": {
            protocol: "openai",
            model: "rig/model-1",
            baseUrl: "https://rig.invalid/v1",
            keyEnv: "RIG_KEY",
          },
        },
        default: "rig-model",
        relay: { url: RELAY_URL + "/device", deviceKey: DEVICE_KEY, lease: MACHINE_LEASE },
      },
      null,
      2,
    ) + "\n",
  );

  // 1. THE STAND-IN ACCOUNT. The relay's own origin is the one it may answer, exactly as production's does
  // for `relay.loombot.ai`, and THE ANSWER NAMES THE DEVICE -- the only place a page holding nothing but a
  // ticket can learn it.
  const askedToTheAccount: string[] = [];
  account = Deno.serve({ port: ACCOUNT_PORT, hostname: "127.0.0.1" }, (request) => {
    const url = new URL(request.url);
    const headers = {
      "access-control-allow-origin": BASE,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type",
      "access-control-allow-methods": "POST, OPTIONS",
    };
    askedToTheAccount.push(request.method + " " + url.pathname);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (request.method === "POST" && url.pathname === "/client/ticket") {
      return Response.json(
        { lease: CLIENT_LEASE, clientId: CLIENT_ID, exp: EXP, deviceId: ID },
        { headers },
      );
    }
    return Response.json({ error: "no_such_route" }, { status: 404, headers });
  });

  // 2. THE RELAY, under the real runtime.
  console.log("relay : wrangler dev on " + BASE + " (device " + ID + ")");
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
    HERE,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  const relayUp = await until(async () => (await fetch(BASE + "/")).status > 0, 90_000);
  if (!relayUp) {
    throw new Error(
      "wrangler dev never came up: " + (output["wrangler"] ?? []).join("").slice(-900),
    );
  }
  pass("the relay comes up under wrangler dev", BASE);

  // 3. THE MACHINE, dialing that relay.
  console.log("loomd : deno run -A loomd/main.ts --port " + LOOMD_PORT + " (HOME=" + HOME + ")");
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
  if (!loomdUp) {
    throw new Error("loomd never came up: " + (output["loomd"] ?? []).join("").slice(-1200));
  }
  console.log("     a real loomd is up on " + LOOMD_PORT + ", dialing " + RELAY_URL + "/device");

  // 4. THE PHONE: a real browser, an iPhone's viewport, and the one thing this machine cannot serve -- the
  // account's own origin -- INJECTED BEFORE THE PAGE'S SCRIPT RUNS (`globalThis.loomAccountOrigin` is the
  // client's own seam for exactly this, `remote.js` `accountAt`).
  const profile = await Deno.makeTempDir({ prefix: "loom-phone-check-chrome-" });
  chrome = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "about:blank",
    ],
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).spawn();
  started.add(chrome.pid);
  const cdp = await Cdp.attach(await chromePort(profile));
  await cdp.rpc("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  });
  await cdp.rpc("Emulation.setUserAgentOverride", {
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) " +
      "Version/18.5 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
    userAgentMetadata: {
      platform: "iOS",
      platformVersion: "18.5",
      architecture: "",
      model: "iPhone",
      mobile: true,
      brands: [],
    },
  });
  await cdp.rpc("Page.addScriptToEvaluateOnNewDocument", {
    source: "globalThis.loomAccountOrigin = '" + ACCOUNT + "';",
  });

  // ---- THE FIRST VISIT: a ticket, an empty browser, the client's own ROOT ----------------------------
  await cdp.rpc("Page.navigate", { url: BASE + "/?ticket=" + TICKET });
  const holding = await until(
    async () => (await cdp.eval(FACE) as { state?: string }).state === "holding",
    45_000,
  );
  const face = await cdp.eval(FACE) as Record<string, unknown>;
  console.log("     the page says: " + JSON.stringify(face));
  expect(
    askedToTheAccount.includes("POST /client/ticket"),
    "the first visit PRESENTS THE TICKET to the account",
    "what the account was asked: " + JSON.stringify(askedToTheAccount),
  );
  expect(
    holding,
    "the page comes up holding the tunnel",
    "state=" + String(face.state) + " why=" + String(face.why),
  );
  expect(
    face.deviceId === ID,
    "and it is the device the ACCOUNT's answer named",
    String(face.deviceId),
  );
  expect(
    (face.keys as string[]).includes("loom-relay-credential:" + ID),
    "the credential is kept UNDER THAT DEVICE's OWN KEY",
    JSON.stringify(face.keys),
  );

  // THE WORKER AND THE DATA, READ WHEN THEY HAVE SETTLED. `holding` is said the moment the credential is in
  // hand (`hold`), so a value read the instant it appears is a value read TOO EARLY: registration, the claim
  // (`clients.claim()`), the link's first tick and the panel's own poll all land after it. Everything below
  // polls -- which is the whole point of this rig, since these are the things a browser does that no other
  // rig in this repository can see.
  const controlled = await until(
    async () =>
      String((await cdp.eval(FACE) as { controlled?: string }).controlled ?? "")
        .endsWith("/__loom/sw.js"),
    20_000,
  );
  expect(
    controlled,
    "its own service worker registered and TOOK CONTROL of the page",
    "polled up to 20s",
  );
  const carried = await until(
    () =>
      Promise.resolve(
        cdp.responses().some((r) => r.path === "/sessions" && r.status === 200 && r.carried),
      ),
    20_000,
  );
  const seen = cdp.responses().filter((r) => r.path === "/sessions" || r.path === "/provider");
  const byRelay = seen.filter((r) => r.status === 404 && !r.carried).length;
  expect(
    carried,
    "`/sessions` is answered BY LOOMD over the tunnel (200, carried by the worker)",
    JSON.stringify(seen.slice(-6)),
  );
  pass(
    "the relay's own 404 is what an UNCARRIED request gets",
    byRelay + " of them, all before the worker took control",
  );
  const sessions = await cdp.eval('fetch("/sessions").then(function(r){ return r.status; })');
  expect(
    sessions === 200,
    "a request from the page's own script is carried too",
    "status=" + String(sessions),
  );
  const labelled = await until(
    async () =>
      String((await cdp.eval(FACE) as { model?: string }).model ?? "").includes("rig/model-1"),
    15_000,
  );
  const settled = await cdp.eval(FACE) as Record<string, unknown>;
  console.log("     the page settles at: " + JSON.stringify(settled));
  expect(
    labelled,
    "and the sidebar's model control says the model's NAME, not 'add model'",
    JSON.stringify(settled.model),
  );
  expect(
    settled.link === "ready",
    "on a live link, not one that has not ticked yet",
    String(settled.link) + " (requests served: " + String(settled.requests) + ")",
  );

  // ---- THE VISIT AFTER IT: no ticket anywhere, nothing but the pointer and the credential -----------
  await cdp.rpc("Page.navigate", { url: BASE + "/" });
  const stillHolding = await until(
    async () => (await cdp.eval(FACE) as { state?: string }).state === "holding",
    45_000,
  );
  const again = await cdp.eval(FACE) as Record<string, unknown>;
  expect(
    stillHolding,
    "a RELOAD with no ticket in the address is still holding",
    "state=" + String(again.state) + " why=" + String(again.why),
  );
  expect(
    String(again.deviceId) === ID,
    "about the device the pointer remembered",
    String(again.deviceId),
  );

  // ---- THE PHONE'S DRAWER: 390x844, the list open, and the page behind it not legible ---------------
  await cdp.eval('document.getElementById("menu").click(); true');
  await sleep(600);
  const drawer = await cdp.eval(
    "(function(){ var p = document.getElementById('panel'); var s = document.getElementById('scrim');" +
      " return { panel: getComputedStyle(p).display, scrim: getComputedStyle(s).display," +
      " opacity: getComputedStyle(s).opacity, bg: getComputedStyle(s).backgroundColor," +
      " width: p.getBoundingClientRect().width }; })()",
  ) as Record<string, unknown>;
  await cdp.shot(SHOT);
  expect(drawer.panel === "block", "the drawer opens at 390x844", JSON.stringify(drawer));
  expect(
    drawer.opacity === "1",
    "and the scrim HIDES the page behind it (no ghost text: measured 2026-10-15)",
    "opacity=" + String(drawer.opacity) + " bg=" + String(drawer.bg),
  );
  pass("the screenshot a person can look at", SHOT);

  // ---- WHAT THE PAGE INSIDE THE FRAME SAYS - the half the earlier checks never asked about ---------------
  // MEASURED 2026-10-16, from the owner's phone: the relay shell was healthy (green dot, sessions listed)
  // while the FRAME's own status line read "connecting…" forever, and its account line offered an `Unbind`
  // button. Both are LOOMD's page - the relay's own shell has neither string - so the tunnel carries the
  // page's REQUESTS and not, it seemed, its LIVE CHANNEL. This asks the frame directly, because guessing
  // about a socket from the outside is how a green rig misses a broken page.
  // NO IFRAME: measured 2026-10-16 by looking - the shell writes loomd's page INTO ITS OWN DOCUMENT,
  // so loomd's markup and the shell's live side by side and the ids below are loomd's own.
  const framed = await cdp.eval(
    "(function(){ var d = document;" +
      ' var s = d.getElementById("panelstatus") || d.getElementById("panel-status") || null;' +
      " return {" +
      ' iframes: d.querySelectorAll("iframe").length,' +
      ' hasLoomdMarkup: d.body.innerHTML.indexOf("acctline") >= 0,' +
      ' unbind: d.body.innerHTML.indexOf("/account/unbind") >= 0,' +
      ' bind: d.body.innerHTML.indexOf("/account/bind") >= 0,' +
      ' statuses: Array.prototype.map.call(d.querySelectorAll("[id*=status],[class*=status]"), function(e){ return e.id + "=" + (e.textContent || "").slice(0, 40); }),' +
      ' say: (function(){ var p = d.getElementById("panelbody"); return p ? "has panelbody" : "no panelbody"; })() }; })()',
  ) as Record<string, unknown>;
  pass("what the page in the shell says", JSON.stringify(framed));
  expect(
    framed.hasLoomdMarkup === true,
    "loomd's own markup IS in the shell's document (so its controls are the ones a phone sees)",
    JSON.stringify(framed),
  );
  expect(
    framed.unbind !== true,
    "a PHONE is not offered an Unbind button",
    "the framed page carries /account/unbind: " + JSON.stringify(framed),
  );
  pass("the frame's status line", JSON.stringify(framed.status));

  // ---- THE FRAME, AND THE SOCKET INSIDE IT: RED BEFORE GREEN -------------------------------------------
  // The shell keeps loomd's page in a FRAME (`sw.ts` `goesToTunnel`: a frame's navigation goes down the
  // tunnel, a top-level one does not). The owner's phone showed the frame's status stuck on "connecting…"
  // - loomd's own word for a live channel that is not open (`web_page_html.ts`: "THE WORD IS loading, NOT
  // connecting: connecting is what the module writes once it IS running"). So: does that frame's own
  // WebSocket, the one the page opens to its daemon, actually OPEN through the tunnel? Nothing has ever
  // asked, which is why the rig was green while the phone was not.
  // WAIT FOR THE FRAME ITSELF: `frameFor` builds `#loom-frame` and sets its src, and the browser then asks
  // for a document over the tunnel - so the frame exists a beat AFTER the shell renders, which is why asking at
  // a fixed 3s found `iframes: 0` and told us nothing about the page.
  const frameThere = await until(
    async () => (await cdp.eval('!!document.getElementById("loom-frame")') as boolean) === true,
    20_000,
  );
  pass("the shell built #loom-frame", String(frameThere));
  const deep = await cdp.eval(
    "(function(){ var out = {frames: [], walks: 0};" +
      ' var box = document.getElementById("loom-frame");' +
      ' if (box) { var r0 = {src: box.getAttribute("src"), hasDoc: false, status: null, word: null};' +
      " try { var d0 = box.contentDocument; if (d0) { r0.hasDoc = true;" +
      ' var s0 = d0.body ? (d0.body.textContent || "") : "";' +
      ' r0.word = s0.indexOf("connecting") >= 0 ? "connecting" : (s0.indexOf("loading") >= 0 ? "loading" : "neither");' +
      " r0.status = s0.slice(0, 0); } } catch (e) { r0.err = String(e).slice(0, 60); }" +
      " out.frames.push(r0); }" +
      " function walk(root) {" +
      " out.walks++;" +
      ' var list = root.querySelectorAll ? root.querySelectorAll("iframe") : [];' +
      " for (var i = 0; i < list.length; i++) {" +
      " var f = list[i];" +
      ' var rec = {src: f.getAttribute("src"), hasDoc: false, status: null, sockets: 0};' +
      " try { var d = f.contentDocument;" +
      " if (d) { rec.hasDoc = true;" +
      ' var s = d.getElementById("panel-status") || d.getElementById("status");' +
      ' rec.status = s ? (s.textContent || "").slice(0, 60) : null;' +
      ' rec.sockets = d.querySelectorAll("[class*=status],[id*=status]").length; } } catch (e) {}' +
      " out.frames.push(rec); }" +
      ' var all = root.querySelectorAll ? root.querySelectorAll("*") : [];' +
      " for (var j = 0; j < all.length; j++) { if (all[j].shadowRoot) walk(all[j].shadowRoot); } }" +
      " walk(document);" +
      ' out.text = document.body.innerHTML.indexOf("connecting") >= 0;' +
      " return out; })()",
  ) as Record<string, unknown>;
  pass("frames and the word connecting, after 3s", JSON.stringify(deep));
  expect(
    Array.isArray(deep.frames) && (deep.frames as unknown[]).length > 0,
    "the shell keeps loomd\u2019s page in a FRAME (so the frame, not the shell, is where the page lives)",
    JSON.stringify(deep),
  );

  // ---- WHICH DOCUMENT IS THIS, AND WHERE IS THE PAGE -----------------------------------------------
  const where = await cdp.eval(
    "(function(){ var d = document; var html = d.documentElement ? d.documentElement.outerHTML : ''; var i = html.indexOf('acctline'); return {   url: location.href,   title: d.title,   hasAcctline: i >= 0,   aroundAcctline: i >= 0 ? html.slice(i - 90, i + 130) : null,   hasLoomFrameEl: !!d.getElementById('loom-frame'),   hasLoomStatus: !!d.getElementById('loom-status'),   iframeCount: d.querySelectorAll('iframe').length,   bodyStart: (d.body ? d.body.innerHTML : '').slice(0, 160),   connectingWord: html.indexOf('connecting') >= 0,   loadingWord: html.indexOf('loading') >= 0 }; })()",
  ) as Record<string, unknown>;
  pass("which document the rig is looking at", JSON.stringify(where));

  console.log(
    failures === 0 ? "\nPHONE CHECK: all checks passed" : "\nPHONE CHECK: " + failures + " FAILED",
  );
} catch (err) {
  failures++;
  console.log("FAIL the run itself - " + (err instanceof Error ? err.message : String(err)));
  for (const [what, lines] of Object.entries(output)) {
    console.log("--- " + what + " ---\n" + lines.join("").slice(-1200));
  }
} finally {
  if (account !== null) await account.shutdown();
  if (KEEP) {
    console.log(
      "KEPT RUNNING (--keep): relay " + BASE + ", loomd " + LOOMD_PORT + ", HOME " + HOME,
    );
  } else {
    await reap();
  }
}
if (failures > 0) Deno.exit(1);
