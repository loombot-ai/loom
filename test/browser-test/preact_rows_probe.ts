#!/usr/bin/env -S deno run -A
/**
 * THE ROW LIST DRAWN BY PREACT'S DIFF, MEASURED IN A REAL BROWSER (card t20261109-165042-d2e5).
 *
 * WHAT THIS ANSWERS, and it is the third number the card asks for: `client/panel_rows.js` is the same
 * interaction - twenty rows, the ⋯ trigger, the menu - drawn by a keyed diff instead of built node by node.
 * The question is whether the thing a rebuild costs, and could therefore lose, is actually kept: the list's
 * scroll and the caret on the trigger. So the page below is the prototype mounted over a fixture of twenty
 * rows under loom's OWN sheet (`shared/web_shell_css.ts` + `shared/web_panel_css.ts`), its runtime comes from
 * the bytes loom serves at `/ui/preact-<version>.js`, and one press is a REAL one.
 *
 * THE PAGE IS NOT loombot's DOCUMENT: no server, no session, no door. A row's contents here are a fixture
 * (`ctx` below supplies the four sentences a row reads), because the question is the RENDERER and a live
 * loom would only add the things this file is not measuring.
 *
 *   deno run -A test/browser-test/preact_rows_probe.ts [--checkout <tree>] [--evidence <dir>]
 */
import {
  type Chrome,
  evaluate,
  freePort,
  launchChrome,
  navigate,
  press,
  screenshot,
  until,
} from "./cdp.ts";
import { PANEL_CSS } from "../../shared/web_panel_css.ts";
import { SHELL_CSS } from "../../shared/web_shell_css.ts";
import { PREACT_JS, PREACT_URL } from "../../loombot/preact_js.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const EVIDENCE = flag("--evidence") ?? await Deno.makeTempDir({ prefix: "loom-preact-probe-" });
const PORT = freePort();
const ROWS = 20;
const ROUNDS = 4;
const say = (s: string): void => console.log("[preact-rows] " + s);

const PAGE_SCRIPT = `
import { drawRows } from "/rows.js";
const list = document.getElementById("wslist");
const now = Date.now();
const rows = [];
for (let i = 0; i < ${ROWS}; i++) {
  rows.push({
    id: "s" + i,
    title: "session " + (i + 1) + " of the row-list measurement",
    running: i < 12,
    open: i < 12,
    at: now - i * 60000,
    created: now - 3600000,
    turns: i,
  });
}
const ctx = {
  rows: rows,
  currentId: "s0",
  menuFor: null,
  stopping: null,
  turn: null,
  devOnly: false,
  statusOf: () => ({ dot: "idle", word: "idle" }),
  wordOf: () => null,
  hrefOf: (id) => "/session/" + id,
  sinceText: () => "4 minutes ago",
  beganText: () => "an hour ago",
  yields: () => false,
  onVerb: (verb, w) => { window.__pressed = verb + " " + w.id; },
  onInterrupt: () => { window.__pressed = "interrupt"; },
  onStopLoom: () => { window.__pressed = "close"; },
  onTrigger: (w) => { ctx.menuFor = ctx.menuFor === w.id ? null : w.id; drawRows(list, ctx); },
};
window.__ctx = ctx;
window.__draw = () => drawRows(list, ctx);
// THE PAGE'S OWN CLICK-AWAY WALK (client/panel.js): a press that started outside any .rowacts shuts the menu.
// It is here because a press is how this rig shuts the menu, and a fixture without it would measure a
// page nobody can close.
document.addEventListener("click", (e) => {
  if (ctx.menuFor === null) return;
  for (let n = e.target; n; n = n.parentNode) {
    if (("" + (n.className || "")).split(" ").indexOf("acts") >= 0) return;
  }
  ctx.menuFor = null;
  drawRows(list, ctx);
});
drawRows(list, ctx);
window.__mounted = true;
`;

