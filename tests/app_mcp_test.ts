import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { opened } from "./authed.ts";
import { fromFileUrl } from "@std/path";
import { sleep, until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * `loom/library/building-a-loom-app/app_mcp.ts`: the MCP server that IS a loom app's channel.
 *
 * **What this proves, and step 1 is the one that matters:**
 *
 *   1. a MECHANICAL event is answered by the SERVER — no notification is written at all, and the page has
 *      its answer in milliseconds. This is the difference between an app and a chat box with a picture of
 *      an app, and it is the step a test can assert but a demo cannot: a demo of a fast app and a demo of
 *      a slow one differ only in how long you wait, while "zero notifications" is a fact.
 *   2. a DECISION event becomes a notification, which is the one path from this process to a model;
 *   3. the agent's `send` tool call reaches the browser (and its rules fold it into state, so the page
 *      and the channel cannot then disagree about what was decided);
 *   4. the last browser leaving is a notification too — AND the channel stays up, so the browser that
 *      comes back finds a live app rather than a picture of one (the returning-browser test);
 *   5. closing the server — what `stopWorker` does — closes the socket AND tells the page first;
 *   6. the state file is the channel's own, not the `state.json` loombot once owned while it refereed.
 *
 * ## WHY THERE IS A FAKE loombot HERE, and when it can go
 *
 * `fakeRoute` below is a `Deno.serve` that mimics `POST /app/register` on the bridge and
 * `GET /session/<id>/app/<name>/ws`: it hands back a socket and a credential, checks `?player` against that
 * credential, and broadcasts browser->player and player->browser.
 * **The real route's `?player` verification is the OTHER HALF of this feature** and was being written in
 * parallel (`tracking:loom-apps-as-mcp`, piece 1); depending on it landing would have
 * made this suite wait on someone else's commit. When the real route verifies `?player`, delete the fake
 * and point these tests at `serveRegistry` — the contract they assume is exactly the four lines in that
 * doc, so nothing else here should need to change.
 *
 * **THE REAL ROUTE IS NOW TESTED, and this file still earns its place.** `tests/app_e2e_test.ts` runs this
 * server against `serveRegistry` — real `?player` verification, real broadcast, mounted by a real agent
 * with `startWorker.mcp` — so the "delete the fake" note above is answered: what stays here is what the
 * real route cannot show. The close CODE AND REASON below is the example. loombot tells no client how a
 * peer's socket ended, so only a route you control can tell a clean 1000 from a process that vanished,
 * and that distinction is what this server's reconnect logic turns on.
 *
 * The fake is deliberately NOT a copy of loombot: its token compare is ordinary `===`, because the real
 * one's constant-time compare is a property of the real route and claiming to test it here would be a
 * lie. What the fake must get right is the SHAPE — who hears what, and that the last browser leaving
 * closes the player socket (`loombot/serve.ts`: "no viewers left").
 *
 * Deno's `WebSocket` takes headers (see `tests/authed.ts`), so no browser and no proxy is needed for any
 * of this; the player socket needs no cookie at all, which is the point of the player credential.
 */

const APP_MCP = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/app_mcp.ts", import.meta.url),
);
/** The SHIPPED example app's rules, copied into each temp app directory, so the example cannot rot. */
const EXAMPLE_RULES = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/example/rules.ts", import.meta.url),
);
/**
 * The BOARD example's rules — the app that DECLARES its own tool (`move`). The rig copies them the same
 * way, so the tool tests run against the rules an actual app ships rather than a fixture that only the
 * test can see.
 */
const TTT_RULES = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/example-ttt/rules.ts", import.meta.url),
);
const APP = "tally";

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;

/** Poll a predicate to a deadline. Bounded, because a refused handshake looks exactly like a slow one. */
// `until` is shared — tests/poll.ts. Five files carried a copy of this loop; the differences between
// them were the timeout, the interval, and whether `detail()` could be async.

interface Route {
  port: number;
  /** Every socket loombot would call a BROWSER. */
  browsers: Set<WebSocket>;
  players: Set<WebSocket>;
  /**
   * How each player socket CLOSED, in order.
   *
   * The code is not a detail: a clean 1000 with a reason is a player that shut down on purpose, and 1006
   * is a process that vanished. app_mcp's own reconnect logic still turns on that distinction — a 1000 is
   * "the last browser left", which it answers by notifying the agent and DIALLING STRAIGHT BACK IN, while
   * anything else is loombot going away and gets bounded backoff. Recording the closes is also the only way
   * to tell a socket CLOSED from a socket dropped when the process exited.
   */
  playerCloses: { code: number; reason: string }[];
  /**
   * What the route says when it closes the player because the last browser left — loombot's own words for WHY
   * (`loombot/serve.ts`, `leavingReason`). Settable because the two cases read differently to an agent: a
   * DELIBERATE panel switch, which the panel files a note about, and everything else, which announces
   * nothing and arrives as what loombot observed.
   */
  closeReason: string;
  refused: number;
  /** Every registration this server made, in order — the manifest as loombot would have received it. */
  registered: { name: string; files: string[]; reveal: boolean }[];
  /** Every `POST /app/unregister`, by name: an app that closed ITSELF takes its tab away. */
  unregistered: string[];
  stop: () => Promise<void>;
}

/**
 * The fake route AND the fake bridge, on one loopback port. One app, one workspace: the keying loombot does
 * per `<id>/<name>` is not what is under test here, and a second app would only add a map to read.
 *
 * **It answers `POST /app/register` because that is the ONLY way this server starts**
 * (`tracking:apps-register-themselves`): loombot has no directory scan and no flags to point it at one, so a
 * fixture is "be the bridge, hand back a socket and a credential". What it returns is the shape
 * `loombot/registered.ts` returns, and `registered` records what it was handed — the manifest is asserted, not
 * assumed, because a server that registered nothing would otherwise look identical to one that registered
 * everything.
 */
function fakeRoute(token: string): Route {
  const browsers = new Set<WebSocket>();
  const players = new Set<WebSocket>();
  const r = {
    port: 0,
    browsers,
    players,
    playerCloses: [],
    closeReason: "no viewers left",
    refused: 0,
    registered: [],
    unregistered: [],
  } as unknown as Route;
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: (a) => (r.port = a.port) },
    async (req) => {
      const u = new URL(req.url);
      // THE BRIDGE HALF. loom authenticates this with a per-connection token (`bridge.ts`); the fake checks
      // that one was sent and no more, because whose token it is is loom's business and is asserted in
      // `tests/app_register_test.ts` against the real bridge.
      if (u.pathname === "/app/register" && req.method === "POST") {
        if (!req.headers.get("X-Loom-Token")) {
          return Response.json({ ok: false, error: "no token" }, { status: 403 });
        }
        const body = await req.json() as {
          name?: string;
          files?: Record<string, unknown>;
          reveal?: unknown;
        };
        // REVEAL AS loombot READS IT: `=== true` (loom/worker/bridge.ts), so a truthy accident counts as no.
        r.registered.push({
          name: String(body.name),
          files: Object.keys(body.files ?? {}).sort(),
          reveal: body.reveal === true,
        });
        return Response.json({
          ok: true,
          name: body.name,
          id: body.name,
          version: r.registered.length,
          url: "http://127.0.0.1:" + r.port + "/session/w1/app/" + APP + "/",
          socket: "ws://127.0.0.1:" + r.port + "/session/w1/app/" + APP + "/ws",
          player: token,
        });
      }
      if (u.pathname === "/app/unregister" && req.method === "POST") {
        const body = await req.json().catch(() => ({})) as { name?: string };
        r.unregistered.push(String(body.name));
        return Response.json({ ok: true, was: true });
      }
      if (!u.pathname.endsWith("/app/" + APP + "/ws")) {
        return new Response("not found", {
          status: 404,
        });
      }
      const player = u.searchParams.get("player");
      // A wrong or missing `?player` is a plain 401 — but MISSING means "a browser", which is the case a
      // real page is in. Only a socket that CLAIMS to be the player is held to the file.
      if (player !== null && player !== token) {
        r.refused++;
        return new Response("unauthorized", { status: 401 });
      }
      const { socket, response } = Deno.upgradeWebSocket(req);
      const isPlayer = player !== null;
      socket.onopen = () => (isPlayer ? players : browsers).add(socket);
      socket.onmessage = (ev) => {
        // browser -> player, player -> browsers. The two directions carry `event` and `action`
        // respectively (loom-hq/docs/generated-ui-channel.md), and the route does not read either.
        for (const p of isPlayer ? browsers : players) {
          if (p.readyState === WebSocket.OPEN) p.send(String(ev.data));
        }
      };
      socket.onclose = (ev) => {
        if (isPlayer) r.playerCloses.push({ code: ev.code, reason: ev.reason });
        browsers.delete(socket);
        players.delete(socket);
        // THE LAST BROWSER LEFT. loombot closes the sockets that are left, which is how the player learns
        // that nothing is watching (`loombot/serve.ts`). The code and reason matter: app_mcp treats a clean
        // 1000 as "no viewers" and anything else as loombot having gone away.
        if (browsers.size === 0) {
          for (const p of players) {
            if (p.readyState === WebSocket.OPEN) p.close(1000, r.closeReason);
          }
        }
      };
      return response;
    },
  );
  r.stop = async () => {
    for (const s of [...browsers, ...players]) {
      try {
        s.close();
      } catch { /* already gone */ }
    }
    await server.shutdown();
  };
  return r;
}

interface Browser {
  ws: WebSocket;
  /** Every action this page was sent, in order, with the millisecond it arrived. */
  /**
   * Every action this page was sent, in order, with the millisecond it arrived — AND the frame's `rev`,
   * which is kept because it is the one field of a frame that is not the app's data: it is the app's state
   * version, and a page compares it with what it has already drawn (card t20261024-061042-9b1e).
   */
  got: { action: string; data: Frame; at: number; rev?: number; parts?: string[] }[];
  closed: { code: number; reason: string } | null;
  send: (event: string, data?: Frame) => void;
  waitFor: (action: string) => Promise<Frame>;
  close: () => Promise<void>;
}

