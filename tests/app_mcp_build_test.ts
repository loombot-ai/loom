import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { opened } from "./authed.ts";
import { fromFileUrl } from "@std/path";
import { until } from "./poll.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * `app_mcp.ts` for an app with NO rules, a BUILD step, and a WATCH loop.
 *
 * The driving case is a web app with nothing for an agent to decide (a spelling-bee trainer: timer, letter
 * diff and spaced repetition are all arithmetic in the page) whose pages are rendered by a build into the
 * directory that is served. What this proves, each as a count rather than an impression:
 *
 *   1. absent rules mean REJECT, never DECIDE: an event is refused and ZERO notifications are written;
 *   2. an explicit `--rules` that is missing, or a default `rules.ts` that is broken, still fails the start;
 *   3. a failing build registers NOTHING — at startup the start fails, on `publish` the previous version
 *      keeps serving and the failure carries the build's own output;
 *   4. a burst of writes to a watched path is exactly ONE republish, and a change DURING a build is exactly
 *      one more, with no two builds ever overlapping (the build takes a lock and fails loudly if it cannot);
 *   5. a build that writes into `--dir` under a watched path does not trigger itself.
 *
 * The bridge here is smaller than `tests/app_mcp_test.ts`'s fake route on purpose: it records each
 * registration's CONTENT, because "which version is serving" is the claim, and relays browser<->player
 * frames for the one test that needs a socket.
 */

const APP_MCP = fromFileUrl(
  new URL("../loom/library/building-a-loom-app/app_mcp.ts", import.meta.url),
);
const APP = "bee";

// deno-lint-ignore no-explicit-any
type Frame = Record<string, any>;

interface Bridge {
  port: number;
  /** Every registration, in order, with the text of each file. */
  regs: { version: number; files: Record<string, unknown>; reveal: boolean }[];
  players: Set<WebSocket>;
  stop: () => Promise<void>;
}

function fakeBridge(token: string): Bridge {
  const players = new Set<WebSocket>();
  const browsers = new Set<WebSocket>();
  const b = { port: 0, regs: [], players } as unknown as Bridge;
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen: (a) => (b.port = a.port) },
    async (req) => {
      const u = new URL(req.url);
      if (u.pathname === "/app/register" && req.method === "POST") {
        const body = await req.json() as { files?: Record<string, unknown>; reveal?: unknown };
        b.regs.push({
          version: b.regs.length + 1,
          files: body.files ?? {},
          reveal: body.reveal === true,
        });
        return Response.json({
          ok: true,
          name: APP,
          id: APP,
          version: b.regs.length,
          url: "http://127.0.0.1:" + b.port + "/session/w1/app/" + APP + "/",
          socket: "ws://127.0.0.1:" + b.port + "/session/w1/app/" + APP + "/ws",
          player: token,
        });
      }
      if (u.pathname === "/app/unregister") return Response.json({ ok: true, was: true });
      if (!u.pathname.endsWith("/app/" + APP + "/ws")) return new Response("no", { status: 404 });
      const player = u.searchParams.get("player");
      if (player !== null && player !== token) return new Response("no", { status: 401 });
      const { socket, response } = Deno.upgradeWebSocket(req);
      const isPlayer = player !== null;
      socket.onopen = () => (isPlayer ? players : browsers).add(socket);
      socket.onmessage = (ev) => {
        for (const p of isPlayer ? browsers : players) {
          if (p.readyState === WebSocket.OPEN) p.send(String(ev.data));
        }
      };
      socket.onclose = () => {
        players.delete(socket);
        browsers.delete(socket);
      };
      return response;
    },
  );
  b.stop = async () => {
    for (const s of [...players, ...browsers]) {
      try {
        s.close();
      } catch { /* gone */ }
    }
    await server.shutdown();
  };
  return b;
}

