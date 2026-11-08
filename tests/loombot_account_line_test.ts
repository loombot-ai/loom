/**
 * THE PANEL'S ACCOUNT ROW, RENDERED FROM A VIEW: what each state SAYS, what a value that is not an account is
 * allowed to do to the markup (nothing), and that the row is in the RELEASE half of the page as well.
 *
 * THIS IS THE UNIT HALF of `tests/loombot_account_panel_test.ts`, which drives the same row over HTTP against a
 * real server and a real credential on disk.
 *
 * **THE ROW IS `Xiaohus-MacBook-Air ● account` (owner, 2026-10-29)**: the machine, its link state as a dot,
 * and the door to the account page. It replaced a sentence - "bound to loom on Xiaohus-MacBook-Air.local ·
 * remote access is on" - whose every word the owner struck, and the assertions below are the ledger of where
 * each one went: the machine to the row's start (short name), the state to the dot (with words for a screen
 * reader), the account id and the full hostname to the row's `title`, and "bound to loom" nowhere but there.
 *
 * THE THREE STATES, and no fourth: unbound, bound with a link, and bound without one. The third is not a
 * corner: a machine can hold a binding and have no usable lease, or a relay that refused the dial, and a row
 * that showed a live dot would be a promise about remote access that nothing keeps.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACCOUNT_SLOT,
  accountBlock,
  accountLine,
  accountPageHref,
  type AccountView,
  hhmm,
  shortHost,
  SIGNED_OUT,
} from "../shared/account_line.ts";
import { DEFAULT_ACCOUNT_ORIGIN } from "../loombot/account.ts";
import { servedPage } from "../loombot/page_assets.ts";
import { SHELL_CSS } from "../shared/web_shell_css.ts";

/** The account the service mints today: `u_` and 16 hex (`account` `db.ts` `newUserId`). */
const ACCOUNT = "u_2effbade1a2b3c4d";
/** The machine as the server names it, and as the row shows it. */
const HOST = "Xiaohus-MacBook-Air.local";
const SHORT = "Xiaohus-MacBook-Air";

Deno.test("account row: the machine, a dead dot and the door — and the one form that changes it", () => {
  const html = accountBlock(SIGNED_OUT);
  // THE MACHINE IS NOT ON THIS ONE (no view states it), so the row is a dot and the door: the empty host span
  // is what `client/panel.js` fills on the edge, and `:empty` hides it so the gap does not read as a space.
  assertStringIncludes(html, '<span class="accthost"></span>');
  assertStringIncludes(html, 'class="dot closed" role="img" aria-label="remote access is off"');
  assertStringIncludes(html, '<a class="acctlink" href="/account"');
  // THE WORDS THAT USED TO STAND HERE ARE GONE. The owner struck the sentence from the bound state and this
  // state's own sentence was the same verbosity: the form under the row names the act.
  assert(!html.includes("bind to enable remote access"), "the old sentence is back: " + html);
  assertStringIncludes(html, 'action="/apis/account/bind"');
  assertStringIncludes(html, ">Bind to loom<");
  assert(!html.includes("/apis/account/unbind"), "no binding, so nothing to unbind");
  // AND SIGN OUT IS NOT HERE: the lease is per user, so ending a session is the account page's act and not
  // this workspace's. This is the assertion that keeps it from creeping back onto the row.
  assert(!html.includes("/account/signout"), "signing out is not this row's business");
});

