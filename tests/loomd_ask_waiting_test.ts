/**
 * WHAT COUNTS AS AN APP'S ASK, AND THE CHAIN IT FEEDS (card t20261025-042734-8733).
 *
 * `Registry.askWaiting` is the FIRST link of the notification chain: `routes.ts`'s tick reads it into an
 * `Observation`, `notify.ts` classifies that into a state, the decider opens an episode and speaks after
 * the grace, and the service worker (or the push service) is the last hop. Every link AFTER the first was
 * tested; the first was not, and it is the one that was wrong: it matched `notifications/app/event`, a
 * viewer SAVE sends `notifications/app/saved`, so the chain stopped at link one and nobody was told. A
 * test of the decider could not have seen that, which is why these two start at a transcript and end at a
 * decision.
 *
 * THE TWO CASES ARE THE TWO ANSWERS TO "has anybody answered it?": a report that is the NEWEST thing in
 * the conversation (an ask, so it must reach a decision) and the same report with the agent's own turn
 * after it (answered, so nothing may fire).
 *
 * THE PREDICATE IS PROVISIONAL AND WIDE ON PURPOSE - any `notifications/app/*` counts today, because the
 * pipe has to be proved end to end before anybody narrows it to "a report asking the person something".
 * `loomd/registry.ts` carries the reasoning and the way back; when it narrows, case ONE is the test that
 * changes (to a named method) and case TWO must not.
 */
import { assert, assertEquals } from "@std/assert";
import { join } from "@std/path";
import { Registry } from "../loomd/registry.ts";
import { classify, GRACE_MS, NOTIFY_ON, NotifyDecider, type Observation } from "../loomd/notify.ts";
import { stored } from "../loom/worker/agent.ts";
import type { ChatMessage } from "../loom/providers/types.ts";
import { removeScratchAtEnd, scratchDir } from "./fixtures/scratch.ts";

/**
 * A registry with a temp HOME and an index file, and NO session of its own: nothing here needs a provider,
 * a turn or a socket. `askWaiting` reads one field of one session, and `holding` below puts exactly that
 * field there.
 */
async function aRegistry(): Promise<Registry> {
  const root = await scratchDir("loomd_ask_waiting_");
  const home = join(root, "home");
  await Deno.mkdir(home, { recursive: true });
  return new Registry({
    indexFile: join(home, ".loom", "loomd", "sessions.json"),
    home,
    // NEVER CALLED: this file starts no session (`holding` is the whole of the rig). A throw is what the
    // `SessionOptions` return type accepts, and it says out loud that reaching this would be a bug rather
    // than leaving a plausible-looking provider here for a later reader to believe.
    sessionOptions: () => {
      throw new Error("loomd_ask_waiting_test starts no session");
    },
  });
}

/**
 * An app channel report as the transcript ACTUALLY STORES IT, built by `stored()` - the production
 * function `agent.ts` uses - rather than by hand. That matters: `render` PREPENDS a `[loom] mcp:<name>`
 * header block, so the method name is the SECOND block of the record, and a hand-written fixture with the
 * method first would test a shape a real turn never appends.
 */
