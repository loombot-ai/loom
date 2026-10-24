// THE PAGE'S OWN CREDENTIAL — how a BROWSER is admitted to an app socket without a session cookie.
//
// A browser socket used to have no credential of its own: the route sat behind the session-cookie guard, so
// the socket was admitted because the PAGE had been. That works exactly as long as the page is same-origin,
// which is what stops an app from being PUBLISHED: a page served by its own origin carries no loomd cookie
// at all (SameSite=Strict is applied to a WebSocket handshake — `tracking:loomd-checks-no-origin-or-host`).
//
// So the credential travels WITH the page, and it is made of two halves, both asserted here:
//
//   loomd mints one token per registration, holds it beside the player credential, and SPLICES it into the
//   `index.html` it serves (`registered.ts`, `page`; `routes.ts`, `appPageSnippet`) — the page is told its
//   own secret by the process that is answering, so nothing has to be written down or asked for.
//   the page presents it as `?cred=`, and the route answers that ABOVE the cookie guard, constant-time.
//
// Each test below is a way this can be dead while looking alive, and the third is the one that matters most:
// a socket with the token and NO cookie is let in; a socket with a cookie and no token — which is the
// admission being replaced — is refused, as is a wrong token, ANOTHER registration's token, and none at all.
//
// **The "browser" here is a Deno WebSocket**, as in `app_route_test.ts` and `app_e2e_test.ts`: what this file
// is about is loomd's admission rule, and one assertion about pixels would need a browser, a jar and a
// screenshot to test something a handshake already answers. The one place a real document matters — that the
// pointer-down message reaches the panel — is driven through the page script's own fake DOM
// (`fixtures/loomd_page.ts`).

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, authedFetch, authedSocket, opened, sessionCookie } from "./authed.ts";
// THE SERVER'S OWN ACCOUNT OF WHO ADMITTED WHOM (`loomd/admissions.ts`), read here because a refused
// upgrade and a slow one are the same event to a client.
import {
  type AdmissionKind,
  admissions,
  clearAdmissions,
  type CredentialGiven,
  explain,
} from "../loomd/admissions.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** The token this file's server runs with, and the cookie its clients present (see `tests/app_route_test.ts`). */
const SCOPE = "/app-page-token-test";

/** The app's own page: a head, a body, and one script — and NOTHING in it knows about loomd's line. */
const PAGE_HTML =
  '<!doctype html>\n<html><head><meta charset="utf-8"><title>tally</title></head>\n' +
  '<body><h1 id="mark">hi</h1><script src="app.js"></script></body></html>\n';

/** What `register` answers: everything loomd could not have been told — and the page token is NOT in here. */
type Registered = {
  id: string;
  name: string;
  version: number;
  url: string;
  socket: string;
  player: string;
};

/**
 * A server, one session, and the two readers this file is built on: the PAGE as a browser receives it, and
 * the token out of it.
 *
 * The page is fetched WITH the session cookie, deliberately: a page is still a person's page and lives behind
 * the guard. What this file is about is the SOCKET, which no longer is.
 */
