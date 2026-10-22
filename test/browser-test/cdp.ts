/**
 * THE SMALLEST CHROME DRIVER THIS RIG NEEDS, and why it is a copy rather than an import.
 *
 * `~/.loom/library/headless-chrome-cdp-page-check/cdp.ts` is the same idea and it lives in a person's home
 * directory: a rig in a repository cannot import it and stay runnable on somebody else's machine. So this is
 * the recipe, kept in the repo, and it is short on purpose — launch, navigate, evaluate, click, type, cookie,
 * screenshot. Nothing here knows what page it is looking at.
 *
 * THREE THINGS IT DOES THAT A NAIVE DRIVER DOES NOT, each of them a measurement:
 *
 * 1. **A CLICK IS A MOUSE EVENT, NOT `element.click()`.** The panel's menus hang their dismissal on
 *    `pointerdown`, and a synthetic `click()` never dispatches one, so a script that "clicks" a control can
 *    measure the page as broken when the page is fine.
 * 2. **TYPING SETS THE VALUE THROUGH THE NATIVE SETTER AND FIRES `input`.** `Input.insertText` does not
 *    reach a field the page has not focused, and the pairing page's script reads `input.value` on a button
 *    press — not on a key event — so the value has to BE there, not be typed at it.
 * 3. **A NAVIGATION RESOLVES ON THE LOAD EVENT *OR* A TIMEOUT, AND SAYS WHICH.** A frame that loads, a page
 *    whose load event fired before this driver subscribed, and a page that never finishes loading all look
 *    identical from a `fetch` — and "it never loaded" is the reading that wastes an hour.
 */

export interface Cdp {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close: () => void;
}

export interface Chrome {
  readonly cdp: Cdp;
  /**
   * **THE EVENT STREAM, WHICH `send` CANNOT STAND IN FOR.** A rig that has to answer the browser rather than
   * ask it — `Fetch.requestPaused`, to serve a locally built bundle in place of the deployed one — needs the
   * events, and `cdp_events.ts` grew its own launcher only because this one did not expose them.
   * Subscribing is what `launchChrome` already does internally for `Page.loadEventFired`.
   */
  readonly on: (method: string, fn: (p: Record<string, unknown>) => void) => () => void;
  readonly profile: string;
  readonly port: number;
  stop: () => Promise<void>;
  /**
   * **DELETE THE PROFILE THIS HANDLE MADE — CALL IT AFTER `stop()`, AND ONLY WHERE THE CALLER IS NOT
   * KEEPING THE TREE.**
   *
   * `stop()` does not do it, because Chrome writes to the profile while it runs and a rig that FAILED
   * deliberately keeps everything it stood on (`rig.ts` keeps its tree on failure, by design). So the
   * removal is the caller's act, at the point the caller has decided nothing needs looking at.
   *
   * It is NOT small: a headless Chrome that has loaded one real page leaves 133-146 MB behind (measured
   * 2026-10-22 by another lane on a full rig run; 2 MB on an idle `about:blank` profile). Nothing removed
   * these before, so every launch was a permanent 130-ish MB.
   *
   * `true` when the profile is gone, `false` when it was the CALLER's (`opts.profile` — `upload_local.ts`
   * puts its profile inside its own rig, whose removal is the rig tree's) or could not be removed.
   */
  removeProfile: () => Promise<boolean>;
}

/** A free port on loopback: bind one, read it, and give it up. Chrome gets it in the next instant. */
export function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

const CHROME = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Launch headless Chrome on a private profile and attach to one page target. */
export async function launchChrome(
  opts: { profile?: string; width?: number; height?: number } = {},
): Promise<
  Chrome
