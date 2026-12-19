#!/usr/bin/env -S deno run -A
// rig: measures
/**
 * ONE ROW PATCHED AGAINST TWENTY REBUILT, MEASURED AT 390x844 IN A REAL BROWSER (card
 * t20261022-t20261023-031657-add6, step 3).
 *
 * THE DECISION THIS ANSWERS: a `sessions` frame now carries the row that moved, so the page no longer reads
 * the list — but if applying one row cost what rebuilding twenty costs, the bytes saved would be spent again
 * in DOM work and step 3 would not be worth its risk. So both paths are timed, on the same twenty rows, at
 * the viewport a phone uses, in a document this checkout served.
 *
 * **NEITHER PATH IS CALLED BY NAME, AND THAT IS DELIBERATE.** A page's script is bundled into one closure, so
 * `drawPanel` is not a global (measured: `typeof panelRowsSeen === "undefined"` in the document), and a
 * measurement hook inside the client would be code nobody reads afterwards. So the two paths are reached the
 * way a person reaches them and timed where they run:
 *
 *   REBUILD — a click on a row's ⋯. The handler calls `drawPanel(panelRowsSeen, …)`, which rebuilds every row
 *   (it is the same call a full read makes). A capture listener on the document starts the clock before it and
 *   the window's bubble listener stops it after.
 *   PATCH   — a real `sessions` frame carrying ONE row: a session is created, and then deleted, through the
 *   same routes the page uses. The socket is wrapped BEFORE the document loads (`Page.addScriptToEvaluateOnNew
 *   Document`) so the page's own `onmessage` handler is bracketed from just before it to just after.
 *
 * `nodes` is what actually changed under `#wslist` (a MutationObserver's `takeRecords`, added/removed nodes
 * plus attribute and text writes, subtree included) — the number that cannot flatter itself.
 *
 * WHAT IS SERVED IS THIS CHECKOUT, with no relay and no account: own port, own workdir, own HOME, a pairing
 * code off a pty (`test/browser-test/AGENT.md`'s recipe, `picker_local.ts`'s rig without the relay half).
 *
 *   deno run -A test/browser-test/panel_patch_cost.ts --checkout <tree> --rig <scratch> --evidence <dir>
 */
import {
  type Chrome,
  evaluate,
  freePort,
  launchChrome,
  navigate,
  screenshot,
  until,
} from "./lib/cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-panel-rig-" });
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = rigHome(RIG);
const DENO = Deno.execPath();
/** THE PHONE THIS IS MEASURED AT: an iPhone 12/13/14, in CSS pixels. */
const WIDTH = Number(flag("--width") ?? 390);
const HEIGHT = Number(flag("--height") ?? 844);
/** How many sessions the list holds, and how many samples of each path to take. */
const SESSIONS = Number(flag("--sessions") ?? 20);
const ROUNDS = Number(flag("--rounds") ?? 16);

function rigHome(rig: string): string {
  return rig + "/home";
}

