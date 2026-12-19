#!/usr/bin/env -S deno run -A
// rig: local
/**
 * **THE APP FRAME'S CONSOLE, AND THE ATTRIBUTE THAT MADE IT DIRTY** (2026-11-06).
 *
 * The owner's console said, on every app open:
 *
 *   "An iframe which has both allow-scripts and allow-same-origin for its sandbox attribute can escape
 *    its sandboxing."   makeFrame  client/panel.js  (mountApp <- restoreOpenApps <- drawTabs <- refreshTabs)
 *
 * So this rig drives exactly that stack — the real panel document from the COMMITTED artifact, a real app
 * page under loombot's real page contract, mounted by `restoreOpenApps` after a reload — captures the
 * browser's console, and asserts two things on the same capture code:
 *
 *   1. THE SHIPPED PAGE IS CLEAN: no `security` entry, and no frame in the pool carries a sandbox attribute.
 *   2. THE CAPTURE WORKS: a throwaway iframe given the OLD attribute string ("allow-scripts allow-forms
 *      allow-same-origin allow-downloads") DOES produce the warning. Without this the first claim is a
 *      statement about a listener that might never have been wired.
 *
 * Plus the app still working, which is what "the warning is gone" is worth nothing without: it renders, a
 * real mouse press on its own button is answered, and its one `__event` fetch answers.
 *
 *     deno run -A test/browser-test/frame_sandbox_console.ts [--evidence <dir>]
 *
 * Two viewports, because the panel is a different layout on each: 390x844 and 1280x800. Not part of
 * `deno test` — it needs Chrome, like the rest of this directory.
 */
import { evaluate, launchChrome, navigate, screenshot, until } from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
// THE FLAVOUR'S ARTIFACT: this tree's committed page_assets.json, or (--before <tree>) a `git archive HEAD`
// extraction of an older one. `servedPage`/`assetResponse` read the artifact of the tree they live in, so the
// whole document comes from THAT tree and only the flag differs — which is what makes before/after one run.
const BEFORE = (() => {
  const i = Deno.args.indexOf("--before");
  return i >= 0 ? Deno.args[i + 1] : null;
})();
const assets = BEFORE
  ? await import("file://" + BEFORE + "/loombot/page_assets.ts")
  : await import("../../loombot/page_assets.ts");
const { assetResponse, servedPage } = assets as typeof import("../../loombot/page_assets.ts");
import { appPageSnippet } from "../../loombot/routes.ts";

const EVIDENCE = await evidence("frame-sandbox");
const WARNING = "both allow-scripts and allow-same-origin";
/** THE ATTRIBUTE AS IT SHIPPED UNTIL THIS CARD — the positive control's input, and nothing else's. */
const OLD_SANDBOX = "allow-scripts allow-forms allow-same-origin allow-downloads";
/** THE HONEST SANDBOX — the one that isolates. Measured here for what it costs, not adopted. */
const NO_SAME_ORIGIN = "allow-scripts allow-forms allow-downloads";
const APP = "demo1";
const HERE = "demo";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The app: what it is, a button of its own, and its one read. Nothing here knows about sandboxes. */
function appPage(): string {
  return `<!doctype html><meta charset="utf-8"><title>${APP}</title>` + appPageSnippet() + `
<body style="margin:0;font:14px system-ui;background:#11131a;color:#ddd">
<h1 id="who">${APP}</h1>
<button id="bump" type="button">press me</button>
<p id="count">0</p>
<p id="read">not read</p>
<script>
window.__cells = { pressed: 0, read: null, origin: location.origin };
function cell(k, fn) { try { window.__cells[k] = fn(); } catch (e) { window.__cells[k] = 'THROWS ' + e.name; } }
cell('cookie', function () { return document.cookie || '(none)'; });
cell('storage', function () { localStorage.setItem('k', 'v'); return localStorage.getItem('k'); });
setTimeout(function () {
  cell('cookie', function () { return document.cookie || '(none)'; });
  try { parent.postMessage({ loomCells: window.__cells }, '*'); } catch (e) { /* nothing */ }
}, 900);
document.getElementById('bump').addEventListener('click', function () {
  window.__cells.pressed++;
  document.getElementById('count').textContent = String(window.__cells.pressed);
});
fetch(location.pathname.replace(/\\/+$/, '') + '/__event', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ event: 'read', data: {} }),
}).then(function (r) { return r.json().then(function (b) {
  window.__cells.read = b.action || String(r.status);
  document.getElementById('read').textContent = window.__cells.read;
}); }).catch(function (e) {
  window.__cells.read = 'THROWS ' + e.name;
  document.getElementById('read').textContent = window.__cells.read;
});
</` + `script></body>`;
}

