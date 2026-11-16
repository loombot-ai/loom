#!/usr/bin/env -S deno run -A
/**
 * THE LOCAL CLIENT'S NEW-SESSION PAGE, MEASURED IN A REAL BROWSER (card t20261022-043219-09eb).
 *
 * THE OTHER HALF OF `first_message_repro.ts`. That file drives the RELAY client at the edge, where the picker
 * is `client/pages/session.js` (the conversation module, with the chips and the upload phase) reached at
 * `/client/`. This one drives the MACHINE's own picker — `/` on a loombot of THIS checkout.
 *
 * **THE TWO WERE DIFFERENT DOCUMENTS UNTIL 2026-10-22, AND THIS FILE IS WHY THEY ARE NOT.** Measured here
 * first: `/` was `loombot/home_page.ts` running `client/pages/home.js`, with no `#chips` element and no paste
 * handler, so a screenshot pasted on it went nowhere while the same machine's session page (`/session/<id>`) took
 * the same paste and sent text and picture as ONE message. `/` is now that same session document with no
 * session in it, so the three readings below are readings of ONE page:
 *
 *   1. can the picker carry a picture at all? (a paste, and what the page did with it) — it could not; it can
 *   2. what does a first message cost on it — requests, and where the page lands?
 *   3. and the same paste on `/session/<id>`, which was the control that made (1) a reading rather than a gap.
 *
 * Nothing here touches production: own port, own workdir, own HOME, a canned model, a pairing code off a pty.
 *
 *   deno run -A test/browser-test/picker_local.ts --checkout <tree> --rig <scratch> --evidence <dir>
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  screenshot,
  until,
} from "./cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-picker-rig-" });
const EVIDENCE = flag("--evidence") ?? RIG + "/evidence";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();

const lines: string[] = [];
const said: string[] = [];
const say = (s: string): void => {
  said.push(s);
  console.log("[picker] " + s);
};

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

/** A CANNED MODEL THAT RECORDS WHAT IT WAS SENT: the only place "what the agent got" is a fact. */
function startCannedModel() {
  const bodies: Array<Record<string, unknown>> = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    const raw = await req.text();
    try {
      bodies.push(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      bodies.push({ unparsed: raw.slice(0, 200) });
    }
    const base = { id: "canned", object: "chat.completion.chunk", created: 1, model: "rig-canned" };
    const chunks = [
      {
        ...base,
        choices: [{
          index: 0,
          delta: { role: "assistant", content: "rig: acknowledged." },
          finish_reason: null,
        }],
      },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } },
    ];
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const ch of chunks) c.enqueue(enc.encode("data: " + JSON.stringify(ch) + "\n\n"));
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  });
  return {
    port: (server.addr as Deno.NetAddr).port,
    bodies: () => bodies,
    stop: () => server.shutdown(),
  };
}

