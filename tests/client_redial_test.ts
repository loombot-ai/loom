// THE BOUNDED REDIAL AFTER A REFUSED DIAL, DRIVEN BY HAND (card t20261024-185833-2804, reopened 2026-10-25).
//
// WHAT IS BEING PINNED, AND WHY IT IS A NUMBER RATHER THAN A CLASSIFICATION. The relay refuses a dial with the
// same bytes whatever the reason, on purpose - no prober may ask which half was wrong - so this page cannot
// tell "the machine is between connections" (its places are still counted, so a dial meets a full count until
// it returns) from "a twin under another tag holds the place" (a page from before the tag, or another tab: the
// window never closes). The difference between them is TIME, so the page spends a bounded amount of it and
// joins if an
// attempt is admitted. Measured 2026-10-18, on this card: an earlier page retried a refused dial every 30s
// FOREVER, said nothing, and left a person on a page that would never load.
//
// SO THE FOUR MUTANTS THIS FILE EXISTS TO FAIL, named so a reviewer can check them one at a time:
//
//   a retry that never ends         -> `redialStep` says `dial: false` at the count, from any input, and a
//                                      driven window stops at three dials with no timer left behind.
//   a retry on the renewal's path   -> `renewalAnswer` is "redial" ONLY for an answer that says nothing was
//                                      renewed; a credential past its time answers "refusal", and the real
//                                      `renew()` is asked below with both credentials in the store.
//   a sentence that never appears   -> an exhausted window says it ONCE, in the fc1d22e words, unchanged.
//   a second navigation             -> the window's acts are a dial, a probe and the sentence; `leave` is not
//                                      in it, and the sentence is `answerRefusal`'s (say, then stop).
//
// WHY THIS IS A TEST OF FUNCTIONS AND NOT OF THE PAGE. `client/platform.relay.js` is only ever run by a
// browser, so nothing in it is reachable from `deno test` unless a decision is a function of its own - the
// conclusion the two-bug hunt of 2026-10-18 reached about this file, and the reason `renewalGuard`, `upNow`
// and `openingMove` are shaped the way they are. The module is imported DYNAMICALLY, after the names a build
// replaces are put on `globalThis`: a static import is hoisted above them, and the page reads them as it loads.

import { assert, assertEquals } from "@std/assert";
import { type Credential, writeCredential } from "../relay/peer/credential.ts";

const DEVICE = "0ff668d0c0946256c4282fc6ca7af3cd";
/** The two keys the page keeps its credential under - the store's, not this test's invention. */
const LEASE_KEY = "loom.client.lease";
const DEVICE_KEY = "loom.client.device";

interface RedialStep {
  dial: boolean;
  waitMs: number;
}

interface RedialActs {
  up(): boolean;
  dial(attempt: number): void;
  say(): void;
  after(ms: number, fn: () => void): void;
}

interface RedialWindow {
  attempts: number;
  made(): number;
  over(): boolean;
  start(): void;
}

type Renewal =
  | { ok: true }
  | { ok: false; why: string; status?: number };

interface Page {
  REDIAL_ATTEMPTS: number;
  REDIAL_FIRST_GAP_MS: number;
  REDIAL_WINDOW_MS: number;
  redialStep(made: number): RedialStep;
  boundedRedial(acts: RedialActs): RedialWindow;
  renewalAnswer(answer: unknown): "again" | "refusal";
  renew(): Promise<Renewal>;
}

/** The page's own module, loaded the way a build delivers it - the document's line set before the import. */
async function page(): Promise<Page> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.LOOM_ACCOUNT_ORIGIN = "https://account.test";
  g.LOOM_CAPS_ACCOUNT = false;
  g.LOOM_CAPS_DEVICES = false;
  g.LOOM_CAPS_PAIRING = false;
  return await import("../client/platform.relay.js") as unknown as Page;
}

/**
 * A TIMER THE TEST OWNS, because the page's real one would spend six seconds of wall clock per case and the
 * bound is what is being measured: every act is recorded at the instant the window would have reached it.
 */
function fakeClock() {
  let now = 0;
  const pending: { at: number; fn: () => void }[] = [];
  return {
    now: () => now,
    after(ms: number, fn: () => void) {
      pending.push({ at: now + ms, fn });
    },
    /** Run every timer in the order it comes due. Returns how many there were. */
    run(limit = 32): number {
      let fired = 0;
      while (pending.length > 0) {
        if (fired >= limit) {
          throw new Error("the window scheduled more than " + limit + " steps: it does not end");
        }
        pending.sort((one, two) => one.at - two.at);
        const next = pending.shift();
        if (next === undefined) break;
        now = next.at;
        fired += 1;
        next.fn();
      }
      return fired;
    },
    left: () => pending.length,
  };
}

