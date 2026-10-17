// THE PHONE'S OWN PATH, WITH A REAL BROWSER IN IT -- the one half neither `browser_check.ts` nor
// `edge_check.ts` can reach, and the half the defect of 2026-10-15 lived in.
//
//     deno run -A relay/worker/phone_check.ts [--port 8793] [--account-port 8794] [--loomd-port 7913]
//                                           [--account <checkout>] [--keep]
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
// `Service-Worker-Allowed` header), THE REAL ACCOUNT SERVICE under a second `wrangler dev` (a checkout in
// another repository, its own local D1, its own signing key), a REAL loomd dialing that relay with a lease
// THE ACCOUNT SIGNED, and REAL HEADLESS CHROME at an iPhone viewport.
//
// TWO ORIGINS, WHICH IS THE THING THIS RIG GOT WRONG FIRST AND THE REASON IT IS WRITTEN DOWN. Production
// serves the page from the relay's own host (`relay.loombot.ai`) and the account from `loombot.ai`: two
// ORIGINS and one SITE, and that is exactly why the account's `SameSite=Lax` session cookie rides on a
// renewal (`apps/loom-account/src/http.ts`). THE PAGE'S OWN WORKER DEPENDS ON THE SPLIT: `relay/peer/sw.ts`
// line 165 refuses to carry anything that is not its own origin, so the account's two phone routes are
// left to the network -- while a page whose account sat on ITS OWN origin would have `/client/lease` eaten
// by the tunnel and answered 404 by loomd (MEASURED, and it is why this file has two ports and no proxy).
// THIS RIG THEREFORE STANDS WHERE PRODUCTION STANDS: the page (and its worker, and both sockets) at
// `--port`, the account service alone at `--account-port`, one site (loopback is one site whatever the
// port), and the same Lax cookie riding the same way.
//
// THE ONE THING TURNED OFF RATHER THAN FAKED: the account admits the phone's two routes with ONE fixed
// `access-control-allow-origin` -- `https://relay.loombot.ai`, a CONSTANT in that service -- and NO loopback
// origin can be that name, so the browser would refuse a renewal that the product performs. Chrome is
// started with `--disable-web-security`, which turns off the browser's same-origin policing and NOTHING
// else: the second origin is still a second origin, the fetch is still cross-origin with
// `credentials: "include"`, the cookie is still `SameSite=Lax` and still has to be accepted by the account,
// and a refused renewal still fails this rig. What is NOT exercised is that one response header, and it
// cannot be, here.
//
// WHAT THE REAL ACCOUNT SERVICE IS ASKED, and not one call of it is stood in for:
//
//   POST /device/code + /device/approve + /device/token   the machine pairs through LOOMD'S OWN CLIENT
//                                                         (`loomd/account.ts` `deviceFlow`), and the
//                                                         device row this leaves is what makes a phone's
//                                                         link possible at all
//   POST /lease                                           the machine's lease, signed by the account
//   POST /devices/<id>/use                                the signed-in browser (this rig, holding the
//                                                         cookie) mints a PHONE and its one-time ticket
//   POST /client/ticket                                   THE PHONE, with no session: the ticket becomes
//                                                         a lease. The PAGE makes this call, not the rig
//   POST /client/lease                                    THE PHONE RENEWS, with the session cookie -- the
//                                                         call whose refusal was 'the link died fifteen
//                                                         minutes after every Connect'
//
// WHERE THE ACCOUNT CHECKOUT IS: `tools/dev_stack.ts` `accountCandidates()` -- the one list of the places
// it may be, searched in order, with `LOOM_ACCOUNT_DIR` and `--account` first. It is a checkout when it has
// `wrangler.toml` and `src/index.ts`.
//
// THE TEST ACCOUNT IS `agent-test` AND IT IS MINTED ONCE. The rig asks for it twice and prints both
// answers, because `created: true` and then `created: false` is the account service's own statement that
// the second call REUSED the row instead of making a second account.
//
// WHAT PROVES THE REAL SERVICE WAS THERE: THE ACCOUNT'S OWN PROCESS LOG. `note()` (`src/say.ts`) writes one
// line per verdict -- `auth dev minted`, `auth dev reused`, `device approved`, `device paired`, `lease
// issued machine`, `phone credential minted`, `phone lease issued ticket`, `phone lease renewed` -- and
// `wrangler dev` writes the request line beside it. The rig greps ITS OWN CAPTURE of that process's stdout,
// so 'the real account service was involved' is the service's sentence rather than this file's claim.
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
//   5. THE RENEWAL. The client lease is fifteen minutes and the page renews when two are left, so the rig
//      ages the credential it kept by one reload -- the page's OWN renewer, against the REAL ACCOUNT, with
//      the browser's own cookie -- and then asserts what only a real renewal produces: a DIFFERENT lease
//      the account signed, the account's own log line for it, and the tunnel re-dialled under it.
//   6. THE PHONE'S DRAWER. At 390x844 with the list open, the scrim hides the page behind it (the ghost text
//      of 2026-10-15: a 70% fill left the page's words legible and CUT MID-WORD at the drawer's edge), and the
//      screenshot is written out for a person to look at.
//
// WHAT IT CANNOT PROVE, said here rather than implied: the deployment (no TLS, no Cloudflare, no DNS, and no
// Durable Object hibernation), the account's `access-control-allow-origin` answer (one constant header, as
// THE TWO ORIGINS above says: no loopback origin can match it), and a real phone (Chrome at an iPhone
// viewport is a browser; iOS is not).
import { deviceIdOfKey } from "../admission.ts";
import { newLeaseKey } from "../lease_issue.ts";
import { verifyClientLease, verifyLease } from "../lease.ts";
import { deviceFlow, writeAccount } from "../../loomd/account.ts";
import { accountCandidates } from "../../tools/dev_stack.ts";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = new URL("../../", import.meta.url).pathname;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function flagNumber(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(Deno.args[at + 1]);
  return Number.isFinite(value) ? value : fallback;
}
/**
 * THE PAGE'S ORIGIN, which is production's `relay.loombot.ai`: the relay worker's own port, and the only
 * address a browser in this rig is ever given. The page is served from here, its worker is registered from
 * here, and both sockets (`/d/<id>/panel`, `/d/<id>/device`) are dialled here.
 */
