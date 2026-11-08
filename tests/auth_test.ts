// THE GUARD, and what counts as a credential at the HTTP surfaces.
//
// The property worth protecting is that the guard covers the SOCKET, not only the page. A page-only check
// is the classic hole — the page displays, the socket sends as the agent — and it is the kind of thing a
// later refactor removes without noticing, because the page still looks protected.
//
// A SESSION ID IS 32 RANDOM BYTES and the table holds their sha256, so there is nothing in a cookie to forge:
// what the guard can answer is "an id this server minted" or "not". The table's own properties (sha256
// storage, expiry, sweep, revocation taking sessions with it) are `sessions_test.ts`.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  check,
  cookieName,
  isLoopback,
  loginBackoffMs,
  loginRefusal,
  newToken,
  noteLoginFailure,
  noteLoginSuccess,
  originAndHostRefusal,
  safeNext,
  startupUrl,
  unauthorized,
  wantsHtml,
} from "../loombot/auth.ts";
import { b64urlEncode } from "../loombot/b64.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, sessionCookie } from "./authed.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { PairCode } from "../loombot/pair_code.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * The SCOPE these servers run in, and the cookie NAME that follows from it.
 *
 * A loombot's cookie is named for its instance since 2026-09-23 — the prefix plus a hash of the scope, so
 * that two loombots on one host do not overwrite each other's sessions (loombot/auth.ts `cookieName`). These
 * tests are about the SESSION rather than the scope, so the value is a fixed string and the name is
 * derived from it exactly as production derives it: a literal "loom_session" here would pass on the day
 * the server stopped sending that name.
 */
const SCOPE = "/auth-test";
const NAME = cookieName(SCOPE);
const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

/**
 * The gate a request is checked against: the tables, the clock, and the peer. Built fresh per call so that a
 * test never shares a `now` it did not mean to.
 */
const gate = (now = Date.now(), ip?: string) => ({ ...AUTH, now, ip });

/** A request carrying the session cookie a browser would hold after pairing. */
async function logged(url: string, extra: Record<string, string> = {}) {
  return req(url, { ...extra, cookie: await sessionCookie(SCOPE) });
}

Deno.test("auth: a token is 32 hex chars and never repeats", () => {
  // From the CSPRNG, never Math.random and nothing derived from the pid or the clock: a token an attacker
  // can compute is not a token.
  const a = newToken();
  assertEquals(a.length, 32);
  assert(/^[0-9a-f]{32}$/.test(a), `not hex: ${a}`);
  const many = new Set(Array.from({ length: 200 }, () => newToken()));
  assertEquals(many.size, 200, "200 tokens, 200 distinct values");
});

Deno.test("auth: no cookie, a junk cookie, and a session this server minted", async () => {
  assertEquals(await check(req("http://x/"), NAME, gate()), false, "nothing presented is refused");
  assertEquals(
    await check(req("http://x/", { cookie: `${NAME}=wrong` }), NAME, gate()),
    false,
    "an id nobody minted is refused - there is nothing in it to CHECK, only to look up",
  );
  assertEquals(
    await check(await logged("http://x/"), NAME, gate()),
    true,
    "a session this server minted is what authenticates a request",
  );
});

Deno.test("auth: the session id is OPAQUE - the smallest edit to a live one is not a credential", async () => {
  // The one property this shape has to pin, and it is a strong one: the only way an id works is that THIS table
  // minted it. There is nothing in the value to check — no signature, no timestamp, no device id — so a reader
  // of a cookie learns nothing and a forger has nothing to aim at.
  //
  // MUTATION-CHECKED: making `SessionTable.verify` accept a prefix, or compare without hashing, fails here.
  const cookie = await sessionCookie(SCOPE);
  const id = cookie.slice(cookie.indexOf("=") + 1);
  assertEquals(await check(req("http://x/", { cookie }), NAME, gate()), true, "the id works");
  const flipped = (id[0] === "A" ? "B" : "A") + id.slice(1);
  assertEquals(
    await check(req("http://x/", { cookie: `${NAME}=${flipped}` }), NAME, gate()),
    false,
    "one character different is another id, and nobody minted that one",
  );
  assertEquals(
    await check(req("http://x/", { cookie: `${NAME}=${id.slice(0, -1)}` }), NAME, gate()),
    false,
    "and a truncated id is refused rather than prefix-matched",
  );
});

