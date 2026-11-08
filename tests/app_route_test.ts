import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { etagOf } from "../loombot/registered.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, authedFetch, authedSocket, opened } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * THE PAGE'S OWN CREDENTIAL, read out of the page loombot serves for one app.
 *
 * How a BROWSER gets it, and the only way a test can: loombot mints it with the registration and writes it
 * nowhere — not in the registration response, not in a file, not in a header — so the page is where it
 * lives. Reading it out of the page is also the cheap proof that the INJECTION happened: a socket-only
 * assertion would pass on a token nothing ever delivered.
 *
 * The PAGE is fetched with the session cookie, deliberately, because a page is still a person's page. The
 * SOCKET built from this carries no cookie at all — the case a published app is in.
 */
// **`pageToken` AND `browserOn` ARE DELETED** (card t20261024-022904-fb60), and this is where they were. They
// read a page's credential out of the `index.html` loombot serves and opened a socket with it. A page has no
// socket and loombot mints no credential for one: a page's data is `POST __event`, carried by the session
// cookie like every other request a browser makes. Nothing in this file opens a socket but the app's own
// server, and `playerOn` below is the whole of that.

/**
 * The token this file's server runs with, and the cookie its clients present.
 *
 * loombot has no unauthenticated mode since 2026-09-22 — `serveRegistry` throws on an empty token, which is
 * what this used to pass. Deno's `WebSocket` DOES send a cookie — the options bag in its second argument,
 * measured on Deno 2.9.6 — so the sockets below go through `tests/authed.ts` and carry the token cookie the
 * way a browser does from its jar. That file records the 181-line proxy the opposite belief cost.
 */
/**
 * The SCOPE these servers run in. Since 2026-09-23 a loombot is a daemon for one folder: `serveRegistry`
 * takes it, the picker is confined to it, and the session cookie’s NAME carries a hash of it so two
 * instances on one host cannot overwrite each other’s sessions (loombot/auth.ts `cookieName`).
 *
 * A FIXED string rather than the per-call temp root: these tests register workspaces through `Registry`
 * directly and never reach the picker, so nothing here stats it — what the client and the server have to do
 * is agree on ONE, which is what a shared constant says and a temp path rebuilt per call would not.
 */
const SCOPE = "/app-route-test";

// The seam this crosses: route -> auth -> peer set -> relay. A real WebSocket against a real server, with
// no browser and no model, because everything this file asserts is loombot’s own and none of it is an app’s.
//
// **THE FIXTURE IS A REGISTRATION NOW, and that is the second deletion this file records.** Every app below
// used to be `mkdir .loom/apps/<name>` plus an `AppStore.ensurePlayer` that minted a `.player` file at 0600,
// because loombot SCANNED that directory to find apps and read that file to admit a player. The scan is gone
// (2026-09-24, `tracking:apps-register-themselves`, Xiaohu: "delete the scan"): an app is an MCP server that
// hands loombot its bytes, so `app(base, name)` below registers one the way the bridge does and hands back the
// credential loombot MINTED — and the route reads no directory at all. What the routes do with an app is
// unchanged, which is why these tests are the same tests.
//
// **IT USED TO ASSERT A REFEREE, and that is the deletion this file records.** loombot refereed one app until
// 2026-09-22: `loombot/game.ts` applied a `move` frame, wrote `state.json` and broadcast the new board, so a
// dozen tests here played tic-tac-toe through the route. The board is now an ordinary loom app whose rules
// ship as a library example, and its mechanics are asserted where they live
// (`tests/app_ttt_test.ts` — a move round-trips, an illegal move is refused, a win is found, a 15x15 board
// with a 5-line is the same code). What stayed here is everything that is GENERIC and could not move: the
// files, the peer set, the credential, the tab strip, and the relay between a browser and the player.
//
// So the app in these tests is DELIBERATELY not a game. Its events are `ping` and `wave` and nothing in
// loombot reads them, which is the property under test: a frame is carried, not understood.

/**
 * A server with TWO workspaces registered, `base` carrying the first one prefix, and `app` to put an app
 * into either of them.
 *
 * Every app URL is per workspace since d11f5de — `/a/<id>/app/<name>` — because a registration belongs to
 * one workspace's session and two repos may each hold an app called `chess`. So `base` is host plus
 * `/a/<id>` and each test below spells only the app path; `dir` is that workspace on disk, which the app
 * routes no longer read and which two tests use to prove exactly that.
 *
 * `app(base, name, files?)` is the fixture: it registers an app with the workspace behind `base` the way
 * `ToolBridge` does for a real MCP server, and returns the player credential loombot minted for it. The
 * caller is spelled the way the bridge spells one, and `server` is the app's own name so that two apps in
 * one workspace are two servers — registering the same name again is then the refine loop, which is what a
 * test calling `app()` twice for one app means.
 *
 * HOME is a temp directory and the index is under it: no agent is opened here, but a Registry that fell back
 * to `~/.loom/loombot/workspaces.json` would put a temp dir into a person real panel.
 */
