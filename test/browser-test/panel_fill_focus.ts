#!/usr/bin/env -S deno run -A
// rig: local
/**
 * **A HIDDEN SUBTREE WITH THE FOCUS INSIDE IT** -- the owner's console, 2026-11-06:
 *
 *   Blocked aria-hidden on an element because its descendant retained focus. ...
 *   Element with focus: <a.fill>
 *   Ancestor with aria-hidden: <a class="fill current" href="/session/20261006T170807" tabindex="-1" aria-hidden="true">
 *
 * WHAT THAT ELEMENT IS: the session row's `.fill` (client/panel.js `panelRow`) -- an empty anchor laid over the
 * strip's empty left side so that pressing anywhere in a row opens the row. It carries `aria-hidden="true"`
 * because it is a DUPLICATE of the row's own link and a screen reader must hear one link per row, and
 * `tabindex="-1"` so it is not a second tab stop. What `tabindex="-1"` does NOT do is make an anchor
 * unfocusable BY CLICK: focus moves on mousedown, so pressing that strip put the keyboard focus inside a
 * subtree the page had told assistive technology to ignore. Chrome refuses the hide and logs the line above.
 *
 * THE SEQUENCE THIS RIG WALKS, in a real Chrome on the REAL served document (`loombot/page_assets.ts`
 * `servedPage`, i.e. the built bundle in `loombot/page_assets.json` -- run `deno task build` first or you
 * are measuring the last build):
 *
 *   1. the panel is up with one session row, at 1280x900;
 *   2. a REAL mouse press on the row's strip (`.blockacts .fill`), with the navigation cancelled by an instrument
 *      so the document under measurement survives the press;
 *   3. assert: no console warning naming aria-hidden, `document.activeElement` is not inside an
 *      aria-hidden/inert subtree, and the fill did not become the focus or the `current` row;
 *   4. the same press WITHOUT the instrument: the row still opens (the mousedown cancellation costs the
 *      click nothing), which is the thing a naive "make it inert" fix would break;
 *   5. the same press at 390x844, through the phone's drawer (#menu, then the row's strip);
 *   6. an app opened FROM the panel (Apps, then the app's tab) -- the owner's sequence -- with the same two
 *      assertions, plus the audit of the whole document: no element carrying aria-hidden="true" has a
 *      DESCENDANT that can take focus.
 *
 * RED BEFORE, GREEN AFTER, and that is the evidence this file is for: against the artifact built from the
 * unfixed `client/panel.js` step 3 prints the browser's own line, with `activeIsFill: true`; against the fixed
 * one it prints `ariaHiddenWarnings: []` and `active: "BODY"`.
 *
 * `inert` WAS MEANT TO BE THE FIX AND CANNOT BE, which is why it is not one (step 4 measures it): an inert
 * subtree is absent to HIT TESTING, so an inert fill stops opening the row -- the one thing the element is
 * for. The fix is the mechanism this tree already uses for exactly this (keepFocus, and `tabEl` in
 * client/conversation.js): cancel mousedown, so the pointer never places focus there.
 *
 *     deno run -A test/browser-test/panel_fill_focus.ts [--evidence <dir>]
 *
 * Exits non-zero when a claim is false. Chrome, like everything in this directory, so it is NOT `deno test`.
 */
