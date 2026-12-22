/**
 * Token auth for the HTTP surface. One place, because the check has to happen before every route.
 *
 * **Loopback is a weaker boundary than it looks.** Without a token, any process on this machine can drive
 * every agent — and so can any web page you have open, by making a request to 127.0.0.1. It stops the
 * network, not the browser. That is why the token is the barrier that matters and loopback is the second
 * one, rather than the other way round.
 *
 * **THE CREDENTIAL IS A DEVICE, NOT A TOKEN.** A browser generates a P-256 keypair locally and hands loombot
 * only the public half (`devices.json`); what it carries afterwards is an opaque session id whose sha256 sits
 * in a table in memory (`sessions.ts`). Two consequences:
 *
 *   - **THERE IS NOTHING TO TYPE AND NOTHING TO PASS.** No flag and no environment variable carries a
 *     secret, and no URL does either: a credential in a URL is in the address bar, in the history, in the `Referer` of every
 *     link on the page, in `ps` output and in any access log in front of us. `presented()` reads the cookie
 *     and nothing else, and `startupUrl` prints an address with no secret in it.
 *   - **NO FLAG TURNS THE GUARD OFF, and no empty credential bypasses it.** A flag that disables the only
 *     barrier in front of a process which runs shell commands is not a convenience worth its risk, and an
 *     absent credential must never read as "auth is off" — so `check` has no path to true that does not
 *     consult the tables.
 *
 * **A SESSION IS AN OPAQUE ID.** What a browser carries is a random id whose sha256 sits in a table in memory
 * (`sessions.ts`), and it is what a device signs for (`sessionRoute`). Nothing about the value can be forged —
 * which is the property a SIGNED cookie cannot have, because signing needs a long-lived key that can mint a
 * session for ANY device. The old `loom_token` name and the `v1.` format are refused rather than accepted.
 *
 * What is unchanged is the cookie's SHAPE: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when the request
 * arrived over https — and its LIFETIME: a `Max-Age` on the cookie, and the process's memory. A restart ends
 * every session, and the device signs for another with nobody present. `sessionRoute` sets it and says why
 * each attribute is the way it is; see
 * `tracking:loombot-checks-no-origin-or-host` for what `SameSite` does and does not cover —
 * in particular that another PORT on loopback is the same SITE, which is why the cookie is a barrier against
 * the network and not against a program running beside us.
 */
import { type Device, DeviceRepo, labelFromUserAgent } from "./devices.ts";
import { type NonceTable, SESSION_TTL_MS, type SessionTable } from "./sessions.ts";
import { verifyDeviceSignature } from "./device_auth.ts";
import { INLINE } from "./page_assets.ts";
import { THEME } from "./page_assets.ts";
import { compressResponse } from "./compress.ts";
import { head } from "../shared/document_shell.ts";

/**
 * The address to print at startup: a URL a person can click, with NO token in it.
 *
 * **`0.0.0.0` is rewritten to `127.0.0.1`, because `http://0.0.0.0:port` is not a URL you can visit.**
 * Printing the bind address verbatim would hand out an address that fails in a browser — the wildcard says
 * "every interface", and which one to name is a question this function cannot answer. Loopback is the one
 * that always works from the machine running it, and a remote user needs a hostname we do not know.
 *
 * It no longer carries `?token=`: the token is the one the operator passed, the page asks for it, and a URL
 * is the one place a secret must not be. So this is an address and the login form is the way in.
 */
export function startupUrl(port: number, host = "127.0.0.1"): string {
  const shown = host === "0.0.0.0" || host === "::" || host === "[::]" ? "127.0.0.1" : host;
  return `http://${shown}:${port}/`;
}

/**
 * A fresh token: 32 hex characters from the CSPRNG.
 *
 * `crypto.getRandomValues`, never `Math.random`, and nothing derived from the pid, the clock or the
 * workdir — a token an attacker can compute is not a token. 16 bytes because it has to be pasteable and
 * 128 bits is not the weak link here.
 *
 * Nothing authenticates with this. An APP's registration token is a 32-hex secret of this shape
 * (`registered.ts` mints one and hands it back once), and that is the whole of its use.
 */
export function newToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The cookie name. Scoped per port would be nicer, but a cookie cannot be scoped by port at all.
 *
 * **RENAMED from `loom_token` on 2026-09-22, and the old name is not accepted at all** — not even as a
 * fallback for one release. A cookie called `loom_token` held a bearer copy of the master credential, which
 * is the defect this change exists to remove, so honouring one would keep that credential live in every
 * browser that already has it. A stale cookie therefore fails CLOSED: the browser is sent to the form and
 * plants a session in its place, which costs one login and ends the old shape for good.
 */
const COOKIE = "loom_session";

/**
 * The cookie name for ONE INSTANCE: the prefix above plus a short hash of the scope.
 *
 * **Browsers do not scope cookies by PORT** (RFC 6265: the port is not part of a cookie’s identity), so
 * two loombots on 127.0.0.1 share one cookie jar. With one name between them, logging into the second
 * OVERWRITES the first’s cookie — and the symptom is not an error but a session that quietly drops, on the
 * instance you were not looking at. Distinct names mean the jar holds both, each request carries both, and
 * each server reads only its own.
 *
 * THE SCOPE is the identity, not the port: the port can change between restarts (`--port`, or a conflict
 * resolved by moving) while the scope is what the instance IS, so a cookie keyed to it survives a move and
 * two instances on one folder — which is one instance wearing two ports — deliberately share a session.
 *
 * HASHED rather than spelled because a cookie name may not hold a `/` or a space, and rather than escaped
 * because the name is not for reading: FNV-1a, 32 bits, eight hex characters. **Not a security boundary** —
 * the barrier is the HMAC over the token, which a cookie from another instance fails anyway once it is not
 * even read. This only has to stop two instances from colliding, and it is sync, which the signature
 * (Web Crypto, async) could not be at the point a request is parsed.
 */
export function cookieName(scope: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < scope.length; i++) {
    h ^= scope.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return COOKIE + "_" + h.toString(16).padStart(8, "0");
}

/**
 * Constant-time string comparison.
 *
 * `a === b` on secrets leaks length and prefix through timing. The risk against a loopback server is
 * small, but this is three lines and the alternative is a footnote explaining why we did the sloppy thing.
 *
 * Exported for the same reason it always was: one comparison, in one place. A second comparison written at
 * the route is how one of the two ends up being `===`.
 *
 * ITS CALLERS: the pairing code (`pair_code.ts`) and an app's registration token (`registered.ts`). Comparing
 * a secret is where the timing argument stops being theoretical — a guess can be retried a million times
 * against an oracle that answers slightly sooner the more of it is right — and that is why both use it.
 */
