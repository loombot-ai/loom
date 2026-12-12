#!/usr/bin/env -S deno run -A
/**
 * **ONE FRAME PER OPEN APP, AND A SWITCH THAT IS NEITHER A RELOAD NOR A REFETCH** — card
 * t20261025-165029-f0bb.
 *
 * The report: hide and re-open a panel no longer flashes (that was card t20261025-051703-9964), but
 * SWITCHING between open apps still does, because the panel had ONE iframe and a switch REPOINTED it —
 * destroying the previous app's document and loading the target from scratch. So a switch was a reload
 * AND a refetch. The fix keeps one iframe per open app and swaps which one is displayed.
 *
 * WHAT IS REAL HERE: Chrome, the page loombot actually serves (`servedPage` over the committed artifact,
 * its own `assetResponse` for the bytes), the real task-board page and its app.js out of the repo as two
 * of the apps, and a real origin. WHAT IS FAKE: the app server — the same shape of fake
 * `board_keeps_its_read.ts` uses — and the session socket, which is one WebSocket the rig holds so it can
 * push `{event:"app"}` the way loombot does. No loombot is started; the panel's own page script is what is
 * under test, driven through its own tab handler.
 *
 * THE EIGHT CLAIMS, in the order the script makes them:
 *
 *   1. opening an app builds ONE frame, named for the display it is, and shows it;
 *   2. a card opened in that app is that DOCUMENT's own state (the address carries it);
 *   3. SWITCHING TO ANOTHER APP REPOINTS NOTHING: the first app's stamp, its fetch count and its src are
 *      exactly as they were — the second app is a second frame, not a repointed one;
 *   4. SWITCHING BACK (A-B-A) is not a reload and not a refetch, and the card A had open is STILL open —
 *      the board's `showing` restore, which `board_keeps_its_read.ts` measured as a fold and a re-open,
 *      now measured as a switch, where it costs nothing at all;
 *   5. A HIDDEN FRAME IS STILL TOLD: an `{event:"app"}` push reaches it while it is off screen, it
 *      re-reads, and what it brings back is ON SCREEN the moment it is shown — a switch never has to
 *      refresh anything;
 *   6. THE VISIBILITY FACT, MEASURED, NOT ASSUMED: headless Chrome reports a display:none frame's
 *      document VISIBLE and fires no visibilitychange on the swap (probed before this rig was written) —
 *      so the freshness of a hidden frame rests on the fan-out claim 5 proves, not on visibility events.
 *      This claim pins that reality so nobody builds on the other one;
 *   7. THE CAP IS SIX, and the victim is the LEAST-RECENTLY-SHOWN app: eviction is a real unload (the
 *      frame is gone from the pool, every other stamp is unchanged), and the evicted app comes back as a
 *      NEW document that fetches again;
 *   8. A GENUINE RE-REGISTRATION -- count, bytes and tag moving together -- reloads ONE frame, marked by
 *      the tag it moved to, and every other frame keeps the document it was reading;
 *   9. THE FAST RESTART (card t20261025-201529-5968): loombot back with the count reset BELOW the frame
 *      and the bytes changed -- the frame still re-points, which the old upward-only check could not do;
 *   10. THE RESTART THAT TOUCHED NOTHING: the count falls, the tag does not, and no frame reloads;
 *   11. A VERSION MOVE WITHOUT A TAG CHANGE (a rename's shape) reloads nothing: the bytes decide.
 *
 * THE BILL, for the record: memory — six documents at most. No sockets anywhere: an app page is
 * fetch-first, the parent holds the one socket and fans out, and a hidden frame's updates arrive as one
 * postMessage.
 *
 *     deno run -A test/browser-test/app_frames_keep_their_docs.ts [--evidence <dir>]
 *
 * Exits non-zero if any claim is false. It is NOT part of `deno test`: it needs Chrome, like the rest of
 * this directory.
 */
import { evaluate, launchChrome, navigate, screenshot, until } from "./cdp.ts";
import { assetResponse, servedPage } from "../../loombot/page_assets.ts";
// THE LINE LOOMBOT SPLICES into every app page it serves — the page's whole half of the app contract
// (pointerdown -> panel-dismiss, and the panel's postMessage turned into a loom/app-changed DOCUMENT
// event). The rig serves the real one, so the page under test is under the real contract.
import { appPageSnippet } from "../../loombot/routes.ts";