async function withServer(
  fn: (h: {
    base: string;
    id: string;
    registry: Registry;
    app: (name: string, files?: Record<string, string>) => Registered;
    page: (name: string) => Promise<string>;
    token: (name: string) => Promise<string>;
  }) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("app-page-token-test-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // A `scripted:` PROVIDER NAMES A FILE, and this session has to be OPENABLE: `/a/<id>/ws` calls
  // `registry.open` BEFORE it upgrades, so a spec naming a file that does not exist makes every page socket
  // a 500 — measured, `scripted:[]` threw "cannot read it: readfile '[]'", and no test in this file could
  // open a session until one had to (the refusal test below reads the frame that socket pushes). Nothing
  // else here opens a session — the app routes never do — so this changes no existing test.
  const script = join(root, "script.json");
  await Deno.writeTextFile(
    script,
    JSON.stringify(Array.from({ length: 20 }, () => ({ final: "ACK" }))),
  );
  const registry = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
    }),
  });
  const dir = join(root, "repo");
  Deno.mkdirSync(dir, { recursive: true });
  const made = registry.create(dir);
  if (!made.ok) throw new Error(made.reason);
  const id = made.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const base = "127.0.0.1:" + (server.addr as Deno.NetAddr).port + "/a/" + id;
  const app = (name: string, files?: Record<string, string>) =>
    registry.registered.register(
      id,
      { name, files: files ?? { "index.html": PAGE_HTML, "app.js": "/* the app */\n" } },
      { worker: "w-1", agent: "root", root: true, server: name },
    ) as unknown as Registered;
  const page = async (name: string) => {
    const res = await authedFetch("http://" + base + "/app/" + name + "/", SCOPE);
    assertEquals(
      res.status,
      200,
      "the app page is served: " + res.status + " " +
        (await res.clone().text()).slice(0, 160),
    );
    return await res.text();
  };
  const token = async (name: string) => {
    const html = await page(name);
    const m = /window\.loomApp = \{ token: "([0-9a-f]{32})" \}/.exec(html);
    assert(m, "the served page carries loomd\u2019s line, and a token in it");
    return m[1];
  };
  try {
    await fn({ base, id, registry, app, page, token });
  } finally {
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** One frame, BOUNDED: a frame that never comes must fail this file, not hang it. */
function nextFrame(ws: WebSocket, ms = 4000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no frame within " + ms + "ms")), ms);
    ws.addEventListener("message", (ev) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(ev.data)));
    }, { once: true });
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      reject(new Error("the socket closed before a frame arrived"));
    }, { once: true });
  });
}

/**
 * A handshake that must NOT succeed.
 *
 * Bounded, and for the reason `tests/authed.ts` records: a REFUSED upgrade is indistinguishable from a slow
 * one — the socket simply never opens — and an unbounded wait turns a guard test into a hung suite. Every
 * way this can end (error, close, a timeout, or an open that should not have happened) resolves or rejects
 * with a sentence naming which.
 */
function refused(url: string, cookie?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // deno-lint-ignore no-explicit-any
    const C = WebSocket as any;
    const ws = new C(url, cookie ? { headers: { cookie } } : undefined) as WebSocket;
    // A const HOLDER: `settle` is defined before the timer exists, and what changes is the field rather
    // than the binding — which is why `prefer-const` and this shape agree.
    const clock: { timer?: ReturnType<typeof setTimeout> } = {};
    const settle = (why: string | null) => {
      clearTimeout(clock.timer);
      try {
        ws.close();
      } catch { /* never opened */ }
      if (why) reject(new Error(why));
      else resolve();
    };
    clock.timer = setTimeout(
      () => settle("no answer in 5s — a refused handshake looks like a slow one: " + url),
      5_000,
    );
    ws.addEventListener("open", () => settle("the socket OPENED, and it must not: " + url));
    ws.addEventListener("error", () => settle(null));
    ws.addEventListener("close", () => settle(null));
  });
}

/**
 * The server's own account of the handshakes this file has made, as one string.
 *
 * This is the half the CLIENT cannot see. `refused()` above can say the socket did not open and nothing
 * else - not which door answered, and not even whether the request arrived. Every failure message below
 * carries this, so a red says what the server did rather than only what the test expected.
 */
function account(): string {
  const said = admissions();
  return said.length === 0
    ? "the server recorded NOTHING about this handshake"
    : "the server recorded: " +
      said.map(explain).join("; ");
}

/**
 * A HANDSHAKE THAT MUST NOT SUCCEED - AND WHICH ADMISSION TURNED IT AWAY.
 *
 * `refused()` answers the client's half, and that half cannot tell a closed door from a door that was
 * never knocked on. Twice this file has recorded the other verdict - "the socket OPENED, and it must not" -
 * and could not say which door had stood open (board card t20261009-213743-5340; the same sentence is in
 * commit 03ccd29c, where the answer turned out to be a client-side no-op and not an admission at all). So
 * the server's own account is read too, in the process the server runs in: `loomd/admissions.ts` records
 * one entry per decision, and an entry says which admission answered, for which app, presenting which KIND
 * of credential, and - for a refusal - the way the comparison failed.
 *
 * Four things are asserted, in the order a failure should be read:
 *   1. the socket did not open (`refused`, whose three endings are already named);
 *   2. NO admission admitted anything - an `admit` here is the finding the card exists for, and it names
 *      the door and the identity it admitted;
 *   3. the refusal came from the admission this case is ABOUT, and not from some other door that happens
 *      to answer 401 as well;
 *   4. and WHY, in the server's vocabulary: a token that was compared and found foreign (`mismatch`) is a
 *      different finding from a request that never reached a comparison (`no parameter`). The card asks
 *      exactly that question, and a test that only watched the client could not answer it.
 *
 * No credential is ever asserted on or printed: the entries hold the KIND presented and never the value
 * (see the header of `loomd/admissions.ts`).
 */
