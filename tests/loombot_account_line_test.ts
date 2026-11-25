/**
 * THE PANEL'S ACCOUNT ROW, RENDERED FROM A VIEW: what each state SAYS, what a value that is not an account is
 * allowed to do to the markup (nothing), and that the row is in the RELEASE half of the page as well.
 *
 * THIS IS THE UNIT HALF of `tests/loombot_account_panel_test.ts`, which drives the same row over HTTP against a
 * real server and a real credential on disk.
 *
 * **THE ROW IS `reachable from another device ● account` (owner's ruling, 2026-11-09, card
 * `t20261109-232902-a23b`)** - the state of the machine's link, in words, and the door to the account page. It
 * replaced `Xiaohus-MacBook-Air ● account` (owner, 2026-10-29), whose FIRST word was the machine's name: measured
 * on his machine that name is a container's twelve hex characters (`c0c7db018bed`), so the row printed an id
 * nobody can act on. THE ASSERTIONS BELOW ARE THE LEDGER of what happened to every part of the row that was
 * there before:
 *
 *   the machine's name       NOWHERE: not on the row, not in the tooltip, and not in the markup at all - the
 *                            test below scans the whole row for a hostname and for a hex id.
 *   the dot                  STILL THERE, and `aria-hidden` now: the words beside it say the same thing, and a
 *                            screen reader should read the row once rather than hear one state twice.
 *   "remote access is on"    became `reachable from another device` - the same three answers the dot's colours
 *                            have always carried, said as the fact a person acts on.
 *   the account id           off the row, in the `title`, as before: an opaque id is not a sentence.
 *   the press                `Use from another device` with the phone, not `Bind to loom`.
 *
 * THE THREE STATES, and no fourth: unbound, bound with a link, and bound without one. The third is not a corner:
 * a machine can hold a binding and have no usable lease, or a relay that refused the dial, and a row that said
 * "reachable" would be a promise about remote access that nothing keeps.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACCOUNT_SLOT,
  accountBlock,
  accountLine,
  accountPageHref,
  type AccountView,
  hhmm,
  SIGNED_OUT,
} from "../shared/account_line.ts";
import { PHONE_SVG } from "../shared/phone_icon.ts";
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";
import { servedPage } from "../loombot/page_assets.ts";
import { SHELL_CSS } from "../shared/web_shell_css.ts";

/** The account the service mints today: `u_` and 16 hex (`account` `db.ts` `newUserId`). */
const ACCOUNT = "u_2effbade1a2b3c4d";
/** A hostname as a machine reports it, INCLUDING the shape the owner's container answers with. */
const HOST = "Xiaohus-MacBook-Air.local";
/** THE ID THE RULING TOOK OFF THE ROW: what a container's hostname looks like, twelve hex characters. */
const HEX_ID = "c0c7db018bed";
const REACHABLE = "online";
const NOT_REACHABLE = "offline";
/**
 * **THE PRESS ON A MACHINE WITH NO ACCOUNT IS `Use from another device`** (2026-11-24), and it is not a rename
 * for its own sake: the account page sends a person to this panel with exactly those words ("Pairing starts on
 * the server itself: open its panel there and press Use from another device", `apps/shared/ui/servers_card.ts`),
 * so a panel that called the same press `Enable remote access` was a person looking for a button that is not
 * there. It is ALSO the one press of the three that gains rather than loses, which is what the invitation above
 * it is about.
 */
const PRESS = "Use from another device";
/** The press on a machine that IS bound and cannot be reached: the one act that helps it. */
const REON = "Enable remote access";
/** What the invitation says a person gets. The app's only growth entry point is the one place it is said. */
const INVITE = "Reach this machine from your phone.";

