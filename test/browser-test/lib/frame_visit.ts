#!/usr/bin/env -S deno run -A
/**
 * **A VISIT BEGINS ON THE CONVERSATION** — card t20261025-022128-31f0, measured on BOTH HOMES in a real
 * browser: loombot's own `/session/<id>`, and the relay's `/server/<id>/session/<id>` (it was `/s/<id>` until
 * 2026-11-16), which is the page a phone actually runs.
 *
 * Xiaohu, 2026-10-24: "opening a session often lands him on the BOARD app frame instead of the
 * conversation." THE ONE SENTENCE THIS MEASURES: DURABLE STATE IS WHAT THE APP KNOWS; SURFACE STATE IS WHAT
 * THIS VISIT CHOSE. The app frame being open is surface; the app's own memory (the board's `showing`) is
 * durable, and a visit must not be able to touch it.
 *
 * EVERY DOOR A PERSON ACTUALLY USES IS A STEP BELOW, and each one is read off the page rather than modelled:
 *
 *   A. the address typed / a bookmark → the doormat. `body[data-app]` is NOT "on", `#log` is on screen, the
 *      frame has no `src`, and no tab is marked `aria-current`. This is also the page a RELOAD gives (F).
 *   B. a press on the app's tab → it opens, and the app's own document is given a fact that only that
 *      document can keep (`#rig-pin` → `#rig-memory`).
 *   C. a fold and an unfold IN ONE VISIT → folds and comes back, and the frame was NOT reloaded (`#rig-at`, the
 *      app document's own load stamp, is unchanged): folding keeps the frame, which is the whole reason a
 *      fold is worth having over a close.
 *   D. away to another session and back → STILL OPEN, because this visit left it open. That is the rule a
 *      restored-from-storage model cannot get right in either direction.
 *   E. folded, then away and back → still FOLDED. The same rule, the other way round.
 *   F. a reload after all of that → the conversation again, and then the tab opens onto what the app
 *      REMEMBERED (`pinned 1`), which is the durable half proving it was not disturbed.
 *   G. the app's own document, fetched at its own address → it is its own document (`window.parent ===
 *      window`), it still remembers, and it has no `#appframes` in it at all: a published app's page is not
 *      this page and this change did not reach it.
 *
 * THE TRAP THIS FILE EXISTS TO AVOID. "The frame was open" and "the app was remembered" were ONE key
 * (`loom.app.<session>`) and three separate things could mount it: the load (`pendingApp`), a switch
 * (`switchTo`), and the reveal — an app's own "somebody asked to see me", which loombot counts and never
 * clears. A rig that only reloads one door passes against a client that fixed one of the three; that is why
 * A and F both read a document whose strip ALREADY holds an app that has been revealed (the rig's app is
 * started with `reveal: true`), and why D arrives at a session whose app was revealed in an earlier visit.
 */
import { type Chrome, evaluate, navigate, pressSelector, screenshot, until } from "./cdp.ts";
// THE EDGE SERVES THE BUNDLE IT WAS RELEASED WITH, so the relay home has to be given THIS TREE's client
// bytes or it measures a client nobody changed (measured: the deployed one still opens the app on arrival,
// 6 checks red, on a tree whose own home was green). CDP substitutes the script; the document, the lease,
// the tunnel and loombot are all real.
import { serveClientFromTree } from "./first_message_repro.ts";
import { gone } from "./rig.ts";

export interface FrameVisitDeps {
  readonly chrome: Chrome;
  /** The machine's own origin — `http://127.0.0.1:<port>` — which serves the LOCAL home at `/session/<id>`. */
  readonly machine: string;
  /** The relay's origin, from the Connect ticket: the EDGE home, a session page at `<relay>/server/<id>/session/<id>`. */
  readonly relay: string;
  /** This rig's device id, for the edge's `/server/<id>/...` app paths and a session's own address. */
  readonly device: string;
  /** The rig's session. Its app is the rig app (`test/browser-test/app/`), already registered. */
  readonly session: string;
  /** A second session with NO app: the row this measurement switches away to and back from. */
  readonly other: string;
  /** This checkout, for the client bytes the relay home is given in place of the deployed bundle. */
  readonly tree: string;
  /** The session's app registrations, straight from loombot: their `reveal` counts are loombot's, never cleared. */
  readonly apps: () => Promise<Array<Record<string, unknown>>>;
  readonly evidence: string;
}

export interface FrameVisitResult {
  readonly ok: boolean;
  readonly evidence: string[];
  readonly readings: Record<string, unknown>;
}