async function refusedBy(
  url: string,
  expect: {
    admission: AdmissionKind;
    given: CredentialGiven;
    why: string;
    app?: string;
    cookie?: string;
  },
): Promise<void> {
  clearAdmissions();
  try {
    await refused(url, expect.cookie);
  } catch (err) {
    // THE TIMEOUT IS THE FAILURE THAT NEEDS THIS MOST: "no answer in 5s" cannot say whether the request
    // ever arrived, and the tally can.
    throw new Error((err as Error).message + "\n    " + account());
  }
  const said = admissions();
  const admitted = said.filter((a) => a.verdict === "admit");
  assert(
    admitted.length === 0,
    "an admission LET THIS IN, and none may - " + admitted.map(explain).join("; "),
  );
  const denied = said.filter((a) => a.verdict === "refuse");
  assertEquals(denied.length, 1, "exactly one admission answered this handshake: " + account());
  assertEquals(
    denied[0].admission,
    expect.admission,
    "refused by the wrong door: " + explain(denied[0]),
  );
  assertEquals(
    denied[0].why,
    expect.why,
    "the refusal must say WHAT happened: " + explain(denied[0]),
  );
  assertEquals(
    denied[0].given,
    expect.given,
    "and what the handshake PRESENTED: " + explain(denied[0]),
  );
  assertEquals(
    denied[0].app,
    expect.app ?? "tally",
    "and which registration it was refused for: " + explain(denied[0]),
  );
}

// ── 1. THE TOKEN IS MINTED, SPLICED, AND NOWHERE ELSE ───────────────────────────────────────────────────
Deno.test("app page: the token is in the page loomd serves, and in nothing else", async () => {
  await withServer(async ({ base, id, registry, app, page, token }) => {
    const reg = app("tally");
    const html = await page("tally");
    // ONE LINE, IN THE HEAD, and the app's own bytes are all still there around it.
    assertStringIncludes(html, 'data-loom="page-contract"');
    assertEquals(
      html.split('data-loom="page-contract"').length - 1,
      1,
      "exactly one injected line, however many times the page is fetched",
    );
    assert(
      html.indexOf('data-loom="page-contract"') < html.indexOf("<title>"),
      "in the head, before anything the app wrote can run",
    );
    assertStringIncludes(html, '<h1 id="mark">hi</h1>');
    assertStringIncludes(html, '<script src="app.js"></script>');
    // The token itself: 32 hex from the CSPRNG — the same mint as the player credential, a different name.
    const tok = await token("tally");
    assert(/^[0-9a-f]{32}$/.test(tok), "32 hex characters: " + tok);
    assert(tok !== reg.player, "the page\u2019s token is not the player\u2019s credential");
    // NOT IN THE REGISTRATION RESPONSE: the agent that owns the app cannot read the page's credential.
    assert(
      !JSON.stringify(reg).includes(tok),
      "the registration answer carries no page token: " + JSON.stringify(reg),
    );
    // AND NOT IN THE APP'S OWN BYTES: the manifest is exactly what arrived (ruling 1), and the splice is a
    // property of the RESPONSE. A test that only looked at the served page could not tell the two apart.
    const held = registry.registered.get(id, "tally")!.files.get("index.html")!;
    assert(
      !new TextDecoder().decode(held).includes("page-contract"),
      "the bytes loomd holds are the app\u2019s own, untouched",
    );
    // AND ONLY THE PAGE: every other file is served byte for byte.
    const js = await authedFetch("http://" + base + "/app/tally/app.js", SCOPE);
    assertEquals(await js.text(), "/* the app */\n", "an asset is served exactly as handed over");
    // THE PAGE IS STILL A SESSION'S PAGE — the token is for the SOCKET, and it does not open the page.
    const bare = await fetch("http://" + base + "/app/tally/");
    assertEquals(bare.status, 401, "no cookie, no page: a page is a person\u2019s");
  });
});

