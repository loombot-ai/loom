#!/usr/bin/env -S deno run -A
/**
 * **EDIT MODE, AND WHAT A macOS APP SWITCH DOES TO IT** — Xiaohu, on loom 0.3.4: "我打开 file viewer。点击
 * Edit，切换其他程序。重新回到浏览器，发现 edit 状态没了，退回到了 read 状态。" Open the viewer, press Edit,
 * switch to another application, come back: the viewer is in view mode again, and the edit state (and
 * whatever had been typed) is gone.
 *
 * THE THREE HYPOTHESES, AND HOW ONE NUMBER TELLS THEM APART. The app's mode is a module binding in the
 * page's own realm (`loom/library/file-viewer/src/app.js`, `mode`), so:
 *
 *   1. the PANEL replaces the frame's document on the way back (`client/conversation.js` `refreshNow` runs
 *      on `visibilitychange` AND `focus` and re-reads the strip) — a fresh document is a fresh realm and
 *      the mode is simply gone;
 *   2. the BROWSER discards the frame's document and the panel re-fetches it on return;
 *   3. the APP resets, in its own `visibilitychange` handler (`app.js` line ~913), which re-reads the file
 *      and whose `draw()` sets `setMode("view")` — same realm, same document, the state overwritten.
 *
 * **THE NUMBER IS THE FRAME'S DOCUMENT IDENTITY.** `performance.timeOrigin` is fixed at document creation;
 * the rig also stamps every copy of the app's `index.html` it SERVES with a unique `window.__docMark` and
 * counts the serves. So `new document` is a fact (`docMark` moved, `serves` moved, `timeOrigin` moved) and
 * "same document" is a fact too. Mode alone cannot tell 1/2 from 3: all three end in "view".
 *
 * THE WAYS A BROWSER CAN BE HIDDEN AND RESTORED, each one its own cell, so the report can say WHICH ONE
 * reproduces the report — the owner switched to another macOS application, which is a visibility flip and
 * a blur, and this rig does not guess which half of that matters:
 *
 *   lifecycle-frozen          `Page.setWebLifecycleState` frozen, then active — what a laptop lid does
 *   visibility-override       `Emulation.setPageVisibilityOverride` hidden, then visible
 *   another-tab               a real second tab, activated, then the panel's tab activated back
 *   visibilitychange-event    `document.hidden`/`visibilityState` overridden on BOTH documents, the event
 *                             dispatched — the synthetic control, which names the app's own handler
 *   focus-event               a `focus` event on the window only, no visibility change at all — the
 *                             panel's `refreshNow` listens to this one too
 *
 * WHAT ELSE IS RECORDED, per cell, because "which code did it" is a separate question from "did it":
 *   - `mode`, `dirty`, the editor's text, and whether `#editor` still holds a CodeMirror box, read through
 *     the app's OWN probe (`globalThis.loomViewer.state()`, put there for exactly this);
 *   - `srcs`: every `src` assignment and `setAttribute("src")` any IFRAME made in the panel's document
 *     since it loaded (a recorder installed before any document loads), so "the panel re-pointed the
 *     frame" is read from the panel, not inferred;
 *   - `framesCreated` / `framesRemoved`: the panel's own iframe elements being added and taken out;
 *   - the rig's `serves` count: how many times the app's `index.html` was SENT. A document the browser
 *     kept is a document nobody asked for again;
 *   - the page's own `visibilitychange` log (top and frame), so a cell that did not actually flip the
 *     visibility says so rather than reporting a pass about nothing.
 *
 * RUN IT: `deno run -A test/browser-test/viewer_edit_survives_a_switch.ts [--evidence <dir>]`
 * Two real Chromes (1280x800 and 390x844), about 80 seconds, every cell into `report.json` under the evidence
 * directory with the two states photographed. Needs a REAL CHROME (`CHROME=/path` overrides) and NO PORT of
 * its own - the stand-in loombot binds 0. Exits non-zero when a claim is false.
 */
