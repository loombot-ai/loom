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
  isTurn,
  type Observation,
  SENTENCES,
  SESSION_STATES,
  SessionStates,
  stateOf,
} from "../loombot/state.ts";
import { SESSION_STATES as WIRE_STATES } from "../relay/protocol.ts";

/** One observation, with the two fields a test is not asking about left at rest. */
function seen(o: Partial<Observation> = {}): Observation {
  return { status: "idle", stalled: false, ...o } as Observation;
}

Deno.test("the four states are the wire's words too, and each has one sentence", () => {
  // THE RELAY REFUSES A FOURTH WORD BYTE FOR BYTE (`relay/protocol.ts` `decodeStateFrame`), so a word added here
  // and not there is a state the panel never hears and a phone is never told about. Held as one list, in order.
  // THE ROOT WORKER'S OWN WORDS, `busy` NOT AMONG THEM (the owner, 2026-11-28: "show the server's word, delete both
  // foldings"). `thinking` and `running` are two answers and the wire carries both; a list that folded them is what
  // made a thinking session say `running` on every page.
  assertEquals([...SESSION_STATES], ["idle", "parked", "thinking", "running", "waiting", "closed"]);
  assertEquals([...SESSION_STATES], [...WIRE_STATES]);
  // AND ONE SENTENCE EACH, because a banner's BODY is that sentence now (2026-11-12): the machine sends it
  // (`bannerWords`) and the account prints what it is given, instead of holding its own copy and using it for every
  // state - which is how a `parked` banner came to say "A turn finished".
  assertEquals(Object.keys(SENTENCES), [...SESSION_STATES]);
  for (const state of SESSION_STATES) assert(SENTENCES[state].length > 0, state);
});

Deno.test("the word is the root's own: thinking and running are two answers, a stall is parked, a quiet one is idle", () => {
  // **THE TWO THAT USED TO COLLAPSE** (the owner, 2026-11-28). `loom/worker/worker.ts` derives `thinking` when the
  // only thing outstanding is the model and `running` otherwise; this function used to fold both into `busy`, and the
  // page folded that into `running` again. MUTANT, confirmed red: `if (o.status === "thinking") return "running"` -
  // the defect, in one line - and the first assertion goes.
  assertEquals(stateOf(seen({ status: "thinking" })), "thinking");
  assertEquals(stateOf(seen({ status: "running" })), "running");
  // AND A ROOT IN ITS OWN WAIT IS ITS OWN WORD: not working, not stopped, and it can be woken.
  assertEquals(stateOf(seen({ status: "waiting" })), "waiting");
  assertEquals(stateOf(seen({ stalled: true })), "parked");
  assertEquals(stateOf(seen({ status: "idle" })), "idle");
  // A TERMINAL ROOT IS A SESSION WITH NO AGENT, which is the one word for it.
  assertEquals(stateOf(seen({ status: "stopped" })), "closed");
  assertEquals(stateOf(seen({ status: "failed" })), "closed");
  // A SESSION WITH NO WORKER IS `closed`, THE FOURTH WORD (2026-11-04, the owner's decision): the panel draws a
  // session nobody started, so the machine says which state that is - a page inferring it from `open` was the second
  // spelling of one fact.
  assertEquals(stateOf(seen({ status: "closed" })), "closed");
});

