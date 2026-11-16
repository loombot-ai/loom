#!/usr/bin/env -S deno run -A
/**
 * A FIRST MESSAGE WITH A PICTURE, ON THE EDGE'S NEW-SESSION PAGE (card t20261022-043219-09eb).
 *
 * THE PAGE THIS MEASURES IS THE RELAY CLIENT AT `/client/` — `HERE === "new"` in `client/conversation.js`,
 * because the page's path is neither `/a/<id>` nor `/server/<id>/session/<id>`. When this file was written there was NO LOCAL
 * EQUIVALENT: the machine's picker was `/` served by `client/pages/home.js`, which had no chips at all, so the
 * fault could only be produced through the edge — which is why the rig pairs, binds and Connect first
 * (`rig.ts` steps 1-6) and why this file starts AFTER them. Since 2026-10-22 `/` IS this same document with no
 * session in it (`picker_local.ts` measures that side), so what is left here is the EDGE's half: the tunnel,
 * the device mount and the relay's own admission.
 *
 * THE QUESTION, TURN BY TURN: a person lands on the picker, pastes a screenshot, types words and presses
 * Enter. An upload needs a session id and a session id does not exist until `POST /apis/sessions` answers — and
 * that route hands its text to the agent BEFORE it answers (`loombot/routes.ts`). So:
 *
 *   1. what does the press actually do, in what order, and where does the page end up?
 *   2. what did the AGENT receive — words alone, or one message carrying an image block?
 *   3. what does the machine hold afterwards: a transcript, a staged upload, nothing?
 *   4. does a first message with NO picture still behave as it always did (acceptance 4)?
 *
 * EVERY READING IS OFF THE PAGE, OFF THE DISK OR OFF THE MACHINE ITSELF. The page's variables are not globals
 * (the bundle is one function body, `client/README.md`), so the instrumentation is installed BEFORE the
 * document runs (`Page.addScriptToEvaluateOnNewDocument`). The page's requests to the machine do NOT ride
 * `fetch` — `platform.relay.js` `machineFetch` is a call on the tunnel's encrypted WebSocket — so the machine's
 * own answer is taken from the machine: loombot's session index, its `conversation.jsonl`, its `uploads/`, and
 * the two paths asked of it directly with the browser's own cookie (the one-difference control). The agent's
 * side is the canned model's request bodies, recorded by `rig.ts`.
 */
import { type Chrome, evaluate, fill, navigate, screenshot, until } from "./cdp.ts";
import { encodeBase64 } from "@std/encoding/base64";

/** The words typed on the picker: unique enough to find in the model's request bodies afterwards. */
export const PROBE = "rig: what is in this screenshot, and in how many words?";

export interface FirstMessageDeps {
  readonly chrome: Chrome;
  /** The relay's own origin, taken from the Connect ticket: the picker is `<origin>/client/`. */
  readonly relay: string;
  /**
   * THE PANEL'S OWN ADDRESS, NO TRAILING SLASH: `<relay>/server/<id>` - and the PICKER is that address.
   * `/client/` is not one, and neither is a bare `/s/<id>` (both are gone, 2026-11-16).
   */
  readonly panel: string;
  /** `<rig>/work` — loombot's cwd, so every session's `conversation.jsonl` and `uploads/` are under it. */
  readonly work: string;
  /** `<rig>/home` — loombot's HOME, where `sessions.json` is the index of the rows it holds. */
  readonly home: string;
  /** loombot's own port, for the two paths asked of it directly. */
  readonly port: number;
  /** The browser's session on THAT loombot: the cookie `/apis/...` and `/a/...` are closed without. */
  readonly loombotCookie: string;
  readonly evidence: string;
  /** Every body the canned model has been sent: what the AGENT was given, not what the page meant to send. */
  readonly modelBodies: () => Array<Record<string, unknown>>;
}

export interface FirstMessageResult {
  readonly ok: boolean;
  readonly evidence: string[];
  readonly readings: Record<string, unknown>;
}

