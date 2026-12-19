#!/usr/bin/env -S deno run -A
/**
 * AN IDLE PANEL'S REQUESTS, AND WHAT ASKED for each (card t20261104-065342-1355).
 *
 * THE CLAIM THIS MEASURES: a page nobody is touching still makes one request every ~11.5 s, and on the relay
 * each one is a frame each way through the Durable Object, which is what wakes it (~314 wakes an hour). The
 * stand-in for a DO wake is the page's own request: on the relay `client/platform.relay.js` send() -> client.call()
 * turns every one of them into a tunnel frame, so counting them in the browser counts the wakes.
 *
 * WHAT IT ADDS OVER the library's panel_traffic_rig.ts (which counts the same asks for a 20 s window): EVERY ASK
 * WITH ITS TIME AND ITS CALLER, and every socket frame classified. A count says a poll exists; the caller names
 * the clock, and the frame kinds say what the page was told while nobody spoke.
 *
 *   deno run -A --config <tree>/deno.json test/browser-test/idle_panel_frames.ts \
 *     --tree <tree> --phase before|after --out <file.json> [--idle 3600000] [--page /|/session/<id>] [--shot <dir>]
 *
 * WHAT IT MEASURED (card t20261104-065342-1355, this tree at 8a90dcd, evidence in `evidence-idle-panel/`):
 *
 *   page                    idle        asks   frames out   frames in   a change made elsewhere
 *   /session/<session>            3,600,048ms   0     0            0            on screen in 285 ms
 *   / (the picker)          3,600,075ms   0     0            0            on screen in 149 ms
 *   /session/<session>, THE SAME COUNTER WITH THE CARD'S CLOCK ADDED TO THE SERVED PAGE:
 *                           180,061ms    15     0            0            on screen in 33 ms
 *                           -> 299.9 requests/hour on /apis/sessions, gaps min 11497 / median 11499 /
 *                              max 11568 ms, one caller: (anonymous)@session.<hash>.js
 *
 * THE LAST ROW IS WHY THE FIRST TWO ARE A MEASUREMENT AND NOT A BLIND COUNTER. A counter that reads 0 because
 * it cannot see would read 0 for everything; this one reads the card's own number - ~314 an hour, one every
 * ~11.5 s - the moment the clock the card describes is in the page. HOW TO REPEAT IT: append
 * `setInterval(function(){fetch("/apis/sessions")},11500)` to `scripts.session.dev.text` AND
 * `.release.text` in `loombot/page_assets.json` (the page loombot SERVES is that artifact, not `client/`), run
 * this rig, then put the file back (`git checkout -- loombot/page_assets.json`).
 *
 * AND THE PHONE CASE (`--phone`): the tab is backgrounded by a REAL target switch and frozen with
 * `Page.setWebLifecycleState`, a session is created behind its back, and it is brought back. Measured: 0 asks
 * while hidden, and the new row on screen 7 ms after the return, for one pair of reads (/apis/sessions and the
 * strip) plus the conversation socket's own re-dial. A hidden page does not keep asking; a page that comes back
 * reads once and is current at once.
 *
 * THE PAGE IS ASSERTED, not assumed: a machine with no model configured sends itself to /settings, whose page has
 * a clock of its own (see the library entry's trap list), and a measurement of that page reads perfectly.
 */
import { precondition } from "./lib/rig.ts";

const ARGS = Deno.args;
// AN HOUR OF IDLE IS ASKED FOR, not run by default: RIG_LONG=1, or an `--idle <ms>` of one's own.
if (Deno.env.get("RIG_LONG") !== "1" && !ARGS.includes("--idle")) {
  precondition("the idle measurement takes an hour - set RIG_LONG=1 (or pass --idle <ms>)");
}
const flag = (n: string, d?: string): string | undefined => {
  const i = ARGS.indexOf("--" + n);
  return i >= 0 && i + 1 < ARGS.length ? ARGS[i + 1] : d;
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const TREE = flag("tree") ?? HERE + "../..";
const PHASE = flag("phase", "after");
const OUT = flag("out") ?? (await Deno.makeTempDir({ prefix: "rig-idle-panel-" })) + "/out.json";
const SHOT = flag("shot");
/** ONE HOUR BY DEFAULT: the card's own window, and the number the relay bill is quoted per. */
const IDLE_MS = Number(flag("idle", String(60 * 60 * 1000)));
const PAGE_FLAG = flag("page");
const normPath = (p: string): string => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);
const url = (p: string): string => "file://" + TREE + "/" + p;
const t0 = Date.now();
const log = (...a: unknown[]): void => console.log("[idle]", ...a);

