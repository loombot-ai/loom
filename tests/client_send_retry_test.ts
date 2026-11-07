// THE SEND THAT TIMES OUT WHILE THE LINK IS DOWN DIALS AGAIN AND LANDS, ONCE (card t20261028-032448-c1de),
// AND THE ONE PREDICATE IT ASKS IS THE RESUME PATH'S OWN (card t20261028-042133-a642).
//
// XIAOHU'S REPORT, twice in one night (2026-10-27): "no answer from the machine -- your message is still in
// the box, and Enter sends it again". It was not a product bug in the ordinary sense - it was the edge being
// redeployed, every open WebSocket dropping, and the client already re-dialling - so the person was told to
// press Enter again in exactly the window the page was repairing. Two timers that should not meet: a
// re-dial takes RESUME_REDIAL_MS (10s) and a send gave up at 15s. SINCE card t20261028-235452-8112 THAT
// FIFTEEN IS ONE NUMBER: `SEND_CEILING_MS`, armed at the press and never re-armed -- `SEND_DEADLINE_MS`
// only says when the page stops waiting quietly and asks.
//
// WHAT IS ASSERTED HERE, and it is the whole of the card:
//   1. a send whose link is dead is not handed to that link, re-dials, and lands on its own - no second press;
//   2. it happens ONCE, and the message is never sent twice: the retry carries the SAME id, so the answer to
//      the first attempt is still the one this page is waiting for;
//   3. a genuinely dead machine still says the sentence, after the one retry;
//   4. a link that IS alive while the machine is slow is never re-sent - the ping answered, and a second copy
//      of a message that is about to be taken is a duplicate a person reads twice;
//   5. and the words never leave the box, whichever way it ends.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL (see `client/conversation.js` `armTheDeadline`/`armTheCeiling`):
//   - arm a second deadline anywhere (in the retry, or in the probe's answer) -> `tests/client_two_clocks_test.ts`
//     reds on "one press, two clocks and no third", which is the whole of the card;
//   - arm the ceiling from the probe's callback instead of at the press -> case 3 reds (a probe that never
//     answers then leaves the composer waiting for ever, and the sentence never comes);
//   - re-send with a NEW id -> case 1's same-id assertion reds, and the machine takes two messages;
//   - build the retried frame without `text` -> case 1 and case 5 both red;
//   - treat "the ping answered" as "dead" -> case 4 reds (a duplicate is sent to a slow machine);
//   - queue a second copy of a frame that never left (`pending`) -> case 1's "once" reds.
//
// WHY THE PAGE IS BUILT WITH A STUB PLATFORM: the one fact the page cannot make itself is "is the relay link
// dead", and it is the fact the whole retry turns on. `tests/page_script.ts` `SESSION_LINK_STUB_JS` builds
// the SERVED page with `./platform.js` replaced - the same substitution `tools/client_build.ts` makes for the
// relay's own build - and the stub's answer is one global the test moves (`tests/fixtures/platform_link_stub.js`,
// `globalThis.__link`). Everything else the page touches is the real thing.
import { assertEquals, assertStringIncludes } from "@std/assert";
import { type Armed, fireArmed, press, runPage, settled, textOf } from "./fixtures/loomd_page.ts";
import { SESSION_LINK_STUB_JS } from "./page_script.ts";

interface Link {
  dead: boolean;
  alive: boolean;
  redials: number;
  asked: number;
  probes: number;
  /** Whether the socket the page holds is riding the connection that is up now (`ridingLiveLink`, the stub). */
  riding?: boolean;
  /** Every hearer the page registered with `onLinkUp`, in order: firing one is "the link came up". */
  upHeard?: ((gen: number) => void)[];
}

/** The stub's one switch, made on first use (the page may ask for it before a test sets it). */
function link(): Link {
  const g = globalThis as unknown as { __link?: Link };
  if (g.__link === undefined) {
    g.__link = { dead: false, alive: true, redials: 0, asked: 0, probes: 0 };
  }
  return g.__link;
}

/** Every `send` frame the page put on the wire, in order. */
function sends(p: { sent: string[] }): { id?: string; text?: string; uploads?: string[] }[] {
  return p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send");
}