type AppFn = (base: string, name: string, files?: Record<string, string>) => string;

async function withServer(
  fn: (
    base: string,
    app: AppFn,
    dir: string,
    other: { base: string; dir: string },
  ) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("app-route-test-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // No agent is opened by these tests — the app socket does not touch one — but the Registry needs its
  // session factory, and the app store reads the WORKSPACE path.
  const registry = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:[]",
      task: "",
    }),
  });
  const open = (rel: string) => {
    const path = join(root, rel);
    Deno.mkdirSync(path, { recursive: true });
    const r = registry.create(path);
    if (!r.ok) throw new Error(r.reason);
    return { id: r.sess.id, path };
  };
  const first = open("first-repo");
  const second = open("second-repo");
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const host = `127.0.0.1:${port}`;
  const ids = new Map<string, string>([
    [`${host}/a/${first.id}`, first.id],
    [`${host}/a/${second.id}`, second.id],
  ]);
  const app: AppFn = (base, name, files = { "index.html": "<h1>hi</h1>" }) => {
    const wsId = ids.get(base);
    if (!wsId) throw new Error("no workspace for base " + base);
    return registry.registered.register(
      wsId,
      { name, files },
      { worker: "w-1", agent: "root", root: true, server: name },
    ).player;
  };
  try {
    await fn(
      `${host}/a/${first.id}`,
      app,
      first.path,
      { base: `${host}/a/${second.id}`, dir: second.path },
    );
  } finally {
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/**
 * One frame, BOUNDED.
 *
 * The bound is not ceremony: the failure this file is most likely to have is a frame that never comes —
 * a relay that drops it, or a socket that was never admitted — and an unbounded wait turns that into a
 * suite that hangs and reports nothing at all instead of one test that fails and names the frame.
 */
function nextFrame(ws: WebSocket, ms = 4000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no frame within ${ms}ms`)), ms);
    const settle = (fn: (v: never) => void) => (v: never) => {
      clearTimeout(timer);
      fn(v);
    };
    resolve = settle(resolve as (v: never) => void) as typeof resolve;
    reject = settle(reject as (v: never) => void) as typeof reject;
    const onMsg = (e: MessageEvent) => {
      ws.removeEventListener("message", onMsg);
      resolve(JSON.parse(String(e.data)));
    };
    ws.addEventListener("message", onMsg);
    ws.addEventListener("close", () => reject(new Error("socket closed")), { once: true });
  });
}

/**
 * A registered app, and the player socket on it.
 *
 * Every relay test needs both ends, and the player end needs the credential loombot minted for that
 * registration — so this is spelled once. NO COOKIE on the player socket: the credential stands on its own,
 * which is the whole point of it.
 */
async function playerOn(base: string, app: AppFn, name: string): Promise<WebSocket> {
  const token = app(base, name);
  const ws = new WebSocket(`ws://${base}/app/${name}/ws?player=${token}`);
  await opened(ws);
  return ws;
}

// THE RELAY, both directions, which is all loombot does with an app frame now. The browser sends an EVENT
// the daemon has never heard of and the player receives it verbatim; the player sends an ACTION — this is
// `tools.<app>.send(...)` arriving — and every browser receives that. Nothing here is read by loombot: a
// relay that parsed frames would be the referee growing back.
// ---- SEVEN TESTS ARE DELETED HERE, AND THIS IS WHAT THEY WERE (card t20261024-022904-fb60) ----------
//
// A page has no socket (an app is fetch-first), so every assertion in this file that needed one of the
// browser's halves has NOTHING LEFT TO ASSERT. Each is named with what replaced it:
//
//   "a browser's event reaches the player, and the player's action reaches every browser"
//   "with no player connected, a browser's event is refused at once"
//       THE RELAY ITSELF. One request in and one answer out is `POST __event`, and both halves of this pair
//       live in `tests/app_fetch_route_test.ts`: the answer comes back to the request that asked, and a
//       push is a re-read rather than a frame. Nothing was added here.
//
//   "the player's channel closes when the last browser leaves"
//   "the panel's note for WHY becomes the close reason the player hears"
//   "a second browser keeps the app alive; a lone player does not"
//       THE PRESENCE CASCADE. There is no browser socket to close, so there is no last one, no clean close
//       to give it a reason, and no `viewers` count to keep an app alive by. What remains of the departure
//       is the player's own socket closing, which is `appPlayer` returning null — asserted through a POST in
//       `tests/app_fetch_route_test.ts` ("no player is a sentence at once") and, for the tab strip, below.
//
//   "a body a page sends is ignored, and nothing a page wrote reaches the player"
//       A page's socket. A page's own body is now the `{event, data}` of a POST, which IS read — that is the
//       route — and what it may not do is become a PATH. `tests/app_fetch_route_test.ts` asserts the shape a
//       body has to have, and `viewer_mcp.ts` never resolves anything a page sends into a path (its own tests
//       hold that).
//
//   "a browser is admitted by the PAGE's token alone, and a cookie alone is NOT enough"
//       THE PAGE TOKEN, and `?cred=` with it. Nothing admits a page to a socket any more; a page's requests
//       are same-origin and carry the session cookie like every other request a browser makes. There is no
//       credential left for this test to present.

// NOTHING IS SENT ON CONNECT, and this is the behaviour change a passing suite would otherwise hide. loombot
// greeted every socket with a board while it was the referee; it now holds no app state, so a channel
// announces itself with its own first frame and the app's own rules answer it. A daemon that volunteered a
// frame here would be inventing state for an app it knows nothing about.
//
// **THE BROWSER'S HALF IS DELETED** (card t20261024-022904-fb60): there is one kind of socket on this route
// now, the app's own server, so "a browser is greeted with silence" has no socket to be true of.
Deno.test("app: loombot greets the player socket with nothing at all", async () => {
  await withServer(async (base, app) => {
    const player = await playerOn(base, app, "t3");
    const quiet = await nextFrame(player, 700).catch(() => undefined);
    assertEquals(
      quiet,
      undefined,
      `the player must be greeted with silence, got ${JSON.stringify(quiet)}`,
    );
    player.close();
  });
});

Deno.test("app: a file is served, and a missing one is a 404", async () => {
  await withServer(async (base, app) => {
    app(base, "t3", { "index.html": "<h1>hi</h1>" });
    const page = await authedFetch(`http://${base}/app/t3`, SCOPE);
    assertEquals(page.status, 200);
    assert((page.headers.get("content-type") ?? "").includes("text/html"));
    // AND THE SERVED PAGE IS THE APP'S OWN MARKUP PLUS LOOMBOT'S ONE LINE, which is the whole of what this
    // route does to a page. `"<h1>hi</h1>"` is a FRAGMENT with no head to splice into, so the line goes
    // at the very top — the fallback such a page gets, and the parser reads it in the implicit head.
    const served = await page.text();
    assertStringIncludes(served, "<h1>hi</h1>");
    assertStringIncludes(served, 'data-loom="page-contract"');
    assertEquals(
      served.indexOf("<script data-loom="),
      0,
      "no head: the line goes in front — page starts: " + JSON.stringify(served.slice(0, 40)),
    );

    const missing = await authedFetch(`http://${base}/app/t3/nope.js`, SCOPE);
    assertEquals(missing.status, 404);
    await missing.body?.cancel();

    // A traversal attempt reaches no filesystem to traverse: the key space is this registration's own
    // manifest, and `badFileName` refused anything dotted or absolute when the app handed it over
    // (`tests/app_register_test.ts`). It is a 404 like any other name nobody registered.
    const evil = await authedFetch(`http://${base}/app/t3/../../../etc/passwd`, SCOPE);
    assert(evil.status >= 400, `traversal must be refused, got ${evil.status}`);
    await evil.body?.cancel();
  });
});

Deno.test("app: a file whose name a browser must percent-encode is still served", async () => {
  // Found in the loombot review (2026-09-25): the route looked the REST of the path up in the manifest as the
  // browser sent it, still percent-encoded, while the manifest holds the name the app registered. A space
  // or a non-ASCII letter — both of which `badFileName` accepts — made a registered file a 404 to every
  // browser that asked for it.
  //
  // MUTANT: look up `rest` undecoded again. Fails here.
  await withServer(async (base, app) => {
    app(base, "names", {
      "index.html": "<h1>hi</h1>",
      "my page.html": "SPACED",
      "café.css": "ACCENT",
    });
    for (const [file, body] of [["my page.html", "SPACED"], ["café.css", "ACCENT"]]) {
      const res = await authedFetch(
        `http://${base}/app/names/${encodeURIComponent(file)}`,
        SCOPE,
      );
      assertEquals(res.status, 200, file);
      assertEquals(await res.text(), body);
    }
    const bad = await authedFetch(`http://${base}/app/names/%E0%A4%A`, SCOPE);
    assertEquals(bad.status, 400, "a malformed escape names no file (refused before any route)");
    await bad.body?.cancel();
  });
});

Deno.test("app: the same app name in two workspaces is two peer sets", async () => {
  await withServer(async (base, app, _dir, other) => {
    const mine = await playerOn(base, app, "t3");
    const theirs = await playerOn(other.base, app, "t3");

    // Registered BEFORE the request, so a leak would ARRIVE rather than be missed by a late listener.
    const leaked = nextFrame(theirs, 1200).catch(() => undefined);
    const heard = nextFrame(mine);
    const call = authedFetch(`http://${base}/app/t3/__event`, SCOPE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "ping", data: { from: "the first workspace" } }),
    });
    const asked = await heard;
    assertEquals(
      asked.data,
      { from: "the first workspace" },
      "it reaches ITS workspace’s player",
    );
    assertEquals(await leaked, undefined, "and is not sent into the other workspace");
    mine.send(JSON.stringify({ action: "ack", data: {}, reply: asked.reply }));
    assertEquals(await (await call).json(), { action: "ack", data: {} });

    // And the credentials are not interchangeable either: a registration belongs to ONE workspace, and the
    // token was minted for it. MUTANT: a store keyed by name alone admits this socket.
    const token = app(other.base, "t3");
    const res = await fetch(`http://${base}/app/t3/ws?player=${token}`);
    assertEquals(res.status, 401, "the other workspace’s secret is not this app’s");
    await res.body?.cancel();

    mine.close();
    theirs.close();
  });
});

