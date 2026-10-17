// THE WAY IN, MEASURED END TO END: A BROWSER WITH NOTHING BECOMES A CLIENT OF A MACHINE.
//
//     deno run -A relay/worker/credential_check.ts [--port 8797] [--account-port 8798]
//                                                 [--loomd-port 7917] [--account <checkout>] [--keep]
//
// WHY THIS RIG EXISTS, and it is the gap `new_page_check.ts` names in its own words. That rig proves what the
// new page DOES with a credential - it dials ONE socket, draws one snapshot, opens a session and polls nothing
// - and it has to SIGN that credential itself, because nothing in this tree writes
// `sessionStorage['loom.client.lease']`. So the page works and has NO ENTRANCE: the one link the account hands
// a person (`phoneLink`: `RELAY_ORIGIN + "/?ticket=" + ticket`) landed on this relay's own 404, and nothing
// anywhere turned a ticket into a lease. This rig is the front door, walked the way a person walks it: THE
// WHOLE FLOW HAPPENS IN THE BROWSER, and no step of it is this rig's opinion.
//
// THE FLOW, as a person experiences it, and every numbered step below is a check in this run:
//
//   1. They sign in on the account's OWN form (`/signin`, the deployment's development password), so the
//      session cookie is the browser's, put there by the account's own Set-Cookie.
//   2. On `/account` they press CONNECT on the machine's row - `POST /account/devices/<id>/use` as a real form
//      submit, so the browser enforces the page's `form-action` policy on the answer.
//   3. The account answers 303 with a ONE-TIME TICKET ON THE LINK, and the browser lands on the RELAY'S ROOT.
//      The root is a WAY IN and not a document (`relay/worker/index.ts` `rootIsTheWayIn`): a 307 to `/client/`
//      with the query string kept, so the ticket arrives where the page reads it.
//   4. The page claims it: ONE cross-origin `POST /client/ticket` at the account
//      (`relay/peer/client_page.ts` `claim` -> `relay/peer/credential.ts` `claimTicket`), and what the account
//      answers - a `loom-client.` lease it signed - is what the tab keeps, under the ONE key the page reads.
//   5. The page dials its own socket with it. The relay verifies the signature, the machine answers, and the
//      page is a client of that machine: one snapshot, the machine's own rows on the screen, one action, and
//      nothing asked on a clock.
//
// WHAT IS REAL HERE: the relay Worker under `wrangler dev` in THE TREE'S OWN CONFIGURATION
// (`run_worker_first = true`, which is what production runs); the account service's own routes and its own
// local D1, from the checkout `LOOM_ACCOUNT_DIR` or `--account` names; a real loomd dialled into that relay as
// the machine; real headless Chrome with a FRESH profile (nothing is stored anywhere) at an iPhone viewport.
//
// THE THREE SUBSTITUTIONS, and every one of them is a COPY rather than an edit, because neither repository is
// this rig's to change: the account is the AUTHORITY on this flow and this tree is its VERIFIER
// (`loom-hq/docs/pairing-account-binding-and-the-client-channel.md` section 3). Each is printed in the run:
//
//   1. THE ACCOUNT RUNS FROM A COPY whose `RELAY_ORIGIN` is THIS RUN'S RELAY. That one literal in
//      `src/http.ts` is three things at once for a phone: the origin the CORS answer names, the origin the
//      account's own `form-action` policy must allow (the answer to Connect is a 303 to the relay), and the
//      origin `phoneLink` puts in the link. A run on 127.0.0.1 cannot be that name, so the copy says this
//      run's name and the BROWSER'S OWN ENFORCEMENT IS LEFT ON: CORS, CSP and SameSite are all really checked.
//      It is the substitution `relay/peer/phone_render.ts` makes (library: `phone-page-render-rig`).
//   2. THE ACCOUNT'S LEASE PAYLOAD, IN THAT COPY, DROPS ONE FIELD: `clientId`. THIS IS A CROSS-REPO FACT AND
//      THE RIG MEASURES IT rather than hiding it (checks 8a/8b below): the checkout on this machine still
//      signs `clientId` into a client lease, and THIS tree refuses a lease that carries it - deliberately, for
//      one release (`relay/lease.ts` `parseClientLease`, and the code around it says so). So the account on
//      this machine is one release BEHIND this tree, and today a phone's exchange against it ends at the
//      relay's 403 - which is exactly the one expected FAILED check `new_page_check.ts` reports. Without that
//      one-line change in the copy there is no end-to-end credential to measure at all, so the copy has it,
//      the rig prints the account's own payload writer beside this tree's reader, and the change the account
//      owes is one line long.
//   3. THE PAGE'S BYTES ARE PATCHED TOO, for the same reason as (1): the built bundle carries the account's
//      address as a CONSTANT (`relay/peer/credential.ts` `ACCOUNT_ORIGIN`, and that file says why it is not a
//      parameter of the link), and a local run's account is not `https://loombot.ai`. One string, in THIS
//      tree's own artifact, named in the output.
//
// WHAT IT DELIBERATELY DOES NOT DO: RENEW. The renewal is `POST /client/lease` with the browser's own cookie,
// the new page has no renewer yet, and a lease runs out in fifteen minutes. This rig measures the ENTRANCE.
import { deviceIdOfKey } from "../admission.ts";
import { newLeaseKey, signClientLease } from "../lease_issue.ts";
import { CLIENT_PREFIX, LEASE_VERSION, parseClientLease, verifyClientLease } from "../lease.ts";
import { CLIENT_PAGE_OUT } from "../peer/build.ts";
import { deviceFlow, writeAccount } from "../../loomd/account.ts";
import { accountCandidates } from "../../tools/dev_stack.ts";
import { listSessions } from "../../loom/sessions.ts";

const HERE = new URL(".", import.meta.url).pathname;
const REPO = new URL("../../", import.meta.url).pathname;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** THE NAME THE ACCOUNT'S CONSTANTS CARRY, and the name this run replaces it with. */
const RELAY_NAME = "https://relay.loombot.ai";
const ACCOUNT_NAME = "https://loombot.ai";

