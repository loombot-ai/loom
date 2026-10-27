// THE HOUSE BROWSER RIG FOR THE FILE VIEWER AND THE BOARD — real Chrome, the REAL page bytes, a REAL
// touch on a phone viewport, and the page-contract snippet spliced into the page exactly as loomd serves
// it. Card t20261027-025619-fb7e: one phone screenshot stacked a folder's listing under a file's facts,
// another showed a dead Close, a third showed a 10px crumb sliver, and the old rig was green through all
// of them because it only ever clicked a FRESH page at desktop width.
//
// What this file claims, in order:
//
//   1-4  show(folder) lists; rows keep name + size·mtime (dirs marked /); the head names the folder
//        ROOT-relative ("loom" for the root); a file view's crumb is the chain of FOLDER names, never the
//        file; the ".." row and a crumb segment both go up.
//   5    THE PHONE (390x844, Input.dispatchTouchEvent — a real touch, not element.click()): taps go
//        through on a fresh listing AND after the stacked state, and the crumb band is not a sliver.
//   6    THE STACK: a kept FILE read repaints while a FOLDER show lands mid-import (a delayed code.js makes
//        that deterministic) -> EXACTLY ONE kind's chrome. And the reverse direction (kept listing, file
//        show) too.
//   7    The other kinds' chrome is gone after a transition: the PDF's hint/pdf, the code file's editor,
//        the truncation notice, and an EMPTY show clearing facts/noEdit/crumb/listing.
//   8    CLOSE WORKS WITH THE CHANNEL DOWN, for BOTH apps, through the one shared verb: the page posts
//        {type:"loom/app-close"}, the panel deregisters the frame and folds, and the sentence says what the
//        page CANNOT do. The app may answer `detached` (durable) or refuse the ask at all.
//
// THE TRAPS this rig was built through, kept because they cost the time: element.click() fires a click no
// browser would; a same-frame answer looks exactly like a dead tap; a warm module cache hides the await a
// real repaint has; and a fake frame whose `display` is an absolute path cannot catch a server-side leak.
import { evaluate, launchChrome, navigate, press, screenshot, until } from "./cdp.ts";
import { appPageSnippet } from "../../loomd/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";

const VIEWER = new URL("../../loom/library/file-viewer/page/", import.meta.url).pathname;
const BOARD = new URL("../../loom/library/task-board/page/", import.meta.url).pathname;
const OUT = "/tmp/loom-folder-check/";
await Deno.mkdir(OUT, { recursive: true });
const ROOT = "/rig/loom";

