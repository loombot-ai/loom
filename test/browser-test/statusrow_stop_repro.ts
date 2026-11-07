// THE STATUS ROW OVER THE COMPOSER, IN A REAL BROWSER, THROUGH A REAL STOP AND START
// (card t20261107-033909-4884: "the status row vanishes until a refresh").
//
//   deno run -A --config <wt>/deno.json statusrow_stop_repro.ts <wt> <out-dir> <cdp-port> <width>
//
// WHAT IS REAL: a real loomd (serveRegistry is what loomd's main wires), the session created through the real
// POST /apis/sessions route, its conversation, the frames routes.ts pushFrame actually sends, the page's own
// document and its built bundle, and Chrome over CDP. What is FIXTURE: the model - a scripted: provider that
// answers at once - and therefore the token counts.
//
// THE SEQUENCE, and it is the owner's own: the row is READ, then the session's agent is STOPPED (the route the
// session's menu presses), then the SAME PAGE types a message and the agent starts again. No reload happens
// anywhere between the three readings, and `marker` proves it: a variable set in the page on the first read
// would be gone after a load.
//
// The three numbers that matter, per width: the ROW's own box (a row whose content is empty must still have
// one), the COMPOSER's rect (it must not move when the row fills), and the three parts' text.
const TREE = (Deno.args[0] ?? ".").replace(/\/$/, "");
const OUT = Deno.args[1];
const CDP_PORT = Number(Deno.args[2] ?? 9551);
const WIDTH = Number(Deno.args[3] ?? 1280);
const chrome = await import("file://" + TREE + "/loom/library/browser-for-online-tasks/chrome.ts");
const { Registry } = await import("file://" + TREE + "/loomd/registry.ts");
const { parseLoomdArgv, serveRegistry, sessionOptionsFor } = await import(
  "file://" + TREE + "/loomd/serve.ts"
);
const { writeConfig } = await import("file://" + TREE + "/loom/providers/config.ts");
const { AUTH, sessionCookie } = await import("file://" + TREE + "/tests/authed.ts");
const { join } = await import("@std/path");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * THE PHONE'S VIEWPORT, which is the one thing chrome.ts does not expose and the one thing a 390 run needs:
 * macOS clamps a real window at 500px wide (measured here: --window-size=390 answered innerWidth 500), so
 * the only honest way to be 390 is device metrics. THE SESSION MUST STAY OPEN for the run - Chrome throws
 * an override away when the client that set it detaches - so the handle goes back to the caller.
 */
async function deviceMetrics(cdpPort: number, width: number, height: number) {
  const list = await (await fetch("http://127.0.0.1:" + cdpPort + "/json/list")).json();
  const page = list.find((t: { type: string }) => t.type === "page");
  if (!page) throw new Error("no page target to put metrics on");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok) => (socket.onopen = ok));
  let next = 1;
  const pending = new Map<number, (v: unknown) => void>();
  socket.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    const done = m.id ? pending.get(m.id) : undefined;
    if (done) {
      pending.delete(m.id);
      done(m);
    }
  };
  const send = (method: string, params: Record<string, unknown>) =>
    new Promise((ok, bad) => {
      const id = next++;
      pending.set(id, ok as (v: unknown) => void);
      setTimeout(() => bad(new Error(method + " never answered")), 5000);
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 500,
  });
  return socket;
}
const report: Record<string, unknown> = { tree: TREE, width: WIDTH };

/** A probe is a real function, stringified for the page: a hand-written string of braces is one brace away
 * from a SyntaxError inside the page and a whole lost run. */
function call(fn: (...a: never[]) => unknown, ...args: unknown[]) {
  return "(" + fn.toString() + ")(" + args.map((a) => JSON.stringify(a)).join(",") + ")";
}
/**
 * The row as a person sees it: its box, the composer's box, and what each part says.
 *
 * EVERY GLOBAL IS REACHED THROUGH globalThis, because this tree's TypeScript has no DOM lib and a probe is
 * STRINGIFIED into the page (deno transpiles the body, so the cast is gone by the time the page parses it).
 */