const args = Deno.args;
const evidenceAt = args.indexOf("--evidence");
const evidence = evidenceAt >= 0 ? args[evidenceAt + 1] : "test/browser-test/evidence-app-frames";
const BOARD_PAGE = new URL("../../loom/library/task-board/assets/", import.meta.url).pathname;

/** The rows `rules.ts` `rowOf` sends — the same six `board_keeps_its_read.ts` stands the board up with. */
const ROWS = [
  ["aaaa", "The claim test fails one run in eight", "open"],
  ["bbbb", "Second", "open"],
  ["cccc", "Taken", "claimed"],
  ["dddd", "Finished", "done"],
  ["eeee", "Set down", "deferred"],
  ["ffff", "Dropped", "dropped"],
].map(([suffix, title, state]) => ({
  id: "t20261005-0100" + "00-" + suffix,
  title,
  state,
  owner: "",
  worktree: "",
  created: "2026-10-05T01:00:00.000Z",
  updated: "2026-10-05T02:00:00.000Z",
  tags: [],
  source: { who: "the person who asked", words: "put it on the board" },
  path: "/w/board/" + state + "/t20261005-010000-" + suffix + ".md",
}));
const AT = "2026-10-25T16:50:29.000Z";

/**
 * THE APPS THE STRIP CARRIES. Two are the REAL board page under two names (two documents, two storage
 * keys — the page keys its read on its own address); the rest are tiny pages that exist to be opened,
 * counted and evicted. Every page this server hands out carries a STAMP baked in per REQUEST — a new
 * document has a new stamp, which is the only honest way to read "a reload".
 */
const APP_NAMES = ["board-a", "board-b", "app-c", "app-d", "app-e", "app-f", "app-g"];
const versions: Record<string, number> = {};
/** WHAT THE RIG SERVES AS "THE APP'S BYTES": a generation per app. A re-registration that changed the
 * bytes bumps it, and the page the rig serves is baked at that generation, so "which bytes is this frame
 * on" is readable from the frame itself. The strip's etag is the generation's quoted hex, standing in for
 * the SHA-256 loombot computes over a manifest (loombot/registered.ts `appEtagOf`): changed bytes, changed
 * tag; unchanged bytes, unchanged tag. */
const gens: Record<string, number> = {};
const etagOf = (name: string) => '"' + (gens[name] ?? 0).toString(16).padStart(8, "0") + '"';
const apps = () =>
  APP_NAMES.map((name) => ({
    name,
    title: name,
    player: true,
    viewers: 0,
    version: versions[name] ?? 1,
    etag: etagOf(name),
    reveal: 0,
  }));

/** Every `__event` POST, counted per app: "no new fetch" is a DELTA OF ZERO against this, page-side. */
const fetches: Record<string, number> = {};
/** The page's READS (`ready` is the board's read event; `card` is the open card's body) and card asks. */
const reads: Record<string, number> = {};
const cards: Record<string, number> = {};
/** What each of those POSTs WAS, newest last — the rig's own X-ray when a count refuses to add up. */
const eventLog: string[] = [];
const t0 = Date.now();
/** Which card each board app remembers, as `rules.ts`'s state does. */
const showing: Record<string, string | null> = {};
/** The first row's title, MUTATED under the hidden-frame claim so the re-read has something new to draw. */
let firstRowTitle = "The claim test fails one run in eight";
/** The session socket, held so the rig can push `{event:"app"}` the way loombot does. */
let sessionSocket: WebSocket | null = null;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
const stampLine = (name: string, gen: number) =>
  "<script>window.__stamp = " +
  JSON.stringify(name + "@" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)) +
  ";window.__gen = " + gen + ";</script>";

/** The tiny app: a stamp, a read on open, a re-read on loom/app-changed, and what it thinks it is. */
function tinyPage(stamp: string, gen: number): string {
  return `<!doctype html><meta charset="utf-8"><head>` + stampLine(stamp, gen) + `</head><body>
<p id="at"></p><p id="reads">0</p><p id="vis"></p>
<script>
document.getElementById('at').textContent = window.__stamp;
var READS = 0;
function read() {
  fetch(location.pathname.replace(/\\/+$/, '') + '/__event', { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'read', data: {} }) }).then(function () {
    READS++; document.getElementById('reads').textContent = String(READS);
  });
}
document.addEventListener('loom/app-changed', read);
read();
document.getElementById('vis').textContent = document.visibilityState;
<\/script></body>`;
}