/** A `sessionStorage` the test owns: the page's credential store, and the only place it ever reads one. */
function store() {
  const held = new Map<string, string>();
  const shim = {
    getItem: (key: string) => (held.has(key) ? held.get(key) as string : null),
    setItem: (key: string, value: string) => {
      held.set(key, String(value));
    },
    removeItem: (key: string) => {
      held.delete(key);
    },
    clear: () => held.clear(),
  };
  // A PLAIN ASSIGNMENT DOES NOT TAKE on this Deno's `sessionStorage` (measured: the page then read the real,
  // empty one and answered "this browser is not bound to that machine any more"), so the shim is DEFINED.
  Object.defineProperty(globalThis, "sessionStorage", {
    value: shim,
    configurable: true,
    writable: true,
  });
  return shim;
}

/** The account, stubbed: the page calls `globalThis.fetch` and this is what it gets. */
function account(answer: { status: number; body: unknown }) {
  const calls: unknown[] = [];
  const stub = (url: string, init: unknown) => {
    calls.push({ url, init });
    return Promise.resolve(
      new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      }),
    );
  };
  (globalThis as unknown as Record<string, unknown>).fetch = stub;
  return calls;
}

const CREDENTIAL: Credential = {
  deviceId: DEVICE,
  clientId: "cl_0123456789abcdef",
  lease: "loom-client.v1.a-lease.sig",
  exp: Date.now() + 10 * 60 * 1000,
};

/** The store as a page that has just loaded holds it: one device, one credential, one lease under the key. */
function storeHolding(credential: Credential) {
  const shim = store();
  shim.setItem(DEVICE_KEY, credential.deviceId);
  writeCredential(shim, credential);
  shim.setItem(LEASE_KEY, credential.lease);
  return shim;
}

Deno.test("client: the redial bound is a count rather than a clock - three attempts, then the sentence", async () => {
  const client = await page();
  // THE WHOLE BOUND, READ OFF ONE FUNCTION. 0s, then 1.5s, then 3.0s after that - and the last dial is given
  // the same 1.5s to be admitted, which is the six seconds the comment beside the constants spends.
  assertEquals(
    client.redialStep(0),
    { dial: true, waitMs: 0 },
    "the first attempt goes out at once",
  );
  assertEquals(
    client.redialStep(1),
    { dial: true, waitMs: client.REDIAL_FIRST_GAP_MS },
    "the second waits one gap",
  );
  assertEquals(
    client.redialStep(2),
    { dial: true, waitMs: client.REDIAL_FIRST_GAP_MS * 2 },
    "the third waits twice the gap",
  );
  assertEquals(
    client.redialStep(3),
    { dial: false, waitMs: client.REDIAL_FIRST_GAP_MS },
    "a fourth dial is not on offer; the wait is what the third is given before the sentence",
  );
  assertEquals(client.REDIAL_ATTEMPTS, 3);
  // MUTANT: A SECOND NUMBER FOR ONE QUESTION. REDIAL_PATIENCE_MS was 1500 beside a 1500 six lines above, and
  // the "six seconds" was prose a reviewer had to re-add. The window below is FOLDED FROM redialStep, so the
  // two numbers the budget is made of are the only two it can be made of, and the third wait IS the first gap.
  assertEquals(
    client.REDIAL_WINDOW_MS,
    6000,
    "the window is six seconds, derived from the gap rather than asserted beside it",
  );
  // MUTANT: A RETRY THAT NEVER ENDS. There is no input that asks for another dial - not a large count, not a
  // negative one, not a value that is not a count at all, and not infinity.
  for (const made of [4, 99, 1_000_000, -1, -0.5, NaN, Infinity, -Infinity]) {
    assertEquals(
      client.redialStep(made).dial,
      false,
      "made=" + String(made) + " was told to dial again, so the bound is not a bound",
    );
  }
});