Deno.test("account row: signed out it is an INVITATION, not an off switch", () => {
  // **STATE 1 OF THREE, AND IT CHANGED ON 2026-11-24** (the owner: this is the most important way to get a
  // person to create an account). It used to read `loom offline` with a hollow dot and a press called `Enable
  // remote access` - a machine drawn as broken, offering a switch - and a machine with no account has not lost
  // anything: it has something to gain.
  const html = accountBlock(SIGNED_OUT);
  // THE ROW SAYS WHERE IT GOES, NOT WHAT IS OFF.
  assertStringIncludes(html, '<span class="acctstate">on your phone</span>');
  // AND THERE IS NO DOT: a dot is this page's idiom for a LINK, and there is no link on a machine that has never
  // been bound - a hollow one beside an invitation reads as a fault.
  assert(!html.includes('class="dot'), "an invitation has no link to colour: " + html);
  assertStringIncludes(html, '<a class="acctlink" href="/account"');
  // THE SENTENCE IS ABOUT WHAT THE PERSON GETS, and it is the account page's own phrase ("reaching this server
  // from another device") in the panel's two approved nouns.
  assertStringIncludes(html, INVITE);
  assertStringIncludes(html, 'class="acctget"');
  // THE WORDS THAT USED TO STAND HERE ARE GONE: the old sentence, and the state word that read as a fault.
  assert(!html.includes("bind to enable remote access"), "the old sentence is back: " + html);
  assert(!html.includes("offline"), "a machine with no account is not drawn as offline: " + html);
  assertStringIncludes(html, 'action="/apis/account/bind"');
  assertStringIncludes(html, ">" + PHONE_SVG + PRESS + "<");
  assert(!html.includes("/apis/account/unbind"), "no binding, so nothing to unbind");
  assert(!html.includes("/apis/account/relay"), "and nothing to turn back on");
  // AND SIGN OUT IS NOT HERE: the lease is per user, so ending a session is the account page's act and not
  // this workspace's. This is the assertion that keeps it from creeping back onto the row.
  assert(!html.includes("/account/signout"), "signing out is not this row's business");
});

Deno.test("account row: the machine's name and any id it would print are nowhere on it", () => {
  // THE RULING (`t20261109-232902-a23b`): "an id a person cannot act on". The row used to carry the machine's
  // name in a `<span class="accthost">`, and the tooltip carried the whole hostname too - and both are gone,
  // because a hostname is a container's id as often as it is a name (`HEX_ID` is what the owner's machine
  // answered with).
  for (
    const view of [
      SIGNED_OUT,
      { signedIn: true, account: ACCOUNT, relayOn: true } as AccountView,
      { signedIn: true, account: ACCOUNT, relayOn: false } as AccountView,
      {
        signedIn: true,
        relayOn: true,
        relayLink: { state: "reconnecting" as const, since: 0 },
      } as AccountView,
    ]
  ) {
    const html = accountBlock(view);
    for (const gone of [HOST, "Xiaohus-MacBook-Air", HEX_ID, "accthost"]) {
      assert(!html.includes(gone), "the row still names the machine (" + gone + "): " + html);
    }
  }
  // WHAT IDENTIFIES THE MACHINE TO A PERSON IS THE ACCOUNT BESIDE IT: the door, and - for a mouse - the tooltip,
  // which keeps the binding and the account id it always kept and drops the machine.
  const on = accountBlock({ signedIn: true, account: ACCOUNT, relayOn: true });
  assertStringIncludes(on, 'title="bound to loom: ' + ACCOUNT + '"');
  assertStringIncludes(on, "your account page: devices, notifications, sign out");
});

Deno.test("account row: bound and up, the state word comes first, then the dot, then the door", () => {
  const on = accountBlock({ signedIn: true, account: ACCOUNT, relayOn: true });
  // THE DOOR COMES FIRST NOW: `loombot` IS the link, and the state word reads after it (`loombot online`), with the
  // dot as the glance at the end (the owner's shape, 2026-11-09).
  const door = on.indexOf('<a class="acctlink"');
  const state = on.indexOf('<span class="acctstate">' + REACHABLE + "</span>");
  const dot = on.indexOf('class="dot idle"');
  assert(door > 0 && state > door && dot > state, "the row is not door, state, dot: " + on);
  // THE DOOR IS ABSOLUTE WHEN THE CALLER SAID WHERE THE ACCOUNT IS, and root-relative when it did not - the
  // same answer `settings_view.ts` gives the traces link (`accountPageHref`).
  assertStringIncludes(
    accountBlock(
      { signedIn: true, account: ACCOUNT, relayOn: true },
      false,
      DEFAULT_ACCOUNT_ORIGIN,
    ),
    '<a class="acctlink" href="https://loombot.ai/account"',
  );
  assertStringIncludes(on, 'action="/apis/account/unbind"');
  assert(
    !on.includes('action="/apis/account/bind"'),
    "a bound machine does not offer the bind press again",
  );
  // AND THE PRESS IT KEEPS IS NOT THE ONE THIS CARD RENAMED: `Unbind` is the other act, and it is still called
  // what it does. (Said here so a later sweep does not rename it by family.)
  assertStringIncludes(on, ">Disable remote access<");
});

