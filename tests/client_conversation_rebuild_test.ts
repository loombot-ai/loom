// THE CONVERSATION SOCKET REBUILDS ITSELF WHEN A LINK COMES UP UNDER IT (card t20261101-013054-4075).
//
// THE BUG, IN ONE LINE: a page has two ways of being given a link - a LOAD, which constructs everything, and a
// RECONNECT (a repair, a return, a redial), which puts a new connection under the SAME page and constructs
// nothing. The conversation socket was only ever constructed. So a socket whose connection went away was riding
// a link that no longer existed, nothing looked at it, and only a reload brought it back - measured 2026-10-31
// as 'transport ready, send parks, status connecting'.
//
// WHAT IS ASSERTED HERE, in order, and each one is a clause of the card:
//   1. the page subscribes to the link coming up ONCE, at load, and holds ONE socket;
//   2. an event the held socket is already riding rebuilds NOTHING - one rebuild per link-up, which is what
//      keeps a single tab from spending one of the relay's three sockets on a link-up it was already riding;
//   3. an event it is NOT riding rebuilds the exchange BY ITSELF, and the superseded socket is CLOSED;
//   4. the rebuilt socket is WIRED (a frame on it is drawn) and a message sent afterwards LEAVES THE BOX -
//      no reload, which is the whole of the card;
//   5. and the close the page has always handled still rebuilds the same way, through the same one function.
//
// THE MUTANTS THIS FILE EXISTS TO FAIL (see `client/conversation.js` `replaceSocket` and the `platform.onLinkUp`
// subscription beside it):
//   - drop `if (platform.ridingLiveLink(ws)) return;` -> case 2 reds (two sockets for one link-up);
//   - drop the subscription entirely, and instead call `replaceSocket()` from the repair -> case 3 reds (no
//     repair happens in this rig at all: the page is told a link came up, which is what a subscription buys);
//   - forget to close the socket being replaced -> case 3's close assertion reds (and the relay's second slot
//     is spent by a tab that looks idle);
//   - build the replacement anywhere but `openSocket` -> case 4 reds: a socket with no handlers is connected
//     and never updates.
//
// WHY THE STUB PLATFORM: "the link came up" is the relay platform's event, and this rig runs the page's REAL
// script against `tests/fixtures/platform_link_stub.js` (the same substitution `tools/client_build.ts` makes
// for the relay's own build), whose `onLinkUp` collects the hearers so a test can fire one. That the real
// platform fires it on every path that brings a link up is `tests/client_resume_redial_test.ts`'s subject,
// against `client/platform.relay.js` with a real relay under it.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { type Armed, fireArmed, press, runPage, settled, textOf } from "./fixtures/loombot_page.ts";
import { SESSION_LINK_STUB_JS } from "./page_script.ts";

/** The stub's one switch, made on first use (`tests/fixtures/platform_link_stub.js`). */
interface Link {
  dead: boolean;
  alive: boolean;
  redials: number;
  asked: number;
  probes: number;
  /** Whether the socket the page holds is on the connection that is up now. */
  riding?: boolean;
  /** Every hearer of "a link came up", in the order the page registered them. */
  upHeard?: ((gen: number) => void)[];
}

function link(): Link {
  const g = globalThis as unknown as { __link?: Link };
  if (g.__link === undefined) {
    g.__link = { dead: false, alive: true, redials: 0, asked: 0, probes: 0 };
  }
  return g.__link;
}

/** Every `send` frame the page put on the wire, in order. */
function sends(p: { sent: string[] }): { id?: string; text?: string }[] {
  return p.sent.map((s) => JSON.parse(s)).filter((f) => f.type === "send");
}

/** A page with a session open, as a person is looking at it when the link under it is replaced. */
function openPage() {
  const timers: Armed[] = [];
  const p = runPage({ here: "w", timers, script: SESSION_LINK_STUB_JS });
  p.deliver({ type: "state", items: [], queued: [], maxImages: 4 });
  return { p, timers };
}