Deno.test("the banner's words: idle and parked say them, a turn in flight and closed say nothing", () => {
  // THE ONE PLACE THE DECISION IS TAKEN (2026-11-04, the owner's decision on card t20261104-060017-0253): whether an
  // interruption is worth it is a fact about a conversation, so it is decided here and the frame carries the answer by
  // including `notify` or leaving it out. MUTANTS, each fails here: include it for a turn in flight (a phone buzzing because a
  // turn STARTED); include it for `closed` (buzzing because a row left); return a banner whose title is "" (the wire
  // refuses an empty string, so the frame would be dropped rather than sent).
  //
  // AND THE BANNER IS TWO STRINGS SINCE 2026-11-12 (the owner: `notify 里装的是什么？不是应该是notify的内容吗？`). The TITLE
  // names the session; the BODY is what happened, from `SENTENCES`. The edge used to print the body from one constant
  // of its own - it may not read the state word - so `thinking -> parked`, the machine stopped until somebody answers,
  // arrived on a lock screen saying "A turn finished". TWO MUTANTS ARE THE WHOLE OF THIS TEST: make the body a
  // constant (`body: SENTENCES.idle` for every state) and the `parked` assertion goes red; drop the title
  // (`title: ""`, or return only the body) and the `idle` one does.
  //
  // AND THE STATE IT CAME FROM IS A REQUIRED ARGUMENT (`bannerWords` takes `was`), so every line below names one:
  // `thinking -> idle` and `thinking -> parked` are the only two transitions that ask for words, because they are the only
  // two where a turn was running and now is not.
  assertEquals(bannerWords("idle", "s1", "the auth bug", "thinking"), {
    title: "the auth bug",
    body: "a turn finished",
  });
  assertEquals(bannerWords("parked", "s1", "the auth bug", "thinking"), {
    title: "the auth bug",
    body: "it waits for input",
  });
  assertEquals(bannerWords("running", "s1", "the auth bug", "idle"), undefined);
  assertEquals(bannerWords("closed", "s1", "the auth bug", "thinking"), undefined);
  // A SESSION WITH NO NAME STILL GETS WORDS - its id, which is what its URL carries, because a banner that says
  // nothing is a banner a person cannot place.
  assertEquals(bannerWords("idle", "20261028T040757-3a1c", "", "thinking"), {
    title: "20261028T040757-3a1c",
    body: "a turn finished",
  });
  assertEquals(bannerWords("idle", "s1", "   ", "thinking"), {
    title: "s1",
    body: "a turn finished",
  });
  // **ONE BANNER PER TURN** (the owner, 2026-11-09: `idle跳parked就不发`): a move BETWEEN the two states a person
  // acts on is the same news twice. A turn that ends and then parks gets ONE banner - the one on `thinking -> idle`;
  // the `parked` that follows carries none. MUTANTS, each fails here: notify on any transition into `idle`/`parked`
  // (two banners a turn); notify on `idle -> parked` only (the same, one turn later).
  assertEquals(bannerWords("parked", "s1", "the auth bug", "idle"), undefined);
  assertEquals(bannerWords("idle", "s1", "the auth bug", "parked"), undefined);
  assertEquals(bannerWords("parked", "s1", "the auth bug", "thinking")?.title, "the auth bug");
  assertEquals(bannerWords("idle", "s1", "the auth bug", "thinking")?.title, "the auth bug");
  // **A BANNER ANNOUNCES A TRANSITION, SO THE STATE IT CAME FROM HAS TO HAVE HAD A TURN IN IT** (the owner,
  // 2026-11-12: `loombot启动的时候会推送a turn finished`). a turn in flight is the only state a banner may follow (`isTurn`). `undefined` is a
  // state seen for the FIRST time (nothing was observed to finish) and `closed` is a session being OPENED (the test
  // below) - and both of those used to ask for a banner saying a turn had finished. MUTANTS, each fails here: put
  // the `closed` pair back to words (an opening banners on every restart); let an undefined predecessor
  // through (the first tick after a restart banners for every restored session).
  assertEquals(bannerWords("idle", "s1", "the auth bug", "closed"), undefined);
  assertEquals(bannerWords("parked", "s1", "the auth bug", "closed"), undefined);
  assertEquals(bannerWords("idle", "s1", "the auth bug", undefined), undefined);
  // AND EACH STRING IS CUT HERE, where the copy is chosen, at the wire's own bound for that string.
  assertEquals(
    bannerWords("idle", "s1", "x".repeat(400), "thinking")?.title.length,
    160,
    "the title is cut at `MAX_STATE_NOTIFY_TITLE`, not refused",
  );
  assertEquals(bannerWords("idle", "s1", "x".repeat(400), "thinking")?.body, "a turn finished");
});

/**
 * A BANNER IS ONE LINE, AND THE FLATTENING HAPPENS BEFORE THE CUT (2026-11-12).
 *
 * THE FACT IS FROM THE EDGE LANE THAT SHIPPED THE NEW FRAME: `notify` is `{title, body}` now, both bounded at 160,
 * and the edge PRINTS THEM VERBATIM - it deleted its own `sessionNameOf`, which used to flatten control characters,
 * collapse whitespace and cap the name at 40. So the wire bounds each string's LENGTH and NOTHING bounds its SHAPE,
 * and a session named with a newline wraps the banner again (the 2026-11-01 complaint). The shape rule moved into
 * `bannerWords`, the function that chooses the words, and this is its witness.
 *
 * THE MUTANT, confirmed red: delete the `flatten(...)` around the title in `loombot/state.ts` and the first assertion
 * below reports the newline and the tab back. Deleting it around the BODY turns nothing here red, because every
 * sentence in `SENTENCES` is already one line - so the body assertion is a REGRESSION PIN (a sentence written across
 * two lines must not reach a lock screen) and the title assertions are the live ones.
 */
