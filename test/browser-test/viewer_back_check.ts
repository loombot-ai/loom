// ── THE OWNER'S WALK: A FOLDER, A FILE, THE CRUMB, AND THE MENU'S BACK (card t20261108-081151-a766) ──
//
// After the stacking fix (e9dbdbf, card 8b14) the MENU became reachable and Back still does not move: the
// owner read "going back…" in `#status` for a minute while nothing happened, with the crumb reading
// "loom / loom" and no view change.
//
// THE LANE THAT CLOSED 8b14 MEASURED A DIFFERENT WALK (`viewer_menu_check.ts` cell C: a markdown file ->
// crumb -> Back, over three files reached by LINK). The owner's walk is the one a person makes in a folder:
//
//     open a folder -> open a file in it -> press the crumb back to the folder -> press the menu's Back
//
// and this rig measures THAT, in real Chrome, at 390x844 and 1280x800, TOP-LEVEL and inside loombot's own
// sandboxed panel frame (the panel is where the owner reads, and a frame's history is not a page's).
//
// WHAT IT RECORDS AT EVERY STEP, because the card asks for these numbers rather than for an opinion:
//
//     past        the page's own stack — read with the DEBUGGER from the scope of `draw` and `walked`
//                 themselves, because it is a module-scope binding no page expression can see
//     history.length, history.state.loomView at the entry the document is on, and every
//                 pushState/replaceState/back/popstate the document made, in order (a recorder installed
//                 before the first byte of any document loads)
//     #status, #title, the crumb, and whether the Back row can act
//
// AND THE FOUR PAIRS THE CARD NAMES, in one linear run: file -> its folder, folder -> file, folder ->
// parent, then the landing (where a Back must do nothing and SAY nothing), then the same walk with a SAVE
// in it — a Save must not add a history entry.
//
// The workspace's basename is "loom" and it holds a folder called "loom" holding "cli", because that
// reproduces the owner's own crumb ("loom / loom / cli") exactly.
import {
  type Chrome,
  evaluate,
  freePort,
  launchChrome,
  navigate,
  press,
  pressSelector,
  screenshot,
  until,
} from "./cdp.ts";

const DENO = Deno.execPath();
/** THE APPS MENU IS OPEN: not `hidden` (client/conversation.js setAppMenu), with an app's tab painted in it. */
const APPS_MENU_OPEN =
  "(() => { const m = document.getElementById('appmenu'); const t = m && m.querySelector('.tab');" +
  " return !!t && !m.hidden && t.getBoundingClientRect().width > 0; })()";
const REPO = decodeURIComponent(new URL("../..", import.meta.url).pathname);
const VIEWER_MCP = REPO + "loom/library/file-viewer/viewer_mcp.ts";

const arg = (n: string): string | undefined => {
  const i = Deno.args.indexOf(n);
  return i < 0 ? undefined : Deno.args[i + 1];
};

/** THE SAME FLAG WRITTEN `--only=f`, which is how a shell says it in one word. */
const flag = (n: string): string | undefined =>
  Deno.args.map((a) => (a.startsWith(n + "=") ? a.slice(n.length + 1) : undefined)).find((v) =>
    v !== undefined
  ) ?? arg(n);

const RIG = arg("--rig") ?? await Deno.makeTempDir({ prefix: "viewer-back-" });
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const WS = RIG + "/ws/loom";
const EVRAW = arg("--evidence") ??
  decodeURIComponent(new URL("./evidence-menu-back/", import.meta.url).pathname);
const EVIDENCE = EVRAW.endsWith("/") ? EVRAW : EVRAW + "/";
const PORT = Number(arg("--port") ?? freePort());
const BASE = "http://127.0.0.1:" + PORT;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function makeWorkspace(): Promise<void> {
  await Deno.mkdir(WS + "/loom/cli", { recursive: true });
  await Deno.mkdir(WS + "/loom/deep", { recursive: true });
  await Deno.mkdir(WS + "/empty", { recursive: true });
  await Deno.writeTextFile(WS + "/root.md", "# root\n\nA file at the workspace root.\n");
  await Deno.writeTextFile(WS + "/loom/cli/keep.md", "# keep\n\nA file two folders down.\n");
  await Deno.writeTextFile(WS + "/loom/deep/deep.md", "# deep\n\nAnother file.\n");
}

// ── the canned model: a `repl_run` per MARKER, each starting the REAL viewer and showing one path ──────
//
// **THE TURN IS PICKED BY WHAT THE PERSON SAID, NOT BY A REQUEST COUNT** (card t20261111): the rig runs TWO
// sessions — the second is the owner's "刚打开app", whose viewer is a NEW LIFE with an EMPTY `drawn` map
// while the browser's localStorage still holds the first session's file — and a counter would be a guess
// about every other call loom might make (a title, a compaction) against this one server. So each session's
// text carries a marker and the body is searched for it: a request carrying neither is answered with words,
// which is what every older rig turn did.
const TURNS: Array<{ marker: string; code: string; times?: number }> = [];
/** WHICH MARKER EACH MODEL REQUEST MATCHED, in order — the proof of which turn ran where. */
const TURN_LOG: Array<{ k: number; marker: string; bytes: number }> = [];
function startCannedModel(turns: Array<{ marker: string; code: string; times?: number }>): {
  port: number;
  stop: () => void;
} {
  TURNS.push(...turns);
  let n = 0;
  /**
   * **ONE `repl_run` PER MARKER, AND THEN WORDS** — because a model that answers EVERY request with the same
   * tool call never lets the turn end: measured 2026-11-11, the first `MARK_A` turn made 500+ requests, ran
   * `startWorker.mcp` over and over (each one replacing the app the cells were measuring), and the panel's
   * frame had no title when the next cell looked. The word answer is what the older rig gave to every
   * request after its first, and it is what ends a turn.
   */
  const used = new Map<string, number>();
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    const text = await req.text();
    const k = ++n;
    const turn = TURNS.find((x) =>
      text.includes(x.marker) && (used.get(x.marker) ?? 0) < (x.times ?? 1)
    );
    if (turn) used.set(turn.marker, (used.get(turn.marker) ?? 0) + 1);
    const code = turn?.code ?? "";
    TURN_LOG.push({ k, marker: turn?.marker ?? "", bytes: text.length });
    const base = {
      id: "chatcmpl-vbc-" + k,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: "rig-canned",
    };
    const chunks: unknown[] = turn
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
                id: "call_vbc_1",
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

// ── loombot's own words: RAW is read and never kept, CLEAN has the pairing code masked ───────────────────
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
      throw new Error("waited " + why + "; last:\n  " + CLEAN.slice(-12).join("\n  "));
    }
    await sleep(100);
  }
}

// ── the cells ─────────────────────────────────────────────────────────────────────────────────────────
const CELLS: Array<{ n: string; what: string; ok: boolean; evidence: Record<string, unknown> }> =
  [];
/**
 * WHICH GROUPS TO RUN: `--only=f` runs the fresh-open and stale-entry cells alone (they need nothing the
 * earlier cells build — the app is already on `keep.md` — and a full run is a quarter of an hour). The
 * report always names the cells that ran; the default is every one of them.
 */
const ONLY = (flag("--only") ?? "").toLowerCase();
const want = (k: string): boolean => ONLY === "" || ONLY.includes(k);
function cell(n: string, what: string, ok: boolean, evidence: Record<string, unknown>): void {
  CELLS.push({ n, what, ok, evidence });
  console.log(
    "[back-check] " + (ok ? "ok   " : "FAIL ") + n + " " + what + " " +
      JSON.stringify(evidence).slice(0, 900),
  );
}

/** ONE STEP OF THE TABLE: what the page was at, after a press. */
interface Step {
  step: string;
  title: string;
  crumb: string[];
  status: string;
  back: string;
  rows: number;
  len: number;
  state: string;
  draws: number;
  past: string[];
  /** How many entries this document believes the browser took, and how many paths it named itself. */
  walkable: number;
  named: string[];
  viewMarked?: string | null;
  landingMarked?: boolean | null;
  returningTo?: string | null;
  /** Whether what is on screen came out of the kept read, and how many draws this document has made. */
  memory?: boolean | null;
  drawsInDocument?: number | null;
  /** THE PAGE'S OWN PROBE, whole: `loomViewer.history()` — see `Hist`. */
  probe?: Record<string, unknown> | null;
}

