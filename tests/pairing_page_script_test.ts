// THE PAGE'S OWN SCRIPT, RUN FOR REAL (2026-10-05).
//
// The page generates a P-256 key, sends only the public half, and signs a nonce - and none of that is
// observable from the server's side alone. So this file extracts the script loombot actually serves and runs it
// against a fake DOM, a fake IndexedDB and a fake fetch, with DENO'S REAL WebCrypto: the key generation and
// the signature are genuine, and the strongest assertion here is that the SERVER'S OWN VERIFIER accepts the
// signature the PAGE made (bytes, encoding and hash included).
//
// What is stubbed is only the browser: `document`, `location`, `indexedDB` and `fetch` are injected as
// parameters of `new Function`, so nothing global is touched and two tests cannot leak into each other.

import { assert, assertEquals, assertMatch, assertStringIncludes } from "@std/assert";
import { until } from "./poll.ts";
import { AUTH } from "./authed.ts";
import { join } from "@std/path";
import { Registry } from "../loombot/registry.ts";
import { DEVICE_SIG_PREFIX } from "../loombot/device_auth.ts";
import { serveRegistry } from "../loombot/serve.ts";
import { b64urlDecode, b64urlEncode } from "../loombot/b64.ts";
import { verifyDeviceSignature } from "../loombot/device_auth.ts";
import { PAGE_SCRIPT, withoutImports } from "./page_script.ts";
import { DEFAULT_MAX_CONTEXT } from "../loom/worker/rollout.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * THE PAGE EXACTLY AS LOOMBOT SERVES IT, read off the real server rather than copied from the source.
 *
 * `path` IS WHICH ARRIVAL IT IS, and it decides one thing in the script: whether the door showed a code for
 * this request (`routes.ts` `pairDoor`). The bare `/pairing` is a PERSON at the door and gets one; a
 * `/pairing?next=...` is a browser the guard sent here, which gets none and asks for one itself only if its
 * sign-in fails.
 */
async function servedPage(path = "/pairing"): Promise<string> {
  const root = await scratchDir("loombot_page_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  const reg = new Registry({
    home,
    sessionOptions: () => ({
      workdir: home,
      provider: "scripted:[]",
      maxContext: DEFAULT_MAX_CONTEXT,
    }),
  });
  const server = serveRegistry(reg, 0, { ...AUTH, scope: home, hostname: "127.0.0.1" });
  try {
    const port = (server.addr as Deno.NetAddr).port;
    const res = await fetch("http://127.0.0.1:" + port + path);
    return await res.text();
  } finally {
    await server.shutdown();
    await reg.closeAll();
    await Deno.remove(root, { recursive: true }).catch(() => {});
  }
}

/** The page's own module script, as served: the part the fake DOM below actually runs. */
async function servedScript(path = "/pairing"): Promise<string> {
  const found = PAGE_SCRIPT.exec(await servedPage(path));
  if (found === null) throw new Error("the page carries no module script");
  return withoutImports(found[1]);
}

