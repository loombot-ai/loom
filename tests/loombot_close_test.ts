// THE DEV-ONLY CLOSE, end to end: a real loombot in its own process, the route it registers, the page it
// serves, and the shutdown that route runs.
//
// WHY A CHILD PROCESS, and not `serveRegistry` in this one. Every other loombot route test drives a server
// inside the runner; this route's whole job is to END the daemon, and its end is `Deno.exit(0)` — which is
// unobservable from the process that calls it and unacceptable if it were. So the daemon under test is
// SPAWNED here, on a port of its own, with HOME and the scope under a temp directory, and every claim
// after the close is made by THIS process about what the child left behind.
//
// WHAT EACH MEASUREMENT IS, and why it is the one that settles the question:
//
//   (a) `POST /apis/close` ends the daemon, and the exit code is the Ctrl-C path's own 0 (the route calls the
//       same function the signal listener does — `loombot/serve.ts`).
//   (b) WITH `LOOM_PROD=1` THERE IS NO ROUTE: the answer is the handler's own 404, not a 403 and not a 401,
//       and the served page carries no control either. Measured on a second spawned daemon, because it is
//       a different process's behaviour.
//   (c) THE SHUTDOWN IS THE CLEAN ONE, asserted by what a FLUSH LEAVES rather than by which function ran:
//       `<run>/meta.json` is written only at close (`loom/traces.ts`, `Session.#close`; a turn never writes
//       it), and the child a scripted turn spawned is GONE. BOTH are asserted in the state they hold
//       BEFORE the close, so neither can pass by having been true all along.
//   (d) the served panel carries the item in dev.
//
// TWO WAYS A GREEN RUN WOULD MEAN NOTHING, both written around here:
//   - THE CONVERSATION FILE IS NOT EVIDENCE. `conversation.jsonl` is appended by every turn and exists
//     long before any close; the run summary is the file only a teardown writes.
//   - THE DAEMON THIS FILE CLOSES MUST BE ONE IT SPAWNED. A close that reached the runner would take the
//     suite with it, silently — hence the pid check below and the `finally` that kills the whole tree.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { SHEET_TEXT } from "../shared/sheet_text.ts";
import { enrollDeviceAt, signIn } from "./authed.ts";
import { existsSync } from "@std/fs";
import { join } from "@std/path";
import { until } from "./poll.ts";
import { childEnv, killTree, pidAlive, scriptedProvider } from "./spawned.ts";

import { PANEL_JS } from "./page_script.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";
import { minified } from "./css_rules.ts";

/** The token every daemon here is started with, and the one the cookie is minted from. */

/** The file the scripted turn writes its child's pid into, inside the session's workdir. */
const PID_FILE = "child.pid";
/** And the pid of a BOUNDED `sh()` still in flight, in a process group of its own. */
const JOB_FILE = "job.pid";

/** A port the OS picks and releases: loombot TAKES a port rather than choosing one. */
function freePort(): number {
  const probe = Deno.listen({ port: 0 });
  const port = (probe.addr as Deno.NetAddr).port;
  probe.close();
  return port;
}

/** A spawned loombot and the four things every assertion here needs about it. */
interface Daemon {
  child: Deno.ChildProcess;
  port: number;
  /** The scope, REALPATH'd: the cookie NAME is a hash of it (`loombot/auth.ts`), and the daemon resolved
   * its own before it began listening. */
  scope: string;
  /** The device this daemon's table knows: enrolled BEFORE it started, since a spawned loombot has no terminal to print a code in. */
  deviceId: string;
  /** Everything it has said on stdout or stderr so far — so a failure says WHY it never came up. */
  said(): string;
  /** The whole tree, killed and DRAINED: an unread piped stream is a resource the test sanitizer reports. */
  stop(): Promise<void>;
}

/**
 * A real loombot, in its own process, serving its own temp scope with its own HOME.
 *
 * `LOOM_PROD` is PINNED in both directions rather than inherited: a value exported in the shell that runs
 * the suite must not decide which of these daemons is the release — the two tests below are the same test
 * with that one variable moved.
 */
