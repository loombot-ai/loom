/**
 * THE PANEL'S ACCOUNT LINE, RENDERED FROM A VIEW: what each state SAYS, and what a value that is not an
 * account is allowed to do to the markup (nothing).
 *
 * THIS IS THE UNIT HALF of `tests/loomd_account_panel_test.ts`, which drives the same line over HTTP against
 * a real server and a real credential on disk. Here it is one function and a string, which is what lets the
 * states that need no server at all - and the filter, the one place a FILE'S BYTES meet the markup - be
 * pinned without one.
 *
 * THE THREE STATES, and no fourth: unbound, bound with a link, and bound without one. The third is not a
 * corner: a machine can hold a binding and have no usable lease, or a relay that refused the dial, and a line
 * that said only "bound" would be a promise about remote access that nothing keeps.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  ACCOUNT_SLOT,
  accountBlock,
  type AccountView,
  SIGNED_OUT,
} from "../shared/account_line.ts";

/** The account the service mints today: `u_` and 16 hex (`account` `db.ts` `newUserId`). */
const ACCOUNT = "u_2effbade1a2b3c4d";

Deno.test("account line: unbound says so, and offers the one form that changes it", () => {
  const html = accountBlock(SIGNED_OUT);
  assertStringIncludes(html, "bind to enable remote access");
  assertStringIncludes(html, 'action="/apis/account/bind"');
  assertStringIncludes(html, ">Bind to loom<");
  assert(!html.includes("/apis/account/unbind"), "no binding, so nothing to unbind");
  // AND SIGN OUT IS NOT HERE: the lease is per user, so ending a session is the account page's act and not
  // this workspace's. This is the assertion that keeps it from creeping back onto the line.
  assert(!html.includes("/account/signout"), "signing out is not this line's business");
});

Deno.test("account line: bound names the account and says whether the link is up", () => {
  const on = accountBlock({ signedIn: true, account: ACCOUNT, relayOn: true });
  assertStringIncludes(
    on,
    'bound to loom: <code class="inline">' + ACCOUNT + "</code> \u00b7 remote access is on",
  );
  assertStringIncludes(on, 'action="/apis/account/unbind"');
  assert(!on.includes('action="/apis/account/bind"'), "a bound machine does not offer Bind again");
  assert(
    !on.includes(ACCOUNT + "</code>\u00b7"),
    "the account and the link are two clauses, not one word",
  );

  const off = accountBlock({ signedIn: true, account: ACCOUNT, relayOn: false });
  assertStringIncludes(off, "remote access is off");
  assertStringIncludes(off, "bound to loom: " + '<code class="inline">' + ACCOUNT + "</code>");
});

Deno.test("account line: bound with no account to name says so without inventing one", () => {
  const html = accountBlock({ signedIn: true, relayOn: true });
  assertStringIncludes(html, "bound to loom \u00b7 remote access is on");
  assert(!html.includes("<code"), "no name is rendered, because none is known: " + html);
});

Deno.test("account line: an account that is not one cannot put markup on the page", () => {
  const block = accountBlock({
    signedIn: true,
    account: 'u_1"><img src=x onerror=alert(1)><',
    relayOn: true,
  });
  // THE FILTER IS THE ONLY PLACE A FILE'S BYTES MEET THE MARKUP, so what it lets through is asserted as
  // BYTES: not one character of markup survives, and the number of `<` is the number this function wrote.
  assertEquals(block.split("<").length - 1, 8, "the block is exactly its own tags: " + block);
  assert(!block.includes("<img"), "no element arrives from the value: " + block);
  assertStringIncludes(block, "u_1imgsrcxonerroralert1");

  // AND A VALUE LONGER THAN AN ACCOUNT IS CAPPED rather than rendered whole, because a lease is a statement
  // somebody else signs and nothing promises how long its fields are.
  const long = accountBlock({ signedIn: true, account: "u_" + "a".repeat(200), relayOn: true });
  assertStringIncludes(long, '<code class="inline">u_' + "a".repeat(62) + "</code>");
});

Deno.test("account line: the build's hole stays a hole, and no state is chosen by a script", () => {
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
    assert(html.includes('id="acctline"'), "one id, so the line is findable in what is served");
    assert(
      html.includes("<form"),
      "the control is a form, so a press is a navigation and no fetch",
    );
  }
});

Deno.test("account line: a PHONE is told the fact and offered no control", () => {
  // THE DEFECT THIS PINS (owner's screenshot, 2026-10-16): a phone on relay.loombot.ai showed an
  // `Unbind` button. It is LOOMD's account line the phone is reading (the relay's own shell has no such
  // string), and this line drew the form for every signed-in request without asking who was reading. A phone
  // holds neither credential that could authorise an unbind, so the button was an action offered on a premise
  // nobody can check. The FACT stays - it is how a person sees that remote access is on.
  const bound = { signedIn: true, account: "a_user", relayOn: true } as const;
  const theirs = accountBlock(bound, true);
  assert(
    !theirs.includes("/apis/account/unbind"),
    "a phone is offered an Unbind form: nothing it can send would authorise one",
  );
  assert(
    theirs.includes("remote access is on"),
    "and the sentence went with it: the fact is the phone's business",
  );
  // THE MACHINE STILL GETS THE CONTROL, which is the other half: this must not remove it from the panel.
  const mine = accountBlock(bound, false);
  assert(mine.includes("/apis/account/unbind"), "the machine lost its own unbind control");
  // AND A SIGNED-OUT PHONE IS NOT OFFERED A BIND EITHER, for the same reason.
  const out = accountBlock({ signedIn: false, relayOn: false }, true);
  assert(!out.includes("/apis/account/bind"), "a phone is offered a Bind form");
});