/** An element as the page uses one: listeners, a value, and the two fields it reads. */
function element() {
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  // **WHERE THE PAGE TOUCHED IT.** `hidden` is this page's reveal switch, so an EMPTY log is the difference
  // between "hidden at the end" and "the person never saw it" - which is what the flash was about, and what a
  // final `hidden === true` cannot tell apart: a branch could put the sentence up and take it down again and
  // that assertion would still pass. The initial `true` is the served markup's own `hidden` attribute.
  const hiddenWrites: boolean[] = [];
  let hidden = true;
  return {
    get hidden() {
      return hidden;
    },
    set hidden(value: boolean) {
      hiddenWrites.push(value);
      hidden = value;
    },
    hiddenWrites,
    value: "",
    textContent: "",
    // The note's own class in the served page is "hint", and say()/sayErr() are what change it - so this
    // has to be writable for the error test to see WHICH styling the page chose.
    className: "hint",
    disabled: false,
    focused: false,
    addEventListener(type: string, fn: (e: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    focus() {
      this.focused = true;
    },
    fire(type: string, event: unknown = { key: "Enter", preventDefault() {} }) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
  };
}

function dom() {
  const made = new Map<string, ReturnType<typeof element>>();
  const get = (id: string) => {
    if (!made.has(id)) made.set(id, element());
    return made.get(id)!;
  };
  return {
    get,
    row: () => get("row"),
    digits: () => get("digits"),
    go: () => get("go"),
    note: () => get("note"),
  };
}

/** IndexedDB, as much of it as the page touches, over a plain map. */
function idb(store: Map<string, unknown>) {
  const one = (fn: () => unknown) => {
    const request: Record<string, unknown> = {};
    queueMicrotask(() => {
      try {
        request.result = fn();
        (request.onsuccess as (() => void) | undefined)?.();
      } catch (e) {
        request.error = e;
        (request.onerror as (() => void) | undefined)?.();
      }
    });
    return request;
  };
  return {
    open: () => {
      const request: Record<string, unknown> = {};
      queueMicrotask(() => {
        request.result = {
          createObjectStore: () => ({}),
          transaction: () => ({
            objectStore: () => ({
              get: (key: string) => one(() => store.get(key)),
              put: (value: unknown, key: string) => one(() => void store.set(key, value)),
            }),
          }),
        };
        (request.onupgradeneeded as (() => void) | undefined)?.();
        (request.onsuccess as (() => void) | undefined)?.();
      });
      return request;
    },
  };
}

type Answer = {
  status: number;
  value?: unknown;
  /** The BYTES a refusal carries. The 429 answers text/plain, which is what makes json() throw. */
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
};

/**
 * A fetch that records what the page asked for and answers from a table, as a REAL Response.
 *
 * It hands back a `Response` rather than a hand-built `{ok, status, json}` because the answer under test is
 * one the page CANNOT PARSE: the throttle answers text/plain, so `json()` rejects and only the status and
 * the headers say what happened. A fake whose `json()` always resolved could not tell a fix from the bug.
 */
function fetcher(answers: (path: string, body: Record<string, unknown>) => Answer) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fn = (path: string, init: { body?: unknown }) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ path, body });
    const answer = answers(path, body);
    const res = new Response(answer.body ?? JSON.stringify(answer.value ?? null), {
      status: answer.status,
      headers: {
        "content-type": answer.contentType ?? "application/json",
        ...(answer.headers ?? {}),
      },
    });
    return { ok: res.ok, status: res.status, headers: res.headers, json: () => res.json() };
  };
  return { fn, calls };
}
/** Let every queued callback run, for the assertions that claim NOTHING happened. */
const settle = () => new Promise((ok) => setTimeout(ok, 60));

type Env = {
  document: { getElementById: (id: string) => unknown };
  location: { search: string; replace: (url: string) => void };
  indexedDB: unknown;
  fetch: unknown;
  crypto: unknown;
  /** The page's window, as far as this page uses one: `addEventListener`, for `pageshow`. */
  addEventListener: (type: string, fn: (e: unknown) => void) => void;
  /** NOT a name the script has ever heard of: the handle this file uses to FIRE what the page registered. */
  windows: { fire: (type: string, event: unknown) => void };
};

function run(script: string, env: Env): void {
  const names = Object.keys(env);
  const body = new Function(...names, script) as (...args: unknown[]) => void;
  body(...names.map((name) => (env as Record<string, unknown>)[name]));
}

