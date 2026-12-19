// rig: measures
// THE COMPOSER-JUMP RIG (card t20261028-043441-1e6c).
//
// The real page bytes (shared/web_page_html.ts PAGE + the real session bundle) in headless Chrome over
// CDP, with a synthetic stream growing the transcript. It measures the composer's rect and every scroll
// reading the page takes, and it calls THE PAGE'S OWN reader functions (exposed inside the module seam
// below) so the SAME rig runs against the document-scrolling shell and against the grid shell: the
// question "what does the page's own follow do" is asked of the page, not re-implemented here.
//
// Shapes:
//   A  the stream at the resting viewport          (does the DOCUMENT scroll as output grows?)
//   B  the browser toolbar collapsing/expanding    (setDeviceMetricsOverride, mid-stream)
//   C  the keyboard, as a LAYOUT viewport shrink   (interactive-widget=resizes-content)
//   D  the keyboard, as a VISUAL viewport shrink   (a mocked visualViewport: what the page READS)
//
// deno run -A --config <worktree>/deno.json jump_rig.ts <worktree> <out.json>

// Both default: this tree, and a report in a fresh temporary directory.
const wt = (Deno.args[0] ?? decodeURIComponent(new URL("../..", import.meta.url).pathname)).replace(
  /\/$/,
  "",
);
const outPath = Deno.args[1] ??
  (await Deno.makeTempDir({ prefix: "rig-composer-jump-" })) + "/out.json";

const { PAGE } = await import("file://" + wt + "/shared/web_page_html.ts");
const { SESSION_JS } = await import("file://" + wt + "/tests/page_script.ts");

// THE PAGE'S READER, REACHED FROM OUTSIDE. Appended INSIDE the module script, so it is in the bundle's own
// scope. Every name goes through its own thunk: a name the bundler renamed costs its own entry and is
// reported, rather than taking the whole object down.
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
  d("keysAreUp", function () { return function () { return keysAreUp(); }; });
  d("scrollTo", function () { return function (v) { return readerScrollTo(v); }; });
  d("syncBarSpace", function () { return function () { return syncBarSpace(); }; });
  P.has = true;
})();
`;

const html = PAGE.replace('<script type="module"></script>', function () {
  return '<script type="module">\n' + SESSION_JS + EXPOSE + "\n</script>";
});

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/session/s1" || u.pathname === "/") {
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
const prof = await Deno.makeTempDir({ prefix: "composer-jump-prof-" });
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

// INSTRUMENTATION BEFORE THE PAGE RUNS: the page's own scrollTo calls are counted (so a scrollY move with
// NO count is the browser's clamp and not the page), scroll events are counted on the window and, once the
// log exists, on the log; and the visual viewport is a DRIVABLE fake so the keyboard shape can be measured
// in a layout viewport that has not moved (it starts agreeing with the real one).
const INSTRUMENT = `
window.__rig = { pageScrolls: [], docScrolls: 0, logScrolls: 0, resize: 0, vvresize: 0, vvscroll: 0 };
(function () {
  var st = window.scrollTo.bind(window);
  window.scrollTo = function (a, b) { window.__rig.pageScrolls.push([a, b]); return st(a, b); };
  var sb = window.scrollBy ? window.scrollBy.bind(window) : null;
  if (sb) window.scrollBy = function (a, b) { window.__rig.pageScrolls.push(["by", a, b]); return sb(a, b); };
  addEventListener("scroll", function () { window.__rig.docScrolls++; });
  addEventListener("resize", function () { window.__rig.resize++; });
  // THE DRIVABLE VISUAL VIEWPORT: the page registers its own listeners on whatever visualViewport is when
  // it loads, so the fake has to be in place first. It answers like the real one until the rig drives it.
  var real = window.visualViewport;
  var listeners = { resize: [], scroll: [] };
  var fake = {
    height: real ? real.height : innerHeight,
    offsetTop: 0,
    offsetLeft: 0,
    pageTop: real ? real.pageTop : 0,
    pageLeft: 0,
    width: real ? real.width : innerWidth,
    scale: 1,
    addEventListener: function (t, f) { if (listeners[t]) listeners[t].push(f); },
    removeEventListener: function (t, f) { var a = listeners[t] || []; var i = a.indexOf(f); if (i >= 0) a.splice(i, 1); },
  };
  try { Object.defineProperty(window, "visualViewport", { value: fake, configurable: true }); } catch (e) {
    window.__rig.vvError = String(e);
  }
  window.__rig.driveVV = function (h, top, kind) {
    fake.height = h; fake.offsetTop = top; fake.pageTop = top;
    window.__rig["vv" + kind] = (window.__rig["vv" + kind] || 0) + 1;
    (listeners[kind] || []).slice().forEach(function (f) { try { f({ target: fake }); } catch (e) { window.__rig.vvThrow = String(e); } });
  };
  window.__rig.adoptVV = function (h, top) { fake.height = h; fake.offsetTop = top; fake.pageTop = top; };
  // THE LOG'S OWN SCROLL EVENTS, counted once the element exists.
  var t = setInterval(function () {
    var log = document.getElementById("log");
    if (log) { clearInterval(t); log.addEventListener("scroll", function () { window.__rig.logScrolls++; }); window.__rig.logFound = true; }
  }, 10);
})();
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

