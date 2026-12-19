/**
 * THE GHOST REGISTRATION (card t20261026-194612-b639) — the two halves, MEASURED.
 *
 * Captured live on 2026-10-26 at 19:39: the viewer MCP was SIGTERM'd mid-life, its unregister POST lost
 * the race with its own exit, and loombot kept the registration. Every re-registration after that was
 * refused — "cannot register app viewer: it is already registered by MCP server ..." — including from a
 * FRESH process, because the APP's name is what was held and not the server's. The only cure was a loombot
 * restart, which is the one thing an app must never need (ruling 2: an app lives exactly as long as its
 * MCP).
 *
 * THE TWO HALVES, and each one is a way the name stops being held by a corpse:
 *
 *   1. THE SHUTDOWN ORDER — an intentional stop (SIGTERM, stdin closed, a rule's close) AWAITS its
 *      unregister POST, with a 2s bound, BEFORE the process exits. The graceful ending leaves nothing
 *      behind, so there is no ghost to reap in the ordinary case.
 *   2. THE REAP — loombot drops a registration whose server's app socket has closed, once the bound has
 *      passed and nothing has re-registered or dialled back. And a fresh server of the same owner takes a
 *      DEAD registration over at once rather than waiting for the bound, because a restart is a person
 *      waiting for a tab.
 *
 * WHAT MUST STILL HOLD, and the tests below are the ones that would notice: two agents may register one
 * name (ruling 4), a running app replaces its own bytes (ruling 3), and A LIVE SERVER'S REGISTRATION IS
 * NEVER REAPED.
 */