// ---- THE OWNER CREDENTIAL -----------------------------------------------------------------------
//
// An app owner is an AGENT, and the only credential it could otherwise present is the loombot token — a
// credential for every workspace loombot knows, handed to something whose whole job is one app. So loombot mints
// one per registration and hands it back (it was a `.player` file on disk until 2026-09-24). These drive REAL
// sockets, because the thing that could break is the guard in front of the upgrade, and a unit test of the
// comparison would not see it.

/** The tab list as a map, so an assertion names an app rather than an array index. */
async function appsOf(base: string): Promise<Record<string, { player: boolean }>> {
  const res = await authedFetch(`http://${base}/apps`, SCOPE);
  assertEquals(res.status, 200, "the tab list is behind the ordinary cookie auth");
  const body = await res.json() as { ok: boolean; apps: { name: string; player: boolean }[] };
  assertEquals(body.ok, true);
  const out: Record<string, { player: boolean }> = {};
  for (const a of body.apps) out[a.name] = { player: a.player };
  return out;
}

/**
 * Poll the tab list until it says what is expected, or fail SAYING WHAT IT SAID INSTEAD.
 *
 * A departure is observed through a socket `onclose`, which runs on its own schedule — so a single fetch
 * straight after `close()` is a race that would make this file flaky rather than wrong. Bounded, because the
 * failure this guards against is a listing that never updates, and an unbounded wait reports that as a hang.
 */