/**
 * THE TWO THINGS THE PAGE DOES WITH ITS OWN NETWORK, RECORDED BEFORE THE DOCUMENT EXISTS.
 *
 * `t` IS `Date.now()` RATHER THAN `performance.now()`: readings from two DOCUMENTS are compared with each
 * other (before the move to the session and after it), and `performance.now()` starts again at each load.
 */
const INSTRUMENT = `(() => {
  window.__reqs = [];
  const real = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input && input.url ? input.url : input);
    const rec = {
      url: url,
      method: String((init && init.method) || "GET").toUpperCase(),
      t: Date.now(),
      page: location.pathname,
    };
    window.__reqs.push(rec);
    const p = real.apply(this, arguments);
    p.then(function (r) { rec.status = r.status; }, function (e) { rec.status = "threw"; rec.why = String(e); });
    return p;
  };
  window.__wire = [];
  const Real = window.WebSocket;
  function W(url, protos) {
    const ws = protos === undefined ? new Real(url) : new Real(url, protos);
    const send = ws.send.bind(ws);
    ws.send = function (data) {
      // THE TUNNEL'S FRAMES ARE ENCRYPTED BYTES, so what is kept here is the SIZE and the direction: they say
      // a request left and an answer came, and the machine's own files say what they were.
      try {
        const n = typeof data === "string" ? data.length : (data.byteLength || 0);
        window.__wire.push({ dir: "out", t: Date.now(), bytes: n, text: typeof data === "string" ? data.slice(0, 200) : null });
      } catch (e) { /* nothing to keep */ }
      return send(data);
    };
    ws.addEventListener("message", function (ev) {
      try {
        const n = typeof ev.data === "string" ? ev.data.length : (ev.data.byteLength || 0);
        window.__wire.push({ dir: "in", t: Date.now(), bytes: n, text: typeof ev.data === "string" ? ev.data.slice(0, 200) : null });
      } catch (e) { /* nothing to keep */ }
    });
    return ws;
  }
  W.prototype = Real.prototype;
  W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3;
  window.WebSocket = W;
  // A REAL PNG, PASTED: the composer has no file input (inp.onpaste is the only way in) and a
  // ClipboardEvent's clipboardData has to be DEFINED on the event rather than passed to its constructor.
  window.pasteText = function (name) {
    const f = new File([new TextEncoder().encode("this is not something a model can read")], name, {
      type: "text/plain",
    });
    const dt = new DataTransfer(); dt.items.add(f);
    const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    const box = document.getElementById("in");
    if (!box) return "no #in on this page";
    box.dispatchEvent(ev);
    return "pasted " + name;
  };
  window.pastePng = function (name, w, h) {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = "#2f6f4f"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText(name, 20, 70);
    const url = c.toDataURL("image/png");
    const bin = atob(url.slice(url.indexOf(",") + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const f = new File([bytes], name, { type: "image/png" });
    const dt = new DataTransfer(); dt.items.add(f);
    const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    const box = document.getElementById("in");
    if (!box) return "no #in on this page";
    box.dispatchEvent(ev);
    return "pasted " + name + " (" + bytes.length + " bytes)";
  };
})()`;

/** THE PAGE'S OWN ANSWER: its path, its chips, its stored drafts, its requests and its frames. */
const READ = `(() => {
  const el = document.getElementById("chips");
  const chips = el ? [...el.children].map((c) => {
    const img = c.querySelector("img");
    const nm = c.querySelector(".chipname");
    return {
      cls: c.className,
      name: nm ? nm.textContent : "",
      title: c.title || "",
      src: img ? img.src : "(no img)",
      natural: img ? img.naturalWidth + "x" + img.naturalHeight : "-",
    };
  }) : null;
  const store = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.indexOf("loom.chips.") === 0 || k.indexOf("loom.pending.") === 0) store[k] = localStorage.getItem(k);
  }
  const box = document.getElementById("in");
  const msg = document.getElementById("composermsg");
  const start = document.getElementById("startmsg");
  const wire = (window.__wire || []).map((f) => ({ dir: f.dir, t: f.t, bytes: f.bytes, text: f.text }));
  return {
    path: location.pathname,
    chips: chips,
    store: store,
    box: box ? { value: box.value, disabled: !!box.disabled } : null,
    msg: msg && !msg.hidden ? msg.textContent : "",
    start: start && !start.hidden ? start.textContent : "",
    reqs: window.__reqs || [],
    out: wire.filter((f) => f.dir === "out"),
    outBytes: wire.filter((f) => f.dir === "out").reduce((n, f) => n + f.bytes, 0),
    incoming: wire.filter((f) => f.dir === "in").length,
    incomingBytes: wire.filter((f) => f.dir === "in").reduce((n, f) => n + f.bytes, 0),
  };
})()`;

