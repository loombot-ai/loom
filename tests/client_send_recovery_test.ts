// ONE RECOVERY RULE FOR ONE LOST ACK (card t20261028-195314-f5bf; findings R2 and R3 of
// `docs/relay-review-2026-10-28.md`).
//
// XIAOHU'S REPORT: "no answer from the machine -- your message is still in the box, and Enter sends it
// again", and then the message arrives twice. R1 (`5de0cd5`) made a RE-SEND UNDER THE SAME ID harmless:
// loombot answers a repeated id again and delivers nothing. What R1 cannot reach is the page minting a
// SECOND id for one press, and that had two routes:
//
//   R2  `giveUpOnSend` said "still in the box" and left the frame in `pending`, so the next `onOpen`
//       flushed it -- the person's next Enter was a second message with a new id.
//   R3  `onClose` handed the words back and dropped the id, so the next Enter was a new id -- while
//       `retryTheSend` re-sent under the SAME id. Two answers to one event, chosen by the 4 s clock.
//
// THE ONE RULE, and these four tests are that rule stated four ways: a frame that has LEFT this page goes
// back on the wire under the id it already has; a frame that has NOT left waits in `pending` for the next
// open; and the end of the wait makes the composer the only copy, by taking the frame out of `pending`
// before the sentence is shown.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL (see `client/conversation.js` `onClose`, `giveUpOnSend`):
//   - `onClose` drops the send instead of putting the frame back -> case 1 and case 2 red (they see no
//     second frame, or a second frame with a new id);
//   - put the frame back with a fresh `newSendId` -> case 1's same-id assertion reds;
//   - `giveUpOnSend` leaves the frame in `pending` (the shipped shape) -> case 3 reds: the link's return
//     sends a message the sentence just said had not been sent;
//   - put the frame back on EVERY close without asking whether it left -> case 3's "no frame" and case 2's
//     "one frame" red (a copy that never left would be queued twice).
import { assertEquals, assertStringIncludes } from "@std/assert";
import { type Armed, fireArmed, press, runPage, settled, textOf } from "./fixtures/loombot_page.ts";
import { SESSION_LINK_STUB_JS } from "./page_script.ts";