> {
  const port = freePort();
  const profile = opts.profile ?? await Deno.makeTempDir({ prefix: "loom-browser-rig-" });
  /** The CALLER's profile or OURS: only the one made here may be deleted by `removeProfile`. */
  const profileIsOurs = opts.profile === undefined;
  const chrome = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=Translate,MediaRouter",
      "--user-data-dir=" + profile,
      "--window-size=" + (opts.width ?? 1440) + "," + (opts.height ?? 900),
      "--remote-debugging-port=" + port,
      "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();

  const target = await (async () => {
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" });
        if (r.ok) return await r.json() as { webSocketDebuggerUrl: string };
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(
      `chrome never answered on 127.0.0.1:${port} — is CHROME (${CHROME}) an executable?`,
    );
  })();

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("could not open the CDP socket"));
  });
  let next = 1;
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  const listeners = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (typeof m.id === "number") {
      const done = waiting.get(m.id);
      if (done) {
        waiting.delete(m.id);
        done(m as Record<string, unknown>);
      }
      return;
    }
    for (const fn of listeners.get(String(m.method)) ?? []) fn(m.params ?? {});
  };
  const cdp: Cdp = {
    send: (method, params = {}) => {
      const id = next++;
      return new Promise((res) => {
        waiting.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close: () => ws.close(),
  };

  const on = (method: string, fn: (p: Record<string, unknown>) => void) => {
    let set = listeners.get(method);
    if (!set) listeners.set(method, set = new Set());
    set.add(fn);
    return () => set!.delete(fn);
  };

  // THE EVENT IS SUBSCRIBED BEFORE ANYTHING NAVIGATES, once, here — a per-navigation subscribe loses the
  // load of a document that was fast enough to beat it. Every navigation arms one entry in `oneShots`.
  on("Page.loadEventFired", (p) => _pumpLoad(p));

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: opts.width ?? 1440,
    height: opts.height ?? 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  return {
    cdp,
    on,
    profile,
    port,
    stop: async () => {
      cdp.close();
      try {
        chrome.kill("SIGTERM");
      } catch { /* already gone */ }
      await chrome.status.catch(() => {});
    },
    removeProfile: async () => {
      if (!profileIsOurs) return false;
      try {
        await Deno.remove(profile, { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Every answer CDP gives says whether the method worked; a silent refusal is the one thing not to read past. */
function unwrap(m: Record<string, unknown>, method: string): Record<string, unknown> {
  if (m.error) throw new Error(`CDP ${method}: ${JSON.stringify(m.error)}`);
  return (m.result ?? {}) as Record<string, unknown>;
}

export async function navigate(
  chrome: Chrome,
  url: string,
  opts: { timeoutMs?: number } = {},
): Promise<{ loaded: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const event = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    // The load event is subscribed inside launchChrome; this waits on the next one via a one-shot handler.
    loadOnce(() => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  const r = unwrap(await chrome.cdp.send("Page.navigate", { url }), "Page.navigate");
  if (typeof r.errorText === "string" && r.errorText !== "") {
    throw new Error(`Page.navigate ${url}: ${r.errorText}`);
  }
  return { loaded: await event };
}

/**
 * ONE load event, whenever it comes next. `launchChrome` owns the single `Page.loadEventFired` subscription
 * and pushes each event into this list; a navigation arms one entry before it calls `Page.navigate`, so the
 * subscribe/notify race is gone rather than made unlikely.
 */
const oneShots = new Set<(p: Record<string, unknown>) => void>();
function loadOnce(fn: (p: Record<string, unknown>) => void): void {
  oneShots.add(fn);
  setTimeout(() => oneShots.delete(fn), 60_000);
}
/** Called once from `launchChrome`'s single handler. */
export function _pumpLoad(p: Record<string, unknown>): void {
  for (const fn of [...oneShots]) {
    oneShots.delete(fn);
    fn(p);
  }
}

/** Evaluate in the page, by value, awaiting promises. Throws with the page's own message on a page error. */
export async function evaluate<T = unknown>(chrome: Chrome, expression: string): Promise<T> {
  const r = unwrap(
    await chrome.cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    }),
    "Runtime.evaluate",
  );
  if (r.exceptionDetails) {
    const d = r.exceptionDetails as { text?: string; exception?: { description?: string } };
    throw new Error("page threw: " + (d.exception?.description ?? d.text ?? JSON.stringify(d)));
  }
  return (r.result as { value?: T }).value as T;
}

/** A REAL press: move the mouse there, then press and release. Pointer events come from this, a click() does not. */
export async function press(chrome: Chrome, x: number, y: number): Promise<void> {
  const base = { x, y, button: "left", clickCount: 1 };
  await chrome.cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: "none",
    clickCount: 0,
  });
  await chrome.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base });
  await chrome.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base });
}

/** Press the centre of the first element matching `selector`, and say where it landed. */
export async function pressSelector(
  chrome: Chrome,
  selector: string,
): Promise<{ x: number; y: number }> {
  const box = await evaluate<{ x: number; y: number; w: number; h: number } | null>(
    chrome,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`,
  );
  if (!box) throw new Error("no element matches " + selector);
  await press(chrome, box.x, box.y);
  return { x: box.x, y: box.y };
}

/**
 * Put text into a field the way a person would leave it: the value is set through the prototype's own setter
 * (so a framework's listener sees it) and an `input` event follows, then the field's own press is the caller's.
 */
export async function fill(chrome: Chrome, selector: string, text: string): Promise<void> {
  const ok = await evaluate<boolean>(
    chrome,
    `(() => { const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
      if (set) set.call(el, ${JSON.stringify(text)}); else el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.focus();
      return el.value === ${JSON.stringify(text)}; })()`,
  );
  if (!ok) throw new Error("could not fill " + selector);
}

/** A cookie for a domain the page will later visit — the account's session, planted before the first request. */
export async function setCookie(
  chrome: Chrome,
  cookie: {
    name: string;
    value: string;
    domain: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
  },
): Promise<void> {
  const r = unwrap(
    await chrome.cdp.send("Network.setCookie", {
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path ?? "/",
      secure: cookie.secure ?? true,
      httpOnly: cookie.httpOnly ?? true,
    }),
    "Network.setCookie",
  );
  if (typeof r.success === "boolean" && !r.success) {
    throw new Error("chrome refused a cookie for " + cookie.domain);
  }
}

/** The whole viewport, PNG bytes, written where the caller says. Returns the byte count for the report. */
export async function screenshot(chrome: Chrome, path: string): Promise<number> {
  const r = unwrap(
    await chrome.cdp.send("Page.captureScreenshot", { format: "png" }),
    "Page.captureScreenshot",
  );
  const bytes = Uint8Array.from(atob(String(r.data)), (c) => c.charCodeAt(0));
  await Deno.writeFile(path, bytes);
  return bytes.length;
}

/** Poll an expression until it is truthy; returns the value, or throws naming what never became true. */
export async function until<T = unknown>(
  chrome: Chrome,
  expression: string,
  opts: { timeoutMs?: number; what?: string } = {},
): Promise<T> {
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  let last: unknown;
  for (;;) {
    try {
      const v = await evaluate<T>(chrome, expression);
      last = v;
      if (v) return v;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${opts.what ?? expression} (last: ${JSON.stringify(last)})`,
      );
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}