const VIEW = { width: 390, height: 844, deviceScaleFactor: 1, mobile: true };
await send("Emulation.setDeviceMetricsOverride", VIEW);
await send("Page.navigate", { url: `http://127.0.0.1:${port}/session/s1` });
await waitEvent("Page.loadEventFired", 15000);
await sleep(800);
// THE FAKE VISUAL VIEWPORT ADOPTS THE REAL ONE, so nothing before phase D reads about:blank's geometry.
await evalIn("window.__rig.adoptVV(innerHeight, 0)");

// ---- readings ----
const SAMPLE = `(function () {
  var log = document.getElementById("log");
  var bar = document.getElementById("bar");
  var inp = document.getElementById("in");
  var se = document.scrollingElement || document.documentElement;
  var last = log && log.lastElementChild;
  var r = bar ? bar.getBoundingClientRect() : null;
  var lr = last ? last.getBoundingClientRect() : null;
  var p = window.__page || {};
  var out = {
    scrollY: Math.round(scrollY * 10) / 10,
    docScrollH: se.scrollHeight,
    docClientH: se.clientHeight,
    docOverflow: se.scrollHeight - se.clientHeight,
    innerH: innerHeight,
    vvH: visualViewport ? Math.round(visualViewport.height) : null,
    vvTop: visualViewport ? Math.round(visualViewport.offsetTop) : null,
    logScrollTop: log ? Math.round(log.scrollTop * 10) / 10 : null,
    logScrollH: log ? log.scrollHeight : null,
    logClientH: log ? log.clientHeight : null,
    logTop: log ? Math.round(log.getBoundingClientRect().top) : null,
    logBottom: log ? Math.round(log.getBoundingClientRect().bottom) : null,
    barTop: r ? Math.round(r.top) : null,
    barBottom: r ? Math.round(r.bottom) : null,
    barH: r ? Math.round(r.height) : null,
    barPos: bar ? getComputedStyle(bar).position : null,
    inpH: inp ? Math.round(inp.getBoundingClientRect().height) : null,
    lastBottom: lr ? Math.round(lr.bottom) : null,
    lastH: lr ? Math.round(lr.height) : null,
    gap: (r && lr) ? Math.round(r.top - lr.bottom) : null,
    // THE STRUCTURAL QUESTION, which no viewport change can make ambiguous: does the composer's box
    // overlap the transcript's box at all? A fixed bar over a scrolling document always does; a row cannot.
    overlap: (r && log) ? Math.round(log.getBoundingClientRect().bottom - r.top) : null,
    gapToBottom: r ? Math.round(innerHeight - r.bottom) : null,
    pageScrolls: window.__rig.pageScrolls.length,
    docScrolls: window.__rig.docScrolls,
    logScrolls: window.__rig.logScrolls,
    resizes: window.__rig.resize,
  };
  try {
    out.atBottom = p.atBottom();
    out.readerY = Math.round(p.y() * 10) / 10;
    out.readerVp = p.viewport();
    out.readerH = p.height();
    out.keysAreUp = p.keysAreUp();
  } catch (e) { out.readerErr = String(e); }
  return out;
})()`;

