// THE PLATFORM WITH THE LINK QUESTION UNDER A TEST'S CONTROL (cards t20261028-042133-a642 and
// t20261028-032448-c1de).
//
// WHY A STUB AND NOT THE LOCAL PLATFORM. The send half of card c1de is a page behaviour - "at the send
// timeout, if the link is dead, dial and re-send ONCE" - and the page is `client/conversation.js`, which is
// the SAME source on both homes and reaches the world through `./platform.js`. The one thing that differs
// between the homes and cannot be faked from outside is the answer to "is the link dead": on the machine's
// own page the conversation socket IS the link, and on the relay's there is a relay socket under it that can
// be dead while the conversation socket says OPEN. So the test builds the page with THIS file in place of
// `client/platform.js` - the same substitution the relay's own build makes (`tools/client_build.ts`
// `PLATFORM_SEAM`) - and everything else it says is the real local platform's.
//
// THE CONTROL IS ONE GLOBAL, `globalThis.__link`, written by the test:
//   dead     what `linkIsDead` answers (and therefore what `probeLink` cannot rescue)
//   alive    what the ping answers; `true` is a link that carries nothing YET but is reachable
//   silent   the ping is NEVER answered -- the one case the real platform promises cannot happen, and the
//            one the page must survive anyway: a composer waiting on a callback that never comes is the one
//            thing `client/conversation.js` never does (card t20261028-235452-8112)
//   redials  how many times the page asked for a fresh dial, counted here because that is the act under test
//   riding   whether the socket the page holds is riding the connection that is up now: what `ridingLiveLink`
//            answers, and the one thing a rebuild turns on (card t20261101-013054-4075)
//   upHeard  every hearer the page registered with `onLinkUp`, in order - a test fires one by calling it, which
//            is how "the link came up" is made to happen without a relay underneath
//
// IT IS A STUB AND SAYS SO: `linkIsDead(gone)` answers from ONE switch and deliberately ignores the caller's
// evidence, because the real predicate - the thing this stub stands in for - is driven directly, fact by
// fact, in `tests/client_send_retry_test.ts` against `client/platform.relay.js`'s own `linkDead`.
export * from "../../client/platform.js";

/** The one switch, made on first use so a test may set it before or after the page boots. */
function held() {
  const g = globalThis;
  if (g.__link === undefined) {
    g.__link = { dead: false, alive: true, redials: 0, asked: 0, probes: 0 };
  }
  return g.__link;
}

/** ONE ANSWER TO "IS THE LINK DEAD", as the page's own platform would give it. */
export function linkIsDead(_gone) {
  const link = held();
  link.asked = (link.asked || 0) + 1;
  return link.dead === true;
}

/**
 * ONE PING, AND THE ANSWER IT GOT. Resolved on a microtask rather than a timer: this stub answers in one
 * round trip, which is what a relay's edge does - the deadline only matters when nothing comes back, and
 * that case belongs to the platform's own test, not to the page's.
 */
export function probeLink(then) {
  const link = held();
  link.probes = (link.probes || 0) + 1;
  if (link.silent === true) return;
  queueMicrotask(() => then(link.alive === true));
}

/** THE PAGE ASKS FOR A FRESH DIAL. Nothing is dialled here - the page's socket is the rig's. */
export function relinkNow() {
  const link = held();
  link.redials = (link.redials || 0) + 1;
}

/**
 * THE LINK COMING UP, AND WHETHER WHAT THE PAGE HOLDS IS ON IT (card t20261101-013054-4075).
 *
 * `onLinkUp` COLLECTS rather than calls, because on this rig nothing brings a link up: a test does, by firing
 * the hearer it finds here - and the COUNT of hearers is itself an assertion ("the page subscribes once, at
 * load"). `ridingLiveLink` is the same one-switch shape `linkIsDead` above uses, and for the same reason: the
 * fact it stands in for - which connection a socket went down - is the real platform's, and it is driven fact by
 * fact in `tests/client_resume_redial_test.ts` against `client/platform.relay.js`'s own `linkGen`.
 */
export function onLinkUp(fn) {
  const link = held();
  link.upHeard = (link.upHeard || []).concat([fn]);
}

/** ONE ANSWER TO "IS THE SOCKET I HOLD ON THE CONNECTION THAT CAME UP", as the page's own platform gives it. */
export function ridingLiveLink(_socket) {
  return held().riding === true;
}