function envFor(
  d: ReturnType<typeof dom>,
  store: Map<string, unknown>,
  fetcherFn: unknown,
  cryptoValue: unknown = crypto,
  search = "",
): Env {
  const landed: string[] = [];
  // THE PAGE HEARS ONE THING FROM ITS WINDOW, and a fake DOM has no back/forward cache to restore anything
  // from: so the window is a recorder, and what it recorded is fired by hand from the test.
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  return {
    document: { getElementById: (id: string) => d.get(id) },
    location: { search, replace: (url: string) => void landed.push(url) },
    indexedDB: idb(store),
    fetch: fetcherFn,
    crypto: cryptoValue,
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    windows: {
      fire: (type: string, event: unknown) => {
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
    },
  };
}

Deno.test("page: it has no import, and the signed-message prefix is the SERVER'S OWN constant", async () => {
  const script = await servedScript();
  // THE PREFIX IS STILL THE SERVER'S OWN CONSTANT, and the two still cannot drift -- by the BUILD now rather
  // than by interpolation (2026-10-15): `tools/page_build.ts` `defines()` reads it out of `device_auth.ts`,
  // and `client/device.js` is the ONE module this page and the panel both carry. The match tolerates the
  // MINIFIER's spelling (2026-11-09: the inline half is minified, so the keyword, the spaces and the
  // semicolon are all optional) - what must survive is the identifier and the value, which is the claim.
  // THE VALUE IS THE CLAIM, not the identifier: the minifier renames a top-level binding (PREFIX became u),
  // so what is asserted is that the bytes carry THE SERVER'S OWN CONSTANT - read here from the module, never
  // retyped, so the two still cannot drift.
  assertStringIncludes(
    script,
    JSON.stringify(DEVICE_SIG_PREFIX),
    "the served bytes carry device_auth.ts own prefix value",
  );
  assertStringIncludes(script, "crypto.subtle", "the page checks its own context");
  assert(!/\bimport\b/.test(script), "nothing to fetch: the script is the whole page");
});

// NOTHING THAT ASKS A PERSON TO ACT IS PAINTED BEFORE THE RESUME HAS AN ANSWER (Xiaohu, 2026-10-05).
//
// The report: every time he reopened loom on his phone, the pairing page appeared for under a second before
// the chat page did. The resume itself was working; it was the markup that talked. The instruction sentence
// and the code box were painted straight from the served bytes, while the script was still reading the device
// key out of IndexedDB and signing itself in - an instruction to a person who would never type anything.
Deno.test("page: the served bytes carry the ask HIDDEN, and the sheet lets 'hidden' win where it must", async () => {
  // MUTANT: delete either `hidden` from the markup and this fails.
  const html = await servedPage();
  assertMatch(
    html,
    /<p class="hint" id="ask" hidden>/,
    "the instruction is not painted on arrival",
  );
  assertMatch(html, /<div class="row" id="row" hidden>/, "nor is the code box and its button");
  // **AND THE SHEET IS PART OF THIS, which the fake DOM below cannot see**: .row is display:flex, and an
  // author display rule outranks the user agent's own [hidden] { display:none }, so without this line the
  // attribute on #row is a dead switch and the box paints anyway - the same trap #provform was in
  // (shared/web_panel_css.ts:216). MUTANT: delete the rule and the box is back on screen at first paint, with every
  // other test in this file still green.
  assertStringIncludes(html, "#ask[hidden], #row[hidden] { display:none }");
});

Deno.test("page: a code makes a key ON THIS DEVICE, sends only the public half, and remembers the device", async () => {
  const script = await servedScript();
  const d = dom();
  const store = new Map<string, unknown>();
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/enroll") {
      return { status: 201, value: { device: { id: "dev-1", label: "phone" }, next: "/" } };
    }
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until(
    "the pairing row to show",
    () => d.row().hidden === false,
    () => d.note().textContent,
  );
  assertEquals(d.get("ask").hidden, false, "with no stored device, the sentence is up");
  assertEquals(d.row().hidden, false, "with the box: the page asks for a code");
  assertEquals(d.digits().focused, true, "and puts the cursor in it");

  d.digits().value = "123456";
  d.go().fire("click");
  await until("the page's first request", () => calls.length > 0, () => d.note().textContent);
  await until('store.has("self")', () => store.has("self"));
  assertEquals(calls.length, 1, "the page must make one call; it says: " + d.note().textContent);
  assertEquals(calls[0].path, "/pairing/enroll");
  assertEquals(calls[0].body.code, "123456", "the digits are the code, and are not in the URL");
  assertEquals(d.go().disabled, true, "one attempt at a time");
  // THE PUBLIC KEY IS A REAL P-256 SPKI, which is what the server will try to import.
  const spki = b64urlDecode(String(calls[0].body.pub));
  await crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "verify",
  ]);
  assertEquals(store.get("self") !== undefined, true, "and the device is remembered for next time");
  assertEquals(
    (store.get("self") as { id: string }).id,
    "dev-1",
    "with the id the server gave back",
  );
});

