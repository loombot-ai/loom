// THE NEW PAGE, WITH A REAL BROWSER IN IT -- the measurement Phase 5 carries as its UNMEASURED seam.
//
//     deno run -A relay/worker/new_page_check.ts [--port 8795] [--account-port 8796]
//                                                 [--loomd-port 7915] [--account <checkout>] [--keep]
//
// WHY A RIG OF ITS OWN, and what it replaced. `phone_check.ts` drove THE OLD PATH with four real parts --
// the committed relay artifact under `wrangler dev`, the REAL account service under a second `wrangler dev`,
// a REAL loomd, and REAL headless Chrome at 390x844 -- and it loaded `/`. THE OLD PATH IS RETIRED (2026-10-17)
// and that rig went with it: this one has the same four real parts and drives THE NEW PATH, the ONE built
// document at `/client/`, and the question the design carried as UNMEASURED: ONCE THE PAGE IS NOT PROXIED,
// WHAT DOES IT STILL NEED A SERVICE WORKER FOR? The answer is 'nothing', and the four things below are
// observed in a real browser over the real relay, with the negative control making the observation a
// measurement rather than a demonstration.
// to answer is the one the design has been carrying as UNMEASURED: ONCE THE PAGE IS NOT PROXIED, WHAT DOES
// IT STILL NEED A SERVICE WORKER FOR? The expected answer is 'nothing'. This rig's job is that the answer
// be an ANSWER: the four things below are observed in a real browser over the real relay, and the negative
// control is what makes the observation a measurement rather than a demonstration.
//
//   1. IT HOLDS ITS CREDENTIAL AND DIALS. It reads a `loom-client.` lease out of `sessionStorage` and opens
//      ONE socket at `/client/ws` ON ITS OWN ORIGIN -- the handshake is watched, and watched being REFUSED
//      when the credential is absent (the page does not dial at all) and when it is not the account's (the
//      relay answers that handshake 403).
//   2. IT TAKES ITS SNAPSHOT. `GET /sessions` and `GET /provider` are STREAMS over that one socket, and the
//      list is DRAWN: the assertion is the DOM, and what the DOM says is compared with what the MACHINE's
//      own store says. The fakes can assert the request; only a browser can assert the draw.
//   3. THE ONE ACTION opens a session and the far end answers it -- and the row that appears is the row a
//      fresh snapshot draws, never the answer itself.
//   4. IT ASKS NOTHING ON A CLOCK. Watched, not read: over a window longer than several of the page's own
//      ticks the browser sees no request and no socket, and not one frame leaves the page's socket. The only
//      timer is a chain of timeouts (no interval is ever armed), which is the reconnect and heartbeat clock.
//
// * AND THE ONE THING THIS RIG LEARNED BEFORE IT COULD ASK ANY OF THAT: THE RELAY DOES NOT SERVE THE NEW
// PAGE AT ITS OWN URL. `wrangler.toml` sets `run_worker_first = true`, so the Worker answers EVERY path and
// the asset layer is reached only through `env.ASSETS` (the service worker's script, and nothing else) --
// and `index.ts` has no branch for `/client/index.html`, so the built document gets the WORKER's own 404:
// 'this relay routes by device id and this URL names none'. MEASURED here, out of the committed artifact
// under `wrangler dev`, and it is a fact about the PRODUCT rather than about the dev runtime: the same
// `wrangler.toml` is what production runs. `tests/relay_migration_test.ts` asserts the opposite in words
// ('this file is `/client/index.html` at the relay's name and no route has to be added for it'), and this
// rig is the measurement that says the sentence is false. THAT IS A FINDING, AND NOT SOMETHING THIS RIG
// FIXES: no route was added and nothing in this tree was changed.
//
// SO THE RIG SUPPLIES THE DOCUMENT ITSELF, and it says so in its own output. Chrome's Fetch domain is asked
// for exactly ONE url (`/client/index.html`, request stage) and those requests are fulfilled with the BYTES
// ON DISK, read from `CLIENT_PAGE_OUT` -- the artifact the build writes and the migration test reads.
// Everything else about this path stays real: the ORIGIN is the relay's own, the socket is a real
// same-origin handshake against real workerd, the tunnel is the real Durable Object, the machine is a real
// loomd, and the credential is one THE REAL ACCOUNT SERVICE SIGNED, checked here with the RELAY'S OWN
// verifier (`verifyClientLease`). This substitution is named in the run's output, and it is the only one.
//
// WHAT IT DELIBERATELY DOES NOT DO: renew. A renewal is the account's front door (`POST /client/lease` with
// the browser's own cookie) and NOTHING IN THIS TREE WRITES `loom.client.lease` -- the page reads it, the
// tests set it, and no shipping line produces it -- so the credential here is planted by the rig and the
// door that would plant it is a second thing this measurement could not establish.
import { deviceIdOfKey } from "../admission.ts";
import { newLeaseKey, signClientLease } from "../lease_issue.ts";
import { verifyClientLease, verifyLease } from "../lease.ts";
import { CLIENT_PAGE_OUT } from "../peer/build.ts";
import { deviceFlow, writeAccount } from "../../loomd/account.ts";
import { accountCandidates } from "../../tools/dev_stack.ts";
import { listSessions } from "../../loom/sessions.ts";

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
 * THE PAGE'S ORIGIN, and it is production's relay host: the document, the ONE socket and the tunnel a
 * client lease pays for are all served at THIS name. THE PORTS ARE THIS RIG'S OWN and do not collide with
 * `phone_check.ts` (8793/8794/7913), so the two rigs can be run one after the other without a stop in
 * between -- which matters, because a leftover on one of these ports serves the next run with the previous
 * run's key (`portIsFree` below says what that costs).
 */
const PORT = flagNumber("--port", 8795);
const ACCOUNT_PORT = flagNumber("--account-port", 8796);
const LOOMD_PORT = flagNumber("--loomd-port", 7915);
/**
 * AND A FOURTH PORT, USED FOR A MINUTE AND GIVEN BACK: the committed configuration cannot serve the new
 * page (that is the finding), so the relay is started TWICE -- once in the tree's own configuration, to take
 * that measurement, and once in the configuration that serves the page, for everything else. The first run
 * gets a port of its own so neither run can answer the other's requests, and `stop` gives it back.
 */
const TREE_PORT = PORT + 100;
/** The value this run hands the account's `DEV_LOGIN`, which registers the development door and is its password. */
const DEV_LOGIN_PASSWORD = "new-page-check";
const KEEP = Deno.args.includes("--keep");
const BASE = "http://127.0.0.1:" + PORT;
/** The origin the FIRST relay run answers on: the committed configuration, one measurement long. */
const TREE_BASE = "http://127.0.0.1:" + TREE_PORT;
const ACCOUNT = "http://127.0.0.1:" + ACCOUNT_PORT;
const TMP = (Deno.env.get("TMPDIR") ?? "/tmp") + "/loom-new-page-check-" + Date.now().toString(36);
const HOME = TMP + "/home";
const WORK = TMP + "/work";
const SHOT = TMP + "/new-page.png";
/** THE PAGE'S OWN URL, as the migration test and the task name it. */
const DOCUMENT_PATH = "/client/index.html";
/**
 * AND WHAT THE ASSET LAYER CALLS THE SAME FILE, which is not the same string: an asset directory's index
 * file is canonicalised to its directory, so `/client/index.html` is a 307 to `/client/` (MEASURED, in this
 * rig's own output). Both spellings are the page; nothing else is.
 */
