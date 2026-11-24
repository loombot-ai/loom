// ONE RETRY, AND ONLY THEN THE TRUTH (card t20261123-212727-7052).
//
// THE FACT THE CARD IS BUILT ON, measured 2026-11-24: the daemon's device socket disappears underneath it at 10-30
// minute intervals with no close frame (225 of ~276 of its redials are `after 0 failures`), and a control socket
// to a host that is not Cloudflare died three times in the same 52 minutes - so the local path is the cause and
// the machine will keep losing this socket. The relay's link is back in about 300ms. What a person must not see is
// that 300ms, and the page's answer to it is one quiet retry.
//
// SO THE THREE THINGS PINNED HERE, and each is a mutant:
//
//   two retries, or a cadence   -> `made.length` is 2 after the retry, and still 2 after the sentence. The window
//                                  is `ABSENT_REREADS` (1) and `ABSENT_GAP_MS` (500), and `relay/peer.ts` STOPS the
//                                  peer on `NO_DEVICE_CLOSE`, so a third socket can only be this page asking again.
//   a sentence at the FIRST answer -> `heard` holds nothing while the retry is in flight. A page that says
//                                  "there is no machine" on one answer is the state the card deletes.
//   a failure on the retry's success -> the machine attaching to the retry's socket produces NO sentence at all:
//                                  the absence was a blip, so there is no event to report.
//
// WHY THIS IS ITS OWN FILE, which is not a filing preference: these two tests count sockets in `FakeWebSocket.made`,
// which is static for a whole test FILE. Every page in this tree arms a timer when it says its sentence
// (`sayAbsent` -> `readAgain`), so a page left behind by an earlier test in the same file dials again ten seconds
// later and pushes a socket into that list under a later test's feet. MEASURED: written inside
// `client_resume_redial_test.ts`, `made[1]` was another page's stray dial, the device said hello to a socket
// nobody was reading, and the run failed for a reason that had nothing to do with this code. One file is one
// process, and the count belongs to these tests alone.
import { assertEquals } from "@std/assert";
import { NO_DEVICE_CLOSE } from "../relay/protocol.ts";
import { attachDevice, FakeWebSocket, joinedPage, until } from "./fixtures/relay_page_rig.ts";

/** The page's own module, as much of it as these two tests read. */
interface OneRetryPage {
  /** The gap between the relay's answer and the page's one fresh dial. */
  ABSENT_GAP_MS: number;
  /** The words a person reads once that dial was answered the same way: this page's, not the relay's. */
  UNREACHABLE_SENTENCE: string;
  /** The word `#status` is owed - `""` is drawn as `connecting…` by `client/conversation.js`. */
  linkSaid(): string;
  /** The press that starts the asking again - and the one call that clears the sentence's timer (see below). */
  askAgain(): boolean;
  onSaid(fn: (what: { ok: boolean; why?: string }) => void): void;
}

function phase(): string {
  const held = (globalThis as unknown as { __peer?: { phase?: string } }).__peer;
  return held === undefined || held.phase === undefined ? "" : String(held.phase);
}