const { Registry } = await import(url("loombot/registry.ts"));
const { serveRegistry } = await import(url("loombot/serve.ts"));
const { AUTH, sessionCookie } = await import(url("tests/authed.ts"));
const { DEFAULT_MAX_CONTEXT } = await import(url("loom/worker/rollout.ts"));
const { join } = await import("@std/path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── a machine of its own: its own HOME, its own index, its own port ───────────────────────────────────
const root = await Deno.makeTempDir({ prefix: "idle_rig_" });
const home = join(root, "home");
await Deno.mkdir(join(home, ".loom"), { recursive: true });
const script = join(root, "script.json");
await Deno.writeTextFile(script, JSON.stringify([{ final: "idle" }]));
// A MODEL IS CONFIGURED, OR THE PAGE MEASURED IS /settings (see the header).
await Deno.writeTextFile(
  join(home, ".loom", "config.json"),
  JSON.stringify({ providers: { work: { protocol: "scripted", model: script } }, default: "work" }),
);
const reg = new Registry({
  home,
  workdir: home,
  sessionOptions: () => ({
    workdir: "",
    provider: "scripted:" + script,
    task: "",
    mode: "interactive",
    maxContext: DEFAULT_MAX_CONTEXT,
  }),
});
const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1", home });
const port = server.addr.port;
const base = "http://127.0.0.1:" + port;
const dir = join(root, "one");
await Deno.mkdir(dir, { recursive: true });
const first = reg.create(dir);
if (!first.ok) throw new Error("could not open a session: " + first.reason);
const cookie = (await sessionCookie(home)).split("=");
reg.registered.register(
  first.sess.id,
  { name: "viewer", files: { "index.html": "<h1>hi</h1>" } },
  { worker: "w-1", agent: "root", root: true, server: "viewer" },
);

// ── chrome over CDP ───────────────────────────────────────────────────────────────────────────────────
const profile = join(root, "chrome");
const chrome = new Deno.Command(CHROME, {
  args: [
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--hide-scrollbars",
    "--window-size=1400,900",
    "about:blank",
  ],
  stdout: "null",
  stderr: "null",
}).spawn();
let cdpPort = 0;
for (let i = 0; i < 120; i++) {
  await sleep(250);
  try {
    const text = await Deno.readTextFile(join(profile, "DevToolsActivePort"));
    cdpPort = Number(text.split("\n")[0]);
    if (cdpPort > 0) break;
  } catch { /* not up yet */ }
}
if (!cdpPort) throw new Error("chrome never exposed a debugging port");
const list = await (await fetch("http://127.0.0.1:" + cdpPort + "/json/list")).json();
const target = list.find((t: { type?: string; webSocketDebuggerUrl?: string; id?: string }) =>
  t.type === "page"
);
if (!target) throw new Error("no page target");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise<void>((res, rej) => {
  ws.onopen = () => res();
  ws.onerror = () => rej(new Error("the CDP socket was refused"));
});

let id = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const rpc = (
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const mine = ++id;
    pending.set(mine, { resolve: resolve as (v: unknown) => void, reject });
    ws.send(JSON.stringify({ id: mine, method, params }));
    setTimeout(() => {
      if (pending.delete(mine)) reject(new Error("cdp timeout: " + method));
    }, 15000);
  });
