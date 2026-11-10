// THE SCOPE: a loombot is a daemon for ONE FOLDER, and this file is about which folder that is.
//
// Xiaohu, 2026-09-23: "loombot will use the folder as the scope for the picker, e.g. if loombot starts from
// ~/workspace, then the picker will be limited to ~/workspace or its subfolders. This would also mean loombot
// will use the config saved in ./.loom/loombot instead of ~/.loom/loombot."
//
// CHILD PROCESSES, mostly, and not because it is thorough: the scope comes from Deno.cwd() and from
// Deno.realPath, neither of which a test can set for its own process without racing every other file in the
// suite (HOME is process-global and cost this suite 3 failures in 5 runs once already -- see the note in
// tests/loombot_routes_test.ts). A spawned loombot owns its cwd, its HOME and its port.
import { assert, assertEquals, assertNotEquals, assertStringIncludes } from "@std/assert";
import { VERSION } from "../loom/version.ts";
import { join } from "@std/path";
import { existsSync } from "@std/fs";
import { cookieName } from "../loombot/auth.ts";
import { serveRegistry } from "../loombot/serve.ts";
import type { RelayBox } from "../loombot/routes.ts";
import { Registry, sessionFolders } from "../loombot/registry.ts";
import { AUTH, DEVICE_ID, enrollDeviceAt, signIn } from "./authed.ts";
import { SessionTable } from "../loombot/sessions.ts";
import { childEnv, scriptedProvider } from "./spawned.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/** A port the OS picked and then released: loombot takes a port, it does not choose one. */
function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

/** A loombot fixture: a scope to serve, a HOME that is somewhere else, and a scripted provider. */
async function fixture(
  prefix: string,
): Promise<{ root: string; home: string; scope: string; script: string }> {
  const root = await scratchDir(prefix);
  // HOME is NOT the scope here, which is the whole point: every path assertion below would pass by accident
  // if it were, since that is exactly what loombot used to do.
  const home = join(root, "home");
  const scope = join(root, "serve");
  // A SIBLING WHOSE NAME STARTS WITH THE SCOPE NAME, for the oldest bug a prefix check has: without the
  // separator, "/x/serve-other" tests as being inside "/x/serve".
  await Deno.mkdir(join(root, "serve-other"), { recursive: true });
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(join(scope, "alpha"), { recursive: true });
  await Deno.mkdir(join(scope, "beta"), { recursive: true });
  const script = join(root, "s.json");
  await Deno.writeTextFile(script, JSON.stringify([{ final: "ACK" }]));
  return { root, home, scope, script };
}

/** loombot, as a real process, in a directory of our choosing. */
function spawnLoombot(opts: {
  cwd: string;
  home: string;
  script: string;
  port: number;
  extra?: string[];
}): Deno.ChildProcess {
  // THE MODEL COMES FROM THIS HOME'S CONFIG FILE (2026-10-05): loombot has no --provider any more, so a
  // hermetic run is an ENTRY, written where the child will read it, and the entry's name is the file's
  // `default` - nothing is passed on the command line for it.
  scriptedProvider(opts.home, opts.script);
  return new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(opts.port),
      // `extra` is loombot's own flags, and ALL of them: there is no separator and no second half.
      ...(opts.extra ?? []),
    ],
    cwd: opts.cwd,
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: opts.home }),
  }).spawn();
}

/** Killed and DRAINED: an unread piped stream is a resource the test sanitizer reports. */
async function stop(child: Deno.ChildProcess): Promise<void> {
  child.kill("SIGKILL");
  await child.status;
  await child.stdout.cancel();
  // A STREAM THE TEST IS ALREADY DRAINING IS LOCKED, and cancelling a locked stream THROWS ("Cannot cancel a
  // locked ReadableStream" - measured 2026-10-05, in the installed-loombot test below, which reads stderr
  // itself so that a failure there can say what the daemon printed). Whoever holds the reader has already
  // promised to drain it, so there is nothing to do here - and a teardown that fails the test it is tearing
  // down is the worst place for that to surface.
  await child.stderr.cancel().catch(() => {});
}

