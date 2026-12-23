/**
 * THE CDP HELPER WAITS FOR EVENTS, NOT FOR THE CLOCK (2026-12-20): `launch` returns when Chrome says its
 * debugging port is up (the `DevTools listening` line on its stderr), and `goto` returns on the page's own
 * `load` (the `Page.lifecycleEvent` named `load` whose `loaderId` is this navigation's). It used to ask the port every 250 ms, and `goto` slept a fixed three seconds.
 *
 * THE PAGE'S LOAD IS HELD BY THIS TEST: one image the page asks for is not answered until `goto` has returned
 * and the page's `readyState` has been read - or, for a `goto` that is still waiting for the load (the shipped
 * one), until a fallback releases it. So a `goto` that returns before the load reads `interactive`, and the
 * one that waits for the event reads `complete`.
 *
 * A REAL CHROME IS THE SUBJECT, so a machine without one IGNORES this test - counted as ignored, never passed.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import * as chrome from "../loom/library/browser-for-online-tasks/chrome.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const present = (() => {
  try {
    return Deno.statSync(CHROME).isFile;
  } catch {
    return false;
  }
})();

/** A free loopback port, asked of the kernel. */
function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

Deno.test({
  name: "chrome.ts: launch returns on Chrome's own word, and goto returns on the page's load event",
  ignore: !present,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    let release = () => {};
    const held = new Promise<void>((r) => release = r);
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, onListen: () => {} },
      async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/held.png") {
          // A LIVENESS BOUND, NOT THE CRITERION: a `goto` that waits for the load is still waiting here.
          fallback = setTimeout(release, 6000);
          await held;
          return new Response(new Uint8Array(0), { headers: { "content-type": "image/png" } });
        }
        return new Response('<!doctype html><title>t</title><img src="/held.png">', {
          headers: { "content-type": "text/html" },
        });
      },
    );
    const dir = await scratchDir("chrome-cdp-");
    try {
      const browser = await chrome.launch({ headless: true, port: freePort(), profileDir: dir });
      assertStringIncludes(
        String(browser),
        "Chrome",
        "the version came from the Chrome this call started",
      );
      await chrome.attach();
      await chrome.goto("http://127.0.0.1:" + server.addr.port + "/");
      const state = await chrome.ev("document.readyState");
      release();
      assertEquals(state, "complete", "goto returned before the page had loaded");
      // A NAVIGATION WITHIN THE DOCUMENT has no loader and no `load`: it returns rather than waiting for one.
      assertEquals(await chrome.goto("http://127.0.0.1:" + server.addr.port + "/#here"), true);
    } finally {
      clearTimeout(fallback);
      release();
      await chrome.close();
      await server.shutdown();
    }
  },
});

removeScratchAtEnd();