async function untilApps(
  base: string,
  ok: (apps: Record<string, { player: boolean }>) => boolean,
  why: string,
  ms = 4000,
): Promise<Record<string, { player: boolean }>> {
  const deadline = Date.now() + ms;
  let last = await appsOf(base);
  while (!ok(last)) {
    if (Date.now() > deadline) throw new Error(`${why} — last listing: ${JSON.stringify(last)}`);
    await new Promise((r) => setTimeout(r, 40));
    last = await appsOf(base);
  }
  return last;
}

Deno.test("app: the player connects with the app's own token and no cookie at all", async () => {
  await withServer(async (base, app, dir) => {
    const token = app(base, "t3");
    assert(/^[0-9a-f]{32}$/.test(token), `32 hex characters, got ${JSON.stringify(token)}`);
    // **AND IT IS WRITTEN NOWHERE.** It was a `.player` file at mode 0600 inside `.loom/apps/<name>` until
    // 2026-09-24, which is the compromise the old design named out loud — anything that could READ the
    // workspace could play the app. `RegisteredApps` is not even given a workspace PATH, so there is nowhere
    // for it to write one: this asserts the consequence, that registering an app touches the disk not at all.
    await assertRejects(() => Deno.stat(join(dir, ".loom", "apps")), Deno.errors.NotFound);
    // A re-registration must not rotate a secret a player is already connected with — the refine loop
    // replaces the bytes and keeps the channel (`tests/app_register_test.ts` asserts the version bump).
    assertEquals(app(base, "t3"), token, "registering again returns the same one");

    // NO COOKIE ON THIS SOCKET, which is the entire point: the credential stands on its own, and what the
    // agent holds works for this app and nothing else.
    const player = new WebSocket(`ws://${base}/app/t3/ws?player=${token}`);
    await opened(player);
    // **AND IT IS A PEER LIKE ANY OTHER, SHOWN BY A REQUEST RATHER THAN BY A GREETING** (card
    // t20261024-022904-fb60): loombot sends nothing on open, so a socket that opened but was never added to
    // the peer set would look identical without this — a page's POST is what finds it, and the answer
    // coming back is the proof that it is the one being asked.
    const heard = nextFrame(player);
    const call = authedFetch(`http://${base}/app/t3/__event`, SCOPE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "ping" }),
    });
    const asked = await heard;
    assertEquals(asked.event, "ping");
    player.send(JSON.stringify({ action: "ack", data: {}, reply: asked.reply }));
    const res = await call;
    assertEquals(res.status, 200);
    assertEquals(await res.json(), { action: "ack", data: {} });
    player.close();
  });
});

