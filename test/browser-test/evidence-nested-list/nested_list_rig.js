// nested_list_rig.ts - ONE fixture, ONE page, ONE measurement: does a list nest?
//
// Adapted 2026-10-22 from ~/.loom/library/loomd-page-in-real-chrome/viewer_header_rig.ts for board
// t20261022-194318-a30f: same stand-in, same REAL viewer_mcp.ts over MCP, but a single cell and a measure
// script about LISTS (depth, offsetLeft, list-style, which number each item is drawn with). Run it with
// --root <tree under test> so the same page measures the before and the after:
//
//   deno run -A --config <root>/deno.json nested_list_rig.ts --root <root> --workspace <fixture dir>
//     --out <evidence dir> --phase before|after
//
// loomd_standin.ts - a loomd STAND-IN for the file viewer app page, so the page can be measured in a
// real headless Chrome without a session cookie. It plays the three parts loomd plays for an app:
//   POST /app/register        the registration, keeping the page bytes the server hands over
//   GET  /a/<app>/<file>      those bytes back over HTTP, with appPageSnippet() spliced into the head
//   the two sockets           the app server's ?player socket, and the page's ?cred socket, relayed
// It imports appPageSnippet and THEME_CSS from the repo itself, so the page the browser gets is loomd's
// page and not a copy of it. The failure mode this guard exists for: a stand-in that serves the page
// WITHOUT the snippet leaves window.loomApp undefined and the page never connects.
import { appPageSnippet } from "file:///Users/xxie/Workspace/loom/loomd/routes.ts";
import { THEME_CSS } from "file:///Users/xxie/Workspace/loom/shared/theme.ts";

const ARGS = Deno.args;
const flag = (n, d) => {
  const i = ARGS.indexOf("--" + n);
  return i >= 0 && i + 1 < ARGS.length ? ARGS[i + 1] : d;
};
const ROOT = flag("root");
const WS_DIR = flag("workspace");
const OUT = flag("out");
const PHASE = flag("phase", "before");
const APP = "viewer";
const TOKEN = "0123456789abcdef0123456789abcdef";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const enc = new TextEncoder();
const dec = new TextDecoder();
let PORT = 0;
const base = () => "http://127.0.0.1:" + PORT;

let manifest = null;
let player = null;
const pages = new Set();
// incremented on every PAGE socket open: a navigation is told from a socket already open by resetting it
let pageOpens = 0;
const notes = [];

function bytesOf(a) {
  return typeof a === "string"
    ? enc.encode(a)
    : Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
}

// Mirrors loomd/routes.ts headOfPage(): the snippet goes right after the <head> open tag.
function headOfPage(html) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return head.index + head[0].length;
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return root.index + root[0].length;
  return 0;
}

const PANEL = [
  '<!doctype html><html><head><meta charset="utf-8"><title>panel stand-in</title>',
  "<style>html,body{margin:0;padding:0;background:#11131a}",
  "iframe#f{border:0;display:block;height:860px;width:420px;background:#11131a}</style></head>",
  '<body><iframe id="f" title="app" sandbox="allow-scripts allow-forms allow-same-origin" ',
  'src="/a/viewer/"></iframe></body></html>',
].join("");