Deno.test("page: a remembered device signs itself in, and the SERVER'S VERIFIER accepts what the page signed", async () => {
  const script = await servedScript();
  const d = dom();
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const pub = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
  const store = new Map<string, unknown>([["self", { key: pair.privateKey, id: "dev-1" }]]);
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/challenge") return { status: 200, value: { nonce: "bm9uY2U" } };
    if (path === "/pairing/session") return { status: 200, value: { next: "/settings" } };
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until("the page's second request", () => calls.length >= 2, () => d.note().textContent);
  assertEquals(
    calls.map((c) => c.path),
    ["/pairing/challenge", "/pairing/session"],
    "two calls, no human",
  );
  assertEquals(calls[0].body.id, "dev-1");
  assertEquals(calls[1].body.nonce, "bm9uY2U", "the nonce the server issued");
  assertEquals(d.row().hidden, true, "and the page never asked for a code");
  // **AND IT WAS NEVER PAINTED, not even for one frame** (Xiaohu's flash, 2026-10-05): what a person saw was
  // the state BETWEEN the page arriving and the resume answering, which `hidden === true` at the end cannot
  // see - a branch could have put the sentence up and taken it down again and that assertion would still pass.
  // These logs are empty, so nothing ever unhid either of them. MUTANT: reveal the ask anywhere on this path
  // and this fails.
  assertEquals(d.get("ask").hiddenWrites, [], "the sentence was never revealed");
  assertEquals(d.row().hiddenWrites, [], "nor the box");
  // **THE ASSERTION THAT MATTERS**: the server's own verifier, over the exact bytes it builds, accepts the
  // signature the PAGE made - so a wrong prefix, a wrong encoding or a wrong hash fails here rather than in a
  // browser at midnight.
  assertEquals(
    await verifyDeviceSignature({
      pub,
      deviceId: "dev-1",
      nonce: "bm9uY2U",
      sig: String(calls[1].body.sig),
    }),
    true,
  );
});