/**
 * **`past`, `walkable` AND `named`, FROM THE PAGE'S OWN SCOPE — AND NOT THROUGH THE DEBUGGER** (measured
 * 2026-11-11, and it cost a whole baseline run: every `past` in the previous evidence was `[]`).
 *
 * This rig used to set two breakpoints at `src/app.js` line numbers and evaluate on the paused call frame.
 * The page the browser gets is `assets/app.js`, which the build MINIFIES TO ONE LINE (`deno task build`),
 * so `Debugger.setBreakpointByUrl` for lines 1231/1616 resolved against nothing: `captures` was 0 over a
 * run of 51 steps, `watcher.last()` was null, and the column read `past: []` at every step — a number that
 * agrees with any story, including the wrong one.
 *
 * The page already offers a probe for a real browser (`globalThis.loomViewer`, `src/app.js`): it read
 * `state()` and `lastSave()` long before this, and `history()` is the same scope read on purpose. It is
 * ONE object of plain data, so it crosses the CDP boundary without a debugger and without a paused page.
 */
interface Hist {
  past: string[];
  walkable: number;
  named: string[];
  viewMarked: string;
  landingMarked: boolean;
  returningTo: string;
  historyWorks: boolean;
  memory: boolean;
  len: number;
  state: unknown;
  here: string;
  backDisabled: boolean;
  kept: boolean;
  draws: number;
}

/** THE PAGE'S OWN WALK, as `loomViewer.history()` answers it. Null on a document that has no app.js yet. */
async function hist(w: Where): Promise<Hist | null> {
  try {
    return await w.inDoc<Hist | null>(
      "return w.loomViewer && typeof w.loomViewer.history === 'function' ? w.loomViewer.history() : null;",
    );
  } catch {
    return null;
  }
}

/**
 * A RECORDER OF WHAT THIS PAGE ASKED ITS APP, installed by a cell in the moment before its press: the
 * app's own `ask()` reaches either `loomApp.fetch` (loombot splices it into every app page it serves) or
 * the page's `fetch`, and both are wrapped HERE — after the page has booted, which is why this is not part
 * of `RECORDER`: a splice that lands after a document-start patch would keep the original function in
 * `loomApp` and the recorder would see nothing at all.
 */
interface Asked {
  url: string;
  body: string;
  answer: string;
}

/** Wrap `fetch` and `loomApp.fetch` in this realm; answers are read off a CLONE so the page still reads
    the one it asked for. Returns which of the two were actually wrapped. */
async function hookRequests(w: Where): Promise<Record<string, boolean>> {
  return await w.inDoc<Record<string, boolean>>(
    "const h = w.__asked = [];" +
      " const rec = (orig, self) => async (u, init) => {" +
      '   const body = (() => { try { return String((init && init.body) || ""); } catch (e) { return ""; } })();' +
      "   const res = await orig.call(self, u, init);" +
      '   let answer = ""; try { answer = await res.clone().text(); } catch (e) { answer = "<unreadable>"; }' +
      "   h.push({ url: String(u), body: body, answer: answer.slice(0, 400) }); return res; };" +
      " const out = { fetch: false, loomApp: false };" +
      " try { w.fetch = rec(w.fetch, w); out.fetch = true; } catch (e) {}" +
      " try { if (w.loomApp && typeof w.loomApp.fetch === 'function') {" +
      "   w.loomApp.fetch = rec(w.loomApp.fetch, w.loomApp); out.loomApp = true; } } catch (e) {}" +
      " return out;",
  );
}

/** EVERY REQUEST THE PAGE MADE SINCE `hookRequests`, with the app's own answer to each. */
async function asked(w: Where): Promise<Asked[]> {
  try {
    return await w.inDoc<Asked[]>("return (w.__asked || []).slice();");
  } catch {
    return [];
  }
}

/** The recorder: installed in EVERY document before its first byte, so nothing this page does is missed. */
const RECORDER = [
  "(() => {",
  "  const h = window.__hv = [];",
  "  for (const m of ['pushState', 'replaceState']) {",
  "    const f = window.history[m].bind(window.history);",
  "    window.history[m] = (...a) => { h.push([m, a[0]]); return f(...a); };",
  "  }",
  "  const b = window.history.back.bind(window.history);",
  "  window.history.back = () => { h.push(['back']); return b(); };",
  "  window.addEventListener('popstate', (e) => h.push(['popstate', e.state]));",
  "})();",
].join("\n");

// ── WHERE THE WALK IS HAPPENING: the page's own document, or loombot's sandboxed frame inside it ────────
interface Where {
  docExpr: string;
  winExpr: string;
  inDoc: <T>(code: string) => Promise<T>;
  tap: (sel: string, text?: string, first?: boolean) => Promise<void>;
  state: (path: string) => Promise<boolean>;
}

function whereFor(view: Chrome, inFrame: boolean): Where {
  const docExpr = inFrame ? "document.querySelector('iframe').contentDocument" : "document";
  const winExpr = inFrame ? "document.querySelector('iframe').contentWindow" : "window";
  const inDoc = async <T>(code: string): Promise<T> => {
    try {
      return await evaluate<T>(
        view,
        "(() => { const d = " + docExpr + "; const w = " + winExpr + "; " + code + " })()",
      );
    } catch (e) {
      // WHICH EXPRESSION, because "a null textContent" names the method and not the read that found it.
      throw new Error(
        "a read in the " + (inFrame ? "frame" : "page") + " threw: " +
          (e instanceof Error ? e.message : String(e)) + " :: " + code.slice(0, 200),
      );
    }
  };
  const tap = async (sel: string, text?: string, first?: boolean) => {
    const pick = text === undefined
      ? (first ? "const el = all[0];" : "const el = all[all.length - 1];")
      : "const el = all.find((e) => e.textContent.trim().startsWith(" + JSON.stringify(text) +
        "));";
    const box = await inDoc<{ x: number; y: number; w: number; h: number } | null>(
      "const all = [...d.querySelectorAll(" + JSON.stringify(sel) + ")]; " + pick +
        " if (!el) return null; const r = el.getBoundingClientRect();" +
        " return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };",
    );
    // A ROW INSIDE A CLOSED MENU HAS NO BOX AT ALL, and its centre is (0,0) — a press there lands on the
    // PANEL's top-left corner, which navigates the panel and takes the frame away (measured: the walk's last
    // step did exactly that and every later read found no document).
    if (box && (box.w === 0 || box.h === 0)) {
      throw new Error(
        sel + " has no box in the " + (inFrame ? "frame" : "page") + " — it is not on screen",
      );
    }
    if (!box) {
      throw new Error(
        "nothing matches " + sel + (text ? " starting " + text : "") + " in " +
          (inFrame ? "the frame" : "the page"),
      );
    }
    const o = inFrame
      ? await evaluate<{ x: number; y: number }>(
        view,
        "(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()",
      )
      : { x: 0, y: 0 };
    await press(view, o.x + box.x, o.y + box.y);
    await sleep(120);
  };
  const state = async (path: string) =>
    await until<boolean>(
      view,
      "(() => { const s = " + winExpr + ".history.state; return !!s && s.loomView === " +
        JSON.stringify(path) + "; })()",
      { what: "the view " + path, timeoutMs: 20_000 },
    ) === true;
  return { docExpr, winExpr, inDoc, tap, state };
}

/**
 * BRING THE APP BACK TO ITS ROOT LISTING BEFORE A WALK. The app keeps ONE `current`, so a cell that assumed
 * the walk starts where the agent's `show` put it walked on from wherever the PREVIOUS cell stopped: measured
 * 2026-11-08, the panel frame opened on the folder the top-level walk had frozen it at, and the rig's first
 * press found no "loom/" row. The reset is a PRESS on the crumb's first segment — the move a person makes —
 * and not a rig back door.
 */
