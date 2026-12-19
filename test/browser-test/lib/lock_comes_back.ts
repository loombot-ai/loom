#!/usr/bin/env -S deno run -A
/**
 * THE TAB THAT WAS LOCKED AWAY (the owner's question, 2026-10-29).
 *
 *   "现在我离开relay页面，锁屏一段时间再回来，还会出现连不上的情况吗？"
 *   "不只是消息发不出去，页面内容也是过时的"
 *
 * Every run tonight was a few minutes long. THE CLIENT LEASE IS FIFTEEN MINUTES, and the page only ever renews
 * it when its DIAL IS REFUSED (`renewalGuard.due` requires `phase !== "ready"`), so a page that has been open
 * and connected for a quarter of an hour holds an EXPIRED credential and nothing has ever crossed that edge.
 * A 20-minute lock does. That is the step this file measures, and it measures it on the production relay with
 * this tree's own bundle (`serveClientFromTree`).
 *
 * THREE CASES, and they differ in ONE thing each:
 *   short  a 2-minute lock, the machine up throughout   -> the baseline that must already work
 *   long   a 20-minute lock, the machine up throughout  -> the lease expires while the tab cannot see it
 *   restart a 20-minute lock with the machine SIGTERMed and restarted inside it -> the harsher one
 *
 * WHAT "LOCKED" IS, AND WHICH ONE FIRED. Two mechanisms, and this rig says which answered:
 *   1. A REAL TARGET SWITCH: a second tab is created and ACTIVATED, which makes the relay tab genuinely
 *      `document.visibilityState === "hidden"` with a real `visibilitychange` (probed on this Chrome first).
 *   2. A REAL FREEZE: `Page.setWebLifecycleState frozen`, which stops the renderer's timers dead (probed: a
 *      250 ms interval advanced 0 times in 2 s and resumed on `active`). This is the lid-shut/locked-phone
 *      case, and it is the one a hidden-but-running tab does NOT reproduce.
 * A lock is BOTH, so both are applied, and `fired` records the visibility the page actually reported.
 *
 * THE SECOND SOCKET IS THE POINT (the owner's screenshot). The TRANSPORT socket is a browser `WebSocket` and is
 * recorded by wrapping it. The CONVERSATION socket is NOT one: it is `relay/peer_ws.ts` over the tunnel
 * (`platform.relay.js` `openConversationSocket`), so no `WebSocket` wrapper can see it. Its state is read from
 * the page's own words (`#status`, `relay/peer_ws.ts`'s line) and from whether a SEND CROSSES: one is typed and
 * Entered the instant the tab is back (`SEND_DEADLINE_MS` 4 s asks the link, `SEND_CEILING_MS` 15 s ends in
 * "no answer from the machine"), and a second one 20 s later as the control.
 *
 * AND THE STALENESS, WHICH IS THE OWNER'S SECOND SENTENCE. While the tab is frozen the MACHINE'S session list is
 * CHANGED behind its back (one row created through loombot's own door, `hold: true` so nothing is delivered), and
 * the panel's `#wslist` is watched for that row. The time from the return to that row appearing is the "fresh
 * rows" number; if it never appears the staleness is UNBOUNDED, and `panel.js` `panelRead`'s `catch` is why it
 * looks live while it is not ("a failed read leaves the last good panel on screen").
 *
 * WHAT IS REAL AND WHAT IS NOT: real Chrome over CDP, a real document at the relay's origin, the relay's own
 * production socket, a loombot from this checkout. The MACHINE RESTART IS A SIGNAL (`SIGTERM`, pid recorded), not
 * a closed tab. The one thing EMULATED is the duration: the lock is compressed only in the sense that the rig
 * drives the same two mechanisms at once and waits the real minutes.
 */
import { type Chrome, evaluate, fill, navigate, screenshot, until } from "./cdp.ts";
import { RENEW_BEFORE_MS } from "../../../relay/peer/credential.ts";

export interface LockDeps {
  chrome: Chrome;
  /** The relay's origin: the document, the socket and the page's storage all live here. */
  relay: string;
  /**
   * THE PANEL'S OWN ADDRESS, WITHOUT A TRAILING SLASH: `<relay>/server/<id>`.
   *
   * A SESSION IS BELOW IT AND NOWHERE ELSE: `/server/<id>/session/<id>` is the address the edge serves and
   * the one the page mints (2026-11-16). The bare `/s/<id>` this rig used to open named NO MACHINE AT ALL,
   * and it is DELETED rather than deprecated - a rig that still opened it would be measuring an origin's 404.
   */
  panel: string;
  session: string;
  evidence: string;
  /** loombot's own local port — the door the session-list mutation goes through, never the tab's. */
  port: number;
  /** The browser's session on this loombot, read LIVE at the moment the mutation needs it. */
  loombotCookie: () => Promise<string>;
  /** SIGTERM the machine and say which pid got it. */
  killMachine: () => Promise<string>;
  /** Bring it back on the same workdir (same device key) and say when its own line said so. */
  startMachine: () => Promise<string>;
  /** Re-pair the browser after a restart, so the caller's teardown has a session to unbind with. */
  repairPairing: () => Promise<string>;
  /** One per case; `freezeMs` is the idle, `restartAtMs` is where inside it the machine is signalled. */
  cases: Array<{
    name: string;
    /** How long the case idles before the send. With `open` this is REAL TIME ON A WORKING TAB. */
    freezeMs: number;
    /**
     * THE CHEAPEST REPRODUCTION THERE IS, and the one this card is about: the tab is left VISIBLE AND
     * CONNECTED for the whole idle — no target switch, no freeze, NO LOCK AT ALL. A page in that state gets no
     * link event for the whole quarter hour, so if it holds an expired credential it is because nothing in it
     * asked — which is exactly the finding. `false` (the default) locks the tab instead.
     */
    open: boolean;
    restartAtMs: number | null;
    /** One forced dial after the measurement: the network taken away and given back, with the tab never locked. */
    forcedDial: boolean;
    /**
     * THE NETWORK GOES AWAY WHILE THE TAB IS FROZEN, AND COMES BACK JUST BEFORE IT THAWS (card
     * t20261031-225429-0414). This is the half a target switch cannot produce: a lid closing on a sleeping
     * radio kills the socket underneath a renderer that is not running, so nothing sees a close, nothing
     * re-dials, and the page comes back to sockets that are dead rather than to sockets it watched die.
     *
     * THE ORDER IS THE CARD'S AND IT IS NOT SYMMETRIC: offline is set AFTER the freeze (the lock's own
     * sequence: the page stops, then the radio sleeps) and cleared BEFORE `setWebLifecycleState active`, so the
     * page wakes into a network that is already there. Clearing it after the thaw would measure a page that
     * briefly wakes with nowhere to dial, which is a different case.
     */
    offline?: boolean;
  }>;
}