/** REQUESTS AND FRAMES, RECORDED BEFORE THE DOCUMENT EXISTS. On this home `send` IS `fetch` (platform.js). */
const INSTRUMENT = `(() => {
  window.__reqs = [];
  const real = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input && input.url ? input.url : input);
    const rec = { url: url, method: String((init && init.method) || "GET").toUpperCase(), t: Date.now() };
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
      try { window.__wire.push({ dir: "out", t: Date.now(), data: String(data) }); } catch (e) { /* bytes */ }
      return send(data);
    };
    ws.addEventListener("message", function (ev) {
      try { window.__wire.push({ dir: "in", t: Date.now(), data: String(ev.data) }); } catch (e) { /* bytes */ }
    });
    return ws;
  }
  W.prototype = Real.prototype;
  W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3;
  window.WebSocket = W;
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

/** WHAT THIS DOCUMENT IS, AND WHAT IT DID. The scripts and the chip element are the two-client difference. */
const READ = `(() => {
  const el = document.getElementById("chips");
  const chips = el ? [...el.children].map((c) => {
    const img = c.querySelector("img");
    return { cls: c.className, src: img ? img.src : "(no img)", natural: img ? img.naturalWidth + "x" + img.naturalHeight : "-" };
  }) : null;
  const store = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.indexOf("loom.chips.") === 0) store[k] = localStorage.getItem(k);
  }
  const box = document.getElementById("in");
  const msg = document.getElementById("composermsg") || document.getElementById("startmsg");
  return {
    path: location.pathname,
    scripts: [...document.scripts].map((s) => s.src.split("/").pop() || "(inline)"),
    hasChipsElement: !!el,
    chips: chips,
    store: store,
    box: box ? { value: box.value, disabled: !!box.disabled } : null,
    msg: msg && !msg.hidden ? msg.textContent : "",
    reqs: window.__reqs || [],
    frames: (window.__wire || []).map((f) => {
      let parsed = null;
      try { parsed = JSON.parse(f.data); } catch (e) { parsed = null; }
      return { dir: f.dir, type: parsed && parsed.type, json: parsed };
    }),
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

const LANDED = `(() => {
  if (location.pathname.indexOf("/session/") >= 0) return { kind: "session", path: location.pathname };
  const m = document.getElementById("composermsg") || document.getElementById("startmsg");
  const said = m && !m.hidden && m.textContent ? m.textContent : "";
  if (said) return { kind: "said", msg: said, path: location.pathname };
  return null;
})()`;

async function uploadsOnDisk(): Promise<string[]> {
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
        out.push(p.slice(WORK.length + 1) + " (" + st.size + " bytes)");
      } else if (e.isDirectory && left > 0) await walk(p, left - 1);
    }
  };
  await walk(WORK, 8);
  return out.sort();
}

