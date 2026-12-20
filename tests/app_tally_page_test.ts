// THE TALLY EXAMPLE'S PAGE — `loom/library/building-a-loom-app/example/app.js` — against a fake DOM and
// the app's own rules, with the decision answered the way the agent answers it: through the `verdict`
// tool the rules declare (card t20261024-055349-6a18).
//
// The example is the SIMPLEST app an agent copies, and its one decision is the thing it teaches. What is
// pinned here is the rule the card is about, stated once in the page and once in the SKILL: A DECISION'S
// ANSWER REACHES A PAGE AS STATE. The ask is answered `ack`, the tool's fold is a broadcast, the
// broadcast is one "the app changed", and the page READS — so the assertions are about the SCREEN: the
// verdict line names the outcome, and nothing still says "asking". Never "a frame was posted": no frame
// named after a decision exists to post — a push's name reaches nobody (`app_mcp.ts`, above `Handled`).
//
// THE RIG'S ONE RULE (as in `app_ttt_page_test.ts`): the page is started through `new Function`, so
// anything it reaches for that is not handed to it is a ReferenceError the test sees at once. `location`
// IS handed, but as the one fact the page contract gives it — the pathname it is served at — so a page
// that wants a SOCKET has nothing here to build one from.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { entryText } from "./fixtures/entry_text.ts";
import {
  event,
  initial,
  type ToolOutcome,
  tools,
} from "../loom/library/building-a-loom-app/example/rules.ts";

const LIB = new URL("../loom/library/building-a-loom-app/example/", import.meta.url);

type Rec = Record<string, unknown>;
/** The state's shape, as the page meets it (`rules.ts`'s own, which is not exported). */
interface Tally {
  count: number;
  limit: number;
  raises: number;
  verdict?: "granted" | "denied";
}
/** What a rule answers with (`rules.ts`'s own, which is not exported: a module's interface is not its API). */
interface Handled {
  state?: Tally;
  actions?: { action: string; data?: Rec }[];
}

/**
 * THIS BROWSER'S `localStorage`, as the page sees one: strings in, strings out, and nothing else. Two
 * `runPage`s handed the SAME object are one browser with two documents, which is exactly what a reload is;
 * a fresh one is a browser that has never loaded this app.
 */
interface FakeStorage {
  getItem: (k: string) => string | null;
  setItem: (k: string, v: string) => void;
  removeItem: (k: string) => void;
  /** Every key it holds — what "ONE key per app and session" is asserted against. */
  keys: () => string[];
  /** The raw text under one key, which is how a test reads what the page kept. */
  raw: (k: string) => string | null;
}
function fakeStorage(seed: Record<string, string> = {}): FakeStorage {
  const items = new Map<string, string>(Object.entries(seed));
  return {
    getItem: (k: string) => (items.has(k) ? items.get(k) as string : null),
    setItem: (k: string, v: string) => void items.set(k, String(v)),
    removeItem: (k: string) => void items.delete(k),
    keys: () => [...items.keys()],
    raw: (k: string) => items.get(k) ?? null,
  };
}

// ── the fake DOM: exactly what app.js touches, and nothing else ───────────────────────────────────────
/** One node. `onclick` is a property rather than a listener because that is how the page wires a click;
 * `value` is there because the two inputs are read at click time, as a browser reads them. */
interface El {
  textContent: string;
  value: string;
  onclick: (() => void) | null;
}
function fakeEl(): El {
  return { textContent: "", value: "", onclick: null };
}

