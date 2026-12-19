// rig: local
// THE SESSION-SWITCH REACH RIG (card t20261104-174810-7101).
//
// THE REAL PAGE BYTES (shared/web_page_html.ts PAGE + the real session bundle) IN HEADLESS CHROME OVER CDP,
// with the session exchange FAKED AT THE TRANSPORT: `new WebSocket` is replaced before the page loads, so the
// switch is the page's own `switchTo` -> `replaceSocket` -> a NEW socket -> the arriving session's state
// frame, which is the whole path the bug lived on. Everything the page does with those frames is the shipped
// code; nothing here draws a row by hand.
//
// WHAT IT ASKS, AFTER EVERY SWITCH, AND THAT IS THE CARD: is the transcript at its bottom? `shortfall` is
// `scrollHeight - clientHeight - scrollTop` read off #log, which is the page's own reading of the reader
// (`panel.js` readerY/readerViewport/readerHeight), and `atBottom` is the page's own flag. 20 switches
// between sessions of very different lengths, with a picture in one of them, measured twice each: as the
// frame is drawn, and settled - the picture's bytes arrive AFTER the rows in this page (the block carries a
// key, /shown/<key> is fetched afterwards), so "settled" is the second step of the card's two-step layout.
//
// deno run -A --config <tree>/deno.json switch_edge_rig.ts [<tree> [<out.json>]]

import { judged } from "./lib/rig.ts";

// Both default: this tree, and a report in a fresh temporary directory.
const wt = (Deno.args[0] ?? decodeURIComponent(new URL("../..", import.meta.url).pathname)).replace(
  /\/$/,
  "",
);
const outPath = Deno.args[1] ??
  (await Deno.makeTempDir({ prefix: "rig-switch-edge-" })) + "/out.json";

const { PAGE } = await import("file://" + wt + "/shared/web_page_html.ts");
const { SESSION_JS } = await import("file://" + wt + "/tests/page_script.ts");

// THE PAGE'S OWN READER AND ITS OWN SWITCH, reached from outside through the bundle's scope. Every name goes
// through its own thunk: a name the bundler renamed costs its own entry and is reported, rather than taking
// the whole object down.
const EXPOSE = `
;(function () {
  var P = {};
  window.__page = P;
  var d = function (k, f) {
    try { P[k] = f(); } catch (e) { P["ERR_" + k] = String(e); }
  };
  d("y", function () { return function () { return readerY(); }; });
  d("viewport", function () { return function () { return readerViewport(); }; });
  d("height", function () { return function () { return readerHeight(); }; });
  d("atBottom", function () { return function () { return atBottom; }; });
  d("arriving", function () { return function () { return arriving; }; });
  d("here", function () { return function () { return HERE; }; });
  d("switchTo", function () { return function (id) { return switchTo(id); }; });
  P.has = true;
})();
`;

const html = PAGE.replace('<script type="module"></script>', function () {
  return '<script type="module">\n' + SESSION_JS + EXPOSE + "\n</script>";
});

// A PICTURE WITH A REAL HEIGHT: an SVG the browser lays out from its own intrinsic size, then `img{max-width:
// 100%}` scales to the column. 800x600 is 292px tall at a 390px column - the "height arrives after the rows"
// the card names.
const PIC = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3465a4"/></svg>`;

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const u = new URL(req.url);
  if (/\/shown\/pic-1$/.test(u.pathname)) {
    // **THE BYTES ARRIVE AFTER THE ROWS, WHICH IS THE CARD'S TWO-STEP LAYOUT.** The page draws the block,
    // then fetches /shown/<key>, and an image's height lands with its bytes - so a real switch has a moment
    // where the transcript is stuck to a bottom that is about to move. Delayed here so that moment is long
    // enough to measure, and `no-store` so every arrival of that session gets it rather than the cache.
    await new Promise((r) => setTimeout(r, 250));
    return new Response(PIC, {
      headers: { "content-type": "image/svg+xml", "cache-control": "no-store" },
    });
  }
  if (u.pathname === "/" || /^\/session\/[^/]+$/.test(u.pathname)) {
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (u.pathname.endsWith(".css")) {
    return new Response("", { headers: { "content-type": "text/css" } });
  }
  if (u.pathname.endsWith(".js")) {
    return new Response("", { headers: { "content-type": "text/javascript" } });
  }
  return new Response("{}", { headers: { "content-type": "application/json" } });
});
const port = (server.addr as Deno.NetAddr).port;

// ---- chrome over CDP ----
const prof = await Deno.makeTempDir({ prefix: "switch-edge-prof-" });
const chrome = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const child = new Deno.Command(chrome, {
  args: [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=" + prof,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--hide-scrollbars",
    "--window-size=390,900",
    "about:blank",
  ],
  stdout: "null",
  stderr: "null",
}).spawn();

