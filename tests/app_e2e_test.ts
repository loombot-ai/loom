import { assert, assertEquals, assertRejects } from "@std/assert";
import { until } from "./poll.ts";
import { fromFileUrl, join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { serveRegistry } from "../loomd/serve.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { AUTH, authedFetch, opened } from "./authed.ts";

/**
 * THE PAGE'S OWN CREDENTIAL, read out of the page loomd serves — how a browser gets it, and the only way
 * a test can: it is minted with the registration and written nowhere (not in the registration response, not
 * in a file, not in a header). Reading it out of the page is also the cheap proof that the INJECTION
 * happened: a socket-only test would pass on a token nothing ever delivered.
 */
function pageToken(html: string, what: string): string {
  const m = /window\.loomApp = \{ token: "([0-9a-f]{32})" \}/.exec(html);
  if (!m) {
    throw new Error("no page token in the served page for " + what + ": " + html.slice(0, 200));
  }
  return m[1];
}

/**
 * THE END-TO-END TEST FOR LOOM APPS — both halves, no fakes.
 *
 * `tests/app_mcp_test.ts` proves the channel server against a FAKE loomd route, and
 * `tests/app_route_test.ts` proves the route against a fake player (a bare socket that answers nothing).
 * Everything about loom apps was tested in halves. This is the file that says the halves MEET, and it
 * replaces nothing: each half's own suite is still where a fault in that half is localised.
 *
 * What is real here, and why each one had to be:
 *
 *   `serveRegistry` with a real token, a real workspace, a real session cookie   the route, not a mimic
 *   a session opened THROUGH THE REGISTRY, so its bridge carries loomd's app layer   registration, not a mimic
 *   `startWorker.mcp(...)` from repl code inside a turn                             "the agent starts it" is half the claim
 *   a Deno WebSocket carrying the session cookie                                 the browser, with no browser
 *   the real `?player` verification, constant-time, above the auth guard         a wrong token is a plain 401
 *
 * THE SEVEN STEPS (`tracking:loom-apps-as-mcp`, last section; step 1 rewritten 2026-09-24 when the scan
 * was deleted — `tracking:apps-register-themselves`):
 *
 *   1. an agent WRITES the app's files and the SERVER hands them to loomd; no directory is scanned and no
 *      `.player` file exists anywhere
 *   2. it MOUNTS the app MCP, which registers and connects as `?player` with the credential it was given
 *   3. a Deno socket joins as a BROWSER, with the session cookie
 *   4. a MECHANICAL event is answered, the browser sees it, AND THE AGENT IS NOT WOKEN
 *   5. a DECISION event reaches the agent as a notification
 *   6. the agent's `workers.<name>.send(...)` reaches the browser
 *   7. `stopWorker(<name>)` closes the player socket CLEANLY and the browser is TOLD
 *
 * **Step 4 is the one that matters, and it is the easiest to write vacuously.** An absence asserted
 * without a grace window is an absence of TIME, not of notifications, so there is one here; and the
 * assertion was made to FAIL on purpose before it was trusted (`rules.ts` `bump` pointed at the decision
 * path: 11 notifications instead of 0, and the test failed on the count).
 *
 * ## The two claims added after the feature was USED
 *
 * Neither was found by a test, and the first one was hit four times in twenty minutes by a human taking
 * screenshots:
 *
 *   A BROWSER LEAVES AND ANOTHER ARRIVES   the third test below. loomd closes the player socket when the
 *                                          last browser goes, and the channel now dials back in, so the
 *                                          human who comes back finds the app they left — and the agent
 *                                          still has a socket to be told about it on. The old behaviour
 *                                          passed every other assertion in both suites.
 *   TWO WRITERS ON ONE FILE                it had them: loomd refereed a board into `<app>/state.json`
 *                                          while the channel held its own state, and step 6 below
 *                                          provoked both at once. The referee moved out to a library
 *                                          example on 2026-09-22, so what that block asserts now is the
 *                                          absence: loomd writes no state at all, and a formerly-reserved
 *                                          `move` frame is RELAYED to the app’s own rules.
 */

/** The measured floor for one model round trip. A click that costs one is a turn boundary, not a rule. */
const MODEL_FLOOR_MS = 2026;

/**
 * Were ten mechanical clicks answered in MILLISECONDS? Two claims, on the distribution rather than on
 * its worst sample: the TYPICAL click (the median) is under 250ms, and NO click reaches the model floor.
 *
 * It used to be `worst < 250`. A full gate that overlapped another agent's `deno test` failed it with
 * [1340, 836, 1037, 1337, 309, 2, 3, 2, 1, 1]: the first five paid for a loaded machine warming up, the
 * last five were ~2ms, and none came near a model call — so the old bound was measuring the machine.
 * What this test is about is that no click waits on a turn, and a turn is >= MODEL_FLOOR_MS every time,
 * which fails both halves (`mechanical latency: a click routed through a model fails`, below).
 */
function mechanicalLatency(ms: number[]): { ok: boolean; why: string } {
  const sorted = [...ms].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  const median = sorted.length % 2 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
  const worst = sorted[sorted.length - 1];
  return {
    ok: median < 250 && worst < MODEL_FLOOR_MS,
    why:
      "a mechanical answer is MILLISECONDS, not a turn boundary: the median must be under 250ms and " +
      "no click may reach the " + MODEL_FLOOR_MS + "ms floor of one model round trip. Median " +
      median +
      "ms, worst " + worst + "ms, of " + JSON.stringify(ms),
  };
}

Deno.test("mechanical latency: a loaded machine's warm-up passes, a click routed through a model fails", () => {
  // THE GATE'S OWN NUMBERS, 2026-09-25, loaded: the first five slow, the last five ~2ms, all far from a turn.
  assert(mechanicalLatency([1340, 836, 1037, 1337, 309, 2, 3, 2, 1, 1]).ok, "a loaded warm-up");
  assert(mechanicalLatency([3, 2, 2, 1, 1, 2, 1, 1, 1, 1]).ok, "an idle run");
  // A TURN BOUNDARY: every click waits on one model round trip. Both halves fail it.
  assert(!mechanicalLatency(Array(10).fill(MODEL_FLOOR_MS + 100)).ok, "every click a model call");
  // ONE click through a model among fast ones: the median alone would miss it, the floor does not.
  assert(!mechanicalLatency([2, 2, 2, 2, 2, 2, 2, 2, 2, 2100]).ok, "one click a model call");
  // SLOW EVERYWHERE without reaching the floor: the median catches what the floor alone would not.
  assert(!mechanicalLatency(Array(10).fill(600)).ok, "the typical click is not milliseconds");
});
/**
 * The SCOPE these servers run in. Since 2026-09-23 a loomd is a daemon for one folder: `serveRegistry`
 * takes it, the picker is confined to it, and the session cookie’s NAME carries a hash of it so two
 * instances on one host cannot overwrite each other’s sessions (loomd/auth.ts `cookieName`).
 *
 * A FIXED string rather than the per-call temp root: this rig registers its workspace through `Registry`
 * and never reaches the picker, so the scope is here only to name the cookie, and one constant is what the
 * client and the server have to share.
 */
const SCOPE = "/app-e2e-test";
const APP = "tally";
/** The SHIPPED library entry: its server is what the agent mounts, its example is what the agent copies. */
const LIB = fromFileUrl(new URL("../loom/library/building-a-loom-app/", import.meta.url));
const APP_MCP = join(LIB, "app_mcp.ts");
const EXAMPLE = join(LIB, "example");

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;
// deno-lint-ignore no-explicit-any
type Step = Record<string, any>;

/** One scripted turn that runs repl code — the agent's own verb surface, reached the only way it is. */
const js = (code: string): Step => ({ tool: "repl_run", args: { code } });

/**
 * Poll to a deadline. BOUNDED, always: a refused WebSocket handshake looks exactly like a slow one, and
 * an unbounded wait for one cost this repo four minutes of a gate run (`tests/authed.ts`).
 */
// `until` is shared — tests/poll.ts. Five files carried a copy of this loop; the differences between
// them were the timeout, the interval, and whether `detail()` could be async.

interface Browser {
  ws: WebSocket;
  /** Every frame, with when it arrived — step 4 is a claim about milliseconds. */
  got: { frame: Frame; at: number }[];
  closed: { code: number; reason: string } | null;
  send(event: string, data?: Record<string, unknown>): void;
  /** The index of the first frame at or after `from` that matches. */
  next(what: string, pred: (f: Frame) => boolean, from?: number): Promise<number>;
  close(): Promise<void>;
}

interface Rig {
  id: string;
  host: string;
  /** The workspace, which is also the agent's workdir: an app is a directory the agent wrote. */
  dir: string;
  session: Session;
  root: AgentWorker;
  /** The page's socket. `appId` is the SERVED id: `<name>` for the root's app, `<name>@<agent>` for a
   * sub-agent's — which is a registration's business now, not a directory's. */
  browser(appId?: string): Promise<Browser>;
  /** `GET /a/<id>/apps` — the tab strip, keyed by app name. */
  tabs(): Promise<Record<string, { player: boolean; viewers: number }>>;
  /**
   * `POST /a/<id>/app/<name>/leaving` — THE PANEL SAYING WHY, which is the only place a cause for a
   * departure comes from. The real panel calls this and awaits it before it assigns the new iframe `src`
   * (`loomd/web.ts`, `sayLeaving`); here the test does the same thing in the same order, because the
   * "browser" in this file has always been a Deno socket and this is the same fiction one layer out.
   */
  leaving(why: string, appId?: string): Promise<Response>;
  /** Wait for a turn to end with this text. */
  said(text: string, who?: AgentWorker): Promise<void>;
  saw(who?: AgentWorker): string;
  /** The last few messages, short enough to read in a failure. */
  tail(who?: AgentWorker): string;
  /** Every MCP push that reached an agent's context — what "the agent was woken" MEANS. */
  pushes(who?: AgentWorker): string[];
  rollout: Session["rollout"];
}

/** Everything real, stood up once: loomd, a workspace, a session whose turns are scripted. */
async function withRig(
  script: (c: { port: number; id: string; dir: string }) => Step[],
  fn: (r: Rig) => Promise<void>,
  task = "own the tally app",
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "loom-app-e2e-" });
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(root, "workspace");
  await Deno.mkdir(dir, { recursive: true });
  const scriptFile = join(root, "script.json");
  // **THE SESSION IS OPENED THROUGH THE REGISTRY, which is what installs loomd's app layer on its bridge.**
  // Built by hand with `Session.open` — as this rig did until 2026-09-24 — it has no layer, and the mount
  // below dies with `NO_APP_LAYER` because there is nobody to register with. That is the one structural
  // change the scan's deletion forced on this file: registration is now the only way an app exists, so the
  // rig has to be the shape loomd really uses (`tests/app_register_test.ts` asserts the layerless refusal).
  const registry = new Registry({
    home,
    indexFile: join(home, ".loom", "loomd", "workspaces.json"),
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:" + scriptFile,
      task,
      mode: "interactive" as const,
      // The library entry, so the agent's repl can copy the SHIPPED example — the documented way to
      // start an app ("copy it, rename the events"), and what keeps the example from rotting.
      addDirs: [LIB],
      // INTERACTIVE with a TTL, so the root parks between steps instead of ending the run while its app
      // MCP is still up and holding the only copy of the app's bytes.
      rolloutTtlSec: 180,
    }),
  });
  const reg = registry.create(dir);
  if (!reg.ok) throw new Error(reg.reason);
  const id = reg.sess.id;
  const server = serveRegistry(registry, 0, { ...AUTH, scope: SCOPE });
  const port = (server.addr as Deno.NetAddr).port;
  const host = "127.0.0.1:" + port;
  await Deno.writeTextFile(scriptFile, JSON.stringify(script({ port, id, dir })));
  const session = await registry.open(id);
  const worker = session.rollout.root!;
  const opens: Browser[] = [];
  const r: Rig = {
    id,
    host,
    dir,
    session,
    root: worker,
    rollout: session.rollout,
    saw: (who = worker) => who.transcript.map((m) => JSON.stringify(m)).join("\n"),
    tail: (who = worker) =>
      who.transcript.slice(-4).map((m) => JSON.stringify(m).slice(0, 700)).join("\n"),
    pushes: (who = worker) =>
      who.transcript.map((m) => JSON.stringify(m)).filter((m) => m.includes("notifications/app/")),
    said: (text, who = worker) =>
      until(
        'the agent to say "' + text + '"',
        // ASSISTANT messages only, and a marker no prompt could contain. The first version searched
        // the whole transcript for "mounted" and passed instantly — the SYSTEM PROMPT says "Tools
        // mounted for this task", so the wait for a turn was no wait at all.
        () =>
          who.transcript.some((m) =>
            (m as { role?: string }).role === "assistant" &&
            JSON.stringify((m as { content?: unknown }).content ?? "").includes(text)
          ),
        () => r.tail(who),
      ),
    tabs: async () => {
      const res = await authedFetch("http://" + host + "/a/" + id + "/apps", SCOPE);
      const body = await res.json() as {
        apps: { name: string; player: boolean; viewers: number }[];
      };
      return Object.fromEntries(
        body.apps.map((a) => [a.name, { player: a.player, viewers: a.viewers }]),
      );
    },
    leaving: async (why, appId = APP) =>
      await authedFetch(
        "http://" + host + "/a/" + id + "/app/" + appId + "/leaving",
        SCOPE,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ why }),
        },
      ),
    browser: async (appId = APP) => {
      // NO `?player`, and NO COOKIE: a page is admitted by the token loomd spliced into the page it
      // serves for this app, and this stands in for the browser by READING that page rather than being
      // handed one — which is also what makes this file fail if the injection ever stops happening.
      const html = await (await authedFetch(
        "http://" + host + "/a/" + id + "/app/" + encodeURIComponent(appId) + "/",
        SCOPE,
      )).text();
      const ws = new WebSocket(
        "ws://" + host + "/a/" + id + "/app/" + encodeURIComponent(appId) + "/ws?cred=" +
          pageToken(html, String(appId)),
      );
      const b: Browser = {
        ws,
        got: [],
        closed: null,
        send: (event, data = {}) => ws.send(JSON.stringify({ event, data })),
        next: async (what, pred, from = 0) => {
          const find = () => b.got.findIndex((g, i) => i >= from && pred(g.frame));
          await until(
            "the page to receive " + what,
            () => find() >= 0,
            () => JSON.stringify(b.got.slice(from)),
          );
          return find();
        },
        close: () => {
          const done = new Promise<void>((res) => {
            if (ws.readyState === WebSocket.CLOSED) return res();
            ws.addEventListener("close", () => res(), { once: true });
          });
          ws.close();
          return done;
        },
      };
      ws.addEventListener("message", (ev) => {
        b.got.push({ frame: JSON.parse(String(ev.data)), at: Date.now() });
      });
      ws.addEventListener("close", (ev) => (b.closed = { code: ev.code, reason: ev.reason }));
      await opened(ws);
      opens.push(b);
      return b;
    },
  };
  try {
    await fn(r);
  } finally {
    for (const b of opens) await b.close();
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/**
 * The code the agent runs to write its app's files: three of them, with ordinary file writes.
 *
 * It still writes them into `.loom/apps/<name>`, and that is now a CHOICE rather than a contract: the
 * directory is a fine place to keep an app's source and loomd stopped looking in it on 2026-09-24. What
 * makes these bytes reachable is the server handing them over at startup (`--dir`, below).
 */
function writeApp(asks = false): string {
  return [
    'const dir = ".loom/apps/' + APP + '";',
    "await Deno.mkdir(dir, { recursive: true });",
    'for (const f of ["index.html", "app.js", "rules.ts"]) {',
    '  await Deno.copyFile("' + EXAMPLE + '/" + f, dir + "/" + f);',
    "}",
    // THE APP ASKS TO BE TOLD WHEN NOBODY IS LOOKING, in the one place an app declares such a thing: its
    // rules. The shipped example says `false` (a counter has nothing to do about it), so an agent that wants
    // the notification edits that line — which is exactly what these lines are, written by the agent itself.
    ...(asks
      ? [
        'const rules = await Deno.readTextFile(dir + "/rules.ts");',
        'const asked = rules.replace("export const notifyWhenIdle = false;", ' +
        '  "export const notifyWhenIdle = true;");',
        'if (asked === rules) throw new Error("the example no longer declares notifyWhenIdle = false");',
        'await Deno.writeTextFile(dir + "/rules.ts", asked);',
      ]
      : []),
    "const names = [];",
    "for await (const e of Deno.readDir(dir)) names.push(e.name);",
    'return names.sort().join(",");',
  ].join("\n");
}

/**
 * The code the agent runs to MOUNT the channel — the command in the SKILL, spelled by the agent.
 *
 * NO PORT, NO WORKSPACE ID, NO CREDENTIAL PATH, NO SOCKET: those four facts are exactly what an agent could
 * not have found out, and the server learns all of them from the registration it makes over the bridge.
 */
function startWorkerCode(c: { dir: string }): string {
  return [
    // `startWorker.mcp` REFUSES a command ending in `.ts`, so the command is `deno` and the server is
    // an argument — the spelling the SKILL carries.
    'const added = await startWorker.mcp("' + APP + '", "deno", [',
    '  "run", "-A", "' + APP_MCP + '",',
    '  "--dir", "' + join(c.dir, ".loom", "apps", APP) + '",',
    '  "--app", "' + APP + '",',
    "]);",
    // The verb REPORTS the surface it added — a string of signatures, not an array of names — so this
    // returns it as it came and the assertion reads the report.
    "return added;",
  ].join("\n");
}

Deno.test("app e2e: the agent writes it, mounts it, and a real browser plays it through real loomd", async () => {
  await withRig(
    (c) => [
      // TURN 1, from the task: the agent writes the app DIRECTORY.
      js(writeApp()),
      { final: "STEP1: the app directory is written" },
      // TURN 2, on a human message: it mounts the channel.
      js(startWorkerCode(c)),
      { final: "STEP2: the channel is mounted" },
      // TURN 3 — WOKEN BY THE DECISION ITSELF, which is the whole point of step 5: no human message
      // arrives between the raise and this turn.
      js(
        "return JSON.stringify(await workers." + APP +
          '.send({ action: "raise_granted", data: { limit: 25 } }));',
      ),
      { final: "STEP6: the raise is granted" },
      // TURN 4, on a human message: nothing behind an app may outlive interest in it.
      js('return JSON.stringify(await stopWorker("' + APP + '"));'),
      { final: "STEP7: the app is stopped" },
    ],
    async (r) => {
      // ── STEP 1: an agent writes the app's files, and NOTHING has happened yet ──
      await r.said("STEP1:");
      assert(
        r.saw().includes("app.js,index.html,rules.ts"),
        "the agent's own listing of what it wrote: " + r.saw(),
      );
      // THE FILES ALONE ARE NOT AN APP, which is what the deleted scan used to make them: no tab, and no
      // credential file was minted by anybody. MUTANT: restore `AppStore.list()` in the `/apps` route and
      // the first assertion fails here, before a single server has started.
      assertEquals(await r.tabs(), {}, "a directory is not an app until its server registers it");
      await assertRejects(
        () => Deno.stat(join(r.dir, ".loom", "apps", APP, ".player")),
        Deno.errors.NotFound,
        undefined,
        "no .player: the credential is minted at registration and written nowhere",
      );

      // ── STEP 2: the agent MOUNTS the app MCP, which connects as ?player against the real route ──
      r.session.send("the human is looking at the tab: mount the channel");
      await r.said("STEP2:");
      // THREE tools, and that is the ceiling — read off the mount report, which also proves the agent was
      // told what `send` TAKES at the moment it mounted the channel. It was two until 2026-09-24, when
      // `publish` arrived with registration (`tracking:apps-register-themselves`, ruling 3): pushing new
      // assets without a restart is the refine loop, and every mount is a registration now, so every mount
      // has something to publish.
      assert(
        r.tail().includes("workers.tally: 3 tools") &&
          r.tail().includes("tally.send({ action, data? })"),
        "three tools, with their signatures: " + r.tail(),
      );
      assertEquals(r.session.mountedServers, [APP]);
      // The TAB ROUTE is how this is observed, and it reads the same peer set the broadcast uses — so a
      // live player here means the real `?player` verification admitted the server's socket.
      let tabs = await r.tabs();
      await until(
        "the real route to admit the player",
        async () => (tabs = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(tabs),
      );
      assertEquals(
        tabs[APP],
        { player: true, viewers: 0 },
        "the player is not a viewer of its app",
      );
      // AND THE CREDENTIAL IT PLAYED WITH IS STILL ON NOBODY'S DISK. Asserted AFTER the socket was admitted,
      // not just after the files were written: loomd minted it into memory and handed it back over the
      // bridge (`registered.ts`), so a `.player` appearing here would mean something had started persisting
      // a secret again. MUTANT: have `app_mcp.ts` write `player` to `<dir>/.player` after registering — as
      // it did until 2026-09-24 — and this fails while every other assertion stays green.
      await assertRejects(
        () => Deno.stat(join(r.dir, ".loom", "apps", APP, ".player")),
        Deno.errors.NotFound,
        undefined,
        "the player credential must live in memory only",
      );

      // ── STEP 3: a Deno socket joins as a BROWSER, with the session cookie ──
      const b = await r.browser();
      // NOTHING ARRIVES UNASKED. loomd greeted every socket with the built-in referee's board until the
      // referee moved out (2026-09-22); it holds no app state now, so the first frame a page ever sees is
      // the answer to its own `hello` — which is what the next three lines assert.
      const hello = b.got.length;
      b.send("hello");
      const hi = await b.next(
        "the app's redraw",
        (f) => f.action === "state" && typeof f.data?.count === "number",
        hello,
      );
      assertEquals(b.got[hi].frame.data, { count: 0, limit: 10, raises: 0 });
      await until(
        "the tab route to count the browser",
        async () => (await r.tabs())[APP].viewers === 1,
        () => "",
      );

      // ── STEP 4: MECHANICAL, answered in ms, AND THE AGENT IS NOT WOKEN ──
      const contextBefore = r.root.transcript.length;
      const latencies: number[] = [];
      for (let i = 1; i <= 10; i++) {
        const from = b.got.length;
        const sent = Date.now();
        b.send("bump");
        const k = await b.next(
          "the redraw for bump " + i,
          (f) => f.action === "state" && f.data?.count === i,
          from,
        );
        latencies.push(b.got[k].at - sent);
      }
      // The ELEVENTH is the refusal, and it is the click a chat box would have to ask a model about.
      const atLimit = b.got.length;
      b.send("bump");
      const no = await b.next("the refusal at the limit", (f) => f.action === "refused", atLimit);
      assert(
        String(b.got[no].frame.data.reason).includes("the limit is 10"),
        "with a reason the page can show at once: " + JSON.stringify(b.got[no].frame),
      );
      // A GRACE WINDOW. Without it this asserts an absence of time rather than an absence of pushes.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "eleven mechanical clicks must wake NOBODY — a push here means a model was asked about a rule",
      );
      assertEquals(
        r.root.transcript.length,
        contextBefore,
        "and the agent's context must not have grown by anything at all",
      );
      assertEquals(r.session.busy, false, "with no turn in flight");
      const verdict = mechanicalLatency(latencies);
      assert(verdict.ok, verdict.why);

      // ── STEP 5: a DECISION reaches the agent as a notification ──
      const asked = b.got.length;
      b.send("raise", { to: 25, why: "the report has 23 rows" });
      await until("the decision to reach the agent", () => r.pushes().length > 0, () => r.saw());
      assertEquals(r.pushes().length, 1, "exactly one, per decision: " + r.pushes().join("\n"));
      const note = r.pushes()[0];
      for (
        const want of [
          "notifications/app/event",
          "raise",
          "the report has 23 rows",
          "workers." + APP + ".send",
        ]
      ) {
        assert(note.includes(want), "the notification must carry " + want + ": " + note);
      }

      // ── STEP 6: the agent's send reaches the browser, and the rules fold it into state ──
      await r.said("STEP6:");
      const yes = await b.next("the decision", (f) => f.action === "raise_granted", asked);
      assertEquals(b.got[yes].frame.data.limit, 25);
      const redraw = await b.next(
        "the redraw that follows it",
        (f) => f.action === "state" && f.data?.limit === 25,
        yes,
      );
      assertEquals(b.got[redraw].frame.data, { count: 10, limit: 25, raises: 1 });
      // ...and the CHANNEL agrees with the page, which is what `rules.action` is for. The file is the
      // channel's OWN: loomd owned `state.json` in every app directory while it refereed a board ("the
      // board, written ONLY by loomd"), and the two of them sharing it is bug 2.
      const appDir = join(r.dir, ".loom", "apps", APP);
      // WHERE STATE GOES, and it is not the app's own directory: it is under the RUN's own `TMPDIR`, which
      // `loom/session.ts` points INSIDE the run directory since 2026-10-01 —
      // `<runDir>/tmp/<app>/channel-state.json`, where `runDir` is
      // `<workdir>/.loom/sessions/<session>/run-<stamp>`. Nothing is told to the app but the standard
      // variable it already inherits (`LOOM_APP_STATE_DIR` is dropped: per-run state needs no name of its
      // own), and the directory's lifetime is the run's — `prune_runs` deletes the run folder whole, so a
      // stopped session leaves no orphan state and no policy has to be invented. Nothing here passes
      // `--state`, so this pins the whole chain: the harness sets `TMPDIR`, the mounted server reads it,
      // and the bytes are in the run.
      const statePath = join(r.session.runDir, "tmp", APP, "channel-state.json");
      const onDisk = JSON.parse(await Deno.readTextFile(statePath));
      assertEquals(onDisk, { count: 10, limit: 25, raises: 1 });
      // AND NOT A BYTE IN THE APP'S SOURCE DIRECTORY. Until 2026-09-24 the state file was written here, and
      // two such directories SHIP in this repo, so playing the example dirtied a git tree — papered over with
      // a `.gitignore` entry that this default replaces.
      const inSource = [];
      for await (const f of Deno.readDir(appDir)) inSource.push(f.name);
      assertEquals(
        inSource.sort(),
        ["app.js", "index.html", "rules.ts"],
        "the three files the agent wrote, and nothing generated among them",
      );
      // ONE WRITER IN THE APP DIRECTORY, and it is the channel. loomd used to write `state.json` here as it
      // refereed a board — two writers on one directory, which the old version of this block provoked on
      // purpose by sending a `move` frame while the channel was live. The referee is gone (`loomd/game.ts`,
      // deleted 2026-09-22) and since the scan went with `.player` on 2026-09-24 loomd does not read or
      // write this directory AT ALL; an unhandled event is RELAYED to the channel instead of answered here.
      const beforeMove = b.got.length;
      b.ws.send(JSON.stringify({ event: "move", data: { square: "B2" } }));
      // `move` was a RESERVED event name while loomd owned it; it is an ordinary unknown event now, which
      // the app’s own rules refuse. That the daemon does not answer it is the whole point.
      const relayed = await b.next(
        "the app’s rules to answer a formerly-reserved event",
        (f) => f.action === "error",
        beforeMove,
      );
      assert(
        String(b.got[relayed].frame.data.reason).includes("move"),
        "the RULES refused it, not loomd: " + JSON.stringify(b.got[relayed].frame),
      );
      assertEquals(
        await Deno.stat(join(appDir, "state.json")).then(() => true).catch(() => false),
        false,
        "loomd wrote no board file: nothing in this process knows what a board is any more",
      );
      assertEquals(
        JSON.parse(await Deno.readTextFile(statePath)),
        { count: 10, limit: 25, raises: 1 },
        "and the channel’s state is untouched by a frame it did not recognise",
      );

      // ── STEP 7: mount.del closes the player socket CLEANLY, and the browser is TOLD ──
      r.session.send("the human closed the tab: stop the app");
      await r.said("STEP7:");
      const left = await b.next("the farewell", (f) => f.action === "player_left", redraw);
      assert(
        String(b.got[left].frame.data.reason).includes("unmounted"),
        "the page must be told WHY: " + JSON.stringify(b.got[left].frame),
      );
      assertEquals(
        b.got[b.got.length - 1].frame.action,
        "player_left",
        "the farewell is the LAST thing the page hears",
      );
      // The BROWSER's socket stays open: it was told, not dropped. A page that is merely disconnected
      // is the panel-polling-a-401 defect; a page that is told can grey itself out and say so.
      assertEquals(b.closed, null, "the browser is TOLD, not cut off");
      assertEquals(r.session.mountedServers, []);
      // AND THE APP LEAVES THE STRIP, which is the change the scan's deletion made to this step: the app
      // exists exactly as long as its MCP (ruling 2), so stopping the server takes the tab with it and
      // `web.ts` folds the panel. It used to report `{player: false, viewers: 1}` — a tab with a viewer and
      // nothing behind it — because the DIRECTORY was still there to be scanned; that state is what the page
      // had to shout about, and it can no longer happen. The page still learns from the `player_left` frame
      // above, which is why being TOLD is asserted before this.
      let after = await r.tabs();
      await until(
        "the tab route to drop the app when its server stopped",
        async () => !(after = await r.tabs())[APP],
        () => JSON.stringify(after),
      );
      assertEquals(after, {}, "no tab may outlive the process behind it");
      // ITS BYTES GO TOO: a reload gets a 404 rather than a live-looking page with no channel.
      const reload = await authedFetch(
        "http://" + r.host + "/a/" + r.id + "/app/" + APP + "/",
        SCOPE,
      );
      assertEquals(reload.status, 404);
      await reload.body?.cancel();
      // CLEANLY, and driven by the UNMOUNT rather than by anything dying. The close CODE and REASON
      // (`{code: 1000, reason: "player unmounted"}`) are asserted in `tests/app_mcp_test.ts`, against a
      // fake route, because they are what the PLAYER's peer sees and loomd exposes them to no client at
      // all — the tab route can only say that the player is gone. What this end can add is WHY it went:
      // the server's own log, which a crash or a SIGKILL could not have written.
      const log = await Deno.readTextFile(
        join(r.rollout.tmpDir, "loom-app-mcp-" + APP + ".log"),
      );
      assert(
        /shutting down: the agent unmounted this app/.test(log),
        "the shutdown must be the unmount's, not a death: " + log.slice(-600),
      );
    },
  );
});

/**
 * A BROWSER LEAVES, A SECOND ONE ARRIVES, AND THE APP STILL WORKS — through real loomd.
 *
 * This is the test whose absence shipped bug 1. Everything about the departure was asserted (the agent is
 * notified, `loomd/serve.ts` closes the sockets that are left, `tests/app_route_test.ts` pins the clean
 * 1000) and nothing asserted the RETURN, so a channel that answered the notification by dying passed both
 * suites while the app was dead in the browser: a working-looking page whose clicks reached nobody, with
 * no socket left to tell the agent so. The human found it by closing Chrome four times.
 *
 * What makes it end-to-end rather than a unit case: the player socket here is closed by REAL loomd, for
 * the real reason, and the proof that the channel came back is the TAB ROUTE — `player: true` with
 * `viewers: 0`, read from the same peer set the broadcast uses. A fake route can show the reconnect; only
 * loomd can show that loomd admitted it.
 *
 * Four claims, and the agent is a real agent in all of them:
 *
 *   1. the last browser leaving wakes it with `app/idle` — BECAUSE THIS APP ASKED TO BE TOLD — saying the
 *      channel is STILL UP, and saying WHY in loomd's own words;
 *   2. it may LEAVE IT MOUNTED — `mount.del` is the only teardown, and a tool call still answers;
 *   3. the returning browser gets the state it left, and its clicks are still mechanical (no push);
 *   4. a decision from the SECOND browser still reaches the agent, and its answer still reaches the page.
 */
Deno.test("app e2e: a returning browser finds the app alive, and the agent can still answer it", async () => {
  await withRig(
    (c) => [
      // `writeApp(true)` — THE AGENT WRITES AN APP THAT ASKS TO BE TOLD. `notifications/app/idle` is opt-in
      // per app since 2026-09-24 and the shipped example declines it, so an app that wants the four claims
      // below has to say so in its rules. The test for an app that does NOT ask is the one after this.
      js(writeApp(true)),
      { final: "WRITTEN: the app directory is written" },
      js(startWorkerCode(c)),
      { final: "MOUNTED: the channel is up" },
      // WOKEN BY THE DEPARTURE ITSELF: no human message arrives between the tab closing and this turn.
      // The app stays mounted, which is the reasonable thing when the human is likely to come back —
      // and the tool call proves the agent still has a channel to ask.
      // A marker rather than the raw JSON: the transcript is itself JSON, so its inner quotes come back
      // escaped and a substring assertion on them reads as backslash soup.
      js(
        "const s = (await workers." + APP + ".state()).data;" +
          ' return "CHANNEL=" + s.live + " COUNT=" + s.state.count;',
      ),
      { final: "KEPT: nobody is watching, but I expect them back, so it stays mounted" },
      // WOKEN BY THE RETURNING BROWSER'S DECISION.
      js(
        "return JSON.stringify(await workers." + APP +
          '.send({ action: "raise_granted", data: { limit: 25 } }));',
      ),
      { final: "GRANTED: the app the human came back to still works" },
    ],
    async (r) => {
      await r.said("WRITTEN:");
      // Nothing to prepare: the credential arrives with the registration the mount makes, and there is no
      // file for this test to lay down. (It called `AppStore.ensurePlayer` here until 2026-09-24.)
      r.session.send("the human is looking at the tab: mount the channel");
      await r.said("MOUNTED:");
      let tabs = await r.tabs();
      await until(
        "the real route to admit the player",
        async () => (tabs = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(tabs),
      );

      // ── the FIRST browser uses the app and LEAVES ──
      const first = await r.browser();
      const hello = first.got.length;
      first.send("hello");
      await first.next(
        "the app's redraw",
        (f) => f.action === "state" && typeof f.data?.count === "number",
        hello,
      );
      for (let i = 1; i <= 3; i++) {
        const from = first.got.length;
        first.send("bump");
        await first.next("the redraw for bump " + i, (f) => f.data?.count === i, from);
      }
      // THE PANEL, SAYING WHY, exactly as `sayLeaving` does: the note is filed and ANSWERED before the frame
      // that holds the socket is torn down. That ordering is the whole reliability argument — a beacon sent
      // into a closing document races the browser, and one awaited loopback round trip does not.
      const noted = await r.leaving("switched");
      assertEquals(noted.status, 204, "the panel files its note and carries on");
      await first.close();

      // ── CLAIM 1: the agent is woken, and told the truth — the channel is still up ──
      await until("the departure to reach the agent", () => r.pushes().length > 0, () => r.saw());
      assertEquals(
        r.pushes().length,
        1,
        "one notification for one departure: " + r.pushes().join("\n"),
      );
      const note = r.pushes()[0];
      // The transcript is JSON, so its inner quotes are escaped: the verb is matched without them.
      for (const want of ["notifications/app/idle", "STILL UP", "stopWorker(", APP]) {
        assert(note.includes(want), "the notification must carry " + want + ": " + note);
      }
      // AND WHY, through the whole path: panel note -> loomd -> the player's close reason -> the app's
      // notification -> this agent's context. Nothing else in the chain can name a cause, and no other test
      // crosses all of it.
      assert(
        note.includes("the panel switched to another app"),
        "the agent must be told WHY, in loomd's words: " + note,
      );

      // ── THE PROOF THAT THE CHANNEL SURVIVED, from loomd itself: a player, no viewers ──
      let after = await r.tabs();
      await until(
        "the tab route to show a live player with nobody watching",
        async () => (after = await r.tabs())[APP]?.viewers === 0 && after[APP]?.player === true,
        () => JSON.stringify(after),
      );
      assertEquals(
        after[APP],
        { player: true, viewers: 0 },
        "a live channel with no viewers is the state bug 1 made impossible",
      );

      // ── CLAIM 2: the agent keeps it mounted, and its tools still answer ──
      await r.said("KEPT:");
      assertEquals(
        r.session.mountedServers,
        [APP],
        "the only teardown is mount.del, and it was not called",
      );
      assert(
        r.tail().includes("CHANNEL=true COUNT=3"),
        "the agent asked the channel itself: a live socket, still holding the state the browser left: " +
          r.tail(),
      );

      // ── CLAIM 3: the SECOND browser — the human who came back ──
      const second = await r.browser();
      const back = second.got.length;
      second.send("hello");
      const shown = await second.next(
        "the app's redraw for the returning page",
        (f) => f.action === "state" && typeof f.data?.count === "number",
        back,
      );
      assertEquals(
        second.got[shown].frame.data,
        { count: 3, limit: 10, raises: 0 },
        "the returning browser is shown the state the first one left",
      );
      const from = second.got.length;
      second.send("bump");
      await second.next("the returning browser's bump", (f) => f.data?.count === 4, from);
      // A grace window, then: a returning browser must not cost a model call either.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes().length,
        1,
        "the returning page's clicks are still MECHANICAL: " + r.pushes().join("\n"),
      );

      // ── CLAIM 4: a decision from the second browser still reaches the agent, and back ──
      const asked = second.got.length;
      second.send("raise", { to: 25, why: "the human came back with more rows" });
      await until(
        "the returning browser's decision to reach the agent",
        () => r.pushes().length > 1,
        () => r.saw(),
      );
      assert(r.pushes()[1].includes("notifications/app/event"), r.pushes()[1]);
      await r.said("GRANTED:");
      const yes = await second.next("the decision", (f) => f.action === "raise_granted", asked);
      assertEquals(second.got[yes].frame.data.limit, 25);
      await second.next(
        "the redraw that follows it",
        (f) => f.action === "state" && f.data?.limit === 25 && f.data?.count === 4,
        yes,
      );
    },
  );
});
/**
 * THE OPT-OUT, END TO END: the app as SHIPPED is never told that nobody is looking, and its owner spends
 * nothing on a human changing tabs.
 *
 * **This is the test for the design that replaced a debounce.** loomd's panel shows ONE app at a time, so a
 * switch between two app tabs closes the previous app's socket — and every close woke the owning agent.
 * Three reached one agent in one evening: a human reading files in the viewer while a sub-agent played a board
 * in another tab, each notification a turn spent to learn that somebody changed tabs. Xiaohu, 2026-09-24:
 * "the mcp can decide whether or not notification is needed for each loom app. I think this is a better
 * design than my debounce suggestion."
 *
 * So the cheapest possible mechanism: one optional export in an app's rules, absent meaning no. What makes
 * this end-to-end rather than a unit case is that NOTHING along the real path invents a notification — the
 * panel files a note, real loomd closes the player with it, the real channel server reads it and says nothing,
 * and a real agent's context does not grow. The note is deliberate: even a cause loomd CAN name is not a
 * reason to wake an app that did not ask.
 *
 * THE HALF THAT IS NOT OPT-IN, asserted here too, because "do not tell my agent" must not become "go away":
 * the channel dials back in, the tab route says so, and the state survives.
 */
Deno.test("app e2e: an app that does not ASK is never woken by a closed tab", async () => {
  await withRig(
    (c) => [
      // The SHIPPED example, unedited: it declares `notifyWhenIdle = false` and that is also the default.
      js(writeApp()),
      { final: "WRITTEN: the app directory is written" },
      js(startWorkerCode(c)),
      { final: "MOUNTED: the channel is up" },
      // THE ONLY WAY THIS AGENT FINDS OUT, and it is a tool call rather than a notification: `state` answers
      // whether the app asked, whether the channel is live, and what the rules hold.
      js(
        "const s = (await workers." + APP + ".state()).data;" +
          ' return "ASKS=" + s.notifyWhenIdle + " CHANNEL=" + s.live + " COUNT=" + s.state.count;',
      ),
      { final: "ASKED: I had to ask, because nothing woke me" },
    ],
    async (r) => {
      await r.said("WRITTEN:");
      r.session.send("the human is looking at the tab: mount the channel");
      await r.said("MOUNTED:");
      let tabs = await r.tabs();
      await until(
        "the real route to admit the player",
        async () => (tabs = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(tabs),
      );

      // ── a browser uses the app and switches to another one ──
      const b = await r.browser();
      const hello = b.got.length;
      b.send("hello");
      await b.next(
        "the app's redraw",
        (f) => f.action === "state" && typeof f.data?.count === "number",
        hello,
      );
      const from = b.got.length;
      b.send("bump");
      await b.next("the redraw for the bump", (f) => f.data?.count === 1, from);
      const contextBefore = r.root.transcript.length;
      assertEquals(r.pushes(), [], "nothing has woken it yet");
      // The panel files its note — a cause loomd CAN name — and the tab goes.
      assertEquals((await r.leaving("switched")).status, 204);
      await b.close();

      // ── THE CHANNEL CAME BACK, which is the half that is not opt-in ──
      let after = await r.tabs();
      await until(
        "the tab route to show a live player with nobody watching",
        async () => {
          after = await r.tabs();
          return after[APP]?.player === true && after[APP]?.viewers === 0;
        },
        () => JSON.stringify(after),
      );

      // ── AND NOBODY WAS WOKEN. A grace window, so this is an absence of PUSHES and not of time: the redial
      //    above is the event the unconditional code notified on, so by here it would have arrived.
      await new Promise((res) => setTimeout(res, 700));
      assertEquals(
        r.pushes(),
        [],
        "an app that did not ask must not cost its owner a turn for a closed tab: " + r.saw(),
      );
      assertEquals(
        r.root.transcript.length,
        contextBefore,
        "and the agent's context must not have grown by anything at all",
      );
      assertEquals(r.session.busy, false, "with no turn in flight");

      // ── SO THE AGENT HAS TO ASK, and the answer is the app's own declaration plus a live channel ──
      r.session.send("is anybody looking at the app?");
      await r.said("ASKED:");
      const said = r.saw();
      assert(
        said.includes("ASKS=false CHANNEL=true COUNT=1"),
        "state() must answer the question no notification asked: " + r.tail(),
      );
    },
  );
});

/**
 * THE DELEGATION CASE, which is what the design falls out into and what nothing tested until now: the
 * parent keeps its context for the task, and a SUB-AGENT owns the click-by-click loop.
 *
 * **The sub-agent here is real** — a real `AgentWorker`, a real repl of its own, a real
 * `startWorker.mcp` through the bridge with its OWN token — and what is asserted is the property that
 * makes delegation work: the server's FOLDER and its NOTIFICATIONS belong to the worker that mounted it,
 * not to the root. Both were wrong when this test was written (see `loom/session.ts`: the log folder and
 * the push target were both `#root`, documented as "there is no other agent to attribute it to"), so
 * this is the test that moved them.
 *
 * **What is NOT real is who says "spawn":** the test calls `rollout.spawn` rather than having the root's
 * repl call `startWorker.agent`. A scripted provider is ONE FLAT LIST shared by every agent
 * (`tests/run_layout_test.ts` names this trap), so the root's turn after a spawn would race the child's
 * first turn for the same entry — the child could take `{final}` and never mount at all. `rollout.spawn`
 * is the exact call `startWorker.agent` makes (`bridge.#spawn` -> `host.spawn`), and everything AFTER the
 * spawn — the mount, the notification, the answer — is the real path, which is what this test is about.
 * The root therefore parks on its first step and wants nothing while the child works.
 */
Deno.test("app e2e: a SUB-AGENT owns the app, and the CHILD is the one woken", async () => {
  await withRig(
    (c) => [
      { final: "IDLE: the app belongs to a sub-agent" },
      // Every step below is the CHILD's, except the two the root spends waking on its handoffs.
      js(startWorkerCode(c)),
      { final: "CHILD: the channel is mounted" },
      { final: "ROOT: my child has the app" },
      js(
        "return JSON.stringify(await workers." + APP +
          '.send({ action: "raise_granted", data: { limit: 30 } }));',
      ),
      { final: "CHILD: the raise is granted" },
      { final: "ROOT: my child answered it" },
    ],
    async (r) => {
      await r.said("IDLE:");
      // The app's FILES, prepared here: step 1 is proved above, and what this test is about starts at the
      // mount. No credential to lay down — the child's own registration mints one.
      const dir = join(r.dir, ".loom", "apps", APP);
      await Deno.mkdir(dir, { recursive: true });
      for (const file of ["index.html", "app.js", "rules.ts"]) {
        await Deno.copyFile(join(EXAMPLE, file), join(dir, file));
      }
      // THE SERVED ID CARRIES THE AGENT when the owner is not the root (`registered.ts` `servedId`, ruling
      // 4): two agents may register `tally` and neither may answer with the other's bytes. So the browser
      // below opens `tally@appkid`, which is also the only address at which this app exists.
      const served = APP + "@appkid";

      const kid = await r.rollout.spawn({
        kind: "agent",
        name: "appkid",
        dir: ".",
        task: "own the " + APP + " app: mount its channel and answer the decisions it asks for",
      }, r.root) as AgentWorker;
      await r.said("CHILD: the channel is mounted", kid);

      // ITS OWN FOLDER, where the run layout already puts a sub-agent's things.
      const kidMcp = join(kid.logDir, "mcp", APP);
      assert(
        (await Deno.stat(kidMcp)).isDirectory,
        "the server's folder must be the child's: " + kidMcp,
      );
      await assertRejects(
        () => Deno.stat(join(r.root.logDir, "mcp", APP)),
        Deno.errors.NotFound,
        undefined,
        "and must NOT be the root's — a delegated app that logs into its parent's folder is a parent " +
          "that has not really delegated",
      );
      // The root's own wake, spent before the browser arrives so no step is in flight when it does.
      await r.said("ROOT: my child has the app");

      const b = await r.browser(served);
      const hello = b.got.length;
      b.send("hello");
      await b.next(
        "the app's redraw",
        (f) => f.action === "state" && typeof f.data?.count === "number",
        hello,
      );
      // AND THE BARE NAME IS NOT AN ADDRESS: the root registered nothing, so `tally` is a 404 even while
      // `tally@appkid` serves. MUTANT: a single key for both agents answers this with the child's page.
      const bare = await authedFetch(
        "http://" + r.host + "/a/" + r.id + "/app/" + APP + "/",
        SCOPE,
      );
      assertEquals(bare.status, 404, "the root's bare name is nobody's app here");
      await bare.body?.cancel();

      const asked = b.got.length;
      b.send("raise", { to: 30, why: "the sub-agent is the one holding this app" });
      await until(
        "the decision to reach the CHILD",
        () => r.pushes(kid).length > 0,
        () => r.tail(kid),
      );
      assert(
        r.pushes(kid)[0].includes("notifications/app/event"),
        "and it must carry the question: " + r.pushes(kid)[0],
      );
      // A grace window, then the assertion that makes this a delegation test rather than a mount test.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "the PARENT must not be woken by its child's app: " + r.tail(),
      );

      // ...and the child can answer it, so a delegated app is a whole app.
      await r.said("CHILD: the raise is granted", kid);
      const yes = await b.next("the child's decision", (f) => f.action === "raise_granted", asked);
      assertEquals(b.got[yes].frame.data.limit, 30);
      const redraw = await b.next(
        "the redraw that follows it",
        (f) => f.action === "state" && f.data?.limit === 30,
        yes,
      );
      assertEquals(b.got[redraw].frame.data, { count: 0, limit: 30, raises: 1 });
    },
    "hand the tally app to a sub-agent and keep your own context for the task",
  );
});
