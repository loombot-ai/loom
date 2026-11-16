// THE SHARED APP-PAGE LAYER'S ANSWER TO A 401 (card t20261027-145404-6a9e).
//
// Xiaohu's phone: the viewer's taps were dead, and the page said nothing. The cause was not WebKit and not
// the DOM: loombot's session cookie has an ABSOLUTE life (`sessions.ts` `SESSION_TTL_MS`, 15 minutes), and
// after it every `__event` POST an app page makes comes back `401 text/plain` — with no renewal, no retry
// and no sentence, so every press did nothing until the page was reloaded (a reload goes through the door
// and gets a fresh cookie). Measured on his phone with the page's own tap counter: `down 1 · click 1 ·
// li.row`, so the press arrived and the request it started was refused.
//
// WHAT THIS FILE RUNS: the REAL bytes loombot splices into every app page (`loombot/routes.ts`
// `appPageSnippet`), against a fake window, a fake parent and a fake `fetch`. Nothing here restates the
// snippet — if the shipped line loses its renewal, these tests go red.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { appPageSnippet } from "../loombot/routes.ts";

/** THE SCRIPT OUT OF THE SPLICED HTML, which is what a browser would run. */
function snippetBody(): string {
  const html = appPageSnippet();
  const open = html.indexOf(">", html.indexOf("<script")) + 1;
  const close = html.lastIndexOf("</script>");
  return html.slice(open, close);
}

type Reply = { status: number; body?: unknown };

/**
 * A PAGE, AS THE SNIPPET SEES IT: the window it defines `loomApp` on, the parent it can only speak to by
 * message, and the `fetch` every request goes through. `renewal` is what the panel answers — `true` plants a
 * fresh cookie, `false` is a device that could not sign in again.
 */
function page(opts: { fetches: Reply[]; renewal: boolean; noParent?: boolean }) {
  const listeners: ((e: { data: unknown }) => void)[] = [];
  const asked: string[] = [];
  const calls: { url: string }[] = [];
  let n = 0;
  const env = {
    listeners,
    calls,
    asked,
    // THE FRAME'S OWN WINDOW: the snippet hangs `loomApp` here.
    window: {} as Record<string, unknown>,
    document: { dispatchEvent: () => {} },
    parent: {
      postMessage: (msg: { type?: string; id?: string }) => {
        if (msg && msg.type === "loom/app-renew") {
          asked.push(String(msg.id));
          // THE PANEL ANSWERS ON THE MESSAGE CHANNEL, asynchronously, as the real one does.
          queueMicrotask(() => {
            for (const fn of listeners.slice()) {
              fn({ data: { type: "loom/app-renewed", id: msg.id, ok: opts.renewal } });
            }
          });
        }
      },
    },
    addEventListener: (_n: string, fn: (e: { data: unknown }) => void) => void listeners.push(fn),
    removeEventListener: (_n: string, fn: (e: { data: unknown }) => void) => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    fetch: (url: string) => {
      calls.push({ url });
      const reply = opts.fetches[Math.min(n++, opts.fetches.length - 1)];
      return Promise.resolve({
        ok: reply.status >= 200 && reply.status < 300,
        status: reply.status,
        json: () => Promise.resolve(reply.body ?? {}),
      });
    },
    setTimeout: () => 0,
    CustomEvent: class {
      constructor(public type: string, public init?: unknown) {}
    },
    location: { origin: "http://x", pathname: "/session/s/app/session/" },
  };
  new Function(
    "window",
    "document",
    "parent",
    "addEventListener",
    "removeEventListener",
    "fetch",
    "setTimeout",
    "CustomEvent",
    "location",
    snippetBody(),
  )(
    env.window,
    env.document,
    env.parent,
    env.addEventListener,
    env.removeEventListener,
    env.fetch,
    env.setTimeout,
    env.CustomEvent,
    env.location,
  );
  if (opts.noParent) {
    // A PAGE OPENED IN ITS OWN TAB: its `parent` IS its window, which is how the snippet asks whether
    // anybody is there to renew for it, so the snippet is run again against that window.
    env.parent = env.window as never;
    new Function(
      "window",
      "document",
      "parent",
      "addEventListener",
      "removeEventListener",
      "fetch",
      "setTimeout",
      "CustomEvent",
      "location",
      snippetBody(),
    )(
      env.window,
      env.document,
      env.window,
      env.addEventListener,
      env.removeEventListener,
      env.fetch,
      env.setTimeout,
      env.CustomEvent,
      env.location,
    );
  }
  return env;
}

