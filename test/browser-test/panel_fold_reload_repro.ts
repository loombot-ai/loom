#!/usr/bin/env -S deno run -A
/**
 * **THE FOLD A RELOAD PUTS BACK** — card t20261028-033140-b374. Xiaohu: he presses Hide on the app panel,
 * refreshes the page, and the app is on screen again ("it comes back every time on the relay client and
 * never on the local one"). THIS RIG IS THE REPRODUCTION AND NOTHING ELSE.
 *
 * THE SEQUENCE, on the REAL panel page (`loombot/page_assets.ts` `servedPage`) in a real Chrome, with the
 * REAL viewer page as the app:
 *   1. an app is registered, and a real `show(file)` puts it on screen and drawing that file;
 *   2. a person presses the row's Apps button, then Hide (`#appclose` -> `foldApp`) — two REAL presses with
 *      the mouse, because the menu shuts on pointerdown and `element.click()` never dispatches one;
 *   3. the page is RELOADED — one `Page.navigate` to the same address in the same tab, which is what a
 *      refresh is and the only navigation that keeps sessionStorage;
 *   4. assert the app is NOT on screen: `document.body.dataset.app !== "on"`.
 *
 * INSTRUMENTED, NOT FIXED. At each step the rig prints the panel's own sessionStorage record
 * (`"loom.apps." + HERE`), `body.dataset.app`, the frames it is holding and what they are drawing, and the
 * app's own `reveal` count from the server. It also records, per document (installed with
 * `Page.addScriptToEvaluateOnNewDocument`, so it survives the reload):
 *
 *   window.__apps   every `/apps` body the page read — i.e. every strip `drawTabs` actually ran on, with
 *                   each app's `reveal` in it;
 *   window.__frames every announcement the socket delivered, in order;
 *   window.__ons    every transition of `body.dataset.app`, stamped with how many strips had been read.
 *
 * WHICH IS WHAT NAMES THE MECHANISM, and it is the whole point of the instrumentation:
 *
 *   on screen at the FIRST strip of the new document  -> restoreOpenApps. A first strip is a BASELINE
 *       (`drewStrip` is false), so drawTabs cannot reveal on it, and no push has arrived yet.
 *   on screen after a strip whose `reveal` had moved -> drawTabs' reveal rule.
 *   the record says `opened:"viewer"` after a fold  -> saveOpenApps was called while the panel showed.
 *
 * `revealSeen` itself is MODULE scope in client/conversation.js (the file is an ES module, so no page can
 * reach it), so the rig prints the same quantity derived the way that loop derives it: per app, the highest
 * `reveal` among the strips this document has read.
 *
 * WHAT IT CAUGHT, both claims, on main and as RED (the numbers are the point — a claim that passes before
 * the fix is not the claim):
 *
 *   1. THE FOLD. With the committed artifact rebuilt (see below) the reload landed with `data-app` "on",
 *      one visible frame drawing CHANGELOG.md, the record rewritten to `opened:"viewer"`, and the app's own
 *      `reveal` unchanged at 1 — and the instrument's `ons` log put it on screen at the FIRST `/apps` read
 *      of the new document, before a single announcement had arrived. That is `restoreOpenApps` calling
 *      `openApp`, which mounts AND shows; it cannot be the reveal rule, which a first strip cannot fire.
 *      **AND IT WAS INVISIBLE ON THE LOCAL CLIENT**, because `loombot/page_assets.json` had not been rebuilt
 *      since before the open-apps feature landed: the served bundle had no `loom.apps` string in it at all,
 *      so a local refresh could not reproduce what the relay — running a fresh build — did every time.
 *   2. THE DEAD DRAW. A markdown frame whose `code.js` is refused read: title "CHANGELOG.md", crumb "loom",
 *      `#view` still index.html's "Nothing shown yet — ask loom to show you a file or a folder", and the
 *      browser's own "Failed to fetch dynamically imported module: …/code.js" only in `#status`.
 *
 *     deno run -A test/browser-test/panel_fold_reload_repro.ts [--evidence <dir>]
 *
 * Exits non-zero when a claim is false. Chrome, like the rest of this directory, so it is NOT `deno test`.
 */