/** Wait until a session SIGNED FOR BY THIS DEVICE is answered, which is the only proof it is really up. */
async function upWithin(port: number, deviceId: string, ms = 15_000): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    try {
      const cookie = await signIn("http://127.0.0.1:" + port, deviceId);
      const r = await fetch("http://127.0.0.1:" + port + "/apis/sessions", { headers: { cookie } });
      await r.body?.cancel();
      if (r.status === 200) return true;
    } catch { /* not listening yet */ }
  }
  return false;
}

/** GET, authenticated, parsed. */
async function get(
  port: number,
  path: string,
  cookie: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch("http://127.0.0.1:" + port + path, { headers: { cookie } });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, json: { raw: text } };
  }
}

/** POST a JSON body, authenticated, parsed. */
async function post(
  port: number,
  path: string,
  body: unknown,
  cookie: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch("http://127.0.0.1:" + port + path, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, json: { raw: text } };
  }
}
Deno.test("scope: loombot serves the folder it was STARTED IN, and every session WORKS there", async () => {
  // The feature, end to end, in the one place it can be observed: a real process, started in a directory
  // that is neither its HOME nor the repository.
  //
  // **THE SCOPE IS THE WORKDIR** every session works in — the read/write grant of every agent this process
  // starts — and what says where a session works is the session's own row, because there is no /dirs. The
  // question is "where does a session work", and the assertions below ask exactly that.
  //
  // WOULD BREAK: a workdir taken from HOME, a workdir taken from the module directory (the way this breaks
  // once installed), an index still written under HOME, a new-session page that does not say where it works,
  // or a POST body whose `path` is read at all.
  const f = await fixture("loombot_scope_cwd_");
  const real = await Deno.realPath(f.scope);
  const realHome = await Deno.realPath(f.home);
  const port = freePort();
  const deviceId = await enrollDeviceAt(f.scope);
  const child = spawnLoombot({ cwd: f.scope, home: f.home, script: f.script, port });
  try {
    assert(await upWithin(port, deviceId), "loombot came up and answered an authenticated request");
    const cookie = await signIn("http://127.0.0.1:" + port, deviceId);

    // THE WORKDIR, ASKED THE WAY A PAGE ASKS IT NOW. The grant used to be stated on `/` in one sentence
    // (`#grant`) and stopped on 2026-10-22, when `/` became the session document — the same document the relay
    // client serves, which has no directory of this machine to name. `GET /apis/instance` still answers
    // `scope` to a loopback caller, which is what a page reads it from.
    const page = await get(port, "/", cookie);
    assertEquals(page.status, 200);
    assert(
      !String(page.json.raw).includes("new folder"),
      "the picker asks nothing about a directory",
    );
    const info = await get(port, "/apis/instance", cookie);
    assertEquals(
      info.json.scope,
      real,
      "and the scope it serves is the directory it was started in",
    );

    // A PATH IN THE BODY IS NOT READ. This is what replaced the confinement check: there is no path to
    // confine, so a body naming HOME starts a session in the WORKDIR, and the row says so.
    const made = await post(
      port,
      "/apis/sessions",
      { path: realHome, text: "say something" },
      cookie,
    );
    assertEquals(made.status, 200, JSON.stringify(made.json));
    const rows = await get(port, "/apis/sessions", cookie);
    const row = (rows.json as unknown as Array<{ id: string; path: string; title: string }>)[0];
    assertEquals(
      row.path,
      real,
      "the session works in the loombot workdir, not where the body pointed",
    );
    assertEquals(row.title, "say something", "and the first request is its name");
    assertEquals(made.json.id, row.id);

    // **THE LIST IS THE SCOPE'S OWN FOLDERS, WHICH IS THE OPPOSITE OF WHAT WAS HERE** (2026-11-08). It used
    // to be one machine-level file under HOME — `~/.loom/loombot/sessions.json` — on the argument that a
    // loombot has to be able to list a session it is not in. That argument went with the route that could
    // carry a path, and the rename of the daemon's directory under `~/.loom` showed what it cost: the file
    // loombot wrote an empty one, and the list vanished. Now a session IS a folder under the scope.
    assertEquals(sessionFolders(real).length, 1, "the session list is the scope's own folders");
    assert(
      !existsSync(join(f.home, ".loom", "loombot", "sessions.json")),
      "and nothing about a session is written under HOME any more",
    );
  } finally {
    await stop(child);
    await Deno.remove(f.root, { recursive: true }).catch(() => {});
  }
});