import { evaluate, launchChrome, navigate, press, screenshot, until } from "./cdp.ts";
import { assetResponse, servedPage } from "../../loombot/page_assets.ts";
import { appPageSnippet } from "../../loombot/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";
// THE PREFIX IS TAKEN OFF BY THE CODE THAT DOES IT FOR A LIVING (`pathBelowDevice`), so this rig serves the same
// page at the machine's address and under whatever mount the seam spells now.
import { pathBelowDevice } from "../../relay/device_url.ts";

const args = Deno.args;
const evAt = args.indexOf("--evidence");
const EVIDENCE = evAt >= 0 ? args[evAt + 1] : "test/browser-test/evidence-viewer-edit";
/** The app's BUILT page — what loombot hands a browser (`viewer_mcp.ts` `PAGE_DIR`), not `src/`. */
const PAGE = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
const ROOT = "/rig/loom";

await Deno.mkdir(EVIDENCE, { recursive: true });

// ── the file the viewer is showing: markdown, editable, long enough to scroll ──────────────────────────
const PARAS = Array.from({ length: 40 }, (_, i) => i);
const MD_TEXT = "# Edit kept\n\n" +
  PARAS.map((i) => "Paragraph " + i + " with a few words of body so the rendering has height.")
    .join("\n\n");
const mdFrame = () => ({
  kind: "markdown",
  path: ROOT + "/docs/kept.md",
  display: "docs/kept.md",
  version: 1,
  text: MD_TEXT,
  html: '<h1 id="edit-kept">Edit kept</h1>' +
    PARAS.map((i) =>
      "<p>Paragraph " + i + " with a few words of body so the rendering has height.</p>"
    ).join("\n"),
  hash: "h-kept",
  bytes: MD_TEXT.length,
  lines: MD_TEXT.split("\n").length,
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
  crumbs: [{ name: "docs", path: ROOT + "/docs" }],
});

// ── the app's own bookkeeping, the way viewer_mcp.ts keeps it ───────────────────────────────────────────
const app = { rev: 0, reveal: 0, current: mdFrame() as Record<string, unknown> };
/** **HOW MANY TIMES THE APP'S DOCUMENT WAS SENT** — the rig's own count, and the hardest evidence there is
 *  that the browser asked for a new one. */