const lines: string[] = [];
const say = (s: string): void => console.log("[panel-cost] " + s);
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
          lines.push(buf.slice(0, nl).replace(/\r/g, ""));
          buf = buf.slice(nl + 1);
        }
      }
    } catch { /* gone */ }
  })();
}
async function waitLine(re: RegExp, why: string, ms = 120_000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (const l of lines) if (re.test(l)) return l;
    if (Date.now() > deadline) {
      throw new Error("waited for " + why + " and got:\n  " + lines.slice(-15).join("\n  "));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * WHAT IS MEASURED, INSTALLED BEFORE THE DOCUMENT EXISTS.
 *
 * THE SOCKET IS WRAPPED rather than the instance's `onmessage` redefined: an event-handler attribute is an
 * accessor on the prototype backed by an internal slot, so an own property that shadows it is a handler the
 * browser never calls. The wrapper is an ordinary object the page cannot tell from a WebSocket it built —
 * it reads `url`, `readyState`, `send`, `close` and assigns the four handlers, which is the whole surface
 * `client/conversation.js` uses.
 */
const INSTRUMENT = `(() => {
  window.__t = {
    patch: [],
    rebuild: [],
    patchNodes: [],
    rebuildNodes: [],
    patchBuilt: [],
    rebuildBuilt: [],
  };
  let obs = null;
  // EVERY NODE THE PAGE CONSTRUCTS, which the observer under #wslist cannot see: a row's own subtree is built
  // DETACHED and then added as one node, so a rebuild that creates two hundred elements shows up there as
  // twenty. This is the number that says how much work a renderer did.
  let built = 0;
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => {
    built++;
    return createElement(tag);
  };
  const createTextNode = document.createTextNode.bind(document);
  document.createTextNode = (text) => {
    built++;
    return createTextNode(text);
  };
  const list = () => document.getElementById("wslist");
  const watch = () => {
    if (!obs && list()) {
      obs = new MutationObserver(function () {});
      obs.observe(list(), { childList: true, subtree: true, attributes: true, characterData: true });
    }
  };
  const made = () => {
    const n = built;
    built = 0;
    return n;
  };
  const drain = () => {
    if (!obs) return 0;
    const recs = obs.takeRecords();
    let n = 0;
    for (const r of recs) n += r.type === "childList" ? r.addedNodes.length + r.removedNodes.length : 1;
    return n;
  };
  const Real = window.WebSocket;
  function Wrapped(url, protos) {
    const real = protos === undefined ? new Real(url) : new Real(url, protos);
    const held = { message: null, open: null, close: null, error: null };
    const run = (name, ev, fn) => {
      if (name !== "message") return fn(ev);
      let frame = null;
      try { frame = JSON.parse(String(ev.data)); } catch (e) { frame = null; }
      if (!frame || frame.event !== "sessions") return fn(ev);
      watch();
      drain();
      made();
      const t0 = performance.now();
      const out = fn(ev);
      window.__t.patch.push(+(performance.now() - t0).toFixed(3));
      window.__t.patchNodes.push(drain());
      window.__t.patchBuilt.push(made());
      return out;
    };
    const keep = (name, fn) => {
      held[name] = fn;
      real["on" + name] = fn === null ? null : (ev) => run(name, ev, fn);
    };
    return {
      url: url,
      get readyState() { return real.readyState; },
      send: (d) => real.send(d),
      close: (c, r) => real.close(c, r),
      get onmessage() { return held.message; },
      set onmessage(f) { keep("message", f); },
      get onopen() { return held.open; },
      set onopen(f) { keep("open", f); },
      get onclose() { return held.close; },
      set onclose(f) { keep("close", f); },
      get onerror() { return held.error; },
      set onerror(f) { keep("error", f); },
      addEventListener: (t, f, o) => real.addEventListener(t, f, o),
      removeEventListener: (t, f, o) => real.removeEventListener(t, f, o),
    };
  }
  Wrapped.prototype = Real.prototype;
  Wrapped.CONNECTING = 0; Wrapped.OPEN = 1; Wrapped.CLOSING = 2; Wrapped.CLOSED = 3;
  window.WebSocket = Wrapped;
  // THE REBUILD PATH, BRACKETED. A capture listener on the document runs before the row's own handler and the
  // window's bubble listener runs after it, which is exactly the span the page's own code occupies.
  let at = 0;
  document.addEventListener("click", function () {
    watch();
    drain();
    made();
    at = performance.now();
  }, true);
  window.addEventListener("click", function () {
    if (!at) return;
    window.__t.rebuild.push(+(performance.now() - at).toFixed(3));
    window.__t.rebuildNodes.push(drain());
    window.__t.rebuildBuilt.push(made());
    at = 0;
  }, false);
})()`;

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });
// A PROVIDER, so loombot boots with a model configured: a session needs one to exist at all, and this rig never
// sends a message — nothing here reaches for a key.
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

const stat = (xs: number[]) => {
  if (!xs.length) return { n: 0 };
  const s = xs.slice().sort((a, b) => a - b);
  return {
    n: xs.length,
    median: +s[Math.floor(s.length / 2)].toFixed(3),
    min: +s[0].toFixed(3),
    max: +s[s.length - 1].toFixed(3),
    mean: +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3),
  };
};