// ── 2. THE TOKEN ALONE ADMITS A BROWSER, WITH NO COOKIE ─────────────────────────────────────────────────
Deno.test("app socket: the page\u2019s token and NO session cookie is a browser, both ways", async () => {
  await withServer(async ({ base, app, token }) => {
    const reg = app("tally");
    const tok = await token("tally");
    // CLEARED FIRST, so the entries read below can only be this test's two handshakes.
    clearAdmissions();
    // NO OPTIONS BAG AT ALL, so there is no cookie on this handshake — the case a published page is.
    const page = new WebSocket("ws://" + base + "/app/tally/ws?cred=" + tok);
    await opened(page);
    // AND THE SERVER SAYS WHICH DOOR THAT WAS. The refusals in test 3 ask this same reader for a NO; this
    // is the other half, and it is what keeps the tally from being dead: an entry names the door, the app
    // and the KIND of credential, and there is exactly one of them for this handshake.
    const letIn = admissions().filter((a) => a.verdict === "admit");
    assertEquals(letIn.length, 1, "one handshake, one admission: " + account());
    assertEquals(letIn[0].admission, "page-token", explain(letIn[0]));
    assertEquals(letIn[0].app, "tally", explain(letIn[0]));
    assertEquals(letIn[0].given, "cred", explain(letIn[0]));
    // The app's own server, also with no cookie: an agent has no jar either (unchanged, and asserted here
    // because this test would otherwise pass with the two credentials swapped).
    const player = new WebSocket("ws://" + base + "/app/tally/ws?player=" + reg.player);
    await opened(player);
    // TWO HANDSHAKES, TWO DIFFERENT DOORS, and the tally tells them apart - which is the whole claim the
    // refusals depend on (`?player` and `?cred` are different admissions, not one route with two names).
    assertEquals(
      admissions().filter((a) => a.verdict === "admit").map((a) => a.admission).join(","),
      "page-token,player-token",
      "both credentialed sockets are accounted for, by name: " + account(),
    );
    // IT IS A BROWSER, which is a claim about loomd's classification and not about the name of a parameter:
    // the player's frames reach BROWSERS and never the player itself.
    const heard = nextFrame(page);
    player.send(JSON.stringify({ action: "state", data: { count: 4 } }));
    const got = await heard;
    assertEquals(got.action, "state");
    assertEquals(got.data, { count: 4 });
    // AND THE OTHER DIRECTION, which is the one the page uses: its event reaches the player verbatim.
    const up = nextFrame(player);
    page.send(JSON.stringify({ event: "bump", data: { by: 1 } }));
    assertEquals((await up).event, "bump");
    // Presence counts it as a viewer — the same structures the broadcast reads, not a second tally.
    const tabs = await (await authedFetch("http://" + base + "/apps", SCOPE)).json();
    assertEquals(tabs.apps[0].viewers, 1, "a token socket is a viewer");
    assertEquals(tabs.apps[0].player, true, "and the channel behind it is up");
    page.close();
    player.close();
  });
});

