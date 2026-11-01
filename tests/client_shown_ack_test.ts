// THE PAGE'S HALF OF A DISPLAY ACKNOWLEDGEMENT (card t20261101-172149-c04c).
//
// ONE SENTENCE OF DESIGN, AND EVERY TEST BELOW IS ONE CLAUSE OF IT: the relay numbers every message it hands this
// page, and the page acknowledges THAT NUMBER - but only when the page is on a screen at the moment the message
// arrives, and only naming the conversation it was showing. A hidden page says nothing, a page showing no
// conversation says nothing, and a page that is frozen says nothing because it never got as far as receiving.
//
// WHY THE CLAUSE ABOUT THE SCREEN IS THE DANGEROUS ONE, and why it is tested first: an acknowledgement suppresses a
// phone's banner, so a page that said it while nobody was looking would silence a person exactly as often as a
// background tab received a message. It is the same failure the deleted `{"peer":"visible"}` claim had, one step
// later in the flow.
//
// WHAT THESE TESTS DO NOT DO: they never ask whether the RELAY believes the acknowledgement. That half is the
// Durable Object's (`loom-hq/apps/loom-relay/tests/relay_notify_test.ts`), and the two halves meet at one frame:
// `{"peer":"shown","session":"...","msg":N}` (`relay/protocol.ts` `encodeShownFrame`), which is asserted here as
// BYTES on the socket - the same reading the relay makes of it.
import { assert, assertEquals } from "@std/assert";
import { deviceSays, joinedPage, until } from "./fixtures/relay_page_rig.ts";

/** The conversation this rig's page is showing, as `client/conversation.js` would have told the platform. */
const SESSION = "20261028T040757-3a1c";

/** The page's module, as much of it as this file asks for. */
interface AckPage {
  showing(session: string): void;
}

/** One acknowledgement's own fields: what the page said about one message. */
interface Ack {
  readonly peer: string;
  readonly session: string;
  readonly msg: number;
}

/** Every acknowledgement on that socket's own channel, in order, decoded. */
function acks(socket: { texts: string[] }): Ack[] {
  return socket.texts
    .filter((text) => text.startsWith('{"peer":"shown"'))
    .map((text) => JSON.parse(text) as Ack);
}

/** A pause that is about the page having had its turn, not about a number anybody promised. */
const settle = () => new Promise((r) => setTimeout(r, 100));

Deno.test("client: a visible page acknowledges each message it received, by the relay's own number", async () => {
  const rig = await joinedPage<AckPage>("shown-ack-visible");
  try {
    rig.page.showing(SESSION);
    // THE NUMBER IS THE RELAY'S AND NOT A COUNT OF THE PAGE'S OWN: the rig's socket numbers everything it hands the
    // page, the hello included (`FakeWebSocket.fromDevice`), and what comes back must be exactly those numbers.
    deviceSays(rig.first, '{"type":"state","items":[]}');
    await until(() => acks(rig.first).length > 0);
    await settle();
    const heard = acks(rig.first);
    assertEquals(
      heard.map((a) => a.msg),
      Array.from({ length: heard.length }, (_, i) => i + 2),
      "the acknowledgement does not name the relay's numbers, in order",
    );
    assertEquals(
      heard[heard.length - 1].msg,
      rig.first.delivered,
      "the tail was not the last message",
    );
    for (const heardOne of heard) assertEquals(heardOne.session, SESSION);
    // NOTHING ELSE WAS SAID ABOUT ANYTHING, and that is a claim about a deletion: no statement about a screen, and
    // no timer that says it again (the only texts on this channel are the acknowledgements).
    assertEquals(
      rig.first.texts.filter((text) => text.includes('"visible"')),
      [],
      "the deleted visibility claim is back on the wire",
    );
    assertEquals(rig.first.texts.filter((text) => text === "ping"), []);
  } finally {
    rig.putBack();
  }
});

Deno.test("client: a HIDDEN page says nothing at all - it may never silence a phone", async () => {
  // MUTANT THIS TEST EXISTS FOR: an `acknowledgeShown` without the `document.visibilityState` read. It would pass
  // every other test in this file, and on the owner's phone it would suppress the banner for every turn whose page
  // happened to be in the background - the exact bug the old stored flag had.
  const rig = await joinedPage<AckPage>("shown-ack-hidden");
  try {
    rig.page.showing(SESSION);
    rig.doc.visibilityState = "hidden";
    deviceSays(rig.first, '{"type":"state","items":[]}');
    // GIVE IT THE TURN A TOLERANT TEST WOULD: the message is delivered and the page is awake, and nothing arrives.
    await settle();
    assertEquals(acks(rig.first), [], "a hidden page acknowledged a message");
    // AND COMING BACK DOES NOT RETROACTIVELY ACKNOWLEDGE IT: the person saw nothing, and a page that repaired the
    // gap on the way back would be claiming they had.
    const missed = rig.first.delivered;
    rig.doc.visibilityState = "visible";
    rig.doc.fire();
    await settle();
    assertEquals(
      acks(rig.first),
      [],
      "the message received while hidden was acknowledged on the way back",
    );
    // AND THE NEXT MESSAGE IS ACKNOWLEDGED, which is the other half of the same fact: a page that comes back
    // answers about what it now receives, not about what it missed.
    deviceSays(rig.first, '{"type":"state","items":[]}');
    await until(() => acks(rig.first).length > 0);
    assert(
      acks(rig.first)[0].msg > missed,
      "the fresh message was not acknowledged with a fresh number",
    );
  } finally {
    rig.putBack();
  }
});

Deno.test("client: a page showing NO conversation acknowledges nothing", async () => {
  // THE PASS-THROUGH CASE (`client/conversation.js` tells the platform `""` for the `new` session): the person is on
  // the picker, no conversation is on the screen, and an acknowledgement would have to name one - so it names none,
  // and the relay sees an unanswered question and DELIVERS. That is the direction every gap in this design falls.
  const rig = await joinedPage<AckPage>("shown-ack-no-session");
  try {
    rig.page.showing("");
    deviceSays(rig.first, '{"type":"state","items":[]}');
    await settle();
    assertEquals(acks(rig.first), [], "a page with no conversation named one anyway");
  } finally {
    rig.putBack();
  }
});

Deno.test("client: the acknowledgement carries an id, a session and the frame's own kind - and no byte of the message", async () => {
  const rig = await joinedPage<AckPage>("shown-ack-shape");
  try {
    rig.page.showing(SESSION);
    deviceSays(rig.first, '{"type":"state","items":[{"n":"a secret sentence"}]}');
    await until(() => acks(rig.first).length > 0);
    const sent = rig.first.texts.filter((text) => text.startsWith('{"peer":"shown"'))[0];
    assertEquals(JSON.parse(sent), { peer: "shown", session: SESSION, msg: 2 });
    assertEquals(Object.keys(JSON.parse(sent)), ["peer", "session", "msg"]);
    // AND NOT ONE BYTE OF THE MESSAGE IT ACKNOWLEDGED: the number is the identity, so the relay never learns - and
    // could not carry - what the message said.
    assert(!sent.includes("secret"), "the acknowledgement quoted the frame it was about");
  } finally {
    rig.putBack();
  }
});