/** A CHIP IS DRAWN once its picture has a src, whatever that src is (a blob:, or the path it fell back to). */
const HAS_CHIP = `(() => {
  const el = document.getElementById("chips");
  if (!el || el.children.length === 0) return null;
  const img = el.querySelector("img");
  return { chips: el.children.length, src: img ? img.src : "" };
})()`;

/** WHERE A PRESS CAN LAND: the session page it made, or the sentence that says why it did not. */
const LANDED = `(() => {
  if (location.pathname.indexOf("/session/") >= 0) return { kind: "session", path: location.pathname };
  const m = document.getElementById("composermsg");
  const s = document.getElementById("startmsg");
  const said = m && !m.hidden && m.textContent ? m.textContent : (s && !s.hidden ? s.textContent : "");
  // "starting a session..." IS WHAT THE PRESS SAYS AT ONCE AND IS NOT AN ANSWER: read as one, it would report
  // every press as finished before the request that decides it was even made.
  if (said && said.indexOf("starting a session") !== 0) {
    return { kind: "said", msg: said, path: location.pathname };
  }
  return null;
})()`;

/** A REAL PRESS OF ENTER, which is the only way either composer starts anything. */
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

/** EVERY FILE UNDER ANY `uploads/` DIRECTORY IN THE RIG'S WORKDIR, at the depth a run directory sits. */
export async function uploadsOnDisk(work: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, left: number): Promise<void> => {
    const entries: Deno.DirEntry[] = [];
    try {
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries) {
      const p = dir + "/" + e.name;
      if (e.isFile && p.indexOf("/uploads/") > 0) {
        const st = await Deno.stat(p);
        out.push(p.slice(work.length + 1) + " (" + st.size + " bytes)");
      } else if (e.isDirectory && left > 0) await walk(p, left - 1);
    }
  };
  await walk(work, 8);
  return out.sort();
}

/**
 * THE SESSIONS THIS MACHINE HOLDS RIGHT NOW: the folders under the WORKDIR's `.loom/sessions/` that hold a
 * conversation — the same rule the panel's list applies (`loombot/registry.ts` `sessionFolders`, 2026-11-08).
 * HOME has nothing to do with it any more: there is no index there to read, which is why a rename of
 * `~/.loom` cannot empty this list.
 */
export async function sessionIds(workdir: string): Promise<string[]> {
  const dir = workdir + "/.loom/sessions";
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      if (!e.isDirectory) continue;
      const convo = dir + "/" + e.name + "/conversation.jsonl";
      try {
        await Deno.stat(convo);
      } catch {
        continue;
      }
      out.push(e.name);
    }
  } catch {
    return [];
  }
  return out.sort();
}

/**
 * THE SESSION'S OWN TRANSCRIPT, one row per message: the machine's record of what the agent was given.
 * A message that carries a picture has `content` as an ARRAY of blocks and one of them is `type: "image"`;
 * a message of words alone has `content` as a string (`loom/session.ts`, `loom/providers/openai.ts`).
 */
