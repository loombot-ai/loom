// THE DOOR, end to end over a real socket: the redirect that sends a browser to it, what the page carries, the
// methods it refuses, and the clients that must keep getting a 401 instead.
//
// WHY A SECOND FILE next to auth_test.ts: that one is about the CHECK — `check`, `safeNext`, `wantsHtml` — and
// none of those prove the guard is WIRED to answer a browser at all. Measured on
// this repo before (auth_test.ts:148): every unit test passed while the token was never handed to the server.
// A redirect, a `Set-Cookie` and a status code are only real through `fetch`.
//
// Xiaohu, 2026-09-22: "instead of using url to pass the token, let loombot have a simple login page to type in
// the token (if auth failed). The token will be saved in some header (I am thinking cookie). For local test, I
// do not need to change token everytime, so that I do not need to reauth everytime I restart loombot."
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { AUTH } from "./authed.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { noteLoginSuccess } from "../loombot/auth.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { PairCode } from "../loombot/pair_code.ts";
import { noCodeIn } from "./pair_code_guard.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const T = "abc123abc123abc123abc123abc123ab";
/**
 * The Set-Cookie a loombot plants: the shared prefix, THIS INSTANCE'S hash, and the session format.
 *
 * A pattern rather than the literal `loom_session=v1.` this file used to assert, because the name carries a
 * hash of the scope since 2026-09-23 (loombot/auth.ts `cookieName`) and these servers each have their own temp
 * scope. The shape is what matters here — that it is a session and not the token — and the exact name is
 * covered by the instance-isolation test in tests/loombot_scope_test.ts.
 */
/** What a browser sends. The presence of `text/html` is the whole basis of "show the form, not a 401". */
const BROWSER = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };

/** A real server on a real port, with HOME and the workspace index under a temp dir. */
async function withServer(fn: (base: string, codes: PairCode) => Promise<void>): Promise<void> {
  const root = await scratchDir("loombot_login_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // THE CODE STORE, handed in rather than left to the server's own default: a test that says a response
  // carries no form of the live code has to know WHICH code is live, and a store of its own is one it can
  // mint into. An empty store is a claim nothing can fail.
  const codes = new PairCode({});
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    pairCodes: codes,
  });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    await fn(`127.0.0.1:${port}`, codes);
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** `redirect: "manual"`, because a followed 303 hides the thing under test. Bodies are always read. */
async function req(
  base: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: string }> {
  const res = await fetch(`http://${base}${path}`, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

/**
 * A real loombot, on a port the OS picked, with its OWN HOME.
 *
 * `env` is merged rather than replacing everything, but HOME is always ours: loombot writes
 * ~/.loom/loombot/workspaces.json, and a suite that let the real one through would put temp directories into a
 * person's panel. `childEnv` decides the child's whole environment, so a value exported in the shell that
 * runs the suite cannot change what a test observes.
 */
function spawnLoombot(
  port: number,
  home: string,
  script: string,
  extra: string[],
  env: Record<string, string> = {},
): Deno.ChildProcess {
  // THE MODEL, an ENTRY in this home's config file (2026-10-05). loombot's own command line has no
  // `--provider` and no separator, so what a hermetic run is pointed at is a file the child reads rather
  // than a flag it is passed. Sync, like the key above, for the same reason.
  scriptedProvider(home, script);
  return new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
      // `extra` is loombot's own flags, and ALL of them: there is no separator and no second half.
      ...extra,
    ],
    stdout: "piped",
    stderr: "piped",
    // **CWD IS THE SCOPE** since 2026-09-23: loombot serves the folder it was started in and keeps its
    // workspace list at <scope>/.loom/loombot/workspaces.json, so a child that inherited the test runner's cwd
    // would write that file into the repository. The temp directory these tests already use as HOME is the
    // natural scope for them.
    cwd: home,
    env: childEnv({ HOME: home, ...env }),
  }).spawn();
}

/** Killed and DRAINED: an unread piped stream is a resource the test sanitizer reports. */
async function stopLoombot(child: Deno.ChildProcess): Promise<void> {
  child.kill("SIGKILL");
  await child.status;
  await child.stdout.cancel();
  await child.stderr.cancel();
}