Deno.test("app: a WRONG ?player gets the plain 401 the socket path already uses", async () => {
  await withServer(async (base, app) => {
    const token = app(base, "t3");
    const other = app(base, "other");
    assert(token !== other, "two apps get two secrets");

    // The near misses are the ones that matter: they catch a comparison that stops early or ignores length,
    // which is what `startsWith` or a hand-rolled loop would amount to. A `sameSecret` -> `===` mutant does
    // NOT fail here — both refuse all of these — so the constant-time property is argued rather than tested,
    // exactly as `auth_test.ts` records for the cookie MAC. No timing assertion is honest on a loaded machine.
    const wrong = [
      ["0".repeat(32), "the right shape, the wrong value"],
      [token.slice(0, -1) + (token.endsWith("f") ? "e" : "f"), "one character off"],
      [token.slice(0, -1), "a prefix of the real token"],
      [token + "0", "the real token with something appended"],
      [other, "ANOTHER app's token — a credential for an app is a credential for that app only"],
    ];
    for (const [bad, why] of wrong) {
      // A plain GET rather than an upgrade, so the REFUSAL is readable: a 401 is a status and a body, while
      // a refused handshake is only a socket that never opened. MUTANT: accepting any ?player fails here.
      const res = await fetch(`http://${base}/app/t3/ws?player=${encodeURIComponent(bad)}`);
      assertEquals(res.status, 401, why);
      assert(
        (await res.text()).includes("401 unauthorized"),
        "the plain 401, with no hint about why",
      );
    }

    // And the HANDSHAKE is refused too, not merely the plain GET — that is the door the player uses.
    const ws = new WebSocket(`ws://${base}/app/t3/ws?player=${"0".repeat(32)}`);
    await assertRejects(() => opened(ws, 4000), Error, "socket");
  });
});

Deno.test("app: ?player with NO token is refused, cookie or not", async () => {
  await withServer(async (base, app) => {
    // The app HAS a credential. What is missing is the caller presenting it — a different mistake from a
    // wrong token and from a name nothing registered, which is why it is its own test.
    app(base, "t3");
    for (const q of ["?player", "?player="]) {
      const res = await fetch(`http://${base}/app/t3/ws${q}`);
      assertEquals(res.status, 401, `an empty player credential is not a credential: ${q}`);
      await res.body?.cancel();
      // EVEN WITH THE SESSION COOKIE. `?player` commits the caller to the player credential rather than
      // falling back to the cookie: one request must not carry two auth stories, and a fallback would make
      // this refusal unreachable from a browser. (This is the behaviour change from the bare `?player`
      // marker; the test above at "the player's channel closes" was updated for it.)
      const authed = await authedFetch(`http://${base}/app/t3/ws${q}`, SCOPE);
      assertEquals(authed.status, 401, `a logged-in browser cannot claim to be the player: ${q}`);
      await authed.body?.cancel();
    }
    const ws = await authedSocket(`ws://${base}/app/t3/ws?player`, SCOPE);
    await assertRejects(() => opened(ws, 4000), Error, "socket");
  });
});