Deno.test("account row: bound, the machine is FIRST and the dot says the link is up", () => {
  const on = accountBlock({ signedIn: true, account: ACCOUNT, machine: HOST, relayOn: true });
  // THE ROW, IN ORDER: host, dot, door. Read left to right that is the machine, its state, the way out.
  const host = on.indexOf('<span class="accthost">' + SHORT + "</span>");
  const dot = on.indexOf('class="dot idle"');
  const door = on.indexOf('<a class="acctlink"');
  assert(host > 0 && dot > host && door > dot, "the row is not machine, dot, door: " + on);
  assertStringIncludes(on, 'role="img" aria-label="remote access is on"');
  // THE DOOR IS ABSOLUTE WHEN THE CALLER SAID WHERE THE ACCOUNT IS, and root-relative when it did not - the
  // same answer `settings_view.ts` gives the traces link (`accountPageHref`).
  assertStringIncludes(on, '<a class="acctlink" href="/account"');
  assertStringIncludes(
    accountBlock({ signedIn: true, machine: HOST, relayOn: true }, false, DEFAULT_ACCOUNT_ORIGIN),
    '<a class="acctlink" href="https://loombot.ai/account"',
  );
  assertStringIncludes(on, 'action="/apis/account/unbind"');
  assert(!on.includes('action="/apis/account/bind"'), "a bound machine does not offer Bind again");

  const off = accountBlock({ signedIn: true, account: ACCOUNT, machine: HOST, relayOn: false });
  assertStringIncludes(off, 'class="dot closed" role="img" aria-label="remote access is off"');
  assertStringIncludes(off, '<span class="accthost">' + SHORT + "</span>");
});

Deno.test("account row: the old sentence is the tooltip, word for word, and nothing is lost", () => {
  const html = accountLine({
    signedIn: true,
    account: ACCOUNT,
    machine: HOST,
    relayOn: true,
    accountOrigin: "",
  });
  // THE ACCOUNT ID AND THE FULL HOSTNAME: off the row, in the `title`, in the words they were in before -
  // "bound to loom: <account> on <host> · remote access is on". The attribute needs no escaping of its own
  // because both values are FILTERED to an alphabet no quote belongs to (`asAccount`/`asMachine`).
  assertStringIncludes(
    html,
    'title="bound to loom: ' + ACCOUNT + " on " + HOST +
      ' \u00b7 remote access is on"',
  );
  // AND THE SCREEN HAS NONE OF IT: the row's own text is the short host, the dot and the link.
  const text = html.replace(/<[^>]*>/g, "");
  assertEquals(text, SHORT + "account", "the row says more than the machine and the door: " + text);
  // A SIGNED-OUT MACHINE DOES NOT CLAIM A BINDING, in the tooltip either - and never in words that contain
  // the claim they deny.
  const out = accountLine({ signedIn: false, machine: HOST, relayOn: false, accountOrigin: "" });
  assertStringIncludes(
    out,
    'title="not bound to loom on ' + HOST + ' \u00b7 remote access is off"',
  );
});

Deno.test("account row: ONE line that cannot wrap, at the width a phone has", () => {
  // THE RULE, asserted where it lives: the row is a flex line with `white-space:nowrap`, the host is the only
  // thing that may shrink, and the dot and the door never do. The MEASUREMENT is the browser rig's
  // (`test/browser-test/account_link.ts`): 36px before, 18px after, at 390x844.
  for (
    const rule of [
      "#panel #account .acctrow { display:flex; align-items:center; gap:var(--sp-2); margin:0;\n" +
      "  font-size:var(--fs-meta); color:var(--dim); white-space:nowrap; min-width:0; " +
      "justify-self:stretch }",
      "#panel #account .acctrow .accthost { flex:0 1 auto; min-width:0; overflow:hidden; " +
      "text-overflow:ellipsis }",
      "#panel #account .acctrow .dot { flex:none; margin:0 }",
      "#panel #account .acctrow .acctlink { flex:none; text-decoration:underline }",
    ]
  ) {
    assert(SHELL_CSS.includes(rule), "the row's rule went missing: " + rule);
  }
  // AND IT WEARS NO `.provnote`: that family sets no display on purpose (a script hides its members with
  // [hidden], which a display rule would outrank - `tests/web_test.ts` holds it), and this row IS a display.
  const html = accountLine({ signedIn: true, machine: HOST, relayOn: true, accountOrigin: "" });
  assert(!html.includes('class="provnote'), "the row joined the notes family: " + html);
});

