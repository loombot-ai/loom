// **AN APP REGISTERS ITSELF** — the mechanism, end to end, with nothing faked but the model.
//
// `tracking:apps-register-themselves`, Xiaohu 2026-09-24: "Loom app is a special mcp. When the mcp start,
// it takes the loombot url as input. the loom app mcp will register itself to loombot. This way, loombot does not
// need to scan the .loom/apps folder. Since it is a mcp, it can be anywhere."
//
// What is real here, and why each one had to be:
//
//   `serveRegistry` with a real token, a real workspace, a real cookie    the route, not a mimic
//   a real `Session` whose bridge holds loombot own app layer               the relay, in one process
//   `startWorker.mcp(...)` from repl code inside a turn                   "the agent starts it" is the claim
//   the SHIPPED `app_mcp.ts`, started with NO --socket and NO --token-file  the library entry, as an agent uses it
//   a Deno WebSocket carrying the session cookie                         the browser, with no browser
//
// Each test below pins a PROPERTY of the design rather than a call:
//
//   1. an app with NO directory anywhere appears in the strip and its assets are served (ruling 1)
//   2. a DIRECTORY under `.loom/apps` gives you nothing at all — no tab, no bytes (the scan is deleted)
//   3. a re-registration replaces the assets, and bumps the version ONLY when the bytes changed (ruling 3)
//   4. stopping the MCP removes the app (ruling 2)
//   5. two agents may hold one NAME and neither can see, serve or drop the other (ruling 4)
//   6. a run with no app layer refuses, and the refusal says why (the answer to --loombot-addr)
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { until } from "./poll.ts";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { MAX_APP_BYTES, MAX_APP_FILES, RegisteredApps, servedId } from "../loombot/registered.ts";
import { MAX_APP_TITLE } from "../loombot/apps.ts";
import { NO_APP_LAYER } from "../loom/worker/bridge.ts";
import type { AppCaller } from "../loom/worker/types.ts";
import { AUTH, authedFetch } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// **`pageToken` IS DELETED** (card t20261024-022904-fb60): a page is admitted by the session cookie and
// there is nothing spliced into an app's bytes to read out of it.

/** One fixed scope, because the cookie NAME carries a hash of it — see `tests/authed.ts`. */
const SCOPE = "/app-register-test";
const APP = "tally";
/** The SYSTEM library server: what an agent mounts, and the file this change is about. */
const APP_MCP = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/app_mcp.ts", import.meta.url),
);

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;
// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

/** Poll to a deadline. BOUNDED always: a refused upgrade looks exactly like a slow one. */
// `until` is shared — tests/poll.ts. Five files carried a copy of this loop; the differences between
// them were the timeout, the interval, and whether `detail()` could be async.

/**
 * A PAGE, with no browser and no socket: `ask` is the `fetch` its own `app.js` makes, and what comes back is
 * the frame it draws (card t20261024-022904-fb60).
 */
interface Browser {
  ask(event: string, data?: Record<string, unknown>): Promise<Frame>;
}

interface Tab {
  name: string;
  id: string;
  title?: string;
  /** Whether the app's own server is connected. `viewers` is gone with the browser sockets. */
  player: boolean;
  version?: number;
  /** The BYTES' identity (`loombot/registered.ts`), quoted: equal across a restart iff the bytes are equal. */
  etag?: string;
  /** loombot's reveal COUNT for the app (`loombot/registered.ts`): registrations that asked to be shown. */
  reveal?: number;
  agent?: string;
  registered?: boolean;
}

interface Rig {
  id: string;
  host: string;
  dir: string;
  session: Session;
  /** `GET /a/<id>/apps`, by served id. */
  tabs(): Promise<Record<string, Tab>>;
  asset(id: string, file?: string): Promise<Response>;
  browser(id: string): Promise<Browser>;
  said(text: string): Promise<void>;
  saw(): string;
  tail(): string;
}

/**
 * loombot, a workspace, and a session whose turns are scripted — everything real but the model.
 *
 * `steps` is a FUNCTION of the workspace, because the code an agent runs names paths this rig invents; and
 * `before` runs while the session is still closed, which is how a test lays down files the first turn will
 * use. The session is opened THROUGH THE REGISTRY, which is the only path that installs the app layer.
 */