// A BACK INTO THIS PAGE IS A PERSON ASKING FOR THIS PAGE (Xiaohu, 2026-10-05).
//
// A page restored from the back/forward cache runs NO script, so the event is the only thing that can answer
// it - and what it must do is REVEAL, never re-run the resume: somebody who came back to pair a second device,
// or to redo an attempt they did not like, would be bounced straight back out by a silent sign-in, and the bare
// <h1> is the other way to strand them.
// MUTANT: drop the listener, or drop its `persisted` guard, and this fails.
Deno.test("page: only a BACK into this page asks for a code, and the resume is never re-run", async () => {
  const script = await servedScript();
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const arrival = () => {
    const d = dom();
    const store = new Map<string, unknown>([["self", { key: pair.privateKey, id: "dev-1" }]]);
    const { fn, calls } = fetcher((path) => {
      if (path === "/pairing/challenge") return { status: 200, value: { nonce: "bm9uY2U" } };
      if (path === "/pairing/session") return { status: 200, value: { next: "/" } };
      throw new Error("unexpected call: " + path);
    });
    const env = envFor(d, store, fn);
    run(script, env);
    return { d, calls, env };
  };

  // AN ORDINARY ARRIVAL FIRES pageshow TOO, and it is not a back navigation: `persisted` false is the whole
  // guard. Nothing may be revealed - on this path the resume's answer is what decides, and it already left.
  const ordinary = arrival();
  await until("the ordinary load's second request", () => ordinary.calls.length >= 2);
  ordinary.env.windows.fire("pageshow", { persisted: false });
  await settle();
  assertEquals(
    ordinary.d.get("ask").hiddenWrites,
    [],
    "an ordinary pageshow is not a back navigation",
  );
  assertEquals(ordinary.d.row().hiddenWrites, [], "and it reveals nothing");

  // THE BACK NAVIGATION: the page is back on screen with nothing in it, and this is what answers it.
  const back = arrival();
  await until("the back-forward load's second request", () => back.calls.length >= 2);
  back.env.windows.fire("pageshow", { persisted: true });
  assertEquals(
    back.d.get("ask").hidden,
    false,
    "the instruction goes up for a person who asked for this page",
  );
  assertEquals(back.d.row().hidden, false, "with the box and the button");
  assertEquals(back.d.digits().focused, true, "and the caret in it");
  assertEquals(back.calls.length, 2, "and the sign-in is NOT re-run: coming back was deliberate");
});

// THE OTHER HALF OF THE FLASH: hiding the ask must not hide it from the person who needs it.
Deno.test("page: a resume that comes back refused puts the ask up, sentence and box together", async () => {
  // A stored device loombot no longer knows is the ordinary case - a revoked phone, a restarted table - and it
  // is exactly where the instruction is owed: the script's answer is "type the code", and both halves of that
  // have to arrive with it, because askForCode is the only thing that puts either of them up.
  // MUTANT: take askForCode out of the end of main() and this fails.
  const script = await servedScript();
  const d = dom();
  const store = new Map<string, unknown>([["self", { key: {}, id: "dev-1" }]]);
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/challenge") {
      return { status: 401, value: { error: "That code was not accepted." } };
    }
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until('d.note().textContent !== ""', () => d.note().textContent !== "");
  assertEquals(
    calls.map((c) => c.path),
    ["/pairing/challenge"],
    "it tried the resume, and stopped there",
  );
  assertEquals(d.get("ask").hidden, false, "the sentence is up: a code is the next move now");
  assertEquals(d.row().hidden, false, "with the box and the button");
  assertEquals(d.digits().focused, true, "and the caret in it");
  assertEquals(d.note().textContent, "This device is not paired with that loombot any more.");
});

Deno.test("page: an insecure origin is SAID OUT LOUD, and nothing is attempted", async () => {
  const script = await servedScript();
  const d = dom();
  const store = new Map<string, unknown>();
  const { fn, calls } = fetcher(() => {
    throw new Error("nothing should be called");
  });
  run(script, envFor(d, store, fn, {}));
  await until('d.note().textContent !== ""', () => d.note().textContent !== "");
  // THE SENTENCE ITSELF CHANGED (2026-10-05, the UI pass): it said "Pairing needs a secure context: open this
  // page over https, or on the machine loombot runs on." — a spec term at a person who only wants in. What this
  // pair pins is unchanged: the page says out loud that THIS origin cannot pair, and names the one that can.
  assertStringIncludes(d.note().textContent, "only works over https", "it names the problem");
  assertStringIncludes(
    d.note().textContent,
    "or on the machine loombot runs on",
    "and what to do about it",
  );
  assertEquals(d.row().hidden, true, "and offers nothing that cannot work");
  assertEquals(calls.length, 0);
});