export interface LockResult {
  ok: boolean;
  readings: Record<string, unknown>;
  evidence: string[];
}

/** Everything the page will say about itself in one read. */
interface Read {
  at: number;
  vis: string;
  phase: string;
  status: string;
  composer: string;
  rows: string[];
  logNodes: number;
  lastName: string;
  sock: Array<Record<string, unknown>>;
  visLog: Array<{ at: number; state: string }>;
  beats: number[];
  statusLog: Array<{ at: number; text: string }>;
  composerLog: Array<{ at: number; text: string }>;
  panelLog: Array<{ at: number; rows: number; text: string }>;
  dial: Record<string, unknown>;
  announced: string | null;
  /** The credential this page is holding, and how long it has left: the fact the guard decides on. */
  lease: Record<string, unknown> | null;
  /** `__renewProbe`: the guard's own answer on the tick that put the renewal question. */
  renew: Record<string, unknown> | null;
}

/**
 * THE RECORDER, INSTALLED BEFORE THE PAGE'S OWN SCRIPT RUNS (`Page.addScriptToEvaluateOnNewDocument`).
 *
 * The transport socket is wrapped as a SUBCLASS, for the reason `tab_comes_back.ts` gives: the page's transport
 * must see a real `WebSocket` with its statics intact. The rest are MutationObservers, so an instant is the
 * OBSERVER's and not a poll's — which matters here, where the whole question is "how long until".
 */
const RECORD = String.raw`(() => {
  if (window.__lock) return true;
  const rig = { t0: Date.now(), sock: [], vis: [], beats: [], status: [], composer: [], panel: [], log: [], attached: [] };
  window.__lock = rig;
  const Real = window.WebSocket;
  class Watched extends Real {
    constructor(url, protocols) {
      super(url, protocols);
      const slot = { n: rig.sock.length + 1, url: String(url).replace(/ticket=[^&]*/, "ticket=…"),
        openedAt: null, closedAt: null, code: null, reason: "", erroredAt: null };
      rig.sock.push(slot);
      this.addEventListener("open", () => { slot.openedAt = Date.now(); });
      this.addEventListener("close", (e) => { slot.closedAt = Date.now(); slot.code = e.code; slot.reason = String(e.reason || ""); });
      this.addEventListener("error", () => { slot.erroredAt = Date.now(); });
    }
  }
  window.WebSocket = Watched;
  document.addEventListener("visibilitychange", () => rig.vis.push({ at: Date.now(), state: document.visibilityState }));
  // THE BEATS ARE THE FREEZE'S OWN PROOF: a frozen renderer adds none, and the read says when it stopped.
  setInterval(() => { if (rig.beats.length < 20000) rig.beats.push(Date.now()); }, 500);
  const watch = (id, into, read) => {
    if (rig.attached.indexOf(id) >= 0) return true;
    const el = document.getElementById(id);
    if (!el) return false;
    rig.attached.push(id);
    into.push(Object.assign({ at: Date.now() }, read(el)));
    new MutationObserver(() => into.push(Object.assign({ at: Date.now() }, read(el))))
      .observe(el, { childList: true, subtree: true, characterData: true });
    return true;
  };
  const trim = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const tick = () => {
    watch("status", rig.status, (el) => ({ text: trim(el.textContent, 160) }));
    watch("composermsg", rig.composer, (el) => ({ text: trim(el.textContent, 200) }));
    watch("wslist", rig.panel, (el) => ({ rows: el.childElementCount, text: trim(el.textContent, 400) }));
    watch("log", rig.log, (el) => ({ nodes: el.childElementCount }));
    if (rig.attached.length >= 4) clearInterval(handle);
  };
  const handle = setInterval(tick, 200);
  tick();
  return true;
})()`;