async function startDaemon(opts: {
  home: string;
  scope: string;
  script: string;
  env?: Record<string, string>;
}): Promise<Daemon> {
  const port = freePort();
  // A SPAWNED loombot cannot be paired with: the code goes to a terminal, and it has none. So the device is
  // written into ITS table first (`serve.ts` reads `devicesPath(scope)` at startup - the SCOPE, not the home,
  // since 2026-10-18) and a session is signed for afterwards — the flow a browser runs, with the one step
  // that needs a person removed.
  const deviceId = await enrollDeviceAt(opts.scope);
  // THE KEY FILE, not a flag (2026-10-03): written into this daemon's HOME so the test already knows the key.
  // THE MODEL COMES FROM THIS HOME'S CONFIG FILE (2026-10-05): loombot has no --provider and no separator,
  // so a hermetic run is an ENTRY in the child's own HOME.
  scriptedProvider(opts.home, opts.script);
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      new URL("../loombot/main.ts", import.meta.url).pathname,
      "--port",
      String(port),
    ],
    cwd: opts.scope,
    stdout: "piped",
    stderr: "piped",
    env: childEnv({ HOME: opts.home, LOOM_PROD: "", ...opts.env }),
  }).spawn();
  // READ AS IT RUNS, not at the end: a daemon that refuses to boot says so on stderr, and the pipe is
  // exactly what a test that only awaits the port would never look at.
  let said = "";
  const decoder = new TextDecoder();
  const drains = [child.stdout, child.stderr].map((stream) =>
    (async () => {
      for await (const chunk of stream) said += decoder.decode(chunk);
    })().catch(() => {/* the pipe went with the process */})
  );
  return {
    child,
    port,
    deviceId,
    scope: await Deno.realPath(opts.scope),
    said: () => said,
    stop: async () => {
      await killTree(child);
      await Promise.all(drains);
    },
  };
}

/** The cookie a paired browser holds here: a session SIGNED FOR by the device this daemon already knows. */
const cookies = new WeakMap<Daemon, Promise<string>>();
function cookieOf(d: Daemon): Promise<string> {
  const held = cookies.get(d);
  if (held !== undefined) return held;
  const made = signIn("http://127.0.0.1:" + d.port, d.deviceId);
  // Cached only once it WORKS: `upWithin` retries, and a remembered failure would make every retry the same
  // answer - the first attempt happens before the port is listening.
  made.then(() => cookies.set(d, made)).catch(() => {});
  return made;
}

async function req(
  d: Daemon,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: string }> {
  const headers = new Headers(init.headers);
  headers.set("cookie", await cookieOf(d));
  const res = await fetch("http://127.0.0.1:" + d.port + path, { ...init, headers });
  return { status: res.status, body: await res.text() };
}

/**
 * EVERYTHING A BROWSER IS SENT FOR A PAGE: the document and the script files it names. The panel's code, and
 * the dev-only control in it, is in the script file (`loombot/page_assets.ts`), so a document read alone would
 * make every "is not in the bytes" assertion below true of any build.
 */
async function pageBytes(d: Daemon, path: string): Promise<{ status: number; body: string }> {
  const doc = await req(d, path);
  let body = doc.body;
  for (const m of doc.body.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) {
    body += "\n" + (await req(d, m[1])).body;
  }
  return { status: doc.status, body };
}

