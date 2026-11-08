// deno-lint-ignore-file no-explicit-any
// A REAL-CHROME PROBE for "I cannot select text in the rename field" (2026-10-23).
//
// It serves the TREE'S OWN document (shared/web_page_html.ts PAGE, which is the picker/session document) at
// "/", with the tree's OWN client modules loaded as native ES modules from /client/pages/session.js, so the
// bytes measured are the bytes the product ships. Nothing about the panel is hand-written.
//
// It then presses with REAL mouse input (Input.dispatchMouseEvent), because only real input asks the browser
// who is on top. It reports elementFromPoint at named points, the computed style of the field and EVERY
// ancestor, whether a real press focuses the field, and whether a real DRAG selects text.
//
// FRESH PROCESS ONLY (a module imported by URL is cached for the life of the process).
//   deno run -A --config <tree>/deno.json probe.ts tree=<tree> out=<dir> tag=<tag> [w=1400 h=900]
const args = new Map<string, string>();
for (const a of Deno.args) {
  const i = a.indexOf("=");
  if (i > 0) args.set(a.slice(0, i), a.slice(i + 1));
}
const TREE = args.get("tree") as string;
const OUT = args.get("out") as string;
const TAG = args.get("tag") ?? "now";
const WIDTH = Number(args.get("w") ?? "1400");
const HEIGHT = Number(args.get("h") ?? "900");
if (!TREE || !OUT) throw new Error("need tree= and out=");

import * as esbuild from "esbuild";

const mod = await import("file://" + TREE + "/shared/web_page_html.ts");
const PAGE: string = mod.PAGE;

const LONG = "open the readme.md of the loom project";
const ROWS = [
  {
    id: "api",
    where: "loom",
    path: "/Users/x/loom",
    title: LONG,
    last: "and the panel",
    turns: 12,
    open: true,
    status: "parked",
    at: Date.now() - 60000,
    created: Date.now() - 7200000,
  },
  {
    id: "notes",
    where: "loom",
    path: "/Users/x/loom",
    title: "notes on the parser",
    last: "",
    turns: 3,
    open: false,
    status: "closed",
    at: Date.now() - 300000,
    created: Date.now() - 3600000,
  },
];

// THE STUB, AHEAD OF THE MODULE (a classic inline script runs before a deferred module).
const stub = [
  "<scr" + "ipt>",
  "window.PANEL_BOOT = null; window.PROVIDER_BOOT = null;",
  // THE BUILD'S DEFINES (tools/page_build.ts `defines`), which esbuild substitutes as constants. Declared as
  // globals here because native ESM has no define -- the same values the dev build passes.
  // ONE CAPABILITY FLAG AND NOT FOUR: `LOOM_CAPS_ACCOUNT` and `LOOM_CAPS_PAIRING` were deleted on 2026-10-29
  // (neither had a reader) and `LOOM_SETTINGS_VIEW` before them, so `LOOM_CAPS_DEVICES` is the only one left
  // and the only one a page gates code on (`client/panel.js`, the device list).
  'var LOOM_DEV_ONLY = true, LOOM_DEVICE_PREFIX = "loombot-device-v1", LOOM_DOOR = "/pairing";',
  "var LOOM_CAPS_DEVICES = true;",
  "window.__errors = []; window.__fetch = [];",
  'window.addEventListener("error", function (e) { window.__errors.push("error: " + (e.message || e.type)); });',
  'window.addEventListener("unhandledrejection", function (e) {',
  '  window.__errors.push("rejection: " + String((e.reason && e.reason.message) || e.reason));',
  "});",
  "var ROWS = " + JSON.stringify(ROWS) + ";",
  "window.ROWS = ROWS;",
  "window.fetch = function (u, i) {",
  '  var url = String(u); var method = (i && i.method) || "GET";',
  '  window.__fetch.push(method + " " + url);',
  "  var body = {}; try { body = JSON.parse((i && i.body) || '{}'); } catch (e) {}",
  '  if (method === "GET" && url.indexOf("/apis/sessions") === 0) {',
  "    return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve(ROWS); } });",
  "  }",
  "  return Promise.resolve({ ok: true, status: 200, json: function () { return Promise.resolve({ ok: true, name: body && body.name }); } });",
  "};",
  "</scr" + "ipt>",
].join("\n");

const seam = '<script type="module"></script>';
if (PAGE.indexOf(seam) < 0) throw new Error("the script seam is not in PAGE any more");
const html = PAGE.replace(
  seam,
  stub + '\n<script type="module" src="/client/pages/session.js"></script>',
);