/** A page with a session open and its socket up: what a person is looking at when they press Enter. */
function openPage() {
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S (card t20261028-235452-8112): the ceiling is counted from the press with
  // `Date.now()`, so a test that fired by wall time would be firing 14 998 ms, not 15 000.
  const clock = { at: 0 };
  const p = runPage({ here: "w", timers, clock, script: SESSION_LINK_STUB_JS });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  return { p, timers, clock };
}

/**
 * FIRED BY THE NUMBER, NOT BY THE POSITION: one press arms TWO clocks (4000 and 15000), so "the last one
 * armed" is the ceiling -- firing that where a test meant the deadline would prove the opposite of what it
 * says. `fireArmed` fires the newest clock that asked for the number given.
 */

Deno.test(
  {
    name:
      "web: a send whose link is dead is not handed to it, re-dials, and lands on its own - once",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;

      // THE LINK GOES BEFORE THE PRESS: this is the page a phone comes back to, and the frame must not be
      // handed to a socket that carries nothing.
      l.dead = true;
      p.nodes.in.value = "the words";
      press(p.nodes, "Enter");
      assertEquals(
        sends(p).length,
        0,
        "a dead link is handed nothing: the frame waits in `pending`",
      );
      assertEquals(p.nodes.in.disabled, true, "and the composer waits with it");

      // THE FIRST WAIT RUNS OUT with nothing said back, and the page asks its question about the link.
      await settled();
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 1, "the page asked for a fresh dial, once");

      // THE LINK COMES BACK AND THE SOCKET IS OPENED AGAIN - `onOpen` is what flushes the queue.
      l.dead = false;
      p.openSocket();
      await settled();
      const out = sends(p);
      assertEquals(out.length, 1, "the message went out exactly once");
      assertEquals(out[0].text, "the words", "with the words the person typed");

      // AND THE ANSWER THAT WAS OWED IS OWED ONCE: the composer empties on `sent`, and nothing else moves.
      p.deliver({ type: "sent", id: out[0].id, text: "the words", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the composer empties on the answer");
      assertEquals(p.nodes.in.disabled, false, "and comes back");
      assertEquals(sends(p).length, 1, "and the clock that was still armed sends nothing more");
      fireArmed(timers, 15000);
      await settled();
      assertEquals(sends(p).length, 1, "a stale clock cannot send a message a second time");
    },
  },
);

Deno.test(
  {
    name: "web: the page answers with a link that is alive, dials nothing, and re-sends nothing",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE MUTANT THIS KILLS: a retry that treats "nothing came back" as "the link is dead". A machine that
      // is slow (an agent being spawned is the one slow part of an ack) would then be handed a SECOND copy of
      // a message it is about to take - a duplicate in the transcript, for a link that was working.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;
      p.nodes.in.value = "slow machine";
      press(p.nodes, "Enter");
      const out = sends(p);
      assertEquals(out.length, 1, "the frame left on the open socket");
      await settled();
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 0, "the link answered, so nothing is dialled");
      assertEquals(sends(p).length, 1, "and nothing is re-sent");
      // AND THE MESSAGE IS STILL WAITING FOR ITS OWN ANSWER, so a late one is taken normally.
      p.deliver({ type: "sent", id: out[0].id, text: "slow machine", uploads: [] });
      await settled();
      assertEquals(
        p.nodes.in.value,
        "",
        "the answer the machine eventually gave is the one that counts",
      );
      assertEquals(p.nodes.in.disabled, false, "and the composer is back");
    },
  },
);

