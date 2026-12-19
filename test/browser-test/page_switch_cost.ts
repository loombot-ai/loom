#!/usr/bin/env -S deno run -A
// rig: account measures — needs the test account and the deployed relay
/**
 * WHAT A PAGE SWITCH COSTS, IN MS, SPLIT INTO THE DOCUMENT, THE HANDSHAKE AND THE FIRST STATE FRAME
 * (card t20261021-041736-11b3).
 *
 * THE DECISION THIS ANSWERS: every address the edge serves is now THE SAME DOCUMENT AND THE SAME SCRIPT
 * (a0eb5e7, f6e66f2), so a switch between any two of them is a page load it did not have to make. Turning
 * that into a pushState costs real work, and which part of it is worth the risk depends on WHERE the
 * seconds are. So this measures one real switch at a time, in a real browser, over the real relay, on a
 * phone viewport, and puts a number on each phase.
 *
 * THE PHASES, and the anchor each is measured from -- all on the PAGE's own performance.now() clock, whose
 * zero is that navigation's start, so the parts add up to the whole:
 *
 *   document   requestStart -> responseEnd  (the bytes of the one document the edge serves)
 *   script     the bundle's resource entry, and the boot's own first write to the DOM
 *   handshake  the page's real WebSocket: constructed -> open
 *   state      open -> the first frame that FILLS THE SIDEBAR, i.e. #wslist gains rows (MutationObserver)
 *   paint      first-contentful-paint, and load
 *
 * THE IN-PAGE MOVE is measured on the same page and the same socket: the model control is an anchor to
 * #settings, so pressing it is an address change with no document (a0eb5e7). That is the floor a pushState
 * switch pays, and the document it does not fetch is the thing the card is really asking about.
 *
 * NOTHING OF PRODUCTION'S IS TOUCHED: own port, own workdir, own HOME with its own DENO_DIR, a pairing code
 * off a real pty, and one machine row on the TEST account, unbound again on the way out
 * (test/browser-test/AGENT.md is the prose for every trap in here).
 *
 *   deno run -A test/browser-test/page_switch_cost.ts --tag before --evidence <dir>
 *   deno run -A test/browser-test/page_switch_cost.ts --tag after --serve-tree   # this tree's client
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  setCookie,
  until,
} from "./lib/cdp.ts";
// THE ADDRESS IS READ THE WAY THE CODE READS IT (`relay/device_url.ts`), never by spelling the mount here.
import { storedDeviceId } from "../../relay/device_url.ts";
import { TEST_IDENTITY } from "./lib/test_account.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const has = (n: string): boolean => args.includes(n);

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const ORIGIN = Deno.env.get("ACCOUNT_ORIGIN") ?? "https://loombot.ai";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-pageswitch-rig-" });
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const TAG = flag("--tag") ?? "run";
const DENO = Deno.execPath();
const REAL_HOME = Deno.env.get("HOME") ?? "";
/** THE DENO CACHE IS NOT THE RIG'S: deriving it from HOME re-downloads ~114 MB into the rig (AGENT.md). */
const DENO_DIR = Deno.env.get("DENO_DIR") ?? REAL_HOME + "/Library/Caches/deno";
/** THE PHONE, in CSS pixels: an iPhone 12/13/14. `onPhone()` in panel.js is innerWidth <= 720. */
const WIDTH = Number(flag("--width") ?? 390);
const HEIGHT = Number(flag("--height") ?? 844);
const SESSIONS = Number(flag("--sessions") ?? 12);
const ROUNDS = Number(flag("--rounds") ?? 3);

const say = (s: string): void => console.log("[page-switch] " + s);

/* ---------------------------------------------------------------------------------------------------
 * THE TRANSCRIPT: loombot's own words, with the pairing code replaced. The same shape as rig.ts's.
 * ------------------------------------------------------------------------------------------------- */