async function goRoot(view: Chrome, w: Where) {
  await waitDrawn(view, w);
  for (let i = 0; i < 5; i++) {
    const at = await w.inDoc<string>(
      "const s = w.history.state; return s && typeof s.loomView === 'string' ? s.loomView : '';",
    );
    // THE ROOT'S OWN SEGMENT IS INERT, so a root listing has no button to press and the walk is already
    // where it wants to be: the listing is the answer, whatever its history entry says.
    const has = await w.inDoc<boolean>("return d.querySelectorAll('#crumb button').length > 0;");
    if (at === WS || !has) return;
    await w.tap("#crumb button", undefined, true).catch(() => {});
    await until<boolean>(
      view,
      "(() => { const s = " + w.winExpr + ".history.state; return !!(s && s.loomView === " +
        JSON.stringify(WS) + "); })()",
      { what: "the root listing", timeoutMs: 8_000 },
    ).catch(() => false);
    await sleep(300);
  }
}

const STEPS: Step[] = [];

/**
 * THE APP'S OWN FIRST FRAME, not memory repainting itself: a page that arrives with a KEPT READ in
 * localStorage draws it at once (`draw(d, kept)`), so rows and a title appear before ANY frame from the
 * app has landed — measured 2026-11-08, a probe taken on that page read `history.state` as null and called
 * it the landing. The page's own probe carries the same fact in `kept`/`memory`/`draws`, which is a
 * reading rather than a paused call frame.
 */
async function waitForFrame(w: Where, ms = 30_000): Promise<Hist | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const h = await hist(w);
    if (h && h.kept === false && h.draws > 0) return h;
    await sleep(150);
  }
  return null;
}

/**
 * A DOCUMENT THAT IS ACTUALLY DRAWN. The panel REPLACES its app frame's document (a page switch, a reload of
 * an open frame), and an expression run against the new one a moment too early finds no `#title` at all —
 * measured here as a rig crash that read like a page failure.
 */
async function waitDrawn(_view: Chrome, w: Where, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (
        await w.inDoc<boolean>("return !!d.getElementById('title') && !!d.getElementById('crumb');")
      ) return true;
    } catch { /* the document went between the two reads */ }
    await sleep(150);
  }
  return false;
}

/** THE PROBE: what a person reads off the screen, plus the window's own record and the page's stack. */
async function probe(view: Chrome, w: Where, name: string): Promise<Step> {
  await waitDrawn(view, w);
  const read = <T>(code: string) => w.inDoc<T>(code);
  const got = async () =>
    await read<{
      title: string;
      crumb: string[];
      status: string;
      back: string;
      rows: number;
      len: number;
      state: string;
    }>(
      "const st = w.history && w.history.state; const c = d.getElementById('crumb');" +
        " const segs = c ? [...c.querySelectorAll('button, span.here')].map((e) => e.textContent.trim()) : [];" +
        " return { title: d.getElementById('title').textContent, crumb: segs," +
        " status: d.getElementById('status').textContent," +
        " back: d.getElementById('back').disabled ? 'disabled' : 'enabled'," +
        " rows: d.querySelectorAll('#list li.row').length," +
        " len: w.history.length," +
        " state: st && typeof st.loomView === 'string' ? st.loomView : JSON.stringify(st) };",
    );

  let landing: Awaited<ReturnType<typeof got>> | null = null;
  for (let i = 0; i < 3 && landing === null; i++) {
    try {
      landing = await got();
    } catch {
      await waitDrawn(view, w);
    }
  }
  if (landing === null) {
    throw new Error("the " + name + " step could not be read: the document kept going");
  }
  const readOut = landing;
  // THE PAGE'S OWN SCOPE, not the debugger (see `Hist`): one object, read in the same realm the press
  // happens in — the frame's window in the frame cells, the document's in the top-level ones.
  const h = await hist(w);
  const s: Step = {
    step: name,
    ...readOut,
    draws: h?.draws ?? 0,
    past: h?.past ?? [],
    walkable: h?.walkable ?? 0,
    named: h?.named ?? [],
    viewMarked: h?.viewMarked ?? null,
    landingMarked: h?.landingMarked ?? null,
    returningTo: h?.returningTo ?? null,
    memory: h?.memory ?? null,
    drawsInDocument: h?.draws ?? null,
    probe: h ? { ...h } : null,
  };
  STEPS.push(s);
  console.log(
    "[back-check]   " + JSON.stringify({
      step: s.step,
      view: s.state.split("/ws/loom")[1] ?? s.state,
      past: s.past.map((p) => p.split("/ws/loom")[1] ?? p),
      walkable: s.walkable,
      named: s.named.map((p) => p.split("/ws/loom")[1] ?? p),
      memory: s.memory,
      len: s.len,
      back: s.back,
      status: s.status,
      draws: s.draws,
    }),
  );
  return s;
}

async function historyLog(_view: Chrome, w: Where): Promise<string[]> {
  return await w.inDoc<string[]>(
    "return (w.__hv || []).map((x) => Array.isArray(x)" +
      " ? x.map((y) => (y && typeof y === 'object' ? JSON.stringify(y) : String(y))).join(' ')" +
      " : String(x));",
  );
}

const short = (s: string) => s.split("/ws/loom")[1] ?? s;

/**
 * THE OWNER'S WALK, and the four pairs behind it, in ONE linear run:
 *
 *     root listing -> loom -> loom/cli -> keep.md -> crumb back to cli -> Back x4
 *
 * A Back from the FILE goes to the folder it sits in (file -> its folder), the Back from that folder goes
 * to the FILE that was open before it (folder -> file — the owner's press), and the two after it walk up
 * the chain (folder -> parent). The last Back lands on the landing and the press after it must do nothing
 * and SAY nothing: a row that cannot move must not claim it is going.
 */
async function walkOwner(
  view: Chrome,
  inFrame: boolean,
  tag: string,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, inFrame);
  const steps: Step[] = [];
  const at = async (name: string) => void steps.push(await probe(view, w, name));
  const untilState = async (what: string) => {
    await w.state(what);
    await sleep(300);
  };
  const openMenu = async () => {
    // A CLOSED MENU MUST NOT BE TAPPED SHUT: the summary is a toggle, so pressing it twice closes it, and a
    // row inside a closed menu has NO BOX — its centre is (0,0), which is a press on the panel's own corner.
    if (await w.inDoc<boolean>("return d.getElementById('menu').open;")) return;
    await w.tap("#menu > summary");
    await until<boolean>(
      view,
      "(() => { const d = " + w.docExpr + "; return d.getElementById('menu').open; })()",
      { what: "the menu", timeoutMs: 10_000 },
    );
  };

  await goRoot(view, w);
  await at("0 landing: the root listing");
  await w.tap("#list li.row", "loom/");
  await untilState(WS + "/loom");
  await at("1 opened the folder loom");
  await w.tap("#list li.row", "cli/");
  await untilState(WS + "/loom/cli");
  await at("2 opened the folder loom/cli");
  await w.tap("#list li.row", "keep.md");
  await untilState(WS + "/loom/cli/keep.md");
  await at("3 opened the file keep.md");
  await w.tap("#crumb button");
  await untilState(WS + "/loom/cli");
  await at("4 the crumb, back to the folder (the owner's step)");
  const backEnabled = await w.inDoc<boolean>("return !d.getElementById('back').disabled;");

  await openMenu();
  await w.tap("#back");
  await sleep(1200);
  await at("5 the menu's Back");
  const pressed = steps[steps.length - 1];

  for (let i = 1; i <= 4; i++) {
    await openMenu();
    await w.tap("#back");
    // THE LAST PRESS IS ON A DISABLED ROW, and a row that cannot act must not CHANGE anything: the longer
    // settle is what lets an answer still in flight land, so the step after it is not read as a move.
    await sleep(i === 4 ? 2500 : 900);
    await at("6." + i + " Back again");
  }
  const tail = steps.slice(6);
  const log = await historyLog(view, w);
  await screenshot(view, EVIDENCE + "walk-" + tag + ".png");

  const want = [
    WS,
    WS + "/loom",
    WS + "/loom/cli",
    WS + "/loom/cli/keep.md",
    WS + "/loom/cli",
    WS + "/loom/cli/keep.md",
    WS + "/loom/cli",
    WS + "/loom",
    WS,
    WS,
  ];
  return {
    table: steps.map((s) => ({
      step: s.step,
      view: short(s.state),
      crumb: s.crumb.join(" / "),
      past: s.past.map(short),
      len: s.len,
      back: s.back,
      status: s.status,
    })),
    historyLog: log.map((l) => l.replaceAll(WS, "WS")),
    backRowEnabledAtTheCrumb: backEnabled,
    statusAfterThePress: pressed.status,
    landedOnTheFile: pressed.state === WS + "/loom/cli/keep.md",
    tailViews: tail.map((s) => short(s.state)),
    tailStatuses: tail.map((s) => s.status),
    // THE WALK'S NINE MOVES, then the press that cannot move: its claim is the ROW's state and the ABSENCE
    // of a sentence (below), not the pixels — a frame the app still had in flight may land after it, and at
    // 390 in the panel one did (measured 2026-11-08: /loom/cli, with the row disabled and #status empty).
    everyStepWhereItShouldBe:
      steps.slice(0, 9).map((s) => s.state).join("|") === want.slice(0, 9).join("|"),
    lastRowDisabled: steps[steps.length - 1].back === "disabled",
    lastStatusEmpty: steps[steps.length - 1].status === "",
  };
}

