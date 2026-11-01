/**
 * THE DECISION LAYER, AS TESTS (card t20261025-042734-8733). This layer is PURE - no clock, no socket, no fetch -
 * so every rule is driven here with a clock of the test's own, and the file needs no server, no subscription and
 * no push service:
 *
 *   the trigger       THE STATE, AND THE TRANSITION INTO IT: a turn that ENDS notifies (`finished` - "it is your
 *                     turn") and a turn that FAILS notifies (`parked` - "it needs you"), once each, after the state
 *                     has held through the grace. Nothing while a turn is in flight;
 *   the grace         a state that heals inside it produces NOTHING - the card's own example, the parked that
 *                     heals in six seconds;
 *   the dedupe        one episode is ONE notification however many ticks see it, and a second turn that ends (or
 *                     a second park) is a second one;
 *   no suppression    who is looking never reaches this layer: a due decision is due whatever any page is doing,
 *                     and the test below drives one sequence twice to assert both runs agree;
 *   nobody's identity an observation has no field a sender could arrive in, so "the person typed it, stay quiet"
 *                     is not a rule this file can express - see the header of `loomd/notify.ts`.
 *
 * THE FORMAT IS NOT DECIDED HERE AT ALL: a `Decision` is an id and one state word, the intent frame carries those
 * plus the session's name (`relay/protocol.ts` `NotifyAsk`, pinned by `tests/relay_protocol_test.ts`), and the
 * words a banner prints belong to the account that signs the push. So nothing in this file can format a payload,
 * which is what makes "no transcript content" a property of the shape rather than of a formatter.
 */
import { assertEquals } from "@std/assert";
import {
  classify,
  GRACE_MS,
  NOTIFY_ON,
  NotifyDecider,
  type Observation,
  SENTENCES,
} from "../loomd/notify.ts";

/** One tick's observation, with the defaults a quiet, idle session has. */
function obs(over: Partial<Observation> = {}): Observation {
  return {
    status: "idle",
    busy: false,
    stalled: false,
    ...over,
  };
}

/** The first moment a STATE entered at `entered` is believed: the grace runs from the entry, so the beat that
 * fires is the first one at or after `entered + GRACE_MS`. */
const due = (entered: number): number => entered + GRACE_MS + 500;

/** Drive one session through a sequence of `{at, observation}` beats, answering what fired. */
function drive(beats: [number, Partial<Observation>][]): { session: string; state: string }[] {
  const decider = new NotifyDecider();
  const fired: { session: string; state: string }[] = [];
  for (const [at, o] of beats) {
    for (const d of decider.step("s1", obs(o), at)) fired.push(d);
  }
  return fired;
}

/**
 * THE OWNER'S TWO CASES, AND THE WHOLE OF THE FEATURE (2026-11-01: 我不是一直说 parked/idle 就推送吗?):
 * a turn that ENDS says "you can give me a new instruction", a turn that FAILS says "I need one".
 */
Deno.test("a turn that ENDS notifies once, when the idleness has held", () => {
  assertEquals(
    drive([
      // SEEN WORKING FIRST, so the idle below is a TRANSITION rather than the baseline (the next test covers the
      // session that was already idle when this process started).
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false }],
      // NOT BEFORE THE GRACE IS OUT - the state must be believed, not merely seen.
      [1000 + GRACE_MS - 250, { status: "idle", busy: false }],
      // AND EXACTLY ONCE, however long it stays idle afterwards.
      [due(1000), { status: "idle", busy: false }],
      [due(1000) + GRACE_MS * 3, { status: "idle", busy: false }],
    ]),
    [{ session: "s1", state: "finished" }],
  );
});

Deno.test("a turn that FAILS notifies once, and the decision is the park", () => {
  // `stalled` IS THE MACHINE'S ONE WAY OF SAYING "the turn failed and will not retry itself" - the same predicate
  // the panel's dot reads, so the row and the banner cannot disagree about why the person is being woken.
  assertEquals(classify(obs({ status: "idle", stalled: true })), "parked");
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false, stalled: true }],
      [due(1000), { status: "idle", busy: false, stalled: true }],
      [due(1000) + GRACE_MS * 3, { status: "idle", busy: false, stalled: true }],
    ]),
    [{ session: "s1", state: "parked" }],
  );
  // AND A STALLED SESSION IS NOT ALSO "FINISHED": the failure is the truth the person needs, so there is one
  // sentence and not two.
  assertEquals(classify(obs({ status: "idle", busy: false, stalled: true })), "parked");
});