const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
  const url = new URL(req.url);
  const P = url.pathname;
  if (P === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  if (P === "/app/register" && req.method === "POST") {
    const body = await req.json();
    manifest = body.files;
    notes.push("registered " + Object.keys(manifest).length + " page file(s)");
    return Response.json({
      ok: true,
      id: APP,
      version: 1,
      url: base() + "/a/" + APP + "/",
      socket: "ws://127.0.0.1:" + PORT + "/a/" + APP + "/socket",
      player: "probe-player",
    });
  }
  if (P === "/app/unregister") return Response.json({ ok: true });
  if (P === "/a/" + APP + "/socket") {
    const up = Deno.upgradeWebSocket(req);
    up.socket.onopen = () => {
      player = up.socket;
      notes.push("player socket open");
    };
    up.socket.onmessage = (ev) => {
      for (const q of pages) if (q.readyState === WebSocket.OPEN) q.send(String(ev.data));
    };
    return up.response;
  }
  if (P === "/a/" + APP + "/ws") {
    const up = Deno.upgradeWebSocket(req);
    up.socket.onopen = () => {
      pages.add(up.socket);
      pageOpens++;
      notes.push("page socket open");
    };
    up.socket.onclose = () => pages.delete(up.socket);
    up.socket.onmessage = (ev) => {
      if (player && player.readyState === WebSocket.OPEN) player.send(String(ev.data));
    };
    return up.response;
  }
  if (P === "/") {
    return new Response(PANEL, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (P === "/a/" + APP + "/" || P === "/a/" + APP + "/index.html") {
    if (!manifest) return new Response("not registered", { status: 503 });
    const html = dec.decode(bytesOf(manifest["index.html"]));
    const at = headOfPage(html);
    return new Response(html.slice(0, at) + appPageSnippet(TOKEN) + html.slice(at), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (P.startsWith("/a/" + APP + "/")) {
    const name = P.slice(("/a/" + APP + "/").length) || "index.html";
    if (!manifest || !(name in manifest)) return new Response("no such page file", { status: 404 });
    const type = name.endsWith(".html")
      ? "text/html"
      : name.endsWith(".js")
      ? "text/javascript"
      : "application/octet-stream";
    return new Response(bytesOf(manifest[name]), { headers: { "content-type": type } });
  }
  return new Response("not found", { status: 404 });
});
PORT = server.addr.port;
notes.push("stand-in on " + base());

// ── the child: the REAL viewer MCP server, spawned the way the SKILL says to mount it ──────────────
const childLog = OUT + "/viewer-child.log";
const child = new Deno.Command(Deno.execPath(), {
  args: [
    "run",
    "-A",
    ROOT + "/loom/library/file-viewer/viewer_mcp.ts",
    "--root",
    WS_DIR,
    "--log",
    childLog,
    "--no-save-notice",
  ],
  cwd: ROOT,
  env: { LOOM_BRIDGE_URL: base(), LOOM_BRIDGE_TOKEN: "probe-token" },
  stdin: "piped",
  stdout: "piped",
  stderr: "piped",
}).spawn();

let mcpId = 0;
const pending = new Map();
let outBuf = "";
void (async () => {
  const reader = child.stdout.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    outBuf += dec.decode(value, { stream: true });
    let i;
    while ((i = outBuf.indexOf("\n")) >= 0) {
      const line = outBuf.slice(0, i);
      outBuf = outBuf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  }
})();
const writer = child.stdin.getWriter();
function rpc(method, params) {
  const id = ++mcpId;
  return new Promise((res) => {
    pending.set(id, res);
    writer.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"));
  });
}
function notify(method, params) {
  writer.write(enc.encode(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"));
}

// ── Chrome over CDP (the recipe in ~/.loom/library/chrome-cdp-measurement) ──────────────────────────
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.waiters = new Map();
    this.events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.method === "Page.javascriptDialogOpening") {
        // A DIRTY PAGE ASKS BEFORE LEAVING (app.js beforeunload), and a beforeunload dialog BLOCKS
        // Page.navigate until somebody answers it: measured 2026-10-15, the 4th navigation of every
        // edit-dirty piece timed out at exactly 12s while the other three passed. Nothing saves itself,
        // so accepting is what the run wants.
        this.ws.send(
          JSON.stringify({
            id: ++this.id,
            method: "Page.handleJavaScriptDialog",
            params: { accept: true },
          }),
        );
        return;
      }
      if (m.id != null && this.waiters.has(m.id)) {
        this.waiters.get(m.id)(m);
        this.waiters.delete(m.id);
      } else this.events.push(m);
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res) => {
      this.waiters.set(id, res);
      this.ws.send(JSON.stringify({ id, method, params }));
      // A DEADLINE ON EVERY CALL. Measured 2026-10-15: two runs sat for the whole 900s watchdog with the
      // per-cell phases summing to ~0.5s -- a Page.captureScreenshot that never answered. Without this the
      // run produces NO file at all and looks like a slow matrix instead of a hung call.
      setTimeout(() => {
        if (this.waiters.has(id)) {
          this.waiters.delete(id);
          res({ error: { message: "cdp timeout: " + method } });
        }
      }, 12000);
    });
  }
  async event(name, ms = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const i = this.events.findIndex((e) => e.method === name);
      if (i >= 0) {
        const e = this.events[i];
        this.events.splice(0, i + 1);
        return e;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("no " + name + " event");
  }
  async goto(url) {
    const nav = await this.send("Page.navigate", { url });
    if (nav.error) throw new Error("navigate " + url + ": " + JSON.stringify(nav.error));
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      try {
        const t = await this.js("document.readyState");
        if (t === "complete") return;
      } catch { /* mid-navigation */ }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("navigation to " + url + " never completed");
  }
  async js(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.result && r.result.exceptionDetails) {
      throw new Error(JSON.stringify(r.result.exceptionDetails));
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
}

function openWs(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    ws.onopen = () => res(ws);
    ws.onerror = () => rej(new Error("socket error: " + url));
  });
}

