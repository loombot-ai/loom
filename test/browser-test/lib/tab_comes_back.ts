#!/usr/bin/env -S deno run -A
/**
 * THE TAB THAT WAS ALREADY OPEN (card t20261029-022715-5649).
 *
 * OWNER, 2026-10-29: "现在我经常会去一个已经打开的tab会连不上，需要我刷新" — going back to a tab that was
 * already open often leaves it unable to connect, and only a refresh brings it back.
 *
 * THIS FILE IS THE REPRODUCTION AND NOT THE FIX. It hides the relay client's own panel (a real tab on
 * relay.loombot.ai, a real machine dialled in from this checkout, the real production relay), kills the
 * machine while the tab is away, brings the tab back WITHOUT a reload, and records every socket the page
 * opened or closed — with its code, its reason and the instant — plus the phase it reports, the rows it
 * draws and the sentence it says. The answer to "why does it need a refresh" is in those events, so they
 * are printed whether the page recovers or not.
 *
 * WHAT IS REAL AND WHAT IS NOT:
 *
 *   real  Chrome over CDP, a real document at the relay's origin, the relay's own production socket, a
 *         loombot from this checkout on a real pty in its own workdir, and the page's own bytes (the
 *         caller substitutes this tree's bundle for the deployed one — that is what makes a fix measurable
 *         before it is deployed).
 *   not   the HIDING. Chrome will not throttle a tab a rig can reach, so "the tab went to the background"
 *         is emulated the way the platform reports it: `document.visibilityState` is redefined and
 *         `visibilitychange` is dispatched, which is exactly the event and the read the page acts on
 *         (`client/platform.relay.js` `onVisibility`). What is NOT emulated is the timer throttling that
 *         goes with it, so a deadline that would fire LATE in a hidden tab fires on time here — which is
 *         the generous direction: whatever this rig finds, a real hidden tab finds too.
 *
 * THE SEQUENCE, twice, because the two absences are different questions:
 *
 *   A  a LONG hide (12 s, past every deadline the page holds) with the machine dead throughout it;
 *   B  a SHORT hide (4 s — the tab switch a person actually makes) with the machine dead throughout it.
 *
 * and in both: the machine is restarted a few seconds after the tab comes back, and the tab is watched for
 * it. A page that needs a refresh fails both; a page that redials on its own passes both.
 */
import { type Chrome, evaluate, navigate, screenshot, until } from "./cdp.ts";

export interface TabDeps {
  chrome: Chrome;
  /** The relay's origin: the document, the socket and the page's own storage all live here. */
  relay: string;
  session: string;
  device: string;
  evidence: string;
  /** End the machine, the way a person restarting it does: its own pty gets a ^C and its process ends. */
  stopMachine: () => Promise<void>;
  /** Bring it back on the same workdir (so the same device key) and say when its own line said so. */
  startMachine: () => Promise<string>;
  /**
   * MAKE THE BROWSER THIS PAGE'S AGAIN, on the machine that is running NOW, and say what it did.
   *
   * A RESTARTED MACHINE FORGETS THE BROWSER'S SESSION - it is in memory - so the caller's own teardown (an
   * Unbind through that session) would answer 401 and leave a machine row on the account for a safety net to
   * sweep. One navigate to the pairing page is the same door a person uses, and this is the rig putting the
   * world back the way it found it rather than a step of the measurement.
   */
  repairPairing: () => Promise<string>;
}

export interface TabResult {
  ok: boolean;
  readings: Record<string, unknown>;
  evidence: string[];
}

/** One socket the page opened, as the page's own events reported it. */
interface SockSlot {
  n: number;
  url: string;
  openedAt: number | null;
  closedAt: number | null;
  code: number | null;
  reason: string;
  erroredAt: number | null;
}

/** Everything the page will say about itself in one read. */
interface Read {
  at: number;
  vis: string;
  phase: string;
  why: string | null;
  status: string;
  msg: string;
  rows: number;
  sock: SockSlot[];
  visLog: Array<{ at: number; state: string }>;
  relinks: number;
  deadline: { started?: number; expired?: number; expiredAt?: number } | null;
  resume: { hiddenFor?: number | null; redialed?: number; probed?: number; missed?: number } | null;
  probe: { asked?: number; alive?: boolean; at?: number } | null;
}

/**
 * THE RECORDER, INSTALLED BEFORE THE PAGE'S OWN SCRIPT RUNS (`Page.addScriptToEvaluateOnNewDocument`).
 *
 * It wraps `window.WebSocket` — the socket the RELAY link is — and it is a subclass rather than a shim, so
 * the page's transport sees a real `WebSocket` with its statics and its prototype intact. The page's SECOND
 * socket (a conversation, which is `relay/peer_ws.ts` over the tunnel and not a browser socket at all) is
 * not wrapped: it is read from the DOM, which is where a person sees it.
 */
