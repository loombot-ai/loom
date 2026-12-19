#!/usr/bin/env -S deno run -A
// rig: measures
/**
 * THE ROW MENU'S OPEN/CLOSE, MEASURED ON A SCROLLED LIST IN A REAL BROWSER (card t20261109-165042-d2e5).
 *
 * THE QUESTION THIS ANSWERS, and it is the whole of the card: does an interaction in `client/panel.js` lose
 * something the DOM holds - focus, or the list's scroll position - when the page redraws? A redraw here is
 * `drawPanel`, which passes `changed = null` and so rebuilds every row; the row menu opens and closes through
 * exactly it (`dots.onclick`, and the click-away walk). Rebuilding is what a string renderer does; keeping is
 * what a keyed diff does.
 *
 * WHAT IS READ, and each number is one the DOM owns:
 *
 *   scrollTop      `#panel`, the element that actually scrolls (`#wslist` is a plain div inside it)
 *   data-focus     `document.activeElement`'s own key - the attribute `panelReconcile`'s focus restore uses,
 *                  so "the same control" is a fact rather than a guess that it looks the same
 *   built          `document.createElement` + `createTextNode` calls the press made (the work a renderer did)
 *   nodes          `#wslist` mutations the press made (added + removed + attribute/text writes)
 *
 * AND THE PRESS IS A REAL ONE (`Input.dispatchMouseEvent`, via cdp.ts's `press`): the question is what the
 * browser does to the page after a person presses the ⋯, so `element.click()` - which lands at no point and
 * moves no focus - cannot answer it.
 *
 * A CONTROL TOO, on the same scrolled list: a `sessions` frame that inserts one row. That path is
 * `panelApplyFrame`, which rebuilds ONLY the row it names, so if the metric can see a difference at all, the
 * two numbers differ here.
 *
 * WHAT IS SERVED IS `--checkout`, with no relay and no account: own port, own workdir, own HOME, a pairing
 * code off a pty (`test/browser-test/AGENT.md`'s recipe). Point it at two revisions to compare a page before
 * and after a change:
 *
 *   deno run -A test/browser-test/panel_menu_kept.ts --checkout <tree> --rig <scratch> --evidence <dir>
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
} from "./lib/cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-menu-rig-" });
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();
/** THE DESKTOP, where the list is on screen and scrolls: a phone's list is a drawer that must be opened first. */
const WIDTH = Number(flag("--width") ?? 1400);
const HEIGHT = Number(flag("--height") ?? 900);
const SESSIONS = Number(flag("--sessions") ?? 20);
const ROUNDS = Number(flag("--rounds") ?? 4);

const lines: string[] = [];
const say = (s: string): void => console.log("[menu-kept] " + s);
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
 * THE WORK ONE PRESS DOES, counted where it happens.
 *
 * `document.createElement`/`createTextNode` are wrapped because a row's subtree is built DETACHED and then
 * added as one node, so the observer under `#wslist` alone would count a twenty-row rebuild as twenty. The
 * observer counts what happened to the list; the wrapper counts what the renderer constructed.
 *
 * The span of one press is bracketed by a capture listener on the document and a bubble listener on the
 * window, which is exactly the span the page's own handler occupies.
 */
const INSTRUMENT = `(() => {
  window.__m = { built: [], nodes: [] };
  let built = 0;
  const createElement = document.createElement.bind(document);
  document.createElement = (tag) => { built++; return createElement(tag); };
  const createTextNode = document.createTextNode.bind(document);
  document.createTextNode = (text) => { built++; return createTextNode(text); };
  let obs = null;
  const watch = () => {
    const list = document.getElementById("wslist");
    if (!obs && list) {
      obs = new MutationObserver(function () {});
      obs.observe(list, { childList: true, subtree: true, attributes: true, characterData: true });
    }
  };
  const drain = () => {
    if (!obs) return 0;
    let n = 0;
    for (const r of obs.takeRecords()) {
      n += r.type === "childList" ? r.addedNodes.length + r.removedNodes.length : 1;
    }
    return n;
  };
  const made = () => { const n = built; built = 0; return n; };
  let at = 0;
  document.addEventListener("click", function () {
    watch();
    drain();
    made();
    at = performance.now();
  }, true);
  window.addEventListener("click", function () {
    if (!at) return;
    window.__m.nodes.push(drain());
    window.__m.built.push(made());
    at = 0;
  }, false);
})()`;

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });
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
  };
};