import { evaluate, launchChrome, navigate, pressSelector, screenshot, until } from "./cdp.ts";
import { assetResponse, servedPage } from "../../loombot/page_assets.ts";
import { appPageSnippet } from "../../loombot/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";
// THE MOUNT AND THE PREFIX COME FROM THE SEAM AND FROM THE CODE THAT READS THEM (`pathBelowDevice`): this rig
// serves one panel at the machine's address and under whatever mount the seam spells today.
import { pathBelowDevice } from "../../relay/device_url.ts";
import { SEAM } from "../../relay/seam.generated.ts";

const args = Deno.args;
const evAt = args.indexOf("--evidence");
const EVIDENCE = evAt >= 0 ? args[evAt + 1] : "test/browser-test/evidence-fold-reload";
const VIEWER = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
const ROOT = "/rig/loom";
await Deno.mkdir(EVIDENCE, { recursive: true });

// ── the frames the app sends (shapes only: the server's own claims are tests/app_viewer_test.ts) ─────────
const entry = (name: string, path: string, dir: boolean, bytes = 0) => ({
  name,
  path,
  dir,
  bytes: dir ? 0 : bytes,
  mtime: 1730000000000,
});
const listing = {
  kind: "listing",
  path: ROOT,
  display: "loom",
  version: 1,
  editable: false,
  noEdit: "a folder is not a file",
  entries: [
    entry("client", ROOT + "/client", true),
    entry("loombot", ROOT + "/loombot", true),
    entry("CHANGELOG.md", ROOT + "/CHANGELOG.md", false, 8700),
  ],
  note: "",
};
const fileFrame = {
  kind: "markdown",
  path: ROOT + "/CHANGELOG.md",
  display: "CHANGELOG.md",
  version: 1,
  text: "# Changelog\n\n" + "<p>Long enough to scroll.</p>\n".repeat(20),
  html: "<h1>Changelog</h1>" + "<p>Long enough to scroll.</p>\n".repeat(20),
  hash: "h-md",
  bytes: 8700,
  lines: 46,
  editable: false,
  noEdit: "",
  line: null,
  by: "agent",
  crumbs: [{ name: "loom", path: ROOT }],
};
const frameFor = (path: string) => (path.endsWith("CHANGELOG.md") ? fileFrame : listing);

// ── the app's own bookkeeping, the way viewer_mcp.ts keeps it ───────────────────────────────────────────
/** ONE LIFE: its `rev` moves on every change, its `reveal` only when a `show` asks to be seen. */
const app = { rev: 0, reveal: 0, current: listing as unknown };
/** **THE MODULE A MARKDOWN DRAW IMPORTS FIRST** (`app.js` `drawText` -> `ensureCode` -> `import("./code.js")`):
 *  while this is set the rig answers that one file with a 502, which is what a module that could not be
 *  carried looks like to the page's `import()`. */