// The measurement: one JSON object per cell. scrollWidth/clientWidth on EVERY row element, the computed
// flex-wrap and white-space, and which row each element lands on (derived from the sorted tops).
const MEASURE = [
  "(function(){",
  "  var f=document.getElementById('f'); var d=f?f.contentDocument:document;",
  "  if(!d) return JSON.stringify({error:'no document'});",
  "  var md=d.querySelector('#view.md')||d.querySelector('#view')||d.body;",
  "  var lis=[].slice.call(md.querySelectorAll('li'));",
  "  var q=function(s){return md.querySelectorAll(s).length;};",
  "  var out={counts:{ol:q('ol'),ul:q('ul'),li:lis.length,nested:q('ol ol, ul ul, ol ul, ul ol'),olInLi:q('li > ol, li > ul')},items:[],text:md.innerText||md.textContent};",
  "  lis.forEach(function(li,k){",
  "    var depth=0,n=li.parentElement;",
  "    while(n&&n!==md){ if(n.tagName==='OL'||n.tagName==='UL')depth++; n=n.parentElement; }",
  "    var p=li.parentElement, cs=d.defaultView.getComputedStyle(p);",
  "    var r=li.getBoundingClientRect();",
  "    out.items.push({n:k+1,depth:depth,left:Math.round(r.left),top:Math.round(r.top),",
  "      parentTag:p.tagName,listStyle:cs.listStyleType,listPadLeft:cs.paddingLeft,",
  "      start:p.getAttribute('start'),value:li.getAttribute('value'),",
  "      idxInParent:[].indexOf.call(p.children,li)+1,",
  "      asDrawn:(parseInt(p.getAttribute('start')||'1',10)+[].indexOf.call(p.children,li)),",
  "      text:li.textContent.slice(0,46)});",
  "  });",
  "  return JSON.stringify(out);",
  "})()",
].join("\n");

const STATE =
  "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;if(!d||!d.querySelector('#path'))return null;return d.querySelector('#path').textContent+'|'+d.body.className;})()";
const CLICK_EDIT =
  "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;d.getElementById('edit').click();return true;})()";
const IS_EDITING =
  "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;return d.body.classList.contains('editing');})()";
const IS_DIRTY =
  "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;return d.body.classList.contains('dirty');})()";
const FOCUS_EDITOR =
  "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;var c=d.querySelector('.cm-content');if(!c)return false;c.focus();return true;})()";

async function poll(what, pred, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out waiting for " + what);
}

function metrics(cdp, w, h) {
  return cdp.send("Emulation.setDeviceMetricsOverride", {
    width: w,
    height: h,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: w,
    screenHeight: h,
  });
}

const PATHS = [
  { kind: "nested", id: "test/browser-test/evidence-nested-list/fixture.md" },
];
// --paths short,long  restricts the run to one half of the matrix (the other half already measured).
const ONLY = flag("paths", "");
const CHOSEN = ONLY ? PATHS.filter((p) => ONLY.split(",").indexOf(p.kind) >= 0) : PATHS;
const STATES = [
  { name: "view", args: {}, edit: false, dirty: false },
];
const CONLY = flag("contexts", "");
const CONTEXTS_ALL = [
  { name: "top900", kind: "top", width: 900, height: 1400 },
];

// --contexts a,b and --states x,y cut one cell out of the matrix, for a timing check on a change.
const CONTEXTS = CONLY
  ? CONTEXTS_ALL.filter((c) => CONLY.split(",").indexOf(c.name) >= 0)
  : CONTEXTS_ALL;
const SONLY = flag("states", "");
if (SONLY) {
  const keep = STATES.filter((s2) => SONLY.split(",").indexOf(s2.name) >= 0);
  STATES.length = 0;
  STATES.push(...keep);
}