Deno.test("auth: the OLD loom_token cookie is not accepted", async () => {
  // A stale cookie must fail CLOSED. The old name is not read at all — not as a fallback, not for one
  // release — because honouring it would keep a bearer copy of the old master credential alive in every
  // browser that already has one, which is the defect that was removed.
  //
  // MUTANT: read `loom_token` as well in `presented()`. Fails here.
  const cookie = await sessionCookie(SCOPE);
  const id = cookie.slice(cookie.indexOf("=") + 1);
  assertEquals(
    await check(req("http://x/", { cookie: "loom_token=whatever" }), NAME, gate()),
    false,
    "a value under the old name is not a credential",
  );
  assertEquals(
    await check(req("http://x/", { cookie: `loom_token=${id}` }), NAME, gate()),
    false,
    "and neither is a VALID session presented under the old name: the name is part of the credential",
  );
  assertEquals(
    await check(req("http://x/", { cookie }), NAME, gate()),
    true,
    "the right name works in the same request shape, so this is about the name and not the parsing",
  );
});

Deno.test("auth: a token or a code in the QUERY STRING is not a credential any more", async () => {
  // CHANGED 2026-09-22 (Xiaohu): "instead of using url to pass the token, let loombot have a simple login
  // page". `?token=` used to be accepted once and exchanged for a cookie, Jupyter-style. It is deleted, not
  // deprecated — a secret in a URL is in the address bar, the history, the `Referer` of every link on the
  // page, `ps` output and any access log in front of us, and a one-time exchange still put it in all of them
  // once. `?code=` is not read either. The cookie is the only thing `presented()` reads.
  //
  // MUTATION-CHECKED: restoring the query branch in `presented()` fails here.
  assertEquals(
    await check(req("http://x/?token=abc123"), NAME, gate()),
    false,
    "a value in a URL is refused",
  );
  assertEquals(
    await check(req("http://x/a/b?code=123456&next=/"), NAME, gate()),
    false,
    "and on any path, and under the door's own parameter name too",
  );
});

Deno.test("auth: the 401 tells a person how to get in, in plain text", async () => {
  // A 401 with no explanation reads as a broken server. This one is for the clients a PAGE is useless to — a
  // fetch, a JSON client, a socket handshake — so it says where the door is and that a code comes from the
  // terminal, rather than naming a credential to paste (there is none to paste since 2026-10-05: a device is
  // its own key, and the cookie it ends up holding is not something a person can type).
  const r = unauthorized();
  assertEquals(r.status, 401);
  assertStringIncludes(r.headers.get("content-type") ?? "", "text/plain");
  const body = await r.text();
  assertStringIncludes(body, "/pairing");
  assertStringIncludes(body, "code");
  assert(!body.includes("?token="), "and it does not teach the URL form that was deleted");
});

Deno.test("auth: the startup URL is an ADDRESS, with no token in it", () => {
  // It used to be `http://127.0.0.1:7777/?token=<token>` — one click, and the token in the address bar, the
  // history and the Referer of every link on the page from then on. The login form replaced that click.
  //
  // MUTATION-CHECKED: putting the token back in `startupUrl` fails here.
  assertEquals(startupUrl(7777), "http://127.0.0.1:7777/");
  assert(!startupUrl(7777).includes("token"), "no token, and nothing that looks like one");
});

