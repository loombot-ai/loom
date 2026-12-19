#!/usr/bin/env -S deno run -A
// rig: measures
/**
 * WHAT A PASTED IMAGE DOES BEFORE IT IS SENT, measured in a real browser against a loombot of THIS checkout
 * (card t20261022-030939-c6a3).
 *
 * `upload_repro.ts` beside this file drives the DEPLOYED client through the relay, which is the right rig for
 * a fault that only the edge shows - and the wrong one for a CLIENT edit, because the edge serves its own
 * committed bundle and never sees a local one. This is the other half: loombot on its own port, own workdir and
 * own HOME (the rule test/browser-test/AGENT.md states), a CANNED model, and the session page of the tree
 * under test driven in headless Chrome over CDP. No relay, no account, no production, nothing bound.
 *
 * THE FIVE READINGS THE CARD ASKS FOR, each a number rather than a judgement:
 *
 *   1. PASTE: is a POST made to the machine at all?  (the fault: yes, before anybody sent anything)
 *   2. THE DRAFT after that paste: BYTES, or a POINTER to something on the machine?
 *   3. REFRESH: is the picture still drawn, and from what - a `blob:` of stored bytes, or a request for a
 *      path?  The request count is the number, not the picture alone.
 *   4. SEND: the POST happens now, one per attachment, and `frame.uploads` carries the ids.
 *   5. `refused`: the bytes are still here and the composer takes the next message; `sent`: they are gone.
 *
 * AND THE ORPHAN, which is a reading off the DISK and not off the page: after a paste with no send and a
 * refresh, is there a file under the rig's own `<session>/run-<ts>/uploads/` that no message names?
 *
 * The page's own variables are NOT globals (the bundle is one function body, `client/README.md`), so every
 * reading comes from the DOM, from `indexedDB`/`localStorage` and from the frames on the wire, and the
 * instrumentation is added BEFORE the document loads so it wraps the page's own `fetch` and `WebSocket`
 * rather than racing them.
 *
 *   deno run -A test/browser-test/upload_local.ts --checkout <tree to run> --rig <scratch dir> [--label before]
 */
import {
  type Chrome,
  evaluate,
  fill,
  freePort,
  launchChrome,
  navigate,
  pressSelector,
  until,
} from "./lib/cdp.ts";

const args = Deno.args;
const flag = (n: string): string | undefined => {
  const i = args.indexOf(n);
  return i < 0 ? undefined : args[i + 1];
};
const HERE = new URL(".", import.meta.url).pathname;
const CHECKOUT = flag("--checkout") ?? HERE + "../..";
const PORT = Number(flag("--port") ?? freePort());
const RIG = flag("--rig") ?? await Deno.makeTempDir({ prefix: "loom-upload-rig-" });
const LABEL = flag("--label") ?? "run";
const WORK = RIG + "/work";
const HOME = RIG + "/home";
const DENO = Deno.execPath();