interface Rig {
  dir: string;
  /**
   * The WORKSPACE the server runs in — `Deno.cwd()` for the child, which is what the default state path is
   * relative to. A different directory from `dir` on purpose: the app's source and the app's generated state
   * are different things and used to be the same one.
   */
  workspace: string;
  /** Where its state really lands: `<tmp>/<app>/channel-state.json` — `TMPDIR`, which loom points at the
   * RUN's own scratch directory (`<runDir>/tmp`, `loom/session.ts`). */
  statePath: string;
  /** The directory this rig passes as `TMPDIR`, standing in for the run's own scratch. */
  tmp: string;
  route: Route;
  /** Raw stdout lines from the server: purity of the protocol stream is a claim about them. */
  out: string[];
  frames: () => Frame[];
  /** Every NOTIFICATION the server pushed — i.e. everything the mounting agent would have woken for. */
  notes: () => Frame[];
  rpc: (method: string, params?: Frame) => Promise<Frame>;
  browser: () => Promise<Browser>;
  state: () => Promise<Frame>;
  log: () => Promise<string>;
  /** SIGTERM, which is what the SDK escalates to if a server does not exit on stdin EOF. */
  kill: (sig: Deno.Signal) => void;
  /** What `stopWorker` does first: end the server's stdin. Returns its exit code. */
  close: () => Promise<number>;
  /** The process's exit code, WITHOUT anybody asking it to stop — how an app that closed itself is seen. */
  exited: Promise<number>;
}

/**
 * @param seed  what to leave in the state file BEFORE the server starts — the only moment it is
 *              read (`loadApp`). A test that wants to assert the boot-time fallback cannot write the file
 *              afterwards, which is why this is a parameter rather than two lines in the test.
 * @param unwritableState  give the server a `--state` under a REGULAR FILE, so the boot `mkdir` and every
 *              write fail for a reason no retry fixes. For the claim that an app with no persistence still
 *              works: it forgets, it does not refuse to serve.
 */
async function rig(
  seed?: string,
  unwritableState = false,
  extraArgs: string[] = [],
  rulesPatch?: (src: string) => string,
  rulesFrom: string = EXAMPLE_RULES,
): Promise<Rig> {
  const dir = await scratchDir("loom-app-mcp-");
  // 32 hex characters — the credential exactly as loombot mints one, and the fake bridge hands it back in the
  // registration response. It is written NOWHERE: the `.player` file this rig used to create, at 0600, went
  // with loombot's scan on 2026-09-24, and nothing on the app's side reads a file for it any more.
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  // The app's DIRECTORY: the SHIPPED example's rules, plus the page that travels in the registration.
  // Copying rather than pointing `--rules` at the repo keeps the state file out of the tree and exercises
  // the production invocation, which passes `--dir` and `--app` and no more.
  await Deno.copyFile(rulesFrom, dir + "/rules.ts");
  if (rulesPatch) {
    const src = await Deno.readTextFile(dir + "/rules.ts");
    const patched = rulesPatch(src);
    if (patched === src) {
      throw new Error("rulesPatch changed nothing: the example moved; fix the patch");
    }
    await Deno.writeTextFile(dir + "/rules.ts", patched);
  }
  await Deno.writeTextFile(dir + "/index.html", "<h1>" + APP + "</h1>");
  // THE WORKSPACE, WHICH IS NOT THE APP'S SOURCE DIRECTORY — and keeping them apart is what lets this file
  // pin where state goes. `app_mcp.ts` puts its per-run state under `TMPDIR` (since 2026-10-01), which loom
  // points at the RUN's own scratch directory for every server it starts; the rig supplies one of its own
  // rather than depending on whatever this test process inherited. It wrote into `--dir` until 2026-09-24,
  // which put a generated file inside two SHIPPED example directories.
  const workspace = await scratchDir("loom-app-mcp-ws-");
  const tmp = await scratchDir("loom-app-mcp-tmp-");
  // A PATH UNDER A REGULAR FILE: `mkdir` answers NotADirectory and so does every write, which is a disk that
  // is broken in the one way no amount of retrying fixes.
  if (unwritableState) await Deno.writeTextFile(workspace + "/blocked", "not a directory\n");
  const statePath = unwritableState
    ? workspace + "/blocked/channel-state.json"
    : tmp + "/" + APP + "/channel-state.json";
  if (seed !== undefined) {
    await Deno.mkdir(tmp + "/" + APP, { recursive: true });
    await Deno.writeTextFile(statePath, seed);
  }
  const route = fakeRoute(token);
  await until("the fake route to listen", () => route.port > 0, () => "never bound");

  const proc = new Deno.Command("deno", {
    args: [
      ...(unwritableState
        ? ["run", "-A", APP_MCP, "--dir", dir, "--app", APP, "--state", statePath]
        : ["run", "-A", APP_MCP, "--dir", dir, "--app", APP]),
      ...extraArgs,
    ],
    // WHERE IT RUNS IS PART OF THE ARGV NOW: the state path is relative to the workspace, so a test that
    // inherited this process's cwd would write `.loom/app-state/<app>/` into the repo it is being run from.
    cwd: workspace,
    stdin: "piped",
    stdout: "piped",
    // Dropped on purpose: loom mounts a server with `stderr` it may discard, so a test must depend only
    // on what a mounted server really has — its stdout frames and its log file.
    stderr: "null",
    // THE ENVIRONMENT IS THE WHOLE ARGV NOW. `loom/session.ts` injects these two at the MCP mount site, and
    // `app_mcp.ts` exits 2 without them — there is nothing else it could address.
    env: {
      APP_MCP_LOG: dir + "/app.log",
      // WHAT THE HARNESS GIVES EVERY SERVER IT STARTS, and the only thing per-run state is told: `TMPDIR`
      // is the RUN's scratch directory (`<runDir>/tmp`), not a path invented per app.
      TMPDIR: tmp,
      LOOM_BRIDGE_URL: "http://127.0.0.1:" + route.port,
      LOOM_BRIDGE_TOKEN: "fake-bridge-token",
    },
  }).spawn();
  const out: string[] = [];
  const reader = (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        out.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    if (buf) out.push(buf);
  })();
  const w = proc.stdin.getWriter();
  const enc = new TextEncoder();
  const frames = (): Frame[] =>
    out.filter((l) => l.trim()).map((l): Frame => {
      try {
        return JSON.parse(l);
      } catch {
        return { UNPARSEABLE: l };
      }
    });
  const notes = () => frames().filter((f) => typeof f.method === "string");
  const log = () => Deno.readTextFile(dir + "/app.log").catch(() => "(no log)");
  const detail = () => "stdout:\n" + out.join("\n") + "\nlog:\n";
  let nextId = 1;
  const rpc = async (method: string, params?: Frame): Promise<Frame> => {
    const id = nextId++;
    await w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
    await until(method + " to answer", () => frames().some((f) => f.id === id), detail);
    return frames().find((f) => f.id === id)!;
  };

  const opens: Browser[] = [];
  let shut = false;
  let shutCode = 0;
  const r: Rig = {
    dir,
    workspace,
    tmp,
    statePath,
    route,
    out,
    frames,
    notes,
    rpc,
    log,
    state: async () =>
      JSON.parse(
        (await rpc("tools/call", { name: "state", arguments: {} })).result.content[0].text,
      ),
    browser: async () => {
      // No `?player`, which is what makes it a browser. A real page also carries the signed session
      // cookie (`tests/authed.ts`); the fake route does not check it, because the cookie guard is
      // loombot's and is tested against loombot in `tests/app_route_test.ts`.
      const ws = new WebSocket("ws://127.0.0.1:" + route.port + "/session/w1/app/" + APP + "/ws");
      const b: Browser = {
        ws,
        got: [],
        closed: null,
        send: (event, data = {}) => ws.send(JSON.stringify({ event, data })),
        waitFor: async (action) => {
          await until(
            'the page to receive "' + action + '"',
            () => b.got.some((g) => g.action === action),
            detail,
          );
          return b.got.find((g) => g.action === action)!.data;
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
        const m = JSON.parse(String(ev.data));
        b.got.push({
          action: m.action,
          data: m.data ?? {},
          at: Date.now(),
          rev: m.rev,
          parts: m.parts,
        });
      });
      ws.addEventListener("close", (ev) => (b.closed = { code: ev.code, reason: ev.reason }));
      await opened(ws);
      opens.push(b);
      return b;
    },
    kill: (sig) => {
      try {
        proc.kill(sig);
      } catch { /* already gone */ }
    },
    // IDEMPOTENT: a test that asserts the shutdown path calls this itself, and `withRig` calls it again.
    exited: proc.status.then((s) => s.code),
    close: async () => {
      if (shut) return shutCode;
      shut = true;
      await w.close().catch(() => {});
      const status = await Promise.race([
        proc.status,
        new Promise<Deno.CommandStatus>((res) =>
          setTimeout(() => {
            try {
              proc.kill("SIGKILL");
            } catch { /* already dead */ }
            res({ success: false, code: -1, signal: "SIGKILL" });
          }, 8_000)
        ),
      ]);
      await reader;
      for (const b of opens) await b.close();
      await route.stop();
      await Deno.remove(dir, { recursive: true }).catch(() => {});
      await Deno.remove(workspace, { recursive: true }).catch(() => {});
      await Deno.remove(tmp, { recursive: true }).catch(() => {});
      shutCode = status.code;
      return shutCode;
    },
  };

  // The handshake, and the server connects its socket only AFTER it — a notification pushed before the
  // client transport has settled would be lost, and the first thing lost would be the first click.
  const init = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assertEquals(init.result.serverInfo.name, "loom-app-mcp");
  await until("the player socket to reach the route", () => route.players.size === 1, detail);
  return r;
}

/** The rig on the board example: the app whose rules DECLARE their own tool. */
function withTttRig(fn: (r: Rig) => Promise<void>): Promise<void> {
  return withRig(fn, undefined, false, [], undefined, TTT_RULES);
}

/** Every test gets a fresh app directory, route and server, and every one of them is torn down. */
async function withRig(
  fn: (r: Rig) => Promise<void>,
  seed?: string,
  unwritableState = false,
  extraArgs: string[] = [],
  rulesPatch?: (src: string) => string,
  rulesFrom?: string,
): Promise<void> {
  const r = await rig(seed, unwritableState, extraArgs, rulesPatch, rulesFrom);
  try {
    await fn(r);
  } finally {
    await r.close();
  }
}

