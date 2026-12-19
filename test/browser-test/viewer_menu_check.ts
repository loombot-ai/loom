#!/usr/bin/env -S deno run -A
// rig: local
/**
 * THE VIEWER'S MENU AND ITS BACK, MEASURED IN A REAL BROWSER ON A REAL LOOMBOT (card t20261105-225359-8b14,
 * filed by the owner with a screenshot: the \`⋯\` panel cut off, and Back doing nothing when the last thing
 * was a file).
 *
 *     deno run -A test/browser-test/viewer_menu_check.ts [--port 7801] [--rig <dir>] [--evidence <dir>]
 *
 * WHY A LOOMBOT OF ITS OWN RATHER THAN THE PERSON'S: the app page is served BY A REGISTRATION — loombot holds the
 * bytes the viewer's MCP server handed it (loombot/registered.ts) — and an app page is behind the device cookie,
 * so reaching the owner's daemon means typing six digits printed on HIS terminal. This rig does the real
 * thing instead: a loombot from this checkout on a REAL PTY in its own workdir and its own HOME, a browser that
 * PAIRS with it (the code comes off the pty, exactly as \`test/browser-test/rig.ts\` does it), a session whose
 * agent starts the REAL \`viewer_mcp.ts\` through one canned model turn, and then the page at
 * \`/session/<session>/app/viewer/\` — the same bytes, the same sandboxed frame, the same theme sheet.
 *
 * THE ONE FAKE IS THE MODEL (an OpenAI-shaped endpoint answering one \`repl_run\` and then a sentence), and it
 * is not optional: an app exists only when an agent starts an MCP server (loombot/registered.ts — loombot stopped
 * scanning a folder on 2026-09-24).
 *
 * WHAT IT CLAIMS, each with a measured rect rather than a class name:
 *
 *   A  THE MENU'S PANEL IS INSIDE ITS BOX on a file with a long name scrolled to the bottom, at 390x844 and
 *      1280x800, both colour schemes — and every row is the TOPMOST element at its own centre (a panel
 *      painted under the document is readable nowhere, whatever its rect says).
 *   B  AND IT STAYS INSIDE A SHORT BOX: at 200px tall the panel used to end at 228.8px, 28.8 past the
 *      viewport; it is now capped and scrolls (\`--loom-menu-room\`, shared/theme.ts + the page's \`fitMenu\`).
 *   C  BACK WALKS FILES: \`walk-a.md\` → link → \`walk-b.md\` → link → \`walk-c.md\`, then Back twice — the
 *      two files it came from, with the title, the crumb and the content following. Before the fix both
 *      presses left the page on \`walk-c.md\`, because a previous FILE was not a path the app would open.
 *   D  THE BROWSER'S OWN BACK IS THE SAME MOVE: a real \`Page.navigateToHistoryEntry\` to the entry behind the
 *      current one lands on the same file, because the page's history IS the browser's.
 *   E  A's FACT INSIDE LOOMBOT'S OWN PANEL FRAME (420px wide, sandboxed), on the long file scrolled to the
 *      bottom: the panel's rect inside the frame and every row topmost. (Back inside the frame is NOT measured
 *      here: C and D measure it on the page itself.)
 *
 * The traps this file was built through, kept because they cost the time: a rect taken in the SAME TURN as a
 * scroll is the rect from before it (a press at y = -5.5, and a page that looks unresponsive); a CDP
 * \`setDeviceMetricsOverride\` belongs to ONE CDP SESSION and is dropped when the client disconnects, so every
 * cell sets its viewport itself; and an app frame is a SEPARATE DOCUMENT whose presses must be translated by
 * the frame's own origin.
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  press,
  pressSelector,
  screenshot,
  until,
} from "./lib/cdp.ts";
import { evidence, judged } from "./lib/rig.ts";

const DENO = Deno.execPath();
const REPO = decodeURIComponent(new URL("../../", import.meta.url).pathname);
const VIEWER_MCP = REPO + "loom/library/file-viewer/viewer_mcp.ts";
const DENO_CACHE = Deno.env.get("DENO_DIR") ??
  (Deno.env.get("HOME") ?? "") + "/Library/Caches/deno";

const arg = (n: string): string | undefined => {
  const i = Deno.args.indexOf(n);
  return i < 0 ? undefined : Deno.args[i + 1];
};

const RIG = arg("--rig") ?? await Deno.makeTempDir({ prefix: "viewer-menu-check-" });
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const WS = RIG + "/ws";
const EVIDENCE = await evidence("menu-check");
const PORT = Number(arg("--port") ?? freePort());
const BASE = "http://127.0.0.1:" + PORT;

const LONG = "zz-the-long-file-with-a-name-long-enough-to-push-the-menu-to-the-edge.md";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── the workspace the viewer is rooted at: a long file, a folder long enough to scroll, and a three-file walk
async function makeWorkspace(): Promise<void> {
  await Deno.mkdir(WS, { recursive: true });
  for (let i = 0; i < 28; i++) {
    const n = String(i).padStart(2, "0");
    await Deno.writeTextFile(
      WS + "/" + n + "-note.md",
      "# note " + n + "\n\nA row in the folder, so the listing is taller than the screen.\n",
    );
  }
  const long = Array.from(
    { length: 120 },
    (_, i) =>
      "Paragraph " + i +
      " of a long changelog, enough to make the reading area far taller than the screen.\n",
  ).join("\n");
  await Deno.writeTextFile(WS + "/" + LONG, "# a long file\n\n" + long);
  await Deno.writeTextFile(
    WS + "/walk-a.md",
    "# walk a\n\nThis is A. It links to [B](walk-b.md).\n",
  );
  await Deno.writeTextFile(
    WS + "/walk-b.md",
    "# walk b\n\nThis is B. It links to [C](walk-c.md).\n",
  );
  await Deno.writeTextFile(WS + "/walk-c.md", "# walk c\n\nThis is C, the end of the walk.\n");
}

/** The canned model: ONE \`repl_run\` that starts the real viewer and shows the workspace root. */
function startCannedModel(code: string): { port: number; stop: () => void } {
  let n = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    await req.text();
    const k = ++n;
    const base = {
      id: "chatcmpl-vmc-" + k,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "rig-canned",
    };
    const chunks: unknown[] = k === 1
      ? [
        {
          ...base,
          choices: [{
            index: 0,
            delta: {
              role: "assistant",
              content: null,
              tool_calls: [{
                index: 0,
                id: "call_vmc_1",
                type: "function",
                function: { name: "repl_run", arguments: JSON.stringify({ code }) },
              }],
            },
            finish_reason: null,
          }],
        },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      ]
      : [
        {
          ...base,
          choices: [{
            index: 0,
            delta: { role: "assistant", content: "rig: the viewer is up." },
            finish_reason: null,
          }],
        },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
        {
          ...base,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        },
      ];
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const chunk of chunks) {
          c.enqueue(enc.encode("data: " + JSON.stringify(chunk) + "\n\n"));
        }
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  });
  return { port: (server.addr as Deno.NetAddr).port, stop: () => void server.shutdown() };
}