interface App {
  ws: string;
  bridge: Bridge;
  notes: () => Frame[];
  rpc: (method: string, params?: Frame) => Promise<Frame>;
  call: (tool: string) => Promise<{ text: string; isError: boolean }>;
  log: () => Promise<string>;
  /** The exit status, for a start that is supposed to FAIL. Bounded. */
  exited: () => Promise<number>;
  close: () => Promise<number>;
  /** The server's own pid, for walking what it started. */
  pid: number;
  /**
   * Stop it the way the MCP SDK's stdio transport does under `stopWorker`: end its stdin, give it a grace
   * period, then SIGTERM, then SIGKILL. The SDK waits 2s per step; `graceMs` is shorter here only to keep
   * the lane cheap — what matters is that SIGTERM lands while stdin is already closed.
   *
   * WITHOUT loom's own walk (`McpConnection.close` in `loom/mcp.ts` collects the server's descendants
   * first and kills them itself), deliberately: that walk would mask a server that orphans its children,
   * and loom is not this server's only possible client.
   */
  stopLikeTransport: (graceMs: number) => Promise<{ code: number; sent: string[] }>;
}

/** A build script, run by `--build "sh build.sh"`: `src/` -> `out/`, failing while `fail` exists. */
const BUILD_SH = [
  "set -e",
  'if [ -f fail ]; then echo "rendering pages"; echo "template error on line 7" >&2; exit 3; fi',
  "mkdir -p out",
  // THE LOCK: a second build starting while one runs is a failure nobody could miss. It lives INSIDE
  // --dir, as everything a build writes must: a lock in the workspace root is a write the watch on "."
  // sees, and was the first thing to loop here. (A dotfile, so it is never served.)
  'mkdir out/.lock 2>/dev/null || { echo "TWO BUILDS AT ONCE"; exit 9; }',
  "if [ -f slow ]; then sleep 2; fi",
  "cp src/index.html out/index.html",
  "rmdir out/.lock",
  "",
].join("\n");

/**
 * Start app_mcp in a fresh WORKSPACE (its cwd), with `files` written into it first. The log goes in the
 * workspace too, so a watch on `.` sees every log write — which is one of the loops under test.
 */
