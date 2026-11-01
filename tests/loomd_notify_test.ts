/**
 * THE DECISION LAYER, AS TESTS (card t20261025-042734-8733). This layer is PURE - no clock, no socket, no
 * fetch - so every rule the card names is driven here with a clock of the test's own, and the file needs no
 * server, no subscription and no push service:
 *
 *   the trigger       A MESSAGE THAT ARRIVES notifies, at the tick that first sees it, IF NOTHING WAS RUNNING
 *                     WHEN IT LANDED - the owner's rule of 2026-10-31 (每个消息如果是 idle 或者 parked 就可以
 *                     通知)：every message, and nothing while a turn is in flight. Two things stay quiet by the
 *                     same rule: a message ARRIVING MID-TURN (the noise control, which costs no clock), and a
 *                     message THE PERSON JUST TYPED in the panel. Nothing else wakes anybody either: not a
 *                     finished turn, not an error, not a restart, and everything transient (streaming, busy, a
 *                     closed session, a reconnect's worth of nothing) classifies to none;
 *   the grace         a STATE that heals inside it produces NOTHING - the card's own example, the parked that
 *                     heals in six seconds. An ARRIVAL has no grace, because it has already arrived;
 *   the dedupe        one message is ONE notification however many ticks see it, and a second message is a
 *                     second one; two observations of one state are one episode;
 *   no suppression    who is looking never reaches this layer: a due decision is due whatever any page is
 *                     doing, and the test below drives one sequence twice to assert both runs agree;
 *
 * **THE FIRST TEST HERE USED TO DRIVE `askWaiting`, AND THAT IS WHY THE BUG SURVIVED IT** (card
 * t20261101-022930-f840). A fixture whose NEWEST transcript entry is a report is a shape no real turn
 * produces - the report arrives as a message that starts a turn, and the agent's entry follows it - so the
 * test asserted a predicate that was false on the owner's machine every time, twice, with no notification.
 * `tests/loomd_arrival_test.ts` is where that history now lives; what is driven HERE is an arrival, which is
 * the fact the decision is made from.
 *
 * THE FORMAT'S TWO TESTS ARE DELETED (2026-10-31, commit `4b932fc`), with the formatter they drove:
 * "the format: title loom, subtitle the machine, body session and sentence, tag the session" and "the
 * format carries no transcript content, by construction and by test". Both asserted `formatNotification`,
 * the SELF-HOSTED payload's shape, and that whole path - the machine's own key, its send and its
 * subscription - went with card "push is a loombot account feature". What still has to hold is asserted
 * above (a `Decision` is an id and one state word) and in `tests/loomd_notify_account_test.ts` (the
 * account's body is exactly three fields, none of them transcript).
 */
import { assertEquals } from "@std/assert";
import {
  type Arrival,
  classify,
  GRACE_MS,
  NOTIFY_ON,
  NotifyDecider,
  type NotifyState,
  type Observation,
} from "../loomd/notify.ts";

/** One tick's observation, with the defaults a quiet, idle session has: no message has arrived. */
function obs(over: Partial<Observation> = {}): Observation {
  return {
    status: "idle",
    busy: false,
    stalled: false,
    ...over,
  };
}

/**
 * One ARRIVAL as `Registry` counts it - WHICH one (its own delivery number), when it landed, and whether
 * anything was running at that instant. A test that wants a message to be NEWER than the last one spoken
 * for counts up, which is exactly what the machine's own tally says.
 *
 * THE DEFAULT IS THE OWNER'S CASE: an app's report (`output` from an MCP server), landing while nothing is
 * running. `busy: true` is a message arriving mid-turn, and `kind: "input"` from `user` is the person's own
 * message - the two things that must stay quiet.
 */
function arrival(count: number, over: Partial<Arrival> = {}): Arrival {
  return {
    count,
    at: 1_700_000_000_000,
    from: "viewer",
    kind: "output",
    source: "mcp",
    busy: false,
    ...over,
  };
}

/** The first moment a STATE entered at `entered` is believed: the grace runs from the entry, so the beat
 * that fires is the first one at or after `entered + GRACE_MS`. */
const due = (entered: number): number => entered + GRACE_MS + 500;

/**
 * Drive one session through a sequence of `{at, observation}` beats, answering what fired.
 *
 * `on` is which states may speak, and a test passes it only for the STATE machinery - see
 * `NotifyDecider`'s constructor: the one state `NOTIFY_ON` names is an arrival, so the grace and the episode
 * dedupe could not otherwise be driven at all, and they would be code that only a product change ever runs.
 */