async function withRig(
  steps: (c: { dir: string; id: string; host: string }) => Step[],
  fn: (r: Rig) => Promise<void>,
  before?: (dir: string) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("loom-app-register-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(root, "workspace");
  await Deno.mkdir(dir, { recursive: true });
  if (before) await before(dir);
  const scriptFile = join(root, "script.json");
  const registry = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    // INTERACTIVE, so the root parks between steps instead of ending the run while its app MCP is up.
    // `workdir` and `sessionFile` are the Registry to override — that is the point of opening through it.
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + scriptFile,
      task: "own the " + APP + " app",
      mode: "interactive",
      rolloutTtlSec: 180,
    }),
  });
  const reg = registry.create(dir);
  if (!reg.ok) throw new Error(reg.reason);
  const id = reg.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const host = "127.0.0.1:" + port;
  await Deno.writeTextFile(scriptFile, JSON.stringify(steps({ dir, id, host })));
  // THE SESSION IS OPENED THE WAY loombot OPENS ONE — through the Registry, which is what installs the app
  // layer for this workspace. Built by hand with `Session.open` it would have no layer, and every
  // registration below would meet `NO_APP_LAYER`: that path is the LAST test in this file, on purpose.
  const session = await registry.open(id);
  const opens: Browser[] = [];
  const worker = session.rollout.root!;
  const r: Rig = {
    id,
    host,
    dir,
    session,
    saw: () => worker.transcript.map((m) => JSON.stringify(m)).join("\n"),
    tail: () => worker.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 700)).join("\n"),
    said: (text) =>
      until(
        "the agent to say " + text,
        () =>
          worker.transcript.some((m) =>
            (m as { role?: string }).role === "assistant" &&
            JSON.stringify((m as { content?: unknown }).content ?? "").includes(text)
          ),
        () => r.tail(),
      ),
    tabs: async () => {
      const res = await authedFetch("http://" + host + "/a/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: Tab[] };
      return Object.fromEntries(body.apps.map((a) => [a.id, a]));
    },
    asset: (appId, file = "") =>
      authedFetch(
        "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(appId) + "/" + file,
        SCOPE,
      ),
    browser: (appId) => {
      // A PAGE IS ONE `fetch` NOW (card t20261024-022904-fb60): `POST __event` under the app's own address,
      // carried by the session cookie every request from a browser carries. NO TOKEN, NO `?cred`, NO SOCKET
      // — nothing is spliced into an app's bytes to admit a page, and what the answer is, is the frame the
      // page draws.
      const base = "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(appId);
      const b: Browser = {
        ask: async (event, data = {}) => {
          const res = await authedFetch(base + "/__event", SCOPE, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ event, data: { ...data, page: "pg-test" } }),
          });
          const body = await res.json();
          assert(
            res.status === 200,
            event + " was answered " + res.status + ": " + JSON.stringify(body),
          );
          return body as Frame;
        },
      };
      opens.push(b);
      return Promise.resolve(b);
    },
  };
  try {
    await fn(r);
  } finally {
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}
/**
 * The app SOURCE, written where nothing will ever scan it.
 *
 * `appsrc/` is not `.loom/apps/<name>` and is not special in any way — which IS the claim: loombot learns of
 * these files because the MCP server hands them over, and for no other reason. `rules.ts` is the channel's
 * own code and must NOT travel with the assets, which the test asserts by asking for it over HTTP.
 */
async function writeSource(dir: string, marker: string): Promise<void> {
  const src = join(dir, "appsrc");
  await Deno.mkdir(src, { recursive: true });
  await Deno.writeTextFile(
    join(src, "index.html"),
    "<!doctype html><title>tally</title><h1>" + marker + "</h1>",
  );
  await Deno.writeTextFile(join(src, "app.js"), "// " + marker + "\n");
  await Deno.writeTextFile(
    join(src, "rules.ts"),
    [
      "export const initial = { count: 0 };",
      "// deno-lint-ignore no-explicit-any",
      "export function event(name: string, _data: any, state: any) {",
      '  if (name === "bump") {',
      "    const next = { count: (state?.count ?? 0) + 1 };",
      '    return { state: next, actions: [{ action: "count", data: next }] };',
      "  }",
      "  return null;",
      "}",
      "",
    ].join("\n"),
  );
}

/**
 * AN APP DIRECTORY THE OLD WAY — and since 2026-09-24 it is just a folder.
 *
 * This was the no-regression control while the scan still worked: registration landed BESIDE it, and the
 * assertion was that `legacy` was still listed and still served from disk. With the scan deleted (Xiaohu:
 * "delete the scan") the control asserts the OPPOSITE, which is the whole point of that commit — a directory
 * has no process behind it, so it must not be a tab and must not be served.
 *
 * It is written into a workspace that ALSO has a registered app, deliberately: the strip must contain exactly
 * one app, so a scan growing back would be visible as an extra entry rather than as a silence.
 */
async function writeScanned(dir: string): Promise<void> {
  const d = join(dir, ".loom", "apps", "legacy");
  await Deno.mkdir(d, { recursive: true });
  await Deno.writeTextFile(join(d, "index.html"), "<h1>LEGACY FROM DISK</h1>");
  // The credential the old path minted, too: a directory holding one still cannot play a channel.
  await Deno.writeTextFile(join(d, ".player"), "1".repeat(32));
}

/** The repl code that MOUNTS the app: no port, no workspace id, no credential path, no socket. */
function mountCode(dir: string): string {
  return [
    // `startWorker.mcp` refuses a command ending in `.ts`, so the command is `deno` and the server is an
    // argument — the spelling the SKILL carries.
    'const added = await startWorker.mcp("' + APP + '", "deno", [',
    '  "run", "-A", "' + APP_MCP + '",',
    '  "--dir", "' + join(dir, "appsrc") + '",',
    '  "--app", "' + APP + '",',
    "]);",
    "return added;",
  ].join("\n");
}