Deno.test(
  {
    name: "web: a link that never comes back says the sentence once, keeps the words, and stops",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p, timers } = openPage();
      const l = link();
      l.dead = true;
      l.alive = false;
      l.redials = 0;
      p.nodes.in.value = "into the void";
      press(p.nodes, "Enter");
      await settled();
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 1, "it dialled once");
      assertEquals(p.nodes.in.disabled, true, "and it is still waiting, so no sentence yet");
      assertEquals(
        textOf(p.nodes.composermsg),
        "",
        "nothing is said while the retry may still land",
      );

      // THE RETRY'S OWN WAIT RUNS OUT: the sentence, once, with the words where they were.
      fireArmed(timers, 15000);
      await settled();
      assertStringIncludes(
        textOf(p.nodes.composermsg),
        "no answer from the machine",
        "a genuinely dead machine says so after the one retry",
      );
      assertEquals(p.nodes.in.value, "into the void", "and the words never left the box");
      assertEquals(p.store.get("loom.draft.w"), "into the void", "nor the draft");
      assertEquals(p.nodes.in.disabled, false, "the composer is handed back");
      assertEquals(l.redials, 1, "and it does not dial again");
      assertEquals(
        (textOf(p.nodes.composermsg).match(/no answer from the machine/g) ?? []).length,
        1,
        "one sentence, not one per attempt",
      );
      // AND EVERY CLOCK THE PAGE STILL HOLDS IS SPENT: nothing dials, nothing is sent, nothing is said twice.
      const armed = timers.length;
      for (let i = 0; i < armed; i++) timers[i]();
      await settled();
      assertEquals(l.redials, 1, "and it never dials again");
      assertEquals(
        sends(p).length,
        0,
        "and nothing was ever handed to a link that carries nothing",
      );
      assertEquals(timers.length, armed, "and no spent clock arms a new chain");
      assertEquals(
        (textOf(p.nodes.composermsg).match(/no answer from the machine/g) ?? []).length,
        1,
        "still one sentence",
      );
    },
  },
);

