#!/usr/bin/env -S deno run -A
// rig: local
// ── THE OWNER'S GREY BACK, IN REAL CHROME (card t20261118: "back 按钮有问题，经常是灰色的") ──────────────
//
// THE REPORT: the viewer's Back row is often grey. WHAT THE PAGE DOES: the row is `past.length === 0`
// (`src/app.js` paintMenu), and `past` is one DOCUMENT's model of a walk the BROWSER owns — the entries
// behind survive a reload and `timeOrigin` does not. So a document that REPLACES another at the same
// address (a frame reload, a re-registration, an eviction and re-open: the panel does all three) starts
// over with an empty stack over a real walk — grey with somewhere to go.
//
// THIS RIG MEASURES THAT ONE SEQUENCE, in a real Chrome, in a real panel frame, over the REAL page bytes:
//
//   1. a fresh frame, the viewer showing `a.md` — a landing, so the row is grey and that is RIGHT;
//   2. the app moves to `b.md` — one entry behind, the row is on;
//   3. `location.reload()` INSIDE the frame: the same joint entry, the same store, a NEW document;
//   4. the walk it stands on (past/named/walkable), and whether the row can act — THE CLAIM;
//   5. the browser's own Back from there: one `open_path` for the view behind, the entry it walked onto
//      STILL NAMED for that view (before the fix this press asked nothing and renamed it to b.md), and the
//      row grey again at the landing.
//
// WHAT IS REAL: Chrome, `assets/index.html` + `assets/app.js` + the page's own CSS as loombot serves them,
// a real panel frame (no sandbox, as the panel has had none since 2026-11-06), a real reload and a real
// `history.back()`. WHAT IS NOT: the viewer's server — a stub answers `__event` with two frames — and
// loombot, which this rig never starts. NO PORT: the kernel is asked for one (`Deno.serve({port: 0})`).
import { type Chrome, evaluate, launchChrome, navigate, screenshot } from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";
import { appPageSnippet } from "../../loombot/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";

const VIEWER = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
const EVIDENCE = (await evidence("viewer-reload")) + "/";

// ── the two files the stub server shows ─────────────────────────────────────────────────────────────
const PAPER = {
  kind: "markdown",
  editable: true,
  noEdit: "",
  line: null,
  by: "agent",
  bytes: 12,
  lines: 1,
  version: 1,
  crumbs: [{ name: "ws", path: "/ws" }],
};
const frame = (name: string) => ({
  ...PAPER,
  path: "/ws/" + name,
  display: name,
  text: "# " + name + "\n",
  hash: "h-" + name,
  html: '<h1 id="' + name.replace(".", "-") + '">' + name + "</h1><p>the body of " + name + "</p>",
});
const byPath: Record<string, unknown> = {
  "/ws/a.md": frame("a.md"),
  "/ws/b.md": frame("b.md"),
  "/ws": {
    ...PAPER,
    kind: "listing",
    path: "/ws",
    display: "ws",
    entries: [],
    note: "",
    crumbs: [{ name: "ws", path: "/ws" }],
  },
};
/** WHAT THE APP IS SHOWING — the one fact a reload has to come back to. */
let current: unknown = byPath["/ws/a.md"];
const asks: { event: string; path?: string; back?: boolean }[] = [];