Deno.test("a registered app has no directory, is served from memory, refines in place, and goes with its MCP", async () => {
  await withRig(
    (c) => [
      // TURN 1, from the task: mount the app MCP. That is the WHOLE of what an agent does now — there is no
      // directory to write under `.loom/apps`, no `.player` to read and no URL to assemble.
      js(mountCode(c.dir)),
      { final: "STEP1: mounted" },
      // TURN 2, on a human message: the REFINE LOOP without a restart (ruling 3, second half).
      js("return JSON.stringify(await workers." + APP + ".publish({}));"),
      { final: "STEP2: published" },
      // TURN 2b: "show me the app" — the agent bringing it to the front, which a plain publish is not.
      js("return JSON.stringify(await workers." + APP + ".publish({ reveal: true }));"),
      { final: "STEP2b: revealed" },
      // TURN 3: nothing behind an app may outlive interest in it — and the app goes with it (ruling 2).
      js('return JSON.stringify(await stopWorker("' + APP + '"));'),
      { final: "STEP3: stopped" },
      // TURN 4: the SAME app started again — a new server's first registration.
      js(mountCode(c.dir)),
      { final: "STEP4: restarted" },
    ],
    async (r) => {
      await r.said("STEP1:");
      // The SURFACE the mount reported: `publish` is what makes the refine loop possible without a restart,
      // so an agent that cannot see it in the report has no way to know it exists.
      assertStringIncludes(r.saw(), "publish");

      // ── 1. IT IS IN THE STRIP, WITH NO DIRECTORY ANYWHERE (ruling 1) ──────────────────────────────
      await until(
        "the registered app to appear in the strip with its player connected",
        async () => (await r.tabs())[APP]?.player === true,
        async () => JSON.stringify(await r.tabs()),
      );
      const tabs = await r.tabs();
      assertEquals(tabs[APP].name, APP);
      assertEquals(tabs[APP].id, APP, "the root agent app is served under its bare name");
      assertEquals(tabs[APP].registered, true);
      assertEquals(tabs[APP].version, 1, "the first registration is version 1");
      // STARTING THE APP IS ASKING TO SEE IT: the first registration carries the reveal flag, so a loombot page
      // open on this workspace mounts the panel with no click (drawTabs acts on this count moving). MUTANT:
      // startup's publishNow without {reveal} and this is 0.
      assertEquals(tabs[APP].reveal, 1, "the start reveals, once");
      // NOT A DIRECTORY: this is the property the whole design turns on. Nothing wrote `.loom/apps/tally`.
      await assertRejects(
        () => Deno.stat(join(r.dir, ".loom", "apps", APP)),
        Deno.errors.NotFound,
      );

      // ── 2. A DIRECTORY GIVES YOU NOTHING — the scan is deleted (2026-09-24) ──────────────────────
      //
      // `.loom/apps/legacy/` exists in this workspace, with an `index.html` and a `.player` in it, which is
      // exactly what an app WAS. MUTANT: restore `AppStore.list()` in the `/apps` route and the first
      // assertion fails with a second tab; restore the asset fallback and the second fails with a 200.
      assertEquals(Object.keys(tabs), [APP], "a directory under .loom/apps is not an app");
      const scanned = await r.asset("legacy");
      assertEquals(scanned.status, 404, "and its files are not served");
      assertStringIncludes(await scanned.text(), "no such app");

      // ── the assets, served from the registration and not from any folder ─────────────────────────
      const page = await r.asset(APP);
      assertEquals(page.status, 200);
      assertStringIncludes(await page.text(), "v1");
      assertEquals(
        page.headers.get("cache-control"),
        "no-cache",
        "a refined app is revalidated on every load: the bytes change under an open page",
      );
      const jsFile = await r.asset(APP, "app.js");
      assertEquals(jsFile.status, 200);
      assertStringIncludes(await jsFile.text(), "v1");
      // The CHANNEL code is not part of the page, and this server does not hand it over.
      const rules = await r.asset(APP, "rules.ts");
      assertEquals(rules.status, 404, "rules.ts is the channel own code, never an asset");

      // ── a page ASKS AND THE APP ANSWERS, which is the whole of a page's half now ─────────────────
      const b = await r.browser(APP);
      assertEquals((await b.ask("bump")).data.count, 1);

      // ── 3. PUSH NEW ASSETS WITHOUT RESTARTING, and the VERSION moves under the open page (ruling 3) ──
      await writeSource(r.dir, "v2");
      r.session.send("the page is open: publish what I just edited");
      await r.said("STEP2:");
      // **THE PAGE IS NOT TOLD BY A FRAME ANY MORE** (card t20261024-022904-fb60): `app_replaced` was
      // broadcast to the page's socket, and a page has none. What remains is the VERSION, which is what the
      // PANEL acts on — it reloads the frame when the version moves (`web.ts`) — and the bytes, asserted
      // below. A page that never hears a word about a republish is correct.
      await until(
        "the strip to carry version 2",
        async () => (await r.tabs())[APP]?.version === 2,
        async () => JSON.stringify(await r.tabs()),
      );
      assertStringIncludes(await (await r.asset(APP)).text(), "v2");
      assertStringIncludes(await (await r.asset(APP, "app.js")).text(), "v2");
      // A MOVE (the bump above, through the rules) AND A PLAIN PUBLISH ARE NOT SOMEBODY ASKING: new bytes
      // under an open page reload it, but a panel the human hid stays hidden. MUTANT: every registration
      // revealing and this is 2.
      assertEquals((await r.tabs())[APP].reveal, 1, "a publish does not reveal");
      // THE CHANNEL SURVIVED: a publish is not a restart, so the app is still there and its STATE with it.
      assertEquals(
        (await b.ask("bump")).data.count,
        2,
        "state survived the new assets",
      );

      // ── 3b. publish({reveal: true}) IS the agent bringing it to the front ─────────────────────────────
      r.session.send("show me the app");
      await r.said("STEP2b:");
      // MUTANT: publish ignoring args.reveal and this stays 1.
      assertEquals((await r.tabs())[APP].reveal, 2, "an asked-for reveal moves the count");

      // ── 4. STOPPING THE MCP REMOVES THE APP (ruling 2) ──────────────────────────────────────────
      r.session.send("that is enough for today");
      await r.said("STEP3:");
      await until(
        "the app to leave the strip when its MCP stopped",
        async () => !(await r.tabs())[APP],
        async () => JSON.stringify(await r.tabs()),
      );
      // NOTHING IS LEFT IN THE STRIP AT ALL — not even the directory in `.loom/apps`, which is what the
      // scan would have kept here as a tab with no process behind it.
      assertEquals(await r.tabs(), {});
      // AND ITS ASSETS GO WITH IT: a page that reloads now gets nothing, rather than a live-looking app.
      assertEquals((await r.asset(APP)).status, 404);

      // ── 5. A RESTART OF THE SAME APP asks to be seen again, and loombot counts afresh ───────────────
      // The old registration went with the old server, so the new first registration is reveal 1 and
      // version 1 — NOT 3. What a page that watched the first life does with that is the page's rule.
      r.session.send("bring the tally back");
      await r.said("STEP4:");
      await until(
        "the restarted app in the strip",
        async () => (await r.tabs())[APP]?.player === true,
        async () => JSON.stringify(await r.tabs()),
      );
      const back = (await r.tabs())[APP];
      assertEquals(
        [back.version, back.reveal],
        [1, 1],
        "a restart is a new app life that asks once",
      );
    },
    async (dir) => {
      await writeSource(dir, "v1");
      await writeScanned(dir);
    },
  );
});