const TYPES: Record<string, string> = {
  js: "text/javascript",
  ts: "text/javascript",
  css: "text/css",
  json: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  woff2: "font/woff2",
  html: "text/html",
};
const srv = Deno.serve({ hostname: "127.0.0.1", port: 0 }, async (req) => {
  const u = new URL(req.url);
  if (u.pathname === "/") {
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  const p = TREE + decodeURIComponent(u.pathname);
  try {
    const ext = (p.split(".").pop() ?? "").toLowerCase();
    // A BROWSER CANNOT PARSE THE TREE'S ONE `.ts` MODULE (2026-10-30): `client/panel.js` imports
    // `shared/account_line.ts` as of 2026-10-28 (4f12aff), and native ESM has no types -- served raw it is a SyntaxError and
    // the whole graph never runs. Types are stripped with the same esbuild the build uses, which is the only edit
    // made to a file the tree serves.
    if (ext === "ts") {
      const stripped = await esbuild.transform(await Deno.readTextFile(p), { loader: "ts" });
      return new Response(stripped.code, { headers: { "content-type": "text/javascript" } });
    }
    const b = await Deno.readFile(p);
    return new Response(b, {
      headers: { "content-type": TYPES[ext] ?? "application/octet-stream" },
    });
  } catch {
    return new Response("not found " + u.pathname, { status: 404 });
  }
});
const base = "http://127.0.0.1:" + (srv.addr as Deno.NetAddr).port;

await Deno.mkdir(OUT, { recursive: true });
const profile = (Deno.env.get("TMPDIR") as string) + "/chrome-rename-" + TAG + "-" + Date.now();
const child = new Deno.Command("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", {
  args: [
    "--headless=new",
    "--remote-debugging-port=0",
    "--user-data-dir=" + profile,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-extensions",
    "--hide-scrollbars",
    "--window-size=" + WIDTH + "," + HEIGHT,
  ],
  stdout: "null",
  stderr: "null",
}).spawn();
let cdpPort = "";
for (let i = 0; i < 160 && !cdpPort; i++) {
  try {
    cdpPort = (await Deno.readTextFile(profile + "/DevToolsActivePort")).split("\n")[0].trim();
  } catch {
    await new Promise((r) => setTimeout(r, 250));
  }
}
const targets = (await (await fetch("http://127.0.0.1:" + cdpPort + "/json/list")).json()) as {
  type: string;
  webSocketDebuggerUrl: string;
}[];
const ws = new WebSocket(targets.filter((t) => t.type === "page")[0].webSocketDebuggerUrl);
const pending = new Map<number, (v: unknown) => void>();
let nextId = 1;
const loaded: (() => void)[] = [];
await new Promise<void>((res) => {
  ws.onopen = () => res();
});
ws.onmessage = (ev) => {
  const m = JSON.parse(String(ev.data));
  const waiter = m.id ? pending.get(m.id) : undefined;
  if (m.id && waiter) {
    waiter(m);
    pending.delete(m.id);
  }
  if (m.method === "Page.loadEventFired") { for (const f of loaded.splice(0)) f(); }
};
const call = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((res) => {
    const id = nextId++;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression: string) => {
  const r: any = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.result && r.result.exceptionDetails) {
    const d = r.result.exceptionDetails;
    return {
      __throw: d.text + " :: " +
        ((d.exception && (d.exception.description || d.exception.value)) ?? ""),
    };
  }
  const res = r.result && r.result.result;
  if (!res) return null;
  if (res.subtype === "error") return { __throw: String(res.description) };
  return res.value;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const evaluateCLI = async (expression: string) => {
  const r: any = await call("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    includeCommandLineAPI: true,
  });
  if (r.result && r.result.exceptionDetails) {
    const d = r.result.exceptionDetails;
    return {
      __throw: d.text + " :: " +
        ((d.exception && (d.exception.description || d.exception.value)) ?? ""),
    };
  }
  const res = r.result && r.result.result;
  return res ? (res.subtype === "error" ? { __throw: String(res.description) } : res.value) : null;
};

await call("Page.enable");
await call("Runtime.enable");
if (WIDTH !== 1400) {
  await call("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: WIDTH,
    screenHeight: HEIGHT,
  });
}
const p = new Promise<void>((res) => loaded.push(res));
await call("Page.navigate", { url: base + "/" });
await p;
await sleep(700);