const evaluate = async (expression: string): Promise<unknown> => {
  const r = await rpc("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  return (r as { result?: { value?: unknown } }).result?.value;
};

// ── what the page says ────────────────────────────────────────────────────────────────────────────────
type Ask = { at: number; path: string; from: string; url: string };
type Frame = { at: number; what: string; len: number };
const asked: Ask[] = [];
const sent: Frame[] = [];
const got: Frame[] = [];
const kindOf = (payload: string): string => {
  try {
    const m = JSON.parse(payload);
    if (m && typeof m === "object") {
      if (m.peer) return "peer:" + m.peer + (m.state ? ":" + m.state : "");
      if (m.event) return "event:" + m.event;
      if (m.type) return "type:" + m.type;
      if (m.reply !== undefined) return "reply";
      if (m.ok !== undefined) return "answer";
    }
  } catch { /* not json */ }
  return "other";
};
/** WHO ASKED: the top script frame of the initiator's stack, which is what names a clock. */
const fromOf = (initiator: Record<string, unknown> | undefined): string => {
  if (!initiator) return "unknown";
  const stack = initiator.stack as {
    callFrames?: { functionName?: string; url?: string; lineNumber?: number }[];
  } | undefined;
  const frames = stack && stack.callFrames ? stack.callFrames : [];
  if (frames.length) {
    const f = frames[0];
    const name = f.functionName || "(anonymous)";
    const file = (f.url || "").split("/").pop() || "";
    return name + "@" + file + ":" + ((f.lineNumber ?? 0) + 1);
  }
  return String(initiator.type || "unknown");
};
ws.onmessage = (ev: MessageEvent) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id)!;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error.message));
    else p.resolve(m.result);
    return;
  }
  const now = Date.now();
  if (m.method === "Network.requestWillBeSent") {
    let path = "";
    try {
      path = new URL(m.params.request.url).pathname;
    } catch {
      path = m.params.request.url;
    }
    asked.push({ at: now, path, from: fromOf(m.params.initiator), url: m.params.request.url });
  }
  if (m.method === "Network.webSocketFrameSent") {
    sent.push({
      at: now,
      what: kindOf(m.params.response.payloadData),
      len: m.params.response.payloadData.length,
    });
  }
  if (m.method === "Network.webSocketFrameReceived") {
    got.push({
      at: now,
      what: kindOf(m.params.response.payloadData),
      len: m.params.response.payloadData.length,
    });
  }
};
await rpc("Page.addScriptToEvaluateOnNewDocument", {
  source: "(function(){ window.__navAt = performance.now(); })();",
});
await rpc("Page.enable");
await rpc("Runtime.enable");
await rpc("Network.enable");
await rpc("Network.setCookie", {
  name: cookie[0],
  value: cookie.slice(1).join("="),
  url: base + "/",
});
const pagePath = PAGE_FLAG || ("/session/" + first.sess.id);
const page = base + pagePath;
log("navigating to", page);
await rpc("Page.navigate", { url: page });
for (let i = 0; i < 120; i++) {
  await sleep(100);
  if (await evaluate("document.readyState") === "complete") break;
}
const where = JSON.parse(String(
  await evaluate(
    "JSON.stringify({pathname: location.pathname, title: document.title})",
  ),
));
if (normPath(where.pathname) !== normPath(pagePath)) {
  throw new Error("the browser is not on " + pagePath + " but on " + where.pathname);
}
const settled = JSON.parse(String(
  await evaluate(
    'JSON.stringify({rows: document.querySelectorAll("#wslist .block").length, tabs: document.querySelectorAll("#tabs a").length})',
  ),
));
log("settled:", JSON.stringify({ ...where, ...settled }));

// ── THE IDLE WINDOW: nobody touches anything ──────────────────────────────────────────────────────────
// A BEAT OF ITS OWN so a one-hour window reports progress rather than looking like a hung process.
const idleFrom = Date.now();
const askedFrom = asked.length;
const sentFrom = sent.length;
const gotFrom = got.length;
const beat = setInterval(() => {
  log(
    "idle",
    Math.round((Date.now() - idleFrom) / 1000) + "s",
    "asks",
    asked.length - askedFrom,
    "sent",
    sent.length - sentFrom,
    "got",
    got.length - gotFrom,
  );
}, 60_000);
await sleep(IDLE_MS);
clearInterval(beat);