const RECORD = String.raw`(() => {
  if (window.__rig) return true;
  const rig = { t0: Date.now(), sock: [], vis: [] };
  window.__rig = rig;
  const Real = window.WebSocket;
  class Watched extends Real {
    constructor(url, protocols) {
      super(url, protocols);
      const slot = {
        n: rig.sock.length + 1,
        url: String(url).replace(/ticket=[^&]*/, "ticket=…"),
        openedAt: null, closedAt: null, code: null, reason: "", erroredAt: null,
      };
      rig.sock.push(slot);
      this.addEventListener("open", () => { slot.openedAt = Date.now(); });
      this.addEventListener("close", (e) => {
        slot.closedAt = Date.now();
        slot.code = e.code;
        slot.reason = String(e.reason || "");
      });
      this.addEventListener("error", () => { slot.erroredAt = Date.now(); });
    }
  }
  window.WebSocket = Watched;
  document.addEventListener("visibilitychange", () => {
    rig.vis.push({ at: Date.now(), state: document.visibilityState });
  });
  return true;
})()`;

/** THE PAGE'S OWN ANSWERS, in one object: what a person sees, and what the link says it is. */
const READ = String.raw`(() => {
  const rig = window.__rig || { sock: [], vis: [], t0: Date.now() };
  const peer = window.__peer || {};
  const dial = window.__dial || {};
  const el = (id) => document.getElementById(id);
  return {
    at: Date.now(),
    vis: document.visibilityState,
    phase: typeof peer.phase === "string" ? peer.phase : "",
    why: typeof peer.why === "string" ? peer.why : null,
    status: (el("status") && el("status").textContent) || "",
    msg: (el("composermsg") && el("composermsg").textContent) || "",
    rows: document.querySelectorAll("#wslist > *").length,
    sock: rig.sock.slice(),
    visLog: rig.vis.slice(),
    relinks: typeof dial.relinks === "number" ? dial.relinks : -1,
    deadline: dial.deadline || null,
    resume: dial.resume || null,
    probe: dial.probe || null,
  };
})()`;

/** THE HIDING, AS THE PLATFORM REPORTS IT — the state, then the one event the page listens for. */
const HIDE = String.raw`(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
  document.dispatchEvent(new Event("visibilitychange"));
  return document.visibilityState;
})()`;

/** THE RETURN, the same way round: the state first, so the handler acts on what it read. */
const SHOW = String.raw`(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
  document.dispatchEvent(new Event("visibilitychange"));
  return document.visibilityState;
})()`;

/** A page that is connected and drawing rows: the state a person's eye is on before he switches away. */
const CONNECTED = String.raw`(() => {
  const peer = window.__peer || {};
  if (peer.phase !== "ready") return null;
  const rows = document.querySelectorAll("#wslist > *").length;
  return rows > 0 ? { phase: peer.phase, rows: rows } : null;
})()`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What one hide-and-return case recorded. */
interface CaseRun {
  name: string;
  hideMs: number;
  watchMs: number;
  before: Read | null;
  /** Why this case could not even begin, when the page would not come up connected on a FRESH document. */
  startFailure: string | null;
  hiddenAt: number;
  killedAt: number;
  returnedAt: number;
  reads: Read[];
  restartAt: number | null;
  machineLine: string;
  recoveredAt: number | null;
  dialedAfterReturn: boolean;
  firstDialAfterReturn: number | null;
  verdict: string;
}

/**
 * THE EVENT LOG AS A PERSON CAN READ IT: one line per socket, in the order the page opened them, with the
 * close code and reason where there was one — the thing the card asks for, and the thing a report needs.
 */