export async function conversation(
  work: string,
  id: string,
): Promise<Array<Record<string, unknown>>> {
  const file = work + "/.loom/sessions/" + id + "/conversation.jsonl";
  let text = "";
  try {
    text = await Deno.readTextFile(file);
  } catch {
    return [{ error: "no transcript at " + file }];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let rec: Record<string, unknown>;
    try {
      rec = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const content = rec.content;
    const parts = Array.isArray(content) ? content as Array<Record<string, unknown>> : null;
    rows.push({
      i: rows.length,
      role: rec.role,
      from: rec.from,
      blocks: parts ? parts.map((p) => p.type) : ["(a string)"],
      images: parts ? parts.filter((p) => p.type === "image").length : 0,
      chars: typeof content === "string" ? content.length : JSON.stringify(content).length,
      words: (typeof content === "string" ? content : JSON.stringify(content)).slice(0, 110),
    });
  }
  return rows;
}

/** WHAT THE MODEL WAS SENT carrying `probe`: the turn the agent actually read, not the one the page meant. */
export function turnsFor(
  bodies: Array<Record<string, unknown>>,
  probe: string,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const body of bodies) {
    const messages = (body.messages ?? []) as Array<Record<string, unknown>>;
    if (!Array.isArray(messages)) continue;
    for (const m of messages) {
      if (m.role !== "user") continue;
      const asText = JSON.stringify(m.content ?? "");
      if (!asText.includes(probe.slice(0, 24))) continue;
      const parts = Array.isArray(m.content) ? m.content as Array<Record<string, unknown>> : null;
      out.push({
        blocks: parts ? parts.map((p) => p.type ?? "?") : ["(a string)"],
        images: parts
          ? parts.filter((p) => p.type === "image_url" || p.type === "image").length
          : 0,
        imageChars: parts
          ? parts.reduce(
            (n, p) => n + (((p.image_url as { url?: string } | undefined)?.url ?? "").length),
            0,
          )
          : 0,
      });
    }
  }
  return out;
}

/** The page's own way of saying "there is no session in me": the path is not a session's, and `HERE` is not a global. */
async function openPicker(chrome: Chrome, panel: string): Promise<string> {
  // THE PANEL IS THE PICKER, at `/server/<id>` (2026-11-16): `/client/` is not an address this edge serves.
  await navigate(chrome, panel + "/", { timeoutMs: 60_000 });
  await until(chrome, `!!document.getElementById("in")`, {
    what: "the picker's composer",
    timeoutMs: 45_000,
  });
  const path = await evaluate<string>(chrome, "location.pathname");
  if (path.indexOf("/session/") >= 0 || path.indexOf("/a/") >= 0) {
    throw new Error("the picker did not open on the picker: " + path);
  }
  await new Promise((r) => setTimeout(r, 800));
  return path;
}

/** ONE PRESS, AND WHATEVER IT PRODUCED: the two ways it can end are both readings. */
async function pressAndWatch(
  chrome: Chrome,
  text: string,
): Promise<{ elapsedMs: number; outcome: { kind: string; path?: string; msg?: string } }> {
  await fill(chrome, "#in", text);
  const enteredAt = Date.now();
  await enter(chrome);
  const outcome = await until<{ kind: string; path?: string; msg?: string }>(chrome, LANDED, {
    what: "the press to land somewhere",
    timeoutMs: 60_000,
  });
  return { elapsedMs: Date.now() - enteredAt, outcome };
}

/**
 * **THE TREE'S OWN CLIENT, SERVED IN PLACE OF THE DEPLOYED ONE.**
 *
 * The edge serves the bundle it was released with, so a change under `client/` is invisible to this rig until
 * somebody deploys it — which would make "measured through the deployed client" a thing nobody can check
 * BEFORE a release. CDP's `Fetch` domain answers the browser instead of the network: the DOCUMENT is still the
 * edge's own, the lease, the relay link and loombot are all real, and only the script's BYTES are this tree's.
 *
 * What it does NOT prove is that anything is deployed. That is the other half of the report: `remoteClient()`
 * builds `session.<hash>.js` from this tree, and the edge's document names one — the two names are equal
 * exactly when the deployment IS this tree. Both are in the report, so the reading says which artifacts were
 * compared rather than asserting it.
 */