Deno.test("page: a refused code is shown to the person, and nothing is kept", async () => {
  const script = await servedScript();
  const d = dom();
  const store = new Map<string, unknown>();
  // THE SENTENCE THE SHIPPED DOOR SENDS (`REFUSED`, loombot/auth.ts) - and it says "code", not "token": a code
  // is what this page takes, and the token door was gone before this fixture still said token (2026-10-05).
  const { fn } = fetcher(() => ({ status: 401, value: { error: "That code was not accepted." } }));
  run(script, envFor(d, store, fn));
  await settle();
  d.digits().value = "999999";
  d.go().fire("click");
  await until(
    "the page to say how pairing ended",
    () => d.note().textContent !== "" && d.note().textContent !== "Pairing…",
  );
  assertEquals(
    d.note().textContent,
    "That code was not accepted.",
    "the server's own sentence is shown",
  );
  assertEquals(store.size, 0, "and no device is remembered");
  assertEquals(d.go().disabled, false, "the button works again: a mistyped code is not a dead end");
});

// A THROTTLED CODE IS NOT A REFUSED ONE (2026-10-05).
//
// The throttle (`loginRefusal`, loombot/auth.ts) answers 429 in `text/plain` with a `retry-after`, and the
// page's `post()` could read only `ok` and a parsed JSON body: `res.json()` THROWS on that answer, so
// `value` stayed null and the fallback told a person whose code was CORRECT "That code was not accepted." - a
// false statement about a code the server never looked at, and with no next step in it. What the page owes
// them is the wait, which is the one thing the answer does carry.
//
// MUTANT: put `say(answer.value?.error ?? "That code was not accepted.")` back in `pair()`, or drop the
// `retry-after` from the fetcher's headers, and this test fails.
Deno.test("page: a THROTTLED attempt says how long to wait, and never that the code was refused", async () => {
  const script = await servedScript();
  const d = dom();
  const store = new Map<string, unknown>();
  // THE SHAPE THE SERVER ACTUALLY SENDS: text/plain (so json() rejects), and the wait in a header.
  const { fn } = fetcher(() => ({
    status: 429,
    body: "429 too many attempts\n\nWait 42s and try again.\n",
    contentType: "text/plain; charset=utf-8",
    headers: { "retry-after": "42" },
  }));
  run(script, envFor(d, store, fn));
  await settle();
  d.digits().value = "123456";
  d.go().fire("click");
  await until(
    "the page to say how pairing ended",
    () => d.note().textContent !== "" && d.note().textContent !== "Pairing…",
  );
  const said = d.note().textContent;
  assert(
    !said.includes("not accepted"),
    "the code was never even looked at, so the page must not report it as refused: " + said,
  );
  assertStringIncludes(said, "Too many tries", "it says what happened instead of guessing");
  assertStringIncludes(said, "42s", "and it reads the wait the server sent: that is the next step");
  assertEquals(d.note().className, "err", "and an error is not drawn with the hint's own styling");
  assertEquals(store.size, 0, "and nothing is remembered");
  assertEquals(d.go().disabled, false, "the button works again: a wait is not a dead end");
});