// ── the app, as the page meets it: the REAL rules and the REAL tool, one request in, one frame out ────
const app = {
  /** The state the app's server holds. Replaced whole by a fold, exactly as `app_mcp` adopts one. */
  state: structuredClone(initial) as Tally,
  /** EVERY request the page made, in the order it made them. */
  asked: [] as { event: string; data: Rec }[],
  /** How many events the rules could NOT answer — each one is a turn boundary, and a mechanical click
   * must not be one. */
  decisions: 0,
  /**
   * An app that answers, one that does not, or one that HOLDS the request — `true`, `false`, `"held"`. The
   * held shape is how "the page painted its last read BEFORE any answer" is observable at all: a rig that
   * answered the load's read would bury the paint under the answer in the same tick.
   */
  up: true as boolean | "held",
  /** The sentence a failing request carries when nothing answers at all: the network's own words. */
  why: "the app did not answer",
  /**
   * A STATUS FAILURE INSTEAD OF AN ANSWER: `404` for an app loombot has no registration for, `503` for one
   * nobody answered. `say` is loombot's own sentence — a JSON `reason` on a 503, and PLAIN TEXT on a 404, as
   * it really arrives (`loombot/routes.ts`). The two are the whole subject of the last two tests here.
   */
  status: 0,
  say: "",
};

/**
 * THE APP'S SERVER, in the one shape that matters: the rules answer, and the frame the rule's first
 * action made is what the request gets back. `null` is a DECISION (`app_mcp.ts` writes a notification
 * and no frame), and `channel.ts` answers a request that produced no frame with `{action:"ack"}` at
 * once — so that is what this answers, and it is why a page is not left holding a request for ten
 * seconds while a model thinks.
 */
function answerFor(name: string, data: Rec): Rec {
  const out = event(name, data, app.state) as Handled | null;
  if (out === null) {
    app.decisions++;
    return { action: "ack", data: {} };
  }
  if (out.state) app.state = out.state;
  return (out.actions ?? [])[0] ?? { action: "ack", data: {} };
}

/** The `fetch` the page is handed: it records the request and answers it the way the app would. */
function fakeFetch(_url: string, init?: { body?: string }): Promise<Response> {
  let sent = {} as { event?: unknown; data?: unknown };
  try {
    sent = JSON.parse(String(init && init.body));
  } catch {
    // the page builds the body; a malformed one shows up as a rejected call
  }
  const name = String(sent.event);
  const data = (sent.data ?? {}) as Rec;
  app.asked.push({ event: name, data });
  // LOOMBOT'S TWO FAILURES ARE NOT THE SAME SHAPE, and a page must not depend on them being so: a 404 is
  // `no such app: <name>` as PLAIN TEXT, and a 503 is JSON with a `reason`. A rig that gave both a JSON body
  // would let a page that reads one pass here and fail on a real 404.
  if (app.status !== 0) {
    const gone = app.status === 404;
    return Promise.resolve({
      ok: false,
      status: app.status,
      json: () =>
        gone
          ? Promise.reject(new SyntaxError("Unexpected token 'n'"))
          : Promise.resolve({ ok: false, reason: app.say }),
      text: () => Promise.resolve(gone ? "no such app: tally" : app.say),
    } as unknown as Response);
  }
  if (!app.up) return Promise.reject(new TypeError(app.why));
  const frame = new Response(JSON.stringify(answerFor(name, data)), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
  if (app.up === "held") return new Promise<Response>((resolve) => held.push(() => resolve(frame)));
  return Promise.resolve(frame);
}

/** Requests the app has taken and not answered: released by `connect()`, so no test ends with one hanging. */
const held: (() => void)[] = [];

/** LET THE PAGE FINISH: one request/answer is a few microtasks, and a test may not assert before they run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 16; i++) await Promise.resolve();
}

/**
 * A CLOCK THE TEST OWNS. The page's retry is a `setTimeout`, and a test that waited for real ones would be
 * slower than the ladder and flakier than the thing it checks — so the page is handed these, and a test says
 * when time passes. It is also what makes "NOTHING is scheduled" an assertion rather than a hope.
 */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimeout: (fn: () => void, ms?: number): number => {
      const id = ++seq;
      due.set(id, { at: now + (ms ?? 0), fn });
      return id;
    },
    clearTimeout: (id?: number): void => void due.delete(Number(id)),
    /** How long the pending retry waits, in ms, or null when nothing is pending. */
    nextIn: (): number | null => {
      const all = [...due.values()];
      if (all.length === 0) return null;
      return Math.min(...all.map((t) => t.at)) - now;
    },
    /** TIME PASSES: every timer due within `ms` runs, in the order it was due. */
    tick(ms: number): void {
      now += ms;
      const ready = [...due.entries()]
        .filter(([, t]) => t.at <= now)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of ready) {
        due.delete(id);
        t.fn();
      }
    },
  };
}

