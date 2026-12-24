// The conversation socket rebuilds itself when a link comes up under it. A page is given a link two
// ways: a LOAD, which constructs everything, and a RECONNECT (a repair, a return, a redial), which puts
// a new connection under the same page and constructs nothing -- so the socket has to follow the link.
//
// Asserted, in order:
//   1. the page subscribes to the link coming up ONCE, at load, and holds ONE socket;
//   2. an event the held socket is already riding rebuilds NOTHING, so one tab never spends a second
//      of the relay's three sockets on a link-up it was already riding;
//   3. an event it is NOT riding rebuilds the exchange by itself, and the superseded socket is CLOSED;
//   4. the rebuilt socket is WIRED (a frame on it is drawn) and a message sent afterwards leaves the
//      box, with no reload;
//   5. a close still rebuilds the same way, through the same one function.
//
// The mutants (`client/conversation.js` `replaceSocket` and its `platform.onLinkUp` subscription):
// dropping the `ridingLiveLink` early return reds case 2; dropping the subscription, or not closing the
// replaced socket, reds case 3; building the replacement anywhere but `openSocket` reds case 4.
//
// The page's real script runs against `tests/fixtures/platform_link_stub.js` (the substitution
// `tools/client_build.ts` makes for the relay build), whose `onLinkUp` lets a test fire the event.
// That the real platform fires it on every path that brings a link up is
// `tests/client_resume_redial_test.ts`'s subject.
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
 * The status row follows the transport, and a link coming back is what moves it. A locked laptop
 * gives three moments in this order: the tab is FROZEN, the network goes away under it, and the network
 * comes back before the tab thaws. The page wakes to a socket that says OPEN while riding a connection
 * that is gone (`relay/peer_ws.ts` stays OPEN until its stream ends), so `ridingLiveLink`, not
 * `readyState`, is the fact.
 *
 * Asserted in order: the close leaves the row on `connecting…`; the exchange is then dead but not
 * closed; the link comes back and the exchange is rebuilt; and once it has opened the row shows the
 * machine's word again, with no reload and no poll. Deleting `drawWord()` from `onOpen` in
 * `client/conversation.js` reds this.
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
    // lands: `onClose` puts the row back to the load's word.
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
 * A socket whose ride is gone is replaced even though it still says OPEN. On the relay home the
 * conversation socket is a tunnel exchange whose `readyState` is the peer's own (`relay/peer_ws.ts`),
 * which stays OPEN until its stream ends, so `carriedOn()` against `linkGen` is the only fact the page
 * has. Keeping it would cost a relay reconnect per send: the frame goes into a dead exchange, no ack
 * comes back, and the send's 4 s deadline re-dials (`sendTimedOut` -> ... -> `redialNow`), which fires
 * this event again. An `if (ws.readyState === WebSocket.OPEN) return;` in the subscription in
 * `client/conversation.js` reds this.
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