export function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * THE ONE HEADER THIS SERVER READS AS A FACT, and it carries no credential at all.
 *
 * It is written by loombot's OWN relay door and by nothing else (`relay/door.ts` `loopbackDoor`, the single
 * place a relayed request is handed back to this server), from a secret this process minted at boot and
 * has never written anywhere (`serve.ts`). The door DROPS any header of this name that arrived over the
 * wire before it stamps its own, so a phone cannot put one on a request and a value can only exist here if
 * the request really came down this machine's relay link.
 *
 * Nothing in it names a device, a session or an account: what it says is WHICH DOOR, and only the relay's
 * edge can put a browser behind that door (`loom-hq/apps/loom-relay/index.ts` - its own path is the machine, every
 * other path is admitted only with an account-signed client lease for this device). See `viaRelay` for the
 * reading, and `routes.ts` for the one place it is consulted.
 */
export const VIA_RELAY_HEADER = "x-loom-via-relay";

/**
 * DID THIS REQUEST COME DOWN THIS MACHINE'S OWN RELAY LINK?
 *
 * `sameSecret` and not `===`, for the reason it exists: the value is a secret that is compared on a path a
 * caller can retry, and a comparison that answers sooner the more of it is right is an oracle. An absent
 * mark is `false` and not a wildcard: a server with no relay (`routes.ts` `NO_RELAY`) carries an empty
 * string, and an empty string never matches.
 *
 * IT IS A SECOND WAY IN AND IT IS MEANT TO BE. The relay's edge has already refused every browser that
 * held no account-signed client lease for this device, so a request behind this mark is a person's phone
 * and not a stranger; the local door is untouched by it, because no local request can carry the value.
 * What it deliberately does NOT do is mint a session: there is nothing to hold, no cookie to plant and no
 * row in the device table to write, because every request from that browser arrives with the mark on it.
 */
export function viaRelay(req: Request, mark: string | undefined): boolean {
  if (mark === undefined || mark === "") return false;
  return sameSecret(req.headers.get(VIA_RELAY_HEADER) ?? "", mark);
}

/**
 * The session value this request presents, from the cookie, or undefined.
 *
 * THE NAME IS THE INSTANCE'S (`cookieName`) and it is the only thing read: `loom_token` is not a fallback, not
 * for one release — a browser still holding one presents nothing as far as this loop is concerned, which is
 * the fail-closed direction. A `?token=` or `?code=` in the query is not a credential either.
 *
 * **The query string is not consulted, deliberately.** A token in a URL is a token in the history, the
 * `Referer` and the logs, so there is no one-time exchange to make there (see the header comment). The
 * cookie is the only credential this server reads.
 */
function presented(req: Request, cookie: string): string | undefined {
  const cookies = req.headers.get("cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [k, ...v] = part.trim().split("=");
    // THIS instance's name only. A browser sends every loombot's cookie to every loombot (see `cookieName`), so
    // matching a prefix here would reintroduce exactly the cross-instance confusion the name exists to end.
    if (k === cookie) return v.join("=");
  }
  return undefined;
}

/**
 * WHAT THE GUARD NEEDS TO ACCEPT A SESSION: the table to look one up in, the table that says the device
 * behind it still exists, and this request's clock and address.
 *
 * It is OPTIONAL, and `undefined` is the safe direction rather than a convenience: a caller that has no
 * device tables accepts no session at all (`check` reads it as 'a signature or nothing'), so a code path that
 * forgot to pass it refuses everybody instead of admitting everybody.
 */
interface DeviceGate {
  sessions: SessionTable;
  devices: DeviceRepo;
  now: number;
  ip?: string;
}
/**
 * Is this request allowed?
 *
 * ONE path, and no argument disables it. `check` has no path to true that does not consult the tables, so a
 * request carrying nothing — or carrying an id nobody minted, or one whose device is gone — is refused by the
 * same three lines.
 *
 * **ASYNC**, because looking a session up and touching the device's `lastSeenAt` both are.
 *
 * AND IT IS `deviceOf` PLUS ONE SIDE EFFECT, not the only reading of a cookie: the rule itself is the
 * function below, and the guard asks it through this wrapper because a request that is allowed is also a
 * device being SEEN (`touch`, throttled to a minute in `devices.ts`). The two callers therefore share one
 * implementation of 'a live session whose device is still in the table' rather than keeping two in step.
 */
export async function check(req: Request, cookie: string, gate: DeviceGate): Promise<boolean> {
  const device = await deviceOf(req, cookie, gate);
  if (device === undefined) return false;
  await gate.devices.touch(device.id, gate.now, gate.ip);
  return true;
}

/**
 * **WHICH DEVICE THIS REQUEST IS** - the lookup `check` is a comparison of, and the answer one other caller
 * needs: the device panel marks the row it is being read from (loom-hq/docs/remote-access.md 7.6, 'which one is making
 * this request'), and a boolean cannot say that.
 *
 * IT EXISTS BECAUSE A GUARD THAT ANSWERED ONLY YES/NO PUSHED THE REST OF THE RULE ONTO ITS SECOND CALLER.
 * The panel could not be handed 'true'; given only that, it would have to resolve the cookie again itself,
 * which is a SECOND copy of 'a session id, against the table, whose device is still live' - and two copies of
 * an authentication rule are a pair that agrees exactly until the day one of them changes.
 *
 * IT IS READ ONLY, DELIBERATELY: no `touch`, no write, no side effect. Recording that a device was seen is
 * the GUARD's job, once per request, and it has already done it by the time any route runs - a second touch
 * here would be a second writer of `lastSeenAt` for one request, for a number the throttle would throw away.
 *
 * IT IS NOT A SECOND WAY IN. `check` is this lookup plus one comparison, on the same three lines, so every
 * refusal that closes the server closes this as well - and no route is reachable by asking the more detailed
 * question instead.
 */
export async function deviceOf(
  req: Request,
  cookie: string,
  gate: DeviceGate,
): Promise<Device | undefined> {
  const given = presented(req, cookie);
  if (!given) return undefined;
  const held = await gate.sessions.verify(given);
  if (held === null) return undefined;
  return gate.devices.live(held.deviceId, gate.now);
}

/**
 * THE DOOR'S NAME CHECK - `Host` and `Origin`, the defence no credential scheme replaces.
 *
 * Two holes it closes, both recorded before it existed
 * (`tracking:loombot-checks-no-origin-or-host`, gaps 2 and 3):
 *
 *   gap 2  `SameSite` is per-SITE and **the PORT IS NOT PART OF A SITE**, so a page served from
 *          `127.0.0.1:9999` is same-site with loombot on `:7777` and its cookie IS sent.
 *   gap 3  DNS rebinding arrives with `Host: evil.com` - a name this server was never told about.
 *
 * WHAT IS ACCEPTED:
 *
 *   Host     a loopback name (`127.0.0.1`, `localhost`, `[::1]`), or a name the operator DECLARED with
 *            `--public-host`. That flag is how a server listening only on loopback is told what else it is
 *            called - a tunnel's name - and the recipes in `loom-hq/docs/remote-access.md` pass it.
 *   Origin   WHEN PRESENT, its `host:port` must equal the request's `Host` exactly. That is the whole of
 *            ABSENT IS FINE AND MUST STAY FINE: curl, a script and loom's own tooling send no Origin, and
 *            refusing them would break the way this server is most often driven.
 *
 * Returns a Response to REFUSE, undefined to let the request through. The refusal teaches, because the fix
 * is one flag and a 403 nobody can act on is a lockout.
 */