// ── the page, started against that app ────────────────────────────────────────────────────────────────
async function runPage(storage: FakeStorage = fakeStorage(), hold = false) {
  app.state = structuredClone(initial);
  app.asked = [];
  app.decisions = 0;
  app.up = hold ? "held" : true;
  app.why = "the app did not answer";
  app.status = 0;
  app.say = "";

  const els = new Map<string, El>();
  const byId = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl());
    return els.get(id) as El;
  };
  const docListeners: Record<string, () => void> = {};
  // THE BODY'S CLASSES, KEPT: the page dims itself with `dead` when a request fails and takes it off when
  // the app answers, and "is it drawn as a fault" is that one class rather than any sentence's wording.
  const classes = new Set<string>();
  const document = {
    getElementById: byId,
    body: {
      classList: {
        add: (name: string) => void classes.add(name),
        remove: (name: string) => void classes.delete(name),
      },
    },
    addEventListener: (name: string, fn: () => void) => void (docListeners[name] = fn),
  };
  // The page's own inputs, as the HTML ships them: `to` defaults to 25, `why` to whatever is typed.
  byId("to").value = "25";
  byId("why").value = "the report has 23 rows";

  const clock = fakeClock();
  const src = await Deno.readTextFile(new URL("src/app.js", LIB));
  // THE FIVE THINGS THE PAGE IS HANDED, and no more: its document, the ADDRESS it is served at (the one
  // fact the page contract gives it — `location.pathname` IS the app's address), `fetch`, and the two
  // timers its retry runs on (the test's clock, so "time passes" is something a test says). A page that
  // reaches for a socket, `history` or anything else throws here instead of on a phone.
  // AND THE PAGE'S STORAGE, which rule 8 keeps its last read in: handed rather than reached for, so a
  // page that guesses at a global throws here, and a test says which browser each document gets.
  new Function("document", "location", "fetch", "setTimeout", "clearTimeout", "localStorage", src)(
    document,
    { pathname: "/session/w/app/tally/" },
    fakeFetch,
    clock.setTimeout,
    clock.clearTimeout,
    storage,
  );
  await settle();

  return {
    clock,
    /** THE STORAGE THIS DOCUMENT GOT: hand it to the next `runPage` and the storage survives a reload. */
    store: storage,
    /** The app comes up: whatever was held is answered, which is what "the read answered" means. */
    async connect(): Promise<void> {
      app.up = true;
      for (const go of held.splice(0)) go();
      await settle();
    },
    count: () => byId("count").textContent,
    limit: () => byId("limit").textContent,
    /** THE VERDICT LINE — the whole subject of this file. */
    verdict: () => byId("verdict").textContent,
    note: () => byId("note").textContent,
    /** Whether the page is drawn as a FAULT — the `dead` class on `<body>`, which dims it in the CSS. */
    dead: () => classes.has("dead"),
    /** A person pressing ask (or any button). */
    button(id: string): void {
      byId(id).onclick?.();
    },
    /**
     * THE AGENT'S ANSWER, through the door the rules DECLARE: the `verdict` tool, which is what
     * `workers.<app>.verdict` calls and what the dispatcher in `app_mcp.ts` runs. `ok` adopts the fold
     * exactly as the server does; an error result changes nothing — and the page, which has no socket,
     * is told nothing either way. The BROADCAST is not handed to the page: the panel says "changed"
     * and the page re-reads, which is what `changed()` below does.
     */
    agentVerdict(args: Rec): ToolOutcome {
      const tool = tools.find((t) => t.name === "verdict");
      assert(tool, "the rules must declare a verdict tool");
      const out = tool.run(args, app.state);
      if (out.ok && out.handled?.state) app.state = out.handled.state;
      return out;
    },
    /** SOMETHING CHANGED IN THE APP, told the way the panel tells it: ONE document event, no data. */
    async changed(): Promise<void> {
      docListeners["loom/app-changed"]?.();
      await settle();
    },
    /** Everything the page asked for, by event name — the order is part of what is asserted. */
    askedFor: () => app.asked.map((r) => r.event),
  };
}