/** MARKED PER DOCUMENT: a new number is a new document, which is the only honest way to read "a reload". */
const INSTRUMENT = `(() => {
  const n = Number(sessionStorage.getItem("rigDocs") || 0) + 1;
  sessionStorage.setItem("rigDocs", String(n));
  window.__docMark = n;
})();`;

/** THE PANEL AND THE CONVERSATION, read in one evaluate so the page cannot move between the readings. */
const READ = `(() => {
  const log = document.getElementById("log");
  const f = document.querySelector("#appframes > iframe:not([hidden])");
  return {
    docMark: window.__docMark ?? null,
    app: document.body.dataset.app || null,
    apps: document.body.dataset.apps || null,
    logDisplay: log ? getComputedStyle(log).display : null,
    frameSrc: f ? (f.getAttribute("src") || "") : null,
    current: !!document.querySelector('#tabs [aria-current="true"]'),
    script: (() => {
      var s = document.querySelector('script[src*="session."]');
      return s ? String(s.getAttribute("src")).split("/").pop() : null;
    })(),
    tabs: document.querySelectorAll("#tabs a").length,
    url: location.href,
  };
})()`;

/** THE APP'S OWN DOCUMENT, read from the parent: what it says, and whether it is still the same load. */
const IN_FRAME = `(() => {
  const f = document.querySelector("#appframes > iframe:not([hidden])");
  let d = null;
  try { d = f && f.contentDocument; } catch (e) { return null; }
  if (!d || d.readyState !== "complete" || !d.body) return null;
  const text = (d.body.textContent || "").replace(/\\s+/g, " ").trim();
  const mem = d.getElementById("rig-memory");
  const at = d.getElementById("rig-at");
  return {
    rig: text.toLowerCase().indexOf("rig app") >= 0,
    memory: mem ? mem.textContent : null,
    at: at ? at.textContent : null,
    topLevel: d.defaultView ? d.defaultView.parent === d.defaultView : null,
    path: d.location ? String(d.location.pathname) : null,
    frameOwned: !!d.querySelector("${gone("#appframe")}"),
  };
})()`;

/** THE APP'S OWN CHOICE, made inside its own document: `#rig-pin` writes the app's storage and `#rig-memory` reads it. */
const PIN = `(() => {
  const f = document.querySelector("#appframes > iframe:not([hidden])");
  let d = null;
  try { d = f && f.contentDocument; } catch (e) { return null; }
  if (!d || !d.body) return null;
  const b = d.getElementById("rig-pin");
  if (!b) return null;
  b.click();
  const mem = d.getElementById("rig-memory");
  return { memory: mem ? mem.textContent : null };
})()`;

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly why?: string;
}

const str = JSON.stringify;