/** The call the dev-only control makes, in either quote the minifier may have left it with. */
const CLOSE_CALL = /fetch\(["']\/apis\/close["']/;

/** POST as a browser does it: the cookie, and JSON when there is a body. */
function post(d: Daemon, path: string, body?: unknown): Promise<{ status: number; body: string }> {
  return req(
    d,
    path,
    body === undefined ? { method: "POST" } : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

/** Up when a request carrying the cookie is answered 200 — the only proof, since a 401 means it is up
 * and refusing. Bounded: `deno test` has no default timeout, so an unbounded wait reports nothing. */
async function upWithin(d: Daemon, ms = 30_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      if ((await req(d, "/apis/sessions")).status === 200) return true;
    } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/**
 * Wait for the child to END, bounded, and report its exit code.
 *
 * An unbounded `await child.status` is how a test that HANGS reports nothing at all — the same trap
 * `tests/loombot_pairing_test.ts` records costing a whole gate run.
 */
async function exitWithin(child: Deno.ChildProcess, ms: number): Promise<number | "still running"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      child.status.then((s) => s.code),
      new Promise<"still running">((r) => {
        timer = setTimeout(() => r("still running"), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is this pid still a process? THE KERNEL ANSWERS ABOUT ONE PID (signal 0, which a zombie answers too); `ps`
 * asks a table that can fail (2026-11-09: this assertion red inside the suite - "the child the turn spawned
 * is not running" - while the child was running, because `ps` printed nothing under the suite's own
 * concurrency). The `ps` fallback that used to follow could only turn a dead pid into "alive", so it went.
 */
function alive(pid: number): Promise<boolean> {
  return Promise.resolve(pidAlive(pid)); // a promise, so the call sites keep their shape
}

/** The run directory inside a session's folder: `<workdir>/.loom/sessions/<id>/run-<stamp>/`
 * (`loom/sessions.ts` `runDir`). */
async function runDirOf(scope: string, id: string): Promise<string> {
  const folder = join(scope, ".loom", "sessions", id);
  for await (const entry of Deno.readDir(folder)) {
    if (entry.isDirectory && entry.name.startsWith("run-")) return join(folder, entry.name);
  }
  throw new Error("no run directory under " + folder + " — the session never started");
}

/** A temp scope and HOME, plus a script file the daemon's provider will read. */
async function tempRig(
  prefix: string,
): Promise<{ root: string; home: string; scope: string; script: string }> {
  const root = await scratchDir(prefix);
  const home = join(root, "home");
  const scope = join(root, "scope");
  await Deno.mkdir(home, { recursive: true });
  await Deno.mkdir(scope, { recursive: true });
  return { root, home, scope, script: join(root, "script.json") };
}

Deno.test("close: POST /apis/close ends the daemon through the Ctrl-C teardown — the flush is the proof", async () => {
  const rig = await tempRig("loombot-close-");
  // ONE SCRIPTED TURN THAT LEAVES PROCESSES RUNNING UNDER THE AGENT. The code runs in a REPL — a process
  // loom spawned — and the `sleep` inside it is that repl's child; `exec` keeps the pid the shell had, so
  // the number written to disk is the process that must be gone. The code returns at once, so the turn
  // ends with both still up: exactly the state a close has to clean up.
  await Deno.writeTextFile(
    rig.script,
    JSON.stringify([{
      tool: "repl_run",
      args: {
        code: "const c = new Deno.Command('sh', { args: ['-c', 'echo $$ > " + PID_FILE +
          "; exec sleep 300'] }).spawn(); " +
          // AND a BOUNDED `sh()` still in flight: it leads a group of its OWN, which the repl's group kill
          // does not reach (`loom/proctree.ts`, section 2) — the close must take it from the repl's group file.
          "sh('echo $$ > " + JOB_FILE +
          "; exec sleep 304 >/dev/null 2>&1', { killAfterSec: 600 }); " +
          "return 'spawned ' + c.pid;",
      },
    }]),
  );
  const daemon = await startDaemon(rig);
  let job = 0;
  try {
    assert(
      daemon.child.pid !== Deno.pid,
      "the daemon under test is a process THIS FILE spawned — the runner's own pid would take the suite",
    );
    const up = await upWithin(daemon);
    assert(up, "loombot never came up. It said:\n" + daemon.said());

    // (d) THE PANEL, in dev, before anything is closed: the item is in the bytes this server serves.
    const page = await pageBytes(daemon, "/");
    assertEquals(page.status, 200, "the home page did not answer");
    assertStringIncludes(page.body, "Stop loom", "the dev page carries the close control");
    assert(CLOSE_CALL.test(page.body), "and the control that calls the route");

    // (a)/(c) A SESSION WITH SOMETHING RUNNING UNDER IT.
    const made = await post(daemon, "/apis/sessions", { text: "spawn a child that outlives you" });
    assertEquals(made.status, 200, "the session this close is about did not start: " + made.body);
    const id = (JSON.parse(made.body) as { id: string }).id;

    // AND ON THE CONVERSATION PAGE TOO: the sheet is drawn from the panel markup BOTH pages carry, so a dev
    // can close the daemon from wherever they are. Read off the served bytes rather than the module, like the
    // home page above.
    const convo = await pageBytes(daemon, "/session/" + encodeURIComponent(id));
    assertEquals(convo.status, 200, "the conversation page did not answer");
    assertStringIncludes(
      convo.body,
      "Stop loom",
      "the conversation page carries the control too",
    );
    assert(CLOSE_CALL.test(convo.body), "and the call it makes");

    const pidFile = join(daemon.scope, PID_FILE);
    await until(
      "the turn's child to write its pid",
      () => existsSync(pidFile),
      () => daemon.said(),
      {
        timeoutMs: 30_000,
      },
    );
    const pid = Number((await Deno.readTextFile(pidFile)).trim());
    assert(
      pid > 0 && await alive(pid),
      "the child the turn spawned is not running, so 'gone after the close' would prove nothing",
    );
    const jobFile = join(daemon.scope, JOB_FILE);
    await until(
      "the bounded sh() to write its pid",
      () => existsSync(jobFile),
      () => daemon.said(),
      {
        timeoutMs: 30_000,
      },
    );
    job = Number((await Deno.readTextFile(jobFile)).trim());
    assert(
      job > 0 && pidAlive(job),
      "the bounded sh() is not running, so 'gone' would prove nothing",
    );

    const run = await runDirOf(daemon.scope, id);
    assert(
      existsSync(join(run, "run.json")),
      "the run started, so this is the live run folder: " + run,
    );
    assert(
      !existsSync(join(run, "meta.json")),
      "the run summary is there BEFORE the close, so its presence afterwards cannot be the flush's evidence",
    );

    // THE CLOSE.
    const closed = await post(daemon, "/apis/close");
    assertEquals(closed.status, 200, "the close route refused: " + closed.body);
    assertEquals(
      await exitWithin(daemon.child, 30_000),
      0,
      "loombot did not leave with the Ctrl-C path's own code. It said:\n" + daemon.said(),
    );

    // (c) WHAT ONLY A FLUSH LEAVES. `meta.json` is the run summary `writeTraces` writes at close and
    // nothing writes at any other time; a SIGKILL, a crash or a bare `Deno.exit` leaves it unwritten.
    assert(
      existsSync(join(run, "meta.json")),
      "no run summary after the close — the daemon ended WITHOUT the flush:" + daemon.said(),
    );
    assert(
      existsSync(join(run, "root", "meta.json")),
      "and no per-agent meta beside the trace it finished",
    );
    const meta = JSON.parse(await Deno.readTextFile(join(run, "meta.json"))) as {
      provider?: string;
      traces?: string[];
    };
    assertEquals(
      meta.provider,
      // THE ENTRY'S NAME and the model it names, which is what `factory.ts` is handed (2026-10-05): the
      // config file's entry is called `test` (`tests/spawned.ts` `scriptedProvider`) and its model IS this
      // script's path, so the summary says exactly what the session ran on.
      "test:" + rig.script,
      "the summary is the one writeTraces writes",
    );
    assert(
      (meta.traces ?? []).length > 0,
      "and it lists the trace files it finished: " + JSON.stringify(meta).slice(0, 300),
    );

    // THE CHILD IS GONE, which is the other half of the same flush: `closeAll` cascades `stop()` through
    // the worker tree, so a close that skipped it would leave this process orphaned — the exact leak the
    // Ctrl-C path exists to prevent.
    await until(
      "the child the turn spawned to be gone",
      async () => !(await alive(pid)),
      () => "pid " + pid + " is still alive after the close:" + daemon.said(),
      { timeoutMs: 20_000 },
    );
    await until(
      "the bounded sh() to be gone",
      () => !pidAlive(job),
      () => "pid " + job + " (a bounded sh() in its own group) is still alive after the close",
      { timeoutMs: 20_000 },
    );
    // AND THE TEARDOWN SAID SO, in the file a detached loombot keeps when its stderr is a closed pipe.
    assert(
      existsSync(join(daemon.scope, ".loom", "loombot", "shutdown.log")),
      "the teardown wrote no shutdown log",
    );
  } finally {
    if (job && pidAlive(job)) Deno.kill(job, "SIGKILL");
    await daemon.stop();
    await Deno.remove(rig.root, { recursive: true }).catch(() => {});
  }
});

Deno.test("close: in prod there is NO route and NO control — the release keeps a 404", async () => {
  const rig = await tempRig("loombot-close-prod-");
  // An empty script: this daemon is never asked to run a turn. The provider flag is still required.
  await Deno.writeTextFile(rig.script, "[]");
  const daemon = await startDaemon({ ...rig, env: { LOOM_PROD: "1" } });
  try {
    const up = await upWithin(daemon);
    assert(up, "the prod loombot never came up. It said:\n" + daemon.said());

    // NOT REGISTERED, which is not the same as refused: the handler's own 404, and not a 403 (nothing to
    // be forbidden) nor a 401 (the cookie is valid, and it was presented).
    const closed = await post(daemon, "/apis/close");
    assertEquals(
      closed.status,
      404,
      "prod answered the close with " + closed.status + ": " + closed.body,
    );
    assertEquals(
      closed.body,
      "not found",
      "and it is the handler's fallthrough, not a message of its own",
    );

    // STILL SERVING, so the 404 was a route that does not exist rather than a close that half happened.
    assertEquals(
      (await req(daemon, "/apis/sessions")).status,
      200,
      "prod shut down on a route it does not have",
    );

    // AND THE CONTROL IS NOT IN THE BYTES EITHER — the page is the second half of 'not registered', and
    // the half a browser would otherwise see as a button that cannot work.
    const page = await pageBytes(daemon, "/");
    assertEquals(page.status, 200);
    assert(
      !page.body.includes("Stop loom"),
      "a release serves a page carrying the dev-only control",
    );
    assert(
      !CLOSE_CALL.test(page.body),
      "and the call it would make is in the bytes too",
    );
    // **THE CONVERSATION PAGE TOO, and the same absence.** The control lives in the PANEL markup, which both
    // pages interpolate -- so 'a release does not carry it' has to be true of BOTH, and a page that is not
    // '/' is the one a person is most often looking at.
    const convo = await pageBytes(daemon, "/session/whatever");
    assertEquals(convo.status, 200, "the conversation page did not answer");
    assert(
      !convo.body.includes("Stop loom"),
      "a release serves a conversation page carrying the dev-only control",
    );
    assert(
      !CLOSE_CALL.test(convo.body),
      "and the call it would make is in those bytes too",
    );
  } finally {
    await daemon.stop();
    await Deno.remove(rig.root, { recursive: true }).catch(() => {});
  }
});

/**
 * ENOUGH DOM for the panel: elements with children, text and the handful of properties `PANEL_JS`
 * touches. The same shape `tests/loombot_panel_test.ts` uses, and deliberately not a DOM implementation —
 * `document` is not global in Deno, and what is being observed is what the script BUILT.
 */
function fakeDom() {
  type El = {
    tag: string;
    className: string;
    parentNode: El | null;
    textContent: string;
    title: string;
    href: string;
    value: string;
    disabled?: boolean;
    /** Panel.js sets it on the card's cover and on a field group: `hidden` IS the closed state. */
    hidden?: boolean;
    children: El[];
    dataset: Record<string, string>;
    onclick?: (e?: unknown) => void;
    onmousedown?: (e: { preventDefault: () => void }) => void;
    onkeydown?: (e?: unknown) => void;
    oninput?: (e?: unknown) => void;
    onsubmit?: (e?: unknown) => void;
    focus?: () => void;
    select?: () => void;
    appendChild: (c: El) => void;
    /**
     * THE TWO THAT REORDER AND REMOVE, which the panel's patch needs and a browser always had: a redraw that
     * only ever appended could not show a row leaving, and one that only ever emptied and rebuilt is the cost
     * this patch exists to remove (client/panel.js panelReconcile).
     */
    insertBefore: (c: El, ref: El | null) => El;
    removeChild: (c: El) => El;
    text: () => string;
    setAttribute: (k: string, v: string) => void;
    getAttribute: (k: string) => string | null;
    getBoundingClientRect: () => {
      left: number;
      top: number;
      right: number;
      bottom: number;
      width: number;
      height: number;
    };
  };
  const make = (tag: string): El => {
    const attrs = new Map<string, string>();
    let own = "";
    let hrefValue = "";
    const el: El = {
      tag,
      className: "",
      parentNode: null,
      get textContent() {
        return own;
      },
      set textContent(t: string) {
        own = t;
        el.children.length = 0;
      },
      title: "",
      get href() {
        return hrefValue;
      },
      set href(v: string) {
        hrefValue = v;
        attrs.set("href", v);
      },
      value: "",
      focus: () => {},
      select: () => {},
      children: [],
      dataset: {},
      appendChild(c: El) {
        el.children.push(c);
        c.parentNode = el;
      },
      insertBefore(c: El, ref: El | null) {
        const at = ref === null ? -1 : el.children.indexOf(ref);
        el.children.splice(at < 0 ? el.children.length : at, 0, c);
        return c;
      },
      removeChild(c: El) {
        el.children.splice(el.children.indexOf(c), 1);
        return c;
      },
      text: () => own + el.children.map((c) => c.text()).join(" "),
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute: (k: string) => attrs.get(k) ?? null,
      // NO LAYOUT: every box is zero, which is what makes the press-aimed-past-the-sheet guard a no-op
      // (it compares against a point that no rig supplies anyway).
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
    return el;
  };
  const byId = new Map<string, El>();
  const document = {
    createElement: make,
    // **A FRAGMENT IS A NODE THAT HOLDS CHILDREN AND IS NOT ONE** (2026-12-03): `Row` takes its action line as
    // whatever the caller hands it, and a caller with several presses hands a fragment. A fake document that
    // cannot make one is a rig that cannot run the page.
    createDocumentFragment: () => make("#fragment"),
    createTextNode: (t: string) => {
      const n = make("#text");
      n.textContent = t;
      return n;
    },
    getElementById: (id: string) => byId.get(id) ?? null,
    body: make("body"),
    addEventListener: () => {},
  };
  /**
   * THE PAGE'S ONE CARD, found from <body>: its elements are created by the script (`client/panel.js`
   * `dialogBuild`), so the id map above - which a test fills by hand - does not have them. ONE helper for every
   * dialog, because there is one card; `tests/loombot_devices_panel_test.ts` walks the same one.
   */
  const card = () => {
    const walk = (n: El): El[] => [n, ...n.children.flatMap(walk)];
    const cover = walk(document.body as unknown as El).find((n) =>
      n.className.split(" ")[0] === "dialogcover"
    );
    const inside = cover ? walk(cover) : [];
    const byIdIn = (id: string) => inside.find((n) => n.getAttribute("id") === id);
    return {
      cover,
      shown: !!cover && cover.hidden !== true,
      title: byIdIn("dialogtitle"),
      no: byIdIn("dialogcancel"),
      go: byIdIn("dialogaction"),
    };
  };
  return { document, byId, make, card };
}

Deno.test("close: the item is in the SETTINGS sheet on every page, and the session sheet lost it", async () => {
  // **MOVED 2026-10-02 (Xiaohu), AND THIS TEST MOVED WITH IT.** It used to be the ⋯ menu of ONE session's
  // row, which was a coincidence of layout rather than a design: loombot serves EVERY session, so the thing
  // that ends loombot does not belong under one of them. It now sits in the daemon-level settings surface --
  // which the panel markup carries on EVERY page, so it is reachable from '/' as well as from '/session/<id>'.
  //
  // WHAT IS STILL PINNED, and why each one is here rather than left to the browser: it ASKS FIRST (a button
  // that kills the server which served it is otherwise a mystery), a REFUSED confirmation sends NOTHING, an
  // accepted one is ONE POST to /close, and the control keeps its label, its danger styling and its
  // data-focus key -- which is what keeps a keyboard user on it across the redraw.
  const { document, byId, make, card } = fakeDom();
  byId.set("wslist", make("div"));
  // THE SETTINGS SURFACE'S OWN BOX, which is where the item is appended now (drawProvider).
  byId.set("provdaemon", make("div"));
  // **AND THE PAGE'S OWN FIELDS, WHICH THE CARD BORROWS** (2026-11-28): a confirm carries one sentence saying
  // what is lost and it lives in `#dialogloss`. The card itself is built by client/panel.js, so these two are
  // the page's own and the script reaches them by id (`tests/loombot_devices_panel_test.ts` lists them the same
  // way, for the same reason).
  byId.set("dialogfields", make("div"));
  byId.set("dialogloss", make("p"));
  // EVERY REQUEST THE ITEM MAKES, with its method: the assertion is that a REFUSED confirmation sends
  // nothing at all, which is the difference between asking and telling.
  const calls: { url: string; method: string }[] = [];
  const fakeFetch = (url: string, init?: { method?: string }) => {
    calls.push({ url, method: init?.method ?? "GET" });
    // An ERROR on purpose: this test is about what is sent and asked, and a 500 exercises the one branch
    // that reports a refusal (`panelMsg`, which is absent here and so a no-op).
    return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
  };
  // **THE SYSTEM DIALOG IS WIRED AND MUST STAY SILENT** (2026-11-28): `confirmFake` records every call, so "no
  // `window.confirm()` was drawn" is a recorded FACT rather than an absence nobody can see. It returns false -
  // which is what a person pressing the OS dialog's cancel means - so a call that did happen would also be a
  // refusal, and the assertion on `calls` would still hold while this one failed.
  const asked: string[] = [];
  const confirmFake = (text: string) => {
    asked.push(text);
    return false;
  };
  const run = new Function(
    "document",
    "innerWidth",
    "fetch",
    "location",
    "confirm",
    "setInterval",
    PANEL_JS +
      "; return { drawPanel: drawPanel, drawProvider: drawProvider, daemonBind: daemonBind, " +
      "setTurn: function (t) { panelTurn = t; } };",
  ) as (
    d: unknown,
    w: number,
    f: unknown,
    l: unknown,
    c: unknown,
    i: unknown,
  ) => {
    drawPanel(rows: unknown[], current: string | null): void;
    drawProvider(state: unknown): void;
    daemonBind(): void;
    setTurn(t: unknown): void;
  };
  const panel = run(document, 1280, fakeFetch, { href: "" }, confirmFake, () => 0);
  panel.setTurn({ busy: () => false, stop: () => {} });

  // THE SETTINGS SHEET, drawn from the server's own state (the shape `provider_api.ts` answers with).
  panel.drawProvider({
    configured: true,
    running: { spec: "scripted:" + "x" },
    entry: { name: "local", protocol: "scripted", model: "x" },
    label: "x",
    // The offered protocols, plus the one the saved entry itself holds - which is what the page draws from.
    protocols: ["anthropic", "openai", "bedrock", "scripted"],
    key: { set: false, source: "none", where: "not set" },
    notices: [],
  });
  // THE MACHINE'S OWN BOX IS FILLED AT LOAD, not from the model draw (2026-10-05): the control belongs to
  // the daemon, so it has its own place on /settings and its own one-line explanation above it.
  panel.daemonBind();
  const item = () => byId.get("provdaemon")!.children.find((b) => b.textContent === "Stop loom");
  assert(item(), "the settings page's own box carries the daemon's control");
  // **AND IT IS THE PAGE'S OWN DESTRUCTIVE CLASS** (2026-11-28): `act danger` was the DRAWER's button primitive
  // wearing a colour, which is a class no role in `test/browser-test/role_gate.ts` is found by - so the one
  // destructive press on the page was the one the per-role gate did not measure. `.blockdel` is the same family
  // as .modeldel / .piirowdel / .devrowdel.
  // **THE PRESS IS THE PRODUCT'S** (2026-12-03): `.blockdel` was a fourth name for a destructive press, and the
  // vocabulary's pair is what a role finds now - the same one the model, value and device rows wear.
  assertEquals(
    item()!.className,
    "blockaction danger",
    "and wears the page's destructive class, so a role can find it",
  );
  assertEquals(item()!.getAttribute("data-focus"), "loombot close", "and its focus key");
  // **AND IT IS TEXT, NOT A BOX** (the owner, 2026-11-26: the page has exactly ONE boxed control and it is the
  // form's submit). It was hollow before this - no background, a red label and a red border - and the border is the
  // part that went, because a border is what made it look like the page's primary action beside Save. What this
  // test pins is the FACT rather than the sentence: no background, no border, the danger ink.
  // **AND IT IS TEXT, NOT A BOX** (the owner, 2026-11-26: the page has exactly ONE boxed control and it is the
  // form's submit). The FACT is pinned rather than the sentence: the vocabulary's press has no fill and no border,
  // and its danger ink is the theme's.
  // **THE PRESS IS THE VOCABULARY** (2026-12-05): `.blockaction` is a product block, so it is in product.css.
  const at = SHEET_TEXT.product.indexOf(".blockaction {");
  const pressRule = SHEET_TEXT.product.slice(at, SHEET_TEXT.product.indexOf("}", at));
  // **A RULE IS ITS DECLARATIONS, NOT ONE SPELLING OF THE WHITESPACE** (2026-12-03): the sheet is a CSS FILE now.
  const flat = pressRule.replace(/\s+/g, "");
  assertStringIncludes(minified(flat), "background:none", "no fill");
  assertStringIncludes(
    minified(flat),
    "border:0",
    "and no box at all: the page one box is the form submit",
  );
  assertStringIncludes(
    SHEET_TEXT.product.replace(/\s+/g, ""),
    ".blockaction.danger{color:var(--danger-fg)",
    "in the theme danger ink",
  );

  // AND THE SESSION'S ⋯ SHEET NO LONGER CARRIES IT: Interrupt is still its first item, and Stop loom is
  // nowhere in it. That absence is the change, so it is asserted rather than assumed.
  panel.drawPanel([{
    id: "api",
    path: "/w",
    title: "fix the parser",
    last: "and now the lexer",
    created: Date.parse("2026-10-01T09:15:00Z"),
    at: Date.parse("2026-10-01T10:00:00Z"),
    turns: 12,
    open: true,
    running: true,
    status: "idle",
  }], "api");
  // **THE STRIP IS `.blockacts` NOW** (2026-11-30): `client/row.js` draws a session row and names its parts
  // `.blockname`, `.blockbody` and `.blockacts`, so this reads the class the component writes rather than the one the
  // panel used to write inline.
  const acts = () =>
    byId.get("wslist")!.children[0].children.find((ch) =>
      ch.className.split(" ")[0] === "blockacts"
    )!;
  // THE PANEL'S PRESSES ARE ONE WRAPPER INSIDE THE STRIP (2026-12-01), so both are found under it.
  const under = <T extends { children: T[] }>(
    root: T,
  ): T[] => [root, ...root.children.flatMap(under)];
  const trigger = () =>
    (under(acts()) as unknown as { className: string; onclick?: () => void }[])
      .find((ch) => ch.className.includes("dots"))!;
  const sheet = () => under(acts()).find((ch) => ch.className.split(" ").indexOf("sheet") >= 0)!;
  trigger().onclick!();
  const labels = sheet()!.children.map((b) =>
    (b as unknown as { textContent: string }).textContent
  );
  assertEquals(
    labels.indexOf("Stop loom"),
    -1,
    "the per-session sheet is left with the session's own verbs: " + JSON.stringify(labels),
  );
  assertEquals(
    labels[0],
    "Interrupt",
    "which still starts with the interrupt: " + JSON.stringify(labels),
  );

  // PRESS IT: it ASKS FIRST - IN THE PAGE'S ONE CARD, not in a system dialog (2026-11-28).
  //
  // **`window.confirm()` WAS THE OTHER SHAPE ON THIS PAGE** (2026-11-28): an OS dialog, in the browser's own
  // type, over a page whose every other destructive press - delete a session, delete a value, revoke a device,
  // revoke every device - asks in the card `dialogConfirm` builds. The card is also the only one of the two that
  // keeps the question up while the answer is written up, so a refusal can stay in it.
  //
  // AND IT NAMES WHAT DIES IN THE PRODUCT'S WORDS (2026-11-06, card t20261106-071225-ebf0): the press is
  // `Stop loom` now and the confirmation said "every repl and the globals in it, every worker it started ...
  // this same URL", which are the runtime's words and a route's word on a page a customer reads. What a person
  // is about to lose is their sessions, the jobs those sessions started, and a turn that is mid-flight - and
  // where they come back is an address. WOULD BREAK: the question losing what dies, or keeping "repl"/"worker"
  // out of the served string (the words are internal, and `tests/loombot_page_assets_test.ts` reads the bytes).
  const close = item()!;
  assertEquals(asked, [], "nothing is asked before the press");
  close.onclick!();
  const ask = card();
  assert(ask.shown, "the press opens the page's card");
  assertEquals(ask.title!.textContent, "stop loom", "the card asks the question in its title");
  assertEquals(ask.go!.textContent, "stop", "and its action is ONE word");
  const loss = byId.get("dialogloss")!.textContent!;
  for (
    const word of [
      "every session it serves",
      "every job it started",
      "the turn in flight",
      "same address",
    ]
  ) {
    assertStringIncludes(loss, word, "the card names " + word + ": " + loss);
  }
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(calls, [], "an UNANSWERED card sends nothing: " + JSON.stringify(calls));
  // AND CANCEL IS A WAY OUT THAT SENDS NOTHING: the card's own word for it, and the same promise a refusal makes.
  ask.no!.onclick!();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(calls, [], "a CANCELLED card sends nothing: " + JSON.stringify(calls));
  assertEquals(card().shown, false, "and the card is away again");
  assertEquals(asked, [], "and no system dialog was ever drawn");

  // AND ACCEPTED, it is ONE POST to /apis/close -- not a per-session verb, and not a route of the panel's own.
  // The answer here is a 500, so the card keeps itself up with the refusal in it: `dialogConfirm`'s contract.
  close.onclick!();
  card().go!.onclick!();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(
    calls,
    [{ url: "/apis/close", method: "POST" }],
    "one POST to /close: " + JSON.stringify(calls),
  );
  assertStringIncludes(
    byId.get("dialogloss")!.textContent!,
    "refused the close",
    "and the refusal is said in the card rather than to nobody",
  );
});

// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