// ── the last read, kept (the page contract, rule 8; card t20261025-051703-9964) ───────────────────────
//
// This page is reloaded by something that is not a person finishing with it, and it used to come back EMPTY
// and then ask a server before it could say anything at all. What is pinned here: the last state is painted
// before any answer, a failed read leaves it standing, and the key names this app AND this session.

Deno.test("the page: a reload paints the last state BEFORE any answer, and a failed read leaves it standing", async () => {
  const first = await runPage();
  assertEquals(first.count(), "0", "the opening state, read from the app");
  first.button("up");
  await settle();
  assertEquals(first.count(), "1", "a click, and the state it drew");
  assertEquals(
    first.store.keys(),
    ["app:w:tally:read"],
    "ONE key, and it names this app and this session",
  );

  // THE SAME BROWSER, A NEW DOCUMENT — and the app behind it is FRESH (`runPage` resets it) and HOLDS the
  // load's read, so a count of 1 on the screen can only have come out of storage.
  const again = await runPage(first.store, true);
  assertEquals(again.count(), "1", "mutant: a page that paints EMPTY first");
  assertEquals(
    again.note(),
    "showing the last state this page read — asking the app for a newer one.",
    "and it says WHICH read it is: silence would claim a freshness it has not got",
  );
  // THE READ TAKES ITS PLACE: the fresh app's opening state is 0, and the note goes back to what a read says.
  await again.connect();
  assertEquals(again.count(), "0");
  assertEquals(again.note(), "", "a read that answered is not described as an old one");

  // AND A FAILED READ NEVER EMPTIES THE SCREEN. The state is made distinctive first, so that "still there"
  // and "was never there" are not the same assertion.
  app.state = { count: 5, limit: 10, raises: 0 };
  await again.changed();
  assertEquals(again.count(), "5");
  app.up = false;
  await again.changed();
  assertEquals(again.count(), "5", "the last read is still on the screen");
  assertStringIncludes(again.note(), "not answering");
  // AND NOTHING ABOUT THE FAILED READ WAS KEPT: what is stored is still the read that worked.
  const kept = JSON.parse(again.store.raw("app:w:tally:read") as string) as {
    state: { count: number };
  };
  assertEquals(kept.state.count, 5, "a failed read writes nothing");
});

Deno.test("the page: a corrupt kept state is no state, and the page works without its memory", async () => {
  const junk = fakeStorage({ "app:w:tally:read": "{not json" });
  const p = await runPage(junk);
  assertEquals(p.note(), "", "nothing painted, and nothing claimed to be old");
  await p.changed();
  assertEquals(p.count(), "0", "and the read goes on exactly as it would have");
  // A STATE THAT IS NOT WHOLE is dropped the same way: a row this page cannot draw would be `undefined`.
  const half = fakeStorage({
    "app:w:tally:read": JSON.stringify({ v: 1, state: { count: "five", limit: 10, raises: 0 } }),
  });
  // (HELD, so the answer cannot bury the paint: the same reason the test above holds it.)
  assertEquals((await runPage(half, true)).count(), "");
});