function flagNumber(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(Deno.args[at + 1]);
  return Number.isFinite(value) ? value : fallback;
}

/**
 * THIS RIG'S OWN PORTS, and they do not collide with `new_page_check.ts` (8795/8796/7915) or with the retired
 * `phone_check.ts` (8793/8794/7913), so three rigs can be run one after another without a stop in between.
 */
const PORT = flagNumber("--port", 8797);
const ACCOUNT_PORT = flagNumber("--account-port", 8798);
const LOOMD_PORT = flagNumber("--loomd-port", 7917);
const KEEP = Deno.args.includes("--keep");
/** THE PAGE'S ORIGIN, which is also the relay's: the document, the socket and the tunnel are all at this name. */
const BASE = "http://127.0.0.1:" + PORT;
const ACCOUNT = "http://127.0.0.1:" + ACCOUNT_PORT;
/** The value this run hands the account's `DEV_LOGIN`, which registers the development door. */
const DEV_LOGIN_PASSWORD = "credential-check";
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-credential-check-" +
  Date.now().toString(36);
const HOME = TMP + "/home";
const WORK = TMP + "/work";
const SHOT = TMP + "/credential.png";
/** THE ACCOUNT'S COPY, at the layout its own `../../shared/page.css` import needs. */
const ACCT_COPY = TMP + "/acct/apps/loom-account";
/** THE RELAY'S ASSET LAYER, COPIED, because one string of the page is this run's account address. */
const ASSETS_COPY = TMP + "/assets";
const RIG_CONFIG = TMP + "/wrangler.rig.toml";

let failures = 0;
/** HOW MANY CHECKS WERE MADE, so the exit status can be read against a count rather than a word. */
let checked = 0;
function pass(what: string, detail: string): void {
  checked++;
  console.log("ok   " + what + (detail === "" ? "" : " - " + detail));
}
function fail(what: string, detail: string): void {
  checked++;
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
/** A path, out of a url this rig did not build (a CDP event carries whatever Chrome saw). */
function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}
function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/**
 * NOTHING MAY BE LISTENING WHERE THIS RUN IS ABOUT TO PUT A SERVICE, which is `phone_check.ts`'s measurement:
 * a leftover `wrangler dev` answers with ITS key, ITS database and ITS vars, so this run's leases are verified
 * against another key while every call 'succeeds'. Refusing to start is the only honest answer.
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
        " and something is already answering there: a leftover from an earlier run would serve this run's" +
        " requests with its own key, database and vars. Stop it, or pass another port.",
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

// --- the account service: where it is, and how this rig asks it ----------------------------------------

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
 * ONE CALL TO THE ACCOUNT SERVICE, at its own origin, with the cookie when there is one. The account answers
 * the JSON envelope its `src/http.ts` writes and nothing here invents an answer.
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
): Promise<{ status: number; body: Record<string, unknown>; cookie: string; location: string }> {
  const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
  if (init.cookie !== undefined && init.cookie !== "") headers.cookie = init.cookie;
  if (init.bearer !== undefined && init.bearer !== "") {
    headers.authorization = "Bearer " + init.bearer;
  }
  const answer = await fetch(ACCOUNT + path, {
    method: init.method ?? "GET",
    headers,
    redirect: "manual",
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
    location: answer.headers.get("location") ?? "",
  };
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
      what + " answered " + answer.status + ": " + JSON.stringify(answer.body).slice(0, 300),
    );
  }
  return value;
}

/** THE DEVELOPMENT LOGIN, in the one form this service answers today (a POST with the password as a bearer). */
async function openDevLogin(): Promise<{
  status: number;
  body: Record<string, unknown>;
  cookie: string;
  location: string;
}> {
  const answer = await accountCall("/auth/dev", {
    method: "POST",
    headers: { authorization: "Bearer " + DEV_LOGIN_PASSWORD },
  });
  if (answer.status !== 200) {
    throw new Error(
      "the development login refused this run: " + answer.status +
        " " + JSON.stringify(answer.body).slice(0, 200),
    );
  }
  return answer;
}

// --- what this run makes: the KEY PAIR BOTH SERVICES ARE HANDED, and the machine's own identity ---------

/**
 * ONE KEY PAIR, AND IT IS THE ACCOUNT'S. The private half goes to the account service as a `--var` and the
 * public half to the relay as `LEASE_PUBLIC_KEY`, so 'the account signed it and the relay verified it' is ONE
 * pair of keys rather than two halves that happen to agree.
 */
const LEASE_KEY = await newLeaseKey();
const ACCOUNT_DIR = await findAccountDir();
const KEY_BYTES = crypto.getRandomValues(new Uint8Array(32));
const DEVICE_KEY = b64url(KEY_BYTES);
const ID = await deviceIdOfKey(KEY_BYTES);
/** The machine's socket, at the page's origin: production's is `wss://relay.loombot.ai/d/<id>/device`. */
const RELAY_URL = "ws://127.0.0.1:" + PORT + "/d/" + ID;

// --- the processes, and the one this run kills on the way out ------------------------------------------

const started = new Set<number>();
const output: Record<string, string[]> = {};

/** HOW MANY `refused NOT_ENTITLED` LINES THE RELAY HAS PRINTED: its own witness that it refused a socket. */
function refusalsSeen(): number {
  return ((output["wrangler"] ?? []).join("").match(/refused NOT_ENTITLED/g) ?? []).length;
}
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
 * KILL WHAT THIS RUN STARTED, by pid, after reading `ps` - including Workerd, which wrangler starts as a
 * grandchild. SIGTERM FIRST AND SIGKILL AFTER IT, because WORKERD IGNORES SIGTERM and a live workerd holding
 * the PORT makes the NEXT run answer out of a service with the previous run's signing key.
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

