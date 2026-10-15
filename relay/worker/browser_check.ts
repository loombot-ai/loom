// THE ONE THING EVERY UNIT TEST IN THIS REPOSITORY CANNOT SEE: WHAT A BROWSER DOES WITH THE CLIENT'S
// ADDRESSES ONCE A SERVICE WORKER IS IN CONTROL OF THE PAGE.
//
//     deno run -A relay/worker/browser_check.ts [--port 8791] [--keep]
//
// WHY IT EXISTS, AND IT IS THE BUG THIS RIG WAS WRITTEN FOR. A phone's page used to be served from
// loombot.ai/d/<deviceId>, whose ROOT belongs to the ACCOUNT. A panel row is a real <a href="/a/<id>"> --
// loomd writes root-absolute paths on purpose, so cmd-click and bookmarking work -- so the click was a
// TOP-LEVEL NAVIGATION to /a/<id>, and the client's service worker had a fork for exactly that case:
//
//     if (isDocument(request)) return;      // assets/d/sw.js, the isDocument return
//
// On that host the fork was CORRECT (a root-absolute document there belongs to the account) and it is why
// the click landed on the marketing page. On THIS host -- the client's own, at the root of a subdomain of
// the account's domain -- the same fork must send the client's three documents to the edge and everything
// else to the machine. NOTHING BUT A BROWSER CAN TELL THE TWO APART: the fork is JavaScript inside a worker
// that only a browser can install, and 'which document arrived' is a fact about a navigation.
//
// WHAT IT DOES:
//   A. boots the REAL relay Worker under 'wrangler dev' on a free port (real workerd, real asset binding,
//      real 'Service-Worker-Allowed' header), with no account anywhere;
//   B. opens REAL HEADLESS CHROME over CDP at the client host's ROOT;
//   C. registers the worker THE WAY THE CLIENT DOES -- '/__loom/sw.js' at scope '/' -- and waits for it to
//      CONTROL the page. (The rig registers it rather than waiting for the page to: a phone with no
//      credential stops before it registers one, by design. The registration call, the script URL and the
//      scope are the client's own, so the edge's header is exercised either way -- and nothing about the
//      assertion below is weakened by it, because the fork runs on every navigation regardless.)
//   D. navigates to /a/<id>, /settings and /, and asserts THE EDGE'S OWN DOCUMENT arrived for each: the
//      artifact's sketch for that kind, whose own script is named under '/__loom/<kind>.', carrying that
//      page's own words -- and NOT the relay's 404 and NOT a page of the account's;
//   E. fetches /d/<id>/path with the worker in control and asserts it was CARRIED (the worker's own
//      "no open tab holds the tunnel" answer), which is the tunnel half of the same fork; and fetches it
//      WITHOUT the worker, where the edge must answer 426.
//
// WHAT IT DOES NOT PROVE: that a tunnel works (there is no machine here), anything about the account or the
// CORS half of the renewal's origin, or anything about the deployed stack -- this is 'wrangler dev' on
// 127.0.0.1, so no TLS, no Cloudflare, no DNS. It proves the fork, which is what was wrong.
const HERE = new URL(".", import.meta.url).pathname;
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEVICE = "0123456789abcdef0123456789abcdef";

function numberFlag(name: string, fallback: number): number {
  const at = Deno.args.indexOf(name);
  if (at === -1) return fallback;
  const value = Number(Deno.args[at + 1]);
  return Number.isFinite(value) ? value : fallback;
}
const PORT = numberFlag("--port", 8791);
const KEEP = Deno.args.includes("--keep");
const ORIGIN = "http://127.0.0.1:" + PORT;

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

/** Poll until 'check' is true, or give up: every wait here races something that is not this process. */
async function until(check: () => Promise<boolean>, ms: number): Promise<boolean> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await check()) return true;
    await sleep(200);
  }
  return false;
}

// --- A. the real Worker, under wrangler dev -----------------------------------------------------------