// ── 3. EVERY WAY OF GETTING THIS WRONG IS REFUSED ───────────────────────────────────────────────────────
Deno.test("app socket: a wrong token, another app\u2019s token, a cookie alone, or nothing is refused", async () => {
  await withServer(async ({ base, app, token }) => {
    const mine = app("tally");
    app("other");
    const tok = await token("tally");
    const otherTok = await token("other");
    const wsUrl = (q: string) => "ws://" + base + "/app/tally/ws" + q;
    // THE POSITIVE CONTROL, FIRST: without it every refusal below is satisfied by a server that refuses
    // everything, and this test would stay green through the whole feature being dead.
    const good = new WebSocket(wsUrl("?cred=" + tok));
    await opened(good);
    good.close();
    const cookie = await sessionCookie(SCOPE);

    // EVERY REFUSAL BELOW IS NOW READ TWICE: by the client (`refusedBy`, whose first act is `refused`) and
    // by the SERVER, which records WHICH admission answered and WHY. The cases themselves are unchanged;
    // what is new is that a socket which opens with the wrong credential fails naming the door that opened
    // it, and that "the check ran and said no" is a different assertion from "the check was never reached".
    // A WRONG TOKEN. Not "close enough": there is no partial credit in a credential.
    await refusedBy(wsUrl("?cred=" + "0".repeat(32)), {
      admission: "page-token",
      given: "cred",
      why: "mismatch",
    });
    // ANOTHER REGISTRATION'S TOKEN — a REAL token, minted by this same server for another app, and still
    // not this app's. The lookup is keyed by (session, app), which is what makes this true.
    await refusedBy(wsUrl("?cred=" + otherTok), {
      admission: "page-token",
      given: "cred",
      why: "mismatch",
    });
    // NO CREDENTIAL AT ALL, and no cookie.
    await refusedBy(wsUrl(""), {
      admission: "no-credential",
      given: "none",
      why: "no parameter",
    });
    // **AND WITH A GOOD SESSION COOKIE TOO.** The app socket route
    // answers above the guard, so a browser socket with a cookie and no token is refused: the cookie is a
    // credential for a PERSON'S session, and it is the thing that is not there the day the page is served
    // from its own origin.
    await refusedBy(wsUrl(""), {
      admission: "no-credential",
      given: "cookie",
      why: "no parameter",
      cookie,
    });
    // A COOKIE AND A WRONG TOKEN is the same NO: `?cred` COMMITS, exactly as `?player` does, so one request
    // never carries two auth stories and the refusal stays testable from a browser.
    await refusedBy(wsUrl("?cred=" + "0".repeat(32)), {
      admission: "page-token",
      given: "cred",
      why: "mismatch",
      cookie,
    });
    // THE PLAYER PATH IS NOT WEAKENED AND NOT CHANGED: its own credential admits it with no cookie...
    const player = new WebSocket(wsUrl("?player=" + mine.player));
    await opened(player);
    player.close();
    // ...and a wrong one, or a cookie instead of one, is still the plain 401 it always was.
    await refusedBy(wsUrl("?player=" + "0".repeat(32)), {
      admission: "player-token",
      given: "player",
      why: "mismatch",
    });
    // ONE CHARACTER OFF, AND IT MUST ACTUALLY BE OFF: the last hex digit is 'f' one time in sixteen, and
    // "slice(0, -1) + 'f'" then mutates nothing at all - the socket opens, and this test fails for a reason
    // that has nothing to do with the credential check. The neighbour file hit the same wall and answers it the
    // same way (tests/app_route_test.ts:620).
    const off = mine.player.slice(-1) === "f" ? "e" : "f";
    await refusedBy(wsUrl("?player=" + mine.player.slice(0, -1) + off), {
      admission: "player-token",
      given: "player",
      why: "mismatch",
      cookie,
    });
  });
});

// ── 4. THE TOKEN SURVIVES A REPLACEMENT, BECAUSE AN OPEN PAGE RECONNECTS ON ITS OWN ─────────────────────
Deno.test("app page: a re-registration keeps the token and re-serves the line", async () => {
  await withServer(async ({ base, app, token }) => {
    app("tally");
    const first = await token("tally");
    // The refine loop: new bytes, same app, and the panel reloads the frame only when the VERSION moves —
    // so a page that is open right now must still be able to reconnect with the token it has in memory.
    const again = app("tally", {
      "index.html":
        '<!doctype html><html><head><title>tally</title></head><body><h1 id="mark">changed</h1></body></html>',
    });
    assertEquals(again.version, 2, "the replacement bumped the version (ruling 3)");
    assertEquals(
      await token("tally"),
      first,
      "and the page\u2019s token is the one it already has",
    );
    const ws = new WebSocket("ws://" + base + "/app/tally/ws?cred=" + first);
    await opened(ws);
    ws.close();
  });
});