// **THE DOOR CANNOT TELL THESE TWO APART, AND THIS PAGE CAN - BY TRYING** (2026-11-08).
//
// A session cookie is `Max-Age=900` and an ABSOLUTE fifteen minutes (`sessions.ts` `SESSION_TTL_MS`), so a
// browser left idle comes back to the guard with a cookie the table has already expired - while its DEVICE KEY
// is still in its own IndexedDB, which no cookie expiry touches. The guard sends it here with a `next`, and the
// door shows no code on the way in (`pair_code.ts` `pairDoor`), because for THAT browser the six digits would
// be ones nobody ever types. The other browser with a `next` is the person whose site data was cleared: no
// key, no cookie, and six digits are the only way in.
//
// So the page tries, and asks for a code only when the try failed. The tests below are the three arrivals, run
// for real against the served script: a sign-in that works asks for NOTHING, and each way of failing asks for
// exactly one code.
//
// MUTANT, the first test: send `codeShown: true` for a request with a `next` (`routes.ts`), and this page never
// asks - so the cleared-storage caller is put in front of a box with no code behind it. That is the failure
// the mutants below are written to catch from the page's own side.
Deno.test("page: a sign-in that WORKED asks for no code at all", async () => {
  const script = await servedScript("/pairing?next=%2Fsettings");
  const d = dom();
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const store = new Map<string, unknown>([["self", { key: pair.privateKey, id: "dev-1" }]]);
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/challenge") return { status: 200, value: { nonce: "bm9uY2U" } };
    if (path === "/pairing/session") return { status: 200, value: { next: "/settings" } };
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until("the page's second request", () => calls.length >= 2, () => d.note().textContent);
  await settle();
  assertEquals(
    calls.map((c) => c.path),
    ["/pairing/challenge", "/pairing/session"],
    "the whole of it: no ask, because this browser signed itself in",
  );
  assertEquals(calls[1].body.next, "/settings", "and it told the door where it was going");
  assertEquals(d.row().hiddenWrites, [], "the box was never revealed, not for a frame");
  assertEquals(d.get("ask").hiddenWrites, [], "nor the sentence");
});

Deno.test("page: a browser with NO key asks the door for one code, and puts the box up with it", async () => {
  // THE CLEARED-SITE-DATA CALLER (card t20261021-003315-7b45): no cookie, no key, sent here by the guard. It is
  // the one arrival that must end with six digits on the terminal, and this is the request that makes them
  // appear - exactly one, because a second would print the same code again for no reason.
  // MUTANT: answer `codeShown: true` in `routes.ts` for a request with a `next`. `showed` is then true, the ask
  // is skipped, and this fails on the calls below - with the box on screen and no code anywhere that a person
  // can read.
  const script = await servedScript("/pairing?next=%2Fsettings");
  const d = dom();
  const store = new Map<string, unknown>();
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/code") return { status: 204 };
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until("the page's first request", () => calls.length >= 1, () => d.note().textContent);
  await settle();
  assertEquals(calls.map((c) => c.path), ["/pairing/code"], "the one request that asks for a code");
  assertEquals(d.get("ask").hidden, false, "and the instruction to type it is up");
  assertEquals(d.row().hidden, false, "with the box, which now has digits behind it");
  assertEquals(calls.length, 1, "ONCE: nothing asks again");
});

Deno.test("page: a key the door REFUSES asks for a code too, after the refusal", async () => {
  // THE THIRD WAY TO FAIL, and the one a revocation makes: the key is here and the device is not live, so the
  // try gets as far as the challenge and stops. The box must still have a code behind it.
  // MUTANT: move `askDoorForCode()` out of `askForCode` and keep it only on the no-key path. This fails, and
  // what a person gets is a box and a refusal sentence, with nothing to type.
  const script = await servedScript("/pairing?next=%2Fsettings");
  const d = dom();
  const store = new Map<string, unknown>([["self", { key: {}, id: "dev-1" }]]);
  const { fn, calls } = fetcher((path) => {
    if (path === "/pairing/challenge") return { status: 401, value: { error: "no" } };
    if (path === "/pairing/code") return { status: 204 };
    throw new Error("unexpected call: " + path);
  });
  run(script, envFor(d, store, fn));
  await until("the page's second request", () => calls.length >= 2, () => d.note().textContent);
  await settle();
  assertEquals(
    calls.map((c) => c.path),
    ["/pairing/challenge", "/pairing/code"],
    "it tried the key, was refused, and then asked for a code",
  );
  assertEquals(d.row().hidden, false, "the box is up");
  assertEquals(d.note().textContent, "This device is not paired with that loombot any more.");
});
// **THE TEMP DIRS THIS FILE MADE GO WITH IT.** `fixtures/scratch.ts` registers the tidy test, which must be
// the LAST declaration in the file: one `deno test -A tests/` left 972 directories behind and removed none.
removeScratchAtEnd();