export async function serveClientFromTree(
  chrome: Chrome,
  tree: string,
): Promise<{ url: string; bytes: number; served: () => number }> {
  // DYNAMIC, so a run against the DEPLOYED client never drags esbuild into the rig's graph.
  const { remoteClient } = await import(`file://${tree}/tools/client_build.ts`) as {
    remoteClient: () => Promise<{ files: { script: { url: string; text: string } } }>;
  };
  const built = await remoteClient();
  const body = encodeBase64(new TextEncoder().encode(built.files.script.text));
  let served = 0;
  chrome.on("Fetch.requestPaused", (p) => {
    const requestId = String(p.requestId ?? "");
    served++;
    void chrome.cdp.send("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: "content-type", value: "text/javascript; charset=utf-8" },
        { name: "cache-control", value: "no-store" },
      ],
      body,
    });
  });
  // **A SCRIPT THE BROWSER ALREADY HAS IS NEVER REQUESTED, SO IT IS NEVER INTERCEPTED.** The ticket's own
  // navigation has loaded this page once, its script is served `cache-control: immutable`, and the next
  // navigation is answered from the cache with no request at all — measured: the substitution below fired zero
  // times while the page went on showing the DEPLOYED client's words. So the cache is EMPTIED once, here, and
  // the fulfilled answer says `no-store` so it does not go back in.
  //
  // AND IT IS EMPTIED RATHER THAN DISABLED: `Network.setCacheDisabled` and `Network.setBypassServiceWorker` are
  // session-wide, and with either one on, this rig's LATER steps stopped loading the app inside the panel's
  // frame ("timed out waiting for the app's own page inside the frame", measured on a run whose first eight
  // steps are green without them). One cache to empty, nothing else switched off.
  await chrome.cdp.send("Network.clearBrowserCache", {}).catch(() => {});
  // ANY NAME THE DOCUMENT ASKS FOR: the edge's document names ITS hash and this tree's build has its own, so a
  // substitution has to match the URL inside the bytes that are already deployed.
  await chrome.cdp.send("Fetch.enable", {
    patterns: [{ urlPattern: "*/client/session.*.js", requestStage: "Request" }],
  });
  return {
    url: built.files.script.url,
    bytes: built.files.script.text.length,
    served: () => served,
  };
}

/**
 * THE SCENARIO: the picture, then what it cost, then the control that must not change.
 */