let serves = 0;
const asks: { event: string; at: number }[] = [];
const sessionSockets = new Set<WebSocket>();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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
const strip = () => tell({ event: "apps" });
/** `show({path})`: register with reveal, move, push — the order the real app does it in. */
function show(): void {
  app.current = mdFrame();
  app.reveal++;
  strip();
  app.rev++;
  tell({ event: "app", app: "viewer", parts: ["shown", "file", "cursor"], rev: app.rev });
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  const path = pathBelowDevice(url.pathname);
  if (Deno.env.get("RIG_TRACE")) console.log("  req " + req.method + " " + path);
  // ── the rig's own controls ─────────────────────────────────────────────────────────────────────────
  if (path === "/rig/state") return json(200, { rev: app.rev, reveal: app.reveal, serves, asks });
  if (req.method === "POST" && path === "/rig/show") {
    show();
    return json(200, { rev: app.rev, reveal: app.reveal });
  }
  // ── the panel's own page ───────────────────────────────────────────────────────────────────────────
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
  // ── the app itself, under the panel's own mount ────────────────────────────────────────────────────
  for (const prefix of ["/session/demo/app/viewer", "/app/viewer"]) {
    if (!path.startsWith(prefix)) continue;
    if (req.method === "POST" && path.endsWith("__event")) {
      const body = JSON.parse(await req.text()) as { event?: string };
      const event = String(body.event ?? "");
      asks.push({ event, at: Date.now() });
      if (event === "ready") return json(200, { action: "show", data: app.current, rev: app.rev });
      return json(200, { action: "ack", data: {}, rev: app.rev });
    }
    const rest = path.slice(prefix.length).replace(/^\/+/, "");
    if (rest === "" || rest === "index.html") {
      // **A STAMP PER DOCUMENT, AND A COUNT OF THEM.** `__docMark` is unique per SERVE, so a document that
      // came out of this server again cannot pass for the one the person was editing in.
      serves++;
      const html = await Deno.readTextFile(PAGE + "index.html");
      const stamp = '<script>window.__docMark = "doc-' + serves + "-" +
        Math.random().toString(36).slice(2, 8) + '";<\/script>';
      return new Response(html.replace(/<head\b[^>]*>/i, (m) => m + appPageSnippet() + stamp), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    for (const name of ["app.js", "code.js", "codemirror.js", "viewer.css"]) {
      if (rest !== name) continue;
      const type = name.endsWith(".css") ? "text/css" : "text/javascript";
      return new Response(await Deno.readTextFile(PAGE + name), {
        headers: { "content-type": type + "; charset=utf-8" },
      });
    }
  }
  return new Response("no such route in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * THE PANEL'S INSTRUMENT, INSTALLED BEFORE ANY DOCUMENT OF THE TAB RUNS (`Page.addScriptToEvaluateOnNewDocument`),
 * so the very first `src` the panel sets is watched:
 *
 *   __srcs        every IFRAME `src` assignment / `setAttribute("src")`, with the stack that made it
 *   __framesMade  every IFRAME element added to the document, with the stack
 *   __framesGone  every IFRAME taken out, with the stack
 *   __vis         every visibilitychange this document saw, with `hidden` at the time
 */
const DOC_START = `(() => {
  window.__srcs = [];
  window.__framesMade = [];
  window.__framesGone = [];
  window.__vis = [];
  try {
    const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "src");
    Object.defineProperty(HTMLIFrameElement.prototype, "src", {
      configurable: true,
      get: d.get,
      set: function (v) {
        window.__srcs.push({ v: String(v), how: "src=", stack: String(new Error().stack).split("\\n").slice(1, 4).join(" | ") });
        return d.set.call(this, v);
      },
    });
    const sa = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (n, v) {
      if (this.tagName === "IFRAME" && String(n).toLowerCase() === "src") {
        window.__srcs.push({ v: String(v), how: "setAttribute", stack: String(new Error().stack).split("\\n").slice(1, 4).join(" | ") });
      }
      return sa.call(this, n, v);
    };
  } catch (e) { window.__srcs.push({ err: String(e) }); }
  new MutationObserver(function (records) {
    records.forEach(function (rec) {
      rec.addedNodes.forEach(function (n) {
        if (n.tagName === "IFRAME") window.__framesMade.push({ at: Date.now() });
      });
      rec.removedNodes.forEach(function (n) {
        if (n.tagName === "IFRAME") window.__framesGone.push({ at: Date.now() });
      });
    });
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener("visibilitychange", function () {
    window.__vis.push({ at: Date.now(), hidden: document.hidden, state: document.visibilityState });
  });
})()`;

/** THE FRAME'S OWN VISIBILITY LOG, installed in the frame's document the same way (it is `subtree`, so
 *  `addScriptToEvaluateOnNewDocument` reaches child frames too). */
const FRAME_VIS = `(() => {
  if (window.top === window) return;
  window.__fvis = [];
  document.addEventListener("visibilitychange", function () {
    window.__fvis.push({ at: Date.now(), hidden: document.hidden, state: document.visibilityState });
  });
})()`;

/** Per-cell STATE: the mode through the app's own probe, the document's identity, the panel's frame bookkeeping. */
const PROBE = `(() => {
  const frames = Array.from(document.querySelectorAll("#appframes > iframe"));
  const shown = frames.filter(function (f) { return !f.hidden; });
  const f = shown[0] || null;
  let app = null;
  let ident = null;
  if (f) {
    try {
      const w = f.contentWindow, d = f.contentDocument;
      const st = (w.loomViewer && w.loomViewer.state) ? w.loomViewer.state() : null;
      app = {
        editing: !!(d && d.body && d.body.classList.contains("editing")),
        dirtySkin: !!(d && d.body && d.body.classList.contains("dirty")),
        editorBox: !!(d && d.querySelector("#editor .cm-content, #editor textarea")),
        state: st,
      };
      ident = {
        timeOrigin: w.performance ? w.performance.timeOrigin : null,
        docMark: w.__docMark || null,
        fvis: (w.__fvis || []).length,
      };
    } catch (e) { ident = { unreadable: String(e) }; }
  }
  return {
    vis: document.visibilityState,
    hidden: document.hidden,
    hasFocus: document.hasFocus(),
    frames: frames.length,
    shown: shown.length,
    src: f ? f.getAttribute("src") : null,
    app: app,
    ident: ident,
    srcs: (window.__srcs || []).slice(),
    framesMade: (window.__framesMade || []).length,
    framesGone: (window.__framesGone || []).length,
    visLog: (window.__vis || []).length,
  };
})()`;

interface AppState {
  kind?: string;
  mode?: string;
  dirty?: boolean;
  codeLoaded?: boolean;
  text?: string | null;
}
interface Probe {
  vis: string;
  hidden: boolean;
  hasFocus: boolean;
  frames: number;
  shown: number;
  src: string | null;
  app: {
    editing: boolean;
    dirtySkin: boolean;
    editorBox: boolean;
    state: AppState | null;
  } | null;
  ident: { timeOrigin?: number | null; docMark?: string | null; fvis?: number } | null;
  srcs: { v?: string; how?: string; stack?: string; err?: string }[];
  framesMade: number;
  framesGone: number;
  visLog: number;
}
interface Cell {
  typed: boolean;
  how: { supported: boolean; note: string };
  modeAfter: string | null;
  textAfter: string | null;
  sameDocument: boolean;
  panelHiddenNow: boolean;
}
interface RigState {
  rev: number;
  reveal: number;
  serves: number;
  asks: { event: string; at: number }[];
}

/** A REAL press on an element INSIDE the app's frame: the frame's box plus the element's, in the panel's
 *  own coordinates. A `.click()` would not dispatch `pointerdown`, and the menu's dismissal hangs on it. */
async function pressInFrame(chrome: Awaited<ReturnType<typeof launchChrome>>, selector: string) {
  const box = await evaluate<{ x: number; y: number } | null>(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      if (!f) return null;
      const d = f.contentDocument;
      if (!d) return null;
      const el = d.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect(), fr = f.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      return { x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2 };
    })()`,
  );
  if (!box) throw new Error("no element in the app's frame matches " + selector);
  await press(chrome, box.x, box.y);
  return box;
}

/** The app's own state, read inside the frame — `null` while there is no readable frame. */
async function appState(chrome: Awaited<ReturnType<typeof launchChrome>>) {
  return await evaluate<AppState | null>(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      if (!f) return null;
      try { return f.contentWindow.loomViewer.state(); } catch (e) { return null; }
    })()`,
  );
}

/** Press `#cancel` (and "Discard changes" when it asks) until the page says it is in view mode. */
async function backToView(chrome: Awaited<ReturnType<typeof launchChrome>>, why: string) {
  for (let i = 0; i < 4; i++) {
    const st = await appState(chrome);
    if (!st) throw new Error(why + ": no readable app frame");
    if (st.mode !== "edit") return;
    await pressInFrame(chrome, "#cancel");
    await sleep(250);
    // A BUFFER THAT IS NOT SAVED IS ASKED ABOUT, and the first row is the one that discards.
    const discarded = await evaluate<boolean>(
      chrome,
      `(() => {
        const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
        const d = f.contentDocument;
        const bar = d.getElementById("bar");
        if (!bar || !bar.classList.contains("on")) return false;
        const row = Array.from(bar.querySelectorAll("button")).find(function (b) { return /Discard/i.test(b.textContent); });
        if (!row) return false;
        row.click();
        return true;
      })()`,
    );
    if (discarded) await sleep(300);
  }
  throw new Error(why + ": could not leave edit mode");
}

/** Open the app's menu and press Edit with the mouse; wait until the page says it is editing. */
async function enterEdit(chrome: Awaited<ReturnType<typeof launchChrome>>, why: string) {
  await backToView(chrome, why);
  await pressInFrame(chrome, "#menu > summary");
  await until(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      const d = f.contentDocument;
      return !!(d && d.getElementById("menu") && d.getElementById("menu").open);
    })()`,
    { timeoutMs: 5000, what: why + ": the app's menu opening" },
  );
  await pressInFrame(chrome, "#edit");
  await until(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      const st = f.contentWindow.loomViewer.state();
      return st.mode === "edit" && !!(f.contentDocument.querySelector("#editor .cm-content, #editor textarea"));
    })()`,
    { timeoutMs: 8000, what: why + ": the page entering edit mode" },
  );
}