Deno.test(
  "web: the conversation socket is rebuilt by the page itself when a link comes up under it — once, closed, and carrying the next message",
  async () => {
    const { p } = openPage();
    const l = link();
    l.dead = false;
    l.alive = true;
    // 1. ONE SUBSCRIPTION AT LOAD, AND ONE SOCKET. The count is the property a future path cannot break: the
    //   page does not add a hearer per socket, per session or per switch.
    assertEquals(
      l.upHeard?.length,
      1,
      "the page subscribes to the link coming up once, at load: " +
        JSON.stringify(l.upHeard?.length),
    );
    assertEquals(p.sockets(), 1, "and it holds one socket until something happens to it");
    const first = p.socketsMade()[0];

    // 2. ONE REBUILD PER LINK-UP. This is the first link-up of the page's life (and the shape of every one
    //    after a rebuild): the socket the page holds went down THIS connection, so there is nothing to do.
    l.riding = true;
    (l.upHeard as ((gen: number) => void)[])[0](1);
    await settled();
    assertEquals(
      p.sockets(),
      1,
      "a socket already riding the connection that came up is KEPT - two sockets would spend the relay's " +
        "two-per-device limit for one tab",
    );

    // 3. THE CARD'S CASE. The page holds a socket whose connection is gone, and nothing will ever close it -
    //    the zombie a suspended phone leaves. A link comes up that it is NOT riding. NOTE THAT THE SOCKET STILL
    //    SAYS OPEN, the whole time: `relay/peer_ws.ts` stays OPEN until its stream ends and `finish(1006)` runs,
    //    which is why the RIDE is the fact this rebuild turns on and `readyState` is not - pinned by 'a socket
    //    whose ride is gone is REPLACED even though it still says OPEN', at the end of this file.
    l.riding = false;
    (l.upHeard as ((gen: number) => void)[])[0](2);
    await settled();
    assertEquals(
      p.sockets(),
      2,
      "the page rebuilt the exchange by itself, with no repair and no reload",
    );
    assertEquals(
      first.closed,
      true,
      "and it let go of the socket it left: an exchange nobody closed is this tab spending another tab's socket",
    );

    // 4. THE REBUILT SOCKET IS WIRED, because it came from the one place that wires handlers - and a message
    //    sent now LEAVES THE BOX (what "leaves the box" means here: a `send` frame on the wire).
    p.deliver({
      type: "state",
      items: [{ kind: "agent", blocks: [{ kind: "text", text: "AFTER-THE-REBUILD" }] }],
      queued: [],
      busy: false,
    });
    await settled();
    assertStringIncludes(
      textOf(p.log),
      "AFTER-THE-REBUILD",
      "the rebuilt socket draws what the machine sends it",
    );
    p.nodes.in.value = "after the rebuild";
    press(p.nodes, "Enter");
    await settled();
    const out = sends(p);
    assertEquals(out.length, 1, "the message went out once: " + JSON.stringify(sends(p)));
    assertEquals(out[0].text, "after the rebuild", "with the words the person typed");
  },
);

/**
 * THE ROW MUST FOLLOW THE TRANSPORT, AND A LINK COMING BACK IS WHAT MOVES IT (card t20261031-225429-0414).
 *
 * THE OWNER'S REPORT: a laptop lid closed for twenty minutes, and the page comes back saying `connecting…`
 * FOR EVER - while the sidebar keeps updating, so the transport is alive and only the conversation is
 * missing. A person reads `#status`, so the question this test holds is the one he asked: after the lock's
 * three moments, does that line agree with the transport, or does it only catch up on some later poll?
 *
 * THE THREE MOMENTS ARE THE CARD'S AND THEY ARE NOT SYMMETRIC: the tab is FROZEN first (the renderer stops
 * dead), the network goes away UNDER it (so the exchange dies with nothing watching), and the network comes
 * back BEFORE the tab thaws. What the page wakes to is a socket that says OPEN and is riding a connection
 * that is gone - `relay/peer_ws.ts` stays OPEN until its stream ends - so `readyState` is not the fact and
 * `ridingLiveLink` is.
 *
 * WHAT IS ASSERTED, and in this order: the close leaves the row on `connecting…` (the word the load wrote);
 * the exchange is then dead but not closed, which is the zombie a lock leaves; the link comes back under the
 * page and the exchange is rebuilt; and by the time that exchange has opened - one second, armed here as the
 * page's own timer - the row is the machine's word again, with no reload and no waiting for a poll.
 *
 * THE MUTANT THIS EXISTS TO FAIL: `client/conversation.js` `onOpen`'s `drawWord()`. Delete it and the rebuilt
 * exchange opens onto a page that still says `connecting…` — the owner's screenshot, exactly.
 */
