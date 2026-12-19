#!/usr/bin/env -S deno run -A
/**
 * THE TAB PAST THE RELAY'S CEILING ON ONE MACHINE - the fourth since 2026-11-08, the third when this was written
 * (card t20261103-162746-54c1; the count moved to three in card t20261108-223136-1d7c).
 *
 * WHAT THE OWNER SAID: "the full-map question is not loombot's to answer - the relay already knows the real
 * socket count." The relay counts sockets and refuses the one past the ceiling with 4006, whose words are
 * retryable; loombot used to answer a surplus join with {"peer":"drop"} when its OWN map was full, and the relay
 * turned that into 1008 "the device ended this session" - a terminal sentence, on the glass, for a machine that
 * was fine.
 *
 * SO THIS IS THE OWNER'S SCREEN, FOUR TIMES. Four real tabs on ONE machine through the REAL relay, which admits
 * the first `MAX_CLIENT_SOCKETS_PER_DEVICE` of them (three now) and refuses the next with 4006 and its
 * account-page advice, NEVER with "the device ended this session"; closing one tab brings the refused one back
 * WITHOUT A RELOAD, because the page keeps asking on the absent window's slow cadence. THE COUNT IS READ FROM
 * THE WIRE'S OWN MODULE (`relay/protocol.ts`), so this rig moves with it rather than pinning a second copy.
 *
 * WHAT IS REAL: Chrome over CDP, the deployed document and the deployed relay, a loombot from the checkout this
 * file is run from, the account's own Connect door for each tab's ticket, and every tab's own DOM. Nothing about
 * the tabs is emulated: each is a real target with a real socket, and its close code is read off the browser's
 * own close event.
 *
 * AND THE NAME OF THE FILE IS THE OLD ONE. `third_tab.ts` is what the refused tab was called when the ceiling was
 * two; renaming it would rename the rig's own flag (`--third-tab`) and the step that reports it, which is a
 * separate change from moving a number.
 */

import { MAX_CLIENT_SOCKETS_PER_DEVICE } from "../../../relay/protocol.ts";

export interface ThirdTabDeps {
  chrome: {
    cdp: { send: (m: string, p?: Record<string, unknown>) => Promise<Record<string, unknown>> };
    port: number;
  };
  /** The relay's origin, as the account's own Connect redirect named it. */
  relay: string;
  /** POST /account/devices/<id>/use with the account cookie, and answer the 303's location. */
  connect: () => Promise<string>;
  /** Every line loombot has said, with the pairing code already removed. */
  machineLines: () => string[];
  evidence: string;
}

export interface ThirdTabResult {
  ok: boolean;
  readings: Record<string, unknown>;
  evidence: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One page target, over its OWN CDP socket: launchChrome attaches to one tab, and these are others. */
interface Tab {
  readonly id: string;
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  close(): void;
}

/**
 * THE RECORDER, INSTALLED BEFORE THE PAGE'S SCRIPT RUNS, IN EACH NEW TAB.
 *
 * The transport socket is wrapped as a SUBCLASS so the page's own code sees a real WebSocket with its statics
 * intact (an own handler on the instance is ignored by the browser, measured in `tab_comes_back.ts`), and what
 * it records is the ONE fact this card is about: the close CODE and REASON the relay sent that tab.
 */
const RECORD = String.raw`(() => {
  if (window.__third) return true;
  const rig = { sock: [], marker: String(Math.random()).slice(2, 10) };
  window.__third = rig;
  const Real = window.WebSocket;
  class Watched extends Real {
    constructor(url, protocols) {
      super(url, protocols);
      const slot = { n: rig.sock.length + 1, url: String(url).replace(/ticket=[^&]*/, "ticket=x"),
        openedAt: null, closedAt: null, code: null, reason: "" };
      rig.sock.push(slot);
      this.addEventListener("open", () => { slot.openedAt = Date.now(); });
      this.addEventListener("close", (e) => { slot.closedAt = Date.now(); slot.code = e.code; slot.reason = String(e.reason || ""); });
    }
  }
  window.WebSocket = Watched;
  return true;
})()`;

/** What a tab says about itself, as one read: the DOM's own words and the socket's own history. */
const READ = String.raw`(() => {
  const rig = window.__third || { sock: [], marker: "" };
  const el = (id) => document.getElementById(id);
  const trim = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  return {
    at: Date.now(),
    href: location.href.replace(/ticket=[^&]*/, "ticket=x"),
    marker: rig.marker,
    sock: rig.sock,
    status: trim(el("status") && el("status").textContent, 200),
    text: trim(document.body && document.body.innerText, 600),
    composer: trim(el("composermsg") && el("composermsg").textContent, 300),
    where: trim(el("wherename") && el("wherename").textContent, 120),
  };
})()`;

/** Poll one tab until `fn(read)` is true, or say what it last read. */
async function until(
  tab: Tab,
  fn: (read: Record<string, unknown>) => boolean,
  what: string,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  for (;;) {
    try {
      last = await tab.evaluate<Record<string, unknown>>(READ);
      if (fn(last)) return last;
    } catch { /* the tab is mid-navigation: no document yet */ }
    if (Date.now() > deadline) {
      throw new Error(
        "timed out waiting for " + what + " - last read: " + JSON.stringify(last).slice(0, 600),
      );
    }
    await sleep(250);
  }
}

/** The machine's own count of live browser sessions, off its `joined/left (N sessions)` lines. */
function sessions(lines: string[]): number {
  let n = 0;
  for (const line of lines) {
    const m = /peer=\d+ (?:joined|left|evicted) \((\d+) sessions\)/.exec(line);
    if (m) n = Number(m[1]);
  }
  return n;
}

/** A new tab: about:blank, the recorder installed, THEN the ticket URL - so the socket is watched from birth. */
async function openTab(deps: ThirdTabDeps, url: string): Promise<Tab> {
  const made = await deps.chrome.cdp.send("Target.createTarget", { url: "about:blank" });
  const id = String((made.result as { targetId?: string })?.targetId ?? "");
  const list = await (await fetch("http://127.0.0.1:" + deps.chrome.port + "/json/list"))
    .json() as Array<{
      id: string;
      webSocketDebuggerUrl: string;
    }>;
  const target = list.find((t) => t.id === id);
  if (!target?.webSocketDebuggerUrl) throw new Error("the new tab has no CDP socket");
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("no CDP socket on the new tab"));
  });
  let next = 1;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (typeof m.id === "number") {
      const done = waiting.get(m.id);
      if (done) {
        waiting.delete(m.id);
        done((m.result ?? {}) as Record<string, unknown>);
      }
    }
  };
  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const n = next++;
      waiting.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const tab: Tab = {
    id,
    send,
    async evaluate<T>(expression: string): Promise<T> {
      const r = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      }) as { result?: { value?: T }; exceptionDetails?: unknown };
      if (r.exceptionDetails) {
        throw new Error("tab threw: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
      }
      return r.result?.value as T;
    },
    close() {
      ws.close();
    },
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
  await send("Page.navigate", { url });
  return tab;
}