/**
 * STEP 1, AND THE ONE THAT MATTERS: a mechanical event is answered by the SERVER.
 *
 * Two assertions carry it, and they are different claims. **Zero notifications** says no model was asked
 * — `notes()` is every frame the mounting agent would have woken for, and eleven clicks produce none of
 * them. **Milliseconds** says the answer came back before a turn boundary could even begin: the measured
 * FLOOR for one Bedrock round trip asking for a chess move, with no loom and no turn boundary at all, is
 * 2,026ms (`loom-hq/docs/generated-ui-channel.md`). The bound below is 100ms on the MEDIAN, twenty times under
 * that floor and two orders over what a loopback socket costs; every sample is bounded by a quarter of the floor
 * (see the note on the assertion).
 *
 * This is the whole reason the MCP process exists rather than the agent holding the socket itself. A demo
 * cannot show it — a slow app and a fast app differ only in how long you wait — but "no notification was
 * written" is a fact about the protocol stream.
 */
Deno.test("app_mcp: a MECHANICAL event is answered by the server, in ms, with no agent involved", () =>
  withRig(async (r) => {
    const b = await r.browser();
    // `hello` is mechanical too: a page that reloads must not cost a model call to learn the state.
    b.send("hello");
    const first = await b.waitFor("state");
    assertEquals(first.count, 0);
    assertEquals(first.limit, 10);

    const latencies: number[] = [];
    for (let i = 0; i < 10; i++) {
      const before = b.got.length;
      const t0 = Date.now();
      b.send("bump", { by: 1 });
      await until(
        "bump " + (i + 1) + " to come back",
        () => b.got.length > before,
        () => r.out.join("\n"),
      );
      latencies.push(Date.now() - t0);
    }
    const last = b.got[b.got.length - 1];
    assertEquals(last.action, "state");
    assertEquals(last.data.count, 10, "ten mechanical bumps must land");

    // THE LIMIT, refused locally and with a reason the page can show at once.
    b.send("bump", { by: 1 });
    const refused = await b.waitFor("refused");
    assert(
      String(refused.reason).includes("the limit is 10"),
      "the refusal must say why: " + JSON.stringify(refused),
    );
    assertEquals(refused.count, 10, "a refusal must not move the count");

    // THE ASSERTION THIS FILE EXISTS FOR.
    assertEquals(
      r.notes(),
      [],
      "eleven mechanical events must produce NO notification — anything here means a model was woken " +
        "for a rule, which is the failure the whole design is against",
    );
    // THE MEDIAN, NOT THE WORST (2026-12-19): the worst of ten samples on the Linux runner was 143 ms once -
    // `[12,11,10,12,11,11,12,10,143,11]` - which is a GC pause or a descheduled thread, and says nothing about
    // whether an answer waited for a model. The SHAPE does: the median is milliseconds, and every sample is still
    // inside a quarter of the 2,026 ms floor for one model round trip.
    const sorted = [...latencies].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    assert(
      median < 100,
      "a mechanical answer must be milliseconds, not a turn boundary: median was " + median +
        "ms of " + JSON.stringify(latencies) +
        " (the measured FLOOR for one model round trip is 2026ms)",
    );
    assert(
      sorted[sorted.length - 1] < 2026 / 4,
      "a mechanical answer took " + sorted[sorted.length - 1] + "ms of " +
        JSON.stringify(latencies) +
        " - a quarter of the 2026ms floor for one model round trip",
    );

    // The rules own the state, and the state survives the app being stopped: correction 3 asks for the
    // app to stop when nobody is watching, which is only cheap if the next connect RESUMES.
    const onDisk = JSON.parse(await Deno.readTextFile(r.statePath));
    assertEquals(onDisk, { count: 10, limit: 10, raises: 0 });
    // ...and the `state` tool agrees with the file, which is the only other tool this server has.
    const viaTool = await r.state();
    assertEquals(viaTool.state, onDisk);
    assertEquals(viaTool.live, true);
    assertEquals(viaTool.app, APP);
  }));

/**
 * **THE ONE CONDITION EVERYTHING RESTS ON: THE REVISION GROWS WHEN THE STATE CHANGES, AND NEVER WHEN A
 * REQUEST ARRIVES** (card t20261024-061042-9b1e).
 *
 * A page keeps the number of the last answer it drew and ignores a change that is not newer, so a revision
 * that moved on a read would make every page's own read look out of date — the mechanism would then cost a
 * read per read, which is worse than not having it. And a revision that FAILED to move on a change would
 * make the page skip a real update: a machine for missing updates, looking perfectly healthy.
 *
 * So both directions are measured here, on the shipped example's rules, through the shipped server:
 *
 *   ten reads      `hello` is mechanical and states nothing (`example/rules.ts`), so ten of them are one
 *                  number — asserted as a SET, because "the same" is the claim, not "roughly the same".
 *   a change       a `bump` folds a new state in, so the frame that carries it carries a LARGER number.
 *   a refusal      a bump past a limit changes nothing, so its frame carries the number the page already
 *                  has — the case that would otherwise send a page to read for a refusal.
 *
 * It is `app_mcp.ts`'s `apply` that calls `ch.touched()` and no app's `rules.ts` that knows the number
 * exists, which is what makes this a property of the engine rather than a discipline every app must keep.
 */
/**
 * **THE PARTS A RULE NAMES REACH THE PAGE, AND A READ NAMES NOTHING** (card t20261024-061052-2740).
 *
 * `rules.ts` returns `{state, parts}`; `apply` is the one place that reads them and `channel.ts` puts them
 * on the frame. The example's own rules name nothing, so this patches them to name `count` on a bump —
 * which is also the compatibility claim: an app that names nothing keeps working, with no `parts` on its
 * frames, and every page reads everything it draws.
 */
Deno.test("app_mcp: a rule's `parts` reach the frame, and a read carries none", () =>
  withRig(
    async (r) => {
      const b = await r.browser();
      // A READ: `hello` returns actions and no state, so nothing moved and nothing is named.
      b.send("hello");
      await b.waitFor("state");
      assertEquals(b.got.at(-1)?.parts, undefined, "a read must name no parts");
      const before = b.got.at(-1)?.rev!;
      // A CHANGE THE RULES NAMED: the frame says which part, and the number is newer than the read's.
      b.send("bump", { by: 1 });
      await until(
        "the bump",
        () => b.got.some((g) => g.action === "state" && Number(g.data.count) === 1),
        () => r.out.join("\n"),
      );
      const changed = b.got.at(-1)!;
      assertEquals(changed.parts, ["count"]);
      assert(
        typeof changed.rev === "number" && changed.rev > before,
        "a state change must move the revision: " + before + " -> " + changed.rev,
      );
    },
    undefined,
    false,
    [],
    (src: string) =>
      src.replace(
        "return { state: after, actions: [shown(after)] };",
        'return { state: after, parts: ["count"], actions: [shown(after)] };',
      ),
  ));

Deno.test("app_mcp: ten reads do not move the revision, a state change does, a refusal does not", () =>
  withRig(async (r) => {
    const b = await r.browser();
    const reads: number[] = [];
    for (let i = 0; i < 10; i++) {
      const before = b.got.length;
      b.send("hello");
      await until(
        "read " + (i + 1) + " of the state",
        () => b.got.length > before,
        () => r.out.join("\n"),
      );
      const frame = b.got[b.got.length - 1];
      assertEquals(frame.action, "state");
      assert(
        typeof frame.rev === "number",
        "every frame a page gets carries the revision: " + JSON.stringify(frame),
      );
      reads.push(frame.rev);
    }
    assertEquals(
      new Set(reads).size,
      1,
      "a read must not move the revision — ten of them read " + JSON.stringify(reads),
    );
    const held = reads[0];

    // A CHANGE MOVES IT, and the frame that carries the change is where a page learns the new number.
    // EVERY WAIT HERE IS ON A FRAME THAT ARRIVED AFTER THE SEND: `got` starts with the ten reads above and
    // they carry `count: 0`, so "a frame says count 0" is true before the bump is even sent.
    const nextFrameAfter = async (what: string, send: () => void) => {
      const before = b.got.length;
      send();
      await until(what, () => b.got.length > before, () => r.out.join("\n"));
      return b.got[b.got.length - 1];
    };
    const changed = await nextFrameAfter("the bump to land", () => b.send("bump", { by: 1 }));
    assertEquals([changed.action, Number(changed.data.count)], ["state", 1]);
    assert(
      typeof changed.rev === "number" && changed.rev > held,
      "a state change must move the revision: held " + held + ", after the bump " + changed.rev,
    );

    // A REFUSAL CHANGES NOTHING, so it speaks with the number the page already holds: a page that read it
    // as news would make a refusal cost a request for nothing.
    const zero = await nextFrameAfter("the count back to zero", () => b.send("bump", { by: -1 }));
    assertEquals([zero.action, Number(zero.data.count)], ["state", 0]);
    assert(zero.rev! > changed.rev!, "going back is still a state change: it moved");
    const refused = await nextFrameAfter("the refusal", () => b.send("bump", { by: -1 }));
    assertEquals(refused.action, "refused");
    assertEquals(
      refused.rev,
      zero.rev,
      "a refused event is not a state change, and its frame must not claim to be one",
    );
  }));

/**
 * THE DURABILITY RULE: no frame may claim a state that is not yet on disk.
 *
 * **This test exists because the property broke and the suite only caught it by luck.** `persist()` was
 * fire-and-forget: it serialised the writes through one chain but nobody awaited it, so the server told
 * the page `count: 10` while write 8 was still queued. Under a full-suite load the MECHANICAL test above
 * read `{count: 8}` off the disk at that moment and failed; run alone it passed ten times out of ten,
 * because one queued write always won its race against three processes and two socket hops.
 *
 * So the guard cannot be a sequential loop and a read at the end — that is the shape that survived the
 * defect. Two things make this one deterministic instead:
 *
 *   1. **A BURST.** 200 bumps are sent without waiting for any of them, so the write chain — which is
 *      strictly sequential — is hundreds deep while the frames, which await nothing, are already
 *      arriving. Fire-and-forget cannot win that race; awaiting the write cannot lose it.
 *   2. **The read happens in the LISTENER**, the instant the frame arrives, not after `until` notices.
 *      `until` polls every 5ms and 5ms is an eternity for two `fs` calls, which is precisely how the
 *      defect hid.
 *
 * The assertion is `onDisk >= claimed` for EVERY frame, not just the last: ahead is fine (a later event
 * may already have been written), behind is the defect. It is checked over all 200 rather than at the end
 * so that a single unflushed window anywhere in the burst fails it.
 *
 * Why the property and not the convenience: this app promises it can be STOPPED, and that stopping is
 * cheap because the next connect RESUMES. A kill arriving while writes are queued makes that false for
 * every event the page was told had landed — and the page is what the human believes. `app_mcp.ts` ships
 * as the example every generated app is copied from, so the window would be copied with it.
 *
 * The seeded limit is what lets the burst run: the example's rules refuse past `limit`, and a refusal is
 * not a state frame.
 *
 * **WHAT THIS DOES NOT GUARD, measured rather than assumed.** `apply` is awaited on the agent's path too
 * (the `send` tool's "folded it into state" is an ack as well), and that await has NO guard here. I wrote
 * one — fire the tool call into the burst, read the file the moment the reply lands — and the mutant
 * survived it 5 times out of 5: the reply is read through `rpc`'s 5ms poll, and 5ms drains a 200-deep
 * chain, so the assertion could only ever pass. It is left out deliberately. An assertion that cannot fail
 * is worse than an absent one, because the next reader believes it.
 */