/**
 * WHAT THE LIST'S OWN SCROLL IS, AND ONE PRESS'S EFFECT ON IT.
 *
 * The row pressed is chosen by GEOMETRY, not by index: it has to be a ⋯ the person could actually have aimed
 * at, which means its centre is inside `#panel`'s box and `elementFromPoint` at that point is that button.
 * A row off the visible part of a scrolled list would be a press nobody can make.
 */
const SNAPSHOT = `(() => {
  const panel = document.getElementById("panel");
  const list = document.getElementById("wslist");
  const a = document.activeElement;
  return {
    top: panel ? Math.round(panel.scrollTop) : -1,
    max: panel ? Math.round(panel.scrollHeight - panel.clientHeight) : -1,
    focus: a && a.getAttribute ? (a.getAttribute("data-focus") || a.tagName) : "(none)",
    rows: list ? list.querySelectorAll("[data-id]").length : -1,
    kids: list ? list.children.length : -1,
    sheets: list ? list.querySelectorAll(".sheet").length : -1,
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
    return { x: x, y: y, row: b.closest("[data-id]").getAttribute("data-id"), open: b.getAttribute("aria-expanded") };
  }
  return null;
})()`;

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

  // ── THE DOOR.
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

  // ── THE ROWS, through the route a person's own page posts to.
  const made = await evaluate<Array<{ status: number; id?: string }>>(
    chrome,
    `(async (n) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const res = await fetch("/apis/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "session " + (i + 1) + " of the scroll measurement" }),
        });
        out.push(Object.assign({ status: res.status }, await res.json().catch(() => ({}))));
      }
      return out;
    })(${SESSIONS})`,
  );
  const ids = made.filter((m) => m.status === 200).map((m) => m.id as string);
  say("created " + ids.length + " sessions");
  if (ids.length < 4) throw new Error("too few sessions: " + JSON.stringify(made));

  await navigate(chrome, `http://127.0.0.1:${PORT}/session/${ids[0]}`);
  await until(chrome, `!!document.getElementById("wslist")`, {
    what: "the panel",
    timeoutMs: 30_000,
  });
  await until(
    chrome,
    `document.querySelectorAll("#wslist [data-id]").length >= ${ids.length}`,
    { what: "every row drawn", timeoutMs: 30_000 },
  );

  // ── THE LIST SCROLLED, which is the state the question is about: a person halfway down a long list.
  const start = await evaluate<Record<string, unknown>>(
    chrome,
    `(() => {
      const panel = document.getElementById("panel");
      const max = panel.scrollHeight - panel.clientHeight;
      panel.scrollTop = Math.round(max / 2);
      return { viewport: innerWidth + "x" + innerHeight, max: max, overflow: getComputedStyle(panel).overflowY };
    })()`,
  );
  report.start = start;
  report.startSnapshot = await evaluate(chrome, SNAPSHOT);
  say(
    "scrolled to the middle: " + JSON.stringify(report.startSnapshot) + " (max " +
      (start as { max: number }).max + "px)",
  );

  // ── THE SAMPLES: a real press on the ⋯ opens the menu, another closes it, and both redraw the list today.
  const rounds: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ROUNDS; i++) {
    const aim = await evaluate<{ x: number; y: number; row: string; open: string } | null>(
      chrome,
      AIM,
    );
    if (!aim) throw new Error("no reachable ⋯ on the scrolled list");
    const before = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const built0 = await evaluate<number>(chrome, `window.__m.built.length`);
    await press(chrome, aim.x, aim.y);
    await until(chrome, `document.querySelectorAll("#wslist .sheet").length === 1`, {
      what: "the sheet",
      timeoutMs: 10_000,
    });
    const open = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    await press(chrome, aim.x, aim.y);
    await until(chrome, `document.querySelectorAll("#wslist .sheet").length === 0`, {
      what: "the sheet shut",
      timeoutMs: 10_000,
    });
    const shut = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const built1 = await evaluate<number>(chrome, `window.__m.built.length`);
    const made2 = await evaluate<{ built: number[]; nodes: number[] }>(chrome, `window.__m`);
    rounds.push({
      row: aim.row,
      point: aim.x + "," + aim.y,
      before,
      open,
      shut,
      pressBuilt: made2.built.slice(built0, built1),
      pressNodes: made2.nodes.slice(built0, built1),
    });
    say(
      "press " + (i + 1) + " on row " + aim.row.slice(0, 8) + " at " + aim.x + "," + aim.y +
        ": scrollTop " + before.top + " -> " + open.top + " (shut " + shut.top + "), focus " +
        before.focus + " -> " + open.focus + " (shut " + shut.focus + "), built " +
        JSON.stringify(made2.built.slice(built0, built1)) + ", list nodes " +
        JSON.stringify(made2.nodes.slice(built0, built1)),
    );
  }
  report.rounds = rounds;
  report.scrollLost = rounds.map((r) =>
    (r.before as { top: number }).top - (r.open as { top: number }).top
  );
  report.focusKept = rounds.map((r) =>
    (r.before as { focus: string }).focus === (r.open as { focus: string }).focus
  );
  report.builtPerPress = stat(rounds.flatMap((r) => r.pressBuilt as number[]));
  report.nodesPerPress = stat(rounds.flatMap((r) => r.pressNodes as number[]));

  // ── THE CONTROL: the other path, which rebuilds one row. Scrolled first, so the two are comparable.
  const control: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ROUNDS; i++) {
    await evaluate(
      chrome,
      `(() => { const p = document.getElementById("panel"); p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2); return p.scrollTop; })()`,
    );
    const before = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    const want =
      (await evaluate<number>(chrome, `document.querySelectorAll("#wslist [data-id]").length`)) + 1;
    const created = await evaluate<{ status: number; id?: string }>(
      chrome,
      `(async () => {
        const res = await fetch("/apis/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "a row that arrives on its own frame" }),
        });
        return Object.assign({ status: res.status }, await res.json().catch(() => ({})));
      })()`,
    );
    if (!created.id) throw new Error("the create route said nothing: " + JSON.stringify(created));
    await until(chrome, `document.querySelectorAll("#wslist [data-id]").length >= ${want}`, {
      what: "the patched row",
      timeoutMs: 10_000,
    });
    const after = await evaluate<Record<string, unknown>>(chrome, SNAPSHOT);
    control.push({ before, after });
    await evaluate(
      chrome,
      `(async () => {
        await fetch("/session/" + encodeURIComponent(${
        JSON.stringify(created.id)
      }) + "/delete", { method: "POST" });
        return 1;
      })()`,
    );
    await new Promise((r) => setTimeout(r, 300));
    say(
      "control " + (i + 1) + ": scrollTop " + before.top + " -> " + after.top + ", rows " +
        before.rows + " -> " + after.rows,
    );
  }
  report.control = control;
  report.controlScrollMoved = control.map((c) =>
    (c.before as { top: number }).top - (c.after as { top: number }).top
  );

  await evaluate(
    chrome,
    `(() => { const p = document.getElementById("panel"); p.scrollTop = Math.round((p.scrollHeight - p.clientHeight) / 2); return p.scrollTop; })()`,
  );
  await screenshot(chrome, EVIDENCE + "/panel-" + WIDTH + "x" + HEIGHT + ".png");
  await Deno.writeTextFile(EVIDENCE + "/menu-kept.json", JSON.stringify(report, null, 2) + "\n");
  say("report: " + EVIDENCE + "/menu-kept.json");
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