export async function firstMessageOnPicker(
  deps: FirstMessageDeps,
): Promise<FirstMessageResult> {
  const { chrome, panel, relay, work, home, port, loombotCookie, evidence } = deps;
  const readings: Record<string, unknown> = {};
  const shots: string[] = [];
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

  // ── A. THE PICKER, A PICTURE PASTED, AND THE WORDS.
  readings.picker = await openPicker(chrome, panel);
  readings.pasteSaid = await evaluate<string>(
    chrome,
    `pastePng("rig-first-message.png", 420, 300)`,
  );
  await until(chrome, HAS_CHIP, { what: "the pasted picture's chip", timeoutMs: 30_000 });
  // THE PASTE'S OWN STATE, and the reading this change rests on: nothing has been sent yet. A draft that held
  // a POINTER would have left a file on the machine by now (card t20261022-030939-c6a3).
  readings.afterPaste = await evaluate<Record<string, unknown>>(chrome, READ);
  const shotPasted = evidence + "/first-message-01-picker-pasted.png";
  shots.push(shotPasted);
  await screenshot(chrome, shotPasted);

  const signaturesBefore = await sessionIds(work);
  readings.sessionsBefore = signaturesBefore;
  const press = await pressAndWatch(chrome, PROBE);
  readings.press = press;
  const shotAfterEnter = evidence + "/first-message-02-after-enter.png";
  shots.push(shotAfterEnter);
  await screenshot(chrome, shotAfterEnter);
  readings.afterEnter = await evaluate<Record<string, unknown>>(chrome, READ);

  // ── B. WHAT THE PRESS DID TO THE MACHINE: a row, a transcript, and whatever was staged.
  await new Promise((r) => setTimeout(r, 2500));
  const afterPress = await sessionIds(work);
  const made = afterPress.filter((s) => !signaturesBefore.includes(s));
  readings.machine = {
    sessionsAfterPress: afterPress,
    newSessions: made,
    default_when_delivered: made.map((id) => ({ id })),
    uploads: await uploadsOnDisk(work),
  };
  const transcripts: Record<string, unknown> = {};
  for (const id of made) transcripts[id] = await conversation(work, id);
  readings.transcripts = transcripts;

  // THE TWO PATHS, ASKED OF THE MACHINE ITSELF: the one the picker's page would build from its own mount
  // (`contentBase()` on `/client/` is `/client`), and the one a session's upload is at. Three bytes rather
  // than a picture, so the SECOND refusal is about shape and not about a file left behind: what is being
  // compared is whether the route exists at all.
  const probe = async (target: string): Promise<Record<string, unknown>> => {
    const r = await fetch(`http://127.0.0.1:${port}${target}`, {
      method: "POST",
      headers: { cookie: loombotCookie, "x-loom-name": "probe.png", "content-type": "image/png" },
      body: new Uint8Array([1, 2, 3]),
    });
    const body = (await r.text()).slice(0, 200);
    return { target, status: r.status, body };
  };
  readings.machinePaths = [
    await probe("/client/upload").catch((e) => ({ target: "/client/upload", threw: String(e) })),
    ...(made.length
      ? [
        await probe(`/a/${encodeURIComponent(made[0])}/upload`).catch((e) => ({
          target: "/a/<new>/upload",
          threw: String(e),
        })),
      ]
      : []),
  ];

  // ── C. WHAT THE PERSON IS LEFT HOLDING, AND WHAT A SECOND PRESS DOES WITH IT. `HERE` is still "new", so
  // the press is the same press — and the words have already been delivered once.
  readings.pressAgain = { pressed: false };
  if (press.outcome.kind === "said") {
    const again = await pressAndWatch(chrome, PROBE);
    await new Promise((r) => setTimeout(r, 2500));
    const afterAgain = await sessionIds(work);
    readings.pressAgain = {
      pressed: true,
      elapsedMs: again.elapsedMs,
      outcome: again.outcome,
      sessionsAfter: afterAgain,
      newSinceFirst: afterAgain.filter((s) => !afterPress.includes(s)),
      page: await evaluate<Record<string, unknown>>(chrome, READ),
    };
    const shotAgain = evidence + "/first-message-03-pressed-again.png";
    shots.push(shotAgain);
    await screenshot(chrome, shotAgain);
  }

  // ── D. THE PICTURE, IF THE PAGE EVER LANDS ON A SESSION WITH IT (the shape a fix has to produce).
  const landing = (readings.afterEnter as { path?: string }).path ?? "";
  const landedId = landing.indexOf("/session/") === 0
    ? decodeURIComponent(landing.slice("/session/".length))
    : null;
  readings.landing = { id: landedId, chips: (readings.afterEnter as { chips?: unknown[] }).chips };
  if (landedId) {
    await new Promise((r) => setTimeout(r, 1500));
    const held = await evaluate<Record<string, unknown>>(chrome, READ);
    readings.onLanding = held;
    readings.transcriptOnLanding = await conversation(work, landedId);
    const shotLanding = evidence + "/first-message-04-session-landed.png";
    shots.push(shotLanding);
    await screenshot(chrome, shotLanding);
    const chipsHeld = ((held.chips as unknown[] | null) ?? []).length;
    if (chipsHeld > 0) {
      const before = await evaluate<number>(
        chrome,
        "(window.__wire || []).filter((f) => f.dir === 'out').length",
      );
      await enter(chrome);
      await new Promise((r) => setTimeout(r, 5000));
      const after = await evaluate<Record<string, unknown>>(chrome, READ);
      readings.secondSend = { chipsOnLanding: chipsHeld, wireBefore: before, after };
      readings.transcriptAfterSecondSend = await conversation(work, landedId);
      readings.uploadsAfterSecondSend = await uploadsOnDisk(work);
      const shotSecond = evidence + "/first-message-05-after-second-send.png";
      shots.push(shotSecond);
      await screenshot(chrome, shotSecond);
    }
  }

  // ── E. WHAT THE AGENT READ, from the model's own request bodies.
  readings.agent = { turnsCarryingTheProbe: turnsFor(deps.modelBodies(), PROBE) };

  // ── F. THE CONTROL: a first message with NO picture, from a composer with nothing in it.
  readings.control = await noPictureControl({ chrome, panel, relay, work, home, evidence });

  // ── G. THE RETRY: what a second press does after a refusal, which is the worst part of the old fault.
  readings.retry = await retryAfterRefusal({ chrome, panel, relay, work, home, evidence });
  return { ok: true, evidence: shots, readings };
}