/** Polls /pairing, which is the one route that answers 200 before anybody has logged in. */
async function upWithin(port: number, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 100; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      const r = await fetch(`http://127.0.0.1:${port}/pairing`, { redirect: "manual" });
      await r.body?.cancel();
      if (r.status === 200) return true;
    } catch { /* not listening yet */ }
  }
  return false;
}

/** A port the OS picks, released before loombot binds it: loombot takes a port rather than choosing one. */
function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

const form = (fields: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

Deno.test("pairing: an unauthenticated HTML request is sent to the form, carrying where it was going", async () => {
  // The behaviour change a person notices: a 401 page telling you to go and find a URL is replaced by the
  // form, and logging in lands you on the page you asked for rather than at the panel.
  //
  // MUTANT: `return wantsHtml(req) ? toPairing(path) : unauthorized()` reduced to `unauthorized()`. Fails here.
  await withServer(async (base) => {
    for (const path of ["/", "/session/repo-one", "/apis/sessions"]) {
      const r = await req(base, path, { headers: BROWSER });
      assertEquals(r.status, 303, `${path} sends a browser to the form`);
      assertEquals(r.headers.get("location"), `/pairing?next=${encodeURIComponent(path)}`);
      assertEquals(r.headers.get("set-cookie"), null, "and plants nothing on the way");
    }
  });
});

Deno.test("pairing: GET /pairing is reachable without auth, and it is the only door", async () => {
  // It has to be reachable: it is the way in, and guarding the door with itself locks everyone out.
  //
  // WHAT THE PAGE MUST CARRY IS A SCRIPT, and what it must NOT carry is any way for a credential to come
  // back out of it: it drives the three exchanges in JavaScript, and there is nothing to submit.
  await withServer(async (base, codes) => {
    // A LIVE CODE FOR THIS REQUEST, minted here: the thing a response may not carry has to EXIST, or the
    // assertion below could not tell a page that leaks it from one that leaks nothing.
    const live = codes.mint();
    const r = await req(base, "/pairing?next=%2Fsession%2Frepo-one");
    assertEquals(r.status, 200);
    assertStringIncludes(r.headers.get("content-type") ?? "", "text/html");
    assert(
      !/<form[^>]*method="post"/.test(r.body),
      "NO FORM: a POST to this path is a 405 (the test below), so a form here would be a dead end",
    );
    assertStringIncludes(r.body, 'id="digits"', "the one input left: the six-digit code");
    // The CSS variables the other pages use, so this is the same product rather than a bare browser form.
    assertStringIncludes(r.body, "--bg:");
    // **THE LIGHT OVERRIDE, IN THE FORM A MINIFIER WRITES** (2026-12-11, card 89b0): the page inlines the BUILT
    // sheet, so the media query arrives as `@media(prefers-color-scheme:light)` - no space after the colon and
    // none inside the parenthesis. The assertion is about the declaration rather than its spacing, which is
    // why it is a pattern: a page that lost the override would still fail it, and one that kept it passes.
    assert(
      /prefers-color-scheme:\s*light/.test(r.body),
      "the page carries the light override, so it is not a dark-only door",
    );
    // **THE PAGE MAKES ITS OWN KEY, SO IT CARRIES A SCRIPT** (2026-10-05). It used to have none, and that was
    // right while a code bought a session: a form that posts is the whole interaction. It cannot be right now —
    // the credential is a PRIVATE KEY that must never leave the device, so the page generates it and sends only
    // the public half. What replaces "no script" is that the script is INLINE: a `/pairing.js` would be a SECOND
    // thing reachable without a session, and the one-prefix rule is worth more than a readable file.
    assertStringIncludes(r.body, '<script type="module">');
    assert(
      !/<script[^>]*\ssrc=/.test(r.body),
      "INLINE: no sub-resource request, and no second route",
    );
    // THE GUARD IS ABOUT THIS CODE, NOT ABOUT SIX DIGITS (narrowed 2026-10-09, `tests/pair_code_guard.ts`):
    // the page is answered by a server with one live, and no usable form of it may be in the bytes a caller
    // can read. `!body.includes("000000")` was the same shape of proxy the guard dropped - a colour or a
    // build number quoted on this page would have failed it.
    assert(noCodeIn(r.body, live.code), "no form of the live code on the page");
    assertEquals(
      codes.live()?.code,
      live.code,
      "and asking for the page neither spent nor replaced it",
    );
    // AND THE CONTROL, without which the line above would pass on any page at all: six digits that are NOT
    // this code are not a leak - that is what was given up, deliberately.
    assert(
      noCodeIn("/* build 20261009 */ :root { --ink: #000000 }", live.code),
      "an unrelated six-digit run is not this code",
    );
    assertEquals(r.headers.get("cache-control"), "no-store", "a door must not be cached");
  });
});

Deno.test("pairing: a POST to the door is a method that does not exist", async () => {
  // The door has no body to read: a POST is answered before anything is looked at, and the answer is 405 with
  // `Allow: GET` — "there is nothing to try here" rather than "try again". A 401 would invite a retry of a
  // request that can never succeed, which is a worse answer to a wrong method than saying the method is wrong.
  await withServer(async (base) => {
    const r = await req(
      base,
      "/pairing",
      form({ token: "definitely-not-it", next: "/session/repo-one" }),
    );
    assertEquals(r.status, 405);
    assertEquals(r.headers.get("allow"), "GET", "and it names the method that would work");
    assertEquals(
      r.headers.get("set-cookie"),
      null,
      "nothing is planted by a method that does not exist",
    );
    assert(!r.body.includes("definitely-not-it"), "and nothing typed is echoed");
  });
});

Deno.test("pairing: next is validated, so the door is not an open redirect", async () => {
  // The classic hole in one: our door, and the person who arrives through it lands on somebody else's page as
  // if it followed from being here. `//evil.com` is a HOST, not a path, which is the case a naive "starts
  // with /" check waves through.
  //
  // MUTANT: `safeNext` returning its argument unchanged. Fails here.
  await withServer(async (base) => {
    for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "http://evil.com/x"]) {
      const rendered = await req(base, `/pairing?next=${encodeURIComponent(bad)}`);
      assertEquals(rendered.status, 200);
      assert(!rendered.body.includes("evil.com"), `the page must not carry ${bad} anywhere`);
    }
    // A path IS a destination, and it survives: a validator that replaced everything would pass the loop above
    // and break every deep link.
    const good = await req(base, "/pairing?next=%2Fsession%2Frepo-one");
    assertStringIncludes(good.body, "repo-one", "a local path is kept");
  });
});
Deno.test("pairing: a fetch, a JSON client and the SOCKET keep the plain-text 401", async () => {
  // A form is useless to all three, and a redirect is worse than useless: a WebSocket client cannot follow
  // one, so it reports a broken socket instead of "you are not logged in".
  //
  // MUTANT: redirect the WS upgrade to the form (make `wantsHtml` ignore the upgrade header). Fails here.
  await withServer(async (base) => {
    const plain = await req(base, "/apis/sessions");
    assertEquals(plain.status, 401, "a bare fetch");
    assertStringIncludes(plain.headers.get("content-type") ?? "", "text/plain");
    assert(!plain.body.includes("<form"), "and it is not the page");

    const json = await req(base, "/apis/sessions", { headers: { accept: "application/json" } });
    assertEquals(json.status, 401, "a JSON client");
    assertStringIncludes(json.headers.get("content-type") ?? "", "text/plain");

    const ws = await req(base, "/session/repo-one/ws", {
      headers: {
        // A handshake that also claims to accept html, which is the case a naive Accept check gets wrong.
        ...BROWSER,
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    assertEquals(ws.status, 401, "the upgrade is refused, and NOT redirected");
    assertStringIncludes(ws.headers.get("content-type") ?? "", "text/plain");
  });
});

Deno.test("pairing: a token in the URL does not authenticate anything any more", async () => {
  // A `?token=` is NOT a credential, and it is not deprecated into one: a secret in a URL is in the address
  // bar, the history, the Referer of every link on the page and any access log in front of us.
  //
  // MUTANT: restore the query branch in `presented()`. Fails here.
  await withServer(async (base) => {
    const api = await req(base, `/sessions?token=${T}`);
    assertEquals(api.status, 401, "not even with the right token");
    assertEquals(api.headers.get("set-cookie"), null, "and nothing is planted");
    const page = await req(base, `/?token=${T}`, { headers: BROWSER });
    assertEquals(page.status, 303, "a browser is sent to the form instead");
    assertEquals(page.headers.get("location"), "/pairing?next=%2F");
    // The query is dropped from `next`, deliberately: it is the one part of a request line that used to
    // carry a token, and a redirect is the wrong place to reintroduce it.
    assert(
      !(page.headers.get("location") ?? "").includes(T),
      "and the token is not reflected back",
    );
  });
});

// A FRESH INSTALL HAS NOTHING TO SUPPLY: no key file, no flag, no environment variable. loombot comes up, and
// what admits a caller is a DEVICE that has signed for a session.
Deno.test("pairing: with nothing supplied at all, loombot comes up and refuses what nobody signed for", async () => {
  const dir = await scratchDir("loombot_nokey_");
  const script = join(dir, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const port = freePort();
  // NOTHING IS SUPPLIED HERE: this is the first run of a fresh install.
  const child = spawnLoombot(port, dir, script, []);
  try {
    assert(await upWithin(port, 10_000), "loombot came up with nothing supplied");
    // NO KEY IS MADE, because there is no key: what a browser needs is a device row, and nothing on a fresh
    // install has one.
    await assertRejects(
      () => Deno.stat(join(dir, ".loom", "loombot", "master.key")),
      Deno.errors.NotFound,
    );
    const bare = await fetch(`http://127.0.0.1:${port}/apis/sessions`);
    await bare.body?.cancel();
    assertEquals(bare.status, 401, "a fresh process has no sessions to honour");
  } finally {
    await stopLoombot(child);
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("pairing: the NAME check is WIRED — an undeclared Host is refused, --public-host answers for a tunnel", async () => {
  // WHY THIS IS NOT IN auth_test.ts, in this file's own words: every unit test passed once while the token was
  // never handed to the server. `originAndHostRefusal` as a FUNCTION is proven there; what this proves is that
  // the guard CALLS it, and that the flag reaches it.
  //
  // OVER A RAW SOCKET, and that is not a style choice: `Host` is a FORBIDDEN header in `fetch`, so a request
  // through it cannot forge one - the first version of this test asserted 403 and got the form, because the
  // forged Host had been silently dropped. Written by hand the header arrives, like a rebinding browser's.
  noteLoginSuccess(); // the throttle is per PROCESS, and this file's servers run in it
  const root = await scratchDir("loombot-pairing-test-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    publicHosts: ["loom.test"],
  });
  const port = (server.addr as Deno.NetAddr).port;
  const raw = async (head: string[], body = "") => {
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    const bytes = new TextEncoder();
    const len = bytes.encode(body).length;
    await conn.write(
      bytes.encode([...head, "content-length: " + len, "connection: close", "", body].join("\r\n")),
    );
    const chunks: Uint8Array[] = [];
    const buf = new Uint8Array(8192);
    while (true) {
      const n = await conn.read(buf);
      if (n === null) break;
      chunks.push(buf.slice(0, n));
    }
    try {
      conn.close();
    } catch {
      // the peer closed first
    }
    let out = "";
    for (const c of chunks) out += new TextDecoder().decode(c);
    return { status: Number(out.split(" ")[1]), body: out };
  };
  // THE TARGETS ARE GUARDED ROUTES (`/`), not `/pairing`, and that distinction was found by running this: the
  // login route is registered AHEAD of the guard - it has to be, a person who is not logged in needs it - so
  // neither check covers it. That costs nothing (no session to steal there, and no cookie is sent to it), but
  // it must not be assumed away.
  try {
    // A HOST NOBODY DECLARED, which is the DNS-rebinding shape: 403, and the body names the way out.
    const forged = await raw(["GET / HTTP/1.1", "Host: evil.com"]);
    assertEquals(forged.status, 403, forged.body.slice(0, 200));
    assertStringIncludes(forged.body, "does not answer to that name");
    assertStringIncludes(forged.body, "loom.test", "and it lists what IS declared");
    // A DECLARED NAME reaches the form - the whole reason the flag exists, since a server listening on
    // loopback cannot guess what a tunnel calls it.
    const declared = await raw(["GET / HTTP/1.1", "Host: loom.test", "Accept: text/html"]);
    assertEquals(declared.status, 303, declared.body.slice(0, 200));
    assertStringIncludes(declared.body, "location: /pairing", "sent to the form, not refused");
    // CROSS-SITE, WITH THE COOKIE A BROWSER WOULD SEND, which is gap 2: another PORT on loopback is same-SITE
    // and a different ORIGIN, so the cookie travels and the request must still be refused.
    const cross = await raw([
      "GET / HTTP/1.1",
      "Host: 127.0.0.1:" + port,
      "Origin: https://evil.com",
    ]);
    assertEquals(cross.status, 403, cross.body.slice(0, 200));
    assertStringIncludes(cross.body, "cross-origin");
    // THE SAME REQUEST from the origin it was served from is NOT refused, which is what proves the rule is not
    // simply "refuse anything carrying an Origin".
    const same = await raw([
      "GET / HTTP/1.1",
      "Host: 127.0.0.1:" + port,
      "Origin: http://127.0.0.1:" + port,
      "Accept: text/html",
    ]);
    assertEquals(same.status, 303, same.body.slice(0, 200));
    // AND ONE WITH NO ORIGIN AT ALL: curl, a script, loom's own tooling, and most of this suite.
    const none = await raw(["GET / HTTP/1.1", "Host: 127.0.0.1:" + port, "Accept: text/html"]);
    assertEquals(none.status, 303, none.body.slice(0, 200));
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
  noteLoginSuccess();
});

// THE NAME CHECK MUST REACH THE APP CHANNEL, and this is the ONE route family that escaped it.
//
// `originAndHostRefusal` is computed once near the top of `loombot/routes.ts`'s handler and spent at ONE `if`
// further down, whose own comment claims it runs "before every other route, including the socket upgrade
// and /stop" — "one check here rather than three at the routes, so a route added later cannot forget it".
// The two branches that answer an app-channel socket (`?player` and `?cred`) return ABOVE that `if`, so the
// check never reached them: measured 2026-10-16, an app socket at a name nobody declared opened with an
// HTTP 101 and was admitted by its token, while a path no branch matches got the 403 at the same Host. That
// is exactly the hole the check exists to close — a rebinding page reaching the socket that speaks AS THE
// AGENT — so it is asserted here rather than left to the reading of a comment.
//
// OVER A RAW SOCKET, for the reason the test above gives: `Host` is a forbidden header in `fetch` and in
// the `WebSocket` constructor, so neither can forge the one header this is about. ONLY THE HEAD of each
// answer is read, because a 101 never ends and a read-until-close would hang on the very answer under test.
Deno.test("pairing: the NAME check reaches the APP socket — an undeclared Host is refused there too", async () => {
  const root = await scratchDir("loombot_app_name_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:" + script,
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const dir = join(root, "repo");
  await Deno.mkdir(dir, { recursive: true });
  const made = reg.create(dir);
  if (!made.ok) throw new Error("a real directory must register: " + made.reason);
  const id = made.sess.id;
  // AN APP IS AN MCP SERVER (`registered.ts`): the registration names the server that owns it, and what
  // comes back carries the PLAYER credential — what an app's own channel server presents as `?player`.
  const app = reg.registered.register(
    id,
    { name: "tally", files: { "index.html": "<!doctype html><html><body></body></html>" } },
    { worker: "w-1", agent: "root", root: true, server: "tally" },
  );
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    scope: home,
    hostname: "127.0.0.1",
    publicHosts: ["loom.test"],
  });
  const port = (server.addr as Deno.NetAddr).port;
  const base = "/session/" + id + "/app/" + app.id + "/ws";
  /** The HEAD of one answer, and nothing else: a 101 has no end, so reading to EOF would hang on it. */
  const speak = async (head: string[]) => {
    const conn = await Deno.connect({ hostname: "127.0.0.1", port });
    const bytes = new TextEncoder();
    await conn.write(bytes.encode([...head, "", ""].join("\r\n")));
    let text = "";
    const buf = new Uint8Array(4096);
    while (!text.includes("\r\n\r\n")) {
      const n = await conn.read(buf);
      if (n === null) break;
      text += new TextDecoder().decode(buf.subarray(0, n));
    }
    try {
      conn.close();
    } catch {
      // the peer closed first
    }
    return { status: Number(text.split(" ")[1]), head: text.slice(0, 400) };
  };
  /** One handshake head: which path, the name it arrives under, and the Origin a browser would send. */
  const ask = (host: string, target: string, origin?: string) => [
    "GET " + target + " HTTP/1.1",
    "Host: " + host,
    ...(origin === undefined ? [] : ["Origin: " + origin]),
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version: 13",
  ];
  try {
    // THE HOLE: a name nobody declared, with a self-consistent Origin and a credential that MATCHES. Before
    // the fix this is a 101 and a live socket; it has to be the door's own 403.
    const forged = await speak(ask("evil.com", base + "?player=" + app.player, "http://evil.com"));
    assertEquals(forged.status, 403, forged.head);
    assertStringIncludes(forged.head, "does not answer to that name");
    // AND THE CHECK IS BEFORE THE CREDENTIAL, which is the other half of the promise: a page token that
    // matches nothing is refused by the NAME rather than by the comparison — `?cred` would answer its 401.
    const wrong = await speak(ask("evil.com", base + "?cred=" + "0".repeat(32)));
    assertEquals(wrong.status, 403, wrong.head);
    // AND WITH NO CREDENTIAL AT ALL: the whole app-socket path is behind the door's check rather than the
    // branch's own 401, which is what "a route added later cannot forget it" has to mean.
    const bare = await speak(ask("evil.com", base));
    assertEquals(bare.status, 403, bare.head);
    // **AND THIS IS THE ONE SHAPE THE CHECK REFUSES THAT THE APP SOCKET USED TO ADMIT**: a `Host` the
    // operator DECLARED, beside an `Origin` naming a site nobody declared. A page served from its own
    // origin that dials loombot itself - rather than through its own `location.host`, which is what
    // `appPageSnippet` tells it to derive the socket from - IS this shape, and the way in is the one the
    // refusal names: declare that name with `--public-host`. Measured here rather than reasoned about,
    // because a valid token is not a name check and the two are now decided in that order.
    const published = await speak(
      ask("loom.test", base + "?player=" + app.player, "https://published.example"),
    );
    assertEquals(published.status, 403, published.head);
    assertStringIncludes(published.head, "cross-origin");
    // THE CONTROL, and it is the shape a phone actually has: loombot reached at a name the operator DECLARED
    // (`--public-host`, or the relay's own name out of `relay.url`), with a matching Origin — the relay
    // forwards the head verbatim, so the name the browser dialled is the name loombot reads here.
    const relayed = await speak(
      ask("loom.test", base + "?player=" + app.player, "https://loom.test"),
    );
    assertEquals(relayed.status, 101, relayed.head);
    // NO ORIGIN AT ALL: curl, a script and loom's own tooling, which must stay fine.
    const scripted = await speak(ask("loom.test", base + "?player=" + app.player));
    assertEquals(scripted.status, 101, scripted.head);
    // AND THE LOCAL BROWSER: same host and same origin, on loopback.
    const local = await speak(
      ask("127.0.0.1:" + port, base + "?player=" + app.player, "http://127.0.0.1:" + port),
    );
    assertEquals(local.status, 101, local.head);
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
});

Deno.test("pairing: the redirect to the door leaves ONE line, naming the path and the next", async () => {
  // THE GAP THE CARD NAMES (t20261021-003315-7b45): the door's own line said who asked, but nothing said
  // what PUT the browser there - so an unexpected `GET /pairing` after a restart could only be guessed at,
  // and the guess about the log's own `device (no device)` was wrong. This is the other end of that story:
  // the answer the guard actually sends.
  //
  // MUTANT: delete the `console.error` above the redirect in `routes.ts`. Fails here.
  await withServer(async (base) => {
    const said: string[] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => void said.push(args.map(String).join(" "));
    try {
      // A PAGE, so a browser: the guard answers a 303 and this is the line that names it.
      const sent = await req(base, "/session/repo-one", { headers: BROWSER });
      assertEquals(sent.status, 303);
      // A NAME WE DELETED lands at the panel rather than at itself, and the line says what the browser will
      // FOLLOW rather than what it asked for - which is the whole reason it reads the Location back.
      const gone = await req(base, "/connect", { headers: BROWSER });
      assertEquals(gone.status, 303);
      // AND A CALLER THAT IS NOT A BROWSER KEEPS THE 401, with no line at all: nothing was redirected.
      const api = await req(base, "/apis/sessions");
      assertEquals(api.status, 401);
    } finally {
      console.error = real;
    }

    const redirects = said.filter((line) => line.startsWith("[loombot] 303 "));
    assertEquals(
      redirects,
      [
        "[loombot] 303 /session/repo-one -> /pairing (next=/session/repo-one)",
        "[loombot] 303 /connect -> /pairing (next=/)",
      ],
      `one line per redirect, naming where it came from:\n${said.join("\n")}`,
    );
    assert(!/code [0-9]{6}/.test(said.join("\n")), "and never a code: this is a log line");
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
