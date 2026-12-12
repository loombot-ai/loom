#!/usr/bin/env -S deno run -A
/**
 * **A FRAME WHOSE APP RESTARTED** — card t20261027-145404-6a9e, half two. Xiaohu: the viewer's app
 * exited, a FRESH instance registered where the old one died, and the panel's frame showed nothing until
 * he refreshed the page by hand.
 *
 * **THE FD4A REJOIN DOES NOT COVER THIS**, and that is the card's whole point. fd4a made `over` per
 * CONNECTION: a page that was told its app had gone looks again when the next announcement lands. Two
 * things about an INSTANCE REPLACEMENT are outside that:
 *
 *   1. THE BYTES DID NOT CHANGE. loombot reaps a registration with its server (`registered.ts`), and the
 *      next instance registers the SAME page files. The panel re-points a frame on a new ETAG
 *      (`client/conversation.js` drawTabs), so equal bytes re-point nothing — by design (the card
 *      t20261025-201529-5968 branch), and a reload is exactly what the card says did NOT happen until
 *      somebody refreshed by hand.
 *   2. THE APP'S NUMBERS RESTART. A new instance counts its `rev` from zero and its `reveal` from zero
 *      (ruling 2: loombot keeps no memory across a restart, and neither does an app). So the page's own
 *      HIGH-WATER MARK — `held`, the rev it has already handled — is a number from a LIFE THAT IS OVER,
 *      and every push of the new life (`rev` 1, 2, ...) compares as "not newer" and is dropped.
 *
 * WHAT THIS RIG DOES: the REAL panel page (`loombot/page_assets.ts` `servedPage`), the REAL viewer page as
 * the app, and a fake app that models a viewer's own bookkeeping — a `show` that registers, moves its rev
 * and pushes, a reaping, and a FRESH INSTANCE that starts again at zero.
 *
 * THE CLAIMS, in the order they are made:
 *   1. the viewer is open in a frame and drawing its listing;
 *   2. show(file) on the FIRST instance draws it — the mechanism works at all;
 *   3. the reaped app takes its frame with it: the panel folds, and no document is left open;
 *   4. a fresh instance registering and showing a file brings the frame back BY ITSELF;
 *   5. and that rejoin costs ONE read;
 *   6. on a NEW document — the pool does not put a dead instance's document back on screen;
 *   7. A RESTART THE PAGE NEVER SAW (its socket was down) leaves the frame drawing the dead instance's
 *      file: the new life counts from zero, so its pushes carry numbers this page has already handled;
 *   8. ONE read when the page is looked at again draws what the new instance shows, with no reload;
 *   9. and that costs exactly one read;
 *  10. on the document that was already open — nothing reloaded the frame by hand;
 *  11. **THE BLANK** (Xiaohu's evidence: "there was NOTHING, not even the navigation bar"): a frame left
 *      holding an ERROR BODY is on screen with no app page in it — no header, no menu, no listener, and
 *      no identity the strip could compare;
 *  12. and it comes back by itself when the app registers: a frame with no app document is RE-POINTED at
 *      the address the strip carries now, which is one re-read and no manual refresh;
 *  13. and the panel was never reloaded to get there.
 *
 * WHAT IT IS FOR, in one sentence: **a frame must never persist on a bad document.** The fix this rig
 * pins is `client/conversation.js`'s: `frameIsHome` asks the document whether it is an app page at all
 * (the page contract sets `window.loomApp` in every page loombot serves), and the two announcements a panel
 * gets — the strip, and a push — re-point a frame that fails that question at `?v=&e=`. It is also why
 * the phone's dead taps were never a WebKit question: a frame sitting on an error body has no live handler
 * of any kind, so nothing a person pressed could work. Measured on Xiaohu's phone: after the frame reloaded
 * cleanly, both symptoms were gone.
 *
 *     deno run -A test/browser-test/viewer_rejoins_after_restart.ts [--evidence <dir>]
 *
 * Exits non-zero if a claim is false. Chrome, like the rest of this directory, so it is NOT `deno test`.
 */