Deno.test(
  {
    name:
      "client: the relay says there is no machine - ONE retry, and nothing is said until it answers",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const rig = await joinedPage<OneRetryPage>("one-retry");
      const heard: Array<{ ok: boolean; why?: string }> = [];
      rig.page.onSaid((what) => heard.push(what as { ok: boolean; why?: string }));
      try {
        // THE MOMENT: the relay holds no device socket for this credential, and says so with its own close.
        rig.first.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        await until(() => phase() === "stopped", 3000);
        // ONE FRESH DIAL, made by the window's own timer (`readAgain` at `ABSENT_GAP_MS`) and by nothing else.
        await until(() => FakeWebSocket.made.length >= 2, rig.page.ABSENT_GAP_MS + 3000);
        // AND IT IS ONE. `relay/peer.ts` STOPS the peer on this code, so a second socket could only have come from
        // this page's own cadence - and a cadence BEFORE the sentence is the polling the card forbids.
        assertEquals(
          FakeWebSocket.made.length,
          2,
          "the page dialled more than once before it said anything",
        );
        // NOTHING SAID AND NOTHING CONCLUDED: what a person sees while the retry runs is the ordinary connecting
        // word, not a sentence and not an error. (`""` is what `client/conversation.js` draws as `connecting…`.)
        assertEquals(
          heard.filter((w) => w.ok === false),
          [],
          "the first answer reached a person as an error",
        );
        assertEquals(rig.page.linkSaid(), "", "the page claimed a state it had not concluded");
        // THE SAME ANSWER AGAIN, on the socket the retry dialled: that is the SECOND failure, and only now is the
        // sentence owed.
        const retry = FakeWebSocket.made[1];
        await until(() => retry.readyState === FakeWebSocket.OPEN);
        retry.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        await until(() => heard.some((w) => w.ok === false), 5000);
        const said = heard.filter((w) => w.ok === false);
        assertEquals(said.length, 1, "the page said its sentence " + said.length + " times");
        assertEquals(
          said[0].why,
          rig.page.UNREACHABLE_SENTENCE + " (why=no-machine)",
          "the sentence a person reads is not the one this page owns: " + String(said[0].why ?? ""),
        );
        // AND IT COST NO THIRD DIAL: the next ask is the slow cadence, ten seconds away.
        assertEquals(FakeWebSocket.made.length, 2, "the sentence was followed by another dial");
        // AND THE PAGE IS LEFT WITH NOTHING ARMED. `sayAbsent` armed a ten-second ask, and a timer that outlives
        // this test fires into the NEXT one's `FakeWebSocket.made` - measured here: the second test's `made[1]` was
        // this page's stray dial, the device said hello to a socket nobody was reading, and the run failed five
        // seconds later for a reason that had nothing to do with the code. A person's press is the one call that
        // clears that timer without changing what this test measured, which is why it is used for the teardown.
        rig.page.askAgain();
      } finally {
        rig.putBack();
      }
    },
  },
);

Deno.test(
  {
    name: "client: a retry that is answered is INVISIBLE - no sentence, no error, the link is up",
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      // THE WHOLE POINT OF THE RETRY: the machine was never gone, so there is no event to report. A page that said
      // "could not reach the machine" here would be putting a 300ms blip in front of a person.
      const rig = await joinedPage<OneRetryPage>("retry-answered");
      const heard: Array<{ ok: boolean; why?: string }> = [];
      let joinedAfter = 0;
      rig.page.onSaid((what) => {
        const seen = what as { ok: boolean; why?: string };
        heard.push(seen);
        if (seen.ok === true) joinedAfter += 1;
      });
      try {
        rig.first.serverClose(NO_DEVICE_CLOSE.code, NO_DEVICE_CLOSE.reason);
        await until(() => phase() === "stopped", 3000);
        await until(() => FakeWebSocket.made.length >= 2, rig.page.ABSENT_GAP_MS + 3000);
        // AND IT IS ONE, asserted rather than assumed: `made[1]` is only this page's retry while nothing else has
        // dialled, and a count that is wrong here must fail as a count rather than as a socket nobody answers.
        assertEquals(
          FakeWebSocket.made.length,
          2,
          "another page's dial is in this test's socket list",
        );
        const retry = FakeWebSocket.made[1];
        await until(() => retry.readyState === FakeWebSocket.OPEN);
        // THE MACHINE IS BACK, on the socket the retry dialled.
        const before = joinedAfter;
        attachDevice(retry);
        await until(() => joinedAfter > before, 5000);
        // NOTHING WAS SAID ABOUT THE ABSENCE, and the line claimed nothing either.
        assertEquals(
          heard.filter((w) => w.ok === false),
          [],
          "a machine that came back inside the retry was reported as a failure",
        );
        assertEquals(
          rig.page.linkSaid(),
          "",
          "a page that is up claimed it had concluded something",
        );
      } finally {
        rig.putBack();
      }
    },
  },
);