import { assertEquals, assertNotEquals, assertThrows } from "@std/assert";
import { fromFileUrl, join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { APP_REAP_MS } from "../loombot/routes.ts";
import { FakeTime } from "@std/testing/time";
import { RATE } from "./fixtures/fake_clock.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AppCaller, AppRegistered } from "../loom/worker/types.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { AUTH, authedFetch, opened } from "./authed.ts";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const SCOPE = "/app-ghost-test";
const APP = "tally";
const LIB = fromFileUrl(new URL("../loom/library/building-a-loom-app/", import.meta.url));
const APP_MCP = join(LIB, "app_mcp.ts");

// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

interface Rig {
  id: string;
  host: string;
  dir: string;
  session: {
    send: (text: string) => void;
  };
  /** `GET /session/<id>/apps`, by served id. */
  tabs(): Promise<Record<string, Record<string, unknown>>>;
  said(text: string): Promise<void>;
  saw(): string;
  /** Every mount the harness REFUSED, as the sentence it was refused with. */
  refusals(): string[];
  tail(): string;
}

/** loombot, a workspace and a SESSION whose turns are scripted — everything real but the model. */
async function withRig(
  steps: (c: { dir: string; id: string; host: string }) => Step[],
  fn: (r: Rig) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("loom-app-ghost-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(root, "workspace");
  await Deno.mkdir(dir, { recursive: true });
  const scriptFile = join(root, "script.json");
  const registry = new Registry({
    home,
    // INTERACTIVE, so the root parks between steps instead of ending the run while its app MCP is up.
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
  const session = await registry.open(id);
  const worker = session.rollout.root as AgentWorker;
  const r: Rig = {
    id,
    host,
    dir,
    session,
    saw: () => worker.transcript.map((m) => JSON.stringify(m)).join("\n"),
    // THE REFUSAL IS READ OFF THE TOOL RESULT, not off the transcript's text: the repl code that mounts
    // also carries the words "MOUNT FAILED" in its own catch, and a substring search over the whole
    // transcript would find its own net.
    refusals: () =>
      worker.transcript
        .filter((m) => (m as { role?: string }).role === "tool")
        .flatMap((m) => ((m as { content?: { text?: string }[] }).content ?? []))
        .map((b) => b.text ?? "")
        .filter((t) => t.startsWith("MOUNT FAILED:")),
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
      const res = await authedFetch("http://" + host + "/session/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: { id: string }[] };
      return Object.fromEntries(body.apps.map((a) => [a.id, a as Record<string, unknown>]));
    },
  };
  try {
    await fn(r);
  } finally {
    await registry.close(id).catch(() => {});
    await server.shutdown();
  }
}

/** The app's page files: what a registration carries, and nothing the owning directory owns. */
async function writeSource(dir: string): Promise<void> {
  const src = join(dir, "appsrc");
  await Deno.mkdir(src, { recursive: true });
  await Deno.writeTextFile(
    join(src, "index.html"),
    "<!doctype html><title>tally</title><h1>hi</h1>",
  );
}

/**
 * The repl code that MOUNTS the app as the MCP server `server` — the same app, a DIFFERENT process.
 *
 * `server` is the MCP SERVER's name and the app's name is `tally`, which is the whole of the deployed
 * ghost: the registration is keyed by the app's name, so a fresh server called anything at all is still
 * asking for a name somebody already holds.
 */
function mountCode(dir: string, server: string): string {
  return [
    "try {",
    '  const added = await startWorker.mcp("' + server + '", "deno", [',
    '    "run", "-A", "' + APP_MCP + '",',
    '    "--dir", "' + join(dir, "appsrc") + '",',
    '    "--app", "' + APP + '",',
    "  ]);",
    '  return "MOUNTED: " + Object.keys(added).join(",");',
    "} catch (e) {",
    '  return "MOUNT FAILED: " + (e instanceof Error ? e.message : String(e));',
    "}",
  ].join("\n");
}

/** The pid of the app MCP process serving this workspace, found the way an operator would: `ps`. */
async function appPid(dir: string): Promise<number> {
  const marker = join(dir, "appsrc");
  const out = await new Deno.Command("ps", {
    args: ["-ax", "-o", "pid=,command="],
    stdout: "piped",
  }).output();
  const lines = new TextDecoder().decode(out.stdout).split("\n");
  const hit = lines.find((l) => l.includes(marker) && l.includes("app_mcp.ts"));
  if (!hit) throw new Error("no app MCP process for " + marker + "; ps said:\n" + out.stdout);
  return Number(hit.trim().split(/\s+/)[0]);
}

async function alive(pid: number): Promise<boolean> {
  const out = await new Deno.Command("ps", { args: ["-p", String(pid)], stdout: "null" }).output();
  return out.code === 0;
}

Deno.test("a SIGTERM'd app's name is free at once: a fresh server registers, no loombot restart", async () => {
  await withRig(
    (c) => [
      js(mountCode(c.dir, APP)),
      { final: "STEP1: mounted" },
      // THE FRESH SERVER, mounted the moment the old one is dead. Its name is NOT the old server's,
      // which is the deployed case: nothing about the app changed but the process.
      js(mountCode(c.dir, APP + "-b")),
      { final: "STEP2: fresh" },
    ],
    async (r) => {
      await writeSource(r.dir);
      await r.said("STEP1:");
      assertEquals(r.refusals(), [], "the FIRST mount was refused");
      await until(
        "the app to be in the strip with its server connected",
        async () => (await r.tabs())[APP]?.player === true,
        async () => JSON.stringify(await r.tabs()),
      );
      // **SIGTERM MID-LIFE**: no `stopWorker`, no goodbye the harness arranged — the ending that has no
      // chance to finish what it started. This is what was captured at 19:40:49.
      const pid = await appPid(r.dir);
      Deno.kill(pid, "SIGTERM");
      await until(
        "the app server to be gone",
        () => alive(pid).then((up) => !up),
        () => "pid " + pid,
      );
      r.session.send("start it again");
      await r.said("STEP2:");
      assertEquals(r.refusals(), [], "the fresh server's registration was refused");
      await until(
        "the fresh server's registration to be the one serving the app",
        async () => (await r.tabs())[APP]?.player === true,
        async () => JSON.stringify(await r.tabs()),
      );
    },
  );
});

// ── THE REAP, WITHOUT A MODEL OR AN MCP ──────────────────────────────────────────────────────────────
//
// The two tests below are loombot's half of the card, and they need none of the harness: a registration is
// the app layer's (`POST /app/register` reaches it through the bridge), and the app's own socket is a real
// WebSocket at the route loombot serves. So the fixture is loombot, a workspace and a socket — which is also
// what makes the BOUND testable: each test runs on a FAKE CLOCK (`fixtures/fake_clock.ts` `RATE`), so the
// shipped `APP_REAP_MS` (ten seconds) passes in about a tenth of one while the sockets stay real. Every
// wall-clock ceiling inside (`opened`, `until`) is written as `n * RATE` so it keeps its real room.

interface Tab {
  id: string;
  name: string;
  player?: boolean;
  version?: number;
  etag?: string;
}

interface AppServer {
  id: string;
  host: string;
  /** `GET /session/<id>/apps`, by served id. */
  tabs(): Promise<Record<string, Tab>>;
  /** A registration, straight through the app layer — what an MCP's `POST /app/register` reaches. */
  register(
    name: string,
    server: string,
    files: Record<string, string>,
    who?: Partial<AppCaller>,
  ): AppRegistered;
  /** The reap's own question, asked directly: is this registration a dead server's? */
  corpse(name: string): boolean;
  /** One server's own claim that its app is gone — what `POST /app/unregister` reaches. */
  unregister(name: string, server: string): boolean;
}

async function withAppServer(fn: (c: AppServer) => Promise<void>): Promise<void> {
  const root = await scratchDir("loom-app-ghost-reap-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const registry = new Registry({
    home,
    workdir: join(root, "repo"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
    }),
  });
  const dir = join(root, "repo");
  await Deno.mkdir(dir, { recursive: true });
  const made = registry.create(dir);
  if (!made.ok) throw new Error(made.reason);
  const id = made.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const host = "127.0.0.1:" + (server.addr as Deno.NetAddr).port;
  const c: AppServer = {
    id,
    host,
    tabs: async () => {
      const res = await authedFetch("http://" + host + "/session/" + id + "/apps", SCOPE);
      const body = await res.json() as { apps: Tab[] };
      return Object.fromEntries(body.apps.map((a) => [a.id, a]));
    },
    register: (name, serverName, files, who) =>
      registry.registered.register(
        id,
        { name, files },
        { worker: "w-1", agent: "root", root: true, server: serverName, ...who },
      ),
    corpse: (name) => registry.registered.corpse(id, name),
    unregister: (name, server) =>
      registry.registered.unregister(id, name, {
        worker: "w-1",
        agent: "root",
        root: true,
        server,
      }),
  };
  try {
    // THE CLOCK STARTS HERE, after the server is up: the reap's timer is armed when a socket closes, inside
    // `fn`, so it is the fake clock's; and it is restored before the shutdown, which is real.
    using _time = new FakeTime(undefined, { advanceRate: RATE });
    await fn(c);
  } finally {
    await server.shutdown();
  }
}

/** `until` with its ceiling kept in wall-clock terms on the fake clock. */
function waitFor(
  what: string,
  pred: () => boolean | Promise<boolean>,
  detail?: () => string | Promise<string>,
): Promise<void> {
  return until(what, pred, detail ?? null, { timeoutMs: 60_000 * RATE });
}

/** The app's own server, on its own socket: `?player`, no cookie — the credential stands on its own. */
async function playerOn(c: AppServer, token: string, name = APP): Promise<WebSocket> {
  const ws = new WebSocket(
    "ws://" + c.host + "/session/" + c.id + "/app/" + name + "/ws?player=" + token,
  );
  await opened(ws, 5_000 * RATE);
  return ws;
}

/** A sleep that IS the assertion: nothing should happen in this window (see `tests/poll.ts`). */
function pause(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * **THE REAP** — a registration whose server's socket has closed is a DEAD server's registration, and the
 * name comes back inside the bound. And the other half, which is the claim the whole card turns on: a LIVE
 * server's registration is NEVER dropped, however long the bound is left to run.
 *
 * The corpse is made the way the deployed one was: the server's socket goes and nothing re-registers. What
 * the harness does about it is the point — here it does NOTHING, which is the state loombot was found in: the
 * registration is loombot's own memory and the process that would have corrected it is gone.
 */
Deno.test("the reap: a dead server's registration goes inside the bound, a live one is never touched", async () => {
  const BOUND = APP_REAP_MS;
  await withAppServer(async (c) => {
    const live = c.register(APP, "srv-a", { "index.html": "<h1>v1</h1>" });
    const ws = await playerOn(c, live.player);
    // **A LIVE SERVER IS NEVER REAPED**, so the bound is run FOUR TIMES OVER with nothing to reap. MUTANT:
    // a reap that fires on "no close event yet" or that ignores `live` drops this registration here.
    await pause(BOUND * 4);
    assertEquals((await c.tabs())[APP]?.player, true, "a live server's app is still there");
    assertEquals(c.corpse(APP), false, "a server that is connected is not a corpse");
    // AND A LIVE HOLDER STILL REFUSES A DIFFERENT SERVER: the takeover is for corpses only.
    assertThrows(
      () => c.register(APP, "srv-b", { "index.html": "<h1>v2</h1>" }),
      Error,
      "already registered by MCP server",
    );
    // THE SERVER GOES — the socket closes and nobody re-registers, which is the ghost.
    ws.close();
    await waitFor(
      "loombot to see the registration as a corpse",
      () => c.corpse(APP),
      async () => "still live: " + JSON.stringify(await c.tabs()),
    );
    await waitFor(
      "the reap to drop it",
      async () => (await c.tabs())[APP] === undefined,
      async () => "still there: " + JSON.stringify(await c.tabs()),
    );
    // AND THE NAME IS FREE: the same app, a fresh server, no error and no loombot restart.
    const fresh = c.register(APP, "srv-b", { "index.html": "<h1>v2</h1>" });
    assertEquals(fresh.name, APP);
    assertEquals((await c.tabs())[APP]?.version, 1, "a corpse left nothing to carry forward");
  });
});

/**
 * **RULING 4 SURVIVES THE REAP**: two agents may register one NAME, and one agent's socket going away says
 * nothing about the other's registration. The registrations are keyed by the PAIR (owner, name) — the served
 * id carries the agent — and the reap is keyed by nothing else, so it cannot reach across.
 *
 * MUTANT: keying the reap by the app's NAME (what the socket URL segment *looks* like for the root agent)
 * and the child's registration goes with the parent's corpse.
 */
Deno.test("the reap: one agent's corpse is not another agent's registration (ruling 4)", async () => {
  await withAppServer(async (c) => {
    const root = c.register(APP, "srv-a", { "index.html": "<h1>root</h1>" });
    const kid = c.register(APP, "srv-k", { "index.html": "<h1>kid</h1>" }, {
      worker: "w-2",
      agent: "kid",
      root: false,
    });
    assertNotEquals(kid.id, root.id, "the child is served under its own id");
    const ws = await playerOn(c, root.player);
    ws.close();
    await waitFor("the parent's corpse", () => c.corpse(root.id));
    await waitFor(
      "the parent's registration to go",
      async () => (await c.tabs())[root.id] === undefined,
    );
    const tabs = await c.tabs();
    assertEquals(Object.keys(tabs), [kid.id], "the child's registration is untouched");
    assertEquals(c.corpse(kid.id), false, "and it was never a corpse: it has its own socket");
  });
});

/**
 * **A FRESH SERVER TAKES A CORPSE OVER AT ONCE, AS A REPLACEMENT** (card t20261026-194612-b639): the
 * version counts on from where the dead one left it, the credential a page already holds is the one
 * handed back, and identical bytes keep the number still — because a takeover is a server changing, not
 * a page's assets changing.
 *
 * MUTANT: letting the takeover fall through as a FIRST registration. Every assertion below fails: the
 * version resets to 1, an open page reloads for nothing, and the credential the page holds stops playing
 * the app (`verdict` answers `mismatch` and its POST `__event` is a 401).
 */
Deno.test("a fresh server takes a dead registration over at once, carrying the bytes forward", async () => {
  await withAppServer(async (c) => {
    const first = c.register(APP, "srv-a", { "index.html": "<h1>v1</h1>" });
    assertEquals(first.version, 1);
    const before = (await c.tabs())[APP];
    const ws = await playerOn(c, first.player);
    ws.close();
    await waitFor("the registration to be a corpse", () => c.corpse(APP));
    // NO WAIT FOR THE BOUND: a restart is a person waiting for a tab, so the takeover is immediate.
    const second = c.register(APP, "srv-b", { "index.html": "<h1>v2</h1>" });
    assertEquals(second.version, 2, "the count carries forward; it does not restart");
    assertEquals(second.player, first.player, "and so does the credential a page is holding");
    assertEquals(second.id, first.id, "the URL is the app's, not the process's");
    const tab = (await c.tabs())[APP];
    assertEquals(tab.version, 2);
    assertNotEquals(tab.etag, before.etag, "the bytes' identity moved with the bytes");
    // THE SAME BYTES UNDER A NEW SERVER HOLD THE VERSION STILL — the rule a re-registration already has.
    const ws2 = await playerOn(c, second.player);
    ws2.close();
    await waitFor("the second corpse", () => c.corpse(APP));
    const third = c.register(APP, "srv-c", { "index.html": "<h1>v2</h1>" });
    assertEquals(third.version, 2, "same bytes are not new bytes, whoever serves them");
  });
});

/**
 * **A CORPSE'S DYING BREATH MUST NOT KILL ITS SUCCESSOR** — the other half of the shutdown order (card
 * t20261026-194612-b639).
 *
 * Awaiting the unregister is what removes the ghost, and it creates one new window: the POST can now
 * arrive AFTER the same agent has already mounted the app's next server. Owner alone would be enough for
 * that POST to delete a LIVE registration — the app would vanish from the strip under a server that is
 * running fine, which is worse than the ghost because the page is up. So a registration belongs to ONE
 * server (`register` ONE SERVER PER APP ID), and only that server may remove it.
 *
 * MUTANT: `unregister` comparing the owner only (what it did) and this answers `true` and takes the tab.
 */
Deno.test("a dead server's late unregister cannot delete the server that replaced it", async () => {
  await withAppServer(async (c) => {
    const first = c.register(APP, "srv-a", { "index.html": "<h1>v1</h1>" });
    const ws = await playerOn(c, first.player);
    ws.close();
    await waitFor("the registration to be a corpse", () => c.corpse(APP));
    // THE SUCCESSOR IS UP, with a socket and everything.
    const second = c.register(APP, "srv-b", { "index.html": "<h1>v2</h1>" });
    const live = await playerOn(c, second.player);
    try {
      // THE OLD PROCESS'S POST, arriving now: same agent, same app name, its own dead server.
      const was = c.unregister(APP, "srv-a");
      assertEquals(was, false, "the corpse's unregister found nothing of its own");
      assertEquals((await c.tabs())[APP]?.version, 2, "and the live registration is still serving");
    } finally {
      live.close();
    }
  });
});

/**
 * **A BLIP IS NOT A DEATH** — the test that makes "a LIVE server's registration is never reaped" mean
 * something (card t20261026-194612-b639).
 *
 * "Live the whole time" is nearly vacuous: nothing ever armed a timer, so nothing could fire. The shape
 * that can drop a live registration is the one the channel produces on purpose — the socket closes and
 * the server DIALS STRAIGHT BACK IN (`channel.ts`: a clean close redials at once) — and it is exactly how
 * a loombot restart or a reset connection looks from loombot's side. So: the socket goes, loombot arms the
 * reap, the server comes back inside the bound, and the registration must still be there when the bound
 * expires.
 *
 * MUTANT: arming the reap and dropping whatever is registered when it fires — `corpse` replaced by `true`
 * in `armReap`, which passes the "live" test above and fails this one, because here there IS a timer.
 */
Deno.test("a server that redials inside the bound keeps its registration", async () => {
  const BOUND = APP_REAP_MS;
  await withAppServer(async (c) => {
    const reg = c.register(APP, "srv-a", { "index.html": "<h1>v1</h1>" });
    const first = await playerOn(c, reg.player);
    first.close();
    // LOOMBOT HAS SEEN IT GO — the reap is armed — and only then does the server come back.
    await waitFor("loombot to have seen the socket go", () => c.corpse(APP));
    const again = await playerOn(c, reg.player);
    // THE BOUND PASSES WITH THE SERVER CONNECTED: nothing may be reaped.
    await pause(BOUND * 4);
    assertEquals(
      (await c.tabs())[APP]?.player,
      true,
      "a server that redialled inside the bound lost its registration",
    );
    assertEquals((await c.tabs())[APP]?.version, 1, "and nothing about the registration moved");
    again.close();
  });
});

/**
 * **A REGISTRATION MADE AFTER THE SOCKET DIED IS A NEW LIFE, NOT A CORPSE** — the third condition in
 * `RegisteredApps.corpse`, and the one nothing else can see (card t20261026-194612-b639).
 *
 * A server that has just registered has not dialled yet: for a few milliseconds it looks exactly like a
 * dead one. So the reap asks WHEN the socket went and WHEN the registration was made, and the dead
 * registration's timer cannot take the live one that replaced it. Without that comparison the takeover
 * works and then the old timer eats the new registration a bound later — a restart that appears to work
 * and the tab is gone again.
 *
 * MUTANT: `corpse` answering yes for any registration whose socket is not connected RIGHT NOW (the
 * plausible naive reap: `return !live`) and this fails with the fresh registration dropped.
 */
Deno.test("a re-registration after the socket died is not the corpse's", async () => {
  const BOUND = APP_REAP_MS;
  await withAppServer(async (c) => {
    const first = c.register(APP, "srv-a", { "index.html": "<h1>v1</h1>" });
    const ws = await playerOn(c, first.player);
    ws.close();
    await waitFor("the first registration to be a corpse", () => c.corpse(APP));
    // THE SUCCESSOR, immediately and NOT yet dialled — and the dead one's timer is still pending.
    const second = c.register(APP, "srv-b", { "index.html": "<h1>v2</h1>" });
    await pause(BOUND * 3);
    assertEquals(
      (await c.tabs())[APP]?.version,
      2,
      "the dead registration's timer took the live one that replaced it",
    );
    assertEquals(c.corpse(APP), false, "nothing of THIS one has gone away");
    // AND IT IS A NORMAL APP from there: it dials in, and a page reaches it.
    const live = await playerOn(c, second.player);
    assertEquals((await c.tabs())[APP]?.player, true);
    live.close();
  });
});
removeScratchAtEnd();
