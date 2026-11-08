// THE TWO RULES THIS CARD UNIFIED, HELD BY THE SOURCE (card t20261028-195314-9682, findings R5 and R6 of
// docs/relay-review-2026-10-28.md).
//
// WHY THE SOURCE AND NOT A BEHAVIOUR. Both rules are statements about WHERE something is written - one
// predicate, one act - and a second spelling of either is green in every behavioural test this tree has. These
// are the only tests that can see the mistake being made again.
//
// ---- R6: ONE PREDICATE, AND EVERY CALLER ASKS IT ----
//
// The question "is there a handshaken link?" is `upNow(held)`, and it is the only place in
// client/platform.relay.js that may spell `ready === true`. It used to be FOUR SPELLINGS under two names -
// `tunnelUp`, `upNow`, and an inline copy inside each of `redialRefused` and `handshakeExpired` - plus a fifth
// copy in `linkDead`'s own prose, and `tunnelUp`'s `held !== undefined` answered a case the other three did
// not. That drift is invisible to every behavioural test in this tree: a fifth spelling added tomorrow is
// green everywhere else, which is why THIS file reads the source. It is the same move
// `tests/client_redial_test.ts` makes on the retry window.
//
// TWO READERS OF THE SAME WORD ARE NOT COPIES, and they are named here so a later lane does not "fix" them:
// `renewalGuard.due` and `absentStep` read the PHASE off a STATUS (`phase !== "ready"`), which is a report
// ABOUT the peer rather than a link in the page's hand. `relay/peer.ts` owns that word.

import { assert, assertEquals } from "@std/assert";

const SOURCE = new URL("../client/platform.relay.js", import.meta.url);

/** The file's CODE with its comments removed: this file judges what runs, never what is explained. */
async function code(): Promise<string> {
  const source = await Deno.readTextFile(SOURCE);
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

Deno.test("client: `ready === true` is spelled once, and the one spelling is `upNow(held)`", async () => {
  const text = await code();
  const spellings = text.match(/\.ready\s*===\s*true/g) ?? [];
  assertEquals(
    spellings.length,
    1,
    "the predicate is spelled " + spellings.length +
      " times; it is `upNow(held)` and it must be the only one",
  );
  assert(
    /function upNow\(held\)/.test(text),
    "the one spelling is not `upNow(held)`, so no caller can ask the one predicate",
  );
});

Deno.test("client: nothing reaches around the predicate, and the deleted name has not come back", async () => {
  const text = await code();
  // MUTANT: A FIFTH SPELLING. `client.ready` was the shape of three of the four copies; the predicate reads
  // its link through its OWN argument, so the module variable must never be asked directly again.
  assertEquals(
    (text.match(/client\.ready/g) ?? []).length,
    0,
    "client.ready is read outside upNow: the predicate has a second spelling again",
  );
  // MUTANT: A DELETED NAME THAT CREEPS BACK. `tunnelUp` is gone; a new alias is a second name for one
  // question, which is what R6 deleted.
  assertEquals(
    (text.match(/tunnelUp/g) ?? []).length,
    0,
    "tunnelUp is back, so one question has two names",
  );
  // THE DECLARATION PLUS THE FIVE CALLERS (2026-10-31, card t20261031-205359-a5bd). Each one is a
  // different question about the link IN HAND, and the count is here so a SIXTH has to argue itself:
  //   send, at the door     a request made before the handshake QUEUES rather than being refused: the
  //                         client object exists before its link does (`upNow`'s own measurement, 2026-10-21)
  //   send, on the flush    a queued send woken by `joined` goes BACK in the queue, because the tunnel's key
  //                         is made a message later and `client.call` in that gap is refused (2026-10-29)
  //   askForLease           THE RENEWAL'S OWN RE-DIAL (3730e53, 2026-10-30): a renewal is NOT a reconnect, so
  //                         the arm keeps the socket and asks for a dial only when there is no link left to
  //                         keep. Without the question it would redial a page whose link is up - the
  //                         reconnect the paragraph above `armRenewal` exists not to be.
  //   linkIsDead            the status line's answer: `linkDead({up: upNow(client), dialing: ...})`
  //   resumeOnVisible       a page back from a hidden tab, before it probes: `resumeStep(upNow(client))`
  //   onLinkUp              a hearer arriving AFTER the link did is answered at once rather than at the next
  //                         connection - "is there a link NOW" is the same one predicate (2026-11-01, card
  //                         t20261101-013054-4075, where a page builds its socket at load and may join first)
  //   whenHandshaken        A LINK THAT HAS ANSWERED IS NOT YET ONE A STREAM CAN RIDE (2026-11-07, the phone's
  //                         connect/disconnect loop). A socket built inside a link-up asks this to know whether
  //                         it must wait for the handshake or may ask at once; the alternative is the same
  //                         question spelled as a flag fed by a status, which is one tick stale and would make
  //                         every socket wait a second for a link that is already good.
  //   handshakeAnswered     the status handler's drain of those waiters: the ONE place this page learns the
  //                         handshake has landed (or that the link left instead). It is the same predicate asked
  //                         about the link IN HAND, which is why it is not a second spelling.
  // A CALLER THAT STOPS ASKING IS A RED TOO, and the number has moved for a reason every time: it was six
  // until card t20261029-022715-5649 deleted the two that asked it about a dial the page had decided had
  // failed (the refused-dial budget and the expired handshake clock), four after 7e7aba8's one clock, five
  // when the `joined` flush had to re-check (3616551), seven with the link-up event (2026-11-01), and nine
  // with the handshake wait a link-up's own socket needs (2026-11-07). No move was a number nudged to make a run
  // green.
  assertEquals(
    (text.match(/upNow\(/g) ?? []).length,
    9,
    "upNow is asked from the wrong number of places: " + (text.match(/upNow\(/g) ?? []).join(","),
  );
});

Deno.test("client: a re-dial is ONE act, ONE way to let a client go, and ONE counter", async () => {
  const text = await code();
  // THE DECLARATION IS NOT A WRITER.
  const body = text
    .split("\n")
    .filter((line) => !/^let client = null/.test(line))
    .join("\n");
  // MUTANT: A SECOND WRITER OF `client = null`. There were three - the refusal window, the absent window,
  // and the renewal's arm - and the third did not stop the peer it dropped. `redialNow` is the only place.
  assertEquals(
    (body.match(/client = null/g) ?? []).length,
    1,
    "client = null is written somewhere other than the one act: " +
      (body.match(/client = null/g) ?? []).length,
  );
  // MUTANT: A TRIGGER THAT SPELLS THE ACT AGAIN INSTEAD OF ASKING FOR IT. `dropRefusedClient` is called from
  // `redialNow` and from nowhere else; `startRemote` from `redialNow` and from the page's first boot.
  assertEquals(
    (text.match(/dropRefusedClient\(\);/g) ?? []).length,
    1,
    "dropRefusedClient is called from more than the one act",
  );
  assertEquals(
    (text.match(/startRemote\(\);/g) ?? []).length,
    1,
    "a second place dials a fresh link: the act is redialNow",
  );
  // MUTANT: A SECOND COUNTER. `relinks` is the number a person reads, and it moves in one place.
  assertEquals(
    (text.match(/relinks \+= 1/g) ?? []).length,
    1,
    "relinks is moved outside redialNow",
  );
});