Deno.test("auth: the SOCKET upgrade is guarded, not just the page", async () => {
  // THE TEST THIS FILE EXISTS FOR. Unit-testing `check` proves the comparison works; it does not prove the
  // guard is WIRED before the upgrade. Measured 2026-09-17: the first wiring of loombot passed every unit
  // test while every route answered 200, because the token was never handed to the server and defaulted to
  // "" — auth silently disabled. Only a real request over a real socket could see that.
  const { serveRegistry } = await import("../loombot/serve.ts");
  const { Registry } = await import("../loombot/registry.ts");
  const dir = await scratchDir("auth_it_");
  const script = `${dir}/s.json`;
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  // ONE AGENT PER WORKSPACE (d11f5de): the registry takes an index of opened directories, and the session
  // workdir and file come from the workspace rather than from here. The index is pointed INSIDE the temp
  // dir — production is ~/.loom/loombot/workspaces.json, and no test may write a person panel.
  const reg = new Registry({
    indexFile: `${dir}/index.json`,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: dir,
      provider: `scripted:${script}`,
      task: "",
      mode: "interactive",
    }),
  });
  // Port 0 lets the OS choose, so a busy port cannot make this flaky.
  const server = serveRegistry(reg, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    const paths = ["/", "/apis/sessions", "/a/x", "/a/x/ws"];
    for (const p of paths) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, {
        headers: p.endsWith("/ws")
          ? {
            connection: "Upgrade",
            upgrade: "websocket",
            "sec-websocket-version": "13",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          }
          : {},
      });
      await res.body?.cancel();
      assertEquals(res.status, 401, `${p} must refuse an unauthenticated request`);
    }
    // And the same paths WITH the token are not 401 — otherwise a guard that refuses everything would pass.
    // The COOKIE is the credential now; `?token=` is gone from the product (see the query-string test above).
    const ok = await fetch(`http://127.0.0.1:${port}/apis/sessions`, {
      headers: { cookie: await sessionCookie(SCOPE) },
    });
    assertEquals(ok.status, 200, "a session cookie actually lets a request through");
    await ok.body?.cancel();
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("auth: loombot started from its ENTRY POINT refuses a session it did not mint", async () => {
  // **WIRING, not the guard.** Calling `serveRegistry` directly proves the guard works when it has tables; it
  // cannot prove `main` starts a server that has them — and that bug is unwritable now, because there is no
  // credential argument left to forget. So what is left to prove is the direction that still has a wrong answer
  // available: a server started for real must refuse a session IT DID NOT MINT. The cookie below is minted by
  // THIS test's table and this loombot has its own, so the refusal is two tables being different objects — which
  // is what "an opaque id" means at the boundary.
  const dir = await scratchDir("auth_e2e_");
  const script = `${dir}/s.json`;
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  // A port the OS picks, released before loombot binds it: loombot takes a port rather than choosing one.
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  scriptedProvider(dir, script);
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
    ],
    stdout: "piped",
    stderr: "piped",
    // **THE CHILD'S CWD IS ITS SCOPE** (2026-09-23), so it is a temp directory here for the same reason HOME
    // is: loombot keeps its list of opened workspaces at <scope>/.loom/loombot/workspaces.json, and a child that
    // inherited this test runner's cwd would write that file into the repository.
    cwd: dir,
    env: childEnv({ HOME: dir }),
  }).spawn();
  try {
    // Ready when any request gets an answer at all: nobody has a credential for this server yet, which is the
    // point of the test, so the readiness probe is a request that must be refused.
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      await new Promise((r) => setTimeout(r, 100));
      try {
        const r = await fetch(`http://127.0.0.1:${port}/apis/sessions`);
        await r.body?.cancel();
        up = true;
      } catch { /* not listening yet */ }
    }
    assert(up, "loombot came up");
    for (const p of ["/", "/apis/sessions", "/a/x"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      await res.body?.cancel();
      assertEquals(res.status, 401, `${p} must refuse without a credential when started for real`);
    }
    // REAL PATH, because `main` resolves the scope with `Deno.realPath` and the cookie is NAMED after the
    // scope: on macOS a temp dir is reached through /var -> /private/var, so a cookie minted against the
    // unresolved spelling would be refused for the wrong reason — a 401 that proves nothing.
    const cookie = await sessionCookie(await Deno.realPath(dir));
    const forged = await fetch(`http://127.0.0.1:${port}/apis/sessions`, { headers: { cookie } });
    await forged.body?.cancel();
    assertEquals(
      forged.status,
      401,
      "and a session minted by ANOTHER table is not a credential either",
    );
  } finally {
    child.kill("SIGKILL");
    await child.status;
    await child.stdout.cancel();
    await child.stderr.cancel();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("auth: loopback is recognised, and a wildcard or a LAN address is not", () => {
  // This used to also test `refuseReason`, which refused `--no-token` on a non-loopback bind. Both are gone
  // (2026-09-22): with a token REQUIRED on every bind there is no combination left to refuse, and
  // `serveRegistry` throwing on "" covers loopback too, which `refuseReason` deliberately did not.
  //
  // `isLoopback` stays because the startup line still says "reachable from other machines" off loopback, and
  // that warning is only as good as this predicate.
  for (const h of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
    assertEquals(isLoopback(h), true, `${h} is loopback`);
  }
  for (const h of ["0.0.0.0", "10.0.0.5", "example.com", "::"]) {
    assertEquals(isLoopback(h), false, `${h} is NOT loopback`);
  }
});

Deno.test("auth: the startup URL never prints an unvisitable wildcard", () => {
  // `http://0.0.0.0:port` is not an address a browser can visit, so printing the bind verbatim would hand
  // out a URL that fails. The wildcard means "every interface" and which one to name is unanswerable here.
  assertEquals(startupUrl(80, "0.0.0.0"), "http://127.0.0.1:80/");
  assertEquals(startupUrl(80, "::"), "http://127.0.0.1:80/");
  // A concrete host is kept, because that one IS reachable.
  assertEquals(startupUrl(80, "10.0.0.5"), "http://10.0.0.5:80/");
});

Deno.test("auth: wantsHtml is the difference between a person and a program", () => {
  // The whole basis of "a browser gets the form, everything else gets the 401". A redirect answering a
  // handshake or a fetch is worse than a 401: the client cannot use a form, so it reports a broken server.
  //
  // MUTATION-CHECKED: making `wantsHtml` return true for the upgrade sends the WebSocket a 303 and fails
  // the socket test in tests/loombot_pairing_test.ts.
  assert(wantsHtml(req("http://x/", { accept: "text/html,application/xhtml+xml" })), "a browser");
  assert(!wantsHtml(req("http://x/", { accept: "*/*" })), "a fetch with no preference");
  assert(!wantsHtml(req("http://x/", { accept: "application/json" })), "a JSON client");
  assert(!wantsHtml(req("http://x/")), "nothing stated at all");
  assert(
    !wantsHtml(req("http://x/a/b/ws", { accept: "text/html", upgrade: "websocket" })),
    "a socket handshake, even one that claims to accept html",
  );
});

Deno.test("auth: next is a LOCAL PATH or it is replaced", () => {
  // An open redirect on a login form is the classic hole in one: our form, our domain, and a token typed
  // into it lands the person on somebody else's page as if it followed from logging in here.
  //
  // MUTATION-CHECKED: returning `next` unchanged fails here and in tests/loombot_pairing_test.ts.
  assertEquals(safeNext("/a/repo-one"), "/a/repo-one", "a local path is kept");
  assertEquals(safeNext("/sessions?x=1"), "/sessions?x=1", "with its query");
  assertEquals(safeNext("//evil.com"), "/", "scheme-relative is a HOST, not a path");
  assertEquals(safeNext("https://evil.com"), "/", "and an absolute URL obviously is");
  assertEquals(safeNext("/\\evil.com"), "/", "a backslash browsers normalise into a second slash");
  assertEquals(safeNext("http://x/y"), "/");
  assertEquals(safeNext("evil.com"), "/", "not even a path");
  assertEquals(safeNext("/a\r\nset-cookie: x=y"), "/", "a header-splitting attempt is not a path");
  assertEquals(safeNext(null), "/", "and nothing asked for is the panel");
  assertEquals(safeNext(""), "/");
});

Deno.test("auth: the name check refuses an undeclared Host and passes loopback or a declared tunnel name", async () => {
  const refused = originAndHostRefusal(req("http://127.0.0.1:7777/panel", { host: "evil.com" }));
  assertEquals(refused?.status, 403);
  const body = await refused!.text();
  assertStringIncludes(body, "does not answer to that name");
  assertStringIncludes(body, "loombot listens on 127.0.0.1", "the refusal teaches the way out");
  assertStringIncludes(body, "--public-host");
  for (const host of ["127.0.0.1:7777", "localhost:7777", "[::1]:7777", "127.0.0.1"]) {
    assertEquals(originAndHostRefusal(req("http://127.0.0.1:7777/", { host })), undefined, host);
  }
  // WHY --public-host EXISTS: a loombot listens on loopback, so the only way it can be told the name a tunnel
  // gives it is to be told. Case-insensitive, because a hostname is.
  assertEquals(
    originAndHostRefusal(req("http://127.0.0.1:7777/", { host: "loom.tailnet.ts.net" }), [
      "Loom.Tailnet.ts.net",
    ]),
    undefined,
  );
  // NO HOST AT ALL is not a refusal: a hand-written client, and the shape a later route must not break.
  assertEquals(originAndHostRefusal(req("http://127.0.0.1:7777/")), undefined);
});

Deno.test("auth: a present Origin must match the Host, and another port is another origin", async () => {
  const bad = originAndHostRefusal(
    req("http://127.0.0.1:7777/", { host: "127.0.0.1:7777", origin: "https://evil.com" }),
  );
  assertEquals(bad?.status, 403);
  assertStringIncludes(await bad!.text(), "cross-origin");
  // GAP 2, the one `SameSite` does not cover: another PORT on loopback is same-SITE and a different ORIGIN,
  // so the cookie IS sent and the request must still be refused.
  assertEquals(
    originAndHostRefusal(
      req("http://127.0.0.1:7777/", { host: "127.0.0.1:7777", origin: "http://127.0.0.1:9999" }),
    )?.status,
    403,
  );
  assertEquals(
    originAndHostRefusal(
      req("http://127.0.0.1:7777/", { host: "127.0.0.1:7777", origin: "http://127.0.0.1:7777" }),
    ),
    undefined,
  );
  // The tunnel case needs NO configuration for the Origin: the browser dialed the same name it sends.
  assertEquals(
    originAndHostRefusal(
      req("https://loom.tailnet.ts.net/", {
        host: "loom.tailnet.ts.net",
        origin: "https://loom.tailnet.ts.net",
      }),
      ["loom.tailnet.ts.net"],
    ),
    undefined,
  );
  // ABSENT passes - curl, a script, loom's own tooling - or every non-browser client breaks.
  assertEquals(
    originAndHostRefusal(req("http://127.0.0.1:7777/", { host: "127.0.0.1:7777" })),
    undefined,
  );
});

Deno.test("auth: guessing is free five times, then the door waits, and a success clears it", async () => {
  // THE THROTTLE LIVES ON THE DOOR, and the door is `POST /pairing/enroll`: the page never submits anything to
  // `/pairing` (a POST there is a 405), so this is the only route in loombot that can be guessed at. One live
  // code, one server, and real requests — the curve is reached through the real path.
  const home = await scratchDir("auth_door_");
  const reg = new Registry({
    indexFile: `${home}/index.json`,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const codes = new PairCode();
  const server = serveRegistry(reg, 0, {
    ...AUTH,
    pairCodes: codes,
    scope: home,
    hostname: "127.0.0.1",
  });
  const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  /** One attempt at the door: a fresh key, so that a 401 is about the CODE and never about the key. */
  const attempt = async (code: string) => {
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const pub = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const res = await fetch(base + "/pairing/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, pub }),
    });
    await res.body?.cancel();
    return res;
  };
  try {
    noteLoginSuccess();
    for (let i = 1; i <= 5; i++) {
      assertEquals(loginBackoffMs(i), 0, "the first five are free: " + i);
    }
    assertEquals(loginBackoffMs(6), 1000);
    assertEquals(loginBackoffMs(7), 2000);
    assertEquals(loginBackoffMs(30), 60000, "and it is capped at a minute");
    for (let i = 0; i < 5; i++) {
      assertEquals(noteLoginFailure(), 0, "failure " + (i + 1) + " costs nothing");
    }
    assertEquals(loginRefusal(), undefined, "five failures is not yet a wait");
    assertEquals(noteLoginFailure(), 1000, "the sixth sets one");
    const refused = loginRefusal();
    assertEquals(refused?.status, 429);
    assertEquals(refused!.headers.get("retry-after"), "1");
    assertStringIncludes(await refused!.text(), "429 too many attempts");
    // WHILE THE WINDOW IS IN FORCE THE DOOR ANSWERS BEFORE IT READS A CODE, so a correct guess is refused too.
    // That is the difference between a throttle and a per-credential check: guessing well buys nothing.
    const live = codes.mint();
    assertEquals(
      (await attempt(live.code)).status,
      429,
      "the door waits, and the code is not even read",
    );
    // The window expires on the CLOCK, so one second of real time is the whole of what this test waits for —
    // which is also the honest statement of what a throttle is: nothing clears it but time.
    await new Promise((r) => setTimeout(r, 1100));
    assertEquals(loginRefusal(), undefined, "expired");
    const wrong = (live.code[0] === "9" ? "8" : "9") + live.code.slice(1);
    assertEquals((await attempt(wrong)).status, 401, "a wrong code is refused");
    const afterRoute = loginRefusal();
    assertEquals(afterRoute?.status, 429, "the ROUTE counted the failure and armed the wait");
    assertEquals(
      afterRoute!.headers.get("retry-after"),
      "2",
      "the seventh failure waits two seconds",
    );
    noteLoginSuccess();
    assertEquals(loginRefusal(), undefined);
    // AND IT IS NOT A LOCKOUT: the live code enrolls once the wait is over, and a device exists.
    assertEquals((await attempt(live.code)).status, 201, "the right code gets in");
    noteLoginSuccess();
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(home, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