async function cdpPort(): Promise<number> {
  const f = prof + "/DevToolsActivePort";
  for (let i = 0; i < 60; i++) {
    try {
      return parseInt((await Deno.readTextFile(f)).split("\n")[0], 10);
    } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("chrome never exposed a debugging port");
}
const cport = await cdpPort();

let wsUrl = "";
for (let i = 0; i < 40; i++) {
  const list = await (await fetch(`http://127.0.0.1:${cport}/json/list`)).json() as {
    type: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = list.find((t) => t.type === "page");
  if (page) {
    wsUrl = page.webSocketDebuggerUrl;
    break;
  }
  await new Promise((r) => setTimeout(r, 500));
}
if (!wsUrl) throw new Error("no page target");

const sock = new WebSocket(wsUrl);
await new Promise((res, rej) => {
  sock.onopen = res as () => void;
  sock.onerror = rej;
});
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const events: { method: string; params: unknown }[] = [];
const waiters: { method: string; resolve: () => void }[] = [];
sock.onmessage = (m) => {
  const d = JSON.parse(m.data as string);
  if (d.id !== undefined && pending.has(d.id)) {
    const p = pending.get(d.id)!;
    pending.delete(d.id);
    if (d.error) p.reject(new Error(d.error.message + " " + JSON.stringify(d.error.data ?? "")));
    else p.resolve(d.result);
  } else if (d.method) {
    events.push(d);
    waiters.splice(0).forEach((w) => {
      if (w.method === d.method) w.resolve();
    });
  }
};
function send(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const id = ++seq;
  sock.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) =>
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
  );
}
function waitEvent(method: string, ms: number): Promise<boolean> {
  if (events.some((e) => e.method === method)) return Promise.resolve(true);
  return new Promise((resolve) => {
    waiters.push({ method, resolve: () => resolve(true) });
    setTimeout(() => resolve(false), ms);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function evalIn<T = unknown>(expression: string): Promise<T> {
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: false,
  }) as {
    result?: { value?: T };
    exceptionDetails?: { text?: string; exception?: { description?: string } };
  };
  if (r.exceptionDetails) {
    throw new Error(
      "eval: " + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text),
    );
  }
  return r.result?.value as T;
}

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");

// THE EXCHANGE IS FAKED AT THE TRANSPORT, BEFORE THE PAGE RUNS: `platform.js` builds the socket with `new
// WebSocket(...)`, so replacing the constructor gives the rig every frame the page would get from loombot - and
// the page's own onopen/onmessage/close handling is the shipped code. `arm` fires a socket's open when the
// rig asks (a real socket opens after the handlers are in place), `push` delivers one frame as JSON.
const INSTRUMENT = `
window.__rig = { socks: [], logScrolls: 0, closed: 0, thrown: [] };
(function () {
  function Fake(url) {
    this.url = url;
    this.readyState = 1;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.sent = [];
    window.__rig.socks.push(this);
  }
  Fake.prototype.send = function (d) { this.sent.push(String(d)); };
  Fake.prototype.close = function () { this.readyState = 3; window.__rig.closed++; };
  Fake.prototype.addEventListener = function () {};
  Fake.prototype.removeEventListener = function () {};
  window.WebSocket = Fake;
  window.__rig.arm = function (i) {
    var s = window.__rig.socks[i];
    if (!s) return "no socket " + i;
    if (s.onopen) s.onopen();
    return "opened " + i;
  };
  window.__rig.push = function (i, frame) {
    var s = window.__rig.socks[i];
    if (!s) return "no socket " + i;
    if (s.onmessage) s.onmessage({ data: JSON.stringify(frame) });
    return "pushed " + i;
  };
  addEventListener("error", function (e) { window.__rig.thrown.push(String(e.message)); });
  // #log does not exist until the page's script has run, so its scroll events are counted once it does.
  var t = setInterval(function () {
    var log = document.getElementById("log");
    if (log) {
      clearInterval(t);
      log.addEventListener("scroll", function () { window.__rig.logScrolls++; });
    }
  }, 5);
})();
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

const VIEW = { width: 390, height: 844, deviceScaleFactor: 1, mobile: true };
await send("Emulation.setDeviceMetricsOverride", VIEW);
await send("Page.navigate", { url: `http://127.0.0.1:${port}/session/s1` });
await waitEvent("Page.loadEventFired", 15000);
await sleep(600);

// ---- the sessions ----
// VERY DIFFERENT LENGTHS, because the bug depended on it: 60 items (about 4000px), 1 item (about 90px), and
// one whose rows are followed by a picture.
const line = (i: number) =>
  "message " + i +
  ": a line of the transcript that is long enough to wrap onto a second row in a phone column," +
  " which is what makes the height of one of these items the awkward number it is.";