Deno.test(
  "web: after a lock's three moments the status row follows the transport by itself",
  async () => {
    const { p } = openPage();
    const l = link();
    l.dead = false;
    l.alive = true;
    // THE WORD THE ROW OWES A PERSON comes from the session's own state (`drawWord` -> `panelStateOf`), so the
    // page is taught one the way the machine teaches it: the panel's own `sessions` frame.
    p.deliver({
      event: "sessions",
      rows: [{ id: "w", name: "a session", state: "parked", since: Date.now() - 4000 }],
    });
    await settled();
    const known = textOf(p.nodes.status);
    assert(
      known !== "connecting…",
      "the row had the machine's word before the lock: " + JSON.stringify(known),
    );

    // ── MOMENT 1: FROZEN. The exchange's ride is gone and nothing will ever close it, so the page is frozen
    // with a socket it must not trust. Moment 2 is the network under it, which this rig has nothing to do.
    l.dead = true;
    l.alive = false;
    // ── THE CLOSE THE PAGE DOES SEE, which is what a browser reports when a socket dies *before* the freeze
    // lands: `onClose` puts the row back to the load's word, and that is the shape the owner came back to.
    p.closeSocket(1006);
    await settled();
    assertEquals(
      textOf(p.nodes.status),
      "connecting…",
      "a close puts the row back to what the load said - the state the owner woke to",
    );

    // ── MOMENT 3: THE NETWORK FIRST, THEN THE THAW. The relay's link is back under a page that has not
    // reloaded, and the exchange the page holds went down the connection that is gone.
    l.dead = false;
    l.alive = true;
    l.riding = false;
    const heard = l.upHeard as ((gen: number) => void)[];
    heard[heard.length - 1](2);
    await settled();
    assertEquals(p.sockets(), 2, "the link coming back rebuilt the exchange under the page");

    // ── AND THE ROW, WITHIN A SECOND - armed here as the one timer the page would own, because this rig has
    // no wall clock. What is being asked is not "eventually": it is "before any later poll could answer".
    // THE REBUILT EXCHANGE OPENS - the one event the page has that says the transport is carrying again -
    // and that is what the row must follow, before any poll could answer.
    p.openSocket();
    // NO TIMER IS FIRED HERE, AND THAT IS THE ASSERTION: a row that catches up on the next poll is the
    // defect the card names. What is measured is the open's own moment.
    await settled();
    assertEquals(
      textOf(p.nodes.status),
      known,
      "the row agrees with the transport once the rebuilt exchange opens: no reload, no poll, no `connecting…`",
    );

    // ── AND THE NEXT MESSAGE LEAVES THE BOX on that exchange, which is the half a person measures.
    p.nodes.in.value = "after the lid";
    press(p.nodes, "Enter");
    await settled();
    const out = sends(p);
    assertEquals(out.length, 1, "the message went out once: " + JSON.stringify(sends(p)));
    assertEquals(out[0].text, "after the lid", "with the words the person typed");
  },
);

Deno.test(
  "web: a close the page saw still rebuilds the exchange through the same one function",
  async () => {
    const { p, timers } = openPage();
    const l = link();
    l.dead = true;
    l.alive = false;
    // THE OTHER REASON TO BUILD, and the one that existed before this card: the socket itself closes (a close
    // the page SAW, which is what a browser's own `close` gives it), `onClose` asks, and `retry` replaces.
    p.closeSocket(1006);
    await settled();
    assertEquals(p.sockets(), 1, "nothing is built until the retry's own delay is up");
    fireArmed(timers, 1000);
    await settled();
    assertEquals(p.sockets(), 2, "the retry built the replacement, through `replaceSocket`");
    assertEquals(
      p.socketsMade()[0].closed,
      true,
      "and the socket it replaced is closed, not merely forgotten",
    );
  },
);

/**
 * **A SOCKET WHOSE RIDE IS GONE IS REPLACED EVEN THOUGH IT STILL SAYS OPEN** (2026-11-07, MEASURED).
 *
 * THE OWNER'S REPORT WAS `我发现现在我每次发消息relay都重连` - every send reconnected the relay - and it was this
 * clause's absence: an `if (ws.readyState === WebSocket.OPEN) return;` added to the subscription that morning,
 * on the reading that an OPEN socket can still carry a frame. It cannot be trusted, and this is why: on the
 * relay home the conversation socket is a tunnel exchange (`client/platform.relay.js` `openConversationSocket`)
 * whose `readyState` is the peer's own state (`relay/peer_ws.ts`), and it stays OPEN until its stream ends and
 * `finish(1006)` runs - so through the whole window in which its ride is gone it says OPEN. `carriedOn()`
 * against `linkGen` is the only fact the page has about whether the exchange is still on a live connection.
 *
 * WHAT KEEPING IT COSTS is not one lost frame: the frame goes into a dead exchange, `relay/peer_http.ts`
 * refuses it, no ack can come back, and the send's own 4 s deadline then concludes the link is dead and
 * re-dials the relay (`sendTimedOut` -> `retryTheSend` -> `relinkNow` -> `redialNow` -> a new connection ->
 * `linkGen += 1` -> this event again). One send, one relay reconnect, for ever.
 *
 * MUTANT: put `if (ws.readyState === WebSocket.OPEN) return;` back into the subscription in
 * `client/conversation.js` and this reds on "and it is replaced all the same".
 */
Deno.test(
  "web: a socket whose ride is gone is REPLACED even though it still says OPEN",
  async () => {
    const { p } = openPage();
    const l = link();
    l.dead = false;
    l.alive = true;
    const stale = p.socketsMade()[0];
    assertEquals(stale.readyState, 1, "the socket still says OPEN - that is the trap");
    l.riding = false;
    // THE NEWEST HEARER IS THIS PAGE'S: every `openPage` in this file subscribes one more (`upHeard` is the
    // stub's own list and it is process-wide), and firing an older page's hearer would prove nothing here.
    const heard = l.upHeard as ((gen: number) => void)[];
    heard[heard.length - 1](1);
    await settled();
    assertEquals(
      p.sockets(),
      2,
      "and it is replaced all the same: the RIDE is the fact, and `readyState` is not",
    );
    assertEquals(
      stale.closed,
      true,
      "and the one it left is closed, not abandoned - an exchange nobody closed spends this tab's relay socket",
    );
  },
);