Deno.test("client: a refusal that never closes is three dials, and then the sentence once", async () => {
  const client = await page();
  const clock = fakeClock();
  const dialled: number[] = [];
  const said: number[] = [];
  const window = client.boundedRedial({
    up: () => false,
    dial: () => {
      dialled.push(clock.now());
    },
    say: () => {
      said.push(clock.now());
    },
    after: clock.after,
  });
  window.start();
  const steps = clock.run();
  assertEquals(steps, 4, "the window scheduled " + steps + " steps rather than four");
  assertEquals(
    dialled,
    [0, 1500, 4500],
    "the attempts were not the three the bound allows: " + dialled,
  );
  assertEquals(said, [6000], "the sentence was not said once, at the end of the budget: " + said);
  assertEquals(window.made(), 3);
  assertEquals(window.over(), true);
  assertEquals(clock.left(), 0, "a timer was left behind, which is a window that ends in nothing");
});

Deno.test("client: a window that CLOSES is joined without the sentence", async () => {
  const client = await page();
  const clock = fakeClock();
  const dialled: number[] = [];
  const said: string[] = [];
  // THE TWO WINDOWS THIS CARD IS ABOUT, AND THIS IS THE ONE THAT CLOSES: the machine comes back after two
  // refusals, so the third attempt is admitted and the page is up. The budget stops there and says nothing.
  const window = client.boundedRedial({
    up: () => dialled.length >= 2,
    dial: () => {
      dialled.push(clock.now());
    },
    say: () => {
      said.push("said");
    },
    after: clock.after,
  });
  window.start();
  clock.run();
  assertEquals(dialled, [0, 1500], "the page dialled after it was already up: " + dialled);
  assertEquals(said, [], "a page that joined inside the window was told it had been refused");
  assertEquals(window.over(), true);
  assertEquals(clock.left(), 0);
});

Deno.test("client: a link that is already up is neither dialled at nor sentenced", async () => {
  const client = await page();
  const clock = fakeClock();
  const dialled: string[] = [];
  const said: string[] = [];
  const window = client.boundedRedial({
    up: () => true,
    dial: () => {
      dialled.push("dial");
    },
    say: () => {
      said.push("say");
    },
    after: clock.after,
  });
  window.start();
  clock.run();
  assertEquals(dialled, [], "a link that was up was dialled at");
  assertEquals(said, [], "a link that was up was told it had been refused");
  assertEquals(window.made(), 0, "a window that began on a live link spent an attempt");
});

Deno.test("client: the window is started once, so the sentence cannot be said twice", async () => {
  const client = await page();
  const clock = fakeClock();
  const dialled: number[] = [];
  const said: string[] = [];
  const window = client.boundedRedial({
    up: () => false,
    dial: () => {
      dialled.push(clock.now());
    },
    say: () => {
      said.push("say");
    },
    after: clock.after,
  });
  // MUTANT: A SECOND NAVIGATION. A window prodded again - by a second status callback, say - must not run a
  // second chain: that is two dials at the SAME instant (two sockets from one tab, which is the thing the tag
  // and the budget both exist to avoid) and, at the end of it, a second sentence.
  window.start();
  window.start();
  clock.run();
  assertEquals(
    dialled,
    [0, 1500, 4500],
    "a second start began a second window: " + dialled + " rather than the one window's three",
  );
  assertEquals(said.length, 1, "the sentence was said " + said.length + " times");
  assertEquals(clock.left(), 0);
});

Deno.test("client: a renewal's answer has TWO meanings, and nothing else is a dialect", async () => {
  const client = await page();
  assertEquals(client.renewalAnswer({ ok: true }), "again");
  assertEquals(
    client.renewalAnswer({ ok: true, why: "a sentence a caller must ignore" }),
    "again",
    "an ok answer is dialed again with, whatever else is on it",
  );
  // MUTANT: THE THIRD ANSWER THAT CAME BACK (finding R12). `nothingToRenew` used to route an answer that said
  // nothing was renewed to a bounded retry, and a flag on a failure object was the only way to tell it from a
  // refusal. The branch is gone: an answer that says the credential is good IS the dial-again answer, so a flag
  // left on such an object changes nothing and a flag on a REFUSAL cannot smuggle one past this function.
  assertEquals(
    client.renewalAnswer({
      ok: false,
      why: "the account does not know this browser",
      status: 401,
      nothingToRenew: true,
    } as unknown),
    "refusal",
    "a refusal carrying the deleted flag was read as a reason to redial",
  );
  // MUTANT: A RETRY ON THE RENEWAL'S PATH. Every answer the account can give is a refusal rather than a
  // retry - the 403s, the 401, the browser that holds nothing, and a network that never answered.
  for (
    const answer of [
      { ok: false, why: "this client was kicked from the account", status: 403 },
      { ok: false, why: "the account does not know this browser", status: 401 },
      { ok: false, why: "the account could not be reached: offline" },
      { ok: false, why: "this browser is not bound to that machine any more" },
      { why: "no ok field at all" },
      null,
      undefined,
      "a string",
    ]
  ) {
    assertEquals(
      client.renewalAnswer(answer),
      "refusal",
      JSON.stringify(answer) + " was read as a reason to redial",
    );
  }
});