/**
 * The routes and the store, with NO session and no agent: what a browser can reach, when the registrations
 * were made by hand. Two agents cannot be stood up cheaply (see the comment in the test), and everything
 * the ownership rule is ABOUT is here — the id, the list, the bytes and the credential.
 */
async function withRoutes(
  // `void` as well as a promise: the refusal test below is all synchronous, and a callback made `async`
  // only to satisfy a signature is a lint error rather than a shape.
  fn: (c: { id: string; host: string; apps: RegisteredApps }) => Promise<void> | void,
): Promise<void> {
  const root = await scratchDir("loom-app-register-routes-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(root, "workspace");
  await Deno.mkdir(dir, { recursive: true });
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
  const reg = registry.create(dir);
  if (!reg.ok) throw new Error(reg.reason);
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  try {
    await fn({ id: reg.sess.id, host: "127.0.0.1:" + port, apps: registry.registered });
  } finally {
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** Two agents of one run, as the bridge describes them to the app layer. */
const ROOT_AGENT: AppCaller = { worker: "w-1", agent: "root", root: true, server: APP };
const CHILD_AGENT: AppCaller = { worker: "w-2", agent: "helper", root: false, server: APP };

Deno.test("two agents may register one NAME, and neither sees, serves nor drops the other (ruling 4)", async () => {
  await withRoutes(async (c) => {
    // WHY NOT TWO REAL AGENTS: per-agent MCP OWNERSHIP is already pinned end to end by
    // `tests/mcp_owner_test.ts` (real children, real tokens, real servers), and what is new here is the
    // thing that file cannot reach — the URL segment an app is served under, and whose bytes come back.
    // So the callers are spelled the way the bridge spells them (`ToolBridge.#appCaller`).
    const mine = c.apps.register(c.id, { name: APP, files: { "index.html": "ROOT" } }, ROOT_AGENT);
    const theirs = c.apps.register(
      c.id,
      { name: APP, files: { "index.html": "CHILD" } },
      CHILD_AGENT,
    );
    assertEquals(mine.id, APP, "the root app keeps the bare name a human would guess");
    assertEquals(
      theirs.id,
      APP + "@helper",
      "a sub-agent app carries the agent, so both can be served",
    );
    assertEquals(servedId(CHILD_AGENT, APP), APP + "@helper");

    // BOTH IN THE STRIP, and the NAME is the same on both: the id is what the URL uses.
    const res = await authedFetch("http://" + c.host + "/a/" + c.id + "/apps", SCOPE);
    const listed = (await res.json() as { apps: Tab[] }).apps;
    assertEquals(listed.map((a) => a.id).sort(), [APP, APP + "@helper"]);
    assertEquals(listed.map((a) => a.name), [APP, APP]);
    assertEquals(listed.find((a) => a.id === APP + "@helper")?.agent, "helper");

    // NEITHER SERVES THE OTHER BYTES. This is the assertion a single shared key would fail.
    const one = await authedFetch(
      "http://" + c.host + "/a/" + c.id + "/app/" + APP + "/index.html",
      SCOPE,
    );
    const two = await authedFetch(
      "http://" + c.host + "/a/" + c.id + "/app/" + encodeURIComponent(APP + "@helper") +
        "/index.html",
      SCOPE,
    );
    // CONTAINS, not equals: the served page is the app's own bytes plus loombot's one line, and the token
    // each registration minted is injected into the page IT serves — which is why neither can carry the
    // other's. That difference is asserted where it belongs, in `tests/app_page_token_test.ts`.
    assertStringIncludes(await one.text(), "ROOT");
    assertStringIncludes(await two.text(), "CHILD");

    // NOR THE OTHER CREDENTIAL: each registration mints its own, and a token is good for one app.
    assert(c.apps.samePlayer(c.id, APP, mine.player));
    assert(!c.apps.samePlayer(c.id, APP, theirs.player));
    assert(c.apps.samePlayer(c.id, APP + "@helper", theirs.player));

    // AND NEITHER DROPS THE OTHER. The child unregisters its own by the same NAME, and the root app
    // stays; the reverse ending — the MCP stopping — is scoped the same way.
    assertEquals(c.apps.unregister(c.id, APP, CHILD_AGENT), true);
    assertEquals(c.apps.list(c.id).map((a) => a.id), [APP]);
    assertEquals(
      c.apps.unregister(c.id, APP, CHILD_AGENT),
      false,
      "twice is harmless, not an error",
    );
    assertEquals(c.apps.serverGone(c.id, CHILD_AGENT), 0, "the child server holds nothing now");
    assertEquals(c.apps.list(c.id).map((a) => a.id), [APP], "and the root app is still there");
    assertEquals(c.apps.serverGone(c.id, ROOT_AGENT), 1);
    assertEquals(c.apps.list(c.id), []);
  });
});

/**
 * AN APP TITLE (Xiaohu, 2026-09-25): a display label, separate from the NAME, which stays the id and the
 * URL. Renaming is re-registering under the same name with a new title, and when the bytes are unchanged
 * that is NOT new assets: the version stays, so an open panel is relabelled and not reloaded
 * (drawTabs reloads on a version move), and no open page is sent app_replaced.
 *
 * **AND SINCE 2026-10-25 THE RULE IS THE BYTES AND NOTHING ELSE** (card t20261025-051703-9964): the same
 * files under the SAME title keep the version too, because a re-registration of identical bytes changed
 * nothing a page can see — while an MCP restart that touched no file re-registers exactly like that, and
 * used to reload every open app for it.
 *
 * MUTANTS, each confirmed to fail here: the version bumped on a rename (the "keeps the version"
 * assertion); the version bumped on a byte-identical re-registration (the "mutant:" assertion below);
 * onReplaced fired on a rename or on identical bytes (the "no page told" assertions); the trim/collapse
 * dropped (the "Budget planner" assertion); the length cap dropped (the refusal); the typeof check dropped
 * (the non-string refusal); title left out of the /apps entry (the strip assertion).
 */
/**
 * RENAMING THROUGH THE SHIPPED SERVER, end to end: the agent calls publish({title}) on the app MCP, which
 * goes channel -> bridge -> the app layer -> the strip. The unit test above pins the rules; this pins that
 * every hop carries the field. MUTANTS, each confirmed to fail here: the bridge dropping body.title (the
 * strip assertion); the channel not sending it (the same); the channel forgetting it on the next
 * register (the "sticky" assertion); app_mcp not passing args.title (the strip assertion).
 */
Deno.test("renaming a running app is publish({title}): same URL, same version, the strip relabelled", async () => {
  await withRig(
    (c) => [
      js(mountCode(c.dir)),
      { final: "STEP1: mounted" },
      js(
        "return JSON.stringify(await workers." + APP +
          '.publish({ title: "  Budget  planner " }));',
      ),
      { final: "STEP2: renamed" },
      js("return JSON.stringify(await workers." + APP + ".publish({}));"),
      { final: "STEP3: republished" },
      js("return JSON.stringify(await workers." + APP + ".publish({ title: 7 }));"),
      { final: "STEP4: refused" },
    ],
    async (r) => {
      await r.said("STEP1:");
      await until(
        "the app in the strip with its player",
        async () => (await r.tabs())[APP]?.player === true,
        async () => JSON.stringify(await r.tabs()),
      );
      assertEquals((await r.tabs())[APP].title, undefined, "no title until one is given");
      // (no page is opened: this test is about the STRIP, and a page would tell it nothing)
      r.session.send("rename it");
      await r.said("STEP2:");
      const renamed = (await r.tabs())[APP];
      assertEquals(
        [renamed.id, renamed.name, renamed.title, renamed.version],
        [APP, APP, "Budget planner", 1],
        "relabelled, the id and the version untouched",
      );
      assertStringIncludes(
        r.saw(),
        "Budget planner",
        "the publish result tells the agent what loombot stored",
      );
      // THE STICKY HALF: a plain publish keeps the title — and, since 2026-10-25, it keeps the VERSION
      // too (card t20261025-051703-9964). Neither registration changed a byte, and a version move reloads
      // every open page (`drawTabs`), so the reload it used to cause was a page thrown away and fetched
      // again for nothing. STEP2 above is this file's other side of the rule: it writes "v2" and the strip
      // carries version 2 BECAUSE the bytes moved.
      r.session.send("publish again");
      await r.said("STEP3:");
      // **AND WHAT THE PAGE IS TOLD IS NOTHING, BECAUSE IT HAS NO SOCKET TO BE TOLD ON** (card
      // t20261024-022904-fb60): `app_replaced` went to a page's socket and is deleted with it. What a
      // person sees is the strip, and what an open page gets is nothing at all — which is right here,
      // because nothing it draws has changed.
      const again = (await r.tabs())[APP];
      assertEquals([again.title, again.version], ["Budget planner", 1]);
      // A BAD TITLE is loombot's refusal, carried back as a failed publish, and nothing changed.
      r.session.send("try a bad one");
      await r.said("STEP4:");
      assertStringIncludes(r.saw(), "title must be a string");
      assertEquals((await r.tabs())[APP].version, 1);
    },
    (dir) => writeSource(dir, "v1"),
  );
});

Deno.test("an app title is a label: shown in the strip, checked, and a same-bytes rename keeps the version", async () => {
  await withRoutes(async (c) => {
    const files = { "index.html": "x" };
    const replaced: number[] = [];
    const was = c.apps.onReplaced;
    c.apps.onReplaced = (ws, reg) => {
      replaced.push(reg.version);
      was?.(ws, reg);
    };
    const strip = async () => {
      const res = await authedFetch("http://" + c.host + "/a/" + c.id + "/apps", SCOPE);
      return ((await res.json()) as { apps: Tab[] }).apps;
    };
    // NO TITLE: nothing in the entry, and the page falls back to the name.
    const one = c.apps.register(c.id, { name: APP, files }, ROOT_AGENT);
    assertEquals(one.title, undefined);
    assertEquals((await strip())[0].title, undefined);

    // A TITLE, tidied: whitespace runs collapse and the ends go, so a tab label is one line.
    const two = c.apps.register(
      c.id,
      { name: APP, files, title: "  Budget \n planner " },
      ROOT_AGENT,
    );
    assertEquals(two.title, "Budget planner");
    assertEquals(
      two.version,
      1,
      "the same bytes under a new title keep the version: a rename is not new assets",
    );
    assertEquals(replaced, [], "and no open page is told it is stale");
    assertEquals(two.id, APP, "the id is still the name");
    assertStringIncludes(two.url, "/app/" + APP + "/", "and so is the URL");
    const [tab] = await strip();
    assertEquals([tab.name, tab.id, tab.title, tab.version], [APP, APP, "Budget planner", 1]);
    // AND THE STRIP CARRIES THE BYTES' IDENTITY (card t20261025-201529-5968), beside the version: quoted
    // like the per-file ETags, and the thing a page reloads a frame on -- the version's direction lies
    // across a restart, this does not.
    const lifeOne = tab.etag!;
    assert(
      typeof lifeOne === "string" && lifeOne.startsWith('"') && lifeOne.endsWith('"'),
      "the strip carries the app's ETag, quoted: " + lifeOne,
    );

    // NEW BYTES BUMP, TITLE OR NOT — AND NOTHING ELSE DOES. The same bytes under the SAME title are the
    // refine loop re-registering, which used to bump and is the gratuitous reload: a version move reloads
    // every open page, and an MCP restart that touched no file re-registers exactly like that.
    assertEquals(
      c.apps.register(
        c.id,
        { name: APP, files: { "index.html": "y" }, title: "Budget planner" },
        ROOT_AGENT,
      ).version,
      2,
    );
    const [newBytes] = await strip();
    assert(newBytes.etag !== lifeOne, "new bytes move the tag (card t20261025-201529-5968)");
    assertEquals(
      c.apps.register(
        c.id,
        { name: APP, files: { "index.html": "y" }, title: "Budget planner" },
        ROOT_AGENT,
      ).version,
      2,
      "mutant: the version bumped on a byte-identical re-registration",
    );
    const [again] = await strip();
    assertEquals(
      again.etag,
      newBytes.etag,
      "the same bytes re-registered keep the tag: only the bytes decide",
    );
    assertEquals(replaced, [2], "and no page is told the bytes are new, because they are not");
    // AND THE BYTES COMING BACK BRING THE TAG BACK, whatever the count has become: a refine loop reverting
    // a file, or the same app republished from an older tree. MUTANT: a tag derived from the version --
    // this equality fails, the count now standing at 3 where life one stood at 1 (card
    // t20261025-201529-5968). It is the same equality the restart below asserts, met inside one life.
    const reverted = c.apps.register(c.id, { name: APP, files }, ROOT_AGENT);
    assertEquals(reverted.version, 3);
    const [revertedTab] = await strip();
    assertEquals(
      revertedTab.etag,
      lifeOne,
      "the bytes are life one's, so the tag is, at any count",
    );
    // Dropping the title is a rename back to the name, and also keeps the version.
    const back = c.apps.register(
      c.id,
      { name: APP, files: { "index.html": "y" }, title: "   " },
      ROOT_AGENT,
    );
    // (the revert above put the bytes back to life one's, so this return to "y" is a real change again)
    assertEquals([back.title, back.version], [undefined, 4]);

    // THE RESTART (ruling 2) — the property the version CANNOT have, and the reason the strip carries the
    // tag: loombot keeps no memory, so the next life re-registers with `had === undefined` and the count
    // starts over at 1. One process cannot restart itself, so this is modelled the only way that leaves
    // no memory either: the server's stop takes the registration, and the app registers again. THE BYTES
    // ARE LIFE ONE'S, so the tag must be too — this equality is what a page's frame check stands on when
    // a fast restart lands under an open frame.
    assertEquals(c.apps.serverGone(c.id, ROOT_AGENT), 1, "the server's stop takes the app");
    const reborn = c.apps.register(c.id, { name: APP, files }, ROOT_AGENT);
    assertEquals(
      reborn.version,
      1,
      "a new life counts from one, under a page that was standing on two",
    );
    const [rebornTab] = await strip();
    assertEquals(rebornTab.etag, lifeOne, "and the tag is the bytes', which did not change");

    // REFUSED, with the reason, and nothing changed: not a string, and past the cap.
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files, title: 7 as unknown as string }, ROOT_AGENT),
      Error,
      "title must be a string, got number",
    );
    assertThrows(
      () =>
        c.apps.register(
          c.id,
          { name: APP, files, title: "x".repeat(MAX_APP_TITLE + 1) },
          ROOT_AGENT,
        ),
      Error,
      "the limit is " + MAX_APP_TITLE,
    );
    assertEquals(
      c.apps.register(c.id, {
        name: APP,
        files: { "index.html": "y" },
        title: "x".repeat(MAX_APP_TITLE),
      }, ROOT_AGENT).title?.length,
      MAX_APP_TITLE,
      "exactly the cap is allowed",
    );
    assertEquals(c.apps.list(c.id).length, 1);
  });
});

