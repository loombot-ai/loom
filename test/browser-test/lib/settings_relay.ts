#!/usr/bin/env -S deno run -A
/**
 * THE SETTINGS CLOSE, MEASURED ON THE RELAY'S OWN SESSION PAGE (card t20261024-110104-aa28).
 *
 * THE OTHER HALF OF THE MACHINE'S MEASUREMENT. Xiaohu's report is about the page a person actually runs,
 * which on a phone is the DEPLOYED edge client at `relay.loombot.ai/server/<id>/session/<id>` - and the edge serves the bundle
 * it was released with, so what is measured here is the deployment (`--settings-probe`) or THIS TREE'S
 * bundle served in its place over CDP Fetch (`--settings-tree`, the receipt is the substitution count).
 * The scroll, the transcript's top node and the settings control are read off the page at each step, and
 * `Page.frameNavigated` is counted from the browser, not modelled.
 *
 *   test/browser-test/run.sh --settings-probe              # the deployment, as a person runs it
 *   test/browser-test/run.sh --settings-probe --settings-tree   # this checkout's bundle in its place
 */
import { type Chrome, evaluate, fill, navigate, pressSelector, screenshot, until } from "./cdp.ts";

export interface SettingsCloseDeps {
  readonly chrome: Chrome;
  /** The relay's own origin, from the Connect ticket. */
  readonly relay: string;
  /** The panel's own address, no trailing slash: `<relay>/server/<id>`. A session is below it (`/session/<id>`). */
  readonly panel: string;
  /** The rig's own session id: the transcript is already real, the tunnel already up. */
  readonly session: string;
  readonly evidence: string;
}

export interface SettingsCloseResult {
  readonly ok: boolean;
  readonly evidence: string[];
  readonly readings: Record<string, unknown>;
}

/** MARKED PER DOCUMENT: a second document would arrive with a new mark, which is the load a counter wants. */
const MARK = "settings-relay-" + Date.now();
const INSTRUMENT = `(() => {
  window.__docMark = ${JSON.stringify(MARK)};
  window.__reqs = [];
  const real = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input && input.url ? input.url : input);
    const rec = { url: url, method: String((init && init.method) || "GET").toUpperCase(), t: Date.now() };
    window.__reqs.push(rec);
    const p = real.apply(this, arguments);
    p.then(function (r) { rec.status = r.status; }, function (e) { rec.status = "threw"; });
    return p;
  };
})();`;

// EVERY READING THE CARD ASKS FOR, taken in one evaluate so the page cannot move between them.
const READ = `(() => {
  const btn = document.getElementById("provbtn");
  const view = document.getElementById("settingspage");
  const log = document.getElementById("log");
  const cs = btn ? getComputedStyle(btn) : null;
  return {
    href: location.href,
    docMark: window.__docMark || null,
    scrollY: Math.round(scrollY),
    innerHeight: innerHeight,
    bodyScrollHeight: document.body ? document.body.scrollHeight : null,
    sheetClass: view ? (view.hidden ? "shut" : "open") : null,
    logChildren: log ? log.children.length : null,
    logTopProbe: log && log.firstElementChild ? log.firstElementChild.getAttribute("data-probe") : null,
    btn: btn ? {
      text: btn.textContent,
      cls: btn.className,
      href: btn.getAttribute("href"),
      color: cs ? cs.color : null,
      opacity: cs ? cs.opacity : null,
      pointerEvents: cs ? cs.pointerEvents : null,
    } : null,
  };
})()`;

async function enter(chrome: Chrome): Promise<void> {
  await chrome.cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: "\r",
  });
  await chrome.cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  });
}