Deno.test("client: a credential past its time is one ask to the account, never a retry", async () => {
  const client = await page();
  // THE CREDENTIAL THIS PAGE ACTUALLY READS, in the store the page actually reads it from.
  storeHolding({ ...CREDENTIAL, exp: Date.now() - 60_000, lease: "loom-client.v1.expired.sig" });
  const calls = account({
    status: 403,
    body: { message: "this client was kicked from the account" },
  });
  const expired = await client.renew();
  assertEquals(calls.length, 1, "a credential past its time did not ask the account exactly once");
  assertEquals(client.renewalAnswer(expired), "refusal");
  assertEquals(expired.ok, false);
});

Deno.test("client: a credential that is FINE asks the account nothing, and its answer is the retry's", async () => {
  const client = await page();
  storeHolding({ ...CREDENTIAL, exp: Date.now() + 10 * 60 * 1000 });
  const calls = account({ status: 200, body: {} });
  const fine = await client.renew();
  assertEquals(calls.length, 0, "a credential with time left spent an ask on the account");
  // THE ANSWER IS "DIAL AGAIN", NOT A FAILURE WITH A FLAG ON IT (finding R12). It used to be
  // `{ ok: false, why: <a sentence>, nothingToRenew: true }` and `renewalAnswer` read the flag to route it to a
  // private six-second window.
  assertEquals(client.renewalAnswer(fine), "again");
  assertEquals(
    fine.ok,
    true,
    "a credential that needed nothing is not a failure: " + JSON.stringify(fine),
  );
  // AND THERE IS NO SENTENCE ON THIS PATH AT ALL, WHICH IS THE R10 GUARANTEE MADE STRONGER (card
  // t20261028-195314-6256). The old answer carried "this page could not open a link to the relay..." on an
  // object meaning refused, and only the flag stopped a caller saying it. The page cannot know the RELAY refused
  // anything here - the credential in its hand is FINE, and a refused handshake carries no reason - so nothing
  // is claimed, and no caller can claim it on this path's behalf.
  assertEquals(
    "why" in fine,
    false,
    "the dial-again answer carries a sentence: " + JSON.stringify(fine),
  );
  assert(
    !/refused/i.test(JSON.stringify(fine)),
    "the answer claims a refusal the page cannot know: " + JSON.stringify(fine),
  );
});

Deno.test("client: the retry window cannot navigate - a dial, a probe, and the sentence", async () => {
  const source = await Deno.readTextFile(new URL("../client/platform.relay.js", import.meta.url));
  const at = source.indexOf("function redialRefused(");
  assert(at > 0, "the retry window is not in client/platform.relay.js any more");
  const end = source.indexOf("\nfunction answerRefusal(", at);
  assert(end > at, "the retry window's body could not be read");
  const body = source.slice(at, end).replace(/\/\/.*$/gm, "");
  // MUTANT: A SECOND NAVIGATION. `leave` is the one move that replaces the document, and the window does not
  // have it: what it ends with is `answerRefusal`, which says and stops (`carryOutRefusal`) and never leaves.
  assertEquals(
    /leave\s*\(/.test(body),
    false,
    "the retry window navigates: `leave(` is back inside redialRefused",
  );
  const sentences = body.match(/answerRefusal\s*\(/g) ?? [];
  assertEquals(
    sentences.length,
    1,
    "the window reaches the sentence from " + sentences.length + " places",
  );
  const windows = body.match(/boundedRedial\s*\(/g) ?? [];
  assertEquals(windows.length, 1, "the window builds " + windows.length + " chains");
  // AND THE WINDOW DOES NOT WRITE ITS OWN WORDS (card t20261028-195314-6256, finding R10). The one literal it
  // used to pin - "the relay refused this page" - is gone: the budget ends at whatever answer it was HANDED, so
  // the sentence is the caller's and this file cannot drift into a second, older claim about the relay.
  assertEquals(
    /why\s*:/.test(body),
    false,
    "the retry window builds its own sentence instead of handing on the answer it was given",
  );
});