function drive(
  beats: [number, Partial<Observation>][],
  on?: readonly NotifyState[],
): { session: string; state: string }[] {
  const decider = new NotifyDecider(on);
  const fired: { session: string; state: string }[] = [];
  for (const [at, o] of beats) {
    for (const d of decider.step("s1", obs(o), at)) fired.push(d);
  }
  return fired;
}

/**
 * THE ONE TRIGGER (the owner's rule, 2026-10-31; cards t20261031-213512-50fb and t20261101-022930-f840): A
 * MESSAGE THAT ARRIVES, IN A SESSION WHERE NOTHING IS RUNNING, wakes the person at the tick that first sees
 * it - one viewer Save, one notification, no grace.
 */
Deno.test("a message arriving while nothing runs is one notification, at once", () => {
  // THE SAVE THE OWNER MAKES: the agent is IDLE and the report lands (count 1). The first tick that sees it
  // speaks - no grace, because there is nothing left to survive: it arrived.
  assertEquals(drive([[1000, { arrival: arrival(1) }]]), [
    { session: "s1", state: "asked" },
  ]);
  // AND IN A SESSION WHOSE LAST TURN FAILED (`parked`, the owner's other word): the same arrival, the same
  // notification. `busy` is false for both, which is why the rule is stated once and not as two cases.
  assertEquals(
    drive([
      [0, { stalled: true }],
      [1000, { stalled: true, arrival: arrival(1) }],
    ]),
    [{ session: "s1", state: "asked" }],
  );
  // THE DECISION CARRIES THE ONE STATE WORD, and it is the state `NOTIFY_ON` names: `asked`, a message this
  // machine has not spoken about.
  assertEquals([...NOTIFY_ON], ["asked"]);
});

Deno.test("one message is ONE notification, however many ticks see it", () => {
  // THE TICK SEES THE SAME ARRIVAL for as long as the session lives - `Registry`'s count only goes up when
  // another message lands - so the same number must speak once and then stay quiet, however long it holds.
  const decider = new NotifyDecider();
  const fired: unknown[] = [];
  for (let at = 1000; at <= 1000 + GRACE_MS * 3; at += 250) {
    fired.push(...decider.step("s1", obs({ arrival: arrival(1) }), at));
  }
  assertEquals(fired.length, 1, "one message spoke " + fired.length + " times");
});

/**
 * THE TWO THINGS THAT STAY QUIET, and neither of them reads a clock: a message that ARRIVES MID-TURN (the
 * agent is already working on something, so a buzzer adds nothing) and a message the PERSON JUST TYPED (they
 * are looking at the page they typed it on).
 */
Deno.test("a message arriving mid-turn, or one the person typed, says nothing", () => {
  // MID-TURN: `busy` is the arrival's own, read by the session at the instant the message landed.
  assertEquals(
    drive([
      [1000, { status: "thinking", busy: true, arrival: arrival(1, { busy: true }) }],
      [1250, { status: "thinking", busy: true, arrival: arrival(1, { busy: true }) }],
    ]),
    [],
  );
  // AND IT IS CONSUMED, not saved up: when the turn ends and the session goes idle, that message is not
  // replayed - it was the turn's input, and the turn has it.
  assertEquals(
    drive([
      [1000, { status: "thinking", busy: true, arrival: arrival(1, { busy: true }) }],
      [60_000, { status: "idle", busy: false, arrival: arrival(1, { busy: true }) }],
    ]),
    [],
  );
  // THE PERSON'S OWN: `kind: "input"` from `user` - the queue's own sender, which is how the tree tells this
  // apart without reading the text of anything.
  assertEquals(
    drive([[1000, { arrival: arrival(1, { from: "user", kind: "input", source: undefined }) }]]),
    [],
    "notifying somebody about their own sentence is wrong even with the noise ignored",
  );
  // AND THE NEXT MESSAGE, from anybody else, speaks - the person's message did not wedge the session.
  assertEquals(
    drive([
      [1000, { arrival: arrival(1, { from: "user", kind: "input", source: undefined }) }],
      [1250, { arrival: arrival(2) }],
    ]),
    [{ session: "s1", state: "asked" }],
  );
});

Deno.test("a second message is a second notification, and an arrival is never a baseline", () => {
  // TWO SAVES ARE TWO THINGS WORTH BEING TOLD ABOUT: the count goes up, so the dedupe above cannot swallow
  // it. This is what "one notification per episode" became for an event - `count` IS the episode.
  assertEquals(
    drive([
      [1000, { arrival: arrival(1) }],
      [1250, { arrival: arrival(1) }],
      [1500, { arrival: arrival(2) }],
    ]),
    [
      { session: "s1", state: "asked" },
      { session: "s1", state: "asked" },
    ],
  );
  // AND A REPORT IS NEVER A BASELINE. The baseline below exists for STATES - a restart must not wake anybody
  // about a dozen sessions that were already idle - and it must not reach this half: `Registry` counts
  // arrivals from the moment this process starts, so a number in the observation ALREADY arrived while the
  // decider was running. One that lands between a session appearing and its first tick is a report that
  // nobody was told about, and it speaks.
  const first = new NotifyDecider();
  assertEquals(first.step("s1", obs({ arrival: arrival(1) }), 0), [
    { session: "s1", state: "asked" },
  ]);
});