Deno.test("a banner's strings are one line, and the cut cannot eat the words", () => {
  // A TAB, A NEWLINE AND A RUN OF SPACES in one name: the title holds none of them, and the newline that used to wrap
  // the banner is a single space between two words.
  const wrapped = bannerWords("idle", "s1", "the\tauth\nbug", "thinking");
  assertEquals(wrapped, { title: "the auth bug", body: "a turn finished" });
  assert(
    !/[\n\t]/.test(wrapped?.title ?? ""),
    "no control character survives into the title",
  );
  // RUNS COLLAPSE TO ONE SPACE AND THE ENDS ARE TRIMMED, not each character replaced by a space:
  // `"  the   auth \n\t bug  "` is the same title, and a leading newline does not become a leading space.
  assertEquals(
    bannerWords("idle", "s1", "  the   auth \n\t bug  ", "thinking")?.title,
    "the auth bug",
  );
  // THE BODY IS FLATTENED TOO, AND A `parked` BODY IS OTHERWISE UNTOUCHED: "it waits for input" is what the
  // machine stoppage says, and the shape rule must not rewrite the copy it was handed.
  assertEquals(
    bannerWords("parked", "s1", "the auth bug", "thinking")?.body,
    "it waits for input",
  );
  // **AND THE FLATTENING IS BEFORE THE CUT**, which is the second thing to get wrong: a name whose first 160
  // characters are whitespace, cut first, is a title of spaces - refused above as no banner at all - so a session with
  // a perfectly good name would send nothing at all. Flatten first and the name is what is left.
  assertEquals(
    bannerWords("idle", "s1", "\n".repeat(200) + "the auth bug", "thinking")?.title,
    "the auth bug",
  );
  // THE CAP STILL HOLDS AFTER THE FLATTENING: one line, and at most the wire's own 160 characters.
  assertEquals(bannerWords("idle", "s1", "x".repeat(400), "thinking")?.title, "x".repeat(160));
});

/**
 * STARTING LOOMBOT IS SILENT: adopting a session on disk and OPENING it is not a turn that finished.
 *
 * THE OWNER, 2026-11-12: `loombot启动的时候会推送a turn finished`. THE SEQUENCE BELOW IS THE DAEMON'S OWN, in the
 * order `loombot/routes.ts` takes it, and every step of it is real:
 *
 *   1. `Registry`'s constructor adopts every folder under `<workdir>/.loom/sessions` into `sessions` with NO agent
 *      (`Session.agent`: "undefined means on the panel, not loaded"), so the first tick after a restart observes
 *      every restored session as `closed` - a baseline, and `SessionStates.step` answers `null` for it;
 *   2. the person's page reconnects and the session is OPENED (`registry.open` sets the agent), so the next tick
 *      reads `idle`: a transition out of `closed`, and the frame `sendState` builds for it is the one that reached
 *      a phone saying "a turn finished" about a turn that never ran;
 *   3. a real turn, for contrast: `thinking`, then back to `idle` - ONE banner, in the session's own name;
 *   4. and the 2026-11-09 rule still holds: the `parked` that follows that `idle` says nothing.
 *
 * MUTANT, confirmed red: drop the `isTurn(was)` guard from `bannerWords` and step 2 asks for the session's name.
 */
Deno.test("STARTING loombot is silent: opening a restored session is not a turn that finished", () => {
  const states = new SessionStates();
  const adopted = seen({ status: "closed" }); // a row on the panel: the registry holds no agent for it
  const opened = seen(); // the agent exists and no turn is in flight

  // 1. THE BOOT TICK, on every restored session. A FIRST OBSERVATION: no frame, so no `notify` on one.
  assertEquals(states.step("s1", adopted, 1_000), null, "a first observation is a baseline");

  // 2. THE PAGE COMES BACK AND THE SESSION IS OPENED. `stateTick` reads the previous state BEFORE the step, which
  //    is what `bannerWords` is handed; the transition itself is real, because the panel must draw the dot.
  const was = states.snapshot("s1")?.state;
  assertEquals(was, "closed", "the last thing observed before the open");
  const moved = states.step("s1", opened, 2_000);
  assert(moved !== null, "opening the session IS a transition");
  assertEquals(moved, { session: "s1", state: "idle", since: 2_000 });
  assertEquals(
    bannerWords(moved.state, "s1", "the auth bug", was),
    undefined,
    "a session being OPENED is not a turn that finished",
  );
  // AND ASKED DIRECTLY, a first look says nothing either: a missing predecessor is not a transition.
  assertEquals(bannerWords("idle", "s1", "the auth bug", undefined), undefined);

  // 3. A REAL TURN: thinking, then back to idle. ONE banner, in the session's own name, saying WHICH SENTENCE - the
  //    body is the point of the whole change: a turn that FINISHED is "a turn finished" and not a state's default.
  assert(states.step("s1", seen({ status: "thinking" }), 3_000) !== null);
  const turnWas = states.snapshot("s1")?.state;
  const ended = states.step("s1", opened, 4_000);
  assert(ended !== null, "the turn ending is a transition");
  assertEquals(bannerWords(ended.state, "s1", "the auth bug", turnWas), {
    title: "the auth bug",
    body: "a turn finished",
  });

  // 4. AND ONE BANNER PER TURN: the `parked` after that `idle` is the same news, so it carries none.
  const parked = states.step("s1", seen({ stalled: true }), 5_000);
  assert(parked !== null, "the failure is a transition");
  assertEquals(bannerWords(parked.state, "s1", "the auth bug", "idle"), undefined);
});