async function visit(cdp, ctx, pk, st) {
  const t = {};
  const tick = () => Date.now();
  const needle = pk.id.split("/").pop();
  const other = PATHS.find((p) => p.kind !== pk.kind);
  let t0 = tick();
  pageOpens = 0;
  if (ctx.kind === "panel") {
    await metrics(cdp, 1440, 900);
    await cdp.goto(base() + "/");
    await cdp.js("document.getElementById('f').style.width = '" + ctx.width + "px';");
  } else {
    await metrics(cdp, ctx.width, ctx.height);
    await cdp.goto(base() + "/a/" + APP + "/");
  }
  t.navigate = tick() - t0;
  t0 = tick();
  // THE PAGE MUST BE OPEN BEFORE `show`. A page that connects AFTER a show draws the file from its own
  // `ready` reply, whose frame carries by:"ready" -- neither "agent" nor "link" -- so the header has NO
  // status line. That is a DIFFERENT header from the one a running page draws, and it is the one Xiaohu
  // sees: the viewer is already open when the agent shows another file.
  await poll("the page's own socket", () => pageOpens > 0);
  t.socket = tick() - t0;
  // THE SHOW IS MADE OBSERVABLE BY SHOWING THE OTHER PATH FIRST: `show` of the path already on the page
  // changes nothing a watcher can see, so a poll for it would pass before the frame landed.
  t0 = tick();
  for (const p of (other ? [other, pk] : [pk])) {
    const r = await rpc("tools/call", {
      name: "show",
      arguments: Object.assign({ path: p.id }, p === pk ? st.args : {}),
    });
    if (r.error) throw new Error("show: " + JSON.stringify(r.error));
    if (r.result && r.result.isError) {
      throw new Error("show refused: " + JSON.stringify(r.result.content));
    }
    showText.push(
      p.kind + (p === pk ? " " + st.name : " PRIME") + " " + ctx.name + ": " +
        JSON.stringify((r.result.content || []).map((c) => c.text).join(" ")),
    );
    if (p === pk) t.show = tick() - t0;
  }
  t0 = tick();
  const wantEdit = st.edit === true;
  await poll("the page to draw " + needle + " (" + st.name + ")", async () => {
    const c = await cdp.js(STATE);
    if (typeof c !== "string") return false;
    if (c.indexOf(needle) < 0) return false;
    const editable = c.indexOf("can-edit") >= 0;
    return wantEdit || st.name === "view" ? editable : !editable;
  });
  t.redraw = tick() - t0;
  const drawn = await poll("the fixture to draw", async () => {
    const c = await cdp.js(
      "(function(){var f=document.getElementById('f');var d=f?f.contentDocument:document;var v=d.getElementById('view');return v?v.textContent.length:0;})()",
    );
    return typeof c === "number" && c > 100;
  }, 8000).then(() => true).catch(() => false);
  if (!drawn) notes.push("fixture never drew for " + ctx.name);
  t0 = tick();
  if (st.edit) {
    await cdp.js(CLICK_EDIT);
    await poll("edit mode", async () => await cdp.js(IS_EDITING));
  }
  if (st.dirty) {
    const focused = await cdp.js(FOCUS_EDITOR);
    if (!focused) throw new Error("no .cm-content to type into");
    await cdp.send("Input.insertText", { text: "x" });
    await poll("a dirty buffer", async () => await cdp.js(IS_DIRTY));
  }
  t.intoState = tick() - t0;
  t0 = tick();
  const m = JSON.parse(await cdp.js(MEASURE));
  t.measure = tick() - t0;
  m.timing = t;
  return m;
}

const cells = {};
const shots = [];
const showText = [];
let chromeProc = null;

// THE MATRIX IS RUN IN PIECES, AND PIECES ACCUMULATE. One long run can hang on one cell (measured
// 2026-10-15: two runs stopped dead on cell 16 of 16 and the watchdog wrote 15), so an invocation is
// pinned to one --paths/--states pair and its cells are MERGED into whatever the phase already has.
let prevCells = {};
let prevShots = [];
try {
  const was = JSON.parse(await Deno.readTextFile(OUT + "/measure-" + PHASE + ".json"));
  prevCells = was.cells || {};
  prevShots = was.shots || [];
  notes.push("merged " + Object.keys(prevCells).length + " cell(s) already measured for " + PHASE);
} catch { /* the first piece of this phase */ }
const writeResults = (partial) =>
  Deno.writeTextFile(
    OUT + "/measure-" + PHASE + ".json",
    JSON.stringify(
      {
        phase: PHASE,
        partial: partial,
        cells: Object.assign({}, prevCells, cells),
        shots: prevShots.concat(shots),
        showText: showText,
        notes: notes,
      },
      null,
      1,
    ),
  );