/** A SAVE MUST NOT ADD A HISTORY ENTRY, and Back must still work after it. */
async function walkSave(
  view: Chrome,
  inFrame: boolean,
  tag: string,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, inFrame);
  const untilState = async (what: string) => {
    await w.state(what);
    await sleep(300);
  };
  await goRoot(view, w);
  await w.tap("#list li.row", "loom/");
  await untilState(WS + "/loom");
  await w.tap("#list li.row", "cli/");
  await untilState(WS + "/loom/cli");
  await w.tap("#list li.row", "keep.md");
  await untilState(WS + "/loom/cli/keep.md");
  const lenBefore = await w.inDoc<number>("return w.history.length;");
  const logBefore = await historyLog(view, w);
  await w.tap("#menu > summary");
  await w.tap("#edit");
  await sleep(600);
  await w.tap("#save");
  await sleep(1500);
  const lenAfter = await w.inDoc<number>("return w.history.length;");
  const logAfter = await historyLog(view, w);
  const said = await w.inDoc<string>("return d.getElementById('status').textContent;");
  const mode = await w.inDoc<string>(
    "return d.body.classList.contains('editing') ? 'edit' : 'view';",
  );
  await w.tap("#menu > summary");
  await w.tap("#back");
  await sleep(1200);
  const landed = await probe(view, w, tag + " after a Save, the menu's Back");
  await screenshot(view, EVIDENCE + "save-" + tag + ".png");
  return {
    lenBefore,
    lenAfter,
    logBefore: logBefore.length,
    logAfter: logAfter.length,
    saveSaid: said,
    modeAfterSave: mode,
    landedOn: short(landed.state),
    statusAfterBack: landed.status,
    ok: lenBefore === lenAfter && logAfter.length === logBefore.length && mode === "view" &&
      landed.state === WS + "/loom/cli" && !/going back/.test(landed.status),
  };
}

/**
 * THE OWNER'S OWN STATE, reached the way he reaches it: a FRAME whose document is new — the panel closed or
 * switched and opened the app again — while the app itself is still showing the FILE.
 *
 * A new document of this page paints its KEPT READ before any fetch (`paintLastRead` -> `draw(kept)`), so
 * `cur` is already the file when the app's own frame lands with the same path: `was === here`, nothing is
 * recorded, and the entry the document ARRIVED on is never stamped. The crumb press after it is then the
 * document's FIRST recorded view — which is what this cell then presses Back from.
 */
async function walkKeptInPanel(
  view: Chrome,
  tag: string,
  reopen: () => Promise<void>,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, true);
  const untilState = async (what: string) => {
    await w.state(what);
    await sleep(300);
  };
  const openMenu = async () => {
    // A CLOSED MENU MUST NOT BE TAPPED SHUT: the summary is a toggle, so opening it twice closes it and every
    // row inside then has no box to press.
    if (await w.inDoc<boolean>("return d.getElementById('menu').open;")) return;
    await w.tap("#menu > summary");
    await until<boolean>(
      view,
      "(() => { const d = " + w.docExpr + "; return d.getElementById('menu').open; })()",
      {
        what: "the menu",
        timeoutMs: 10_000,
      },
    );
  };
  await goRoot(view, w);
  await w.tap("#list li.row", "loom/");
  await untilState(WS + "/loom");
  await w.tap("#list li.row", "cli/");
  await untilState(WS + "/loom/cli");
  await w.tap("#list li.row", "keep.md");
  await untilState(WS + "/loom/cli/keep.md");
  const onFile = await probe(view, w, tag + " the file is on show, in this document");

  await reopen();
  const kept = await probe(view, w, tag + " a FRESH frame document has put memory's file back");
  const lenAtKept = await w.inDoc<number>("return w.history.length;");
  const logAtKept = await historyLog(view, w);

  await w.tap("#crumb button");
  await sleep(900);
  const atFolder = await probe(view, w, tag + " the crumb, to the folder the file sits in");
  const lenAfterCrumb = await w.inDoc<number>("return w.history.length;");
  const logAfterCrumb = await historyLog(view, w);

  await openMenu();
  await w.tap("#back");
  await sleep(1600);
  const after = await probe(view, w, tag + " the menu's Back");
  const lenAfterBack = await w.inDoc<number>("return w.history.length;");
  const log = await historyLog(view, w);
  const shortOf = (s: string) => s.split("/ws/loom")[1] ?? s;
  return {
    table: [onFile, kept, atFolder, after].map((s) => ({
      step: s.step,
      view: shortOf(s.state) === "" ? "null(no state)" : shortOf(s.state),
      past: s.past.map(shortOf),
      len: s.len,
      back: s.back,
      status: s.status,
    })),
    lenAtKept,
    lenAfterCrumb,
    lenAfterBack,
    logAtKept: logAtKept.map((l) => l.replaceAll(WS, "WS")),
    logAfterCrumb: logAfterCrumb.map((l) => l.replaceAll(WS, "WS")),
    log: log.map((l) => l.replaceAll(WS, "WS")),
    landedOnTheFile: after.state === WS + "/loom/cli/keep.md",
    statusAfterThePress: after.status,
    theSentenceSurvives: /going back/.test(after.status),
  };
}

/** THE LISTING'S OWN CLAIMS (card t20261108-084109): one path, no ".." row, at either width. */
async function listing(
  view: Chrome,
  inFrame: boolean,
  tag: string,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, inFrame);
  const untilState = async (what: string) => {
    await w.state(what);
    await sleep(300);
  };
  await goRoot(view, w);
  await w.tap("#list li.row", "loom/");
  await untilState(WS + "/loom");
  await w.tap("#list li.row", "cli/");
  await untilState(WS + "/loom/cli");
  const read = await w.inDoc<Record<string, unknown>>(
    "const c = d.getElementById('crumb');" +
      " const segs = c ? [...c.querySelectorAll('button, span.here')].map((e) => e.textContent.trim()) : [];" +
      " const head = d.getElementById('listdir');" +
      " const rows = [...d.querySelectorAll('#list li.row')];" +
      " const list = d.getElementById('list');" +
      " return { crumb: segs, pathLine: d.getElementById('path').textContent," +
      " listDirHead: head ? head.textContent : null," +
      " outside: (() => { const b = d.body.cloneNode(true); const k = b.querySelector('#crumb'); if (k) k.remove();" +
      " return b.textContent.replace(/\\s+/g, ' '); })()," +
      " upRows: rows.filter((r) => r.getAttribute('data-up') === '1').length," +
      " rowNames: rows.map((r) => r.getAttribute('data-name'))," +
      " listText: list.innerText," +
      " scrollW: d.documentElement.scrollWidth, innerW: d.defaultView.innerWidth };",
  );
  await screenshot(view, EVIDENCE + "listing-" + tag + ".png");
  // AN EMPTY FOLDER — the state where ".." was the ONLY row, and the whole listing. It is at the workspace
  // root, so the chain is walked up first: the crumb's FIRST segment is the root.
  await w.tap("#crumb button", undefined, true).catch(() => {});
  await untilState(WS);
  await w.tap("#list li.row", "empty/");
  await untilState(WS + "/empty");
  const empty = await w.inDoc<Record<string, unknown>>(
    "const c = d.getElementById('crumb');" +
      " const segs = c ? [...c.querySelectorAll('button, span.here')].map((e) => e.textContent.trim()) : [];" +
      " const rows = [...d.querySelectorAll('#list li.row')];" +
      " const head = d.getElementById('listdir');" +
      " return { crumb: segs, rows: rows.length," +
      " upRows: rows.filter((r) => r.getAttribute('data-up') === '1').length," +
      " listDirHead: head ? head.textContent : null," +
      " listText: d.getElementById('list').innerText };",
  );
  await screenshot(view, EVIDENCE + "listing-empty-" + tag + ".png");
  return { ...read, empty };
}