interface Link {
  dead: boolean;
  alive: boolean;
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

/** A page with a session open and its socket up: what a person is looking at when they press Enter. */
function openPage() {
  const timers: Armed[] = [];
  // THE CLOCK IS THE TEST'S: the ceiling is counted from the press (`Date.now()`), so a test that fired by
  // wall time would be asserting a number the page never armed.
  const clock = { at: 0 };
  const p = runPage({ here: "w", timers, clock, script: SESSION_LINK_STUB_JS });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  return { p, timers, clock };
}

Deno.test(
  {
    name: "web: a socket that dies with a frame on it gets that frame back under its own id",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // R3, THE SHAPE IT ACTUALLY HAPPENS IN: the message left on a socket that was a link, the edge was
      // redeployed under it, and the answer can never come on the socket that died. The id is the one thing
      // that must survive: it is what `answersOurSend` is waiting for and what loombot dedupes by.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;
      timers.length = 0;
      p.nodes.in.value = "mid-flight";
      press(p.nodes, "Enter");
      const first = sends(p);
      assertEquals(first.length, 1, "the frame left on the socket that was a link");

      // THE SOCKET DIES WITH THE FRAME ON IT: nothing can answer it, so the page puts it back.
      l.dead = true;
      p.closeSocket();
      await settled();
      assertEquals(
        p.nodes.in.disabled,
        true,
        "the message is still the page's, so the composer does not come back",
      );

      // THE LINK RETURNS: the socket opens and the SAME message goes out, under the SAME id.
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
      assertEquals(out[1].text, "mid-flight", "with the words the person typed");

      // AND THE ONE ANSWER SETTLES IT, however many attempts carried that id.
      p.deliver({ type: "sent", id: out[0].id, text: "mid-flight", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the answer empties the composer");
      assertEquals(p.nodes.in.disabled, false, "and hands it back");
      assertEquals(sends(p).length, 2, "nothing else is sent");

      // A CLOCK LEFT OVER FROM THE LOST ATTEMPT CANNOT SEND IT AGAIN: the id is no longer in flight.
      const armed = timers.length;
      for (let i = 0; i < armed; i++) timers[i]();
      await settled();
      assertEquals(sends(p).length, 2, "a spent clock says nothing and sends nothing");
    },
  },
);

Deno.test(
  {
    name:
      "web: a close does not hand the box back to a second Enter - one press, one id, one message",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE DUPLICATE R3 PRODUCED: the person, told by a re-enabled composer that the words were theirs to
      // send, pressed Enter again and minted a NEW id for a message the machine may already have taken.
      // Nothing about the press is wrong -- the page should not have offered it.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;
      timers.length = 0;
      p.nodes.in.value = "one press";
      press(p.nodes, "Enter");
      assertEquals(sends(p).length, 1, "the frame left");

      // THE SOCKET DIES. The clock for this send is still armed, and the message is still the page's.
      l.dead = true;
      p.closeSocket();
      await settled();
      // A PRESS WHILE IT IS STILL IN FLIGHT IS REFUSED, even though the box is disabled and a real one would
      // take no keystroke: the guard is the belt to that brace, and a chip or a test can reach the send.
      press(p.nodes, "Enter");
      await settled();
      assertEquals(sends(p).length, 1, "the second press sends nothing");
      assertEquals(p.nodes.in.value, "one press", "and the words are still where they were");

      // THE LINK RETURNS AND THE FRAME GOES BACK OUT, carrying the id it already had.
      l.dead = false;
      p.openSocket();
      await settled();
      const out = sends(p);
      assertEquals(out.length, 2, "one message, and only one, went out again");
      assertEquals(out[1].id, out[0].id, "with one id for the one message");
      p.deliver({ type: "sent", id: out[0].id, text: "one press", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "and the one answer empties the box once");
    },
  },
);

Deno.test(
  {
    name:
      "web: a message given up on is in the box and nowhere else, so the link's return sends nothing",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // R2, AND THE SENTENCE IS THE ASSERTION. "your message is still in the box" is true only if the frame
      // is NOT also waiting in `pending` for the next open -- and it was, so the link's return delivered a
      // message the page had just told the person it had not sent.
      const { p, timers } = openPage();
      const l = link();
      l.dead = true;
      l.alive = false;
      l.redials = 0;
      timers.length = 0;
      p.nodes.in.value = "into the void";
      press(p.nodes, "Enter");
      assertEquals(
        sends(p).length,
        0,
        "a dead link is handed nothing: the frame waits in `pending`",
      );

      // THE FIRST WAIT ENDS: the page repairs the link and keeps waiting for the same message.
      fireArmed(timers, 4000);
      await settled();
      assertEquals(l.redials, 1, "it dialled once");
      // THE SECOND WAIT ENDS: this is the sentence, and it is the last word on this message.
      fireArmed(timers, 15000);
      await settled();
      assertStringIncludes(
        textOf(p.nodes.composermsg),
        "still in the box",
        "the one sentence",
      );
      assertEquals(p.nodes.in.value, "into the void", "the words are in the box");
      assertEquals(p.nodes.in.disabled, false, "and the box is the person's again");

      // **THE LINK COMES BACK AND THE QUEUE HOLDS NOTHING OF OURS**: the sentence is true, not a guess.
      l.dead = false;
      l.alive = true;
      p.openSocket();
      await settled();
      assertEquals(
        sends(p).length,
        0,
        "a message the page said it had not sent is not sent behind the person's back",
      );
      assertStringIncludes(textOf(p.nodes.composermsg), "still in the box", "and it is still said");

      // ONE PRESS, ONE MESSAGE, ONE ID -- the press the sentence asked for is the only frame there is.
      press(p.nodes, "Enter");
      await settled();
      const out = sends(p);
      assertEquals(out.length, 1, "the press sends one message");
      assertEquals(out[0].text, "into the void", "the words that were in the box");
      p.deliver({ type: "sent", id: out[0].id, text: "into the void", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "and one answer settles it");
    },
  },
);

Deno.test(
  {
    name: "web: a frame put back twice is still one id, and no clock of a dead attempt revives it",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE FLAPPING LINK: workerd replaces a Worker, the socket dies, comes back, dies again, all inside
      // the send's fifteen seconds. Each close puts the frame back, and every copy must carry the ONE id --
      // under R1 that is a repeat the machine answers again, under a new id it is a second message.
      const { p, timers } = openPage();
      const l = link();
      l.dead = false;
      l.alive = true;
      l.redials = 0;
      timers.length = 0;
      p.nodes.in.value = "across two redeploys";
      press(p.nodes, "Enter");

      l.dead = true;
      p.closeSocket();
      await settled();
      l.dead = false;
      p.openSocket();
      await settled();
      // THE SECOND DEATH, with the copy on the wire.
      l.dead = true;
      p.closeSocket();
      await settled();
      l.dead = false;
      p.openSocket();
      await settled();

      const out = sends(p);
      assertEquals(out.length >= 2, true, "the frame was put back on each return");
      const ids = [...new Set(out.map((f) => f.id))];
      assertEquals(ids.length, 1, "one press, one id, however many attempts carried it");
      assertEquals(out.every((f) => f.text === "across two redeploys"), true, "and the same words");

      // THE ONE ANSWER ARRIVES LATE, ON A LATER SOCKET, AND SETTLES EVERYTHING.
      p.deliver({ type: "sent", id: ids[0], text: "across two redeploys", uploads: [] });
      await settled();
      assertEquals(p.nodes.in.value, "", "the composer empties");
      assertEquals(p.nodes.in.disabled, false, "and comes back");
      const armed = timers.length;
      for (let i = 0; i < armed; i++) timers[i]();
      await settled();
      assertEquals(new Set(sends(p).map((f) => f.id)).size, 1, "and nothing mints a second id");
    },
  },
);