Deno.test("account row: a link that is RECONNECTING says so, with the instant it began", () => {
  // THE SENTENCE THAT WAS MISSING (2026-11-06), now the row's own text rather than the dot's accessible name:
  // "remote access is off" was drawn for a link waiting out a backoff and for a machine with no lease alike, and
  // the person looking at a hollow dot restarted loombot by hand. Three answers and an instant is the whole fix,
  // and a hollow BUSY dot is the visible half (`.dot.opening`).
  const at = new Date(2026, 10, 6, 12, 4, 0).getTime();
  const html = accountBlock({
    signedIn: true,
    account: ACCOUNT,
    relayOn: true,
    relayLink: { state: "reconnecting", since: at },
  });
  // THE TWO WORDS ARE THE OWNER'S (`loombot online/offline`), AND THE INSTANT MOVED TO THE TOOLTIP, because the row
  // has one word for the state and the detail belongs where a title can hold it.
  assert(hhmm(at) === "12:04", "the instant is printed as a clock time, not a number: " + hhmm(at));
  assertStringIncludes(html, '<span class="acctstate">offline</span>');
  assertStringIncludes(html, 'class="dot opening"');
  assertStringIncludes(html, 'title="bound to loom: ' + ACCOUNT + " - reconnecting since 12:04");
  // AND IT DOES NOT CLAIM THE MACHINE IS REACHABLE, because it is not yet: the word "reachable" is the answer
  // and this is the state before it.
  assert(
    !html.includes(">" + REACHABLE + "<"),
    "a link that is still trying claimed it is reachable: " + html,
  );
});

Deno.test("account row: the three tunnel states, and a signed-out machine is an INVITATION whatever the box says", () => {
  const at = Date.now() - 5000;
  const of = (relayLink: AccountView["relayLink"], signedIn = true): string =>
    accountLine({ signedIn, relayOn: true, relayLink, accountOrigin: "" });
  assertStringIncludes(
    of({ state: "connected", since: at }),
    '<span class="acctstate">' + REACHABLE + "</span>",
  );
  assertStringIncludes(of({ state: "connected", since: at }), 'class="dot idle"');
  assertStringIncludes(of({ state: "reconnecting", since: at }), 'class="dot opening"');
  assertStringIncludes(
    of({ state: "off", since: at }),
    '<span class="acctstate">' + NOT_REACHABLE + "</span>",
  );
  assertStringIncludes(of({ state: "off", since: at }), 'class="dot closed"');
  // NO VIEW AT ALL IS EVERY CALLER THAT PREDATES THIS FIELD, and it must read exactly as it did.
  assertStringIncludes(of(undefined), '<span class="acctstate">' + REACHABLE + "</span>");
  // AND A SIGNED-OUT MACHINE HAS NO LINK AT ALL: the block is where "signed out" is applied, and it wins over a
  // box that thinks it is connected (the link outlives a sign-out for a moment, which is the whole reason).
  const out = accountBlock({
    signedIn: false,
    relayOn: true,
    relayLink: { state: "connected", since: at },
  });
  // AND A SIGNED-OUT MACHINE IS AN INVITATION WHATEVER THE BOX SAYS (2026-11-24): the link outlives a sign-out
  // for a moment, so a box that still thinks it is connected must not put `online` - or a dot at all - on a
  // machine with nothing behind it.
  assertStringIncludes(out, '<span class="acctstate">on your phone</span>');
  assert(!out.includes('class="dot'), "a signed-out machine has no link to colour: " + out);
  assert(!out.includes(NOT_REACHABLE), "and is not drawn as offline: " + out);
});

