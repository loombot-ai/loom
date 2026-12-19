// rig: measures
// THE ROW ABOVE THE COMPOSER, IN A REAL BROWSER, CONNECTED TO THREE KINDS OF SESSION
// (card t20261107-033909-4884: the owner's question was why the state is empty after connecting, and the
// answer is that nothing was ever sent - a `peer:"state"` frame is a TRANSITION, and a page that arrives to a
// session which is already parked heard none).
//
//   deno run -A --config <wt>/deno.json statusrow_connect_cases.ts <wt> <out-dir> <cdp-port> <width>
//
// THREE CONNECTS, and in each one the row is read with NOTHING pressed:
//
//   parked   the last thing that happened was a notice to the person, so nothing moves until they answer (a
//            notices record beside the conversation), so the machine's word
//            is `parked` - the state a page used to arrive at with an empty row
//   working  a session that has run a turn: the agent count is what carries the row, and its word is silent
//            (`idle` is not news, 2026-10-09)
//   closed   the agent stopped underneath the page: the row says `closed` rather than drawing nothing
//
// WHAT IS REAL: a real loombot (serveRegistry is what loombot's main wires), the sessions through the real
// POST /apis/sessions route, the frames routes.ts actually sends, the page's own document and its built
// bundle, Chrome over CDP. FIXTURE: the model (`scripted:` answers at once) and therefore the token counts -
// and the parked record, whose TEXT is a real interrupt captured on 2026-09-26 with only `at` set to now.
const TREE = (Deno.args[0] ?? decodeURIComponent(new URL("../..", import.meta.url).pathname))
  .replace(/\/$/, "");
const OUT = Deno.args[1] ?? await Deno.makeTempDir({ prefix: "rig-statusrow-" });
const CDP_PORT = Number(Deno.args[2] ?? 9581);
const WIDTH = Number(Deno.args[3] ?? 1280);
const chrome = await import("file://" + TREE + "/loom/library/browser-for-online-tasks/chrome.ts");
const { Registry } = await import("file://" + TREE + "/loombot/registry.ts");
const { parseLoombotArgv, serveRegistry, sessionOptionsFor } = await import(
  "file://" + TREE + "/loombot/serve.ts"
);
const { writeConfig } = await import("file://" + TREE + "/loom/providers/config.ts");
const { AUTH, sessionCookie } = await import("file://" + TREE + "/tests/authed.ts");
const { join } = await import("@std/path");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const report: Record<string, unknown> = { tree: TREE, width: WIDTH };

/**
 * A PHONE IS DEVICE METRICS, NOT A WINDOW: macOS clamps a real window at 500px wide (measured here twice:
 * `--window-size=390,900` answered innerWidth 500), so the only honest way to be 390 is
 * `Emulation.setDeviceMetricsOverride`. THE SESSION MUST STAY OPEN for the run - Chrome throws an override
 * away when the client that set it detaches - so the handle goes back to the caller.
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

/** A probe is a real function, stringified into the page: a hand-written string of braces is one brace away
 * from a SyntaxError there and a whole lost run. Every global is reached through `globalThis` because this
 * tree's TypeScript has no DOM lib, and deno transpiles the body, so the cast is gone by the time the page
 * parses it. */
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
    height: round(r.height),
    top: round(r.top),
    rowText: row.innerText,
    word: status.textContent,
    count: agents.hidden ? "" : count.textContent,
    ctx: ctx.textContent,
    composerTop: round(inp.getBoundingClientRect().top),
    barTop: round(bar.getBoundingClientRect().top),
    marker: g.__marker ?? null,
  };
}

