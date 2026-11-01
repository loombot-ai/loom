/**
 * THE FIRST LINK OF THE NOTIFICATION CHAIN, AND THE ONE THAT WAS BROKEN (card t20261101-022930-f840, replacing
 * `askWaiting` from card t20261025-042734-8733).
 *
 * `Registry` is where an arrival becomes a fact: `AppLayer.arrived` reaches it the INSTANT a message lands on the
 * session's own queue (`loom/session.ts`, through `InputQueue.onArrive`), `Registry.arrival` answers with it, and
 * `routes.ts`'s tick hands it to `NotifyDecider`, which decides. Every link after the first was tested; the first
 * was tested WRONG, and this file is the replacement - so it starts at an arrival and ends at a decision.
 *
 * **HOW THE OLD TEST PASSED ANYWAY, because it is the shape to refuse.** It built a transcript whose NEWEST
 * entry was the app's report and asserted the predicate was true. No turn produces that: a report ARRIVES AS A
 * MESSAGE THAT STARTS A TURN, so the agent's own entry is appended after it, `transcript.at(-1)` is the agent,
 * and the answer was false every time - measured twice on the owner's machine, two viewer Saves, no
 * notification. Widening the prefix (to `notifications/app/`, which a `saved` needs) was correct and could never
 * help: a predicate false by ORDER is not made true by matching more methods. Both dead ends are recorded where
 * the predicate now lives (`loomd/registry.ts` `arrival`) and in the card.
 *
 * THE TRANSCRIPT IS STILL HERE, AS A WITNESS AND NOT AS AN INPUT: the first test puts the report and the agent's
 * answer in the conversation in the production shape `stored()` makes, and the decision does not change - if a
 * later edit starts reading the conversation again, the case that produced no notification is one assertion away
 * from being red.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { type Arrival, NotifyDecider, type Observation } from "../loomd/notify.ts";
import { stored } from "../loom/worker/agent.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import type { MessageArrival } from "../loom/worker/types.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * A registry with a temp HOME and an index file, and NO session of its own: nothing here needs a provider, a
 * turn or a socket. `arrived` writes one map and `arrival` reads it, and each test feeds the other.
 */
async function aRegistry(): Promise<Registry> {
  const root = await scratchDir("loomd_arrival_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  return new Registry({
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    home,
    // NEVER CALLED: this file starts no session. A throw is what the `SessionOptions` return type accepts, and
    // it says out loud that reaching this would be a bug rather than leaving a plausible-looking provider here
    // for a later reader to believe.
    sessionOptions: () => {
      throw new Error("loomd_arrival_test starts no session");
    },
  });
}

/** The report the owner's own run was about: the viewer's Save, with the receipt it carries. */
const SAVED = { path: "/w/notes.md", added: 3, removed: 1, lines: 12 };

/**
 * An app channel report as the transcript ACTUALLY STORES IT, built by `stored()` - the production function
 * `agent.ts` uses - rather than by hand. That matters: `render` PREPENDS a `[loom] mcp:<name>` header block,
 * so the method name is the SECOND block of the record, and a hand-written fixture with the method first
 * would test a shape a real turn never appends.
 */
function inTranscript(method: string, data: Record<string, unknown>, seq: number): ChatMessage {
  return stored({
    from: "viewer",
    name: "viewer",
    at: 1_700_000_000_000 + seq,
    kind: "output",
    source: "mcp",
    seq,
    blocks: [{ type: "text", text: `${method} ${JSON.stringify(data)}` }],
  });
}

/**
 * The session a transcript belongs to: an id in the registry's map whose root holds `transcript`.
 *
 * A STUB, and deliberately: `Session` is the registry's own row type (an id, a path, the start/stop stamps)
 * and it is local to `loomd/registry.ts`. This test needs the ONE field `stored()` output has to be carried
 * on, and saying so once here beats a `Session` stub that grows every time the row does.
 */
function holding(reg: Registry, transcript: ChatMessage[]): string {
  const sessions = reg.sessions as unknown as Map<string, Record<string, unknown>>;
  sessions.set("s1", { agent: { rollout: { root: { transcript } } } });
  return "s1";
}

/** The tick's observation, from the registry itself - the seam `routes.ts` reads (its `notifyTick`). */
function observed(reg: Registry, id: string, over: Partial<Observation> = {}): Observation {
  return {
    status: "idle",
    busy: false,
    stalled: false,
    arrival: reg.arrival(id),
    ...over,
  };
}

/** An app's report arriving, as the queue hands it over: an `output` from an MCP server, nothing running. */
const report = (at: number, busy = false): MessageArrival => ({
  at,
  from: "viewer",
  kind: "output",
  source: "mcp",
  busy,
});

/**
 * THE MEASURED DEFECT, AS A TEST THAT CANNOT PASS BY ACCIDENT: the owner presses Save in the viewer, the viewer's
 * server pushes `notifications/app/saved`, and the ARRIVAL is a decision at the tick that first sees it - with
 * the agent IDLE (his case).
 */