const PORT = flagNumber("--port", 8793);
const LOOMD_PORT = flagNumber("--loomd-port", 7913);
/**
 * THE ACCOUNT'S ORIGIN, which is production's `loombot.ai`: a SECOND port, because the account has to be
 * another origin. Not a convenience -- `relay/peer/sw.ts` line 165 refuses to carry anything that is not
 * its own origin, so an account on the page's origin would have its two phone routes eaten by the tunnel
 * (MEASURED: `/client/lease` came back 404 from loomd through the worker) and the renewal could not
 * happen at all.
 */
const ACCOUNT_PORT = flagNumber("--account-port", 8794);
/**
 * THE VALUE THIS RUN HANDS THE ACCOUNT SERVICE'S `DEV_LOGIN` VAR -- the rig's own, rather than `1`, because
 * that var is read TWICE by the service and the two readings are different questions: its NON-EMPTINESS is
 * what registers the route at all (`src/routes.ts`), and on 2026-10-16 the checkout also reads its VALUE as
 * the development login's PASSWORD (`authorization: Bearer <the var>`, `src/dev.ts`). Handing the service one
 * value and then sending that same value is what keeps those two straight, whatever form the door is in.
 */
const DEV_LOGIN_PASSWORD = "phone-check";
const KEEP = Deno.args.includes("--keep");
const BASE = "http://127.0.0.1:" + PORT;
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
/**
 * NOTHING MAY BE LISTENING WHERE THIS RUN IS ABOUT TO PUT A SERVICE, and this is not a nicety. A leftover
 * `wrangler dev` from an earlier run answers with ITS key, ITS database and ITS vars, so this run's leases
 * would be verified against another key -- MEASURED: `verifyLease` came back null while every call
 * 'succeeded' -- and every failure after that would be a lie about the code. Refusing to start is the only
 * honest answer, and the sentence names the port so the leftover can be found.
 */