// THE STREAM: one message grows a line at a time and every fourth line starts the next message, so the
// transcript's height grows the way streamed output makes it grow.
const STREAM = (n: number) =>
  `(function (n) {
  var log = document.getElementById("log");
  if (!log) return "no log";
  var item = log.lastElementChild;
  if (!item || item.getAttribute("data-full") === "1") {
    item = document.createElement("div"); item.className = "item";
    item.innerHTML = '<div class="inner"></div>';
    log.appendChild(item);
  }
  var inner = item.firstElementChild;
  var line = "reply chunk " + n + ": a streamed line, long enough that it wraps onto a second row in this column.\\n";
  inner.textContent = (inner.textContent || "") + line;
  if ((inner.textContent.match(/chunk/g) || []).length >= 3) item.setAttribute("data-full", "1");
  return Math.round(log.scrollHeight);
})(${n})`;

// THE PAGE'S OWN FOLLOW, asked of the page: the shipped gate, then the shipped call. Both readings come
// from the bundle under test, so this is the same expression on both shells.
const FOLLOW = `(function () {
  var p = window.__page;
  if (!p || !p.has) return "no page";
  if (!p.atBottom()) return "up";
  if (p.keysAreUp()) return "keys";
  p.scrollTo(p.height());
  return "followed";
})()`;

type Sample = Record<string, number | string | boolean | null>;
const steps: { phase: string; what: string; at: Sample }[] = [];
const shot = async (name: string) => {
  try {
    const r = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
    await Deno.writeFile(
      outPath.replace(/\.json$/, "") + "-" + name + ".png",
      Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)),
    );
  } catch { /* a screenshot is a convenience, not a reading */ }
};
const step = async (phase: string, what: string) =>
  steps.push({ phase, what, at: await evalIn<Sample>(SAMPLE) });

await step("base", "as loaded");
const startMessages = await evalIn<number>(
  `(function(){ var l=document.getElementById("log"); return l.children.length; })()`,
);

// A: the stream at the resting viewport.
let n = 0;
for (let i = 0; i < 12; i++) {
  n++;
  await evalIn(STREAM(n));
  const f = await evalIn<string>(FOLLOW);
  await step("A-stream", `chunk ${n} (${f})`);
}
await shot("A-after-stream");

// B: the browser toolbar, mid-stream. 844 -> 700 is a toolbar that appeared; 700 -> 844 is one that went.
for (const h of [700, 844, 700, 844]) {
  await send("Emulation.setDeviceMetricsOverride", { ...VIEW, height: h });
  await step("B-toolbar", `viewport -> ${h} (immediate)`);
  await sleep(300);
  await step("B-toolbar", `viewport -> ${h} (settled)`);
  await shot("B-at-" + h);
  for (let i = 0; i < 2; i++) {
    n++;
    await evalIn(STREAM(n));
    await evalIn(FOLLOW);
    await step("B-toolbar", `chunk ${n} at ${h}`);
  }
}
await shot("B-after-toolbar");

// C: the keyboard as a LAYOUT viewport shrink (interactive-widget=resizes-content).
await send("Emulation.setDeviceMetricsOverride", { ...VIEW, height: 508 });
await step("C-keys-layout", "viewport -> 508 (keys up)");
await sleep(300);
await step("C-keys-layout", "viewport -> 508 (settled)");
await shot("C-keys-508");
n++;
await evalIn(STREAM(n));
await evalIn(FOLLOW);
await step("C-keys-layout", `chunk ${n} with keys up`);
await send("Emulation.setDeviceMetricsOverride", VIEW);
await step("C-keys-layout", "viewport -> 844 (keys down)");
await sleep(300);
await step("C-keys-layout", "viewport -> 844 (settled)");

// D: the keyboard as a VISUAL viewport shrink, layout viewport untouched: what the page's compensation
// code reads. 336 up, 508 tall (the phone's own 679 == 336 + 343 shape).
await evalIn(`window.__rig.driveVV(508, 336, "resize")`);
await step("D-keys-vv", "vv 508/336 (resize)");
await evalIn(`window.__rig.driveVV(508, 336, "scroll")`);
await step("D-keys-vv", "vv 508/336 (scroll)");
n++;
await evalIn(STREAM(n));
await evalIn(FOLLOW);
await step("D-keys-vv", `chunk ${n} with vv up`);
await evalIn(`window.__rig.driveVV(844, 0, "resize")`);
await step("D-keys-vv", "vv 844/0 (keys down)");