// ── what a person sees ────────────────────────────────────────────────────────────────────────────────

Deno.test("the page: the ask says it is waiting, and the granted answer arrives as a state the verdict line names", async () => {
  const p = await runPage();
  assertEquals(p.verdict(), "", "nothing has been asked, so the fieldset says nothing");
  assertEquals(p.count(), "0", "and the page drew its opening state from the read");
  assertEquals(p.limit(), "limit 10");

  // THE ASK. The page says what it is waiting for, and the event goes out; the rules cannot answer it,
  // so it costs exactly one decision.
  p.button("ask");
  await settle();
  assertEquals(p.verdict(), "asking the agent\u2026", "the honest spinner, not a drawn guess");
  assertEquals(p.askedFor().at(-1), "raise", "and what it is waiting for is the raise");
  assertEquals(app.decisions, 1, "one click is one turn boundary");

  // AND NOTHING ELSE DRAWS: the `ack` that answered the request says "taken", and a page draws nothing
  // from an acknowledgement.
  assertEquals(p.limit(), "limit 10", "the ack drew nothing: there is nothing to draw yet");

  // THE AGENT ANSWERS THROUGH THE TOOL the notification named. The fold is adopted (as the dispatcher
  // adopts it), and it reaches this page as one change to read — not as a frame.
  const out = p.agentVerdict({ outcome: "granted", limit: 25 });
  assert(out.ok, "a legal grant must succeed: " + (!out.ok ? out.error : ""));
  await p.changed();

  // THE OUTCOME IS NAMED, AND THE ASKING IS GONE — both from the state the re-read carried, which is
  // the only carrier a decision has. MUTANT: a verdict tool that answers ok without folding (nothing
  // changes, so the line still asks); an arm that draws from a frame (no frame exists to draw from);
  // "asking the agent…" that survives the answer (this assertion).
  assertEquals(p.verdict(), "granted \u2014 the limit is 25", "the outcome, from the state");
  assert(!p.verdict().includes("asking"), "nothing still says asking");
  assertEquals(p.limit(), "limit 25 (raised 1\u00d7 by the agent)");
  assertEquals(p.count(), "0", "the decision changed the limit, not the count");
  assertEquals(p.note(), "", "nothing went wrong: a note here would be a bug");
  assertEquals(p.askedFor().at(-1), "hello", "the answer was a RE-READ, not a frame");
  assertEquals(
    app.decisions,
    1,
    "the agent's own answer wakes nobody: the ask was already counted",
  );

  // AND THE LINE SURVIVES THE NEXT MECHANICAL REDRAW, because it is state: the next bump redraws from
  // the same field, so a click cannot drop the verdict.
  p.button("up");
  await settle();
  assertEquals(p.count(), "1");
  assertEquals(
    p.verdict(),
    "granted \u2014 the limit is 25",
    "a mechanical redraw keeps the verdict: it is state",
  );
});

Deno.test("the page: a denied answer is drawn the same way, from the state the fold carries", async () => {
  const p = await runPage();
  p.button("ask");
  await settle();
  assertEquals(p.verdict(), "asking the agent\u2026");

  const out = p.agentVerdict({ outcome: "denied" });
  assert(out.ok, "a denial is a legal answer: " + (!out.ok ? out.error : ""));
  await p.changed();

  assertEquals(
    p.verdict(),
    "denied \u2014 the limit stays 10",
    "the refusal, named like a grant is",
  );
  assert(!p.verdict().includes("asking"), "and nothing still says asking");
  assertEquals(p.limit(), "limit 10", "a denial changes the answer and nothing else");
  assertEquals(p.note(), "", "a denial is not an error: nothing went wrong");
});

