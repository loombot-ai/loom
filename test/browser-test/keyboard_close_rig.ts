// rig: measures
// THE KEYBOARD-CLOSE RIG (card: "when the keyboard closes the composer does not come back down").
//
// The owner's report, on a phone: closing the on-screen keyboard leaves the composer up the screen with a
// large empty area below it, and it only comes back down after a RELOAD. So the question is not "is the
// composer off by a few pixels" but "WHAT IS STILL CARRIED FROM THE KEYBOARD-UP MOMENT".
//
// The answer is a single comparison, and it is the reason this rig exists:
//
//     keyboard closed  vs  after reload
//
// Anything that differs between those two readings is a value that was sized or written while the keys were
// up and that nothing recomputes when they close. A reload recomputes everything, so reload is the oracle
// for "what the page looks like when nothing is stale".
//
// TWO KEYBOARD SHAPES, because the browser's `interactive-widget` key is IGNORED (the owner reads
// `Viewport argument key "interactive-widget" not recognized and ignored` in DevTools), so which one this
// browser does is NOT known from the meta tag:
//
//   V  resizes-visual (the spec default, and what an ignored key means) - the LAYOUT viewport does not
//      change at all, `innerHeight` and `visualViewport.height` shrink, and NO `resize` event arrives on
//      `window`: only `visualViewport.resize`. This is the shape the phone's own probe read (layout 679
//      constant, innerHeight 343/251).
//   L  resizes-content - the layout viewport shrinks too (driven with setDeviceMetricsOverride).
//
// Shapes and viewports are driven in ONE Chrome, and every sequence ends with the reload control.
//
// deno run -A --config <tree>/deno.json keyboard_close_rig.ts <tree> <out.json>

// Both default: this tree, and a report in a fresh temporary directory.
const wt = (Deno.args[0] ?? decodeURIComponent(new URL("../..", import.meta.url).pathname)).replace(
  /\/$/,
  "",
);
const outPath = Deno.args[1] ??
  (await Deno.makeTempDir({ prefix: "rig-keyboard-close-" })) + "/out.json";

const { PAGE } = await import("file://" + wt + "/shared/web_page_html.ts");
const { SESSION_JS } = await import("file://" + wt + "/tests/page_script.ts");

// THE PAGE'S OWN READER, reached from outside the bundle exactly as composer_jump_rig.ts does it: inside
// the module seam, every name through its own thunk.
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
  d("stick", function () { return function () { return readerStick(); }; });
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
const prof = await Deno.makeTempDir({ prefix: "kb-close-prof-" });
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
    "--window-size=420,900",
    "about:blank",
  ],
  stdout: "null",
  stderr: "null",
}).spawn();

