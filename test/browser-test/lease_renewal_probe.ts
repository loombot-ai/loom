#!/usr/bin/env -S deno run -A
// rig: account measures — needs the test account and the deployed relay
/**
 * THE RENEWAL'S OWN ANSWER, FORCED RATHER THAN WAITED FOR (card t20261024-002409-03ed).
 *
 *   deno run -A test/browser-test/lease_renewal_probe.ts [--keep]
 *
 * XIAOHU, on an iPhone in Safari: "after a while the page sent him back to the loom account page and he had
 * to press connect again". The renewal's OWN ANSWER is what the page acted on, so the question is what
 * `/apis/client/lease` actually says at that moment - and that answer cannot be waited for, because a lease is
 * minutes long and a rig that waits for a clock is a rig that cannot be repeated.
 *
 * AND SINCE 2026-10-24 (card t20261024-050844-59c9) THE PAGE DOES NOT LEAVE ON THAT ANSWER AT ALL: it stays,
 * says WHICH of the account's four refusals it was in the account's own words, and offers the account page as
 * one press. Run r3's verdict is that change measured, and r1 and r2 are the controls that must not move -
 * a 200 moves nothing, and a 401 says its sentence and stays.
 *
 * SO IT IS FORCED. Three things make the page ask:
 *   1. it holds a credential whose `exp` is inside `RENEW_BEFORE_MS`, and
 *   2. its link is not `ready`, and
 *   3. it has not already asked for that credential.
 * (2) is the one a fresh connect never gives you, so the lease string in `sessionStorage` has ONE CHARACTER
 * FLIPPED: the relay refuses that handshake exactly as it refuses an expired lease (NOT_ENTITLED, before the
 * 101), the page reads its own credential, and the guard is due on the first tick. (1) is the credential's
 * own `exp`, shortened to thirty seconds. Nothing here waits for a fifteen-minute clock.
 *
 * THE THREE RUNS DIFFER IN EXACTLY ONE THING, because a control that differs in two wasted three hypotheses
 * the last time this family was hunted:
 *
 *   r1-success     the account takes the renewal        -> 200, and the page must NOT move
 *   r2-repairable  the request carried no session       -> the page must STAY and say so
 *   r3-revoked     the account kicked this phone        -> the page must STAY, say WHICH of the four it was
 *                                                          (the account's own words for `phone_revoked`), and
 *                                                          offer the account page as one press
 *
 * AND THE COOKIE. Each run records the request's own `Cookie` header (CDP's `requestWillBeSentExtraInfo`,
 * which is what actually went on the wire) and beside it a measurement the PAGE can make: a POST to the same
 * route naming a clientId nobody minted answers 404 when the session rode and 401 when it did not, so cookie
 * presence is decided by the account rather than by an assumption about `SameSite`.
 *
 * NOTHING OF THE PERSON'S IS TOUCHED: own port, own workdir, own HOME (with `DENO_DIR` pointed at the REAL
 * cache, or the rig re-downloads 114 MB into it), the TEST account `dev:agent-test` on production, and the
 * machine unbound again on the way out. `test/browser-test/AGENT.md` is the prose for every trap in here.
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
// THE ADDRESS IS READ THE WAY THE CODE READS IT (`relay/device_url.ts`): `storedDeviceId` reads the id under
// WHATEVER mount an address wears, which is what a credential file needs and what a named mount does not.
import { storedDeviceId } from "../../relay/device_url.ts";
import { TEST_IDENTITY } from "./lib/test_account.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const has = (n: string): boolean => args.includes(n);

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const ORIGIN = Deno.env.get("ACCOUNT_ORIGIN") ?? "https://loombot.ai";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-renewal-rig-" });
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();
const REAL_HOME = Deno.env.get("HOME") ?? "";
/** THE DENO CACHE IS NOT THE RIG'S: deriving it from HOME re-downloads ~114 MB into the rig (AGENT.md). */
const DENO_DIR = Deno.env.get("DENO_DIR") ?? REAL_HOME + "/Library/Caches/deno";
/** THE PHONE, in CSS pixels: an iPhone 12/13/14. `onPhone()` in panel.js is innerWidth <= 720. */
/**
 * THE ACCOUNT'S SESSION COOKIE IS ON THE REQUEST, OR IT IS NOT - one value the caller compares, not prose.
 * Declared up here with the other constants: a `const` below its first call is a TDZ throw, not a hoisted
 * `undefined`, and the run that dies on it dies after it has taken a machine from the account.
 */
const ABSENT = "(no Cookie header on the request)";
const WIDTH = Number(flag("--width") ?? 390);
const HEIGHT = Number(flag("--height") ?? 844);

const say = (s: string): void => console.log("[renewal] " + s);

/* ---------------------------------------------------------------------------------------------------
 * THE TRANSCRIPT: loombot's own words, with the pairing code replaced. The same shape as rig.ts's.
 * ------------------------------------------------------------------------------------------------- */
class Transcript {
  readonly raw: string[] = [];
  readonly clean: string[] = [];
  #waiters: Array<{ re: RegExp; fn: (line: string) => void }> = [];
  add(raw: string): void {
    const line = raw.replace(/\r/g, "");
    // THE RAW LINE IS WHAT A REGEX IS MATCHED AGAINST; the redacted one is what a log may hold. Matching the
    // redacted line is how this rig first failed: the pairing code was already 'code ······' by then.
    this.raw.push(line);
    this.clean.push(line.replace(/code \d{6}/g, "code ······"));
    for (const w of [...this.#waiters]) {
      if (w.re.test(line)) {
        this.#waiters = this.#waiters.filter((x) => x !== w);
        w.fn(line);
      }
    }
  }
  wait(re: RegExp, what: string, timeoutMs = 60_000): Promise<string> {
    for (const line of this.raw) if (re.test(line)) return Promise.resolve(line);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((x) => x.fn !== fn);
        reject(new Error("never saw " + what + " (" + String(re) + "); last: " + this.tail()));
      }, timeoutMs);
      const fn = (line: string): void => {
        clearTimeout(timer);
        resolve(line);
      };
      this.#waiters.push({ re, fn });
    });
  }
  tail(n = 8): string {
    return this.clean.slice(-n).join(" | ");
  }
}