const idle: {
  ms: number;
  asks: number;
  byPath: Record<string, number>;
  byFrom: Record<string, number>;
  sent: number;
  got: number;
  sentKinds: Record<string, number>;
  gotKinds: Record<string, number>;
} = {
  ms: Date.now() - idleFrom,
  asks: asked.length - askedFrom,
  byPath: {},
  byFrom: {},
  sent: sent.length - sentFrom,
  got: got.length - gotFrom,
  sentKinds: {},
  gotKinds: {},
};
const asksInWindow = asked.slice(askedFrom);
for (const a of asksInWindow) {
  idle.byPath[a.path] = (idle.byPath[a.path] || 0) + 1;
  idle.byFrom[a.from] = (idle.byFrom[a.from] || 0) + 1;
}
for (const f of sent.slice(sentFrom)) idle.sentKinds[f.what] = (idle.sentKinds[f.what] || 0) + 1;
for (const f of got.slice(gotFrom)) idle.gotKinds[f.what] = (idle.gotKinds[f.what] || 0) + 1;
/** THE GAPS BETWEEN ONE ASK OF A PATH AND THE NEXT, so the period is read and not inferred. */
const gaps = (path: string): number[] => {
  const at = asksInWindow.filter((a) => a.path === path).map((a) => a.at);
  const out: number[] = [];
  for (let i = 1; i < at.length; i++) out.push(at[i] - at[i - 1]);
  return out;
};
const stat = (xs: number[]): Record<string, number> => {
  if (!xs.length) return { n: 0 };
  const s = xs.slice().sort((a: number, b: number) => a - b);
  return {
    n: xs.length,
    min: s[0],
    median: s[Math.floor(s.length / 2)],
    max: s[s.length - 1],
    mean: Math.round(xs.reduce((a: number, b: number) => a + b, 0) / xs.length),
  };
};
const periods: Record<string, Record<string, number>> = {};
for (const p of Object.keys(idle.byPath)) periods[p] = stat(gaps(p));
/** PER HOUR, which is the unit the relay's bill is quoted in. */
const perHour = (n: number): number => Math.round((n / idle.ms) * 3600_000 * 10) / 10;
const perHourByPath: Record<string, number> = {};
for (const p of Object.keys(idle.byPath)) perHourByPath[p] = perHour(idle.byPath[p]);
log(
  "idle window:",
  JSON.stringify({
    ms: idle.ms,
    asks: idle.asks,
    perHour: perHour(idle.asks),
    byPath: perHourByPath,
    sent: idle.sent,
    got: idle.got,
    sentKinds: idle.sentKinds,
    gotKinds: idle.gotKinds,
    byFrom: idle.byFrom,
    periods,
  }),
);

// ── A STALE PANEL IS THE FAILURE TO BOUND: how long after a change made ELSEWHERE the page has the row ──
const startRows = (await evaluate('document.querySelectorAll("#wslist .block").length')) as number;
const secondDir = join(root, "two");
await Deno.mkdir(secondDir, { recursive: true });
const changedAt = Date.now();
const made = reg.create(secondDir);
if (!made.ok) throw new Error("the second session would not open: " + made.reason);
let staleMs = -1;
for (let i = 0; i < 1200; i++) {
  const n = (await evaluate('document.querySelectorAll("#wslist .block").length')) as number;
  if (n > startRows) {
    staleMs = Date.now() - changedAt;
    break;
  }
  await sleep(25);
}
const after = JSON.parse(String(
  await evaluate(
    'JSON.stringify({rows: document.querySelectorAll("#wslist .block").length, status: (document.getElementById("status")||{}).textContent || ""})',
  ),
));
log("staleness after a change elsewhere:", staleMs, "ms;", JSON.stringify(after));