// ── 5. THE SHIPPED EXAMPLES OBEY THE CONTRACT ───────────────────────────────────────────────────────────
// The half that has to be true BEFORE anyone writes an app: an agent copies one of these files, so a rule
// that only lives in a comment in loomd is a rule the next app will not follow. Asserted against the SOURCE,
// because the alternative is reading them and hoping.
Deno.test("the shipped example pages obey the contract each one teaches", async () => {
  const root = new URL("../loom/library/building-a-loom-app/", import.meta.url);
  /** CODE, not comments: what the page DOES is what breaks when the page is published. */
  const codeOf = async (dir: string) =>
    (await Deno.readTextFile(new URL(dir + "/app.js", root)))
      .split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
  for (const dir of ["example", "example-ttt"]) {
    assert(
      !/\bparent\b/.test(await codeOf(dir)),
      dir + "/app.js must not reach into parent (or into loomd\u2019s document)",
    );
  }

  // THE OLD CONTRACT, and it is still one app's: `example/` has not moved yet, so it opens a socket, and it
  // must open it the one way that survives being served from somewhere else.
  const socket = await codeOf("example");
  assert(
    !socket.includes("location.origin"),
    "example/app.js must NEVER build its socket from location.origin",
  );
  assertStringIncludes(socket, "location.protocol");
  assertStringIncludes(socket, "location.host");
  assertStringIncludes(socket, "?cred=");
  assert(
    /(?:globalThis|window)\.loomApp/.test(socket),
    "example/app.js must read the token loomd injected (window.loomApp / globalThis.loomApp)",
  );

  // THE CONTRACT THAT SHIPS (card t20261024-044557-4620): `example-ttt/` is FETCH-FIRST, and a socket coming
  // back is the failure this half exists for — a page with one works on the machine and is BLANK at the edge,
  // where a published app is served by a service worker and no app socket is carried. This is the example the
  // next app is copied from, so what it teaches is asserted rather than read and hoped.
  const fetched = await codeOf("example-ttt");
  assert(
    !/new WebSocket/.test(fetched),
    "example-ttt/app.js must open NO socket: an app is fetch-first, and a socket is blank at the edge",
  );
  assert(
    !/location\.(host|origin|protocol|pathname)/.test(fetched),
    "example-ttt/app.js must not spell its own address: `__event` is relative to the document",
  );
  assert(
    !fetched.includes("?cred="),
    "example-ttt/app.js has no credential to present: a fetch carries the page's own session",
  );
  assertStringIncludes(fetched, '"__event"');
  assertStringIncludes(fetched, "fetch(");
  assertStringIncludes(fetched, 'document.addEventListener("loom/app-changed"');
});

// ── 6. WHAT A REFUSAL MUST NEVER CARRY ──────────────────────────────────────────────────────────────────
/**
 * THE SENTRY: a refusal says which DOOR answered and WHY - and never the credential, never the query.
 *
 * `loomd/admissions.ts` states the boundary in its header (THE ONE RULE), and this is the test that makes it
 * a fact rather than a promise. It walks a REAL refusal - a wrong `?cred` on a registered app, the one
 * refusal path a published page can hit - carrying two strings that must not travel anywhere:
 *
 *   - a SENTINEL CREDENTIAL, 32 hex like a real token so it is searched for in the shape a real one has;
 *   - a SENTINEL QUERY VALUE, on a parameter nothing reads (`&trace=`): `?cred` is the one place a secret
 *     can be, and the whole query string is the thing that must not be kept.
 *
 * Then it searches every trace a refusal leaves for both - the TALLY (what a failing test prints), the LOG
 * (one line per refusal, which is an operator's whole account of it) and the FRAME (the number the status
 * row draws). Each has its own protection, and removing any ONE reds this test:
 *
 *   - the tally: each call site stores `path`, the PATHNAME - pass `url.pathname + url.search` (or `req.url`)
 *     at one of them and the first search below fails;
 *   - the log: the line is `explain()`'s sentence over those fields and nothing else - print the request URL
 *     beside it and the second fails;
 *   - the frame: what crosses to the page is a NUMBER - send the tally's entries instead and the third
 *     fails.
 *
 * THE POSITIVE HALF IS NOT DECORATION, and it is also what makes this test red on the code BEFORE the log
 * line and the count existed: a refusal that never happened (a typo in the URL, a session that does not
 * exist, a route that answers 404 above any admission) would satisfy every 'not here' below while proving
 * nothing at all. So one refusal must be RECORDED, one line must be PRINTED for it, and the frame must carry
 * the count.
 */