// **A DIRECTORY IS NOT AN APP, and this is the test that says the scan is gone.**
//
// It replaces "an app with NO .player cannot be played, and an attempt does not create one", whose subject —
// a scanned directory with an absent, empty or whitespace-only credential file — has no meaning now that
// nothing is scanned and nothing is read. The property that outlived it is the one below: every way of not
// having a registration is a 401 on the channel and a 404 on the page, and no file on disk can change that.
// MUTANT: restore either fallback in `serve.ts` (the `?player` one or the asset one) and this fails.
Deno.test("app: a DIRECTORY under .loom/apps is not an app — no tab, no page, no channel", async () => {
  await withServer(async (base, app, dir) => {
    // The old layout, exactly: the files an app used to be, and the credential file loombot used to mint.
    const old = join(dir, ".loom", "apps", "t3");
    await Deno.mkdir(old, { recursive: true });
    await Deno.writeTextFile(join(old, "index.html"), "<h1>FROM DISK</h1>");
    await Deno.writeTextFile(join(old, ".player"), "a".repeat(32));

    // NOT A TAB. The strip is the registrations, and there are none in this workspace yet.
    assertEquals(Object.keys(await appsOf(base)), []);

    // NOT A PAGE, and the body says which thing is missing: the app, not the workspace.
    const page = await authedFetch(`http://${base}/app/t3/`, SCOPE);
    assertEquals(page.status, 404);
    assertStringIncludes(await page.text(), "no such app");
    const file = await authedFetch(`http://${base}/app/t3/index.html`, SCOPE);
    assertEquals(file.status, 404, "and neither is a file inside it");
    await file.body?.cancel();

    // NOT A CHANNEL, with the very credential the directory holds: an unregistered name has no secret, so
    // every guess is the same plain 401 — including the one that would have been right.
    for (const given of ["a".repeat(32), "", "0".repeat(32)]) {
      const res = await fetch(`http://${base}/app/t3/ws?player=${encodeURIComponent(given)}`);
      assertEquals(res.status, 401, `a directory cannot be played: ${JSON.stringify(given)}`);
      await res.body?.cancel();
    }

    // AND THE APP OF THAT NAME, REGISTERED, IS SERVED FROM MEMORY — the directory beside it is never read.
    app(base, "t3", { "index.html": "<h1>FROM THE REGISTRATION</h1>" });
    const served = await authedFetch(`http://${base}/app/t3/`, SCOPE);
    assertEquals(served.status, 200);
    // The app's own markup, in its own words, with loombot's one line in front of it.
    assertStringIncludes(await served.text(), "<h1>FROM THE REGISTRATION</h1>");
  });
});

Deno.test("app: a ?player for a workspace that does not exist is a 401, not a 404", async () => {
  await withServer(async (base) => {
    // "Which of my guesses named a real thing" is not a question an unauthenticated caller should get an
    // answer to, so the no-such-workspace case joins every other failure in the one plain 401.
    const host = base.split("/a/")[0];
    const res = await fetch(`http://${host}/a/nope/app/t3/ws?player=${"a".repeat(32)}`);
    assertEquals(res.status, 401);
    await res.body?.cancel();
  });
});

// NO `.player` IS DOWNLOADABLE THROUGH A FILE ROUTE, because there is no file and no directory to serve: the
// secret is minted in memory (`routes.ts`). The RULE that would have covered it still exists and still
// matters — `.player`, `./.player`, `sub/.player`, `%2Eplayer` and `.player?x=1` are all one GET from a
// secret when a directory IS served — so it applies to a registration's manifest keys and is asserted where
// those are screened: `tests/app_register_test.ts`, "what the app layer refuses", which registers a
// `.player` key and gets "a file name cannot start with a dot". The test above ("a DIRECTORY under
// .loom/apps is not an app") is what pins the stronger claim.

Deno.test("app: the tab list is the registered apps, with a live player marked", async () => {
  await withServer(async (base, app) => {
    const token = app(base, "played");
    app(base, "lonely");

    let apps = await appsOf(base);
    assertEquals(
      Object.keys(apps),
      ["played", "lonely"],
      "registrations, in the order they registered",
    );
    assertEquals(apps.played, { player: false }, "nothing is behind it yet");

    const player = new WebSocket(`ws://${base}/app/played/ws?player=${token}`);
    await opened(player);
    // MUTANT: marking every tab as having a player fails here, on `lonely`.
    apps = await untilApps(
      base,
      (a) => a.played.player,
      "the tab list never showed the live player",
    );
    assertEquals(
      apps.played,
      { player: true },
      "the app's own server is connected",
    );
    assertEquals(apps.lonely, { player: false }, "and the app with no player says so");
    // AND THE DEPARTURE IS STILL A FACT ON THE STRIP, which is the whole of what is left of the presence
    // cascade (card t20261024-022904-fb60): the player going away is visible, and there is no browser count
    // beside it because nothing counts pages any more.
    player.close();
    const gone = await untilApps(
      base,
      (a) => !a.played.player,
      "the player left and the list said one",
    );
    assertEquals(gone.played, { player: false }, "the player has gone, and the strip says so");
  });
});