function readRow() {
  // deno-lint-ignore no-explicit-any -- the page's own globals, and this tree's TS has no DOM lib.
  const g = globalThis as any;
  const doc = g.document;
  const row = doc.getElementById("statusrow");
  const bar = doc.getElementById("bar");
  const inp = doc.getElementById("in");
  const status = doc.getElementById("status");
  const agents = doc.getElementById("agents");
  const count = doc.getElementById("agentcount");
  const ctx = doc.getElementById("ctx");
  const cs = g.getComputedStyle(row);
  const r = row.getBoundingClientRect();
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    display: cs.display,
    minHeight: cs.minHeight,
    height: round(r.height),
    top: round(r.top),
    rowText: row.innerText,
    word: status.textContent,
    wordClass: status.className,
    count: agents.hidden ? "" : count.textContent,
    ctx: ctx.textContent,
    composerTop: round(inp.getBoundingClientRect().top),
    barTop: round(bar.getBoundingClientRect().top),
    marker: g.__marker ?? null,
  };
}
/** SAY SOMETHING, the way a person does: into the box, then Enter - the page's own handler sends. */
function say(text: string) {
  // deno-lint-ignore no-explicit-any -- the page's own globals, and this tree's TS has no DOM lib.
  const g = globalThis as any;
  const inp = g.document.getElementById("in");
  inp.value = text;
  inp.dispatchEvent(new g.Event("input", { bubbles: true }));
  inp.dispatchEvent(
    new g.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
  return { typed: text, marker: g.__marker ?? null };
}

const home = await Deno.makeTempDir({ prefix: "statusrow-repro-" });
const scriptPath = join(home, "answer.json");
await Deno.writeTextFile(scriptPath, JSON.stringify([{ final: "Forty-one lines." }]));
writeConfig(
  { default: "one", providers: { one: { protocol: "scripted", model: scriptPath } } },
  { home },
);
const parsed = parseLoomdArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  indexFile: join(home, ".loom", "loomd", "sessions.json"),
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const cookie = await sessionCookie(home);
report.base = base;

let metrics: WebSocket | null = null;
try {
  const res = await fetch(base + "/apis/sessions", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "read src/dates.py and tell me what it does" }),
  });
  const made = (await res.json()) as { ok: boolean; id?: string };
  if (!made.ok || !made.id) throw new Error("no session: " + JSON.stringify(made));
  const id = made.id;
  report.session = id;
  await sleep(1800); // the scripted turn answers at once; this lets it land as a message

  await chrome.launch({
    headless: true,
    url: "--window-size=" + WIDTH + ",900",
    port: CDP_PORT,
    profileDir: join(OUT, "profile-" + WIDTH),
  });
  await chrome.attach();
  // A PHONE IS DEVICE METRICS AND NOT A WINDOW (see deviceMetrics above), set BEFORE the page is asked for.
  metrics = WIDTH < 500 ? await deviceMetrics(CDP_PORT, WIDTH, 844) : null;
  // THE DOOR: /a/<id> without a cookie answers the pairing page, which is same-origin, so the cookie is
  // planted from JS and the real page asked for again.
  await chrome.goto(base + "/a/" + id, 1200);
  await chrome.ev("document.cookie = " + JSON.stringify(cookie + "; path=/") + "; true");
  await chrome.goto(base + "/a/" + id, 2500);
  report.viewport = await chrome.ev("innerWidth + 'x' + innerHeight");
  report.path = await chrome.ev("location.pathname");
  // A MARKER A RELOAD WOULD ERASE.
  await chrome.ev("window.__marker = 41; true");
  await chrome.wait(900);

  // 1. PRESENT: the row as the owner read it after his reload - the count and the reading.
  report.present = await chrome.ev(call(readRow));
  await chrome.shot(join(OUT, "row-present-" + WIDTH + ".png"));

  // 2. STOPPED, through the route the session's own menu presses.
  const stop = await fetch(base + "/a/" + id + "/stop", { method: "POST", headers: { cookie } });
  report.stop = { status: stop.status, body: await stop.text() };
  await chrome.wait(1200);
  report.stopped = await chrome.ev(call(readRow));
  await chrome.shot(join(OUT, "row-stopped-" + WIDTH + ".png"));

  // 3. SAID SOMETHING ON THE SAME PAGE: the send starts the agent again (the socket's own handler calls
  //    registry.open), which is the frame that refills the row. No load, no press on refresh.
  report.say = await chrome.ev(call(say, "and what is on line 12?"));
  await chrome.wait(2500);
  report.refilled = await chrome.ev(call(readRow));
  await chrome.shot(join(OUT, "row-refilled-" + WIDTH + ".png"));

  report.pathAfter = await chrome.ev("location.pathname");
} catch (e) {
  report.error = String(e && (e as Error).stack ? (e as Error).stack : e);
} finally {
  try {
    if (metrics) metrics.close();
  } catch { /* nothing to do */ }
  try {
    await chrome.close();
  } catch { /* nothing to do */ }
  try {
    await server.shutdown();
  } catch { /* nothing to do */ }
  try {
    await reg.closeAll();
  } catch { /* nothing to do */ }
  await Deno.writeTextFile(join(OUT, "report-" + WIDTH + ".json"), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