function pump(stream: ReadableStream<Uint8Array>, into: Transcript): void {
  const dec = new TextDecoder();
  let buf = "";
  void (async () => {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          into.add(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    } catch {
      /* the process is gone; what it said is already in the transcript */
    }
  })();
}

/** The one dev store, read WITHOUT its value ever reaching a log: `NEVER print a value` is its own rule. */
async function devLogin(storePath: string): Promise<string> {
  const text = await Deno.readTextFile(storePath).catch(() => "");
  if (text === "") {
    throw new Error("no " + storePath + " on this machine, so there is no test user here");
  }
  const at = text.split("\n").findIndex((line) => line.startsWith("DEV_LOGIN="));
  if (at < 0) throw new Error(storePath + " has no DEV_LOGIN line");
  return text.split("\n")[at].slice("DEV_LOGIN=".length).trim().replace(/^["']|["']$/g, "");
}

/* ---------------------------------------------------------------------------------------------------
 * THE INSTRUMENT. Installed BEFORE any document exists, so it survives every navigation this rig makes.
 *
 * `window.fetch` IS WRAPPED, because the renewal's answer is this run's evidence and a status read from the
 * page's own call is the same number the page branches on. The cookie is NOT visible there - the account's
 * session is HttpOnly, as it should be - and that is what CDP's `requestWillBeSentExtraInfo` is for.
 * ------------------------------------------------------------------------------------------------- */
const INSTRUMENT = [
  "(() => {",
  "  const posts = [];",
  "  window.__leasePosts = posts;",
  "  const orig = window.fetch;",
  "  window.fetch = function (input, init) {",
  "    const url = typeof input === 'string' ? input : ((input && input.url) || '');",
  "    const promise = orig.apply(this, arguments);",
  "    if (String(url).indexOf('/apis/client/lease') >= 0) {",
  "      const entry = { url: String(url), method: String((init && init.method) || 'GET'),",
  "        credentials: String((init && init.credentials) || ''), at: Date.now(),",
  "        status: null, body: null, threw: null };",
  "      posts.push(entry);",
  "      promise.then(",
  "        (res) => {",
  "          entry.status = res.status;",
  "          try { res.clone().text().then((t) => { entry.body = t; }, (e) => { entry.bodyThrew = String(e); }); }",
  "          catch (e) { entry.bodyThrew = String(e); }",
  "        },",
  "        (e) => { entry.threw = String((e && e.message) || e); },",
  "      );",
  "    }",
  "    return promise;",
  "  };",
  "})()",
].join("\n");

/** The keys `client/platform.relay.js` and `relay/peer/credential.ts` actually use, spelled once. */
const LEASE_KEY = "loom.client.lease";
const DEVICE_KEY = "loom.client.device";
const CREDENTIAL_KEY = "loom-relay-credential:";

/**
 * WHAT "A WHILE LATER" LOOKS LIKE, MADE DETERMINISTIC: the credential is inside `RENEW_BEFORE_MS` and the
 * lease the tab carries is one the relay will refuse. Only the SECOND half is a stand-in - a real phone's
 * lease is refused for being past its time, and `relay/peer.ts` reports both as the same failed handshake, so
 * neither the page nor this rig's subject can tell the difference.
 */
function tamperExpression(): string {
  return [
    "(() => {",
    "  const device = sessionStorage.getItem(" + JSON.stringify(DEVICE_KEY) + ") || '';",
    "  const raw = sessionStorage.getItem(" + JSON.stringify(CREDENTIAL_KEY) + " + device);",
    "  if (!raw) return { ok: false, why: 'this tab holds no credential record for ' + device };",
    "  const held = JSON.parse(raw);",
    "  const parts = held.lease.split('.');",
    "  const last = parts.length - 1;",
    "  const sig = parts[last];",
    "  const at = Math.min(10, sig.length - 1);",
    "  const swapped = sig[at] === 'A' ? 'B' : 'A';",
    "  parts[last] = sig.slice(0, at) + swapped + sig.slice(at + 1);",
    "  const flipped = parts.join('.');",
    "  const next = Object.assign({}, held, { exp: Date.now() + 30 * 1000 });",
    "  sessionStorage.setItem(" + JSON.stringify(CREDENTIAL_KEY) +
    " + device, JSON.stringify(next));",
    "  sessionStorage.setItem(" + JSON.stringify(LEASE_KEY) + ", flipped);",
    "  return { ok: true, device: device, clientId: held.clientId, wasExp: held.exp,",
    "           leaseLen: held.lease.length, flipped: flipped !== held.lease,",
    "           prefixOk: flipped.indexOf('loom-client.v1.') === 0, segments: parts.length };",
    "})()",
  ].join("\n");
}

/** The credential this tab holds, as the page's own store has it - read, never guessed. */
function credentialExpression(): string {
  return [
    "(() => {",
    "  const device = sessionStorage.getItem(" + JSON.stringify(DEVICE_KEY) + ") || '';",
    "  const raw = sessionStorage.getItem(" + JSON.stringify(CREDENTIAL_KEY) + " + device);",
    "  let held = null;",
    "  try { held = raw ? JSON.parse(raw) : null; } catch (e) { held = { unreadable: String(e) }; }",
    "  const m = document.getElementById('panelmsg');",
    "  return {",
    "    device: device,",
    "    leaseInStorage: (sessionStorage.getItem(" + JSON.stringify(LEASE_KEY) + ") || '').length,",
    "    credential: held,",
    "    announced: (typeof window.__announced === 'string' ? window.__announced : null),",
    "    leave: window.__leave || null,",
    "    peer: window.__peer || null,",
    "    probe: window.__renewProbe || null,",
    "    started: (typeof window.__started === 'number' ? window.__started : null),",
    "    dial: window.__dial || null,",
    "    sr: window.__sr || null,",
    "    leasePosts: (window.__leasePosts || []).length,",
    "    scripts: Array.prototype.map.call(document.scripts, function (s) { return s.src || '(inline)'; }),",
    "    readyState: document.readyState,",
    "    panelmsg: m ? { text: m.textContent, cls: m.className,",
    "      links: Array.prototype.map.call(m.querySelectorAll('a'), function (a) {",
    "        return { href: a.getAttribute('href'), text: a.textContent }; }) } : null,",
    // AND THE ONE A PHONE CAN SEE: `#panelmsg` is inside a drawer that is SHUT at this viewport, so the notice
    // that is meant for a person has to be read from the slot that is on screen.
    "    visible: (function () {",
    "      const v = document.getElementById('composermsg');",
    "      if (!v) return null;",
    "      const r = v.getBoundingClientRect();",
    "      return { text: v.textContent, hidden: v.hidden, onScreen: r.width > 0 && r.height > 0,",
    "        links: Array.prototype.map.call(v.querySelectorAll('a'), function (a) {",
    "          return { href: a.getAttribute('href'), text: a.textContent }; }) };",
    "    })(),",
    "    composer: !!document.getElementById('in'),",
    "    href: location.href,",
    "    host: location.host,",
    "  };",
    "})()",
  ].join("\n");
}

/**
 * COOKIE PRESENCE, DECIDED BY THE ACCOUNT RATHER THAN ASSUMED FROM AN ATTRIBUTE: `renewClient` answers 401
 * when it cannot see a session and 404 when it can but the clientId is nobody's. So one POST naming an id
 * nobody minted is a cookie detector, on the same route and the same credentials mode as the renewal.
 */
function cookieDetectorExpression(accountOrigin: string): string {
  return [
    "(async () => {",
    "  const res = await fetch(" + JSON.stringify(accountOrigin + "/apis/client/lease") + ", {",
    "    method: 'POST', credentials: 'include',",
    "    headers: { 'content-type': 'application/json' },",
    "    body: JSON.stringify({ clientId: 'ffffffffffffffffffffffffffffffff' }),",
    "  });",
    "  let body = null;",
    "  try { body = await res.json(); } catch (e) { body = { unreadable: String(e) }; }",
    "  return { status: res.status, body: body };",
    "})()",
  ].join("\n");
}

/* ---------------------------------------------------------------------------------------------------
 * THE RUN
 * ------------------------------------------------------------------------------------------------- */
let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
const transcript = new Transcript();

/** Every navigation the page made, main frame only: the evidence that it did or did not leave. */
const navigations: Array<{ url: string; at: number }> = [];
/** The renewal's request as the BROWSER built it: requestId -> what went on the wire. */
const asked = new Map<string, Record<string, unknown>>();
/** EVERYTHING THE PAGE SAID ABOUT ITS OWN TROUBLE: an exception, a console line, a log entry. */
const trouble: string[] = [];
const wire = new Map<string, string>();

interface Run {
  readonly name: string;
  readonly differs: string;
  readonly status: number | null;
  readonly body: string | null;
  readonly cookie: string;
  readonly left: boolean;
  readonly landed: string;
  readonly said: string;
  readonly wayForward: Array<{ href: string | null; text: string }>;
}

const report: Record<string, unknown> = {
  when: new Date().toISOString(),
  rig: RIG,
  checkout: CHECKOUT,
  viewport: WIDTH + "x" + HEIGHT,
  runs: [] as Run[],
  after: {} as Record<string, unknown>,
  troubleByRun: {} as Record<string, unknown>,
};

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

/** Did the page stay on `host` for `ms`? The navigation log AND the live address, because either can lag. */
async function stayedOn(page: Chrome, host: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    const last = navigations.length === 0 ? "" : navigations[navigations.length - 1].url;
    let here = "";
    try {
      here = await evaluate<string>(page, "location.href");
    } catch { /* the document is mid-navigation */ }
    if (here !== "" && new URL(here).host !== host) return false;
    if (last !== "" && new URL(last).host !== host) return false;
    if (Date.now() >= end) return true;
    await sleep(250);
  }
}

try {
  await Deno.mkdir(WORK, { recursive: true });
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  await Deno.mkdir(EVIDENCE, { recursive: true });

  // A PROVIDER, so loombot boots with a model configured: a session needs one to exist at all. The endpoint is
  // deliberately dead (port 9): nothing here sends a message, because what is measured is a renewal, not a turn.
  await Deno.writeTextFile(
    HOME + "/.loom/config.json",
    JSON.stringify(
      {
        providers: {
          rig: {
            protocol: "openai",
            model: "rig-canned",
            baseUrl: "http://127.0.0.1:9/v1",
            keyEnv: "RIG_MODEL_KEY",
          },
        },
        default: "rig",
      },
      null,
      1,
    ) + "\n",
  );

  /* ── 1. A loombot ON A REAL PTY, own workdir, own HOME, own DENO_DIR. ─────────────────────────────── */
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      CHECKOUT + "/deno.json",
      CHECKOUT + "/loombot/main.ts",
      "--port",
      String(PORT),
      "--public-host",
      "127.0.0.1:" + PORT,
    ],
    cwd: WORK,
    env: { ...Deno.env.toObject(), HOME, DENO_DIR, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(loombot.stdout, transcript);
  pump(loombot.stderr, transcript);
  await transcript.wait(/Listening on/, "the listening line", 120_000);
  const workdirLine = await transcript.wait(/workdir .* every session/, "the workdir line");
  if (!workdirLine.includes(WORK)) throw new Error("loombot took another workdir: " + workdirLine);
  say("loombot up on " + PORT + ", workdir " + WORK);

  /* ── 2. THE TEST USER, AGAINST PRODUCTION, AND THE COOKIE'S OWN ATTRIBUTES. ─────────────────────── */
  const password = await devLogin(REAL_HOME + "/.loom.dev.vars");
  const login = await fetch(ORIGIN + "/auth/dev", {
    method: "POST",
    headers: { authorization: "Bearer " + password, "content-type": "application/json" },
    body: "{}",
  });
  const who = await login.json().catch(() => ({})) as { user?: string; identity?: string };
  const setCookieHeader = (login.headers.getSetCookie?.() ?? [])[0] ?? "";
  const cm = setCookieHeader.match(/^([^=]+)=([^;]*)/);
  if (!login.ok || !cm) throw new Error("the development door refused DEV_LOGIN: " + login.status);
  if (who.identity !== TEST_IDENTITY) {
    throw new Error(
      "this session is " + String(who.identity) + ", not the test account - refusing",
    );
  }
  // THE ATTRIBUTES, AS THE ACCOUNT WROTE THEM. `Domain` is the one that would change everything (a host-only
  // cookie on loombot.ai is still SENT to loombot.ai, which is where the renewal goes), and `SameSite` is the
  // one that decides a cross-SITE request - these two hosts are ONE site, which is the whole reason the page
  // may live on the relay's origin at all.
  const attributes = setCookieHeader.split(";").slice(1).map((s) => s.trim()).filter((s) =>
    s !== ""
  );
  report.cookie = {
    name: cm[1],
    valueLength: cm[2].length,
    attributes: attributes,
    domain: attributes.find((a) => /^domain=/i.test(a)) ?? "(none: host-only)",
    path: attributes.find((a) => /^path=/i.test(a)) ?? "(none)",
    sameSite: attributes.find((a) => /^samesite=/i.test(a)) ?? "(none)",
    httpOnly: attributes.some((a) => /^httponly$/i.test(a)),
    secure: attributes.some((a) => /^secure$/i.test(a)),
    expires: attributes.find((a) => /^(expires|max-age)=/i.test(a)) ?? "(session cookie)",
  };
  report.account = { identity: who.identity, user: who.user };
  say(
    "test account " + String(who.identity) + "; cookie " + cm[1] + " is " + attributes.join("; "),
  );

  /* ── 3. THE BROWSER, ON THE PHONE'S VIEWPORT, WITH THE COOKIE PLANTED BEFORE THE FIRST REQUEST. ── */
  chrome = await launchChrome({ profile: RIG + "/chrome", width: WIDTH, height: HEIGHT });
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Network.enable", {});
  await chrome.cdp.send("Runtime.enable", {});
  await chrome.cdp.send("Log.enable", {});
  chrome.on("Runtime.exceptionThrown", (p) => {
    const d = p.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    trouble.push(
      "exception: " +
        String(d?.exception?.description ?? d?.text ?? JSON.stringify(p)).slice(0, 400),
    );
  });
  chrome.on("Runtime.consoleAPICalled", (p) => {
    const args = p.args as Array<{ value?: unknown; description?: string }> | undefined;
    const text = (args ?? []).map((a) => String(a.value ?? a.description ?? "")).join(" ");
    if (text !== "") trouble.push((p.type as string) + ": " + text.slice(0, 300));
  });
  chrome.on("Log.entryAdded", (p) => {
    const e = p.entry as { level?: string; text?: string; url?: string } | undefined;
    if (e) trouble.push("log " + String(e.level) + ": " + String(e.text).slice(0, 300));
  });
  chrome.on("Page.frameNavigated", (p) => {
    const frame = p.frame as { url?: string; parentId?: string } | undefined;
    if (!frame || frame.parentId !== undefined || !frame.url) return;
    navigations.push({ url: frame.url, at: Date.now() });
  });
  // WHAT THE BROWSER ACTUALLY PUT ON THE WIRE. The account's session is HttpOnly, so no script can read it -
  // this is the only place the renewal's own `Cookie` header is visible.
  chrome.on("Network.requestWillBeSent", (p) => {
    const req = p.request as { url?: string; method?: string } | undefined;
    if (!req || typeof req.url !== "string" || req.url.indexOf("/apis/client/lease") < 0) return;
    asked.set(String(p.requestId), { url: req.url, method: req.method, at: Date.now() });
  });
  chrome.on("Network.loadingFinished", (p) => {
    const id = String(p.requestId);
    const entry = asked.get(id);
    if (entry === undefined || entry.body !== undefined) return;
    void bodyOf(chrome as Chrome, id).then((text) => {
      entry.body = text;
    });
  });
  chrome.on("Network.responseReceived", (p) => {
    const entry = asked.get(String(p.requestId));
    if (entry === undefined) return;
    const res = p.response as { status?: number; mimeType?: string } | undefined;
    if (res && typeof res.status === "number") entry.status = res.status;
    if (res && typeof res.mimeType === "string") entry.mimeType = res.mimeType;
  });
  chrome.on("Network.requestWillBeSentExtraInfo", (p) => {
    const headers = p.headers as Record<string, string> | undefined;
    if (!headers) return;
    const cookie = headers.Cookie ?? headers.cookie ?? "";
    if (cookie !== "") wire.set(String(p.requestId), cookie);
  });
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  await setCookie(chrome, {
    name: cm[1],
    value: cm[2],
    domain: ".loombot.ai",
    path: "/",
    secure: true,
  });

  /* ── 4. THE DOOR: a pairing code off the pty, typed into the page. ─────────────────────────────── */
  await navigate(chrome, "http://127.0.0.1:" + PORT + "/pairing");
  const codeLine = await transcript.wait(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1] ?? "";
  await until(
    chrome,
    "(() => { const g = document.getElementById('go'); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()",
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  const jar = (await chrome.cdp.send("Network.getCookies", {
    urls: ["http://127.0.0.1:" + PORT + "/"],
  })).result as { cookies?: Array<{ name: string; value: string }> };
  const loombotCookie = (jar.cookies ?? []).map((c) => c.name + "=" + c.value).join("; ");
  if (loombotCookie === "") {
    throw new Error("no loombot session cookie in the browser, so the API is closed");
  }
  const opened = await fetch("http://127.0.0.1:" + PORT + "/apis/sessions", {
    method: "POST",
    headers: { cookie: loombotCookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "the lease renewal probe" }),
  });
  if (!opened.ok) throw new Error("POST /apis/sessions answered " + opened.status);
  say("paired, one session");

  /* ── 5. BIND + APPROVE: the machine becomes a relay device of the test account. ────────────────── */
  await navigate(chrome, "http://127.0.0.1:" + PORT + "/");
  await evaluate(
    chrome,
    "(() => { const f = document.querySelector('form[action=\"/apis/account/bind\"]'); if (!f) return 'no bind form'; f.requestSubmit ? f.requestSubmit() : f.submit(); return 'submitted'; })()",
  );
  await until(chrome, "location.host === 'loombot.ai'", {
    what: "the account's approval page",
    timeoutMs: 30_000,
  });
  const approval = await evaluate<{ url: string; form: boolean }>(
    chrome,
    "({ url: location.href, form: !!document.querySelector('form[action=\"/account/device/approve\"]') })",
  );
  if (approval.url.indexOf("user_code=") < 0) {
    throw new Error("no ?user_code= on the approval page");
  }
  if (approval.form) await pressSelector(chrome, 'form[action="/account/device/approve"] button');
  await transcript.wait(/account: bound device/, "loombot's bound line", 60_000);
  await transcript.wait(/relay: connected/, "loombot's relay: connected", 90_000);
  const section = JSON.parse(await Deno.readTextFile(WORK + "/.loom/relay.json")) as {
    url: string;
  };
  const device = storedDeviceId(section.url) ?? "";
  if (device === "") throw new Error("no device id in relay.json");
  report.device = device;
  say("bound, device " + device);

  // ── 5b. THIS TREE'S OWN CLIENT, IF ASKED FOR: the document stays the edge's, and only the SCRIPT's bytes are
  // this checkout's (`first_message_repro.ts` `serveClientFromTree`, and the cache trap it documents: a script
  // the browser already holds is never requested, so it is never intercepted).
  let servedTree: { url: string; bytes: number; served: () => number } | null = null;
  if (has("--serve-tree")) {
    const mod = await import("file://" + HERE + "lib/first_message_repro.ts") as {
      serveClientFromTree: (
        c: Chrome,
        tree: string,
      ) => Promise<{ url: string; bytes: number; served: () => number }>;
    };
    servedTree = await mod.serveClientFromTree(chrome, CHECKOUT);
    report.servedTree = { url: servedTree.url, bytes: servedTree.bytes };
    say("serving this tree's client: " + servedTree.url + " (" + servedTree.bytes + " bytes)");
  }

  /* ── 6. CONNECT, AND THE BASELINE: a working pair holding a live lease. ────────────────────────── */
  const use = await fetch(ORIGIN + "/account/devices/" + encodeURIComponent(device) + "/use", {
    method: "POST",
    headers: { cookie: cm[1] + "=" + cm[2] },
    redirect: "manual",
  });
  const ticketUrl = use.headers.get("location") ?? "";
  if (use.status !== 303 || ticketUrl === "") {
    throw new Error("Connect answered " + use.status + " with no location - nothing to open");
  }
  const relay = new URL(ticketUrl).origin;
  const relayHost = new URL(relay).host;
  report.relay = relay;
  navigations.length = 0;
  await navigate(chrome, ticketUrl, { timeoutMs: 60_000 });
  await transcript.wait(/relay: peer=.* joined/, "a peer joining the device", 90_000);
  // THE CLAIM RELOADS THE PAGE once the lease is in the store, so the join line may name the document that is
  // being replaced. The baseline is the one AFTER it, and it is a working pair only when its own link says so.
  await until(chrome, "!!(window.__peer && window.__peer.phase)", {
    what: "the re-dialled page's first status",
    timeoutMs: 60_000,
  }).catch(() => undefined);
  await until(chrome, "!!(window.__dial && window.__dial.connected)", {
    what: "the re-dialled page's dial",
    timeoutMs: 30_000,
  }).catch(() => undefined);
  const baseline = await evaluate<Record<string, unknown>>(chrome, credentialExpression());
  report.baseline = baseline;
  report.baselineTrouble = trouble.slice();
  if (baseline.started === null) {
    say("the page never reached startRemote(): " + JSON.stringify(trouble.slice(-6)));
  }
  if (baseline.host !== relayHost) {
    throw new Error("the baseline page is not on the relay: " + String(baseline.href));
  }
  const firstPeer = baseline.peer as { phase?: string } | null;
  if (!firstPeer || firstPeer.phase !== "ready") {
    say("WARNING: the baseline link is " + String(firstPeer && firstPeer.phase) + ", not ready");
  } else {
    say("baseline: a working pair, a lease in sessionStorage, and the page did NOT move");
  }
  await screenshot(chrome, EVIDENCE + "/0-baseline.png");

  /* ── 7. THE COOKIE, AS THE ACCOUNT SEES IT, FROM THE PAGE'S OWN ORIGIN. ─────────────────────────── */
  const withCookie = await evaluate(chrome, cookieDetectorExpression(ORIGIN));
  report.cookieDetector = { withCookie };
  say("cookie detector, session planted: " + JSON.stringify(withCookie));

  const runs = report.runs as Run[];

  /** Back on the relay's own page, which is where this tab's credential lives. */
  const backToRelay = async (page: Chrome, what: string): Promise<void> => {
    const here = await evaluate<string>(page, "location.host").catch(() => "");
    if (here === relayHost) return;
    await navigate(page, relay + "/client/", { timeoutMs: 60_000 }).catch(() => undefined);
    await until(page, "!!(window.__dial || window.__peer)", {
      what: what + ": the relay page after coming back",
      timeoutMs: 30_000,
    }).catch(() => undefined);
  };

  /** ONE FORCED RENEWAL: everything identical except what the account answers, which the caller changes. */
  const forcedRenewal = async (
    name: string,
    differs: string,
  ): Promise<{ run: Run; after: Record<string, unknown> }> => {
    const page = chrome as Chrome;
    // THE PREVIOUS RUN MAY HAVE LEFT, and a page on the account's origin holds none of this tab's relay
    // storage. So each run starts where a person would: back on the relay's own page.
    await backToRelay(page, name);
    const before = await evaluate<Record<string, unknown>>(page, credentialExpression());
    const held = before.credential as { clientId?: string } | null;
    say(name + ": forcing a renewal for client " + String(held && held.clientId));
    // THE TAMPER, THEN A RELOAD: a fresh document is what re-enters `startRemote` and gives the guard a link
    // that is not `ready`. The store is sessionStorage, so a reload keeps the credential and loses nothing.
    const tampered = await evaluate<Record<string, unknown>>(page, tamperExpression());
    if (tampered.ok !== true) throw new Error(name + ": " + String(tampered.why));
    if (tampered.prefixOk !== true) {
      throw new Error(name + ": the tampered lease lost its prefix - " + JSON.stringify(tampered));
    }
    if (tampered.flipped !== true) {
      throw new Error(name + ": the tamper changed nothing - " + JSON.stringify(tampered));
    }
    asked.clear();
    wire.clear();
    const since = Date.now();
    const from = navigations.length;
    await navigate(page, String(before.href), { timeoutMs: 60_000 }).catch(() => {
      /* a page that leaves mid-reload is the answer, not a failure */
    });
    // THE TAMPER HAS TO BITE, AND THIS IS WHAT SAYS SO: the relay must refuse this handshake, or nothing in
    // this run is the page asking for a renewal (a ready link is deliberately silent).
    await until(page, "!!(window.__peer && window.__peer.phase)", {
      what: name + ": the page's first status after the tamper",
      timeoutMs: 30_000,
    }).catch(() => undefined);
    const bit = await evaluate<{ phase?: string } | null>(page, "window.__peer || null")
      .catch(() => null);
    if (bit !== null && bit.phase === "ready") {
      throw new Error(
        name +
          ": the relay ACCEPTED the tampered lease, so the page was never due - this run would " +
          "have measured nothing",
      );
    }
    // THE REQUEST AND ITS ANSWER, READ OFF THE WIRE (CDP) RATHER THAN OFF THE PAGE. A page that leaves on the
    // answer takes its own instrument with it - the revoked run WAS exactly that page until 2026-10-24, and
    // this stays off the wire because the instrument must not depend on the page surviving the answer.
    let id = "";
    for (let i = 0; i < 120 && id === ""; i++) {
      for (const [key, entry] of asked) {
        if (Number(entry.at ?? 0) >= since) {
          id = key;
          break;
        }
      }
      if (id !== "") break;
      const last = navigations.length === 0 ? "" : navigations[navigations.length - 1].url;
      if (navigations.length > from && last !== "" && new URL(last).host !== relayHost) break;
      await sleep(250);
    }
    let status: number | null = null;
    for (let i = 0; i < 40 && id !== ""; i++) {
      const entry = asked.get(id);
      if (entry !== undefined && typeof entry.status === "number") {
        status = entry.status as number;
        break;
      }
      await sleep(250);
    }
    let body = id === "" ? null : await bodyOf(page, id);
    const fromWire = id === "" ? undefined : (asked.get(id)?.body as string | null | undefined);
    if (fromWire !== undefined && fromWire !== null) body = fromWire;
    // Give a 200 the time to reach the store and the page to re-dial, so "did it move" is asked after the
    // answer has been acted on rather than in the middle of acting.
    await sleep(1500);
    const stayedPut = await stayedOn(page, relayHost, 6000);
    let after: Record<string, unknown> = {};
    try {
      after = await evaluate<Record<string, unknown>>(page, credentialExpression());
    } catch (e) {
      after = { evaluateThrew: String(e) };
    }
    const message = after.panelmsg as {
      text?: string;
      links?: Array<{ href: string | null; text: string }>;
    } | null;
    const run: Run = {
      name: name,
      differs: differs,
      status: status,
      body: body,
      cookie: cookieOnWire(asked, wire, since),
      left: !stayedPut,
      landed: String(after.href ?? ""),
      said: String(after.announced ?? ""),
      wayForward: (message && message.links) || [],
    };
    say(
      name + ": status " + String(run.status) + ", cookie " +
        (run.cookie === ABSENT ? "ABSENT" : "present") + ", left " + String(run.left) + " -> " +
        run.landed,
    );
    say(name + ": body " + (run.body ?? "(none)"));
    say(name + ": the page's own operands " + JSON.stringify(after.probe ?? null));
    if (message) say(name + ": #panelmsg = " + JSON.stringify(message.text));
    await screenshot(page, EVIDENCE + "/" + name + ".png").catch(() => 0);
    (report.after as Record<string, unknown>)[name] = after;
    (report.troubleByRun as Record<string, unknown>)[name] = trouble.slice(-12);
    return { run, after };
  };

  if (has("--baseline-only")) throw new Error("baseline only, by request");
  const only = flag("--only") ?? "";

  /* ── r1. A RENEWAL THAT SUCCEEDS MOVES NOTHING: the baseline the fix must not break. ───────────── */
  if (only === "" || only === "r1") {
    const { run, after } = await forcedRenewal("r1-success", "the account takes the renewal");
    runs.push(run);
    const held = after.credential as { lease?: string; exp?: number } | null;
    report.r1 = {
      renewed: run.status === 200 && !run.left,
      credentialAfter: held === null ? null : { exp: held.exp, leaseLength: held.lease?.length },
      wasShortened: (report.baseline as { credential?: { exp?: number } }).credential?.exp,
    };
  }

  /* ── r2. A RENEWAL THE PERSON CAN REPAIR: the request carries no session at all. ────────────────── */
  if (only === "" || only === "r2") {
    // THE COOKIE IS DELETED IN THE BROWSER, so the renewal's request is built without it - exactly "your login
    // was not on this request", the case Xiaohu says must not be a redirect.
    const deleted = await removeAccountCookies(chrome, cm[1], [ORIGIN + "/", relay + "/"]);
    const gone = await evaluate(chrome, cookieDetectorExpression(ORIGIN));
    report.cookieDetectorGone = gone;
    report.cookiesDeleted = deleted;
    if ((gone as { status?: number }).status !== 401) {
      throw new Error(
        "the session cookie is still on the request after deleting " + JSON.stringify(deleted) +
          " - this run could not be the repairable case",
      );
    }
    say("deleted " + JSON.stringify(deleted) + "; detector now " + JSON.stringify(gone));
    const { run, after } = await forcedRenewal(
      "r2-repairable",
      "the request carried no session (401)",
    );
    runs.push(run);
    const doors = run.wayForward;
    const onScreen = (after.visible ?? null) as {
      text?: string;
      hidden?: boolean;
      onScreen?: boolean;
      links?: Array<{ href: string | null }>;
    } | null;
    report.r2 = {
      repaired: run.status === 401 && !run.left && doors.length === 1 &&
        String(doors[0].href ?? "").indexOf(device) > 0 &&
        onScreen !== null && onScreen.onScreen === true &&
        String(onScreen.text ?? "").indexOf("session") > 0,
      doors: doors,
      onScreen: onScreen,
      said: run.said,
      wayForward: run.wayForward,
      panelmsg: after.panelmsg,
      composer: after.composer,
      host: after.host,
    };
  }

  /* ── r3. A REVOKED CREDENTIAL: THE PAGE STAYS AND SAYS WHICH ONE IT WAS. ───────────────────────── */
  if (only === "" || only === "r3") {
    // THE COOKIE COMES BACK FIRST, or the renewal would answer 401 again and this run would prove nothing
    // about revocation. Then the phone is KICKED, through the account page's own route.
    await backToRelay(chrome, "r3-revoked");
    await setCookie(chrome, {
      name: cm[1],
      value: cm[2],
      domain: ".loombot.ai",
      path: "/",
      secure: true,
    });
    const before = await evaluate<Record<string, unknown>>(chrome, credentialExpression());
    const clientId = String((before.credential as { clientId?: string } | null)?.clientId ?? "");
    if (clientId === "") {
      throw new Error(
        "r3-revoked: no clientId in this tab's credential, so there is nothing to kick",
      );
    }
    const kicked = await fetch(
      ORIGIN + "/account/client/" + encodeURIComponent(clientId) + "/revoke",
      {
        method: "POST",
        headers: {
          cookie: cm[1] + "=" + cm[2],
          "content-type": "application/x-www-form-urlencoded",
        },
        redirect: "manual",
      },
    );
    report.r3 = { clientId: clientId, kickStatus: kicked.status };
    if (kicked.status !== 303 && kicked.status !== 200) {
      throw new Error(
        "r3-revoked: the kick answered " + kicked.status + ", so nothing was revoked",
      );
    }
    say("kicked client " + clientId + " -> " + kicked.status);
    const { run, after } = await forcedRenewal("r3-revoked", "the account kicked this phone (403)");
    runs.push(run);
    // THE ONE OF THE FOUR THIS RUN CAN PRODUCE, QUOTED FROM THE ACCOUNT'S OWN SOURCE
    // (`apps/loom-account/src/clients.ts` `renewClient`, 2026-10-24). A verdict that only asked "was something
    // said" is the verdict that let one sentence stand for four, so this asks for the sentence - and for it
    // where a person actually sees it.
    const KICKED = "this client was kicked from the account: its lease runs out and is not renewed";
    const doors = run.wayForward;
    const onScreen = (after.visible ?? null) as {
      text?: string;
      hidden?: boolean;
      onScreen?: boolean;
      links?: Array<{ href: string | null }>;
    } | null;
    Object.assign(report.r3 as Record<string, unknown>, {
      revoked: run.status === 403 && !run.left && doors.length === 1 &&
        String(doors[0].href ?? "").indexOf(device) > 0 &&
        onScreen !== null && onScreen.onScreen === true &&
        String(onScreen.text ?? "").indexOf(KICKED) >= 0,
      stayed: run.status === 403 && !run.left,
      said: run.said,
      doors: doors,
      onScreen: onScreen,
      landed: run.landed,
      why: run.landed.indexOf("why=") >= 0 ? run.landed.split("why=")[1].split("&")[0] : "",
      deviceInAddress: run.landed.indexOf(device) >= 0,
      panelmsg: after.panelmsg,
      composer: after.composer,
    });
  }

  report.navLog = navigations.slice();
  if (servedTree !== null) report.servedTreeCalls = servedTree.served();
  report.troubleAll = trouble.slice();
  report.verdict = {
    "1 the renewal's own answer": runs.map((r) => ({
      run: r.name,
      status: r.status,
      cookie: r.cookie,
      body: r.body,
    })),
    "2 a renewal that succeeds does not move the page":
      (report.r1 as { renewed?: boolean } | undefined)?.renewed ?? "(not run)",
    "3 a repairable failure stays, with a sentence and a way forward":
      (report.r2 as { repaired?: boolean } | undefined)?.repaired ?? "(not run)",
    "4 a revoked credential stays, says the account's own sentence, and offers the account page":
      (report.r3 as { revoked?: boolean } | undefined)?.revoked ?? "(not run)",
  };
} catch (e) {
  report.error = String((e && (e as Error).stack) || e);
  report.trouble = trouble.slice();
  say("FAILED: " + report.error);
} finally {
  try {
    await Deno.writeTextFile(EVIDENCE + "/loombot.log", transcript.clean.join("\n"));
  } catch { /* the evidence dir may be the thing that failed */ }

  // UNBIND, so the test account is where it was: this run's machine row goes, and the rig's device with it.
  const relayJson = await Deno.readTextFile(WORK + "/.loom/relay.json").catch(() => "");
  const deviceId = storedDeviceId(relayJson) ?? "";
  if (deviceId !== "") {
    try {
      const pw = await devLogin(REAL_HOME + "/.loom.dev.vars");
      const re = await fetch(ORIGIN + "/auth/dev", {
        method: "POST",
        headers: { authorization: "Bearer " + pw, "content-type": "application/json" },
        body: "{}",
      });
      const c = ((re.headers.getSetCookie?.() ?? [])[0] ?? "").match(/^([^=]+)=([^;]*)/);
      if (c) {
        const unbound = await fetch(
          ORIGIN + "/account/devices/" + encodeURIComponent(deviceId) + "/revoke",
          {
            method: "POST",
            headers: {
              cookie: c[1] + "=" + c[2],
              "content-type": "application/x-www-form-urlencoded",
            },
            redirect: "manual",
          },
        );
        say("unbind " + deviceId + " -> " + unbound.status);
        report.unbind = unbound.status;
      }
    } catch (e) {
      say("could not unbind: " + String(e));
    }
  }
  try {
    if (chrome !== undefined) await chrome.stop();
  } catch { /* already gone */ }
  try {
    loombot?.kill("SIGKILL");
    await loombot?.status;
  } catch { /* already gone */ }
  await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(report, null, 1) + "\n").catch(
    () => 0,
  );

  // AND THE TREE GOES, with its size said out loud: a rig tree left behind is 130 MB of somebody's disk.
  const size = await sizeOf(RIG);
  if (has("--keep")) {
    say("kept: " + RIG + " = " + size + " (evidence in " + EVIDENCE + ")");
  } else {
    try {
      await Deno.remove(RIG, { recursive: true });
      say("removed " + RIG + ", which was " + size);
    } catch (e) {
      say("could NOT remove " + RIG + " (" + size + "): " + String(e));
    }
  }
  say("report: " + JSON.stringify(report.verdict ?? report.error ?? null));
}