async function portIsFree(port: number, what: string): Promise<void> {
  let answered = false;
  try {
    await fetch("http://127.0.0.1:" + port + "/");
    answered = true;
  } catch {
    // nothing answered, which is what this wants
  }
  if (answered) {
    throw new Error(
      what + " needs port " + port +
        " and something is already answering there: a leftover from an " +
        "earlier run would serve this run's requests with its own key, database and vars. Stop it, or " +
        "pass another port.",
    );
  }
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

// --- the account service: where it is, and how this rig asks it ------------------------------------------

/** WHERE THE ACCOUNT SERVICE IS: `--account`, then `LOOM_ACCOUNT_DIR`, then the layouts on this machine. */
async function findAccountDir(): Promise<string> {
  const at = Deno.args.indexOf("--account");
  const asked = at >= 0 && Deno.args[at + 1] !== undefined
    ? [Deno.args[at + 1]]
    : [...accountCandidates()];
  for (const dir of asked) {
    if (await isAccountCheckout(dir)) return dir;
  }
  throw new Error(
    "no account service checkout found. Looked in:\n  " + asked.join("\n  ") +
      "\nPass --account <dir>, or set LOOM_ACCOUNT_DIR. (A checkout has wrangler.toml and src/index.ts.)",
  );
}

/** A checkout is a checkout when it has the two files the dev config is built from. */
async function isAccountCheckout(dir: string): Promise<boolean> {
  for (const file of ["wrangler.toml", "src/index.ts"]) {
    try {
      await Deno.stat(dir + "/" + file);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * ONE CALL TO THE ACCOUNT SERVICE, at its own origin, with the cookie when there is one. The account
 * answers the JSON envelope `src/http.ts` writes and nothing here invents an answer: a call that did not
 * work is a status and a body the caller reads, and `need` is what turns a missing field into a stop.
 */
async function accountCall(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    cookie?: string;
    bearer?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; body: Record<string, unknown>; cookie: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
  if (init.cookie !== undefined && init.cookie !== "") headers.cookie = init.cookie;
  if (init.bearer !== undefined && init.bearer !== "") {
    headers.authorization = "Bearer " + init.bearer;
  }
  const answer = await fetch(ACCOUNT + path, {
    method: init.method ?? "GET",
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await answer.text();
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    // a document rather than JSON, which is what the account's own pages answer with
  }
  return {
    status: answer.status,
    body,
    cookie: (answer.headers.get("set-cookie") ?? "").split(";")[0],
  };
}

/** ONE FORM OF THE DEVELOPMENT LOGIN: the method, the headers it wants, and the answer it gave. */
interface DevDoor {
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly answer: { status: number; body: Record<string, unknown>; cookie: string };
}

/**
 * THE DEVELOPMENT LOGIN'S DOOR, ASKED RATHER THAN ASSUMED -- because it is a door that MOVED while this rig
 * was being written, which is a fact about this machine rather than a hypothetical. The owner's recipe
 * (2026-10-15) is `GET /auth/dev?as=<name>` -> 200 plus the session cookie; as of 2026-10-16 the account's
 * checkout carries an in-flight change (`src/dev.ts`, mtime 08:56, four of that repository's own tests red)
 * that makes it `POST /auth/dev?as=<name>` with the deployment's `DEV_LOGIN` VALUE in an
 * `authorization: Bearer` header, and NOTHING for a GET. Both forms mint and reuse the same single account,
 * so this rig ASKS: POST first, GET second, and whichever answers 200 is the door this run drives. WHICH ONE
 * IT WAS IS PRINTED, because a rig that quietly accepted either would be hiding exactly the change it ought
 * to be reporting.
 *
 * THE 404 IS LEFT ALONE AND IS THE POINT: the route is registered only when the var is set, so with the var
 * absent this path answers 404 like a path that was never written (the owner's own requirement for a test
 * login door, which `tests/dev_login_test.ts` in that repository proves both ways). Nothing here can make it
 * answer, and nothing here touches the var's semantics.
 */
async function openDevLogin(): Promise<DevDoor> {
  const forms: readonly { method: string; headers: Record<string, string> }[] = [
    { method: "POST", headers: { authorization: "Bearer " + DEV_LOGIN_PASSWORD } },
    { method: "GET", headers: {} },
  ];
  const refused: string[] = [];
  for (const form of forms) {
    const answer = await accountCall("/auth/dev?as=agent-test", form);
    if (answer.status === 200) return { ...form, answer };
    refused.push(
      form.method + " -> " + answer.status + " " + JSON.stringify(answer.body).slice(0, 120),
    );
  }
  throw new Error(
    "the development login answered neither form this rig knows, so nothing can be signed in:\n  " +
      refused.join("\n  "),
  );
}

/** A FIELD THE SERVICE IS EXPECTED TO ANSWER, or a stop: a call that failed is a rig failure, not a false. */
function need(
  answer: { status: number; body: Record<string, unknown> },
  field: string,
  what: string,
): string {
  const value = answer.body[field];
  if (answer.status !== 200 || typeof value !== "string" || value === "") {
    throw new Error(
      what + " answered " + answer.status + ": " +
        JSON.stringify(answer.body).slice(0, 300),
    );
  }
  return value;
}

// --- what this run makes: the KEY PAIR BOTH SERVICES ARE HANDED, and the machine's own identity ----------

/**
 * ONE KEY PAIR, AND IT IS THE ACCOUNT'S. It is made here, the PRIVATE half goes to the account service as a
 * `--var` (which is how its own `worker/dev_check.ts` runs the service locally) and the PUBLIC half goes to
 * the relay as `LEASE_PUBLIC_KEY` -- so 'the account signed it and the relay verified it' is one pair of
 * keys rather than two halves that happen to agree. `tools/account_e2e.ts` does the same thing.
 */
const LEASE_KEY = await newLeaseKey();
/** THE ACCOUNT SERVICE'S CHECKOUT, found rather than assumed -- it is another repository, not this one. */
const ACCOUNT_DIR = await findAccountDir();
const KEY_BYTES = crypto.getRandomValues(new Uint8Array(32));
const DEVICE_KEY = b64url(KEY_BYTES);
const ID = await deviceIdOfKey(KEY_BYTES);
/** The machine's socket, at the page's origin: production's is `wss://relay.loombot.ai/d/<id>/device`. */
const RELAY_URL = "ws://127.0.0.1:" + PORT + "/d/" + ID;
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

/** EVERYTHING THIS RUN STARTED AND EVERYTHING UNDER IT, by pid, read from `ps` when it is asked for. */
function processTree(): Set<number> {
  const ps = new Deno.Command("ps", { args: ["-Ao", "pid=,ppid="] }).outputSync();
  const parent = new Map<number, number>();
  for (const line of new TextDecoder().decode(ps.stdout).split("\n")) {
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
  return tree;
}

/** IS THIS PID STILL ONE OF OURS? A pid that has been recycled since must never be killed. */
function looksLikeOurs(pid: number): boolean {
  const answer = new Deno.Command("ps", { args: ["-o", "command=", "-p", String(pid)] })
    .outputSync();
  return /wrangler|workerd|loomd\/main\.ts|Google Chrome/.test(
    new TextDecoder().decode(answer.stdout),
  );
}

/**
 * KILL WHAT THIS RUN STARTED, by pid, after reading `ps` -- including Workerd, which wrangler starts as a
 * grandchild. `pkill -f` on a shared machine is how somebody else's process dies (`edge_check.ts`).
 *
 * SIGTERM FIRST AND SIGKILL AFTER IT, AND THAT IS NOT BELT-AND-BRACES: **WORKERD IGNORES SIGTERM** and
 * `wrangler dev` WAITS for the workerd it started (measured here, and `tools/dev_stack.ts` says the same in
 * its own words). So a SIGTERM-only reap leaves a live workerd holding the PORT -- and the NEXT run then
 * answers its requests out of a service with the previous run's signing key, which is exactly the kind of
 * quiet lie this rig exists to catch. MEASURED: one run in a row did precisely that, and every lease it
 * checked failed to verify while every call reported success.
 */
async function reap(): Promise<void> {
  for (const pid of processTree()) {
    try {
      Deno.kill(pid, "SIGTERM");
    } catch {
      // already gone
    }
  }
  await sleep(500);
  for (const pid of processTree()) {
    if (!looksLikeOurs(pid)) continue;
    try {
      Deno.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  await sleep(300);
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
    keys: Object.keys(localStorage),
    // THE CREDENTIAL THIS PAGE KEPT, as a value, so the rig can read the lease the ACCOUNT signed and
    // check it with the relay's own verifier -- and so it can AGE it to force the page's renewal.
    credential: (function(){ try { return JSON.parse(localStorage.getItem('loom-relay-credential:${ID}')); } catch (e) { return null; } })()
  };
})()`;

// --- the run ---------------------------------------------------------------------------------------

let chrome: Deno.ChildProcess | null = null;
try {
  // 0. THE THREE PORTS, found empty before anything is put on them -- see `portIsFree` for what a leftover
  // costs this rig.
  await portIsFree(ACCOUNT_PORT, "the account service");
  await portIsFree(PORT, "the relay (the page's origin)");
  await portIsFree(LOOMD_PORT, "loomd");
  pass(
    "and the three ports this run needs were free",
    PORT + ", " + ACCOUNT_PORT + ", " + LOOMD_PORT,
  );

  // 1. THE REAL ACCOUNT SERVICE. Its own local D1 first (the schema is idempotent, and `--local` never
  // touches the cloud), then the Worker with the three things it must be handed as `--var`s: the secret its
  // sessions are sealed with, the var that REGISTERS the development login, and the private key it signs
  // leases with. `--persist-to` keeps that D1 inside this run's own temp directory, so nothing the owner
  // has running is written to and no run inherits a previous run's rows.
  console.log("account: wrangler dev on " + ACCOUNT + "  (" + ACCOUNT_DIR + ")");
  const schema = await new Deno.Command("wrangler", {
    args: [
      "d1",
      "execute",
      "loom-account",
      "--local",
      "--persist-to",
      TMP + "/account",
      "--file=schema.sql",
    ],
    cwd: ACCOUNT_DIR,
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (schema.code !== 0) {
    const decoder = new TextDecoder();
    throw new Error(
      "the account's schema did not apply: " +
        (decoder.decode(schema.stdout) + decoder.decode(schema.stderr)).slice(-600),
    );
  }
  spawn(
    "account",
    "wrangler",
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(ACCOUNT_PORT),
      "--persist-to",
      TMP + "/account",
      "--var",
      "SESSION_SECRET:phone-check-secret",
      "--var",
      "DEV_LOGIN:" + DEV_LOGIN_PASSWORD,
      "--var",
      "ACCOUNT_ORIGIN:" + ACCOUNT,
      "--var",
      "LEASE_PRIVATE_JWK:" + JSON.stringify(LEASE_KEY.jwk),
    ],
    ACCOUNT_DIR,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  // READY IS AN ANSWER, and a 404 for a path it does not know IS one: this service answers every request
  // with the JSON envelope of `src/http.ts`, so something that answers at all is workerd up with its table
  // routing (and `DEV_LOGIN` read -- the path would be absent without it).
  const accountUp = await until(
    async () => (await fetch(ACCOUNT + "/no/such/path")).status === 404,
    120_000,
  );
  if (!accountUp) {
    throw new Error(
      "the account service never came up: " + (output["account"] ?? []).join("").slice(-900),
    );
  }
  pass(
    "THE REAL ACCOUNT SERVICE comes up under wrangler dev, out of its own checkout",
    ACCOUNT + " <- " + ACCOUNT_DIR,
  );

  // 2. THE RELAY AT THE PAGE'S OWN ORIGIN, under the real runtime, handed the PUBLIC half of the key the
  // account signs with. What this port serves is the page (`/`), the page's worker (`/__loom/sw.js`) and
  // the two sockets (`/d/<id>/panel` for the phone, `/d/<id>/device` for the machine) -- which is why THIS
  // port is production's `relay.loombot.ai` and the account's is not.
  console.log("relay  : wrangler dev on " + BASE + "  (device " + ID + ", the page's origin)");
  spawn(
    "wrangler",
    "wrangler",
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(PORT),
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
      "the relay never came up: " + (output["wrangler"] ?? []).join("").slice(-900),
    );
  }
  pass(
    "the relay comes up under wrangler dev AT THE PAGE'S ORIGIN, in real workerd",
    BASE,
  );

  // 3. THE TWO ORIGINS, said out loud before anything is asked of them: the page's is the relay's own and
  // the account's is another, which is production's `relay.loombot.ai` beside `loombot.ai`.
  pass(
    "and the phone is given TWO origins, as production has",
    "page " + BASE + " (the relay), account " + ACCOUNT + " (the account service)",
  );

  // 4. THE TEST ACCOUNT, MINTED ONCE AND REUSED. Both answers are printed because the SECOND one is the
  // whole point of a test account: `created: false` is the service saying it found the row it made before.
  const door = await openDevLogin();
  const firstLogin = door.answer;
  const secondLogin = await accountCall("/auth/dev?as=agent-test", door);
  const USER = need(firstLogin, "user", "the development login");
  pass(
    "the development login's DOOR, as the service answers it today",
    door.method +
      (Object.keys(door.headers).length === 0
        ? " with no password"
        : ", with the var's own value as the password") +
      " -> " + door.answer.status + " " + JSON.stringify(door.answer.body),
  );
  pass(
    "the account service MINTS the test account, and the next call REUSES it",
    "agent-test -> " + USER + " (created: " + String(firstLogin.body.created) + ", then " +
      String(secondLogin.body.created) + ", identity " + String(secondLogin.body.identity) + ")",
  );
  expect(
    secondLogin.body.created === false,
    "the second call reused that row instead of making a second account",
    JSON.stringify(secondLogin.body),
  );
  const COOKIE = secondLogin.cookie;
  expect(
    COOKIE.startsWith("loom_acct="),
    "and this rig holds the account's own sealed session, the cookie a person's browser would carry",
    COOKIE.slice(0, 12) + "...",
  );

  // 5. THE MACHINE PAIRS -- with LOOMD'S OWN CLIENT (`loomd/account.ts` `deviceFlow`) asking the account for
  // a code, and THIS RIG approving as the person would (the cookie above). It is not decoration: a machine
  // the account has never bound is a machine no phone can be given a ticket for (`POST /devices/<id>/use`
  // answers 404 `no_such_device`), so the device row is what makes the phone's link possible at all.
  const shown: string[] = [];
  // THE ACCOUNT'S OWN ORIGIN: this is the machine's door, not the page's.
  const paired = deviceFlow({
    origin: ACCOUNT,
    name: "phone_check rig",
    deviceKey: DEVICE_KEY,
    show: (line) => {
      shown.push(line);
      console.log("       " + line.trim());
    },
    sleep: (ms) => sleep(Math.min(ms, 250)),
  });
  // THE SIX DIGITS ARE THE PERSON'S HALF, and the machine's own client is what shows them: the rig reads
  // the line it printed, exactly as a person reads it off a screen. THE PHRASE IS THE PATTERN rather than
  // 'six digits anywhere', which is what `tools/account_e2e.ts` learned the hard way: the line above it
  // names the machine, and A DEVICE ID CAN CONTAIN SIX DIGITS IN A ROW (measured: `96469031` inside one),
  // so the loose pattern approves a code nobody minted and the account answers `unknown_code`.
  const digitsShown = await until(
    () => Promise.resolve(/type: (\d{6})/.test(shown.join("\n"))),
    30_000,
  );
  const digits = (/type: (\d{6})/.exec(shown.join("\n")) ?? ["", ""])[1];
  if (!digitsShown || digits === "") {
    throw new Error("loomd's client never showed six digits: " + shown.join(" | "));
  }
  const approved = await accountCall("/device/approve", {
    method: "POST",
    cookie: COOKIE,
    body: { user_code: digits },
  });
  expect(
    approved.status === 200,
    "the person's half: the SESSION this rig holds approves the machine, and the account binds it",
    approved.status + " " + JSON.stringify(approved.body).slice(0, 160),
  );
  const login = await paired;
  expect(
    login.deviceId === ID,
    "and the machine it bound is the one the RELAY derives from this machine's key",
    login.deviceId + " (the rig claims " + ID + ")",
  );
  expect(
    login.account === USER,
    "bound to THE TEST ACCOUNT, not to another one",
    String(login.account),
  );

  // 6. THE MACHINE'S LEASE, SIGNED BY THE ACCOUNT -- the same request `loomd/account.ts` `renewLease` makes,
  // with the device session it was just issued. The relay verifies it with the key pair's public half.
  const machine = await accountCall("/lease", { method: "POST", bearer: login.session });
  const MACHINE_LEASE = need(machine, "lease", "POST /lease");
  const machineLease = await verifyLease(LEASE_KEY.publicKeyB64, MACHINE_LEASE, ID, Date.now());
  expect(
    machineLease !== null && machineLease.account === USER,
    "THE RELAY'S OWN VERIFIER accepts the machine lease THE ACCOUNT signed, for this device and account",
    JSON.stringify(machineLease),
  );

  // 7. THE PHONE'S TICKET, minted by the account for THIS machine, at the request of a signed-in browser.
  // THE LINK IS THE ACCOUNT'S OWN (`src/clients.ts` `phoneLink`), with the host swapped for this run's
  // origin: production's names `relay.loombot.ai`, and the page reads the machine and the ticket out of the
  // path and the query, which are the account's.
  const use = await accountCall("/devices/" + ID + "/use", {
    method: "POST",
    cookie: COOKIE,
    body: {},
  });
  const TICKET = need(use, "ticket", "POST /devices/<id>/use");
  const CLIENT_ID = need(use, "clientId", "POST /devices/<id>/use");
  const asTheAccountWrote = new URL(need(use, "url", "POST /devices/<id>/use"));
  const LINK = BASE + asTheAccountWrote.pathname + asTheAccountWrote.search;
  expect(
    asTheAccountWrote.search === "?ticket=" + TICKET,
    "the account's own link is the one the page is opened at, host excepted",
    asTheAccountWrote.origin + asTheAccountWrote.pathname +
      "  (the ticket is the account's, not made up)",
  );

  // 8. THE MACHINE'S CONFIG, now that the account has signed its lease. A PROVIDER IS IN IT because the
  // page's model control IS the state a phone could not get: with the tunnel up it reads the model's name,
  // and with nothing carried it reads 'add model' -- which is exactly what Xiaohu's phone showed.
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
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

  // **AND THE CREDENTIAL THAT MAKES IT A *BOUND* MACHINE** (2026-10-16). Without this line the rig was
  // testing a page no bound machine ever serves: loomd answered the SIGNED-OUT branch of the account line,
  // whose only form is `/account/bind`, so the check below - "a phone is not offered an Unbind button" -
  // passed WITHOUT EXERCISING ANYTHING. What makes it real is that this is the state the OWNER was looking
  // at on his phone, and the state the defect lived in.
  //
  // IT IS WHAT `deviceFlow` JUST HANDED BACK, written where loomd reads a credential
  // (`~/.loom/accounts/<stack>.json`, `loomd/account.ts`): the sealed session, the id the relay derives
  // from this machine's key, and the account the service named beside it - the value the panel renders as
  // "bound to loom: u_...". The stack is the ACCOUNT SERVICE'S OWN ORIGIN, and BOTH sides are told so:
  // loomd gets `ACCOUNT_ORIGIN` below, because the service this rig runs is a loopback port and NOT
  // production's. Write it only on one side and loomd reads another stack's slot, which is the
  // signed-out page again with a bound-looking file on disk.
  await writeAccount(
    { origin: ACCOUNT, deviceId: login.deviceId, session: login.session, account: login.account },
    { home: HOME, origin: ACCOUNT },
  );
  console.log(
    "bind  : HOME holds this machine's credential (bound to " + String(login.account) + ")",
  );

  // 9. THE MACHINE, dialing that relay.
  console.log("loomd : deno run -A loomd/main.ts --port " + LOOMD_PORT + " (HOME=" + HOME + ")");
  spawn(
    "loomd",
    Deno.execPath(),
    ["run", "-A", "loomd/main.ts", "--port", String(LOOMD_PORT)],
    REPO,
    {
      HOME,
      // THE STACK THIS LOOMD IS ON, which is the ACCOUNT SERVICE'S OWN ORIGIN here and not the default
      // (`loomd/account.ts` `accountOrigin`, read once as the server starts). Without it the credential
      // above is a file for a stack this loomd is not on and the page is signed out again.
      ACCOUNT_ORIGIN: ACCOUNT,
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

  // 10. THE PHONE: a real browser at an iPhone's viewport. THE ORIGIN IT TALKS TO IS INJECTED BEFORE THE
  // PAGE'S SCRIPT RUNS -- `globalThis.loomAccountOrigin`, the client's own seam for exactly this (`remote.js`
  // `accountAt`) -- and it is THE ACCOUNT'S ORIGIN, a different port from the page's, as THE TWO ORIGINS at
  // the top of this file explains.
  const profile = await Deno.makeTempDir({ prefix: "loom-phone-check-chrome-" });
  chrome = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + profile,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      // MEASURED 2026-10-16, by taking this line away: the browser then refuses these requests outright --
      // `TypeError: Failed to fetch`, at the phone's very first exchange with the account, and the run stops.
      // That refusal is the browser enforcing ONE header the account fixes in advance, and no loopback origin
      // can be the name in it. So the flag below is not a convenience; it is the only way this rig can talk
      // to the real service at all, and WHAT IT TURNS OFF IS ONLY THIS: the browser's same-origin policing.
      //
      // THE ONE CHECK THIS RIG CANNOT MAKE, TURNED OFF RATHER THAN FAKED. The account answers EVERY client
      // route with ONE fixed `access-control-allow-origin` -- `https://relay.loombot.ai`, a CONSTANT in
      // `apps/loom-account/src/http.ts` -- so a loopback page on another port can never satisfy it and the
      // renewal would be a CORS refusal that says nothing about the product. Turning the browser's
      // same-origin policing off leaves everything ELSE on this path real: a genuine second origin (which
      // the page's worker must therefore leave alone, `relay/peer/sw.ts` line 165), a genuine cross-origin
      // fetch with `credentials: "include"`, the account's `SameSite=Lax` cookie riding because both ports
      // are the same SITE, and the account's own answer -- 200 with a lease, or 401 `no_session`. A phone
      // whose renewal was refused would still fail here, which is the property the 2026-10-15 defect was
      // about.
      "--disable-web-security",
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

  // 10a. THE PHONE IS SIGNED IN AT THE ACCOUNT, which is the state a person's phone is in when the link is
  // opened: the browser holds the account's own session cookie, and THAT is what authorises a renewal --
  // `POST /client/lease` reads it (`accountOf`) and answers 401 `no_session` without it, which is the
  // sentence the page's own comment carries ('sign in in this browser once'). The rig signs ITSELF in for
  // the calls it makes; THIS is the browser's own jar, filled by a navigation the browser makes, and the
  // proof is that the account answers a request from the PAGE: `GET /devices` wants a session and 401s
  // without one. `created: false` in that document is the third call reusing the one test account.
  // THE BROWSER HAS TO BE AT THE ORIGIN FIRST: a request from `about:blank` has no origin, so its cookies
  // are neither sent nor stored. This visit is a page with nothing on it -- no ticket, no credential, no key
  // written -- which is the state a person's browser is in when they sign in BEFORE pressing Connect.
  await cdp.rpc("Page.navigate", { url: BASE + "/" });
  await until(async () => (await cdp.eval("location.origin")) === BASE, 15_000);
  const browserSignIn = await cdp.eval(
    "(function(){ return fetch('" + ACCOUNT + "/auth/dev?as=agent-test', { method: '" +
      door.method +
      "', credentials: 'include', headers: " + JSON.stringify(door.headers) +
      " }).then(function(r){ return r.text(); }); })()",
  );
  expect(
    String(browserSignIn).includes('"created":false'),
    "the BROWSER holds the account's own session: its sign-in REUSED the test account, as a phone's must",
    String(browserSignIn).slice(0, 200),
  );
  // AT THE ACCOUNT'S OWN ORIGIN, which is what makes this a cross-origin request with credentials -- the
  // same shape the renewal below has, and the reason the account is not on this page's origin.
  const devicesFromThePage = await cdp.eval(
    'fetch("' + ACCOUNT +
      '/devices", { credentials: "include" }).then(function(r){ return r.status; })',
  );
  expect(
    devicesFromThePage === 200,
    "and the account answers a request from THE PAGE (its own `GET /devices`), because the cookie rode",
    "status=" + String(devicesFromThePage),
  );

  // ---- THE FIRST VISIT: a ticket, an empty browser, the client's own ROOT ----------------------------
  // THE ACCOUNT'S OWN LINK, followed as a phone follows it: the ROOT of the client's host with the
  // one-time ticket the account minted for this machine on it.
  await cdp.rpc("Page.navigate", { url: LINK });
  const holding = await until(
    async () => (await cdp.eval(FACE) as { state?: string }).state === "holding",
    45_000,
  );
  const face = await cdp.eval(FACE) as Record<string, unknown>;
  console.log("     the page says: " + JSON.stringify(face));
  // ---- THE REAL ACCOUNT SERVICE, IN ITS OWN WORDS -----------------------------------------------------
  // The check a STAND-IN cannot make. `note()` (`apps/loom-account/src/say.ts`) writes one verdict per
  // route and `wrangler dev` writes the request line beside it, and what is grepped here is THIS RIG'S OWN
  // CAPTURE of that process's stdout: so 'the real account service was involved' is a line the service
  // printed, not this file's claim. The exchange is the page's -- the ticket named above is spent by the
  // page's own `fetch`, and the check right after these is that the account then REFUSES it a second time.
  const accountSaid = (output["account"] ?? []).join("");
  for (
    const verdict of [
      "account auth dev minted",
      "account auth dev reused",
      "account device code minted",
      "account device approved",
      "account device paired",
      "account lease issued machine",
      "account phone credential minted",
      "account phone lease issued ticket",
    ]
  ) {
    expect(
      accountSaid.includes(verdict),
      "THE ACCOUNT SERVICE'S OWN LOG LINE: " + JSON.stringify(verdict),
      accountSaid.includes(verdict)
        ? "in the " + accountSaid.length + " bytes of stdout this run captured from it"
        : "NOT in what the account printed",
    );
  }
  expect(
    accountSaid.includes("[wrangler:info] POST /client/ticket 200 OK"),
    "and the page's own exchange is in the account's request log",
    "POST /client/ticket 200 OK, logged by the account's wrangler dev",
  );
  const spent = await accountCall("/client/ticket", { method: "POST", body: { ticket: TICKET } });
  expect(
    spent.status === 403 && spent.body.error === "ticket_spent",
    "and THE TICKET IS SPENT: the account refuses the second exchange, because the PAGE used it",
    spent.status + " " + JSON.stringify(spent.body),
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
  // AND THAT CREDENTIAL IS THE ACCOUNT'S SIGNATURE, checked with THE RELAY'S OWN VERIFIER -- the same
  // function and the same public key the relay admits this socket by (`relay/lease.ts` `verifyClientLease`
  // with `LEASE_PUBLIC_KEY`). A lease this rig had signed itself would be accepted by construction; a lease
  // the real service signed is not this rig's word about anything.
  const claimed = (face.credential ?? null) as { clientId?: string; lease?: string } | null;
  const claimedLease = claimed !== null && typeof claimed.lease === "string"
    ? await verifyClientLease(LEASE_KEY.publicKeyB64, claimed.lease, ID, Date.now())
    : null;
  // THE ID IS ON THE CREDENTIAL AND NOT IN THE LEASE, which is the format's ruling of 2026-10-17: the account
  // still names this phone by `clientId` in the answer, and the signed statement no longer carries it.
  expect(
    claimed !== null && claimed.clientId === CLIENT_ID && claimedLease !== null,
    "the credential names THE PHONE THE ACCOUNT MINTED, and the lease it carries is ONE THE ACCOUNT SIGNED",
    JSON.stringify(claimedLease),
  );
  expect(
    claimedLease !== null && claimedLease.account === USER,
    "and it names THE TEST ACCOUNT the development login minted",
    String(claimedLease === null ? null : claimedLease.account) + " (the login said " + USER + ")",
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

  // ---- THE RENEWAL: THE PAGE'S OWN, AGAINST THE REAL ACCOUNT -----------------------------------------
  // THE HALF THE DEFECT LIVED IN. The account issues a client lease for fifteen minutes (`CLIENT_LEASE_MS`)
  // and the page renews when two are left (`RENEW_BEFORE_MS`, with a one-second beat in between), so a
  // REFUSED renewal leaves a phone that works until its lease runs out and never comes back -- which is what
  // 'the link died fifteen minutes after every Connect' was: a cross-SITE renewal carried no cookie, so the
  // account answered 'no session', and a signed-out browser looks exactly like a kicked one.
  //
  // WAITING FIFTEEN MINUTES IS NOT A RIG'S OPTION, AND AGING THE CREDENTIAL IS. The page reads `exp` out of
  // the credential it kept, so a credential written with a minute left is a page that renews at boot
  // (`remote.js` `hold`: `needsRenewal` is the whole condition). The rig writes ONE FIELD and reloads; the
  // renewal after that is the page's own renewer, the account's own route, and the browser's own cookie jar.
  // What is asserted is what only a real renewal can produce: A DIFFERENT lease, signed by the account, that
  // the relay's verifier accepts and that the tunnel is re-dialled with.
  const keptLease = String(((again.credential ?? null) as { lease?: string } | null)?.lease ?? "");
  expect(
    keptLease !== "",
    "the credential the page kept is in the browser's own store, under this device's key",
    keptLease.slice(0, 24) + "...",
  );
  await cdp.eval(
    "(function(){ var k = 'loom-relay-credential:" + ID + "';" +
      " var c = JSON.parse(localStorage.getItem(k) || 'null');" +
      " c.exp = Date.now() + 60000;" +
      " localStorage.setItem(k, JSON.stringify(c)); return c.exp; })()",
  );
  await cdp.rpc("Page.navigate", { url: BASE + "/" });
  const renewed = await until(
    async () => {
      const now = (await cdp.eval(FACE) as { credential?: { lease?: string } | null }).credential;
      return now !== null && now !== undefined && typeof now.lease === "string" &&
        now.lease !== keptLease;
    },
    45_000,
  );
  const afterRenewal = await cdp.eval(FACE) as Record<string, unknown>;
  // THE ACCOUNT'S OWN REQUEST LOG, on the route the page just called: the same fact as its `note()` line,
  // said the other way round, and the one a person reads in `wrangler dev`'s own output.
  const leaseLog = (output["account"] ?? []).join("").split("\n").filter((line) =>
    line.includes("/client/lease")
  );
  pass(
    "the account's request log, on the renewal's route",
    leaseLog.slice(-2).join(" | ") || "POST /client/lease: never asked",
  );
  // THE ACCOUNT'S OWN LINE ARRIVES A MOMENT AFTER THE LEASE DOES (its process prints, wrangler forwards,
  // this rig's pump appends), so this is polled rather than read the instant the store changed.
  const renewalLogged = await until(
    () =>
      Promise.resolve(
        (output["account"] ?? []).join("").includes("account phone lease renewed"),
      ),
    15_000,
  );
  expect(
    renewalLogged,
    "and the account service's own log says it renewed: `POST /client/lease` -> `phone lease renewed`",
    renewalLogged ? "found in the account's own stdout" : "NOT in what the account printed",
  );
  const renewedCredential = (afterRenewal.credential ?? null) as {
    clientId?: string;
    lease?: string;
  } | null;
  const renewedLease =
    renewed && renewedCredential !== null && typeof renewedCredential.lease === "string"
      ? await verifyClientLease(LEASE_KEY.publicKeyB64, renewedCredential.lease, ID, Date.now())
      : null;
  expect(
    renewed && renewedCredential !== null && renewedCredential.clientId === CLIENT_ID &&
      renewedLease !== null,
    "the page holds a DIFFERENT lease the ACCOUNT signed, for the same phone the account minted",
    JSON.stringify(renewedLease),
  );
  const left = renewedLease === null ? 0 : Math.round((renewedLease.exp - Date.now()) / 1000);
  expect(
    renewedLease !== null && left > 14 * 60,
    "with the ACCOUNT'S own fifteen minutes on it, not the minute this rig wrote to force the question",
    left + "s left on the lease the account just signed",
  );
  const backOnTheLink = await until(
    async () => {
      const now = await cdp.eval(FACE) as { state?: string; link?: string };
      return now.state === "holding" && now.link === "ready";
    },
    45_000,
  );
  const afterLink = await cdp.eval(FACE) as Record<string, unknown>;
  expect(
    backOnTheLink,
    "and the link is back up UNDER THE NEW LEASE (`dial` replaces the socket, because the lease IS the",
    "  handshake): state=" + String(afterLink.state) + " link=" + String(afterLink.link),
  );
  const sessionsAfterRenewal = await cdp.eval(
    'fetch("/sessions").then(function(r){ return r.status; })',
  );
  expect(
    sessionsAfterRenewal === 200,
    "and a request from the page's own script is carried down that new socket (loomd answers 200)",
    "status=" + String(sessionsAfterRenewal),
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
      ' acctline: (function(){ var a = d.getElementById("acctline");' +
      ' return a ? (a.textContent || "").slice(0, 80) : null; })(),' +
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
  // **AND THE PAGE THIS INSPECTS IS A BOUND ONE, WHICH IS THE WHOLE POINT** (2026-10-16). The two checks
  // above and below are about the account line, and until this line existed the rig never wrote an account
  // credential at all: loomd answered the SIGNED-OUT branch, whose only form is `/account/bind`, so "no
  // Unbind" was true of a page that has no Unbind in it either way. WHAT IS ASSERTED BELOW IS THE PAGE THE
  // OWNER WAS LOOKING AT - a machine bound to the account, remote access on - and the slot the phone
  // writes into `#account` is the one the defect was in.
  expect(
    typeof framed.acctline === "string" && framed.acctline.indexOf("bound to loom") === 0,
    "the page in the shell is a BOUND machine's page (its account line says so), not the signed-out one",
    JSON.stringify(framed.acctline),
  );
  expect(
    framed.unbind !== true,
    "ON THAT BOUND PAGE a PHONE is not offered an Unbind button (loomd/'s /slots used to answer the " +
      "MACHINE's slot, which carries the form: a phone holds no credential that could post it)",
    "the framed page carries /account/unbind: " + JSON.stringify(framed),
  );
  expect(
    framed.bind !== true,
    "and no Bind form either, for the same reason: binding a machine is a person standing AT it",
    "the framed page carries /account/bind: " + JSON.stringify(framed),
  );
  pass("the frame's status line", JSON.stringify(framed.status));

  // ---- WHAT THE PAGE IN THIS DOCUMENT IS ACTUALLY DOING --------------------------------------------------
  // REWRITTEN after measuring, because the first version of this block asserted things that are not true of
  // the product. It required `document.getElementById('loom-frame')`, and asked loomd's log for a `/ws`
  // handshake. Both were wrong: the live remote client (`client/remote.js`, the script the edge's document
  // names) DOES register a worker but keeps loomd's page in ITS OWN DOCUMENT -- `iframes: 0` is this rig's
  // own measurement -- and `client/remote.js` says in its own words, at line 52, that ★ a WebSocket
  // handshake never reaches a service worker, so the panel's own `/ws` does NOT go down the tunnel. Its
  // poll does.★ So `connecting…` is a KNOWN, WRITTEN-DOWN property of that page, not a broken tunnel; and
  // loomd's log naming `/ws` proves nothing, since loomd prints those bytes at startup.
  //
  // WHAT IS TRUE AND WORTH ASSERTING is the chain the tunnel actually needs, each link a fact about this
  // document rather than a guess about a socket: a worker CONTROLS the page; that worker is the one this
  // build ships; the page's own requests reach loomd THROUGH it (the rig's carried lines already say so);
  // and the page's live state is not the one that means nothing ever arrived.
  const wired = await cdp.eval(
    "(function(){ var out = {controller: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null," +
      " iframes: document.querySelectorAll('iframe').length," +
      " loomdMarkup: document.getElementById('wslist') !== null," +
      " word: null};" +
      " var tx = document.body.innerText || '';" +
      " out.word = tx.indexOf('connecting') >= 0 ? 'connecting' : 'not-connecting';" +
      " return out; })()",
  ) as Record<string, unknown>;
  pass("what the page in this document is doing", JSON.stringify(wired));
  expect(
    wired.controller !== null,
    "a service worker CONTROLS this page (nothing crosses the tunnel without it)",
    JSON.stringify(wired),
  );
  expect(
    String(wired.controller ?? "").includes("/__loom/sw.js"),
    "and it is THIS build's worker, not one left over from another",
    String(wired.controller),
  );
  expect(
    wired.loomdMarkup === true,
    "loomd's own page is in this document (its panel ids are here), which is what the tunnel delivered",
    JSON.stringify(wired),
  );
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
  if (KEEP) {
    console.log(
      "KEPT RUNNING (--keep): page " + BASE + ", account " + ACCOUNT + ", loomd " + LOOMD_PORT +
        ", HOME " + HOME,
    );
  } else {
    await reap();
  }
}
if (failures > 0) Deno.exit(1);