let sockHeld: WebSocket | null = null;
const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, (req) => {
  const u = new URL(req.url);
  const path = u.pathname;
  if (path === "/favicon.ico") return new Response(null, { status: 204 });
  if (path === "/assets/theme.css") {
    return new Response(":root{--bg:#0b0d12;--fg:#ddd}", {
      headers: { "content-type": "text/css" },
    });
  }
  if (path === "/session/" + HERE) {
    return new Response(servedPage({ rows: [], provider: null, closeable: false }), {
      // A SESSION COOKIE, because one of the cells is whether an app can read it: the panel is what sets it
      // (it is loombot's own origin), so the frame that is same-origin has it and an opaque frame does not.
      headers: { "content-type": "text/html; charset=utf-8", "set-cookie": "sid=abc; Path=/" },
    });
  }
  if (path.startsWith("/assets/")) {
    return assetResponse(path, req) ?? new Response("no such asset", { status: 404 });
  }
  if (path === "/apis/sessions") return json(200, []);
  if (path === "/session/" + HERE + "/apps") {
    return json(200, {
      ok: true,
      apps: [{
        id: APP,
        name: APP,
        title: APP,
        player: true,
        viewers: 1,
        version: 1,
        etag: '"00000001"',
        reveal: 0,
      }],
    });
  }
  if (path === "/session/" + HERE + "/ws" && req.headers.get("upgrade") === "websocket") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onopen = () => {
      sockHeld = socket;
    };
    socket.onclose = () => {
      if (sockHeld === socket) sockHeld = null;
    };
    socket.onmessage = () => {};
    return response;
  }
  const appMatch = /^\/session\/demo\/app\/([^/]+)(?:\/(.*))?$/.exec(path);
  if (appMatch) {
    const rest = appMatch[2] ?? "";
    if (req.method === "POST" && rest === "__event") {
      return json(200, { action: "read", data: { ok: true } });
    }
    if (rest === "" || rest === "index.html") {
      return new Response(appPage(), { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    return new Response("no such file in this rig", { status: 404 });
  }
  return new Response("no such route in this rig: " + path, { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

type Entry = { phase: string; kind: string; source: string; level: string; text: string };

const results: Record<string, unknown> = { origin, viewports: {} as Record<string, unknown> };

for (const vp of [{ w: 390, h: 844 }, { w: 1280, h: 800 }]) {
  const chrome = await launchChrome({ width: vp.w, height: vp.h });
  const log: Entry[] = [];
  let phase = "loaded";
  const push = (kind: string, p: Record<string, unknown>) => {
    const e = (p.entry ?? p) as Record<string, unknown>;
    log.push({
      phase,
      kind,
      source: String(e.source ?? (p.type as string) ?? ""),
      level: String(e.level ?? (p.type as string) ?? ""),
      text: String(e.text ?? JSON.stringify(p.args ?? p).slice(0, 300)),
    });
  };
  chrome.on("Log.entryAdded", (p) => push("Log.entryAdded", p));
  chrome.on("Runtime.consoleAPICalled", (p) => push("console", p));
  chrome.on("Runtime.exceptionThrown", (p) => push("exception", p));
  await chrome.cdp.send("Log.enable");

  try {
    // ── A. the page on its own: no app has ever been open, so no frame has ever been built ──
    phase = "A:first-load";
    await navigate(chrome, origin + "/session/" + HERE);
    await new Promise((r) => setTimeout(r, 300));
    await new Promise((r) => setTimeout(r, 600));

    // ── B. THE RESTORE: seed what `saveOpenApps` writes, reload, and let restoreOpenApps mount the app ──
    phase = "B:restore";
    await evaluate(
      chrome,
      `sessionStorage.setItem("loom.apps.${HERE}", JSON.stringify({ v: 2, apps: ["${APP}"], opened: "${APP}" })), 1`,
    );
    await navigate(chrome, origin + "/session/" + HERE);
    const mounted = await until<number>(
      chrome,
      `document.querySelectorAll("#appframes > iframe").length`,
      { timeoutMs: 15000, what: "a frame in the pool" },
    );
    // the app's own document says it drew and read
    const appCells = await until<{ pressed: number; read: string | null; origin: string }>(
      chrome,
      `(() => { const f = document.querySelector("#appframes > iframe");
        if (!f || !f.contentDocument) return null;
        const c = f.contentDocument.defaultView.__cells;
        return c && c.read ? JSON.parse(JSON.stringify(c)) : null; })()`,
      { timeoutMs: 15000, what: "the app's own read to answer" },
    );
    const shape = await evaluate<{ attribute: string | null; shown: boolean }>(
      chrome,
      `(() => { const f = document.querySelector("#appframes > iframe");
        return { attribute: f.getAttribute("sandbox"), shown: document.body.dataset.app === "on",
                 maybeSandbox: "sandbox" in f ? !!f.sandbox : null }; })()`,
    );
    const shotB = EVIDENCE + `/panel-${vp.w}x${vp.h}.png`;
    await Deno.mkdir(EVIDENCE, { recursive: true });
    await screenshot(chrome, shotB);

    // ── C. A REAL MOUSE PRESS INSIDE THE FRAME, at the button's own box ──
    phase = "C:press";
    const box = await evaluate<{ x: number; y: number }>(
      chrome,
      `(() => { const f = document.querySelector("#appframes > iframe");
        const r = f.getBoundingClientRect();
        const b = f.contentDocument.getElementById("bump").getBoundingClientRect();
        return { x: Math.round(r.left + b.left + b.width / 2), y: Math.round(r.top + b.top + b.height / 2) }; })()`,
    );
    for (const type of ["mousePressed", "mouseReleased"]) {
      await chrome.cdp.send("Input.dispatchMouseEvent", {
        type,
        x: box.x,
        y: box.y,
        button: "left",
        clickCount: 1,
      });
    }
    await new Promise((r) => setTimeout(r, 400));
    const pressed = await evaluate<{ cells: number; drawn: string }>(
      chrome,
      `(() => { const f = document.querySelector("#appframes > iframe");
        return { cells: f.contentDocument.defaultView.__cells.pressed,
                 drawn: f.contentDocument.getElementById("count").textContent }; })()`,
    );

    // ── D. THE SECOND RESTORE: a reload again, so makeFrame runs once more and the app comes back ──
    phase = "D:restore-again";
    await navigate(chrome, origin + "/session/" + HERE);
    await until<number>(chrome, `document.querySelectorAll("#appframes > iframe").length`, {
      timeoutMs: 15000,
      what: "the restored frame",
    });
    await until(
      chrome,
      `(() => { const f = document.querySelector("#appframes > iframe");
        return !!(f && f.contentDocument && f.contentDocument.defaultView.__cells.read); })()`,
      { timeoutMs: 15000, what: "the restored app's read" },
    );

    // ── E. THE POSITIVE CONTROL: the capture must see the warning for the OLD attribute ──
    phase = "E:control";
    await evaluate(
      chrome,
      `(function () {
        var f = document.createElement("iframe");
        f.id = "control";
        f.setAttribute("sandbox", ${JSON.stringify(OLD_SANDBOX)});
        f.src = "/session/${HERE}/app/${APP}/";
        document.body.appendChild(f);
        return 1;
      })()`,
    );
    await new Promise((r) => setTimeout(r, 1500));

    // ── F. THE OTHER CHOICE, MEASURED: the same app under the sandbox that would actually isolate it ──
    phase = "F:no-same-origin";
    await evaluate(
      chrome,
      `(function () {
        var f = document.createElement("iframe");
        f.id = "opaque";
        f.setAttribute("sandbox", ${JSON.stringify(NO_SAME_ORIGIN)});
        f.src = "/session/${HERE}/app/${APP}/";
        document.body.appendChild(f);
        window.__opaque = null;
        addEventListener("message", function (e) {
          if (e.data && e.data.loomCells) window.__opaque = e.data.loomCells;
        });
        return 1;
      })()`,
    );
    const opaque = await until<Record<string, unknown>>(chrome, "window.__opaque", {
      timeoutMs: 15000,
      what: "the opaque frame's own cells",
    });
    const opaqueReadableFromParent = await evaluate<{ doc: string; origin: string }>(
      chrome,
      `(() => { const f = document.getElementById("opaque");
        try { return { doc: String(!!f.contentDocument), origin: String(f.contentWindow.location.origin) }; }
        catch (e) { return { doc: "THROWS " + e.name, origin: "THROWS " + e.name }; } })()`,
    );

    const warning = (e: Entry) => e.text.includes(WARNING);
    const shippedPhases = (e: Entry) => e.phase !== "E:control";
    const security = log.filter((e) => shippedPhases(e) && /security/i.test(e.source + e.level));

    (results.viewports as Record<string, unknown>)[vp.w + "x" + vp.h] = {
      mounted,
      frameSandboxAttribute: shape.attribute,
      frameShown: shape.shown,
      appCells,
      pressed: pressed.cells,
      drawnCount: pressed.drawn,
      consoleEntries: log.length,
      securityEntriesOnTheShippedPage: security.map((e) =>
        e.phase + " " + e.source + "/" + e.level + ": " + e.text
      ),
      warningAnywhere: log.filter(warning).map((e) => e.phase + " " + e.source + "/" + e.level),
      warningInControlPhase: log.filter((e) => e.phase === "E:control" && warning(e)).length,
      // WHAT THE HONEST SANDBOX WOULD COST, measured in this same document: the app's own cells from
      // inside an opaque frame, and what the panel can still read out of it.
      noSameOrigin: { cells: opaque, panelReads: opaqueReadableFromParent },
      screenshot: shotB,
      log,
    };
  } finally {
    await chrome.stop();
    await chrome.removeProfile();
  }
}
sockHeld = null;
await server.shutdown();

await Deno.mkdir(EVIDENCE, { recursive: true });
// A trailing newline, because `deno fmt --check` is part of `deno task check` and this file is committed.
await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(results, null, 2) + "\n");

// ── THE CLAIMS ──
const bad: string[] = [];
for (
  const [name, raw] of Object.entries(results.viewports as Record<string, Record<string, unknown>>)
) {
  const v = raw as Record<string, unknown>;
  const cells = v.appCells as { pressed: number; read: string | null; origin: string };
  // IN `--before` MODE THE CLAIMS INVERT: the artifact under test is the OLD one, and a run that found it
  // clean would mean the capture was measuring nothing at all.
  if (BEFORE) {
    if (v.frameSandboxAttribute === null) {
      bad.push(
        name + ": BEFORE: the frame carries NO sandbox, so the " +
          "tree under test is not the old one",
      );
    }
    if ((v.warningInControlPhase as number) === 0) {
      bad.push(name + ": BEFORE: no warning at all — capture dead");
    }
    if (
      (v.securityEntriesOnTheShippedPage as string[]).some((s) => s.includes(WARNING)) === false
    ) {
      bad.push(name + ": BEFORE: the shipped page did not log the warning this card is about");
    }
    continue;
  }
  if (v.frameSandboxAttribute !== null) bad.push(name + ": the frame carries a sandbox attribute");
  if (v.frameShown !== true) bad.push(name + ": the app is not on screen");
  if ((v.consoleEntries as number) === 0) {
    bad.push(name + ": NOTHING was captured — the listener is not wired");
  }
  if ((v.securityEntriesOnTheShippedPage as string[]).length > 0) {
    bad.push(
      name + ": the shipped page logged " + JSON.stringify(v.securityEntriesOnTheShippedPage),
    );
  }
  if (v.pressed !== 1 || v.drawnCount !== "1") {
    bad.push(name + ": the app's button did not answer a real press");
  }
  if (!cells.read || cells.read.startsWith("THROWS")) {
    bad.push(name + ": the app's own read did not answer");
  }
  if ((v.warningInControlPhase as number) === 0) {
    bad.push(name + ": the OLD attribute produced NO warning — the capture proves nothing");
  }
  if (cells.origin !== origin) {
    bad.push(name + ": the app's origin is not this page's (" + cells.origin + ")");
  }
}
console.log(JSON.stringify(
  {
    viewports: Object.fromEntries(
      Object.entries(results.viewports as Record<string, Record<string, unknown>>).map((
        [k, v],
      ) => [k, {
        frameSandboxAttribute: v.frameSandboxAttribute,
        securityEntries: v.securityEntriesOnTheShippedPage,
        warningInControlPhase: v.warningInControlPhase,
        noSameOrigin: v.noSameOrigin,
        app: v.appCells,
        pressed: v.pressed,
        drawnCount: v.drawnCount,
      }]),
    ),
    evidence: EVIDENCE,
  },
  null,
  2,
));
// Eight checks per viewport (three in --before mode).
judged(Object.keys(results.viewports as Record<string, unknown>).length * (BEFORE ? 3 : 8));
if (bad.length) {
  console.error("FAILED:\n  " + bad.join("\n  "));
  Deno.exit(1);
}
console.log("ALL CLAIMS HOLD");
