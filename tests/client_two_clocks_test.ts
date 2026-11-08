// TWO CLOCKS BETWEEN AN ENTER AND A SENTENCE, AND NO THIRD (card t20261028-235452-8112, finding R4 of
// `docs/relay-review-2026-10-28.md`).
//
// R4 COUNTED EIGHT DEADLINES AND A CEILING THAT WAS 4 s SHORT OF ITS OWN COMMENT. Three of the eight were
// `client/conversation.js`'s -- `SEND_TIMEOUT_MS` (4 000), `SEND_RETRY_MS` (11 000) and `UPLOAD_TIMEOUT_MS`
// (15 000) -- and the worst case was 4 000 + 4 000 (the ping the first wait's callback asked for) + 11 000 =
// 19 000 ms, while the comment beside `SEND_RETRY_MS` said 4 000 + 11 000 = 15 000. The second wait was armed
// INSIDE the probe's callback, so the ceiling was a SUM of everything in front of it and nobody re-derived it.
//
// THE TWO THAT REMAIN answer two questions, and each is armed once:
//   SEND_DEADLINE_MS  4 000  "has it gone quiet?"  -- the page stops waiting quietly and ASKS the link.
//   SEND_CEILING_MS  15 000  "am I still waiting?" -- from the ENTER to the sentence, spending the deadline,
//                            the ping, the repair and (this is the new part) the upload phase.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL:
//   - arm the ceiling from the deadline's callback (or the probe's) -> test 1's "two clocks, and no third" and
//     test 2 red: a ping that never answers keeps the composer for ever, and the ceiling is a sum again;
//   - make the ceiling a fresh 15 000 counted from the FRAME rather than from the press -> test 4 red: a press
//     whose bytes took 12 s would then be allowed 27 s;
//   - drop `SEND_CEILING_MS` back to `SEND_RETRY_MS`'s job (re-arm 11 000 on top of the deadline) -> test 1 and
//     test 4 red, and the 19 000 comes back;
//   - drop the id guard on either clock -> test 3 red: an answered press's ceiling tells the next person their
//     message failed.

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type Armed,
  fireArmed,
  pasteFiles,
  press,
  runPage,
  settled,
  textOf,
} from "./fixtures/loombot_page.ts";
import { SESSION_LINK_STUB_JS } from "./page_script.ts";

interface Link {
  dead: boolean;
  alive: boolean;
  silent?: boolean;
  redials: number;
  asked: number;
  probes: number;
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

/**
 * A page with a session open and its socket up, ON A CLOCK THE TEST OWNS.
 *
 * THE CLOCK IS NOT A CONVENIENCE. The ceiling is counted from the press with `Date.now()`, so with a real one
 * the armed number would be 14 998 ms and no test could say "fifteen seconds" and mean it. And the two clocks
 * are told apart by their numbers, never by their order: `fireArmed(timers, 4_000)` is the deadline,
 * `fireArmed(timers, 15_000)` is the ceiling, and a test that said "the last one armed" would fire the ceiling
 * where it meant the deadline.
 */
function openPage() {
  const timers: Armed[] = [];
  const clock = { at: 0 };
  const p = runPage({ here: "w", timers, clock, script: SESSION_LINK_STUB_JS });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  // THE STUB'S COUNTERS ARE ONE GLOBAL FOR THE WHOLE FILE (it stands in for a platform, and a platform is one
  // object): every test starts them at zero, so "the page asked ONE question" is about this test's page.
  const l = link();
  l.dead = false;
  l.alive = true;
  l.silent = false;
  l.redials = 0;
  l.asked = 0;
  l.probes = 0;
  return { p, timers, clock };
}

/** THE NUMBERS THE PAGE ARMED, newest last. The whole promise of this card is in this array. */
function armedMs(timers: Armed[]): number[] {
  return timers.map((t) => t.ms ?? -1);
}

Deno.test(
  {
    name: "web: a press arms two clocks and no third -- 4000 to ask, 15000 to the sentence",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.silent = false;
      p.nodes.in.value = "the words";
      press(p.nodes, "Enter");
      const out = sends(p);
      assertEquals(out.length, 1, "the frame left on the open socket");
      assertEquals(
        armedMs(timers),
        [4000, 15000],
        "one deadline and one ceiling, both armed at the press, in that order",
      );
      // THE DEADLINE ASKS AND ARMS NOTHING: the second wait was the reason the ceiling used to be a sum.
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.probes, 1, "the page asked the link one question");
      assertEquals(armedMs(timers), [4000, 15000], "and asking armed no clock of its own");
      // AND THE PERSON IS TOLD AT THE CEILING, with the words where they were.
      fireArmed(timers, 15000);
      await settled();
      assertStringIncludes(
        textOf(p.nodes.composermsg),
        "no answer from the machine",
        "the one sentence, at the one ceiling",
      );
      assertEquals(p.nodes.in.value, "the words", "and the words never left the box");
      assertEquals(p.nodes.in.disabled, false, "and the box is the person's again");
      assertEquals(sends(p).length, 1, "a message the machine is about to take is never re-sent");
    },
  },
);

