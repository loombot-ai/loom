/**
 * THE DECISION LAYER, AS TESTS (card t20261025-042734-8733). This layer is PURE - no clock, no
 * socket, no fetch - so every rule the card names is driven here with a clock of the test's own, and
 * the file needs no server, no subscription and no push service:
 *
 *   the transitions   exactly three states notify; everything transient (streaming, busy, a closed
 *                     session, a reconnect's worth of nothing) classifies to none;
 *   the grace         a state that heals inside it produces NOTHING - the card's own example, the
 *                     parked that heals in six seconds;
 *   the dedupe        two observations of one state are ONE notification; leaving and re-entering is
 *                     a new episode and may speak again;
 *   the quiet rule    a session a page is watching produces nothing, and stays quiet after;
 *   the format        the body is EXACTLY `<session name> - <one of the three sentences>` - a body
 *                     that carried transcript content would fail this file, and the formatter takes
 *                     no parameter a transcript could reach it through.
 */
import { assert, assertEquals } from "@std/assert";
import {
  classify,
  formatNotification,
  GRACE_MS,
  type NotificationBody,
  NOTIFY_TITLE,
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
    askWaiting: false,
    ...over,
  };
}

/** The first moment a state entered at `entered` is believed: the grace runs from the entry, so the
 * beat that fires is the first one at or after `entered + GRACE_MS`. */
const due = (entered: number): number => entered + GRACE_MS + 500;

/** Drive one session through a sequence of `{at, observation}` beats, answering what fired. */
function drive(
  beats: [number, Partial<Observation>][],
): { session: string; state: string }[] {
  const decider = new NotifyDecider();
  const fired: { session: string; state: string }[] = [];
  for (const [at, o] of beats) {
    for (const d of decider.step("s1", obs(o), at)) fired.push(d);
  }
  return fired;
}

Deno.test("each of the three transitions notifies, once the grace is out", () => {
  // A TURN FINISHED: busy, then idle with nothing in flight, held past the grace.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false }],
      [due(1000), { status: "idle", busy: false }],
    ]),
    [{ session: "s1", state: "finished" }],
  );
  // PARKED: the turn failed and will not retry itself (`stalled`), held past the grace.
  assertEquals(
    drive([
      [0, { status: "idle", busy: true }],
      [1000, { status: "idle", busy: false, stalled: true }],
      [due(1000), { status: "idle", busy: false, stalled: true }],
    ]),
    [{ session: "s1", state: "parked" }],
  );
  // A DECISION ASKED: an app's ask is the newest thing in the conversation, unanswered.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "thinking", busy: true, askWaiting: true }],
      [due(1000), { status: "thinking", busy: true, askWaiting: true }],
    ]),
    [{ session: "s1", state: "asked" }],
  );
});

Deno.test("nothing transient notifies - streaming, busy, a closed session, a reconnect", () => {
  const decider = new NotifyDecider();
  // A LONG TURN, observed the way the tick observes it - every 250ms, streaming the whole way -
  // then a reconnect's worth of nothing at all. Nothing here is `idle`, `stalled` or an ask.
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
  // THE CARD'S OWN EXAMPLE: a parked that heals in six seconds. The grace is 6.5s, so at every tick
  // before the heal the episode is too young, and at the heal it is gone - nothing, ever.
  assertEquals(
    drive([
      [0, { stalled: true }],
      [1000, { stalled: true }],
      [3000, { stalled: true }],
      [5000, { stalled: true }],
      [6000, {}], // healed inside the grace
      [GRACE_MS + 5000, {}],
    ]),
    [],
  );
  // AND THE STATE THAT HOLDS is believed exactly when the grace is out - not before. (The session is
  // seen busy first, so the parked state is ENTERED rather than born into: the baseline test below
  // covers the one that was already true when the decider first looked.)
  assertEquals(
    drive([
      [0, { busy: true }],
      [1000, { stalled: true }],
      [1000 + GRACE_MS - 250, { stalled: true }],
      [1000 + GRACE_MS, { stalled: true }],
    ]),
    [{ session: "s1", state: "parked" }],
  );
});

Deno.test("the dedupe: two identical transitions are one notification", () => {
  // THE SAME STATE, OBSERVED AGAIN AND AGAIN - one state frame, then another, then another: one
  // episode, one notification, however long the state holds.
  const decider = new NotifyDecider();
  const fired: unknown[] = [];
  // SEEN BUSY FIRST, so the parked state is entered (not the baseline the next test drives): every
  // beat from the entry to long past the grace is the same episode.
  fired.push(...decider.step("s1", obs({ busy: true }), 0));
  for (let at = 1000; at <= 1000 + GRACE_MS * 3; at += 250) {
    fired.push(...decider.step("s1", obs({ stalled: true }), at));
  }
  assertEquals(fired.length, 1, "one episode spoke " + fired.length + " times");
  // AND A STATE THAT IS LEFT AND RE-ENTERED IS A NEW EPISODE: two turns that finish are two things
  // worth being told about, which is what "one notification per transition" means.
  assertEquals(
    drive([
      [0, { status: "thinking", busy: true }],
      [1000, { status: "idle", busy: false }],
      [due(1000), { status: "idle", busy: false }], // first turn finished: spoken
      [due(1000) + 500, { status: "thinking", busy: true }], // a second turn begins
      [due(1000) + 1000, { status: "idle", busy: false }], // and ends: a new episode, entered here
      [due(1000) + 1000 + GRACE_MS + 500, { status: "idle", busy: false }],
    ]),
    [
      { session: "s1", state: "finished" },
      { session: "s1", state: "finished" },
    ],
  );
});