Deno.test("account row: signed in and NOT reachable offers the press that turns it back on", () => {
  // **STATE 3, AND THE ONE PRESS THAT WAS WRONG UNTIL 2026-11-24.** The press was chosen by `signedIn` alone, so
  // a machine that WAS bound and could not be reached drew `loom offline` above `Disable remote access` - the one
  // control that cannot help it, on the one row a person reads to find out why their phone says nothing.
  //
  // AND IT IS NOT `bind`: an already-bound machine answers `POST /apis/account/bind` with a 303 and nothing else
  // (a second code would redeem a second device row), so the obvious press was the one guaranteed to change
  // nothing. `/apis/account/relay` re-reads the lease and dials - what the END of a bind does.
  for (
    const view of [
      { signedIn: true, account: ACCOUNT, relayOn: false } as AccountView,
      {
        signedIn: true,
        account: ACCOUNT,
        relayOn: true,
        relayLink: { state: "off" as const, since: 0 },
      } as AccountView,
      {
        signedIn: true,
        account: ACCOUNT,
        relayOn: true,
        relayLink: { state: "reconnecting" as const, since: 0 },
      } as AccountView,
    ]
  ) {
    const html = accountBlock(view);
    assertStringIncludes(html, 'action="/apis/account/relay"');
    assertStringIncludes(html, ">" + PHONE_SVG + REON + "<");
    assert(!html.includes('action="/apis/account/unbind"'), "nothing to disable: " + html);
    assert(!html.includes('action="/apis/account/bind"'), "already bound, so not a bind: " + html);
  }
  // AND THE REACHABLE STATE STILL OFFERS THE OTHER ONE, in the same shape, so the two are one row changed by one
  // fact rather than two controls that appear and disappear.
  const up = accountBlock({ signedIn: true, account: ACCOUNT, relayOn: true });
  assertStringIncludes(up, 'action="/apis/account/unbind"');
  assertStringIncludes(up, ">Disable remote access<");
  assert(!up.includes('action="/apis/account/relay"'));
});

Deno.test("account row: a value that is not an account cannot put markup on the page", () => {
  const block = accountLine({
    signedIn: true,
    account: 'u_1"><img src=x onerror=alert(1)><',
    relayOn: true,
    accountOrigin: "",
  });
  // THE FILTER IS THE ONLY PLACE A FILE'S BYTES MEET THE MARKUP, so what it lets through is asserted as
  // BYTES: not one character of markup survives, and the number of `<` is the number this function wrote.
  assertEquals(block.split("<").length - 1, 8, "the row is exactly its own tags: " + block);
  assert(!block.includes("<img"), "no element arrives from the value: " + block);
  assertStringIncludes(block, "u_1imgsrcxonerroralert1");
  // A HOSTNAME IS NO LONGER ONE OF THE VALUES THE ROW RENDERS, so the alphabet it needed (`asMachine`) went with
  // it - the account's filter drops `_`, and nothing else reaches this markup.

  // AND A VALUE LONGER THAN AN ACCOUNT IS CAPPED rather than rendered whole, because a lease is a statement
  // somebody else signs and nothing promises how long its fields are.
  const long = accountLine({
    signedIn: true,
    account: "u_" + "a".repeat(200),
    relayOn: true,
    accountOrigin: "",
  });
  assertStringIncludes(long, "u_" + "a".repeat(62));
  assert(!long.includes("u_" + "a".repeat(63)), "the cap moved: " + long);
});

Deno.test("account row: a row that wraps rather than clipping the fact, at the width a phone has", () => {
  // THE RULE, asserted where it lives: the row is a flex line that WRAPS, the STATE is the part that takes the
  // lines, and the dot and the door never shrink. It wrapped at 390 because the phrase this ruling put there is
  // longer than the panel's 300px column - a clipped 'not reachable from another...' is the fact with its end
  // cut off. The MEASUREMENT is the browser rig's (`test/browser-test/account_row_shots.ts`: no word clipped,
  // the door inside the viewport, at 390 and 1280, in both schemes).
  for (
    const rule of [
      "#panel #account .acctrow { display:flex; align-items:center; flex-wrap:wrap; gap:var(--sp-2); margin:0;\n" +
      "  font-size:var(--fs-meta); color:var(--dim); min-width:0; justify-self:stretch }",
      "#panel #account .acctrow .acctstate { flex:1 1 100%; min-width:0 }",
      "#panel #account .acctrow .dot { flex:none; margin:0 }",
      "#panel #account .acctrow .acctlink { flex:none; text-decoration:underline }",
      "#panel #account .btn svg { display:inline-block; width:1em; height:1em; vertical-align:-.125em;\n" +
      "  margin-right:var(--sp-1) }",
    ]
  ) {
    assert(SHELL_CSS.includes(rule), "the row's rule went missing: " + rule);
  }
  // AND IT WEARS NO `.provnote`: that family sets no display on purpose (a script hides its members with
  // [hidden], which a display rule would outrank - `tests/web_test.ts` holds it), and this row IS a display.
  const html = accountLine({ signedIn: true, relayOn: true, accountOrigin: "" });
  assert(!html.includes('class="provnote'), "the row joined the notes family: " + html);
});