const server = Deno.serve({ port: 0, hostname: "127.0.0.1" }, async (req) => {
  const path = new URL(req.url).pathname;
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
  if (path === "/session/demo/ws" && req.headers.get("upgrade") === "websocket") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    socket.onopen = () => {
      sessionSocket = socket;
    };
    socket.onclose = () => {
      if (sessionSocket === socket) sessionSocket = null;
    };
    socket.onmessage = () => {}; // the page's sends are not this rig's business
    return response;
  }
  const appMatch = /^\/session\/demo\/app\/([^/]+)(?:\/(.*))?$/.exec(path);
  if (appMatch) {
    const name = decodeURIComponent(appMatch[1]);
    const rest = appMatch[2] ?? "";
    if (req.method === "POST" && rest === "__event") {
      fetches[name] = (fetches[name] ?? 0) + 1;
      let sent: { event?: string; data?: { id?: unknown } } = {};
      try {
        sent = JSON.parse(await req.text());
      } catch { /* the page builds the body; a broken one answers like a broken one */ }
      const event = String(sent.event ?? "");
      eventLog.push(name + ":" + event + " @" + (Date.now() - t0));
      if (event === "ready" || event === "board") reads[name] = (reads[name] ?? 0) + 1;
      if (event === "card") cards[name] = (cards[name] ?? 0) + 1;
      if (event === "showing") {
        showing[name] = typeof (sent.data ?? {}).id === "string"
          ? (sent.data as { id: string }).id
          : null;
        return json(200, { action: "ack", data: {} });
      }
      if (event === "card") {
        const id = typeof (sent.data ?? {}).id === "string" ? (sent.data as { id: string }).id : "";
        return json(200, {
          action: "card",
          data: { board: "board", at: AT, id, record: ROWS.find((r) => r.id === id) ?? null },
        });
      }
      if (event === "search") {
        return json(200, { action: "search", data: { board: "board", at: AT, q: "", ids: [] } });
      }
      if (event === "close") {
        return json(200, { action: "player_left", data: { reason: "the Close button" } });
      }
      return json(200, {
        action: "board",
        data: {
          board: "board",
          at: AT,
          records: ROWS.map((r) => (r.id === ROWS[0].id ? { ...r, title: firstRowTitle } : r)),
          showing: showing[name] ?? null,
        },
      });
    }
    if (req.method === "POST") return new Response("no such file in this rig", { status: 404 });
    if (rest === "app.js" && name.startsWith("board-")) {
      return new Response(await Deno.readTextFile(BOARD_PAGE + "app.js"), {
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    }
    if (rest === "" || rest === "index.html") {
      const stamp = name + "@" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      const gen = gens[name] ?? 0;
      const served = appPageSnippet() + stampLine(stamp, gen);
      if (name.startsWith("board-")) {
        const html = await Deno.readTextFile(BOARD_PAGE + "index.html");
        return new Response(html.replace(/<head\b[^>]*>/i, (m) => m + served), {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response(tinyPage(stamp, gen).replace(/<head[^>]*>/, (m) => m + served), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("no such file in this rig", { status: 404 });
  }
  return new Response("no such route in this rig", { status: 404 });
});
const origin = "http://127.0.0.1:" + (server.addr as Deno.NetAddr).port;

const claims: { claim: string; ok: boolean; saw: unknown; want: unknown }[] = [];
function check(claim: string, saw: unknown, want: unknown): void {
  claims.push({ claim, ok: JSON.stringify(saw) === JSON.stringify(want), saw, want });
}

const chrome = await launchChrome({ width: 700, height: 480 });
try {
  /** THE STRIP, asked of the page: one row per frame the pool keeps, its app, its visibility, its src. */
  const state = () =>
    evaluate<{
      frames: { app: string; hidden: boolean; src: string }[];
      on: string | null;
      stamps: Record<string, string | null>;
    }>(
      chrome,
      `(() => {
      const els = Array.from(document.querySelectorAll("#appframes > iframe"));
      const frames = els.map((f) => ({
        app: f.getAttribute("data-app"),
        hidden: f.hidden,
        src: f.getAttribute("src") || "",
      }));
      const stamps = {};
      for (const f of els) {
        try {
          const d = f.contentDocument;
          stamps[f.getAttribute("data-app")] = d && d.defaultView
            ? (d.defaultView.__stamp || null)
            : null;
        } catch (e) {
          stamps[f.getAttribute("data-app")] = "ERR";
        }
      }
      return { frames, on: document.body.dataset.app || null, stamps };
    })()`,
    );

  /** THE APP'S OWN DOCUMENT, read from the parent: the view it is showing, and what it thinks it is. */
  const view = (name: string) =>
    evaluate<
      {
        rows: number;
        detailHidden: boolean | null;
        address: string;
        text: string;
        vis: string | null;
      } | null
    >(
      chrome,
      `(() => {
      try {
        const f = document.querySelector('#appframes > iframe[data-app="${name}"]');
        if (!f) return null;
        const d = f.contentDocument;
        if (!d || !d.body) return null;
        return {
          rows: d.querySelectorAll("#list .row").length,
          detailHidden: d.getElementById("detail") ? d.getElementById("detail").hidden : null,
          address: d.location.pathname + d.location.search,
          text: (d.body.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 120),
          vis: d.visibilityState || null,
        };
      } catch (e) {
        return null;
      }
    })()`,
    );

  /** THE PAGE'S OWN TAB HANDLER, driven the way the fixture tests drive it: the row's click. */
  const openApp = (name: string) =>
    evaluate<boolean>(
      chrome,
      `(() => {
      const row = Array.from(document.querySelectorAll("#tabs a")).find((a) =>
        (a.getAttribute("href") || "").indexOf(${JSON.stringify(name)}) >= 0);
      if (!row) return false;
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      return true;
    })()`,
    );

  const waitPainted = (name: string) =>
    until(
      chrome,
      `(() => {
      const f = document.querySelector('#appframes > iframe[data-app="${name}"]');
      try {
        const d = f && f.contentDocument;
        return !!(d && d.readyState === "complete" && d.body && d.defaultView && d.defaultView.__stamp);
      } catch (e) {
        return false;
      }
    })()`,
      { what: name + "'s own document painted", timeoutMs: 45_000 },
    );

  /** A redraw on demand: the page refetches the strip when the window is focused (refreshNow). */
  const redraw = () => evaluate(chrome, `window.dispatchEvent(new Event("focus"))`);

  /** WHICH BYTES the frame's document is on: the generation the rig baked in when it served. */
  const genOf = (name: string) =>
    evaluate<number | null>(
      chrome,
      `(() => {
      try {
        const f = document.querySelector('#appframes > iframe[data-app="${name}"]');
        const w = f && f.contentDocument && f.contentDocument.defaultView;
        return w ? (w.__gen ?? null) : null;
      } catch (e) {
        return null;
      }
    })()`,
    );

  /** A BOUNDED WAIT FOR NOTHING: a negative claim can only be read after the reload it forbids had time. */
  const settle = () => new Promise<void>((r) => setTimeout(r, 400));
  const fetchCount = (name: string) => fetches[name] ?? 0;
  /** The page's READS, as the server counted them -- the number a push is supposed to move. */
  const readCount = (name: string) => reads[name] ?? 0;
  const shown = (name: string) =>
    until(
      chrome,
      `document.querySelector('#appframes > iframe[data-app="${name}"]').hidden === false`,
      { what: name + " shown" },
    );

  /** Whether the app's OWN DOCUMENT now carries these words -- the drawn-data check, whole body. */
  const frameTextHas = (name: string, needle: string) =>
    evaluate<boolean>(
      chrome,
      `(() => {
      try {
        const f = document.querySelector('#appframes > iframe[data-app="${name}"]');
        const d = f && f.contentDocument;
        return !!(d && (d.body.textContent || "").indexOf(${JSON.stringify(needle)}) >= 0);
      } catch (e) {
        return false;
      }
    })()`,
    );

  // ── 0. THE VISIT ───────────────────────────────────────────────────────────────────────────────
  await navigate(chrome, origin + "/session/demo");
  await until(chrome, `document.body.dataset.apps === "some"`, {
    what: "the app strip to hold the seven apps",
    timeoutMs: 45_000,
  });
  const s0 = await state();
  check("0. a visit begins on the conversation, with no frame built for any app", [
    s0.on,
    s0.frames.length,
  ], [null, 0]);

  // ── 1. OPENING AN APP BUILDS ONE FRAME ─────────────────────────────────────────────────────────
  assert(await openApp("board-a"), "the tab row is the page's");
  await waitPainted("board-a");
  const a0 = await view("board-a");
  const s1 = await state();
  check("1. opening an app built ONE frame, shown, named for the display it is", [
    s1.frames.length,
    s1.frames[0] ? [s1.frames[0].app, s1.frames[0].hidden] : null,
    s1.on,
  ], [1, ["board-a", false], "on"]);
  check("1. the app's own page is in it, read from the app", a0 ? a0.rows : null, ROWS.length);
  const stampA1 = s1.stamps["board-a"];
  const fetchA1 = fetchCount("board-a");
  check("1. and the read was a real fetch to the app", fetchA1 >= 1, true);

  // ── 2. A CARD OPENED IN A IS THAT DOCUMENT'S OWN STATE ─────────────────────────────────────────
  await evaluate(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
    const d = f.contentDocument;
    d.querySelectorAll("#list .row")[0].click();
    return true;
  })()`,
  );
  await until(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
    const d = f.contentDocument;
    return !!(d && d.getElementById("detail") && !d.getElementById("detail").hidden);
  })()`,
    { what: "the card A opened" },
  );
  const aCard = await view("board-a");
  const fetchA2 = fetchCount("board-a");
  check("2. the card is open in A's own document, at the address the page writes", [
    aCard ? aCard.detailHidden : null,
    aCard ? aCard.address.indexOf("?id=") >= 0 : null,
  ], [false, true]);

  // ── 3. SWITCHING TO B REPOINTS NOTHING ─────────────────────────────────────────────────────────
  assert(await openApp("board-b"), "B's tab row is the page's");
  await waitPainted("board-b");
  const s3 = await state();
  check("3. B is a SECOND frame, shown; A is hidden, not gone", [
    s3.frames.length,
    s3.frames.map((f) => [f.app, f.hidden]).sort(),
    s3.on,
  ], [2, [["board-a", true], ["board-b", false]], "on"]);
  check("3. A's document is EXACTLY the one left -- same stamp, same src", [
    s3.stamps["board-a"] === stampA1,
    s3.frames.find((f) => f.app === "board-a")!.src,
  ], [true, "/session/demo/app/board-a/"]);
  check("3. and A fetched NOTHING while B was being built", fetchCount("board-a"), fetchA2);
  // B's own count after its first open: a `ready` and the first board read.
  const fetchB0 = fetchCount("board-b");

  // ── 4. SWITCHING BACK (A-B-A) IS NOT A RELOAD, NOT A REFETCH, AND THE VIEW IS AS LEFT ──────────
  await openApp("board-a");
  await shown("board-a");
  const s4 = await state();
  const a4 = await view("board-a");
  check("4. A-B-A: A's stamp is the FIRST document's -- the switch reloaded nothing", [
    s4.stamps["board-a"] === stampA1,
    s4.frames.length,
  ], [true, 2]);
  check("4. and neither app fetched on the way back", [
    fetchCount("board-a"),
    fetchCount("board-b"),
  ], [fetchA2, fetchB0]);
  check("4. the card A had open is STILL open -- the showing restore, now a switch claim", [
    a4 ? a4.detailHidden : null,
    a4 ? a4.address : null,
  ], [false, aCard ? aCard.address : null]);
  await Deno.mkdir(evidence, { recursive: true });
  await screenshot(chrome, evidence + "/switch-back-a-is-the-document-it-kept.png");

  // ── 5. A HIDDEN FRAME IS STILL TOLD ────────────────────────────────────────────────────────────
  await openApp("board-b");
  await shown("board-b");
  const stampB1 = (await state()).stamps["board-b"];
  const readB5 = readCount("board-b");
  // A's READ count as it stands while it is hidden. The push may cost the page its OWN re-read (one)
  // and the open card's body (one) -- both the page's own doing -- and the switch that follows may
  // cost it NOTHING: those are the numbers the next three claims are. `fetchCount` counts every POST;
  // `reads` counts the reads a push is supposed to move.
  const beforePush = reads["board-a"] ?? 0;
  const beforePushCards = cards["board-a"] ?? 0;
  const pushed = "REWRITTEN WHILE A WAS HIDDEN (the push said so)";
  firstRowTitle = pushed;
  // The page's socket, once it is OPEN -- or a named failure. Read through a LOCAL each turn: the
  // assignment happens in the server's callback, and a module binding will not narrow for it.
  // Read through a FUNCTION: the module binding is assigned in the server's callback, and this file's
  // top-level flow analysis narrows a direct read to its initializer no matter what has really happened.
  const theSocket = (): WebSocket | null => sessionSocket;
  let sock: WebSocket | null = null;
  for (let i = 0; i < 50 && sock === null; i++) {
    const s = theSocket();
    sock = s && s.readyState === WebSocket.OPEN ? s : null;
    if (sock === null) await new Promise((r) => setTimeout(r, 100));
  }
  if (sock === null) throw new Error("the rig never saw the page's session socket open");
  sock.send(JSON.stringify({ event: "app", app: "board-a" }));
  try {
    await until(
      chrome,
      `(() => {
      const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
      try {
        const d = f.contentDocument;
        return d && (d.body.textContent || "").indexOf(${JSON.stringify(pushed)}) >= 0;
      } catch (e) {
        return false;
      }
    })()`,
      { what: "A's hidden document re-read and drew the change", timeoutMs: 20_000 },
    );
  } catch (e) {
    console.log("EVENT LOG", JSON.stringify(eventLog.slice(-24)));
    const probe = await evaluate(
      chrome,
      `(() => {
      const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
      const d = f && f.contentDocument;
      return {
        hasSnippet: !!(d && d.querySelector('script[data-loom="page-contract"]')),
        list: d && d.getElementById("list") ? d.getElementById("list").textContent.slice(0, 200) : null,
        body: d ? (d.body.textContent || "").slice(0, 200) : null,
      };
    })()`,
    );
    console.log("PROBE", JSON.stringify(probe));
    throw e;
  }
  const hiddenView = await view("board-a");
  check(
    "5. the push reached A's HIDDEN frame and it re-read -- its OWN read, once",
    readCount("board-a"),
    beforePush + 1,
  );
  check(
    "5. and the open card's body came with it, the page's own ask",
    cards["board-a"] ?? 0,
    beforePushCards + 1,
  );
  check("5. and it drew the new data while off screen -- its own read, on its own schedule", [
    await frameTextHas("board-a", pushed),
    hiddenView ? hiddenView.vis : null,
  ], [true, "visible"]);
  check("5. B was not told (the push named A)", readCount("board-b"), readB5);
  // AND THE SWITCH NOW NEEDS NO REFRESH: A is already current before anybody asks for it.
  await openApp("board-a");
  await shown("board-a");
  const s5 = await state();
  check("5. coming back shows the pushed data with NO fetch and NO reload", [
    await frameTextHas("board-a", pushed),
    s5.stamps["board-a"] === stampA1,
    readCount("board-a"),
  ], [true, true, beforePush + 1]);

  // ── 6. THE VISIBILITY FACT, MEASURED ───────────────────────────────────────────────────────────
  // Headless Chrome reports a display:none frame's document VISIBLE and fires no visibilitychange on
  // the swap (probed before this rig was written). The freshness of a hidden frame is claim 5's
  // fan-out, NOT a visibility event -- this claim pins that reality so nobody builds on the other one.
  await openApp("board-b");
  await shown("board-b");
  const vHidden = await view("board-a");
  await openApp("board-a");
  await shown("board-a");
  const vShown = await view("board-a");
  check("6. MEASURED: a hidden frame still reports itself visible (and the shown one does too)", [
    vHidden ? vHidden.vis : null,
    vShown ? vShown.vis : null,
  ], ["visible", "visible"]);

  // ── 7. THE CAP IS SIX, THE VICTIM IS THE LEAST-RECENTLY-SHOWN, EVICTION IS A REAL UNLOAD ───────
  for (const n of ["app-c", "app-d", "app-e", "app-f"]) {
    await openApp(n);
    await waitPainted(n);
  }
  const s7a = await state();
  check("7. six open apps, six frames -- at the cap, nothing evicted", s7a.frames.length, 6);
  const stamps7 = { ...s7a.stamps };
  await openApp("board-a"); // RE-SHOWN: the LRU's touch, and a chance to catch a needless reload
  await shown("board-a");
  const s7b = await state();
  check("7. re-showing A touched it without touching its document", [
    s7b.stamps["board-a"] === stampA1,
    readCount("board-a"),
  ], [true, beforePush + 1]);
  await openApp("app-g"); // the SEVENTH open: somebody must go, and it is board-b
  await waitPainted("app-g");
  const s7c = await state();
  check("7. the seventh open kept the pool at six", s7c.frames.length, 6);
  check("7. and the frame it took was the LEAST-RECENTLY-SHOWN app's -- board-b, not board-a", [
    s7c.frames.some((f) => f.app === "board-b"),
    s7c.frames.some((f) => f.app === "board-a"),
    s7c.stamps["board-a"] === stampA1,
  ], [false, true, true]);
  check(
    "7. every frame that survived kept the document it was reading",
    ["app-c", "app-d", "app-e", "app-f"]
      .every((n) => s7c.stamps[n] === stamps7[n]),
    true,
  );
  // AND THE EVICTED APP COMES BACK AS A NEW DOCUMENT, which fetches again.
  const fetchB7 = fetchCount("board-b");
  await openApp("board-b");
  await waitPainted("board-b");
  const s7d = await state();
  check("7. the evicted app came back as a NEW document (a new stamp, a new read)", [
    s7d.stamps["board-b"] !== stampB1,
    s7d.frames.length,
    fetchCount("board-b") > fetchB7,
  ], [true, 6, true]);
  await screenshot(chrome, evidence + "/seven-opens-six-frames.png");

  // ── 8. A GENUINE RE-REGISTRATION -- COUNT, BYTES AND TAG MOVING TOGETHER, ONE RELOAD ────────────
  versions["board-a"] = 2;
  gens["board-a"] = 1;
  await redraw();
  await until(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
    return !!(f && (f.getAttribute("src") || "").indexOf("e=00000001") >= 0);
  })()`,
    { what: "A's frame re-pointed at its new bytes", timeoutMs: 20_000 },
  );
  await until(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
    try {
      const d = f.contentDocument;
      return !!(d && d.readyState === "complete" && d.defaultView && d.defaultView.__stamp);
    } catch (e) {
      return false;
    }
  })()`,
    { what: "A's new document" },
  );
  const s8 = await state();
  check(
    "8. the re-registration re-pointed A, marked by the tag it moved to",
    s8.frames.find((f) => f.app === "board-a")!.src,
    "/session/demo/app/board-a/?e=00000001",
  );
  check("8. the document it shows is the new bytes", await genOf("board-a"), 1);
  check(
    "8. and ONLY A: the other five frames kept their documents",
    // app-c went in claim 7's eviction (the LRU when board-b came back); the pool's sixth is app-g.
    ["board-b", "app-d", "app-e", "app-f", "app-g"]
      .every((n) => s8.stamps[n] === s7d.stamps[n]),
    true,
  );
  check("8. and the pool still holds six", s8.frames.length, 6);
  await screenshot(chrome, evidence + "/version-move-one-frame.png");

  // ── 9. THE FAST RESTART (card t20261025-201529-5968): THE COUNT STARTS OVER BELOW THE FRAME ─────
  // loombot keeps no memory (ruling 2), so the next life re-registers and counts from 1: a version-1 strip
  // arrives under a frame whose record stands at 2, WITH the bytes changed (generation 2, tag moved).
  // The old upward-only check read 1 > 2 as false and stranded the frame on the old bytes; the tag cannot.
  versions["board-a"] = 1;
  gens["board-a"] = 2;
  await redraw();
  await until(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
    return !!(f && (f.getAttribute("src") || "").indexOf("e=00000002") >= 0);
  })()`,
    { what: "A's frame re-pointed across the restart", timeoutMs: 20_000 },
  );
  // THE NEW DOCUMENT, NOT JUST A CHANGED src ATTRIBUTE: the attribute moves the moment the panel writes
  // it and the document swaps at commit, so waiting on the stamp can still read the OLD document -- and
  // that stale stamp is exactly what claim 11 compares against. Wait for the generation the restart served.
  await until(
    chrome,
    `(() => {
    try {
      const f = document.querySelector('#appframes > iframe[data-app="board-a"]');
      const d = f && f.contentDocument;
      return !!(d && d.readyState === "complete" && d.defaultView && d.defaultView.__gen === 2);
    } catch (e) {
      return false;
    }
  })()`,
    { what: "A's new document, the generation the restart served" },
  );
  const s9 = await state();
  check("9. the restart with changed bytes re-pointed A, whatever the count did", [
    s9.frames.find((f) => f.app === "board-a")!.src,
    await genOf("board-a"),
  ], ["/session/demo/app/board-a/?e=00000002", 2]);
  check(
    "9. and only A: every other frame kept its document",
    ["board-b", "app-d", "app-e", "app-f", "app-g"].every((n) => s9.stamps[n] === s7d.stamps[n]),
    true,
  );

  // ── 10. THE RESTART THAT TOUCHED NOTHING: THE COUNT FALLS, THE TAG DOES NOT ─────────────────────
  // D re-registers for real first, so a reset has a count to fall from. (Not app-c: claim 7's eviction
  // took its frame out of the pool, and an app with no frame has nothing to re-point.)
  versions["app-d"] = 4;
  gens["app-d"] = 1;
  await redraw();
  await until(
    chrome,
    `(() => {
    const f = document.querySelector('#appframes > iframe[data-app="app-d"]');
    return !!(f && (f.getAttribute("src") || "").indexOf("e=00000001") >= 0);
  })()`,
    { what: "D's frame re-pointed at its new bytes", timeoutMs: 20_000 },
  );
  await until(
    chrome,
    `(() => {
    try {
      const f = document.querySelector('#appframes > iframe[data-app="app-d"]');
      const d = f && f.contentDocument;
      return !!(d && d.readyState === "complete" && d.defaultView && d.defaultView.__gen === 1);
    } catch (e) {
      return false;
    }
  })()`,
    { what: "D's new document" },
  );
  const s10a = await state();
  // AND NOW THE RESET: a new life of loombot, the same bytes -- version 1 under a frame standing at 4, and
  // the tag equal. Equal bytes reload nothing, whichever way the count moved. THE STAMP is the assertion
  // that bites: a re-point under the same tag would still load a new document, and the stamp would move.
  versions["app-d"] = 1;
  await redraw();
  await settle();
  const s10 = await state();
  check("10. equal bytes across a count reset: D keeps its address and its document", [
    s10.frames.find((f) => f.app === "app-d")!.src,
    s10.stamps["app-d"] === s10a.stamps["app-d"],
    await genOf("app-d"),
  ], ["/session/demo/app/app-d/?e=00000001", true, 1]);
  check(
    "10. and nothing anywhere re-pointed",
    ["board-a", "board-b", "app-e", "app-f", "app-g"].every((n) =>
      s10.stamps[n] === s10a.stamps[n]
    ),
    true,
  );

  // ── 11. A VERSION MOVE WITHOUT A TAG CHANGE (A RENAME'S SHAPE) RELOADS NOTHING ──────────────────
  // The count is not the signal and never was: the bytes did not move, so the frame does not. Under the
  // direction this page used to read, 7 > 2 was a reload; the stamp says it is not one any more.
  versions["board-a"] = 7;
  await redraw();
  await settle();
  const s11 = await state();
  check("11. the count moved, the bytes did not: A keeps the document it was reading", [
    s11.frames.find((f) => f.app === "board-a")!.src,
    s11.stamps["board-a"] === s9.stamps["board-a"],
    await genOf("board-a"),
  ], ["/session/demo/app/board-a/?e=00000002", true, 2]);
} finally {
  await chrome.stop();
  await chrome.removeProfile();
  await server.shutdown();
}

function assert(v: unknown, what: string): void {
  if (!v) throw new Error("the rig's own step failed: " + what);
}

const bad = claims.filter((c) => !c.ok);
await Deno.mkdir(evidence, { recursive: true });
await Deno.writeTextFile(
  evidence + "/report.json",
  JSON.stringify({ at: new Date().toISOString(), claims }, null, 2) + "\n",
);
for (const c of claims) {
  console.log(
    (c.ok ? "ok   " : "FAIL ") + c.claim +
      (c.ok
        ? ""
        : "\n       saw " + JSON.stringify(c.saw) + "\n       want " + JSON.stringify(c.want)),
  );
}
console.log(
  bad.length === 0 ? "ALL CLAIMS HOLD (" + claims.length + ")" : bad.length + " CLAIM(S) FALSE",
);
if (bad.length > 0) Deno.exit(1);