/**
 * **A PRESS AFTER A REFUSAL MUST NOT MAKE A SECOND SESSION** — measured, because the old client made one
 * (`20261022T193823`, then `20261022T193826` with the same words delivered twice) and pressing again is exactly
 * what a refusal invites.
 *
 * THE REFUSAL IS A REAL ONE, from the MACHINE: a `.txt` is something a model cannot read, so the upload is
 * answered with the machine's own sentence (415) and the press ends in "not sent yet". Then:
 *
 *   1. press again, same words  → still ONE row, still nothing sent
 *   2. remove the file, press again → the SAME row, and the words go through the ordinary send
 *
 * A row made and then abandoned would show up here as a second id — and the last reading, `uploads/`, is empty
 * only if every staged file was named by a message.
 */
async function retryAfterRefusal(
  deps: {
    chrome: Chrome;
    relay: string;
    panel: string;
    work: string;
    home: string;
    evidence: string;
  },
): Promise<Record<string, unknown>> {
  const { chrome, panel, work, evidence } = deps;
  // CLEAR THE STORAGE, THEN NAVIGATE — never `location.reload()` inside an evaluate: it returns before the
  // document is replaced, so the wait beside it resolves against the OLD document and the paste that follows
  // lands on a page that is being torn down (measured: "the pasted file's chip" waited 30s for a chip that the
  // new page never had).
  // **THE LEASE IS IN `sessionStorage` TOO** (measured: `loom.client.lease`, and clearing the whole store sent the
  // next navigation to the account page with "the relay sent you here because that browser held no session for
  // the machine"). So only THIS change's own keys are dropped, never the store.
  await evaluate(
    chrome,
    `(() => {
      for (const k of Object.keys(sessionStorage)) {
        if (k === "loom.creating" || k.indexOf("loom.first.") === 0) sessionStorage.removeItem(k);
      }
      localStorage.removeItem("loom.chips.new");
      return true;
    })()`,
  );
  await openPicker(chrome, panel);
  await until(
    chrome,
    `(() => { const el = document.getElementById("chips"); return !!el && el.children.length === 0; })()`,
    { what: "an empty composer on the picker", timeoutMs: 20_000 },
  );

  const before = await sessionIds(work);
  const pasted = await evaluate<string>(chrome, `pasteText("rig-notes.txt")`);
  await until(chrome, HAS_CHIP, { what: "the pasted file's chip", timeoutMs: 30_000 });
  const text = "rig retry: this message survives a refusal";

  const first = await pressAndWatch(chrome, text);
  await new Promise((r) => setTimeout(r, 1500));
  const afterFirst = await sessionIds(work);
  const madeByFirst = afterFirst.filter((id) => !before.includes(id));

  const second = await pressAndWatch(chrome, text);
  await new Promise((r) => setTimeout(r, 1500));
  const afterSecond = await sessionIds(work);
  const madeBySecond = afterSecond.filter((id) => !before.includes(id));

  // THE FILE GOES, THE WORDS STAY, AND THE PRESS BELONGS TO THE ROW THAT IS ALREADY HOLDING THEM.
  await evaluate(
    chrome,
    `(() => { const x = document.querySelector("#chips .chipx"); if (x) x.click(); return !!x; })()`,
  );
  await until(
    chrome,
    `(() => { const el = document.getElementById("chips"); return !!el && el.children.length === 0; })()`,
    { what: "the chip to go", timeoutMs: 15_000 },
  );
  const third = await pressAndWatch(chrome, text);
  await new Promise((r) => setTimeout(r, 3000));
  const afterThird = await sessionIds(work);
  const made = afterThird.filter((id) => !before.includes(id));
  const landing = third.outcome.path ?? "";
  const id = landing.indexOf("/session/") === 0
    ? decodeURIComponent(landing.slice("/session/".length))
    : (made[0] ?? null);
  const shot = evidence + "/first-message-07-after-retry.png";
  await screenshot(chrome, shot);
  return {
    pasted,
    first: { elapsedMs: first.elapsedMs, outcome: first.outcome, rows: madeByFirst },
    second: { elapsedMs: second.elapsedMs, outcome: second.outcome, rows: madeBySecond },
    third: { elapsedMs: third.elapsedMs, outcome: third.outcome, rows: made },
    rowsForThisMessage: made,
    transcript: id ? await conversation(work, id) : null,
    uploadsOnDisk: await uploadsOnDisk(work),
    screenshot: shot,
  };
}

