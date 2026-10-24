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
  /** An app that answers, or one that does not — the only way a failure reaches a page with no socket. */
  up: true,
  /** The sentence a failing request carries. */
  why: "the app did not answer",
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
  if (!app.up) return Promise.reject(new TypeError(app.why));
  return Promise.resolve(
    new Response(JSON.stringify(answerFor(name, data)), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

/** LET THE PAGE FINISH: one request/answer is a few microtasks, and a test may not assert before they run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 16; i++) await Promise.resolve();
}

// ── the page, started against that app ────────────────────────────────────────────────────────────────
async function runPage() {
  app.state = structuredClone(initial);
  app.asked = [];
  app.decisions = 0;
  app.up = true;
  app.why = "the app did not answer";

  const els = new Map<string, El>();
  const byId = (id: string): El => {
    if (!els.has(id)) els.set(id, fakeEl());
    return els.get(id) as El;
  };
  const docListeners: Record<string, () => void> = {};
  const document = {
    getElementById: byId,
    body: { classList: { add: () => {}, remove: () => {} } },
    addEventListener: (name: string, fn: () => void) => void (docListeners[name] = fn),
  };
  // The page's own inputs, as the HTML ships them: `to` defaults to 25, `why` to whatever is typed.
  byId("to").value = "25";
  byId("why").value = "the report has 23 rows";

  const src = await Deno.readTextFile(new URL("app.js", LIB));
  // THE THREE THINGS THE PAGE IS HANDED, and no more: its document, the ADDRESS it is served at (the
  // one fact the page contract gives it — `location.pathname` IS the app's address), and `fetch`. A
  // page that reaches for a socket, `history` or anything else throws here instead of on a phone.
  new Function("document", "location", "fetch", src)(
    document,
    { pathname: "/a/w/app/tally/" },
    fakeFetch,
  );
  await settle();

  return {
    count: () => byId("count").textContent,
    limit: () => byId("limit").textContent,
    /** THE VERDICT LINE — the whole subject of this file. */
    verdict: () => byId("verdict").textContent,
    note: () => byId("note").textContent,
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

Deno.test("the example and its SKILL state the rule once: a decision is a tool with a reply, never a pushed frame", async () => {
  // THE PAGE: no arm keyed on a decision's name — that name is delivered to nobody, so an arm for it
  // could not run, and carrying one is how an example teaches the push by accident.
  const page = await Deno.readTextFile(new URL("app.js", LIB));
  assert(
    !/case\s+"raise_(granted|denied)"/.test(page),
    "the page still arms on a pushed decision name",
  );
  // THE SKILL: the artifact the next app is copied from must teach the tally's decision as the tool it
  // is, and must not teach answering it through the generic `send`.
  const skill = await Deno.readTextFile(new URL("../SKILL.md", LIB));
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
