import { assert, assertEquals, assertRejects } from "@std/assert";
import { until } from "./poll.ts";
import { fromFileUrl, join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { Session } from "../loom/session.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import type { AgentWorker } from "../loom/worker/agent.ts";
import { AUTH, authedFetch } from "./authed.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

// **`pageToken` IS DELETED** (card t20261024-022904-fb60): a page is admitted by the session cookie and
// there is nothing spliced into an app's bytes to read out of it.

/**
 * THE END-TO-END TEST FOR LOOM APPS — both halves, no fakes.
 *
 * `tests/app_mcp_test.ts` proves the channel server against a FAKE loombot route, and
 * `tests/app_route_test.ts` proves the route against a fake player (a bare socket that answers nothing).
 * Everything about loom apps was tested in halves. This is the file that says the halves MEET, and it
 * replaces nothing: each half's own suite is still where a fault in that half is localised.
 *
 * What is real here, and why each one had to be:
 *
 *   `serveRegistry` with a real token, a real workspace, a real session cookie   the route, not a mimic
 *   a session opened THROUGH THE REGISTRY, so its bridge carries loombot's app layer   registration, not a mimic
 *   `startWorker.mcp(...)` from repl code inside a turn                             "the agent starts it" is half the claim
 *   a Deno WebSocket carrying the session cookie                                 the browser, with no browser
 *   the real `?player` verification, constant-time, above the auth guard         a wrong token is a plain 401
 *
 * THE SEVEN STEPS (`tracking:loom-apps-as-mcp`, last section; step 1 rewritten 2026-09-24 when the scan
 * was deleted — `tracking:apps-register-themselves`):
 *
 *   1. an agent WRITES the app's files and the SERVER hands them to loombot; no directory is scanned and no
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
 *   A BROWSER LEAVES AND ANOTHER ARRIVES   the third test below. loombot closes the player socket when the
 *                                          last browser goes, and the channel now dials back in, so the
 *                                          human who comes back finds the app they left — and the agent
 *                                          still has a socket to be told about it on. The old behaviour
 *                                          passed every other assertion in both suites.
 *   TWO WRITERS ON ONE FILE                it had them: loombot refereed a board into `<app>/state.json`
 *                                          while the channel held its own state, and step 6 below
 *                                          provoked both at once. The referee moved out to a library
 *                                          example on 2026-09-22, so what that block asserts now is the
 *                                          absence: loombot writes no state at all, and a `move` frame is
 *                                          RELAYED to the app’s own rules.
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
 * The SCOPE these servers run in. Since 2026-09-23 a loombot is a daemon for one folder: `serveRegistry`
 * takes it, the picker is confined to it, and the session cookie’s NAME carries a hash of it so two
 * instances on one host cannot overwrite each other’s sessions (loombot/auth.ts `cookieName`).
 *
 * A FIXED string rather than the per-call temp root: this rig registers its workspace through `Registry`
 * and never reaches the picker, so the scope is here only to name the cookie, and one constant is what the
 * client and the server have to share.
 */
const SCOPE = "/app-e2e-test";
const APP = "tally";
/** The SYSTEM library entry: its server is what the agent mounts, its example is what the agent copies. */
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

/**
 * A PAGE, with no browser and no socket. `got` is every ANSWER it received, with when it arrived — which is
 * every frame a page can see now, since an app pushes nothing at it. `send` is a click (fire and forget),
 * `ask` waits, and `next` is "wait until an answer matching this has arrived" for the ones a test does not
 * want to await inline.
 */
interface Browser {
  /** Every frame, with when it arrived — step 4 is a claim about milliseconds. */
  got: { frame: Frame; at: number }[];
  send(event: string, data?: Record<string, unknown>): void;
  ask(event: string, data?: Record<string, unknown>): Promise<Frame>;
  /** The index of the first frame at or after `from` that matches. */
  next(what: string, pred: (f: Frame) => boolean, from?: number): Promise<number>;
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
  /** `GET /session/<id>/apps` — the tab strip, keyed by app name. */
  tabs(): Promise<Record<string, { player: boolean }>>;
  /** Wait for a turn to end with this text. */
  said(text: string, who?: AgentWorker): Promise<void>;
  saw(who?: AgentWorker): string;
  /** The last few messages, short enough to read in a failure. */
  tail(who?: AgentWorker): string;
  /** Every MCP push that reached an agent's context — what "the agent was woken" MEANS. */
  pushes(who?: AgentWorker): string[];
  rollout: Session["rollout"];
}

/** Everything real, stood up once: loombot, a workspace, a session whose turns are scripted. */
async function withRig(
  script: (c: { port: number; id: string; dir: string }) => Step[],
  fn: (r: Rig) => Promise<void>,
  task = "own the tally app",
): Promise<void> {
  const root = await scratchDir("loom-app-e2e-");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const dir = join(root, "workspace");
  await Deno.mkdir(dir, { recursive: true });
  const scriptFile = join(root, "script.json");
  // **THE SESSION IS OPENED THROUGH THE REGISTRY, which is what installs loombot's app layer on its bridge.**
  // Built by hand with `Session.open` — as this rig did until 2026-09-24 — it has no layer, and the mount
  // below dies with `NO_APP_LAYER` because there is nobody to register with. That is the one structural
  // change the scan's deletion forced on this file: registration is now the only way an app exists, so the
  // rig has to be the shape loombot really uses (`tests/app_register_test.ts` asserts the layerless refusal).
  const registry = new Registry({
    home,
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
      const res = await authedFetch("http://" + host + "/session/" + id + "/apps", SCOPE);
      const body = await res.json() as {
        apps: { name: string; player: boolean }[];
      };
      return Object.fromEntries(
        body.apps.map((a) => [a.name, { player: a.player }]),
      );
    },
    // **`leaving` IS DELETED WITH THE ROUTE** (card t20261024-022904-fb60): the panel filed a note so a
    // departure could be labelled, a page has no socket, and there is no departure to label.
    browser: (appId = APP) => {
      // A PAGE IS ONE `fetch` (card t20261024-022904-fb60): `POST __event` under the app's own address,
      // carried by the session cookie every request from a browser carries. No token, no `?cred`, no socket
      // — and what the answer is, is the frame the page draws.
      //
      // `got` IS STILL THE FIXTURE'S LEDGER AND IT IS STILL HONEST: every frame a page receives is the
      // answer to a request it made, so recording each answer is recording everything the page saw. `send`
      // is the fire-and-forget half (a click), `next` waits for an answer that matches, and the timestamp is
      // when it ARRIVED — which is what the latency claim reads.
      const base = "http://" + host + "/session/" + id + "/app/" + encodeURIComponent(appId);
      const askIt = async (event: string, data: Record<string, unknown> = {}) => {
        const res = await authedFetch(base + "/__event", SCOPE, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event, data: { ...data, page: "pg-test" } }),
        });
        const body = res.status === 200 ? await res.json() as Frame : {
          action: "unreachable",
          data: { reason: ((await res.json().catch(() => ({}))) as Frame).reason ?? res.status },
        };
        b.got.push({ frame: body as Frame, at: Date.now() });
        return body as Frame;
      };
      const b: Browser = {
        got: [],
        send: (event, data = {}) => void askIt(event, data),
        ask: (event, data = {}) => askIt(event, data),
        next: async (what, pred, from = 0) => {
          const find = () => b.got.findIndex((g, i) => i >= from && pred(g.frame));
          await until(
            "the page to receive " + what,
            () => find() >= 0,
            () => JSON.stringify(b.got.slice(from)),
          );
          return find();
        },
      };
      opens.push(b);
      return Promise.resolve(b);
    },
  };
  try {
    await fn(r);
  } finally {
    // THE PAGES ARE NOT CLOSED: there is nothing to close (card t20261024-022904-fb60). A page is a request
    // that has already been answered by the time a test returns.
    await registry.close(id).catch(() => {});
    await server.shutdown();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/**
 * The code the agent runs to write its app's files: three of them, with ordinary file writes.
 *
 * It still writes them into `.loom/apps/<name>`, and that is now a CHOICE rather than a contract: the
 * directory is a fine place to keep an app's source and loombot stopped looking in it on 2026-09-24. What
 * makes these bytes reachable is the server handing them over at startup (`--dir`, below).
 */
function writeApp(): string {
  return [
    'const dir = ".loom/apps/' + APP + '";',
    "await Deno.mkdir(dir, { recursive: true });",
    // THE EXAMPLE'S HAND-WRITTEN HALF IS `src/` AND ITS RULES SIT AT THE TOP (card t20261109-233649-9f35): a
    // page, a script and a sheet an app OWNS, and the channel's code beside them — what an agent writes.
    'for (const f of ["src/index.html", "src/app.js", "src/tally.css", "rules.ts"]) {',
    '  await Deno.copyFile("' + EXAMPLE + '/" + f, dir + "/" + f.replace("src/", ""));',
    "}",
    // A COPY OF THE SHIPPED EXAMPLE, UNEDITED. Until 2026-10-20 this took an `asks` flag and rewrote the
    // example's `notifyWhenIdle` line, so one test could drive an app that ASKED to be told nobody was
    // looking. That notice was deleted (no shipped app ever asked for one) and with it the only reason a
    // test ever edited these bytes before mounting them.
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

Deno.test("app e2e: the agent writes it, mounts it, and a real browser plays it through real loombot", async () => {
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
          '.verdict({ outcome: "granted", limit: 25 }));',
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
        r.saw().includes("app.js,index.html,rules.ts,tally.css"),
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
      // FOUR tools — the fixed three, plus the decision tool the shipped example's rules declare — read
      // off the mount report, which also proves the agent was told what each TAKES at the moment it
      // mounted the channel. The fixed set was two until 2026-09-24, when `publish` arrived with
      // registration (`tracking:apps-register-themselves`, ruling 3); it was three until 2026-10-24
      // (card t20261024-055349-6a18), when the tally's answer stopped being taught as a generic `send` —
      // whose frame reaches no page — and became the app's own verb with a reply.
      assert(
        r.tail().includes("workers.tally: 4 tools") &&
          r.tail().includes("tally.send({ action, data? })"),
        "four tools, the app's own decision tool among them: " + r.tail(),
      );
      // The verdict tool's own signature is past the report's tail cap (the fixed three's blocks come
      // first); what the agent reads when it is WOKEN is the notification below naming the tool, and the
      // schema is pinned verbatim in `tests/app_mcp_test.ts`.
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
        { player: true },
        "the app's own server is the one participant on its channel",
      );
      // AND THE CREDENTIAL IT PLAYED WITH IS STILL ON NOBODY'S DISK. Asserted AFTER the socket was admitted,
      // not just after the files were written: loombot minted it into memory and handed it back over the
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
      // NOTHING ARRIVES UNASKED. loombot greeted every socket with the built-in referee's board until the
      // referee moved out (2026-09-22); it holds no app state now, so the first frame a page ever sees is
      // the answer to its own `hello` — which is what the next three lines assert.
      // NOTHING ARRIVES UNASKED, and this is the whole of the new transport: the page asks and the answer IS
      // the redraw. A page that drew something nobody asked for would be a daemon inventing state; a page
      // that never heard back would sit there looking alive.
      const hi = await b.ask("hello");
      assertEquals(hi.action, "state");
      assertEquals(hi.data, { count: 0, limit: 10, raises: 0 });
      // **AND THE TAB ROUTE NO LONGER COUNTS A BROWSER** (card t20261024-022904-fb60): there is no page
      // socket to count, so `viewers` is gone from the projection rather than left at 0 for ever.
      assertEquals(
        (await r.tabs())[APP],
        { player: true },
        "the channel is up, and that is the fact",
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
          // THE APP'S OWN TOOL, since its rules declare one — the notification is where an agent learns
          // how to answer, so this is the assertion that keeps the teaching true.
          "workers." + APP + ".verdict",
          "that tool's ERROR",
        ]
      ) {
        assert(note.includes(want), "the notification must carry " + want + ": " + note);
      }

      // ── STEP 6: the agent's tool folds the decision into STATE, and the page READS it ──
      await r.said("STEP6:");
      // **A DECISION IS NOT ANSWERABLE IN A REQUEST** (README.md; `channel.ts` `APP_CALL_MS`), and this is
      // what that looks like from a page: `raise` was TAKEN and answered `ack` — the app had nothing to say
      // yet, because its rule handed the question to the agent. What reaches the page is the agent's
      // `verdict` call, folded by the app's own rules, and the one way a page sees new state now is to READ
      // it: the granted limit arrives in the frame this page draws, where `raise_granted` used to arrive as
      // a frame pushed at it. Two frames became one read, and the number on the page is the same number.
      assertEquals(
        b.got[asked].frame.action,
        "ack",
        "taken, and nothing to add until the agent decides: " + JSON.stringify(b.got[asked].frame),
      );
      const redraw = await b.ask("hello");
      assertEquals(redraw.action, "state");
      assertEquals(redraw.data, { count: 10, limit: 25, raises: 1, verdict: "granted" });
      // ...and the CHANNEL agrees with the page, which is what `rules.action` is for. The file is the
      // channel's OWN: loombot owned `state.json` in every app directory while it refereed a board ("the
      // board, written ONLY by loombot"), and the two of them sharing it is bug 2.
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
      assertEquals(onDisk, { count: 10, limit: 25, raises: 1, verdict: "granted" });
      // AND NOT A BYTE IN THE APP'S SOURCE DIRECTORY. Until 2026-09-24 the state file was written here, and
      // two such directories SHIP in this repo, so playing the example dirtied a git tree — papered over with
      // a `.gitignore` entry that this default replaces.
      const inSource = [];
      for await (const f of Deno.readDir(appDir)) inSource.push(f.name);
      assertEquals(
        inSource.sort(),
        ["app.js", "index.html", "rules.ts", "tally.css"],
        "the three files the agent wrote, and nothing generated among them",
      );
      // ONE WRITER IN THE APP DIRECTORY, and it is the channel. loombot used to write `state.json` here as it
      // refereed a board — two writers on one directory, which the old version of this block provoked on
      // purpose by sending a `move` frame while the channel was live. The referee is gone (`loombot/game.ts`,
      // deleted 2026-09-22) and since the scan went with `.player` on 2026-09-24 loombot does not read or
      // write this directory AT ALL; an unhandled event is RELAYED to the channel instead of answered here.
      const beforeMove = b.got.length;
      b.send("move", { square: "B2" });
      // `move` was a RESERVED event name while loombot owned it; it is an ordinary unknown event now, which
      // the app’s own rules refuse. That the daemon does not answer it is the whole point.
      const relayed = await b.next(
        "the app’s rules to answer a formerly-reserved event",
        (f) => f.action === "error",
        beforeMove,
      );
      assert(
        String(b.got[relayed].frame.data.reason).includes("move"),
        "the RULES refused it, not loombot: " + JSON.stringify(b.got[relayed].frame),
      );
      assertEquals(
        await Deno.stat(join(appDir, "state.json")).then(() => true).catch(() => false),
        false,
        "loombot wrote no board file: nothing in this process knows what a board is any more",
      );
      assertEquals(
        JSON.parse(await Deno.readTextFile(statePath)),
        { count: 10, limit: 25, raises: 1, verdict: "granted" },
        "and the channel’s state is untouched by a frame it did not recognise",
      );

      // ── STEP 7: stopWorker takes the app away, and the PAGE FINDS OUT BY ASKING ──
      r.session.send("the human closed the tab: stop the app");
      await r.said("STEP7:");
      // **THE FAREWELL IS NOT A FRAME ANY MORE, AND ITS REASON IS THE ONE SENTENCE THIS STEP LOSES** (card
      // t20261024-022904-fb60). `player_left` was written to the page's socket by the channel as it went; a
      // page has no socket, so what a page meets is a request that cannot be answered — a 503 carrying
      // loombot's own words (`app_channel.ts` `appCall`), which is exactly the "the app is not answering" line
      // every page in this library draws. "unmounted" never reaches a page now. What survives is the claim
      // the old assertion was making: the page is TOLD, at once, and not left waiting.
      const left = await b.ask("hello");
      assertEquals(left.action, "unreachable", "a page is told, not left waiting");
      // AND WHAT IT IS TOLD IS THAT THERE IS NOTHING THERE. The app left the registry with its server, so
      // the answer is the route's own 404 rather than the channel's 503 — the page draws the same sentence
      // for either, which is why the assertion is about the page being told AT ALL.
      // AND THAT WAS A SENTENCE TO THE PAGE, which is the claim the old "the socket stays open" made: a page
      // that is merely disconnected is the panel-polling-a-401 defect, while a page that is TOLD can grey
      // itself out and say so. `player_left` reached this page as the answer to its own request; the
      // assertion above is that answer arriving — nothing was cut off, because there is nothing to cut.
      assertEquals(r.session.mountedServers, []);
      // AND THE APP LEAVES THE STRIP, which is the change the scan's deletion made to this step: the app
      // exists exactly as long as its MCP (ruling 2), so stopping the server takes the tab with it and
      // `web.ts` folds the panel. It used to report `{player: false, viewers: 1}` — a tab with a viewer and
      // nothing behind it — because the DIRECTORY was still there to be scanned; that state is what the page
      // had to shout about, and it can no longer happen. The page still learns from the `player_left` answer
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
        "http://" + r.host + "/session/" + r.id + "/app/" + APP + "/",
        SCOPE,
      );
      assertEquals(reload.status, 404);
      await reload.body?.cancel();
      // CLEANLY, and driven by the UNMOUNT rather than by anything dying. The close CODE and REASON
      // (`{code: 1000, reason: "player unmounted"}`) are asserted in `tests/app_mcp_test.ts`, against a
      // fake route, because they are what the PLAYER's peer sees and loombot exposes them to no client at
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
 * A BROWSER LEAVES, A SECOND ONE ARRIVES, AND THE APP STILL WORKS — through real loombot.
 *
 * This is the test whose absence shipped bug 1. Everything about the departure was asserted (the sockets
 * loombot closes, the clean 1000, the `reason`) and nothing asserted the RETURN, so a channel that answered
 * the departure by dying passed both suites while the app was dead in the browser: a working-looking page
 * whose clicks reached nobody, with no socket left to tell the agent so. The human found it by closing
 * Chrome four times.
 *
 * What makes it end-to-end rather than a unit case: the player socket here is closed by REAL loombot, for
 * the real reason, and the proof that the channel came back is the TAB ROUTE — `player: true` with
 * `player: true`, read from the same peer set the queue sends on. A fake route can show the reconnect; only
 * loombot can show that loombot admitted it. (`viewers: 0` used to be the second half of that sentence; there
 * is no browser to count since 2026-10-24 — card t20261024-022904-fb60.)
 *
 * Four claims, and the agent is a real agent in all of them:
 *
 *   1. the departure PUSHES NOTHING AT IT — the notice that used to is deleted (2026-10-20, and no shipped
 *      app had ever asked for it) — while the channel stays up and says so to loombot;
 *   2. it may LEAVE THE APP MOUNTED — `stopWorker` is the only teardown, and a tool call still answers;
 *   3. the returning browser gets the state it left, and its clicks are still mechanical (no push);
 *   4. a decision from the SECOND browser still reaches the agent, and its answer still reaches the page.
 */
Deno.test("app e2e: a returning browser finds the app alive, and the agent can still answer it", async () => {
  await withRig(
    (c) => [
      // THE AGENT WRITES THE SHIPPED EXAMPLE, UNEDITED — there is no opt-in to flip: a departure notice is
      // not offered at all, because no shipped app ever asked for one.
      js(writeApp()),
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
          '.verdict({ outcome: "granted", limit: 25 }));',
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
      // **THE PANEL'S NOTE IS DELETED WITH THE ROUTE IT POSTED TO** (card t20261024-022904-fb60), and so is
      // "the browser leaves": there is no page socket to close, so a page that goes away is a page that
      // stops asking. What the departure claim survives AS is the rest of this test — the channel is still
      // up, nothing was pushed, and the browser that comes back gets the state it left.

      // ── CLAIM 1: THE CHANNEL SURVIVED, and loombot itself is what says so: a player, no viewers ──
      let after = await r.tabs();
      await until(
        "the tab route to show the channel still up",
        async () => (after = await r.tabs())[APP]?.player === true,
        () => JSON.stringify(after),
      );
      assertEquals(
        after[APP],
        { player: true },
        "a live channel is the state bug 1 made impossible — and there is no browser count beside it",
      );
      // ── AND NOBODY WAS WOKEN. The redial above is the event an unconditional notice fired on, so by the
      //    time this window closes it would have arrived: this is an absence of PUSHES, not of time.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(r.pushes(), [], "a closed tab must not cost the agent a turn: " + r.saw());

      // ── CLAIM 2: the agent keeps it mounted, and its tools still answer ──
      //
      // AND IT HAS TO BE ASKED. Nothing woke it when the browser left, so the way it learns that the human
      // is gone is the tool call below — `state()` answers `watching`, which is what the deleted notice
      // used to push at it.
      r.session.send("I have closed the app's tab for now: is it still there?");
      await r.said("KEPT:");
      assertEquals(
        r.session.mountedServers,
        [APP],
        "the only teardown is stopWorker, and it was not called",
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
      // A grace window, then: a returning browser must not cost a model call either — and with the departure
      // notice gone, this agent's context has been touched by nothing at all so far.
      await new Promise((res) => setTimeout(res, 500));
      assertEquals(
        r.pushes(),
        [],
        "the returning page's clicks are still MECHANICAL: " + r.pushes().join("\n"),
      );

      // ── CLAIM 4: a decision from the second browser still reaches the agent, and back ──
      const asked = second.got.length;
      second.send("raise", { to: 25, why: "the human came back with more rows" });
      await until(
        "the returning browser's decision to reach the agent",
        () => r.pushes().length > 0,
        () => r.saw(),
      );
      assert(r.pushes()[0].includes("notifications/app/event"), r.pushes()[0]);
      await r.said("GRANTED:");
      // TAKEN AND ACKNOWLEDGED, then READ — the shape a decision has for a page now (card
      // t20261024-022904-fb60): `raise` is answered `ack`, the agent's `verdict` call folds the limit and
      // the outcome into state, and the page draws the state it asked for. The limit a person reads is the
      // same number either way, and the verdict line names the outcome it came from.
      assertEquals(
        second.got[asked].frame.action,
        "ack",
        "taken, and nothing to add until the agent decides",
      );
      const redraw = await second.ask("hello");
      assertEquals(redraw.action, "state");
      assertEquals(redraw.data, { count: 4, limit: 25, raises: 1, verdict: "granted" });
    },
  );
});
/**
 * NO NOTICE ON A DEPARTURE, END TO END: nothing is pushed at the agent when the last browser leaves, and
 * its context does not grow by anything at all.
 *
 * **This is the test for the design that replaced a debounce — and then the notice.** loombot's panel shows
 * ONE app at a time, so a switch between two app tabs closes the previous app's socket, and every close
 * woke the owning agent. Three reached one agent in one evening: a human reading files in the viewer
 * while a sub-agent played a board in another tab, each notification a turn spent to learn that somebody
 * changed tabs. Xiaohu, 2026-09-24: "the mcp can decide whether or not notification is needed for each
 * loom app. I think this is a better design than my debounce suggestion." The opt-in that answered it was
 * deleted outright on 2026-10-20, once it was measured that no shipped app had ever turned it on.
 *
 * What makes this end-to-end rather than a unit case is that NOTHING along the real path invents a
 * notification — the panel files a note, real loombot closes the player with it, the real channel server
 * reads it and says nothing, and a real agent's context does not grow.
 *
 * THE HALF THAT IS NOT OPTIONAL, asserted here too, because "do not tell my agent" must not become "go
 * away": the channel dials back in, the tab route says so, and the state survives.
 */
Deno.test("app e2e: an app that does not ASK is never woken by a closed tab", async () => {
  await withRig(
    (c) => [
      // The SHIPPED example, unedited — and there is nothing left to declare: a departure is not announced
      // to anybody, by any app.
      js(writeApp()),
      { final: "WRITTEN: the app directory is written" },
      js(startWorkerCode(c)),
      { final: "MOUNTED: the channel is up" },
      // THE ONLY WAY THIS AGENT FINDS OUT, and it is a tool call rather than a notification: `state` answers
      // whether anyone is WATCHING, whether the channel is live, and what the rules hold.
      js(
        "const s = (await workers." + APP + ".state()).data;" +
          ' return "WATCHING=" + s.watching + " CHANNEL=" + s.live + " COUNT=" + s.state.count;',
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
      // The panel files its note — a cause loombot CAN name — and the tab goes.
      // (the panel's leaving note is deleted with its route — see the test above, and a page that goes away
      // is a page that stops asking: there is no socket left to close)

      // ── THE CHANNEL CAME BACK, which is the half that is not opt-in ──
      let after = await r.tabs();
      await until(
        "the tab route to show the channel still up",
        async () => {
          after = await r.tabs();
          return after[APP]?.player === true;
        },
        () => JSON.stringify(after),
      );
      assertEquals(
        after[APP],
        { player: true },
        "and there is no browser count beside it any more",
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

      // ── SO THE AGENT HAS TO ASK, and the answer is whether anyone is watching plus a live channel ──
      r.session.send("is anybody looking at the app?");
      await r.said("ASKED:");
      const said = r.saw();
      // **AND `WATCHING` IS NO LONGER SOMETHING THIS PROCESS CAN TELL IT.** It went false when loombot closed
      // the player socket because the last browser left; there are no browser sockets, so there is no last
      // one and no close (card t20261024-022904-fb60). What the field still means is what it says — a page
      // HAS spoken to this app — and it answers TRUE for ever after the first one. The half that is gone is
      // named here rather than asserted as if it were there.
      assert(
        said.includes("WATCHING=true CHANNEL=true COUNT=1"),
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
          '.verdict({ outcome: "granted", limit: 30 }));',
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
      for (const file of ["src/index.html", "src/app.js", "src/tally.css", "rules.ts"]) {
        await Deno.copyFile(join(EXAMPLE, file), join(dir, file.replace("src/", "")));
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
        "http://" + r.host + "/session/" + r.id + "/app/" + APP + "/",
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
      // THE SAME SHAPE AS THE ROOT'S: `raise` is answered `ack`, the child's `verdict` call folds the limit
      // and the outcome into state, and the page READS the state it is now in (card t20261024-022904-fb60).
      assertEquals(
        b.got[asked].frame.action,
        "ack",
        "taken, and nothing to add until the child decides: " + JSON.stringify(b.got[asked].frame),
      );
      const redraw = await b.ask("hello");
      assertEquals(redraw.action, "state");
      assertEquals(redraw.data, { count: 0, limit: 30, raises: 1, verdict: "granted" });
    },
    "hand the tally app to a sub-agent and keep your own context for the task",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