import {
  type Chrome,
  evaluate,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
import { assetResponse, servedPage } from "../../loombot/page_assets.ts";
import { THEME_CSS } from "../../shared/theme.ts";

const EVIDENCE = await evidence("aria-hidden");
await Deno.mkdir(EVIDENCE, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ONE ROW, in the shape the panel draws (tests/loombot_panel_test.ts `ROWS`), with an id of its own so the
 *  address the fill carries is a different path from the page under measurement. */
const ROW = {
  id: "demo2",
  path: "/rig/work",
  title: "the demo row",
  last: "something happened",
  created: Date.parse("2026-11-06T09:15:00Z"),
  at: Date.parse("2026-11-06T10:00:00Z"),
  turns: 2,
  open: true,
  state: "idle",
};
/** ONE APP, registered, so the owner's own sequence (Apps -> the app's tab) can be walked. */
const APPS = [{
  name: "viewer",
  title: "viewer",
  player: true,
  version: 1,
  etag: '"e1"',
  reveal: 0,
}];
const APP_PAGE =
  '<!doctype html><html><head><title>app</title></head><body><h1 id="app">app</h1></body></html>';

const page = () => servedPage({ rows: [ROW], provider: null, closeable: false });
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, (req) => {
  const url = new URL(req.url);
  const path = url.pathname || "/";
  // THE PANEL DOCUMENT, at every session address this rig hands out: the row's own address is /session/demo2, and
  // step 4 navigates to it.
  if (path === "/session/demo" || path === "/session/demo2") {
    return new Response(page(), { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (path.startsWith("/assets/")) {
    return assetResponse(path, req) ?? new Response("no such asset in this rig", { status: 404 });
  }
  if (path === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  if (path === "/apis/sessions") return json([ROW]);
  if (path === "/session/demo/apps" || path === "/session/demo2/apps") {
    return json({ ok: true, apps: APPS });
  }
  if (path.startsWith("/session/demo/app/viewer") || path.startsWith("/session/demo2/app/viewer")) {
    return new Response(APP_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (
    (path === "/session/demo/ws" || path === "/session/demo2/ws") &&
    req.headers.get("upgrade") === "websocket"
  ) {
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onmessage = () => {};
    return response;
  }
  return json({ ok: false, path });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

const chrome: Chrome = await launchChrome({ width: 1280, height: 900 });
let failure = "";
let checks = 0;
function check(step: string, saw: Record<string, unknown>, want: Record<string, unknown>) {
  checks += Object.keys(want).length;
  const bad = Object.entries(want).filter(([k, v]) => JSON.stringify(saw[k]) !== JSON.stringify(v));
  if (bad.length) {
    failure += "\n" + step + ": " +
      bad.map(([k, v]) => k + "=" + JSON.stringify(saw[k]) + " wanted " + JSON.stringify(v)).join(
        ", ",
      );
  }
  console.log((bad.length ? "FAIL " : "ok   ") + step + " " + JSON.stringify(saw));
}

/** EVERY WORD THE BROWSER SAID, from both streams it can say it on: a DOM violation arrives as
 *  `Log.entryAdded` (source "violation"), a page's own console.warn as `Runtime.consoleAPICalled`. */
const said: { from: string; level: string; text: string }[] = [];
chrome.on("Runtime.consoleAPICalled", (p) => {
  const list = (p.args ?? []) as { value?: unknown; description?: string }[];
  const text = list.map((a) => (a.value !== undefined ? String(a.value) : (a.description ?? "")))
    .join(" ");
  said.push({ from: "console", level: String(p.type), text });
});
chrome.on("Log.entryAdded", (p) => {
  const e = (p.entry ?? {}) as { source?: string; level?: string; text?: string };
  said.push({
    from: "log:" + String(e.source ?? ""),
    level: String(e.level ?? ""),
    text: String(e.text ?? ""),
  });
});
await chrome.cdp.send("Log.enable");
// **AND THE ACCESSIBILITY SUBSYSTEM HAS TO BE ON, OR THIS RIG CANNOT SEE THE BUG IT IS FOR.** The warning
// below is emitted from Blink's a11y code, which a headless browser never computes while no AX client is
// attached: with `Log.enable` alone, the focused aria-hidden anchor logs NOTHING (measured here, 2026-11-06,
// `Log.enable` alone vs `Accessibility.enable` added: 0 warnings vs the browser's own line). `Accessibility
// .enable` is that client. It changes nothing about the page -- only whether the browser looks.
await chrome.cdp.send("Accessibility.enable");
const ariaHiddenWarnings = () => said.filter((m) => /aria-hidden/i.test(m.text)).map((m) => m.text);

/**
 * WHAT THE PAGE LOOKS LIKE FROM HERE: where the focus is, whether it is inside a subtree that says it is
 * hidden, and the strip's own two attributes. `focusableInHidden` is the document-wide audit: for every
 * element carrying aria-hidden="true", the DESCENDANTS that can take focus.
 */
const SNAP = `(() => {
  const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex]';
  const hiddenFor = (n) => {
    for (let x = n; x && x !== document.documentElement; x = x.parentElement) {
      if (x.getAttribute && (x.getAttribute('aria-hidden') === 'true' || x.hasAttribute('inert'))) return x;
    }
    return null;
  };
  const name = (n) => n ? n.tagName + (n.className ? '.' + String(n.className).split(' ').join('.') : '') : null;
  const active = document.activeElement;
  const h = hiddenFor(active);
  const fill = document.querySelector('#wslist .block .blockacts .fill');
  // THE ROW'S OWN LINK IS THE BLOCK'S a.blockmain (99d25ce7 renamed a.ws; this line was missed, so linkCls read null).
  const link = document.querySelector('#wslist .block a.blockmain');
  const audit = [];
  for (const n of document.querySelectorAll('[aria-hidden="true"]')) {
    const inside = Array.from(n.querySelectorAll(FOCUSABLE)).map(name);
    if (inside.length) audit.push(name(n) + ' > ' + inside.join(','));
  }
  return {
    path: location.pathname,
    active: name(active),
    activeIsFill: !!(active && active.classList && active.classList.contains('fill')),
    activeHidden: name(h),
    fill: fill ? {
      ariaHidden: fill.getAttribute('aria-hidden'),
      tabindex: fill.getAttribute('tabindex'),
      cls: fill.className,
      href: fill.getAttribute('href'),
    } : null,
    linkCls: link ? link.className : null,
    focusableInHidden: audit,
    frames: document.querySelectorAll('#appframes > iframe').length,
    appOn: document.body.dataset.app || null,
    drawer: document.body.dataset.drawer || null,
  };
})()`;

/** Press, then read. The navigation is held open by a capture listener so the document survives the press --
 *  it cancels the CLICK's default only, and focus is placed on MOUSEDOWN, so this instrument cannot hide the
 *  bug it is here to see. */
async function pressStrip(chrome: Chrome, hold: boolean) {
  await evaluate(chrome, `window.__hold = ${hold ? "true" : "false"}`);
  await pressSelector(chrome, "#wslist .block .blockacts .fill");
  await sleep(400);
}

const steps: Record<string, unknown>[] = [];
/** A console message counts for the step it arrived under: each snapshot takes the window since the last one. */
let mark = 0;
async function snap(step: string): Promise<Record<string, unknown>> {
  const all = ariaHiddenWarnings();
  const window = all.slice(mark);
  mark = all.length;
  const saw = { ...(await evaluate<Record<string, unknown>>(chrome, SNAP)), warned: window };
  steps.push({ step, ...saw });
  return saw;
}
/** The strip's own attributes, as one object, so a step can say "and it is still what it was". */
const FILL = { ariaHidden: "true", tabindex: "-1", cls: "fill", href: "/session/demo2" };

try {
  // THE INSTRUMENT, installed in every document this tab loads: it holds a press on the strip open, and it
  // counts the presses that actually REACH the fill (which is how the inert measurement below is read).
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__hold = false;
       window.__fillClicks = 0;
       addEventListener('click', (e) => {
         const t = e.target;
         if (!(t && t.closest && t.closest('#wslist .blockacts .fill'))) return;
         window.__fillClicks++;
         if (window.__hold) e.preventDefault();
       }, true);`,
  });

  // ── 1. THE PANEL, ONE ROW, 1280 ───────────────────────────────────────────────────────────────────────
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `!!document.querySelector('#wslist .block .blockacts .fill')`, {
    timeoutMs: 10000,
    what: "the panel to draw its row",
  });
  await snap("1. up");
  check("1. one row: its strip's fill is hidden from AT and out of the tab order", {
    ...(await evaluate<Record<string, unknown>>(chrome, SNAP)),
  }, { fill: FILL, linkCls: "blockmain" });
  await screenshot(chrome, EVIDENCE + "/1-panel-1280.png");

  // ── 2. A REAL PRESS ON THE STRIP, WITH THE NAVIGATION HELD OPEN ───────────────────────────────────────
  await pressStrip(chrome, true);
  const s1 = await snap("2. pressed the strip");
  check("2. the press leaves no focus inside a hidden subtree, and the browser says nothing", s1, {
    activeIsFill: false,
    activeHidden: null,
    warned: [],
    focusableInHidden: [],
    fill: FILL,
  });

  // ── 3. THE SAME PRESS, NAVIGATION ALLOWED: the row still opens ────────────────────────────────────────
  await pressStrip(chrome, false);
  await until(chrome, `location.pathname === '/session/demo2'`, {
    timeoutMs: 8000,
    what: "the strip's press to open the row it belongs to",
  });
  const s2 = await snap("3. pressed again, no instrument");
  check("3. the strip still opens the row (a mousedown cancellation costs the click nothing)", s2, {
    path: "/session/demo2",
    warned: [],
  });

  // ── 4. WHY THE FIX IS NOT `inert`: measured at the point a person presses ─────────────────────────────
  //    Chrome's own line suggests inert, and on this element it is wrong. An inert subtree is absent to HIT
  //    TESTING, so the press would land on the strip's parent and the row would stop opening -- the one thing
  //    the fill exists for. Read at the same coordinate twice, with the same element, so a dead probe cannot
  //    read as a finding: the second reading is the press a person actually makes.
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `!!document.querySelector('#wslist .block .blockacts .fill')`, {
    timeoutMs: 10000,
  });
  // ONE EVALUATE PER READING, AND THE SAME ELEMENT IN IT (2026-12-20): the list can be redrawn between two
  // evaluates (a status frame repaints the rows), and then `inert` was set on a row that was no longer the one
  // measured - the reading said "inert does not take the press" about an element that was never inert.
  const AT_POINT = (inert: boolean) =>
    `(() => {
    const f = document.querySelector('#wslist .block .blockacts .fill');
    f.inert = ${inert};
    const r = f.getBoundingClientRect();
    const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    f.inert = false;
    return e ? e.tagName + (e.className ? '.' + String(e.className).split(' ').join('.') : '') : null;
  })()`;
  const inertAt = await evaluate<string | null>(chrome, AT_POINT(true));
  const plainAt = await evaluate<string | null>(chrome, AT_POINT(false));
  await evaluate(chrome, `window.__hold = true; window.__fillClicks = 0`);
  await pressSelector(chrome, "#wslist .block .blockacts .fill");
  await sleep(300);
  const plainClicks = await evaluate<number>(chrome, "window.__fillClicks");
  check("4. inert would take the press WITH it, so the strip cannot be inert", {
    plainAt,
    inertTakesItWith: inertAt !== "A.fill",
    plainClicks,
  }, { plainAt: "A.fill", inertTakesItWith: true, plainClicks: 1 });
  // ── 5. THE SAME SEQUENCE AT 390, THROUGH THE DRAWER ───────────────────────────────────────────────────
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `!!document.querySelector('#wslist .block .blockacts .fill')`, {
    timeoutMs: 10000,
  });
  await pressSelector(chrome, "#menu");
  await until(chrome, `document.body.dataset.drawer === 'open'`, { timeoutMs: 4000 });
  await pressStrip(chrome, true);
  const s3 = await snap("5. phone: pressed the strip in the drawer");
  check("5. at 390x844 the press is clean too, and the drawer shut as it should", s3, {
    activeIsFill: false,
    activeHidden: null,
    warned: [],
    focusableInHidden: [],
    drawer: "closed",
    fill: FILL,
  });
  await screenshot(chrome, EVIDENCE + "/2-panel-390.png");

  // ── 6. THE OWNER'S OWN SEQUENCE: OPEN AN APP FROM THE PANEL ───────────────────────────────────────────
  await chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.querySelectorAll('#tabs a').length > 0`, {
    timeoutMs: 10000,
    what: "the app strip to be drawn",
  });
  await pressSelector(chrome, "#appmenubtn");
  await until(chrome, `!document.getElementById('appmenu').hidden`, { timeoutMs: 4000 });
  await pressSelector(chrome, "#tabs a");
  await until(chrome, `document.body.dataset.app === 'on'`, { timeoutMs: 10000 });
  const s4 = await snap("6. an app opened from the panel");
  check(
    "6. opening an app from the panel: the frame is up, focus is not hidden, the console is clean",
    s4,
    {
      frames: 1,
      appOn: "on",
      activeIsFill: false,
      activeHidden: null,
      warned: [],
      focusableInHidden: [],
    },
  );
  await screenshot(chrome, EVIDENCE + "/3-app-open.png");

  // EVERY WORD THE BROWSER SAID, in the report: the clean console is a claim, and this is the evidence for it.
  await Deno.writeTextFile(
    EVIDENCE + "/report.json",
    JSON.stringify({ steps, said, verdict: failure === "" ? "green" : "red" }, null, 2) + "\n",
  );
  console.log("\n==== every console line the run collected (" + said.length + ") ====");
  for (const m of said) console.log("  [" + m.from + "/" + m.level + "] " + m.text.slice(0, 300));
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}
judged(checks);
if (failure !== "") {
  console.error("\nFAILED:" + failure);
  Deno.exit(1);
}
console.log("\nall claims hold");
