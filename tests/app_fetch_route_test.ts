import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { AUTH, authedFetch, authedSocket, opened } from "./authed.ts";
import { happensWithin } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * **AN APP'S DATA IS ONE `fetch`, AND THIS IS THE SEAM** (card t20261024-022904-fb60).
 *
 * An app has no socket of its own: the page POSTs `{event, data}` to `/a/<id>/app/<name>/__event`, loombot
 * asks the app's SERVER over the player socket it already holds, and the answer is the app's own frame —
 * the same `{action, data}` a socket used to carry. Three things are asserted here, and each is a way the
 * seam can be wrong that no app can see:
 *
 *   1. THE ANSWER COMES BACK to the request that asked, and the correlation id loombot minted is NOT in it:
 *      an app's page must not learn a field that is loombot's own business.
 *   2. A PUSH IS NOT AN ANSWER. The app's server pushes (`tools.<app>.send(...)`) with nothing waiting for
 *      it; that must reach the page as "re-read" and never be handed to a request as if it were a reply.
 *   3. NO PLAYER IS A SENTENCE, not a wait: a page that asks an app that is not running is told so at once.
 *
 * The socket is still underneath, and that is the point of the design rather than a leftover: the app's
 * RULES live in its server, so the player socket is the only line that can answer. What the page no longer
 * has is a socket of its own.
 */
const SCOPE = "/app-fetch-route-test";
const APP = "board";
const CALL = `/app/${APP}/__event`;

type AppFn = (base: string, name: string, files?: Record<string, string>) => string;