let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
const report: Record<string, unknown> = { checkout: CHECKOUT, port: PORT, rig: RIG };
try {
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
      `127.0.0.1:${PORT}`,
    ],
    cwd: WORK,
    env: { ...Deno.env.toObject(), HOME, NO_COLOR: "1", RIG_MODEL_KEY: "rig-canned" },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await waitLine(/Listening on/, "the listening line");
  const workdir = await waitLine(
    /workdir .* every session may read and write there/,
    "the workdir line",
  );
  if (!workdir.includes(WORK)) throw new Error("loombot took another workdir: " + workdir);

  chrome = await launchChrome({ profile: RIG + "/chrome", width: WIDTH, height: HEIGHT });
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

  // ── THE DOOR: a pairing code off the pty, as every rig in this directory does it.
  await navigate(chrome, `http://127.0.0.1:${PORT}/pairing`);
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await evaluate(
    chrome,
    `(() => {
      const d = document.getElementById("digits");
      d.value = ${JSON.stringify(code)};
      d.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("go").click();
      return true;
    })()`,
  );
  await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });

  // ── THE ROWS: twenty sessions, through the door a person's click comes through, so the list is the
  // SERVER's projection and not a fixture this file could get wrong.
  const made = await evaluate<Array<{ status: number; id?: string }>>(
    chrome,
    `(async (n) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const res = await fetch("/apis/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "session " + (i + 1) + " of the cost measurement" }),
        });
        out.push(Object.assign({ status: res.status }, await res.json().catch(() => ({}))));
      }
      return out;
    })(${SESSIONS})`,
  );
  const ids = made.filter((m) => m.status === 200).map((m) => m.id as string);
  say("created " + ids.length + " sessions");
  if (ids.length < 2) throw new Error("too few sessions: " + JSON.stringify(made));

  // ── ONE OF THEM, so this is a session page: on a phone the panel is the drawer.
  await navigate(chrome, `http://127.0.0.1:${PORT}/session/${ids[0]}`);
  await until(chrome, `!!document.getElementById("wslist")`, {
    what: "the panel",
    timeoutMs: 30_000,
  });
  // THE DRAWER OPEN, because a measurement of a list nobody is looking at would not include the layout that
  // showing it costs.
  await new Promise((r) => setTimeout(r, 2000));
  const probe = (c: Chrome, label: string) =>
    evaluate<string>(
      c,
      `JSON.stringify({ when: ${JSON.stringify(label)}, drawer: document.body.dataset.drawer || "",
        open: (document.getElementById("panel") || {}).className || "",
        rows: document.querySelectorAll("#wslist [data-id]").length,
        kids: document.getElementById("wslist").children.length, at: performance.now() })`,
    ).then((s) => say(s));
  await probe(chrome, "loaded");
  await evaluate(
    chrome,
    `(() => { const b = document.getElementById("menu"); if (b) b.click(); return !!b; })()`,
  );
  await new Promise((r) => setTimeout(r, 800));
  await probe(chrome, "after the menu press");
  const before = await evaluate<Record<string, unknown>>(
    chrome,
    `({
      viewport: innerWidth + "x" + innerHeight,
      path: location.pathname,
      drawer: document.body.dataset.drawer || "(unset)",
      rows: document.querySelectorAll("#wslist [data-id]").length,
      children: document.getElementById("wslist").children.length,
      firstChild: (document.getElementById("wslist").firstChild || {}).className || null,
      listHeight: Math.round(document.getElementById("wslist").getBoundingClientRect().height),
      menu: !!document.getElementById("menu"),
      panel: (document.getElementById("panel") || {}).className || null,
      hook: typeof window.__t,
    })`,
  );
  report.before = before;
  say(
    "the page at " + before.viewport + ", drawer " + before.drawer + ", " + before.rows +
      " rows, list " + before.listHeight + "px tall, instrument " + before.hook,
  );

  // ── THE REBUILD SAMPLES: a click on the first row's ⋯ runs `drawPanel`, which rebuilds every row (and a
  // second click closes the menu and does it again).
  for (let i = 0; i < ROUNDS; i++) {
    await evaluate(
      chrome,
      `(() => { const b = document.querySelector("#wslist .act.dots"); if (!b) return "no dots"; b.click(); return "ok"; })()`,
    );
    await new Promise((r) => setTimeout(r, 40));
  }

  // ── THE PATCH SAMPLES: one real frame carrying ONE row, twice per round — a session created (an insert) and
  // then deleted (a `gone`). THE ID COMES FROM THE ANSWER, not from a search of the list: the row's title is
  // the request NORMALIZED AND CLAMPED, so matching on it is a test that can pass for the wrong row.
  for (let i = 0; i < ROUNDS; i++) {
    const want = (await evaluate<number>(chrome, `window.__t.patch.length`)) + 1;
    const created = await evaluate<{ status: number; id?: string }>(
      chrome,
      `(async () => {
        const res = await fetch("/apis/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "a row that will be patched and then deleted" }),
        });
        return Object.assign({ status: res.status }, await res.json().catch(() => ({})));
      })()`,
    );
    if (!created.id) throw new Error("the create route said nothing: " + JSON.stringify(created));
    await until(chrome, `window.__t.patch.length >= ${want}`, {
      what: "the create frame",
      timeoutMs: 10_000,
    });
    const back = (await evaluate<number>(chrome, `window.__t.patch.length`)) + 1;
    await evaluate(
      chrome,
      `(async () => {
        const res = await fetch("/session/" + encodeURIComponent(${
        JSON.stringify(created.id)
      }) + "/delete", {
          method: "POST",
        });
        return res.status;
      })()`,
    );
    await until(chrome, `window.__t.patch.length >= ${back}`, {
      what: "the delete frame",
      timeoutMs: 10_000,
    });
  }

  const t = await evaluate<{
    patch: number[];
    rebuild: number[];
    patchNodes: number[];
    rebuildNodes: number[];
    patchBuilt: number[];
    rebuildBuilt: number[];
  }>(chrome, `window.__t`);
  const after = await evaluate<Record<string, unknown>>(
    chrome,
    `({
      rows: document.querySelectorAll("#wslist [data-id]").length,
      children: document.getElementById("wslist").children.length,
    })`,
  );
  report.after = after;
  report.samples = t;
  report.rebuild = stat(t.rebuild);
  report.patch = stat(t.patch);
  report.rebuildNodes = stat(t.rebuildNodes);
  report.patchNodes = stat(t.patchNodes);
  report.rebuildBuilt = stat(t.rebuildBuilt);
  report.patchBuilt = stat(t.patchBuilt);
  report.rows = before.rows;
  if (report.rebuild && report.patch) {
    const r = report.rebuild as { median: number };
    const p = report.patch as { median: number };
    report.ratioMs = +(r.median / Math.max(0.001, p.median)).toFixed(2);
    say(
      "at " + before.viewport + " with " + before.rows + " rows: REBUILD median " + r.median +
        "ms (n=" + (report.rebuild as { n: number }).n + "), PATCH median " + p.median + "ms (n=" +
        (report.patch as { n: number }).n + ") — " + report.ratioMs + "x",
    );
    const rn = report.rebuildNodes as { median: number };
    const pn = report.patchNodes as { median: number };
    const rb = report.rebuildBuilt as { median: number };
    const pb = report.patchBuilt as { median: number };
    say(
      "NODES in #wslist: rebuild median " + rn.median + ", patch median " + pn.median +
        "; NODES CONSTRUCTED: rebuild " + rb.median + ", patch " + pb.median,
    );
  }
  say("the list after all of it: " + JSON.stringify(after));

  await screenshot(chrome, EVIDENCE + "/panel-" + WIDTH + "x" + HEIGHT + ".png");
  await Deno.writeTextFile(EVIDENCE + "/panel-cost.json", JSON.stringify(report, null, 2) + "\n");
  say("report: " + EVIDENCE + "/panel-cost.json");
} finally {
  if (chrome) {
    await chrome.stop();
    await chrome.removeProfile();
  }
  if (loombot) {
    try {
      loombot.kill("SIGTERM");
    } catch { /* gone */ }
    await loombot.status.catch(() => {});
  }
}