Deno.test("a refusal names the door and the reason - and carries no credential and no query", async () => {
  await withServer(async ({ base, id, app }) => {
    app("tally");
    const SENTINEL_CRED = "c0ffee5e17e1badc0de0123456789abcd";
    const SENTINEL_QS = "querystring-sentinel-cafe9f9f";
    const url = "ws://" + base + "/app/tally/ws?cred=" + SENTINEL_CRED + "&trace=" + SENTINEL_QS;

    clearAdmissions();
    // THE LOG IS CAPTURED, NOT WATCHED. The server runs in THIS process (`serveRegistry`), so the line it
    // prints for this refusal can be read back here - and a test that asserted on the sentence's SHAPE
    // through a helper would prove nothing was printed at all.
    const said: string[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => {
      said.push(args.map((a) => String(a)).join(" "));
    };
    try {
      await refused(url);
    } finally {
      console.error = realError;
    }

    // 1. THE DOOR AND THE REASON, so that every "not here" below means something.
    const recorded = admissions().filter((a) => a.verdict === "refuse");
    assertEquals(recorded.length, 1, "exactly one refusal was recorded: " + account());
    assertEquals(recorded[0].admission, "page-token", explain(recorded[0]));
    assertEquals(recorded[0].why, "mismatch", explain(recorded[0]));
    assertEquals(
      recorded[0].path,
      "/a/" + id + "/app/tally/ws",
      "the PATHNAME is kept, and the query string is not: " + explain(recorded[0]),
    );

    // 2. THE SEARCH, AND IT COMES BEFORE THE LINE IS COUNTED: a leak is named HERE, by the sweep that looks
    // for it, rather than hidden behind an arithmetic failure two lines further down. Both strings, both ways
    // round, over everything this refusal has left behind so far - and the QUERY'S OWN SHAPE as well: a query
    // string that happened to carry nothing secret is still the part of a request line where secrets live, so
    // neither the tally nor the log holds a '?' at all. (The frame is searched below, once it has been read.)
    const tally = JSON.stringify(admissions());
    const logged = said.join("\n");
    assert(!tally.includes(SENTINEL_CRED), "the sentinel credential reached the tally: " + tally);
    assert(!tally.includes(SENTINEL_QS), "the query's value reached the tally: " + tally);
    assert(!logged.includes(SENTINEL_CRED), "the sentinel credential reached the log: " + logged);
    assert(!logged.includes(SENTINEL_QS), "the query's value reached the log: " + logged);
    assert(!tally.includes("?"), "a query string reached the tally: " + tally);
    assert(!logged.includes("?"), "a query string reached the log: " + logged);

    // 3. AND ONE LINE WAS PRINTED FOR IT, naming that door and that way of failing.
    const lines = said.filter((l) => l.startsWith("[loomd] "));
    assertEquals(lines.length, 1, "one line for one refusal: " + JSON.stringify(said));
    assertStringIncludes(lines[0], "refused by the page-token admission", lines[0]);
    assertStringIncludes(lines[0], "not this registration's", lines[0]);

    // 4. AND THE FRAME carries the COUNT - a number, and nothing else. NOTHING DRAWS IT: it was the status
    // row's fourth part for a day, and Xiaohu had the constant counter off the bar on 2026-10-10 (the log
    // line at 3 above is what answers a refusal). It crosses anyway - the count is the process's own tally
    // (`admissions.ts`) - and a NUMBER is the most that may cross.
    const watching = await authedSocket("ws://" + base + "/ws", SCOPE);
    await opened(watching);
    const frame = await nextFrame(watching);
    assertEquals(
      frame.refusals,
      1,
      "the frame says one was refused: " + JSON.stringify(frame.refusals),
    );
    watching.close();
    const drawn = JSON.stringify(frame);
    assert(!drawn.includes(SENTINEL_CRED), "the sentinel credential reached the frame: " + drawn);
    assert(!drawn.includes(SENTINEL_QS), "the query's value reached the frame: " + drawn);
  });
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