async function cdpPort() {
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

// A target made with PUT /json/new: connecting to the launch's about:blank target is the hang the library
// entry records (Chrome discards it and the websocket answers nothing).
let wsUrl = "";
for (let i = 0; i < 40; i++) {
  try {
    const created = await (await fetch(`http://127.0.0.1:${cport}/json/new?about:blank`, {
      method: "PUT",
    })).json();
    if (created && created.webSocketDebuggerUrl) {
      wsUrl = created.webSocketDebuggerUrl;
      break;
    }
  } catch { /* not yet */ }
  await new Promise((r) => setTimeout(r, 500));
}
if (!wsUrl) throw new Error("no page target");

const sock = new WebSocket(wsUrl);
await new Promise((res, rej) => {
  sock.onopen = res;
  sock.onerror = rej;
});
/** One CDP answer: whatever the method returns, kept as an open record the call sites narrow. */
type Answer = Record<string, unknown>;
/** One reading of the page, as runtime/evalIn returns it. */
type Sample = {
  bar: { top: number; bottom: number; h: number } | null;
  emptyBelowInput: number;
  scrollY: number;
  vvH: number | null;
  vvTop: number | null;
  innerH: number;
  htmlHcss: string;
  inline: {
    bar: string | null;
    log: string | null;
    html: string | null;
    body: string | null;
    inp: string | null;
  };
  keysAreUp?: boolean;
  atBottom?: boolean;
  inBox: { h: number; inlineH: string } | null;
  statusRow: { h: number; display: string } | null;
  counts: { winResize: number; vvResize: number; vvScroll: number };
};
/** One viewport x keyboard-shape sequence, and the moments it read. */
type Sequence = {
  name: string;
  shape: string;
  viewport: string;
  emulatedInnerWidth: number;
  emulatedInnerHeight: number;
  filled: number;
  moments: Record<string, Sample>;
};

let seq = 0;
type Waiter = { resolve: (v: Answer) => void; reject: (e: Error) => void };
const pending = new Map<number, Waiter>();
const events: { method: string; params: unknown }[] = [];
const loadWaiters: (() => void)[] = [];
sock.onmessage = (m: MessageEvent) => {
  const d = JSON.parse(m.data as string);
  if (d.id !== undefined && pending.has(d.id)) {
    const p = pending.get(d.id)!;
    pending.delete(d.id);
    if (d.error) p.reject(new Error(d.error.message + " " + JSON.stringify(d.error.data ?? "")));
    else p.resolve(d.result);
  } else if (d.method) {
    events.push(d);
    if (d.method === "Page.loadEventFired") {
      loadWaiters.splice(0).forEach((w) => w());
    }
  }
};
function send(method: string, params: Record<string, unknown> = {}): Promise<Answer> {
  const id = ++seq;
  sock.send(JSON.stringify({ id, method, params }));
  return new Promise<Answer>((resolve, reject) => pending.set(id, { resolve, reject }));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function waitLoad(ms: number) {
  return new Promise<void>((resolve) => {
    loadWaiters.push(() => resolve());
    setTimeout(() => resolve(), ms);
  });
}
async function evalIn<T = void>(expression: string): Promise<T> {
  const r = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: false,
  }) as {
    result?: { value?: unknown };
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

// INSTRUMENTATION BEFORE THE PAGE RUNS.
//
// THE VISUAL VIEWPORT IS THE FAKE (as in composer_jump_rig.ts), and so is `innerHeight`: on the phone
// `innerHeight` reports the VISUAL viewport (343 with the keys, 713 without) while the layout viewport does
// not move, so the keyboard is exactly "innerHeight and the visual viewport shrink together and NO window
// resize event arrives". `innerHeight` is a NUMBER through a getter, not an object, because keysAreUp()'s
// `typeof innerHeight === "number"` guard is what decides whether the page believes the keys are up at all.
const INSTRUMENT = `
window.__rig = { winResize: 0, vvResize: 0, vvScroll: 0 };
(function () {
  var counts = window.__rig;
  // ZERO UNTIL THE DOCUMENT IS ADOPTED, and that is deliberate: this script runs on about:blank, whose
  // innerHeight is 2121 (the library entry's trap) -- a page that recorded that as its keyboard-DOWN height
  // would read every real viewport as "keys up", which is the very reading this rig exists to audit.
  counts.innerH = 0;
  counts.vvH = 0;
  addEventListener("resize", function () { counts.winResize++; });
  var real = window.visualViewport;
  var listeners = { resize: [], scroll: [] };
  var fake = {
    width: real ? real.width : innerWidth,
    height: counts.vvH,
    offsetTop: 0,
    offsetLeft: 0,
    pageTop: 0,
    pageLeft: 0,
    scale: 1,
    addEventListener: function (t, f) { if (listeners[t]) listeners[t].push(f); },
    removeEventListener: function (t, f) {
      var a = listeners[t] || []; var i = a.indexOf(f); if (i >= 0) a.splice(i, 1);
    },
  };
  try { Object.defineProperty(window, "visualViewport", { value: fake, configurable: true }); }
  catch (e) { counts.vvError = String(e); }
  // THE BROWSER'S OWN ACCESSOR, KEPT: deleting the override cannot restore it (a WebIDL attribute is an own
  // descriptor on the window), so the rig asks the saved getter when it wants the true height.
  var realDesc = Object.getOwnPropertyDescriptor(window, "innerHeight");
  counts.realGet = realDesc && realDesc.get ? function () { return realDesc.get.call(window); } : null;
  try {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      get: function () { return window.__rig.innerH; },
    });
  } catch (e) { counts.innerHError = String(e); }
  window.__rig.set = function (innerH, vvH, vvTop, opts) {
    var o = opts || {};
    window.__rig.innerH = innerH;
    fake.height = vvH;
    fake.offsetTop = vvTop;
    fake.pageTop = vvTop;
    // THE ORDER THE PHONE DELIVERS THEM: the geometry is already new when the event arrives.
    if (o.scroll !== false) {
      window.__rig.vvScroll++;
      (listeners.scroll || []).slice().forEach(function (f) { try { f({ target: fake }); } catch (e) { window.__rig.vvThrow = String(e); } });
    }
    window.__rig.vvResize++;
    (listeners.resize || []).slice().forEach(function (f) { try { f({ target: fake }); } catch (e) { window.__rig.vvThrow = String(e); } });
    // AND A WINDOW RESIZE ONLY WHEN THE RIG SAYS THE BROWSER DOES ONE (shape L). An ignored
    // interactive-widget means the default resizes-visual, where none arrives.
    if (o.windowResize) dispatchEvent(new Event("resize"));
  };
  // THE REAL HEIGHT, READ WITHOUT THE GETTER: the override installed here is what the PAGE reads, so the
  // rig has to step outside it to ask the browser. (The install runs on about:blank, where innerHeight is
  // 2121 -- the trap the library entry records -- so nothing may bake the value it sees at install time.)
  window.__rig.realInner = function () {
    if (window.__rig.realGet) return window.__rig.realGet();
    var d = Object.getOwnPropertyDescriptor(window, "innerHeight");
    return d && typeof d.value === "number" ? d.value : innerHeight;
  };
  window.__rig.adopt = function (innerH, vvH) {
    window.__rig.innerH = innerH; fake.height = vvH; fake.offsetTop = 0; fake.pageTop = 0;
  };
})();
`;
await send("Page.addScriptToEvaluateOnNewDocument", {
  source: INSTRUMENT,
});

const SAMPLE = `(function () {
  var log = document.getElementById("log");
  var bar = document.getElementById("bar");
  var inp = document.getElementById("in");
  var de = document.documentElement;
  var se = document.scrollingElement || de;
  var P = window.__page || {};
  var br = bar ? bar.getBoundingClientRect() : null;
  var lr = log ? log.getBoundingClientRect() : null;
  var dr = de.getBoundingClientRect();
  var out = {
    // THE FOUR NUMBERS THE CARD ASKS FOR
    innerH: Math.round(innerHeight),
    vvH: visualViewport ? Math.round(visualViewport.height) : null,
    vvTop: visualViewport ? Math.round(visualViewport.offsetTop) : null,
    scrollY: Math.round(scrollY * 10) / 10,
    bar: br ? { top: Math.round(br.top), bottom: Math.round(br.bottom), h: Math.round(br.height) } : null,
    // THE EMPTY AREA BELOW THE INPUT: pixels between the composer's bottom edge and the bottom of the
    // visible viewport. This is the owner's complaint as a number.
    emptyBelowInput: br ? Math.round(innerHeight - br.bottom) : null,
    emptyBelowInputVV: (br && visualViewport)
      ? Math.round((visualViewport.offsetTop + visualViewport.height) - br.bottom) : null,
    // What the shell itself is sized to, and how far the shell's own box got.
    htmlH: Math.round(dr.height),
    htmlHcss: getComputedStyle(de).height,
    htmlRectBottom: Math.round(dr.bottom),
    bodyHcss: getComputedStyle(document.body).height,
    bodyRectBottom: Math.round(document.body.getBoundingClientRect().bottom),
    dcm: de.clientHeight,
    docScrollH: se.scrollHeight,
    log: lr ? { top: Math.round(lr.top), bottom: Math.round(lr.bottom), h: Math.round(lr.height),
                scrollTop: Math.round(log.scrollTop), scrollH: log.scrollHeight, clientH: log.clientHeight } : null,
    gapLogToBar: (lr && br) ? Math.round(br.top - lr.bottom) : null,
    // EVERY INLINE STYLE the composer or its container carries: a stale value lives here or nowhere.
    inline: {
      html: de.getAttribute("style"),
      body: document.body.getAttribute("style"),
      bar: bar ? bar.getAttribute("style") : null,
      log: log ? log.getAttribute("style") : null,
      inp: inp ? inp.getAttribute("style") : null,
    },
    computed: {
      barMarginBottom: bar ? getComputedStyle(bar).marginBottom : null,
      htmlHeight: getComputedStyle(de).height,
    },
    // THE COMPOSER'S OWN BOXES: a px height written once lives on #in, and a line that appears or
    // disappears lives above it.
    inBox: inp ? { h: Math.round(inp.getBoundingClientRect().height), inlineH: inp.style.height,
                   cap: getComputedStyle(inp).maxHeight, scrollH: inp.scrollHeight,
                   valueLines: (inp.value.split(String.fromCharCode(10)).length) } : null,
    statusRow: (function () {
      var s = document.getElementById("statusrow");
      return s ? { h: Math.round(s.getBoundingClientRect().height), display: getComputedStyle(s).display } : null;
    })(),
    composerMsg: (function () {
      var c = document.getElementById("composermsg");
      return c ? { h: Math.round(c.getBoundingClientRect().height), hidden: c.hidden,
                   display: getComputedStyle(c).display } : null;
    })(),
    // THE PAGE'S OWN VIEW, so a "stale" reading can be named rather than guessed.
    counts: { winResize: window.__rig.winResize, vvResize: window.__rig.vvResize, vvScroll: window.__rig.vvScroll },
  };
  try {
    out.keysAreUp = P.keysAreUp();
    out.atBottom = P.atBottom();
    out.readerY = Math.round(P.y() * 10) / 10;
    out.readerViewport = P.viewport();
    out.readerHeight = P.height();
  } catch (e) { out.readerErr = String(e); }
  return out;
})()`;

// 40 messages, the same bytes every sequence, so the three readings are one document.
const FILL = `(function (n) {
  var log = document.getElementById("log");
  if (!log) return "no log";
  var made = 0;
  for (var i = 0; i < n; i++) {
    var item = document.createElement("div");
    item.className = "item";
    var inner = document.createElement("div");
    inner.className = "inner";
    inner.textContent = "message " + i + " - a line of transcript long enough to take a row of its own on a phone";
    item.appendChild(inner);
    log.appendChild(item);
    made++;
  }
  return made;
})(${"40"})`;

const SEQUENCES: {
  name: string;
  shape: string;
  width: number;
  height: number;
  mobile: boolean;
  rest: number;
  up: number;
  drop: number;
}[] = [
  {
    name: "V-390",
    shape: "V",
    width: 390,
    height: 844,
    mobile: true,
    rest: 844,
    up: 508,
    drop: 336,
  },
  {
    name: "V-1280",
    shape: "V",
    width: 1280,
    height: 800,
    mobile: false,
    rest: 800,
    up: 500,
    drop: 300,
  },
  {
    name: "L-390",
    shape: "L",
    width: 390,
    height: 844,
    mobile: true,
    rest: 844,
    up: 508,
    drop: 336,
  },
  {
    name: "L-1280",
    shape: "L",
    width: 1280,
    height: 800,
    mobile: false,
    rest: 800,
    up: 500,
    drop: 300,
  },
];

const report: { tree: string; rig: string; sequences: Sequence[] } = {
  tree: wt,
  rig: "keyboard_close_rig",
  sequences: [],
};
const shotDir = outPath.replace(/\/[^/]*$/, "") + "/moments";
await Deno.mkdir(shotDir, { recursive: true });
async function shot(name: string): Promise<string> {
  const r = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
  const bin = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
  await Deno.writeFile(shotDir + "/" + name + ".png", bin);
  return name + ".png";
}

for (const S of SEQUENCES) {
  const seqReport: Sequence & { shot3?: string } = {
    name: S.name,
    shape: S.shape,
    viewport: S.width + "x" + S.height,
    emulatedInnerWidth: 0,
    emulatedInnerHeight: 0,
    filled: 0,
    moments: {},
  };
  await send("Emulation.setDeviceMetricsOverride", {
    width: S.width,
    height: S.height,
    deviceScaleFactor: 1,
    mobile: S.mobile,
  });
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/session/s1` });
  await waitLoad(15000);
  await sleep(700);
  const realInner = await evalIn<number>("window.__rig.realInner()");
  seqReport.emulatedInnerHeight = realInner;
  seqReport.emulatedInnerWidth = await evalIn<number>("innerWidth");
  // THE RESTING HEIGHT IS THE PHONE'S, NOT CHROME'S (a headless window of H reports innerHeight H-87).
  await evalIn<number>(`window.__rig.adopt(${realInner}, ${realInner})`);
  await sleep(120);
  seqReport.filled = await evalIn<number>(FILL);
  await evalIn(`(function(){ var p = window.__page; p.scrollTo(p.height()); })()`);
  await sleep(250);
  await evalIn(`(function(){ var p = window.__page; p.scrollTo(p.height()); })()`);
  await sleep(250);
  seqReport.moments.down = await evalIn<Sample>(SAMPLE);
  await shot(S.name + "-1-down");
  // A TYPED DRAFT: five lines, through the NATIVE value setter and a real input event, so the shipped
  // edited -> autoGrow path runs (a plain value assignment fires nothing).
  await evalIn(`(function () {
    var inp = document.getElementById("in");
    if (!inp) return "no inp";
    var d = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    d.set.call(inp, "line one of a longer draft\\nline two\\nline three\\nline four\\nline five");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.focus();
    return inp.style.height;
  })()`);
  await sleep(300);
  seqReport.moments.typed = await evalIn<Sample>(SAMPLE);

  // ---- THE KEYBOARD OPENS ----
  if (S.shape === "V") {
    // resizes-visual: the layout viewport does NOT move; innerHeight and the visual viewport shrink together
    // and there is NO window resize event. iOS then pans the visual viewport to keep the caret visible.
    await evalIn(`window.__rig.set(${S.up}, ${S.up}, 0, { windowResize: false })`);
    await sleep(250);
    await evalIn(`window.__rig.set(${S.up}, ${S.up}, ${S.drop}, { windowResize: false })`);
  } else {
    await send("Emulation.setDeviceMetricsOverride", {
      width: S.width,
      height: S.up,
      deviceScaleFactor: 1,
      mobile: S.mobile,
    });
    await sleep(200);
    await evalIn(`window.__rig.set(${S.up}, ${S.up}, 0, { windowResize: true })`);
  }
  await sleep(450);
  seqReport.moments.up = await evalIn<Sample>(SAMPLE);
  await shot(S.name + "-2-up");

  // ---- THE KEYBOARD CLOSES: the geometry goes back exactly, and so does the pan ----
  if (S.shape === "V") {
    await evalIn(`window.__rig.set(${S.rest}, ${S.rest}, 0, { windowResize: false })`);
    await sleep(150);
    // iOS delivers a second resize as it settles; a fix that only survives one event is not a fix.
    await evalIn(
      `window.__rig.set(${S.rest}, ${S.rest}, 0, { windowResize: false, scroll: false })`,
    );
  } else {
    await send("Emulation.setDeviceMetricsOverride", {
      width: S.width,
      height: S.rest,
      deviceScaleFactor: 1,
      mobile: S.mobile,
    });
    await sleep(200);
    await evalIn(`window.__rig.set(${S.rest}, ${S.rest}, 0, { windowResize: true })`);
  }
  await sleep(600);
  seqReport.moments.closed = await evalIn<Sample>(SAMPLE);
  seqReport.moments.closedAgain = await evalIn<Sample>(SAMPLE);
  seqReport.shot3 = await shot(S.name + "-3-closed");

  // ---- THE CONTROL: THE SAME PAGE AFTER A RELOAD, same content, nothing stale ----
  await send("Page.reload", { ignoreCache: false });
  await waitLoad(15000);
  await sleep(700);
  const realInner2 = await evalIn<number>("window.__rig.realInner()");
  await evalIn(`window.__rig.adopt(${realInner2}, ${realInner2})`);
  await sleep(120);
  await evalIn(FILL);
  await evalIn(`(function(){ var p = window.__page; p.scrollTo(p.height()); })()`);
  await sleep(250);
  await evalIn(`(function(){ var p = window.__page; p.scrollTo(p.height()); })()`);
  await sleep(250);
  await evalIn(`(function () {
    var inp = document.getElementById("in");
    if (!inp) return "no inp";
    var d = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
    d.set.call(inp, "line one of a longer draft\\nline two\\nline three\\nline four\\nline five");
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    return inp.style.height;
  })()`);
  await sleep(300);
  seqReport.moments.reload = await evalIn<Sample>(SAMPLE);

  report.sequences.push(seqReport);
  await send("Emulation.setDeviceMetricsOverride", {
    width: S.width,
    height: S.rest,
    deviceScaleFactor: 1,
    mobile: S.mobile,
  });
}

await Deno.writeTextFile(outPath, JSON.stringify(report, null, 2));

// ---- the delta that names the culprit ----
const lines: string[] = [];
for (const s of report.sequences) {
  const c = s.moments.closed, r = s.moments.reload, u = s.moments.up, d = s.moments.down;
  const diff = (a: unknown, b: unknown) => (a === b ? "" : "  <-- DIFFERS");
  lines.push(
    `== ${s.name} (${s.shape}) ${s.viewport}  innerWidth ${s.emulatedInnerWidth} innerHeight ${s.emulatedInnerHeight}`,
  );
  lines.push(
    "  moment        bar.top bar.bot | emptyBelow | scrollY | vvH vvTop | innerH | html.cssH | barInline              keys atBottom",
  );
  const rows: [string, Sample][] = [
    ["down", d],
    ["typed", s.moments.typed],
    ["up", u],
    ["closed", c],
    ["reload", r],
  ];
  for (const [k, m] of rows) {
    lines.push(
      "  " + k.padEnd(12) +
        String(m.bar ? m.bar.top : "-").padStart(7) +
        String(m.bar ? m.bar.bottom : "-").padStart(8) +
        " | " + String(m.emptyBelowInput).padStart(10) +
        " | " + String(m.scrollY).padStart(7) +
        " | " + String(m.vvH).padStart(4) + String(m.vvTop).padStart(6) +
        " | " + String(m.innerH).padStart(6) +
        " | " + String(m.htmlHcss).padStart(9) +
        " | " + String(m.inline.bar ?? "null").padEnd(10) +
        " in:" + String(m.inBox ? m.inBox.h : "-").padStart(4) + "px/" +
        String(m.inBox ? m.inBox.inlineH : "-").padEnd(6) +
        " row:" + String(m.statusRow ? Math.round(m.statusRow.h) : "-").padStart(3) +
        " keys:" + String(m.keysAreUp) + " atB:" + String(m.atBottom),
    );
  }
  lines.push(
    "  CLOSED vs RELOAD: bar.bottom " + (c.bar ? c.bar.bottom : "-") + " vs " +
      (r.bar ? r.bar.bottom : "-") +
      diff(c.bar && r.bar ? c.bar.bottom : null, r.bar ? r.bar.bottom : null) +
      " | emptyBelowInput " + c.emptyBelowInput + " vs " + r.emptyBelowInput +
      diff(c.emptyBelowInput, r.emptyBelowInput) +
      " | barInline " + JSON.stringify(c.inline.bar) + " vs " + JSON.stringify(r.inline.bar) +
      diff(JSON.stringify(c.inline.bar), JSON.stringify(r.inline.bar)) +
      " | inH " + c.inBox?.h + "/" + JSON.stringify(c.inBox?.inlineH) + " vs " + r.inBox?.h + "/" +
      JSON.stringify(r.inBox?.inlineH) +
      diff(String(c.inBox?.h) + c.inBox?.inlineH, String(r.inBox?.h) + r.inBox?.inlineH),
  );
  lines.push("");
}
lines.push(
  "winResize events per sequence (0 during the keyboard in shape V = no listener sees it): " +
    report.sequences.map((s) => s.name + "=" + (s.moments.closed.counts.winResize - 0)).join(
      " ",
    ),
);

console.log(lines.join("\n"));
server.shutdown();
child.kill();