Deno.test("scope: there is no /dirs, no /dirs/new, and no path anybody reads", async () => {
  // **A BROWSER HAS NOTHING TO ASK FOR**, so `GET /dirs` and `POST /dirs/new` are 404s: a URL nobody serves
  // owes a stale bookmark a 404 rather than a redirect, and there is no per-session path left for a
  // confinement check to guard.
  //
  // WHAT IS PINNED HERE IS WHAT A STRANGER CAN SEE: the two routes are 404s, the folder maker makes nothing,
  // and a `path` in the body of POST /apis/sessions is NOT READ — a `~` cannot be checked as `<cwd>/~` and then
  // registered as HOME, because there is no such check to reach. Impossible beats guarded.
  const f = await fixture("loombot_scope_picker_");
  const real = await Deno.realPath(f.scope);
  const realHome = await Deno.realPath(f.home);
  const port = freePort();
  const deviceId = await enrollDeviceAt(f.scope);
  const child = spawnLoombot({ cwd: f.scope, home: f.home, script: f.script, port });
  try {
    assert(await upWithin(port, deviceId), "loombot came up");
    const cookie = await signIn("http://127.0.0.1:" + port, deviceId);
    for (const p of ["/dirs", "/dirs?path=" + encodeURIComponent(realHome)]) {
      const r = await get(port, p, cookie);
      assertEquals(r.status, 404, `${p} must be gone: ${JSON.stringify(r.json)}`);
    }
    const mk = await post(
      port,
      "/dirs/new",
      { parent: real, name: "made-by-the-old-page" },
      cookie,
    );
    assertEquals(mk.status, 404, "and so is the folder maker");
    assert(!existsSync(join(real, "made-by-the-old-page")), "which made nothing");

    // A PATH IN THE BODY IS IGNORED, including `~`: the session works in the workdir either way.
    const sneaky = await post(port, "/apis/sessions", { path: "~", text: "hello" }, cookie);
    assertEquals(sneaky.status, 200, JSON.stringify(sneaky.json));
    const rows = await get(port, "/apis/sessions", cookie);
    assertEquals(
      (rows.json as unknown as Array<{ path: string }>)[0].path,
      real,
      "the workdir, not HOME",
    );
  } finally {
    await stop(child);
    await Deno.remove(f.root, { recursive: true }).catch(() => {});
  }
});
Deno.test("scope: --scope is REFUSED — the scope IS the directory loombot was started in", async () => {
  // **THE FLAG IS GONE** (Xiaohu, 2026-10-05), and the refusal is what is worth pinning, because a person
  // with `--scope` in a script or a launchd plist has to be told where it went: the directory itself, which
  // a shell already says with `cd` and a service manager with `WorkingDirectory=`. It used to override the
  // cwd and be resolved with `Deno.realPath`; the resolution below is unchanged (`serve.ts`), and what is
  // gone is the second way of saying which folder this is.
  //
  // WOULD BREAK: accepting `--scope` again (the parse has nothing to put it in), or refusing it with
  // "unknown option" (true, and useless: the answer is the working directory, not another spelling).
  const f = await fixture("loombot_scope_flag_");
  const link = join(f.root, "link-to-serve");
  await Deno.symlink(f.scope, link);
  const port = freePort();
  const child = spawnLoombot({
    cwd: f.scope,
    home: f.home,
    script: f.script,
    port,
    extra: ["--scope", link],
  });
  const exited = await Promise.race([
    child.status,
    new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
  ]);
  if (exited === null) {
    await stop(child);
    throw new Error("loombot never exited on --scope");
  }
  const said = new TextDecoder().decode(await new Response(child.stderr).arrayBuffer());
  await child.stdout.cancel();
  assertEquals(exited.code, 2, said);
  assertStringIncludes(
    said,
    "--scope is not a loombot flag",
    "the refusal names the flag that was typed: " + said,
  );
  assertStringIncludes(
    said,
    "the scope IS the directory you started loombot in",
    "and where it went",
  );
  assertStringIncludes(said, "WorkingDirectory", "including the service-manager spelling of it");
  await Deno.remove(f.root, { recursive: true }).catch(() => {});
});