// E: THE PICKER -- the same document with no session in it (HERE === "new"), where #welcome shows and
// shares the shell's second row with #log. This is the shape that would break if that row could not be
// shared.
await send("Page.navigate", { url: "http://127.0.0.1:" + port + "/" });
await sleep(900);
await evalIn("window.__rig && window.__rig.adoptVV(innerHeight, 0)");
await step("E-picker", "the picker, as loaded");
await shot("E-picker");
const picker = await evalIn<Record<string, unknown>>(
  '(function(){ var w = document.getElementById("welcome"); var log = document.getElementById("log");' +
    " var r = w ? w.getBoundingClientRect() : null;" +
    " return { hidden: w ? !!w.hidden : null, top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null," +
    " logBottom: log ? Math.round(log.getBoundingClientRect().bottom) : null," +
    ' barTop: Math.round(document.getElementById("bar").getBoundingClientRect().top),' +
    " y: Math.round(scrollY)," +
    " ovf: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight }; })()",
);
await step("E-picker", "the picker measured");

const rig = await evalIn<Record<string, unknown>>(`JSON.parse(JSON.stringify(window.__rig))`);
const dom = await evalIn<Record<string, unknown>>(`(function(){
  var log = document.getElementById("log");
  var bar = document.getElementById("bar");
  return {
    logChildren: log ? log.children.length : null,
    bodyChildren: Array.prototype.map.call(document.body.children, function (e) { return e.id || e.tagName; }),
    logStyle: log ? getComputedStyle(log).overflowY + " / " + (log.style.paddingBottom || "(none)") : null,
    barStyle: bar ? getComputedStyle(bar).position + " / bottom:" + getComputedStyle(bar).bottom : null,
    bodyOverflow: getComputedStyle(document.body).overflow,
    bodyHeight: getComputedStyle(document.body).height,
    docOverflowY: getComputedStyle(document.documentElement).overflowY,
    scriptErrors: (window.__rig && window.__rig.scriptErrors) || null,
  };
})()`);
const exceptions = events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) =>
  JSON.stringify(e.params).slice(0, 400)
);
const logs = events.filter((e) => e.method === "Log.entryAdded").map((e) =>
  JSON.stringify(e.params).slice(0, 200)
);

const report = {
  worktree: wt,
  viewport: VIEW,
  startMessages,
  steps,
  picker,
  rig,
  dom,
  exceptions,
  logs,
};
await Deno.writeTextFile(outPath, JSON.stringify(report, null, 1));

// ---- the answer, small enough to read ----
const pick = (s: Sample) => ({
  y: s.scrollY,
  overflow: s.docOverflow,
  innerH: s.innerH,
  vv: s.vvH + "/" + s.vvTop,
  log: s.logScrollTop + "/" + s.logScrollH + "/" + s.logClientH,
  bar: s.barTop + ".." + s.barBottom,
  gap: s.gap,
  lastBottom: s.lastBottom,
  keys: s.keysAreUp,
  atB: s.atBottom,
  ps: s.pageScrolls,
  ds: s.docScrolls,
  ls: s.logScrolls,
});
const table = steps.map((s) =>
  `${s.phase.padEnd(14)} ${s.what.padEnd(28)} ` +
  `y=${String(s.at.scrollY).padStart(6)} ovf=${String(s.at.docOverflow).padStart(5)} ` +
  `log=${String(s.at.logScrollTop).padStart(4)}/${String(s.at.logScrollH).padStart(5)}/${
    String(s.at.logClientH).padStart(4)
  } ` +
  `bar=${String(s.at.barTop).padStart(4)}..${String(s.at.barBottom).padStart(4)} logB=${
    String(s.at.logBottom).padStart(5)
  } ovl=${String(s.at.overlap).padStart(5)} gap=${String(s.at.gap).padStart(5)} ` +
  `ps=${String(s.at.pageScrolls).padStart(2)} ds=${String(s.at.docScrolls).padStart(3)} ls=${
    String(s.at.logScrolls).padStart(3)
  } ` +
  `atB=${s.at.atBottom} keys=${s.at.keysAreUp}`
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

console.log(table);
console.log("\nDOM:", JSON.stringify(dom));
console.log("RIG:", JSON.stringify(rig));
if (exceptions.length) console.log("EXCEPTIONS:", exceptions.join("\n"));
if (logs.length) console.log("LOGS:", logs.slice(0, 5).join("\n"));
console.log("\npicker:", JSON.stringify(picker));
console.log("first sample:", JSON.stringify(pick(steps[0].at)));
console.log("written:", outPath);