// ── loombot's own words, in two columns: RAW is read and never kept, CLEAN has the pairing code masked ──────
const RAW: string[] = [];
const CLEAN: string[] = [];
function addLine(line: string): void {
  const text = line.replace(/\r/g, "");
  if (text.trim() === "") return;
  RAW.push(text);
  CLEAN.push(text.replace(/(code )\d{6}/g, "$1------"));
}
function pump(stream: ReadableStream<Uint8Array>): void {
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
          addLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
        }
      }
    } catch {
      /* gone */
    } finally {
      if (buf) addLine(buf);
    }
  })();
}
async function loomSays(re: RegExp, why: string, ms = 90_000): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    for (const l of RAW) if (re.test(l)) return l;
    if (Date.now() > end) {
      throw new Error("waited " + why + "; last:\n  " + CLEAN.slice(-10).join("\n  "));
    }
    await sleep(100);
  }
}

// ── the cells ───────────────────────────────────────────────────────────────────────────────────────────
const CELLS: Array<{ n: string; what: string; ok: boolean; evidence: Record<string, unknown> }> =
  [];
function cell(n: string, what: string, ok: boolean, evidence: Record<string, unknown>): void {
  CELLS.push({ n, what, ok, evidence });
  console.log(
    "[menu-check] " + (ok ? "ok   " : "FAIL ") + n + " " + what + " " +
      JSON.stringify(evidence).slice(0, 400),
  );
}