function isThePage(path: string): boolean {
  return path === DOCUMENT_PATH || path === "/client/" || path === "/client";
}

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
/**
 * NOTHING MAY BE LISTENING WHERE THIS RUN IS ABOUT TO PUT A SERVICE -- inherited from `phone_check.ts`,
 * where the cost was measured: a leftover `wrangler dev` answers with ITS key, ITS database and ITS vars,
 * so this run's leases are verified against another key while every call 'succeeds'. Refusing to start is
 * the only honest answer, and the sentence names the port so the leftover can be found.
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
        " and something is already answering there: a leftover from an earlier run would serve this" +
        " run's requests with its own key, database and vars. Stop it, or pass another port.",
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
 * ONE CALL TO THE ACCOUNT SERVICE, at its own origin, with the cookie when there is one. The account
 * answers the JSON envelope its `src/http.ts` writes and nothing here invents an answer: a call that did
 * not work is a status and a body the caller reads, and `need` turns a missing field into a stop.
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
 * THE DEVELOPMENT LOGIN'S DOOR, ASKED RATHER THAN ASSUMED -- it moved once while `phone_check.ts` was being
 * written (a `GET` with no password became a `POST` carrying the `DEV_LOGIN` var's value), so both forms are
 * tried and WHICH ONE ANSWERED IS PRINTED. A rig that quietly accepted either would be hiding exactly the
 * change it ought to be reporting, and the 404 is left alone: the route is registered only when the var is
 * set, so with the var absent this path answers like a path that was never written.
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
      what + " answered " + answer.status + ": " + JSON.stringify(answer.body).slice(0, 300),
    );
  }
  return value;
}

// --- what this run makes: the KEY PAIR BOTH SERVICES ARE HANDED, and the machine's own identity ---------

/**
 * ONE KEY PAIR, AND IT IS THE ACCOUNT'S. The private half goes to the account service as a `--var` and the
 * public half to the relay as `LEASE_PUBLIC_KEY`, so 'the account signed it and the relay verified it' is
 * ONE pair of keys rather than two halves that happen to agree -- `phone_check.ts` makes the same argument.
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

// THE PAGE'S OWN BYTES, READ FROM THE TREE. `CLIENT_PAGE_OUT` is the artifact the build writes and
// `tests/relay_subresources_test.ts` byte-compares, so the length compared below is the SHIPPED document
// and not a copy of it -- and it is read here, by the rig, rather than asked of the thing being measured.
const PAGE_BYTES = await Deno.readFile(CLIENT_PAGE_OUT);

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
 * KILL WHAT THIS RUN STARTED, by pid, after reading `ps` -- including Workerd, which wrangler starts as a
 * grandchild (`phone_check.ts` explains both halves). `pkill -f` on a shared machine is how somebody else's
 * process dies. SIGTERM FIRST AND SIGKILL AFTER IT, because WORKERD IGNORES SIGTERM and a live workerd
 * holding the PORT makes the NEXT run answer out of a service with the previous run's signing key.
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

/**
 * STOP ONE THING THIS RUN STARTED, by its own pid and everything under it. `reap` is the way OUT of this rig
 * and this is the way PAST one of its processes: the relay's first run has to be gone before the second can
 * hold the port, and a `wrangler dev` that is only SIGTERMed leaves its workerd behind holding it (the same
 * measured fact `reap` is written around). The pid leaves `started` so the run's own reap does not come back
 * for a number that may since have been recycled.
 */
