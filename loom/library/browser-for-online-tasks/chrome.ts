// Chrome over CDP - no driver binary, no WebDriver flag. See README.md beside this file.

/** What a CDP reply carries: `result` for Runtime.evaluate, `data` for a PNG screenshot. */
type CdpReply = {
  exceptionDetails?: unknown;
  result?: { value?: unknown };
  data?: string;
};

/** `launch`'s options, every one optional: the defaults are a shared profile and a visible window. */
type LaunchOptions = {
  port?: number;
  profileDir?: string;
  headless?: boolean;
  url?: string;
};

let proc: Deno.ChildProcess | null = null;
let ws: WebSocket | null = null;
/** The one tab this module drives: opened by the first `attach`, reused after that. */
let tab: { webSocketDebuggerUrl: string } | null = null;
let msgId = 0;
const pending = new Map();
let port = 9333;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function rpc(method: string, params?: Record<string, unknown>): Promise<CdpReply> {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve: resolve, reject: reject });
    ws!.send(JSON.stringify({ id: id, method: method, params: params || {} }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error("timeout " + method));
      }
    }, 30000);
  });
}

export async function launch(opts?: LaunchOptions) {
  const o = opts || {};
  port = o.port || 9333;
  const prof = o.profileDir || ((Deno.env.get("TMPDIR") || "/tmp") + "/chrome-cdp-profile");
  const args = [
    "--remote-debugging-port=" + port,
    "--user-data-dir=" + prof,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (o.headless) args.push("--headless=new");
  else args.push("--window-size=1280,900");
  args.push(o.url || "about:blank");
  proc = new Deno.Command(CHROME, { args: args, stdout: "null", stderr: "null" }).spawn();
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    try {
      const r = await fetch("http://127.0.0.1:" + port + "/json/version");
      if (r.ok) {
        const v = await r.json();
        return v["Browser"] || "chrome";
      }
    } catch { /* nothing to do */ }
  }
  throw new Error("chrome never exposed a debugging port");
}

export async function attach() {
  // **ATTACH REUSES THE ONE TAB IT OPENED** (2026-11-30): this used to call `/json/new` on every attach, and since
  // `ev`/`goto` are per-call, a rig that attached before each step opened a NEW TAB each time and drove whichever
  // tab Chrome listed first - so the page it navigated and the page it read were different tabs, and a step that
  // looked like a blank page was a tab that had never been navigated. The first attach opens the tab; every later
  // one reuses it, and `close()` forgets it.
  let t: { webSocketDebuggerUrl: string } | null = tab;
  if (t === null) {
    let r = await fetch("http://127.0.0.1:" + port + "/json/new?about:blank", { method: "PUT" });
    if (!r.ok) r = await fetch("http://127.0.0.1:" + port + "/json/new?about:blank");
    t = (await r.json()) as { webSocketDebuggerUrl: string };
    tab = t;
  }
  ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws!.onopen = () => res(true);
    ws!.onerror = () => rej(new Error("websocket refused"));
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  };
  await rpc("Page.enable", {});
  await rpc("Runtime.enable", {});
  return true;
}

export async function goto(url: string, settleMs?: number) {
  await rpc("Page.navigate", { url: url });
  await sleep(settleMs || 3000);
  return true;
}

/**
 * SET THE VIEWPORT, in CSS pixels - the one thing `ev` cannot do, because a page cannot resize itself. A phone
 * is 390 wide with a device pixel ratio of 3, and `mobile: true` is what makes the page see a phone's viewport
 * meta rather than a narrow desktop window.
 */
export async function viewport(width: number, height: number, dpr = 1, mobile = false) {
  await rpc("Emulation.setDeviceMetricsOverride", {
    width: width,
    height: height,
    deviceScaleFactor: dpr,
    mobile: mobile,
  });
  return true;
}

export async function ev(expression: string) {
  const r = await rpc("Runtime.evaluate", {
    expression: expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error("page threw: " + JSON.stringify(r.exceptionDetails).slice(0, 300));
  }
  return r.result ? r.result.value : null;
}

export async function wait(ms: number) {
  return await ev("new Promise(function(r){setTimeout(function(){r(true)}, " + ms + ")})");
}

export async function shot(path: string) {
  const r = await rpc("Page.captureScreenshot", { format: "png" });
  await Deno.writeFile(path, Uint8Array.from(atob(r.data!), (c) => c.charCodeAt(0)));
  return path;
}

export async function close() {
  if (ws) {
    try {
      ws.close();
    } catch { /* nothing to do */ }
    ws = null;
  }
  if (proc) {
    try {
      proc.kill("SIGTERM");
      await proc.status;
    } catch { /* nothing to do */ }
    proc = null;
  }
  tab = null;
  return true;
}

export function dispose() {
  return close();
}