await makeWorkspace();
await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

const code = "const surface = await startWorker.mcp(" + JSON.stringify("viewer") + ", " +
  JSON.stringify(DENO) + ", " +
  JSON.stringify(["run", "-A", "--config", REPO + "deno.json", VIEWER_MCP, "--root", WS]) + ");\n" +
  'const shown = await workers.viewer.show({ path: "." });\nreturn shown;';
const cloud = startCannedModel(code);
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify(
    {
      providers: {
        rig: {
          protocol: "openai",
          model: "rig-canned",
          baseUrl: "http://127.0.0.1:" + cloud.port + "/v1",
          keyEnv: "RIG_MODEL_KEY",
          maxContext: 200000,
        },
      },
      default: "rig",
    },
    null,
    1,
  ) + "\n",
);

let loombot: Deno.ChildProcess | undefined;
let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
let chrome: Chrome | undefined;
const pageUrl: { at: string } = { at: "" };

try {
  // ── a loombot on a real pty, its own workdir and its own HOME ─────────────────────────────────────
  loombot = new Deno.Command("script", {
    args: [
      "-q",
      "/dev/null",
      DENO,
      "run",
      "-A",
      "--config",
      REPO + "deno.json",
      REPO + "loombot/main.ts",
      "--port",
      String(PORT),
    ],
    cwd: WORK,
    env: {
      ...Deno.env.toObject(),
      HOME,
      DENO_DIR: DENO_CACHE,
      NO_COLOR: "1",
      RIG_MODEL_KEY: "rig-canned",
    },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  loombotIn = loombot.stdin.getWriter();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await loomSays(/Listening on/, "the listening line", 120_000);
  const workdir = await loomSays(
    /workdir .* every session may read and write there/,
    "the workdir line",
    30_000,
  );
  if (!workdir.includes(WORK)) throw new Error("loombot took a different workdir: " + workdir);

  // ── the browser pairs with the code off the pty ────────────────────────────────────────────────
  const view = await launchChrome({ width: 1280, height: 900 });
  chrome = view;
  await navigate(view, BASE + "/pairing");
  const codeLine = await loomSays(/phone login: code \d{6}/, "the pairing code on the pty", 40_000);
  const digits = codeLine.match(/code (\d{6})/)?.[1] ?? "";
  if (!digits) throw new Error("no six digits in: " + codeLine);
  await until(
    view,
    "(() => { const g = document.getElementById('go'); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()",
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(view, "#digits", digits);
  await pressSelector(view, "#go");
  await until(view, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  const res = await view.cdp.send("Network.getAllCookies") as {
    result?: { cookies?: Array<{ name: string; value: string }> };
  };
  const cookie = (res.result?.cookies ?? []).map((c) => c.name + "=" + c.value).join("; ");

  // ── a session whose agent starts the REAL viewer ───────────────────────────────────────────────
  const made = await fetch(BASE + "/apis/sessions", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "show me the workspace root" }),
  });
  const session = await made.json().catch(() => ({})) as { ok?: boolean; id?: string };
  if (!session.ok || !session.id) throw new Error("a session was refused: " + made.status);
  const id = session.id;
  const deadline = Date.now() + 240_000;
  // **AN APP IS TWO ARRIVALS, AND BOTH HAVE TO HAVE LANDED**: the BYTES (the page route answers as soon as
  // the registration is in) and the PLAYER SOCKET (the app's own connection to loombot, which answers a page's
  // request). Waiting for the name alone navigated the browser into a window where the page's first request
  // hung on "connecting to the viewer's server…" — measured 2026-11-05, two runs of five. "player":true in
  // the apps answer is that second arrival, and it is what this wait is for.
  for (;;) {
    const r = await fetch(BASE + "/session/" + encodeURIComponent(id) + "/apps", {
      headers: { cookie },
    });
    const apps = await r.text();
    if (apps.includes("viewer") && apps.includes('"player":true')) break;
    if (Date.now() > deadline) {
      throw new Error(
        "the viewer never registered. apps=" + apps + "\n" + CLEAN.slice(-20).join("\n"),
      );
    }
    await sleep(500);
  }
  pageUrl.at = BASE + "/session/" + encodeURIComponent(id) + "/app/viewer/";
  await navigate(view, pageUrl.at);
  // AND IF THE FIRST READ WENT OUT BEFORE THE PLAYER SOCKET COULD ANSWER IT, the reload is what a person
  // would do: ONE retry, said out loud, rather than sitting out a whole timeout on a page that never asked
  // again ("connecting to the viewer's server…" is that state).
  const drawn = "document.querySelectorAll('#list li.row').length > 5";
  try {
    await until(view, drawn, { what: "the listing", timeoutMs: 15_000 });
  } catch {
    console.log("[menu-check] the first read did not land; reloading the page once");
    await view.cdp.send("Page.reload", { ignoreCache: true });
    await sleep(1500);
    await until(view, drawn, { what: "the listing after a reload", timeoutMs: 30_000 });
  }

  /** An unwrapped CDP call: an \`{error}\` read as a result is how a rig lies to itself. */
  const cdp = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    const m = await view.cdp.send(method, params) as { result?: T; error?: unknown };
    if (m.error) throw new Error("CDP " + method + ": " + JSON.stringify(m.error));
    return (m.result ?? {}) as T;
  };
  const viewport = async (w: number, h: number, scheme: string) => {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: scheme }],
    });
    await sleep(200);
  };
  const shot = async (name: string) => await screenshot(view, EVIDENCE + name);
  /** The window's own record: the entries this document made, by the view each names. */
  const history = async () => {
    const h = await cdp<{ currentIndex: number; entries: Array<{ id: number; url: string }> }>(
      "Page.getNavigationHistory",
    );
    return { index: h.currentIndex, ids: h.entries.map((e) => e.id) };
  };
  /** A REAL press on an element, after centring it in its scroller: a rect taken in the same turn as a scroll
   * is the rect from BEFORE it (a press at y = -5.5 is what that costs). */
  const pressIn = async (
    host: Chrome,
    selector: string,
    text?: string,
    offset = { x: 0, y: 0 },
  ) => {
    const pick = (extra: string) =>
      "(() => { const d = " + (offset.x === 0 && offset.y === 0
        ? "document"
        : "document.querySelector('iframe').contentDocument") +
      "; const all = [...d.querySelectorAll(" + JSON.stringify(selector) + ")]; const el = " +
      (text === undefined
        ? "all[all.length - 1]"
        : "all.find(e => e.textContent.trim().startsWith(" + JSON.stringify(text) + "))") +
      "; if (!el) return null; " + extra +
      " const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()";
    let first = await evaluate<{ x: number; y: number } | null>(host, pick(""));
    if (!first) throw new Error("nothing matches " + selector + (text ? " starting " + text : ""));
    await evaluate(
      host,
      pick(
        "const m = el.closest('main') || d.scrollingElement; const mr = m.getBoundingClientRect(); const er = el.getBoundingClientRect(); m.scrollTop += (er.top - mr.top) - (m.clientHeight - er.height)/2;",
      ),
    );
    // **THE RECT HAS TO SETTLE BEFORE A PRESS MEANS ANYTHING**, and this is the trap that cost the walk: the
    // header is drawn the moment a frame lands, but a markdown body is painted after an await (the CodeMirror
    // import), so the element moves under a point measured a frame earlier — a press that lands on nothing
    // while the page looks ready. Two readings that agree are the condition.
    let at: { x: number; y: number } | null = null;
    for (let i = 0; i < 20; i++) {
      const a = await evaluate<{ x: number; y: number } | null>(host, pick(""));
      await sleep(60);
      const b = await evaluate<{ x: number; y: number } | null>(host, pick(""));
      if (a && b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5) {
        at = b;
        break;
      }
      first = b ?? first;
    }
    if (!at) throw new Error("the element never settled: " + selector);
    // WHERE THE PRESS WILL LAND, said before it happens: a press on a box that is not the element (a re-render,
    // a scrolled container, an overlay) is the silent miss that reads as "the page ignored me". ASKED IN THE
    // SAME DOCUMENT THE ELEMENT WAS FOUND IN — a frame-relative point asked of the top document only ever
    // answers "the iframe".
    const landedOn = await evaluate<string>(
      host,
      "(() => { const d = " + (offset.x === 0 && offset.y === 0
        ? "document"
        : "document.querySelector('iframe').contentDocument") +
        "; const el = d.elementFromPoint(" + at.x + ", " + at.y +
        "); if (!el) return 'nothing'; const own = el.closest(" + JSON.stringify(selector) +
        "); return own ? 'the element' : (el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + String(el.className)); })()",
    );
    if (landedOn !== "the element") {
      throw new Error(
        "a press on " + selector + " would land on " + landedOn + " at (" + at.x + ", " + at.y +
          ")",
      );
    }
    await press(host, at.x + offset.x, at.y + offset.y);
    return at;
  };
  const state = () =>
    evaluate<{ title: string; crumb: string[]; body: string; backDisabled: boolean }>(
      view,
      "(() => ({ title: document.getElementById('title').textContent, crumb: [...document.querySelectorAll('#crumb button, #crumb span')].map(e => e.textContent), body: document.body.className, backDisabled: document.getElementById('back').disabled }))()",
    );

  // ── A/B: THE MENU, ON A FILE AT THE BOTTOM OF A LONG LIST ──────────────────────────────────────
  for (
    const [w, h, scheme] of [[390, 844, "dark"], [390, 844, "light"], [1280, 800, "dark"], [
      1280,
      800,
      "light",
    ], [390, 200, "dark"]] as Array<[number, number, string]>
  ) {
    await viewport(w, h, scheme);
    if (await evaluate<number>(view, "document.querySelectorAll('#list li.row').length") < 5) {
      await pressIn(view, "#crumb button", undefined);
      await until(view, "document.querySelectorAll('#list li.row').length > 5", {
        what: "the listing",
        timeoutMs: 20_000,
      });
    }
    await pressIn(view, "#list li.row", undefined);
    await until(view, "document.getElementById('title').textContent.includes('zz-the-long')", {
      what: "the long file",
      timeoutMs: 20_000,
    });
    await evaluate(
      view,
      "(() => { const m = document.querySelector('main'); m.scrollTop = m.scrollHeight; })()",
    );
    await sleep(200);
    await pressSelector(view, "#menu > summary");
    await until(view, "document.getElementById('menu').open", {
      what: "the menu",
      timeoutMs: 8000,
    });
    const m = await evaluate<{
      vw: number;
      vh: number;
      panel: { y: number; bottom: number; h: number };
      room: string;
      inside: boolean;
      everyRowOnTop: boolean;
      scrollable: boolean;
      rows: Array<{ id: string; atop: boolean }>;
    }>(
      view,
      "(() => { const panel = document.querySelector('.loom-menu-panel'); const pr = panel.getBoundingClientRect(); const vw = innerWidth, vh = innerHeight; const rows = [...panel.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); const x = Math.min(Math.max(r.left + r.width/2, 0), vw - 1), y = Math.min(Math.max(r.top + r.height/2, 0), vh - 1); const hit = document.elementFromPoint(x, y); return { id: b.id, atop: !!(hit && panel.contains(hit)) }; }); return { vw, vh, panel: { y: +pr.top.toFixed(1), bottom: +pr.bottom.toFixed(1), h: +pr.height.toFixed(1) }, room: panel.style.getPropertyValue('--loom-menu-room'), inside: pr.top >= 0 && pr.left >= 0 && pr.right <= vw && pr.bottom <= vh, everyRowOnTop: rows.length > 0 && rows.every(r => r.atop), scrollable: panel.scrollHeight > panel.clientHeight, rows }; })()",
    );
    await shot("menu-" + w + "x" + h + "-" + scheme + ".png");
    const short = h < 260;
    cell(
      short ? "B" : "A",
      "the menu's panel is inside the viewport at " + w + "x" + h + " " + scheme +
        (short ? " (capped, scrolling)" : ", every row on top"),
      // B's claim is "capped AND scrolls": a short box whose panel fits by being cut is not the fix.
      m.inside && m.rows.length > 0 && (short ? m.scrollable : m.everyRowOnTop),
      {
        panel: m.panel,
        viewport: [m.vw, m.vh],
        room: m.room,
        everyRowOnTop: m.everyRowOnTop,
        scrollable: m.scrollable,
        rows: m.rows.map((r) =>
          r.id + (r.atop ? "" : "=COVERED")
        ),
      },
    );
    await evaluate(view, "(() => { document.getElementById('menu').open = false; })()");
  }

  // ── C: THE WALK, AND BACK TWICE ────────────────────────────────────────────────────────────────
  await viewport(390, 844, "dark");
  if (await evaluate<number>(view, "document.querySelectorAll('#list li.row').length") < 5) {
    await pressIn(view, "#crumb button", undefined);
    await until(view, "document.querySelectorAll('#list li.row').length > 5", {
      what: "the listing",
      timeoutMs: 20_000,
    });
  }
  await pressIn(view, "#list li.row", "walk-a.md");
  await until(view, "document.getElementById('title').textContent === 'walk-a.md'", {
    what: "walk-a",
    timeoutMs: 20_000,
  });
  const walk: Array<Record<string, unknown>> = [{ at: "a", ...(await state()) }];
  await pressIn(view, "#view a[data-href]", "B");
  await until(view, "document.getElementById('title').textContent === 'walk-b.md'", {
    what: "walk-b",
    timeoutMs: 20_000,
  });
  walk.push({ at: "b", ...(await state()) });
  await pressIn(view, "#view a[data-href]", "C");
  await until(view, "document.getElementById('title').textContent === 'walk-c.md'", {
    what: "walk-c",
    timeoutMs: 20_000,
  });
  walk.push({ at: "c", ...(await state()) });
  await shot("walk-3-c.png");
  const atC = await history();

  const backs: Array<Record<string, unknown>> = [];
  for (const n of [1, 2]) {
    await pressSelector(view, "#menu > summary");
    await until(view, "document.getElementById('menu').open", {
      what: "the menu",
      timeoutMs: 8000,
    });
    const enabled = await evaluate<boolean>(view, "!document.getElementById('back').disabled");
    await pressIn(view, "#back", undefined);
    const want = n === 1 ? "walk-b.md" : "walk-a.md";
    await until(view, "document.getElementById('title').textContent === '" + want + "'", {
      what: "the file Back should land on (" + want + ")",
      timeoutMs: 15_000,
    });
    await shot("walk-back-" + n + "-" + want + ".png");
    backs.push({ backEnabledBefore: enabled, ...(await state()) });
  }
  const atA = await history();
  cell(
    "C",
    "three files by link, Back twice: the two files it came from, crumb and content following",
    walk[2].title === "walk-c.md" &&
      backs[0].title === "walk-b.md" &&
      backs[1].title === "walk-a.md" &&
      atA.index === atC.index - 2,
    {
      walk: walk.map((s) => s.at + ":" + s.title),
      backs: backs.map((s) => s.title),
      historyFrom: atC.index,
      historyTo: atA.index,
      crumbs: backs.map((s) => (s.crumb as string[]).join("/")),
    },
  );

  // ── D: THE BROWSER'S OWN BACK IS THE SAME MOVE ─────────────────────────────────────────────────
  // A second walk, then the real Back button: \`Page.navigateToHistoryEntry\` to the entry behind this one,
  // which is what a press on the browser's Back does (including firing popstate).
  await pressIn(view, "#crumb button", undefined);
  await until(view, "document.querySelectorAll('#list li.row').length > 5", {
    what: "the listing",
    timeoutMs: 20_000,
  });
  await pressIn(view, "#list li.row", "walk-a.md");
  await until(view, "document.getElementById('title').textContent === 'walk-a.md'", {
    what: "walk-a again",
    timeoutMs: 20_000,
  });
  await pressIn(view, "#view a[data-href]", "B");
  await until(view, "document.getElementById('title').textContent === 'walk-b.md'", {
    what: "walk-b again",
    timeoutMs: 20_000,
  });
  const beforeBrowser = await history();
  await cdp("Page.navigateToHistoryEntry", { entryId: beforeBrowser.ids[beforeBrowser.index - 1] });
  const landed = await until(
    view,
    "(() => { const t = document.getElementById('title').textContent; return t === 'walk-a.md' ? t : ''; })()",
    {
      what: "the browser's Back to land on walk-a.md",
      timeoutMs: 15_000,
    },
  );
  await shot("browser-back.png");
  cell(
    "D",
    "the browser's own Back lands where the menu's does",
    landed === "walk-a.md",
    { landed, historyBefore: beforeBrowser.index, state: await state() },
  );

  // ── E: THE SAME TWO FACTS IN LOOMBOT'S OWN PANEL FRAME ──────────────────────────────────────────
  await viewport(1280, 800, "light");
  await navigate(view, BASE + "/session/" + encodeURIComponent(id));
  // THE PANEL IS LIVE, not merely drawn: `#appmenubtn` is in the server's HTML before the module script wires
  // it, so a press as soon as the button EXISTS can land on a button with no handler yet. The app's own
  // tab inside `#appmenu` is drawn by that script (refreshTabs) — once it is there, the press is heard.
  await until(
    view,
    "!!document.getElementById('appmenubtn') && !!document.querySelector('#appmenu .tab')",
    {
      what: "the panel, with the viewer's tab in its apps menu",
      timeoutMs: 30_000,
    },
  );
  await pressSelector(view, "#appmenubtn");
  await until(
    view,
    "!!document.querySelector('#appmenu .tab') && document.querySelector('#appmenu .tab').getBoundingClientRect().width > 0",
    { what: "the apps menu", timeoutMs: 10_000 },
  );
  await pressSelector(view, "#appmenu .tab");
  await until(
    view,
    "!!document.querySelector('iframe') && !!document.querySelector('iframe').contentDocument",
    { what: "the app frame", timeoutMs: 30_000 },
  );
  await sleep(1500);
  const origin = await evaluate<{ x: number; y: number }>(
    view,
    "(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()",
  );
  const inFrame = async <T>(code: string) =>
    await evaluate<T>(
      view,
      "(() => { const f = document.querySelector('iframe'); const d = f.contentDocument; const fr = f.getBoundingClientRect(); " +
        code + " })()",
    );
  // the crumb inside the frame, to get back to the listing the frame is showing
  const frameCrumb = await inFrame<{ x: number; y: number } | null>(
    "const c = d.querySelector('#crumb button'); if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 };",
  );
  // NOT OPTIONAL: E's claim is measured on the LONG file scrolled to the bottom, as A's is; a frame with no
  // crumb to walk back by would measure whatever the frame happened to show.
  if (!frameCrumb) throw new Error("the frame has no crumb to reach its listing by");
  {
    await press(view, origin.x + frameCrumb.x, origin.y + frameCrumb.y);
    await until(
      view,
      "document.querySelector('iframe').contentDocument.querySelectorAll('#list li.row').length > 5",
      { what: "the frame's listing", timeoutMs: 20_000 },
    );
    await pressIn(view, "#list li.row", undefined, origin);
    await until(
      view,
      "document.querySelector('iframe').contentDocument.getElementById('title').textContent.includes('zz-the-long')",
      { what: "the long file in the frame", timeoutMs: 20_000 },
    );
  }
  await inFrame("const m = d.querySelector('main'); m.scrollTop = m.scrollHeight; return 1;");
  await sleep(200);
  const frameMenu = await inFrame<{ x: number; y: number } | null>(
    "const s = d.querySelector('#menu > summary'); if (!s) return null; const r = s.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 };",
  );
  if (!frameMenu) throw new Error("the frame has no menu button");
  await press(view, origin.x + frameMenu.x, origin.y + frameMenu.y);
  await until(
    view,
    "document.querySelector('iframe').contentDocument.getElementById('menu').open",
    { what: "the frame's menu", timeoutMs: 10_000 },
  );
  const fm = await inFrame<
    {
      inside: boolean;
      everyRowOnTop: boolean;
      panel: Record<string, number>;
      viewport: Record<string, number>;
    }
  >(
    "const panel = d.querySelector('.loom-menu-panel'); const pr = panel.getBoundingClientRect(); const vw = d.defaultView.innerWidth, vh = d.defaultView.innerHeight; const rows = [...panel.querySelectorAll('button')].map((b) => { const r = b.getBoundingClientRect(); const x = Math.min(Math.max(r.left + r.width/2, 0), vw - 1), y = Math.min(Math.max(r.top + r.height/2, 0), vh - 1); const hit = d.elementFromPoint(x, y); return !!(hit && panel.contains(hit)); }); return { panel: { y: +pr.top.toFixed(1), bottom: +pr.bottom.toFixed(1), h: +pr.height.toFixed(1) }, viewport: { w: vw, h: vh }, inside: pr.top >= 0 && pr.left >= 0 && pr.right <= vw && pr.bottom <= vh, rows: rows.length, everyRowOnTop: rows.length > 0 && rows.every(Boolean) };",
  );
  await shot("panel-frame-menu.png");
  cell(
    "E",
    "the same panel inside loombot's own sandboxed frame, 420px wide: inside the frame, every row on top",
    fm.inside && fm.everyRowOnTop,
    fm as unknown as Record<string, unknown>,
  );

  await Deno.writeTextFile(
    EVIDENCE + "report.json",
    JSON.stringify(
      { cells: CELLS, pageUrl: pageUrl.at, port: PORT, session: id, loombot: CLEAN.slice(-40) },
      null,
      2,
    ) + "\n",
  );
} catch (e) {
  // WHAT THE PAGE WAS, kept: a rig that only says "timed out" hides the one fact that explains it.
  let where: Record<string, unknown> = {};
  try {
    where = await evaluate<Record<string, unknown>>(
      chrome!,
      "(() => ({ url: location.href, title: document.title, rows: document.querySelectorAll('#list li.row').length, appmenu: (() => { const m = document.getElementById('appmenu'); const b = document.getElementById('appmenubtn'); return m ? { hidden: m.hidden, expanded: b && b.getAttribute('aria-expanded'), html: m.outerHTML.slice(0, 600) } : null; })(), text: document.body.innerText.slice(0, 240) }))()",
    );
    await screenshot(chrome!, EVIDENCE + "failure.png");
  } catch { /* no browser left */ }
  cell("!", "the run did not finish: " + (e instanceof Error ? e.message : String(e)), false, {
    loombot: CLEAN.slice(-14),
    page: where,
  });
  await Deno.writeTextFile(
    EVIDENCE + "report.json",
    JSON.stringify({ cells: CELLS, loombot: CLEAN.slice(-40) }, null, 2) + "\n",
  );
} finally {
  try {
    await loombotIn?.write(new TextEncoder().encode("\u0003"));
  } catch { /* gone */ }
  try {
    await loombot?.status;
  } catch { /* gone */ }
  try {
    loombot?.kill("SIGTERM");
  } catch { /* gone */ }
  cloud.stop();
  await chrome?.stop();
  await chrome?.removeProfile().catch(() => false);
}

const failed = CELLS.filter((c) => !c.ok);
console.log(
  "[menu-check] " + (CELLS.length - failed.length) + "/" + CELLS.length +
    " cells ok; evidence in " + EVIDENCE,
);
judged(CELLS.length);
// A RUN THAT JUDGED NO CELL HELD NOTHING: zero cells is a failure, not a pass.
if (CELLS.length === 0) {
  console.error("[menu-check] FAILED: no cell was measured");
  Deno.exit(1);
}
if (failed.length > 0) {
  console.error("[menu-check] FAILED: " + failed.map((c) => c.n).join(", "));
  Deno.exit(1);
}