import { evaluate, launchChrome, navigate, screenshot, until } from "./cdp.ts";
import { assetResponse, servedPage } from "../../loombot/page_assets.ts";
import { appPageSnippet } from "../../loombot/routes.ts";
import { THEME_CSS } from "../../shared/theme.ts";

const args = Deno.args;
const evAt = args.indexOf("--evidence");
const EVIDENCE = evAt >= 0 ? args[evAt + 1] : "test/browser-test/evidence-viewer-rejoin";
const VIEWER = new URL("../../loom/library/file-viewer/assets/", import.meta.url).pathname;
const ROOT = "/rig/loom";
await Deno.mkdir(EVIDENCE, { recursive: true });

// ── the frames the app would send (shapes only: the server's own claims are tests/app_viewer_test.ts) ─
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
  noEdit:
    "a folder is not a file — the rows below open, and a file in the folder is the thing to read",
  entries: [
    entry("client", ROOT + "/client", true),
    entry("loombot", ROOT + "/loombot", true),
    entry("CHANGELOG.md", ROOT + "/CHANGELOG.md", false, 8700),
    entry("panel.js", ROOT + "/panel.js", false, 41000),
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
/** A SECOND FILE, so "the new instance shows something else" is visible on screen rather than inferred. */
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
  line: null,
  by: "agent",
  crumbs: [{ name: "loom", path: ROOT }],
};
/** THE FILE A PATH NAMES, in the shapes above: this rig's whole app, in one function. */
const frameFor = (path: string) =>
  path === ROOT ? listing : path.endsWith("panel.js") ? codeFrame : fileFrame;

// ── the app's own bookkeeping, the way viewer_mcp.ts keeps it ────────────────────────────────────────
/**
 * ONE INSTANCE OF THE APP. A life has its own `rev` (bumped by every change, pushed to the panel), its
 * own `reveal` count (a `show` asks to be put in front of the person) and its own `current` — and a
 * RESTART IS A NEW ONE OF THESE, from zero, because nothing about an app survives its server.
 */
// THE FIRST LIFE IS ALREADY SHOWING A FOLDER: `show(folder)` is what a person's session looks like by
// the time a frame exists at all (that read is what drew the listing), and a fresh instance has NOTHING.
const app = { life: 1, alive: true, rev: 1, reveal: 1, current: listing as unknown };
/** WHILE THIS IS SET the app answers NOTHING — 502 to its page and to its events: a phone that woke up
 *  with a frame to re-fetch and a machine that was not there at that instant. */
let flaky = false;
/** Every POST the app's page made, with the life it was made in: the rig's X-ray for "one re-read". */
const asks: { life: number; event: string; path?: string }[] = [];
const sessionSockets = new Set<WebSocket>();
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
/** THE SAME BYTES IN EVERY LIFE: the etag is a hash of the page files, so equal bytes give equal tags. */
const ETAG = '"aaaa0001"';
const apps = () =>
  app.alive
    ? [{
      name: "viewer",
      title: "viewer",
      player: true,
      viewers: 0,
      version: app.life,
      etag: ETAG,
      reveal: app.reveal,
    }]
    : [];