let codeBroken = false;
/** Every POST the app's page made: the rig's X-ray for "did the frame reload, and did it ask anything?" */
const asks: { event: string; path?: string }[] = [];
const sessionSockets = new Set<WebSocket>();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const ETAG = '"aaaa0001"';
const apps = () => [{
  name: "viewer",
  title: "viewer",
  player: true,
  viewers: 0,
  version: 1,
  etag: ETAG,
  reveal: app.reveal,
}];
const tell = (frame: unknown) => {
  for (const s of sessionSockets) {
    if (s.readyState === WebSocket.OPEN) s.send(JSON.stringify(frame));
  }
};
/** THE STRIP CHANGED (a registration): the panel re-reads `/apps` whole. */
const strip = () => tell({ event: "apps" });
/** A CHANGE IN THE APP'S STATE: the parts it moved and the app's own revision. */
function moved(parts: string[]): void {
  app.rev++;
  tell({ event: "app", app: "viewer", parts, rev: app.rev });
}
/** WHAT `show({path})` DOES, in the order the real app does it: register with reveal, move, push. */
function show(path: string): void {
  app.current = frameFor(path);
  app.reveal++;
  strip();
  moved(["shown", "file", "listing", "cursor"]);
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  // **THE RELAY CLIENT'S DEVICE PREFIX IS TAKEN OFF HERE AND NOT IN THE PAGE**: under the relay this page is
  // served at `/server/<device>/session/<session>` (client/panel.js `pagePath`), and every path it asks for keeps
  // prefix — so the rig strips it once, and the SAME panel document is exercised at both addresses.
  const path = pathBelowDevice(url.pathname);
  // ── the rig's own controls ──────────────────────────────────────────────────────────────────────────
  if (req.method === "POST" && path === "/rig/show") {
    show(url.searchParams.get("path") || ROOT);
    return json(200, { rev: app.rev, reveal: app.reveal });
  }
  if (req.method === "POST" && path === "/rig/breakcode") {
    codeBroken = true;
    return json(200, {});
  }
  if (req.method === "POST" && path === "/rig/healcode") {
    codeBroken = false;
    return json(200, {});
  }
  if (path === "/rig/state") {
    return json(200, { rev: app.rev, reveal: app.reveal, asks });
  }
  // ── the panel's own page ────────────────────────────────────────────────────────────────────────────
  if (path === "/session/demo") {
    return new Response(servedPage({ rows: [], provider: null, closeable: false }), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (path.startsWith("/assets/")) {
    return assetResponse(path, req) ?? new Response("no such asset in this rig", { status: 404 });
  }
  if (path === "/session/demo/apps") return json(200, { ok: true, apps: apps() });
  if (path === "/apis/sessions") return json(200, []);
  if (path === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  if (path === "/session/demo/ws" && req.headers.get("upgrade") === "websocket") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onopen = () => sessionSockets.add(socket);
    socket.onclose = () => sessionSockets.delete(socket);
    socket.onmessage = () => {};
    return response;
  }
  // ── the app itself ──────────────────────────────────────────────────────────────────────────────────
  if (path.startsWith("/session/demo/app/viewer")) {
    if (req.method === "POST" && path.endsWith("__event")) {
      const body = JSON.parse(await req.text()) as { event?: string; data?: { path?: string } };
      const event = String(body.event ?? "");
      asks.push({ event, path: body.data && body.data.path });
      if (event === "open_path") {
        show(body.data && body.data.path ? body.data.path : ROOT);
        return json(200, { action: "show", data: app.current, rev: app.rev });
      }
      if (event === "ready" || event === "reload") {
        return json(200, { action: "show", data: app.current ?? { kind: "empty" }, rev: app.rev });
      }
      return json(200, { action: "ack", data: {}, rev: app.rev });
    }
    const rest = path.slice("/session/demo/app/viewer".length).replace(/^\/+/, "");
    if (rest === "" || rest === "index.html") {
      const html = await Deno.readTextFile(VIEWER + "index.html");
      const stamp = '<script>window.__stamp = "doc-' + Date.now().toString(36) + "-" +
        Math.random().toString(36).slice(2, 6) + '";<\/script>';
      const spliced = html.replace(/<head\b[^>]*>/i, (m) => m + appPageSnippet() + stamp);
      return new Response(spliced, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    for (const name of ["app.js", "code.js", "codemirror.js"]) {
      if (rest === name) {
        // THE MODULE THAT CANNOT BE CARRIED: a non-2xx on a module fetch is a REJECTED `import()`, which is
        // what the relay's own carry of an app file leaves the page with when the bytes never arrive.
        if (name === "code.js" && codeBroken) {
          return new Response("the module could not be carried", { status: 502 });
        }
        return new Response(await Deno.readTextFile(VIEWER + name), {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }
    }
  }
  return new Response("no such route in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

// ── the claims ─────────────────────────────────────────────────────────────────────────────────────────
const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * THE INSTRUMENT, INSTALLED IN EVERY DOCUMENT THIS TAB LOADS. `Page.addScriptToEvaluateOnNewDocument`
 * runs before the page's own script, so `fetch`, `WebSocket` and the very first strip are all watched
 * from the beginning — including on the reload, which is the step under test.
 */
const DOC_START = `(() => {
  window.__boot = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
  window.__apps = [];      // every /apps body this document read == every strip drawTabs ran on
  window.__frames = [];    // every announcement the socket delivered, in order
  window.__ons = [];       // every transition of body.dataset.app, with the strip count at that moment
  const of = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : ((input && input.url) || "");
    const p = of.apply(this, arguments);
    if (url.indexOf("/apps") >= 0) {
      p.then(function (r) {
        r.clone().json().then(function (b) {
          window.__apps.push({ url: url, at: Date.now(), apps: (b && b.apps) || [] });
        }).catch(function () {});
      }, function () {});
    }
    return p;
  };
  try {
    const Orig = window.WebSocket;
    const Wrapped = function (url, protocols) {
      const ws = protocols === undefined ? new Orig(url) : new Orig(url, protocols);
      ws.addEventListener("message", function (e) {
        try { window.__frames.push(JSON.parse(e.data)); }
        catch (err) { window.__frames.push({ raw: String(e.data) }); }
      });
      return ws;
    };
    Wrapped.prototype = Orig.prototype;
    Wrapped.CONNECTING = 0; Wrapped.OPEN = 1; Wrapped.CLOSING = 2; Wrapped.CLOSED = 3;
    window.WebSocket = Wrapped;
  } catch (e) { window.__wsErr = String(e); }
  let last = "__none__";
  setInterval(function () {
    const on = document.body ? (document.body.dataset.app || null) : null;
    if (on === last) return;
    last = on;
    window.__ons.push({
      on: on,
      docs: (window.__apps || []).length,
      strips: (window.__frames || []).filter(function (m) { return m && m.event === "apps"; }).length,
      at: Date.now(),
    });
  }, 5);
})();`;

const SNAP = `(() => {
  const frames = Array.from(document.querySelectorAll("#appframes > iframe"));
  // WHAT A PERSON SEES IS A VISIBLE FRAME: a mounted frame the panel is keeping folded draws its file with
  // nobody looking at it, so reading frames[0] would report a drawing as if it were on screen.
  const shownFrame = frames.find(function (f) { return !f.hidden; }) || null;
  let drawn = null;
  let inside = null;
  if (shownFrame) {
    try {
      const d = shownFrame.contentDocument;
      const g = function (id) { return d ? d.getElementById(id) : null; };
      const t = g("title"), cr = g("crumb"), v = g("view"), st = g("status"), no = g("notice");
      drawn = t ? t.textContent : null;
      inside = {
        title: t ? (t.textContent || "") : "",
        crumb: cr ? (cr.textContent || "") : "",
        viewClass: v ? (v.className || "") : "",
        viewText: v ? (v.textContent || "") : "",
        boot: !!(v && (v.textContent || "").indexOf("Nothing shown yet") >= 0),
        status: st ? (st.textContent || "") : "",
        notice: no ? (no.textContent || "") : "",
        noticeOn: !!(no && no.classList.contains("on")),
        painted: !!(v && v.innerHTML.length > 0),
      };
    } catch (e) { drawn = "unreadable"; inside = { unreadable: String(e) }; }
  }

  const store = {};
  for (let i = 0; i < sessionStorage.length; i++) {
    const k = sessionStorage.key(i);
    if (k.indexOf("loom.apps.") !== 0) continue;
    try { store[k] = JSON.parse(sessionStorage.getItem(k)); }
    catch (e) { store[k] = sessionStorage.getItem(k); }
  }
  // THE SAME QUANTITY revealSeen HOLDS, derived the way drawTabs derives it: the highest reveal seen.
  const revealSeen = {};
  (window.__apps || []).forEach(function (a) {
    (a.apps || []).forEach(function (x) {
      const id = x.id || x.name;
      const n = x.reveal || 0;
      revealSeen[id] = revealSeen[id] === undefined ? n : Math.max(revealSeen[id], n);
    });
  });
  return {
    boot: window.__boot || null,
    on: document.body.dataset.app || null,
    appsAttr: document.body.dataset.apps || null,
    drawn: drawn,
    inside: inside,
    frames: frames.map(function (f) {
      let stamp = null;
      try { stamp = f.contentWindow ? f.contentWindow.__stamp || null : null; } catch (e) { stamp = "unreadable"; }
      return {
        app: f.getAttribute("data-app"),
        src: f.getAttribute("src"),
        hidden: f.hidden,
        stamp: stamp,
      };
    }),
    store: store,
    revealSeen: revealSeen,
    strips: (window.__apps || []).map(function (a) {
      return (a.apps || []).map(function (x) { return (x.id || x.name) + "@reveal=" + (x.reveal || 0); });
    }),
    ons: window.__ons || [],
    announcements: (window.__frames || []).map(function (m) {
      return (m.event || "?") + (m.rev !== undefined ? " rev=" + m.rev : "") +
        (m.parts ? " [" + m.parts.join(",") + "]" : "");
    }),
  };
})()`;

const chrome = await launchChrome({ width: 900, height: 700 });
type C = typeof chrome;
let failure = "";
const steps: { step: string; saw: unknown; app: unknown }[] = [];
const record = async (step: string) => {
  const saw = await evaluate<Record<string, unknown>>(chrome, SNAP);
  const st = await (await fetch(origin + "/rig/state")).json();
  steps.push({ step, saw, app: { reveal: st.reveal, rev: st.rev, asks: st.asks.length } });
  console.log(step + " " + JSON.stringify({ ...saw, appReveal: st.reveal, appRev: st.rev }));
  return saw;
};
try {
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: DOC_START });

  // ── THE PANEL, WITH AN APP REGISTERED ───────────────────────────────────────────────────────────────
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.querySelectorAll("#tabs a").length > 0`, { timeoutMs: 8000 });
  await record(
    "0. the panel is up, the app is registered and NOTHING is on screen (a first strip is a baseline)",
  );

  // ── 1. THE APP IS SHOWN: a real show(), so `reveal` moves and the panel mounts it ──────────────────
  await fetch(origin + "/rig/show?path=" + encodeURIComponent("/CHANGELOG.md"), { method: "POST" });
  await until(
    chrome,
    `(() => {
      const f = document.querySelector("#appframes > iframe");
      try { return !!(f && f.contentDocument && f.contentDocument.getElementById("title").textContent === "CHANGELOG.md"); }
      catch (e) { return false; }
    })()`,
    { timeoutMs: 10000 },
  );
  const s1 = await record("1. shown");
  check("1. an app is registered and ON SCREEN, drawing a file", {
    on: s1.on,
    drawn: s1.drawn,
  }, { on: "on", drawn: "CHANGELOG.md" });
  await screenshot(chrome, EVIDENCE + "/1-shown.png");

  // ── 2. THE PERSON PRESSES HIDE: Apps, then Hide, with the mouse ─────────────────────────────────────
  await pressSelector(chrome, "#appmenubtn");
  await until(chrome, `!document.getElementById("appmenu").hidden`, { timeoutMs: 4000 });
  await pressSelector(chrome, "#appclose");
  await until(chrome, `document.body.dataset.app === "off"`, { timeoutMs: 4000 });
  await sleep(300);
  const s2 = await record("2. hidden");
  const rec = Object.keys(s2.store as Record<string, unknown>)[0];
  const saved = rec ? (s2.store as Record<string, Record<string, unknown>>)[rec] : null;
  check("2. Hide takes the panel off screen and the record it writes says FOLDED", {
    on: s2.on,
    key: rec,
    v: saved && saved.v,
    apps: saved && saved.apps,
    opened: saved && saved.opened,
  }, { on: "off", key: "loom.apps.demo", v: 2, apps: ["viewer"], opened: null });
  await screenshot(chrome, EVIDENCE + "/2-hidden.png");

  // ── 3. THE PAGE IS RELOADED: the same address, the same tab, which is what F5 is ───────────────────
  const before = s2.boot;
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.querySelectorAll("#tabs a").length > 0`, { timeoutMs: 8000 });
  await sleep(600);
  const s3 = await record("3. reloaded (600ms)");
  check("3. the reload really made a new document", {
    newDocument: s3.boot !== null && s3.boot !== before,
  }, { newDocument: true });
  await screenshot(chrome, EVIDENCE + "/3-reloaded.png");

  // ── 4. THE CARD: the app must NOT be on screen ─────────────────────────────────────────────────────
  check("4. THE CARD: after the reload the app is NOT on screen (data-app !== 'on')", {
    appOnScreen: s3.on === "on",
    drawn: s3.drawn,
    visibleFrames: (s3.frames as { hidden: boolean }[]).filter((f) => !f.hidden).length,
  }, { appOnScreen: false, drawn: null, visibleFrames: 0 });

  // AND IT STAYS OFF: a strip or a push arriving late must not put it back either.
  await sleep(1500);
  const s4 = await record("4. reloaded again, 2.1s after the load");
  check("5. and it is still off two seconds later — no late strip or push puts it back", {
    appOnScreen: s4.on === "on",
  }, { appOnScreen: false });
  await screenshot(chrome, EVIDENCE + "/4-after-2s.png");

  // ── 6-7. WHAT THE FOLD MUST NOT COST: the app is still OPEN, and its tab brings it straight back ─────
  // (the reason the record exists at all: Xiaohu, 2026-10-27, "the tab vanished on a refresh").
  check("6. the app is still MOUNTED after the reload — one frame, kept off screen", {
    frames: (s4.frames as { app: string; hidden: boolean }[]).map((f) => ({
      app: f.app,
      hidden: f.hidden,
    })),
    hidden: (s4.frames as { app: string; hidden: boolean }[]).every((f) => f.hidden),
  }, {
    frames: [{ app: "viewer", hidden: true }],
    hidden: true,
  });
  const stampBefore = (s4.frames as { stamp: string | null }[])[0]?.stamp ?? null;
  await evaluate(
    chrome,
    `(() => {
      const row = Array.from(document.querySelectorAll("#appframes > iframe"));
      if (row.length !== 1) return null;
      const a = document.querySelector("#appmenubtn");
      a.click(); // the Apps button, so the row is on screen and a person could press it
      const tab = Array.from(document.querySelectorAll("#tabs a")).find((t) =>
        (t.getAttribute("href") || "").indexOf("viewer") >= 0);
      tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      return true;
    })()`,
  );
  await sleep(600);
  const s6 = await record("5. the app's own tab pressed");
  const stampAfter = (s6.frames as { stamp: string | null }[])[0]?.stamp ?? null;
  check("7. and its tab puts it back on screen without reloading the frame", {
    appOnScreen: s6.on === "on",
    drawn: s6.drawn,
    sameDocument: stampBefore !== null && stampBefore === stampAfter,
  }, { appOnScreen: true, drawn: "CHANGELOG.md", sameDocument: true });

  // ── 8-9. THE SECOND CLAIM: A DRAW THAT DIES AT THE MODULE IMPORT MUST SAY SO ────────────────────────
  // `app.js` `drawText`'s FIRST line is `await ensureCode()` = `import("./code.js")`, and `draw()` has
  // already put the header, the crumb and `paint()` on screen by then. So a rejected import leaves
  // index.html's boot sentence in `#view` UNDER a drawn header — the exact combination Xiaohu reported,
  // and one no other draw can produce.
  await fetch(origin + "/rig/breakcode", { method: "POST" });
  // A NEW PANEL DOCUMENT, so the app's frame is a FRESH document in which the import is taken for the first
  // time: `code` is module state, and a frame that has already imported it never asks again.
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.querySelectorAll("#appframes > iframe").length > 0`, {
    timeoutMs: 10000,
  }).catch(() => null);
  await sleep(1800); // the module fetch is refused, and the draw dies where it died
  const s8 = await record("7. code.js refused, the app's frame is a fresh document");
  const inside = (s8.inside || {}) as Record<string, unknown>;
  const said = String(inside.viewText || "") + " · " + String(inside.notice || "") + " · " +
    String(inside.status || "");
  console.log(
    "   the frame reads: " + JSON.stringify({
      title: inside.title,
      crumb: inside.crumb,
      viewClass: inside.viewClass,
      boot: inside.boot,
      viewText: String(inside.viewText || "").slice(0, 140),
      notice: String(inside.notice || "").slice(0, 200),
      noticeOn: inside.noticeOn,
      status: inside.status,
    }),
  );
  check(
    "8. a markdown frame whose module import fails does NOT leave the boot sentence on screen",
    {
      bootSentenceStillInTheView: inside.boot,
      headerDrawn: inside.title,
    },
    { bootSentenceStillInTheView: false, headerDrawn: "CHANGELOG.md" },
  );
  check("9. and it SAYS so where a person reads it, naming the module", {
    namesTheModule: /code\.js/.test(said),
  }, { namesTheModule: true });
  await screenshot(chrome, EVIDENCE + "/5-import-failed.png");

  // ── 10. THE SAME FAILURE OVER THE RELAY SHAPE ───────────────────────────────────────────────────────
  // The relay client serves this page at `/server/<device>/session/<session>`, so the app's own module is fetched
  // from `/server/<device>/session/<session>/app/<name>/code.js` — the address whose bytes the edge's worker carries. The
  // page's code path is identical (a dynamic import is relative to the frame's document); what changes is
  // the URL a person is shown, and that has to be the one that failed.
  await navigate(chrome, origin + SEAM.SERVER_MOUNT + "dev1/session/demo");
  await until(chrome, `document.querySelectorAll("#appframes > iframe").length > 0`, {
    timeoutMs: 10000,
  }).catch(() => null);
  await sleep(1800);
  const s9 = await record(
    "8. the relay shape: " + SEAM.SERVER_MOUNT + "dev1/session/demo/app/viewer/code.js refused",
  );
  const relay = (s9.inside || {}) as Record<string, unknown>;
  const relaySaid = String(relay.viewText || "") + " · " + String(relay.notice || "") + " · " +
    String(relay.status || "");
  console.log(
    "   the frame reads (relay shape): " + JSON.stringify({
      title: relay.title,
      boot: relay.boot,
      notice: String(relay.notice || "").slice(0, 200),
      status: String(relay.status || "").slice(0, 200),
    }),
  );
  check("10. and over the RELAY shape it says so too, naming the device-prefixed URL that failed", {
    bootSentenceStillInTheView: relay.boot,
    namesThatUrl: relaySaid.includes(SEAM.SERVER_MOUNT + "dev1/session/demo/app/viewer/code.js"),
  }, { bootSentenceStillInTheView: false, namesThatUrl: true });
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}

// ── WHICH MECHANISM DID IT, read off the instrument rather than guessed ────────────────────────────────
// THE RELOAD STEP IS THE ONE THE CARD IS ABOUT — the last step is the second claim's, at another address.
const after = (steps.find((s) => s.step.indexOf("3. reloaded") === 0)?.saw) as {
  on?: string | null;
  ons?: { on: string | null; docs: number; strips: number }[];
  store?: Record<string, { opened?: string | null; apps?: string[] }>;
} | undefined;
const cameOn = (after?.ons || []).filter((o) => o.on === "on");
const firstOn = cameOn[0];
const savedRec = after?.store?.["loom.apps.demo"];
const diagnosis = {
  onScreenAfterReload: after ? after.on : null,
  stripsReadWhenItCameOn: firstOn ? firstOn.docs : null,
  appAnnouncementsThen: firstOn ? firstOn.strips : null,
  restoredApps: savedRec ? savedRec.apps : null,
  recordSaidOpened: savedRec ? savedRec.opened : null,
  verdict: !firstOn
    ? "nothing put it on screen"
    : firstOn.docs <= 1
    ? "restoreOpenApps: it was mounted on the FIRST strip of the new document, which is a baseline " +
      "drawTabs cannot reveal on, and before any push arrived"
    : "drawTabs' reveal rule: a strip this page read afterwards carried a moved reveal",
};

const report = { claims, failure, steps, diagnosis };
await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(report, null, 2) + "\n");
for (const c of claims) {
  console.log((c.ok ? "PASS " : "FAIL ") + c.claim);
  if (!c.ok) {
    console.log("     saw  " + JSON.stringify(c.saw) + "\n     want " + JSON.stringify(c.want));
  }
}
console.log("DIAGNOSIS " + JSON.stringify(diagnosis));
if (failure) console.log("ERROR " + failure);
const bad = claims.filter((c) => !c.ok).length;
console.log(
  "==" + (bad === 0 && !failure ? " GREEN " : " RED ") + claims.length + " claims, " + bad +
    " false ==",
);
if (bad > 0 || failure) Deno.exit(1);