// --- the browser, over CDP -----------------------------------------------------------------------------

/** ONE SOCKET THIS PAGE OPENED, as the browser's own network events report it. */
interface SeenSocket {
  url: string;
  status: number;
  offered: string;
  origin: string;
}

/** The smallest CDP client that can navigate, run an expression, and read the browser's own events back. */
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

  /** Every request this browser made, folded from the two events that bracket one. */
  requests(): { method: string; path: string; status: number }[] {
    const asked = new Map<string, { method: string; path: string }>();
    const out: { method: string; path: string; status: number }[] = [];
    for (const event of this.events) {
      if (event.method === "Network.requestWillBeSent") {
        const request = event.params.request as { url?: string; method?: string };
        asked.set(String(event.params.requestId), {
          method: String(request.method),
          path: pathOf(String(request.url)),
        });
      }
      if (event.method === "Network.responseReceived") {
        const response = event.params.response as { url?: string; status?: number };
        const seen = asked.get(String(event.params.requestId));
        out.push({
          method: seen?.method ?? "GET",
          path: seen?.path ?? pathOf(String(response.url)),
          status: Number(response.status),
        });
      }
    }
    return out;
  }

  /**
   * The page's WebSockets, folded the same way: ONE dial shows up as three events - created, the handshake the
   * browser sent, the handshake the far end answered - and the STATUS here is the far end's answer, which is
   * the whole of what a browser can be told about a handshake it was refused.
   */
  sockets(): SeenSocket[] {
    const order: string[] = [];
    const byId = new Map<string, SeenSocket>();
    const at = (id: string): SeenSocket => {
      let held = byId.get(id);
      if (held === undefined) {
        held = { url: "", status: 0, offered: "", origin: "" };
        byId.set(id, held);
        order.push(id);
      }
      return held;
    };
    for (const event of this.events) {
      const id = String(event.params.requestId ?? "");
      if (id === "") continue;
      if (event.method === "Network.webSocketCreated") at(id).url = String(event.params.url);
      if (event.method === "Network.webSocketWillSendHandshakeRequest") {
        const headers = (event.params.request as { headers?: Record<string, string> }).headers ??
          {};
        const held = at(id);
        held.offered = headers["Sec-WebSocket-Protocol"] ?? headers["sec-websocket-protocol"] ?? "";
        held.origin = headers["Origin"] ?? headers["origin"] ?? "";
      }
      if (event.method === "Network.webSocketHandshakeResponseReceived") {
        at(id).status = Number((event.params.response as { status?: number }).status);
      }
    }
    return order.map((id) => byId.get(id) as SeenSocket);
  }

  /** THE BROWSER'S OWN WORDS: the log lines Chrome writes, which is where a refused navigation appears. */
  logLines(from: number): string[] {
    return this.events.slice(from).map((event) =>
      String(
        (event.params.entry as { text?: string } | undefined)?.text ?? event.params.errorMessage ??
          "",
      )
    ).filter((line) => line !== "");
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

/**
 * WHAT THE PAGE SAYS ABOUT ITSELF. The new page exposes NO globals - it is one document with its own bundle
 * inlined - so everything here is the DOM plus the ONE instrument this rig installs before the page's own
 * bytes run. NOT ONE LINE IS READ OUT OF THE PAGE'S SOURCE.
 */
const FACE = "(function(){ var at = function(id){ return document.getElementById(id); };" +
  " var box = at('lease'); var err = at('error');" +
  " return { ready: document.readyState, path: location.pathname, search: location.search," +
  " link: at('link') ? at('link').textContent : null," +
  " leaseShown: box ? !box.hidden : null," +
  " lease: box ? box.textContent : null," +
  " provider: at('provider') ? at('provider').textContent : null," +
  " emptyShown: at('empty') ? !at('empty').hidden : null," +
  " rows: Array.prototype.map.call(document.querySelectorAll('#sessions li')," +
  "   function(li){ return li.firstChild ? li.firstChild.textContent : ''; })," +
  " startDisabled: at('start') ? at('start').disabled : null," +
  " error: err && !err.hidden ? err.textContent : null," +
  " form: at('new') !== null, list: at('sessions') !== null," +
  " oldPage: at('provbtn') !== null || at('menu') !== null || globalThis.loomRemote !== undefined," +
  " probe: globalThis.__probe || null }; })()";

/**
 * THE ONE INSTRUMENT: how many intervals were armed, how many timeouts, and every error the page threw. It is
 * installed before any of the page's own bytes run, and `intervals` is the number this design forbids.
 */
const INSTRUMENT = "(function(){ globalThis.__probe = { intervals: 0, timeouts: 0, errors: [] };" +
  " window.addEventListener('error', function(e){ globalThis.__probe.errors.push(String(e.message)); });" +
  " window.addEventListener('unhandledrejection', function(e){" +
  " globalThis.__probe.errors.push('unhandled: ' + String(e.reason)); });" +
  " var si = window.setInterval, st = window.setTimeout;" +
  " window.setInterval = function(){ globalThis.__probe.intervals++; return si.apply(window, arguments); };" +
  " window.setTimeout = function(){ globalThis.__probe.timeouts++; return st.apply(window, arguments); };" +
  " })()";

// --- the copies this run makes, and the one way it changes them ---------------------------------------

/** A COPY OF A DIRECTORY TREE: a substitution needs one, because no repository here is this rig's to edit. */
async function copyTree(from: string, to: string): Promise<void> {
  await Deno.mkdir(to, { recursive: true });
  for await (const entry of Deno.readDir(from)) {
    const source = from + "/" + entry.name;
    const target = to + "/" + entry.name;
    if (entry.isDirectory) await copyTree(source, target);
    else await Deno.copyFile(source, target);
  }
}

/**
 * THE ACCOUNT'S SOURCES, AT THE LAYOUT ITS OWN IMPORT NEEDS. Its `src/views.ts` reads
 * `../../shared/page.css` as a text module, so the copy keeps that one file where the relative path finds
 * it. Only the files the Worker is built from are copied: no tests, no tools, no local state.
 */
async function copyAccount(from: string): Promise<void> {
  await Deno.mkdir(ACCT_COPY + "/src", { recursive: true });
  for await (const entry of Deno.readDir(from + "/src")) {
    if (entry.isFile) {
      await Deno.copyFile(from + "/src/" + entry.name, ACCT_COPY + "/src/" + entry.name);
    }
  }
  for (const file of ["wrangler.toml", "schema.sql"]) {
    await Deno.copyFile(from + "/" + file, ACCT_COPY + "/" + file);
  }
  await Deno.mkdir(TMP + "/acct/apps/shared", { recursive: true });
  await Deno.copyFile(from + "/../shared/page.css", TMP + "/acct/apps/shared/page.css");
}

/**
 * ONE SUBSTITUTION, AND HOW MANY TIMES ITS ANCHOR MATCHED. An anchor with two hits edits the wrong one, so
 * the count is returned and the caller ASSERTS it: a substitution that silently missed would leave the run
 * measuring production's name or an unpatched payload, and every check after it would be a lie.
 */
async function patchFile(path: string, old: string, replacement: string): Promise<number> {
  const text = await Deno.readTextFile(path);
  const hits = text.split(old).length - 1;
  if (hits > 0) await Deno.writeTextFile(path, text.split(old).join(replacement));
  return hits;
}
// --- the run -------------------------------------------------------------------------------------------

let chrome: Deno.ChildProcess | null = null;
try {
  // 0. THE THREE PORTS, found empty before anything is put on them.
  await portIsFree(ACCOUNT_PORT, "the account service");
  await portIsFree(PORT, "the relay (the page's origin)");
  await portIsFree(LOOMD_PORT, "loomd");
  pass(
    "and the three ports this run needs were free",
    PORT + ", " + ACCOUNT_PORT + ", " + LOOMD_PORT,
  );

  // 1. THE ACCOUNT SERVICE, FROM A COPY THAT SPEAKS THIS RUN'S NAME, AND WITH THE LEASE PAYLOAD THIS TREE'S
  // FORMAT DECLARES. Both are printed: a substitution a reader cannot see is a rig nobody can trust.
  console.log("acct  : a copy of " + ACCOUNT_DIR);
  await copyAccount(ACCOUNT_DIR);
  const relayHits = await patchFile(
    ACCT_COPY + "/src/http.ts",
    'export const RELAY_ORIGIN = "' + RELAY_NAME + '";',
    'export const RELAY_ORIGIN = "' + BASE +
      "\"; // PATCHED by credential_check.ts: this run's relay origin",
  );
  expect(
    relayHits === 1,
    "SUBSTITUTION 1: the account's copy names THIS RUN'S RELAY, so the link it mints, the CORS answer a browser reads and the CSP its own form answers with are all the page's own origin",
    "RELAY_ORIGIN " + RELAY_NAME + " -> " + BASE + " (" + relayHits + " hit in src/http.ts)",
  );
  const fieldHits = await patchFile(
    ACCT_COPY + "/src/lease.ts",
    "    exp: lease.exp,\n    clientId: lease.clientId,\n",
    "    exp: lease.exp,\n",
  );
  expect(
    fieldHits === 1,
    "SUBSTITUTION 2: the copy's client-lease payload carries the THREE fields this tree's format declares",
    "clientId dropped from `clientPayload` (" + fieldHits +
      " hit in src/lease.ts) - checks 8a and 8b below are why",
  );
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
    cwd: ACCT_COPY,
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
  console.log("acct  : wrangler dev on " + ACCOUNT + "  (" + ACCT_COPY + ")");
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
      "SESSION_SECRET:credential-check-secret",
      "--var",
      "DEV_LOGIN:" + DEV_LOGIN_PASSWORD,
      "--var",
      "ACCOUNT_ORIGIN:" + ACCOUNT,
      "--var",
      "LEASE_PRIVATE_JWK:" + JSON.stringify(LEASE_KEY.jwk),
    ],
    ACCT_COPY,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  // READY IS AN ANSWER, and a 404 for a path it does not know IS one: this service answers every request with
  // the JSON envelope of its own `src/http.ts`, so something that answers at all is workerd up with its table.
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
    "THE REAL ACCOUNT SERVICE comes up under wrangler dev, out of the checkout's own routes and its own local D1",
    ACCOUNT + " <- " + ACCOUNT_DIR + " (running from the copy " + ACCT_COPY + ")",
  );

  // 2. THE RELAY, IN THE TREE'S OWN CONFIGURATION, and its asset layer from a copy - because the page's own
  // bytes carry the account's address as a constant (substitution 3).
  const pageBytes = await Deno.readTextFile(CLIENT_PAGE_OUT);
  const accountStrings = pageBytes.split(ACCOUNT_NAME).length - 1;
  const pagePatched = pageBytes.split(ACCOUNT_NAME).join(ACCOUNT);
  expect(
    accountStrings >= 1,
    "SUBSTITUTION 3: the BUILT page carries the account's address as a constant, which is what this run replaces",
    accountStrings + " x " + ACCOUNT_NAME + " -> " + ACCOUNT + " (" + CLIENT_PAGE_OUT + ")",
  );
  await copyTree(HERE + "assets", ASSETS_COPY);
  await Deno.writeTextFile(ASSETS_COPY + "/client/index.html", pagePatched);
  const treeConfig = await Deno.readTextFile(HERE + "wrangler.toml");
  await Deno.writeTextFile(
    RIG_CONFIG,
    treeConfig
      .replace('main = "index.ts"', 'main = "' + HERE + 'index.ts"')
      .replace('directory = "./assets"', 'directory = "' + ASSETS_COPY + '"'),
  );
  console.log(
    "relay : wrangler dev on " + BASE + "  (device " + ID + ", the tree's own wrangler.toml)",
  );
  spawn(
    "wrangler",
    "wrangler",
    [
      "dev",
      "--config",
      RIG_CONFIG,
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
  const relayUp = await until(async () => (await fetch(BASE + "/no/such/path")).status > 0, 90_000);
  if (!relayUp) {
    throw new Error("the relay never came up: " + (output["wrangler"] ?? []).join("").slice(-900));
  }
  pass(
    "THE RELAY comes up under wrangler dev IN THE TREE'S OWN CONFIGURATION - run_worker_first = true, which is what a deployment runs",
    BASE + "  (relay/worker/wrangler.toml; the asset DIRECTORY is this run's copy of it)",
  );

  // 3. THE FRONT DOOR, ANSWERED BY CURL BEFORE THE BROWSER GOES NEAR IT: the address `phoneLink` mints, and
  // the document behind it. Without this branch the first of these is the relay's own 404.
  const atRoot = await fetch(BASE + "/?ticket=probe", { redirect: "manual" });
  expect(
    atRoot.status === 307 && atRoot.headers.get("location") === BASE + "/client/?ticket=probe",
    "AND THE ACCOUNT'S OWN LINK IS THE WAY IN: the relay's ROOT answers a 307 to the page, with the query string kept",
    atRoot.status + " -> " + String(atRoot.headers.get("location")),
  );
  const atPage = await fetch(BASE + "/client/");
  const served = await atPage.text();
  expect(
    atPage.status === 200 && served === pagePatched,
    "and what the ROOT sends the browser to is THIS BUILD'S artifact, byte for byte, out of the relay's own asset layer",
    served.length + " bytes, and the string this run replaced is in what came back: " +
      String(served.includes(ACCOUNT)),
  );

  // 4. THE TEST ACCOUNT AND THE RIG'S OWN SESSION. The machine's binding is approved by a signed-in person,
  // and it is the SAME account the browser is about to sign in as.
  const door = await openDevLogin();
  const USER = need(door, "user", "the development login");
  const COOKIE = door.cookie;
  expect(
    COOKIE.startsWith("loom_acct="),
    "THE DEVELOPMENT LOGIN MINTS THE TEST ACCOUNT, and this rig holds the account's own sealed session",
    "agent-test -> " + USER + " (cookie " + COOKIE.slice(0, 12) + "...)",
  );

  // 5. THE MACHINE PAIRS, with LOOMD'S OWN CLIENT (`loomd/account.ts` `deviceFlow`) asking the account for a
  // code and this rig approving as a person would. A machine the account has never bound is a machine no
  // client can be given a ticket for (`POST /devices/<id>/use` answers 404 `no_such_device`).
  // NOT AWAITED, AND THAT IS THE POINT: the flow is polling until somebody approves, so the digits have to
  // be read OUT of `show` while it is in flight, approved, and only then awaited. (`new_page_check.ts`
  // learned this the same way.)
  const shown: string[] = [];
  const paired = deviceFlow({
    origin: ACCOUNT,
    name: "credential_check rig",
    deviceKey: DEVICE_KEY,
    show: (line) => shown.push(line),
    sleep: (ms) => sleep(Math.min(ms, 250)),
  });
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
  const login = await paired;
  expect(
    approved.status === 200 && login.deviceId === ID,
    "THE PERSON'S OTHER HALF: the session this rig holds approves the machine, and the account binds THE MACHINE WHOSE KEY THE RELAY DERIVES FROM THIS DEVICE'S KEY",
    approved.status + " deviceId=" + login.deviceId + " (this rig claims " + ID + ")",
  );

  // 6. THE MACHINE'S LEASE, SIGNED BY THE ACCOUNT - the same request `loomd/account.ts` makes, with the
  // device session it was just issued. This is what dials the TUNNEL; the page's credential is the next layer.
  const machine = await accountCall("/lease", { method: "POST", bearer: login.session });
  const MACHINE_LEASE = need(machine, "lease", "POST /lease");
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  await Deno.mkdir(WORK, { recursive: true });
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
  await writeAccount(
    { origin: ACCOUNT, deviceId: login.deviceId, session: login.session, account: login.account },
    { home: HOME, origin: ACCOUNT },
  );
  pass(
    "and the machine's own credential is on disk: the account-signed lease in `~/.loom/config.json`, the sealed device session under `~/.loom/accounts/`",
    "HOME " + HOME,
  );

  // 7. THE MACHINE ITSELF: a real loomd, dialling this relay, its scope this run's own temp directory.
  console.log("loomd : deno run -A loomd/main.ts --port " + LOOMD_PORT + " (HOME=" + HOME + ")");
  spawn(
    "loomd",
    Deno.execPath(),
    ["run", "-A", REPO + "loomd/main.ts", "--port", String(LOOMD_PORT)],
    WORK,
    { HOME, ACCOUNT_ORIGIN: ACCOUNT, NO_COLOR: "1" },
  );
  const loomdUp = await until(
    async () => (await fetch("http://127.0.0.1:" + LOOMD_PORT + "/")).status > 0,
    60_000,
  );
  const dialing = await until(
    () => Promise.resolve((output["loomd"] ?? []).join("").includes("relay")),
    30_000,
  );
  if (!loomdUp || !dialing) {
    throw new Error(
      "loomd never dialled the relay: " + (output["loomd"] ?? []).join("").slice(-900),
    );
  }
  pass(
    "A REAL LOOMD IS UP AND SAYS FROM ITS OWN STDOUT THAT IT IS DIALING THE RELAY",
    ((output["loomd"] ?? []).join("").split("\n").filter((line) => line.includes("relay"))[0] ??
      "").trim(),
  );

  // 8. THE CROSS-REPO FACT, MEASURED BEFORE THE FLOW SO THAT WHAT THE FLOW NEEDS IS A FACT RATHER THAN A HOPE.
  // The ACCOUNT'S OWN payload writer, imported from the checkout itself, signs the statement it signs today;
  // THIS TREE'S OWN reader is what a relay runs.
  const pristine = await import("file://" + ACCOUNT_DIR + "/src/lease.ts") as {
    clientPayload: (
      lease: { account: string; deviceId: string; exp: number; clientId: string },
    ) => Uint8Array;
  };
  const exp = Date.now() + 15 * 60 * 1000;
  const four = pristine.clientPayload({
    account: USER,
    deviceId: ID,
    exp,
    clientId: "cl_a_probe_of_this_run",
  });
  const signing = await crypto.subtle.importKey("jwk", LEASE_KEY.jwk, "Ed25519", false, ["sign"]);
  const signature = new Uint8Array(
    await crypto.subtle.sign("Ed25519", signing, new Uint8Array(four)),
  );
  const accountWire = CLIENT_PREFIX + LEASE_VERSION + "." + b64url(four) + "." + b64url(signature);
  expect(
    parseClientLease(accountWire) === null &&
      (await verifyClientLease(LEASE_KEY.publicKeyB64, accountWire, ID, Date.now())) === null,
    "8a. THE ACCOUNT CHECKOUT ON THIS MACHINE IS ONE RELEASE BEHIND THIS TREE: the lease ITS OWN payload writer produces is REFUSED by this tree's reader",
    "payload " + new TextDecoder().decode(four) +
      " - `relay/lease.ts` `parseClientLease` refuses a payload that carries `clientId`, deliberately, for one release",
  );
  const three = await signClientLease(LEASE_KEY.jwk, { account: USER, deviceId: ID, exp });
  const accepted = await verifyClientLease(LEASE_KEY.publicKeyB64, three, ID, Date.now());
  expect(
    accepted !== null && accepted.account === USER && accepted.deviceId === ID,
    "8b. and THE SAME STATEMENT WITHOUT THAT FIELD IS ACCEPTED - which is the whole of what SUBSTITUTION 2 changes, and what the account owes this tree",
    JSON.stringify({ account: USER, deviceId: ID, exp }) + " -> " + JSON.stringify(accepted),
  );

  // 9. REAL HEADLESS CHROME, a FRESH profile, an iPhone viewport: the browser a person is holding, with
  // NOTHING in it. No part of the flow below is the rig's - every step is a request the browser makes.
  const profile = await Deno.makeTempDir({ prefix: "loom-credential-check-chrome-" });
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
  // THE INSTRUMENT GOES IN ON EVERY NEW DOCUMENT, before any of the page's own bytes run.
  await cdp.rpc("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  // AND THERE IS NO SUBSTITUTION IN THIS BROWSER: the document is served over real HTTP by the real asset
  // layer, so it is a loopback document and its own loopback socket is allowed (a document delivered by CDP's
  // `Fetch` domain has no address space and Chrome then BLOCKS it - MEASURED in `new_page_check.ts`).
  const faceNow = async (): Promise<Record<string, unknown>> =>
    await cdp.eval(FACE) as Record<
      string,
      unknown
    >;
  const rowsNow = async (): Promise<string[]> => {
    const rows = (await faceNow()).rows;
    return Array.isArray(rows) ? rows.map((row) => String(row)) : [];
  };
  const storeNow = () => listSessions(WORK);
  pass(
    "AND THE BROWSER IS REAL AND EMPTY: headless Chrome, a fresh profile, an iPhone viewport, and nothing stored anywhere",
    "profile " + profile,
  );

  // ---- 9a. THE SIGN-IN FORM, WHICH IS THE ACCOUNT'S OWN ---------------------------------------------
  await cdp.rpc("Page.navigate", { url: ACCOUNT + "/signin" });
  const signInForm = await until(
    async () =>
      String(
        await cdp.eval(
          "(function(){ return document.getElementById('password') ? 'yes' : 'no'; })()",
        ),
      ) === "yes",
    25_000,
  );
  expect(
    signInForm,
    "THE BROWSER GETS THE ACCOUNT'S OWN SIGN-IN FORM - no cookie is planted by this rig, there is nothing to plant yet",
    ACCOUNT + "/signin has a password field",
  );
  await cdp.eval(
    `(function(){ document.getElementById('password').value = ${
      JSON.stringify(DEV_LOGIN_PASSWORD)
    }; document.querySelector('form').submit(); return true; })()`,
  );
  const signedIn = await until(
    async () => String(await cdp.eval("location.pathname")) === "/account",
    25_000,
  );
  // AND THE COOKIE IS THE BROWSER'S OWN, AND THE BROWSER IS ASKED FOR IT: the account's session cookie is
  // `HttpOnly` (`apps/loom-account/src/http.ts` `cookie`), so no script on any page can read it - and CDP's
  // own cookie jar is not something this rig can plant (nothing here has a socket in the browser). The
  // account sets it on exactly one answer, the successful development login this form just made.
  const jar = await cdp.rpc("Network.getCookies", { urls: [ACCOUNT + "/account"] }) as {
    cookies?: { name: string; value: string; httpOnly?: boolean }[];
  };
  const session = (jar.cookies ?? []).find((one) => one.name === "loom_acct");
  expect(
    signedIn && session !== undefined && session.httpOnly === true,
    "AND IT IS SIGNED IN: the account's own form set its HttpOnly session cookie in THIS BROWSER, and the browser is on the account page",
    "path=/account, jar=" +
      JSON.stringify(
        (jar.cookies ?? []).map((one) => one.name + (one.httpOnly ? " (HttpOnly)" : "")),
      ),
  );
  // ---- 9b. THE PRESS: THE MACHINE'S OWN CONNECT FORM, SUBMITTED BY THE BROWSER ------------------------
  const connect = `form[action="/account/devices/${ID}/use"]`;
  const hasForm = await until(
    async () =>
      String(
        await cdp.eval(
          `(function(){ return document.querySelector(${
            JSON.stringify(connect)
          }) ? 'there' : 'no'; })()`,
        ),
      ) === "there",
    20_000,
  );
  expect(
    hasForm,
    "AND THE MACHINE'S ROW IS ON IT, with the ONE PRESS this whole flow starts from",
    connect,
  );
  await cdp.eval(
    `(function(){ document.querySelector(${
      JSON.stringify(connect)
    }).querySelector('button').click(); return true; })()`,
  );
  const landed = await until(
    async () => String((await faceNow()).path ?? "") === "/client/",
    30_000,
  );
  const atThePage = await faceNow();
  expect(
    landed && atThePage.form === true && atThePage.list === true && atThePage.oldPage === false,
    "THE BROWSER FOLLOWS THE ACCOUNT'S 303 TO THE RELAY'S ROOT, THE ROOT SENDS IT TO THE PAGE, AND THE PAGE IS THE NEW ONE",
    JSON.stringify({ path: atThePage.path, link: atThePage.link }),
  );
  expect(
    String(atThePage.search ?? "").startsWith("?ticket="),
    "and THE TICKET CAME WITH IT: the address the page is at carries the account's one-time ticket, which is how a credential is delivered at all",
    "location.search " + JSON.stringify(String(atThePage.search).slice(0, 24)) + "...",
  );
  // THE BROWSER'S OWN RECORD OF THE THREE HOPS, read as the browser reports them: a redirect's status arrives
  // on the NEXT request, as `redirectResponse`, which is why this folds that field and not a status.
  const asked = cdp.events.filter((event) => event.method === "Network.requestWillBeSent").map(
    (event) => {
      const request = event.params.request as { url?: string; method?: string };
      const redirect = event.params.redirectResponse as { status?: number } | undefined;
      return String(request.method) + " " + pathOf(String(request.url)) +
        (redirect === undefined ? "" : " (after " + redirect.status + ")");
    },
  );
  // (A path is what the browser's own event carries: the query string is not in it, which is why the ticket
  // is asserted from the page's OWN address above and not from this list.)
  expect(
    asked.includes("POST /account/devices/" + ID + "/use") &&
      asked.includes("GET / (after 303)") &&
      asked.includes("GET /client/ (after 307)"),
    "AND THE THREE HOPS ARE IN THE BROWSER'S OWN LOG: the form POST, the account's 303 TO THE RELAY'S ROOT, and the relay's 307 TO THE PAGE with the ticket on it",
    JSON.stringify(asked.filter((line) => line.includes("use") || line.includes("GET /"))),
  );

  // ---- 9c. THE CLAIM: THE PAGE SPENDS THE TICKET AT THE ACCOUNT, WITH NO SESSION OF ITS OWN -----------
  // THE CLAIM IS ONE CROSS-ORIGIN POST, so what follows waits for its OUTCOME rather than reading the tab in
  // the middle of it. The outcome is the tab's own storage - the ONE key the page reads - and a claim that
  // never lands leaves the page's own sentence on the screen, which is what the detail here quotes.
  const heldNow = async (): Promise<string> =>
    String(
      await cdp.eval(
        "(function(){ return sessionStorage.getItem('loom.client.lease') || ''; })()",
      ),
    );
  const stored = await until(async () => (await heldNow()) !== "", 25_000);
  const held = await heldNow();
  expect(
    stored && held.startsWith(CLIENT_PREFIX),
    "AND THE PAGE TURNED THE TICKET INTO A CREDENTIAL OF ITS OWN KIND: `sessionStorage['loom.client.lease']` holds a `loom-client.` lease",
    held === ""
      ? "nothing in the tab; the page says " + JSON.stringify(String((await faceNow()).link ?? ""))
      : held.slice(0, 44) + "... (" + held.length + " bytes)",
  );
  const verified = held === ""
    ? null
    : await verifyClientLease(LEASE_KEY.publicKeyB64, held, ID, Date.now());
  expect(
    verified !== null && verified.deviceId === ID && verified.account === USER,
    "AND THE RELAY'S OWN VERIFIER ACCEPTS IT: the credential the page holds is one THE ACCOUNT SIGNED, for THIS device and THE TEST ACCOUNT",
    JSON.stringify(verified),
  );
  const ticket = new URLSearchParams(String(atThePage.search)).get("ticket") ?? "";
  expect(
    ticket !== "" && held.includes(ticket) === false,
    "and the TICKET IS NOT WHAT WAS KEPT: it was spent on the exchange, and what the tab holds is the lease",
    "the ticket appears nowhere in what the tab holds",
  );
  const exchange = cdp.requests().filter((one) => one.path === "/client/ticket");
  expect(
    exchange.some((one) => one.method === "POST") &&
      exchange.some((one) => one.method === "OPTIONS"),
    "and THE PAGE MADE THE ACCOUNT'S OWN CALL, from its own origin: `POST /client/ticket` and the PREFLIGHT a cross-origin JSON body needs",
    JSON.stringify(exchange.map((one) => one.method + " " + one.path + " " + one.status)),
  );
  const accountSaid = (output["account"] ?? []).join("");
  expect(
    accountSaid.includes("phone credential minted") &&
      accountSaid.includes("phone lease issued ticket"),
    "THE ACCOUNT SERVICE'S OWN LOG LINES, in its own words: a phone was minted and its ticket was SPENT FOR A LEASE",
    (accountSaid.match(/account [a-z][a-z ]+/g) ?? []).slice(-5).join(" | "),
  );

  // ---- 10. WHAT THE CREDENTIAL BUYS, WHICH IS THE SAME CLAIM `new_page_check.ts` MAKES -----------------
  const dialled = await until(
    () =>
      Promise.resolve(
        cdp.sockets().some((socket) =>
          socket.url === "ws://127.0.0.1:" + PORT + "/client/ws" && socket.status === 101
        ),
      ),
    30_000,
  );
  const sockets = cdp.sockets();
  expect(
    dialled,
    "IT HOLDS ITS CREDENTIAL AND DIALS: ONE socket at /client/ws ON ITS OWN ORIGIN, and THE RELAY ADMITS IT (101)",
    JSON.stringify(sockets.map((socket) => socket.url + " -> " + socket.status)),
  );
  expect(
    String(sockets[0]?.offered ?? "").includes(held),
    "and the credential offered on that handshake IS the one the account signed - the ticket became a connection",
    String(sockets[0]?.offered ?? "").slice(0, 60) + "...",
  );
  expect(
    sockets[0]?.origin === BASE,
    "and the handshake's Origin is the page's OWN name: one origin, no proxy, nothing to carry it",
    "Origin: " + String(sockets[0]?.origin ?? ""),
  );
  const drew = await until(
    async () => String((await faceNow()).provider ?? "").includes("rig/model-1"),
    25_000,
  );
  const livePage = await faceNow();
  expect(
    drew,
    "AND THE SNAPSHOT IS DRAWN: the model line says what the machine answered, down the one socket",
    JSON.stringify(livePage.provider),
  );
  expect(
    livePage.leaseShown === false,
    "and the page's own reading of the credential it holds says LIVE: no banner, and the socket is up",
    "leaseShown=" + String(livePage.leaseShown) + " link=" + JSON.stringify(livePage.link),
  );
  const emptyStore = storeNow();
  expect(
    (await rowsNow()).length === 0 && emptyStore.length === 0 && livePage.emptyShown === true,
    "and GET /sessions is DRAWN too: the machine holds no session, the page draws no row and says so",
    "rows=" + JSON.stringify(await rowsNow()) + " the machine's own list=" + emptyStore.length,
  );
  const streamed = cdp.requests().filter((one) =>
    one.path === "/sessions" || one.path === "/provider"
  );
  expect(
    streamed.length === 0,
    "and NOT ONE REQUEST FOR EITHER IS IN THE BROWSER'S OWN NETWORK LOG: both reads are streams over the one socket",
    JSON.stringify(cdp.requests().map((one) => one.method + " " + one.path + " " + one.status)),
  );
  // THE ONE ACTION, as a real click on the real button.
  const TEXT = "opened by the credential check";
  await cdp.eval(
    `(function(){ document.getElementById('text').value = ${
      JSON.stringify(TEXT)
    }; document.getElementById('start').click(); return true; })()`,
  );
  const answered = await until(
    async () => (await rowsNow()).length > 0 || String((await faceNow()).error ?? "").length > 0,
    45_000,
  );
  const made = storeNow();
  expect(
    answered && String((await faceNow()).error ?? "") === "" && made.length === 1,
    "AND THE ONE ACTION WAS ANSWERED BY THE FAR END: the machine's own store holds ONE session, and the page shows no error",
    "store=" + JSON.stringify(made.map((one) => one.id + " " + JSON.stringify(one.name))),
  );
  expect(
    (await rowsNow())[0] === made[0]?.name,
    "and THE DOM DRAWS WHAT THE FAR END GAVE IT: the row IS the name the machine's own store holds",
    JSON.stringify(await rowsNow()) + " vs the machine's " + JSON.stringify(made[0]?.name),
  );
  // AND NOTHING ON A CLOCK: four seconds of a connected page is several of its own ticks.
  const beforeAsks = cdp.requests().length;
  const beforeSockets = cdp.sockets().length;
  await sleep(4000);
  expect(
    cdp.requests().length === beforeAsks && cdp.sockets().length === beforeSockets,
    "AND IT ASKS NOTHING ON A CLOCK: four seconds of a connected page, longer than several of its own ticks, and not one request and not one socket",
    (cdp.requests().length - beforeAsks) + " requests, " + (cdp.sockets().length - beforeSockets) +
      " sockets",
  );
  expect(
    Number((livePage.probe as { intervals?: number } | null)?.intervals ?? -1) === 0,
    "and NO INTERVAL WAS EVER ARMED in the whole document (instrumented before its own bytes ran)",
    JSON.stringify((await faceNow()).probe),
  );
  expect(
    refusalsSeen() === 0,
    "and THE RELAY NEVER REFUSED THIS CLIENT: not one `refused NOT_ENTITLED` in its own log",
    ((output["wrangler"] ?? []).join("").match(/refused [A-Z_]+/g) ?? []).slice(-3).join(" | ") ||
      "the relay refused nothing",
  );

  // ---- 11. WHAT A PERSON CAN LOOK AT, AND WHAT THE THREE SERVICES SAID ---------------------------------
  await cdp.shot(SHOT);
  pass("the screenshot a person can look at", SHOT);
  pass("what the page says about itself, at the end", JSON.stringify(await faceNow()));
  pass(
    "the exchange the PAGE made, in the browser's own words",
    JSON.stringify(cdp.requests().filter((one) => one.path === "/client/ticket")),
  );
  pass(
    "and the account's log, for what it did for this browser",
    (accountSaid.match(/account [a-z][a-z ]+/g) ?? []).slice(-6).join(" | ") ||
      "the account printed nothing this rig recognised",
  );

  console.log(
    failures === 0
      ? "\nCREDENTIAL CHECK: " + checked + " checks, all passed"
      : "\nCREDENTIAL CHECK: " + checked + " checks, " + failures + " FAILED",
  );
} catch (err) {
  failures++;
  console.log("FAIL the run itself - " + (err instanceof Error ? err.message : String(err)));
  for (const [what, lines] of Object.entries(output)) {
    console.log("--- " + what + " ---\n" + lines.join("").slice(-1500));
  }
} finally {
  if (KEEP) {
    console.log(
      "KEPT RUNNING (--keep): page " + BASE + "/client/ (root " + BASE +
        "/ redirects to it), account " +
        ACCOUNT + ", loomd " + LOOMD_PORT + ", HOME " + HOME + ", workdir " + WORK,
    );
  } else {
    await reap();
  }
}
if (failures > 0) Deno.exit(1);