const tell = (frame: unknown) => {
  for (const s of sessionSockets) {
    if (s.readyState === WebSocket.OPEN) s.send(JSON.stringify(frame));
  }
};
/** THE STRIP CHANGED (a registration, a reaping): the panel re-reads `/apps` whole. */
const strip = () => tell({ event: "apps" });
/** A CHANGE IN THE APP'S STATE: one word, the parts it moved and the app's own revision. */
function moved(parts: string[]): void {
  app.rev++;
  tell({ event: "app", app: "viewer", parts, rev: app.rev });
}
/** A REGISTRATION — the only place `reveal` moves, exactly as `viewer_mcp.ts` `register` does it. */
function register(reveal: boolean): void {
  if (reveal) app.reveal++;
  strip();
}
/** WHAT `show({path})` DOES, in the order the real app does it: register with reveal, move, push. */
function show(path: string): void {
  app.current = frameFor(path);
  register(true);
  moved(["shown", "file", "listing", "cursor"]);
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const url = new URL(req.url);
  const path = url.pathname;
  // ── the rig's own controls, so one process is the app and the driver at once ──────────────────────
  if (req.method === "POST" && path === "/rig/show") {
    show(url.searchParams.get("path") || ROOT);
    return json(200, { rev: app.rev });
  }
  if (req.method === "POST" && path === "/rig/die") {
    // THE REAP: loombot holds an app's name exactly as long as its server, so the registration goes with it
    // (`registered.ts` `serverGone`, and the reap loop in `routes.ts`). The pages' asks answer 404.
    app.alive = false;
    app.current = null;
    strip();
    return json(200, {});
  }
  if (req.method === "POST" && path === "/rig/restart") {
    // A FRESH INSTANCE: a new life, and everything it counts starts again at zero.
    app.life++;
    app.alive = true;
    app.rev = 0;
    app.reveal = 0;
    app.current = null;
    register(false); // boot: a registration that asks for nothing, so nothing is revealed by it
    return json(200, { life: app.life });
  }
  if (req.method === "POST" && path === "/rig/fast-restart") {
    // **THE RESTART THE PAGE NEVER SAW** (client/conversation.js says it in as many words: "a restart faster
    // than either, which never shows the app gone"). A phone that slept, a socket that was re-dialling: the
    // app leaves the strip and comes back between two redraws, so no strip ever shows it absent — and the
    // frame keeps the DEAD instance's document, its etag, and the page keeps a rev from a life that is over.
    app.life++;
    app.rev = 0;
    app.reveal = 0;
    app.current = null;
    app.alive = true;
    return json(200, { life: app.life });
  }
  if (req.method === "POST" && path === "/rig/flaky") {
    flaky = true;
    return json(200, {});
  }
  if (req.method === "POST" && path === "/rig/heal") {
    flaky = false;
    return json(200, {});
  }
  if (path === "/rig/state") {
    return json(200, { life: app.life, alive: app.alive, rev: app.rev, reveal: app.reveal, asks });
  }
  // ── the panel's own page ──────────────────────────────────────────────────────────────────────────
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
  // ── the app itself ────────────────────────────────────────────────────────────────────────────────
  if (path.startsWith("/session/demo/app/viewer")) {
    // THE APP CANNOT ANSWER: an error body AT THE APP'S OWN ADDRESS, which is what a frame pointed at it
    // gets. It has no page, no header, no menu and no listener — and no comparable identity to the strip.
    if (flaky) {
      return new Response("the rig is standing in for a machine that is not answering", {
        status: 502,
      });
    }
    // A REAPED APP ANSWERS 404 AT ITS OWN ADDRESS — the body loombot sends is the text "no such app", and
    // it arrives IN the frame that was pointed at the app. That document is what has no chrome at all.
    if (!app.alive) return new Response("no such app", { status: 404 });
    if (req.method === "POST" && path.endsWith("__event")) {
      // A REAPED APP ANSWERS 404 "no such app" — the one fact a page has to go on, and terminal.
      const body = JSON.parse(await req.text()) as { event?: string; data?: { path?: string } };
      const event = String(body.event ?? "");
      asks.push({ life: app.life, event, path: body.data && body.data.path });
      if (event === "open_path") {
        show(body.data && body.data.path ? body.data.path : ROOT);
        return json(200, { action: "show", data: app.current, rev: app.rev });
      }
      if (event === "ready" || event === "reload") {
        // A FRESH INSTANCE WITH NOTHING ON SHOW SAYS SO: this is the answer the card's blank frame came
        // from, and it is the app behaving correctly — the question is what the PAGE does with it.
        return json(200, {
          action: "show",
          data: app.current ?? { kind: "empty" },
          rev: app.rev,
        });
      }
      return json(200, { action: "ack", data: {}, rev: app.rev });
    }
    const rest = path.slice("/session/demo/app/viewer".length).replace(/^\/+/, "");
    if (rest === "" || rest === "index.html") {
      const html = await Deno.readTextFile(VIEWER + "index.html");
      // A STAMP PER DOCUMENT, baked in: "a new document drew this" is readable from the frame itself.
      const stamp = '<script>window.__stamp = "doc-' + Date.now().toString(36) + "-" +
        Math.random().toString(36).slice(2, 6) + '";<\/script>';
      const spliced = html.replace(/<head\b[^>]*>/i, (m) => m + appPageSnippet() + stamp);
      return new Response(spliced, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    for (const name of ["app.js", "code.js", "codemirror.js"]) {
      if (rest === name) {
        return new Response(await Deno.readTextFile(VIEWER + name), {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }
    }
  }
  return new Response("no such route in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const control = (what: string) =>
  fetch(origin + "/rig/" + what, { method: "POST" }).then((r) => r.json());

const chrome = await launchChrome({ width: 900, height: 700 });
type C = typeof chrome;
let failure = "";
try {
  /** WHAT THE FRAME IS SHOWING — read from the panel, the way a person's eyes would read it. */
  const screen = (c: C) =>
    evaluate<{
      pool: string[];
      on: string | null;
      shown: string | null;
      drawn: { title: string; status: string; rows: number; view: string; painted: boolean } | null;
      stamp: string | null;
    }>(
      c,
      `(() => {
      const els = Array.from(document.querySelectorAll("#appframes > iframe"));
      const f = els[0] || null;
      let drawn = null;
      if (f) {
        try {
          const d = f.contentDocument;
          if (d) {
            const t = d.getElementById("title");
            drawn = {
              title: t ? t.textContent : "",
              status: (d.getElementById("status") || {}).textContent || "",
              rows: d.querySelectorAll("#list li.row").length,
              view: (d.getElementById("view") || {}).textContent || "",
              painted: !!(d.getElementById("view") && d.getElementById("view").innerHTML.length > 0) ||
                d.querySelectorAll("#list li.row").length > 0,
            };
          }
        } catch (e) { drawn = null; }
      }
      return {
        pool: els.map((f) => f.getAttribute("data-app") || "?"),
        on: document.body.dataset.app || null,
        shown: f ? f.getAttribute("src") : null,
        drawn,
        stamp: f && f.contentWindow ? (f.contentWindow.__stamp || null) : null,
      };
    })()`,
    );

  // A STAMP PER DOCUMENT: the app's page is served with one baked in, so "a new document" is readable.
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.querySelectorAll("#tabs a").length > 0`, { timeoutMs: 8000 });
  await evaluate(
    chrome,
    `(() => {
    window.__stamps = [];
    const row = Array.from(document.querySelectorAll("#tabs a")).find((a) =>
      (a.getAttribute("href") || "").indexOf("viewer") >= 0);
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    return true;
  })()`,
  );
  await until(
    chrome,
    `(() => {
    const f = document.querySelector("#appframes > iframe");
    try { return !!(f && f.contentDocument && f.contentDocument.querySelectorAll("#list li.row").length > 0); }
    catch (e) { return false; }
  })()`,
    { timeoutMs: 10000 },
  );

  // ── 1. THE APP IS OPEN AND DRAWING ────────────────────────────────────────────────────────────────
  const s1 = await screen(chrome);
  check("1. the viewer is open in a frame and drawing its listing", {
    pool: s1.pool,
    on: s1.on,
    rows: s1.drawn && s1.drawn.rows,
  }, { pool: ["viewer"], on: "on", rows: 4 });

  // ── 2. A SHOW WHILE THE FIRST INSTANCE IS ALIVE DRAWS THE FILE ────────────────────────────────────
  await control("show?path=" + encodeURIComponent("/CHANGELOG.md"));
  await until(
    chrome,
    `(() => {
    const f = document.querySelector("#appframes > iframe");
    try { return !!(f && f.contentDocument && f.contentDocument.getElementById("title").textContent === "CHANGELOG.md"); }
    catch (e) { return false; }
  })()`,
    { timeoutMs: 8000 },
  );
  const s2 = await screen(chrome);
  check("2. show(file) on the FIRST instance draws it (the mechanism works at all)", {
    title: s2.drawn && s2.drawn.title,
  }, { title: "CHANGELOG.md" });
  const firstStamp = s2.stamp;

  // ── 3. THE APP IS REAPED ─────────────────────────────────────────────────────────────────────────
  await control("die");
  await sleep(1500);
  const s3 = await screen(chrome);
  check("3. the reaped app takes its frame with it: the panel folds and no document is left open", {
    pool: s3.pool,
    on: s3.on,
  }, { pool: [], on: "off" });

  // ── 4. A FRESH INSTANCE REGISTERS, AND SHOWS THE SAME FILE ───────────────────────────────────────
  // SAME BYTES (the same etag), `version` from 1 again, `reveal` from 0: exactly what a new instance of
  // the same app looks like on the strip.
  const beforeAsks =
    (await (await fetch(origin + "/rig/state")).json() as { asks: unknown[] }).asks.length;
  await control("restart");
  await sleep(1200); // the strip, and whatever the panel decides to do with it
  const s4a = await screen(chrome);
  // AND THE AGENT SHOWS THE FILE INTO THE NEW INSTANCE — the thing a person is waiting for.
  await control("show?path=" + encodeURIComponent("/CHANGELOG.md"));
  let rejoined = false;
  for (let i = 0; i < 24 && !rejoined; i++) {
    await sleep(250);
    const s = await screen(chrome);
    rejoined = !!(s.on === "on" && s.drawn && s.drawn.title === "CHANGELOG.md" && s.drawn.painted);
  }
  const s4 = await screen(chrome);
  check(
    "4. the frame rejoins BY ITSELF after the restart, drawing the file the new instance shows",
    {
      on: s4.on,
      title: s4.drawn && s4.drawn.title,
      rows: s4.drawn && s4.drawn.rows,
      afterRestartBeforeShow: { on: s4a.on, pool: s4a.pool, title: s4a.drawn && s4a.drawn.title },
    },
    {
      on: "on",
      title: "CHANGELOG.md",
      rows: 0,
      afterRestartBeforeShow: { on: s4a.on, pool: s4a.pool, title: s4a.drawn && s4a.drawn.title },
    },
  );

  // ── 5. AND IT COST ONE RE-READ ───────────────────────────────────────────────────────────────────
  const afterState = await (await fetch(origin + "/rig/state")).json() as {
    asks: { life: number; event: string }[];
  };
  const newLife = afterState.asks.slice(beforeAsks).filter((a) =>
    a.event === "ready" || a.event === "reload"
  );
  check("5. the rejoin reads ONCE — a re-read per announcement would be a request per push", {
    reads: newLife.length,
  }, { reads: 1 });

  // ── 6. AND IT IS A NEW DOCUMENT THAT DRAWS IT ───────────────────────────────────────────────────
  check("6. the document on screen after the restart is not the dead instance's", {
    newDocument: s4.stamp !== null && s4.stamp !== firstStamp,
  }, { newDocument: true });

  // ── 7-10. THE RESTART NOBODY SAW: a phone that slept, whose page came back ─────────────────────────
  // THE CARD'S OWN CASE, and the one fd4a cannot reach. While the page was away its app was reaped and a
  // fresh instance registered: the strip is not this document's, the bytes are the same so the panel
  // re-points nothing, and the new life counts from zero — so its first push carries a number this page
  // has ALREADY handled and is dismissed as the echo of its own save. Nothing arrives, and the frame
  // keeps drawing the dead instance's file until somebody reloads.
  const beforeFast =
    (await (await fetch(origin + "/rig/state")).json() as { asks: unknown[] }).asks.length;
  await evaluate<{ frame: string | null; hidden: boolean }>(
    chrome,
    `(() => {
    // THE PHONE GOES IN A POCKET. The APP's document is the one whose gate reads the state — a frame in a
    // hidden page is hidden too — so it is set and raised INSIDE the frame, not on the panel around it.
    const f = document.querySelector("#appframes > iframe");
    const d = f.contentDocument;
    Object.defineProperty(d, "hidden", { configurable: true, get: () => true });
    Object.defineProperty(d, "visibilityState", { configurable: true, get: () => "hidden" });
    d.dispatchEvent(new Event("visibilitychange"));
    return { frame: f.getAttribute("src"), hidden: d.hidden };
  })()`,
  );
  await control("fast-restart");
  await sleep(400);
  await control("show?path=" + encodeURIComponent("/panel.js"));
  await sleep(1200);
  const whileAway = await screen(chrome);
  check(
    "7. with the page away, the new instance's push reaches nothing: the frame still draws the dead one's file",
    {
      title: whileAway.drawn && whileAway.drawn.title,
    },
    { title: "CHANGELOG.md" },
  );

  // AND THE PERSON PICKS THE PHONE UP — the page is looked at again, which is the ONE event it has.
  await evaluate(
    chrome,
    `(() => {
    const d = document.querySelector("#appframes > iframe").contentDocument;
    Object.defineProperty(d, "hidden", { configurable: true, get: () => false });
    Object.defineProperty(d, "visibilityState", { configurable: true, get: () => "visible" });
    d.dispatchEvent(new Event("visibilitychange"));
    return true;
  })()`,
  );
  let drew = false;
  for (let i = 0; i < 24 && !drew; i++) {
    await sleep(250);
    const s = await screen(chrome);
    drew = !!(s.on === "on" && s.drawn && s.drawn.title === "panel.js");
  }
  const s7 = await screen(chrome);
  check(
    "8. and ONE re-read on the way back draws what the new instance shows — no reload by hand",
    {
      title: s7.drawn && s7.drawn.title,
    },
    { title: "panel.js" },
  );
  const fastAsks = (await (await fetch(origin + "/rig/state")).json() as {
    asks: { life: number; event: string }[];
  }).asks.slice(beforeFast).filter((a) => a.event === "ready" || a.event === "reload");
  check("9. that rejoin cost exactly ONE read, not one per announcement", {
    reads: fastAsks.length,
  }, { reads: 1 });
  check(
    "10. the document that draws it is the one that was already open — nothing reloaded the frame",
    {
      sameDocument: s7.stamp !== null && s7.stamp === s4.stamp,
    },
    { sameDocument: true },
  );

  /** THE FRAME'S OWN STATE, and whether the panel is showing a frame with no app page in it. */
  const probe = () =>
    evaluate<{
      on: string | null;
      frames: {
        app: string | null;
        src: string;
        hidden: boolean;
        doc: string;
        body: boolean;
        appPage: boolean;
      }[];
      blankOnScreen: boolean;
    }>(
      chrome,
      `(() => {
      const els = Array.from(document.querySelectorAll("#appframes > iframe"));
      const frames = els.map((f) => {
        let doc = "null", body = false, appPage = false;
        try {
          const d = f.contentDocument;
          doc = d ? d.URL : "null";
          body = !!(d && d.body && d.body.childElementCount > 0);
          appPage = !!(d && d.defaultView && d.defaultView.loomApp);
        } catch (e) { doc = "unreadable"; }
        return {
          app: f.getAttribute("data-app"),
          src: f.getAttribute("src"),
          hidden: f.hidden,
          doc: doc,
          body: body,
          appPage: appPage,
        };
      });
      const on = document.body.dataset.app || null;
      const shown = frames.filter((f) => !f.hidden);
      return {
        on: on,
        frames: frames,
        blankOnScreen: on === "on" && (shown.length === 0 || !shown[0].appPage),
      };
    })()`,
    );

  // ── 11-13. THE BLANK: A FRAME POINTED AT AN APP THAT IS GONE (Xiaohu's window, exactly) ──────────────
  // "When the page was blank there was NOTHING, not even the navigation bar." The viewer's header and menu
  // are markup INSIDE its document, so a panel with no chrome is not an empty VIEW — it is a frame whose
  // document never arrived. Here is the sequence that makes one, and it is three presses:
  //
  //   1. the app EXITS (his Close). Its tab stays — the strip is loombot's, and a click is what re-opens it.
  //   2. THE TAB IS PRESSED WHILE loombot HAS NO SUCH APP: the panel builds a frame and points it at the
  //      app's address, and what comes back is `404 no such app` — a text body AT THAT ADDRESS, so nothing
  //      about the frame looks wrong from out here. NO HEADER, NO MENU, NOTHING. This is the blank.
  //   3. A FRESH INSTANCE REGISTERS AND SHOWS A FILE. The strip compares VERSION and ETAG, and the app's
  //      bytes did not change, so nothing re-points the frame; the announcement meant for the frame is a
  //      postMessage into an error body that has no listener. Blank, until somebody refreshed by hand.
  // THE FRAME'S DOCUMENT GOES BAD WITHOUT ANYBODY TOUCHING THE PANEL: the browser re-fetches the frame's
  // address (a phone that woke up and reloaded what iOS discarded) while the machine cannot answer, and
  // what lands IN the frame is an error body — no page, no header, no menu, no listener, and no identity
  // the strip could compare.
  await control("flaky");
  const reloaded = await evaluate<boolean>(
    chrome,
    `(() => {
    const f = document.querySelector("#appframes > iframe");
    if (!f) return false;
    f.src = f.src; // the browser's own reload of the frame, at its own address
    return true;
  })()`,
  );
  await sleep(1500);
  const blank = await probe();
  const s11 = await screen(chrome);
  check(
    "11. a frame left holding an error body is the blank a person sees: on screen, no app page in it",
    {
      reloaded,
      on: blank.on,
      frames: blank.frames.length,
      appPage: blank.frames[0] ? blank.frames[0].appPage : null,
      drawn: s11.drawn !== null && s11.drawn.painted,
      blank: blank.blankOnScreen,
    },
    { reloaded: true, on: "on", frames: 1, appPage: false, drawn: false, blank: true },
  );
  const blankSrc = blank.frames[0] ? blank.frames[0].src : null;

  // AND THE MACHINE COMES BACK, AND THE APP SHOWS A FILE.
  await control("heal");
  // THE FRESH INSTANCE, AND A FILE ON IT.
  await control("show?path=" + encodeURIComponent("/CHANGELOG.md"));
  let back = false;
  for (let i = 0; i < 24 && !back; i++) {
    await sleep(250);
    const p2 = await probe();
    back = !!(p2.frames[0] && p2.frames[0].appPage && p2.on === "on");
  }
  await sleep(800);
  const after = await probe();
  const s12 = await screen(chrome);
  check(
    "12. and it comes BACK by itself when the app registers — a frame with no document is re-pointed",
    {
      on: after.on,
      appPage: after.frames[0] ? after.frames[0].appPage : null,
      title: s12.drawn && s12.drawn.title,
      blank: after.blankOnScreen,
    },
    { on: "on", appPage: true, title: "CHANGELOG.md", blank: false },
  );
  check(
    "13. no manual refresh anywhere: the panel was never reloaded, and the frame was re-pointed once",
    {
      samePage: after.frames[0] ? after.frames[0].src !== blankSrc : false,
      appPage: after.frames[0] ? after.frames[0].appPage : null,
    },
    { samePage: true, appPage: true },
  );

  await screenshot(chrome, EVIDENCE + "/rejoin.png");
} catch (e) {
  failure = e instanceof Error ? e.message : String(e);
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}

const report = { claims, failure };
await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(report, null, 2) + "\n");
for (const c of claims) {
  console.log((c.ok ? "PASS " : "FAIL ") + c.claim);
  if (!c.ok) {
    console.log("     saw  " + JSON.stringify(c.saw) + "\n     want " + JSON.stringify(c.want));
  }
}
if (failure) console.log("ERROR " + failure);
const bad = claims.filter((c) => !c.ok).length;
console.log(
  "==" + (bad === 0 && !failure ? " GREEN " : " RED ") + claims.length + " claims, " + bad +
    " false ==",
);
if (bad > 0 || failure) Deno.exit(1);