Deno.test("scope: two loombots cannot share a port, and the refusal is ONE sentence", async () => {
  // THE FIRST THING a second scope hits. Deterministic and explanatory beats auto-picking silently: the
  // address is printed once and then lives in a bookmark, so a loombot that quietly moved to another port is a
  // loombot you cannot find.
  //
  // **ONE LINE, BECAUSE THE BIND IS THE LOCK** (card t20261028-232753-abce): the kernel refuses the second
  // listener, so nothing here needs a lock file, a pid file or a scan of the workdir - what a person is owed
  // is the sentence and nothing else. The port, that another loombot is the likeliest holder, and `--port`.
  // The parenthetical is what the probe can add, and it goes INSIDE that sentence rather than after it.
  //
  // WOULD BREAK: picking a free port instead of refusing, exiting 0, a second line of any kind, a stack
  // trace, dialling the relay before a port is held (`relay:` in this log IS that dial), or disturbing the
  // loombot that already had the port.
  const a = await fixture("loombot_scope_port_a_");
  const b = await fixture("loombot_scope_port_b_");
  const realA = await Deno.realPath(a.scope);
  const realB = await Deno.realPath(b.scope);
  const port = freePort();
  const deviceId = await enrollDeviceAt(a.scope);
  const first = spawnLoombot({ cwd: a.scope, home: a.home, script: a.script, port });
  try {
    assert(await upWithin(port, deviceId), "the first loombot has the port");
    const second = spawnLoombot({ cwd: b.scope, home: b.home, script: b.script, port });
    // A DEADLINE, because the behaviour this rules out is a process that KEEPS RUNNING on some other port:
    // waiting on status alone would HANG for that mutant instead of failing, and Deno test has no default
    // timeout (this suite has already spent four minutes on one such wait -- see tests/authed.ts).',
    const exited = await Promise.race([
      second.status,
      new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
    ]);
    if (exited === null) {
      await stop(second);
      throw new Error(
        "the second loombot never exited: it took a different port instead of refusing, which is the one " +
          "outcome this test exists to forbid",
      );
    }
    const said = new TextDecoder().decode(await new Response(second.stderr).arrayBuffer());
    await second.stdout.cancel();
    assertEquals(exited.code, 2, "the second loombot REFUSES rather than moving: " + said);
    assertEquals(
      said.trimEnd().split("\n").length,
      1,
      "ONE sentence, and nothing else on stderr: " + said,
    );
    assertStringIncludes(said, "port " + port + " is already in use");
    assertStringIncludes(said, "another loombot is probably already running there");
    assertStringIncludes(said, realA, "and names the scope that holds it: " + said);
    assertStringIncludes(said, realB, "and its own, so the two are distinguishable");
    assertStringIncludes(said, "--port", "and says what to do about it");
    assert(
      !said.includes("relay:"),
      "and it never dialled the relay, because it never held a port: " + said,
    );
    // THE FIRST ONE IS UNTOUCHED: still the first scope, still answering.
    const still = await (await fetch("http://127.0.0.1:" + port + "/apis/instance")).json();
    assertEquals(still.scope, realA, "the loombot that had the port is still serving it");
  } finally {
    await stop(first);
    await Deno.remove(a.root, { recursive: true }).catch(() => {});
    await Deno.remove(b.root, { recursive: true }).catch(() => {});
  }
});