const report: Record<string, any> = { tag: TAG, tree: TREE, servedFrom: base };
report.viewport = await evaluate(
  "({innerWidth: innerWidth, innerHeight: innerHeight, dpr: devicePixelRatio})",
);

let rowCount = 0;
for (let i = 0; i < 80; i++) {
  rowCount = Number(await evaluate('document.querySelectorAll("#wslist .dots").length')) || 0;
  if (rowCount > 0) break;
  await sleep(150);
}
report.rowsDrawn = rowCount;
report.pageState = await evaluate(
  `(function () {
      var w = document.getElementById("welcome");
      return {
        pathname: location.pathname,
        welcomePresent: !!w,
        welcomeHiddenAttr: w ? w.hasAttribute("hidden") : null,
        welcomeDisplay: w ? getComputedStyle(w).display : null,
        welcomeRect: w ? (function (r) { return {l:+r.left.toFixed(1), t:+r.top.toFixed(1), w:+r.width.toFixed(1), h:+r.height.toFixed(1)}; })(w.getBoundingClientRect()) : null,
        errors: window.__errors.slice(0, 8),
        fetched: window.__fetch.slice(0, 8)
      };
    })()`,
);

if (!rowCount) {
  await Deno.writeTextFile(OUT + "/" + TAG + "-bail.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  child.kill("SIGKILL");
  await srv.shutdown();
  Deno.exit(3);
}

const DESC = `function __d(e) {
  if (!e) return null;
  var c = getComputedStyle(e);
  var r = e.getBoundingClientRect();
  return {
    tag: e.tagName,
    id: e.id || null,
    cls: (typeof e.className === "string" ? e.className : (e.className && e.className.baseVal) || null),
    position: c.position,
    zIndex: c.zIndex,
    pointerEvents: c.pointerEvents,
    display: c.display,
    userSelect: c.getPropertyValue("user-select"),
    webkitUserSelect: c.getPropertyValue("-webkit-user-select"),
    rect: { l: +r.left.toFixed(1), t: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }
  };
}`;

const rectOf = (sel: string, idx = 0) =>
  evaluate(
    `(function () {
       var e = document.querySelectorAll(${JSON.stringify(sel)})[${idx}];
       if (!e) return null;
       var r = e.getBoundingClientRect();
       return { left: r.left, top: r.top, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 };
     })()`,
  );
const mouse = (type: string, x: number, y: number, buttons: number) =>
  call("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: "left",
    buttons,
    clickCount: type === "mouseMoved" ? 0 : 1,
  });
const pressAt = async (x: number, y: number) => {
  await mouse("mouseMoved", x, y, 0);
  await mouse("mousePressed", x, y, 1);
  await mouse("mouseReleased", x, y, 0);
  await sleep(180);
};
const dragAcross = async (x1: number, x2: number, y: number) => {
  await mouse("mouseMoved", x1, y, 0);
  await mouse("mousePressed", x1, y, 1);
  for (let i = 1; i <= 8; i++) {
    await mouse("mouseMoved", x1 + ((x2 - x1) * i) / 8, y, 1);
    await sleep(20);
  }
  await mouse("mouseReleased", x2, y, 0);
  await sleep(120);
};

const dragField = async () => {
  await evaluate(
    `(function () {
       var b = document.getElementById("renamebox");
       b.focus();
       b.value = "select this text please";
       b.setSelectionRange(0, 0);
       window.getSelection().removeAllRanges();
       return true;
     })()`,
  );
  const r2 = await rectOf("#renamebox", 0);
  await dragAcross(r2.left + 12, r2.left + r2.width - 12, r2.y);
  return await evaluate(
    `(function () {
       var b = document.getElementById("renamebox");
       return {
         selectionStart: b.selectionStart,
         selectionEnd: b.selectionEnd,
         selectedInsideField: b.selectionEnd - b.selectionStart,
         docSelection: String(window.getSelection().toString())
       };
     })()`,
  );
};

// ── 0. THE CONTROL: can the page select text at all, outside the dialog? ───────────────────────────────
const welcomeHeading = await rectOf("#welcome h1", 0);
if (welcomeHeading && welcomeHeading.width > 40) {
  const cy = welcomeHeading.top + welcomeHeading.height / 2;
  const before = await evaluate("String(window.getSelection().toString())");
  await dragAcross(welcomeHeading.left + 4, welcomeHeading.left + welcomeHeading.width - 4, cy);
  report.controlDragWelcomeHeading = {
    before,
    after: await evaluate("String(window.getSelection().toString())"),
  };
  await evaluate("window.getSelection().removeAllRanges()");
} else {
  report.controlDragWelcomeHeading = {
    skipped: "no #welcome h1 (not this page)",
    rect: welcomeHeading,
  };
}

