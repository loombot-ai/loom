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
//      keeps a single tab from spending both of the relay's two sockets;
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
import { assertEquals, assertStringIncludes } from "@std/assert";
import { type Armed, fireArmed, press, runPage, settled, textOf } from "./fixtures/loomd_page.ts";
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

    // 3. THE CARD'S CASE, AS IT WAS MEASURED (2026-10-31: 'transport ready, send parks, status connecting').
    //    A socket built while there was no tunnel parks its upgrade request in `whenCarried`, which is answered
    //    ONCE - so a connection that dies before it carries that request leaves the socket CONNECTING for ever,
    //    and nothing will ever close it: there is no tunnel under it to report an end. `readyState` is 0, and
    //    THAT is the fact the page can see (see the predicate in `client/conversation.js`).
    l.riding = false;
    first.readyState = 0;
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
 * THE OWNER'S INTERMITTENT REPORT, AS A WINDOW RATHER THAN A PATCH (2026-11-07): the message IS in the
 * transcript, and the line beside the box said it had not been sent. One of the ways that happens is that a
 * link-up throws a WORKING exchange away: `linkGen` is a counter bumped on every up-transition, a lease renewal
 * that re-dials under the page included, and every swap is a beat in which a frame already on the wire loses the
 * answer it was sent for -- the machine answers the socket the send ARRIVED on, and the close the swap causes is
 * delivered to nobody (`openSocket` guards every handler with `s === ws`).
 *
 * MUTANTS THAT RED THIS TEST:
 *   - drop `if (ws.readyState === WebSocket.OPEN) return;` from the subscription -> a socket that can still carry
 *     a frame is swapped for a counter, and "a socket that can still carry a frame is KEPT" reds;
 *   - keep the guard but drop what makes keeping it safe (the close path in case 5) -> this test's second half
 *     reds: nothing would ever rebuild the exchange it kept.
 */
Deno.test(
  "web: a link-up does not throw away a socket that is still OPEN - and its own close rebuilds it",
  async () => {
    const { p, timers } = openPage();
    const l = link();
    l.dead = false;
    l.alive = true;
    l.riding = false;
    // THE NEWEST HEARER IS THIS PAGE'S: every `openPage` in this file subscribes one more (`upHeard` is the
    // stub's own list and it is process-wide), and firing an older page's hearer would prove nothing here.
    const heard = l.upHeard as ((gen: number) => void)[];
    heard[heard.length - 1](1);
    await settled();
    assertEquals(
      p.sockets(),
      1,
      "a socket that can still carry a frame is KEPT when the generation under it moves",
    );

    // AND NOTHING IS LOST BY KEEPING IT. Its own tunnel reports its ending (`relay/peer_ws.ts`: a stream that
    // ends without a close frame is `error` then `close` 1006), so the page's own close handler puts back the
    // frame that had left and arms the rebuild - the same one function, one beat later.
    p.nodes.in.value = "across a renewal";
    press(p.nodes, "Enter");
    const out = sends(p);
    assertEquals(out.length, 1, "the message went out on the exchange that was kept");
    p.closeSocket(1006);
    await settled();
    fireArmed(timers, 1000);
    await settled();
    assertEquals(p.sockets(), 2, "its own close rebuilt the exchange, through `replaceSocket`");
    p.openSocket();
    await settled();
    const again = sends(p);
    assertEquals(again.length, 2, "and the frame that had gone was put back on the new one");
    assertEquals(again[1].id, out[0].id, "under the SAME id - one press, one message");
  },
);