/**
 * ACCEPTANCE 4, MEASURED RATHER THAN ARGUED: a first message with nothing to attach makes the same request it
 * always did — one POST, no upload, and the page moving as soon as the machine answers. `elapsedMs` here is the
 * number to compare across a change; whether the page MOVES is the one that says the message went in one turn.
 */
async function noPictureControl(
  deps: {
    chrome: Chrome;
    relay: string;
    panel: string;
    work: string;
    home: string;
    evidence: string;
  },
): Promise<Record<string, unknown>> {
  const { chrome, panel, work, evidence } = deps;
  await openPicker(chrome, panel);
  // A COMPOSER WITH NOTHING IN IT: the picture from the first half is still a chip in this page's draft, and a
  // control that carried it would be measuring the same fault twice. The key is the page's own (CHIP_KEY +
  // HERE), and dropping it is what the chip's own remove control does (`saveChips` writes it back).
  await evaluate(chrome, `(() => { localStorage.removeItem("loom.chips.new"); return true; })()`);
  await openPicker(chrome, panel);
  await until(
    chrome,
    `(() => { const el = document.getElementById("chips"); return !!el && el.children.length === 0; })()`,
    { what: "an empty composer", timeoutMs: 20_000 },
  );
  await new Promise((r) => setTimeout(r, 600));
  const text = "rig control: a first message with no picture at all";
  const signaturesBefore = await sessionIds(work);
  const press = await pressAndWatch(chrome, text);
  await new Promise((r) => setTimeout(r, 2500));
  const after = await evaluate<Record<string, unknown>>(chrome, READ);
  const afterIndex = await sessionIds(work);
  const made = afterIndex.filter((s) => !signaturesBefore.includes(s));
  const landing = press.outcome.path ?? "";
  const id = landing.indexOf("/session/") === 0
    ? decodeURIComponent(landing.slice("/session/".length))
    : (made[0] ?? null);
  const shot = evidence + "/first-message-06-no-picture.png";
  await screenshot(chrome, shot);
  return {
    text,
    elapsedMs: press.elapsedMs,
    outcome: press.outcome,
    newSessions: made,
    uploadRequests:
      ((after.reqs as Array<Record<string, unknown>>) ?? []).filter((r) =>
        String(r.url).indexOf("/upload") >= 0
      ).length,
    framesSent: ((after.out as Array<Record<string, unknown>>) ?? []).length,
    wireBytesOut: after.outBytes,
    session: id,
    transcript: id ? await conversation(work, id) : null,
    uploadsOnDisk: await uploadsOnDisk(work),
    screenshot: shot,
  };
}