Deno.test("the page: an illegal answer is the tool's error, and the page is not told while the agent corrects it", async () => {
  const p = await runPage();
  p.button("ask");
  await settle();
  assertEquals(p.verdict(), "asking the agent\u2026");

  // THE AGENT CALLS THE TOOL WRONG. The refusal is the tool's error, returned inside the call it made;
  // nothing is folded, nothing is broadcast, and this page — which asked once and is waiting — hears
  // nothing at all. It KEEPS asking, which is the truth: no answer has landed, and the agent is
  // correcting itself in the turn it is already in.
  const out = p.agentVerdict({ outcome: "maybe" });
  assert(!out.ok, "a misspelled outcome is refused");
  assertStringIncludes(out.error, "granted", "the refusal names what outcome may be");
  await p.changed();

  assertEquals(
    p.verdict(),
    "asking the agent\u2026",
    "still waiting, because nothing has answered",
  );
  assertEquals(app.state, structuredClone(initial), "and nothing was folded");
  assertEquals(p.note(), "", "the error is the AGENT's to read, not the page's");
});

// ── THE TWO WAYS A REQUEST FAILS, and the status code is the whole of the difference ─────────────────
//
// The page used to have ONE `catch`: it said "the app's channel is down (404)" and retried nothing. That
// reported an app loombot has no registration for as a channel that would come back, and left a 503 — the
// app is there and nobody answered — waiting for a person to press something. Two facts, two sentences,
// and only one of them is worth asking again (card t20261024-125917-c0de, README.md rule 5).
Deno.test("the page: a 404 is the app being OVER — said once, and nothing is asked of it again", async () => {
  const p = await runPage();
  assertEquals(
    p.count(),
    "0",
    "the opening read answered, so there is something on the page to keep",
  );

  // THE APP IS STOPPED (`stopWorker`, a crash, the session ending): loombot holds no registration, so the next
  // request is answered `404 no such app` — and that failing request is the ONLY way a page with no socket
  // ever hears of it. A click is one way to ask.
  app.status = 404;
  p.button("up");
  await settle();

  // MUTANT: the single `catch` this page used to have — "the app's channel is down (404). Reload once it is
  // running again." — which reports an app that is GONE as a channel that will come back.
  assertStringIncludes(p.note(), "the app is over");
  assertStringIncludes(
    p.note(),
    "start it again and reload this page",
    "and names the ONE move that helps",
  );
  assert(
    !p.note().includes("channel is down"),
    "a 404 is not a channel: the app is not there at all",
  );
  assertEquals(
    p.dead(),
    true,
    "it is drawn as a fault: the page dims and stops pretending to be usable",
  );
  assertEquals(
    p.clock.nextIn(),
    null,
    "an app that is over is not a channel to retry: nothing is scheduled",
  );

  // AND IT STOPS ASKING: a terminal state that kept re-asking would hammer a route that answers 404 for ever.
  // MUTANT: a retry that fires anyway, from the catch or from a "changed".
  const asked = p.askedFor().length;
  await p.changed();
  p.clock.tick(15000);
  await settle();
  assertEquals(p.askedFor().length, asked, "nothing is asked of an app that is over");
  assertEquals(p.count(), "0", "and the state it last read stays readable under the sentence");
});