async function start(
  args: string[],
  files: Record<string, string>,
  /** EXTRA environment for the app (its env is this object, not the test's): `LOOM_APP_DEBOUNCE_MS` only. */
  env: Record<string, string> = {},
): Promise<App> {
  const ws = await scratchDir("loom-app-build-");
  for (const [p, text] of Object.entries(files)) {
    const cut = p.lastIndexOf("/");
    if (cut > 0) await Deno.mkdir(ws + "/" + p.slice(0, cut), { recursive: true });
    await Deno.writeTextFile(ws + "/" + p, text);
  }
  const token = crypto.randomUUID().replaceAll("-", "");
  const bridge = fakeBridge(token);
  await until("the bridge to listen", () => bridge.port > 0, () => "never bound");
  const proc = new Deno.Command("deno", {
    args: ["run", "-A", APP_MCP, "--app", APP, ...args],
    cwd: ws,
    stdin: "piped",
    stdout: "piped",
    stderr: "null",
    env: {
      ...env,
      APP_MCP_LOG: ws + "/app.log",
      // `TMPDIR` IS THE HARNESS'S, SO THE RIG SUPPLIES ONE: loom points it at the RUN's scratch directory
      // (`<runDir>/tmp`), and since 2026-10-01 that is where `app_mcp.ts` keeps per-run state. Pointed AT the
      // workspace here, because one test below watches "." and is about a state write NOT republishing the
      // page under the human — it would pass vacuously if the file landed outside the watch.
      TMPDIR: ws,
      LOOM_BRIDGE_URL: "http://127.0.0.1:" + bridge.port,
      LOOM_BRIDGE_TOKEN: "fake-bridge-token",
    },
  }).spawn();
  const out: string[] = [];
  const reader = (async () => {
    const dec = new TextDecoder();
    let buf = "";
    for await (const c of proc.stdout) {
      buf += dec.decode(c, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        out.push(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
  })();
  const frames = () => out.filter((l) => l.trim()).map((l) => JSON.parse(l) as Frame);
  const w = proc.stdin.getWriter();
  const enc = new TextEncoder();
  const log = () => Deno.readTextFile(ws + "/app.log").catch(() => "(no log)");
  // A server that died will never answer: fail at once rather than at the 20s deadline.
  let dead = false;
  proc.status.then(() => (dead = true));
  let nextId = 1;
  const rpc = async (method: string, params?: Frame): Promise<Frame> => {
    const id = nextId++;
    await w.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
    await until(
      method + " to answer",
      () => {
        if (dead && !frames().some((f) => f.id === id)) {
          throw new Error(
            "app_mcp exited before answering",
          );
        }
        return frames().some((f) => f.id === id);
      },
      log,
      20_000,
    );
    return frames().find((f) => f.id === id)!;
  };
  const bounded = (ms: number) =>
    Promise.race([
      proc.status.then((s) => s.code),
      new Promise<number>((res) =>
        setTimeout(() => {
          try {
            proc.kill("SIGKILL");
          } catch { /* dead */ }
          res(-1);
        }, ms)
      ),
    ]);
  let code: number | undefined;
  const app: App = {
    ws,
    bridge,
    notes: () => frames().filter((f) => typeof f.method === "string"),
    rpc,
    call: async (tool) => {
      const r = await rpc("tools/call", { name: tool, arguments: {} });
      return { text: r.result.content[0].text, isError: r.result.isError === true };
    },
    log,
    exited: async () => {
      code ??= await bounded(20_000);
      await reader;
      await bridge.stop();
      await Deno.remove(ws, { recursive: true }).catch(() => {});
      return code;
    },
    close: async () => {
      if (code !== undefined) return code;
      await w.close().catch(() => {});
      return await app.exited();
    },
    pid: proc.pid,
    stopLikeTransport: async (graceMs) => {
      const sent: string[] = ["stdin closed"];
      await w.close().catch(() => {});
      const within = (ms: number) =>
        Promise.race([
          proc.status.then((s) => s.code),
          new Promise<undefined>((res) => setTimeout(() => res(undefined), ms)),
        ]);
      let c = await within(graceMs);
      if (c === undefined) {
        sent.push("SIGTERM");
        try {
          proc.kill("SIGTERM");
        } catch { /* exited in between */ }
        c = await within(graceMs);
      }
      if (c === undefined) {
        sent.push("SIGKILL");
        try {
          proc.kill("SIGKILL");
        } catch { /* exited in between */ }
      }
      return { code: await app.exited(), sent };
    },
  };
  return app;
}

/** Start and shake hands; the caller closes. */
async function up(
  args: string[],
  files: Record<string, string>,
  env: Record<string, string> = {},
): Promise<App> {
  const app = await start(args, files, env);
  try {
    const init = await app.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assertEquals(init.result.serverInfo.name, "loom-app-mcp");
  } catch (e) {
    await app.close();
    throw e;
  }
  return app;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const served = (app: App) => app.bridge.regs.at(-1)?.files["index.html"];

Deno.test("static app: no rules.ts means every event is REFUSED and none is a notification", async () => {
  const app = await up(["--dir", "site"], { "site/index.html": "<h1>bee</h1>" });
  try {
    await until("the player socket", () => app.bridge.players.size === 1, app.log);
    assertEquals(app.bridge.regs.length, 1);
    assertEquals(Object.keys(app.bridge.regs[0].files), ["index.html"]);
    const ws = new WebSocket(
      "ws://127.0.0.1:" + app.bridge.port + "/session/w1/app/" + APP + "/ws",
    );
    const got: Frame[] = [];
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
    await opened(ws);
    ws.send(JSON.stringify({ event: "hello", data: {} }));
    ws.send(JSON.stringify({ event: "guess", data: { word: "pangram" } }));
    await until("two answers", () => got.length >= 2, () => JSON.stringify(got));
    for (const [i, name] of ["hello", "guess"].entries()) {
      assertEquals(got[i].action, "reject");
      assertEquals(got[i].data.event, name);
      assertStringIncludes(got[i].data.reason, "no rules");
    }
    // Give a notification every chance to arrive: the claim is that there is NONE.
    await sleep(300);
    assertEquals(app.notes(), []);
    const st = JSON.parse((await app.call("state")).text);
    assertEquals(st.static, true);
    ws.close();
  } finally {
    assertEquals(await app.close(), 0);
  }
});

Deno.test("an EXPLICIT --rules that is missing is fatal, and so is a broken default rules.ts", async () => {
  // Same directory, which WOULD start static without the flag: the flag is what makes absence a typo.
  const typo = await start(["--dir", "site", "--rules", "site/rulez.ts"], {
    "site/index.html": "<h1>bee</h1>",
  });
  const typoLog = await typo.log();
  const typoCode = await typo.exited();
  assert(typoCode !== 0 && typoCode !== -1, "exit " + typoCode + "\n" + typoLog);
  assertEquals(typo.bridge.regs.length, 0, "a fatal start must register nothing");

  const broken = await start(["--dir", "site"], {
    "site/index.html": "<h1>bee</h1>",
    "site/rules.ts": "export function event( {\n",
  });
  const brokenCode = await broken.exited();
  assert(brokenCode !== 0 && brokenCode !== -1, "exit " + brokenCode);
  assertEquals(broken.bridge.regs.length, 0);
});

Deno.test("--build: a failing build at startup fails the start and registers nothing", async () => {
  const app = await start(["--dir", "out", "--build", "sh build.sh"], {
    "build.sh": BUILD_SH,
    "src/index.html": "v1",
    "fail": "",
  });
  const code = await app.exited();
  assert(code !== 0 && code !== -1, "exit " + code);
  assertEquals(app.bridge.regs.length, 0);
});

Deno.test("--build: a failing build on publish keeps the PREVIOUS version and reports the output", async () => {
  const app = await up(["--dir", "out", "--build", "sh build.sh"], {
    "build.sh": BUILD_SH,
    "src/index.html": "v1",
  });
  try {
    assertEquals(app.bridge.regs.length, 1);
    assertEquals(served(app), "v1");
    await Deno.writeTextFile(app.ws + "/fail", "");
    await Deno.writeTextFile(app.ws + "/src/index.html", "v2");
    const bad = await app.call("publish");
    assert(bad.isError, bad.text);
    assertStringIncludes(bad.text, "exited 3");
    assertStringIncludes(bad.text, "template error on line 7");
    assertStringIncludes(bad.text, "rendering pages");
    assertStringIncludes(bad.text, "still serving version 1");
    assertEquals(app.bridge.regs.length, 1, "a failed build must register nothing");
    assertEquals(JSON.parse((await app.call("state")).text).lastPublish.ok, false);
    assertStringIncludes(await app.log(), "template error on line 7");

    await Deno.remove(app.ws + "/fail");
    const good = await app.call("publish");
    assert(!good.isError, good.text);
    assertEquals(app.bridge.regs.length, 2);
    assertEquals(served(app), "v2");
  } finally {
    assertEquals(await app.close(), 0);
  }
});

Deno.test("--watch: a BURST of writes is exactly one republish, and it never notifies", async () => {
  // THE QUIET PERIOD IS SET, NOT THE SHIPPED 300 ms: it is the WATCHING process's own event loop, so a
  // burst that has to outlive 300 ms is a claim about the machine — under load one burst of writes 40 ms
  // apart came back as two cycles (measured 2026-12-20, 7 runs in 10 at load 20+). At 2 s the period is an
  // order of magnitude above any scheduler stall and the claim is about the watcher again. `DEBOUNCE_MS`
  // reads `LOOM_APP_DEBOUNCE_MS` for exactly this; a watch runs on 300 ms and the other tests here do too.
  const QUIET_MS = 2_000;
  const app = await up(["--dir", "out", "--build", "sh build.sh", "--watch", "src"], {
    "build.sh": BUILD_SH,
    "src/index.html": "v0",
  }, { LOOM_APP_DEBOUNCE_MS: String(QUIET_MS) });
  try {
    assertEquals(app.bridge.regs.length, 1);
    // THE BURST IS SPACED, AND IT HAS TO BE. `app_mcp.ts` `poke()` RE-ARMS `DEBOUNCE_MS` ON EVERY CHANGE,
    // and the mutant this test exists for is a quiet period that is a FIXED timer from the FIRST write:
    // that one fires mid-burst and republishes twice. Back-to-back writes cannot see it (they land inside
    // one window on any machine), so the writes are spaced: 60 of them 40 ms apart.
    //
    // TWO NUMBERS MAKE IT A CLAIM ABOUT THE WATCHER AND NOT ABOUT THE MACHINE. The SPAN must outlive the
    // quiet period (59 gaps of 40 ms is at least 2,360 ms against 2,000, and the span the test actually
    // measured is asserted), and each GAP must be far under it: 40 ms is 50x below the period, so a sleep
    // the machine stretches 2-5x, or the watcher stalling for a few hundred ms, cannot split the burst.
    // (At the shipped 300 ms the same burst was 7/10 red at load 20+: the period IS the watcher's event
    // loop, so a stall longer than it makes one burst two by the watcher's own definition.)
    const WRITES = 60;
    const t0 = Date.now();
    for (let i = 1; i <= WRITES; i++) {
      await Deno.writeTextFile(app.ws + "/src/index.html", "v" + i);
      if (i < WRITES) await sleep(40);
    }
    const span = Date.now() - t0;
    assert(
      span > QUIET_MS,
      `the burst spanned ${span} ms, which does not outlive the ${QUIET_MS} ms quiet period: it proves nothing`,
    );
    await until("a republish", () => app.bridge.regs.length >= 2, app.log);
    // THE WINDOW THE CLAIM RESTS ON: a cycle this burst was owed needs the quiet period to expire AND its
    // build to finish, so one more period is the window in which a second one would have landed.
    await sleep(QUIET_MS + 1_000);
    assertEquals(
      app.bridge.regs.length,
      2,
      `one republish for a ${span} ms burst: ` + await app.log(),
    );
    assertEquals(served(app), "v" + WRITES);
    assertEquals(app.notes(), []);
    // A WATCH CYCLE IS THE BUILD PUSHING BYTES, NOT THE HUMAN ASKING: the start revealed once and the
    // rebuild does not, so a panel the human hid stays hidden while they edit. MUTANT: have watchCycle call
    // publishNow with {reveal: true} (or default every registration to reveal) and this is [true, true].
    assertEquals(app.bridge.regs.map((g) => g.reveal), [true, false]);
  } finally {
    assertEquals(await app.close(), 0);
  }
});

Deno.test("--watch: changes DURING a build are exactly one more cycle, never a second build at once", async () => {
  const app = await up(["--dir", "out", "--build", "sh build.sh", "--watch", "src"], {
    "build.sh": BUILD_SH,
    "src/index.html": "v1",
  });
  try {
    assertEquals(app.bridge.regs.length, 1);
    await Deno.writeTextFile(app.ws + "/slow", ""); // every build now holds its lock for 2s
    await Deno.writeTextFile(app.ws + "/src/index.html", "v2");
    const lock = app.ws + "/out/.lock";
    await until(
      "a watch build to be running",
      () => {
        try {
          Deno.statSync(lock);
          return true;
        } catch {
          return false;
        }
      },
      app.log,
    );
    // Two changes while it runs, FURTHER APART than the debounce, so each is a burst of its own — and
    // still one cycle between them. Then a publish from the agent, racing it into the same output.
    await Deno.writeTextFile(app.ws + "/src/index.html", "v3");
    await sleep(500);
    await Deno.writeTextFile(app.ws + "/src/index.html", "v4");
    // Only the running build is slow: what follows is fast, so a surplus cycle shows inside the wait below.
    await Deno.remove(app.ws + "/slow");
    const pub = await app.call("publish");
    assert(!pub.isError, pub.text + "\n" + await app.log());
    // initial + the cycle that was running + the publish + ONE cycle for the two changes = 4.
    await until("the follow-up cycle", () => app.bridge.regs.length >= 4, app.log);
    await sleep(2_000);
    const log = await app.log();
    assertEquals(app.bridge.regs.length, 4, log);
    assert(!log.includes("TWO BUILDS AT ONCE"), log);
    assertEquals(served(app), "v4");
    assertEquals(app.notes(), []);
  } finally {
    assertEquals(await app.close(), 0);
  }
});

Deno.test("--watch: a build that writes into --dir under a watched path does not trigger itself", async () => {
  // Watching the WORKSPACE, which holds --dir (out/), the log (app.log) — and the build writes out/.
  const app = await up(["--dir", "out", "--build", "sh build.sh", "--watch", "."], {
    "build.sh": BUILD_SH,
    "src/index.html": "v1",
  });
  try {
    await sleep(2_500);
    assertEquals(
      app.bridge.regs.length,
      1,
      "the startup build triggered a cycle:\n" + await app.log(),
    );
    await Deno.writeTextFile(app.ws + "/src/index.html", "v2");
    await until("a republish", () => app.bridge.regs.length >= 2, app.log);
    await sleep(2_000);
    assertEquals(app.bridge.regs.length, 2, "a cycle triggered the next:\n" + await app.log());
    assertEquals(served(app), "v2");
  } finally {
    assertEquals(await app.close(), 0);
  }
});

Deno.test("--watch: a watched path INSIDE --dir with --build is refused at start", async () => {
  const app = await start(["--dir", "out", "--build", "sh build.sh", "--watch", "out/pages"], {
    "build.sh": BUILD_SH,
    "src/index.html": "v1",
    "out/pages/x.html": "x",
  });
  const log = await app.log();
  const code = await app.exited();
  assertEquals(code, 2, log);
  assertEquals(app.bridge.regs.length, 0);
});

Deno.test("--watch: a click that PERSISTS state does not republish the page under the human", async () => {
  // A RULES app watching its whole workspace, no build: the state file lands under `TMPDIR`, which this
  // rig points at the workspace, so it is under "." — without the guard every mechanical click would
  // reload the page.
  const rules = await Deno.readTextFile(
    fromFileUrl(new URL("../loom/library/building-a-loom-app/example/rules.ts", import.meta.url)),
  );
  const app = await up(["--dir", "site", "--watch", "."], {
    "site/index.html": "<h1>bee</h1>",
    "site/rules.ts": rules,
  });
  try {
    await until("the player socket", () => app.bridge.players.size === 1, app.log);
    const ws = new WebSocket(
      "ws://127.0.0.1:" + app.bridge.port + "/session/w1/app/" + APP + "/ws",
    );
    const got: Frame[] = [];
    ws.onmessage = (ev) => got.push(JSON.parse(String(ev.data)));
    await opened(ws);
    for (let i = 0; i < 3; i++) ws.send(JSON.stringify({ event: "bump", data: {} }));
    await until("three answers", () => got.length >= 3, () => JSON.stringify(got));
    const st = JSON.parse((await app.call("state")).text);
    assertEquals(st.static, false);
    assertEquals(st.state.count, 3, "the clicks were persisted, so the state file WAS written");
    await sleep(1_500);
    assertEquals(
      app.bridge.regs.length,
      1,
      "a state write republished the app:\n" + await app.log(),
    );
    ws.close();
  } finally {
    assertEquals(await app.close(), 0);
  }
});

/** Every live process whose command line is exactly `cmd`, as `{pid, ppid}`. Scoped by a unique marker. */
async function processesRunning(cmd: string): Promise<{ pid: number; ppid: number }[]> {
  const out = await new Deno.Command("ps", {
    args: ["-Ao", "pid=,ppid=,command="],
    stdout: "piped",
  })
    .output();
  return new TextDecoder().decode(out.stdout).split("\n").flatMap((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return m && m[3] === cmd ? [{ pid: Number(m[1]), ppid: Number(m[2]) }] : [];
  });
}

Deno.test("stop mid-build: NOTHING the build started survives — asked of the OS, by pid", async () => {
  // A COMPOUND build, so `sh` forks rather than execs: the `sleep` is a GRANDCHILD of the server, which
  // is exactly what signalling `sh` alone orphans (measured: it survives with ppid 1). The fractional,
  // random duration makes the command line unique to this test, so the ps below cannot see a neighbour's.
  const marker = "sleep 30." + String(1000 + Math.floor(Math.random() * 9000));
  const app = await up(["--dir", "out", "--build", "sh build.sh"], {
    "build.sh": BUILD_SH.replace(
      "set -e\n",
      "set -e\nif [ -f hang ]; then " + marker + " && true; fi\n",
    ),
    "src/index.html": "v1",
  });
  let seen: { pid: number; ppid: number }[] = [];
  try {
    assertEquals(app.bridge.regs.length, 1);
    await Deno.writeTextFile(app.ws + "/hang", "");
    // NOT awaited: the answer never comes, because the server is stopped while this publish is building.
    const publishing = app.call("publish").catch(() => {});
    await until("the build's sleep to be running", async () => {
      seen = await processesRunning(marker);
      return seen.length === 1;
    }, app.log);
    const shPid = seen[0].ppid;
    assert(
      shPid !== app.pid,
      "the sleep must be a GRANDCHILD (sh -c forked it), or this proves nothing",
    );
    const { code, sent } = await app.stopLikeTransport(500);
    // THE PATH UNDER TEST: stdin closes while `publish` is awaited, so the server only stops on the SIGTERM
    // that follows — the same order `stopWorker` produces. Not SIGKILL: that would skip our teardown.
    assertEquals(sent, ["stdin closed", "SIGTERM"]);
    await publishing;
    // The server killed the tree BEFORE it exited, so there is nothing to wait for — but a SIGKILLed pid
    // can take a moment to be reaped, so allow one second. The mutant's orphan lives for 30.
    let left: { pid: number; ppid: number }[] = [];
    try {
      await until(
        "the build's sleep to be gone",
        async () => {
          left = await processesRunning(marker);
          return left.length === 0;
        },
        async () => "still running: " + JSON.stringify(left) + "\n" + await app.log(),
        1_000,
      );
    } catch (e) {
      throw new Error("the build ORPHANED a process on stop: " + JSON.stringify(left), {
        cause: e,
      });
    }
    assertEquals(code, 0);
  } finally {
    // Never leave the orphan behind for whoever runs next, even when the assertion above failed.
    for (const p of await processesRunning(marker)) {
      try {
        Deno.kill(p.pid, "SIGKILL");
      } catch { /* gone */ }
    }
    await app.close();
  }
});

Deno.test("--watch: a genuine change in an ANCESTOR of --dir still republishes on this platform", async () => {
  // `ignored()` drops an event naming an ANCESTOR of an ignored path (`site/` and `.` here, above
  // `site/out`), because a write inside --dir also reports its parents. So a change whose ONLY event
  // named that directory would be lost. This proves the watcher also reports the FILE — the event that
  // survives the filter — for an edit to a file sitting directly in such an ancestor.
  const app = await up(["--dir", "site/out", "--build", "sh build.sh", "--watch", "."], {
    "build.sh": "set -e\nmkdir -p site/out\ncp site/src.html site/out/index.html\n",
    "site/src.html": "v1",
  });
  try {
    assertEquals(served(app), "v1");
    await Deno.writeTextFile(app.ws + "/site/src.html", "v2");
    await until("a republish", () => app.bridge.regs.length >= 2, app.log);
    assertEquals(served(app), "v2");
  } finally {
    assertEquals(await app.close(), 0);
  }
});

/**
 * A BUILD HAS FINISHED WHEN IT EXITS, not when every process it started lets go of its output. A build
 * that backgrounds something (a dev server, a `tsc -w`, a stray `&`) leaves a grandchild holding the
 * inherited stdout pipe, and the server waited for EOF on it: registration — startup, and every publish —
 * hung for as long as that grandchild lived.
 */
Deno.test("--build: a build that leaves a background process holding its stdout still registers", async () => {
  const marker = "7.3" + String(Date.now() % 100000);
  const t0 = Date.now();
  const app = await up(["--dir", "out", "--build", "sh build.sh"], {
    "build.sh": [
      "mkdir -p out",
      "cp src/index.html out/index.html",
      "echo built",
      "sleep " + marker + " &",
      "",
    ].join("\n"),
    "src/index.html": "v1",
  });
  const took = Date.now() - t0;
  try {
    assertEquals(served(app), "v1");
    assert(
      took < 5_000,
      "startup took " + took + "ms: it waited for the backgrounded sleep, not the build",
    );
    assertStringIncludes(await app.log(), "build| built");
  } finally {
    await app.close();
    await new Deno.Command("pkill", { args: ["-f", "sleep " + marker] }).output();
  }
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