Deno.test("the turn gate comes FIRST: a stalled session resuming its turn is not `parked`", () => {
  // `stalled` stays true while the turn that RESUMES a failed conversation runs - the notice it reads is still the
  // newest thing in the notices file - so a decider without this precedence says "parked" in the middle of the very
  // turn that is already handling it. MUTANT: swap the two branches and this is the only test that fails.
  //
  // BOTH HALVES OF A TURN, because both are words of their own now: the gate is `thinking || running`, and a decider
  // that only knew the first would report a command-running session as parked mid-turn.
  assertEquals(stateOf(seen({ stalled: true, status: "thinking" })), "thinking");
  assertEquals(stateOf(seen({ stalled: true, status: "running" })), "running");
  // AND THE ROOT'S OWN WORD IS THE STATE: `waiting` is passed through, because the wire carries the worker's
  // vocabulary and this function is the one place that decides it. The words a PERSON acts on are still the same -
  // `parked` is the one that says nothing moves until you answer - and `isTurn` is what a reader asks when it needs
  // the boolean rather than the word.
  for (const word of ["running", "thinking", "waiting"] as WorkerStatus[]) {
    assertEquals(stateOf(seen({ status: word })), word);
  }
  // A ROOT THAT IS `parked` IN THE WORKER'S SENSE (a descendant is still working) IS `idle` HERE UNLESS A NOTICE
  // PARKED IT: the two `parked`s are different facts - one is about a subtree, the other is about a person having
  // something to answer - and this file has always spelled only the second (`Registry.stalled`).
  assertEquals(stateOf(seen({ status: "parked" })), "idle");
  assertEquals(stateOf(seen({ status: "parked", stalled: true })), "parked");
  // THE PROJECTION, IN ONE LINE, AT THE READER THAT NEEDS IT: a turn is in flight under two of those words and no
  // others - which is exactly what `busy` used to say, and all it was ever good for.
  assertEquals(["thinking", "running"].map((w) => isTurn(w as never)), [true, true]);
  assertEquals(["waiting", "parked", "idle", "closed"].map((w) => isTurn(w as never)), [
    false,
    false,
    false,
    false,
  ]);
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
  assertEquals(states.step("s1", seen({ status: "thinking" }), 60_000), {
    session: "s1",
    state: "thinking",
    since: 60_000,
  }, "the transition, stamped with the tick that saw it");
  assertEquals(states.step("s1", seen({ status: "thinking" }), 60_250), null);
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
  assertEquals(states.step("a", seen({ status: "thinking" }), 2_000), {
    session: "a",
    state: "thinking",
    since: 2_000,
  });
  assertEquals(states.step("b", seen({ stalled: true }), 2_000), null, "b has not moved");
  assertEquals(states.snapshot("b"), { state: "parked", since: 1_000 });
});

Deno.test("a banner's body is the NOTICE's own sentence when there is one, and the generic one when there is not", () => {
  // THE OWNER, 2026-11-12: `既然loombot会自己决定发什么，那notify完全可以看原因啊，比如如果真的是有错误那就notify里面写有
  // 错误不对吗？` A parked turn is not only a failure - it is "the last thing that happened was a notice to you" - so
  // where the notice says why, the banner says that instead of a sentence that fits every case and describes none.
  const why = bannerWords(
    "parked",
    "s1",
    "the auth bug",
    "thinking",
    "the turn failed: rate limit",
  );
  assertEquals(why, { title: "the auth bug", body: "the turn failed: rate limit" });
  const plain = bannerWords("parked", "s1", "the auth bug", "thinking");
  assertEquals(plain, { title: "the auth bug", body: SENTENCES.parked });
  // A reason that is only whitespace is no reason at all: the sentence is the honest answer then.
  const blank = bannerWords("parked", "s1", "the auth bug", "thinking", "  \n\t  ");
  assertEquals(blank, { title: "the auth bug", body: SENTENCES.parked });
  // And the reason is flattened like every other string: a notice with a newline does not wrap a banner.
  const wrapped = bannerWords("idle", "s1", "n", "thinking", "a turn\nfinished");
  assertEquals(wrapped, { title: "n", body: "a turn finished" });
});