Deno.test("there is no quiet rule left: a due state is due, whatever any page is doing", () => {
  // THE RULE THAT WAS HERE IS GONE (card t20261028-041748-2963), and this test is its tombstone: an observation
  // has no field a page's report could reach it through, so a decider cannot be made silent by one. The
  // suppression the card kept lives in the service worker, which is the half that can see a client.
  //
  // WHAT THAT MEANS FOR THIS FILE, asserted rather than argued: two identical runs of observations - the second of
  // which is followed by a moment a person was certainly looking at the page - produce the SAME decision, because
  // nothing about who is looking reaches here at all.
  const first = drive([
    [0, { status: "thinking", busy: true }],
    [1000, { status: "idle", busy: false }],
    [due(1000), { status: "idle", busy: false }],
  ]);
  const second = drive([
    [0, { status: "thinking", busy: true }],
    [1000, { status: "idle", busy: false }],
    [due(1000), { status: "idle", busy: false }],
  ]);
  assertEquals(first, [{ session: "s1", state: "finished" }]);
  assertEquals(second, first);
  // AND THE INTERFACE HAS NO PAGE-FED FIELD: a key called `watched` (or anything like it) can only be added here
  // together with a test that says the notification was withheld, which is the change this tombstone forbids
  // silently. The observation this file builds carries exactly the machine's own facts.
  assertEquals(Object.keys(obs()).sort(), ["askWaiting", "busy", "stalled", "status"]);
});

Deno.test("a state already in force when first seen is a baseline, not a transition", () => {
  // A LOOMD THAT HAS JUST RESTARTED: the sessions it loads are idle and parked from before the
  // restart, and waking the person about every one of them would teach them to turn this off.
  const decider = new NotifyDecider();
  assertEquals(decider.step("s1", obs({ stalled: true }), 0), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 2), []);
  // LEAVING AND RE-ENTERING IS STILL A TRANSITION the person can be told about.
  assertEquals(decider.step("s1", obs(), GRACE_MS * 2 + 250), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 2 + 500), []);
  assertEquals(decider.step("s1", obs({ stalled: true }), GRACE_MS * 3 + 500), [
    { session: "s1", state: "parked" },
  ]);
});

Deno.test("the precedence: a stalled conversation is parked, not finished, even while idle", () => {
  assertEquals(classify(obs({ status: "idle", stalled: true })), "parked");
  // AND AN ASK OUTRANKS BOTH, being the newest thing by construction: a parked conversation's
  // newest item is its failure notice, so the two cannot both be true - but if one did, the ask is
  // the question somebody is waiting on.
  assertEquals(classify(obs({ askWaiting: true, stalled: true })), "asked");
});

/** THE PRIVACY LINE, AS A VALUE: the whole of what the payload carries, spelled out so the test
 * below can fail on anything else. */
const shapes: Record<string, NotificationBody> = {
  finished: formatNotification("MacBook Air", "my-session", "finished"),
  parked: formatNotification("MacBook Air", "my-session", "parked"),
  asked: formatNotification("MacBook Air", "my-session", "asked"),
};

Deno.test("the format: title loom, subtitle the machine, body session and sentence, tag the session", () => {
  assertEquals(shapes.finished, {
    title: NOTIFY_TITLE,
    subtitle: "MacBook Air",
    body: "my-session - a turn finished",
    tag: "my-session",
  });
  assertEquals(shapes.parked.body, "my-session - the turn failed and needs you");
  assertEquals(shapes.asked.body, "my-session - a decision is waiting");
  assertEquals(shapes.parked.title, "loom");
  assertEquals(shapes.parked.subtitle, "MacBook Air");
  assertEquals(shapes.parked.tag, "my-session");
});

Deno.test("the format carries no transcript content, by construction and by test", () => {
  // THE TEST THE CARD ASKS FOR: a body with content in it FAILS. The formatter takes a machine
  // name, a session name and a state - there is no parameter a transcript could reach it through -
  // and this asserts the output is EXACTLY the decided shape, so a field added to the payload
  // without a decision is a red test here.
  const transcript = "SECRET-TRANSCRIPT-CONTENT: the deploy keys are in ~/.loom/secrets";
  for (const state of Object.keys(SENTENCES) as (keyof typeof SENTENCES)[]) {
    const body = formatNotification("MacBook Air", "my-session", state);
    assertEquals(body.body, "my-session - " + SENTENCES[state]);
    assert(
      !JSON.stringify(body).includes("SECRET"),
      "the payload carries text that is not the decided shape",
    );
    assert(!JSON.stringify(body).includes(transcript));
    // THE SESSION NAME IS THE ONLY METADATA the card lets travel besides the machine's, and it is
    // the thread id: the same string in `tag`, so seven sessions are seven stacks.
    assertEquals(body.tag, "my-session");
  }
});