export async function settingsCloseOnRelay(deps: SettingsCloseDeps): Promise<SettingsCloseResult> {
  const { chrome, panel, session, evidence } = deps;
  const readings: Record<string, unknown> = {};
  const shots: string[] = [];
  const navs: Array<Record<string, unknown>> = [];
  const within: Array<Record<string, unknown>> = [];
  let ok = false;
  try {
    chrome.on("Page.frameNavigated", (p) => {
      const f = (p.frame ?? {}) as Record<string, unknown>;
      if (!f.parentId) navs.push({ url: f.url, t: Date.now() });
    });
    chrome.on("Page.navigatedWithinDocument", (p) => within.push(p));
    await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

    // A FRESH SESSION PAGE: the app panel the rig's step 7 left open ships closed on a new document, and
    // the transcript replays from the machine over the tunnel.
    await navigate(chrome, `${panel}/session/${encodeURIComponent(session)}`, {
      timeoutMs: 60_000,
    });
    await until(chrome, `!!document.getElementById("in")`, {
      what: "the composer",
      timeoutMs: 45_000,
    });
    await new Promise((r) => setTimeout(r, 1500));

    // THE TRANSCRIPT TALL ENOUGH TO SCROLL: six turns, each long enough to be taller than the viewport's
    // share. The canned model answers at once, so this is seconds.
    const filler = "relay settings-close rig, turn " + Date.now() + ". ";
    const long = filler.repeat(12);
    for (let turn = 0; turn < 6; turn++) {
      const beforeRows = await evaluate<number>(
        chrome,
        `document.querySelectorAll("#log > *").length`,
      );
      await fill(chrome, "#in", long + "turn " + turn);
      await enter(chrome);
      await until(
        chrome,
        `document.querySelectorAll("#log > *").length >= ${beforeRows + 2}`,
        { what: "relay turn " + turn + " drawn", timeoutMs: 90_000 },
      );
    }

    // THE SCRIPT THE PAGE IS RUNNING: the deployment's own receipt. With --settings-tree the URL stays the
    // deployed one (Fetch substitutes the bytes, not the address) - the substitution count is the receipt.
    readings.script = await evaluate<string>(
      chrome,
      `(function () { var s = document.querySelector('script[src*="session."]'); return s ? s.src : null; })()`,
    );
    // A REAL PERSON READS HISTORY: scroll UP from the live edge into the middle of the log.
    readings.scrolledTo = await evaluate<Record<string, number>>(
      chrome,
      `(() => { const max = document.body.scrollHeight - innerHeight; const y = Math.max(0, Math.floor(max * 0.4)); scrollTo(0, y); return { max: max, y: y }; })()`,
    );
    await new Promise((r) => setTimeout(r, 300));

    navs.length = 0;
    within.length = 0;
    readings.before = await evaluate<Record<string, unknown>>(chrome, READ);
    await evaluate(
      chrome,
      `(() => { const lg = document.getElementById("log"); if (lg && lg.firstElementChild) lg.firstElementChild.setAttribute("data-probe", "top-node"); return true; })()`,
    );
    await pressSelector(chrome, "#provbtn");
    await until(
      chrome,
      `!!document.getElementById("settingspage") && !document.getElementById("settingspage").hidden`,
      { what: "the sheet open", timeoutMs: 15_000 },
    );
    await new Promise((r) => setTimeout(r, 400));
    readings.open = await evaluate<Record<string, unknown>>(chrome, READ);
    const shotOpen = evidence + "/relay-01-sheet-open.png";
    shots.push(shotOpen);
    await screenshot(chrome, shotOpen);
    await pressSelector(chrome, "#settingsclose");
    await new Promise((r) => setTimeout(r, 500));
    readings.after = await evaluate<Record<string, unknown>>(chrome, READ);
    const shotAfter = evidence + "/relay-02-after-close.png";
    shots.push(shotAfter);
    await screenshot(chrome, shotAfter);
    readings.mainFrameNavigations = navs;
    readings.navigatedWithinDocument = within;

    const before = readings.before as Record<string, unknown>;
    const after = readings.after as Record<string, unknown>;
    const btnAfter = (after.btn ?? {}) as Record<string, unknown>;
    ok = after.scrollY === before.scrollY && navs.length === 0 &&
      after.logTopProbe === "top-node" && String(btnAfter.cls ?? "").indexOf("current") < 0;
  } catch (e) {
    readings.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  return { ok, evidence: shots, readings };
}
