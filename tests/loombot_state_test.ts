// WHAT A SESSION'S STATE IS, AND WHEN A FRAME IS OWED FOR IT (card t20261104-060017-0253).
//
// This file replaced `loombot_notify_test.ts`, and the tests it does NOT have are the point: the GRACE is gone (so
// there is no "a state that heals inside the one second produces nothing"), the interruption decision is gone (so
// there is no "while a turn is in flight nothing is sent") and the episodes are gone (so there is no "two turns
// that end are two notifications"). Every one of those was about DEBOUNCING AN ANNOUNCEMENT, and the announcement
// is now a fact about the present: one control frame per transition, which the panel draws and the relay reads.
// What is here is that function, and the four words it refuses to confuse.
import { assert, assertEquals } from "@std/assert";
import type { WorkerStatus } from "../loom/worker/types.ts";
import {
  bannerWords,
  type Observation,
  SENTENCES,
  SESSION_STATES,
  SessionStates,
  stateOf,
} from "../loombot/state.ts";
import { SESSION_STATES as WIRE_STATES } from "../relay/protocol.ts";

/** One observation, with the two fields a test is not asking about left at rest. */
function seen(o: Partial<Observation> = {}): Observation {
  return { status: "idle", busy: false, stalled: false, ...o } as Observation;
}

Deno.test("the four states are the wire's words too, and each has one sentence", () => {
  // THE RELAY REFUSES A FOURTH WORD BYTE FOR BYTE (`relay/protocol.ts` `decodeStateFrame`), so a word added here
  // and not there is a state the panel never hears and a phone is never told about. Held as one list, in order.
  assertEquals([...SESSION_STATES], ["idle", "parked", "busy", "closed"]);
  assertEquals([...SESSION_STATES], [...WIRE_STATES]);
  // AND ONE SENTENCE EACH, because a banner's body is `<session> - <sentence>`: the ACCOUNT prints it and holds
  // its own copy (`apps/loom-account/src/deliver.ts`), and this table is what that copy is checked against.
  assertEquals(Object.keys(SENTENCES), [...SESSION_STATES]);
  for (const state of SESSION_STATES) assert(SENTENCES[state].length > 0, state);
});

Deno.test("a turn in flight is `busy`, a failed one is `parked`, and a quiet one is `idle`", () => {
  assertEquals(stateOf(seen({ busy: true })), "busy");
  assertEquals(stateOf(seen({ stalled: true })), "parked");
  assertEquals(stateOf(seen({ status: "idle" })), "idle");
  // A SESSION WITH NO WORKER IS `closed`, THE FOURTH WORD (2026-11-04, the owner's decision): the panel draws a
  // session nobody started, so the machine says which state that is - a page inferring it from `open` was the second
  // spelling of one fact.
  assertEquals(stateOf(seen({ status: "closed" })), "closed");
});

Deno.test("the banner's words: idle and parked say them, busy and closed say nothing", () => {
  // THE ONE PLACE THE DECISION IS TAKEN (2026-11-04, the owner's decision on card t20261104-060017-0253): whether an
  // interruption is worth it is a fact about a conversation, so it is decided here and the frame carries the answer by
  // including `notify` or leaving it out. MUTANTS, each fails here: include it for `busy` (a phone buzzing because a
  // turn STARTED); include it for `closed` (buzzing because a row left); return "" instead of undefined (the wire
  // refuses an empty string, so the frame would be dropped rather than sent).
  assertEquals(bannerWords("idle", "s1", "the auth bug"), "the auth bug");
  assertEquals(bannerWords("parked", "s1", "the auth bug"), "the auth bug");
  assertEquals(bannerWords("busy", "s1", "the auth bug"), undefined);
  assertEquals(bannerWords("closed", "s1", "the auth bug"), undefined);
  // A SESSION WITH NO NAME STILL GETS WORDS - its id, which is what its URL carries, because a banner that says
  // nothing is a banner a person cannot place.
  assertEquals(bannerWords("idle", "20261028T040757-3a1c", ""), "20261028T040757-3a1c");
  assertEquals(bannerWords("idle", "s1", "   "), "s1");
  // **ONE BANNER PER TURN** (the owner, 2026-11-09: `idle跳parked就不发`): a move BETWEEN the two states a person
  // acts on is the same news twice. A turn that ends and then parks gets ONE banner - the one on `busy -> idle`;
  // the `parked` that follows carries none. MUTANTS, each fails here: notify on any transition into `idle`/`parked`
  // (two banners a turn); notify on `idle -> parked` only (the same, one turn later).
  assertEquals(bannerWords("parked", "s1", "the auth bug", "idle"), undefined);
  assertEquals(bannerWords("idle", "s1", "the auth bug", "parked"), undefined);
  assertEquals(bannerWords("parked", "s1", "the auth bug", "busy"), "the auth bug");
  assertEquals(bannerWords("idle", "s1", "the auth bug", "busy"), "the auth bug");
  assertEquals(bannerWords("idle", "s1", "the auth bug", "closed"), "the auth bug");
  // AND IT IS CUT HERE, where the copy is chosen, at the wire's own bound.
  assertEquals(bannerWords("idle", "s1", "x".repeat(400))?.length, 160);
});