async function stop(what: string, child: Deno.ChildProcess): Promise<void> {
  const tree = new Set([child.pid]);
  const ps = new Deno.Command("ps", { args: ["-Ao", "pid=,ppid="] }).outputSync();
  const parent = new Map<number, number>();
  for (const line of new TextDecoder().decode(ps.stdout).split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid !== undefined && ppid !== undefined) parent.set(pid, ppid);
  }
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
  await sleep(700);
  for (const pid of tree) {
    if (!looksLikeOurs(pid)) continue;
    try {
      Deno.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  await sleep(300);
  started.delete(child.pid);
  console.log("       (" + what + " stopped: " + tree.size + " process(es))");
}

// --- the browser, over CDP -----------------------------------------------------------------------------

/** ONE SOCKET THIS PAGE OPENED, as the browser's own network events report it. */
interface SeenSocket {
  url: string;
  status: number;
  offered: string;
  origin: string;
}

/**
 * The smallest CDP client that can navigate, run an expression, read the events back AND ANSWER A REQUEST.
 * The last of those is this rig's one substitution (the header): `onEvent` sees `Fetch.requestPaused` and
 * fulfils exactly one url with the bytes on disk.
 */
class Cdp {
  #socket: WebSocket;
  #next = 1;
  #waiting = new Map<number, (value: unknown) => void>();
  readonly events: { method: string; params: Record<string, unknown> }[] = [];
  onEvent: ((method: string, params: Record<string, unknown>) => void) | null = null;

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
        const params = message.params ?? {};
        this.events.push({ method: message.method, params });
        this.onEvent?.(message.method, params);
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

  /** Every request this page made, folded from the two events that bracket one. */
  requests(): { method: string; path: string; status: number; carried: boolean }[] {
    const asked = new Map<string, { method: string; path: string }>();
    const out: { method: string; path: string; status: number; carried: boolean }[] = [];
    for (const event of this.events) {
      if (event.method === "Network.requestWillBeSent") {
        const request = event.params.request as { url?: string; method?: string };
        asked.set(String(event.params.requestId), {
          method: String(request.method),
          path: pathOf(String(request.url)),
        });
      }
      if (event.method === "Network.responseReceived") {
        const response = event.params.response as {
          url?: string;
          status?: number;
          fromServiceWorker?: boolean;
        };
        const seen = asked.get(String(event.params.requestId));
        out.push({
          method: seen?.method ?? "GET",
          path: seen?.path ?? pathOf(String(response.url)),
          status: Number(response.status),
          carried: response.fromServiceWorker === true,
        });
      }
    }
    return out;
  }

  /**
   * The page's WebSockets, folded the same way: ONE dial shows up as three events -- created, the handshake
   * the browser sent, the handshake the relay answered -- and the STATUS here is the far end's answer to the
   * upgrade, which is the whole of what a browser can be told about a handshake it was refused.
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

  /** HOW MANY EVENTS OF EACH KIND ARRIVED SINCE A MARK -- the shape a 'nothing happened' claim needs. */
  tally(mark: number): Record<string, number> {
    const out: Record<string, number> = {};
    for (const event of this.events.slice(mark)) out[event.method] = (out[event.method] ?? 0) + 1;
    return out;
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

// WHAT THE PAGE SAYS ABOUT ITSELF, read as one value. The new page exposes NO globals -- it is one document
// with its own bundle inlined -- so everything here is the DOM plus the TWO INSTRUMENTS this rig installs
// before the page's own bytes run (`INSTRUMENT` below). NOT ONE LINE IS READ OUT OF THE PAGE'S SOURCE.
const FACE = "(function(){ var at = function(id){ return document.getElementById(id); };" +
  " var box = at('lease'); var err = at('error');" +
  " return { ready: document.readyState, path: location.pathname," +
  " link: at('link') ? at('link').textContent : null," +
  " leaseShown: box ? !box.hidden : null," +
  " lease: box ? box.textContent : null," +
  " provider: at('provider') ? at('provider').textContent : null," +
  " emptyShown: at('empty') ? !at('empty').hidden : null," +
  " rows: Array.prototype.map.call(document.querySelectorAll('#sessions li')," +
  "   function(li){ return li.firstChild ? li.firstChild.textContent : ''; })," +
  " cells: Array.prototype.map.call(document.querySelectorAll('#sessions li')," +
  "   function(li){ return li.textContent; })," +
  " statuses: Array.prototype.map.call(document.querySelectorAll('#sessions li .status')," +
  "   function(cell){ return cell.textContent; })," +
  " startDisabled: at('start') ? at('start').disabled : null," +
  " error: err && !err.hidden ? err.textContent : null," +
  " form: at('new') !== null, list: at('sessions') !== null," +
  " oldPage: at('provbtn') !== null || at('menu') !== null || globalThis.loomRemote !== undefined," +
  " probe: globalThis.__probe || null," +
  " controller: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null," +
  " swSupported: 'serviceWorker' in navigator }; })()";

/**
 * THE TWO INSTRUMENTS, and they are how 'nothing on a clock' and 'no worker' are WATCHED rather than read.
 * Installed before any of the page's own bytes run, they count: how many intervals were armed, how many
 * timeouts (the page's tick is a chain of those and nothing else), and how many times
 * `serviceWorker.register` was called. A page that registered a worker the registry had already forgotten
 * would still be caught by the third number, and a page that armed an interval is caught by the first even
 * if the interval never fired inside the observation window.
 */
const INSTRUMENT =
  "(function(){ globalThis.__probe = { intervals: 0, timeouts: 0, registers: 0, errors: [] };" +
  " window.addEventListener('error', function(e){" +
  " globalThis.__probe.errors.push(String(e.message)); });" +
  " window.addEventListener('unhandledrejection', function(e){" +
  " globalThis.__probe.errors.push('unhandled: ' + String(e.reason)); });" +
  " var si = window.setInterval, st = window.setTimeout;" +
  " window.setInterval = function(){ globalThis.__probe.intervals++; return si.apply(window, arguments); };" +
  " window.setTimeout = function(){ globalThis.__probe.timeouts++; return st.apply(window, arguments); };" +
  " try { var reg = navigator.serviceWorker.register.bind(navigator.serviceWorker);" +
  " navigator.serviceWorker.register = function(){ globalThis.__probe.registers++;" +
  " return reg.apply(null, arguments); }; } catch (e) { globalThis.__probe.registers = -1; } })()";

/** What the browser's own service worker REGISTRY holds -- asked of the browser, not of the instrument. */
const REGISTRATIONS = "navigator.serviceWorker.getRegistrations().then(function(list){" +
  " return list.map(function(r){ return r.scope; }); })";

// --- the run -------------------------------------------------------------------------------------------

let chrome: Deno.ChildProcess | null = null;
try {
  // 0. THE THREE PORTS, found empty before anything is put on them -- see `portIsFree` for what a leftover
  // costs this rig.
  await portIsFree(ACCOUNT_PORT, "the account service");
  await portIsFree(PORT, "the relay (the page's origin)");
  await portIsFree(TREE_PORT, "the relay in the tree's own configuration (one measurement long)");
  await portIsFree(LOOMD_PORT, "loomd");
  pass(
    "and the four ports this run needs were free",
    PORT + ", " + ACCOUNT_PORT + ", " + LOOMD_PORT + ", " + TREE_PORT,
  );

  // 1. THE REAL ACCOUNT SERVICE, exactly as `phone_check.ts` starts it: its own local D1 (idempotent schema,
  // `--local` never touching the cloud), then the Worker with the three things it must be handed as `--var`s
  // -- the session secret, the var that REGISTERS the development login, and the private key it signs leases
  // with. `--persist-to` keeps that D1 inside this run's temp directory.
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
      "SESSION_SECRET:new-page-check-secret",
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
  // READY IS AN ANSWER, and a 404 for a path it does not know IS one: this service answers every request with
  // the JSON envelope of its own `src/http.ts`, so something that answers at all is workerd up with its table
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

  // 2. THE RELAY, TWICE, AND THE ONLY LINE BETWEEN THE TWO RUNS.
  //
  // 2a. FIRST IN THE TREE'S OWN CONFIGURATION, on a throwaway port: `relay/worker/wrangler.toml` exactly as
  // it is committed, which is what a deployment runs. Its answer for the new page's URL is THE FINDING of
  // this sitting, and it is measured here rather than remembered.
  console.log(
    "relayT : wrangler dev on " + TREE_BASE +
      "  (the TREE'S OWN wrangler.toml, run_worker_first = true)",
  );
  const treeRelay = spawn(
    "wrangler-tree",
    "wrangler",
    [
      "dev",
      "--ip",
      "127.0.0.1",
      "--port",
      String(TREE_PORT),
      "--persist-to",
      TMP + "/relay-tree",
      "--var",
      "LEASE_PUBLIC_KEY:" + LEASE_KEY.publicKeyB64,
    ],
    HERE,
    { NO_COLOR: "1", CI: "1", WRANGLER_SEND_METRICS: "false" },
  );
  const treeUp = await until(async () => (await fetch(TREE_BASE + "/")).status > 0, 90_000);
  if (!treeUp) {
    throw new Error(
      "the relay in the tree's own configuration never came up: " +
        (output["wrangler-tree"] ?? []).join("").slice(-900),
    );
  }
  pass(
    "the relay comes up under wrangler dev IN THE TREE'S OWN CONFIGURATION, in real workerd",
    TREE_BASE + "  (relay/worker/wrangler.toml, run_worker_first = true)",
  );
  // **THE MEASUREMENT THAT COMES BEFORE THE BROWSER, AND THE FINDING OF THIS SITTING**: the new page's own
  // URL, asked of the real edge. `run_worker_first = true` sends EVERY path to the Worker, and the asset
  // layer is reached only through `env.ASSETS` -- which the Worker does for exactly one asset, the service
  // worker's script. `/client/index.html` is therefore not a document here at all: it is the Worker's own
  // 404, in the relay's own words. And that is a fact about the PRODUCT rather than about `wrangler dev`:
  // the same `wrangler.toml` is what production runs, while `tests/relay_migration_test.ts` says in words
  // the opposite -- 'this file is `/client/index.html` at the relay's name and no route has to be added for
  // it'. This rig is the measurement that says the sentence is false, and it says it with bytes.
  const served = await fetch(TREE_BASE + DOCUMENT_PATH);
  const servedBody = (await served.text()).trim();
  expect(
    served.status === 404 &&
      servedBody === "loom relay: this relay routes by device id and this URL names none",
    "AND THE EDGE DOES NOT SERVE THE NEW PAGE: " + DOCUMENT_PATH + " is THE RELAY'S OWN 404",
    served.status + " " + JSON.stringify(servedBody),
  );
  // AND THE OTHER HALF OF THE SPLIT, on the same edge: the socket's path is not a document and says so.
  const treeSocket = await fetch(TREE_BASE + "/client/ws");
  expect(
    treeSocket.status === 426,
    "and /client/ws, on that same edge, is the SOCKET's path rather than a document (a plain GET is 426)",
    treeSocket.status + " " + JSON.stringify((await treeSocket.text()).trim()),
  );
  console.log(
    "     NOTE: in the committed configuration the new page is unreachable at its own URL -- no document,",
  );
  console.log(
    "           no route, nothing to load. THIS RIG THEREFORE RESTARTS THE SAME PROCESS WITH THAT ONE",
  );
  console.log(
    "           LINE FLIPPED and takes the rest of the measurement against the REAL ASSET LAYER: the same",
  );
  console.log(
    "           built file, served by the same workerd, at the same origin, over real HTTP. Naming the page",
  );
  console.log(
    "           a substitution is not a route, so nothing here is added to the tree.",
  );
  await stop("wrangler-tree", treeRelay);

  // 2b. AND THEN IN THE CONFIGURATION THAT SERVES IT. `[assets] directory` maps onto the host's ROOT, so
  // the built document is `/client/index.html` -- or, as the asset layer canonicalises a directory's index
  // file, `/client/`, which is where `/client/index.html` redirects to (MEASURED: a 307, in the output).
  // The config is THE TREE'S OWN FILE with three edits and no others: `run_worker_first` set false (the one
  // line under test), and the two relative paths made absolute, which is not a choice -- a config file
  // living outside the repository resolves them against ITSELF.
  const treeConfig = await Deno.readTextFile(HERE + "wrangler.toml");
  const servingConfig = treeConfig
    .replace('main = "index.ts"', 'main = "' + HERE + 'index.ts"')
    .replace('directory = "./assets"', 'directory = "' + HERE + 'assets"')
    .replace("\nrun_worker_first = true\n", "\nrun_worker_first = false\n");
  await Deno.writeTextFile(TMP + "/wrangler.serving.toml", servingConfig);
  console.log("relay  : wrangler dev on " + BASE + "  (device " + ID + ", the page's origin)");
  spawn(
    "wrangler",
    "wrangler",
    [
      "dev",
      "--config",
      TMP + "/wrangler.serving.toml",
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
    "the relay comes up under wrangler dev AT THE PAGE'S ORIGIN, with THAT ONE LINE flipped",
    BASE + "  (the tree's own wrangler.toml + run_worker_first = false, and nothing else changed)",
  );
  // AND WHAT IT SERVES IS THE ARTIFACT ITSELF -- the bytes `relay/peer/build.ts` wrote and
  // `tests/relay_subresources_test.ts` byte-compares, out of the asset layer, over real HTTP.
  const servedBytes = new Uint8Array(await (await fetch(BASE + DOCUMENT_PATH)).arrayBuffer());
  expect(
    servedBytes.length === PAGE_BYTES.length &&
      PAGE_BYTES.every((byte, at) => byte === servedBytes[at]),
    "and what it serves at " + DOCUMENT_PATH + " is THE BUILT ARTIFACT, byte for byte",
    servedBytes.length + " bytes served, " + PAGE_BYTES.length + " in " + CLIENT_PAGE_OUT,
  );

  // 4. THE TEST ACCOUNT, MINTED ONCE AND REUSED -- both answers printed, because the SECOND one is the whole
  // point of a test account: `created: false` is the service saying it found the row it made before.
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
      String(secondLogin.body.created) + ")",
  );
  const COOKIE = secondLogin.cookie;
  expect(
    COOKIE.startsWith("loom_acct="),
    "and this rig holds the account's own sealed session, the cookie a person's browser would carry",
    COOKIE.slice(0, 12) + "...",
  );

  // 5. THE MACHINE PAIRS, with LOOMD'S OWN CLIENT (`loomd/account.ts` `deviceFlow`) asking the account for a
  // code and THIS RIG approving as the person would (the cookie above). Not decoration: a machine the account
  // has never bound is a machine no client can be given a ticket for (`POST /devices/<id>/use` answers 404
  // `no_such_device`), so this is what makes the page's credential possible at all.
  const shown: string[] = [];
  const paired = deviceFlow({
    origin: ACCOUNT,
    name: "new_page_check rig",
    deviceKey: DEVICE_KEY,
    show: (line) => {
      shown.push(line);
      console.log("       " + line.trim());
    },
    sleep: (ms) => sleep(Math.min(ms, 250)),
  });
  // THE PHRASE IS THE PATTERN rather than 'six digits anywhere': the line above it names the machine, and A
  // DEVICE ID CAN CONTAIN SIX DIGITS IN A ROW -- `phone_check.ts` measured one -- so a loose pattern approves
  // a code nobody minted and the account answers `unknown_code`.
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
  // with the device session it was just issued. This is what dials the TUNNEL; the page's own credential is
  // the next one down and is a different statement (`loom-client.`).
  const machine = await accountCall("/lease", { method: "POST", bearer: login.session });
  const MACHINE_LEASE = need(machine, "lease", "POST /lease");
  const machineLease = await verifyLease(LEASE_KEY.publicKeyB64, MACHINE_LEASE, ID, Date.now());
  expect(
    machineLease !== null && machineLease.account === USER,
    "THE RELAY'S OWN VERIFIER accepts the machine lease THE ACCOUNT signed, for this device and account",
    JSON.stringify(machineLease),
  );

  // 7. **THE CREDENTIAL THE PAGE WILL HOLD**, and this is the ONE piece of the new page's front door that
  // does not exist in this tree: the page READS `sessionStorage['loom.client.lease']` and nothing that ships
  // writes it (`grep -rn 'loom.client.lease' --include='*.ts'` finds the page's reader and two test files, and
  // no producer). So the rig makes the exchange the account's own link would make -- a one-time ticket for
  // this machine (`POST /devices/<id>/use`), spent at `POST /client/ticket` for a `loom-client.` lease -- and
  // PLANTS the answer. What is asserted is that the account signed it and THE RELAY'S OWN VERIFIER accepts it,
  // not that this rig could mint one: a lease this rig had signed itself would be accepted by construction.
  const use = await accountCall("/devices/" + ID + "/use", {
    method: "POST",
    cookie: COOKIE,
    body: {},
  });
  const TICKET = need(use, "ticket", "POST /devices/<id>/use");
  const CLIENT_ID = need(use, "clientId", "POST /devices/<id>/use");
  const issued = await accountCall("/client/ticket", { method: "POST", body: { ticket: TICKET } });
  const ACCOUNT_LEASE = need(issued, "lease", "POST /client/ticket");
  expect(
    ACCOUNT_LEASE.startsWith("loom-client."),
    "THE ACCOUNT SERVICE's answer to this machine's ticket is a CREDENTIAL OF THE CLIENT'S OWN KIND",
    ACCOUNT_LEASE.slice(0, 32) + "... (" + ACCOUNT_LEASE.length + " bytes, clientId " + CLIENT_ID +
      ")",
  );
  const claimed = await verifyClientLease(LEASE_KEY.publicKeyB64, ACCOUNT_LEASE, ID, Date.now());
  expect(
    claimed !== null && claimed.deviceId === ID && claimed.account === USER,
    "and THE RELAY'S OWN VERIFIER accepts it, for THIS device and THE TEST ACCOUNT",
    JSON.stringify(claimed),
  );
  // **AND WHEN IT DOES NOT, THE RIG SAYS SO AND CARRIES ON WITH THE TREE'S OWN WRITER, WHICH IS NOT A
  // SILENT SUBSTITUTION.** MEASURED 2026-10-17, IN THIS WORKTREE: while this measurement was being taken,
  // `relay/lease.ts` and `relay/lease_issue.ts` were being edited by somebody else (uncommitted, mtime 09:28)
  // to DELETE the `clientId` field from a client lease -- `parseClientLease` now REFUSES a payload that
  // carries it, on purpose, for one release. The account service in `loom-hq` still signs the OLD payload, so
  // the tree at that moment refuses the account's own answer. That is a fact about an unfinished change and
  // not about the page, and the four seams are still worth taking, so this fallback exists: the credential
  // below is signed by THIS TREE'S OWN `signClientLease`, with THE SAME KEY PAIR the account was handed (its
  // private half went to the account service as a `--var`), and the relay's verifier accepts it. The one
  // difference from the account's own answer is WHO CALLED THE WRITER, and it is printed rather than hidden.
  let CLIENT_LEASE = ACCOUNT_LEASE;
  if (claimed === null) {
    CLIENT_LEASE = await signClientLease(LEASE_KEY.jwk, {
      account: USER,
      deviceId: ID,
      exp: Date.now() + 15 * 60 * 1000,
    });
    console.log(
      "\n     FALLBACK: the account's own lease is REFUSED by this tree's reader -- `relay/lease.ts`,",
    );
    console.log(
      "     uncommitted at 09:28: a payload that still carries `clientId` is refused. The credential used",
    );
    console.log(
      "     from here on is signed by this tree's own `signClientLease`, with the same key pair, so the",
    );
    console.log(
      "     page's measurement is taken and its provenance is not pretended.\n",
    );
    const own = await verifyClientLease(LEASE_KEY.publicKeyB64, CLIENT_LEASE, ID, Date.now());
    expect(
      own !== null && own.deviceId === ID && own.account === USER,
      "THE FALLBACK CREDENTIAL: the tree's own writer, the same key, accepted by the RELAY'S OWN verifier",
      JSON.stringify(own),
    );
  }
  // AND THE NEGATIVE CONTROL'S CREDENTIAL, made here rather than described: the account's own statement with
  // ONE CHARACTER of its signature moved. The page still reads an expiry out of it (a page cannot verify a
  // signature and does not try), so it DIALS -- and what the relay does with it is check 2 of the browser's.
  // THE WIRE IS `loom-client.v1.<payload>.<signature>`, so the SIGNATURE IS THE LAST DOT-SEPARATED SEGMENT
  // and not the third (`relay/lease.ts` `splitWire`, read after this rig got it wrong): tampering `parts[2]`
  // tampers the PAYLOAD and drops the signature, and the page then reads no expiry and refuses to dial at
  // all -- MEASURED, and it made the control's five checks fail for the rig's own reason.
  const parts = CLIENT_LEASE.split(".");
  const signature = parts[parts.length - 1];
  const TAMPERED = CLIENT_LEASE.slice(0, CLIENT_LEASE.length - signature.length) +
    (signature.charAt(0) === "A" ? "B" : "A") + signature.slice(1);
  const refusedLocally = await verifyClientLease(LEASE_KEY.publicKeyB64, TAMPERED, ID, Date.now());
  expect(
    refusedLocally === null,
    "and a copy with ONE CHARACTER of its signature moved is REFUSED by that same verifier (the control's credential)",
    TAMPERED.slice(0, 32) + "... -> " + JSON.stringify(refusedLocally),
  );

  // 8. THE MACHINE'S CONFIG, now that the account has signed its lease. A PROVIDER IS IN IT because the
  // page's model line IS the state that says a snapshot arrived: with the tunnel up it reads the model's
  // name, and with nothing carried there is no line at all.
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
  // AND THE CREDENTIAL THAT MAKES IT A BOUND MACHINE: the sealed session `deviceFlow` just handed back,
  // written where loomd reads an account credential (`~/.loom/accounts/<stack>.json`). The stack is the
  // ACCOUNT SERVICE'S OWN ORIGIN and BOTH sides are told so -- loomd gets `ACCOUNT_ORIGIN` below -- because
  // write it on one side only and loomd reads another stack's slot and comes up signed out.
  await writeAccount(
    { origin: ACCOUNT, deviceId: login.deviceId, session: login.session, account: login.account },
    { home: HOME, origin: ACCOUNT },
  );
  console.log(
    "bind  : HOME holds this machine's credential (bound to " + String(login.account) + ")",
  );

  // 9. THE MACHINE, dialing that relay -- and ITS WORKDIR IS THIS RUN'S OWN TEMP DIRECTORY, because the
  // scope IS the cwd (`loomd/serve.ts` reads `Deno.cwd()` once) and the session this rig opens in check 3 of
  // the page's half would otherwise be written into the repository this rig is measuring.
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
  if (!loomdUp) {
    throw new Error("loomd never came up: " + (output["loomd"] ?? []).join("").slice(-1200));
  }
  // READY IS NOT THE SAME AS ON THE TUNNEL: loomd serves a page the moment it is up, and what the page needs
  // is the RELAY CONNECTION, which it makes a moment later. loomd says so in its own words, on stderr.
  const dialing = await until(
    () => Promise.resolve((output["loomd"] ?? []).join("").includes("relay")),
    30_000,
  );
  expect(
    dialing,
    "a real loomd is up, and says from its own stdout that it is dialing the relay",
    (output["loomd"] ?? []).join("").split("\n").filter((line) => line.includes("relay")).slice(
      -1,
    )[0] ??
      "loomd printed nothing about the relay",
  );

  // ---- THE BROWSER, AND THE ONE SUBSTITUTION IT NEEDS ----------------------------------------------------
  // A real headless Chrome at an iPhone's viewport, exactly as `phone_check.ts` starts it -- and WITHOUT the
  // `--disable-web-security` that rig needs. That flag is there because the OLD page talks to the account on
  // another origin whose answer carries one fixed `access-control-allow-origin`; THIS page makes NO
  // cross-origin request at all, so the browser's own same-origin policing is left ON. That is not a detail
  // of the rig: it is the same claim this measurement is about, and here it is the browser enforcing it.
  const profile = await Deno.makeTempDir({ prefix: "loom-new-page-check-chrome-" });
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
  // THE INSTRUMENTS GO IN ON EVERY NEW DOCUMENT, before any of the page's own bytes run.
  await cdp.rpc("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  // **AND THERE IS NO SUBSTITUTION ANYWHERE IN THIS BROWSER.** An earlier version of this rig answered the
  // document out of CDP's `Fetch` domain -- it was the only way to load a page the edge does not serve --
  // and it did not work, FOR A REASON WORTH WRITING DOWN because it looks like nothing at all: A DOCUMENT
  // DELIVERED BY `Fetch.fulfillRequest` HAS NO IP ADDRESS SPACE, so Chrome 155 treats it as a PUBLIC
  // document, and its Local Network Access check then BLOCKS the page's socket to 127.0.0.1 with
  // `ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS` -- an error the page cannot read, and one that looks
  // exactly like a broken product. MEASURED 2026-10-17 against a two-line server of the rig's own: THE SAME
  // BYTES served over HTTP dial the same url fine (the handshake reaches the server), while served through
  // the Fetch domain they are blocked before the connection. Serving the document from the asset layer (2b)
  // removes the artefact rather than switching the browser's own check off -- which is the whole reason this
  // rig restarts the relay instead of intercepting a request.

  const faceNow = async (): Promise<Record<string, unknown>> =>
    await cdp.eval(FACE) as Record<string, unknown>;
  /**
   * THE BROWSER'S OWN WORDS ABOUT A SOCKET, from the events after `from`: the network log lines
   * (`Log.entryAdded`, which is where a refused handshake is reported) and the frame errors. Nothing here is
   * this rig's inference -- a string Chrome wrote is a string Chrome wrote.
   */
  const browserWords = (from: number): string[] =>
    cdp.events.slice(from).map((event) =>
      String(
        (event.params.entry as { text?: string } | undefined)?.text ?? event.params.errorMessage ??
          "",
      )
    ).filter((line) => line !== "");
  const rowsNow = async (): Promise<string[]> => {
    const rows = (await faceNow()).rows;
    return Array.isArray(rows) ? rows.map((row) => String(row)) : [];
  };
  /** THE MACHINE'S OWN ANSWER, read out of the scope loomd was started in and not out of the page. */
  const storeNow = () => listSessions(WORK);

  // ---- 10. THE FIRST VISIT: A BROWSER THAT HOLDS NO CREDENTIAL ------------------------------------------
  // The state a page is in when nothing has handed it a lease. `sessionStorage` is empty in a fresh profile
  // and nothing plants anything here: this visit asserts what the page does with NOTHING.
  const beforeFirst = cdp.sockets().length;
  const firstMark = cdp.events.length;
  await cdp.rpc("Page.navigate", { url: BASE + DOCUMENT_PATH });
  const settled = await until(
    async () => String((await faceNow()).link ?? "").length > 0,
    20_000,
  );
  await sleep(1200);
  const none = await faceNow();
  expect(
    settled && none.form === true && none.list === true && none.oldPage === false,
    "THE BUILT DOCUMENT IS WHAT THE BROWSER GOT: its own markup, and none of the old page's",
    "path=" + String(none.path) + " form=" + String(none.form) + " list=" + String(none.list) +
      " oldPage=" + String(none.oldPage) +
      " (served by the relay's own asset layer, over real HTTP)",
  );
  expect(
    String(none.link ?? "").includes("no client lease"),
    "WITH NO CREDENTIAL THE PAGE DOES NOT PRETEND AND DOES NOT DIAL, and says which of the two it is missing",
    JSON.stringify(none.link),
  );
  expect(
    none.leaseShown === true && String(none.lease ?? "").includes("pair it again"),
    "and the banner states the case the page is in, in the same words its own reader produces",
    JSON.stringify(none.lease),
  );
  expect(
    none.startDisabled === true,
    "and THE ONE ACTION IS NOT OFFERED: with no live credential the button is disabled",
    "startDisabled=" + String(none.startDisabled),
  );
  const firstDials = cdp.sockets().slice(beforeFirst);
  expect(
    firstDials.length === 0,
    "AND NOT ONE SOCKET WAS OPENED: a page with nothing to present does not dial",
    firstDials.length + " sockets in this visit, " +
      String(cdp.tally(firstMark)["Network.webSocketCreated"] ?? 0) + " create events",
  );
  // `/favicon.ico` IS THE BROWSER'S OWN REQUEST AND NOT THE PAGE'S -- the built document names no icon and
  // fetches nothing at all (`relay/peer/client_shell.ts` is markup, style and one inline script), and Chrome
  // asks for the default icon anyway. So the assertion is about what the PAGE asked for, and every request
  // is printed either way -- MEASURED: the first version of this check failed on that one Chrome request.
  const firstAsked = cdp.requests().filter((r) => !isThePage(r.path) && r.path !== "/favicon.ico");
  expect(
    firstAsked.length === 0,
    "and it asked the relay for NOTHING else -- no file, no script, no /__loom/ path",
    JSON.stringify(cdp.requests().map((r) => r.method + " " + r.path + " " + r.status)),
  );
  expect(
    (none.probe as { intervals: number } | null)?.intervals === 0,
    "and armed NO INTERVAL in the whole document (instrumented before its own bytes ran)",
    JSON.stringify(none.probe),
  );

  // ---- 11. THE SECOND VISIT: A CREDENTIAL THE ACCOUNT DID NOT SIGN --------------------------------------
  // The control that makes the first visit mean something and the third an ADMISSION rather than an accident:
  // the account's own statement with one character of its signature moved. The page reads an expiry out of it
  // (a page cannot verify a signature and does not try) and therefore DIALS -- and what comes back is the
  // relay's refusal, which a browser tells script NOTHING about.
  await cdp.eval(
    "(function(){ sessionStorage.setItem('loom.client.lease', " + JSON.stringify(TAMPERED) +
      "); return 'set'; })()",
  );
  const refusalsBefore = refusalsSeen();
  const refusalMark = cdp.events.length;
  const beforeRefusal = cdp.sockets().length;
  await cdp.rpc("Page.navigate", { url: BASE + DOCUMENT_PATH });
  const dialled = await until(
    () => Promise.resolve(cdp.sockets().length > beforeRefusal),
    25_000,
  );
  const refusedDials = cdp.sockets().slice(beforeRefusal);
  expect(
    dialled && refusedDials[0]?.url === "ws://127.0.0.1:" + PORT + "/client/ws" &&
      refusedDials[0]?.origin === BASE,
    "THE PAGE DIALS ITS ONE SOCKET, at /client/ws ON ITS OWN ORIGIN, holding a credential it cannot check",
    JSON.stringify(refusedDials.map((socket) => socket.url + " from " + socket.origin)),
  );
  // **AND THE REFUSAL IS READ FROM THE BROWSER'S OWN WORDS, BECAUSE THERE IS NOWHERE ELSE TO READ IT.** A
  // refused upgrade is NOT a response as the network domain reports one: MEASURED, `status` stays 0 for
  // every one of these dials, and the far end's answer arrives as an ERROR LINE instead -- 'Error during
  // WebSocket handshake: Unexpected response code: 403'. Which is also the substance of what this check is
  // for: the relay's answer is legible to Chrome and to nobody else, and the PAGE cannot see it at all.
  const refused = await until(
    () => Promise.resolve(browserWords(refusalMark).some((line) => line.includes("403"))),
    25_000,
  );
  expect(
    refused,
    "and THE RELAY REFUSES THAT HANDSHAKE: THE BROWSER's own record says 403, before any credential reaches a machine",
    browserWords(refusalMark).filter((line) => line.includes("handshake")).slice(-1)[0] ??
      "the browser logged no handshake failure",
  );
  await sleep(1500);
  const refusedPage = await faceNow();
  expect(
    String(refusedPage.link ?? "") === "connecting..." &&
      (refusedPage.rows as string[]).length === 0 && String(refusedPage.provider ?? "") === "",
    "and THE PAGE CANNOT BE TOLD: it still says connecting... and draws nothing -- a refused handshake and" +
      " an unreachable relay are the same thing to a browser",
    JSON.stringify(refusedPage),
  );
  expect(
    refusalsSeen() > refusalsBefore,
    "AND THE SAME REFUSAL FROM THE OTHER SIDE: the relay's own log GAINED a `refused NOT_ENTITLED` for it",
    (refusalsSeen() - refusalsBefore) +
      " new line(s) of `refused NOT_ENTITLED`, and the relay's last refusals: " +
      (((output["wrangler"] ?? []).join("").match(/refused [A-Z_]+/g) ?? []).slice(-3).join(
        " | ",
      ) || "none"),
  );

  // ---- 12. THE THIRD VISIT: THE CREDENTIAL THE ACCOUNT SIGNED ------------------------------------------
  // The same page, the same empty browser, and the one thing that changes: what `sessionStorage` holds.
  await cdp.eval(
    "(function(){ sessionStorage.setItem('loom.client.lease', " + JSON.stringify(CLIENT_LEASE) +
      "); return 'set'; })()",
  );
  const beforeHeld = cdp.sockets().length;
  await cdp.rpc("Page.navigate", { url: BASE + DOCUMENT_PATH });
  const admitted = await until(
    () => Promise.resolve(cdp.sockets().slice(beforeHeld).some((socket) => socket.status === 101)),
    25_000,
  );
  const held = cdp.sockets().slice(beforeHeld);
  expect(
    admitted && held[0]?.url === "ws://127.0.0.1:" + PORT + "/client/ws",
    "IT HOLDS ITS CREDENTIAL AND DIALS: ONE socket at /client/ws on ITS OWN ORIGIN, and THE RELAY ADMITS IT",
    JSON.stringify(held.map((socket) => socket.url + " -> " + socket.status)),
  );
  expect(
    String(held[0]?.offered ?? "").includes(CLIENT_LEASE) &&
      String(held[0]?.offered ?? "").startsWith("loom-relay"),
    "and the credential IT HOLDS is the one offered on that handshake, under the relay's own subprotocol",
    String(held[0]?.offered ?? "").slice(0, 60) + "...",
  );
  expect(
    held[0]?.origin === BASE,
    "and the handshake's Origin is the page's OWN name: one origin, no proxy, nothing to carry it",
    "Origin: " + String(held[0]?.origin ?? ""),
  );
  // THE SNAPSHOT: one round of the two reads, over that socket, and the SCREEN is what is asserted. `GET
  // /provider` is the line a person sees -- and it can only say the model's name if the far end answered.
  const drew = await until(
    async () => String((await faceNow()).provider ?? "").includes("rig/model-1"),
    25_000,
  );
  const livePage = await faceNow();
  expect(
    drew,
    "AND THE SNAPSHOT IS DRAWN: GET /provider went as a STREAM over that socket and the line says what the machine answered",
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
    "rows=" + JSON.stringify(await rowsNow()) + " the machine's own list=" +
      JSON.stringify(emptyStore.map((one) => one.id)),
  );
  const streamed = cdp.requests().filter((r) => r.path === "/sessions" || r.path === "/provider");
  expect(
    streamed.length === 0,
    "and NOT ONE REQUEST FOR EITHER IS IN THE BROWSER'S OWN NETWORK LOG: both reads are streams over the one socket",
    JSON.stringify(cdp.requests().map((r) => r.method + " " + r.path + " " + r.status)),
  );

  // ---- 13. THE ONE ACTION, AND WHAT THE FAR END DID WITH IT ---------------------------------------------
  // A real click on the real button: the browser submits the form, the page's own listener runs, and the
  // request goes down the tunnel as ONE stream. Nothing is read out of the page's internals to do it.
  const TEXT = "opened by the new page check";
  await cdp.eval(
    "(function(){ document.getElementById('text').value = " + JSON.stringify(TEXT) +
      "; document.getElementById('start').click(); return true; })()",
  );
  const answered = await until(
    async () => (await rowsNow()).length > 0 || String((await faceNow()).error ?? "").length > 0,
    45_000,
  );
  const named = await until(
    () => Promise.resolve(storeNow().some((one) => one.name !== "")),
    20_000,
  );
  const made = storeNow();
  const afterAction = await faceNow();
  expect(
    answered && String(afterAction.error ?? "") === "" && made.length === 1,
    "THE ONE ACTION WAS ANSWERED BY THE FAR END: the machine's own store holds ONE session, and the page shows no error",
    "store=" + JSON.stringify(made.map((one) => one.id + " " + JSON.stringify(one.name))) +
      " error=" +
      JSON.stringify(afterAction.error),
  );
  expect(
    named && (await rowsNow())[0] === made[0]?.name,
    "and THE DOM DRAWS WHAT THE FAR END GAVE IT: the row IS the name the machine's own store holds",
    JSON.stringify(await rowsNow()) + " vs the machine's " + JSON.stringify(made[0]?.name),
  );
  // AND THE ROW'S SECOND CELL IS EVIDENCE ABOUT WHERE THE ROW CAME FROM, which is why it is printed. The
  // page draws `session.status` out of a row of `GET /sessions`; the answer to the POST it made carries
  // `{ok, id, name}` and no status at all, so a status cell in the DOM cannot have come from what the page
  // sent -- it can only have come from the snapshot that followed. (Empty is a real answer: a session whose
  // rollout has no status draws no cell.)
  pass(
    "and the cell the far end's own list carries beside the name",
    JSON.stringify((await faceNow()).statuses) +
      " -- the POST answer has no such field, so the row came from the snapshot",
  );
  pass(
    "the text this rig typed, and the name the machine derived from it",
    JSON.stringify(TEXT) + " -> " + JSON.stringify(made[0]?.name),
  );
  const nudged = await until(
    async () => String((await faceNow()).link ?? "").includes("- sessions"),
    20_000,
  );
  expect(
    nudged,
    "and THE MACHINE'S NUDGE CAME DOWN THE TUNNEL: the page's line names the one event it heard, which draws nothing",
    JSON.stringify((await faceNow()).link),
  );

  // ---- 14. A FRESH LOAD: THE LIST IS DRAWN FROM THE SNAPSHOT ALONE -------------------------------------
  // The half of 'a browser and not a fake' that matters most: this document types nothing and clicks nothing,
  // and a row appears anyway -- because the list was DRAWN from the answer. A draw made from what the page
  // sent would be impossible here: nothing was sent.
  const beforeAgain = cdp.sockets().length;
  await cdp.rpc("Page.navigate", { url: BASE + DOCUMENT_PATH });
  const redialled = await until(
    () => Promise.resolve(cdp.sockets().slice(beforeAgain).some((socket) => socket.status === 101)),
    25_000,
  );
  expect(
    redialled,
    "and the reload DIALS ITS OWN socket and is admitted the same way (the credential is the tab's, for its life)",
    JSON.stringify(cdp.sockets().slice(beforeAgain).map((socket) => socket.status)),
  );
  const redrawn = await until(async () => (await rowsNow()).length === 1, 40_000);
  const fresh = await faceNow();
  expect(
    redrawn && (await rowsNow())[0] === made[0]?.name,
    "A FRESH LOAD DRAWS THE SESSION FROM THE SNAPSHOT ALONE: no action in this document, and the row is the machine's own name",
    JSON.stringify(await rowsNow()),
  );
  expect(
    String(fresh.error ?? "") === "" && String(fresh.provider ?? "").includes("rig/model-1"),
    "and the model line is drawn there too, out of the same one round of the two reads",
    JSON.stringify(fresh.provider),
  );

  // ---- 14b. WHAT A RAW BROWSER SOCKET SAYS ABOUT THE SAME CREDENTIAL ------------------------------------
  // A DIAGNOSTIC, and it is the one that separates the two halves a real browser is the only witness to: the
  // HANDSHAKE (Chrome against the relay) and the SEALED SESSION (the page's transport against loomd). This
  // opens the BROWSER'S OWN `WebSocket`, at the same url with the same two subprotocols, and reports what the
  // browser says about it -- the protocol it negotiated, or the error -- with none of the page's transport in
  // the way. A page whose handshake works here and whose own socket does not has a transport fault; a page
  // whose raw socket fails here has an edge fault, and the two need different sentences.
  const raw = await cdp.eval(
    "(function(){ return new Promise(function(resolve){ var s, t0 = Date.now();" +
      " try { s = new WebSocket('ws://127.0.0.1:" + PORT + "/client/ws', ['loom-relay.2', " +
      JSON.stringify(CLIENT_LEASE) + "]); } catch (e) { resolve({ threw: String(e) }); return; }" +
      " s.onopen = function(){ resolve({ opened: true, protocol: s.protocol, ms: Date.now() - t0 });" +
      " setTimeout(function(){ s.close(); }, 300); };" +
      " s.onerror = function(){ resolve({ opened: false, why: 'onerror', state: s.readyState," +
      " ms: Date.now() - t0 }); };" +
      " s.onclose = function(e){ resolve({ opened: false, why: 'onclose', code: e.code," +
      " reason: e.reason, ms: Date.now() - t0 }); };" +
      " setTimeout(function(){ resolve({ opened: false, why: 'timeout', state: s.readyState }); }," +
      " 8000); }); })()",
  ) as Record<string, unknown>;
  pass(
    "what a RAW browser socket says about the same credential and the same url",
    JSON.stringify(raw),
  );

  // ---- 15. THE PAGE ASKS NOTHING ON A CLOCK --------------------------------------------------------------
  // WATCHED, NOT READ. A settled page is left alone for NINE SECONDS -- longer than several of its own ticks
  // -- and the browser's own network events are counted either side of the wait. The clock is measured in the
  // same breath: the timeout count MOVES over the window, so the page is being driven while it asks nothing,
  // which is the difference between 'no poll' and 'no page'.
  const beforeQuiet = (await faceNow()).probe as { intervals: number; timeouts: number };
  const quietMark = cdp.events.length;
  await sleep(9000);
  const counted = cdp.tally(quietMark);
  const afterQuiet = (await faceNow()).probe as { intervals: number; timeouts: number };
  const ticks = afterQuiet.timeouts - beforeQuiet.timeouts;
  expect(
    (counted["Network.requestWillBeSent"] ?? 0) === 0 &&
      (counted["Network.webSocketCreated"] ?? 0) === 0,
    "NO POLL: over 9 seconds on a settled page the browser saw NO request and NO socket",
    JSON.stringify(counted),
  );
  expect(
    (counted["Network.webSocketFrameSent"] ?? 0) === 0 && ticks >= 5,
    "and NOT ONE FRAME LEFT THE PAGE'S SOCKET while its own clock ticked: it asked the far end for nothing",
    "sent=" + (counted["Network.webSocketFrameSent"] ?? 0) + " received=" +
      (counted["Network.webSocketFrameReceived"] ?? 0) + " ticks=" + ticks,
  );
  expect(
    afterQuiet.intervals === 0,
    "and NO INTERVAL WAS EVER ARMED in this document: the only clock is a CHAIN OF TIMEOUTS (the reconnect beat)",
    JSON.stringify(afterQuiet),
  );

  // ---- 16. THE NEGATIVE CONTROL, IN THE BROWSER'S OWN WORDS ---------------------------------------------
  // 'No service worker' is the claim the whole measurement rests on, so it is asked of the BROWSER in three
  // ways that cannot all be wrong at once: the controller (nothing is between this page and the network), the
  // registry (nothing was registered), and the instrument (register was never called, which catches a worker
  // that was registered and then forgotten). The fourth way is the run's whole network log, below.
  const scopes = await cdp.eval(REGISTRATIONS) as string[];
  const end = await faceNow();
  const probeEnd = end.probe as { intervals: number; timeouts: number; registers: number };
  expect(
    end.controller === null,
    "NO SERVICE WORKER CONTROLS THIS PAGE: navigator.serviceWorker.controller is null, on a page holding a tunnel",
    JSON.stringify(end.controller),
  );
  expect(
    Array.isArray(scopes) && scopes.length === 0,
    "and NO REGISTRATION EXISTS: the browser's own registry, asked of the browser, is empty",
    JSON.stringify(scopes),
  );
  expect(
    probeEnd.registers === 0,
    "and serviceWorker.register WAS NEVER CALLED in this document (instrumented before its own bytes ran)",
    JSON.stringify(probeEnd),
  );
  const fetched = cdp.requests();
  expect(
    fetched.every((r) => isThePage(r.path) || r.path === "/favicon.ico") &&
      fetched.filter((r) => r.path.startsWith("/__loom/")).length === 0,
    "and NOTHING ELSE WAS EVER FETCHED, on any visit: no worker's script, no /__loom/ file, nothing but the document",
    JSON.stringify(fetched.map((r) => r.method + " " + r.path + " " + r.status)),
  );
  pass(
    "and the relay's 404 for the page is what the ORIGIN says, while the browser holds a working tunnel to it",
    "the same origin served every one of these checks and answered " + DOCUMENT_PATH +
      " with its own 404",
  );

  // ---- 16b. THE BROWSER'S OWN RECORD, PRINTED WHETHER THE CHECKS PASSED OR NOT --------------------------
  // Every line below is something the BROWSER said rather than something this rig concluded: the kinds of
  // network event it reported, the page's own console (the transport writes its failures there -- `client.ts`
  // hands `log` to `PeerClient`), and the relay's own log lines about sockets. A rig that printed only its own
  // verdicts would leave a reader unable to tell a page that never dialled from one whose handshake was
  // refused, and that difference is most of what this measurement is for.
  const kinds = cdp.tally(0);
  pass(
    "the browser's own network events, by kind",
    JSON.stringify(
      Object.fromEntries(
        Object.entries(kinds).filter(([kind]) =>
          kind.startsWith("Network.webSocket") || kind.startsWith("Network.loading") ||
          kind === "Log.entryAdded" || kind === "Runtime.consoleAPICalled"
        ),
      ),
    ),
  );
  pass(
    "and what the PAGE logged in the browser's console",
    JSON.stringify(
      cdp.events.filter((e) => e.method === "Runtime.consoleAPICalled").map((e) =>
        String(
          (((e.params.args as { value?: unknown }[] | undefined) ?? []).map((arg) =>
            typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value)
          ).join(" ")).slice(0, 160),
        )
      ).slice(-10),
    ),
  );
  pass(
    "and what the PAGE THREW, if it threw anywhere in this run",
    JSON.stringify(
      cdp.events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) =>
        JSON.stringify(e.params).slice(0, 240)
      ),
    ),
  );
  pass(
    "and what the browser logged about the sockets",
    JSON.stringify(
      cdp.events.filter((e) =>
        e.method === "Log.entryAdded" || e.method === "Network.loadingFailed" ||
        e.method === "Network.webSocketFrameError"
      ).map((e) => e.method + " " + JSON.stringify(e.params).slice(0, 200)).slice(-6),
    ),
  );
  pass(
    "and the FIRST socket's raw events, whole",
    JSON.stringify(cdp.events.filter((e) => e.method.startsWith("Network.webSocket")).slice(0, 3))
      .slice(
        0,
        900,
      ),
  );
  pass(
    "and the RELAY'S own log, the lines it printed about sockets",
    (output["wrangler"] ?? []).join("").split("\n").filter((line) =>
      line.includes("/client/ws") || line.includes("browser connected") ||
      line.includes("device connected") || line.includes("refused")
    ).slice(-8).join(" | ") || "the relay printed no line about a socket",
  );

  // ---- 17. WHAT A PERSON CAN LOOK AT, AND WHAT THE SERVICES SAID ----------------------------------------
  await cdp.shot(SHOT);
  pass("the screenshot a person can look at", SHOT);
  pass("what the page says about itself, at the end", JSON.stringify(end));
  const accountSaid = (output["account"] ?? []).join("");
  pass(
    "the account service's own log, for the exchanges this run made",
    (accountSaid.match(/account [a-z][a-z ]+/g) ?? []).slice(-6).join(" | ") ||
      "the account printed nothing this rig recognised",
  );
  for (
    const verdict of [
      "account auth dev minted",
      "account phone lease issued ticket",
      "account phone credential minted",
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
  pass(
    "and the relay's own log, for the handshakes it answered",
    ((output["wrangler"] ?? []).join("").match(/\[relay\] refused [A-Z_]+/g) ?? []).slice(-4).join(
      " | ",
    ) ||
      "the relay printed no refusal",
  );

  console.log(
    failures === 0
      ? "\nNEW PAGE CHECK: " + checked + " checks, all passed"
      : "\nNEW PAGE CHECK: " + checked + " checks, " + failures + " FAILED",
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
      "KEPT RUNNING (--keep): page " + BASE + ", account " + ACCOUNT + ", loomd " + LOOMD_PORT +
        ", HOME " + HOME + ", workdir " + WORK,
    );
  } else {
    await reap();
  }
}
if (failures > 0) Deno.exit(1);