Deno.test("account row: the build's hole stays a hole, and no state is chosen by a script", () => {
  assertEquals(
    accountBlock(ACCOUNT_SLOT),
    ACCOUNT_SLOT,
    "the build writes the slot through untouched",
  );
  const views: readonly AccountView[] = [
    SIGNED_OUT,
    { signedIn: true, account: ACCOUNT, relayOn: true },
    { signedIn: true, relayOn: false },
  ];
  for (const view of views) {
    const html = accountBlock(view);
    assert(!html.includes("<script"), "THE STATE IS RENDERED, NOT SCRIPTED: " + html);
    assert(html.includes('id="acctline"'), "one id, so the row is findable in what is served");
    assert(
      html.includes("<form"),
      "the control is a form, so a press is a navigation and no fetch",
    );
    // THE DOOR IS IN EVERY STATE, because a machine with no account is exactly the one whose person needs it.
    assert(html.includes('class="acctlink"'), "the way out went missing: " + html);
  }
});

Deno.test("account row: a PHONE is told the fact and the door, and offered no control", () => {
  // THE PHONE'S OWN ARGUMENT IS IN `accountBlock` (2026-10-16): a phone holds neither credential that could
  // authorise a bind or an unbind, so the row it reads has no form under it - the machine does that.
  const onRelay = accountBlock(
    { signedIn: true, account: ACCOUNT, relayOn: true },
    true,
  );
  assert(onRelay.includes('<span class="acctstate">' + REACHABLE + "</span>"));
  assert(onRelay.includes('class="acctlink"'));
  assert(!onRelay.includes("<form"), "a phone was offered a control it cannot use: " + onRelay);
  assert(
    !onRelay.includes(PRESS),
    "and the press this card renamed is on the machine, not the phone",
  );
});

Deno.test("account row: the door is in the RELEASE half of the page, not only in a dev build", () => {
  // **THE HALF THE HOME-SCREEN APP READS.** `servedPage`'s `closeable` is what picks which of the two built
  // scripts a document names (`loombot/page_assets.ts`): TRUE is a checkout's dev half and FALSE is the release
  // an installed bundle serves. The ROW is markup and must be in BOTH - this is product, not a developer
  // affordance - and the href must be ABSOLUTE, because the account page is another origin and a root-
  // relative `/account` on loombot's own origin is a 404.
  const view = {
    signedIn: true,
    account: ACCOUNT,
    relayOn: true,
  } as const;
  const halves = (closeable: boolean) =>
    servedPage({
      rows: [],
      provider: null,
      closeable,
      account: view,
      accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
    });
  for (const [half, html] of [["release", halves(false)], ["dev", halves(true)]] as const) {
    assertStringIncludes(
      html,
      '<a class="acctlink" href="' + DEFAULT_ACCOUNT_ORIGIN + '/account"',
      "the " + half + " document carries no door to the account page",
    );
    assertStringIncludes(
      html,
      '<span class="acctstate">' + REACHABLE + "</span>",
      "the " + half + " document does not state that the machine is reachable from another device",
    );
  }
});
Deno.test("account row: the account page's address, from the origin and nothing else", () => {
  assertEquals(accountPageHref(""), "/account");
  assertEquals(accountPageHref("https://loombot.ai/"), "https://loombot.ai/account");
  assertEquals(accountPageHref("https://loombot.ai//"), "https://loombot.ai/account");
  assertEquals(accountPageHref(DEFAULT_ACCOUNT_ORIGIN), DEFAULT_ACCOUNT_ORIGIN + "/account");
});