Deno.test("a viewer save arriving is a decision, with the agent idle", async () => {
  const reg = await aRegistry();
  const id = holding(reg, [
    inTranscript("notifications/app/saved", SAVED, 1),
    // THE AGENT'S OWN ANSWER AFTER IT, in the same conversation: the order that made `at(-1)` answer false.
    { role: "assistant", from: "agent", content: "saved - noted, nothing else changed." },
  ]);

  // NOTHING HAS ARRIVED YET: a conversation holding an old report is not a message arriving, and this is what
  // the tick sees before the push.
  assertEquals(reg.arrival(id), undefined, "no arrival, and none invented out of the transcript");

  // THE ARRIVAL, as the queue reports it: who, what kind, and that nothing was running.
  reg.arrived(id, report(1_700_000_100_000));
  const arrival = reg.arrival(id);
  assert(arrival !== undefined, "the arrival must be a fact the registry keeps");
  assertEquals(arrival.count, 1);
  assertEquals(arrival.at, 1_700_000_100_000);
  assertEquals(arrival.from, "viewer");
  assertEquals(arrival.kind, "output");
  assertEquals(arrival.source, "mcp", "an app's report says which of the agent's things spoke");
  assertEquals(arrival.busy, false);

  // AND IT IS A DECISION AT THE TICK THAT SEES IT, whatever the conversation above looks like.
  const decider = new NotifyDecider();
  assertEquals(decider.step(id, observed(reg, id), 1_700_000_100_250), [
    { session: id, state: "asked" },
  ]);
  // THE TURN THAT THE ARRIVAL STARTED, in flight, changes nothing: the same message is not spoken about twice.
  assertEquals(
    decider.step(id, observed(reg, id, { status: "thinking", busy: true }), 1_700_000_100_500),
    [],
    "one message is one notification",
  );

  // A SECOND MESSAGE IS A SECOND ARRIVAL AND A SECOND DECISION - two things worth being told about - and the
  // count is what makes that possible without a state to leave and re-enter.
  reg.arrived(id, { at: 1_700_000_200_000, from: "kid", kind: "handoff", busy: false });
  assertEquals(reg.arrival(id)?.count, 2);
  assertEquals(
    decider.step(id, observed(reg, id), 1_700_000_200_250),
    [{ session: id, state: "asked" }],
  );
});

/**
 * THE OWNER'S ONE EXCLUSION, AND THE TREE CAN TELL: a message the person typed in the panel arrives as
 * `kind: "input"` from `user` - the queue's own sender, not a guess made from the text - and it is consumed
 * without a word. The very next message, from anybody else, speaks.
 */
Deno.test("a message the person typed is not news, and the sender is how we know", async () => {
  const reg = await aRegistry();
  const id = holding(reg, []);
  const decider = new NotifyDecider();
  reg.arrived(id, { at: 1_700_000_100_000, from: "user", kind: "input", busy: false });
  assertEquals(reg.arrival(id)?.kind, "input");
  assertEquals(
    decider.step(id, observed(reg, id), 1_700_000_100_250),
    [],
    "the person is looking at the page they typed it on",
  );
  // AND IT IS CONSUMED, not saved up: the next tick is quiet too, and the NEXT message is the one that speaks.
  assertEquals(decider.step(id, observed(reg, id), 1_700_000_100_500), []);
  reg.arrived(id, report(1_700_000_200_000));
  assertEquals(decider.step(id, observed(reg, id), 1_700_000_200_250), [
    { session: id, state: "asked" },
  ]);
});

/**
 * THE NOISE CONTROL THAT COSTS NO CLOCK: a message that lands while a turn is in flight says nothing. `busy` is
 * read AT THE ARRIVAL (the session's own `Session.busy`), because the message is what starts the turn - a tick
 * that looked 250ms later would find the agent `thinking` and suppress the message that caused it.
 */
Deno.test("a message arriving while a turn is in flight says nothing", async () => {
  const reg = await aRegistry();
  const id = holding(reg, []);
  const decider = new NotifyDecider();
  reg.arrived(id, report(1_700_000_100_000, true));
  assertEquals(reg.arrival(id)?.busy, true, "the arrival carries what the session was doing");
  assertEquals(decider.step(id, observed(reg, id, { status: "thinking", busy: true }), 0), []);
  // AND IT IS NOT REPLAYED WHEN THE TURN ENDS: that message was the turn's input, and the turn has it.
  assertEquals(decider.step(id, observed(reg, id), 60_000), []);
});

/**
 * A MESSAGE IS NEVER A BASELINE. A state already in force when the decider first looks is one (a loomd that
 * restarts must not wake anybody about a dozen idle sessions); an arrival cannot be, because the count lives in
 * this process and is taken at each arrival - so a number in the observation arrived while the decider was
 * running.
 */
Deno.test("a message that arrives before the first look still speaks", async () => {
  const reg = await aRegistry();
  const id = holding(reg, []);
  const decider = new NotifyDecider();
  reg.arrived(id, report(1_700_000_100_000));
  assertEquals(decider.step(id, observed(reg, id), 1_700_000_100_250), [
    { session: id, state: "asked" },
  ]);
});

/** What an arrival looks like, for everything above: one type, so a reader can see the whole of it. */
const SHAPE: Arrival = {
  count: 1,
  at: 0,
  from: "viewer",
  kind: "output",
  source: "mcp",
  busy: false,
};
Deno.test("an arrival is a count, a sender and the session's own busy - and no transcript", () => {
  assertEquals(Object.keys(SHAPE).sort(), ["at", "busy", "count", "from", "kind", "source"]);
});

removeScratchAtEnd();