const DOCUMENT = (css: string): string =>
  `<!doctype html><html><head><meta charset="utf-8">
<title>the row list, drawn by the diff</title>
<style>${css}</style>
<script src="${PREACT_URL}"></script>
</head><body data-side="open">
<div id="panel"><div id="wsbody"><div id="wslist"></div></div></div>
<script type="module">${PAGE_SCRIPT}</script>
</body></html>`;

/** The work one press does, counted where it happens (the same instrument the panel's own rig uses). */
const INSTRUMENT = `(() => {
  window.__m = { built: [] };
  let built = 0;
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => { built++; return createElement(tag); };
  const createTextNode = document.createTextNode.bind(document);
  document.createTextNode = (text) => { built++; return createTextNode(text); };
  const made = () => { const n = built; built = 0; return n; };
  let at = 0;
  document.addEventListener("click", function () { made(); at = performance.now(); }, true);
  window.addEventListener("click", function () {
    if (!at) return;
    window.__m.built.push(made());
    at = 0;
  }, false);
})()`;

const SNAPSHOT = `(() => {
  const panel = document.getElementById("panel");
  const list = document.getElementById("wslist");
  const a = document.activeElement;
  return {
    top: Math.round(panel.scrollTop),
    max: Math.round(panel.scrollHeight - panel.clientHeight),
    focus: a && a.getAttribute ? (a.getAttribute("data-focus") || a.tagName) : "(none)",
    rows: list.querySelectorAll("[data-id]").length,
    sheets: list.querySelectorAll(".sheet").length,
    items: list.querySelectorAll(".sheet .act").length,
    fills: list.querySelectorAll("a.fill").length,
    gaps: list.querySelectorAll(".wsgap").length,
  };
})()`;

const AIM = `(() => {
  const panel = document.getElementById("panel");
  const box = panel.getBoundingClientRect();
  const dots = Array.from(document.querySelectorAll("#wslist .act.dots"));
  for (const b of dots) {
    const r = b.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y = Math.round(r.top + r.height / 2);
    if (y < box.top + 4 || y > box.bottom - 4) continue;
    const hit = document.elementFromPoint(x, y);
    if (hit !== b) continue;
    return { x: x, y: y, row: b.closest("[data-id]").getAttribute("data-id") };
  }
  return null;
})()`;

const SHAPE = `(() => {
  const list = document.getElementById("wslist");
  const row = list.querySelector("[data-id]");
  const out = [];
  const walk = (n, depth) => {
    if (n.nodeType !== 1) return;
    const attrs = [];
    for (const a of ["class", "data-id", "data-focus", "tabindex", "aria-hidden", "aria-haspopup", "aria-expanded", "role", "href"]) {
      if (n.hasAttribute(a)) attrs.push(a + "=" + n.getAttribute(a));
    }
    out.push(depth + " " + n.tagName.toLowerCase() + (attrs.length ? " " + attrs.join(" ") : ""));
    for (const k of n.children) walk(k, depth + 1);
  };
  walk(row, 0);
  return { row: out, sheet: (() => { const s = list.querySelector(".sheet"); if (!s) return null; const o = []; for (const b of s.children) o.push(b.tagName.toLowerCase() + "." + b.getAttribute("class") + " " + b.getAttribute("data-focus") + " " + b.textContent); return o; })() };
})()`;