const READ = String.raw`(() => {
  const r = window.__lock || { sock: [], vis: [], beats: [], status: [], composer: [], panel: [], log: [] };
  const el = (id) => document.getElementById(id);
  const peer = window.__peer || {};
  const dial = window.__dial || {};
  const trim = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
  const rows = el("wslist") ? Array.from(el("wslist").children).map((n) => trim(n.textContent, 90)) : [];
  const last = el("log") ? el("log").lastElementChild : null;
  return {
    at: Date.now(),
    vis: document.visibilityState,
    phase: typeof peer.phase === "string" ? peer.phase : "",
    status: trim(el("status") && el("status").textContent, 200),
    composer: trim(el("composermsg") && el("composermsg").textContent, 300),
    rows: rows,
    logNodes: el("log") ? el("log").childElementCount : -1,
    lastName: trim(last && last.textContent, 200),
    sock: (r.sock || []).slice(),
    visLog: (r.vis || []).slice(),
    beats: (r.beats || []).slice(-10),
    statusLog: (r.status || []).slice(-14),
    composerLog: (r.composer || []).slice(-14),
    panelLog: (r.panel || []).slice(-14),
    dial: { connected: dial.connected === true, threw: dial.threw || null, relinks: typeof dial.relinks === "number" ? dial.relinks : null,
      resume: dial.resume || null, probe: dial.probe || null, deadline: dial.deadline || null },
    announced: globalThis.__announced || null,
    // THE GUARD'S OWN ANSWER, written by platform.relay.js on the tick where the renewal question is put:
    // { phase, leaseHeld, heldParsed, needs, already }. This is the page saying whether a renewal was DUE.
    renew: globalThis.__renewProbe || null,
    // THE CREDENTIAL'S OWN CLOCK, read from the store the page renews into. A page that stays connected is
    // never asked to renew, so this number going negative while the link still says ready IS the finding.
    // **BOTH STORES, AND THE STATEMENT'S OWN exp** (card t20261031-194335-9947): the lease moved out of
    // sessionStorage, which a sleeping browser DISCARDS, into localStorage under loom.client.lease:<device>,
    // and what is stored is the WIRE STRING itself - not JSON with an exp in it. A reader that only looked in
    // sessionStorage reported "no credential in the store" about a page holding a perfectly good one, which is
    // the kind of rig statement that gets believed.
    lease: (() => {
      try {
        const seen = [];
        for (const store of [localStorage, sessionStorage]) {
          for (let i = 0; i < store.length; i++) {
            const key = store.key(i);
            const raw = store.getItem(key) || "";
            let found = null;
            if (raw.indexOf("loom-client.") === 0) {
              // loom-client.v1.<payload>.<sig> - the payload is base64url JSON, and its exp is the fact.
              const parts = raw.split(".");
              let exp = null;
              try {
                const body = parts[2].replaceAll("-", "+").replaceAll("_", "/");
                const pad = body + "=".repeat((4 - (body.length % 4)) % 4);
                const o = JSON.parse(atob(pad));
                if (o && typeof o.exp === "number") exp = o.exp;
              } catch { exp = null; }
              found = {
                key: key,
                store: store === localStorage ? "localStorage" : "sessionStorage",
                exp: exp,
                msLeft: exp === null ? null : exp - Date.now(),
                statement: true,
              };
            } else {
              let o = null;
              try { o = JSON.parse(raw); } catch { o = null; }
              if (o !== null && typeof o === "object" && typeof o.exp === "number") {
                found = {
                  key: key,
                  store: store === localStorage ? "localStorage" : "sessionStorage",
                  exp: o.exp,
                  msLeft: o.exp - Date.now(),
                };
              }
            }
            if (found !== null) seen.push(found);
          }
        }
        return seen[0] ?? null;
      } catch { return null; }
    })(),
  };
})()`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const iso = (t: number | null) => t === null ? "—" : new Date(t).toISOString().slice(11, 23);
const secs = (x: number | null) => x === null ? "unbounded" : (x / 1000).toFixed(1) + " s";

/** THE CREDENTIAL'S OWN CLOCK, said out loud: the number the guard's `due` decides on. */
function leaseLine(r: Read | null): string {
  const l = r === null ? null : r.lease;
  if (l === null || l === undefined) return "no credential in the store";
  const left = typeof l.msLeft === "number" ? l.msLeft : null;
  if (left === null) return "a lease whose exp could not be read (" + String(l.key ?? "") + ")";
  return left >= 0 ? "expires in " + secs(left) : "EXPIRED " + secs(-left) + " ago";
}

/**
 * THE MOMENT A REFRESH WOULD BE NEEDED, AS AN INSTANT RATHER THAN A COUNTDOWN: `exp - RENEW_BEFORE_MS`, which is
 * the same arithmetic `needsRenewal` does and the number the report quotes when it says "before the expiry".
 */
function refreshLine(r: Read | null, now: number): string {
  const l = r === null ? null : r.lease;
  if (l === null || l === undefined || typeof l.exp !== "number") return "no readable exp";
  const due = l.exp - RENEW_BEFORE_MS;
  return "exp " + iso(l.exp) + ", a refresh is wanted from " + iso(due) +
    (now >= due ? " — THAT MOMENT HAS PASSED" : " (in " + secs(due - now) + ")");
}

/** One socket event, as a line a person can read. */
function sockLine(s: Record<string, unknown>, t0: number): string {
  const at = (v: unknown) => typeof v === "number" ? "+" + ((v - t0) / 1000).toFixed(1) + "s" : "—";
  const bits = ["#" + String(s.n), "open " + at(s.openedAt)];
  if (s.closedAt) {
    bits.push(
      "close " + at(s.closedAt) + " code=" + String(s.code) + " reason=" + JSON.stringify(s.reason),
    );
  }
  if (s.erroredAt) bits.push("error " + at(s.erroredAt));
  return bits.join(" ");
}