/**
 * THE STRIP IS IN REGISTRATION ORDER (Xiaohu, 2026-09-25: "keep the order stable (registration order)"),
 * and a re-registration or a rename keeps its place. MUTANT: the sort by id restored in list() (or in the
 * /apps route). Fails at the first assertion.
 */
Deno.test("the strip lists apps in the order they registered, and a re-registration keeps its place", async () => {
  await withRoutes(async (c) => {
    const files = { "index.html": "x" };
    const as = (server: string) => ({ ...ROOT_AGENT, server });
    for (const n of ["zeta", "alpha", "mid"]) c.apps.register(c.id, { name: n, files }, as(n));
    const order = async () => {
      const res = await authedFetch("http://" + c.host + "/a/" + c.id + "/apps", SCOPE);
      return ((await res.json()) as { apps: Tab[] }).apps.map((a) => a.id);
    };
    assertEquals(await order(), ["zeta", "alpha", "mid"], "first registered, first in the strip");
    c.apps.register(c.id, { name: "zeta", files: { "index.html": "new" } }, as("zeta"));
    c.apps.register(c.id, { name: "alpha", files, title: "Aardvark" }, as("alpha"));
    assertEquals(await order(), ["zeta", "alpha", "mid"], "new bytes and a new title move nothing");
    // GONE AND BACK is a new registration, and goes to the end.
    c.apps.serverGone(c.id, as("zeta"));
    c.apps.register(c.id, { name: "zeta", files }, as("zeta"));
    assertEquals(await order(), ["alpha", "mid", "zeta"]);
  });
});