Deno.test(
  {
    name:
      "web: a ping that is never answered cannot keep the composer -- the ceiling was armed at the press",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE HOLE THIS CLOSES: `probeLink` promises `then(alive)` exactly once, and the old code armed the
      // second wait INSIDE that promise. A platform that never called back -- a probe killed by a page that
      // went away and came back, a bug in the ping -- left the composer disabled with nothing armed at all:
      // the state `client/conversation.js` says it never reaches. It cannot happen any more, because the
      // ceiling is armed before the question is asked.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.silent = true;
      l.redials = 0;
      p.nodes.in.value = "nobody answers the ping";
      press(p.nodes, "Enter");
      assertEquals(
        armedMs(timers),
        [4000, 15000],
        "both clocks armed before any question was asked",
      );
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.probes, 1, "the ping went out");
      assertEquals(l.redials, 0, "and no repair was ordered on a guess");
      assertEquals(armedMs(timers), [4000, 15000], "the ping that never answered armed nothing");
      assertEquals(textOf(p.nodes.composermsg), "", "nothing is said while the ceiling is unspent");
      assertEquals(p.nodes.in.disabled, true, "and the composer is still waiting");
      // THE CEILING, AND IT IS THE ONLY THING LEFT THAT CAN SPEAK.
      fireArmed(timers, 15000);
      await settled();
      assertStringIncludes(
        textOf(p.nodes.composermsg),
        "no answer from the machine",
        "the person is told even though the link never answered the question",
      );
      assertEquals(p.nodes.in.disabled, false, "and the composer comes back");
      assertEquals(p.nodes.in.value, "nobody answers the ping", "with the words still in it");
    },
  },
);

Deno.test(
  {
    name:
      "web: a link that answers arms nothing, and an ended press's ceiling cannot speak for the next one",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.silent = false;
      l.redials = 0;
      p.nodes.in.value = "slow machine";
      press(p.nodes, "Enter");
      const out = sends(p);
      assertEquals(out.length, 1, "the frame left on the open socket");
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.probes, 1, "the link was asked");
      assertEquals(l.redials, 0, "it answered, so nothing is dialled");
      assertEquals(armedMs(timers), [4000, 15000], "and nothing else was armed");
      // THE ANSWER COMES LATE BUT INSIDE THE CEILING: the press ends here, and its ceiling is now a clock
      // belonging to nobody -- it must not tell the person anything about the message they just sent.
      p.deliver({ type: "sent", id: out[0].id, text: "slow machine", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the answer empties the composer");
      fireArmed(timers, 15000);
      await settled();
      assertEquals(
        textOf(p.nodes.composermsg),
        "",
        "an answered press's ceiling says nothing",
      );
      assertEquals(p.nodes.in.disabled, false, "and does not take the composer back");
      assertEquals(sends(p).length, 1, "nor sends the message again");
    },
  },
);

Deno.test(
  {
    name:
      "web: the ceiling is counted from the press, so a slow upload spends it and does not restart it",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE PHASE THAT USED TO HAVE ITS OWN 15 000. A message carrying a pasted file went up under
      // `UPLOAD_TIMEOUT_MS` (15 000) and THEN got the send's wait on top: 30 000 ms between the Enter and the
      // sentence on this home, and 34 000 on the relay's. The ceiling is one number from the press, so what is
      // left after twelve seconds of bytes is three seconds -- and the test says so as a number.
      const timers: Armed[] = [];
      const clock = { at: 0 };
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const p = runPage({
        here: "w",
        timers,
        clock,
        uploadGate: gate,
        script: SESSION_LINK_STUB_JS,
      });
      p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
      const l = link();
      l.dead = false;
      l.alive = true;
      l.silent = false;
      pasteFiles(p.nodes, ["shot.png"]);
      await settled();
      assertEquals(p.nodes.chips.children.length, 1, "the chip is on the composer");
      p.nodes.in.value = "look at this";
      (p.nodes.in as unknown as { oninput: () => void }).oninput();
      press(p.nodes, "Enter");
      await settled();
      assertEquals(sends(p).length, 0, "the frame waits for the bytes");
      assertEquals(p.nodes.in.disabled, true, "and the composer waits with it");
      // TWELVE OF THE FIFTEEN SECONDS GO BY WHILE THE BYTES ARE IN THE AIR.
      clock.at = 12000;
      release();
      await settled();
      const out = sends(p);
      assertEquals(out.length, 1, "the frame goes once the bytes are up");
      assertEquals(out[0].uploads, ["up1.png"], "carrying the uploaded id");
      assertEquals(
        armedMs(timers).slice(-2),
        [4000, 3000],
        "the deadline, and then THREE seconds of ceiling -- not a fresh fifteen",
      );
      // AND THE PERSON IS TOLD INSIDE THE ONE CEILING: 12 000 + 3 000 = 15 000 from the Enter, not 27 000.
      fireArmed(timers, 3000);
      await settled();
      assertStringIncludes(
        textOf(p.nodes.composermsg),
        "no answer from the machine",
        "the send's own sentence",
      );
      assertEquals(p.nodes.in.value, "look at this", "and the words are still in the box");
    },
  },
);