Deno.test("app_mcp: no frame claims a state that is not yet DURABLE — a BURST proves it", () =>
  withRig(async (r) => {
    const b = await r.browser();
    const seen: { claimed: number; onDisk: number }[] = [];
    b.ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.action !== "state") return;
      // Synchronous, and inside the listener: nothing of ours runs between the frame and the read.
      // `-1` for an unreadable file would fail the assertion, which is the right answer — the write is a
      // temp file and a rename precisely so that no reader ever sees a partial state.
      let onDisk = -1;
      try {
        onDisk = JSON.parse(Deno.readTextFileSync(r.statePath)).count;
      } catch { /* left at -1 on purpose */ }
      seen.push({ claimed: Number(m.data.count), onDisk });
    });
    const BURST = 200;
    for (let i = 0; i < BURST; i++) b.send("bump", { by: 1 });
    await until(
      "all " + BURST + " bumps to come back",
      () => seen.length >= BURST,
      () => "got " + seen.length + " frames\n" + r.out.join("\n"),
    );
    const behind = seen.filter((s) => s.onDisk < s.claimed);
    assertEquals(
      behind.length,
      0,
      "a frame told the page a count the file did not have yet — " + behind.length + " of " +
        seen.length + " frames, first " +
        JSON.stringify(behind.slice(0, 3)),
    );
    // ...and the end state is durable too, which is the resume the whole rule is for.
    assertEquals(
      JSON.parse(await Deno.readTextFile(r.statePath)),
      { count: BURST, limit: 500, raises: 0 },
      "and the end state is every bump, which is what a resume would read",
    );
    // The burst was still MECHANICAL: 200 events, no notification, no model.
    assertEquals(r.notes(), [], "a burst must not wake the agent either");
  }, JSON.stringify({ count: 0, limit: 500, raises: 0 })));

/**
 * WHERE PER-RUN STATE GOES: under `TMPDIR`, the RUN's own scratch directory — and never into the app's source.
 *
 * **THE DEFECT THIS PINS SHIPPED AS A `.gitignore` ENTRY**, and the fix has moved once since. `--state`
 * defaulted to `<the app's dir>/channel-state.json`, and two app directories SHIP inside this repo
 * (`loom/library/building-a-loom-app/example*`) — so playing the example board wrote a generated file into
 * the source tree, `git status` went dirty, and `deno fmt --check` reported a mid-game write as unformatted.
 * It was ignored by name in `.gitignore` (2a6e606) until the default left the source directory; on
 * 2026-10-01 it moved again, to `TMPDIR`, because PER-RUN STATE IS TEMP BY DEFINITION — `TMPDIR` is the
 * standard name for it and the server already inherits it (loom points it at `<runDir>/tmp`, so the state
 * dies with the run and is swept with it, `LOOM_APP_STATE_DIR` having been dropped as a variable of its own).
 *
 * THREE CLAIMS, and the middle one is the one an ignore rule cannot make:
 *
 *   the file is at `<TMPDIR>/<app>/channel-state.json`, a directory that did not exist — one directory per
 *     app name, so two apps in one run cannot share a file
 *   it is NOT `.loom/apps/<app>/`, which is where an agent keeps an app's SOURCE and where
 *     `tests/app_register_test.ts` asserts that mounting an app creates nothing at all
 *   the app's SOURCE directory is untouched — no state file, no `.tmp` from the atomic write
 *   `--state` still wins, because an app that wants its state elsewhere had that and keeps it
 */
Deno.test("app_mcp: state lands under the run's TMPDIR, not in the app's source directory", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    b.send("bump", { by: 1 });
    await until(
      "the bump to be persisted",
      async () =>
        await Deno.readTextFile(r.statePath).then((t) => t.includes("1")).catch(() => false),
      () => r.out.join("\n"),
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(r.statePath)),
      { count: 1, limit: 10, raises: 0 },
      "the state is under TMPDIR/<app>/ — the run's scratch directory, not the workspace",
    );
    // THE DIRECTORY WAS CREATED. Nothing laid it down first — the rig's `TMPDIR` is an empty temp dir, and
    // `<app>/` under it did not exist — so a default that assumed it would have failed every write.
    assertEquals((await Deno.stat(r.tmp + "/" + APP)).isDirectory, true);
    // AND THE APP'S SOURCE DIRECTORY IS CLEAN. This is the assertion the `.gitignore` entry was standing in
    // for: those two directories are tracked files in this repo, and a running app must not write into them.
    const left = [];
    for await (const e of Deno.readDir(r.dir)) left.push(e.name);
    assertEquals(
      left.sort().filter((n) => n.includes("channel-state")),
      [],
      "no state file and no .tmp in the app's own directory: " + JSON.stringify(left.sort()),
    );
  }));

/**
 * AN APP THAT CANNOT PERSIST STILL WORKS — it forgets, which is a smaller loss than a mount that refuses to
 * start. `--state` points at a path under a REGULAR FILE here, so both the boot `mkdir` and every write fail
 * for a reason no retry fixes; the app must answer every click anyway and say so in its log.
 */
Deno.test("app_mcp: a state file it cannot write is logged, never fatal", () =>
  withRig(
    async (r) => {
      const b = await r.browser();
      b.send("hello");
      await b.waitFor("state");
      for (let i = 1; i <= 3; i++) {
        b.send("bump", { by: 1 });
        // EVERY ACK STILL ARRIVES, and it is the ack that awaits the write (`persist` is awaited before the
        // frame goes out), so a failing write must not swallow the answer the page is waiting for.
        await until(
          "the redraw for bump " + i,
          () => b.got.some((g) => g.action === "state" && g.data.count === i),
          () => r.out.join("\n"),
        );
      }
      assertEquals(
        (await r.state()).state,
        { count: 3, limit: 10, raises: 0 },
        "in memory, and serving",
      );
      // THE LOG SAYS SO, in the two places that know: the boot `mkdir` and the write behind each ack.
      // Asserted by their own words — "state" alone appears in a HEALTHY app's log (the boot line names the
      // path), so a substring that loose would pass against a disk that was never broken.
      const log = await r.log();
      assertStringIncludes(log, "could not be created, so this app will not persist");
      assertStringIncludes(log, "state write failed:");
      assertEquals(r.notes(), [], "a broken disk is not the agent's problem to be woken for");
    },
    undefined,
    true,
  ));

/**
 * `state()` SAYS WHETHER A PAGE HAS EVER SPOKEN, and that is a DIFFERENT FACT from `live`.
 *
 * An agent asking "is the human still there?" cannot get it from the socket: the socket to loombot stays up
 * while nobody is on the page, and it redials within milliseconds of any close it did not cause. So the app
 * reports the one word there is — a page's REQUEST says someone has been there (a page announces itself
 * with `ready`) — and before it the answer is null: UNKNOWN, which is not the same as NO. **And there is no
 * FALSE** (card t20261024-022904-fb60): loombot used to say "the last browser left" by closing the player,
 * and it counts no pages now, so nothing can take the answer back. Asserted through the tool an agent
 * actually calls, because that tool is the whole surface this fact exists for.
 */
Deno.test("app_mcp: state() says whether a page has SPOKEN — and a page closing never takes it back", () =>
  withRig(async (r) => {
    assertEquals((await r.state()).watching, null, "nothing has spoken: unknown");
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    await until(
      "the app to hear from a page",
      async () => (await r.state()).watching === true,
      () => r.out.join("\n"),
    );
    // A PAGE GOING AWAY IS NOT AN EVENT, and `live` stays true through it: the channel dials straight back
    // in if anything closes, which is exactly why this cannot be worked out from the socket. Waiting IS the
    // assertion — what must NOT happen is the answer going back to false.
    await b.close();
    for (let i = 0; i < 2; i++) {
      await new Promise((res) => setTimeout(res, 250));
      assertEquals(
        (await r.state()).watching,
        true,
        "a page closing cannot unsay that one was here",
      );
      assert((await r.state()).live === true, "and the socket is up while nobody is on the page");
    }
    // A RETURNING PAGE SPEAKS AGAIN — the same first frame a page sends when it loads — and the answer is
    // the same true, without anybody having to be told twice.
    const back = await r.browser();
    back.send("hello");
    await until(
      "the returning page's frame",
      async () => (await r.state()).watching === true,
      () => r.out.join("\n"),
    );
    assertEquals(r.notes(), [], "asking whether anyone is looking never wakes the agent");
  }));

/**
 * IT REGISTERS, then plays with the credential it was handed — and nothing is written down.
 *
 * This replaces "it connects as `?player` with the file's contents", which read the `.player` file and
 * asserted its 32 hex characters and its 0600 mode. That file is gone (2026-09-24, with loombot's scan), so
 * the claim moves one step earlier: the server HANDED OVER a manifest, was told a credential, and used that
 * — and the negative is unchanged, because a check that admits everything would pass the positive too.
 *
 * MUTANT: have the fake answer `register` with a different token and the rig's own wait for a player socket
 * times out; have it answer `{ok: false}` and the process exits 2 before the handshake.
 */