export function originAndHostRefusal(
  req: Request,
  publicHosts: readonly string[] = [],
): Response | undefined {
  const host = (req.headers.get("host") ?? "").trim();
  const declared = publicHosts.map(hostName).filter((n) => n !== "");
  if (host !== "" && !isLoopbackHost(host) && !declared.includes(hostName(host))) {
    return nameRefusal(host, declared);
  }
  const origin = (req.headers.get("origin") ?? "").trim();
  if (origin === "") return undefined;
  let from: URL;
  try {
    from = new URL(origin);
  } catch {
    // A present but unparseable Origin is a client pretending, not a browser navigation.
    return originRefusal(origin, host);
  }
  // **The authority, PORT INCLUDED** - and that is the whole of gap 2: a page on `127.0.0.1:9999` is
  // same-SITE with loombot on `:7777` (the cookie IS sent), but it is a DIFFERENT ORIGIN and must not be
  // able to use the session. A tunnel's Origin matches the Host it dialed, so this needs no configuration.
  if (from.host.toLowerCase() === host.toLowerCase()) return undefined;
  // **A DECLARED NAME IS ACCEPTED HERE TOO, and it is not a loophole - it is the same door, named.** A proxy
  // that REWRITES `Host` (nginx's default is `$proxy_host`, not `$host`) makes Origin and Host disagree for a
  // perfectly legitimate same-origin request, and the answer to that is to declare the name once rather than to
  // trust a header. What the rule still refuses is an Origin naming a site nobody declared - which is the hole.
  if (declared.includes(hostName(from.host))) return undefined;
  return originRefusal(origin, host);
}

/**
 * `host[:port]` with the port off - what a NAME comparison needs and no more.
 *
 * Colons are counted rather than split on: `[::1]:7777` keeps its brackets, and a bare `::1` has TWO colons
 * and no port at all, so splitting at the first one would turn it into `:` and refuse a legitimate client.
 */
function hostName(hostPort: string): string {
  const h = hostPort.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    if (end >= 0) return h.slice(0, end + 1);
  }
  const first = h.indexOf(":");
  if (first < 0 || first !== h.lastIndexOf(":")) return h;
  return h.slice(0, first);
}

/** A loopback NAME from a header. Not quite `isLoopback`, which takes a bind ADDRESS rather than a header. */
function isLoopbackHost(hostPort: string): boolean {
  const h = hostName(hostPort);
  return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]" ||
    h === "[0:0:0:0:0:0:0:1]";
}