function socketLines(sock: SockSlot[], t0: number): string[] {
  const at = (ms: number | null) => ms === null ? "—" : "+" + ((ms - t0) / 1000).toFixed(2) + "s";
  return sock.map((s) =>
    "#" + s.n + " " + s.url.replace(/^wss?:\/\//, "") +
    " open " + at(s.openedAt) +
    (s.closedAt === null ? "" : " close " + at(s.closedAt) + " code=" + String(s.code) +
      (s.reason ? " reason=" + JSON.stringify(s.reason) : "")) +
    (s.erroredAt === null ? "" : " error " + at(s.erroredAt))
  );
}

/** One case: connected, hidden, machine killed, returned, machine restarted, watched. */
async function oneCase(
  deps: TabDeps,
  spec: { name: string; hideMs: number; restartAfterMs: number; watchMs: number },
): Promise<CaseRun> {
  const { chrome } = deps;
  // ── A FRESH DOCUMENT, so the case begins in the state a person's tab is in: visible, connected, rows.
  // AND THE FAILURE TO GET THERE IS A READING, NOT AN EXCEPTION: a page that cannot come up connected even
  // after a reload is a machine that is not there, and the report has to say so rather than lose the case.
  await navigate(
    chrome,
    deps.relay + "/server/" + deps.device + "/session/" + encodeURIComponent(deps.session),
    {
      timeoutMs: 60_000,
    },
  );
  let before: Read | null = null;
  let startFailure: string | null = null;
  try {
    await until(chrome, CONNECTED, { what: "a connected panel with rows", timeoutMs: 90_000 });
    before = await evaluate<Read>(chrome, READ);
  } catch (e) {
    startFailure = e instanceof Error ? e.message : String(e);
  }
  await screenshot(chrome, deps.evidence + "/" + spec.name + "-1-connected.png");
  if (startFailure !== null) {
    return {
      name: spec.name,
      hideMs: spec.hideMs,
      watchMs: spec.watchMs,
      before: null,
      startFailure,
      hiddenAt: 0,
      killedAt: 0,
      returnedAt: 0,
      reads: [],
      restartAt: null,
      machineLine: "",
      recoveredAt: null,
      dialedAfterReturn: false,
      firstDialAfterReturn: null,
      verdict: "the page did not come up connected on a FRESH document: " + startFailure,
    };
  }

  // ── HIDDEN.
  const hiddenAt = Date.now();
  await evaluate<string>(chrome, HIDE);
  await sleep(250);
  // ── THE MACHINE DIES WHILE THE TAB IS AWAY: the relay retires this page's socket, which is the close the
  // page is supposed to act on.
  await deps.stopMachine();
  const killedAt = Date.now();

  await sleep(spec.hideMs);

  // ── BACK, WITHOUT A RELOAD. Every instant below is measured from here.
  const returnedAt = Date.now();
  await evaluate<string>(chrome, SHOW);
  await screenshot(chrome, deps.evidence + "/" + spec.name + "-2-returned.png");

  const reads: Read[] = [await evaluate<Read>(chrome, READ)];
  const end = returnedAt + spec.watchMs;
  let restartAt: number | null = null;
  let machineLine = "";
  let restarted = false;
  let recoveredAt: number | null = null;
  while (Date.now() < end) {
    await sleep(250);
    const read = await evaluate<Read>(chrome, READ);
    reads.push(read);
    if (recoveredAt === null && read.rows > 0 && read.phase === "ready") recoveredAt = read.at;
    // THE MACHINE COMES BACK A FEW SECONDS AFTER THE TAB DOES — the case a person actually hits: he left the
    // tab, the machine restarted, he came back.
    if (!restarted && Date.now() - returnedAt >= spec.restartAfterMs) {
      restarted = true;
      restartAt = Date.now();
      machineLine = await deps.startMachine();
    }
    if (recoveredAt !== null) break;
  }
  const after = await evaluate<Read>(chrome, READ);
  reads.push(after);
  await screenshot(chrome, deps.evidence + "/" + spec.name + "-3-watched.png");

  // ── THE TWO FACTS THE CARD ASKS FOR, read off the page's own socket events.
  const dialed = after.sock.filter((s) => s.openedAt !== null && s.openedAt >= returnedAt);
  const firstDialAfterReturn = dialed.length === 0 ? null : dialed[0].openedAt;
  const verdict = recoveredAt !== null
    ? "reconnected by itself " + ((recoveredAt - returnedAt) / 1000).toFixed(1) +
      "s after the tab came back"
    : "NO RECONNECTION in " + (spec.watchMs / 1000).toFixed(0) + "s: phase " +
      JSON.stringify(after.phase) +
      ", rows " + after.rows + ", status " + JSON.stringify(after.status) +
      (after.msg ? ", sentence " + JSON.stringify(after.msg) : "") +
      (dialed.length === 0
        ? ", and it never dialled"
        : ", though it dialled " + dialed.length + " time(s)");

  // THE NEXT CASE NEEDS A MACHINE, and this one may have ended with it still dead: start it here rather than
  // discover it at the next case's first wait.
  if (!restarted) {
    restartAt = Date.now();
    machineLine = await deps.startMachine();
  }
  return {
    name: spec.name,
    hideMs: spec.hideMs,
    watchMs: spec.watchMs,
    before,
    startFailure: null,
    hiddenAt,
    killedAt,
    returnedAt,
    reads,
    restartAt,
    machineLine,
    recoveredAt,
    dialedAfterReturn: dialed.length > 0,
    firstDialAfterReturn,
    verdict,
  };
}

/**
 * THE SCENARIO. Two absences, both with the machine dead inside them, both measured on the page's own
 * socket events. `ok` is false if either case needed a reload.
 */
export async function tabComesBack(deps: TabDeps): Promise<TabResult> {
  const { chrome } = deps;
  await Deno.mkdir(deps.evidence, { recursive: true });
  // THE RECORDER FIRST, BEFORE ANY DOCUMENT OF THIS RUN LOADS.
  const armed = await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
  const identifier = String((armed.result as { identifier?: string })?.identifier ?? "");
  const cases: CaseRun[] = [];
  // EACH CASE STANDS ON ITS OWN: one that throws has its own message recorded and the other still runs, because
  // a run that loses both readings to one exception has to be done again from the machine row up.
  const specs = [
    { name: "A-long-hide", hideMs: 12_000, restartAfterMs: 6_000, watchMs: 40_000 },
    { name: "B-short-hide", hideMs: 4_000, restartAfterMs: 5_000, watchMs: 40_000 },
  ];
  try {
    for (const spec of specs) {
      try {
        cases.push(await oneCase(deps, spec));
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        cases.push({
          name: spec.name,
          hideMs: spec.hideMs,
          watchMs: spec.watchMs,
          before: null,
          startFailure: why,
          hiddenAt: 0,
          killedAt: 0,
          returnedAt: 0,
          reads: [],
          restartAt: null,
          machineLine: "",
          recoveredAt: null,
          dialedAfterReturn: false,
          firstDialAfterReturn: null,
          verdict: "the case threw: " + why,
        });
      }
    }
  } finally {
    if (identifier !== "") {
      await chrome.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }
  }

  const ok = cases.every((c) => c.recoveredAt !== null);
  const evidence: string[] = [];
  const readings: Record<string, unknown> = { cases: cases.map(record) };
  // THE MACHINE THE LAST CASE LEFT RUNNING IS NOT THE ONE THE BROWSER PAIRED WITH, so the pairing is put back
  // before the caller tears anything down.
  try {
    readings.pairing = await deps.repairPairing();
  } catch (e) {
    readings.pairing = "not repaired: " + (e instanceof Error ? e.message : String(e));
  }
  for (const c of cases) {
    evidence.push(
      c.name + ": hidden " + (c.hideMs / 1000) + "s with the machine killed; " + c.verdict,
    );
    const last = c.reads.length === 0 ? null : c.reads[c.reads.length - 1];
    if (last === null) continue;
    for (const line of socketLines(last.sock, c.returnedAt)) evidence.push("   " + line);
  }
  await Deno.writeTextFile(
    deps.evidence + "/tab-comes-back.json",
    JSON.stringify(readings, null, 2),
  );
  return { ok, readings, evidence };
}

/** The record, minus the samples: the report wants the events and the two instants that matter. */
function record(c: CaseRun): Record<string, unknown> {
  const last = c.reads.length === 0 ? null : c.reads[c.reads.length - 1];
  return {
    name: c.name,
    hideMs: c.hideMs,
    verdict: c.verdict,
    ok: c.recoveredAt !== null,
    startFailure: c.startFailure,
    connectedBefore: c.before === null ? null : {
      phase: c.before.phase,
      rows: c.before.rows,
      sock: c.before.sock.length,
      // WHICH PAGE'S BYTES THESE READINGS CAME FROM, and it is read off the page rather than trusted:
      // `__dial.deadline` is the probe the DELETED handshake clock wrote, so "none" is this tree's page and
      // "present" is the deployed one — the difference between measuring a fix and measuring a release.
      clockProbe: c.before.deadline === null ? "none" : "present",
    },
    instants: {
      hiddenAt: c.hiddenAt,
      machineKilledAt: c.killedAt,
      returnedAt: c.returnedAt,
      machineRestartedAt: c.restartAt,
      recoveredAt: c.recoveredAt,
      msToRecover: c.recoveredAt === null ? null : c.recoveredAt - c.returnedAt,
    },
    dialedAfterReturn: c.dialedAfterReturn,
    firstDialAfterReturn: c.firstDialAfterReturn,
    sockets: last === null ? [] : last.sock,
    visibility: last === null ? [] : last.visLog,
    after: last === null ? null : {
      phase: last.phase,
      why: last.why,
      status: last.status,
      msg: last.msg,
      rows: last.rows,
      relinks: last.relinks,
      deadline: last.deadline,
      resume: last.resume,
      probe: last.probe,
    },
    samples: c.reads.length,
    machineLine: c.machineLine,
  };
}
