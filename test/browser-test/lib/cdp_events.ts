/**
 * cdp.ts's launcher PLUS the event stream, and nothing else changed.
 *
 * WHY THIS EXISTS RATHER THAN AN EDIT TO test/browser-test/cdp.ts: the rig's `Chrome` does not expose `on`,
 * and this card needs `Log.entryAdded`, `Runtime.consoleAPICalled` and `Network.responseReceived` — a refused
 * stylesheet and a truncating tunnel are both invisible without them. Everything else (navigate, until,
 * screenshot, press, ...) is imported from the repo's own driver, which knows the traps.
 */
import { _pumpLoad, type Chrome } from "./cdp.ts";

export interface Chrome2 extends Chrome {
  on: (method: string, fn: (p: Record<string, unknown>) => void) => () => void;
}

const CHROME = Deno.env.get("CHROME") ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

export async function launch(
  opts: { width?: number; height?: number; mobile?: boolean; url?: string } = {},
): Promise<Chrome2> {
  const port = freePort();
  const profile = await Deno.makeTempDir({ prefix: "board-repro-chrome-" });
  const width = opts.width ?? 1400;
  const height = opts.height ?? 900;
  const proc = new Deno.Command(CHROME, {
    args: [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=Translate,MediaRouter",
      "--user-data-dir=" + profile,
      "--window-size=" + width + "," + height,
      "--remote-debugging-port=" + port,
      opts.url ?? "about:blank",
    ],
    stdout: "null",
    stderr: "null",
  }).spawn();

  const target = await (async () => {
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/json/list");
        if (r.ok) {
          const list = await r.json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
          const page = list.find((t) => t.type === "page");
          if (page) return page;
        }
      } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error("chrome never answered on " + port);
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
  const cdp = {
    send: (method: string, params: Record<string, unknown> = {}) => {
      const id = next++;
      return new Promise<Record<string, unknown>>((res) => {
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
  on("Page.loadEventFired", (p) => _pumpLoad(p));

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: opts.mobile ?? false,
  });

  return {
    cdp,
    on,
    profile,
    port,
    stop: async () => {
      cdp.close();
      try {
        proc.kill("SIGTERM");
      } catch { /* gone */ }
      await proc.status.catch(() => {});
    },
    // THE PROFILE THIS LAUNCH MADE, removed by the caller AFTER `stop()` (Chrome writes to it until
    // then). `cdp.ts`'s `Chrome` requires it, and the profile is 133-146 MB on a real page: leaving it
    // is 130-odd MB per launch that nothing ever reclaims.
    removeProfile: async () => {
      try {
        await Deno.remove(profile, { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
  };
}