Deno.test("app_mcp: it registers, plays with the credential it was handed, and writes no secret", () =>
  withRig(async (r) => {
    assertEquals(r.route.players.size, 1, "the server must be connected as the player");
    // WHAT IT HANDED OVER: the page and its behaviour, and NOT `rules.ts`, which is this server's own code
    // and no part of a page. The state file is excluded by the same rule (a `.json` is text, but this one is
    // written by the channel — see `assets()`; only what the browser needs travels).
    assertEquals(r.route.registered.length, 1, "exactly one registration, at boot");
    assertEquals(r.route.registered[0].name, APP);
    assert(
      r.route.registered[0].files.includes("index.html"),
      "the page must travel with the registration: " + JSON.stringify(r.route.registered[0].files),
    );
    assertEquals(
      r.route.registered[0].files.includes("rules.ts"),
      false,
      "the channel's own code is not an asset: " + JSON.stringify(r.route.registered[0].files),
    );
    // NO SECRET ON DISK, anywhere in the app directory. MUTANT: write the token to `.player` after
    // registering — as this server did until 2026-09-24 — and this fails.
    const listing: string[] = [];
    for await (const e of Deno.readDir(r.dir)) listing.push(e.name);
    assertEquals(
      listing.filter((n) => n.startsWith(".")),
      [],
      "no dotfile of any kind: " + JSON.stringify(listing.sort()),
    );
    const bad = await fetch(
      "http://127.0.0.1:" + r.route.port + "/session/w1/app/" + APP + "/ws?player=" +
        "0".repeat(32),
    );
    assertEquals(bad.status, 401);
    await bad.body?.cancel();
    assertEquals(r.route.refused, 1);
  }));

/**
 * THE REVEAL RULE (2026-09-29, Xiaohu: "when loom opens an app, it should be made visible automatically").
 * loombot counts reveals per app and an open page mounts the panel when the count MOVES
 * (`loombot/registered.ts`, `drawTabs`), so the count loombot would hold is the number of registrations that
 * carried the flag — and that is what this reads off the fake bridge.
 *
 * START REVEALS, EXACTLY ONCE. A rule answering a move, the agent's `send`, a plain `publish` and a rename
 * are all the app changing under the human, never the human asking, so none moves the count. Only
 * `publish({reveal: true})` does — the literal true, as loombot reads it.
 *
 * MUTANTS, each confirmed to fail here: startup registered with `{}` (the first 1); every registration
 * revealing, i.e. `publishNow` defaulting reveal to true (still 1 after publish); publish ignoring
 * `args.reveal` (the 2); `args.reveal` read as truthy (the string "yes" makes 3).
 */
Deno.test("app_mcp: the FIRST registration reveals; rules, send and publish do not; publish({reveal:true}) does", () =>
  withRig(async (r) => {
    const reveals = () => r.route.registered.filter((g) => g.reveal).length;
    assertEquals(r.route.registered.length, 1);
    assertEquals(reveals(), 1, "starting the app is somebody wanting to see it");

    // THE RULES' PATH: a mechanical move and the agent's decision folded in. Neither registers at all —
    // the bytes did not change, only the state — so neither can reveal.
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    b.send("bump", { by: 1 });
    await until("the move", () => b.got.some((g) => g.data.count === 1), () => r.out.join("\n"));
    const sent = await r.rpc("tools/call", {
      name: "verdict",
      arguments: { outcome: "granted", limit: 25 },
    });
    assert(!sent.result.isError, JSON.stringify(sent.result));
    assertEquals([r.route.registered.length, reveals()], [1, 1], "a move is not a registration");

    const call = async (args: Frame) => {
      const res = await r.rpc("tools/call", { name: "publish", arguments: args });
      assert(!res.result.isError, JSON.stringify(res.result));
    };
    await call({});
    assertEquals(
      [r.route.registered.length, reveals()],
      [2, 1],
      "the refine loop does not reopen a panel",
    );
    await call({ title: "Tally" });
    assertEquals(reveals(), 1, "nor does a rename");
    await call({ reveal: true });
    assertEquals(reveals(), 2, "publish({reveal: true}) is the agent bringing it to the front");
    await call({ reveal: "yes" });
    assertEquals([r.route.registered.length, reveals()], [5, 2], "only the literal true reveals");

    // AND THE SCHEMA SAYS SO, since the tool list is the only place an agent learns the parameter exists.
    const listed = await r.rpc("tools/list");
    // deno-lint-ignore no-explicit-any
    const publish = listed.result.tools.find((t: any) => t.name === "publish");
    assertEquals(publish.inputSchema.properties.reveal.type, "boolean");
    assertStringIncludes(publish.inputSchema.properties.reveal.description, "Default false");
  }));

/**
 * `--no-reveal` IS DELETED (Xiaohu, 2026-10-20): whether to reveal is LOOMBOT's business, not the app's and
 * not the agent's, and starting an app IS asking to see it. So THE OLD MUTANT IS THE SPECIFICATION: the
 * start always reveals, and an argv that still spells the flag changes nothing. `publish({reveal: true})`
 * still works later, which is the other half of the rule.
 */
Deno.test("app_mcp: a start always asks to be seen, flag or no flag, and publish({reveal:true}) still can", () =>
  withRig(
    async (r) => {
      const reveals = () => r.route.registered.filter((g) => g.reveal).length;
      assertEquals(
        [r.route.registered.length, reveals()],
        [1, 1],
        "the start asks, flag or no flag",
      );
      const res = await r.rpc("tools/call", { name: "publish", arguments: { reveal: true } });
      assert(!res.result.isError, JSON.stringify(res.result));
      assertEquals(
        [r.route.registered.length, reveals()],
        [2, 2],
        "and a publish can still ask again",
      );
    },
    undefined,
    false,
    ["--no-reveal"],
  ));

/**
 * STEP 2: a DECISION becomes a notification — the one path from this process to a model.
 *
 * `rules.ts` returns `null` for `raise` because there is no rule for it; that is the definition of a
 * decision. The notification carries the event, its data AND the state, so the agent can answer without
 * spending a tool call to look around first, and its text names the tool to answer with.
 */
Deno.test("app_mcp: a DECISION event reaches the agent as a notification", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    const before = b.got.length;

    b.send("raise", { to: 25, why: "the report has 23 rows" });
    await until("the decision notification", () => r.notes().length > 0, () => r.out.join("\n"));
    assertEquals(r.notes().length, 1, "exactly one, per decision: " + JSON.stringify(r.notes()));
    const n = r.notes()[0];
    assertEquals(n.method, "notifications/app/event");
    assertEquals(n.params.app, APP);
    assertEquals(n.params.event, "raise");
    assertEquals(n.params.data, { to: 25, why: "the report has 23 rows" });
    assertEquals(
      n.params.state,
      { count: 0, limit: 10, raises: 0 },
      "the state comes with the question",
    );
    assert(
      String(n.params.text).includes("workers." + APP + ".verdict"),
      "the text must name the tool that answers it — the app's OWN, since its rules declare one: " +
        n.params.text,
    );
    assert(
      String(n.params.text).includes("that tool's ERROR"),
      "and must say what an illegal answer does, in the same sentence: " + n.params.text,
    );
    // The rules did NOT answer the page: a decision is not silently faked into a mechanical reply.
    assertEquals(
      b.got.length,
      before,
      "the page waits for the agent: " + JSON.stringify(b.got.slice(before)),
    );
  }));

/**
 * STEP 3: the agent's answer reaches the state the page reads — through the tool the app DECLARES.
 *
 * The fold is the claim and the more interesting half. Without it the agent grants a limit of 25, the
 * page renders 25, and the next mechanical `bump` is refused against 10 — a bug that looks like the
 * model lying to the user. So the assertion is not only "the call succeeded": it is that the tool
 * returned what it folded, that the fold is on the disk by the time the call is answered, and that the
 * rules now ALLOW what they refused a moment ago. What the PAGE gets is the broadcast the fold causes —
 * one `state` carrying the new limit and the verdict field its verdict line draws from. No frame named
 * after the decision exists to wait for: a push's name reaches nobody (`Handled`, above).
 *
 * MUTANTS, each confirmed to fail here: a `verdict` that answers ok and folds nothing (the state on
 * disk still reads limit 10, and the bump is refused again); a fold that is answered before it is
 * persisted (the disk read below races it); a tool that broadcasts the old state (the limit 25 read
 * fails).
 */
Deno.test("app_mcp: the agent's TOOL folds the decision in, and the reply says what was folded", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    for (let i = 0; i < 10; i++) b.send("bump", { by: 1 });
    await until(
      "the count to reach the limit",
      () => b.got.some((g) => g.data.count === 10),
      () => r.out.join("\n"),
    );
    b.send("bump", { by: 1 });
    await b.waitFor("refused");

    const res = await r.rpc("tools/call", {
      name: "verdict",
      arguments: { outcome: "granted", limit: 25 },
    });
    assert(!res.result.isError, "a legal grant must succeed: " + JSON.stringify(res.result));
    assert(
      String(res.result.content[0].text).includes("limit is 25"),
      "the reply must say what was folded: " + JSON.stringify(res.result),
    );

    // THE PAGE'S ONLY VIEW of the decision, and it is state: the fold's redraw, with the limit and the
    // verdict field the page's verdict line names the outcome from. Keyed on the NEW limit, because
    // `waitFor("state")` would return the hello's — a decision's frame is not a name to wait for, it is
    // a state to read.
    await until(
      "the redraw that follows the decision",
      () =>
        b.got.some((g) =>
          g.action === "state" && g.data.limit === 25 && g.data.verdict === "granted"
        ),
      () => r.out.join("\n"),
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(r.statePath)),
      { count: 10, limit: 25, raises: 1, verdict: "granted" },
      "the fold is durable before the call is answered",
    );

    // And now the mechanical rule agrees with the decision, with no further agent involvement.
    const notesBefore = r.notes().length;
    b.send("bump", { by: 1 });
    await until(
      "the bump the agent made legal",
      () => b.got.some((g) => g.action === "state" && g.data.count === 11),
      () => r.out.join("\n"),
    );
    assertEquals(r.notes().length, notesBefore, "the bump after a raise is mechanical again");
    assertEquals((await r.state()).state, { count: 11, limit: 25, raises: 1, verdict: "granted" });
  }));