Deno.test("what the app layer refuses, and why each refusal says what it says", async () => {
  await withRoutes((c) => {
    const files = { "index.html": "x" };
    // A REGISTRATION FROM A REPL rather than from a server: nothing would ever take the app away.
    const fromRepl = { ...ROOT_AGENT, server: undefined };
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files }, fromRepl),
      Error,
      "a loom app IS an MCP server",
    );
    // THE CAP, naming both limits and the actual total. 65 files, which is one past it.
    const many: Record<string, string> = { "index.html": "x" };
    for (let i = 0; i < MAX_APP_FILES; i++) many["f" + i + ".js"] = "x";
    const tooMany = assertThrows(
      () => c.apps.register(c.id, { name: APP, files: many }, ROOT_AGENT),
      Error,
      String(MAX_APP_FILES + 1) + " files",
    ) as Error;
    assertStringIncludes(tooMany.message, String(MAX_APP_BYTES));
    assertStringIncludes(tooMany.message, "NOTHING was registered");
    // ...and by BYTES, which is the limit a small manifest of large files hits.
    assertThrows(
      () =>
        c.apps.register(
          c.id,
          { name: APP, files: { "index.html": "x".repeat(MAX_APP_BYTES + 1) } },
          ROOT_AGENT,
        ),
      Error,
      "bytes. The limit is",
    );
    // NO PAGE. `index.html` is what the route serves, so without it the tab opens onto a 404.
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files: { "app.js": "x" } }, ROOT_AGENT),
      Error,
      "no index.html",
    );
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files: {} }, ROOT_AGENT),
      Error,
      "no files",
    );
    // A FILE NAME THE ROUTE COULD NEVER SERVE, screened where the app hands it over rather than on a click.
    // `.player` is the spelling on purpose: it was the credential file in the app directory until
    // 2026-09-24, and this rule is where its dotfile refusal outlived it (see `badFileName`).
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files: { ...files, ".player": "x" } }, ROOT_AGENT),
      Error,
      "a file name cannot start with a dot",
    );
    assertThrows(
      () => c.apps.register(c.id, { name: "../escape", files }, ROOT_AGENT),
      Error,
      "an app name cannot contain a path separator",
    );
    // NOTHING WAS REGISTERED BY ANY OF THAT — the all-or-nothing claim, checked rather than asserted.
    assertEquals(c.apps.list(c.id), []);

    // ONE NAME, TWO SERVERS OF THE SAME AGENT: a mistake worth naming rather than a silent takeover.
    c.apps.register(c.id, { name: APP, files }, ROOT_AGENT);
    assertThrows(
      () => c.apps.register(c.id, { name: APP, files }, { ...ROOT_AGENT, server: "other" }),
      Error,
      'already registered by MCP server "' + APP + '"',
    );
    // BUT THE SAME SERVER REGISTERING AGAIN IS THE REFINE LOOP, and it REPLACES.
    const one = c.apps.list(c.id)[0].player;
    const two = c.apps.register(c.id, { name: APP, files: { "index.html": "NEW" } }, ROOT_AGENT);
    assertEquals(two.version, 2);
    assertEquals(c.apps.list(c.id).length, 1);
    assertEquals(new TextDecoder().decode(c.apps.file(c.id, APP, "index.html")!.bytes), "NEW");
    // THE CREDENTIAL SURVIVED the replacement: rotating it would break the player already connected.
    assertEquals(
      two.player,
      one,
      "a replacement must not rotate the secret the player is connected with",
    );
    assert(c.apps.samePlayer(c.id, APP, two.player));
  });
});