Deno.test("account row: a link that is RECONNECTING says so, with the instant it began", () => {
  // THE SENTENCE THAT WAS MISSING (2026-11-06). "remote access is off" was drawn for a link waiting out a
  // backoff and for a machine with no lease alike, and the person looking at a hollow dot restarted loombot by
  // hand. Three words and an instant is the whole fix: the row keeps its one-line shape (the words live in the
  // dot's own accessible name and title, where "remote access is on" has always lived), and a hollow BUSY dot is
  // the visible half - the panel's own idiom for a thing that is not up yet and is trying (`.dot.opening`).
  const at = new Date(2026, 10, 6, 12, 4, 0).getTime();
  const html = accountBlock({
    signedIn: true,
    account: ACCOUNT,
    machine: HOST,
    relayOn: true,
    relayLink: { state: "reconnecting", since: at },
  });
  const said = "remote access is reconnecting since " + hhmm(at);
  assert(hhmm(at) === "12:04", "the instant is printed as a clock time, not a number: " + hhmm(at));
  assertStringIncludes(html, 'class="dot opening"');
  assertStringIncludes(html, 'aria-label="' + said + '"');
  assertStringIncludes(
    html,
    'title="bound to loom: ' + ACCOUNT + " on " + HOST + " \u00b7 " + said + '"',
  );
  // AND THE ROW IS STILL ONE LINE: the sentence is not in the text, so nothing can wrap it.
  assert(
    !html.includes(">" + said + "<"),
    "the state became a visible sentence and will wrap the row",
  );
});

Deno.test("account row: the three tunnel states, and a signed-out machine is off whatever the box says", () => {
  const at = Date.now() - 5000;
  const of = (relayLink: AccountView["relayLink"], signedIn = true): string =>
    accountLine({ signedIn, machine: HOST, relayOn: true, relayLink, accountOrigin: "" });
  assertStringIncludes(
    of({ state: "connected", since: at }),
    'class="dot idle" role="img" aria-label="remote access is on"',
  );
  assertStringIncludes(of({ state: "reconnecting", since: at }), 'class="dot opening"');
  assertStringIncludes(
    of({ state: "off", since: at }),
    'class="dot closed" role="img" aria-label="remote access is off"',
  );
  // NO VIEW AT ALL IS EVERY CALLER THAT PREDATES THIS FIELD, and it must read exactly as it did.
  assertStringIncludes(
    of(undefined),
    'class="dot idle" role="img" aria-label="remote access is on"',
  );
  // AND A SIGNED-OUT MACHINE HAS NO LINK AT ALL: the block is where "signed out" is applied, and it wins over a
  // box that thinks it is connected (the link outlives a sign-out for a moment, which is the whole reason).
  const out = accountBlock({
    signedIn: false,
    machine: HOST,
    relayOn: true,
    relayLink: { state: "connected", since: at },
  });
  assertStringIncludes(out, 'class="dot closed" role="img" aria-label="remote access is off"');
});