// THE TRAILING SLASH, and why a passing suite did not catch its absence.
//
// Every test above asks for a file BY NAME, so `/app/t3` serving index.html looked correct. A browser does
// not ask by name: it resolves `<script src="app.js">` against the CURRENT DIRECTORY, which for
// `/a/<id>/app/t3` is `/a/<id>/app/` — one level too high. Measured 2026-09-22 in headless Chrome against a
// live loombot: the page rendered, app.js 404ed, and the app was dead HTML with no socket and no working
// buttons. The only evidence was a console message nobody was reading.
//
// So this test does what the browser does — resolves the asset against the page's own URL — which is the
// only way a test can see this class of defect at all.
Deno.test("app: the bare path redirects, so a page's RELATIVE assets resolve", async () => {
  await withServer(async (base, app) => {
    app(base, "t9", {
      "index.html": '<h1>t9</h1><script src="app.js"></script>',
      "app.js": "globalThis.loaded = true;",
    });

    // The bookmarkable URL still works — it just arrives via one redirect.
    const bare = `http://${base}/app/t9`;
    const hop = await authedFetch(bare, SCOPE, { redirect: "manual" });
    assertEquals(hop.status, 301);
    assertEquals(
      new URL(hop.headers.get("location") ?? "", bare).pathname.endsWith("/app/t9/"),
      true,
    );
    await hop.body?.cancel();

    // Now resolve the asset the way a browser does: against the page's FINAL url.
    const page = await authedFetch(bare, SCOPE);
    assertEquals(page.status, 200);
    assert((await page.text()).includes('src="app.js"'));
    assert(page.url.endsWith("/app/t9/"), `the page must end in a slash, got ${page.url}`);
    const asset = await authedFetch(new URL("app.js", page.url).toString(), SCOPE);
    assertEquals(asset.status, 200, "a relative asset must resolve INSIDE the app");
    assertEquals((await asset.text()).trim(), "globalThis.loaded = true;");

    // And the path the browser used BEFORE this fix is still a 404 — the bug, pinned as a fact.
    const wrong = await authedFetch(`http://${base}/app/app.js`, SCOPE);
    assertEquals(wrong.status, 404);
    await wrong.body?.cancel();
  });
});

// ── CONDITIONAL GET (2026-09-25) ──────────────────────────────────────────────────────────────────────
//
// The first multi-page app (a spelling-bee port: 5 pages sharing 14 modules and a stylesheet) re-downloaded
// everything on every navigation under `no-store`. What replaced it must still never serve a stale app.js
// across a publish (ruling 1), so: `no-cache`, a strong ETag of the BYTES, and a 304 on a match.

Deno.test("app: an asset carries a content ETag and no-cache, and a matching If-None-Match is a 304", async () => {
  await withServer(async (base, app) => {
    app(base, "c1", { "index.html": "<h1>c1</h1>", "app.js": "export const v = 1;" });
    const url = `http://${base}/app/c1/app.js`;
    const first = await authedFetch(url, SCOPE);
    assertEquals(first.status, 200);
    assertEquals(await first.text(), "export const v = 1;");
    // MUTANT: `no-store` here is behaviourally safe but throws away the 304 — the header is the contract.
    assertEquals(first.headers.get("cache-control"), "no-cache");
    const etag = first.headers.get("etag") ?? "";
    assert(/^"[0-9a-f]{64}"$/.test(etag), `a strong quoted sha-256 ETag, got ${etag}`);

    const same = await authedFetch(url, SCOPE, { headers: { "if-none-match": etag } });
    assertEquals(same.status, 304, "the bytes the browser already has are not sent again");
    assertEquals(same.headers.get("etag"), etag, "a 304 echoes the ETag");
    assertEquals(same.headers.get("cache-control"), "no-cache");
    assertEquals(await same.text(), "", "and has no body");

    // The header is a LIST, may be `*`, and may carry a W/ prefix (If-None-Match compares weakly).
    for (const inm of [`"nope", ${etag}`, "*", `W/${etag}`, ` "x" ,W/${etag} `]) {
      const r = await authedFetch(url, SCOPE, { headers: { "if-none-match": inm } });
      assertEquals(r.status, 304, `If-None-Match: ${inm}`);
      await r.body?.cancel();
    }

    const other = await authedFetch(url, SCOPE, { headers: { "if-none-match": '"nope"' } });
    assertEquals(other.status, 200, "a tag the file does not have gets the file");
    assertEquals(await other.text(), "export const v = 1;");
    assertEquals(other.headers.get("etag"), etag);

    // A 404 is still a 404 under `*` — there is no current representation to match.
    const gone = await authedFetch(`http://${base}/app/c1/nope.js`, SCOPE, {
      headers: { "if-none-match": "*" },
    });
    assertEquals(gone.status, 404);
    await gone.body?.cancel();
  });
});