const items = (n: number, text?: string): Record<string, unknown>[] => {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ kind: "you", blocks: [{ kind: "text", text: text ?? line(i) }] });
  }
  return out;
};
const withPic = items(20).concat([{ kind: "you", blocks: [{ kind: "image", key: "pic-1" }] }]);
const SESSIONS: Record<string, { items: Record<string, unknown>[]; note: string }> = {
  s1: { items: items(60), note: "long, 60 items" },
  s2: { items: items(1), note: "short, 1 item" },
  s3: { items: withPic, note: "20 items and a picture" },
  s4: { items: items(3), note: "very short, 3 items" },
};
const frameOf = (id: string) => ({ type: "state", items: SESSIONS[id].items, busy: false });

type Measure = {
  here: string | null;
  y: number;
  vp: number;
  h: number;
  shortfall: number;
  atBottom: boolean | null;
  arriving: boolean | null;
  items: number;
  pics: number;
  picsReady: number;
  picSrc: string | null;
  picH: number | null;
  logScrolls: number;
};
const SAMPLE = `(function () {
  var log = document.getElementById("log");
  var p = window.__page || {};
  var imgs = log ? log.querySelectorAll("img") : [];
  var ready = 0;
  for (var i = 0; i < imgs.length; i++) { if (imgs[i].complete && imgs[i].naturalHeight > 0) ready++; }
  var y = log ? log.scrollTop : 0, vp = log ? log.clientHeight : 0, h = log ? log.scrollHeight : 0;
  // A NAME THIS PAGE'S OWN BUILD MAY NOT HAVE IS NULL, NEVER A THROW: the rig is run against an OLD page too
  // (that is how the bug is reproduced), and a reading that cannot exist there must not stop the run.
  function safe(f) { try { return f(); } catch (e) { return null; } }
  return {
    here: safe(function () { return p.here(); }),
    y: y, vp: vp, h: h,
    shortfall: Math.round(h - vp - y),
    atBottom: safe(function () { return p.atBottom(); }),
    arriving: safe(function () { return p.arriving(); }),
    items: log ? log.children.length : 0,
    pics: imgs.length,
    picsReady: ready,
    picSrc: imgs.length ? String(imgs[0].currentSrc || imgs[0].src) : null,
    picH: imgs.length ? imgs[0].naturalHeight : null,
    logScrolls: window.__rig.logScrolls
  };
})()`;

const measure = () => evalIn<Measure>(SAMPLE);

// THE ROWS ARE IN THE TREE AT THIS POINT (the frame was drawn synchronously); the PICTURE'S HEIGHT IS NOT,
// because its bytes are a second fetch. So "settled" waits for every <img> to have decoded, which is the
// two-step layout the card asks about - never a sleep standing in for a fact.
async function settled(ms = 4000): Promise<number> {
  const start = Date.now();
  for (;;) {
    const m = await measure();
    if (m.pics === 0 || m.picsReady === m.pics) return Date.now() - start;
    if (Date.now() - start > ms) return -1;
    await sleep(50);
  }
}

type Step = {
  n: number;
  from: string;
  to: string;
  note: string;
  scrolledUpFirst: boolean;
  drawn: Measure;
  settled: Measure;
  settleMs: number;
};
const steps: Step[] = [];

const shoot = async (name: string) => {
  try {
    const r = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
    await Deno.writeFile(
      outPath.replace(/\.json$/, "") + "-" + name + ".png",
      Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)),
    );
  } catch { /* a screenshot is a convenience, not a reading */ }
};

// THE FIRST SESSION, as a load: socket 0 opens, and its state frame is the transcript the page arrives at.
await evalIn(`window.__rig.arm(0)`);
await sleep(200);
await evalIn(`window.__rig.push(0, ${JSON.stringify(frameOf("s1"))})`);
await sleep(300);
const load = await measure();