/** A person types into the editor: press the text, then let the browser insert a character. */
async function typeAByte(chrome: Awaited<ReturnType<typeof launchChrome>>, why: string) {
  await pressInFrame(chrome, "#editor .cm-content");
  await sleep(150);
  const focused = await evaluate<boolean>(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      const d = f.contentDocument;
      const c = d.querySelector("#editor .cm-content");
      if (c) c.focus();
      const a = d.activeElement;
      return !!(c && (a === c || (a && c.contains(a)) || d.activeElement === c));
    })()`,
  );
  if (!focused) throw new Error(why + ": the editor never took the focus");
  // A KEY, not `Input.insertText`: the insert needed a focused contenteditable and CodeMirror's own
  // beforeinput handling, and a measured run of the insert wrote nothing into the buffer.
  await chrome.cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    text: "Z",
    unmodifiedText: "Z",
    key: "Z",
    code: "KeyZ",
    windowsVirtualKeyCode: 90,
    nativeVirtualKeyCode: 90,
  });
  await chrome.cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Z",
    code: "KeyZ",
    windowsVirtualKeyCode: 90,
    nativeVirtualKeyCode: 90,
  });
  await until(
    chrome,
    `(() => {
      const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
      const st = f.contentWindow.loomViewer.state();
      return st.dirty === true || (st.text || "").indexOf("Z") >= 0;
    })()`,
    { timeoutMs: 6000, what: why + ": the byte reaching the buffer" },
  );
}

/**
 * **AWAY AND BACK, THE WAY A BROWSER DOES IT**: a real second tab, activated (which is what makes the
 * panel's own document hidden - the owner switched to another application, and a tab activation is the
 * mechanism a rig can drive), then the panel's tab activated again. Measured: this is the ONLY thing that
 * takes a headless page back to `visible`; `Page.bringToFront` on the tab that is already the active one
 * is a no-op, and UNFREEZING (see the lifecycle-frozen cell) leaves the page hidden.
 */
async function switchAwayAndBack(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
  panelTarget: string,
  awayMs: number,
): Promise<{ supported: boolean; note: string }> {
  const made = await chrome.cdp.send("Target.createTarget", { url: "about:blank" });
  if (made.error) return { supported: false, note: JSON.stringify(made.error) };
  const other = String((made.result as { targetId?: string }).targetId ?? "");
  await chrome.cdp.send("Target.activateTarget", { targetId: other });
  await sleep(awayMs);
  await chrome.cdp.send("Target.activateTarget", { targetId: panelTarget });
  await sleep(1200);
  await chrome.cdp.send("Target.closeTarget", { targetId: other });
  await sleep(300);
  return {
    supported: true,
    note: "a second tab activated " + awayMs + "ms, then the panel's tab activated back",
  };
}

type Method =
  | "lifecycle-frozen"
  | "visibility-override"
  | "another-tab"
  | "visibilitychange-event"
  | "focus-event";

/** Hide the page the way the method says, then bring it back. Returns what the method actually managed to
 *  do — a method the browser refused is reported as unsupported rather than counted as a pass. */
async function hideAndRestore(
  chrome: Awaited<ReturnType<typeof launchChrome>>,
  method: Method,
  panelTarget: string,
): Promise<{ supported: boolean; note: string }> {
  if (method === "lifecycle-frozen") {
    await chrome.cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    await sleep(500);
    await chrome.cdp.send("Page.setWebLifecycleState", { state: "active" });
    // **A RESUMED PAGE IS NOT YET A VISIBLE ONE.** `active` lifts the freeze; whether the tab is then
    // SHOWN is the browser's own decision, and headless keeps a background tab hidden - measured here,
    // where the first run's frozen cell ended `hidden:true` and its "the mode survived" was a pass about
    // a page that had not come back at all. So the cell fronts the tab, and `panelHiddenNow` in its own
    // record says whether the return really happened.
    await chrome.cdp.send("Page.bringToFront");
    await sleep(1200);
    return { supported: true, note: "frozen 500ms, then active and brought to the front" };
  }
  if (method === "visibility-override") {
    const hidden = await chrome.cdp.send("Emulation.setPageVisibilityOverride", {
      visibilityState: "hidden",
    });
    if (hidden.error) return { supported: false, note: JSON.stringify(hidden.error) };
    await sleep(500);
    const shown = await chrome.cdp.send("Emulation.setPageVisibilityOverride", {
      visibilityState: "visible",
    });
    if (shown.error) return { supported: false, note: JSON.stringify(shown.error) };
    await sleep(1200);
    return { supported: true, note: "hidden 500ms, then visible" };
  }
  if (method === "another-tab") return await switchAwayAndBack(chrome, panelTarget, 700);
  if (method === "visibilitychange-event") {
    // THE SYNTHETIC CONTROL: `document.hidden` is overridden on BOTH documents (the panel's and the
    // frame's — the app's `backgrounded()` reads its OWN), the event is dispatched on both, and then both
    // are put back. It names a handler; it does not prove the browser does this.
    await evaluate(
      chrome,
      `(() => {
        const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
        const docs = [document, f.contentDocument];
        window.__restoreVis = docs.map(function (d) {
          const h = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
          const s = Object.getOwnPropertyDescriptor(Document.prototype, "visibilityState");
          Object.defineProperty(d, "hidden", { configurable: true, get: function () { return true; } });
          Object.defineProperty(d, "visibilityState", { configurable: true, get: function () { return "hidden"; } });
          d.dispatchEvent(new Event("visibilitychange"));
          return function () {
            delete d.hidden; delete d.visibilityState;
            void h; void s;
          };
        });
        return true;
      })()`,
    );
    await sleep(500);
    await evaluate(
      chrome,
      `(() => {
        const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
        (window.__restoreVis || []).forEach(function (r) { r(); });
        window.__restoreVis = [];
        [document, f.contentDocument].forEach(function (d) { d.dispatchEvent(new Event("visibilitychange")); });
        return true;
      })()`,
    );
    await sleep(1200);
    return {
      supported: true,
      note: "hidden/visible dispatched on both documents, nothing else changed",
    };
  }
  // focus-event: the panel's `refreshNow` also listens to `focus`, and macOS switching applications is a
  // blur AND a visibility flip — this cell says whether the focus half alone is enough.
  await evaluate(chrome, `(() => { window.dispatchEvent(new Event("focus")); return true; })()`);
  await sleep(1200);
  return { supported: true, note: "a focus event on the window, no visibility change" };
}

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}

const MATRIX: Record<string, unknown> = {};
/** ONE FILE, WRITTEN AFTER EACH VIEWPORT, so a run that throws at 390x844 still leaves what 1280x800
 *  measured - the cells are the report, and a report only a green run leaves is a report nobody can read
 *  when the question is "what did it do" rather than "is it fixed". */
const writeReport = () =>
  Deno.writeTextFile(
    EVIDENCE + "/report.json",
    JSON.stringify({ matrix: MATRIX, claims }, null, 1) + "\n",
  );
/** THE CELLS. Each method once with a CLEAN buffer - which is the owner's own case, and the only state a
 *  read is even allowed in - and the two that reproduce it once more WITH A TYPED BYTE, because "and
 *  anything typed is gone" is a separate claim and "dirty" is what gates the re-read. */
const CELLS: { method: Method; typed: boolean }[] = [
  ...([
    "lifecycle-frozen",
    "visibility-override",
    "another-tab",
    "visibilitychange-event",
    "focus-event",
  ] as Method[])
    .map((method) => ({ method, typed: false })),
  { method: "another-tab", typed: true },
  { method: "visibilitychange-event", typed: true },
];

for (const viewport of [{ w: 1280, h: 800 }, { w: 390, h: 844 }]) {
  const tag = viewport.w + "x" + viewport.h;
  const chrome = await launchChrome({ width: viewport.w, height: viewport.h });
  try {
    await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: FRAME_VIS });
    await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: DOC_START });
    await navigate(chrome, origin + "/session/demo");
    await until(chrome, `document.querySelectorAll("#tabs a").length > 0`, { timeoutMs: 8000 });
    const targets = await chrome.cdp.send("Target.getTargets");
    const panelTarget = String(
      ((targets.result as { targetInfos?: { targetId: string; type: string }[] }).targetInfos ?? [])
        .find((t) => t.type === "page")?.targetId ?? "",
    );
    // ── THE APP IS SHOWN, drawing a markdown file ──────────────────────────────────────────────────────
    await fetch(origin + "/rig/show", { method: "POST" });
    await until(
      chrome,
      `(() => {
        const f = Array.from(document.querySelectorAll("#appframes > iframe")).find(function (x) { return !x.hidden; });
        if (!f) return false;
        try { return f.contentDocument.getElementById("title").textContent === "kept.md"; } catch (e) { return false; }
      })()`,
      { timeoutMs: 12000, what: tag + ": the app drawing the file" },
    );
    const base = await evaluate<Probe>(chrome, PROBE);
    MATRIX[tag] = { cells: {}, firstDocMark: base.ident?.docMark ?? null };

    for (const { method, typed } of CELLS) {
      const key = typed ? method + "-typed" : method;
      const why = tag + " / " + key;
      // A CELL'S BASELINE IS A VISIBLE PAGE: a method that leaves the tab hidden (lifecycle-frozen did,
      // before `Page.bringToFront` was added) would make the NEXT cell's log a single transition and its
      // reading an echo of a state it did not create.
      if (await evaluate<boolean>(chrome, "document.hidden")) {
        await switchAwayAndBack(chrome, panelTarget, 300);
        await until(chrome, "document.visibilityState === 'visible'", {
          timeoutMs: 6000,
          what: why + ": the page coming back before the cell starts",
        });
      }
      await enterEdit(chrome, why);
      // THE TYPED BYTE, in the cells that ask for it: a cell before it always leaves the buffer clean
      // (backToView discards), so no cell can be reading another one's leftover.
      if (typed) await typeAByte(chrome, why);
      const before = await evaluate<Probe>(chrome, PROBE);
      const beforeRig = await (await fetch(origin + "/rig/state")).json() as RigState;
      const how = await hideAndRestore(chrome, method, panelTarget);
      const after = await evaluate<Probe>(chrome, PROBE);
      const afterRig = await (await fetch(origin + "/rig/state")).json() as RigState;
      const st0 = before.app?.state ?? null;
      const st1 = after.app?.state ?? null;
      const cell: Record<string, unknown> = {
        method,
        typed: false,
        how,
        modeBefore: st0?.mode ?? null,
        modeAfter: st1?.mode ?? null,
        editorBefore: before.app?.editorBox ?? null,
        editorAfter: after.app?.editorBox ?? null,
        classEditingBefore: before.app?.editing ?? null,
        classEditingAfter: after.app?.editing ?? null,
        dirtyBefore: st0?.dirty ?? null,
        dirtyAfter: st1?.dirty ?? null,
        textBefore: (st0?.text ?? "").replace(/\n/g, "\\n").slice(0, 40),
        textAfter: (st1?.text ?? "").replace(/\n/g, "\\n").slice(0, 40),
        docMarkBefore: before.ident?.docMark ?? null,
        docMarkAfter: after.ident?.docMark ?? null,
        timeOriginBefore: before.ident?.timeOrigin ?? null,
        timeOriginAfter: after.ident?.timeOrigin ?? null,
        sameDocument: before.ident?.docMark === after.ident?.docMark &&
          before.ident?.timeOrigin === after.ident?.timeOrigin,
        servesBefore: beforeRig.serves,
        servesAfter: afterRig.serves,
        documentRefetched: afterRig.serves !== beforeRig.serves,
        asksDuring: afterRig.asks.length - beforeRig.asks.length,
        srcsTotal: after.srcs.length,
        srcsDuring: after.srcs.length - before.srcs.length,
        framesMade: after.framesMade - before.framesMade,
        framesGone: after.framesGone - before.framesGone,
        panelVisLog: after.visLog - before.visLog,
        frameVisLog: (after.ident?.fvis ?? 0) - (before.ident?.fvis ?? 0),
        panelHiddenNow: after.hidden,
        panelVisNow: after.vis,
        hasFocus: after.hasFocus,
      };
      cell.typed = typed;
      (MATRIX[tag] as { cells: Record<string, unknown> }).cells[key] = cell;
      console.log(tag + " " + key + " " + JSON.stringify(cell));
      // A CELL THAT DID NOT ACTUALLY HIDE THE PAGE SAYS SO, rather than passing for the wrong reason.
      if (how.supported && cell.panelVisLog === 0 && method !== "focus-event") {
        console.log("  NOTE: " + method + " flipped no visibility in the panel's document");
      }
    }
    // ── THE CLAIMS, FROM THE MATRIX: a cell that never came back makes none ─────────────────────────
    const cells = (MATRIX[tag] as { cells: Record<string, Cell> }).cells;
    for (const [key, c] of Object.entries(cells)) {
      check(tag + " / " + key + ": the frame's document is the SAME one", c.sameDocument, true);
      if (!c.how.supported) {
        console.log("  NOTE: " + tag + " / " + key + " was refused by this Chrome: " + c.how.note);
        continue;
      }
      if (c.panelHiddenNow !== false) {
        console.log(
          "  NOTE: " + tag + " / " + key + " left the page HIDDEN, so nothing came back: no claim",
        );
        continue;
      }
      check(
        tag + " / " + key + ": Edit mode SURVIVES the hide and the return",
        c.modeAfter,
        "edit",
      );
      if (c.typed) {
        check(
          tag + " / " + key + ": the byte typed before the switch is still in the buffer",
          String(c.textAfter ?? "").includes("Z"),
          true,
        );
      }
    }
    // A PICTURE OF THE STATE THE REPORT IS ABOUT: still editing, after a real switch away and back.
    await enterEdit(chrome, tag + " / final");
    await switchAwayAndBack(chrome, panelTarget, 700);
    const final = await evaluate<Probe>(chrome, PROBE);
    await screenshot(chrome, EVIDENCE + "/" + tag + "-after-a-switch.png");
    console.log(tag + " final " + JSON.stringify({ mode: final.app?.state?.mode ?? null }));
    check(
      tag + " / final: Edit mode SURVIVES a real switch away and back",
      final.app?.state?.mode ?? null,
      "edit",
    );
    check(
      tag + " / final: the frame's document is still the one it started as",
      final.ident?.docMark ?? null,
      base.ident?.docMark,
    );
    await writeReport();
  } finally {
    await chrome.stop();
    await chrome.removeProfile();
  }
}

await writeReport();
const bad = claims.filter((c) => !c.ok);
console.log("");
console.log(claims.map((c) => (c.ok ? "ok   " : "FAIL ") + c.claim).join("\n"));
await server.shutdown();
if (bad.length) {
  console.log("");
  console.log(bad.length + " claim(s) false: " + bad.map((c) => c.claim).join("; "));
  Deno.exit(1);
}
console.log("");
console.log(claims.length + " claims, all true. Evidence: " + EVIDENCE);