/** ONE HOME, THE WHOLE DOOR LIST. Everything that can be read is read; the checks are the verdicts. */
async function oneHome(
  deps: FrameVisitDeps,
  home: { readonly name: string; readonly url: string; readonly appUrl: string },
  checks: Check[],
  readings: Record<string, unknown>,
): Promise<string[]> {
  const { chrome } = deps;
  const shots: string[] = [];
  // THE CHECK IS CALLED WITH THE HOME'S NAME IN IT, and it lands in the caller's array: a run that stops at
  // step D still reports the ten checks it had made, which is the difference between "the fold never
  // happened" and "nothing ran".
  const check = (name: string, ok: boolean, why?: string): void => {
    const named = home.name + "/" + name;
    checks.push(why === undefined ? { name: named, ok } : { name: named, ok, why });
  };
  const read = () => evaluate<Record<string, unknown>>(chrome, READ);
  const inFrame = () => evaluate<Record<string, unknown> | null>(chrome, IN_FRAME);
  const asked = (r: Record<string, unknown>) => r.app === "on";
  const conversation = (r: Record<string, unknown>) => r.app !== "on" && r.logDisplay !== "none";

  /**
   * **THE MENU FIRST.** Both controls this measurement presses live inside `#appmenu` — the app's tab, and
   * `#appclose`, which is a MENU ITEM (it sat in the top row as "Close the app" until 2026-09-30 and has
   * been "Hide the panel" in the menu since). A press aimed at an element inside a hidden menu is a press
   * at (0,0), a trap this rig has already paid for twice.
   */
  const openTheMenu = async (): Promise<void> => {
    if (
      await evaluate<boolean>(
        chrome,
        `(() => { const m = document.getElementById("appmenu"); return !!m && !m.hidden; })()`,
      )
    ) return;
    await pressSelector(chrome, "#appmenubtn");
    await until(
      chrome,
      `(() => { const m = document.getElementById("appmenu"); return !!m && !m.hidden; })()`,
      {
        what: "the app menu to open",
        timeoutMs: 10_000,
      },
    );
  };

  /** THE APP'S TAB, which lives inside that menu. */
  const openTheTab = async (): Promise<void> => {
    if (await evaluate<boolean>(chrome, `document.body.dataset.app === "on"`)) return;
    await openTheMenu();
    await pressSelector(chrome, "#tabs a");
    await until(chrome, `document.body.dataset.app === "on"`, {
      what: "the app frame to open",
      timeoutMs: 20_000,
    });
    await until(
      chrome,
      `(() => {
      const f = document.querySelector("#appframes > iframe:not([hidden])");
      let d = null;
      try { d = f && f.contentDocument; } catch (e) { return false; }
      return !!(d && d.readyState === "complete" && d.body &&
        (d.body.textContent || "").toLowerCase().indexOf("rig app") >= 0);
    })()`,
      { what: "the app's own page in the frame", timeoutMs: 45_000 },
    );
  };

  /** THE ONE CONTROL THAT HIDES THE PANEL — a menu item, so the menu goes first (see openTheMenu). */
  const hideThePanel = async (): Promise<void> => {
    await openTheMenu();
    await pressSelector(chrome, "#appclose");
    await until(chrome, `document.body.dataset.app !== "on"`, {
      what: "the fold",
      timeoutMs: 10_000,
    });
  };

  /** A ROW IN THE SESSION LIST — the sidebar's door, which switches inside this document (no navigation). */
  const pressRow = async (id: string): Promise<void> => {
    const hit = await evaluate<boolean>(
      chrome,
      `(() => {
        const rows = Array.from(document.querySelectorAll("#wslist a"));
        const want = rows.find((a) => String(a.getAttribute("href") || "").indexOf(${
        str(id)
      }) >= 0);
        if (!want) return false;
        want.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
        return true;
      })()`,
    );
    if (!hit) throw new Error("no row in #wslist for " + id);
    await until(chrome, `location.pathname.indexOf(${str(id)}) >= 0`, {
      what: "the switch to " + id,
      timeoutMs: 20_000,
    });
    await new Promise((r) => setTimeout(r, 400));
  };

  // ── A. THE VISIT DOOR: the address. A load has nothing to restore.
  await navigate(chrome, home.url, { timeoutMs: 60_000 });
  await until(chrome, `document.body.dataset.apps === "some"`, {
    what: "the app strip to hold the rig app",
    timeoutMs: 45_000,
  });
  const a = await read();
  readings.A = a;
  check(
    "A1 the conversation is on top (the log is on screen, the panel is not on)",
    conversation(a),
    str({ app: a.app, logDisplay: a.logDisplay }),
  );
  check(
    "A2 nothing was loaded into the frame",
    a.frameSrc === "",
    str({ frameSrc: a.frameSrc }),
  );
  check("A3 no tab reads as the one on screen", a.current === false, str({ current: a.current }));
  check("A4 the app is in the strip, as a tab", a.tabs === 1, str({ tabs: a.tabs }));
  const firstDoc = a.docMark;
  shots.push(await shot(deps, home.name, "01-arrived", shots));

  // ── B. THE PERSON ASKS FOR IT, and the app makes a choice of its own that only it can keep.
  await openTheTab();
  const b1 = await read();
  check("B1 a press on the tab opens the app", asked(b1), str({ app: b1.app }));
  const pinned = await evaluate<Record<string, unknown> | null>(chrome, PIN);
  const b = await inFrame();
  readings.B = { panel: b1, app: b, pin: pinned };
  check(
    "B2 the app's own document is what the panel is showing",
    b?.rig === true,
    str({ app: b }),
  );
  check(
    "B3 the app keeps its own fact (its own storage, its own document)",
    pinned?.memory === "pinned 1",
    str({ pin: pinned }),
  );

  // ── C. A FOLD LASTS THE VISIT, AND IT KEEPS THE FRAME.
  await hideThePanel();
  const c1 = await read();
  await openTheTab();
  const c2 = await inFrame();
  readings.C = { folded: c1, back: c2 };
  check(
    "C1 the tab hides it, and the conversation comes back",
    c1.app !== "on" && c1.logDisplay !== "none",
  );
  check(
    "C2 folding keeps the frame LOADED, so unfolding is not a reload (its own load stamp is unchanged)",
    c1.frameSrc !== "" && c2?.at === b?.at,
    str({ foldedSrc: c1.frameSrc, at: { now: c2?.at, before: b?.at } }),
  );
  check("C3 with the app's memory untouched by the fold", c2?.memory === "pinned 1", str(c2));

  // ── D. A SWITCH IS NOT A PUT-AWAY.
  await pressRow(deps.other);
  const d1 = await read();
  await pressRow(deps.session);
  await until(chrome, `document.body.dataset.apps === "some"`, {
    what: "the strip back on the rig's session",
    timeoutMs: 30_000,
  });
  const d2 = await read();
  const d3 = await inFrame();
  readings.D = { away: d1, back: d2, app: d3 };
  check(
    "D1 the session with no app of its own lands on its conversation",
    conversation(d1) && d1.docMark === firstDoc,
    str({ app: d1.app, docMark: d1.docMark, firstDoc }),
  );
  check(
    "D2 coming back to the session this visit opened lands on its APP still open",
    asked(d2),
    str({ app: d2.app }),
  );
  check(
    "D3 and the frame is that app again, remembering what it kept",
    d3?.rig === true && d3?.memory === "pinned 1",
    str(d3),
  );

  // ── E. FOLDED IS ALSO THE VISIT'S, THE OTHER WAY ROUND.
  //
  // SAMPLED OVER THREE SECONDS, and not read once: "folded" and "folded, then opened a moment later" are
  // different findings, and a single reading at the wrong instant reports the second as the first. The
  // timeline says which, and the app's own reveal count (loombot's, never cleared) says whether it was the
  // app ASKING to be shown during this visit — which is a reveal, and correct — or the panel restoring a
  // frame, which is the bug this card is about.
  await hideThePanel();
  const revealBefore = await deps.apps();
  await pressRow(deps.other);
  await pressRow(deps.session);
  const timeline: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const at = await read();
    timeline.push({ ms: (i + 1) * 150, app: at.app, logDisplay: at.logDisplay });
    if (at.app === "on") break;
  }
  const e = await read();
  const revealAfter = await deps.apps();
  readings.E = { final: e, timeline, reveal: { before: revealBefore, after: revealAfter } };
  check(
    "E1 a fold made in this visit is not undone by leaving and coming back",
    conversation(e),
    str({
      app: e.app,
      logDisplay: e.logDisplay,
      timeline: timeline.find((t) => t.app === "on") ?? "folded at every sample",
      reveal: { before: revealBefore, after: revealAfter },
    }),
  );

  // ── F. A RELOAD IS A NEW VISIT — the door the report came in by.
  await openTheTab();
  const beforeReload = await read();
  await navigate(chrome, home.url, { timeoutMs: 60_000 });
  await until(chrome, `document.body.dataset.apps === "some"`, {
    what: "the strip after the reload",
    timeoutMs: 45_000,
  });
  const f1 = await read();
  const afterF: Record<string, unknown> = { before: beforeReload, reloaded: f1 };
  readings.F = afterF;
  check(
    "F1 the reload is a NEW document (a new mark), and it lands on the conversation",
    f1.docMark !== firstDoc && conversation(f1),
    str({ docMark: f1.docMark, firstDoc, app: f1.app, logDisplay: f1.logDisplay }),
  );
  check(
    "F2 with nothing loaded into the frame",
    f1.frameSrc === "",
    str({ frameSrc: f1.frameSrc }),
  );
  shots.push(await shot(deps, home.name, "02-reloaded", shots));
  // AND THE DURABLE HALF: opened when opened, it is what the app remembers.
  await openTheTab();
  const f2 = await inFrame();
  afterF.opened = f2;
  check(
    "F3 opened after a reload, the app is on what it remembered — the durable half survived every visit above",
    f2?.memory === "pinned 1",
    str({ memory: f2?.memory }),
  );

  // ── G. A PUBLISHED APP'S OWN PAGE IS ITS OWN DOCUMENT.
  await navigate(chrome, home.appUrl, { timeoutMs: 45_000 });
  const g = await evaluate<Record<string, unknown> | null>(
    chrome,
    `(() => {
      const mem = document.getElementById("rig-memory");
      const body = document.body ? (document.body.textContent || "").toLowerCase() : "";
      return {
        topLevel: window.parent === window,
        rig: body.indexOf("rig app") >= 0,
        memory: mem ? mem.textContent : null,
        panelHere: !!document.getElementById("appframes"),
        owner: document.getElementById("rig-at") ? "the app's own document" : "not the app's page",
      };
    })()`,
  );
  readings.G = g;
  check(
    "G1 fetched at its own address the app page is a TOP-LEVEL document, with no panel in it",
    g?.topLevel === true && g?.panelHere === false && g?.rig === true,
    str(g),
  );
  check(
    "G2 and it opens on its own memory, unaffected by every fold and visit above",
    g?.memory === "pinned 1",
    str({ memory: g?.memory }),
  );
  shots.push(await shot(deps, home.name, "03-app-own-page", shots));
  return shots;
}