const HARNESS =
  `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style></head><body data-panel="open"><iframe id="app" src="/session/w1/app/viewer/?v=panel1"></iframe></body></html>`;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  if (req.method === "POST" && url.pathname.endsWith("__event")) {
    const body = await req.json();
    const data = (body.data ?? {}) as Record<string, unknown>;
    asks.push({ event: String(body.event), path: data.path as string, back: data.back === true });
    if (body.event === "open_path") {
      const target = byPath[String(data.path)];
      if (!target) {
        return json({
          action: "error",
          data: { reason: "no such path in this rig", from: "open_path" },
        });
      }
      current = target;
      return json({ action: "show", data: current });
    }
    if (body.event === "ready" || body.event === "reload" || body.event === "open") {
      return json({ action: "show", data: current });
    }
    return json({ action: "ack", data: {} });
  }
  if (req.method === "GET" && url.pathname === "/panel") {
    return new Response(HARNESS, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
  if (url.pathname === "/theme.css") {
    return new Response(THEME_CSS, { headers: { "content-type": "text/css" } });
  }
  for (const name of ["app.js", "code.js", "codemirror.js", "viewer.css"]) {
    if (url.pathname.endsWith("/" + name)) {
      return new Response(await Deno.readTextFile(VIEWER + name), {
        headers: {
          "content-type": name.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "text/javascript; charset=utf-8",
        },
      });
    }
  }
  if (/\/session\/[^/]+\/app\/[^/]+\/?$/.test(url.pathname)) {
    const html = await Deno.readTextFile(VIEWER + "index.html");
    const headEnd = html.indexOf(">", html.search(/<head\b[^>]*>/i)) + 1;
    return new Response(html.slice(0, headEnd) + appPageSnippet() + html.slice(headEnd), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("no such file in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

// ── the frame's own state, read where the page publishes it ─────────────────────────────────────────
const FRAME = `document.getElementById("app").contentWindow`;
const probe = (): Promise<Record<string, unknown>> =>
  evaluate(
    browser(),
    `(() => {
    const w = ${FRAME};
    const h = w.loomViewer && w.loomViewer.history ? w.loomViewer.history() : null;
    if (!h) return JSON.stringify({ drawn: false });
    const t = w.document.getElementById("title");
    return JSON.stringify({ here: h.here, past: h.past, walkable: h.walkable, named: h.named,
      back: h.backDisabled ? "GREY" : "on", state: h.state, title: t ? t.textContent : null,
      len: w.history.length });
  })()`,
  ).then((s) => JSON.parse(s as string));
/** THE PANEL'S ONE MESSAGE: the app's state moved and the frame re-reads it (the stub answers `current`). */
/** POLL A PREDICATE AGAINST THE PAGE (`cdp.ts` `until` polls an EXPRESSION, and this rig asks its own probe). */
async function waitFor(what: string, ok: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() > deadline) throw new Error("timed out waiting for " + what);
    await new Promise((r) => setTimeout(r, 120));
  }
}
const show = async (path: string): Promise<void> => {
  current = byPath[path];
  await evaluate(
    browser(),
    `(() => { const w = ${FRAME}; w.document.dispatchEvent(new w.CustomEvent("loom/app-changed", { detail: { rev: Math.floor(Math.random() * 1e6) } })); return true; })()`,
  );
  await waitFor("the frame drew " + path, async () => (await probe()).here === path, 15_000);
};
const waitDrawn = async (): Promise<void> => {
  await waitFor("the frame drew something", async () => {
    const p = await probe();
    return p.drawn !== false && p.here !== "";
  }, 20_000);
};

const steps: Record<string, unknown>[] = [];
const claims: { claim: string; ok: boolean; saw: unknown }[] = [];
const check = (claim: string, ok: boolean, saw: unknown) => void claims.push({ claim, ok, saw });

let chrome: Chrome | null = null;

/** THE BROWSER THIS RIG LAUNCHED, or a sentence: `launchChrome` is what makes it, and every use after that point is
 * inside the try that holds it - so the null branch is a fact about the file's shape rather than a case to run. */
function browser(): Chrome {
  if (chrome === null) throw new Error("the rig's browser is not running yet");
  return chrome;
}
try {
  chrome = await launchChrome({ width: 1280, height: 900 });
  await navigate(chrome, origin + "/panel");
  await waitDrawn();
  steps.push({ step: "1 a fresh frame showing a.md", ...(await probe()) });
  check(
    "a landing has nothing behind it, so its Back is grey",
    (await probe()).back === "GREY",
    (await probe()).back,
  );

  await show("/ws/a.md");
  await show("/ws/b.md");
  const moved = await probe();
  steps.push({ step: "2 the app moved to b.md", ...moved });
  check("one move is somewhere to go back to", moved.back === "on", moved);

  // ── THE RELOAD: the same joint entry, the same store, a NEW document ──
  await evaluate(chrome, `(() => { ${FRAME}.location.reload(); return true; })()`);
  await new Promise((r) => setTimeout(r, 500));
  await waitDrawn();
  await show("/ws/b.md");
  const reloaded = await probe();
  steps.push({ step: "3 after a reload of the frame", ...reloaded });
  check(
    "THE WALK SURVIVED THE RELOAD: what was behind is still behind",
    JSON.stringify(reloaded.past) === JSON.stringify(["/ws/a.md"]),
    reloaded.past,
  );
  check("and the row is not grey over it", reloaded.back === "on", reloaded.back);
  check(
    "the entry behind is NAMEABLE, so a press may ask for it",
    Array.isArray(reloaded.named) && (reloaded.named as string[]).includes("/ws/a.md"),
    reloaded.named,
  );
  await Deno.mkdir(EVIDENCE, { recursive: true });
  await screenshot(chrome, EVIDENCE + "after-a-reload.png");

  // ── AND THE BROWSER'S OWN BACK FROM THERE ──
  await evaluate(chrome, `(() => { ${FRAME}.history.back(); return true; })()`);
  await waitFor(
    "the browser's Back moved the view",
    async () => (await probe()).here === "/ws/a.md",
    10_000,
  );
  const walked = await probe();
  steps.push({ step: "4 the browser's Back", ...walked, lastAsk: asks[asks.length - 1] });
  check(
    "the press asked for the view behind",
    asks[asks.length - 1]?.path === "/ws/a.md" && asks[asks.length - 1]?.back === true,
    asks[asks.length - 1],
  );
  check(
    "the entry it walked onto is still named for a.md",
    (walked.state as { loomView?: string } | null)?.loomView === "/ws/a.md",
    walked.state,
  );
  check("and the landing is the end of the walk, as always", walked.back === "GREY", walked.back);

  // ── THE NUMBERS: `history.length` AFTER EVERY WRITE, ON A DOCUMENT STARTED CLEAN (card t20261118) ────
  // Everything above reads the page's MODEL of the walk. These read the BROWSER's own count, which in a
  // subframe is the JOINT session history's length — every entry the panel and the app both made. A frame
  // navigation starts a new document on a new entry with nothing ahead of it, so every delta below is that
  // one write and nothing else (a push made after a Back truncates the forward entries instead of growing
  // the list, which is why a delta measured anywhere else would say nothing at all).
  // **`history.length` IS NOT THE BROWSER'S COUNT IN A SUBFRAME — IT LAGS** (measured here, 2026-11-18):
  // after a `pushState` the page's own `history.length` still read the number from BEFORE it (2 while the
  // joint list was 3), and it only caught up on the next navigation. So the claims below rest on the
  // browser's own number, asked over CDP; the page's read is recorded beside it in `steps` and claimed by
  // nothing. This is also why `walkable` is a page-side count rather than a comparison against it.
  const nav = async (): Promise<{ count: number; index: number; urls: string[] }> => {
    const m = await chrome!.cdp.send("Page.getNavigationHistory");
    // `send` resolves with the whole CDP MESSAGE, result and all.
    const h = (m.result ?? m) as { entries?: { url?: string }[]; currentIndex?: number };
    const es = h.entries ?? [];
    return {
      count: es.length,
      index: h.currentIndex ?? 0,
      urls: es.map((e) => String(e.url ?? "").replace(/^http:\/\/127\.0\.0\.1:\d+/, "")),
    };
  };
  const beforeFrame = await nav();
  await evaluate(
    browser(),
    `(() => { document.getElementById("app").src = "/session/w1/app/viewer/?v=d"; return true; })()`,
  );
  await new Promise((r) => setTimeout(r, 400));
  await waitDrawn();
  const framed = await nav();
  const evicted = await probe();
  steps.push({
    step: "5 a FRAME NAVIGATION: an evicted frame, re-opened",
    ...evicted,
    nav: await nav(),
  });
  check(
    "a FRAME NAVIGATION takes the NEXT joint entry: count 3 -> 3, index 1 -> 2 — the one entry that was ahead of the document (left there by its Back) is discarded, not kept",
    framed.index === beforeFrame.index + 1 && framed.count === beforeFrame.count,
    [beforeFrame, framed],
  );
  check(
    "and the new document stands on a walk of NOTHING over entries that are still there: grey",
    evicted.back === "GREY" && (evicted.past as string[]).length === 0,
    [evicted.back, evicted.past],
  );
  check(
    "the entry it arrived on names the view on it, so its landing REPLACED it",
    (evicted.state as { loomView?: string } | null)?.loomView === "/ws/a.md",
    evicted.state,
  );
  /** Every claim below is a DELTA on the SAME document, with nothing ahead of it. */
  const afterLanding = (await nav()).count;
  check(
    "a LANDING (the app's first frame) adds NO entry: it REPLACES the one the document arrived on",
    afterLanding === framed.count,
    [framed, afterLanding],
  );
  await show("/ws/b.md");
  const afterMove = (await nav()).count;
  check("a MOVE adds exactly ONE entry", afterMove === afterLanding + 1, [afterLanding, afterMove]);
  await show("/ws/b.md");
  const afterSame = (await nav()).count;
  check(
    "the SAME view drawn again adds NONE — a second entry would be one a Back cannot tell apart",
    afterSame === afterMove,
    [afterMove, afterSame],
  );
  await evaluate(chrome, `(() => { ${FRAME}.location.reload(); return true; })()`);
  await new Promise((r) => setTimeout(r, 400));
  await waitDrawn();
  await show("/ws/b.md");
  const afterReload = (await nav()).count;
  const reloadState = (await probe()).state as { loomView?: string } | null;
  check(
    "a RELOAD adds NONE, and the entry it stands on still names the view",
    afterReload === afterSame && reloadState?.loomView === "/ws/b.md",
    [afterSame, afterReload, reloadState],
  );
  await evaluate(chrome, `(() => { ${FRAME}.history.back(); return true; })()`);
  await waitFor("the reloaded walk moved", async () => (await probe()).here === "/ws/a.md", 10_000);
  const afterBack = (await nav()).count;
  check("the browser's BACK adds NONE: a walk is not a write", afterBack === afterReload, [
    afterReload,
    afterBack,
  ]);
} finally {
  const failed = claims.filter((c) => !c.ok);
  await Deno.mkdir(EVIDENCE, { recursive: true });
  await Deno.writeTextFile(
    EVIDENCE + "report.json",
    JSON.stringify({ origin, steps, claims }, null, 1) + "\n",
  );
  for (const c of claims) console.log((c.ok ? "  ok   " : "  RED  ") + c.claim);
  if (failed.length > 0) console.log("WHAT WAS SEEN: " + JSON.stringify(failed.map((f) => f.saw)));
  console.log(JSON.stringify(steps, null, 1));
  if (chrome) await chrome.stop();
  await server.shutdown();
}
judged(claims.length);
Deno.exit(claims.every((c) => c.ok) ? 0 : 1);