/**
 * A RUN WITH NO APP LAYER, which is every `loom` in a terminal.
 *
 * This is the whole answer to the question the design started from — "should we add --loombot-addr to loom
 * session?" — and the answer is that there is nothing to address: a terminal session has no browser, so it
 * cannot publish a UI and says so. The Session here is built DIRECTLY rather than through a Registry, which
 * is exactly what makes it layerless.
 */
Deno.test("with no app layer, registering is refused and the refusal says why", async () => {
  const dir = await scratchDir("loom-app-register-bare-");
  // The agent cannot post this itself any more: the bridge credential is in no repl's environment
  // (tracking:repl-protocol-shares-stdio), which the scripted step checks. The request goes with the
  // root's WORKER token instead — the credential the repl's own `call` presents.
  const post = 'return "TOKEN-IN-ENV:" + String(Deno.env.get("LOOM_BRIDGE_TOKEN"));';
  await Deno.writeTextFile(
    join(dir, "script.json"),
    JSON.stringify([js(post), { final: "DONE" }]),
  );
  const session = await Session.open({
    maxContext: DEFAULT_MAX_CONTEXT,
    workdir: dir,
    task: "try to publish a UI",
    provider: "scripted:" + join(dir, "script.json"),
    mode: "interactive",
    rolloutTtlSec: 120,
  });
  const root = session.start();
  try {
    await until(
      "the agent to finish its turn",
      () =>
        root.transcript.some((m) =>
          (m as { role?: string }).role === "assistant" &&
          JSON.stringify((m as { content?: unknown }).content ?? "").includes("DONE")
        ),
      () => root.transcript.slice(-3).map((m) => JSON.stringify(m).slice(0, 500)).join("\n"),
    );
    assertStringIncludes(
      root.transcript.map((m) => JSON.stringify(m)).join("\n"),
      "TOKEN-IN-ENV:undefined",
    );
    const res = await fetch(session.rollout.bridge.url + "/app/register", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Loom-Token": root.token },
      body: JSON.stringify({ name: "tally", files: { "index.html": "x" } }),
    });
    const saw = JSON.stringify({ status: res.status, body: await res.json() });
    // 409, because the request was understood and declined for what this run IS — not 404 (the route
    // exists) and not 500 (nothing went wrong).
    assertStringIncludes(saw, "409");
    // THE SENTENCE ITSELF. Asserted against the exported constant rather than retyped: a refusal a test
    // spells by hand can go stale while the test passes.
    for (const phrase of ["no app layer in this run", "was not opened by one"]) {
      assertStringIncludes(saw, phrase);
      assertStringIncludes(NO_APP_LAYER, phrase);
    }

    // ── AND WHAT AN MCP SERVER CREDENTIAL MAY DO, which is the other half of the injection ──────────
    // A server token resolves to its owner and reaches the app routes ONLY. Minted here the way
    // `Session.#mountServer` mints one, because the alternative is a server that can do whatever its
    // agent can — a widening nobody asked for.
    const bridge = session.rollout.bridge;
    bridge.registerMcp("mcp-token-for-this-test", root, "some-server");
    const call = (path: string) =>
      fetch(bridge.url + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Loom-Token": "mcp-token-for-this-test",
        },
        body: JSON.stringify({ name: "tally", files: { "index.html": "x" } }),
      });
    const spawn = await call("/worker/spawn");
    assertEquals(spawn.status, 403);
    assertStringIncludes(
      (await spawn.json()).error,
      'this is the credential of MCP server "some-server"',
    );
    const register = await call("/app/register");
    assertEquals(
      register.status,
      409,
      "the app route is reachable; it is the LAYER that is missing",
    );
    assertStringIncludes((await register.json()).error, "no app layer in this run");
  } finally {
    await session.close();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