async function withServer(
  fn: (base: string, app: AppFn, port: number, id: string) => Promise<void>,
): Promise<void> {
  const root = await scratchDir("app-fetch-route-test-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  // A SESSION HAS TO BE OPENABLE HERE, because the page's OWN socket is one of the two things this file
  // needs: `registry.open` starts the agent, so the provider has to name a real script (a `scripted:` spec
  // names a FILE) and the agent has to answer rather than crash.
  const script = join(root, "script.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
  const registry = new Registry({
    home,
    indexFile: join(home, ".loom", "loombot", "workspaces.json"),
    workdir: home,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + script,
      task: "",
    }),
  });
  const path = join(root, "repo");
  Deno.mkdirSync(path, { recursive: true });
  const made = registry.create(path);
  if (!made.ok) throw new Error(made.reason);
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const base = `127.0.0.1:${port}/a/${made.sess.id}`;
  const app: AppFn = (at, name, files = { "index.html": "<h1>hi</h1>" }) => {
    if (at !== base) throw new Error("no workspace for base " + at);
    return registry.registered.register(
      made.sess.id,
      { name, files },
      { worker: "w-1", agent: "root", root: true, server: name },
    ).player;
  };
  try {
    await fn(base, app, port, made.sess.id);
  } finally {
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** One frame, BOUNDED: an unbounded wait turns "the frame never came" into a suite that hangs. */
function nextFrame(ws: WebSocket, ms = 4000): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no frame within ${ms}ms`)), ms);
    const onMsg = (e: MessageEvent) => {
      clearTimeout(timer);
      ws.removeEventListener("message", onMsg);
      resolve(JSON.parse(String(e.data)));
    };
    ws.addEventListener("message", onMsg);
    ws.addEventListener("close", () => {
      clearTimeout(timer);
      reject(new Error("socket closed"));
    }, { once: true });
  });
}

/** The app's own server: `?player`, and no cookie — the credential stands on its own. */
async function playerOn(base: string, token: string): Promise<WebSocket> {
  const ws = new WebSocket(`ws://${base}/app/${APP}/ws?player=${token}`);
  await opened(ws);
  return ws;
}

function post(base: string, body: unknown): Promise<Response> {
  return authedFetch(`http://${base}${CALL}`, SCOPE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

Deno.test("an app's event is one POST, and the answer is the frame the app's server sent", async () => {
  await withServer(async (base, app) => {
    const token = app(base, APP);
    const player = await playerOn(base, token);
    // THE APP'S SIDE, as `app_mcp.ts` writes it: the request arrives with `reply`, and every frame produced
    // while answering it carries that id back (`channel.ts` `toBrowsers`). Echoed here by hand, because this
    // test is about LOOMBOT's half and a real rules module would put `app_mcp` between the two.
    const answered = (async () => {
      const asked = await nextFrame(player);
      assertEquals(asked.event, "refresh");
      assertEquals(asked.data, { why: "because" });
      assert(typeof asked.reply === "string" && asked.reply !== "", "loombot minted no reply id");
      player.send(JSON.stringify({
        action: "board",
        data: { records: 3 },
        reply: asked.reply,
      }));
      return asked.reply;
    })();
    const res = await post(base, { event: "refresh", data: { why: "because" } });
    const frame = await res.json();
    assertEquals(res.status, 200);
    assertEquals(frame, { action: "board", data: { records: 3 } });
    // **`reply` IS LOOMBOT'S OWN FIELD AND STOPS HERE.** A page that saw it could only use it to build a
    // second protocol on top of one request/one answer.
    assert(!("reply" in frame), "the correlation id leaked into the page's frame");
    await answered;
    player.close();
  });
});

Deno.test("a push is not an answer: it reaches the page as 're-read' and no request takes it", async () => {
  await withServer(async (base, app, port, id) => {
    const token = app(base, APP);
    const player = await playerOn(base, token);
    // **THE PAGE'S OWN SESSION SOCKET, which is where a push has to arrive** - and it is the page's, not
    // the app's: an app is fetch-first, so there is no app socket to push an app frame down. This is the
    // socket the panel already holds (`/a/<id>/ws`, admitted by the session cookie), and `CLIENT_EVENT_APP`
    // is spoken on it alone.
    const session = await authedSocket(`ws://127.0.0.1:${port}/a/${id}/ws`, SCOPE);
    await opened(session);
    // A PUSH: no `reply`, nothing waiting.
    player.send(JSON.stringify({ action: "select", data: { id: "t1" } }));
    // READ UNTIL THE WORD ARRIVES: this socket also carries the panel's own nudges (`sessions`), so the
    // first frame on it is not necessarily this one - the assertion is about the app's word, not about
    // being the first thing said.
    const seen: Record<string, unknown>[] = [];
    let heard: Record<string, unknown> | null = null;
    const deadline = Date.now() + 3000;
    while (heard === null && Date.now() < deadline) {
      let got: Record<string, unknown>;
      try {
        got = await nextFrame(session, 1000);
      } catch (e) {
        seen.push({ why: String((e as Error).message) });
        break;
      }
      seen.push(got);
      if (got.event === "app") heard = got;
    }
    assertEquals(
      heard,
      { event: "app", app: APP },
      "the page was not told; it heard " + JSON.stringify(seen),
    );
    // AND THE NEXT REQUEST IS STILL ANSWERED BY ITS OWN FRAME: the push did not leave the app's answer
    // queue holding someone else's frame.
    const answered = (async () => {
      const asked = await nextFrame(player);
      assertEquals(asked.event, "ready");
      player.send(JSON.stringify({ action: "board", data: { records: 1 }, reply: asked.reply }));
    })();
    const res = await post(base, { event: "ready" });
    assertEquals(await res.json(), { action: "board", data: { records: 1 } });
    await answered;
    session.close();
    player.close();
  });
});

Deno.test("no player is a sentence at once, not a wait", async () => {
  await withServer(async (base, app) => {
    app(base, APP);
    const started = Date.now();
    const res = await post(base, { event: "ready" });
    const body = await res.json();
    assertEquals(res.status, 503);
    assertEquals(body.ok, false);
    assertEquals(body.reason, "no player is connected to this app");
    assert(Date.now() - started < 2000, "a page waited on an app that is not running");
  });
});

Deno.test("a body that names no event is refused, and so is a method that is not POST", async () => {
  await withServer(async (base, app) => {
    app(base, APP);
    const empty = await post(base, { data: {} });
    assertEquals(empty.status, 400);
    assertEquals((await empty.json()).ok, false);
    const wrong = await authedFetch(`http://${base}${CALL}`, SCOPE);
    assertEquals(wrong.status, 405);
    assertEquals(wrong.headers.get("allow"), "POST");
  });
});

Deno.test("`__event` cannot be registered as a file, so it can never be shadowed by one", async () => {
  await withServer((base, app) => {
    const refuse = () => app(base, APP, { "index.html": "<h1>hi</h1>", "__event": "{}" });
    let said = "";
    try {
      refuse();
    } catch (e) {
      said = e instanceof Error ? e.message : String(e);
    }
    assert(
      said.includes("__event is the app's own data path"),
      "a file named __event was accepted: " + (said || "no refusal at all"),
    );
    return Promise.resolve();
  });
});

/**
 * **A PUSH CARRIES THE APP'S NUMBER AND THE PARTS IT NAMED, AND LOOMBOT COMPARES NEITHER** (card
 * t20261024-061052-2740).
 *
 * `parts` says WHAT changed and `rev` says WHETHER a page has already handled it. Both are the app's own
 * words: this process carries them, because it has no idea what a page holds and no opinion about an
 * app's state. What it does is refuse a shape a page could not read (`app_channel.ts` `partNames`).
 *
 * AND TWO IDENTICAL PUSHES ARE TWO NOTIFICATIONS, deliberately: the dedupe is the PAGE's (it holds the
 * number its own answer carried), so a middle that also dropped pushes would be a second place the same
 * decision is made — and, with no comparison here, nothing this process can get out of step with.
 */
Deno.test("a push carries the app's parts and revision, and loombot relays both untouched", async () => {
  await withServer(async (base, app, port, id) => {
    const token = app(base, APP);
    const player = await playerOn(base, token);
    const session = await authedSocket(`ws://127.0.0.1:${port}/a/${id}/ws`, SCOPE);
    await opened(session);
    const heard: Record<string, unknown>[] = [];
    session.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.event === "app") heard.push(m);
    });
    player.send(JSON.stringify({ action: "show", data: { n: 1 }, parts: ["list"], rev: 7 }));
    assert(
      await happensWithin(() => heard.length >= 1, 3000),
      "the page was not told about the push",
    );
    assertEquals(heard[0], { event: "app", app: APP, rev: 7, parts: ["list"] });
    // A PART THE APP NAMED AND A NUMBER AFTER IT: both carried, in the order the app said them.
    player.send(
      JSON.stringify({ action: "show", data: { n: 2 }, parts: ["shown", "card"], rev: 8 }),
    );
    assert(await happensWithin(() => heard.length > 1, 3000), "the second push was not told");
    assertEquals(heard[1], { event: "app", app: APP, rev: 8, parts: ["shown", "card"] });
    // AND A PUSH THAT NAMES NOTHING CARRIES NO `parts` — not an empty list, which would say "nothing
    // moved". Absent is what a page reads as "read everything you draw".
    player.send(JSON.stringify({ action: "show", data: { n: 3 } }));
    assert(await happensWithin(() => heard.length > 2, 3000), "an unnamed push was dropped");
    assertEquals(heard[2], { event: "app", app: APP });
    session.close();
    player.close();
  });
});