function appReport(method: string, data: Record<string, unknown>, seq: number): ChatMessage {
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

/** The report the owner's own run was about: the viewer's Save, with the receipt it carries. */
const SAVED = { path: "/w/notes.md", added: 3, removed: 1, lines: 12 };

/**
 * The session `askWaiting` reads, holding `transcript` as its conversation.
 *
 * A STUB, and deliberately: the predicate's whole input is `sessions.get(id).agent.rollout.root.transcript`
 * (`loomd/registry.ts`), so a real session would add a provider, a turn and a socket without adding one
 * fact this test is about - and the transcript itself is production-shaped, above.
 */
function holding(reg: Registry, transcript: ChatMessage[]): string {
  // THE MAP IS WHAT IS CAST, not the value: `Session` is the registry's own row type (an id, a path, the
  // start/stop stamps) and it is local to `loomd/registry.ts`. This test needs the ONE field the predicate
  // reads off it, and saying so once here beats a `Session` stub that has to grow every time the row does.
  const sessions = reg.sessions as unknown as Map<string, Record<string, unknown>>;
  sessions.set("s1", { agent: { rollout: { root: { transcript } } } });
  return "s1";
}

/** The tick's observation, from the predicate itself - the seam `routes.ts` reads. */
function observed(askWaiting: boolean): Observation {
  return { status: "idle", busy: false, stalled: false, askWaiting };
}

/**
 * THE MEASURED DEFECT: the owner pressed Save in the viewer while away. The app reported
 * `notifications/app/saved`, the turn ended without an answer, and no notification arrived - because the
 * predicate only knew `.../event`. A save IS an app report, so the chain must run: `askWaiting` true, the
 * state `asked`, and a decision once the grace is out.
 */
Deno.test("a SAVED report, unanswered, is an ask and produces a notify decision", async () => {
  const reg = await aRegistry();
  const id = holding(reg, [appReport("notifications/app/saved", SAVED, 1)]);

  assert(reg.askWaiting(id), "a `saved` report IS an app report: askWaiting must not answer false");

  // LINK TWO, the tick's observation and the taxonomy: this is "a decision is waiting", not `finished`.
  const o = observed(reg.askWaiting(id));
  assertEquals(classify(o), "asked");
  // And `asked` is the one state the owner alerts on - which is what makes reaching it worth anything.
  assertEquals([...NOTIFY_ON], ["asked"]);

  const decider = new NotifyDecider();
  // THE TURN IN FLIGHT when the report landed: no state, nothing opens - a report is an ask once it is the
  // newest thing AND nothing is producing.
  assertEquals(
    decider.step(id, { ...o, status: "thinking", busy: true, askWaiting: false }, 1_000),
    [],
  );
  // Then the turn ends with the report as the newest thing: an episode opens, and nothing is due until the
  // grace has been survived.
  const at = 2_000;
  assertEquals(decider.step(id, o, at), [], "the grace has not run out yet");
  assertEquals(decider.step(id, o, at + GRACE_MS - 250), [], "still inside the grace");
  assertEquals(
    decider.step(id, o, at + GRACE_MS),
    [{ session: id, state: "asked" }],
    "a saved report held through the grace must produce a notify decision",
  );
  // ONE notification per episode: a later tick is not a second wake-up.
  assertEquals(decider.step(id, o, at + GRACE_MS + 500), []);
});

/**
 * AND THE OTHER ANSWER: the agent answered. The report is still in the conversation, one entry above the
 * agent's own turn, and it is not an ask any more - the conversation's newest thing is the agent, so the
 * session is `finished` (which does not notify), not `asked`.
 *
 * This is the case a "does any report appear in this transcript" predicate gets wrong, and it is the reason
 * the predicate reads the LAST entry: the app reported, the agent answered, and only the first of those
 * was a question.
 */
Deno.test("the agent's own turn after the report is not an ask: nothing may fire", async () => {
  const reg = await aRegistry();
  const id = holding(reg, [
    appReport("notifications/app/saved", SAVED, 1),
    { role: "assistant", from: "agent", content: "saved - noted, nothing else changed." },
  ]);

  assertEquals(
    reg.askWaiting(id),
    false,
    "the report was ANSWERED: the newest thing in the conversation is the agent's own turn",
  );

  const o = observed(reg.askWaiting(id));
  assertEquals(
    classify(o),
    "finished",
    "an idle session whose newest thing is the agent's own turn is `finished`",
  );

  const decider = new NotifyDecider();
  decider.step(id, { ...o, status: "thinking", busy: true }, 1_000);
  assertEquals(decider.step(id, o, 2_000), []);
  assertEquals(
    decider.step(id, o, 2_000 + GRACE_MS + 1_000),
    [],
    "a finished turn is not one of the states the owner alerts on",
  );
});

removeScratchAtEnd();