/**
 * AN ILLEGAL ANSWER IS THE TOOL'S ERROR, and the error is the WHOLE result: nothing is applied,
 * nothing is broadcast, nobody is notified. This is the tally's half of the property the board's
 * illegal-move tests pin — and the page-shaped half matters as much: an error result produces NO
 * frame, so a page that is waiting ("asking the agent…") hears nothing while the agent corrects
 * itself inside the call it already has open.
 */
Deno.test("app_mcp: an illegal verdict is the tool's error — nothing applied, nothing pushed, nobody told", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    const before = b.got.length;

    for (
      const args of [{ outcome: "maybe" }, { outcome: "granted" }, {
        outcome: "GRANTED",
        limit: 25,
      }]
    ) {
      const res = await r.rpc("tools/call", { name: "verdict", arguments: args });
      assert(
        res.result.isError,
        "the tool must refuse " + JSON.stringify(args) + ": " + JSON.stringify(res.result),
      );
      assert(
        String(res.result.content[0].text).length > 0,
        "the refusal must carry its reason: " + JSON.stringify(res.result),
      );
    }
    assertEquals(
      (await r.state()).state,
      { count: 0, limit: 10, raises: 0 },
      "nothing was folded by any of them",
    );
    assertEquals(b.got.length, before, "no frame reached the page");
    assertEquals(r.notes(), [], "and no notification was written");
  }));

/**
 * NO APP IS TOLD WHEN THE LAST BROWSER LEAVES, AND THIS IS WHAT STOPS IT COMING BACK BY ACCIDENT.
 *
 * An `export const notifyWhenIdle = true` is what such a notice needs, and NO shipped app has ever turned it
 * on: the file viewer asked for one day in 2026-09-24 and Xiaohu killed it with "or the fileview still
 * notifies the agent when no-one is viewing? If so, why do we want the file viewer to notify?" A flag with no
 * user is exactly what comes back in a copied app or in an "obviously the viewer wants this" edit, and this
 * test is what makes that edit fail.
 *
 * MUTANTS: declare the flag in any rules module, or give the viewer a fresh answer of its own, and this
 * fails naming it.
 */
Deno.test("app_mcp: the departure notice is GONE — no app declares it, and the module exports nothing for it", async () => {
  const lib = (rel: string) => fromFileUrl(new URL("../loom/library/" + rel, import.meta.url));
  for (
    const rel of [
      "building-a-loom-app/example/rules.ts",
      "building-a-loom-app/example-ttt/rules.ts",
      "task-board/rules.ts",
    ]
  ) {
    const src = await Deno.readTextFile(lib(rel));
    assert(
      !/notifyWhenIdle/.test(src),
      rel +
        " still declares the deleted flag: the notice it asked for is gone, and a copied app must not " +
        "bring it back",
    );
  }
  // THE VIEWER HAS NO RULES MODULE — that server IS the app — so its half was a constant in its source.
  // AND THAT HALF IS DELETED TOO (2026-10-20, the card after the one above): the constant, the hook it
  // answered with, and the parameter they were handed to. The hook cleared the viewer's per-page dirty flag
  // at the departure — a BACKSTOP for a `show` that was refused while any page held unsaved work — and the
  // refusal is gone, so there is nothing left to back up. This is what fails if either half comes back.
  // BOTH ASSERTIONS ARE BY SHAPE, NOT BY NAME: the viewer's own comment names what was deleted, and a
  // comment is not a caller — what must not come back is the CONSTANT and the HANDED-OVER PROPERTY.
  const viewer = await Deno.readTextFile(lib("file-viewer/viewer_mcp.ts"));
  assert(!/NOTIFY_WHEN_IDLE\s*=/.test(viewer), "the viewer still declares the deleted constant");
  assert(!/notifyWhenIdle\s*:/.test(viewer), "and still hands over the deleted call");
  // AND THE PROTOCOL OWNS NOTHING FOR IT: no method name, no wording, no export, and no parameter. The two
  // DECLARATIONS are asserted by shape rather than by name, because `channel.ts`'s own comment names them
  // in the account of what was deleted, and a comment is not a caller.
  const chan = await import("../loom/library/building-a-loom-app/channel.ts");
  assert(!("NOTIFY_IDLE" in chan), "channel.ts must not export the deleted notice");
  assert(!("idleText" in chan), "nor the wording that notice carried");
  assert(typeof chan.channel === "function", "and it still builds a channel");
  const chanSrc = await Deno.readTextFile(lib("building-a-loom-app/channel.ts"));
  assert(
    !/notifyWhenIdle\s*\?:/.test(chanSrc),
    "channel.ts still DECLARES the parameter: what a caller may hand over is the thing to keep gone",
  );
  assert(
    !/idleHint\s*\?:/.test(chanSrc),
    "and still declares the words a caller logged beside the departure",
  );
});

/**
 * NO NOTICE ON A DEPARTURE, AND THE RECONNECT IS NOT OPTIONAL: the app is never told, and its owner never
 * spends a turn on a human changing tabs.
 *
 * **This is the defect that replaced the debounce, and then the notice itself.** loombot's panel shows ONE app
 * at a time, so switching tabs closes the previous app's socket — and every close woke the owning agent.
 * Three of them reached one agent in one evening (a human reading files in the viewer while a sub-agent
 * played a board in another tab), each one a turn spent to learn that somebody changed tabs. Xiaohu,
 * 2026-09-24: "the mcp can decide whether or not notification is needed for each loom app. I think this is a
 * better design than my debounce suggestion." The opt-in that answered that was deleted outright on
 * 2026-10-20, once it was measured that NO shipped app had ever turned it on: a departure produced one call
 * into the app (the parameter called `notifyWhenIdle`, whose answer nothing read) and one line in its log,
 * and nothing reached a model. **THE CALL WENT TOO** (card t20261024-022904-fb60): loombot closes no app
 * socket when a page goes, so what is left of that moment is the log line — asserted below — and no hook a
 * test could count.
 *
 * WHAT MUST STILL HAPPEN, because "do not tell my agent" is not "go away": the channel dials straight back
 * in, the state survives, and a returning browser finds a live app.
 */
Deno.test("app_mcp: a closed tab is never announced, and the channel comes back anyway", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    for (let i = 0; i < 3; i++) b.send("bump", { by: 1 });
    await until(
      "three bumps to land",
      () => b.got.some((g) => g.data.count === 3),
      () => r.out.join("\n"),
    );
    await b.close();

    // The route closed the player, exactly as loombot does when the last browser goes...
    await until(
      "the route to close the player",
      () => r.route.playerCloses.length === 1,
      () => r.out.join("\n"),
    );
    assertEquals(r.route.playerCloses[0].code, 1000, "cleanly: this is not a crash");
    // ...and the server dialled back in, which is what makes the silence safe.
    await until(
      "the channel to be live again",
      () => r.route.players.size === 1,
      () => "playerCloses=" + JSON.stringify(r.route.playerCloses) + "\n" + r.out.join("\n"),
    );
    // A GRACE WINDOW, so this is an absence of NOTIFICATIONS and not an absence of time. The redial above
    // is the event the old code notified ON, so by here the notification would already have been written.
    await new Promise((res) => setTimeout(res, 500));
    assertEquals(
      r.notes(),
      [],
      "an app that did not ask must not wake its agent for a closed tab: " +
        JSON.stringify(r.notes()),
    );
    const st = await r.state();
    assertEquals(st.live, true, "the channel is up, which is the half that is NOT opt-in");
    assertEquals(st.state, { count: 3, limit: 10, raises: 0 }, "with the state it held all along");
    // AND A RETURNING PAGE STILL WORKS: told nothing, lost nothing.
    const second = await r.browser();
    second.send("hello");
    assertEquals(
      await second.waitFor("state"),
      { count: 3, limit: 10, raises: 0 },
      "the page that came back is shown the state it left",
    );
    assertEquals(r.notes(), [], "and the return is not a notification either");
  }));

/**
 * THE ASSERTION THAT WAS MISSING, AND IT IS WHY THIS SHIPPED: a browser LEAVES, a second one CONNECTS,
 * and the app still works.
 *
 * Found by using the app, not by testing it — four unmount-and-remount cycles in twenty minutes, one per
 * closed tab. The old behaviour passed every test in this file: loombot closes the player socket when the
 * last browser goes (`loombot/serve.ts`: "no viewers left"), the server notified the agent and then sat
 * there with no socket, so the next page load got a working-LOOKING app whose clicks reached nobody —
 * and the agent had no channel left to be told that on. Both halves of the failure are asserted here:
 *
 *   the channel is BACK    `players.size` and the `state` tool agree that it is live;
 *   the app WORKS          the returning page's `hello` gets the state it left, and a bump is answered
 *                          mechanically — no notification, so no model was woken for a rule;
 *   the agent can ANSWER   its `send` reaches the returning browser, which is the socket bug 1 deleted.
 */
Deno.test("app_mcp: a RETURNING browser finds a live app — state intact, mechanics still mechanical", () =>
  withRig(async (r) => {
    const first = await r.browser();
    first.send("hello");
    await first.waitFor("state");
    for (let i = 0; i < 3; i++) first.send("bump", { by: 1 });
    await until(
      "three bumps to land",
      () => first.got.some((g) => g.data.count === 3),
      () => r.out.join("\n"),
    );
    await first.close();

    // The route closed the player, exactly as loombot does — and the server dialled straight back in.
    await until(
      "the route to close the player, as loombot does when the last browser leaves",
      () => r.route.playerCloses.length === 1,
      () => r.out.join("\n"),
    );
    assertEquals(r.route.playerCloses[0].code, 1000, "cleanly: this is not a crash");
    await until(
      "the channel to be live again",
      () => r.route.players.size === 1,
      () => "playerCloses=" + JSON.stringify(r.route.playerCloses) + "\n" + r.out.join("\n"),
    );
    const idle = await r.state();
    assertEquals(idle.live, true, "the server must say the channel is live, because it is");
    assertEquals(idle.state, { count: 3, limit: 10, raises: 0 });

    // A SECOND BROWSER — the human who came back.
    const notesBefore = r.notes().length;
    const second = await r.browser();
    second.send("hello");
    const back = await second.waitFor("state");
    assertEquals(
      back,
      { count: 3, limit: 10, raises: 0 },
      "the returning page is shown the state it left, from the rules that never stopped holding it",
    );
    second.send("bump", { by: 1 });
    await until(
      "the returning browser's bump to be answered",
      () => second.got.some((g) => g.data.count === 4),
      () => r.out.join("\n"),
    );
    assertEquals(
      r.notes().length,
      notesBefore,
      "and answered MECHANICALLY: a returning browser must not cost a model call either",
    );

    // The other half of the bug: the agent still has a socket to answer ON. Before the fix there was
    // none, so a decision could be asked for and never delivered.
    const res = await r.rpc("tools/call", {
      name: "verdict",
      arguments: { outcome: "granted", limit: 25 },
    });
    assert(
      !res.result.isError,
      "the agent's answer must reach the returning browser: " + JSON.stringify(res.result),
    );
    await until(
      "the returning browser's redraw to carry the decision",
      () =>
        second.got.some((g) =>
          g.action === "state" && g.data.limit === 25 && g.data.verdict === "granted"
        ),
      () => r.out.join("\n"),
    );
  }));