const server = new Deno.Command("wrangler", {
  args: ["dev", "--port", String(PORT), "--ip", "127.0.0.1"],
  cwd: HERE,
  stdin: "null",
  stdout: "piped",
  stderr: "piped",
});
const serverChild = server.spawn();
let serverText = "";
const keepStream = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
  const decoder = new TextDecoder();
  for await (const chunk of stream) serverText += decoder.decode(chunk);
};
void keepStream(serverChild.stdout);
void keepStream(serverChild.stderr);

const up = await until(async () => {
  try {
    return (await fetch(ORIGIN + "/")).status === 200;
  } catch {
    return false;
  }
}, 60000);
if (!up) {
  console.log(
    "wrangler dev never came up on " + ORIGIN + "\n--- wrangler said ---\n" +
      serverText.slice(-2000),
  );
  serverChild.kill("SIGTERM");
  Deno.exit(1);
}
console.log("relay Worker up on " + ORIGIN);

// --- B. real headless Chrome, over CDP -----------------------------------------------------------------

const profile = await Deno.makeTempDir({ prefix: "loom-browser-check-" });
const chrome = new Deno.Command(CHROME, {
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

/** The port Chrome chose, out of the file it writes for exactly this: never assumed. */
async function chromePort(): Promise<number> {
  const file = profile + "/DevToolsActivePort";
  const found = await until(async () => {
    try {
      return (await Deno.readTextFile(file)).trim().split("\n").length >= 1;
    } catch {
      return false;
    }
  }, 30000);
  if (!found) throw new Error("chrome never wrote " + file);
  return Number((await Deno.readTextFile(file)).trim().split("\n")[0]);
}

/** The smallest CDP client that can navigate and read a value back. */
class Cdp {
  #socket: WebSocket;
  #next = 1;
  #waiting = new Map<number, (value: unknown) => void>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown };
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
    await client.rpc("Page.enable", {});
    await client.rpc("Runtime.enable", {});
    return client;
  }

  rpc(method: string, params: unknown): Promise<unknown> {
    const id = this.#next++;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#socket.send(JSON.stringify({ id: id, method: method, params: params }));
    });
  }

  /** One expression, and its VALUE back. An expression that threw is a rig failure, not a false. */
  async eval(expression: string): Promise<unknown> {
    const result = await this.rpc("Runtime.evaluate", {
      expression: expression,
      returnByValue: true,
      awaitPromise: true,
    }) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } };
    if (result.exceptionDetails !== undefined) {
      throw new Error("the page threw: " + JSON.stringify(result.exceptionDetails).slice(0, 300));
    }
    return result.result?.value;
  }

  async goto(url: string): Promise<void> {
    await this.rpc("Page.navigate", { url: url });
    const done = await until(
      async () => await this.eval("document.readyState") === "complete",
      30000,
    );
    if (!done) throw new Error("no document at " + url);
  }
}

const cdp = await Cdp.attach(await chromePort());

/**
 * WHAT THE DOCUMENT IS, read out of the document itself: EVERY script it names (the page's own is not
 * necessarily the first -- the session page names the maths library ahead of it), its title, and its words.
 */
const READ_DOCUMENT = "JSON.stringify({" +
  " title: document.title," +
  " scripts: Array.prototype.map.call(document.querySelectorAll('script[src]')," +
  "   function (s) { return s.getAttribute('src'); })," +
  " body: (document.body ? document.body.innerText : '').slice(0, 200)" +
  "})";

interface Reading {
  readonly title: string;
  readonly scripts: readonly string[];
  readonly body: string;
}

async function readDocument(): Promise<Reading> {
  return JSON.parse(String(await cdp.eval(READ_DOCUMENT))) as Reading;
}

// --- C. the worker the client registers, at the scope the client registers it --------------------------

