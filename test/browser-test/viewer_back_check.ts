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
const REPO = decodeURIComponent(new URL("../..", import.meta.url).pathname);
const VIEWER_MCP = REPO + "loom/library/file-viewer/viewer_mcp.ts";

const arg = (n: string): string | undefined => {
  const i = Deno.args.indexOf(n);
  return i < 0 ? undefined : Deno.args[i + 1];
};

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

// ── the canned model: ONE `repl_run` that starts the REAL viewer and shows the workspace root ──────────
function startCannedModel(code: string): { port: number; stop: () => void } {
  let n = 0;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    await req.text();
    const k = ++n;
    const base = {
      id: "chatcmpl-vbc-" + k,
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
  viewMarked?: string | null;
  returningTo?: string | null;
  /** The page's own last decision: the frame `draw` was given, and the popstate `walked` was handed. */
  capture?: Record<string, unknown> | null;
}

/** A capture from the page's own scope, taken by the debugger at a line that has the bindings. */
interface Capture {
  fn: string;
  line: number;
  at: {
    past: string[];
    viewMarked: string;
    returningTo: string;
    here?: string | null;
    was?: string | null;
    kept?: boolean;
  } | null;
}

/**
 * `past`, FROM THE PAGE'S OWN SCOPE — the only honest way to read a module-scope binding.
 *
 * Two breakpoints, both inside functions that own the answer: `draw` just after `was`/`here` are computed,
 * and `walked` at the line that decides whether a popstate is a move. Each hit is evaluated on the CALL
 * FRAME and resumed at once, so the page is paused for one command per draw and a person would see nothing.
 * `past` is `.slice()`d — a reference would go on mutating after the reading.
 */
async function watchScope(view: Chrome) {
  const captures: Capture[] = [];
  const expr =
    "JSON.stringify({ past: past.slice(), viewMarked: viewMarked, returningTo: returningTo," +
    " here: (typeof here === 'undefined' ? null : here), was: (typeof was === 'undefined' ? null : was)," +
    " kept: (typeof kept === 'undefined' ? null : !!kept) })";
  view.on("Debugger.paused", (p) => {
    const frames = (p as {
      callFrames?: Array<
        { callFrameId: string; functionName: string; location: { lineNumber: number } }
      >;
    }).callFrames ?? [];
    const top = frames[0];
    if (!top) {
      void view.cdp.send("Debugger.resume").catch(() => {});
      return;
    }
    void (async () => {
      try {
        const r = await view.cdp.send("Debugger.evaluateOnCallFrame", {
          callFrameId: top.callFrameId,
          expression: expr,
          returnByValue: true,
        }) as { result?: { result?: { value?: string } } };
        const value = r.result?.result?.value;
        captures.push({
          fn: top.functionName,
          line: top.location.lineNumber + 1,
          at: value ? JSON.parse(value) : null,
        });
      } catch { /* the frame went */ }
      try {
        await view.cdp.send("Debugger.resume");
      } catch { /* gone */ }
    })();
  });
  await view.cdp.send("Debugger.enable");
  for (const lineNumber of [1231, 1616]) {
    await view.cdp.send("Debugger.setBreakpointByUrl", {
      urlRegex: "app/viewer/app\\.js.*",
      lineNumber,
    });
  }
  return {
    count: () => captures.length,
    last: () => captures[captures.length - 1] ?? null,
    all: () => captures.slice(),
  };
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
let watcher: { count: () => number; last: () => Capture | null; all: () => Capture[] } | null =
  null;

/**
 * THE APP'S OWN FIRST FRAME, not memory repainting itself: a page that arrives with a KEPT READ in
 * localStorage draws it at once (`draw(d, kept)`), so rows and a title appear before ANY frame from the
 * app has landed — measured 2026-11-08, a probe taken on that page read `history.state` as null and called
 * it the landing. The debugger's own capture carries `kept`, so this waits for a draw that is NOT memory.
 */
async function waitForFrame(c0: number, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = (watcher?.all() ?? []).slice(c0).find((c) => c.at && c.at.kept === false);
    if (hit) return true;
    await sleep(150);
  }
  return false;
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
  const last = watcher?.last() ?? null;
  const s: Step = {
    step: name,
    ...readOut,
    draws: watcher?.count() ?? 0,
    past: last?.at?.past ?? [],
    viewMarked: last?.at?.viewMarked ?? null,
    returningTo: last?.at?.returningTo ?? null,
    capture: last ? { fn: last.fn, line: last.line, ...(last.at ?? {}) } : null,
  };
  STEPS.push(s);
  console.log(
    "[back-check]   " + JSON.stringify({
      step: s.step,
      view: s.state.split("/ws/loom")[1] ?? s.state,
      past: s.past.map((p) => p.split("/ws/loom")[1] ?? p),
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

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────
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
  // BEFORE ANY DOCUMENT LOADS: the recorder, and the two breakpoints this rig reads `past` through.
  await view.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  watcher = await watchScope(view);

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

  const made = await fetch(BASE + "/apis/sessions", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "show me the workspace root" }),
  });
  const session = await made.json().catch(() => ({})) as { ok?: boolean; id?: string };
  if (!session.ok || !session.id) throw new Error("a session was refused: " + made.status);
  const id = session.id;
  const deadline = Date.now() + 240_000;
  for (;;) {
    const r = await fetch(BASE + "/a/" + encodeURIComponent(id) + "/apps", { headers: { cookie } });
    const apps = await r.text();
    if (apps.includes("viewer") && apps.includes('"player":true')) break;
    if (Date.now() > deadline) {
      throw new Error(
        "the viewer never registered. apps=" + apps + "\n" + CLEAN.slice(-20).join("\n"),
      );
    }
    await sleep(500);
  }
  const pageUrl = BASE + "/a/" + encodeURIComponent(id) + "/app/viewer/";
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
  const openPanel = async () => {
    await navigate(view, BASE + "/a/" + encodeURIComponent(id) + "?r=" + Date.now().toString(36));
    await until(view, "!!document.getElementById('appmenubtn')", {
      what: "the panel",
      timeoutMs: 30_000,
    });
    // THE APPS MENU, WITH ONE RETRY: a press that lands a pixel off the button opens nothing.
    for (let attempt = 0; attempt < 2; attempt++) {
      await pressSelector(view, "#appmenubtn");
      const opened = await until<boolean>(view, "!!document.querySelector('#appmenu .tab')", {
        what: "the apps menu",
        timeoutMs: 6_000,
      }).catch(() => false);
      if (opened) break;
    }
    const c0 = watcher!.count();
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
    await waitForFrame(c0);
    await sleep(1200);
  };
  const open = async () => {
    const c0 = watcher!.count();
    await navigate(view, pageUrl + "?r=" + Date.now().toString(36));
    await sleep(1500);
    await until(
      view,
      "!!document.getElementById('title') && document.getElementById('title').textContent.length > 0",
      { what: "the landing: the app's first frame", timeoutMs: 30_000 },
    );
    await waitForFrame(c0);
    await sleep(400);
  };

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
      got.landedOnTheFile === true && got.everyStepWhereItShouldBe === true && saved.ok === true &&
        got.lastRowDisabled === true && got.lastStatusEmpty === true,
      { ...got, save: saved },
    );
  }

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

  // ── D: THE LISTING'S OWN CLAIMS, at both widths ───────────────────────────────────────────────────
  for (const [w, h] of [[390, 844], [1280, 800]] as Array<[number, number]>) {
    await setWidth(w, h);
    await open();
    const got = await listing(view, false, "top-" + w);
    const crumbPath = (got.crumb as string[]).join("/");
    const head = got.listDirHead === null ? "" : String(got.listDirHead);
    const dup = head !== "" &&
      (crumbPath.endsWith(head) || String(got.listText ?? "").includes(head));
    const empty = got.empty as Record<string, unknown>;
    cell(
      "D" + w,
      "a listing at " + w + "x" + h +
        " prints its path ONCE (in the crumb), offers no '..' row, and an empty folder still reads",
      dup === false && got.upRows === 0 && String(got.pathLine ?? "") === "" &&
        Number(got.scrollW ?? 0) <= Number(got.innerW ?? 0) &&
        Number(empty.rows) === 0 && Number(empty.upRows) === 0 && empty.listDirHead === null,
      got,
    );
  }

  await Deno.writeTextFile(
    EVIDENCE + "back-report.json",
    JSON.stringify(
      {
        cells: CELLS,
        steps: STEPS,
        captures: (watcher?.all() ?? []).map((c) => ({ fn: c.fn, line: c.line, ...(c.at ?? {}) })),
        pageUrl,
        port: PORT,
        session: id,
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
    JSON.stringify(
      {
        cells: CELLS,
        steps: STEPS,
        captures: (watcher?.all() ?? []).map((c) => ({ fn: c.fn, line: c.line, ...(c.at ?? {}) })),
        loombot: CLEAN.slice(-40),
      },
      null,
      2,
    ) + "\n",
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
if (failed.length > 0) {
  console.error("[back-check] FAILED: " + failed.map((c) => c.n).join(", "));
  Deno.exit(1);
}