/**
 * EVERY COOKIE OF ONE NAME, by the domain and path each actually has. A planted DOMAIN cookie and a HOST-ONLY
 * one set by the account are two cookies, and `Network.deleteCookies` matches one of them.
 */
async function removeAccountCookies(
  page: Chrome,
  name: string,
  urls: string[],
): Promise<Array<{ domain: string; path: string; hostOnly: boolean }>> {
  const got = (await page.cdp.send("Network.getCookies", { urls })).result as {
    cookies?: Array<{ name: string; domain: string; path: string }>;
  };
  const gone: Array<{ domain: string; path: string; hostOnly: boolean }> = [];
  for (const c of got.cookies ?? []) {
    if (c.name !== name) continue;
    await page.cdp.send("Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
    gone.push({ domain: c.domain, path: c.path, hostOnly: !c.domain.startsWith(".") });
  }
  return gone;
}

/** The account's session cookie is on the request, or it is not: one value the caller compares, not prose. */
/** The `Cookie` header the browser put on this run's renewal, or `ABSENT`. */
function cookieOnWire(
  asked: Map<string, Record<string, unknown>>,
  wire: Map<string, string>,
  since: number,
): string {
  for (const [id, entry] of asked) {
    if (Number(entry.at ?? 0) < since) continue;
    const header = wire.get(id);
    if (header !== undefined && header !== "") return header.split(";")[0];
    return ABSENT;
  }
  return ABSENT;
}

/** The answer's own bytes, as the browser received them. `null` when there were none to read. */
async function bodyOf(page: Chrome, requestId: string): Promise<string | null> {
  try {
    const got = (await page.cdp.send("Network.getResponseBody", { requestId })).result as {
      body?: string;
      base64Encoded?: boolean;
    };
    if (typeof got.body !== "string") return null;
    return got.base64Encoded === true ? atob(got.body) : got.body;
  } catch {
    return null;
  }
}

/** What a rig directory costs on disk, so a run says whether it left anything behind. */
async function sizeOf(dir: string): Promise<string> {
  const out = await new Deno.Command("du", { args: ["-sh", dir], stdout: "piped" }).output();
  return new TextDecoder().decode(out.stdout).split("\t")[0].trim();
}