Deno.test("app: a republish changes the ETag of a CHANGED file only (the page excepted, which names the app)", async () => {
  await withServer(async (base, app) => {
    const tagOf = async (file: string) => {
      const r = await authedFetch(`http://${base}/app/c2/${file}`, SCOPE);
      assertEquals(r.status, 200);
      await r.body?.cancel();
      return r.headers.get("etag") ?? "";
    };
    app(base, "c2", { "index.html": "<h1>c2</h1>", "app.js": "v1", "words.json": "[1]" });
    const [page1, js1, words1] = [
      await tagOf(""),
      await tagOf("app.js"),
      await tagOf("words.json"),
    ];
    // The refine loop: the WHOLE app is registered again, with one file changed.
    app(base, "c2", { "index.html": "<h1>c2</h1>", "app.js": "v2", "words.json": "[1]" });
    const js2 = await tagOf("app.js");
    assert(
      js2 !== js1,
      "a changed file gets a new ETag, so an open page never keeps the old app.js",
    );
    // MUTANT: an ETag derived from the registration's version fails both of these.
    //
    // **THE PAGE IS THE ONE EXCEPTION, AND IT IS THE POINT** (card t20261027-145404-6a9e): loombot composes
    // `index.html` — the page contract, which now carries THE APP'S OWN TAG (`window.loomApp.built`) so a
    // frame can prove which bytes it was built from. So the page's served bytes DO move when the app
    // republishes, and its tag with them: one small document re-downloaded per republish, which is what
    // lets the panel see a frame holding an older page. Every OTHER file keeps its tag — its bytes are the
    // file's, not the registration's.
    assert(
      (await tagOf("")) !== page1,
      "the page carries the app's tag, so its ETag moves with it",
    );
    assertEquals(await tagOf("words.json"), words1);

    const stale = await authedFetch(`http://${base}/app/c2/app.js`, SCOPE, {
      headers: { "if-none-match": js1 },
    });
    assertEquals(stale.status, 200, "the old app.js tag must not revalidate against the new bytes");
    assertEquals(await stale.text(), "v2");
    const kept = await authedFetch(`http://${base}/app/c2/words.json`, SCOPE, {
      headers: { "if-none-match": words1 },
    });
    assertEquals(kept.status, 304, "what did not change is not downloaded again");
    await kept.body?.cancel();
  });
});

Deno.test("app: the extensions a real app ships are served with a type a browser renders", async () => {
  const want: Record<string, string> = {
    "lib.mjs": "text/javascript; charset=utf-8",
    "site.webmanifest": "application/manifest+json",
    "favicon.ico": "image/x-icon",
    "LOGO.PNG": "image/png",
    "Photo.JpEg": "image/jpeg",
    "font.woff2": "font/woff2",
    "say/cat.mp3": "audio/mpeg",
    "README.md": "text/markdown; charset=utf-8",
    "notes.txt": "text/plain; charset=utf-8",
    "app.js.map": "application/json; charset=utf-8",
    "calc.wasm": "application/wasm",
    "data.bin": "application/octet-stream",
    "LICENSE": "application/octet-stream",
    // No dot, no extension: a file NAMED like a type is not of that type.
    "json": "application/octet-stream",
    "lib.js/README": "application/octet-stream",
    // An object-literal table answered `Object.prototype.constructor` for this one.
    "x.constructor": "application/octet-stream",
  };
  await withServer(async (base, app) => {
    const files: Record<string, string> = { "index.html": "<h1>t</h1>" };
    for (const f of Object.keys(want)) files[f] = "bytes of " + f;
    app(base, "c3", files);
    for (const [f, type] of Object.entries(want)) {
      const r = await authedFetch(`http://${base}/app/c3/${f}`, SCOPE);
      assertEquals(r.status, 200, f);
      assertEquals(r.headers.get("content-type"), type, f);
      await r.body?.cancel();
    }
  });
});

// The hash is lazy (register() is synchronous) and MEMOISED per byte array: two first requests, one digest.
Deno.test("app: an ETag is hashed once per registered byte array", async () => {
  const bytes = new TextEncoder().encode("export const v = 1;");
  assert(etagOf(bytes) === etagOf(bytes), "the same promise, not a second digest");
  assertEquals(await etagOf(bytes), await etagOf(bytes.slice()), "and the tag is of the content");
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