Deno.test("an arrival outranks the state the machine is in", () => {
  // A CONVERSATION THAT IS ALSO PARKED - the last turn failed, and a save landed on top of it. Both are true,
  // and the answer is `asked`: an arrival has just happened and somebody is at the page, which is the more
  // useful sentence of the two. (The state half is `parked`, which does not notify at all today.)
  assertEquals(classify(obs({ stalled: true })), "parked");
  assertEquals(
    drive([
      [0, { stalled: true }],
      [250, { stalled: true, arrival: arrival(1) }],
    ]),
    [{ session: "s1", state: "asked" }],
  );
});

Deno.test("a finished turn produces NO notification, however long it holds", () => {
  // THE TURN ENDED AND THE AGENT SITS IDLE. `classify` still calls this `finished` - the panel draws it and
  // the state is real - so this test is the proof that "classified" and "wakes somebody" are two answers,
  // and that the second one lives in `NOTIFY_ON`.
  assertEquals(classify(obs({ status: "idle", busy: false })), "finished");
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false }],
      [due(1000), { status: "idle", busy: false }],
      [due(1000) + GRACE_MS * 3, { status: "idle", busy: false }],
    ]),
    [],
  );
});

Deno.test("a turn that FAILED produces NO notification - an error is not a park", () => {
  // `stalled` IS THE MACHINE'S ONE WAY OF SAYING "the turn failed and will not retry". It is classified
  // (the row says so) and it changes nobody's phone, because the owner's word for the one event was "the
  // agent has parked and is waiting for you", and an error is what he excluded in the same sentence.
  assertEquals(classify(obs({ status: "idle", stalled: true })), "parked");
  assertEquals(
    drive([
      [0, { status: "idle", busy: true }],
      [1000, { status: "idle", busy: false, stalled: true }],
      [due(1000), { status: "idle", busy: false, stalled: true }],
      [due(1000) + GRACE_MS * 3, { status: "idle", busy: false, stalled: true }],
    ]),
    [],
  );
});

Deno.test("NOTIFY_ON is one word, and this is the line that would change the product", () => {
  // ONE CONSTANT, ONE ASSERTION: if the owner means a finished turn after all, that constant is the only
  // edit - and this test is what makes it a deliberate act with a red line, not a drift.
  assertEquals([...NOTIFY_ON], ["asked"]);
});

Deno.test("nothing transient notifies - streaming, busy, a closed session, a reconnect", () => {
  const decider = new NotifyDecider();
  // A LONG TURN, observed the way the tick observes it - every 250ms, streaming the whole way -
  // then a reconnect's worth of nothing at all. Nothing here arrived, and none of it is a state.
  const beats: Partial<Observation>[] = [];
  for (let i = 0; i < 40; i++) {
    beats.push({ status: i % 2 ? "running" : "thinking", busy: true });
  }
  beats.push({ status: "closed" });
  beats.push({ status: "closed" });
  for (let i = 0; i < beats.length; i++) {
    assertEquals(decider.step("s1", obs(beats[i]), i * 250), [], "beat " + i + " fired");
  }
});

Deno.test("the grace: a state that heals inside it produces nothing", () => {
  // THE CARD'S OWN EXAMPLE: the parked that heals in six seconds. The grace is 6.5s, so at every tick
  // before the heal the episode is too young, and at the heal it is gone - nothing, ever. DRIVEN OVER
  // `parked` because it is that example's own state, and the machinery is the one a wider `NOTIFY_ON` would
  // use (see `drive`).
  assertEquals(
    drive(
      [
        [0, { stalled: true }],
        [1000, { stalled: true }],
        [3000, { stalled: true }],
        [5000, { stalled: true }],
        [6000, {}], // healed inside the grace
        [GRACE_MS + 5000, {}],
      ],
      ["parked"],
    ),
    [],
  );
  // AND A STATE THAT HOLDS is believed exactly when the grace is out - not before. (The session is seen
  // quiet first, so the state is ENTERED rather than born into: the baseline test below covers the one that
  // was already true when the decider first looked.)
  assertEquals(
    drive(
      [
        [0, { status: "thinking", busy: true }],
        [1000, { stalled: true }],
        [1000 + GRACE_MS - 250, { stalled: true }],
        [1000 + GRACE_MS, { stalled: true }],
      ],
      ["parked"],
    ),
    [{ session: "s1", state: "parked" }],
  );
});