type App = {
  renew: () => Promise<boolean>;
  fetch: (url: string, init?: unknown) => Promise<{ status: number }>;
  close: () => boolean;
};

Deno.test("app page: a 401 is renewed once and the request retried once (6a9e)", async () => {
  const env = page({
    fetches: [{ status: 401 }, { status: 200, body: { action: "show" } }],
    renewal: true,
  });
  const app = env.window.loomApp as App;
  const res = await app.fetch("/session/s/app/session/__event", { method: "POST" });
  assertEquals(res.status, 200, "the retried request is the one the page reads");
  assertEquals(env.calls.length, 2, "one refusal, one retry — never a loop");
  assertEquals(env.asked.length, 1, "and the renewal was asked of the page that frames this one");
});

Deno.test("app page: a renewal that FAILS hands the 401 back, so the page can say its own sentence (6a9e)", async () => {
  const env = page({ fetches: [{ status: 401 }, { status: 200 }], renewal: false });
  const app = env.window.loomApp as App;
  const res = await app.fetch("/session/s/app/session/__event", { method: "POST" });
  assertEquals(res.status, 401, "nothing was re-sent: there is no session to send it with");
  assertEquals(env.calls.length, 1, "a failed renewal is not a retry");
  assertEquals(env.asked.length, 1);
});

Deno.test("app page: a 404 and a 503 are the PAGE's business and are handed back untouched (6a9e)", async () => {
  for (const status of [404, 503]) {
    const env = page({ fetches: [{ status }], renewal: true });
    const app = env.window.loomApp as App;
    const res = await app.fetch("/session/s/app/session/__event", {});
    assertEquals(res.status, status, "a " + status + " passes straight through");
    assertEquals(env.calls.length, 1, "and it costs no renewal");
    assertEquals(env.asked.length, 0, "not even a message");
  }
});

Deno.test("app page: two requests refused in the same instant ask for ONE renewal (6a9e)", async () => {
  const env = page({ fetches: [{ status: 401 }, { status: 401 }, { status: 200 }], renewal: true });
  const app = env.window.loomApp as App;
  await Promise.all([app.renew(), app.renew(), app.renew()]);
  assertEquals(
    env.asked.length,
    1,
    "single-flight: six frames meeting one expiry mint one session",
  );
});

Deno.test("app page: a page in its OWN TAB cannot renew, and answers false instead of waiting (6a9e)", async () => {
  const env = page({ fetches: [{ status: 401 }], renewal: true, noParent: true });
  const app = env.window.loomApp as App;
  assertEquals(await app.renew(), false, "there is nobody to renew for it");
  assertEquals(env.asked.length, 0, "and it asked nobody");
  const res = await app.fetch("/session/s/app/session/__event", {});
  assertEquals(res.status, 401, "so the 401 comes straight back to the page");
  assertEquals(env.calls.length, 1, "one request, no hang and no retry");
});

Deno.test("app page: the line loombot splices still carries the contract AND the renewal (6a9e)", () => {
  const html = appPageSnippet();
  assertStringIncludes(html, 'data-loom="page-contract"', "the line is still the page contract");
  assertStringIncludes(html, "window.loomApp.renew", "the renewal is part of it now");
  assertStringIncludes(html, "window.loomApp.fetch", "and so is the fetch every page asks through");
  assertStringIncludes(html, "loom/panel-dismiss", "and the dismiss message is untouched");
  assertStringIncludes(html, "loom/app-changed", "as is the change event");
  assertStringIncludes(html, "loom/app-close", "and the local close");
});

Deno.test("app page: the page reports WHICH BYTES it was built from, when loombot tells it (6a9e)", () => {
  // THE INVARIANT THIS SERVES: what a frame displays must be the bytes its tag names. A document served
  // WITHOUT a tag (a rig, an older loombot) says nothing, and the panel then believes its own record — which
  // is the fallback, not the rule.
  assertStringIncludes(appPageSnippet(), 'window.loomApp.built = "";', "no tag, nothing claimed");
  const html = appPageSnippet('"abc123"');
  assertStringIncludes(
    html,
    'window.loomApp.built = "\\"abc123\\"";',
    "the app's own tag travels in",
  );
});