// ── the frames the app would send (shapes only: the server's own claims are `tests/app_viewer_test.ts`) ─
const entry = (name: string, path: string, dir: boolean, bytes = 0) => ({
  name,
  path,
  dir,
  bytes: dir ? 0 : bytes,
  mtime: 1730000000000,
});
const crumbs = (...names: string[]) => {
  const out = [{ name: "loom", path: ROOT }];
  let at = ROOT;
  for (const n of names) {
    at = at + "/" + n;
    out.push({ name: n, path: at });
  }
  return out;
};
const tall = Array.from(
  { length: 60 },
  (_, i) =>
    "<p>Paragraph " + i +
    " of a long changelog, enough to make main far taller than the screen.</p>",
).join("");
const rootListing = {
  kind: "listing",
  path: ROOT,
  display: "loom",
  version: 1,
  editable: false,
  noEdit:
    "a folder is not a file — the rows below open, and a file in the folder is the thing to read or edit",
  entries: [
    entry("client", ROOT + "/client", true),
    entry("loomd", ROOT + "/loomd", true),
    entry("shared", ROOT + "/shared", true),
    entry("CHANGELOG.md", ROOT + "/CHANGELOG.md", false, 8700),
    entry("panel.js", ROOT + "/panel.js", false, 41000),
    entry("a.pdf", ROOT + "/a.pdf", false, 12000),
    entry("b.txt", ROOT + "/b.txt", false, 9000000),
    entry("c.md", ROOT + "/c.md", false, 10),
  ],
  note: "",
};
const clientListing = {
  ...rootListing,
  path: ROOT + "/client",
  display: "client",
  entries: [
    { ...entry("..", ROOT, true), up: true },
    entry("panel.js", ROOT + "/client/panel.js", false, 41000),
  ],
};
const fileFrame = {
  kind: "markdown",
  path: ROOT + "/CHANGELOG.md",
  display: "CHANGELOG.md",
  version: 1,
  text: "# Changelog\n\n" + tall,
  html: "<h1>Changelog</h1>" + tall,
  hash: "h-md",
  bytes: 8700,
  lines: 126,
  editable: false,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const codeFrame = {
  kind: "code",
  path: ROOT + "/panel.js",
  display: "panel.js",
  version: 1,
  text: "export const x = 1;\n".repeat(20),
  hash: "h-js",
  bytes: 41000,
  lines: 20,
  editable: true,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const pdfFrame = {
  kind: "pdf",
  path: ROOT + "/a.pdf",
  display: "a.pdf",
  version: 1,
  asset: "a.pdf",
  mime: "application/pdf",
  bytes: 12000,
  lines: 0,
  editable: false,
  noEdit: "",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const truncFrame = {
  kind: "markdown",
  path: ROOT + "/b.txt",
  display: "b.txt",
  version: 1,
  text: "# big\n",
  html: "<h1>big</h1>",
  hash: "h-big",
  bytes: 9000000,
  lines: 9,
  editable: false,
  noEdit: "",
  truncated: { note: "showing the first 2 MiB — the file is 9 MiB" },
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const noEditFrame = {
  kind: "code",
  path: ROOT + "/c.md",
  display: "c.md",
  version: 1,
  text: "binary-ish",
  hash: "h-bin",
  bytes: 10,
  lines: 1,
  editable: false,
  noEdit: "this file is not UTF-8 text, so it cannot be saved from here",
  truncated: null,
  line: null,
  by: "agent",
  crumbs: crumbs(),
};
const emptyFrame = {
  kind: "empty",
  path: "",
  display: "",
  version: 1,
  editable: false,
  noEdit: "",
  bytes: 0,
  lines: 0,
  text: "",
  hash: "",
  truncated: null,
  line: null,
  by: "agent",
};
const byPath: Record<string, unknown> = {
  [ROOT]: rootListing,
  [ROOT + "/client"]: clientListing,
  [ROOT + "/client/panel.js"]: codeFrame,
  [ROOT + "/CHANGELOG.md"]: fileFrame,
  [ROOT + "/panel.js"]: codeFrame,
  [ROOT + "/a.pdf"]: pdfFrame,
  [ROOT + "/b.txt"]: truncFrame,
  [ROOT + "/c.md"]: noEditFrame,
};
const boardFrame = {
  records: [],
  at: "2026-10-27T00:00:00.000Z",
  board: "rig",
  showing: null,
};

// ── the stand-in loomd + the app servers ────────────────────────────────────────────────────────────
let current: unknown = rootListing;
/**
 * How many READS fail next — `ready`/`reload` only, and that precision is the trap this rig paid for:
 * a page being LEFT sends `gone` on its way out, and a count of "the next ask" was spent by the unload
 * instead of by the reload's first read — so the new page's `ready` was answered with the OLD frame.
 */
let refuseReads = 0;
/** A COLD MODULE FETCH: the repaint of a kept read awaits this import, and a warm cache hides the await. */
let slowCodeMs = 0;
/** What the app answers a Close: "detached" (durable: it declines) or "refuse" (never heard). */
let closeMode = "detached";
const asks: { app: string; event: string; path?: string }[] = [];
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HARNESS = (app: string) =>
  `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body data-panel="open">
<iframe id="app" src="/a/w1/app/${app}/?v=panel1" sandbox="allow-scripts allow-forms allow-same-origin"></iframe>
<script>
window.__posts = [];
window.__sentences = [];
addEventListener("message", function (e) {
  var d = e.data;
  if (!d || d.type !== "loom/app-close") return;
  window.__posts.push(d.type);
  // WHAT THE PAGE SAID, read while it is still there: the sentence is part of the fix.
  try {
    var doc = document.getElementById("app").contentDocument;
    var s = doc.getElementById("status") || doc.getElementById("note") || doc.getElementById("channel");
    window.__sentences.push(s ? s.textContent : "");
  } catch (x) { window.__sentences.push("(unreadable)"); }
  // THE PANEL'S HALF, in the two lines the real one takes: deregister the frame, fold the panel.
  var f = document.getElementById("app");
  if (f) f.remove();
  document.body.dataset.panel = "folded";
});
</script></body></html>`;

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.pathname.endsWith("__event")) {
    const app = url.pathname.includes("/app/board/") ? "board" : "viewer";
    const body = await req.json();
    const path = body.data && body.data.path;
    asks.push({ app, event: body.event, path });
    if (refuseReads > 0 && (body.event === "ready" || body.event === "reload")) {
      refuseReads -= 1;
      return json(503, { reason: "the rig is standing in for a restarting loomd" });
    }
    if (app === "board") {
      if (body.event === "close") {
        return closeMode === "refuse"
          ? json(503, { reason: "the rig is standing in for a restarting loomd" })
          : json(200, { action: "detached", data: { reason: "the Close button" } });
      }
      return json(200, { action: "board", data: boardFrame });
    }
    if (body.event === "open_path") {
      current = byPath[String(path)] ?? rootListing;
      return json(200, { action: "show", data: current });
    }
    if (body.event === "close") {
      return closeMode === "refuse"
        ? json(503, { reason: "the rig is standing in for a restarting loomd" })
        : json(200, { action: "detached", data: { reason: "the Close button" } });
    }
    if (body.event === "ready" || body.event === "reload") {
      return json(200, { action: "show", data: current });
    }
    return json(200, { action: "ack", data: {} });
  }
  if (req.method === "GET" && url.pathname === "/panel") {
    const app = url.searchParams.get("app") === "board" ? "board" : "viewer";
    return new Response(HARNESS(app), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.pathname === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  const appDir = url.pathname.includes("/app/board/") ? BOARD : VIEWER;
  for (const name of ["app.js", "code.js", "codemirror.js"]) {
    if (url.pathname.endsWith("/" + name)) {
      if (name === "code.js" && slowCodeMs > 0) {
        await new Promise((r) => setTimeout(r, slowCodeMs));
      }
      return new Response(await Deno.readTextFile(appDir + name), {
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    }
  }
  if (/\/a\/[^/]+\/app\/[^/]+\/?$/.test(url.pathname)) {
    const html = await Deno.readTextFile(appDir + "index.html");
    const headEnd = html.indexOf(">", html.search(/<head\b[^>]*>/i)) + 1;
    const spliced = html.slice(0, headEnd) + appPageSnippet() + html.slice(headEnd);
    return new Response(spliced, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;
const appUrl = (name: string, v: string) => origin + "/a/w1/app/" + name + "/?v=" + v;
const panelUrl = (name: string) => origin + "/panel?app=" + name;

// ── claims, the page's state, and the two inputs ────────────────────────────────────────────────────
const claims: { claim: string; ok: boolean; saw: unknown; want?: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}
/** A claim about a condition, with what was actually seen when it fails. */
function holds(claim: string, ok: boolean, saw: unknown): void {
  claims.push({ claim, ok, saw });
}

/** The page's own state, from the top document or from inside the panel's iframe. `D` is its `document`. */
const stateOf = (D: string) =>
  `(() => {
  const $ = (id) => ${D}.getElementById(id);
  const rows = ${D}.querySelectorAll("#listrows li.row");
  const crumb = $("crumb");
  const r = crumb.getBoundingClientRect();
  return {
    rows: rows.length,
    dirs: ${D}.querySelectorAll("#listrows li.row[data-dir]").length,
    first: rows.length ? rows[0].textContent : null,
    names: Array.from(rows).map((x) => x.getAttribute("data-name")),
    fileAt: (() => {
      const f = Array.from(rows).find((x) => !x.hasAttribute("data-dir"));
      return f && f.querySelector(".at") ? f.querySelector(".at").textContent : "";
    })(),
    head: ($("listdir") || {}).textContent || null,
    listOn: $("list").classList.contains("on"),
    facts: ($("facts") || {}).textContent || "",
    noedit: ($("noedit") || {}).textContent || "",
    notice: ($("notice") || {}).textContent || "",
    crumbOn: crumb.classList.contains("on"),
    crumbText: crumb.textContent,
    crumbSegs: crumb.querySelectorAll("button[data-path]").length,
    crumbH: Math.round(r.height),
    crumbDisplay: getComputedStyle(crumb).display,
    viewShown: getComputedStyle($("view")).display !== "none",
    viewLen: $("view").innerHTML.length,
    editorShown: getComputedStyle($("editor")).display !== "none",
    pdfOn: $("pdf").classList.contains("on"),
    imgOn: $("img").classList.contains("on"),
    hintOn: $("hint").classList.contains("on"),
    bodyClass: ${D}.body.className,
    status: ($("status") || {}).textContent || "",
  };
})()`;
const centreOf = (sel: string, D = "document") =>
  `(() => {
  const el = ${D}.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height) };
})()`;
// deno-lint-ignore no-explicit-any
type C = any;
async function touch(chrome: C, x: number, y: number): Promise<void> {
  await chrome.cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y, id: 1, radiusX: 2, radiusY: 2, force: 1 }],
  });
  await chrome.cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ═══ 1-4. THE VIEWER AT DESKTOP WIDTH: the listing, the crumb, the way back ═════════════════════════
console.log("== viewer: listing, crumb, rows ==");
const desk = await launchChrome({ width: 760, height: 620 });
try {
  current = rootListing;
  await navigate(desk, appUrl("viewer", "d1"));
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const s1 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("1. show(folder): 8 rows, 3 dirs marked with /, the head is the root's NAME", {
    rows: s1.rows,
    dirs: s1.dirs,
    first: s1.first,
    head: s1.head,
    crumbOn: s1.crumbOn,
    listOn: s1.listOn,
    viewShown: s1.viewShown,
  }, {
    rows: 8,
    dirs: 3,
    first: "client/Oct 26, 2024",
    head: "loom",
    crumbOn: false,
    listOn: true,
    viewShown: false,
  });
  holds(
    "1b. a file row keeps its size and its date",
    (s1.fileAt as string).includes("·"),
    s1.fileAt,
  );
  await screenshot(desk, OUT + "1-listing.png");

  const cClient = await evaluate<{ x: number; y: number }>(
    desk,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await press(desk, cClient.x, cClient.y);
  await until(
    desk,
    "document.getElementById('listdir') && document.getElementById('listdir').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  const s2 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check("2. clicking a folder enters its listing, named root-relative", {
    head: s2.head,
    rows: s2.rows,
    names: s2.names,
  }, { head: "client", rows: 2, names: ["..", "panel.js"] });
  const cUp = await evaluate<{ x: number; y: number }>(desk, centreOf("#listrows li.row[data-up]"));
  await press(desk, cUp.x, cUp.y);
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "2b. the .. row goes back up",
    (await evaluate<Record<string, unknown>>(desk, stateOf("document"))).head,
    "loom",
  );

  const cFile = await evaluate<{ x: number; y: number }>(
    desk,
    centreOf("#listrows li.row[data-path='/rig/loom/CHANGELOG.md']"),
  );
  await press(desk, cFile.x, cFile.y);
  await until(desk, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 5000 });
  const s3 = await evaluate<Record<string, unknown>>(desk, stateOf("document"));
  check(
    "3. a file shows: the listing leaves, the facts are the file's, no file name in the crumb",
    {
      listOn: s3.listOn,
      rows: s3.rows,
      facts: s3.facts,
      crumbOn: s3.crumbOn,
      crumbText: s3.crumbText,
      crumbSegs: s3.crumbSegs,
      crumbNamesTheFile: (s3.crumbText as string).includes("CHANGELOG.md"),
      viewShown: s3.viewShown,
    },
    {
      listOn: false,
      rows: 0,
      facts: "Markdown\u00a0· 8.5\u00a0KiB\u00a0· 126\u00a0lines",
      crumbOn: true,
      crumbText: "loom",
      crumbSegs: 1,
      crumbNamesTheFile: false,
      viewShown: true,
    },
  );
  // **THE HEAD PRINTS THE NAME ONCE** (2026-10-27): `#title` is the name and `#path` is where it sits, so
  // a file at the app's root must leave `#path` EMPTY — the phone screenshot of a doubled
  // "CHANGELOG.md CHANGELOG.md" is what this claim is for. Read from the two spans, not the pixels.
  const head = await evaluate<{ t: string; p: string }>(
    desk,
    "({ t: document.getElementById('title').textContent, p: document.getElementById('path').textContent })",
  );
  check("3b. the head names the file ONCE, and #path is where it sits (empty at the root)", head, {
    t: "CHANGELOG.md",
    p: "",
  });
  await screenshot(desk, OUT + "3-file-crumb.png");

  const cSeg = await evaluate<{ x: number; y: number }>(desk, centreOf("#crumb button[data-path]"));
  await press(desk, cSeg.x, cSeg.y);
  await until(desk, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "4. a crumb segment opens that folder's listing",
    (await evaluate<Record<string, unknown>>(desk, stateOf("document"))).head,
    "loom",
  );
} finally {
  await desk.stop();
  await desk.removeProfile();
}

// ═══ 5. THE PHONE: 390x844 and a REAL TOUCH (Input.dispatchTouchEvent, never element.click) ═══════════
console.log("== phone 390x844: real touch ==");
const phone = await launchChrome({ width: 390, height: 844 });
try {
  current = rootListing;
  await navigate(phone, appUrl("viewer", "p1"));
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const t1 = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await touch(phone, t1.x, t1.y);
  await until(
    phone,
    "document.getElementById('listdir') && document.getElementById('listdir').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  const ph2 = await evaluate<Record<string, unknown>>(phone, stateOf("document"));
  check("5a. a TOUCH on a folder row opens its listing", { head: ph2.head, rows: ph2.rows }, {
    head: "client",
    rows: 2,
  });
  const tUp = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#listrows li.row[data-up]"),
  );
  await touch(phone, tUp.x, tUp.y);
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  const t2 = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#listrows li.row[data-path='/rig/loom/CHANGELOG.md']"),
  );
  await touch(phone, t2.x, t2.y);
  await until(phone, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 6000 });
  const ph3 = await evaluate<Record<string, unknown>>(phone, stateOf("document"));
  check("5b. a TOUCH on a file row shows the file", {
    listOn: ph3.listOn,
    viewShown: ph3.viewShown,
    crumbText: ph3.crumbText,
  }, { listOn: false, viewShown: true, crumbText: "loom" });
  holds(
    "5c. the crumb band renders its line at 390px — not a sliver (h=" + ph3.crumbH + "px)",
    (ph3.crumbH as number) >= 28 && ph3.crumbDisplay === "flex" && ph3.crumbSegs === 1,
    { crumbH: ph3.crumbH, crumbDisplay: ph3.crumbDisplay, crumbSegs: ph3.crumbSegs },
  );
  await screenshot(phone, OUT + "5-phone-file-crumb.png");
  const tSeg = await evaluate<{ x: number; y: number }>(
    phone,
    centreOf("#crumb button[data-path]"),
  );
  await touch(phone, tSeg.x, tSeg.y);
  await until(phone, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  check(
    "5d. a TOUCH on the crumb segment goes up to the root",
    (await evaluate<Record<string, unknown>>(phone, stateOf("document"))).head,
    "loom",
  );
} finally {
  await phone.stop();
  await phone.removeProfile();
}

// ═══ 6. THE STACK: a kept FILE read repainting while a FOLDER show lands mid-import ══════════════════
// The phone's screenshot: file facts under a folder's listing. Two facts make it deterministic: the
// reload's FIRST ask fails (the restart window), and code.js is slow, so the kept repaint's
// `await editor()` is still open when the retry's FOLDER frame draws.
console.log("== stacked state (kept file + folder show mid-repaint) ==");
const stack = await launchChrome({ width: 390, height: 844 });
try {
  current = fileFrame;
  await navigate(stack, appUrl("viewer", "s1"));
  await until(stack, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 8000 });
  await sleep(500); // the kept read is written by the draw's tail
  slowCodeMs = 2500;
  refuseReads = 1;
  current = rootListing;
  await navigate(stack, appUrl("viewer", "s2"));
  await until(stack, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 8000,
  });
  await sleep(2600); // past the slow import: the old paint's tail has resumed (and must not have painted)
  const st = await evaluate<Record<string, unknown>>(stack, stateOf("document"));
  check("6. kept FILE read + FOLDER show: EXACTLY ONE kind's chrome (the file's facts gone)", {
    rows: st.rows,
    listOn: st.listOn,
    facts: st.facts,
    noedit: (st.noedit as string).slice(0, 22),
    crumbOn: st.crumbOn,
    viewShown: st.viewShown,
    editorShown: st.editorShown,
    status: st.status,
  }, {
    rows: 8,
    listOn: true,
    facts: "8\u00a0entries",
    noedit: "a folder is not a file",
    crumbOn: false,
    viewShown: false,
    editorShown: false,
    status: "",
  });
  await screenshot(stack, OUT + "6-stacked.png");
  const t3 = await evaluate<{ x: number; y: number }>(
    stack,
    centreOf("#listrows li.row[data-path='/rig/loom/client']"),
  );
  await touch(stack, t3.x, t3.y);
  await until(
    stack,
    "document.getElementById('listdir') && document.getElementById('listdir').textContent === 'client'",
    { timeoutMs: 5000 },
  );
  check(
    "6b. the page still navigates after the raced repaint",
    (await evaluate<Record<string, unknown>>(stack, stateOf("document"))).head,
    "client",
  );

  current = rootListing;
  await navigate(stack, appUrl("viewer", "s3"));
  await until(stack, "document.querySelectorAll('#listrows li.row').length >= 8", {
    timeoutMs: 5000,
  });
  await sleep(400);
  refuseReads = 1;
  current = fileFrame;
  await navigate(stack, appUrl("viewer", "s4"));
  await until(stack, "document.getElementById('view').innerHTML.length > 500", { timeoutMs: 8000 });
  const rev = await evaluate<Record<string, unknown>>(stack, stateOf("document"));
  check("6c. kept LISTING read + FILE show: the listing's chrome is gone, the file's is whole", {
    listOn: rev.listOn,
    rows: rev.rows,
    facts: rev.facts,
    crumbOn: rev.crumbOn,
    crumbText: rev.crumbText,
    viewShown: rev.viewShown,
  }, {
    listOn: false,
    rows: 0,
    facts: "Markdown\u00a0· 8.5\u00a0KiB\u00a0· 126\u00a0lines",
    crumbOn: true,
    crumbText: "loom",
    viewShown: true,
  });
  await screenshot(stack, OUT + "6-reverse.png");
} finally {
  await stack.stop();
  await stack.removeProfile();
}

// ═══ 7. THE OTHER KINDS' CHROME, and the EMPTY show that must clear everything ══════════════════════
console.log("== the other kinds' chrome ==");
const kinds = await launchChrome({ width: 900, height: 700 });
try {
  // WHAT THE APP IS SHOWING IS THE RIG'S ONE GLOBAL (`current`), and section 6 left it on a FILE: a panel
  // is a page arriving at whatever is on show, so this section says which that is before it navigates.
  current = rootListing;
  await navigate(kinds, panelUrl("viewer"));
  const D = "document.getElementById('app').contentDocument";
  try {
    await until(kinds, `${D}.getElementById("list").classList.contains("on")`, { timeoutMs: 8000 });
  } catch {
    // A PAGE THAT DREW NOTHING IS THE ONE FAILURE WITH NO EVIDENCE, so its whole state is printed: the
    // class list, the status line (the page's own sentence about its channel), the crumb, and what the
    // head says. A timeout with only its timeout is a bug report nobody can act on.
    const say = await evaluate<Record<string, unknown>>(
      kinds,
      `(() => {
        const d = ${D};
        const g = (id) => { const n = d.getElementById(id); return n ? { cls: n.className, text: (n.textContent || '').slice(0, 160) } : null; };
        return { href: d.location.href, body: d.body ? d.body.className : '?', list: g('list'), listrows: g('listrows'), status: g('status'), crumb: g('crumb'), head: g('head') };
      })()`,
    );
    throw new Error("the panel's page drew no listing: " + JSON.stringify(say));
  }
  const pressRow = async (path: string, Dd: string) => {
    // A ROW BELOW THE FOLD HAS NO CENTRE ON SCREEN: a real press goes to the viewport, so the row is
    // scrolled into view first (a listed folder can be longer than 700px).
    await evaluate<unknown>(
      kinds,
      `${Dd}.querySelector(${
        JSON.stringify("#listrows li.row[data-path='" + path + "']")
      }).scrollIntoView({ block: "center" })`,
    );
    await sleep(120);
    const c = await evaluate<{ x: number; y: number }>(
      kinds,
      centreOf(`#listrows li.row[data-path='${path}']`, Dd),
    );
    await press(kinds, c.x, c.y);
  };
  const pressCrumb = async (Dd: string) => {
    const c = await evaluate<{ x: number; y: number }>(
      kinds,
      centreOf("#crumb button[data-path]", Dd),
    );
    await press(kinds, c.x, c.y);
  };
  await pressRow(ROOT + "/a.pdf", D);
  await until(kinds, `${D}.getElementById("pdf").classList.contains("on")`, { timeoutMs: 5000 });
  const k1 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7a. a PDF draws the pdf element and, framed, the hint", {
    pdfOn: k1.pdfOn,
    bodyPdf: (k1.bodyClass as string).includes("pdf"),
    hintOn: k1.hintOn,
  }, { pdfOn: true, bodyPdf: true, hintOn: true });
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  const k2 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7b. after a folder show, the PDF's chrome is gone (pdf, body.pdf, hint)", {
    pdfOn: k2.pdfOn,
    bodyPdf: (k2.bodyClass as string).includes("pdf"),
    hintOn: k2.hintOn,
    listOn: k2.listOn,
  }, { pdfOn: false, bodyPdf: false, hintOn: false, listOn: true });

  await pressRow(ROOT + "/panel.js", D);
  await until(kinds, `${D}.body.classList.contains("cm")`, { timeoutMs: 5000 });
  const k3 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7c. a code file shows the editor (body.cm)", {
    editorShown: k3.editorShown,
    cm: (k3.bodyClass as string).includes("cm"),
  }, { editorShown: true, cm: true });
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  const k4 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7d. after a folder show, the editor is gone (body.cm, #editor)", {
    editorShown: k4.editorShown,
    cm: (k4.bodyClass as string).includes("cm"),
  }, { editorShown: false, cm: false });

  await pressRow(ROOT + "/b.txt", D);
  await until(kinds, `${D}.getElementById("notice").classList.contains("on")`, { timeoutMs: 5000 });
  const k5 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  holds(
    "7e. a truncated file says so in #notice",
    (k5.notice as string).includes("first 2 MiB"),
    k5.notice,
  );
  await pressCrumb(D);
  await until(kinds, `${D}.querySelectorAll("#listrows li.row").length >= 8`, { timeoutMs: 5000 });
  check(
    "7f. after a folder show, the truncation notice is gone",
    (await evaluate<Record<string, unknown>>(kinds, stateOf(D))).notice,
    "",
  );

  await pressRow(ROOT + "/c.md", D);
  // THE FILE'S OWN REASON, not the listing's: a folder already puts a sentence in `#noedit`, so waiting
  // for "non-empty" would pass on the frame this press is replacing.
  await until(kinds, `${D}.getElementById("noedit").textContent.includes("not UTF-8")`, {
    timeoutMs: 5000,
  });
  const k6 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  holds(
    "7g. a file that cannot be edited says why",
    (k6.noedit as string).includes("not UTF-8 text"),
    k6.noedit,
  );
  current = emptyFrame;
  await evaluate(
    kinds,
    `document.getElementById('app').contentWindow.postMessage({ type: "loom/app-changed" }, "*")`,
  );
  await sleep(700);
  const k7 = await evaluate<Record<string, unknown>>(kinds, stateOf(D));
  check("7h. an EMPTY show clears every kind's chrome (facts, noEdit, crumb, listing)", {
    facts: k7.facts,
    noedit: k7.noedit,
    crumbOn: k7.crumbOn,
    listOn: k7.listOn,
    rows: k7.rows,
  }, { facts: "", noedit: "", crumbOn: false, listOn: false, rows: 0 });
} finally {
  await kinds.stop();
  await kinds.removeProfile();
}