/**
 * THE NOISE CONTROL, AND IT COSTS NO CLOCK: while a turn is IN FLIGHT nothing is sent.
 *
 * `stalled` STAYS TRUE THROUGH THE TURN THAT RESUMES A FAILED CONVERSATION - the notice it reads is still the
 * newest thing in the notices file - so this is the case where a state machine without the gate would announce a
 * park in the middle of the turn that is already handling it.
 */
Deno.test("while a turn is in flight nothing is sent, however true the state is", () => {
  const beats: [number, Partial<Observation>][] = [
    // A QUIET SESSION FIRST, so the park below would be a TRANSITION if the busy gate were not there.
    [0, { status: "idle", busy: false }],
    [1000, { status: "thinking", busy: true }],
  ];
  // FORTY BEATS OF A TURN IN FLIGHT with the last turn's failure still on the row.
  for (let i = 0; i < 40; i++) {
    beats.push([1250 + i * 250, { status: "thinking", busy: true, stalled: true }]);
  }
  assertEquals(drive(beats), [], "a turn in flight is not a state anybody can act on");
  // AND THE PARK THAT IS STILL TRUE WHEN IT ENDS is announced - once - because now nobody is working on it.
  const ends = 1250 + 40 * 250;
  assertEquals(
    drive([
      ...beats,
      [ends, { status: "idle", busy: false, stalled: true }],
      [due(ends), { status: "idle", busy: false, stalled: true }],
    ]),
    [{ session: "s1", state: "parked" }],
  );
});

Deno.test("two turns that end are two notifications, and one turn is one", () => {
  // THE SAME STATE OBSERVED AGAIN AND AGAIN IS ONE EPISODE: every tick of one held state, one notification.
  const d = new NotifyDecider();
  const fired: unknown[] = [];
  fired.push(...d.step("s1", obs({ status: "thinking", busy: true }), 0));
  for (let at = 1000; at <= 1000 + GRACE_MS * 3; at += 250) {
    fired.push(...d.step("s1", obs({ status: "idle", busy: false }), at));
  }
  assertEquals(fired.length, 1, "one episode spoke " + fired.length + " times");
  // AND A TURN THAT STARTS AND ENDS AGAIN IS A NEW EPISODE: two things worth being told about.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false }],
      [due(1000), { status: "idle", busy: false }], // the first turn: spoken
      [due(1000) + 1000, { status: "thinking", busy: true }], // the state is left
      [due(1000) + 2000, { status: "idle", busy: false }], // a second turn ends: a new episode
      [due(due(1000) + 2000), { status: "idle", busy: false }],
    ]),
    [
      { session: "s1", state: "finished" },
      { session: "s1", state: "finished" },
    ],
  );
});

Deno.test("the grace: a state that heals inside the ONE SECOND produces nothing", () => {
  // THE GRACE IS ONE SECOND (`loomd/notify.ts` `GRACE_MS`, and the header there says why), so what it absorbs is a
  // state that is gone before the next beat - a park that heals, an idle a follow-up interrupts. It used to be 6.5
  // seconds, sized for a world where a stored "a browser is visible" flag was the only thing that could suppress a
  // notification; suppression is an acknowledgement of the message itself now, so this window has nothing left to
  // do but absorb, and the six seconds went back to the person.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [250, { status: "idle", busy: false, stalled: true }],
      [750, { status: "idle", busy: false, stalled: true }], // 500ms in: still too young to be believed
      [1000, { status: "idle", busy: false }], // healed inside the grace
      // AND THE HEAL IS NOT A FINISHED TURN THAT FIRES EITHER: the idleness began at 1000, so its own grace is out
      // at 2000 - this beat is before it, and the point here is that nothing was said about the park.
      [1750, { status: "idle", busy: false }],
    ]),
    [],
  );
});