await cdp.goto(ORIGIN + "/");
const registered = await cdp.eval(
  "(async () => {" +
    " const r = await navigator.serviceWorker.register('/__loom/sw.js', { scope: '/' });" +
    " await navigator.serviceWorker.ready;" +
    " return r.scope;" +
    "})()",
);
expect(
  registered === ORIGIN + "/",
  "the worker registers at scope / out of /__loom/sw.js",
  "scope=" + String(registered),
);
await cdp.goto(ORIGIN + "/");
const controlling = await until(
  async () => await cdp.eval("navigator.serviceWorker.controller !== null") === true,
  20000,
);
expect(
  controlling,
  "the worker CONTROLS the page at the client's root",
  "controller=" + controlling,
);

// --- D. the fork, navigated: the client's own documents, at the root -----------------------------------

const CASES = [
  ["/a/s1", "session", "SESSIONS"],
  ["/settings", "settings", "MODEL"],
  ["/", "home", "welcome to loom"],
] as const;

for (const [path, kind, words] of CASES) {
  await cdp.goto(ORIGIN + path);
  const seen = await readDocument();
  const own = seen.scripts.filter((src) => src.startsWith("/__loom/" + kind + "."));
  expect(
    own.length === 1,
    "GET " + path + " arrives as the CLIENT's own " + kind + " document",
    "its own script=" + JSON.stringify(own) + " all=" + JSON.stringify(seen.scripts.slice(0, 4)),
  );
  expect(
    seen.body.includes(words),
    "GET " + path + " is the " + kind + " page, in its own words",
    JSON.stringify(seen.body.slice(0, 70)),
  );
  expect(
    !seen.body.includes("routes by device id"),
    "GET " + path + " is NOT the relay's 404",
    "title=" + JSON.stringify(seen.title),
  );
}

// --- E. the tunnel half of the same fork ---------------------------------------------------------------

const carried = JSON.parse(String(
  await cdp.eval(
    "(async () => {" +
      " const r = await fetch('/d/" + DEVICE + "/path', { headers: { accept: 'text/plain' } });" +
      " return JSON.stringify({ status: r.status, body: (await r.text()).slice(0, 120) });" +
      "})()",
  ),
)) as { status: number; body: string };
expect(
  carried.status === 503 && carried.body.includes("holds the tunnel"),
  "a path below /d/<id>/ is CARRIED by the worker, with no holder to carry it to",
  "status=" + carried.status + " body=" + JSON.stringify(carried.body.slice(0, 70)),
);

const raw = await fetch(ORIGIN + "/d/" + DEVICE + "/path");
const rawBody = await raw.text();
expect(
  raw.status === 426 && rawBody.includes("moves WebSockets only"),
  "the same path, with no worker in front of it, is the relay's own 426",
  "status=" + raw.status + " body=" + JSON.stringify(rawBody.slice(0, 70)),
);

// --- teardown -----------------------------------------------------------------------------------------

console.log(
  failures === 0 ? "\nGREEN: the fork holds." : "\nRED: " + failures + " assertion(s) failed.",
);
if (KEEP) {
  console.log(
    "--keep: chrome pid " + chrome.pid + ", wrangler pid " + serverChild.pid + " are still up",
  );
} else {
  try {
    chrome.kill("SIGKILL");
  } catch { /* already gone */ }
  try {
    serverChild.kill("SIGTERM");
  } catch { /* already gone */ }
  // wrangler runs workerd as a child, so the tree is read out of ps and killed by pid.
  try {
    const ps = await new Deno.Command("ps", { args: ["-ax", "-o", "pid=,ppid="] }).output();
    const rows = new TextDecoder().decode(ps.stdout).trim().split("\n").map((line) =>
      line.trim().split(/\s+/)
    );
    const doomed = new Set<number>([serverChild.pid, chrome.pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const [pid, ppid] of rows) {
        if (doomed.has(Number(ppid)) && !doomed.has(Number(pid))) {
          doomed.add(Number(pid));
          grew = true;
        }
      }
    }
    for (const pid of doomed) {
      try {
        Deno.kill(pid, "SIGTERM");
      } catch { /* already gone */ }
    }
  } catch { /* ps is a convenience here, not a requirement */ }
  try {
    await Deno.remove(profile, { recursive: true });
  } catch { /* the profile is a scratch directory */ }
}
Deno.exit(failures === 0 ? 0 : 1);