const server = Deno.serve({ port: PORT, onListen: () => {} }, (req) => {
  const path = new URL(req.url).pathname;
  if (path === "/") {
    return new Response(DOCUMENT(SHELL_CSS + PANEL_CSS), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  if (path === PREACT_URL) {
    return new Response(PREACT_JS, {
      headers: { "content-type": "text/javascript; charset=utf-8" },
    });
  }
  if (path === "/rows.js") {
    return Deno.readFile(CHECKOUT + "/client/panel_rows.js").then((b) =>
      new Response(b, { headers: { "content-type": "text/javascript; charset=utf-8" } })
    );
  }
  return new Response("not found", { status: 404 });
});

await Deno.mkdir(EVIDENCE, { recursive: true });
const report: Record<string, unknown> = { checkout: CHECKOUT, port: PORT, rows: ROWS };
let chrome: Chrome | undefined;
try {
  chrome = await launchChrome({ profile: EVIDENCE + "/chrome", width: 1400, height: 900 });
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
  await navigate(chrome, `http://127.0.0.1:${PORT}/`);
  await until(chrome, `window.__mounted === true`, { what: "the mounted list", timeoutMs: 20_000 });
  report.runtime = await evaluate(
    chrome,
    `({
    preact: typeof self.preact,
    h: typeof self.preact.h,
    render: typeof self.preact.render,
    script: ${JSON.stringify(PREACT_URL)},
  })`,
  );
  report.shape = await evaluate(chrome, SHAPE);
  say("mounted " + JSON.stringify(report.runtime));
  say("the row's own DOM: " + (report.shape as { row: string[] }).row.join(" | "));

  const start = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => {
      const panel = document.getElementById("panel");
      const max = panel.scrollHeight - panel.clientHeight;
      panel.scrollTop = Math.round(max / 2);
      return { viewport: innerWidth + "x" + innerHeight, max: max };
    })()`,
  );
  report.start = start;
  report.startSnapshot = await evaluate(chrome, SNAPSHOT);
  say(
    "scrolled to the middle: " + JSON.stringify(report.startSnapshot) + " (max " +
      (start as { max: number }).max + "px)",
  );

  const rounds: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ROUNDS; i++) {
    const aim = await evaluate<{ x: number; y: number; row: string } | null>(chrome, AIM);
    if (!aim) throw new Error("no reachable ⋯ on the scrolled list");
    const before = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const n0 = await evaluate<number>(chrome, `window.__m.built.length`);
    await press(chrome, aim.x, aim.y);
    await until(chrome, `document.querySelectorAll("#wslist .sheet").length === 1`, {
      what: "the sheet",
      timeoutMs: 10_000,
    });
    const open = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const sheet = await evaluate(chrome, SHAPE);
    const gap = await evaluate<{ x: number; y: number } | null>(
      chrome,
      `(() => { const g = document.querySelector("#wslist .wsgap"); if (!g) return null; const r = g.getBoundingClientRect(); return { x: Math.round(r.left + 8), y: Math.round(r.top + r.height / 2) }; })()`,
    );
    if (!gap) throw new Error("no divider to press");
    await press(chrome, gap.x, gap.y);
    await until(chrome, `document.querySelectorAll("#wslist .sheet").length === 0`, {
      what: "the sheet shut",
      timeoutMs: 10_000,
    });
    const shut = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const n1 = await evaluate<number>(chrome, `window.__m.built.length`);
    const made = await evaluate<number[]>(chrome, `window.__m.built`);
    rounds.push({
      row: aim.row,
      point: aim.x + "," + aim.y,
      before,
      open,
      shut,
      sheetItems: (sheet as { sheet: string[] | null }).sheet,
      built: made.slice(n0, n1),
    });
    say(
      "press " + (i + 1) + " on " + aim.row + " at " + aim.x + "," + aim.y + ": scrollTop " +
        before.top + " -> " + open.top + " (shut " + shut.top + "), focus " + before.focus +
        " -> " +
        open.focus + " (shut " + shut.focus + "), built " + JSON.stringify(made.slice(n0, n1)),
    );
  }
  report.rounds = rounds;
  report.scrollLost = rounds.map((r) =>
    (r.before as { top: number }).top - (r.open as { top: number }).top
  );
  report.focusKept = rounds.map((r) =>
    (r.before as { focus: string }).focus === (r.open as { focus: string }).focus
  );
  report.builtPerPress = rounds.flatMap((r) => r.built as number[]);

  await evaluate(
    chrome,
    `(() => { const p = document.getElementById("panel"); p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2); return p.scrollTop; })()`,
  );
  await screenshot(chrome, EVIDENCE + "/preact-rows-1400x900.png");
  await Deno.writeTextFile(EVIDENCE + "/preact-rows.json", JSON.stringify(report, null, 2) + "\n");
  say("report: " + EVIDENCE + "/preact-rows.json");
} finally {
  if (chrome) {
    await chrome.stop();
    await chrome.removeProfile();
  }
  await server.shutdown();
}