const home = await Deno.makeTempDir({ prefix: "statusrow-cases-" });
const scriptPath = join(home, "answer.json");
// THE PROVIDER'S OWN USAGE, so a live session carries a CONTEXT READING: a real provider reports one every
// turn, and a rig whose turns cost nothing would make the row look emptier than the machine's own does.
await Deno.writeTextFile(
  scriptPath,
  JSON.stringify([{ final: "Forty-one lines.", usage: { input: 120000, output: 900 } }]),
);
writeConfig(
  { default: "one", providers: { one: { protocol: "scripted", model: scriptPath } } },
  { home },
);
const parsed = parseLoombotArgv([]);
if (parsed.kind !== "ok") throw new Error("argv: " + JSON.stringify(parsed));
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: sessionOptionsFor(parsed.args.agent, { home }),
});
const server = serveRegistry(reg, 0, { ...AUTH, scope: home, home });
const base = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const cookie = await sessionCookie(home);
report.base = base;

/** A session through the route the composer uses, and the turn it runs answered. */
async function newSession(text: string): Promise<string> {
  const res = await fetch(base + "/apis/sessions", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
  const made = (await res.json()) as { ok: boolean; id?: string };
  if (!made.ok || !made.id) throw new Error("no session: " + JSON.stringify(made));
  await sleep(1500); // the scripted turn answers at once; this lands it as a message
  return made.id;
}

/** The page for one session, and a MARKER a reload would erase. */
async function openPage(id: string) {
  await chrome.goto(base + "/session/" + id, 2200);
  await chrome.ev("window.__marker = 41; true");
  await chrome.wait(900);
  return await chrome.ev("location.pathname");
}

let metrics: WebSocket | null = null;
try {
  // THE PARKED SESSION: its last turn failed, which is a record beside the conversation.
  const parked = await newSession("read src/dates.py and tell me what it does");
  const record = JSON.parse(
    (await Deno.readTextFile(join(TREE, "tests/fixtures/notices-stale-20260926.jsonl")))
      .trim().split("\n")[0],
  );
  await sleep(300);
  await Deno.writeTextFile(
    join(home, ".loom", "sessions", parked, "notices.jsonl"),
    JSON.stringify({ ...record, at: Date.now() }) + "\n",
  );
  await sleep(700);
  report.parkedState = reg.row(parked)?.state;

  // THE WORKING SESSION: a turn that finished, nothing in flight.
  const working = await newSession("and what is on line 12?");

  await chrome.launch({
    headless: true,
    url: "--window-size=" + WIDTH + ",900",
    port: CDP_PORT,
    profileDir: join(OUT, "profile-" + WIDTH),
  });
  await chrome.attach();
  metrics = WIDTH < 500 ? await deviceMetrics(CDP_PORT, WIDTH, 844) : null;
  // THE DOOR: /session/<id> without a cookie answers the pairing page, which is same-origin, so the cookie is
  // planted from JS and the real page asked for again.
  await chrome.goto(base + "/session/" + parked, 900);
  await chrome.ev("document.cookie = " + JSON.stringify(cookie + "; path=/") + "; true");

  report.viewport = await chrome.ev("innerWidth + 'x' + innerHeight");

  // 1. CONNECTED TO A PARKED SESSION.
  report.pathParked = await openPage(parked);
  report.parked = await chrome.ev("(" + readRow.toString() + ")()");
  await chrome.shot(join(OUT, "row-parked-" + WIDTH + ".png"));

  // 2. CONNECTED TO A WORKING ONE.
  report.pathWorking = await openPage(working);
  report.working = await chrome.ev("(" + readRow.toString() + ")()");
  await chrome.shot(join(OUT, "row-working-" + WIDTH + ".png"));

  // 3. THE AGENT STOPS UNDERNEATH THAT PAGE: nothing is pressed on the page and it is not reloaded.
  const stop = await fetch(base + "/session/" + working + "/stop", {
    method: "POST",
    headers: { cookie },
  });
  report.stop = { status: stop.status, body: await stop.text() };
  await chrome.wait(1200);
  report.closed = await chrome.ev("(" + readRow.toString() + ")()");
  await chrome.shot(join(OUT, "row-closed-" + WIDTH + ".png"));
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