/** A fast series of snapshots of a FRESH document, so a memory paint that lives 200 ms is not missed. */
async function sampleFresh(w: Where, ms = 1500): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      out.push(
        await w.inDoc<Record<string, unknown>>(
          "const t = d.getElementById('title');" +
            " const b = d.getElementById('back');" +
            " const j = w.loomViewer && w.loomViewer.history ? w.loomViewer.history() : null;" +
            " return { title: t ? t.textContent : null, back: b ? !!b.disabled : null," +
            " len: w.history.length," +
            " state: w.history.state && w.history.state.loomView ? w.history.state.loomView : null," +
            " kept: j ? j.kept : null, memory: j ? j.memory : null, past: j ? j.past : null };",
        ),
      );
    } catch { /* the document went between the two reads */ }
    await sleep(30);
  }
  return out;
}

/** THE MENU OPENED, so the Back row has a box (a closed menu's rows sit at (0,0)). */
async function openMenuOf(view: Chrome, w: Where): Promise<boolean> {
  if (await w.inDoc<boolean>("return !!d.getElementById('menu').open;")) return true;
  await w.tap("#menu > summary");
  return await until<boolean>(
    view,
    "(() => { const d = " + w.docExpr + "; return d.getElementById('menu').open; })()",
    { what: "the menu", timeoutMs: 10_000 },
  );
}

/**
 * **THE OWNER'S FRESH OPEN, END TO END: TWO APP LIVES, ONE SESSION, ONE BROWSER** (card t20261111 —
 * "刚打开app没有上一个页面的时候back应该是灰色。现在可以点，显示的是refused: this path is not one the viewer
 * showed you").
 *
 * THE STATE IS REACHED THE WAY HE REACHES IT, not constructed. A read is kept under `app:<the URL's /session/
 * segment>:viewer:read` — THE SESSION, not the app life — so:
 *
 *   1. the app is walked to a FILE in this document, and `keepRead` writes it (memory = keep.md);
 *   2. the browser is parked on the session page and the app is RESTARTED through the composer — a second
 *      message in the SAME session, `stopWorker` + `startWorker.mcp` + `show(".")`: a NEW LIFE with an EMPTY
 *      `drawn` map, `current` = the workspace root — while NO app document is open, so nothing draws the
 *      root and memory is not overwritten (`restart` proves memory still holds the file);
 *   3. a FRESH document of that app paints memory's FILE before the app answers, and the new life's own
 *      frame then arrives with the ROOT — a document that never went anywhere, holding a view it never
 *      showed. At HEAD that pair is `past.length` 1 with the row ENABLED, and the press asks the new life
 *      for the old life's file: `drawn` has never held it, which is the refusal he read.
 *
 * WHAT IS ASSERTED IS WHAT HE READ OFF THE SCREEN: the row is DISABLED, `past` is empty, and a press asks
 * its app for NOTHING — no `open_path`, no "refused:" in `#status`, the view unmoved.
 */
async function freshOpen(
  view: Chrome,
  inFrame: boolean,
  tag: string,
  openDoc: () => Promise<void>,
  restart: () => Promise<{ kept: string | null; diag: Record<string, unknown> }>,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, inFrame);
  // 1. A FILE ON SHOW IN THIS LIFE, DRAWN IN THIS DOCUMENT: that is what memory keeps.
  await openDoc();
  await goRoot(view, w);
  await w.tap("#list li.row", "loom/");
  await sleep(500);
  await w.tap("#list li.row", "cli/");
  await sleep(500);
  await w.tap("#list li.row", "keep.md");
  await sleep(1500);
  const drewTheFile = await w.inDoc<string>("return d.getElementById('title').textContent;");
  // 2. THE NEW LIFE, WITH NO APP DOCUMENT OPEN. `restart` parks the browser, sends the turn and reads the
  //    kept record back from that same origin, so `keptAfterRestart` is memory — not the app's current.
  const turned = await restart();
  const keptAfterRestart = turned.kept;
  // 3. THE FRESH DOCUMENT OF THE NEW LIFE.
  await openDoc();
  const samples = await sampleFresh(w, 1500);
  await waitForFrame(w);
  await sleep(600);
  const landing = await probe(view, w, tag + " a FRESH document of the new app life");
  await openMenuOf(view, w);
  const hooked = await hookRequests(w);
  const enabledBefore = await w.inDoc<boolean>("return !d.getElementById('back').disabled;");
  await w.tap("#back");
  await sleep(1800);
  const after = await probe(view, w, tag + " after the Back press");
  const requests = await asked(w);
  await screenshot(view, EVIDENCE + "fresh-" + tag + ".png");
  const shortOf = (s: string) => (s ? s.split("/ws/loom")[1] ?? s : "");
  const opened = requests.filter((r) => /open_path/.test(r.body));
  // THE MEMORY PAINT ITSELF: the first snapshot that had a title, and what the arrival entry was named
  // then — a null state is the healthy fresh document, memory's path is the defect's first half.
  const painted = samples.find((s) => s.title) ?? null;
  return {
    drewTheFile,
    keptAfterRestart: keptAfterRestart ? shortOf(keptAfterRestart) : null,
    restartTurn: turned.diag,
    memoryPainted: painted ? shortOf(String(painted.title)) : null,
    stateWhileMemoryWasOnScreen: painted && painted.state ? shortOf(String(painted.state)) : null,
    backWhileMemoryWasOnScreen: painted ? painted.back : null,
    samples: samples.length,
    landing: {
      view: shortOf(landing.state),
      past: landing.past.map(shortOf),
      walkable: landing.walkable,
      named: landing.named.map(shortOf),
      len: landing.len,
      back: landing.back,
      status: landing.status,
      memory: landing.memory,
    },
    enabledBefore,
    hooked,
    after: {
      view: shortOf(after.state),
      past: after.past.map(shortOf),
      len: after.len,
      back: after.back,
      status: after.status,
    },
    requests: requests.map((r) => ({
      event: (() => {
        const m = /"event":"([^"]+)"/.exec(r.body);
        return m ? m[1] : "";
      })(),
      body: r.body.slice(0, 240),
      answer: r.answer.slice(0, 240),
    })),
    openPathAsked: opened.length,
    refusedSaid: /refused/i.test(after.status),
    ok: turned.diag.restarted === true && (hooked.fetch === true || hooked.loomApp === true) &&
      landing.back === "disabled" &&
      landing.past.length === 0 && enabledBefore === false && opened.length === 0 &&
      !/refused/i.test(after.status) && after.state === landing.state &&
      !/going back/.test(after.status),
  };
}
/**
 * **A POPSTATE NAMING A VIEW THIS DOCUMENT NEVER SHOWED** (card t20261111, defect b).
 *
 * The browser's entries OUTLIVE a document at the same address — a reload keeps its own entry's `state` —
 * so a traversal can hand this page a `loomView` from the document it replaced. The rig makes that entry
 * with the page's own ability (`history.pushState`), names a REAL file this app life never drew, walks back
 * off it and FORWARD into it: the popstate the page then gets is the real shape, and before the fix its
 * answer is the sentence the owner read ("refused: this path is not one the viewer showed you").
 */