Deno.test("scope: GET /apis/instance answers loopback only, because it is how the message above is written", async () => {
  // The route exists for one caller: a loombot that just failed to bind a port. It is unauthenticated, so what
  // keeps it honest is that it says ONE thing - WHICH LOOMBOT THIS IS - and only to this machine.
  //
  // `version` AND `hostname` RIDE WITH `scope` BECAUSE THEY ARE THE SAME ANSWER (2026-10-17): a page that
  // names the machine it is showing needs its name from somewhere, and this route already had to know its
  // own directory and already refuses everyone but this machine. None of the three is a secret and none of
  // them is about anything but this process, which is the property the sentence above is protecting.
  // `scope` IS the work directory: it is the directory loombot was started in.
  const dir = await scratchDir("loombot_instance_");
  const reg = new Registry({
    workdir: dir,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: dir });
  const port = (srv.addr as Deno.NetAddr).port;
  try {
    // NO COOKIE, deliberately: a process starting up has no session and cannot get one.
    const res = await fetch("http://127.0.0.1:" + port + "/apis/instance");
    const body = await res.json();
    assertEquals(res.status, 200);
    assertEquals(
      body,
      {
        loombot: true,
        scope: dir,
        version: VERSION,
        hostname: Deno.hostname(),
        // THE SERVER'S OWN IDENTITY AND THE PORT IT SERVES ON (2026-11-10, card t20261110-214539-c416):
        // this rig never minted a relay section, so there is no id to report and `null` is the honest
        // answer. The PORT is the one the socket is really on, which is why this rig - started on 0 -
        // still reads a true number rather than the 0 it was told.
        server: { id: null, port },
        // AND NO RELAY: `relay` is this machine's own link, absent because `serveRegistry` was given no box.
        relay: null,
      },
      "which server this is: the directory it runs in, its version, the host it is on, and the identity " +
        "it dials as (none, unbound) on the port it serves",
    );
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

/**
 * **`/apis/instance` REPORTS THE SERVER: THE ID IT DIALS AS, THE PORT IT SERVES ON, AND ITS LINK**
 * (2026-11-10, card t20261110-214539-c416).
 *
 * WHY THIS IS A TEST AND NOT A SENTENCE: on 2026-11-09 this machine went unreachable after a relay deploy and
 * nothing anywhere could answer "is its link trying, and since when" - so the only tool anyone had was
 * `restart it`. The three fields below are the answer, and they come from the two owners of the facts: the id
 * and the port from the link box (`serve.ts`, which derives it from this workdir's key and the port this
 * process serves on), the state and the failure count from `Reconnect` (`relay/protocol.ts`).
 *
 * WOULD BREAK: a route that reported the port it was TOLD (this rig starts on 0), a `relay` that was this
 * file's own opinion rather than the box's, or an id remembered at boot (a Bind press mints the key mid-life,
 * which is why the box's `identity()` is called per request).
 */
Deno.test("scope: /apis/instance reports the server id, its port and its link (2026-11-10)", async () => {
  const ID = "58f5a49a351bd99d17561dc26cc108c2";
  const dir = await scratchDir("loombot_instance_identity_");
  const reg = new Registry({
    workdir: dir,
    sessionOptions: () => ({
      maxContext: DEFAULT_MAX_CONTEXT,
      workdir: "",
      provider: "scripted:[]",
      task: "",
      mode: "interactive",
    }),
  });
  const relay: RelayBox = {
    isOn: () => true,
    start: () => Promise.resolve(),
    stop: () => {},
    tunnelMark: "",
    identity: () => Promise.resolve(ID),
    link: () => ({ state: "reconnecting", failures: 3, since: 1_760_000_000_000 }),
  };
  const srv = serveRegistry(reg, 0, { ...AUTH, scope: dir, relay });
  const port = (srv.addr as Deno.NetAddr).port;
  try {
    // NO COOKIE: this route is above the guard on purpose, because the caller it exists for has no session.
    const body = await (await fetch("http://127.0.0.1:" + port + "/apis/instance")).json() as {
      server?: { id: string | null; port: number };
      relay?: { state: string; failures: number; since: number } | null;
    };
    assertEquals(body.server, { id: ID, port }, "the id it dials as, and the port it serves on");
    assertNotEquals(
      body.server?.port,
      0,
      "the port reported is the one the socket is on, not the 0 this rig asked for",
    );
    assertEquals(
      body.relay,
      { state: "reconnecting", failures: 3, since: 1_760_000_000_000 },
      "the link's own state machine, as the box reports it",
    );
  } finally {
    await srv.shutdown();
    await reg.closeAll();
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
});

Deno.test("scope: two instances have DIFFERENT cookie names, so neither ends the other session", async () => {
  // **BROWSERS DO NOT SCOPE COOKIES BY PORT.** Two loombots on 127.0.0.1 are one cookie jar, so with one name
  // between them logging into the second OVERWRITES the first -- and the symptom is not an error but a
  // session that drops on the instance you were not looking at. The name carries a hash of the scope for
  // exactly this reason (loombot/auth.ts cookieName).
  //
  // **THE SAME DEVICE ON BOTH, deliberately.** Two different devices would make this test pass for the wrong
  // reason: the signature would refuse the foreign cookie whatever it was called, so the NAME -- the thing
  // under test -- would not be exercised at all. One token is the sharp case and the realistic one, since a
  // person running two loombots runs them with the token in their shell profile.
  //
  // WOULD BREAK: one name for every instance (cookieName ignoring the scope), or a lookup that matched the
  // shared PREFIX instead of the whole name.
  const a = await scratchDir("loombot_cookie_a_");
  const b = await scratchDir("loombot_cookie_b_");
  // A pure function of the scope: the same folder is the same instance across restarts, two folders are two.
  assertEquals(cookieName(a), cookieName(a), "the name is stable for one scope");
  assertNotEquals(cookieName(a), cookieName(b), "and different for two");
  const mk = (scope: string) => {
    const reg = new Registry({
      workdir: scope,
      sessionOptions: () => ({
        maxContext: DEFAULT_MAX_CONTEXT,
        workdir: "",
        provider: "scripted:[]",
        task: "",
        mode: "interactive",
      }),
    });
    // TWO INSTANCES ARE TWO TABLES: a session id is found in the table that minted it, so a shared table here
    // would make "neither authenticates the other" untestable.
    const sessions = new SessionTable();
    const srv = serveRegistry(reg, 0, { ...AUTH, sessions, scope });
    return { reg, srv, sessions, port: (srv.addr as Deno.NetAddr).port };
  };
  const A = mk(a);
  const B = mk(b);
  /** A session for one instance: the device signs one where it wants in, and the name is the instance's. */
  const login = async (s: { sessions: SessionTable }, scope: string): Promise<string> =>
    cookieName(scope) + "=" + (await s.sessions.mint(DEVICE_ID)).id;
  const ok = async (port: number, cookie: string) => {
    const res = await fetch("http://127.0.0.1:" + port + "/apis/sessions", { headers: { cookie } });
    await res.body?.cancel();
    return res.status;
  };
  try {
    const cookieA = await login(A, a);
    const cookieB = await login(B, b);
    assertNotEquals(
      cookieA.split("=")[0],
      cookieB.split("=")[0],
      "the two instances plant cookies under different NAMES: " + cookieA + " / " + cookieB,
    );

    // NEITHER AUTHENTICATES THE OTHER: an id lives in the table that minted it, and two instances are two.
    assertEquals(
      await ok(B.port, cookieA),
      401,
      "the first instance cookie is not a session on the second",
    );
    assertEquals(await ok(A.port, cookieB), 401, "and the other way round");

    // **NOR DESTROYS IT.** A browser sends every cookie it holds for 127.0.0.1 to both, which is what this
    // header is: two names, one jar. Each server finds its own and ignores the other, so logging into the
    // second does not log you out of the first.
    const jar = cookieA + "; " + cookieB;
    assertEquals(await ok(A.port, jar), 200, "the first session survives the second login");
    assertEquals(await ok(B.port, jar), 200, "and the second is live at the same time");
  } finally {
    await A.srv.shutdown();
    await B.srv.shutdown();
    await A.reg.closeAll();
    await B.reg.closeAll();
    await Deno.remove(a, { recursive: true }).catch(() => {});
    await Deno.remove(b, { recursive: true }).catch(() => {});
  }
});

Deno.test("scope: the INSTALLED loombot scopes itself to the CALLER cwd, not the repo it was installed from", async () => {
  // **THE TEST THE OTHERS CANNOT BE.** Everything above runs loombot/main.ts by path, out of the repository --
  // and the whole feature is "the folder you start it in", which is exactly the kind of thing that works
  // under `deno task loombot` and breaks once installed: an installed launcher lives in ~/.deno/bin and runs a
  // source file somewhere else, so anything resolved relative to the module, the launcher, or the install
  // root would give every invocation one scope no matter where it was typed.
  //
  // A REAL `deno install`, into a temp --root so the real ~/.deno/bin is untouched. Measured at ~7s, which is
  // what this property costs; the alternative is finding out from a person that the installed command serves
  // the wrong folder.
  //
  // WOULD BREAK: a scope from import.meta / the module directory, or from the launcher location.
  const f = await fixture("loombot_scope_installed_");
  const real = await Deno.realPath(f.scope);
  const installRoot = join(f.root, "install");
  const repo = new URL("..", import.meta.url).pathname;
  const install = await new Deno.Command(Deno.execPath(), {
    args: [
      "install",
      "-g",
      "-f",
      "-A",
      "-c",
      join(repo, "deno.json"),
      "-n",
      "loombot",
      "--root",
      installRoot,
      join(repo, "loombot", "main.ts"),
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  assert(
    install.success,
    "deno install: " + new TextDecoder().decode(install.stderr),
  );
  const binary = join(installRoot, "bin", "loombot");
  assert(existsSync(binary), "the installed command is at " + binary);

  const port = freePort();
  // AND THE MODEL, in the file that daemon reads (2026-10-05): the installed command has no `--provider` and
  // no separator, so a hermetic run is an entry named by the config's `default`.
  scriptedProvider(f.home, f.script);
  const deviceId = await enrollDeviceAt(f.scope);
  // THE INSTALLED COMMAND, run BY NAME from inside the folder it should serve -- which is how a person runs
  // it, and the only way the cwd and the install root are different directories.
  const child = new Deno.Command(binary, {
    args: ["--port", String(port)],
    cwd: f.scope,
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: f.home }),
  }).spawn();
  // DRAINED AND KEPT, so a failure here says what the daemon said. An assertion message of "came up" with no
  // daemon output is a test that costs a debugging session (`spawned.ts` `stopLoombot` drains for the same
  // reason: an unread pipe is also a resource the sanitizer reports).
  let said = "";
  (async () => {
    for await (const chunk of child.stderr) said += new TextDecoder().decode(chunk);
  })();
  try {
    assert(
      await upWithin(port, deviceId, 30_000),
      "the installed loombot came up: " + said.trim().slice(0, 600),
    );
    const cookie = await signIn("http://127.0.0.1:" + port, deviceId);
    // WHAT THE WORKDIR IS, asked the way a page can still ask it: `GET /apis/instance` answers `scope` to a
    // loopback caller. The page at `/` used to SAY it (`#grant`, "this session may read and write X") and
    // stopped on 2026-10-22, when `/` became the session document — the same document the relay client
    // serves, which has no directory of this machine to name.
    const info = await get(port, "/apis/instance", cookie);
    assertEquals(
      info.json.scope,
      real,
      "the workdir is the directory the COMMAND was run in",
    );
    assert(
      !existsSync(join(repo, ".loom", "loombot")),
      "and nothing was written into the repository the binary was installed from",
    );
    const opened = await post(port, "/apis/sessions", { text: "hello" }, cookie);
    assertEquals(opened.status, 200, JSON.stringify(opened.json));
    // **THE LIST IS THE WORKDIR'S OWN FOLDERS** (2026-11-08): the session that was just created is
    // `<real>/.loom/sessions/<id>/`, and that is where the panel reads it from — nothing about it is kept
    // under HOME, and nothing about it is kept in the repository the binary came from, which is the bug this
    // whole test is about.
    assertEquals(
      sessionFolders(real),
      [String(opened.json.id)],
      "one session, a folder under the workdir the command was run in",
    );
  } finally {
    await stop(child);
    await Deno.remove(f.root, { recursive: true }).catch(() => {});
  }
});

Deno.test("scope: a port held by something that is NOT a loombot is the same ONE sentence", async () => {
  // The other half of the conflict message. `scopeHolding` returns null for every way of not knowing -- a
  // plain HTTP server, something that is not HTTP at all, a hang -- and the sentence has to hold without a
  // scope to name: what the probe could not learn is said in the parenthetical, and the rest of it (the
  // port, that a loombot is the likeliest holder, `--port`) is true either way. An unidentified holder is not
  // worth a second line.
  const f = await fixture("loombot_scope_notloombot_");
  const port = freePort();
  const squatter = Deno.serve(
    { hostname: "127.0.0.1", port, onListen() {} },
    () => new Response("hi"),
  );
  try {
    const child = spawnLoombot({ cwd: f.scope, home: f.home, script: f.script, port });
    const exited = await Promise.race([
      child.status,
      new Promise<null>((r) => setTimeout(() => r(null), 20_000)),
    ]);
    if (exited === null) {
      await stop(child);
      throw new Error("loombot never exited on a taken port");
    }
    const said = new TextDecoder().decode(await new Response(child.stderr).arrayBuffer());
    await child.stdout.cancel();
    assertEquals(exited.code, 2, said);
    assertEquals(said.trimEnd().split("\n").length, 1, "ONE sentence here too: " + said);
    assertStringIncludes(said, "port " + port + " is already in use");
    assertStringIncludes(said, "another loombot is probably already running there");
    assertStringIncludes(
      said,
      "not a loombot",
      "and says the holder could not be identified: " + said,
    );
    assertStringIncludes(said, "--port");
    assert(!said.includes("relay:"), "and it did not dial: " + said);
  } finally {
    await squatter.shutdown();
    await Deno.remove(f.root, { recursive: true }).catch(() => {});
  }
});

// THE TWO `label` TESTS ARE DELETED WITH THE FIELD (2026-10-01), and this note is what stands in for them.
//
// They pinned the one thing in the panel that depended on the registry being handed the scope: a row's
// directory, shortened against the scope and then against home (`label` in `registry.ts`). A ROW HAS NO
// DIRECTORY ON IT ANY MORE — the boundary is the loombot workdir, so every row of one loombot carries the same
// string and a label for it told nobody anything — so `label`, the `scope` option on the Registry and the
// two tests that measured them went together. What a person reads instead is the created-at time;
// `tests/loombot_panel_test.ts` has the row itself, and the end-to-end test above has the one scope assertion
// that still means something: WHERE A SESSION WORKS.

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