export async function lockComesBack(deps: LockDeps): Promise<LockResult> {
  const { chrome, panel, relay, session } = deps;
  const t0 = Date.now();
  const evidence: string[] = [];
  const run: Array<Record<string, unknown>> = [];

  await chrome.cdp.send("Page.enable");
  // THE RENEWAL IS A REAL PAGE FETCH, so the browser's own network log is where its answer is
  // (`POST /apis/client/lease` to the account's origin, `credentials: "include"`). It is also the answer to
  // "which requests ride the tunnel": a read that travels the tunnel appears HERE not at all.
  const net: Array<
    { at: number; kind: string; url: string; status: number | null; cookie: string }
  > = [];
  await chrome.cdp.send("Network.enable", {});
  chrome.on("Network.requestWillBeSent", (p) => {
    const url = String((p.request as { url?: string } | undefined)?.url ?? "");
    if (!/\/client\/lease|\/apis\/|\/client\/ticket/.test(url)) return;
    net.push({
      at: Date.now(),
      kind: "sent",
      url: url.replace(/\?.*$/, ""),
      status: null,
      cookie: "",
    });
  });
  chrome.on("Network.responseReceived", (p) => {
    const answer = (p.response ?? {}) as { url?: string; status?: number };
    const url = String(answer.url ?? "");
    if (!/\/client\/lease|\/apis\/|\/client\/ticket/.test(url)) return;
    net.push({
      at: Date.now(),
      kind: "answered",
      url: url.replace(/\?.*$/, ""),
      status: answer.status ?? null,
      cookie: "",
    });
  });
  chrome.on("Network.requestWillBeSentExtraInfo", (p) => {
    const h = (p.headers ?? {}) as { cookie?: string; Cookie?: string };
    const cookie = typeof h.cookie === "string"
      ? h.cookie
      : (typeof h.Cookie === "string" ? h.Cookie : "");
    if (cookie === "") return;
    const last = net[net.length - 1];
    if (last) last.cookie = cookie.replace(/(loom_acct=)[^;]*/, "$1…").slice(0, 90);
  });
  // ── THE WIRE ITSELF: EVERY FRAME THE PAGE SENT AND GOT (card t20261104-065342-1355). A page's requests to a
  // relayed machine ride the ONE transport socket (platform.relay.js send -> client.call), so they appear here
  // and NOT in `net` above - which is exactly why the card's cost was invisible to every reader of `net`. Each
  // one is a frame the Durable Object has to forward, i.e. a wake, so this list IS the frame counter.
  // A BINARY FRAME IS A CONVERSATION-SOCKET BYTE (relay/peer_ws.ts over the tunnel) and a TEXT one is the
  // relay's own channel or a tunnel control: the kinds are what tell a read from a ping, and neither is a guess.
  const frames: Array<{ at: number; dir: string; kind: string; len: number }> = [];
  const frameKind = (data: string, opcode: number): string => {
    if (opcode === 2) return "binary";
    const text = String(data);
    if (text === "ping" || text === "pong") return text;
    try {
      const m = JSON.parse(text);
      if (m && typeof m === "object") {
        if (m.peer) return "peer:" + String(m.peer);
        if (m.event) return "event:" + String(m.event);
        if (m.type) return "type:" + String(m.type);
        if (m.reply !== undefined) return "reply";
        if (m.shown !== undefined) return "shown-ack";
        if (m.ok !== undefined) return "answer";
      }
    } catch { /* not JSON: a carried request's own bytes */ }
    return "bytes";
  };
  const onFrame = (dir: string) => (p: Record<string, unknown>) => {
    const r = (p.response ?? {}) as { opcode?: number; payloadData?: string };
    const payload = String(r.payloadData ?? "");
    frames.push({
      at: Date.now(),
      dir: dir,
      kind: frameKind(payload, Number(r.opcode ?? 1)),
      len: payload.length,
    });
  };
  chrome.on("Network.webSocketFrameSent", onFrame("out"));
  chrome.on("Network.webSocketFrameReceived", onFrame("in"));

  // ONE DOCUMENT, ONCE: every case starts from a fresh load so its credential state is a known one.
  const arm = await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORD });
  const armId = String((arm as { result?: { identifier?: string } }).result?.identifier ?? "");

  /** The relay tab's own target id, which the return needs (`Target.activateTarget`). */
  const relayTarget = async (): Promise<string> => {
    const r = await chrome.cdp.send("Target.getTargets", {});
    const list =
      (r.result as { targetInfos?: Array<{ targetId: string; type: string; url: string }> })
        ?.targetInfos ?? [];
    const page = list.find((t) => t.type === "page" && t.url.startsWith(relay)) ??
      list.find((t) => t.type === "page");
    return page ? page.targetId : "";
  };

  /** ONE SEND THROUGH THE PAGE'S OWN HANDS, and what became of it. */
  async function sendOnce(label: string, at: unknown) {
    const started = Date.now();
    const before = await evaluate<Read>(chrome, READ);
    const composer = await evaluate<string | null>(
      chrome,
      `(() => { const c = document.querySelector("textarea#in") || document.getElementById("in") ||
        document.querySelector("textarea"); return c ? (c.id || "textarea") : null; })()`,
    );
    if (composer === null) {
      return {
        label,
        at: at ?? started,
        verdict: "no composer on the page",
        pressedAt: started,
        answeredAt: null,
      };
    }
    const text = "lock probe " + label + " " + (started % 100000);
    try {
      await fill(chrome, "#" + composer, text);
    } catch {
      await fill(chrome, "textarea", text);
    }
    // A REAL KEY, not a dispatched Event: `inp.onkeydown` is the handler and this is what a person's Enter is.
    const key = {
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: "\r",
    };
    await chrome.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await chrome.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
    // WATCH IT: an answer is a new transcript node; a park is `SEND_CEILING_MS` (15 s) of nothing and the
    // sentence. Both are read off the page, and neither is inferred from a phase.
    let answeredAt: number | null = null;
    let parkedAt: number | null = null;
    let composerClearedAt: number | null = null;
    for (let i = 0; i < 100; i++) {
      await sleep(250);
      const now = await evaluate<Read>(chrome, READ);
      if (composerClearedAt === null && now.composer === "") composerClearedAt = now.at;
      if (
        answeredAt === null && now.logNodes > before.logNodes &&
        !now.lastName.includes("lock probe")
      ) {
        answeredAt = now.at;
      }
      if (
        parkedAt === null && /no answer from the machine|not sent|could not/i.test(now.composer)
      ) {
        parkedAt = now.at;
      }
      if (answeredAt !== null && parkedAt !== null) break;
      if (Date.now() - started > 26_000) break;
    }
    return {
      label,
      pressedAt: started,
      composer,
      text,
      composerClearedAt,
      answeredAt,
      msToAnswer: answeredAt === null ? null : answeredAt - started,
      parkedAt,
      msToPark: parkedAt === null ? null : parkedAt - started,
      verdict: answeredAt !== null
        ? "left the box: the machine answered in " + secs(answeredAt - started)
        : parkedAt !== null
        ? "PARKED after " + secs(parkedAt - started) + " (SEND_CEILING_MS is 15 s)"
        : "neither answered nor parked within 26 s",
    };
  }

  /** THE LIST CHANGED BEHIND THE TAB'S BACK, through loombot's own door. */
  async function mutateList(marker: string): Promise<string> {
    try {
      const r = await fetch("http://127.0.0.1:" + deps.port + "/apis/sessions", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: await deps.loombotCookie() },
        body: JSON.stringify({ text: marker, hold: true }),
      });
      return "POST /apis/sessions -> " + r.status + " (the row is named " + marker + ")";
    } catch (e) {
      return "the mutation did not go through: " + (e instanceof Error ? e.message : String(e));
    }
  }

  for (const spec of deps.cases) {
    const caseStart = Date.now();
    const marker = "lock-probe-" + spec.name + "-" + (caseStart % 100000);
    const notes: string[] = [];
    let sentAtReturn: Awaited<ReturnType<typeof sendOnce>> | null = null;
    let sentAfter20s: Awaited<ReturnType<typeof sendOnce>> | null = null;
    let freshAt: number | null = null;
    let returnedAt: number | null = null;
    let before: Read | null = null;
    /** THE IDLE WINDOW'S WIRE READING, computed inside the case's `try` and carried out to `run.push`. */
    let idleWindow: Record<string, unknown> | null = null;
    let atReturn: Read | null = null;
    let final: Read | null = null;
    let fired = "";
    let restartLine = "";
    let forcedDialRecord: Record<string, unknown> | null = null;

    try {
      // ── A FRESH DOCUMENT, so this case's credential is one this page has just been issued.
      await navigate(chrome, panel + "/session/" + encodeURIComponent(session), {
        timeoutMs: 60_000,
      });
      // THE TRANSPORT'S OWN PROBE, NOT A WORD ON THE PAGE. `#status` on the SESSION page is the AGENT's row
      // ("parked · 4 agents · ctx …" — literally the owner's screenshot) and is not a connection word at all;
      // the link's state is `window.__peer`, written by platform.relay.js on every status.
      await until(chrome, `!!(window.__peer && window.__peer.phase === "ready")`, {
        what: "the transport's own ready",
        timeoutMs: 60_000,
      });
      await sleep(1500);
      // AND THE CONVERSATION SOCKET NEEDS PROOF OF ITS OWN: it is a tunnel socket with a backoff of its own and
      // nothing on the page says which socket a problem belongs to. A WARM-UP SEND IS THAT PROOF — if the
      // machine answers it, both sockets were up at this instant, and the case's own send then has a BASELINE.
      const warm = await sendOnce("warm-up", null);
      if (warm.msToAnswer === null) {
        throw new Error(
          "the page never got a send answered BEFORE the lock, so this would not be a lock measurement: " +
            warm.verdict,
        );
      }
      notes.push("warm-up before the lock: " + warm.verdict);
      before = await evaluate<Read>(chrome, READ);
      // The machine's list at this instant, so "fresh" has a before as well as an after.
      notes.push(
        'before: status "' + before.status + '", transport phase "' + before.phase +
          '", rows ' + before.rows.length + ", log nodes " + before.logNodes,
      );

      // ── THE LOCK, OR THE CASE THAT MATTERS MOST: NO LOCK AT ALL. `open` leaves the tab visible and
      // connected for the whole idle — no target switch, no freeze, nothing hidden. If the owner's page breaks
      // with no lock involved, nothing about the browser's throttling is the cause and the guard is.
      const locked = spec.freezeMs > 0 && !spec.open;
      const idleMs = spec.freezeMs;
      const idleFrom = Date.now();
      // THE FRAME COUNTER'S ZERO: every frame before this instant belongs to the warm-up send and the load.
      const framesFromIdle = frames.length;
      let otherTab = "";
      if (locked) {
        // THE SECOND TAB IS A REAL ONE ON THE SAME CONVERSATION, not `about:blank` (2026-11-08). The owner's
        // report is "it happens WITH SEVERAL TABS OPEN" (card t20261031-225429-0414), and a blank tab measures
        // only that the first tab went hidden: a second PAIR OF SOCKETS is one of the three a relay gives a
        // device (`relay/protocol.ts` MAX_CLIENT_SOCKETS_PER_DEVICE), and what the FOURTH one is closed for.
        const made = await chrome.cdp.send("Target.createTarget", {
          url: panel + "/session/" + encodeURIComponent(session),
        });
        otherTab = String((made.result as { targetId?: string })?.targetId ?? "");
        await chrome.cdp.send("Target.activateTarget", { targetId: otherTab });
        await sleep(600);
        const hiddenRead = await evaluate<Read>(chrome, READ);
        let froze = "not attempted";
        try {
          await chrome.cdp.send("Page.setWebLifecycleState", { state: "frozen" });
          froze = "frozen";
        } catch (e) {
          froze = "setWebLifecycleState refused: " + (e instanceof Error ? e.message : String(e));
        }
        fired = "real target switch -> visibilityState " + JSON.stringify(hiddenRead.vis) +
          "; Page.setWebLifecycleState -> " + froze;
        if (spec.offline === true) {
          // THE RADIO SLEEPING UNDER A STOPPED RENDERER. Nothing in the page can see this happen: that is the
          // point, and it is why the close-with-a-code path and this one are different measurements.
          try {
            await chrome.cdp.send("Network.emulateNetworkConditions", {
              offline: true,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            });
            fired += "; Network.emulateNetworkConditions offline -> taken away";
          } catch (e) {
            fired += "; offline emulation refused: " + (e instanceof Error ? e.message : String(e));
          }
        }
        notes.push("lock at " + iso(idleFrom) + " for " + (idleMs / 1000) + " s: " + fired);
        notes.push("   lease at the lock: " + leaseLine(before));
      } else {
        fired = "NO LOCK — nothing hidden, nothing frozen; the tab stayed visible and connected";
        notes.push("idle from " + iso(idleFrom) + " for " + (idleMs / 1000) + " s: " + fired);
        notes.push("   lease at the start: " + leaseLine(before));
        notes.push("   the credential's own clock: " + refreshLine(before, idleFrom));
      }

      // ── THE MACHINE RESTARTED INSIDE THE LOCK (the harsher case), then the list changed behind the tab's
      // back in EVERY case, so "stale" is a timestamp rather than an impression.
      if (spec.restartAtMs !== null) {
        await sleep(Math.min(spec.restartAtMs, idleMs - 30_000));
        restartLine = await deps.killMachine();
        notes.push("machine signalled at " + iso(Date.now()) + ": " + restartLine);
        await sleep(Math.min(120_000, Math.max(5_000, idleMs - spec.restartAtMs - 60_000)));
        const back = await deps.startMachine();
        notes.push("machine back at " + iso(Date.now()) + ": " + back.slice(0, 160));
      } else {
        await sleep(Math.floor(idleMs * 0.2));
      }
      const idleFrames = frames.slice(framesFromIdle);
      const idleKinds: Record<string, number> = {};
      for (const f of idleFrames) {
        idleKinds[f.dir + ":" + f.kind] = (idleKinds[f.dir + ":" + f.kind] || 0) + 1;
      }
      idleWindow = {
        ms: Date.now() - idleFrom,
        out: idleFrames.filter((f) => f.dir === "out").length,
        in: idleFrames.filter((f) => f.dir === "in").length,
        kinds: idleKinds,
        // THE PERIOD, read rather than inferred: the gaps between one outbound frame and the next.
        gaps: (() => {
          const at = idleFrames.filter((f) => f.dir === "out").map((f) => f.at);
          const out: number[] = [];
          for (let i = 1; i < at.length; i++) out.push(at[i] - at[i - 1]);
          return out.sort((x, y) => x - y).slice(0, 40);
        })(),
        firstOut: (() => {
          const f = idleFrames.find((x) => x.dir === "out");
          return f === undefined ? null : f.at - idleFrom;
        })(),
      };
      notes.push(
        "THE WIRE during the idle: " + idleWindow.out + " out, " + idleWindow.in + " in, kinds " +
          JSON.stringify(idleKinds) + "; gaps (ms, sorted) " + JSON.stringify(idleWindow.gaps),
      );
      const mutatedAt = Date.now();
      notes.push("the list changed at " + iso(mutatedAt) + ": " + await mutateList(marker));
      await sleep(Math.max(0, idleMs - (Date.now() - idleFrom)));

      // ── THE RETURN. With a lock it is the unfreeze and the tab back on screen; with no lock it is just now.
      if (locked) {
        // ORDER MATTERS, AND IT COST A RUN TO FIND: closing the other tab AFTER activating this one left the
        // relay tab HIDDEN in every case longer than a few minutes — the page never got a `visibilitychange`
        // and `refreshNow`/`resumeOnVisible` never ran, so the first run measured the socket-close path only.
        let unfroze = "not attempted";
        // THE NETWORK FIRST, THEN THE PAGE (see the case field): the tab wakes into a radio that is already on.
        if (spec.offline === true) {
          try {
            await chrome.cdp.send("Network.emulateNetworkConditions", {
              offline: false,
              latency: 0,
              downloadThroughput: -1,
              uploadThroughput: -1,
            });
            unfroze = "the network was given back";
          } catch (e) {
            unfroze = "offline emulation refused on the way back: " +
              (e instanceof Error ? e.message : String(e));
          }
        }
        if (otherTab !== "") await chrome.cdp.send("Target.closeTarget", { targetId: otherTab });
        try {
          await chrome.cdp.send("Page.setWebLifecycleState", { state: "active" });
          unfroze = "active";
        } catch (e) {
          unfroze = "setWebLifecycleState refused: " + (e instanceof Error ? e.message : String(e));
        }
        for (let i = 0; i < 8; i++) {
          const mine = await relayTarget();
          if (mine !== "") await chrome.cdp.send("Target.activateTarget", { targetId: mine });
          await sleep(300);
          const vis = await evaluate<string>(chrome, `document.visibilityState`);
          if (vis === "visible") {
            unfroze += " and the tab is genuinely visible";
            break;
          }
          if (i === 7) {
            // THE LAST RESORT, AND IT IS SAID OUT LOUD: the state and the event, as `tab_comes_back.ts` does
            // — a fallback, not a measurement of the platform.
            await evaluate(
              chrome,
              `(() => {
              Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
              Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
              document.dispatchEvent(new Event("visibilitychange"));
              return document.visibilityState;
            })()`,
            );
            unfroze +=
              " and CHROME WOULD NOT MAKE THE TAB VISIBLE, so the event was dispatched by hand";
          }
        }
        notes.push("return: " + unfroze);
      }
      returnedAt = Date.now();
      atReturn = await evaluate<Read>(chrome, READ);
      notes.push(
        (locked ? "return at " : "measured at ") + iso(returnedAt) + ": " + fired +
          "; visibilityState " + JSON.stringify(atReturn.vis) +
          '; transport "' + atReturn.phase + '"; the status row says "' + atReturn.status +
          '"' +
          "; lease " + leaseLine(atReturn),
      );
      notes.push("   at the return: " + refreshLine(atReturn, returnedAt));

      // ── THE FIRST SEND, THE INSTANT THE TAB IS BACK. This is the window the owner photographed.
      sentAtReturn = await sendOnce("at-return", returnedAt);
      notes.push("send at return: " + sentAtReturn.verdict);

      // ── AND THE FRESHNESS, WHICH IS THE SAME QUESTION ASKED OF THE LIST.
      for (let i = 0; i < 120; i++) {
        const now = await evaluate<Read>(chrome, READ);
        if (now.rows.some((r) => r.includes(marker))) {
          freshAt = now.at;
          break;
        }
        await sleep(500);
      }
      notes.push(
        "fresh rows: " +
          (freshAt === null
            ? "the marker NEVER appeared on the panel (unbounded)"
            : "the marker was drawn after " + secs(freshAt - returnedAt)),
      );

      // ── THE CONTROL SEND, twenty seconds after the return.
      const wait = returnedAt + 20_000 - Date.now();
      if (wait > 0) await sleep(wait);
      sentAfter20s = await sendOnce("after-20s", null);
      notes.push("send at +20 s: " + sentAfter20s.verdict);

      // ── ONE FORCED DIAL WITH NO LOCK (the no-lock case only). The network is taken away for three seconds
      // and given back: the socket dies the way a real blip kills it, with no tab hidden and nothing frozen.
      // THIS IS THE MEASUREMENT THAT SEPARATES "AN EXPIRED CREDENTIAL" FROM "A FROZEN TAB": if a tab that was
      // never locked cannot redial at minute 16, the guard is the cause and the lock is innocent.
      if (spec.forcedDial) {
        const beforeDial = await evaluate<Read>(chrome, READ);
        const socketsBefore = beforeDial.sock.length;
        notes.push(
          "forced dial at " + iso(beforeDial.at) + " with the tab never locked; lease " +
            leaseLine(beforeDial),
        );
        await chrome.cdp.send("Network.emulateNetworkConditions", {
          offline: true,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
        await sleep(3000);
        await chrome.cdp.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 0,
          downloadThroughput: -1,
          uploadThroughput: -1,
        });
        const dialAt = Date.now();
        let upAt: number | null = null;
        for (let i = 0; i < 200; i++) {
          const now = await evaluate<Read>(chrome, READ);
          if (now.phase === "ready" && upAt === null) upAt = now.at;
          // THE LINK IS THE TRIGGER: the conversation socket has no readable state of its own, so what is
          // measured here is the transport coming back and then whether a send crosses.
          if (upAt !== null) break;
          await sleep(250);
        }
        const afterDial = await evaluate<Read>(chrome, READ);
        notes.push(
          "forced dial: the link was back " + secs(upAt === null ? null : upAt - dialAt) +
            ' after the network returned; the status row says "' + afterDial.status +
            '"; lease ' +
            leaseLine(afterDial),
        );
        for (const s of afterDial.sock.slice(socketsBefore)) {
          notes.push("   socket " + sockLine(s, dialAt));
        }
        const sentAfterDial = await sendOnce("after-forced-dial", null);
        notes.push("send after the forced dial: " + sentAfterDial.verdict);
        forcedDialRecord = {
          at: dialAt,
          upAt,
          msToLink: upAt === null ? null : upAt - dialAt,
          status: afterDial.status,
          lease: afterDial.lease,
          sockets: afterDial.sock.slice(socketsBefore),
          send: sentAfterDial,
        };
      }

      final = await evaluate<Read>(chrome, READ);
      const shot = deps.evidence + "/lock-" + spec.name + ".png";
      const bytes = await screenshot(chrome, shot);
      notes.push(
        "end: " + iso(final.at) + ' status "' + final.status + '", transport "' + final.phase +
          '", rows ' + final.rows.length + ", log nodes " + final.logNodes + "; screenshot " +
          shot + " (" + bytes + " bytes)",
      );
      notes.push("   at the end: " + refreshLine(final, final.at));
      for (const s of final.sock) notes.push("   socket " + sockLine(s, final.at - 0));
    } catch (e) {
      notes.push("THIS CASE DID NOT FINISH: " + (e instanceof Error ? e.message : String(e)));
      // WHAT THE PAGE WAS, at the moment it gave up: without this a failure is one sentence and no evidence.
      try {
        const diag = await evaluate<Read>(chrome, READ);
        final = diag;
        notes.push(
          "   the page at that moment: url " + (await evaluate<string>(chrome, `location.href`)) +
            ", transport " + JSON.stringify(diag.phase) + ", the status row " +
            JSON.stringify(diag.status) +
            ", composer " + JSON.stringify(diag.composer) + ", rows " + diag.rows.length +
            ", log nodes " + diag.logNodes + ", sockets " + diag.sock.length +
            ", renew " + JSON.stringify(diag.renew) + ", lease " + leaseLine(diag),
        );
        const shot = deps.evidence + "/lock-" + spec.name + "-failed.png";
        const bytes = await screenshot(chrome, shot);
        notes.push("   screenshot " + shot + " (" + bytes + " bytes)");
        for (const s of diag.sock) notes.push("   socket " + sockLine(s, diag.at));
      } catch { /* the page may be gone entirely */ }
    }

    // ── WAS A RENEWAL ASKED FOR AT ALL, AND WHEN. `net` is this case's traffic since the last splice, so a
    // page that asked and a page that never asked are told apart by the browser's own log rather than by a phase.
    const renewals = net.filter((e) => /\/client\/lease/.test(e.url));
    // THE EXPIRY THIS CASE STARTED WITH, NOT THE ONE IT ENDED WITH: a case that renews correctly ends holding a
    // credential 15 minutes further out, and comparing the ask against THAT one would call every renewal late.
    const leaseExp =
      before !== null && before.lease !== null && typeof before.lease.exp === "number"
        ? before.lease.exp
        : null;
    const firstAsk = renewals.find((e) => e.kind === "sent") ?? null;
    const renewedBeforeExpiry = firstAsk !== null && leaseExp !== null
      ? firstAsk.at < leaseExp
      : null;

    run.push({
      name: spec.name,
      freezeMs: spec.freezeMs,
      open: spec.open,
      offline: spec.offline === true,
      restartAtMs: spec.restartAtMs,
      fired,
      marker,
      idleWindow,
      restartLine,
      forcedDial: forcedDialRecord,
      instants: {
        caseStart,
        returnedAt,
        freshAt,
        msToFresh: freshAt !== null && returnedAt !== null ? freshAt - returnedAt : null,
      },
      before: before === null ? null : {
        at: before.at,
        vis: before.vis,
        phase: before.phase,
        status: before.status,
        rows: before.rows,
        logNodes: before.logNodes,
      },
      atReturn: atReturn === null ? null : {
        at: atReturn.at,
        vis: atReturn.vis,
        phase: atReturn.phase,
        status: atReturn.status,
        composer: atReturn.composer,
        rows: atReturn.rows.length,
        logNodes: atReturn.logNodes,
      },
      sends: { atReturn: sentAtReturn, after20s: sentAfter20s },
      sockets: final === null ? [] : final.sock,
      visibility: final === null ? [] : final.visLog,
      statusLog: final === null ? [] : final.statusLog,
      panelLog: final === null ? [] : final.panelLog,
      beats: final === null ? [] : final.beats,
      dial: final === null ? null : final.dial,
      end: final === null ? null : {
        at: final.at,
        status: final.status,
        phase: final.phase,
        rows: final.rows,
        logNodes: final.logNodes,
        composer: final.composer,
        announced: final.announced,
      },
      // THE ANSWER TO "WAS A RENEWAL MADE AT ALL": every `/apis/client/lease` exchange this case made, with its
      // status and the cookie that rode it. None, on a page holding an EXPIRED credential, is the finding.
      renewals,
      leaseExp,
      renewedBeforeExpiry,
      network: net.splice(0),
      notes,
    });
    evidence.push(
      "── " + spec.name + " (" + (spec.freezeMs / 1000) +
        (spec.open ? " s, NO LOCK AT ALL" : " s lock") +
        (spec.restartAtMs === null ? "" : ", machine restarted inside it") + ")",
    );
    for (const n of notes) evidence.push("   " + n);
  }

  // THE BROWSER'S SESSION IN A RESTARTED MACHINE IS GONE (it is in memory), so the pairing is put back before
  // the caller tears anything down — that is the rig putting the world back, not a step of the measurement.
  let pairing = "";
  try {
    pairing = await deps.repairPairing();
  } catch (e) {
    pairing = "not repaired: " + (e instanceof Error ? e.message : String(e));
  }
  if (armId !== "") {
    await chrome.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: armId }).catch(
      () => {},
    );
  }

  const readings: Record<string, unknown> = { t0, cases: run, pairing, network: net };
  await Deno.writeTextFile(
    deps.evidence + "/lock-comes-back.json",
    JSON.stringify(readings, null, 2),
  );

  // THE ONE SENTENCE PER CASE the report is built from, and it is computed from the events above.
  const verdicts = run.map((c) => {
    const sends = c.sends as {
      atReturn: { msToAnswer: number | null; msToPark: number | null } | null;
      after20s: { msToAnswer: number | null } | null;
    };
    const returnMs = (c.atReturn as { at?: number } | null)?.at ?? null;
    void returnMs;
    const fresh = (c.instants as { msToFresh: number | null }).msToFresh;
    const send1 = sends.atReturn === null
      ? "no send"
      : sends.atReturn.msToAnswer !== null
      ? "send left the box in " + secs(sends.atReturn.msToAnswer)
      : "send PARKED at " + secs(sends.atReturn.msToPark);
    const asks = (c.renewals as Array<{ at: number; status: number | null }> | undefined) ?? [];
    const asked = asks.length === 0
      ? "NO RENEWAL REQUEST AT ALL"
      : asks.map((a) => iso(a.at) + (a.status === null ? "" : " -> " + a.status)).join(", ");
    const before = c.renewedBeforeExpiry;
    return String(c.name) + ": rows fresh after " + secs(fresh) + ", " + send1 +
      "; renewal: " + asked +
      (before === null ? "" : before ? " (BEFORE the expiry)" : " (AFTER the expiry)") +
      " — " + ((String(c.end ? (c.end as { status?: string }).status : "")).slice(0, 90));
  });
  // OK MEANS THE THING THE CARD ASKS FOR, per case: THE SEND AT THE RETURN CROSSED. A page that holds an
  // expired credential parks that send, so this is the assertion, not a count of cases that ran.
  const ok = run.length > 0 && run.every((c) => {
    const sent = (c.sends as { atReturn?: { msToAnswer?: number | null } | null } | undefined)
      ?.atReturn;
    return sent != null && typeof sent.msToAnswer === "number";
  });
  return { ok, readings, evidence: [...evidence, ...verdicts] };
}