Deno.test("the page: a 503 is a channel NOT UP YET — loombot's words, a retry it owns, and the retry re-reads", async () => {
  const p = await runPage();
  app.status = 503;
  app.say = "no player is connected to this app";
  await p.changed();
  await settle();

  // LOOMBOT'S REASON IS PASSED THROUGH rather than replaced by this page's guess: it names the actual cause,
  // and "the app did not answer" does not. MUTANT: a catch that says "channel down" over every failure.
  assertStringIncludes(p.note(), "(no player is connected to this app)");
  assertStringIncludes(p.note(), "the app is not answering", "a 503 is the RETRYABLE half");
  assertStringIncludes(
    p.note(),
    "retrying in 1s",
    "and the sentence says WHEN, so a person need not guess",
  );
  assertEquals(p.dead(), true, "it is a fault while it lasts, and the page says so");
  // AND THE RETRY IS ALREADY WAITING, with nobody pressing anything. MUTANT: the bug this test is for — a
  // page that reports a 503 and then does nothing, which leaves an app that is merely not up yet looking
  // exactly like one that is over.
  assertEquals(p.clock.nextIn(), 1000);

  // TIME PASSES AND THE RETRY ASKS AGAIN — and what it asks is `hello`, a RE-READ, not the click that
  // failed: the state is the truth and one read carries all of it. It is answered with the same 503 here,
  // so this also pins the LADDER: the second failure waits twice as long, so a page cannot hammer loombot
  // into somebody else's outage.
  p.clock.tick(1000);
  await settle();
  assertEquals(p.askedFor().at(-1), "hello", "the retry re-reads the app");
  assertEquals(p.clock.nextIn(), 2000, "and the ladder backs off: the next wait is twice as long");

  // THE APP COMES UP: the retry is what finds out, and any answer takes the fault off the page — the class,
  // the sentence, and the ladder with them.
  app.status = 0;
  app.say = "";
  p.clock.tick(2000);
  await settle();
  assertEquals(p.askedFor().at(-1), "hello", "the second retry re-reads too");
  assertEquals(p.note(), "", "an app that answers is silent: the fault is off the page");
  assertEquals(p.dead(), false);
  assertEquals(p.clock.nextIn(), null, "and nothing is left waiting");
  assertEquals(p.count(), "0", "the state the retry read is what is drawn");
});

Deno.test("the example and its SKILL state the rule once: a decision is a tool with a reply, never a pushed frame", async () => {
  // THE PAGE: no arm keyed on a decision's name — that name is delivered to nobody, so an arm for it
  // could not run, and carrying one is how an example teaches the push by accident.
  const page = await Deno.readTextFile(new URL("src/app.js", LIB));
  assert(
    !/case\s+"raise_(granted|denied)"/.test(page),
    "the page still arms on a pushed decision name",
  );
  // THE SKILL: the artifact the next app is copied from must teach the tally's decision as the tool it
  // is, and must not teach answering it through the generic `send`.
  const skill = await entryText(new URL("../", LIB));
  assert(
    skill.includes('workers.tally.verdict({ outcome: "granted", limit: 25 })'),
    "the SKILL's tool list must teach the tally's decision tool",
  );
  assert(
    !/tally\.send\(\{\s*action/.test(skill),
    "a SKILL paragraph still teaches answering the tally through the generic send",
  );
  assert(
    !skill.includes("raise_granted"),
    "the pushed decision's name is still taught somewhere in the SKILL",
  );
});

Deno.test("the SKILL's page contract is claimed STRONG, and this page is what makes the claim true", async () => {
  // TWO CLAIMS WERE SOFTENED because this page could not back them (card t20261024-125917-c0de): "both
  // examples beside this file obey all of them" became "the board obeys them, the tally does not branch on
  // the status", and "each of the three shipped pages has a test per status" became "three of the four, the
  // tally is the one without". They are pinned HERE, beside the behaviour that makes them true, so the SKILL
  // cannot quietly go back to describing this page as the exception. MUTANT: the claim left soft.
  const skill = await entryText(new URL("../", LIB));
  assert(
    skill.includes("Both examples beside this file obey all"),
    "the SKILL must say both examples obey every rule of the page contract",
  );
  assert(
    skill.includes("EACH of the four shipped pages has"),
    "and that every one of the FOUR shipped pages has a test per status",
  );
  assert(
    skill.includes("`tests/app_tally_page_test.ts`"),
    "this file is one of them: the tally is held to the same per-status test as the other three",
  );
  assert(
    !skill.includes("404/503 split"),
    "the tally is still named as the exception to the 404/503 split",
  );
  assert(
    !skill.includes("the tally is the"),
    "and it is still called the page without the per-status test",
  );
});