// THE LIST IS THE DISK (2026-11-08): the folders under the workdir's `.loom/sessions/` that hold a
// conversation — there is no index under HOME to read, which is why a rename of `~/.loom` cannot empty it.
async function sessionIds(): Promise<string[]> {
  const dir = WORK + "/.loom/sessions";
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) {
      if (!e.isDirectory) continue;
      try {
        await Deno.stat(dir + "/" + e.name + "/conversation.jsonl");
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

async function conversation(id: string): Promise<Array<Record<string, unknown>>> {
  const file = WORK + "/.loom/sessions/" + id + "/conversation.jsonl";
  let text = "";
  try {
    text = await Deno.readTextFile(file);
  } catch {
    return [{ error: "no transcript at " + file }];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const rec = JSON.parse(line) as Record<string, unknown>;
    const content = rec.content;
    const parts = Array.isArray(content) ? content as Array<Record<string, unknown>> : null;
    rows.push({
      role: rec.role,
      blocks: parts ? parts.map((p) => p.type) : ["(a string)"],
      images: parts ? parts.filter((p) => p.type === "image").length : 0,
      words: (typeof content === "string" ? content : JSON.stringify(content)).slice(0, 80),
    });
  }
  return rows;
}

/** WHAT THE MODEL WAS SENT carrying `probe`. */
function turnsFor(bodies: Array<Record<string, unknown>>, probe: string) {
  const out: Array<Record<string, unknown>> = [];
  for (const body of bodies) {
    const messages = (body.messages ?? []) as Array<Record<string, unknown>>;
    if (!Array.isArray(messages)) continue;
    for (const m of messages) {
      if (m.role !== "user") continue;
      if (!JSON.stringify(m.content ?? "").includes(probe.slice(0, 20))) continue;
      const parts = Array.isArray(m.content) ? m.content as Array<Record<string, unknown>> : null;
      out.push({
        blocks: parts ? parts.map((p) => p.type ?? "?") : ["(a string)"],
        images: parts
          ? parts.filter((p) => p.type === "image_url" || p.type === "image").length
          : 0,
      });
    }
  }
  return out;
}

await Deno.mkdir(WORK, { recursive: true });
await Deno.mkdir(HOME + "/.loom", { recursive: true });
await Deno.mkdir(EVIDENCE, { recursive: true });

const report: Record<string, unknown> = { checkout: CHECKOUT, port: PORT, rig: RIG };
const cloud = startCannedModel();
await Deno.writeTextFile(
  HOME + "/.loom/config.json",
  JSON.stringify(
    {
      providers: {
        rig: {
          protocol: "openai",
          model: "rig-canned",
          baseUrl: `http://127.0.0.1:${cloud.port}/v1`,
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

let chrome: Chrome | undefined;
let loombot: Deno.ChildProcess | undefined;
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
  report.workdir = workdir.trim();

  chrome = await launchChrome({ profile: RIG + "/chrome" });
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

  // ── THE DOOR: a pairing code off the pty, as every rig here does it.
  await navigate(chrome, `http://127.0.0.1:${PORT}/pairing`);
  const codeLine = await waitLine(/phone login: code \d{6}/, "the pairing code", 30_000);
  const code = codeLine.match(/code (\d{6})/)?.[1];
  if (!code) throw new Error("no six digits: " + codeLine);
  await until(
    chrome,
    `(() => { const g = document.getElementById("go"); if (!g) return false; const r = g.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`,
    { what: "the pairing box", timeoutMs: 20_000 },
  );
  await fill(chrome, "#digits", code);
  await pressSelector(chrome, "#go");
  await until(chrome, `location.pathname === "/" && !!document.getElementById("in")`, {
    what: "the panel after pairing",
    timeoutMs: 30_000,
  });

  // ── 1. THE LOCAL PICKER, WITH A PICTURE PASTED ONTO IT.
  const pickerBefore = await evaluate<Record<string, unknown>>(chrome, READ);
  const shotPicker = EVIDENCE + "/local-01-picker-pasted.png";
  const pasted = await evaluate<string>(chrome, `pastePng("local-first-message.png", 420, 300)`);
  await new Promise((r) => setTimeout(r, 2000));
  const pickerAfterPaste = await evaluate<Record<string, unknown>>(chrome, READ);
  await screenshot(chrome, shotPicker);
  say("the local / page loads " + JSON.stringify(pickerBefore.scripts));
  say("it has a #chips element: " + pickerBefore.hasChipsElement);
  say(
    "the paste said " + JSON.stringify(pasted) + " and the page then held " +
      JSON.stringify(pickerAfterPaste.chips ?? null) + "; requests naming /upload " +
      JSON.stringify(
        (pickerAfterPaste.reqs as Array<Record<string, unknown>>).filter((r) =>
          String(r.url).indexOf("/upload") >= 0
        ),
      ),
  );

  const probe = "local: what is in this screenshot?";
  const idsBefore = await sessionIds();
  await fill(chrome, "#in", probe);
  const enteredAt = Date.now();
  await enter(chrome);
  let pickerOutcome: Record<string, unknown> = { kind: "nothing", path: "" };
  try {
    pickerOutcome = await until<Record<string, unknown>>(chrome, LANDED, {
      what: "the local press to land somewhere",
      timeoutMs: 60_000,
    });
  } catch (e) {
    pickerOutcome = { kind: "nothing", why: String(e) };
  }
  const pickerElapsed = Date.now() - enteredAt;
  await new Promise((r) => setTimeout(r, 2500));
  const pickerAfterPress = await evaluate<Record<string, unknown>>(chrome, READ);
  const idsAfter = await sessionIds();
  const madePicker = idsAfter.filter((s) => !idsBefore.includes(s));
  report.localPicker = {
    before: pickerBefore,
    pasteSaid: pasted,
    afterPaste: pickerAfterPaste,
    probe,
    elapsedMs: pickerElapsed,
    outcome: pickerOutcome,
    afterPress: pickerAfterPress,
    newSessions: madePicker,
    transcripts: Object.fromEntries(
      await Promise.all(madePicker.map(async (id) => [id, await conversation(id)])),
    ),
    uploadsOnDisk: await uploadsOnDisk(),
    agent: turnsFor(cloud.bodies(), probe),
    screenshot: shotPicker,
  };
  say(
    "the local press: " + pickerElapsed + "ms, " + JSON.stringify(pickerOutcome) +
      ", sessions made " + JSON.stringify(madePicker),
  );
  const localPickerId = madePicker[0] ??
    ((pickerOutcome.path as string | undefined)?.match(/\/session\/([^/]+)/)?.[1]);

  // ── 2. THE SAME MACHINE'S SESSION PAGE: the control that makes (1) a difference and not a gap. Same client
  // directory, same bundler, same browser; a different PAGE (`client/pages/session.js`).
  const sessionId = localPickerId ?? (await (async () => {
    const jar = await chrome.cdp.send("Network.getCookies", {
      urls: [`http://127.0.0.1:${PORT}/`],
    });
    const cookie =
      ((jar.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [])
        .map((c) => c.name + "=" + c.value).join("; ");
    const r = await fetch(`http://127.0.0.1:${PORT}/apis/sessions`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ text: "a session to paste into" }),
    });
    return ((await r.json()) as { id?: string }).id;
  })());
  const sessionUrl = `http://127.0.0.1:${PORT}/session/${encodeURIComponent(String(sessionId))}`;
  await navigate(chrome, sessionUrl, { timeoutMs: 60_000 });
  await until(
    chrome,
    `!!document.getElementById("in") && !document.getElementById("in").disabled`,
    {
      what: "the session composer",
      timeoutMs: 30_000,
    },
  );
  await new Promise((r) => setTimeout(r, 1500));
  const sessionBefore = await evaluate<Record<string, unknown>>(chrome, READ);
  const sessionPaste = await evaluate<string>(chrome, `pastePng("local-session.png", 420, 300)`);
  await until(
    chrome,
    `(() => { const el = document.getElementById("chips"); return !!el && el.children.length > 0; })()`,
    { what: "the chip on the session page", timeoutMs: 30_000 },
  );
  const sessionProbe = "local session: what is in this screenshot?";
  await fill(chrome, "#in", sessionProbe);
  const sessionEnter = Date.now();
  await enter(chrome);
  await new Promise((r) => setTimeout(r, 4000));
  const sessionAfter = await evaluate<Record<string, unknown>>(chrome, READ);
  const shotSession = EVIDENCE + "/local-02-session-sent.png";
  await screenshot(chrome, shotSession);
  report.localSession = {
    url: sessionUrl,
    before: sessionBefore,
    pasteSaid: sessionPaste,
    elapsedMs: Date.now() - sessionEnter,
    after: sessionAfter,
    transcript: await conversation(String(sessionId)),
    uploadsOnDisk: await uploadsOnDisk(),
    agent: turnsFor(cloud.bodies(), sessionProbe),
    screenshot: shotSession,
  };
  say("the local /session/<id> page loads " + JSON.stringify(sessionBefore.scripts));
  say(
    "its paste: " + JSON.stringify(sessionPaste) + "; uploads it asked for: " +
      JSON.stringify(
        (sessionAfter.reqs as Array<Record<string, unknown>>).filter((r) =>
          String(r.url).indexOf("/upload") >= 0
        ).map((r) => ({
          url: String(r.url).replace(`http://127.0.0.1:${PORT}`, ""),
          status: r.status,
        })),
      ),
  );

  report.said = said;
  await Deno.writeTextFile(EVIDENCE + "/report.json", JSON.stringify(report, null, 2) + "\n");
  console.log("EVIDENCE " + EVIDENCE + "/report.json");
} finally {
  try {
    await loombot?.stdin.getWriter().write(new TextEncoder().encode("\u0003"));
  } catch { /* gone */ }
  await loombot?.status.catch(() => {});
  cloud.stop();
  await chrome?.stop();
}