// 20 SWITCHES. Two out of three leave from a reader who had scrolled UP in the session they were leaving:
// that is the card's first cause, and it must not survive.
const order = ["s2", "s3", "s4", "s1", "s2", "s3", "s4", "s1", "s2", "s3"];
const plan: string[] = [];
while (plan.length < 20) plan.push(...order);
for (let i = 0; i < 20; i++) {
  const from = await evalIn<string>(`window.__page.here()`);
  const to = plan[i] === from ? order[(order.indexOf(plan[i]) + 1) % order.length] : plan[i];
  const scrolledUpFirst = i % 3 !== 2;
  if (scrolledUpFirst) {
    // THE READER MOVES: a real scroll of the real box, which Chrome answers with a real scroll event, which
    // the page reads exactly as it reads a wheel. No event is dispatched by hand.
    await evalIn(
      `(function(){ var l = document.getElementById("log"); l.scrollTop = 0; return l.scrollTop; })()`,
    );
    await sleep(120);
  }
  await evalIn(`window.__page.switchTo(${JSON.stringify(to)})`);
  await sleep(120);
  const sockIndex = await evalIn<number>(`window.__rig.socks.length - 1`);
  await evalIn(`window.__rig.arm(${sockIndex})`);
  await sleep(60);
  await evalIn(`window.__rig.push(${sockIndex}, ${JSON.stringify(frameOf(to))})`);
  const drawn = await measure();
  const settleMs = await settled();
  const after = await measure();
  steps.push({
    n: i + 1,
    from,
    to,
    note: SESSIONS[to].note,
    scrolledUpFirst,
    drawn,
    settled: after,
    settleMs,
  });
  if (i === 1 || i === 9) await shoot("switch-" + (i + 1));
}

// **AND THE SAME-SESSION RULE IS UNTOUCHED** (the card: "a reader who scrolls up in the SAME session still
// stays put while messages arrive"). Without this, a stick that follows everybody would pass the twenty
// switches above and be a worse page than the one it replaced.
const here = await evalIn<string>(`window.__page.here()`);
await evalIn(
  `(function(){ var l = document.getElementById("log"); l.scrollTop = 0; return l.scrollTop; })()`,
);
await sleep(150);
const beforeSame = await measure();
const sockIndex = await evalIn<number>(`window.__rig.socks.length - 1`);
await evalIn(
  `window.__rig.push(${sockIndex}, ${
    JSON.stringify({
      type: "state",
      items: SESSIONS[here].items.concat([
        { kind: "agent", blocks: [{ kind: "text", text: line(99) }] },
      ]),
      busy: false,
    })
  })`,
);
await sleep(200);
const afterSame = await measure();
const sameSession = {
  here,
  before: beforeSame,
  after: afterSame,
  stayedPut: afterSame.y === beforeSame.y,
};

await shoot("final");
const rig = await evalIn<Record<string, unknown>>(`JSON.parse(JSON.stringify(window.__rig))`);
const exceptions = events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) =>
  JSON.stringify(e.params).slice(0, 500)
);

// THE VERDICT IS ONE NUMBER PER SWITCH, and the tolerance is the page's own (40px, `readerMoved`).
const bad = steps.filter((s) => s.settled.shortfall > 40 || s.settled.atBottom !== true);
const report = {
  worktree: wt,
  viewport: VIEW,
  load,
  steps,
  sameSession,
  switches: steps.length,
  atTheBottom: steps.length - bad.length,
  notAtTheBottom: bad.map((s) => ({
    n: s.n,
    from: s.from,
    to: s.to,
    note: s.note,
    scrolledUpFirst: s.scrolledUpFirst,
    settled: s.settled,
    drawn: s.drawn,
  })),
  rig: { closed: rig.closed, socks: (rig.socks as unknown[]).length, thrown: rig.thrown },
  exceptions,
};
await Deno.writeTextFile(outPath, JSON.stringify(report, null, 1));

const table = steps.map((s) =>
  `#${String(s.n).padStart(2)} ${s.from}->${s.to} ${s.note.padEnd(22)} ${
    s.scrolledUpFirst ? "up-first" : "at-edge "
  } drawn: y=${String(s.drawn.y).padStart(4)} h=${String(s.drawn.h).padStart(5)} sf=${
    String(s.drawn.shortfall).padStart(5)
  }  settled: y=${String(s.settled.y).padStart(4)} h=${String(s.settled.h).padStart(5)} sf=${
    String(s.settled.shortfall).padStart(5)
  } atB=${s.settled.atBottom} pics=${s.settled.picsReady}/${s.settled.pics} settle=${
    String(s.settleMs).padStart(4)
  }ms ${s.settled.shortfall > 40 || s.settled.atBottom !== true ? "  <-- NOT AT THE BOTTOM" : ""}`
).join("\n");

sock.close();
try {
  child.kill("SIGTERM");
} catch { /* gone */ }
try {
  await child.status;
} catch { /* gone */ }
server.shutdown();
try {
  await Deno.remove(prof, { recursive: true });
} catch { /* leave it */ }

console.log("load:", JSON.stringify(load));
console.log(table);
console.log("\nsame session:", JSON.stringify(sameSession));
console.log("switches:", report.switches, "at the bottom:", report.atTheBottom);
if (exceptions.length) console.log("EXCEPTIONS:", exceptions.join("\n"));
console.log("written:", outPath);
// One claim per step (it settled at the bottom), and the session stayed put.
judged(steps.length + 1);
if (bad.length || !sameSession.stayedPut) Deno.exit(1);