Deno.test("account row: a value that is not an account cannot put markup on the page", () => {
  const block = accountLine({
    signedIn: true,
    account: 'u_1"><img src=x onerror=alert(1)><',
    machine: 'a"><script>alert(1)</script>',
    relayOn: true,
    accountOrigin: "",
  });
  // THE FILTER IS THE ONLY PLACE A FILE'S BYTES MEET THE MARKUP, so what it lets through is asserted as
  // BYTES: not one character of markup survives, and the number of `<` is the number this function wrote.
  assertEquals(block.split("<").length - 1, 8, "the row is exactly its own tags: " + block);
  assert(!block.includes("<img"), "no element arrives from the value: " + block);
  assert(!block.includes("<script"), "and none from the machine's name: " + block);
  assertStringIncludes(block, "u_1imgsrcxonerroralert1");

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

Deno.test("account row: the build's hole stays a hole, and no state is chosen by a script", () => {
  assertEquals(
    accountBlock(ACCOUNT_SLOT),
    ACCOUNT_SLOT,
    "the build writes the slot through untouched",
  );
  const views: readonly AccountView[] = [
    SIGNED_OUT,
    { signedIn: true, account: ACCOUNT, machine: HOST, relayOn: true },
    { signedIn: true, machine: HOST, relayOn: false },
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
    assert(html.includes('class="acctlink"'), "a state with no door: " + html);
  }
});

Deno.test("account row: a PHONE is told the fact and the door, and offered no control", () => {
  // THE DEFECT THIS PINS (owner's screenshot, 2026-10-16): a phone on relay.loombot.ai showed an `Unbind`
  // button. A phone holds neither credential that could authorise one, so the button was an action offered on
  // a premise nobody can check. The FACT stays - the dot - and the DOOR stays; the form does not.
  const bound = { signedIn: true, account: "a_user", machine: HOST, relayOn: true } as const;
  const theirs = accountBlock(bound, true);
  assert(
    !theirs.includes("/apis/account/unbind"),
    "a phone is offered an Unbind form: nothing it can send would authorise one",
  );
  assert(
    theirs.includes('aria-label="remote access is on"'),
    "and the state went with it: that fact is the phone's business",
  );
  assert(theirs.includes('class="acctlink"'), "the phone lost the door to its own account");
  // THE MACHINE STILL GETS THE CONTROL, which is the other half: this must not remove it from the panel.
  const mine = accountBlock(bound, false);
  assert(mine.includes("/apis/account/unbind"), "the machine lost its own unbind control");
  // AND A SIGNED-OUT PHONE IS NOT OFFERED A BIND EITHER, for the same reason.
  const out = accountBlock({ signedIn: false, relayOn: false }, true);
  assert(!out.includes("/apis/account/bind"), "a phone is offered a Bind form");
  assert(out.includes('class="acctlink"'), "and a phone with no binding still needs the door");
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
    machine: HOST,
    relayOn: true,
  } as const;
  const release = servedPage({
    rows: [],
    provider: null,
    closeable: false,
    account: view,
    accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
  });
  const dev = servedPage({
    rows: [],
    provider: null,
    closeable: true,
    account: view,
    accountOrigin: DEFAULT_ACCOUNT_ORIGIN,
  });
  for (const [half, html] of [["release", release], ["dev", dev]] as const) {
    assertStringIncludes(
      html,
      '<a class="acctlink" href="' + DEFAULT_ACCOUNT_ORIGIN + '/account"',
      "the " + half + " document carries no door to the account page",
    );
    assertStringIncludes(
      html,
      '<span class="accthost">' + SHORT + "</span>",
      "the " + half + " document does not name the machine",
    );
    assertStringIncludes(
      html,
      'class="dot idle" role="img" aria-label="remote access is on"',
      "the " + half + " document does not state the link",
    );
    assert(!html.includes("\u0000"), "the account slot shipped unfilled in the " + half);
  }
});

Deno.test("account row: a host's human name, and the account page's address, from one rule each", () => {
  assertEquals(shortHost("Xiaohus-MacBook-Air.local"), "Xiaohus-MacBook-Air");
  assertEquals(shortHost("loom-box"), "loom-box", "no dot, so nothing to drop");
  assertEquals(shortHost("build.lan.example.com"), "build");
  // AN ADDRESS IS NOT A NAME: its first label is "10", which is not a hostname anybody reads.
  assertEquals(shortHost("10.0.0.4"), "10.0.0.4");
  assertEquals(shortHost(""), "");
  assertEquals(accountPageHref("https://loombot.ai"), "https://loombot.ai/account");
  assertEquals(accountPageHref("https://loombot.ai///"), "https://loombot.ai/account");
  // A CALLER THAT HAS NOT SAID WHERE THE ACCOUNT IS gets a root-relative href - precise for a page served
  // FROM the account's own origin, and the same answer the settings sheet's traces link gives.
  assertEquals(accountPageHref(undefined), "/account");
});