const watchdog = setTimeout(async () => {
  try {
    await writeResults(true);
  } catch { /* nothing to write */ }
  try {
    chromeProc && chromeProc.kill("SIGKILL");
  } catch { /* already gone */ }
  try {
    child.kill("SIGKILL");
  } catch { /* already gone */ }
  Deno.exit(9);
}, 900000);

async function shot(cdp, name) {
  const r = await cdp.send("Page.captureScreenshot", { format: "png" });
  if (!r.result || !r.result.data) {
    return { name: name, error: JSON.stringify(r.error || "no data") };
  }
  const b = Uint8Array.from(atob(r.result.data), (c) => c.charCodeAt(0));
  const path = OUT + "/" + PHASE + "-" + name + ".png";
  // writeFILE: Deno.writeTextFile on a Uint8Array writes "137,80,78,71,..." -- a screenshot that is 300KB
  // of decimal text and not a PNG. Every shot this rig wrote before 2026-10-15 23:20 was one of those.
  await Deno.writeFile(path, b);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return {
    name: name,
    path: path,
    pngWidth: dv.getUint32(16),
    pngHeight: dv.getUint32(20),
    bytes: b.length,
  };
}

async function main() {
  await poll("the registration", () => manifest !== null, 30000);
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "viewer-header-probe", version: "1" },
  });
  if (init.error) throw new Error("initialize: " + JSON.stringify(init.error));
  notify("notifications/initialized", {});
  notes.push("mcp initialized: " + JSON.stringify(init.result && init.result.serverInfo));

  const prof = OUT + "/chrome-prof-" + PHASE;
  await Deno.remove(prof, { recursive: true }).catch(() => {});
  chromeProc = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--remote-debugging-port=0",
      "--user-data-dir=" + prof,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "--disable-extensions",
      "--hide-scrollbars",
      "--window-size=1440,900",
      "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();
  await poll("Chrome", async () => {
    try {
      await Deno.stat(prof + "/DevToolsActivePort");
      return true;
    } catch {
      return false;
    }
  }, 30000);
  const cdpPort = Number((await Deno.readTextFile(prof + "/DevToolsActivePort")).split("\n")[0]);
  const targets = await (await fetch("http://127.0.0.1:" + cdpPort + "/json/list")).json();
  const target = targets.find((t) => t.type === "page");
  notes.push("chrome cdp port " + cdpPort + ", target " + target.url);
  const cdp = new CDP(await openWs(target.webSocketDebuggerUrl));
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  for (const pk of CHOSEN) {
    for (const st of STATES) {
      for (const ctx of CONTEXTS) {
        const key = pk.kind + " | " + st.name + " | " + ctx.name;
        try {
          const m = await visit(cdp, ctx, pk, st);
          m.pathKind = pk.kind;
          m.state = st.name;
          m.context = ctx.name;
          cells[key] = m;
          shots.push(await shot(cdp, pk.kind + "-" + st.name + "-" + ctx.name));
        } catch (e) {
          // ONE BAD CELL IS A HOLE IN THE TABLE, NOT THE END OF THE RUN.
          cells[key] = {
            error: e && e.stack ? e.stack : String(e),
            pathKind: pk.kind,
            state: st.name,
            context: ctx.name,
          };
          notes.push("CELL FAILED " + key + ": " + String(e));
        }
      }
    }
  }
}

try {
  await main();
  clearTimeout(watchdog);
  notes.push("done");
} catch (e) {
  notes.push("FAILED: " + (e && e.stack ? e.stack : String(e)));
}

try {
  child.kill("SIGKILL");
} catch { /* already gone */ }
try {
  chromeProc && chromeProc.kill("SIGKILL");
} catch { /* already gone */ }
await server.shutdown().catch(() => {});
await writeResults(false);
Deno.stdout.writeSync(
  enc.encode(
    "wrote " + OUT + "/measure-" + PHASE + ".json  cells=" + Object.keys(cells).length + "\n",
  ),
);
Deno.exit(0);