Deno.test("the dedupe: one park is ONE notification, and a second park is another", () => {
  // THE SAME STATE, OBSERVED AGAIN AND AGAIN - one state frame, then another, then another: one
  // episode, one notification, however long the state holds. This is the card's "the same park does not
  // notify twice", and it is the whole of the promise a person needs to be able to keep the feature on.
  const decider = new NotifyDecider(["parked"]);
  const fired: unknown[] = [];
  // SEEN QUIET FIRST, so the state is entered (not the baseline the next test drives): every beat from the
  // entry to long past the grace is the same episode.
  fired.push(...decider.step("s1", obs({ busy: true }), 0));
  for (let at = 1000; at <= 1000 + GRACE_MS * 3; at += 250) {
    fired.push(...decider.step("s1", obs({ stalled: true }), at));
  }
  assertEquals(fired.length, 1, "one episode spoke " + fired.length + " times");
  // AND A PARK THAT IS CLEARED AND HAPPENS AGAIN IS A NEW EPISODE: two failures are two things worth being
  // told about, which is what "a second park notifies again" means - the agent parked twice.
  assertEquals(
    drive(
      [
        [0, { status: "thinking", busy: true }],
        [1000, { stalled: true }],
        [due(1000), { stalled: true }], // the first park: spoken
        [due(1000) + 500, {}], // healed, and the state is left
        [due(1000) + 1000, { stalled: true }], // a second park begins: a new episode
        [due(1000) + 1000 + GRACE_MS + 500, { stalled: true }],
      ],
      ["parked"],
    ),
    [
      { session: "s1", state: "parked" },
      { session: "s1", state: "parked" },
    ],
  );
});

Deno.test("there is no quiet rule left: a due decision is due, whatever any page is doing", () => {
  // THE RULE THAT WAS HERE IS GONE (card t20261028-041748-2963), and this test is its tombstone: an observation
  // has no field a page's report could reach it through, so a decider cannot be made silent by one. The
  // suppression the card kept lives in the service worker, which is the half that can see a client.
  //
  // WHAT THAT MEANS FOR THIS FILE, asserted rather than argued: two identical runs of observations - the second of
  // which is followed by a moment a person was certainly looking at the page - produce the SAME decision, because
  // nothing about who is looking reaches here at all.
  const beats: [number, Partial<Observation>][] = [
    [0, { status: "thinking", busy: true }],
    [1000, { arrival: arrival(1) }],
    [1250, { arrival: arrival(1) }],
  ];
  const first = drive(beats);
  const second = drive(beats);
  assertEquals(first, [{ session: "s1", state: "asked" }]);
  assertEquals(second, first);
  // AND THE INTERFACE HAS NO PAGE-FED FIELD: a key called `watched` (or anything like it) can only be added here
  // together with a test that says the notification was withheld, which is the change this tombstone forbids
  // silently. The observation this file builds carries exactly the machine's own facts - and the arrival is one
  // of them, counted by the machine at the push.
  assertEquals(Object.keys(obs()).sort(), ["busy", "stalled", "status"]);
});

Deno.test("a state already in force when first seen is a baseline, not a transition", () => {
  // A LOOMD THAT HAS JUST RESTARTED: the sessions it loads may already be parked, and waking the person about
  // every one of them would teach them to turn this off. This is the card's third exclusion, "not a restart",
  // asserted rather than promised. (Over `parked` - see `drive` - and the ARRIVAL half deliberately has no
  // such rule: see the second test above.)
  const decider = new NotifyDecider(["parked"]);
  assertEquals(decider.step("s1", obs({ stalled: true }), 0), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 2), []);
  // LEAVING AND RE-ENTERING IS STILL A TRANSITION the person can be told about.
  assertEquals(decider.step("s1", obs(), GRACE_MS * 2 + 250), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 2 + 500), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 3 + 500), [
    { session: "s1", state: "parked" },
  ]);
});

// THE TWO FORMAT TESTS AND THE `shapes` MAP STOOD HERE AND ARE DELETED (2026-10-31, commit `4b932fc`): they drove
// `formatNotification` and `NotificationBody`, the SELF-HOSTED payload's formatter and shape, and that path - the
// machine's own key, its send and its subscription - is deleted with card "push is a loombot account feature".
// Nothing above loses its subject: the decision's shape is asserted by `classify`'s tests, and the account's body
// by `tests/loomd_notify_account_test.ts`.