export async function thirdTab(deps: ThirdTabDeps): Promise<ThirdTabResult> {
  const evidence: string[] = [];
  const readings: Record<string, unknown> = {};
  const tabs: Tab[] = [];
  const shot = async (tab: Tab, name: string): Promise<void> => {
    const r = await tab.send("Page.captureScreenshot", { format: "png" }) as { data?: string };
    if (typeof r.data !== "string") return;
    const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    await Deno.writeFile(deps.evidence + "/" + name, bytes);
    evidence.push("screenshot " + name + " (" + bytes.length + " bytes)");
  };

  try {
    // ── 1. THE FIRST TAB. Every tab here is opened the same way, by the door a person uses: the account's own
    // Connect, one ticket per tab (a lease lives in sessionStorage, which is that tab's, so a tab cannot borrow
    // another's). This one is also the control: the machine must accept it before anything is measured.
    const tab1 = await openTab(deps, await deps.connect());
    tabs.push(tab1);
    const read1 = await until(
      tab1,
      (read) => (read.sock as Array<{ openedAt?: number | null }>).some((s) => s.openedAt != null),
      "the first tab to open a socket at the relay",
      60_000,
    );
    readings.first = read1;
    readings.machineSessionsAfterFirst = sessions(deps.machineLines());
    evidence.push(
      "the first tab: where=" + JSON.stringify(read1.where) + ", sockets=" +
        JSON.stringify(read1.sock),
    );
    evidence.push(
      "the machine's own count with one tab: " + JSON.stringify(readings.machineSessionsAfterFirst),
    );

    // ── 2. THE SECOND TAB. Its own ticket off the account's own door, its own socket, its own lease.
    const tab2 = await openTab(deps, await deps.connect());
    tabs.push(tab2);
    const read2 = await until(
      tab2,
      (read) => (read.sock as Array<{ openedAt?: number | null }>).some((s) => s.openedAt != null),
      "the second tab to open a socket at the relay",
      90_000,
    );
    readings.second = read2;
    readings.machineSessionsAfterSecond = sessions(deps.machineLines());
    await shot(tab2, "02-second-tab.png");
    evidence.push(
      "the second tab: where=" + JSON.stringify(read2.where) + ", sockets=" +
        JSON.stringify(read2.sock),
    );
    evidence.push(
      "the machine's own count with two tabs: " +
        JSON.stringify(readings.machineSessionsAfterSecond),
    );

    // ── 3. THE THIRD TAB, AND IT IS ADMITTED. The ceiling is three since 2026-11-08, so this socket is one a
    // person is entitled to - the phone, the laptop's panel, and the one more window they actually opened. Before
    // that card this was the tab the relay refused, and every number below moved with the constant.
    const tab3 = await openTab(deps, await deps.connect());
    tabs.push(tab3);
    const read3 = await until(
      tab3,
      (read) => (read.sock as Array<{ openedAt?: number | null }>).some((s) => s.openedAt != null),
      "the third tab to open a socket at the relay",
      90_000,
    );
    readings.third = read3;
    readings.machineSessionsAfterThird = sessions(deps.machineLines());
    await shot(tab3, "03-third-tab.png");
    evidence.push(
      "the third tab, ADMITTED: where=" + JSON.stringify(read3.where) + ", sockets=" +
        JSON.stringify(read3.sock),
    );
    evidence.push(
      "the machine's own count with three tabs: " +
        JSON.stringify(readings.machineSessionsAfterThird),
    );

    // ── 4. THE FOURTH TAB. This is the card: the RELAY refuses it with 4006 and its account-page advice.
    const tab4 = await openTab(deps, await deps.connect());
    tabs.push(tab4);
    const read4 = await until(
      tab4,
      (read) =>
        String(read.composer ?? "") !== "" ||
        (read.sock as Array<{ code?: number | null }>).some((s) => s.code === 4006),
      "the fourth tab to be told something",
      90_000,
    );
    readings.fourth = read4;
    readings.machineSessionsAfterFourth = sessions(deps.machineLines());
    await shot(tab4, "04-fourth-tab.png");
    // THE WHOLE OF WHAT THE TAB SAYS, body text included: a sentence a person reads can live in the panel, in the
    // status row or in the composer line, and this case is about what a person is TOLD.
    const fourthText = [read4.composer, read4.status, read4.where, read4.text].join(" ");
    const sockets = (read4.sock as Array<Record<string, unknown>>) ?? [];
    // THE NUMBER IN THE SENTENCE IS THE RELAY'S OWN CONSTANT, imported rather than spelled in a regex: a
    // hard-coded count here is a second place the ceiling is written and the first thing to drift when it moves.
    const saidRoom = /close one on your account page/i.test(fourthText) ||
      fourthText.includes("already has " + MAX_CLIENT_SOCKETS_PER_DEVICE + " client sockets") ||
      sockets.some((s) => s.code === 4006);
    const saidEnded = /ended this session/i.test(fourthText);
    evidence.push(
      "THE FOURTH TAB, on the glass: " + JSON.stringify(String(read4.composer ?? "").slice(0, 220)),
    );
    evidence.push("its own socket(s): " + JSON.stringify(sockets));
    evidence.push(
      "it named the limit and the account page: " + saidRoom +
        "; it said the session was ENDED: " + saidEnded,
    );
    evidence.push(
      "the machine's own count with four tabs: " +
        JSON.stringify(readings.machineSessionsAfterFourth),
    );

    // ── 5. ONE OF THE THREE GOES, AND THE FOURTH COMES BACK WITHOUT A RELOAD: the page keeps asking on the absent
    // window's slow cadence, so a slot that frees brings it back - which is what a person who closes a tab sees.
    const keptMarker = String(read4.marker ?? "");
    const gone = await deps.chrome.cdp.send("Target.closeTarget", { targetId: tab2.id });
    evidence.push("the second tab closed: " + JSON.stringify(gone).slice(0, 160));
    const back = await until(
      tab4,
      // IT CAME BACK WHEN IT HOLDS A LIVE SOCKET AGAIN, opened after the relay closed the first one: the page keeps
      // asking on its own (`closeStep` says nothing for a 4006), so a slot that frees is taken by a socket this tab
      // opened WITHOUT anybody reloading it.
      (read) =>
        (read.sock as Array<{ openedAt?: number | null; closedAt?: number | null }>).some((s) =>
          s.openedAt != null && s.closedAt == null && (s.openedAt ?? 0) > Number(read4.at)
        ),
      "the fourth tab to come back by itself",
      120_000,
    );
    readings.back = back;
    readings.machineSessionsAfterClose = sessions(deps.machineLines());
    await shot(tab4, "05-fourth-tab-back.png");
    const reloaded = String(back.marker ?? "") !== keptMarker;
    evidence.push(
      "the fourth tab came back by itself: where=" + JSON.stringify(back.where) +
        ", the sentence is gone, marker " +
        (reloaded ? "CHANGED (it reloaded)" : "unchanged (no reload)"),
    );
    evidence.push("its socket(s) now: " + JSON.stringify(back.sock));
    evidence.push(
      "the machine's own count after the close: " +
        JSON.stringify(readings.machineSessionsAfterClose),
    );

    const ok = saidRoom && !saidEnded && !reloaded &&
      (back.sock as Array<{ closedAt?: number | null }>).some((s) => s.closedAt == null);
    return { ok, readings, evidence };
  } finally {
    for (const tab of tabs) {
      try {
        tab.close();
      } catch { /* already gone */ }
    }
  }
}