const lines: string[] = [];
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
async function waitLine(re: RegExp, why: string, ms = 60_000): Promise<string> {
  const deadline = Date.now() + ms;
  for (;;) {
    for (const l of lines) if (re.test(l)) return l;
    if (Date.now() > deadline) {
      throw new Error("waited for " + why + " and got:\n  " + lines.slice(-15).join("\n  "));
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A MODEL THAT THINKS FOR A WHILE, so a turn in flight is a state a reading can be taken in. */
function startCannedModel(delayMs: number) {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/chat/completions")) return new Response("no", { status: 404 });
    await new Promise((r) => setTimeout(r, delayMs));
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
    stop: () => {
      void server.shutdown();
    },
  };
}

/** THE TWO THINGS THE PAGE DOES WITH THE NETWORK, recorded before the document exists: requests, and frames. */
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
      try { window.__wire.push({ dir: "out", t: Date.now(), data: String(data) }); } catch (e) { /* not text */ }
      return send(data);
    };
    ws.addEventListener("message", function (ev) {
      try { window.__wire.push({ dir: "in", t: Date.now(), data: String(ev.data) }); } catch (e) { /* not text */ }
    });
    return ws;
  }
  W.prototype = Real.prototype;
  W.CONNECTING = 0; W.OPEN = 1; W.CLOSING = 2; W.CLOSED = 3;
  window.WebSocket = W;
  // THE COMPOSER'S OWN WAY IN, defined per DOCUMENT: a refresh drops every page global, and the first run of
  // this rig died on exactly that ("pasteIt is not defined") after the refresh it was measuring.
  window.pasteIt = function (f) {
    const dt = new DataTransfer(); dt.items.add(f);
    const ev = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "clipboardData", { value: dt });
    const box = document.getElementById("in");
    if (!box) return "no #in on this page";
    box.dispatchEvent(ev);
    return "pasted " + f.name;
  };
})()`;

/** A REAL PNG, pasted. */
function pastePng(name: string, w: number, h: number): string {
  return `(() => {
  const c = document.createElement("canvas"); c.width = ${w}; c.height = ${h};
  const g = c.getContext("2d");
  g.fillStyle = "#2f6f4f"; g.fillRect(0, 0, ${w}, ${h});
  g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText("${name}", 20, 70);
  const url = c.toDataURL("image/png");
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const f = new File([bytes], "${name}", { type: "image/png" });
  return pasteIt(f);
})()`;
}

/** THE SAME HANDLER, WITH A FILE THE MACHINE CANNOT TAKE: the refusal has to be asked for, not waited on. */
const PASTE_TEXT = `(() => {
  const f = new File([new TextEncoder().encode("this is not an attachment")], "notes.txt", { type: "text/plain" });
  return pasteIt(f);
})()`;

/** What the page holds: the chips, the draft, the bytes, the requests and the frames. */
const READ = `(async () => {
  const chipsEl = document.getElementById("chips");
  const chips = chipsEl ? [...chipsEl.children].map((c) => {
    const img = c.querySelector("img");
    const nm = c.querySelector(".chipname");
    return {
      cls: c.className,
      title: c.title || "",
      name: nm ? nm.textContent : "",
      src: img ? img.src : "(no img)",
      natural: img ? img.naturalWidth + "x" + img.naturalHeight : "-",
    };
  }) : null;
  const draft = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k.indexOf("loom.chips.") === 0) draft[k] = localStorage.getItem(k);
  }
  const sessionKeys = [];
  for (let i = 0; i < sessionStorage.length; i++) sessionKeys.push(sessionStorage.key(i));
  const bytes = [];
  try {
    const dbs = await indexedDB.databases();
    for (const d of dbs) {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open(d.name);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        const vals = await new Promise((res, rej) => {
          const r = db.transaction(store, "readonly").objectStore(store).getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => rej(r.error);
        });
        for (const v of vals) {
          bytes.push({
            db: d.name,
            store: store,
            isBlob: v instanceof Blob,
            size: v && v.size !== undefined ? v.size : null,
            type: v && v.type !== undefined ? v.type : null,
            keys: v && !(v instanceof Blob) ? Object.keys(v) : null,
          });
        }
      }
      db.close();
    }
  } catch (e) { bytes.push({ error: String(e) }); }
  const box = document.getElementById("in");
  const msg = document.getElementById("composermsg");
  return {
    path: location.pathname,
    chips: chips,
    draft: draft,
    sessionKeys: sessionKeys,
    bytes: bytes,
    box: box ? { value: box.value, disabled: !!box.disabled } : null,
    msg: msg && !msg.hidden ? msg.textContent : "",
    reqs: (window.__reqs || []).filter((r) => r.url.indexOf("/upload") >= 0),
    // AN <img> IS NOT A fetch, and reading 3 is about the request an element makes: the browser's own
    // timeline is the only place that request is counted at all.
    seen: performance.getEntriesByType("resource")
      .filter((e) => e.name.indexOf("/upload") >= 0)
      .map((e) => ({
        url: e.name.replace(location.origin, ""),
        by: e.initiatorType,
        status: e.responseStatus === undefined ? null : e.responseStatus,
      })),
    reqCount: (window.__reqs || []).length,
    wire: (window.__wire || []).slice(-14),
  };
})()`;

/** A chip exists and its picture has been given a src. */
const READY = `(() => {
  const el = document.getElementById("chips");
  if (!el || el.children.length === 0) return null;
  const img = el.querySelector("img");
  if (!img || !img.src) return null;
  return img.src;
})()`;

/** The last `sent` or `refused` the page has heard since `from`. */
function answerSince(from: number): string {
  return `(() => {
  const w = (window.__wire || []).slice(${from});
  const m = w.map((f) => { try { return JSON.parse(f.data); } catch (e) { return null; } })
    .filter((x) => x && (x.type === "sent" || x.type === "refused"));
  return m.length ? m[m.length - 1] : null;
})()`;
}

/** Every file under the rig's own workdir: an unsent image leaves one under `<run>/uploads/`. */
async function uploadsOnDisk(): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, left: number): Promise<void> => {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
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
  return out;
}

const report: Record<string, unknown> = { label: LABEL, checkout: CHECKOUT, port: PORT, rig: RIG };
const readings: Record<string, unknown> = {};
report.readings = readings;
const said: string[] = [];
report.said = said;
const say = (s: string) => {
  said.push(s);
  return s;
};

let loombot: Deno.ChildProcess | undefined;
let loombotIn: WritableStreamDefaultWriter<Uint8Array> | undefined;
let chrome: Chrome | undefined;
let cloud: ReturnType<typeof startCannedModel> | undefined;

try {
  await Deno.mkdir(WORK, { recursive: true });
  await Deno.mkdir(HOME + "/.loom", { recursive: true });
  cloud = startCannedModel(4000);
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
  loombotIn = loombot.stdin.getWriter();
  pump(loombot.stdout);
  pump(loombot.stderr);
  await waitLine(/Listening on/, "the listening line", 180_000);
  const workdirLine = await waitLine(
    /workdir .* every session may read and write there/,
    "the workdir line",
    20_000,
  );
  if (!workdirLine.includes(WORK)) throw new Error("loombot took another workdir: " + workdirLine);
  say("loombot: " + workdirLine.trim());

  chrome = await launchChrome({ profile: RIG + "/chrome" });
  await chrome.cdp.send("Page.enable", {});
  await chrome.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT });

  // ── THE DOOR, on loopback: the code is read off the pty loombot was started under.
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
  say("paired on loopback");

  const jar = await chrome.cdp.send("Network.getCookies", {
    urls: [`http://127.0.0.1:${PORT}/`],
  });
  const cookie =
    ((jar.result as { cookies?: Array<{ name: string; value: string }> })?.cookies ?? [])
      .map((c) => c.name + "=" + c.value).join("; ");
  if (cookie === "") throw new Error("no loombot cookie in the browser");

  const created = await fetch(`http://127.0.0.1:${PORT}/apis/sessions`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ text: "a session for the pasted-image rig" }),
  });
  const s = await created.json() as { ok?: boolean; id?: string; reason?: string };
  if (!s.ok || !s.id) throw new Error("loombot refused a session: " + (s.reason ?? "?"));
  report.session = s.id;

  const pageUrl = `http://127.0.0.1:${PORT}/session/${encodeURIComponent(s.id)}`;
  await navigate(chrome, pageUrl);
  await until(
    chrome,
    `!!document.getElementById("in") && !document.getElementById("in").disabled`,
    {
      what: "the composer",
      timeoutMs: 30_000,
    },
  );
  await new Promise((r) => setTimeout(r, 2000));
  say("on the session page: " + await evaluate<string>(chrome, "location.pathname"));

  // ── 1 & 2. THE PASTE, and what it did to the network and to the draft.
  const pasted = await evaluate<string>(chrome, pastePng("rig-refresh.png", 400, 300));
  if (!pasted.startsWith("pasted")) throw new Error(pasted);
  await new Promise((r) => setTimeout(r, 2500));
  const first = await evaluate<Record<string, unknown>>(chrome, READ);
  readings.afterPaste = first;
  say("1. PASTE → requests naming /upload: " + JSON.stringify(first.reqs));
  say("2. THE DRAFT: localStorage " + JSON.stringify(first.draft));
  say("   bytes in indexedDB: " + JSON.stringify(first.bytes));
  say("   sessionStorage keys: " + JSON.stringify(first.sessionKeys));
  say(
    "   the chip draws: " +
      JSON.stringify((first.chips as Array<Record<string, string>>)[0] ?? null),
  );
  readings.diskAfterPaste = await uploadsOnDisk();
  say(
    "   ON DISK after the paste, nobody having sent anything: " +
      JSON.stringify(readings.diskAfterPaste),
  );

  // ── 3. THE REFRESH.
  await navigate(chrome, pageUrl, { timeoutMs: 60_000 });
  try {
    await until<string>(chrome, READY, { what: "the restored chip's picture", timeoutMs: 30_000 });
  } catch (e) {
    say("the chip never drew a picture after the refresh: " + (e as Error).message);
  }
  await new Promise((r) => setTimeout(r, 3000));
  const after = await evaluate<Record<string, unknown>>(chrome, READ);
  readings.afterRefresh = after;
  say(
    "3. AFTER THE REFRESH: chip " +
      JSON.stringify((after.chips as Array<Record<string, string>>)[0] ?? null),
  );
  say(
    "   requests naming /upload this page made: fetch " + JSON.stringify(after.reqs) +
      "; the resource timeline " + JSON.stringify(after.seen),
  );
  say(
    "   the draft after: " + JSON.stringify(after.draft) + "; bytes " + JSON.stringify(after.bytes),
  );
  readings.diskAfterRefresh = await uploadsOnDisk();
  say("   on disk after the refresh: " + JSON.stringify(readings.diskAfterRefresh));

  // ── 4. THE SEND, with the words the person typed.
  await fill(chrome, "#in", "see this screenshot");
  const wireBefore = await evaluate<number>(chrome, "(window.__wire || []).length");
  const enter = async () => {
    await chrome!.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
      text: "\r",
    });
    await chrome!.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  };
  await enter();
  let ack: unknown = null;
  try {
    ack = await until(chrome, answerSince(wireBefore), {
      what: "the machine's answer to the send",
      timeoutMs: 30_000,
    });
  } catch (e) {
    say("no answer to the send: " + (e as Error).message);
  }
  await new Promise((r) => setTimeout(r, 2500));
  const sentRead = await evaluate<Record<string, unknown>>(chrome, READ);
  readings.afterSend = sentRead;
  readings.ack = ack;
  const sendFrames = (sentRead.wire as Array<{ dir: string; data: string }>)
    .filter((f) => f.dir === "out")
    .map((f) => {
      try {
        return JSON.parse(f.data);
      } catch {
        return null;
      }
    })
    .filter((m) => m && m.type === "send");
  readings.sendFrames = sendFrames;
  say("4. THE SEND: requests naming /upload " + JSON.stringify(sentRead.reqs));
  say("   frames the page put on the wire: " + JSON.stringify(sendFrames));
  say("   the machine answered: " + JSON.stringify(ack));
  say(
    "   the composer after: " + JSON.stringify(sentRead.box) + "; message " +
      JSON.stringify(sentRead.msg),
  );
  say(
    "   chips after " + JSON.stringify(sentRead.chips) + "; bytes after " +
      JSON.stringify(sentRead.bytes) + "; draft " + JSON.stringify(sentRead.draft),
  );
  readings.diskAfterSend = await uploadsOnDisk();
  say("   on disk after the send: " + JSON.stringify(readings.diskAfterSend));

  // ── 5a. THE REFUSAL: a file the machine will not take, sent. What is measured is whether the BYTES SURVIVE.
  const pastedText = await evaluate<string>(chrome, PASTE_TEXT);
  await new Promise((r) => setTimeout(r, 1500));
  const textChip = await evaluate<Record<string, unknown>>(chrome, READ);
  readings.afterBadPaste = textChip;
  say(
    "5a. a .txt PASTED: " + pastedText + "; message " + JSON.stringify(textChip.msg) +
      "; requests " + JSON.stringify(textChip.reqs) + "; chips " + JSON.stringify(textChip.chips),
  );
  say(
    "   the draft now: " + JSON.stringify(textChip.draft) + "; bytes " +
      JSON.stringify(textChip.bytes),
  );
  const held = (textChip.chips as unknown[] | null) ?? [];
  if (held.length === 0) {
    // THE OLD WORLD, and the contrast that makes the new one a reading rather than a preference: the machine
    // was asked AT THE PASTE and said no, so nothing was ever kept against a send.
    say("   → refused AT THE PASTE: nothing became a chip, and no send can be refused later");
    readings.diskAfterBadPaste = await uploadsOnDisk();
    say("   on disk after that refusal: " + JSON.stringify(readings.diskAfterBadPaste));
  } else {
    const wireBeforeBad = await evaluate<number>(chrome, "(window.__wire || []).length");
    await evaluate(
      chrome,
      `(() => { document.getElementById("in").value = "and this"; return true; })()`,
    );
    await enter();
    let refusal: unknown = null;
    try {
      refusal = await until(chrome, answerSince(wireBeforeBad), {
        what: "a refusal",
        timeoutMs: 30_000,
      });
    } catch (e) {
      say("no refusal came back: " + (e as Error).message);
    }
    await new Promise((r) => setTimeout(r, 2000));
    const refusedRead = await evaluate<Record<string, unknown>>(chrome, READ);
    readings.afterRefusal = refusedRead;
    readings.refusal = refusal;
    say("   the machine answered: " + JSON.stringify(refusal));
    say(
      "   after the refusal: message " + JSON.stringify(refusedRead.msg) + "; chips " +
        JSON.stringify(refusedRead.chips) + "; bytes " + JSON.stringify(refusedRead.bytes) +
        "; box " + JSON.stringify(refusedRead.box),
    );
    readings.diskAfterRefusal = await uploadsOnDisk();
    say("   on disk after the refusal: " + JSON.stringify(readings.diskAfterRefusal));
  }

  // ── 5b. AND THE COMPOSER TAKES THE NEXT MESSAGE, which is what "the person may send again" means.
  await evaluate(
    chrome,
    `(() => {
    for (const b of document.querySelectorAll("#chips .chipx")) b.click();
    return document.querySelectorAll("#chips .chip").length;
  })()`,
  );
  await new Promise((r) => setTimeout(r, 800));
  const wireBeforeAgain = await evaluate<number>(chrome, "(window.__wire || []).length");
  const againPaste = await evaluate<string>(chrome, pastePng("rig-second.png", 200, 150));
  await new Promise((r) => setTimeout(r, 1500));
  await evaluate(
    chrome,
    `(() => { document.getElementById("in").value = "second go"; return true; })()`,
  );
  await enter();
  let secondAck: unknown = null;
  try {
    secondAck = await until(chrome, answerSince(wireBeforeAgain), {
      what: "the second send's answer",
      timeoutMs: 30_000,
    });
  } catch (e) {
    say("the second send got no answer: " + (e as Error).message);
  }
  await new Promise((r) => setTimeout(r, 2500));
  const againRead = await evaluate<Record<string, unknown>>(chrome, READ);
  readings.afterSecondSend = againRead;
  readings.secondAck = secondAck;
  say("5b. " + againPaste + ", then send again: answered " + JSON.stringify(secondAck));
  say(
    "   after it: chips " + JSON.stringify(againRead.chips) + "; bytes " +
      JSON.stringify(againRead.bytes) + "; draft " + JSON.stringify(againRead.draft) + "; box " +
      JSON.stringify(againRead.box),
  );
  readings.diskAtEnd = await uploadsOnDisk();
  say("   ON DISK AT THE END: " + JSON.stringify(readings.diskAtEnd));
} catch (e) {
  report.error = e instanceof Error ? e.stack ?? e.message : String(e);
  report.loombotTail = lines.slice(-30);
} finally {
  try {
    await loombotIn?.write(new TextEncoder().encode("\u0003"));
  } catch { /* gone */ }
  if (loombot) {
    const gone = await Promise.race([
      loombot.status.then(() => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), 10_000)),
    ]);
    if (!gone) {
      try {
        loombot.kill("SIGTERM");
      } catch { /* gone */ }
    }
    await loombot.status.catch(() => {});
  }
  cloud?.stop();
  await chrome?.stop();
  const out = RIG + "/report-" + LABEL + ".json";
  await Deno.writeTextFile(out, JSON.stringify(report, null, 1));
  console.log(
    JSON.stringify(
      { report: out, error: report.error, said, loombotTail: report.loombotTail },
      null,
      1,
    ),
  );
}