async function staleEntry(
  view: Chrome,
  inFrame: boolean,
  tag: string,
  openDoc: () => Promise<void>,
  stale: string,
): Promise<Record<string, unknown>> {
  const w = whereFor(view, inFrame);
  await openDoc();
  await waitForFrame(w);
  await sleep(700);
  const before = await probe(view, w, tag + " before the stale entry");
  const hooked = await hookRequests(w);
  await w.inDoc<boolean>(
    "w.history.pushState({ loomView: " + JSON.stringify(stale) + " }, ''); return true;",
  );
  await w.inDoc<boolean>("w.history.back(); return true;");
  await sleep(700);
  await w.inDoc<boolean>("w.history.forward(); return true;");
  await sleep(1800);
  const after = await probe(view, w, tag + " after a popstate naming a view it never showed");
  const requests = await asked(w);
  await screenshot(view, EVIDENCE + "stale-" + tag + ".png");
  const opened = requests.filter((r) => /open_path/.test(r.body));
  const shortOf = (s: string) => (s ? s.split("/ws/loom")[1] ?? s : "");
  return {
    stale: shortOf(stale),
    hooked,
    before: { view: shortOf(before.state), back: before.back, len: before.len },
    after: {
      view: shortOf(after.state),
      past: after.past.map(shortOf),
      len: after.len,
      back: after.back,
      status: after.status,
    },
    openPathAsked: opened.length,
    askedBody: opened.map((r) => r.body.slice(0, 220)),
    refusedSaid: /refused/i.test(after.status),
    theSentence: after.status.slice(0, 240),
    titleBefore: before.title,
    titleAfter: after.title,
    drawsBefore: before.draws,
    drawsAfter: after.draws,
    // **THE ENTRY IS LEFT AS IT STANDS** — restated 2026-12-17. This claim used to be `after.state ===
    // before.state`: the page renamed the stale entry to the view on screen with replaceState. 5ca22cae
    // (2026-11-18, card t20261118, src/app.js `walked`) removed that write ON PURPOSE — it destroyed the only
    // record of a view this app life had drawn — so the same claim against the current design is: the entry
    // still names what it was pushed with, AND nothing on the screen moved (title, crumb, rows, the page's
    // own stack and draw count), AND nothing was asked or said.
    entryKept: after.state === stale,
    ok: (hooked.fetch === true || hooked.loomApp === true) && opened.length === 0 &&
      !/refused/i.test(after.status) && after.state === stale && after.status === "" &&
      after.title === before.title &&
      JSON.stringify(after.crumb) === JSON.stringify(before.crumb) &&
      after.rows === before.rows && after.draws === before.draws &&
      JSON.stringify(after.past) === JSON.stringify(before.past),
  };
}

/**
 * HOW MANY APP LIVES THIS RUN HAS STARTED — counted from the WORKER'S OWN STDERR.
 *
 * A WORKER'S STDOUT IS NOT LOOMBOT'S PTY: `stopWorker` + `startWorker.mcp` prints nothing on the pty this rig
 * reads (`RAW`), so waiting for a sentence there hangs instead of failing. loom keeps every worker's output at
 * `<workdir>/.loom/sessions/<session>/run-<run>/root/mcp/<name>/stderr`, one file per worker, and each app life
 * writes exactly one `viewer up: ... pid=<n>` line as it starts. Measured 2026-11-11: the count is the number
 * of lives, so a restart is one more line and nothing else in that folder has to be believed.
 */
async function viewerUpCount(work: string): Promise<number> {
  let n = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6) return;
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory) {
        await walk(dir + "/" + e.name, depth + 1);
      } else if (e.name === "stderr") {
        const text = await Deno.readTextFile(dir + "/" + e.name).catch(() => "");
        n += (text.match(/viewer up: /g) ?? []).length;
      }
    }
  };
  await walk(work + "/.loom/sessions", 0);
  return n;
}
// ── the run ──────────────────────────────────────────────────────────────────────────────────────────
await makeWorkspace();
await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

// ── THE TWO APP LIVES THE FRESH-OPEN CELL NEEDS (see `freshOpen`) ─────────────────────────────────────
//
// THE OWNER'S "刚打开app": the app was showing a FILE, then it was RESTARTED in the same session (a new life:
// an EMPTY `drawn` map, `current` = whatever the agent last showed) while the browser was not looking. The
// key a read is kept under is `app:<the URL's /session/ segment>:viewer:read` — the SESSION, not the app life —
// so memory survives the restart and paints a file the new life has never drawn. That is the pair that
// produced his refusal, and `MARK_C` is the turn that makes it: a second message in the SAME session.
const MARK_A = "RIG-TURN-A";
const MARK_C = "RIG-TURN-C";
const MARK_D = "RIG-TURN-D";
const showCode = (path: string) =>
  "const surface = await startWorker.mcp(" + JSON.stringify("viewer") + ", " +
  JSON.stringify(DENO) + ", " +
  JSON.stringify(["run", "-A", "--config", REPO + "deno.json", VIEWER_MCP, "--root", WS]) + ");\n" +
  "const shown = await workers.viewer.show({ path: " + JSON.stringify(path) + " });\nreturn shown;";
const restartCode = "const was = await stopWorker(" + JSON.stringify("viewer") + ");\n" +
  "const surface = await startWorker.mcp(" + JSON.stringify("viewer") + ", " +
  JSON.stringify(DENO) + ", " +
  JSON.stringify(["run", "-A", "--config", REPO + "deno.json", VIEWER_MCP, "--root", WS]) + ");\n" +
  'const shown = await workers.viewer.show({ path: "." });\nreturn { stopped: !!was, shown };';
const cloud = startCannedModel([
  { marker: MARK_A, code: showCode("loom/cli/keep.md") },
  { marker: MARK_C, code: restartCode },
  { marker: MARK_D, code: restartCode },
]);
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