function nameRefusal(host: string, declared: readonly string[]): Response {
  return new Response(
    "403 this loombot does not answer to that name\n\n" +
      "Host: " + host + "\n\n" +
      "loombot listens on 127.0.0.1 and answers to loopback names, plus any name given with --public-host.\n" +
      "If you reach it through a tunnel, name the tunnel:\n" +
      "    loombot --public-host <the tunnel hostname>\n" +
      (declared.length ? "\nDeclared here: " + declared.join(", ") + "\n" : ""),
    { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

function originRefusal(origin: string, host: string): Response {
  return new Response(
    "403 cross-origin\n\n" +
      "Origin: " + origin + "\n" +
      "Host:   " + (host || "(none)") + "\n\n" +
      "An Origin that is present must match the Host this request arrived at. A port is not a site, and a\n" +
      "page on another site must not be able to use this session. A client that sends no Origin is not\n" +
      "affected.\n",
    { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

/**
 * Whether the browser reached us over https, including through something that terminated the TLS.
 *
 * `x-forwarded-proto` because the TLS is terminated in front of us in every deployment that has any: the
 * request this process sees is plain http, and only the proxy knows the browser spoke https. First value of
 * the list, since a chain of proxies appends.
 */
export function overHttps(req: Request): boolean {
  if (new URL(req.url).protocol === "https:") return true;
  return (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim() === "https";
}

/**
 * Whether a person with a browser is on the other end, and can therefore be shown a form.
 *
 * **The WebSocket upgrade is excluded explicitly rather than by luck.** A redirect answering a handshake is
 * worse than a 401: the client cannot follow it, so it reports a broken socket instead of "you are not
 * logged in". The same goes for a `fetch` and a JSON client — a login FORM is useless to all three, so they
 * keep the plain-text 401 that says where the token comes from.
 */
export function wantsHtml(req: Request): boolean {
  if ((req.headers.get("upgrade") ?? "").toLowerCase() === "websocket") return false;
  return (req.headers.get("accept") ?? "").toLowerCase().includes("text/html");
}

/**
 * THE DOOR'S ONE NAME (`loom-hq/docs/remote-access.md` section 7.4d). Everything a caller may reach WITHOUT a session
 * lives under this prefix - and it is a prefix rather than a list of names on purpose: an alias is a second
 * name the guard has to exempt, and every one of those is a place the rule can be forgotten. The route match
 * (`routes.ts`) and the redirect that sends a browser here (`toPairing`) both read THIS constant, so the two
 * cannot disagree about where the door is.
 */
export const PAIRING_PREFIX = "/pairing";
/**
 * The path to come back to after logging in, or "/" if it is not one we may send a browser to.
 *
 * **An open redirect on a login form is the classic hole in one**: a link to
 * `/pairing?next=https://evil.com` shows OUR form, and a person who types the token is then standing on a
 * page that looks like it followed from logging in here. So `next` is a LOCAL PATH or it is replaced.
 *
 * A single leading slash and nothing else: `//evil.com` is a scheme-relative URL naming a host, and `/\` is
 * the same thing to browsers that normalise the backslash.
 *
 * Whitespace and control characters go too, since a newline in a `Location` header is a response-splitting
 * attempt rather than a path. Spelled as a codepoint check and not as a regex: a `\u0000-\u001f` class trips
 * `no-control-regex`, and silencing a lint rule in order to say "no control characters" reads worse than the
 * loop does.
 */
export function safeNext(next: string | null | undefined): string {
  const n = next ?? "";
  if (!n.startsWith("/")) return "/";
  if (n.startsWith("//") || n.startsWith("/\\")) return "/";
  for (const ch of n) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) return "/";
  }
  return n;
}
/**
 * THE DEVICE'S OWN HALF OF THE DOOR, ONCE, FOR BOTH PAGES THAT NEED IT (2026-10-06).
 *
 * A constant rather than a call at each use site, and ONE SOURCE (2026-10-15): these bytes are the build's
 * output for `client/device.js` (`loombot/page_assets.ts` `INLINE.device`, from `tools/page_build.ts`
 * `inlineDevice`), and the panel imports that same module -- so the pairing page and the panel cannot
 * drift about what a device signs, which is the whole reason this code has one copy.
 *
 * IT IS INLINE AND MUST BE: /pairing is answered before a session exists, and every file under /assets is
 * behind the same door as the pages, so a `<script src>` here would be a 401 on the one page that opens
 * the door. The door's own path is a build-time constant (`LOOM_DOOR`, `tools/page_build.ts`), which is
 * why this is a read of the built value rather than a call that must be told which door to serve.
 */
const DEVICE_SCRIPT = INLINE.device;

/**
 * The 401 body: the shortest true ANSWER, which is where the door is and the one thing to do at it.
 *
 * Plain text, because the clients that get one cannot use a form. What it deliberately leaves OUT is how the
 * door works - that this server takes a paired device rather than a key, what the browser is left holding
 * afterwards, and the `loom_session_<...>` shape that answers it. Those are notes for whoever reads the guard
 * and they are in this file; a person holding a 401 from a CLI needs to know what to DO.
 */
export function unauthorized(): Response {
  return new Response(
    "401 unauthorized\n\nOpen /pairing in a browser and type the six-digit code loombot printed in its\n" +
      "terminal.\n",
    { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

/**
 * A GLOBAL LIMIT ON GUESSING - and it is global ON PURPOSE.
 *
 * Through a tunnel every request arrives FROM LOOPBACK, so a per-peer bucket would be one bucket; writing it
 * as a per-peer map would be the same behaviour with a line of fiction in it. What it buys is that guessing
 * stops being measurable: the first five failures are free, then the wait doubles to a minute, and a success
 * clears the counter. Nothing is persisted, so a restart is a fresh five - the honest boundary of a stopgap
 * whose replacement is per-device keys (`loom-hq/docs/remote-access.md` step 2).
 */
const LOGIN_FAILURES = { count: 0, untilMs: 0 };

/** Zero for the first five, then 1s doubling to a minute. Exported so a test can drive the curve itself. */
export function loginBackoffMs(failures: number): number {
  if (failures <= 5) return 0;
  return Math.min(60_000, 1000 * 2 ** (failures - 6));
}

export function noteLoginFailure(nowMs = Date.now()): number {
  LOGIN_FAILURES.count += 1;
  const wait = loginBackoffMs(LOGIN_FAILURES.count);
  LOGIN_FAILURES.untilMs = nowMs + wait;
  if (wait > 0) {
    // STDERR, once per refused window: an operator should be able to see somebody trying, and never see WHAT
    // they tried.
    console.error(
      "[loombot] login refused: " + LOGIN_FAILURES.count + " failures, waiting " +
        Math.round(wait / 1000) + "s",
    );
  }
  return wait;
}

export function noteLoginSuccess(): void {
  LOGIN_FAILURES.count = 0;
  LOGIN_FAILURES.untilMs = 0;
}

/** The 429 while a backoff is in force, or undefined when a guess may be tried. */
export function loginRefusal(nowMs = Date.now()): Response | undefined {
  if (nowMs >= LOGIN_FAILURES.untilMs) return undefined;
  const secs = Math.max(1, Math.ceil((LOGIN_FAILURES.untilMs - nowMs) / 1000));
  return new Response(
    // NOTHING TO CHECK ANY MORE (2026-10-05): this used to end "or check the token loombot was started
    // with", and there is no token to check - a device holds a key, and nobody types a secret any more.
    // Waiting is the only thing true for every caller.
    "429 too many attempts\n\nWait " + secs + "s and try again.\n",
    {
      status: 429,
      headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(secs) },
    },
  );
}

/**
 * Send a browser to the form, remembering where it was going.
 *
 * 303 rather than 302: the method is reset to GET on purpose, so a POST that lost its cookie does not get
 * replayed as a POST against the connect page. `next` is validated on the way IN as well as on the way out,
 * because the path it names came from the request line.
 *
 * **NO QUERY SURVIVES THIS REDIRECT.** `next` names a PATH and nothing else: a redirect is the wrong place to
 * carry a query, and a pairing code is typed into the page rather than carried in a URL.
 */
export function toPairing(path: string): Response {
  // **A NAME WE DELETED IS NOT WHERE ANYBODY LANDS.** The guard sends an unauthenticated browser to the
  // door whatever it asked for, and carries the path in `next` so pairing lands you where you were going.
  // That is right for a path that exists and wrong for one we removed: a stale bookmark of `/connect` (the
  // door BEFORE it was renamed, Xiaohu 2026-10-05) was sent to `/pairing?next=/connect`, and the reward for
  // typing the code was a 404 under the old name. An alias is gone or it is not gone; these two are gone, so
  // they land at the panel like every other request that has nothing to return to.
  // **THE DOOR IS NOT SOMEWHERE A SIGNED-IN DEVICE LANDS EITHER** (Xiaohu, 2026-10-08, paired on a
  // laptop and watched it reload once a second). `/pairing` is served above the guard, so nothing should
  // ever send a browser there as a destination - but if `next` IS `/pairing`, the page signs the device in
  // and lands it back on `/pairing`, which signs in again and lands again: a page that never sits still,
  // and the code on the terminal is replaced by a reload before anybody can type it. The answer for the
  // door is the same as for the two deleted names - the panel - because a device that can sign itself in
  // has nothing to do at the door.
  const next = path === "/connect" || path === "/login" || path === PAIRING_PREFIX
    ? "/"
    : safeNext(path);
  return new Response(null, {
    status: 303,
    headers: { location: `${PAIRING_PREFIX}?next=${encodeURIComponent(next)}` },
  });
}

/** Whether an address is loopback — the only bind where the network is not also a caller. */
export function isLoopback(host: string): boolean {
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
}

/**
 * THE DOOR: one code field and a button, and the way in to everything else.
 *
 * It is IDENTICAL FOR EVERY CALLER — nothing about it depends on where a request came from — and it is
 * reachable without a session, because it is how a session is obtained. What it discloses is a sentence
 * about where a code comes from: nothing is listed, nothing is read from the workspace, and NO CREDENTIAL
 * IS EVER RENDERED INTO IT. `pairingRoute` drives the three exchanges it needs (`enrollRoute`,
 * `challengeRoute`, `sessionRoute`); see `loom-hq/docs/remote-access.md` 7.4d.
 *
 * **THE PATH IS `/pairing`** (`PAIRING_PREFIX`), the only name the door has: an alias would be a second route
 * the guard has to exempt, which is what the one-prefix rule exists to prevent.
 *
 * **Self-contained on purpose.** The published sheet is inlined - as THE BUILD MINIFIED IT, not as it was
 * authored (2026-12-11): the authored string carries CARD IDS in its comments (`t20261021-063446-f637`), and this
 * page's own test refuses any run of six digits on it, correctly, because a card id is exactly the shape a person
 * could mistake for a pairing code. Inlining the built bytes keeps the property and the sheet is four times
 * smaller. It is inlined rather than linked, exactly as `serve.ts` and `web.ts` each inline their
 * own, rather than pulled from a stylesheet route — a stylesheet this page loaded would have to be reachable
 * WITHOUT auth too, and one unauthenticated route is a smaller surface to reason about than two. There is
 * also no SUB-RESOURCE request on it, which is the property that keeps the page from telling a third party
 * which loombot a person is on.
 *
 * **The script is inline for the same reason**: a `/pairing.js` would be a second thing reachable without a
 * session. It generates the device's key in the device, and signs the challenge (`device_auth.ts`).
 */
/**
 * THE PAIRING PAGE: the terminal's six-digit code, a key made ON THIS DEVICE, and a way in for a browser
 * that cannot run the script.
 *
 * **THE PAGE NOW CARRIES A SCRIPT, AND THAT IS THE WHOLE CHANGE** (2026-10-05). It used to argue the other
 * way - "a form that posts to a URL is the whole interaction, and JavaScript could only make it fail in more
 * ways" - and that was true while a code bought a session. It cannot be true any more: the credential a device
 * holds is a PRIVATE KEY that must never leave it, so the key has to be generated here, by this page, and only
 * its public half goes to the server. What the page buys for it: `extractable: false`, so the key is not
 * readable even by script running on this origin, and a store (IndexedDB) that keeps it across navigations.
 *
 * **NO SECOND UNAUTHENTICATED ROUTE.** The script is INLINE rather than a `/pairing.js`, because a separate
 * file is a second thing reachable without a session, and the one-prefix rule (`PAIRING_PREFIX`) is what makes
 * "what can a stranger reach" answerable by reading one `if`. Inline also keeps the page free of sub-resource
 * requests, so it still tells no third party which loombot a person is on.
 *
 * **A SECURE CONTEXT IS REQUIRED, AND SAYING SO IS PART OF THE PAGE.** `crypto.subtle` is undefined on an
 * insecure origin - a LAN address over plain http - and a page that silently did nothing there would be the
 * worst possible answer. It says which origins work instead (loopback and https).
 *
 * **NOTHING IS EVER RENDERED BACK**, and there is nothing to render: the page is given a destination and the
 * script's own constants, and it is handed no credential of any kind. The code a person types is read by the
 * script and sent straight to `enrollRoute` — it never passes through this string.
 *
 * **THE PAGE SAYS WHAT TO DO, AND NOTHING ABOUT HOW IT WORKS** (2026-10-05). It used to open with a second
 * sentence narrating the mechanism at the person: "This browser then becomes a DEVICE of this loombot: it
 * generates a key of its own that never leaves it, and the server is told only the public half." That is the
 * design, and it is described ABOVE; what the page keeps is the instruction and the two facts that change what
 * a person does - five minutes, once.
 *
 * **THE INSTRUCTION IS HIDDEN IN THE SERVED BYTES, AND THE SCRIPT PUTS IT UP** (Xiaohu's flash, 2026-10-05).
 * Every time he reopened loom on his phone, this page appeared for under a second before the chat page did. The
 * page RESUMES correctly - the script reads the device key out of IndexedDB, POSTs /pairing/challenge, signs the
 * nonce and POSTs /pairing/session - but the sentence was static markup that painted in the meantime: a
 * perfectly good door, held open in front of somebody whose key was already in the lock. So `#ask` and `#row`
 * are `hidden` in the bytes below and `askForCode()` is the only thing that reveals them, because only the
 * script knows whether a code is this device's next move. The `<h1>` stays: it is true either way.
 *
 * **THE CODE BOX IS `min-width:0` TO STOP IT OVERFLOWING A PHONE.** Measured in Safari at 390x844: the box ran
 * 61px past the right edge and the button was off screen (see the rule below). The font-size is untouched at
 * 20px (--type-title), well above the 16px below which iOS zooms a focused text-entry field. Everything else
 * on the page inherits body's --type-body (16px), which is the body size this page is read at.
 *
 * **AND IT IS TOLD WHETHER THE DOOR SHOWED A CODE, RATHER THAN GUESSING** (2026-11-08). That is the one
 * fact the script cannot read for itself: a request the guard sent here is served WITHOUT a code, because
 * this browser may well sign itself in (`pair_code.ts` `pairDoor`). So the server says which arrival this
 * was, and the page asks for a code (`codeRoute` below) only when there is none behind it AND its own
 * sign-in has failed. A page that inferred it from `next` would be a second copy of the rule - and a wrong
 * one, since `next` is reduced to `/` before the page ever sees it.
 */
function pairingPage(next: string, codeShown: boolean): string {
  // THE DESTINATION IS THE SERVER'S, NOT THE SCRIPT'S: `safeNext` has already reduced it to a local path or
  // to the empty string, and `JSON.stringify` is what makes it one quoted value in the script below. A page
  // that read `next` from its own URL instead would be validating it with a `startsWith("/")` — which
  // `//evil.com` passes.
  return head("loombot — pair this device") + `
<style>
${THEME.text}
/* THIS SHEET IS loombot's THIRD PAGE SHEET, AND IT IS NOT THE SHELL'S (2026-10-09). web_test.ts's spacing
   guard reads SHEET_TEXT.product and SHEET_TEXT.panel and NAMES them; this one is out of its scope deliberately, not by
   oversight, and the reason is structural: the scale is declared in the SHELL sheet's own :root
   (shared/sheet_text.ts, --sp-1..5), while THEME_CSS - the only sheet interpolated above - publishes the
   palette and the type scale's :root (the two faces, the --type-* sizes and the --lh-* line heights, which
   every rule below spends) and no --sp-*. So this page cannot spend a step of the scale without moving the
   scale out of the shell sheet, which is a decision about where the rhythm is PUBLISHED (THEME_CSS is also
   served at /theme.css, to apps) - not a sweep of this file.

   **WHAT IS CHECKED, AND WHAT IS NOT.** The faces and the sizes ARE, by a test of the page that is actually
   served: tests/web_test.ts renders pairingRoute() and reads this sheet out of those bytes - the body's face
   and size, every font-size, the font shorthand, the absence of a literal stack, and the code box as the one
   monospace run. THE SPACING IS NOT, because no --sp-* reaches this page, so the allowlist marker the
   spacing scan looks for would be a claim about a test that never looks here: do not add one.

   AND THE PAGE WEARS THE PROSE FACE (issue #86, 2026-12-21): the body rule spends --type-face-prose at
   --type-body/--lh-body, so the label, the hint, the button and the note are prose by INHERITANCE and no
   rule names a face for them. The sheet writes NO literal font stack: the one monospace run is the code box,
   a literal the terminal printed and the person types back, and it spends --type-face-mono. */
body { margin:0; font-family:var(--type-face-prose); font-size:var(--type-body); line-height:var(--lh-body); background:var(--bg); color:var(--fg) }
main { max-width:460px; margin:0 auto; padding:12vh 24px }
/* THE LABEL IS THE SHELL'S .blocklab, rule for rule: --type-label at --lh-label, weight 600, .08em of
   letter-spacing, uppercase, --head. A page title of one short uppercase line is a label, not a heading. */
h1 { font-size:var(--type-label); line-height:var(--lh-label); letter-spacing:.08em; text-transform:uppercase; color:var(--head); font-weight:600; margin:0 0 14px }
p.hint { color:var(--dim); margin:0 0 18px }
/* NO form SELECTOR: there is no <form> on this page any more, so half of that selector could never match.
   The script drives the three exchanges itself, and a POST to /pairing is a 405 (tests/loombot_pairing_test.ts). */
.row { display:flex; gap:8px; margin:0 0 18px }
/* NOTHING THAT ASKS A PERSON TO ACT IS PAINTED BEFORE THE RESUME HAS AN ANSWER (Xiaohu, 2026-10-05). #ask and
   #row are hidden in the served bytes, because a device that has signed itself in before has nothing to type:
   by the time this page is on screen its script is reading IndexedDB and, on the usual path, leaving. The
   instruction is true either way - it is just not THIS device's next move - so it waits for the answer.
   [hidden] HAS TO BE RESTATED FOR #row, and not for #ask: .row is display:flex, and an AUTHOR display rule
   outranks the user agent's own [hidden] { display:none } whatever the specificity, so the attribute alone was
   a dead switch and the box painted anyway (the same trap as #provform, shared/web_panel_css.ts). */
#ask[hidden], #row[hidden] { display:none }
/* min-width:0 IS LOAD-BEARING, and this is the phone fix (Xiaohu, 2026-10-05). A flex item is
   min-width:auto, and an <input> with no size attribute has a ~20-character intrinsic minimum: 409px at
   20px type with .4em of letter-spacing. flex:1 could not shrink it, so at 390px the box ran 61px off the
   right edge and the button was off screen entirely. The font-size stays --type-title (20px) - well clear
   of the 16px below which iOS zooms a focused text-entry field - and this is the page's ONE monospace run. */
input { flex:1; min-width:0; background:var(--panel); color:var(--fg); border:1px solid var(--line); border-radius:4px; padding:8px; font:inherit }
input:focus { outline:none; border-color:var(--line-hover) }
/* text-indent CANCELS THE TRAILING LETTER-SPACE (measured in Chrome: with .4em of letter-spacing the ink of
   six digits sits 3.64px LEFT of the box's centre, because the spacing is added after the last digit too -
   and a text-indent shifts a CENTRED line by half its value, so .4em moves it 4px, residual 0.36px). */
input.digits { font-family:var(--type-face-mono); letter-spacing:.4em; text-indent:.4em; font-size:var(--type-title); text-align:center }
button { background:var(--line); color:var(--fg); border:0; border-radius:4px; padding:8px 14px; font:inherit; cursor:pointer }
button:hover { color:var(--ok) }
button:disabled { opacity:.5; cursor:default }
/* p.err IS APPLIED, AND THAT IS THE CHOICE TAKEN (2026-10-05): an error used to keep the HINT styling - --dim,
   the quietest thing here - because this rule had no wearer. Deleting it would have left a refusal reading as
   an instruction, which is the same failure as telling somebody a correct code was refused, so sayErr() in the
   script wears it instead. NO ALLOWLIST MARKER HERE - see the note at the top of this sheet: nothing in this sheet
   is read by the spacing guard, so the marker would claim a test that never looks. The 8px and 14px below are
   numbers this page ALREADY uses (the row gap and an input padding; the h1 margin below itself), not steps.
   No font-size here on purpose: it inherits the page's own --type-body (16px), and the one control a person
   TYPES in - the code box - spends --type-title (20px). */
p.err { color:var(--danger-fg); background:var(--danger-bg); border-radius:6px; padding:8px; margin:14px 0 0 }
</style></head><body>
<main>
<h1>loombot — pairing</h1>
<p class="hint" id="ask" hidden>Type the six-digit code printed on the terminal loombot is running in — good for five minutes,
once.</p>
<div class="row" id="row" hidden>
<input class="digits" id="digits" inputmode="numeric" autocomplete="one-time-code" maxlength="6"
placeholder="code" aria-label="pairing code" spellcheck="false">
<button id="go" type="button">pair</button>
</div>
<p class="hint" id="note"></p>
<noscript><p class="hint">Pairing needs JavaScript.</p></noscript>
</main>
<script type="module">
// THE DEVICE'S OWN HALF OF THE DOOR IS NOT DECLARED HERE (2026-10-06, moved 2026-10-15): it is
// client/device.js, built into the bytes interpolated into this page's own module script below - inline,
// as every other byte of this page is, because a second thing under the door reachable without a session
// is what the one-prefix rule forbids. THE PANEL RUNS THE SAME BYTES: its own read meets the same
// 401 when the session's Max-Age runs out, and it must answer that without leaving the page.
${DEVICE_SCRIPT}
const asked = ${JSON.stringify(next)};
// WHETHER A CODE IS ALREADY ON THE TERMINAL FOR THIS ARRIVAL: the server's answer, not this script's guess.
// false means the door showed none - this browser was sent here by the guard - so there is nothing behind the
// box until it is asked for, and it is asked for only after a sign-in has failed.
let showed = ${codeShown ? "true" : "false"};
const row = document.getElementById("row");
const ask = document.getElementById("ask");
const digits = document.getElementById("digits");
const go = document.getElementById("go");
const note = document.getElementById("note");
function say(text) { note.textContent = text; note.className = "hint"; }
// AN ERROR IS NOT A HINT, and the class name is the whole of the difference: p.hint is --dim, the quietest
// thing on this page, while a refusal is the loudest thing on it. So the note is ONE <p> whose class follows
// its words (p.err is the rule below, and it was dead until this line wore it).
function sayErr(text) { note.textContent = text; note.className = "err"; }
/**
 * THE ONLY PLACE THIS PAGE ASKS A PERSON FOR ANYTHING (Xiaohu, 2026-10-05).
 *
 * The sentence and the box are HIDDEN in the served bytes, and this is the one thing that puts them up - so
 * "a code is what this device needs next" is decided in a single place, and no branch can leave a person in
 * front of a door that never opened. main() arrives here when there is no stored device at all, and when a
 * stored one could not sign itself back in; the failure handler at the bottom arrives here too, because a
 * sign-in that threw is a sign-in that did not happen.
 *
 * canEnroll is false where crypto.subtle is gone - an insecure origin, where this page cannot make the
 * key a code would be spent on. The instruction still goes up (it is what the page is for); the box does not,
 * because a control that cannot work is the same wrong answer as a code nobody needs.
 */
function askForCode(canEnroll) {
  ask.hidden = false;
  if (!canEnroll) return;
  row.hidden = false;
  digits.focus();
  askDoorForCode();
}
/**
 * ASK THE DOOR FOR A CODE - ONCE, AND ONLY WHEN THE DOOR DID NOT SHOW ONE (2026-11-08).
 *
 * This is the one request that separates "this browser can sign itself in" from "this browser cannot", and
 * it is made HERE because the key that answers the question is in this browser's IndexedDB, where no server
 * can see it. So the page tries FIRST (signIn, below) and asks only after that failed: a browser whose key
 * is still good lands on next and this never runs, which is why the terminal stays untouched for it. A
 * browser whose key is gone - cleared site data - or refused reaches this, and the six digits appear.
 *
 * NOTHING WAITS ON IT. The box is the person's next move and it goes up now; the digits go to a terminal
 * this script cannot see, by the same non-rotating showing a request for the page has always got. Once only:
 * showed is this page's record that a code is behind the box it just put up.
 */
function askDoorForCode() {
  if (showed) return;
  showed = true;
  loomDevice.post(loomDevice.DOOR + "/code", {}).catch(() => {});
}
function land(next) {
  location.replace(typeof next === "string" && next.startsWith("/") ? next : "/");
}
function withNext(body) { return asked === null ? body : { ...body, next: asked }; }
async function pair(typed) {
  go.disabled = true;
  say("Pairing…");
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const pub = loomDevice.b64u(await crypto.subtle.exportKey("spki", keys.publicKey));
  const answer = await loomDevice.post(loomDevice.DOOR + "/enroll", withNext({ code: typed, pub }));
  if (!answer.ok) {
    go.disabled = false;
    sayErr(loomDevice.waitSentence(answer) ?? answer.value?.error ?? "That code was not accepted.");
    return;
  }
  await loomDevice.write({ key: keys.privateKey, id: answer.value.device.id });
  land(answer.value.next);
}
async function main() {
  // NO SECURE CONTEXT, NO KEY: say which origins work instead of failing silently. An insecure origin has no
  // crypto.subtle at all, so a LAN address over plain http cannot pair - by design, not by accident.
  if (!crypto?.subtle) {
    sayErr("Pairing only works over https, or on the machine loombot runs on.");
    askForCode(false);
    return;
  }
  go.addEventListener("click", () => submit());
  digits.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); submit(); }
  });
  // THE SIGN-IN IS ONE CALL, AND IT IS THE PANEL'S TOO (client/device.js): read the stored key,
  // take a nonce, sign it, exchange it for a session. It REPORTS what happened rather than moving a page,
  // which is exactly what lets the panel keep reading on the same answer; HERE the page moves, because
  // somebody opened the door on purpose and the landing is the thing they asked for.
  const back = await loomDevice.signIn(asked);
  if (back.ok) {
    land(back.value && back.value.next);
    return;
  }
  // A SIGN-IN THAT CAME BACK REFUSED HAS ALREADY SAID WHY (back.why) - a revoked device, a server that
  // answered nothing, a throttle. A device with no stored key has nothing to say, and a sign-in that threw
  // is on the same path: the failure handler at the bottom. Both are the same next move, which is why both
  // come through the one helper.
  if (back.why) sayErr(back.why);
  askForCode(true);
}
function submit() {
  const typed = digits.value.trim();
  if (typed.length === 0) return;
  pair(typed).catch((e) => sayErr("Pairing failed: " + (e?.message ?? e)));
}
// A BACK NAVIGATION INTO THIS PAGE IS A PERSON ASKING FOR THIS PAGE (Xiaohu, 2026-10-05). A page restored from
// the back/forward cache runs NO script, so this is the only thing that can answer it - and what it does is put
// the ask up: the RESUME IS NOT RE-RUN. Bouncing somebody who came back on purpose (to pair a second device, or
// to redo an attempt they did not like) is its own wrong answer, and the bare <h1> they would otherwise be left
// on is the one this whole change exists to stop. Revealing here is not the flash: the flash was an ask painted
// at somebody who had asked for the PANEL. persisted is the whole guard - an ordinary arrival fires pageshow
// too, with it false - and the box still obeys the same rule as everywhere else: no key, no box.
addEventListener("pageshow", (event) => { if (event.persisted) askForCode(!!crypto?.subtle); });
// A RESUME THAT THREW IS A RESUME THAT DID NOT HAPPEN - a fetch that never landed, a stored key this browser
// will not use - and what is owed then is the door, not a sentence with no next step in it.
main().catch((e) => { sayErr("Pairing failed: " + (e?.message ?? e)); askForCode(true); });
</script>
</body></html>
`;
}

/**
 * The response carrying the form.
 *
 * `no-store` because a cached login page is served to the next person at this browser, and `no-referrer` so
 * that following a link from it cannot tell another site which loombot you are on. Neither matters much on
 * loopback; both cost one header and are the reason the eventual EC2 deployment needs no second pass here.
 *
 * IT TAKES THE REQUEST because the answer is ENCODED for a client that can read it ('compress.ts'): this page
 * is a form with a theme sheet inlined, and it is the one document loombot serves before anything is
 * authenticated - so it is also the one a slow phone link waits on with nothing else on the screen.
 */
function doorResponse(req: Request, body: string, status: number): Promise<Response> {
  return compressResponse(
    req,
    new Response(body, {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    }),
  );
}

/**
 * `GET /pairing` shows the page, and that is ALL this route does now.
 *
 * **NOTHING IS SUBMITTED HERE**, and there is no body to read: the page drives three exchanges in JavaScript
 * (`enrollRoute`, `challengeRoute`, `sessionRoute`), and the only credential this server accepts is a
 * device's. A POST is refused by the caller (`routes.ts`, 405) rather than handled here.
 *
 * **THIS ROUTE MUST BE REACHABLE WITHOUT AUTH**, because it is how a person becomes authenticated. It holds
 * nothing else: no listing, no workspace, nothing worth reaching unauthenticated for its own sake. The page
 * never renders a credential back, and cannot: it is never given one.
 *
 * ITS ONE OTHER ARGUMENT IS THE SERVER'S DECISION ABOUT A CODE (`pairDoor`, `pair_code.ts`), carried into
 * the page so the script knows whether one is already on the terminal. The caller decides - this route
 * cannot, and neither can the page: see `routes.ts`'s `PAIRING_PREFIX` branch for what is read to decide.
 */
export function pairingRoute(req: Request, codeShown: boolean): Promise<Response> {
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  return doorResponse(req, pairingPage(next, codeShown), 200);
}

/**
 * `POST /pairing/code` - THE PAGE'S OWN ASK FOR A CODE, MADE ONLY AFTER A SIGN-IN THAT FAILED.
 *
 * THE DOOR CANNOT KNOW THE THING THAT DECIDES (`pair_code.ts` `pairDoor`): whether this browser still holds
 * a device key is a fact in the browser's own storage, and a navigation never carries it. So the page tries
 * to sign itself in FIRST and asks here only when that failed - which keeps the two callers apart without
 * asking a person anything:
 *
 *   a browser that signed itself in   never sends this. It lands on `next`, and the terminal is untouched.
 *   a browser that cannot             sends it once, when its key is gone or refused, and the six digits
 *                                    appear on the terminal then.
 *
 * That second caller is the cleared-site-data case the door serves deliberately (card
 * t20261021-003315-7b45): a person whose storage was wiped has no key and no cookie, arrives here by the
 * guard's redirect, and must still get in. It is also why the door may not simply assume that every request
 * carrying a `next` is somebody who can sign itself in.
 *
 * IT IS `showPairCode` AND NOTHING ELSE: showing re-prints the LIVE code and never replaces it
 * (`pair_code.ts`), so this is the same bounded, non-rotating act a request for the page always was. The
 * denial of service that rule prevents is a caller able to ROTATE the digits on somebody's terminal; a
 * caller able to print the code that is already there gains nothing, and `GET /pairing` prints it anyway.
 *
 * NO BODY AND NOTHING IN THE ANSWER: the page has already put its box up, and the only thing it needs from
 * here is a line on a terminal it cannot see. The status says the ask was served.
 */
export function codeRoute(show: () => void): Response {
  show();
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/** The sentence a failed attempt gets: ONE answer for a wrong code and a wrong device signature alike. */
const REFUSED = "That code was not accepted.";

/**
 * EVERYTHING THE PAIRING ROUTES NEED FROM THE SERVER, built per request by `routes.ts` - which is the only
 * file that knows the peer address, and the only one holding the code store and the tables.
 *
 * `now` and `ip` are per request because they are facts about THIS request; the tables are per server.
 */
export interface PairingWorld {
  /** Take a code, once. False is a refused attempt and costs exactly what a wrong key costs. */
  redeem: (given: string) => boolean;
  devices: DeviceRepo;
  sessions: SessionTable;
  nonces: NonceTable;
  /** The instance's cookie name (`cookieName`), computed once per server by `routes.ts`. */
  cookie: string;
  now: number;
  ip?: string;
}

/** JSON out, never cached: these answers are about an attempt, and an attempt is not a resource. */
function jsonResponse(value: unknown, status: number): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/**
 * THE SESSION COOKIE: an opaque id, and NOTHING about it is signed.
 *
 * The value is the id the table hands out; the table stores only `sha256(id)`, so what a stolen file could
 * be replayed as is nothing (`sessions.ts`). `Path=/` IS LOAD-BEARING AND IS NOT THE DOOR'S PATH: a cookie
 * scoped to `/pairing` is not sent to `/` or to the `/ws` upgrade, and the symptom is "I logged in and the
 * page did not change" - there is a test that pins exactly this.
 *
 * `SameSite=Lax`, matching the old cookie: a paired device arrives by navigation (a link, the address bar),
 * so `Strict` would drop the cookie on the very navigation that proves it worked.
 */
export function sessionCookie(id: string, cookie: string, secure = false): string {
  const age = Math.floor(SESSION_TTL_MS / 1000);
  return cookie + "=" + id + "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" + age +
    (secure ? "; Secure" : "");
}

/**
 * `POST /pairing/enroll` - A CODE AND A PUBLIC KEY, and what comes back is a session for a NEW DEVICE.
 *
 * This is the only place a code is redeemed now, and the shape of the exchange is the whole of the design:
 * the page generated a P-256 keypair ON THE DEVICE (`extractable: false`, so the private half cannot leave
 * it) and sends the PUBLIC half. loombot stores a public key, which means there is nothing on this machine
 * worth stealing to become somebody's device - and nothing on the wire worth replaying (2026-10-05).
 *
 * The same throttle as the old form: a code is a credential guess and costs what a wrong key costs. A table
 * that cannot be read refuses here rather than writing over itself (`DeviceRepo`), and a table that cannot be
 * WRITTEN means no session either - an enrolled device that was not recorded is not enrolled.
 */
export async function enrollRoute(req: Request, world: PairingWorld): Promise<Response> {
  const limited = loginRefusal();
  if (limited) return limited;
  const body = await readJson(req);
  if (body === null) return jsonResponse({ error: REFUSED }, 401);
  const code = typeof body.code === "string" ? body.code : "";
  const next = safeNext(typeof body.next === "string" ? body.next : null);
  if (!world.redeem(code)) {
    noteLoginFailure();
    return jsonResponse({ error: REFUSED }, 401);
  }
  const label = typeof body.label === "string" && body.label.trim() !== ""
    ? body.label
    : labelFromUserAgent(req.headers.get("user-agent"));
  const added = await world.devices.add({ pub: body.pub, label, at: world.now, ip: world.ip });
  if (!added.ok) {
    // The code is already spent - that is deliberate: a code is one use whatever happens next, and refunding
    // it would be a way to grind a wrong public key against the same code.
    noteLoginFailure();
    return jsonResponse({ error: "this server could not record the device" }, 500);
  }
  noteLoginSuccess();
  return planted(added.device, next, req, world, 201);
}

/**
 * `POST /pairing/challenge` - A NONCE FOR A DEVICE THAT IS ALREADY ENROLLED.
 *
 * Answering an unknown or revoked id with the SAME 401 as everything else is not politeness: an answer that
 * differed would say which ids exist, and a device id is the one half of a credential that is not secret.
 * The nonce is one use and one minute, and it is bound to the device it was issued for (`sessions.ts`).
 */
export async function challengeRoute(req: Request, world: PairingWorld): Promise<Response> {
  const body = await readJson(req);
  const id = body !== null && typeof body.id === "string" ? body.id : "";
  const device = world.devices.live(id, world.now);
  if (device === undefined) return jsonResponse({ error: REFUSED }, 401);
  const issued = world.nonces.issue(device.id);
  return jsonResponse({ nonce: issued.nonce, expiresAt: issued.expiresAt }, 200);
}

/**
 * `POST /pairing/session` - A SIGNATURE OVER THE NONCE, AND WHAT COMES BACK IS A SHORT-LIVED SESSION.
 *
 * The signed bytes are `loombot-device-v1:<deviceId>:<nonce>` with no whitespace, and both sides build them
 * from the same function (`device_auth.ts`) rather than from the same paragraph of prose.
 *
 * The nonce is spent BEFORE the signature is looked at, and it is spent even when the signature is wrong:
 * otherwise a captured signature could be retried for the whole minute it is alive. A wrong signature costs
 * what a wrong code costs.
 */
export async function sessionRoute(req: Request, world: PairingWorld): Promise<Response> {
  const limited = loginRefusal();
  if (limited) return limited;
  const body = await readJson(req);
  const id = body !== null && typeof body.id === "string" ? body.id : "";
  const nonce = body !== null && typeof body.nonce === "string" ? body.nonce : "";
  const sig = body !== null && typeof body.sig === "string" ? body.sig : "";
  const next = safeNext(body !== null && typeof body.next === "string" ? body.next : null);
  const device = world.devices.live(id, world.now);
  if (device === undefined) return jsonResponse({ error: REFUSED }, 401);
  if (!world.nonces.redeem(device.id, nonce)) {
    noteLoginFailure();
    return jsonResponse({ error: REFUSED }, 401);
  }
  const ok = await verifyDeviceSignature({ pub: device.pub, deviceId: device.id, nonce, sig });
  if (!ok) {
    noteLoginFailure();
    return jsonResponse({ error: REFUSED }, 401);
  }
  noteLoginSuccess();
  return planted(device, next, req, world, 200);
}

/** One place that plants a session, so enrollment and re-signing cannot drift apart about the cookie. */
async function planted(
  device: Device,
  next: string,
  req: Request,
  world: PairingWorld,
  status: number,
): Promise<Response> {
  const { id } = await world.sessions.mint(device.id);
  const answer = jsonResponse({ device: { id: device.id, label: device.label }, next }, status);
  answer.headers.set("set-cookie", sessionCookie(id, world.cookie, overHttps(req)));
  return answer;
}

/** The body as an object, or null: an unparseable body is a FAILED ATTEMPT, not a 400. */
async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const value = await req.json();
    return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