Deno.test("the busy gate comes FIRST: a stalled session resuming its turn is not `parked`", () => {
  // `stalled` stays true while the turn that RESUMES a failed conversation runs - the notice it reads is still the
  // newest thing in the notices file - so a decider without this precedence says "parked" in the middle of the very
  // turn that is already handling it. MUTANT: swap the two branches and this is the only test that fails.
  assertEquals(stateOf(seen({ stalled: true, busy: true })), "busy");
  // AND THE ROOT'S OWN WORD IS NOT THE STATE: a root that reads `thinking` or `running` with no turn in flight is
  // `idle` here, because the three words are about what a PERSON can do next and the root's word is about a tree.
  for (const word of ["running", "thinking", "waiting", "parked"] as WorkerStatus[]) {
    const at = stateOf(seen({ status: word }));
    assert(at === "idle" || at === "parked", word + " -> " + at);
  }
});

Deno.test("one frame per TRANSITION: the same state twice is one frame, the passage of time is none", () => {
  const states = new SessionStates();
  // THE FIRST OBSERVATION IS A BASELINE: a process that comes up beside ten idle sessions says nothing about ten
  // sessions, and the row's own snapshot is where a reader gets those ten.
  assertEquals(states.step("s1", seen(), 1_000), null, "a baseline is not a transition");
  // NOTHING CHANGED, AND TIME PASSED: this is the test for the deletion of the grace, and for the panel's
  // "waiting for 3m" being drawn locally - a tick that finds the same word owes nobody a frame.
  for (let t = 2_000; t < 60_000; t += 250) {
    assertEquals(states.step("s1", seen(), t), null, "no frame at " + t);
  }
  assertEquals(states.step("s1", seen({ busy: true }), 60_000), {
    session: "s1",
    state: "busy",
    since: 60_000,
  }, "the transition, stamped with the tick that saw it");
  assertEquals(states.step("s1", seen({ busy: true }), 60_250), null);
  // AND BACK AGAIN IS A SECOND FRAME, with its own instant: a turn's two ends are two transitions, which is what
  // replaced the grace's guess about whether the first one would hold.
  assertEquals(states.step("s1", seen(), 61_000), { session: "s1", state: "idle", since: 61_000 });
  // A FAILURE IS ITS OWN TRANSITION, and it is the one a person is owed.
  assertEquals(states.step("s1", seen({ stalled: true }), 62_000), {
    session: "s1",
    state: "parked",
    since: 62_000,
  });
  // THE MAP IS ONE ENTRY PER LIVE SESSION, dropped by the caller when the session is gone.
  assertEquals([...states.ids], ["s1"]);
  states.forget("s1");
  assertEquals([...states.ids], []);
});

Deno.test("a session that closes SAYS SO once, and coming back says so again", () => {
  const states = new SessionStates();
  states.step("s1", seen(), 1_000);
  assertEquals(
    states.snapshot("s1"),
    { state: "idle", since: 1_000 },
    "the row's snapshot, with its instant",
  );
  // CLOSING IS A TRANSITION LIKE ANY OTHER once `closed` is a word: the dot that was idle must go hollow, and the
  // panel learns that the same way it learns everything else - one frame, once.
  assertEquals(states.step("s1", seen({ status: "closed" }), 2_000), {
    session: "s1",
    state: "closed",
    since: 2_000,
  });
  assertEquals(states.snapshot("s1"), { state: "closed", since: 2_000 });
  // AND REOPENING IS A TRANSITION TOO: `closed -> idle` is the change a person watching the row is owed, and it
  // costs one frame - the same frame every other change costs.
  assertEquals(states.step("s1", seen(), 3_000), { session: "s1", state: "idle", since: 3_000 });
  assertEquals(states.snapshot("s1"), { state: "idle", since: 3_000 });
});

Deno.test("two sessions are two accounts: one moving says nothing about the other", () => {
  const states = new SessionStates();
  states.step("a", seen(), 1_000);
  states.step("b", seen({ stalled: true }), 1_000);
  assertEquals(states.step("a", seen({ busy: true }), 2_000), {
    session: "a",
    state: "busy",
    since: 2_000,
  });
  assertEquals(states.step("b", seen({ stalled: true }), 2_000), null, "b has not moved");
  assertEquals(states.snapshot("b"), { state: "parked", since: 1_000 });
});