Deno.test(
  {
    name:
      "web: a frame that had already gone out is re-sent ONCE, under the same id, and answered once",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE SHAPE XIAOHU ACTUALLY HIT (2026-10-27): the message left the page on a socket that was a link at
      // the time, the edge was redeployed under it, and the answer could never come. Everything about this
      // path is the duplicate's preamble - the message may well have arrived - so what is asserted is that the
      // page sends it once more, under the SAME id, and that one answer settles it however many arrive.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;
      p.nodes.in.value = "the first copy";
      press(p.nodes, "Enter");
      const first = sends(p);
      assertEquals(first.length, 1, "the frame left on the link that was a link");

      // THE LINK GOES, AND NOTHING COMES BACK: the ping has nothing to answer it either.
      l.dead = true;
      l.alive = false;
      await settled();
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 1, "the page repaired the link");
      assertEquals(sends(p).length, 1, "and the retry waits for a socket that can carry it");

      // THE LINK COMES BACK: the page's own socket opens and the queued retry goes out.
      l.dead = false;
      p.openSocket();
      await settled();
      const out = sends(p);
      assertEquals(out.length, 2, "the message went out a second time");
      assertEquals(
        out[1].id,
        out[0].id,
        "under the id the first attempt used - one ack, one message",
      );
      assertEquals(out[1].text, "the first copy", "with the words the person typed");
      assertEquals(p.nodes.in.value, "the first copy", "which never left the box");

      // ONE ANSWER SETTLES IT, AND A LATE SECOND ONE CHANGES NOTHING: the id is the same, so `answersOurSend`
      // has one question - and the composer is emptied once, not twice.
      p.deliver({ type: "sent", id: out[0].id, text: "the first copy", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the answer empties the composer");
      assertEquals(p.nodes.in.disabled, false, "and hands it back");
      p.deliver({ type: "sent", id: out[0].id, text: "the first copy", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "a second answer to the same id says nothing new");
      // AND NO CLOCK THE PAGE STILL HOLDS CAN SEND IT AGAIN.
      const armed = timers.length;
      for (let i = 0; i < armed; i++) timers[i]();
      await settled();
      assertEquals(sends(p).length, 2, "nothing else is sent");
      assertEquals(l.redials, 1, "and nothing else is dialled");
    },
  },
);

/**
 * THE SEAM HAS TWO SIDES AND BOTH MUST ANSWER EVERY NAME THE PAGE ASKS FOR (cards a642 / c1de).
 *
 * `client/conversation.js` imports `./platform.js`, and WHICH FILE THAT IS is decided by a build
 * (`tools/client_build.ts` `PLATFORM_SEAM`): loomd gets `platform.js`, the relay gets `platform.relay.js`.
 * So a name the page calls through `platform` has to exist in BOTH, and a missing one is not a compile error
 * anywhere - the relay's build warns (`import-is-undefined`) and, if nobody reads the warning, the page calls
 * `undefined` at the moment a person is waiting for a message to go out.
 *
 * THAT IS NOT HYPOTHETICAL: `probeLink` was written as a private function in `platform.relay.js` and the page
 * called `platform.probeLink`, which the relay's own build showed as `Import "probeLink" will always be
 * undefined`. The fake-DOM tests below could not have caught it - they run against a stub that HAS the name.
 *
 * THIS IS A SOURCE-LEVEL CLAIM and says so: `platform.js` cannot be imported in this rig without the build's
 * own defines (`LOOM_DEVICE_PREFIX` and its neighbours). What it pins is exactly the mistake - a name exported
 * by one home and not the other - and nothing about what the two do with it, which is what the tests above and
 * in `tests/client_resume_redial_test.ts` are for.
 */
Deno.test("client: every name the page asks the platform for is exported by BOTH homes", async () => {
  // THE SEAM GREW ON 2026-11-01 (card t20261101-013054-4075): the page subscribes to the link coming up, and
  // asks whether the socket it holds is riding that connection. Both are names the page calls through
  // `platform`, so both must exist on both sides - and the edge's answers are the only ones that do anything,
  // which is exactly the pair this test cannot see going missing.
  const SEAM = [
    "linkIsDead",
    "probeLink",
    "relinkNow",
    "onLinkUp",
    "ridingLiveLink",
  ];
  for (const home of ["../client/platform.js", "../client/platform.relay.js"]) {
    const source = await Deno.readTextFile(new URL(home, import.meta.url));
    for (const name of SEAM) {
      assertEquals(
        new RegExp(`^export function ${name}\\(`, "m").test(source),
        true,
        home + " does not export `" + name + "`, and `client/conversation.js` calls it",
      );
    }
  }
});

/**
 * ═══ A SWAPPED SOCKET IS NOT THE SESSION ENDING (2026-11-07) ═══
 *
 * THE OWNER'S REPORT, intermittent and only on a slow link: the message IS in the transcript, and the sentence
 * beside the box said it had never been sent. One of the ways that happens is structural rather than slow: the
 * ack is written to the ONE socket the frame arrived on (`loomd/routes.ts`), so when the page swaps its own
 * exchange -- `replaceSocket`, which the link coming up calls when the socket it holds was riding the
 * connection that died -- the answer has nowhere to land, and the close the swap causes is DELIVERED TO NOBODY
 * (`openSocket` guards every handler with `s === ws`). `onClose` is the one place that re-sends a frame that
 * has left (`putTheFrameBack`), so without the call below the frame is never asked about again.
 *
 * MUTANT: drop `putTheFrameBack(sending)` from `replaceSocket` in `client/conversation.js` and this reds on
 * "the frame that had gone was put back on the new one".
 */
Deno.test(
  {
    name:
      "web: a link coming up under a dead socket puts the frame in flight back, under its own id",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.riding = true;
      p.nodes.in.value = "the link died under it";
      press(p.nodes, "Enter");
      const out = sends(p);
      assertEquals(out.length, 1, "the frame left on the open socket");
      assertEquals(p.nodes.in.disabled, true, "and the composer waits with it");

      // THE LINK COMES UP, AND THE SOCKET IS GONE: `readyState` is not OPEN, so the page swaps the exchange -
      // and the frame that had left is put back by `replaceSocket` ITSELF, because the close this page never
      // saw meant `onClose` (the other place that puts it back) never ran. A socket that is still OPEN is
      // kept instead: `tests/client_conversation_rebuild_test.ts` is that half.
      l.riding = false;
      p.socketsMade()[0].readyState = 3;
      l.upHeard![l.upHeard!.length - 1](1);
      await settled();
      assertEquals(p.nodes.in.disabled, true, "the press is still the page's");
      assertEquals(p.socketsMade().length, 2, "the page rebuilt its exchange");
      assertEquals(sends(p).length, 2, "and the frame that had gone was put back on the new one");
      assertEquals(sends(p)[1].id, out[0].id, "under the SAME id - one press, one message");
      assertEquals(sends(p)[1].text, "the link died under it", "with the words it already had");

      // AND THE ANSWER THAT WAS OWED IS OWED ONCE: the composer empties on it, and nothing else moves.
      p.deliver({ type: "sent", id: out[0].id, text: "the link died under it", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the answer empties the composer");
      assertEquals(p.nodes.in.disabled, false, "and hands it back");
      assertEquals(sends(p).length, 2, "one press, one frame, nothing sent twice");
    },
  },
);
