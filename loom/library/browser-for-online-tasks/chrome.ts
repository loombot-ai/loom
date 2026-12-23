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
/** Who waits for a CDP EVENT (a message with a `method` and no `id`), by its method: `once` below. */
const hearers = new Map<string, Set<(params: unknown) => void>>();
let port = 9333;
/** How long one CDP call, one event and Chrome's startup each get before they are an error. */
const CDP_TIMEOUT_MS = 30000;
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
    }, CDP_TIMEOUT_MS);
  });
}

/** Call `hear` with every CDP EVENT called `method` until the returned function is called. */
function on(method: string, hear: (params: unknown) => void): () => void {
  const set = hearers.get(method) ?? new Set();
  hearers.set(method, set);
  set.add(hear);
  return () => set.delete(hear);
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
    // NO KEYCHAIN: on macOS Chrome otherwise asks the login keychain for its storage key, and with no usable
    // HOME (a sandbox, a test gate) that ask never answers and the first navigation hangs - RAN 2026-12-20.
    "--use-mock-keychain",
  ];
  if (o.headless) args.push("--headless=new");
  else args.push("--window-size=1280,900");
  args.push(o.url || "about:blank");
  proc = new Deno.Command(CHROME, { args: args, stdout: "null", stderr: "piped" }).spawn();
  // THE PORT IS UP WHEN CHROME SAYS SO: it prints `DevTools listening on ws://...` on stderr once the debugging
  // server is bound (RAN 2026-12-20, Chrome 159 on macOS, headless). This used to ask `/json/version` every
  // 250 ms, which could also be answered by whatever ELSE held the port. The rest of stderr is drained, so a
  // chatty Chrome never blocks on a full pipe.
  const text = proc.stderr.pipeThrough(new TextDecoderStream());
  const reader = text.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => timer = setTimeout(() => r(null), CDP_TIMEOUT_MS));
  let said = "";
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late]);
      if (next === null) break;
      if (next.done) throw new Error("chrome exited before it exposed a debugging port");
      said += next.value;
      if (/(^|\n)DevTools listening on ws:\/\//.test(said)) {
        reader.releaseLock();
        text.pipeTo(new WritableStream()).catch(() => {});
        const at = "http://127.0.0.1:" + port + "/json/version";
        const v = await (await fetch(at, { signal: AbortSignal.timeout(CDP_TIMEOUT_MS) })).json();
        return v["Browser"] || "chrome";
      }
      // TRIMMED AFTER THE TEST, so a chunk holding the line and more after it is still seen whole: what is kept
      // is only enough to join a line split across two chunks.
      said = said.slice(-200);
    }
  } finally {
    clearTimeout(timer);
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
    if (m.method && !m.id) {
      for (const hear of [...(hearers.get(m.method) ?? [])]) hear(m.params);
      return;
    }
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message));
      else p.resolve(m.result);
    }
  };
  await rpc("Page.enable", {});
  await rpc("Page.setLifecycleEventsEnabled", { enabled: true });
  await rpc("Runtime.enable", {});
  return true;
}

/**
 * NAVIGATE, AND RETURN WHEN THIS NAVIGATION'S DOCUMENT HAS LOADED: the `load` lifecycle event whose `loaderId`
 * is the one `Page.navigate` answered with, so a previous page's late `load` cannot end it early. A navigation
 * within the same document (`#hash`) has no loader and nothing to wait for. It used to sleep a fixed three
 * seconds. A page that draws more after `load` is waited for with `ev` on the thing it draws, or `wait(ms)`;
 * a page whose `load` never comes is an error after `CDP_TIMEOUT_MS`. THAT INCLUDES A JS REDIRECT: a first
 * document that calls `location.replace(...)` before its own `load` is superseded by a NEW loader, and the
 * `load` that follows carries the new `loaderId`, not the one waited for - so `goto` to such a page throws
 * after thirty seconds although the final page loaded. Go to the final URL, or catch and check with `ev`.
 */
export async function goto(url: string) {
  let loader: string | null = null;
  const early = new Set<string>();
  let done = () => {};
  const loaded = new Promise<void>((r) => done = r);
  const off = on("Page.lifecycleEvent", (params) => {
    const p = params as { name?: string; loaderId?: string };
    if (p.name !== "load" || !p.loaderId) return;
    if (loader === null) early.add(p.loaderId);
    else if (p.loaderId === loader) done();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await rpc("Page.navigate", { url: url }) as { errorText?: string; loaderId?: string };
    if (r.errorText) throw new Error("navigation failed: " + r.errorText);
    if (!r.loaderId) return true;
    loader = r.loaderId;
    if (early.has(loader)) return true;
    const late = new Promise<never>((_, rej) =>
      timer = setTimeout(
        () => rej(new Error("timeout waiting for the load of " + url)),
        CDP_TIMEOUT_MS,
      )
    );
    await Promise.race([loaded, late]);
    return true;
  } finally {
    clearTimeout(timer);
    off();
  }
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