class Transcript {
  readonly raw: string[] = [];
  readonly clean: string[] = [];
  add(line: string): void {
    const text = line.replace(/\r/g, "");
    if (text.trim() === "") return;
    this.raw.push(text);
    this.clean.push(text.replace(/(code )\d{6}/g, "$1------"));
  }
  async wait(re: RegExp, why: string, ms = 60_000): Promise<string> {
    const deadline = Date.now() + ms;
    for (;;) {
      for (const line of this.raw) if (re.test(line)) return line;
      if (Date.now() > deadline) {
        throw new Error(
          "waited " + Math.round(ms / 1000) + "s for " + why +
            ", and loombot never said it. Last lines:\n  " + this.clean.slice(-12).join("\n  "),
        );
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  text(): string {
    return this.clean.join("\n") + "\n";
  }
}
function pump(stream: ReadableStream<Uint8Array>, into: Transcript): void {
  const dec = new TextDecoder();
  let buf = "";
  void (async () => {
    const reader = stream.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          into.add(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    } catch {
      /* the process is gone; what it said is already in the transcript */
    }
  })();
}

async function devLogin(storePath: string): Promise<{ value: string; label: string }> {
  const text = await Deno.readTextFile(storePath).catch(() => "");
  if (text === "") {
    throw new Error("no " + storePath + " on this machine, so there is no test user here");
  }
  const lines = text.split("\n");
  const key = "DEV_LOGIN";
  const at = lines.findIndex((line) => line.startsWith(key + "="));
  if (at < 0) throw new Error(storePath + " has no " + key + " line");
  const label: string[] = [];
  for (let i = at - 1; i >= 0; i--) {
    if (!lines[i].startsWith("#") || /^#[ \t]*$/.test(lines[i])) break;
    label.unshift(lines[i].replace(/^#\s?/, ""));
  }
  return {
    value: lines[at].slice(key.length + 1).trim().replace(/^["']|["']$/g, ""),
    label: label.join(" ").trim(),
  };
}

/* ---------------------------------------------------------------------------------------------------
 * THE INSTRUMENT, INSTALLED BEFORE THE DOCUMENT EXISTS.
 *
 * A page's script is bundled into one closure, so none of its functions are globals -- the anchors here are
 * the DOM the page writes and the socket it opens, which is what a person waits for anyway.
 * `window.__reset` is what makes a SECOND switch in the same document measurable: an in-page move never
 * re-injects this script.
 * ------------------------------------------------------------------------------------------------- */
const INSTRUMENT = [
  "(() => {",
  "  const m = { start: performance.now(), marks: [], ws: [], once: {} };",
  "  window.__m = m;",
  "  const mark = (name, extra) => {",
  "    if (m.once[name]) return;",
  "    m.once[name] = true;",
  "    const zero = m.zero === undefined ? 0 : m.zero;",
  "    const o = { name, at: +(performance.now() - zero).toFixed(1) };",
  "    if (extra) Object.assign(o, extra);",
  "    m.marks.push(o);",
  "  };",
  "  window.__mark = (name) => { m.once[name] = false; mark(name); };",
  "  const rowCount = () => document.querySelectorAll('#wslist [data-id], #wslist .block').length;",
  "  window.__reset = () => {",
  "    m.marks.length = 0; m.ws.length = 0; m.once = {}; m.zero = performance.now();",
  "    m.rowsAt = rowCount(); m.emptied = 0;",
  "  };",
  "  window.__sinceReset = () => +(performance.now() - (m.zero === undefined ? m.start : m.zero)).toFixed(1);",
  "  mark('injected');",
  "  try {",
  "    new PerformanceObserver((list) => {",
  "      for (const e of list.getEntries()) mark('paint:' + e.name, { startTime: +e.startTime.toFixed(1) });",
  "    }).observe({ type: 'paint', buffered: true });",
  "  } catch (e) {}",
  "  document.addEventListener('DOMContentLoaded', () => mark('domcontentloaded'), true);",
  "  window.addEventListener('load', () => mark('load'), true);",
  "  const watchRows = () => {",
  "    const list = document.getElementById('wslist');",
  "    if (!list) return false;",
  "    const note = () => {",
  "      const rows = list.querySelectorAll('[data-id], .block').length;",
  "      if (rows > 0) mark('sidebar:rows', { rows });",
  "      if (rows === 0 && (m.rowsAt || 0) > 0) m.emptied = (m.emptied || 0) + 1;",
  "    };",
  "    note();",
  "    new MutationObserver(note).observe(list, { childList: true, subtree: true });",
  "    return true;",
  "  };",
  "  const watchText = (id, name) => {",
  "    const el = document.getElementById(id);",
  "    if (!el) return;",
  "    const note = () => {",
  "      const v = (el.textContent || '').trim();",
  "      if (v !== '') mark(name, { text: v.slice(0, 40) });",
  "    };",
  "    note();",
  "    new MutationObserver(note).observe(el, { childList: true, characterData: true, subtree: true });",
  "  };",
  "  const watchSheet = () => {",
  "    const el = document.getElementById('settingspage');",
  "    if (!el) return;",
  "    const note = () => { if (!el.hidden) mark('sheet:open'); };",
  "    note();",
  "    new MutationObserver(note).observe(el, { attributes: true, attributeFilter: ['hidden'] });",
  "  };",
  "  const watchLog = () => {",
  "    const el = document.getElementById('log');",
  "    if (!el) return;",
  "    const note = () => { if (el.children.length > 0) mark('log:first', { children: el.children.length }); };",
  "    note();",
  "    new MutationObserver(note).observe(el, { childList: true });",
  "  };",
  "  const watchWelcome = () => {",
  "    const el = document.getElementById('welcome');",
  "    if (!el) return;",
  "    const note = () => { if (!el.hidden) mark('welcome:shown'); };",
  "    note();",
  "    new MutationObserver(note).observe(el, { attributes: true, attributeFilter: ['hidden'] });",
  "  };",
  "  let booted = false;",
  "  const boot = () => {",
  "    if (booted || !watchRows()) return;",
  "    booted = true;",
  "    watchText('status', 'status:text');",
  "    watchText('wherename', 'where:name');",
  "    watchSheet();",
  "    watchLog();",
  "    watchWelcome();",
  "    mark('dom:ready');",
  "  };",
  "  boot();",
  "  if (!booted) {",
  "    const iv = setInterval(() => { boot(); if (booted) clearInterval(iv); }, 4);",
  "    setTimeout(() => clearInterval(iv), 20000);",
  "  }",
  "  const Real = window.WebSocket;",
  "  if (Real) {",
  "    const Wrapped = function (url, protocols) {",
  "      const sock = protocols === undefined ? new Real(url) : new Real(url, protocols);",
  "      const rec = {",
  "        url: String(url),",
  "        at: +performance.now().toFixed(1),",
  "        open: null,",
  "        first: null,",
  "        frames: 0,",
  "        events: [],",
  "      };",
  "      m.ws.push(rec);",
  "      sock.addEventListener('open', () => {",
  "        rec.open = +performance.now().toFixed(1);",
  "        mark('ws:open', { url: rec.url });",
  "      });",
  "      sock.addEventListener('message', (ev) => {",
  "        rec.frames++;",
  "        let what = null;",
  "        try { const f = JSON.parse(String(ev.data)); what = (f && (f.event || f.type)) || null; } catch (e) {}",
  "        if (rec.first === null) {",
  "          rec.first = +performance.now().toFixed(1);",
  "          mark('ws:firstframe', { what });",
  "        }",
  "        if (rec.events.length < 24) rec.events.push([+performance.now().toFixed(1), what]);",
  "      });",
  "      sock.addEventListener('close', () => mark('ws:close', { url: rec.url }));",
  "      return sock;",
  "    };",
  "    Wrapped.prototype = Real.prototype;",
  "    Wrapped.CONNECTING = 0;",
  "    Wrapped.OPEN = 1;",
  "    Wrapped.CLOSING = 2;",
  "    Wrapped.CLOSED = 3;",
  "    window.WebSocket = Wrapped;",
  "  }",
  "})()",
].join("\n");

/** WHAT THE PAGE KNOWS AFTER A SWITCH, read in one go: the marks, the sockets and the network entries. */
const READ = [
  "JSON.stringify((function () {",
  "  const m = window.__m || { marks: [], ws: [] };",
  "  const nav = performance.getEntriesByType('navigation')[0] || {};",
  "  const paint = {};",
  "  performance.getEntriesByType('paint').forEach((p) => { paint[p.name] = +p.startTime.toFixed(1); });",
  "  const res = performance.getEntriesByType('resource').map((r) => ({",
  "    path: r.name.replace(location.origin, ''),",
  "    start: +r.startTime.toFixed(1),",
  "    end: +r.responseEnd.toFixed(1),",
  "    transfer: r.transferSize,",
  "    decoded: r.decodedBodySize,",
  "  }));",
  "  const first = (name) => {",
  "    for (let i = 0; i < m.marks.length; i++) if (m.marks[i].name === name) return m.marks[i];",
  "    return null;",
  "  };",
  "  const list = document.getElementById('wslist');",
  "  return {",
  "    href: location.href,",
  "    zero: m.zero === undefined ? 0 : m.zero,",
  "    timeOrigin: performance.timeOrigin,",
  "    path: location.pathname + location.hash,",
  "    nav: {",
  "      requestStart: nav.requestStart, responseStart: nav.responseStart, responseEnd: nav.responseEnd,",
  "      domContentLoaded: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, duration: nav.duration,",
  "      transferSize: nav.transferSize, decodedBodySize: nav.decodedBodySize,",
  "    },",
  "    paint,",
  "    first: {",
  "      injected: first('injected'), domReady: first('dom:ready'), rows: first('sidebar:rows'),",
  "      wsOpen: first('ws:open'), wsFirst: first('ws:firstframe'), sheet: first('sheet:open'),",
  "      logFirst: first('log:first'), welcome: first('welcome:shown'), status: first('status:text'),",
  "      where: first('where:name'), fcp: first('paint:first-contentful-paint'),",
  "    },",
  "    marks: m.marks,",
  "    ws: m.ws,",
  "    resources: res,",
  "    counts: {",
  "      rows: list ? list.querySelectorAll('[data-id], .block').length : 0,",
  "      rowsAtReset: m.rowsAt === undefined ? null : m.rowsAt,",
  "      emptied: m.emptied || 0,",
  "      drawer: document.body.dataset.drawer || '(unset)',",
  "      log: (document.getElementById('log') || {}).children ? document.getElementById('log').children.length : 0,",
  "      welcome: !!(document.getElementById('welcome') && !document.getElementById('welcome').hidden),",
  "    },",
  "  };",
  "})())",
].join("\n");

interface Reading {
  label: string;
  how: "document" | "press" | "row";
  wallMs: number;
  page: Record<string, unknown>;
}

const numberOr = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** THE SPLIT, in ms, out of one reading. Every part is on the page's own clock. */
function split(r: Reading): Record<string, number | null> {
  const p = r.page as {
    nav?: Record<string, number>;
    first?: Record<string, { at?: number } | null>;
    ws?: Array<{ at?: number; open?: number | null; frames?: number }>;
    paint?: Record<string, number>;
  };
  const nav = p.nav ?? {};
  const first = p.first ?? {};
  const ws = (p.ws ?? [])[0] ?? {};
  const at = (name: string): number | null => numberOr(first[name]?.at);
  return {
    total: r.how === "press"
      ? (at("sheet") === null ? null : Math.round(at("sheet") as number))
      : r.how === "row"
      ? (at("logFirst") === null ? null : Math.round(at("logFirst") as number))
      : (at("rows") === null ? null : Math.round(at("rows") as number)),
    rowsAtPress: numberOr((r.page.counts as { rowsAtReset?: number })?.rowsAtReset),
    emptied: numberOr((r.page.counts as { emptied?: number })?.emptied),
    documentStart: numberOr(nav.requestStart) === null ? null : Math.round(nav.requestStart),
    firstByte: numberOr(nav.responseStart) === null ? null : Math.round(nav.responseStart),
    documentBytes: numberOr(nav.responseEnd) === null ? null : Math.round(nav.responseEnd),
    domReady: at("domReady") === null ? null : Math.round(at("domReady") as number),
    wsBuilt: numberOr(ws.at) === null ? null : Math.round(ws.at as number),
    wsOpen: numberOr(ws.open) === null ? null : Math.round(ws.open as number),
    firstFrame: at("wsFirst") === null ? null : Math.round(at("wsFirst") as number),
    sidebarRows: at("rows") === null ? null : Math.round(at("rows") as number),
    sheetOpen: at("sheet") === null ? null : Math.round(at("sheet") as number),
    logFirst: at("logFirst") === null ? null : Math.round(at("logFirst") as number),
    fcp: numberOr((p.paint ?? {})["first-contentful-paint"]) === null
      ? null
      : Math.round((p.paint ?? {})["first-contentful-paint"]),
    load: numberOr(nav.load) === null ? null : Math.round(nav.load),
    docTransfer: numberOr(nav.transferSize),
    docDecoded: numberOr(nav.decodedBodySize),
    wsFrames: numberOr(ws.frames),
    wallMs: r.wallMs,
  };
}

const SPLIT_KEYS = [
  "total",
  "documentStart",
  "firstByte",
  "documentBytes",
  "domReady",
  "wsBuilt",
  "wsOpen",
  "firstFrame",
  "sidebarRows",
  "sheetOpen",
  "logFirst",
  "rowsAtPress",
  "emptied",
  "fcp",
  "load",
  "docTransfer",
  "docDecoded",
  "wsFrames",
  "wallMs",
] as const;

function median(xs: number[]): number | null {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  return Math.round(s[Math.floor(s.length / 2)]);
}

/**
 * A ROW'S OWN ANCHOR, PRESSED. The row is found by `data-id` (this tree's rows) and otherwise by position, so
 * the same press works on a build that predates `data-id`.
 */
const ROW_PRESS = (id: string) =>
  "(() => { const want = " + JSON.stringify(id) + ";" +
  " const rows = Array.from(document.querySelectorAll('#wslist [data-id], #wslist .block'));" +
  " let row = rows.find((n) => n.getAttribute('data-id') === want);" +
  " if (!row) row = rows.find((n) => (n.querySelector('a') || {}).href && n.querySelector('a').href.indexOf(want) >= 0);" +
  " if (!row) return 'no row for ' + want;" +
  " const a = row.querySelector('a'); if (!a) return 'no anchor';" +
  " a.click(); return 'pressed ' + (row.getAttribute('data-id') || '?'); })()";

/** THE SAME NODES, BEFORE AND AFTER. A switch that rebuilt the list would fail here and nowhere else. */
const ROWS_MARK =
  "(() => { const rows = Array.from(document.querySelectorAll('#wslist [data-id], #wslist .block'));" +
  " rows.forEach((n, i) => { n.__rig = i; }); window.__rigRows = rows; return rows.length; })()";
const ROWS_SAME =
  "(() => { const rows = Array.from(document.querySelectorAll('#wslist [data-id], #wslist .block'));" +
  " const was = window.__rigRows || []; let kept = 0; const lost = [];" +
  " for (let i = 0; i < was.length; i++) {" +
  "   if (was[i].isConnected && rows.indexOf(was[i]) >= 0) kept++;" +
  "   else lost.push((was[i].getAttribute && was[i].getAttribute('data-id')) || '#' + i);" +
  " }" +
  " return 'kept ' + kept + '/' + was.length + ' of the nodes the switch began with' +" +
  "   (lost.length ? ', replaced: ' + lost.join(',') : ''); })()";

/**
 * A BACK OR FORWARD PRESS, AS THE BROWSER MAKES IT. `Page.navigateToHistoryEntry` is the same act the
 * toolbar's button performs -- a history traversal, not a `Page.navigate` -- so a same-document entry is
 * reached by `popstate` and no document is loaded. A real load is what the run then fails on.
 */
async function historyGo(
  chrome: Chrome,
  dir: -1 | 1,
): Promise<{ id: number; url: string } | null> {
  const answer = await chrome.cdp.send("Page.getNavigationHistory");
  const h = answer.result as {
    currentIndex: number;
    entries: Array<{ id: number; url: string }>;
  };
  const target = h.entries[h.currentIndex + dir];
  if (!target) return null;
  await chrome.cdp.send("Page.navigateToHistoryEntry", { entryId: target.id });
  return target;
}

/** THE SIDEBAR'S ROWS ON SCREEN. What "the sidebar has appeared" means, for both kinds of switch. */
const ROWS_SETTLED =
  "(() => { const m = window.__m; if (!m) return false; return m.marks.some((k) => k.name === 'sidebar:rows'); })()";

/** WHAT THE PAGE ITSELF THINKS, when the rows do not come: the page's own boot probes included. */
const DIAGNOSE = "JSON.stringify((function () {" +
  " const m = window.__m || {};" +
  " var lease = -1;" +
  " try { lease = String(sessionStorage.getItem('loom.client.lease') || '').length; } catch (e) {}" +
  " return { href: location.href, ready: document.readyState," +
  " rows: document.querySelectorAll('#wslist [data-id], #wslist .block').length," +
  " inner: ((document.getElementById('wslist') || {}).innerHTML || '').slice(0, 300)," +
  " msg: ((document.getElementById('panelmsg') || {}).textContent || '').slice(0, 80)," +
  " kids: (document.getElementById('wslist') || { children: [] }).children.length," +
  " status: ((document.getElementById('status') || {}).textContent || '').slice(0, 60)," +
  " marks: (m.marks || []).map(function (k) { return k.name; })," +
  " ws: (m.ws || []).map(function (r) { return { url: r.url, open: r.open, frames: r.frames, events: r.events }; })," +
  " dial: window.__sr || null, started: window.__started || 0, lease: lease };" +
  "})())";

/** THE ROWS, OR A REASON: the wait every switch ends on, and the one place a silent zero is not allowed. */
async function settleRows(c: Chrome, what: string): Promise<unknown> {
  try {
    return await until(c, ROWS_SETTLED, { what, timeoutMs: 45_000 });
  } catch (e) {
    say("NO ROWS on " + what + ": " + await evaluate<string>(c, DIAGNOSE).catch((x) => String(x)));
    throw e;
  }
}

/** The machine's own page: the rows are IN ITS DOCUMENT, so this is what a first paint looks like here. */
const MACHINE_ROWS =
  "(() => { const l = document.getElementById('wslist'); return !!l && l.querySelectorAll('[data-id], .block').length > 0; })()";

/**
 * ONE SWITCH, ONE READING. `how` is "document" for a navigation and "press" for a change made inside the
 * document already on screen; in both cases the page's own instrument says where the time went.
 */
async function switchTo(
  chrome: Chrome,
  how: "document" | "press" | "row",
  target: string,
  label: string,
  settle: (c: Chrome) => Promise<unknown>,
): Promise<Reading> {
  await evaluate(chrome, "window.__reset ? (window.__reset(), true) : true").catch(() => {});
  const at = Date.now();
  if (how === "document") await chrome.cdp.send("Page.navigate", { url: target });
  else await evaluate(chrome, target);
  await settle(chrome);
  // AN IN-PAGE MOVE SETTLES BEFORE A NAVIGATION DOES, and both are given the same 1.5 s so the wall clock
  // is comparable: the page's own marks are what is reported either way.
  await new Promise((r) => setTimeout(r, 1500));
  const page = JSON.parse(await evaluate<string>(chrome, READ)) as Record<string, unknown>;
  return { label, how, wallMs: Date.now() - at, page };
}

let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
const transcript = new Transcript();
const report: Record<string, unknown> = {
  tag: TAG,
  checkout: CHECKOUT,
  when: new Date().toISOString(),
  viewport: WIDTH + "x" + HEIGHT,
  port: PORT,
  rig: RIG,
  sessions: null,
  readings: {},
};

try {
  await Deno.mkdir(WORK, { recursive: true });
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  await Deno.mkdir(EVIDENCE, { recursive: true });

  // A PROVIDER, so loombot boots with a model configured: a session needs one to exist at all. The endpoint is
  // deliberately dead (port 9): nothing here sends a message, because what is measured is a page, not a turn.
  await Deno.writeTextFile(
    HOME + "/.loom/config.json",
    JSON.stringify(
      {
        providers: {
          rig: {
            protocol: "openai",
            model: "rig-canned",
            baseUrl: "http://127.0.0.1:9/v1",
            keyEnv: "RIG_MODEL_KEY",
          },
        },
        default: "rig",
      },
      null,
      1,
    ) + "\n",
  );

  // ── 1. A loombot ON A REAL PTY, own workdir, own HOME, own DENO_DIR.
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      CHECKOUT + "/deno.json",
      CHECKOUT + "/loombot/main.ts",
      "--port",
      String(PORT),
      "--public-host",
      "127.0.0.1:" + PORT,
    ],
    cwd: WORK,
    env: { ...Deno.env.toObject(), HOME, DENO_DIR, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  loombotIn = loombot.stdin.getWriter();
  pump(loombot.stdout, transcript);
  pump(loombot.stderr, transcript);
  await transcript.wait(/Listening on/, "the listening line", 120_000);
  const workdirLine = await transcript.wait(/workdir .* every session/, "the workdir line");
  if (!workdirLine.includes(WORK)) throw new Error("loombot took another workdir: " + workdirLine);
  say("loombot up on " + PORT + ", workdir " + WORK);

  // ── 2. THE TEST USER, AGAINST PRODUCTION.
  const store = await devLogin(REAL_HOME + "/.loom.dev.vars");
  const login = await fetch(ORIGIN + "/auth/dev", {
    method: "POST",
    headers: { authorization: "Bearer " + store.value, "content-type": "application/json" },
    body: "{}",
  });
  const who = await login.json().catch(() => ({})) as { user?: string; identity?: string };
  const cookieHeader = (login.headers.getSetCookie?.() ?? [])[0] ?? "";
  const cm = cookieHeader.match(/^([^=]+)=([^;]*)/);
  if (!login.ok || !cm) throw new Error("the development door refused DEV_LOGIN: " + login.status);
  if (who.identity !== TEST_IDENTITY) {
    throw new Error(
      "this session is " + String(who.identity) + ", not the test account - refusing",
    );
  }
  report.account = { identity: who.identity, user: who.user, origin: ORIGIN };

  // ── 3. THE BROWSER, ON THE PHONE'S VIEWPORT, WITH THE ACCOUNT COOKIE PLANTED BEFORE ANY .loombot.ai REQUEST.
  chrome = await launchChrome({ profile: RIG + "/chrome", width: WIDTH, height: HEIGHT });
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: WIDTH,
    height: HEIGHT,
    deviceScaleFactor: 2,
    mobile: true,
  });
  await setCookie(chrome, {
    name: cm[1],
    value: cm[2],
    domain: ".loombot.ai",
    path: "/",
    secure: true,
  });
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

  // ── 4. THE DOOR: a pairing code off the pty, typed into the page.
  await navigate(chrome, "http://127.0.0.1:" + PORT + "/pairing");
  const codeLine = await transcript.wait(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1] ?? "";
  await until(
    chrome,
    "(() => { const g = document.getElementById('go'); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()",
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  const cookieMsg = await chrome.cdp.send("Network.getCookies", {
    urls: ["http://127.0.0.1:" + PORT + "/"],
  });
  const jar = (cookieMsg.result as { cookies?: Array<{ name: string; value: string }> }).cookies ??
    [];
  const loombotCookie = jar.map((c) => c.name + "=" + c.value).join("; ");
  if (loombotCookie === "") {
    throw new Error("no loombot session cookie in the browser, so the API is closed");
  }
  say("paired");

  // ── 5. TWELVE SESSIONS ON THIS MACHINE, through the route the picker's composer uses, so the sidebar is
  // the SERVER's projection and not a fixture this file could get wrong.
  const created: string[] = [];
  for (let i = 0; i < SESSIONS; i++) {
    const r = await fetch("http://127.0.0.1:" + PORT + "/apis/sessions", {
      method: "POST",
      headers: { cookie: loombotCookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "session " + (i + 1) + " of the page-switch measurement" }),
    });
    const body = await r.json().catch(() => ({})) as { id?: string };
    if (typeof body.id === "string") created.push(body.id);
  }
  if (created.length < 4) throw new Error("too few sessions: " + created.length);
  say("created " + created.length + " sessions");
  report.sessions = { count: created.length };

  // ── 6. BIND + APPROVE: the machine becomes a relay device of the test account.
  await navigate(chrome, "http://127.0.0.1:" + PORT + "/");
  // A FORM POST IS A NAVIGATION, and on this phone viewport the control is inside the closed drawer, so
  // the press is a submit rather than a click at coordinates: what has to happen is the 303 to the account.
  const submitted = await evaluate<string>(
    chrome,
    "(() => { const f = document.querySelector('form[action=\"/apis/account/bind\"]'); if (!f) return 'no bind form'; f.requestSubmit ? f.requestSubmit() : f.submit(); return 'submitted'; })()",
  );
  say("bind: " + submitted);
  await until(chrome, "location.host === 'loombot.ai'", {
    what: "the account's approval page",
    timeoutMs: 30_000,
  });
  const approval = await evaluate<{ url: string; form: boolean }>(
    chrome,
    "({ url: location.href, form: !!document.querySelector('form[action=\"/account/device/approve\"]') })",
  );
  const userCode = new URL(approval.url).searchParams.get("user_code") ?? "";
  if (userCode === "") throw new Error("no ?user_code= on the approval page: " + approval.url);
  let approvedBy = "";
  if (approval.form) {
    await pressSelector(chrome, 'form[action="/account/device/approve"] button');
    approvedBy = "the approval page's own form, pressed in the browser";
  } else {
    const r = await fetch(ORIGIN + "/account/device/approve", {
      method: "POST",
      headers: { cookie: cm[1] + "=" + cm[2], "content-type": "application/x-www-form-urlencoded" },
      body: "user_code=" + encodeURIComponent(userCode),
      redirect: "manual",
    });
    approvedBy = "POST /account/device/approve with the browser's own cookie -> " + r.status;
  }
  await transcript.wait(/account: bound device/, "loombot's bound line", 60_000);
  await transcript.wait(/relay: connected/, "loombot's relay: connected", 90_000);
  const section = JSON.parse(await Deno.readTextFile(WORK + "/.loom/relay.json")) as {
    url: string;
  };
  const device = storedDeviceId(section.url) ?? "";
  if (device === "") throw new Error("no device id in relay.json");
  report.device = device;
  say("bound, device " + device + " (" + approvedBy + ")");

  // ── 7. THIS TREE'S OWN CLIENT, IF ASKED FOR: the document stays the edge's, only the script's bytes are
  // this checkout's (first_message_repro.ts `serveClientFromTree`, and the cache trap it documents).
  if (has("--serve-tree")) {
    const mod = await import("file://" + HERE + "lib/first_message_repro.ts") as {
      serveClientFromTree: (
        c: Chrome,
        tree: string,
      ) => Promise<{ url: string; bytes: number; served: () => number }>;
    };
    const served = await mod.serveClientFromTree(chrome, CHECKOUT);
    report.servedTree = { url: served.url, bytes: served.bytes };
    say("serving this tree's client: " + served.url + " (" + served.bytes + " bytes)");
  }

  // ── 8. CONNECT: one ticket, one tab, so the lease in sessionStorage is this tab's.
  const use = await fetch(ORIGIN + "/account/devices/" + encodeURIComponent(device) + "/use", {
    method: "POST",
    headers: { cookie: "loom_acct=" + cm[2] },
    redirect: "manual",
  });
  const ticketUrl = use.headers.get("location") ?? "";
  if (use.status !== 303 || ticketUrl === "") {
    throw new Error("Connect answered " + use.status + " with no location - nothing to open");
  }
  const relay = new URL(ticketUrl).origin;
  // THE PANEL'S OWN ADDRESS, off the ticket's path: `/server/<id>`. A session is below it, and the picker IS
  // it - `/client/` is not an address this edge serves any more, so a rig that named it measured a 404.
  const panel = relay + new URL(ticketUrl).pathname.replace(/\/+$/, "");
  await navigate(chrome, ticketUrl, { timeoutMs: 60_000 });
  await transcript.wait(/relay: peer=.* joined/, "a peer joining the device", 90_000);
  await settleRows(chrome, "the sidebar on the edge's picker");
  report.pickerPath = await evaluate<string>(chrome, "location.pathname");
  say("connected through the relay, on " + report.pickerPath);

  const readings = report.readings as Record<string, unknown>;

  // ── 9. THE MEASUREMENT, ONE SWITCH AT A TIME.
  // A. THE FULL NAVIGATION, picker -> session AND session -> another session, over the relay.
  const navA: Reading[] = [];
  const navB: Reading[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const a = created[round % 2 === 0 ? 0 : 1];
    const b = created[round % 2 === 0 ? 1 : 0];
    navA.push(
      await switchTo(
        chrome,
        "document",
        panel + "/session/" + encodeURIComponent(a),
        "picker -> /session/<a>",
        (c) => settleRows(c, "the sidebar on /session/<a>"),
      ),
    );
    navB.push(
      await switchTo(
        chrome,
        "document",
        panel + "/session/" + encodeURIComponent(b),
        "/session/<a> -> /session/<b>",
        (c) => settleRows(c, "the sidebar on /session/<b>"),
      ),
    );
    // AND BACK TO THE PICKER, so the next round's first switch is a picker -> session again.
    await switchTo(
      chrome,
      "document",
      panel + "/",
      "back to the picker",
      (c) => settleRows(c, "the sidebar on the picker"),
    );
  }

  // B. THE IN-PAGE MOVE THAT EXISTS TODAY: the model control is an anchor to #settings, so this is an
  // address change with no document, and the conversation's socket is left alone (a0eb5e7). This is the
  // floor a pushState switch pays.
  await switchTo(
    chrome,
    "document",
    panel + "/session/" + encodeURIComponent(created[0]),
    "session page",
    (c) => settleRows(c, "the sidebar"),
  );
  const inPage: Reading[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    inPage.push(
      await switchTo(
        chrome,
        "press",
        "(() => { const a = document.getElementById('provbtn') || document.querySelector('a[href=\"#settings\"]'); if (!a) return 'no model control'; a.click(); return 'pressed'; })()",
        "press the model control",
        (c) =>
          until(c, "!!window.__m && window.__m.marks.some((k) => k.name === 'sheet:open')", {
            what: "the settings sheet to open",
            timeoutMs: 20_000,
          }),
      ),
    );
    await evaluate(
      chrome,
      "(() => { const b = document.getElementById('settingsclose'); if (b) b.click(); else history.back(); return true; })()",
    );
    await new Promise((r) => setTimeout(r, 800));
  }

  // B2. THE SWITCH THE CARD IS ABOUT: a press on another row, in the document already on screen. The clock
  // starts at the press; what is timed is the OTHER SESSION'S TRANSCRIPT (the one thing this document does not
  // hold), and the sidebar is asked separately whether it ever stopped being there.
  //
  // COLD AND WARM ARE COUNTED APART. A session's socket has never been opened by this document the first time
  // it is asked for, and the machine reads that session's state then; afterwards it is a warm stream. Both are
  // reported, because averaging them would hide which half of the wait the fix moved.
  const view = chrome as Chrome;
  const rowPress = async (target: string, label: string): Promise<Reading> =>
    await switchTo(
      view,
      "row",
      ROW_PRESS(target),
      label,
      (c) =>
        until(c, "!!window.__m && window.__m.marks.some((k) => k.name === 'log:first')", {
          what: "the other session's transcript",
          timeoutMs: 45_000,
        }),
    );
  const inRowCold: Reading[] = [];
  const inRow: Reading[] = [];
  await evaluate(chrome, ROWS_MARK);
  inRowCold.push(await rowPress(created[1], "cold: a session this page has not shown"));
  await new Promise((r) => setTimeout(r, 800));
  for (let round = 0; round < 4; round++) {
    const target = created[round % 2 === 0 ? 0 : 1];
    inRow.push(await rowPress(target, "warm: back and forth between two sessions"));
    await new Promise((r) => setTimeout(r, 800));
  }

  // B3. THE BACK AND FORWARD BUTTONS, which this change makes a failure mode of its own: a `pushState` adds a
  // history entry, so a Back that loads the document would be WORSE than the navigation it replaced. Three
  // presses -- forward to another session, back, forward again -- and `Page.frameNavigated` must not fire on
  // any of them. The list's NODES are stamped before the first and checked after each, so "the sidebar stayed
  // put" is node identity rather than the row count.
  const loads: string[] = [];
  view.on("Page.frameNavigated", (payload) => {
    const frame = payload.frame as { parentId?: string; url?: string } | undefined;
    if (frame && !frame.parentId) loads.push(String(frame.url || ""));
  });
  const history: Array<Record<string, unknown>> = [];
  await evaluate(view, ROWS_MARK);
  const pathNow = await evaluate<string>(view, "location.pathname");
  const otherId = pathNow.indexOf(created[0]) >= 0 ? created[1] : created[0];
  const otherPath = panel + "/session/" + encodeURIComponent(otherId);
  const backPath = pathNow;
  const loadsBefore = loads.length;
  const step = async (label: string, act: () => Promise<unknown>, expected: string) => {
    await evaluate(view, "window.__reset ? (window.__reset(), true) : true").catch(() => {});
    const at = Date.now();
    await act();
    const ok = await until(
      view,
      "location.pathname === " + JSON.stringify(expected) +
        " && !!window.__m && window.__m.marks.some((k) => k.name === 'log:first')",
      { what: "the address and the transcript of " + label, timeoutMs: 45_000 },
    ).then(() => true).catch(() => false);
    const page = JSON.parse(await evaluate<string>(view, READ)) as {
      counts: unknown;
      marks: Array<{ name: string; at: number }>;
    };
    const mark = (name: string) => {
      const hit = (page.marks || []).find((m) => m.name === name);
      return hit ? Math.round(hit.at) : null;
    };
    history.push({
      label,
      expected,
      path: await evaluate<string>(view, "location.pathname"),
      pollMs: Date.now() - at,
      ms: mark("log:first"),
      sheetOrRows: mark("sidebar:rows"),
      waited: ok,
      loads: loads.length,
      rows: await evaluate<string>(view, ROWS_SAME),
      counts: page.counts,
      marks: page.marks,
    });
  };
  await step(
    "forward: a press on another row",
    () => evaluate(view, ROW_PRESS(otherId)),
    otherPath,
  );
  const first = await view.cdp.send("Page.getNavigationHistory");
  const firstHist = first.result as {
    currentIndex: number;
    entries: Array<{ id: number; url: string }>;
  };
  const hasBack = firstHist.currentIndex > 0;
  if (hasBack) {
    await step("back: the browser's own button", () => historyGo(view, -1), backPath);
    const backTo = await view.cdp.send("Page.getNavigationHistory");
    const backHist = backTo.result as {
      currentIndex: number;
      entries: Array<{ id: number; url: string }>;
    };
    if (backHist.entries[backHist.currentIndex + 1]) {
      await step("forward again: the browser's own button", () => historyGo(view, 1), otherPath);
    }
  }
  report.history = {
    loadsBefore,
    loadsAfter: loads.length,
    loaded: loads.slice(loadsBefore),
    steps: history,
  };
  say(
    "BACK/FORWARD: " + history.map((h) =>
      h.label + " -> " + h.path + " (" + h.ms + " ms, rows " + h.rows +
      ")"
    ).join(" | ") + " -- document loads: " + (loads.length - loadsBefore),
  );

  // C. THE SAME NAVIGATION ON THE MACHINE'S OWN HOME, whose document CARRIES the rows (PANEL_BOOT): the
  // contrast that says how much of the seconds is the relay rather than the page.
  await switchTo(
    chrome,
    "document",
    "http://127.0.0.1:" + PORT + "/session/" + encodeURIComponent(created[2]),
    "machine: /session/<a>",
    (c) =>
      until(c, MACHINE_ROWS, { what: "the machine's sidebar", timeoutMs: 30_000 }),
  );
  const local: Reading[] = [];
  for (let round = 0; round < Math.min(ROUNDS, 2); round++) {
    const target = created[(round + 3) % created.length];
    local.push(
      await switchTo(
        chrome,
        "document",
        "http://127.0.0.1:" + PORT + "/session/" + encodeURIComponent(target),
        "machine: /session/<a> -> /session/<b>",
        (c) => until(c, MACHINE_ROWS, { what: "the machine's sidebar", timeoutMs: 30_000 }),
      ),
    );
  }

  const summarize = (xs: Reading[]) => xs.map((r) => ({ label: r.label, how: r.how, ...split(r) }));
  const medians = (xs: Reading[]) => {
    const rows = xs.map((r) => split(r));
    const out: Record<string, number | null> = {};
    for (const k of SPLIT_KEYS) {
      out[k] = median(rows.map((row) => row[k]).filter((v): v is number => v !== null));
    }
    return out;
  };
  readings.navigationPickerToSession = { samples: summarize(navA), median: medians(navA) };
  readings.navigationSessionToSession = { samples: summarize(navB), median: medians(navB) };
  readings.inPageSheet = { samples: summarize(inPage), median: medians(inPage) };
  readings.inPageRowCold = { samples: summarize(inRowCold), median: medians(inRowCold) };
  readings.inPageRow = { samples: summarize(inRow), median: medians(inRow) };
  readings.machineNavigation = { samples: summarize(local), median: medians(local) };
  report.marks = { navA: navA.map((r) => r.page.marks), navB: navB.map((r) => r.page.marks) };
  report.inRow = inRow.map((r) => ({
    label: r.label,
    href: r.page.href,
    path: r.page.path,
    timeOrigin: r.page.timeOrigin,
    counts: r.page.counts,
    marks: r.page.marks,
    ws: r.page.ws,
  }));
  report.inPage = inPage.map((r) => ({
    label: r.label,
    href: r.page.href,
    path: r.page.path,
    timeOrigin: r.page.timeOrigin,
    zero: r.page.zero,
    documentIdentity: r.page.href,
    marks: r.page.marks,
    ws: r.page.ws,
  }));
  report.sockets = { navA: navA.map((r) => r.page.ws), navB: navB.map((r) => r.page.ws) };
  report.resources = { navA: navA[0]?.page.resources, navB: navB[0]?.page.resources };
  report.counts = { navA: navA[0]?.page.counts, navB: navB[0]?.page.counts };

  const fmt = (o: Record<string, number | null>) =>
    SPLIT_KEYS.filter((k) => o[k] !== null).map((k) => k + " " + o[k]).join(", ");
  const med = (name: string) =>
    (readings[name] as { median: Record<string, number | null> }).median;
  say(
    "NAVIGATION picker -> /session/<id>  (n=" + navA.length + "): " +
      fmt(med("navigationPickerToSession")),
  );
  say(
    "NAVIGATION /session/<a> -> /session/<b>   (n=" + navB.length + "): " +
      fmt(med("navigationSessionToSession")),
  );
  say("IN-PAGE #settings press       (n=" + inPage.length + "): " + fmt(med("inPageSheet")));
  say("IN-PAGE row press, COLD (n=" + inRowCold.length + "): " + fmt(med("inPageRowCold")));
  say("IN-PAGE row press, WARM (n=" + inRow.length + "): " + fmt(med("inPageRow")));
  say(
    "MACHINE /session/<a> -> /session/<b>    (n=" + local.length + "): " +
      fmt(med("machineNavigation")),
  );

  // A PICTURE OF THE PHONE, with the drawer open: what he is looking at when he says the sidebar is late.
  await evaluate(
    chrome,
    "(() => { const b = document.getElementById('menu'); if (b && document.body.dataset.drawer !== 'open') b.click(); return true; })()",
  );
  await new Promise((r) => setTimeout(r, 600));
  await screenshot(chrome, EVIDENCE + "/page-switch-" + TAG + "-" + WIDTH + "x" + HEIGHT + ".png");

  const out = EVIDENCE + "/page-switch-" + TAG + ".json";
  await Deno.writeTextFile(out, JSON.stringify(report, null, 2) + "\n");
  await Deno.writeTextFile(EVIDENCE + "/loombot-" + TAG + ".log", transcript.text());
  say("report: " + out);

  // ── TEARDOWN, in the order AGENT.md insists on: unbind AS THE DEVICE, then ^C on the pty.
  let liveAfter: string[] | null = null;
  try {
    await fetch("http://127.0.0.1:" + PORT + "/apis/account/unbind", {
      method: "POST",
      headers: { cookie: loombotCookie },
    });
    say("unbound through the panel's own route");
  } catch (e) {
    say("the unbind route did not answer: " + String(e));
  }
  try {
    const list = await fetch(ORIGIN + "/apis/servers", {
      headers: { cookie: cm[1] + "=" + cm[2] },
    });
    const body = await list.json().catch(() => ({})) as {
      devices?: Array<{ id: string; revoked?: boolean }>;
    };
    liveAfter = (body.devices ?? []).filter((d) => d.revoked !== true).map((d) => d.id);
    if (liveAfter.includes(device)) {
      // THE SAFETY NET, and it is SAID rather than silent: this row must not be left on the account.
      await fetch(ORIGIN + "/apis/servers/" + encodeURIComponent(device) + "/revoke", {
        method: "POST",
        headers: { cookie: cm[1] + "=" + cm[2] },
      }).catch(() => {});
      say("THE UNBIND LEFT THE ROW: " + device + " had to be revoked at the account");
    } else {
      say(
        "the account's live list no longer holds " + device + " (" + liveAfter.length +
          " row(s) left)",
      );
    }
  } catch (e) {
    say("could not read the account's list: " + String(e));
  }
  report.liveAfter = liveAfter;
  await Deno.writeTextFile(
    EVIDENCE + "/page-switch-" + TAG + ".json",
    JSON.stringify(report, null, 2) + "\n",
  ).catch(() => {});
} catch (e) {
  report.error = String(e instanceof Error ? e.stack ?? e.message : e);
  say("FAILED: " + report.error);
  await Deno.writeTextFile(EVIDENCE + "/loombot-" + TAG + ".log", transcript.text()).catch(
    () => {},
  );
  await Deno.writeTextFile(
    EVIDENCE + "/page-switch-" + TAG + ".json",
    JSON.stringify(report, null, 2),
  )
    .catch(() => {});
} finally {
  if (chrome) {
    await chrome.stop();
    await chrome.removeProfile();
  }
  if (loombot) {
    try {
      if (loombotIn) await loombotIn.write(new Uint8Array([3]));
      await Promise.race([loombot.status, new Promise((r) => setTimeout(r, 15_000))]);
    } catch {
      /* already gone */
    }
    try {
      loombot.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    await loombot.status.catch(() => {});
  }
  if (!has("--keep") && chrome) await Deno.remove(RIG, { recursive: true }).catch(() => {});
  if (report.error) Deno.exit(1);
}