/**
 * BUG 2: `state.json` HAD TWO WRITERS, and the corruption would have been silent.
 *
 * loombot owned `<app>/state.json` — "the board, written ONLY by loombot" — and this server used the
 * same name for the rules' state. Nothing collided only because loombot's own reader read a non-board as a
 * new game; an app with a channel server AND a `move` event had two writers and no warning from either.
 *
 * **loombot has written nothing in an app directory since 2026-09-22**, when its board moved out to a library
 * example (`loombot/game.ts`, deleted; `example-ttt/rules.ts`, its replacement). So the COLLISION cannot
 * happen any more — and the invariant this test pins is the one that outlives it: the channel writes its
 * own state file and touches nothing else in a directory it shares with a page, an agent and whatever the
 * next feature puts there. The board below is now just a file this server has no business writing.
 */
Deno.test("app_mcp: the channel writes its OWN state file, and never loombot's state.json", () =>
  withRig(async (r) => {
    const board = JSON.stringify({
      cells: [null, null, null, null, "X", null, null, null, null],
      size: 3,
      win: 3,
    });
    await Deno.writeTextFile(r.dir + "/state.json", board);

    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    for (let i = 0; i < 3; i++) b.send("bump", { by: 1 });
    await until(
      "the bumps to land",
      () => b.got.some((g) => g.data.count === 3),
      () => r.out.join("\n"),
    );
    // The rules' state persists, in the channel's own file...
    await until(
      "the channel state file",
      () => {
        try {
          return Deno.statSync(r.statePath).isFile;
        } catch {
          return false;
        }
      },
      () => r.out.join("\n"),
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(r.statePath)),
      { count: 3, limit: 10, raises: 0 },
    );
    // ...and the file this server did not write is byte-for-byte what it was.
    assertEquals(
      await Deno.readTextFile(r.dir + "/state.json"),
      board,
      "a channel server that writes a neighbour’s file corrupts it with no warning at all",
    );
  }));

/**
 * A CORRUPT STATE FILE MUST NOT MAKE AN UNPLAYABLE APP, and the file is written by hand often enough to
 * matter: an agent editing it, a truncated redirect, a disk that filled mid-write.
 *
 * This property came from the deleted route tests, where the file was `game.json` and loombot validated it
 * ("a malformed game.json falls back to tic-tac-toe"). The config-file-per-app it guarded is gone; the
 * guard belongs to whoever reads state at boot, which is `loadApp` here — one `.catch(() => undefined)`
 * that this test is the only thing holding in place. MUTANT: dropping that catch makes the handshake throw
 * and the mount fail, so the app is not degraded, it is absent.
 */
Deno.test("app_mcp: a corrupt state file boots on `initial` rather than not at all", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    const shown = await b.waitFor("state");
    assertEquals(
      shown,
      { count: 0, limit: 10, raises: 0 },
      "the rules’ own `initial`, not a crash",
    );
    // And the app WORKS from there: the next write replaces the garbage rather than appending to it.
    b.send("bump", { by: 1 });
    await until(
      "the bump to land",
      () => b.got.some((g) => g.data.count === 1),
      () => r.out.join("\n"),
    );
    assertEquals(
      JSON.parse(await Deno.readTextFile(r.statePath)),
      { count: 1, limit: 10, raises: 0 },
    );
    // BUT NOT SILENTLY: the saved state it threw away is named in the log, with the parse error. A
    // fallback that says nothing is indistinguishable from "there was no saved state".
    const log = await r.log();
    assertStringIncludes(log, "could not be parsed");
    assertStringIncludes(log, r.statePath);
  }, "{not json at all"));

/**
 * STEP 5: closing the server closes the socket — and the page is TOLD, not left hanging.
 *
 * `stopWorker(<name>)` closes the SDK transport, which ends the server's stdin and then escalates to
 * SIGTERM after 2s. Both are tested, because the page cannot tell them apart and should not have to.
 *
 * The farewell frame is the assertion worth defending: a socket that merely vanishes leaves a page
 * rendering a live app whose buttons answer nothing — the same defect as a panel polling a 401 for ever.
 */
Deno.test("app_mcp: closing the server (stdin, as stopWorker does) tells the page, then closes", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");

    const exit = r.close(); // stdin EOF: the first thing `stopWorker` does
    const left = await b.waitFor("player_left");
    assert(
      String(left.reason).includes("unmounted"),
      "the page must be told WHY, not just that something happened: " + JSON.stringify(left),
    );
    assertEquals(left.app, APP);
    assertEquals(await exit, 0, "a server that is asked to stop must exit cleanly");
    // Order matters: the farewell is the LAST thing the page hears, and it does arrive.
    assertEquals(b.got[b.got.length - 1].action, "player_left");
    // CLOSED, not merely gone. Asserting the code and reason rather than `players.size === 0` is what
    // makes this a real assertion: a process that exits without closing its socket empties that set too,
    // one TCP teardown later, and the peer sees an abnormal 1006 — indistinguishable from a crash. Measured
    // as a MUTATION: delete the `sock.close()` and every one of these tests still passed.
    assertEquals(r.route.players.size, 0, "the player socket must be closed, not left dangling");
    assertEquals(r.route.playerCloses, [{ code: 1000, reason: "player unmounted" }]);
  }));

/** SIGTERM is the same path — what the SDK sends if a server does not exit on its own within 2s. */
Deno.test("app_mcp: SIGTERM tells the page too", () =>
  withRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    r.kill("SIGTERM");
    const left = await b.waitFor("player_left");
    assert(String(left.reason).includes("SIGTERM"), JSON.stringify(left));
    assertEquals(await r.close(), 0);
    assertEquals(r.route.playerCloses, [{ code: 1000, reason: "player unmounted" }]);
  }));

/**
 * A RULE CAN END THE APP (`Handled.close`), so an agent-written app quits with NO server code: the tic-tac-toe
 * Quit button is one line of `rules.ts`. The rule's state is saved and its actions broadcast FIRST, then the
 * channel's `close`: the agent is told WHY (`notifications/app/closed`, `by` saying whose click it was), the
 * page gets `player_left`, the tab is unregistered, and the process exits 0 — with nobody closing its stdin.
 * From `action` (the agent's own `send`) the same, `by: "agent"`, and the tool call is ANSWERED first.
 */
const QUITTING = (src: string) =>
  src
    .replace(
      "actions?: { action: string; data?: Rec }[];\n}",
      "actions?: { action: string; data?: Rec }[];\n  close?: string;\n}",
    )
    .replace(
      'case "reset": {',
      'case "quit":\n      return { state: { ...s, count: 99 }, actions: [{ action: "bye" }], close: "the Quit button" };\n    case "reset": {',
    )
    .replace(
      // THE SHIPPED EXAMPLE HAS NO `action` — its decision is the `verdict` tool its rules declare. The
      // close-by-agent path (`send` -> `rules.action`) is still server contract for an app that declares
      // no tools, so the patch adds the `action` the SKILL says may live there, rather than pretending
      // the example ships one.
      "export const tools: AppTool[] = [",
      [
        "export function action(name: string, _data: Rec, _s: Tally): Handled | void {",
        '  if (name === "shut") return { close: "the agent asked" };',
        "  return;",
        "}",
        "",
        "export const tools: AppTool[] = [",
      ].join("\n"),
    );

Deno.test("app_mcp: a rule that returns `close` ends the app — notified, unregistered, exited, state kept", () =>
  withRig(
    async (r) => {
      const b = await r.browser();
      b.send("hello");
      await b.waitFor("state");
      b.send("quit");
      const code = await Promise.race([r.exited, sleep(8_000).then(() => -999)]);
      assertEquals(code, 0, "the app exits by itself, cleanly: " + (await r.log()));
      const closed = r.notes().filter((n) => n.method === "notifications/app/closed");
      assertEquals(closed.length, 1, "told once: " + r.out.join("\n"));
      const { text, ...facts } = closed[0].params;
      assertEquals(facts, { app: APP, by: "user", reason: "the Quit button" });
      assert(String(text).includes("closed by the user"), text);
      assertEquals(r.route.unregistered, [APP], "the tab leaves the strip");
      const order = b.got.map((g) => g.action);
      assert(
        order.indexOf("bye") >= 0 && order.indexOf("bye") < order.indexOf("player_left"),
        "the rule's actions go out, THEN the farewell: " + order.join(","),
      );
      const saved = JSON.parse(await Deno.readTextFile(r.statePath));
      assertEquals(saved.count, 99, "the closing rule's state is on disk");
    },
    undefined,
    false,
    [],
    QUITTING,
  ));

/**
 * **A PAGE'S CLOSE ENDS THE APP, DURABLE OR NOT** (card t20261027-025619-fb7e, Xiaohu reversing the f6b7
 * premise on 2026-10-27: apps die with loombot, and the agent starts what it needs next). The same `close`
 * from the same rules, under `--durable`: the page is answered the farewell (`player_left`), the agent is
 * woken with `notifications/app/closed {by: "user"}`, the app unregisters — the tab leaves the strip —
 * and the process exits 0. `--durable` is still a FACT about the app (`state().durable`), never a close
 * policy: until this card it answered `detached` here and kept the server registered, which measured on
 * Xiaohu's phone as a Close button that did nothing.
 */