Deno.test(
  {
    name: "web: a dead link gets one dial and one frame, and the repair arms no clock",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const { p, timers } = openPage();
      const l = link();
      l.dead = true;
      l.alive = false;
      l.silent = false;
      l.redials = 0;
      p.nodes.in.value = "into the void";
      press(p.nodes, "Enter");
      assertEquals(
        sends(p).length,
        0,
        "a dead link is handed nothing: the frame waits in `pending`",
      );
      assertEquals(armedMs(timers), [4000, 15000], "both clocks armed at the press, as always");
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 1, "the deadline is what orders the repair");
      assertEquals(
        armedMs(timers),
        [4000, 15000],
        "and the repair arms no clock: the ceiling is still the ceiling, not a chain of two",
      );
      // THE LINK COMES BACK AND THE MESSAGE GOES, ONCE.
      l.dead = false;
      p.openSocket();
      await settled();
      const out = sends(p);
      assertEquals(out.length, 1, "the message went out exactly once");
      assertEquals(out[0].text, "into the void");
      p.deliver({ type: "sent", id: out[0].id, text: "into the void", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the answer empties the composer");
      assertEquals(sends(p).length, 1, "and no clock the page still holds sends it again");
    },
  },
);

/**
 * THE SOURCE, BECAUSE THE PROSE IS PART OF THE FINDING.
 *
 * R4 was not "a number was wrong": it was a ceiling that was a SUM INTERPRETED AS A NUMBER, quoted in a
 * comment that a later change (the ping, 4 s) had already falsified. No behavioural test can see a new
 * `SEND_SOMETHING_MS` appear, and none can see a comment drift off its constant -- so this test reads the file
 * the way a reviewer does.
 */
Deno.test("client: two send clocks, no third name, and the comment carries the constant's own number", async () => {
  const source = await Deno.readTextFile(new URL("../client/conversation.js", import.meta.url));
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
  // MUTANT: a third deadline under a new name. Two names is the whole of the card.
  assertEquals(
    [...new Set(code.match(/SEND_[A-Z]+_MS/g) ?? [])].sort(),
    ["SEND_CEILING_MS", "SEND_DEADLINE_MS"],
    "the send path has exactly two numbers, and they are the deadline and the ceiling",
  );
  for (const name of ["SEND_RETRY_MS", "UPLOAD_TIMEOUT_MS"]) {
    assertEquals(
      (code.match(new RegExp("\\b" + name + "\\b", "g")) ?? []).length,
      0,
      name + " is back: a remainder of the ceiling is not a number of its own",
    );
  }
  // MUTANT: ARM THE CEILING SOMEWHERE ELSE. One declaration and one call site (`sendFrame`) -- a second call
  // is the re-arming that made 19 000 out of a 15 000 ceiling.
  assertEquals(
    (code.match(/armTheCeiling\(/g) ?? []).length,
    2,
    "the ceiling is armed in one place, and it is not a callback",
  );
  assertEquals(
    (code.match(/armTheDeadline\(/g) ?? []).length,
    2,
    "the deadline is armed in one place, beside it",
  );
  // MUTANT: A THIRD WAIT. `whatIsLeft()` is the only arithmetic between a press and its sentence.
  assertEquals(
    (code.match(/whatIsLeft\(/g) ?? []).length,
    3,
    "one declaration and two waits, and both of them are the ceiling",
  );
  // AND THE COMMENT HOLDS THE CONSTANT'S NUMBER. `15 000` in the prose beside `var SEND_CEILING_MS = 15000;`
  // is what makes the comment the same fact as the code -- the thing R4 found missing.
  const grouped = (n: string) => n.replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  for (const name of ["SEND_DEADLINE_MS", "SEND_CEILING_MS"]) {
    const at = source.indexOf("var " + name + " =");
    assert(at > 0, name + " is not declared in client/conversation.js");
    const value = /var \w+ = (\d+);/.exec(source.slice(at, at + 80))![1];
    const docAt = source.lastIndexOf("/**", at);
    const doc = source.slice(docAt, at);
    assert(
      doc.includes(grouped(value)),
      name + " is " + value + " and the comment above it does not say " + grouped(value),
    );
  }
});