// ═══ 8. CLOSE WITH THE CHANNEL DOWN — BOTH APPS, through the one shared verb ═════════════════════════
// The panel harness is the parent: it receives {type:"loom/app-close"}, deregisters the frame and folds.
// The app is DURABLE in one run (it answers `detached`) and UNREACHABLE in the other (the ask is refused).
console.log("== Close while detached: viewer and board ==");
const closer = await launchChrome({ width: 900, height: 700 });
const closeCase = async (appName: string, mode: "detached" | "refuse", label: string) => {
  closeMode = mode;
  current = rootListing;
  await navigate(closer, panelUrl(appName));
  const D = "document.getElementById('app').contentDocument";
  await until(closer, `${D}.getElementById("menu")`, { timeoutMs: 8000 });
  await sleep(900); // the first frame drawn
  const cMenu = await evaluate<{ x: number; y: number }>(closer, centreOf("#menu > summary", D));
  await press(closer, cMenu.x, cMenu.y);
  await until(closer, `${D}.getElementById("menu").open === true`, { timeoutMs: 3000 });
  const cClose = await evaluate<{ x: number; y: number }>(closer, centreOf("#close", D));
  await press(closer, cClose.x, cClose.y);
  await until(closer, "window.__posts.length > 0", { timeoutMs: 5000 }).catch(() => {});
  const seen = await evaluate<Record<string, unknown>>(
    closer,
    `({
    posts: window.__posts.slice(),
    sentences: window.__sentences.slice(),
    frame: document.getElementById("app") === null ? "gone" : "here",
    panel: document.body.dataset.panel,
  })`,
  );
  check(`8. Close while ${label} (${appName}): the frame goes locally, the panel folds`, {
    posts: seen.posts,
    frame: seen.frame,
    panel: seen.panel,
  }, { posts: ["loom/app-close"], frame: "gone", panel: "folded" });
  const said = (((seen.sentences as string[]) || [""])[0]) || "";
  holds(
    `8. and the sentence (${label}, ${appName}) says what the page cannot do, never what it can`,
    said.includes("detached") && said.includes("cannot edit or save") &&
      !said.includes("stays running") && !said.includes("Hide"),
    said,
  );
  await screenshot(closer, OUT + "8-close-" + appName + "-" + mode + ".png");
};
try {
  await closeCase("viewer", "detached", "the app is durable and declines");
  await closeCase("viewer", "refuse", "the channel is down");
  await closeCase("board", "detached", "the app is durable and declines");
  await closeCase("board", "refuse", "the channel is down");
} finally {
  await closer.stop();
  await closer.removeProfile();
  await server.shutdown();
}

// ── the report ─────────────────────────────────────────────────────────────────────────────────────
let bad = 0;
for (const c of claims) {
  if (!c.ok) bad += 1;
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok ? "" : "\n       saw " + JSON.stringify(c.saw) +
        (c.want === undefined ? "" : "\n       want " + JSON.stringify(c.want))),
  );
}
console.log(
  bad === 0
    ? "ALL " + claims.length + " CLAIMS HOLD"
    : bad + " of " + claims.length + " CLAIMS FALSE",
);
console.log("asks: " + JSON.stringify(asks.slice(0, 14)));
if (bad) Deno.exit(1);