try {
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
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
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

  const view = await launchChrome({ width: 1280, height: 900 });
  chrome = view;
  // BEFORE ANY DOCUMENT LOADS: the recorder, so no history move this page makes is missed.
  await view.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });

  await navigate(view, BASE + "/pairing");
  const codeLine = await loomSays(/phone login: code \d{6}/, "the pairing code on the pty", 40_000);
  const digits = codeLine.match(/code (\d{6})/)?.[1] ?? "";
  if (!digits) throw new Error("no six digits in: " + codeLine);
  await until(
    view,
    "(() => { const g = document.getElementById('go'); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()",
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await evaluate(
    view,
    "(() => { const el = document.getElementById('digits');" +
      " const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;" +
      " set.call(el, " + JSON.stringify(digits) + ");" +
      " el.dispatchEvent(new Event('input', { bubbles: true })); return el.value; })()",
  );
  await pressSelector(view, "#go");
  await until(view, "location.pathname === '/' && !!document.getElementById('in')", {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });
  const res = await view.cdp.send("Network.getAllCookies") as {
    result?: { cookies?: Array<{ name: string; value: string }> };
  };
  const cookie = (res.result?.cookies ?? []).map((c) => c.name + "=" + c.value).join("; ");

  /** ONE SESSION whose first turn starts a viewer; `text` carries the marker the canned model answers on. */
  const makeSession = async (text: string): Promise<string> => {
    const made = await fetch(BASE + "/apis/sessions", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const session = await made.json().catch(() => ({})) as { ok?: boolean; id?: string };
    if (!session.ok || !session.id) throw new Error("a session was refused: " + made.status);
    const sid = session.id;
    const deadline = Date.now() + 240_000;
    for (;;) {
      const r = await fetch(BASE + "/session/" + encodeURIComponent(sid) + "/apps", {
        headers: { cookie },
      });
      const apps = await r.text();
      if (apps.includes("viewer") && apps.includes('"player":true')) return sid;
      if (Date.now() > deadline) {
        throw new Error(
          "the viewer never registered. apps=" + apps + "\n" + CLEAN.slice(-20).join("\n"),
        );
      }
      await sleep(500);
    }
  };
  const id = await makeSession(MARK_A + " show me loom/cli/keep.md");
  const pageUrl = BASE + "/session/" + encodeURIComponent(id) + "/app/viewer/";
  const setWidth = async (w: number, h: number) => {
    await view.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: w,
      height: h,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await view.cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "dark" }],
    });
    await sleep(250);
  };
  // THE LANDING IS ITS OWN HISTORY ENTRY, and until the app's first frame is drawn that entry has no state
  // at all: waiting for rows alone read a page that was still repainting MEMORY (the kept read) and called
  // it the landing (measured: `history.state` was null at the first probe, so the walk's last Back landed
  // on an entry that names no view).
  /** THE PANEL, with the app frame in it: the route the owner takes (the apps menu, the tab). */
  const openPanelOf = async (sid: string) => {
    await navigate(
      view,
      BASE + "/session/" + encodeURIComponent(sid) + "?r=" + Date.now().toString(36),
    );
    // THE PANEL IS LIVE, not merely drawn: `#appmenubtn` is in the server's HTML before the module script
    // wires it, and the app's tab inside `#appmenu` is drawn by that script — so its tab is the sign a press
    // will be heard.
    await until(
      view,
      "!!document.getElementById('appmenubtn') && !!document.querySelector('#appmenu .tab')",
      {
        what: "the panel, with the app's tab in its apps menu",
        timeoutMs: 30_000,
      },
    );
    // THE APPS MENU, WITH ONE RETRY: a press that lands a pixel off the button opens nothing. OPEN is the
    // menu not `hidden` with its tab on screen: the tab is in the document while the menu is shut too, so
    // "a .tab exists" was true before any press and the press on it below landed on a 0x0 box.
    for (let attempt = 0; attempt < 2; attempt++) {
      await pressSelector(view, "#appmenubtn");
      const opened = await until<boolean>(view, APPS_MENU_OPEN, {
        what: "the apps menu",
        timeoutMs: 6_000,
      }).catch(() => false);
      if (opened) break;
    }
    await pressSelector(view, "#appmenu .tab:last-child");
    await until(
      view,
      // WHAT IS ON SHOW MAY BE A FILE AS READILY AS A LISTING — the app keeps ONE current, and the cell
      // before this one may have left a file on the screen. A frame is a title and a drawn document.
      "(() => { const f = document.querySelector('iframe'); if (!f || !f.contentDocument) return false;" +
        " const t = f.contentDocument.getElementById('title');" +
        " return !!t && t.textContent.length > 0; })()",
      { what: "the app frame's own title", timeoutMs: 35_000 },
    );
    await waitForFrame(whereFor(view, true));
    await sleep(1200);
  };
  const openPanel = () => openPanelOf(id);
  /** A FRESH DOCUMENT OF THE APP IN THIS SESSION — the query is a cache-buster, not a different app. */
  const openOf = async (sid: string) => {
    await navigate(
      view,
      BASE + "/session/" + encodeURIComponent(sid) + "/app/viewer/?r=" + Date.now().toString(36),
    );
    await sleep(1500);
    await until(
      view,
      "!!document.getElementById('title') && document.getElementById('title').textContent.length > 0",
      { what: "the landing: the app's first frame", timeoutMs: 30_000 },
    );
    await waitForFrame(whereFor(view, false));
    await sleep(400);
  };
  const open = () => openOf(id);

  if (want("a")) {
    // ── A: THE OWNER'S WALK, top-level, at both widths ────────────────────────────────────────────────
    for (const [w, h] of [[390, 844], [1280, 800]] as Array<[number, number]>) {
      await setWidth(w, h);
      await open();
      const got = await walkOwner(view, false, "top-" + w);
      cell(
        "A" + w,
        "owner's walk top-level at " + w + "x" + h +
          ": folder -> file -> crumb -> Back lands on the file, then the four pairs, and the landing's Back lies to nobody",
        got.landedOnTheFile === true && got.everyStepWhereItShouldBe === true &&
          got.lastRowDisabled === true && got.lastStatusEmpty === true,
        got,
      );
    }
  }

  if (want("b")) {
    // ── B: THE SAME WALK INSIDE LOOMBOT'S OWN PANEL FRAME ───────────────────────────────────────────────
    for (const [w, h] of [[1280, 800], [390, 844]] as Array<[number, number]>) {
      await setWidth(w, h);
      await openPanel();
      const got = await walkOwner(view, true, "panel-" + w);
      const saved = await walkSave(view, true, "panel-" + w);
      cell(
        "B" + w,
        "owner's walk inside the panel frame at " + w + "x" + h +
          ": the same four pairs, a Save that adds no history entry, and a Back at the landing that lies to nobody",
        got.landedOnTheFile === true && got.everyStepWhereItShouldBe === true &&
          saved.ok === true &&
          got.lastRowDisabled === true && got.lastStatusEmpty === true,
        { ...got, save: saved },
      );
    }
  }

  if (want("c")) {
    // ── C: THE SAVE, top-level at 1280 ────────────────────────────────────────────────────────────────
    await setWidth(1280, 800);
    await open();
    const saved = await walkSave(view, false, "top-1280");
    cell(
      "C1280",
      "a Save adds no history entry, and Back still lands on the folder",
      saved.ok === true,
      saved,
    );
  }

  if (want("e")) {
    // ── E: THE OWNER'S OWN STATE: a fresh FRAME document over a FILE, the crumb, then Back ─────────────
    for (const [w, h] of [[1280, 800], [390, 844]] as Array<[number, number]>) {
      await setWidth(w, h);
      await openPanel();
      const got = await walkKeptInPanel(view, "panel-kept-" + w, openPanel);
      cell(
        "E" + w,
        "the owner's own state at " + w + "x" + h +
          ": a fresh frame document puts memory's FILE back, the crumb goes to the folder, then Back — the previous view IS a file",
        got.landedOnTheFile === true && got.theSentenceSurvives === false,
        got,
      );
    }
  }

  if (want("d")) {
    // ── D: THE LISTING'S OWN CLAIMS, at both widths ───────────────────────────────────────────────────
    for (const [w, h] of [[390, 844], [1280, 800]] as Array<[number, number]>) {
      await setWidth(w, h);
      await open();
      const got = await listing(view, false, "top-" + w);
      const crumbPath = (got.crumb as string[]).join("/");
      const head = got.listDirHead === null ? "" : String(got.listDirHead);
      // **THE SECOND COPY WAS `#listdir`, AND 56940b00 (2026-11-08) REMOVED THE ELEMENT** — so "is the head a
      // copy of the crumb" is judged over nothing now and can never fail. Restated against the current page:
      // the folder's path, in any of the shapes it was ever printed in (the chain under the root with "/" or
      // " / ", the absolute folder), appears NOWHERE in the document outside `#crumb`.
      const segs = got.crumb as string[];
      const outside = String(got.outside ?? "");
      const copies = [segs.slice(1).join("/"), segs.join("/"), segs.join(" / "), WS + "/loom/cli"]
        .filter((s) => s !== "" && outside.includes(s));
      const dup = segs.length < 3 || copies.length > 0 ||
        (head !== "" && (crumbPath.endsWith(head) || String(got.listText ?? "").includes(head)));
      const empty = got.empty as Record<string, unknown>;
      cell(
        "D" + w,
        "a listing at " + w + "x" + h +
          " prints its path ONCE (in the crumb), offers no '..' row, and an empty folder still reads",
        dup === false && got.upRows === 0 && String(got.pathLine ?? "") === "" &&
          Number(got.scrollW ?? 0) <= Number(got.innerW ?? 0) &&
          Number(empty.rows) === 0 && Number(empty.upRows) === 0 && empty.listDirHead === null,
        { ...got, copies, outside: outside.slice(0, 200) },
      );
    }
  }

  if (want("f")) {
    // ── F: THE OWNER'S FRESH OPEN (card t20261111) ─────────────────────────────────────────────────────
    //
    // A READ IS KEPT UNDER THE SESSION (`app:<the URL's /session/ segment>:viewer:read`), so it survives the app's
    // own restart — which is the pair the owner hit. The restart is driven the way a person drives one: a
    // SECOND MESSAGE in this session, typed into the panel's composer.
    const keptKey = "app:" + id + ":viewer:read";
    /** SEND WHAT IS IN THE COMPOSER, THE WAY A PERSON DOES: set the box, then an Enter keydown on it. (A CDP
        key press goes to whatever HAS FOCUS, and the panel re-renders — measured 2026-11-11, the second
        message of a run stayed in `#in` untouched while the first one sent.) */
    const sendComposer = async (text: string): Promise<boolean> => {
      return await evaluate<boolean>(
        view,
        "(() => { const b = document.getElementById('in'); if (!b) return false;" +
          " const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(b), 'value').set;" +
          " set.call(b, " + JSON.stringify(text) + ");" +
          " b.dispatchEvent(new Event('input', { bubbles: true }));" +
          " const ev = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13," +
          "   which: 13, bubbles: true, cancelable: true });" +
          " return !b.dispatchEvent(ev); })()",
      );
    };
    /** AN APP FRAME THE PANEL RE-OPENED IS A DOCUMENT OF THE APP, and it draws whatever the app shows as soon
        as it registers — the draw that would overwrite memory and leave this cell measuring a state that is
        no longer the owner's. So frames are CLOSED before the turn (the apps menu's tab is a toggle) and
        the attempt is reported. */
    const closeFrames = async (): Promise<boolean> => {
      for (let i = 0; i < 4; i++) {
        if (!(await evaluate<boolean>(view, "!!document.querySelector('iframe')"))) return true;
        await pressSelector(view, "#appmenubtn").catch(() => {});
        const has = await until<boolean>(view, APPS_MENU_OPEN, {
          what: "the apps menu",
          timeoutMs: 4_000,
        }).catch(() => false);
        if (!has) return false;
        await pressSelector(view, "#appclose").catch(() => {});
        await sleep(600);
      }
      return await evaluate<boolean>(view, "!document.querySelector('iframe')");
    };
    /**
     * THE APP RESTARTED IN THIS SESSION, AND WHAT MEMORY STILL HOLDS AFTERWARDS.
     *
     * IT DOES NOT THROW ON A TURN THAT NEVER RAN: a rig that dies here reports nothing about WHY, and the
     * reason is always in the same three places (`TURN_LOG` — which model requests this run made and which
     * marker each matched; the panel's own record of the composer and the frames; the app-life count). So a
     * failure is EVIDENCE, and the cell above decides whether it passed.
     */
    const restartViewer = async (marker: string): Promise<
      { kept: string | null; diag: Record<string, unknown> }
    > => {
      const before = await viewerUpCount(WORK);
      const turnsBefore = TURN_LOG.length;
      await navigate(
        view,
        BASE + "/session/" + encodeURIComponent(id) + "?r=" + Date.now().toString(36),
      );
      await until(view, "!!document.getElementById('in')", {
        what: "the session's composer",
        timeoutMs: 40_000,
      });
      await sleep(1000);
      const parked = await closeFrames();
      const sent = await sendComposer(marker + " restart the viewer and show the workspace root");
      // **AND THE BROWSER LEAVES THE SESSION'S PAGE BEFORE THE TURN CAN REVEAL ANYTHING** (measured
      // 2026-11-11): a `show` registers the app with `reveal`, the panel OPENS its frame on that news, and
      // that frame is a document of the app — it draws the new life's ROOT and overwrites memory. On a page
      // of another kind (`/pairing`, same origin, no session, no frame) there is nobody to reveal to, so the
      // record stays what the old life put there, and `localStorage` is still this origin's.
      await navigate(view, BASE + "/pairing");
      const end = Date.now() + 150_000;
      let restarted = false;
      for (;;) {
        if (await viewerUpCount(WORK) > before) {
          restarted = true;
          break;
        }
        if (Date.now() > end) break;
        await sleep(500);
      }
      await sleep(1000);
      // WHAT THE PANEL HOLDS NOW, for the case the turn never reached the model.
      const page = await evaluate<Record<string, unknown>>(
        view,
        "(() => ({ inValue: (document.getElementById('in') || {}).value || \"\"," +
          " frame: !!document.querySelector('iframe')," +
          " body: document.body.innerText.slice(-300) }))()",
      ).catch(() => ({}) as Record<string, unknown>);
      await screenshot(view, EVIDENCE + "restart-turn.png");
      const diag = {
        restarted,
        parked,
        sent,
        appLivesBefore: before,
        appLivesAfter: await viewerUpCount(WORK),
        turnsBefore,
        turns: TURN_LOG.slice(),
        page,
      };
      // MEMORY, READ FROM THIS SAME ORIGIN after the new life is up: the panel is NOT the app and no
      // frame here is drawing it (see `closeFrames`), so the record is what the app last put on a page.
      const raw = await evaluate<string | null>(
        view,
        "(() => { return localStorage.getItem(" + JSON.stringify(keptKey) + "); })()",
      );
      let kept: string | null = null;
      try {
        const r = JSON.parse(String(raw ?? "null"));
        kept = r && r.frame && typeof r.frame.path === "string" ? r.frame.path : null;
      } catch { /* not a record this page wrote */ }
      return { kept, diag };
    };
    // A REAL FILE ON THIS DISK THAT NEITHER APP LIFE EVER DREW: it exists, it is inside the root, and it is
    // therefore exactly what a stale entry would name.
    const STALE = WS + "/loom/deep/deep.md";

    for (
      const [w, h, inFrame] of [[1280, 800, false], [390, 844, true]] as Array<
        [number, number, boolean]
      >
    ) {
      const realm = inFrame ? "panel" : "top";
      const tag = realm + "-" + w;
      await setWidth(w, h);
      const openDoc = inFrame ? openPanel : open;
      const fresh = await freshOpen(
        view,
        inFrame,
        tag,
        openDoc,
        () => restartViewer(inFrame ? MARK_D : MARK_C),
      );
      cell(
        "F" + realm + w,
        "a fresh app with no previous page: the menu's Back is DISABLED and a press asks the app for " +
          "nothing, " + realm + " at " + w + "x" + h + " (the owner's 刚打开app, card t20261111)",
        fresh.ok === true && fresh.keptAfterRestart === "/loom/cli/keep.md",
        { ...fresh, keptKey },
      );
      const stale = await staleEntry(view, inFrame, tag, openDoc, STALE);
      cell(
        "G" + realm + w,
        "a popstate naming a view this document never showed asks the app for NOTHING and says nothing, " +
          realm + " at " + w + "x" + h + " (card t20261111, the owner's refusal)",
        stale.ok === true,
        stale,
      );
    }
  }

  await Deno.writeTextFile(
    EVIDENCE + "back-report.json",
    JSON.stringify(
      {
        cells: CELLS,
        steps: STEPS,
        pageUrl,
        port: PORT,
        session: id,
        turns: TURN_LOG.slice(),
        only: ONLY,
        loombot: CLEAN.slice(-40),
      },
      null,
      2,
    ) + "\n",
  );
} catch (e) {
  let page: Record<string, unknown> = {};
  try {
    page = await evaluate<Record<string, unknown>>(
      chrome!,
      "(() => ({ url: location.href, title: document.title, text: document.body.innerText.slice(0, 240) }))()",
    );
    await screenshot(chrome!, EVIDENCE + "failure.png");
  } catch { /* no browser left */ }
  cell("!", "the run did not finish: " + (e instanceof Error ? e.message : String(e)), false, {
    loombot: CLEAN.slice(-14),
    page,
  });
  await Deno.writeTextFile(
    EVIDENCE + "back-report.json",
    JSON.stringify({ cells: CELLS, steps: STEPS, loombot: CLEAN.slice(-40) }, null, 2) + "\n",
  );
} finally {
  try {
    await loombotIn?.write(new TextEncoder().encode("\u0003"));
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
  "[back-check] " + (CELLS.length - failed.length) + "/" + CELLS.length +
    " cells ok; evidence in " +
    EVIDENCE,
);
// A RUN THAT JUDGED NO CELL HELD NOTHING: zero cells is a failure, not a pass.
if (CELLS.length === 0) {
  console.error("[back-check] FAILED: no cell was measured");
  Deno.exit(1);
}
if (failed.length > 0) {
  console.error("[back-check] FAILED: " + failed.map((c) => c.n).join(", "));
  Deno.exit(1);
}