/**
 * **THE ANSWER CARRIES THE NUMBER AND THE NAMES, AND ONLY `reply` IS LOOMBOT'S** (card
 * t20261024-061052-2740).
 *
 * The answer is the ONLY way a page can learn which state it now holds, and that is what makes a save cost
 * one request instead of two: the page's own POST is answered with the new number, so the push that
 * follows the same change is not newer and costs it nothing. The parts come through for the same reason —
 * the asking page draws them too.
 *
 * And it is the line between two ids: `reply` is loombot's and stops here, `rev` is the app's and goes
 * through untouched, because a page is the only thing that can compare it.
 */
Deno.test("an answer carries the app's revision and parts through, and still loses `reply`", async () => {
  await withServer(async (base, app) => {
    const token = app(base, APP);
    const player = await playerOn(base, token);
    const answered = (async () => {
      const asked = await nextFrame(player);
      player.send(JSON.stringify({
        action: "saved",
        data: { path: "a.md" },
        rev: 12,
        parts: ["file"],
        reply: asked.reply,
      }));
    })();
    const res = await post(base, { event: "save", data: { path: "a.md" } });
    const frame = await res.json();
    assertEquals(res.status, 200);
    assertEquals(frame, { action: "saved", data: { path: "a.md" }, rev: 12, parts: ["file"] });
    await answered;
    player.close();
  });
});

removeScratchAtEnd();