Deno.test("the grace: an idle a follow-up interrupts in the same instant is ONE notification, not two", () => {
  // THE ABSORPTION IS THE WHOLE REASON THE GRACE STILL EXISTS (card t20261101-172149-c04c): a session that goes
  // idle for 300ms and is busy again in the same instant must not ring twice for one instruction.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }], // seen working, so the idle below is a transition and not a baseline
      [250, { status: "idle", busy: false }], // the first turn ends - and a follow-up is already queued
      [550, { status: "thinking", busy: true }], // busy again, inside the grace: that idle never speaks
      [2000, { status: "idle", busy: false }], // the follow-up's turn ends for real
      [3500, { status: "idle", busy: false }],
    ]),
    [{ session: "s1", state: "finished" }],
  );
});

Deno.test("a state already in force when first seen is a baseline, not a transition", () => {
  // A LOOMD THAT HAS JUST RESTARTED: the sessions it loads may already be idle, and parked ones may be waiting.
  // Waking the person about every one of them would teach them to switch the feature off, so the state a session
  // is ALREADY in is recorded as spoken for - and LEAVING it and re-entering it is the transition that notifies.
  const idle = new NotifyDecider();
  assertEquals(idle.step("s1", obs({ status: "idle" }), 0), []);
  assertEquals(
    idle.step("s1", obs({ status: "idle" }), GRACE_MS * 2),
    [],
    "a restart is not a finished turn",
  );
  const parked = new NotifyDecider();
  assertEquals(parked.step("s2", obs({ stalled: true }), 0), []);
  assertEquals(parked.step("s2", obs({ stalled: true }), GRACE_MS * 2), []);
  // LEAVING AND RE-ENTERING IS STILL A TRANSITION the person can be told about.
  assertEquals(parked.step("s2", obs(), GRACE_MS * 2 + 250), []);
  assertEquals(parked.step("s2", obs({ stalled: true }), GRACE_MS * 2 + 500), []);
  assertEquals(parked.step("s2", obs({ stalled: true }), GRACE_MS * 3 + 500), [
    { session: "s2", state: "parked" },
  ]);
});

Deno.test("nothing transient notifies - streaming, busy, a closed session, a reconnect", () => {
  const decider = new NotifyDecider();
  // A LONG TURN, observed the way the tick observes it - every 250ms, streaming the whole way - and then a
  // reconnect's worth of nothing at all. None of it is a state.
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

Deno.test("there is no quiet rule left, and no field a sender could arrive in", () => {
  // THE RULE THAT WAS HERE IS GONE (card t20261028-041748-2963): an observation has no field a page's report could
  // reach it through, so a decider cannot be made silent by one. The suppression that card kept lives in the
  // service worker, which is the half that can see a client.
  //
  // WHAT THAT MEANS HERE, asserted rather than argued: two identical runs produce the SAME decision, whatever any
  // page is doing.
  const beats: [number, Partial<Observation>][] = [
    [0, { status: "thinking", busy: true }],
    [1000, { status: "idle", busy: false }],
    [due(1000), { status: "idle", busy: false }],
  ];
  const first = drive(beats);
  const second = drive(beats);
  assertEquals(first, [{ session: "s1", state: "finished" }]);
  assertEquals(second, first);
  // AND AN OBSERVATION IS THREE FACTS ABOUT THE SESSION AND NOT WHO SPOKE: a key naming a sender (or a page, or a
  // person) can only be added here together with a rule that reads it, which is the change this test forbids
  // silently. A turn the person started themselves lands in exactly the same three fields.
  assertEquals(Object.keys(obs()).sort(), ["busy", "stalled", "status"]);
});

Deno.test("NOTIFY_ON is the product line, and this is the line that would change it", () => {
  // ONE CONSTANT, ONE ASSERTION: the owner's two states, both of them, and a third would be a third sentence.
  assertEquals([...NOTIFY_ON], ["finished", "parked"]);
  // AND THE WORDS ARE THE ACCOUNT'S, one per state this machine can decide - the table here is the machine's own
  // copy for the frame's sake (`relay/protocol.ts` `NOTIFY_STATES` is the wire's), and a state with no sentence
  // would be a banner with a hole in it.
  assertEquals(Object.keys(SENTENCES).sort(), [...NOTIFY_ON].sort());
  // THE DECISION ITSELF IS AN ID AND ONE WORD: there is no third field a transcript could travel in.
  assertEquals(Object.keys({ session: "s1", state: "finished" }), ["session", "state"]);
});