/** A screenshot in the evidence folder, named per home and step. */
async function shot(
  deps: FrameVisitDeps,
  home: string,
  what: string,
  already: string[],
): Promise<string> {
  const path = deps.evidence + "/frame-visit-" + home + "-" + what + ".png";
  await screenshot(deps.chrome, path);
  already.push(path);
  return path;
}

export async function frameVisitOnBothHomes(deps: FrameVisitDeps): Promise<FrameVisitResult> {
  const evidence: string[] = [];
  const readings: Record<string, unknown> = {};
  const checks: Check[] = [];
  let ok = false;
  try {
    // A PHONE, because that is where the report came from (and where the panel covers the conversation
    // rather than sitting beside it).
    await deps.chrome.cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    try {
      await deps.chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });
    } catch (e) {
      readings.instrument = e instanceof Error ? e.message : String(e);
    }
    // **THIS TREE'S CLIENT ON THE RELAY HOME, AND NOT AS AN OPTION.** The edge serves the bundle it was
    // released with, so measuring `/s/<id>` against it measures a client that does not have this change —
    // which is exactly how the first run of this file read: the tree's own home green, the relay home
    // opening the app on arrival, six checks red, and nothing wrong with the fix. The receipt is the number
    // of script substitutions: zero means the reading is about the deployment, not this tree.
    // THE COUNT IS READ AT THE END AND NOT HERE: `served()` is the number of script requests answered with
    // this tree's bytes, and a browser asks for a script only when it NAVIGATES. Read here it is always 0 —
    // a receipt that says "nothing was substituted" about a run that substituted everything.
    let substituted: (() => number) | null = null;
    const treeClient: Record<string, unknown> = {};
    try {
      const served = await serveClientFromTree(deps.chrome, deps.tree);
      substituted = served.served;
      treeClient.url = served.url.split("/").pop();
      treeClient.bytes = served.bytes;
    } catch (e) {
      treeClient.failed = e instanceof Error ? e.message : String(e);
    }
    readings.treeClient = treeClient;
    const homes = [
      {
        name: "local",
        url: deps.machine + "/session/" + encodeURIComponent(deps.session),
        appUrl: deps.machine + "/session/" + encodeURIComponent(deps.session) + "/app/rig/",
      },
      {
        name: "relay",
        url: deps.relay + "/server/" + deps.device + "/session/" + encodeURIComponent(deps.session),
        appUrl: deps.relay + "/server/" + encodeURIComponent(deps.device) + "/session/" +
          encodeURIComponent(deps.session) + "/app/rig/",
      },
    ];
    for (const home of homes) {
      const bag: Record<string, unknown> = {};
      readings[home.name] = bag;
      try {
        evidence.push(...await oneHome(deps, home, checks, bag));
      } catch (e) {
        checks.push({
          name: home.name + "/stopped",
          ok: false,
          why: e instanceof Error ? (e.message ?? String(e)) : String(e),
        });
      }
    }
    ok = checks.every((c) => c.ok);
    // WHAT THE EDGE'S OWN DOCUMENT ASKED THE BROWSER FOR, and how many times it was handed this tree's
    // bytes instead. Equal names would mean the deployment IS this tree, which it is not until a deploy.
    treeClient.served = substituted ? substituted() : 0;
    // WHICH SCRIPT THE EDGE'S OWN DOCUMENT NAMED, read off the relay home's arrival: a name equal to
    // `treeClient.url` would mean the deployment IS this tree, and `served` would have nothing to do.
    const relayArrival = (readings.relay as Record<string, unknown> | undefined)?.A;
    treeClient.deployed = (relayArrival as Record<string, unknown> | undefined)?.script ?? null;
  } catch (e) {
    readings.error = e instanceof Error ? (e.stack ?? e.message) : String(e);
  }
  readings.checks = checks;
  return { ok, evidence, readings };
}