// ── 1. THE DOTS: does a REAL press open the sheet, and what is under that point? ───────────────────────
const dots = await rectOf("#wslist .dots", 0);
if (!dots) {
  report.dotsRect = null;
  report.listeners = await evaluateCLI(`(function () {
  function pick(o) {
    var out = {};
    var all = getEventListeners(o);
    Object.keys(all).forEach(function (k) {
      if (/mouse|pointer|select|drag|click/i.test(k)) {
        out[k] = all[k].map(function (l) { return { capture: l.useCapture, passive: l.passive, src: String(l.listener).slice(0, 200) }; });
      }
    });
    return out;
  }
  return { document: pick(document), window: pick(window), body: pick(document.body) };
})()`);

  await evaluate(`(function () {
  window.__ev = [];
  function rec(phase) {
    return function (e) {
      var t = e.target;
      window.__ev.push({
        phase: phase,
        type: e.type,
        target: t ? (t.tagName + (t.id ? "#" + t.id : "")) : null,
        def: e.defaultPrevented,
        trusted: e.isTrusted
      });
    };
  }
  ["pointerdown", "mousedown", "selectstart", "mouseup", "pointerup", "click"].forEach(function (ty) {
    window.addEventListener(ty, rec("win-cap"), true);
    window.addEventListener(ty, rec("win-bub"), false);
    document.addEventListener(ty, rec("doc-bub"), false);
  });
  return true;
})()`);

  report.bodyOrder = await evaluate(
    DESC + ";Array.prototype.map.call(document.body.children, function (e) { return __d(e); })",
  );
  await Deno.writeTextFile(OUT + "/" + TAG + "-nodots.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  child.kill("SIGKILL");
  await srv.shutdown();
  Deno.exit(4);
}
report.dotsRect = dots;
report.dotsPointBeforeAnyPress = await evaluate(
  DESC + `;__d(document.elementFromPoint(${dots.x}, ${dots.y}))`,
);
await pressAt(dots.x, dots.y);
const sheetItems = await evaluate(
  `(function () {
     var out = [];
     var all = document.querySelectorAll(".act");
     for (var i = 0; i < all.length; i++) {
       var r = all[i].getBoundingClientRect();
       if (r.width > 0) out.push({ text: all[i].textContent, x: r.left + r.width / 2, y: r.top + r.height / 2, rect: {l:+r.left.toFixed(1),t:+r.top.toFixed(1),w:+r.width.toFixed(1),h:+r.height.toFixed(1)} });
     }
     return out;
   })()`,
);
report.sheetAfterDotsPress = sheetItems;

// ── 2. THE RENAME ITEM: open the dialog with a real press ──────────────────────────────────────────────
const renameItem = Array.isArray(sheetItems)
  ? (sheetItems as { text: string; x: number; y: number }[]).find((s) => s.text === "rename")
  : null;
if (!renameItem) {
  report.dialog = { opened: false, why: "no rename item in the sheet" };
} else {
  await pressAt(renameItem.x, renameItem.y);
}

const dialogOpen = await evaluate(
  `(function () {
     var s = document.querySelector(".renamescrim");
     return s ? { present: true, display: getComputedStyle(s).display, cls: s.className } : { present: false };
   })()`,
);
report.dialog = {
  opened: !!(dialogOpen && dialogOpen.present && dialogOpen.display !== "none"),
  raw: dialogOpen,
};

// ── 3. THE MEASUREMENTS ────────────────────────────────────────────────────────────────────────────────
const field = await rectOf("#renamebox", 0);
const card = await rectOf(".renamecard", 0);
report.fieldRect = field;
report.cardRect = card;

const points: Record<string, { x: number; y: number }> = {};
if (field) points.fieldCentre = { x: field.x, y: field.y };
if (dots) points.rowDotsCentre = { x: dots.x, y: dots.y };
if (card) points.cardTopLeftInside = { x: card.left + 4, y: card.top + 4 };
const saveBtn = await evaluate(
  `(function () {
     var all = document.querySelectorAll(".renameacts .act");
     var e = null;
     for (var i = 0; i < all.length; i++) if (all[i].textContent === "save name") e = all[i];
     if (!e) return null;
     var r = e.getBoundingClientRect();
     return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
   })()`,
);
if (saveBtn) points.saveButtonCentre = saveBtn;

report.elementFromPoint = {};
for (const [name, pt] of Object.entries(points)) {
  (report.elementFromPoint as Record<string, unknown>)[name] = await evaluate(
    DESC +
      `;({ point: {x:${pt.x.toFixed(1)}, y:${
        pt.y.toFixed(1)
      }}, el: __d(document.elementFromPoint(${pt.x}, ${pt.y})) })`,
  );
}

// A grid over the whole card, so a PARTIAL overlay cannot hide between the named points.
report.elementFromPoint.gridOverCard = await evaluate(
  DESC + `;(function () {
  var c = document.querySelector(".renamecard");
  if (!c) return null;
  var r = c.getBoundingClientRect();
  var out = [];
  for (var i = 1; i <= 5; i++) {
    for (var j = 1; j <= 4; j++) {
      var x = r.left + r.width * i / 6, y = r.top + r.height * j / 5;
      var e = document.elementFromPoint(x, y);
      var d = __d(e);
      out.push({ x: +x.toFixed(0), y: +y.toFixed(0), tag: d.tag, id: d.id, cls: d.cls, pe: d.pointerEvents, us: d.userSelect });
    }
  }
  return out;
})()`,
);

// THE FIELD AND EVERY ANCESTOR.
report.chain = await evaluate(
  DESC + `;(function () {
  var a = [], e = document.getElementById("renamebox");
  while (e) {
    var d = __d(e);
    d.us = getComputedStyle(e).getPropertyValue("user-select");
    d.wus = getComputedStyle(e).getPropertyValue("-webkit-user-select");
    d.pe = getComputedStyle(e).getPropertyValue("pointer-events");
    a.push(d);
    e = e.parentElement;
  }
  return a;
})()`,
);

report.bodyOrder = await evaluate(
  DESC + `;Array.prototype.map.call(document.body.children, function (e) { return __d(e); })`,
);

// ── 3b. WHO HANDLES THE PRESS? The listener inventory, and a tracer that records defaultPrevented at
// window capture and at window bubble, so "the default was cancelled" is measured rather than inferred.
report.listeners = JSON.stringify(
  await evaluateCLI(`(function () {
  function pick(o) {
    var out = {};
    var all = getEventListeners(o);
    Object.keys(all).forEach(function (k) {
      if (/mouse|pointer|select|drag|click/i.test(k)) {
        out[k] = all[k].map(function (l) { return { capture: l.useCapture, passive: l.passive, src: String(l.listener).slice(0, 240) }; });
      }
    });
    return out;
  }
  return { api: typeof getEventListeners, document: pick(document), window: pick(window), body: pick(document.body) };
})()`),
);

report.tracerInstalled = String(
  await evaluate(`(function () {
  window.__ev = [];
  function rec(phase) {
    return function (e) {
      var t = e.target;
      window.__ev.push({
        phase: phase, type: e.type,
        target: t ? (t.tagName + (t.id ? "#" + t.id : "")) : null,
        def: e.defaultPrevented, trusted: e.isTrusted
      });
    };
  }
  ["pointerdown", "mousedown", "selectstart", "mouseup", "pointerup", "click"].forEach(function (ty) {
    window.addEventListener(ty, rec("win-cap"), true);
    window.addEventListener(ty, rec("win-bub"), false);
    document.addEventListener(ty, rec("doc-bub"), false);
  });
  return "ok";
})()`),
);

// ── 4. A REAL PRESS AT THE FIELD'S CENTRE: does focus land in it? ──────────────────────────────────────
if (field) {
  await evaluate(
    '(function () { var b = document.getElementById("renamebox"); b.blur(); return true; })()',
  );
  await pressAt(field.x, field.y);
  report.pressOnField = await evaluate(
    `(function () {
       var a = document.activeElement;
       return { activeId: a ? a.id : null, activeTag: a ? a.tagName : null, isTheField: a === document.getElementById("renamebox") };
     })()`,
  );

  report.eventsFromThatPress = JSON.stringify(await evaluate("window.__ev"));
  report.dialogState = await evaluate(`(function () {
    var s = document.querySelector(".renamescrim");
    return { display: s ? getComputedStyle(s).display : null, active: document.activeElement ? (document.activeElement.tagName + "#" + document.activeElement.id) : null };
  })()`);

  // ── 5. A REAL DRAG ACROSS THE FIELD: does it select? ─────────────────────────────────────────────────
  const b = await evaluate(
    `(function () {
       var b = document.getElementById("renamebox");
       b.focus();
       b.value = "select this text please";
       b.setSelectionRange(0, 0);
       window.getSelection().removeAllRanges();
       return { value: b.value, start: b.selectionStart, end: b.selectionEnd };
     })()`,
  );
  report.beforeDrag = b;
  await dragAcross(field.left + 12, field.left + field.width - 12, field.y);
  report.afterDrag = await evaluate(
    `(function () {
       var b = document.getElementById("renamebox");
       return {
         selectionStart: b.selectionStart,
         selectionEnd: b.selectionEnd,
         selectedInsideField: b.selectionEnd - b.selectionStart,
         valueLength: b.value.length,
         docSelection: String(window.getSelection().toString()),
         docSelectionLength: String(window.getSelection().toString()).length
       };
     })()`,
  );

  // and the same drag once more with the field NOT focused first, to see whether the press is what lands
  await evaluate(
    `(function () {
       var b = document.getElementById("renamebox");
       b.value = "select this text please";
       b.setSelectionRange(0, 0);
       window.getSelection().removeAllRanges();
       return true;
     })()`,
  );
  const again = await (async () => {
    const r2 = await rectOf("#renamebox", 0);
    await dragAcross(r2.left + 12, r2.left + r2.width - 12, r2.y);
    return await evaluate(
      `(function () {
         var b = document.getElementById("renamebox");
         return { selectionStart: b.selectionStart, selectionEnd: b.selectionEnd, docSelection: String(window.getSelection().toString()) };
       })()`,
    );
  })();
  report.secondDrag = again;
}

const pressAndReadFocus = async (f: { x: number; y: number }) => {
  await evaluate(`(function () { document.getElementById("renamebox").blur(); return true; })()`);
  await pressAt(f.x, f.y);
  return await evaluate(
    `(function () { var a = document.activeElement; return a ? (a.tagName + "#" + a.id) : null; })()`,
  );
};
// ── 6. THE A/B: the same drag with the scrim's own handler in place, REMOVED, then restored. ──────────
report.ab = {
  handlersOnTheScrimCardAndField: await evaluate(
    `(function () {
     var s = document.querySelector(".renamescrim");
     var c = document.querySelector(".renamecard");
     var b = document.getElementById("renamebox");
     window.__kf = s.onmousedown;
     return { scrim: typeof s.onmousedown, card: typeof c.onmousedown, box: typeof b.onmousedown, sameFnOnCard: c.onmousedown === s.onmousedown };
   })()`,
  ),
};
report.ab.pressWithHandler = await pressAndReadFocus(field);
report.ab.withHandler = await dragField();
await evaluate('document.querySelector(".renamescrim").onmousedown = null;');
report.ab.pressWithHandlerRemoved = await pressAndReadFocus(field);
report.ab.handlerRemoved = await dragField();
await evaluate('document.querySelector(".renamescrim").onmousedown = window.__kf;');
report.ab.handlerRestored = await dragField();

const shot = await call("Page.captureScreenshot", { format: "png" });
await Deno.writeFile(
  OUT + "/" + TAG + "-rename-field.png",
  Uint8Array.from(atob(shot.result.data), (c) => c.charCodeAt(0)),
);

// ── 7. THE OTHER HALF, IN THE BROWSER: a press on the BACKDROP is still swallowed, so the field keeps the
// caret. Then a press on the CARD's own blank area, which the guard (target === scrim) does NOT cover.
const pressAndReport = async (x: number, y: number) => {
  await evaluate("window.__ev = []");
  await pressAt(x, y);
  return await evaluate(
    DESC + "; (function () {" +
      ' var s = document.querySelector(".renamescrim");' +
      " var a = document.activeElement;" +
      " return {" +
      "  hit: __d(document.elementFromPoint(" + x + ", " + y + "))," +
      "  dialogDisplay: s ? getComputedStyle(s).display : null," +
      '  active: a ? a.tagName + "#" + a.id : null,' +
      "  mousedownDefaultPrevented: window.__ev" +
      '    .filter(function (e) { return e.type === "mousedown" && e.phase === "win-bub"; })' +
      "    .map(function (e) { return e.def; })" +
      " };" +
      "})()",
  );
};
report.fixedRun = {
  backdropPress: await pressAndReport(10, 10),
  cardBlankPress: await pressAndReport(604, 419),
};

await Deno.writeTextFile(OUT + "/" + TAG + ".json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
child.kill("SIGKILL");
await srv.shutdown();
Deno.exit(0);