Deno.test("app_mcp: on a durable app a page's Close ENDS the app (notified, unregistered, exit 0)", () =>
  withRig(
    async (r) => {
      const state = await r.rpc("tools/call", { name: "state" });
      assertEquals(
        JSON.parse(state.result.content[0].text).durable,
        true,
        "the flag is on the surface",
      );
      const b = await r.browser();
      b.send("hello");
      await b.waitFor("state");
      b.send("quit");
      // THE PAGE THAT PRESSED IS ANSWERED THE FAREWELL, and the reason it pressed is the agent's to read.
      const d = await b.waitFor("player_left");
      assertEquals(d.reason, "the Quit button", "the page is told why the app ended");
      assertEquals(
        await Promise.race([r.exited, sleep(8_000).then(() => -999)]),
        0,
        "a page's Close on a durable app ENDS it",
      );
      const closed = r.notes().filter((n) => n.method === "notifications/app/closed");
      assertEquals(closed.length, 1, "the agent is told once: " + JSON.stringify(r.notes()));
      assertEquals(closed[0].params.by, "user");
      assertEquals(closed[0].params.reason, "the Quit button");
      assertEquals(r.route.unregistered, [APP], "the tab leaves the strip");
    },
    undefined,
    false,
    ["--durable"],
    QUITTING,
  ));

// ── THE APP'S OWN TOOLS (card t20261024-055432-1aeb) ─────────────────────────────────────────────────
// A rules module may declare tools, and `app_mcp.ts` registers them beside `send`/`state`/`publish`. The
// reason the mechanism exists is the finding this card fixes: the board's brief told the opponent that an
// illegal square "comes back as an `illegal` action", and it never came back — the agent's move went out
// through `send`, so the refusal was a frame written while NO request was being answered, which loombot
// turns into "this app changed" and delivers to nobody. A TOOL has a result, and the result goes back to
// the caller that is waiting: an illegal move is the tool's ERROR, and the agent learns in the same call.

Deno.test("app_mcp: an app's own tool is on the surface, with the rules' name and schema", () =>
  withTttRig(async (r) => {
    const listed = await r.rpc("tools/list");
    const names = listed.result.tools.map((t: Frame) => t.name);
    assertEquals(
      names,
      ["send", "state", "publish", "move"],
      "the app's tool sits beside the fixed three, and nothing replaces them",
    );
    const move = listed.result.tools.find((t: Frame) => t.name === "move");
    assertEquals(
      move.inputSchema.properties.square.type,
      "string",
      "the rules' schema, listed verbatim",
    );
    assertEquals(move.inputSchema.required, ["square"]);
    assertStringIncludes(
      move.description,
      "REFUSED BY THIS TOOL",
      "the tool's description says what an illegal call does, because that is where an agent reads it",
    );
  }));

/** The shipped example DECLARES `verdict`; the no-tools app is the same rules with the declaration
 * cut — which is exactly what an app answered through the generic `send` looks like. */
const NOTOOLS = (src: string) => src.replace(/export const tools: AppTool\[\] = \[[\s\S]*$/, "");

Deno.test("app_mcp: an app that declares no tools has exactly the fixed three", () =>
  withRig(
    async (r) => {
      const listed = await r.rpc("tools/list");
      assertEquals(
        listed.result.tools.map((t: Frame) => t.name),
        ["send", "state", "publish"],
        "absent `tools` is the normal case, and it changes nothing at all",
      );
    },
    undefined,
    false,
    [],
    NOTOOLS,
  ));

Deno.test("app_mcp: the tally's own verdict tool is on the surface, with the rules' name and schema", () =>
  withRig(async (r) => {
    const listed = await r.rpc("tools/list");
    assertEquals(
      listed.result.tools.map((t: Frame) => t.name),
      ["send", "state", "publish", "verdict"],
      "the app's decision tool sits beside the fixed three, and nothing replaces them",
    );
    const verdict = listed.result.tools.find((t: Frame) => t.name === "verdict");
    assertEquals(
      verdict.inputSchema.properties.outcome.enum,
      ["granted", "denied"],
      "the rules' schema, listed verbatim",
    );
    assertEquals(verdict.inputSchema.required, ["outcome"]);
    assertStringIncludes(
      verdict.description,
      "THIS CALL'S error",
      "the tool's description says what an illegal call does, because that is where an agent reads it",
    );
  }));

Deno.test("app_mcp: an ILLEGAL move is the tool's error, with the rules' reason — and nothing else moves", () =>
  withTttRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    b.send("play", { square: "B2" });
    await until(
      "the human's stone to land",
      () => b.got.some((g) => g.action === "state" && g.data.cells[4] === "X"),
      () => r.out.join("\n"),
    );
    const frames = b.got.length;
    const notes = r.notes().length;
    const saved = await Deno.readTextFile(r.statePath);

    // THE CALL, exactly as the agent's `workers.<app>.move({square})` makes it.
    const res = await r.rpc("tools/call", { name: "move", arguments: { square: "B2" } });
    assertEquals(res.result.isError, true, JSON.stringify(res.result));
    assertStringIncludes(
      res.result.content[0].text,
      "taken",
      "the reason is the rules' own, not a generic refusal: " + JSON.stringify(res.result),
    );

    // AN ERROR IS THE WHOLE RESULT: nothing is applied, nothing is pushed, nobody is woken, nothing is
    // written. The three waits below are long enough for any of those to have happened if the dispatcher
    // let them — the MUTANT that calls `apply` on an error path fails all three.
    await sleep(200);
    assertEquals(b.got.length, frames, "no frame follows an error: the page is not told");
    assertEquals(r.notes().length, notes, "an error result is a return value, not a notification");
    assertEquals(
      await Deno.readTextFile(r.statePath),
      saved,
      "and nothing was persisted: the position is unchanged",
    );
  }));

Deno.test("app_mcp: a legal move through the tool commits, and the page reads the new state", () =>
  withTttRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    b.send("play", { square: "B2" });
    await until(
      "the human's stone to land",
      () => b.got.some((g) => g.action === "state" && g.data.cells[4] === "X"),
      () => r.out.join("\n"),
    );

    const res = await r.rpc("tools/call", { name: "move", arguments: { square: "A1" } });
    assertEquals(res.result.isError, false, JSON.stringify(res.result));
    assertStringIncludes(
      res.result.content[0].text,
      "played A1",
      "the tool's text is the agent's receipt: the square and the board it produced",
    );

    // The commit went out as a push, and a page DRAWS ONLY FROM AN ANSWER: it re-reads, and the re-read is
    // what carries the agent's stone.
    await until(
      "the agent's stone to reach the channel",
      () => b.got.some((g) => g.action === "state" && g.data.cells[0] === "O"),
      () => r.out.join("\n"),
    );
    const mark = b.got.length;
    b.send("hello");
    await until(
      "the page's re-read to answer",
      () => b.got.slice(mark).some((g) => g.action === "state" && g.data.cells[0] === "O"),
      () => r.out.join("\n"),
    );
    // DURABLE BEFORE THE ANSWER, the same standard a browser frame is held to: the tool result claims a
    // state the disk has already finished with.
    const onDisk = JSON.parse(await Deno.readTextFile(r.statePath));
    assertEquals(onDisk.cells[0], "O");
    assertEquals(onDisk.asked, 1, "a legal answer is a decision, and the count records it");
  }));

Deno.test("app_mcp: the DECISION notification names the app's own tool, and says what an illegal answer does", () =>
  withTttRig(async (r) => {
    const b = await r.browser();
    b.send("hello");
    await b.waitFor("state");
    b.send("play", { square: "B2" });
    await until(
      "the human's stone to land",
      () => b.got.some((g) => g.action === "state" && g.data.cells[4] === "X"),
      () => r.out.join("\n"),
    );
    b.send("opponent");
    await until("the decision notification", () => r.notes().length > 0, () => r.out.join("\n"));
    assertEquals(r.notes().length, 1, "exactly one, per decision: " + JSON.stringify(r.notes()));
    const n = r.notes()[0];
    assertEquals(n.method, "notifications/app/event");
    assertEquals(n.params.event, "opponent");
    assertStringIncludes(
      n.params.text,
      "workers." + APP + ".move",
      "the notification points at the door the app declared: " + n.params.text,
    );
    assertStringIncludes(
      n.params.text,
      "ERROR",
      "and says what an illegal answer is, so no brief has to promise a frame that never comes",
    );
    assertStringIncludes(n.params.text, "no frame follows it");
  }));

Deno.test("app_mcp: a broken tool declaration fails the START rather than vanishing from the surface", async () => {
  const spawn = async (append: string): Promise<string> => {
    const dir = await scratchDir("loom-app-tools-bad-");
    await Deno.copyFile(EXAMPLE_RULES, dir + "/rules.ts");
    // INSERTED into the array the shipped example already declares (it declares `verdict`), not
    // appended after it — a second `export const tools` would be a SyntaxError and fail the start for
    // a reason that has nothing to do with the validation under test.
    await Deno.writeTextFile(
      dir + "/rules.ts",
      (await Deno.readTextFile(dir + "/rules.ts")).replace(
        "export const tools: AppTool[] = [",
        "export const tools: AppTool[] = [" + append,
      ),
    );
    await Deno.writeTextFile(dir + "/index.html", "<h1>" + APP + "</h1>");
    // The usage check runs BEFORE `loadApp`, so the env a mount carries is part of the setup: without the
    // bridge variables this server would exit 2 for a reason that has nothing to do with the tools. The
    // bridge is never contacted — the broken declaration throws first — so any url will do.
    const out = await new Deno.Command("deno", {
      args: ["run", "-A", APP_MCP, "--dir", dir, "--app", APP],
      stdin: "null",
      stdout: "null",
      stderr: "piped",
      env: {
        APP_MCP_LOG: dir + "/app.log",
        TMPDIR: dir,
        LOOM_BRIDGE_URL: "http://127.0.0.1:9",
        LOOM_BRIDGE_TOKEN: "unused: the declaration fails before any registration",
      },
    }).output();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
    return new TextDecoder().decode(out.stderr);
  };
  // A tool with no `run` — and one that would shadow a fixed name it could never be dispatched as. Neither
  // is dropped: a rules app whose tools silently vanish is the mutant this guards, and a half-registered
  // surface is worse than a failed start.
  const noRun = await spawn(
    '\n  { name: "bump2", inputSchema: { type: "object" } },',
  );
  assert(noRun.includes("has no run(args, state)"), noRun.slice(-500));
  const shadow = await spawn(
    '\n  { name: "send", run: () => ({ ok: true }) },',
  );
  assert(shadow.includes("already exposes"), shadow.slice(-500));
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