// ── THE PHONE CASE, MEASURED SEPARATELY: A BACKGROUNDED TAB, FROZEN, AND A CHANGE MADE BEHIND ITS BACK ────
// The card asks for this as its own reading, and the two mechanisms are applied together because a lock is
// BOTH: a real target switch (so `visibilityState` is genuinely "hidden" and a real `visibilitychange` fires)
// and `Page.setWebLifecycleState frozen`, which stops the renderer's timers dead — the lid-shut/locked-phone
// case, which a merely hidden tab does NOT reproduce.
let phone: Record<string, unknown> | null = null;
if (ARGS.includes("--phone")) {
  const mine = (target as { id: string }).id;
  const made2 = await rpc("Target.createTarget", { url: "about:blank" });
  const away = String((made2.targetId as string) ?? "");
  await rpc("Target.activateTarget", { targetId: away });
  await sleep(800);
  const visAway = String(await evaluate("document.visibilityState"));
  let froze = "not attempted";
  try {
    await rpc("Page.setWebLifecycleState", { state: "frozen" });
    froze = "frozen";
  } catch (e) {
    froze = "setWebLifecycleState refused: " + (e instanceof Error ? e.message : String(e));
  }
  // THE CHANGE MADE WHILE NOBODY IS LOOKING, and the tab frozen so it cannot hear the frame either.
  // THE ROWS AS THEY WERE, READ BEFORE THE CHANGE: a count taken after the return would already include the
  // re-read the return itself caused, and "it took 0 ms" would be a measurement of the rig's own order.
  const rowsBefore = await evaluate('document.querySelectorAll("#wslist .block").length');
  const asksAtHide = asked.length - askedFrom;
  const thirdDir = join(root, "three");
  await Deno.mkdir(thirdDir, { recursive: true });
  const made3 = reg.create(thirdDir);
  if (!made3.ok) throw new Error("the third session would not open: " + made3.reason);
  await sleep(20_000);
  const asksWhileHidden = (asked.length - askedFrom) - asksAtHide;
  const rowsWhileHidden =
    (await evaluate('document.querySelectorAll("#wslist .block").length')) as number;
  // THE RETURN: two mechanisms undone in the order that works (close the other target, then unfreeze, then
  // activate), and the row counted the moment it is on screen.
  if (away !== "") await rpc("Target.closeTarget", { targetId: away });
  try {
    await rpc("Page.setWebLifecycleState", { state: "active" });
  } catch { /* already active */ }
  await rpc("Target.activateTarget", { targetId: mine });
  const backAt = Date.now();
  const visBack = String(await evaluate("document.visibilityState"));
  let rowMs = -1;
  for (let i = 0; i < 800; i++) {
    const n = (await evaluate('document.querySelectorAll("#wslist .block").length')) as number;
    if (n > rowsWhileHidden) {
      rowMs = Date.now() - backAt;
      break;
    }
    await sleep(25);
  }
  const asksAtReturn = (asked.length - askedFrom) - asksAtHide - asksWhileHidden;
  phone = {
    hiddenMs: 20_000,
    visAway,
    froze,
    rowsBefore,
    rowsWhileHidden,
    visBack,
    asksWhileHidden,
    rowMs,
    asksAtReturn,
    asksOnReturn: asked.slice(askedFrom + asksAtHide + asksWhileHidden).map((a) => a.path),
  };
  log("phone case:", JSON.stringify({ visAway, froze, asksWhileHidden, rowMs, asksAtReturn }));
}

if (SHOT) {
  const shot = await rpc("Page.captureScreenshot", { format: "png" });
  await Deno.writeFile(
    join(String(SHOT), "idle-" + PHASE + ".png"),
    Uint8Array.from(atob((shot as { data: string }).data), (c) => c.charCodeAt(0)),
  );
}

const report = {
  phase: PHASE,
  tree: TREE,
  page: pagePath,
  idleMs: idle.ms,
  perHour: perHour(idle.asks),
  perHourByPath,
  idle,
  periods,
  staleMs,
  phone,
  asks: asksInWindow.map((a) => ({ at: a.at - idleFrom, path: a.path, from: a.from })),
  elapsedMs: Date.now() - t0,
};
await Deno.writeTextFile(String(OUT), JSON.stringify(report, null, 2));
log("wrote", OUT);

try {
  chrome.kill("SIGKILL");
} catch { /* already gone */ }
await server.shutdown().catch(() => {});
await reg.closeAll().catch(() => {});
await Deno.remove(root, { recursive: true }).catch(() => {});
Deno.exit(0);
